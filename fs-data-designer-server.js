require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');
const session = require('express-session');
const axios = require('axios');

const app = express();

app.use(cors({
    origin: true,
    credentials: true
}));
app.use(express.json());
app.use(session({
    secret: process.env.SESSION_SECRET || 'fs-data-designer-secret-change-in-production',
    resave: false,
    saveUninitialized: true,
    cookie: {
        secure: false, // Set to true in production with HTTPS
        httpOnly: true,
        maxAge: 1000 * 60 * 60 * 24 // 24 hours
    }
}));

// Salesforce Connected App credentials
const SF_CLIENT_ID = process.env.SF_CLIENT_ID;
const SF_CLIENT_SECRET = process.env.SF_CLIENT_SECRET;
const SF_REDIRECT_URI = process.env.SF_REDIRECT_URI || 'http://localhost:3000/oauth/callback';
const PORT = process.env.PORT || 3000;

// Validate configuration
if (!SF_CLIENT_ID || !SF_CLIENT_SECRET) {
    console.error('\x1b[31m%s\x1b[0m', '❌ ERROR: Missing Salesforce Connected App credentials!');
    console.error('\x1b[33m%s\x1b[0m', 'Please configure environment variables:');
    console.error('  SF_CLIENT_ID=your_client_id');
    console.error('  SF_CLIENT_SECRET=your_client_secret');
    console.error('  SF_REDIRECT_URI=http://localhost:3000/oauth/callback');
    console.error('\nSee SALESFORCE_CONNECTED_APP_SETUP.md for instructions.');
    process.exit(1);
}

// Serve the HTML file at root
app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'fs-data-designer-ui.html'));
});

// Initiate OAuth flow
app.post('/api/initiate-auth', (req, res) => {
    const { instanceUrl } = req.body;
    const loginUrl = instanceUrl || 'https://login.salesforce.com';

    const authUrl = `${loginUrl}/services/oauth2/authorize?` +
        `response_type=code&` +
        `client_id=${encodeURIComponent(SF_CLIENT_ID)}&` +
        `redirect_uri=${encodeURIComponent(SF_REDIRECT_URI)}&` +
        `scope=${encodeURIComponent('api refresh_token')}`;

    req.session.instanceUrl = loginUrl;
    res.json({ authUrl });
});

// OAuth callback
app.get('/oauth/callback', async (req, res) => {
    const { code, error, error_description } = req.query;
    const instanceUrl = req.session.instanceUrl || 'https://login.salesforce.com';

    if (error) {
        return res.status(400).send(`
            <html>
                <head>
                    <title>Authentication Error</title>
                    <style>
                        body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; padding: 40px; }
                        .error { background: #fee; padding: 20px; border-radius: 8px; border-left: 4px solid #c00; }
                        h2 { color: #c00; }
                    </style>
                </head>
                <body>
                    <div class="error">
                        <h2>Authentication Failed</h2>
                        <p><strong>Error:</strong> ${error}</p>
                        <p>${error_description || ''}</p>
                        <p><a href="/">Return to application</a></p>
                    </div>
                </body>
            </html>
        `);
    }

    if (!code) {
        return res.status(400).send(`
            <html>
                <head><title>Error</title></head>
                <body>
                    <h2>Authorization code not received</h2>
                    <p><a href="/">Return to application</a></p>
                </body>
            </html>
        `);
    }

    try {
        // Exchange code for access token
        const tokenResponse = await axios.post(
            `${instanceUrl}/services/oauth2/token`,
            null,
            {
                params: {
                    grant_type: 'authorization_code',
                    code: code,
                    client_id: SF_CLIENT_ID,
                    client_secret: SF_CLIENT_SECRET,
                    redirect_uri: SF_REDIRECT_URI
                },
                headers: {
                    'Content-Type': 'application/x-www-form-urlencoded'
                }
            }
        );

        // Store tokens in session
        req.session.accessToken = tokenResponse.data.access_token;
        req.session.instanceUrl = tokenResponse.data.instance_url;
        req.session.refreshToken = tokenResponse.data.refresh_token;
        req.session.userId = tokenResponse.data.id;

        console.log('✅ Successfully authenticated to:', tokenResponse.data.instance_url);

        // Redirect back to app with success
        res.send(`
            <html>
                <head>
                    <title>Authentication Successful</title>
                    <style>
                        body {
                            font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif;
                            padding: 40px;
                            text-align: center;
                        }
                        .success {
                            background: #e8f4fd;
                            padding: 30px;
                            border-radius: 8px;
                            border-left: 4px solid #0176d3;
                            max-width: 500px;
                            margin: 50px auto;
                        }
                        h2 { color: #0176d3; }
                        .icon { font-size: 48px; margin-bottom: 20px; }
                    </style>
                </head>
                <body>
                    <div class="success">
                        <div class="icon">✓</div>
                        <h2>Authentication Successful!</h2>
                        <p>You have successfully connected to Salesforce.</p>
                        <p>This window will close automatically...</p>
                    </div>
                    <script>
                        // Notify parent window
                        if (window.opener) {
                            window.opener.postMessage({ type: 'auth-success' }, '*');
                        }
                        // Close window after 2 seconds
                        setTimeout(() => {
                            window.close();
                        }, 2000);
                    </script>
                </body>
            </html>
        `);
    } catch (error) {
        console.error('OAuth token exchange error:', error.response?.data || error.message);
        res.status(500).send(`
            <html>
                <head>
                    <title>Authentication Error</title>
                    <style>
                        body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; padding: 40px; }
                        .error { background: #fee; padding: 20px; border-radius: 8px; border-left: 4px solid #c00; }
                        h2 { color: #c00; }
                        code { background: #f5f5f5; padding: 2px 6px; border-radius: 3px; }
                    </style>
                </head>
                <body>
                    <div class="error">
                        <h2>Authentication Failed</h2>
                        <p>${error.response?.data?.error_description || error.message}</p>
                        <p><a href="/">Return to application</a></p>
                    </div>
                </body>
            </html>
        `);
    }
});

// Check authentication status
app.get('/api/auth-status', (req, res) => {
    if (req.session.accessToken) {
        res.json({
            authenticated: true,
            instanceUrl: req.session.instanceUrl
        });
    } else {
        res.json({ authenticated: false });
    }
});

// Refresh access token using refresh token
async function refreshAccessToken(req) {
    if (!req.session.refreshToken) {
        throw new Error('No refresh token available');
    }

    const instanceUrl = req.session.instanceUrl || 'https://login.salesforce.com';

    try {
        const tokenResponse = await axios.post(
            `${instanceUrl}/services/oauth2/token`,
            null,
            {
                params: {
                    grant_type: 'refresh_token',
                    refresh_token: req.session.refreshToken,
                    client_id: SF_CLIENT_ID,
                    client_secret: SF_CLIENT_SECRET
                }
            }
        );

        req.session.accessToken = tokenResponse.data.access_token;
        req.session.instanceUrl = tokenResponse.data.instance_url;

        console.log('✅ Access token refreshed');
        return tokenResponse.data.access_token;
    } catch (error) {
        console.error('Token refresh error:', error.response?.data || error.message);
        throw new Error('Failed to refresh access token');
    }
}

// Create work types via REST API
app.post('/api/create-worktypes', async (req, res) => {
    const { workTypes } = req.body;
    let accessToken = req.session.accessToken;
    const instanceUrl = req.session.instanceUrl;

    if (!accessToken) {
        return res.status(401).json({
            error: 'Not authenticated',
            needsAuth: true
        });
    }

    const results = [];

    for (const wt of workTypes) {
        try {
            const response = await axios.post(
                `${instanceUrl}/services/data/v60.0/sobjects/WorkType`,
                {
                    Name: wt.workType,
                    EstimatedDuration: parseInt(wt.duration) || 60,
                    DurationType: 'Minutes'
                },
                {
                    headers: {
                        'Authorization': `Bearer ${accessToken}`,
                        'Content-Type': 'application/json'
                    }
                }
            );

            results.push({
                name: wt.workType,
                success: true,
                id: response.data.id
            });

            console.log(`✅ Created WorkType: ${wt.workType} (${response.data.id})`);
        } catch (error) {
            // If token expired, try to refresh once
            if (error.response?.status === 401 && req.session.refreshToken) {
                try {
                    console.log('🔄 Access token expired, attempting refresh...');
                    accessToken = await refreshAccessToken(req);

                    // Retry the request with new token
                    const retryResponse = await axios.post(
                        `${instanceUrl}/services/data/v60.0/sobjects/WorkType`,
                        {
                            Name: wt.workType,
                            EstimatedDuration: parseInt(wt.duration) || 60,
                            DurationType: 'Minutes'
                        },
                        {
                            headers: {
                                'Authorization': `Bearer ${accessToken}`,
                                'Content-Type': 'application/json'
                            }
                        }
                    );

                    results.push({
                        name: wt.workType,
                        success: true,
                        id: retryResponse.data.id
                    });

                    console.log(`✅ Created WorkType: ${wt.workType} (${retryResponse.data.id})`);
                } catch (retryError) {
                    const errorMessage = retryError.response?.data?.[0]?.message || retryError.message;
                    results.push({
                        name: wt.workType,
                        success: false,
                        error: errorMessage
                    });
                    console.error(`❌ Failed to create ${wt.workType}:`, errorMessage);
                }
            } else {
                const errorMessage = error.response?.data?.[0]?.message || error.message;
                results.push({
                    name: wt.workType,
                    success: false,
                    error: errorMessage
                });
                console.error(`❌ Failed to create ${wt.workType}:`, errorMessage);
            }
        }
    }

    res.json({ results });
});

// Logout endpoint
app.post('/api/logout', (req, res) => {
    req.session.destroy((err) => {
        if (err) {
            console.error('Session destruction error:', err);
            res.status(500).json({ error: 'Failed to logout' });
        } else {
            res.json({ success: true });
        }
    });
});

app.listen(PORT, () => {
    console.log('\x1b[32m%s\x1b[0m', `✅ FS Data Designer server running on http://localhost:${PORT}`);
    console.log('📝 Connected App Configuration:');
    console.log(`   Client ID: ${SF_CLIENT_ID.substring(0, 20)}...`);
    console.log(`   Redirect URI: ${SF_REDIRECT_URI}`);
});
