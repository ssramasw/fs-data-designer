require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');
const session = require('express-session');
const axios = require('axios');
const Anthropic = require('@anthropic-ai/sdk');
const multer = require('multer');
const pdfParse = require('pdf-parse');
const mammoth = require('mammoth');

const app = express();

// Initialize Anthropic client
const anthropic = new Anthropic({
    apiKey: process.env.ANTHROPIC_API_KEY
});

// Check if we're in mock mode (API key is placeholder or starts with "dummy")
// Allow "sf-internal-gateway" to attempt real API calls
const isApiKeyMock = !process.env.ANTHROPIC_API_KEY ||
                     process.env.ANTHROPIC_API_KEY.startsWith('dummy') ||
                     process.env.ANTHROPIC_API_KEY.includes('placeholder');

const MOCK_MODE = isApiKeyMock && process.env.ANTHROPIC_API_KEY !== 'sf-internal-gateway';

// Configure multer for file uploads
const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
        fileSize: 10 * 1024 * 1024 // 10MB limit
    }
});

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

if (!process.env.ANTHROPIC_API_KEY || MOCK_MODE) {
    console.warn('\x1b[33m%s\x1b[0m', '⚠️  WARNING: Running in MOCK MODE');
    console.warn('Anthropic API key is missing or placeholder.');
    console.warn('Using realistic mock data for demo purposes.');
    console.warn('To use real AI: set ANTHROPIC_API_KEY=your_api_key_here');
    console.warn('Get your API key from https://console.anthropic.com/\n');
}

// ============================================================================
// MOCK MODE LOGIC - Realistic demo mode when API is not configured
// ============================================================================

// Industry templates for mock business analysis
const INDUSTRY_TEMPLATES = {
    hvac: {
        keywords: ['hvac', 'heating', 'cooling', 'air conditioning', 'furnace', 'boiler', 'ventilation'],
        industry: 'HVAC Services',
        businessModel: 'Residential and commercial HVAC installation, maintenance, and emergency repair',
        workTypes: [
            { name: 'AC Tune-Up', duration: 90, skills: ['HVAC Certification', 'Refrigerant Handling'], description: 'Seasonal air conditioning inspection and maintenance' },
            { name: 'Furnace Repair', duration: 120, skills: ['HVAC Certification', 'Gas Appliance Repair'], description: 'Diagnose and repair heating system issues' },
            { name: 'System Installation', duration: 480, skills: ['HVAC Master', 'Electrical', 'Sheet Metal'], description: 'Full HVAC system installation for new or replacement units' },
            { name: 'Emergency Service Call', duration: 60, skills: ['HVAC Certification', 'Troubleshooting'], description: 'After-hours emergency heating or cooling repair' },
            { name: 'Duct Cleaning', duration: 180, skills: ['Duct Specialist', 'Indoor Air Quality'], description: 'Professional air duct and ventilation cleaning' }
        ]
    },
    plumbing: {
        keywords: ['plumb', 'pipe', 'drain', 'water', 'sewer', 'leak', 'fixture'],
        industry: 'Plumbing Services',
        businessModel: 'Residential and commercial plumbing repair, installation, and maintenance',
        workTypes: [
            { name: 'Leak Repair', duration: 90, skills: ['Licensed Plumber', 'Pipe Fitting'], description: 'Identify and repair water leaks in pipes or fixtures' },
            { name: 'Drain Cleaning', duration: 75, skills: ['Drain Specialist', 'Power Equipment'], description: 'Clear clogged drains using professional equipment' },
            { name: 'Water Heater Installation', duration: 240, skills: ['Licensed Plumber', 'Gas Appliance'], description: 'Install new water heater (gas or electric)' },
            { name: 'Emergency Service', duration: 60, skills: ['Licensed Plumber', 'On-Call'], description: '24/7 emergency plumbing response' },
            { name: 'Bathroom Remodel', duration: 480, skills: ['Master Plumber', 'Fixture Installation'], description: 'Complete bathroom plumbing for renovation' }
        ]
    },
    electrical: {
        keywords: ['electric', 'wiring', 'circuit', 'panel', 'outlet', 'lighting', 'generator'],
        industry: 'Electrical Services',
        businessModel: 'Licensed electrical installation, repair, and maintenance for residential and commercial',
        workTypes: [
            { name: 'Panel Upgrade', duration: 360, skills: ['Master Electrician', 'High Voltage'], description: 'Upgrade electrical panel to higher amperage' },
            { name: 'Outlet Installation', duration: 45, skills: ['Licensed Electrician', 'Residential Wiring'], description: 'Install new electrical outlets or switches' },
            { name: 'Generator Service', duration: 120, skills: ['Generator Specialist', 'Transfer Switch'], description: 'Maintenance or repair of backup generators' },
            { name: 'Lighting Installation', duration: 90, skills: ['Licensed Electrician', 'Lighting Design'], description: 'Install interior or exterior lighting systems' },
            { name: 'Electrical Troubleshooting', duration: 60, skills: ['Licensed Electrician', 'Diagnostics'], description: 'Diagnose and resolve electrical issues' }
        ]
    },
    appliance: {
        keywords: ['appliance', 'refrigerator', 'washer', 'dryer', 'dishwasher', 'oven', 'stove'],
        industry: 'Appliance Repair',
        businessModel: 'In-home repair and maintenance of household appliances',
        workTypes: [
            { name: 'Refrigerator Repair', duration: 90, skills: ['Appliance Technician', 'Refrigeration'], description: 'Diagnose and repair refrigerator issues' },
            { name: 'Washer/Dryer Service', duration: 75, skills: ['Appliance Technician', 'Laundry Equipment'], description: 'Repair washing machines or dryers' },
            { name: 'Dishwasher Repair', duration: 60, skills: ['Appliance Technician', 'Plumbing Basics'], description: 'Fix dishwasher mechanical or control issues' },
            { name: 'Oven/Range Repair', duration: 90, skills: ['Appliance Technician', 'Gas Appliance'], description: 'Repair cooking appliances' },
            { name: 'Preventive Maintenance', duration: 45, skills: ['Appliance Technician'], description: 'Annual appliance tune-up and inspection' }
        ]
    },
    pest_control: {
        keywords: ['pest', 'termite', 'rodent', 'exterminator', 'insect', 'fumigation'],
        industry: 'Pest Control',
        businessModel: 'Residential and commercial pest inspection, treatment, and prevention',
        workTypes: [
            { name: 'General Pest Treatment', duration: 60, skills: ['Pesticide Applicator License', 'Integrated Pest Management'], description: 'Interior and exterior pest control treatment' },
            { name: 'Termite Inspection', duration: 90, skills: ['Termite Specialist', 'Wood Destroying Organisms'], description: 'Comprehensive termite inspection and report' },
            { name: 'Rodent Control', duration: 75, skills: ['Rodent Specialist', 'Trapping'], description: 'Identify and eliminate rodent infestations' },
            { name: 'Fumigation Service', duration: 480, skills: ['Fumigation Certified', 'Hazmat'], description: 'Tent fumigation for severe infestations' },
            { name: 'Quarterly Maintenance', duration: 45, skills: ['Pesticide Applicator License'], description: 'Regular preventive pest control service' }
        ]
    },
    landscaping: {
        keywords: ['landscape', 'lawn', 'tree', 'garden', 'irrigation', 'mowing', 'pruning'],
        industry: 'Landscaping Services',
        businessModel: 'Lawn care, landscape maintenance, and outdoor beautification',
        workTypes: [
            { name: 'Lawn Mowing Service', duration: 45, skills: ['Lawn Equipment Operation', 'Turf Management'], description: 'Regular lawn mowing and edging' },
            { name: 'Tree Trimming', duration: 120, skills: ['Arborist Certification', 'Chainsaw Safety'], description: 'Prune trees for health and safety' },
            { name: 'Irrigation Repair', duration: 90, skills: ['Irrigation Specialist', 'Water Systems'], description: 'Fix sprinkler systems and drip irrigation' },
            { name: 'Landscape Installation', duration: 360, skills: ['Landscape Designer', 'Heavy Equipment'], description: 'Install new plants, hardscaping, or features' },
            { name: 'Seasonal Cleanup', duration: 180, skills: ['Lawn Equipment Operation'], description: 'Spring or fall yard cleanup and preparation' }
        ]
    },
    pool: {
        keywords: ['pool', 'spa', 'hot tub', 'chlorine', 'filter', 'pump'],
        industry: 'Pool & Spa Services',
        businessModel: 'Pool maintenance, repair, and chemical balancing',
        workTypes: [
            { name: 'Weekly Pool Service', duration: 45, skills: ['Pool Technician', 'Water Chemistry'], description: 'Regular cleaning and chemical maintenance' },
            { name: 'Equipment Repair', duration: 120, skills: ['Pool Technician', 'Pump & Filter Repair'], description: 'Repair pool pumps, filters, or heaters' },
            { name: 'Pool Opening', duration: 180, skills: ['Pool Technician', 'Seasonal Startup'], description: 'Spring pool opening and startup' },
            { name: 'Pool Closing', duration: 150, skills: ['Pool Technician', 'Winterization'], description: 'Winterize pool for off-season' },
            { name: 'Green Pool Recovery', duration: 240, skills: ['Pool Technician', 'Advanced Chemistry'], description: 'Restore neglected or algae-covered pools' }
        ]
    },
    default: {
        keywords: [],
        industry: 'Field Services',
        businessModel: 'On-site service and maintenance',
        workTypes: [
            { name: 'Standard Service Call', duration: 90, skills: ['Field Technician', 'Customer Service'], description: 'General service appointment' },
            { name: 'Installation', duration: 180, skills: ['Installation Specialist', 'Technical Skills'], description: 'Install new equipment or systems' },
            { name: 'Repair', duration: 120, skills: ['Repair Technician', 'Troubleshooting'], description: 'Diagnose and repair issues' },
            { name: 'Maintenance', duration: 60, skills: ['Technician', 'Preventive Maintenance'], description: 'Regular preventive maintenance visit' },
            { name: 'Emergency Service', duration: 90, skills: ['Technician', 'Emergency Response'], description: 'Urgent after-hours service call' }
        ]
    }
};

// Detect all matching industries from business description
function detectIndustries(text) {
    const lowerText = text.toLowerCase();
    const matchedIndustries = [];

    // Check each industry template for keyword matches
    Object.entries(INDUSTRY_TEMPLATES).forEach(([key, template]) => {
        if (key === 'default') return;

        const hasMatch = template.keywords.some(keyword =>
            lowerText.includes(keyword.toLowerCase())
        );

        if (hasMatch) {
            matchedIndustries.push({ key, template });
        }
    });

    return matchedIndustries;
}

// Combine work types from multiple industries
function combineIndustryWorkTypes(industries) {
    if (industries.length === 0) {
        // No matches found, use default
        return {
            industry: INDUSTRY_TEMPLATES.default.industry,
            businessModel: INDUSTRY_TEMPLATES.default.businessModel,
            workTypes: INDUSTRY_TEMPLATES.default.workTypes.map(wt => ({...wt})),
            reasoning: 'No specific industry keywords detected. Generated general field service work types.'
        };
    }

    if (industries.length === 1) {
        // Single industry match
        const template = industries[0].template;
        return {
            industry: template.industry,
            businessModel: template.businessModel,
            workTypes: template.workTypes.map(wt => ({...wt})),
            reasoning: `Based on the business description, this appears to be a ${template.industry.toLowerCase()} operation. The work types reflect common service patterns in this industry, with appropriate durations and skill requirements.`
        };
    }

    // Multi-industry: combine work types from each
    const workTypes = [];
    const workTypesPerIndustry = Math.max(2, Math.floor(8 / industries.length));

    industries.forEach(({ template }) => {
        // Take 2-3 work types from each industry
        workTypes.push(...template.workTypes.slice(0, workTypesPerIndustry));
    });

    const industryNames = industries.map(i => i.template.industry).join(' + ');
    const industryList = industries.map(i => i.template.industry.toLowerCase()).join(', ');

    return {
        industry: industryNames,
        businessModel: `Multi-service provider offering ${industryList} services`,
        workTypes: workTypes.slice(0, 8), // Cap at 8 total
        reasoning: `Detected ${industries.length} service types: ${industryNames}. Generated ${workTypes.length} work types covering all service areas to reflect your multi-service business model.`
    };
}

// Generate mock business analysis
function generateMockBusinessAnalysis(businessContext) {
    const industries = detectIndustries(businessContext);
    return combineIndustryWorkTypes(industries);
}

// Generate mock follow-up questions based on question number
function generateMockQuestion(questionNumber, workTypes) {
    const questions = [
        // Questions 1-2: Operating model
        "What are your typical operating hours? Do you offer 24/7 emergency service?",
        "What geographic area do you serve? Do you have multiple service territories or dispatch zones?",
        // Questions 3-4: Workforce capabilities
        "What certifications or licenses do your technicians hold? Are there any specializations within your team?",
        "Do you have different skill levels among your technicians (apprentice, journeyman, master)?",
        // Questions 5-6: Service characteristics
        "Do your jobs typically require parts or specialized equipment? How do you handle inventory?",
        "What percentage of your work is scheduled vs. emergency? Do you offer same-day service?",
        // Question 7: Final refinements
        "Are there any seasonal variations in your work? Any special service types we haven't covered?"
    ];

    return questions[questionNumber - 1] || null;
}

// Generate mock refinements based on answer
function generateMockRefinement(answer, questionNumber, currentWorkTypes) {
    const lowerAnswer = answer.toLowerCase();
    let changes = '';
    let modifiedWorkTypes = currentWorkTypes.map(wt => ({...wt}));

    // Question 1: Operating hours
    if (questionNumber === 1) {
        if (lowerAnswer.includes('24') || lowerAnswer.includes('emergency') || lowerAnswer.includes('after hours')) {
            changes = 'Added emergency service work type for after-hours support';
            const hasEmergency = modifiedWorkTypes.some(wt => wt.name.toLowerCase().includes('emergency'));
            if (!hasEmergency) {
                modifiedWorkTypes.push({
                    name: 'After-Hours Emergency',
                    duration: 90,
                    skills: ['On-Call Certified', ...modifiedWorkTypes[0].skills.slice(0, 1)],
                    description: '24/7 emergency service with premium response'
                });
            }
        } else {
            changes = 'Standard business hours confirmed - work types remain focused on scheduled service';
        }
    }

    // Question 2: Geographic coverage
    if (questionNumber === 2) {
        if (lowerAnswer.includes('multiple') || lowerAnswer.includes('territory') || lowerAnswer.includes('zone')) {
            changes = 'Noted multi-territory operation - may need territory-specific work type assignments';
        } else {
            changes = 'Single service area confirmed - simplified dispatch and scheduling';
        }
    }

    // Question 3: Certifications
    if (questionNumber === 3) {
        if (lowerAnswer.includes('master') || lowerAnswer.includes('certified') || lowerAnswer.includes('license')) {
            changes = 'Enhanced skill requirements to reflect certification levels mentioned';
            modifiedWorkTypes = modifiedWorkTypes.map(wt => {
                if (wt.duration > 120 || wt.name.toLowerCase().includes('install')) {
                    return {...wt, skills: ['Advanced Certification', ...wt.skills]};
                }
                return wt;
            });
        } else {
            changes = 'Basic skill requirements confirmed';
        }
    }

    // Question 4: Skill levels
    if (questionNumber === 4) {
        if (lowerAnswer.includes('apprentice') || lowerAnswer.includes('junior') || lowerAnswer.includes('entry')) {
            changes = 'Added entry-level work type for apprentice technicians';
            modifiedWorkTypes.push({
                name: 'Basic Maintenance',
                duration: 60,
                skills: ['Apprentice Level', 'Safety Training'],
                description: 'Entry-level maintenance tasks for training'
            });
        } else if (lowerAnswer.includes('senior') || lowerAnswer.includes('lead') || lowerAnswer.includes('master')) {
            changes = 'Adjusted complex work types to require senior-level skills';
            modifiedWorkTypes = modifiedWorkTypes.map(wt => {
                if (wt.duration > 180) {
                    return {...wt, skills: ['Senior Technician', ...wt.skills]};
                }
                return wt;
            });
        } else {
            changes = 'Uniform skill level confirmed across team';
        }
    }

    // Question 5: Parts and equipment
    if (questionNumber === 5) {
        if (lowerAnswer.includes('truck stock') || lowerAnswer.includes('inventory') || lowerAnswer.includes('parts')) {
            changes = 'Noted parts dependency - durations adjusted to include parts retrieval time';
            modifiedWorkTypes = modifiedWorkTypes.map(wt => {
                if (wt.name.toLowerCase().includes('repair') || wt.name.toLowerCase().includes('install')) {
                    return {...wt, duration: Math.round(wt.duration * 1.15), skills: [...wt.skills, 'Inventory Management']};
                }
                return wt;
            });
        } else {
            changes = 'Minimal parts requirement - durations optimized for service-focused work';
        }
    }

    // Question 6: Scheduled vs emergency
    if (questionNumber === 6) {
        if (lowerAnswer.includes('mostly emergency') || lowerAnswer.includes('reactive')) {
            changes = 'High emergency volume noted - added more emergency-type work types';
            modifiedWorkTypes = modifiedWorkTypes.map(wt => ({
                ...wt,
                duration: Math.round(wt.duration * 0.9)
            }));
        } else if (lowerAnswer.includes('scheduled') || lowerAnswer.includes('planned') || lowerAnswer.includes('maintenance')) {
            changes = 'Primarily scheduled work - extended durations for thorough service';
            modifiedWorkTypes = modifiedWorkTypes.map(wt => {
                if (!wt.name.toLowerCase().includes('emergency')) {
                    return {...wt, duration: Math.round(wt.duration * 1.1)};
                }
                return wt;
            });
        } else {
            changes = 'Balanced mix of scheduled and emergency work confirmed';
        }
    }

    // Question 7: Seasonal variations
    if (questionNumber === 7) {
        if (lowerAnswer.includes('season') || lowerAnswer.includes('winter') || lowerAnswer.includes('summer')) {
            changes = 'Added seasonal work types to capture peak demand periods';
            modifiedWorkTypes.push({
                name: 'Seasonal Preparation',
                duration: 120,
                skills: modifiedWorkTypes[0].skills.slice(0, 2),
                description: 'Pre-season inspection and preparation service'
            });
        } else if (lowerAnswer.includes('special') || lowerAnswer.includes('custom')) {
            changes = 'Added custom service work type for special requests';
            modifiedWorkTypes.push({
                name: 'Custom Service',
                duration: 180,
                skills: [...modifiedWorkTypes[0].skills, 'Project Management'],
                description: 'Customized service for unique customer requirements'
            });
        } else {
            changes = 'Work type mix is complete and covers standard service offerings';
        }
    }

    if (!changes) {
        changes = `Reviewed answer for question ${questionNumber} - work types remain appropriate`;
    }

    return {
        workTypes: modifiedWorkTypes,
        changes: changes
    };
}

// ============================================================================
// ROUTES
// ============================================================================

// Serve the HTML file at root
app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'fs-data-designer-ui.html'));
});

// ============================================================================
// HELPER FUNCTIONS - HTML Content Extraction
// ============================================================================

// Extract service/product content from HTML with intelligent section targeting
function extractServicesFromHTML(html, url) {
    // Remove scripts and styles first
    let cleanHtml = html.replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
                        .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, '');

    // NEW: Look for sections that mention "services" or "products"
    // Match sections/divs/navs and their content
    const sectionPattern = /<(div|section|nav|footer)[^>]*>(.*?)<\/\1>/gis;
    const matches = [...cleanHtml.matchAll(sectionPattern)];

    let servicesList = [];

    for (const match of matches) {
        const sectionContent = match[2];
        const sectionText = sectionContent.replace(/<[^>]+>/g, ' ').toLowerCase();

        // Check if this section mentions services/products
        if (sectionText.includes('service') || sectionText.includes('product') ||
            sectionText.includes('what we do') || sectionText.includes('solutions')) {

            // Extract links and list items from this section
            const linkPattern = /<a[^>]*>(.*?)<\/a>/gi;
            const listPattern = /<li[^>]*>(.*?)<\/li>/gi;

            const links = [...sectionContent.matchAll(linkPattern)];
            const listItems = [...sectionContent.matchAll(listPattern)];

            links.forEach(link => {
                const text = link[1].replace(/<[^>]+>/g, ' ').trim();
                if (text.length > 3 && text.length < 100) {
                    servicesList.push(text);
                }
            });

            listItems.forEach(item => {
                const text = item[1].replace(/<[^>]+>/g, ' ').trim();
                if (text.length > 3 && text.length < 100) {
                    servicesList.push(text);
                }
            });
        }
    }

    // If we found services, format them nicely
    if (servicesList.length > 0) {
        const uniqueServices = [...new Set(servicesList)]; // Remove duplicates
        const formattedList = uniqueServices.join('\n');
        console.log(`✅ Extracted ${uniqueServices.length} unique services from ${url}`);
        return `Services offered by ${url}:\n${formattedList}`;
    }

    // Fallback to targeted extraction if no structured services found
    const servicePatterns = [
        // Match divs/sections with service-related ids/classes
        /<(?:div|section)[^>]*(?:id|class)="[^"]*(?:service|product|offering|solution|what-we-do)[^"]*"[^>]*>(.*?)<\/(?:div|section)>/gis,
        // Match headings with service keywords and their following content
        /<h[123][^>]*>.*?(?:service|product|offering|solution|what we do).*?<\/h[123]>(.*?)(?=<h[123]|$)/gis
    ];

    let serviceContent = '';

    // Try each pattern
    for (const pattern of servicePatterns) {
        const matches = [...cleanHtml.matchAll(pattern)];
        if (matches.length > 0) {
            matches.forEach(match => {
                serviceContent += match[1] + '\n\n';
            });
        }
    }

    // If we found service-specific content, use it
    if (serviceContent.length > 200) {
        const text = serviceContent
            .replace(/<[^>]+>/g, ' ')
            .replace(/\s+/g, ' ')
            .trim()
            .substring(0, 5000);

        console.log(`✅ Extracted ${text.length} chars of targeted service content from ${url}`);
        return `Services and products from ${url}:\n${text}`;
    }

    // Final fallback: original approach
    const text = cleanHtml
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .substring(0, 5000);

    console.log(`⚠️  No service sections found, using general content (${text.length} chars) from ${url}`);
    return `Website content from ${url}:\n${text}`;
}

// Fetch website content with automatic subpage scraping for better service discovery
async function fetchWebsiteContent(url) {
    const baseUrl = new URL(url);
    const pages = [
        url, // Homepage first
        `${baseUrl.origin}/services`,
        `${baseUrl.origin}/services.html`,
        `${baseUrl.origin}/products`,
        `${baseUrl.origin}/what-we-do`,
        `${baseUrl.origin}/solutions`
    ];

    let combinedContent = '';
    let homepageContent = '';

    for (const pageUrl of pages) {
        try {
            const response = await axios.get(pageUrl, {
                timeout: 30000, // Increased to 30 seconds
                headers: {
                    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
                }
            });

            const extracted = extractServicesFromHTML(response.data, pageUrl);

            // Track homepage content separately
            if (pageUrl === url) {
                homepageContent = extracted;
                combinedContent += extracted + '\n\n';
                console.log(`✅ Scraped homepage ${pageUrl}: ${extracted.length} chars`);

                // If we got rich content from homepage (>1000 chars), we're good
                if (extracted.length > 1000) {
                    console.log(`✅ Homepage has sufficient content (${extracted.length} chars), skipping subpages`);
                    break;
                }
            } else {
                // Subpage content
                combinedContent += extracted + '\n\n';
                console.log(`✅ Scraped subpage ${pageUrl}: ${extracted.length} chars`);
            }
        } catch (error) {
            // Page doesn't exist or failed, continue to next
            if (pageUrl === url) {
                console.log(`❌ Could not fetch homepage ${pageUrl}: ${error.message}`);
            } else {
                console.log(`⚠️  Subpage not available ${pageUrl}`);
            }
        }
    }

    if (!combinedContent || combinedContent.trim().length < 50) {
        // Return minimal info that will trigger user to provide manual description
        throw new Error('Could not extract sufficient content from website. The page may require JavaScript or have blocking mechanisms. Please try entering a business description instead.');
    }

    console.log(`✅ Total content scraped: ${combinedContent.length} chars from ${url}`);
    return combinedContent;
}

// ============================================================================
// ROUTES - Claude API endpoints
// ============================================================================

// Analyze business (from URL or description)
app.post('/api/analyze-business', async (req, res) => {
    const { websiteUrl, businessDescription } = req.body;

    let businessContext = businessDescription;

    // If URL provided, fetch content with automatic subpage scraping
    if (websiteUrl) {
        try {
            businessContext = await fetchWebsiteContent(websiteUrl);
        } catch (error) {
            console.error('Website fetch error:', error.message);
            businessContext = `Could not fetch website content from ${websiteUrl}. Please provide a description of your business.`;
        }
    }

    if (!businessContext || businessContext.trim().length === 0) {
        return res.status(400).json({ error: 'Please provide either a website URL or business description' });
    }

    // MOCK MODE: Use template-based generation
    if (MOCK_MODE) {
        try {
            console.log('🎭 MOCK MODE: Generating work types from templates');
            const analysis = generateMockBusinessAnalysis(businessContext);

            // Store in session for follow-up questions
            req.session.businessContext = businessContext;
            req.session.workTypes = analysis.workTypes;
            req.session.conversationHistory = [];

            console.log(`✅ [MOCK] Analyzed business: ${analysis.industry} - Generated ${analysis.workTypes.length} work types`);

            return res.json(analysis);
        } catch (error) {
            console.error('Mock generation error:', error);
            return res.status(500).json({
                error: 'Failed to generate mock analysis',
                details: error.message
            });
        }
    }

    // REAL MODE: Use Claude API
    try {
        // Initial Claude API call to analyze business and generate work types + territories
        const systemPrompt = `You are a Field Service consultant analyzing a business to design appropriate Work Types and Service Territories.

Work Types are the types of service jobs/visits that field workers perform. Each work type should have:
- Name (clear, specific)
- Duration (in minutes - use your best guess based on typical work)
- dueDateOffset (in minutes - how urgent is this work? Emergency: 240, Urgent: 1440, Standard: 4320, Planned: 10080)
- Required Skills (what competencies/certifications needed)
- Description (when this work is performed)
- trackParts (boolean - should this work type track parts/products?)
- partsRequired (array of product names if trackParts is true, otherwise empty array)

Service Territories define WHERE technicians operate, NOT WHAT services they provide:
- **Geographical territories**: Named after locations (cities, regions, states) - e.g., "San Francisco", "Northern California", "Southwest Region"
- **Functional territories**: Named after specializations when technicians can work anywhere - e.g., "Commercial HVAC Team", "Residential Services", "Emergency Response"
- **Hybrid**: Combination of both - e.g., "San Francisco - Commercial" and "San Francisco - Residential"

IMPORTANT:
- If locations are mentioned (San Francisco, Sacramento), create GEOGRAPHICAL territories named after those locations
- Only create FUNCTIONAL territories if the business has specialized teams that work across all locations
- Do NOT name territories after work types - territories are about WHERE/WHO, not WHAT
- If operating locally/regionally, use geographical territories
- If operating nationally with specialized divisions, use functional territories

Analyze the business context and generate 5-8 realistic work types AND service territories.

Return ONLY valid JSON in this exact format:
{
  "industry": "brief industry classification",
  "businessModel": "brief description of their service model",
  "serviceLocations": ["City/Region 1", "City/Region 2"],
  "workTypes": [
    {
      "name": "Work Type Name",
      "duration": 60,
      "dueDateOffset": 4320,
      "skills": ["Skill 1", "Skill 2"],
      "description": "Brief description of when this work is performed",
      "trackParts": false,
      "partsRequired": []
    }
  ],
  "territories": [
    {
      "name": "Territory Name (MUST be location name like 'Sydney' or team name like 'Emergency Team', NEVER a work type name)",
      "type": "Primary",
      "description": "Brief description of territory coverage"
    }
  ],
  "territoryStrategy": "geographical|functional|hybrid - explain the approach",
  "reasoning": "2-3 sentences explaining why these work types and territories were chosen"
}`;

        const message = await anthropic.messages.create({
            model: 'claude-sonnet-4-20250514',
            max_tokens: 2000,
            system: systemPrompt,
            messages: [{
                role: 'user',
                content: businessContext
            }]
        });

        const responseText = message.content[0].text;
        // Strip markdown code blocks if present
        const jsonText = responseText.replace(/```json\n?|\n?```/g, '').trim();
        const analysis = JSON.parse(jsonText);

        // Store in session for follow-up questions
        req.session.businessContext = businessContext;
        req.session.workTypes = analysis.workTypes;
        req.session.serviceLocations = analysis.serviceLocations || [];
        req.session.territories = analysis.territories || [];
        req.session.territoryStrategy = analysis.territoryStrategy || '';
        req.session.conversationHistory = [{
            role: 'user',
            content: businessContext
        }, {
            role: 'assistant',
            content: responseText
        }];

        console.log(`✅ Analyzed business: ${analysis.industry} - Generated ${analysis.workTypes.length} work types, ${(analysis.territories || []).length} territories`);

        res.json(analysis);
    } catch (error) {
        console.error('Claude API error:', error);
        res.status(500).json({
            error: 'Failed to analyze business',
            details: error.message
        });
    }
});

// Analyze document (PDF, DOCX, TXT)
app.post('/api/analyze-document', upload.single('document'), async (req, res) => {
    if (!req.file) {
        return res.status(400).json({ error: 'No document uploaded' });
    }

    try {
        let documentText = '';
        const fileExtension = path.extname(req.file.originalname).toLowerCase();

        console.log(`📄 Processing ${fileExtension} document: ${req.file.originalname}`);

        // Extract text based on file type
        if (fileExtension === '.pdf') {
            const pdfData = await pdfParse(req.file.buffer);
            documentText = pdfData.text;
        } else if (fileExtension === '.docx' || fileExtension === '.doc') {
            const result = await mammoth.extractRawText({ buffer: req.file.buffer });
            documentText = result.value;
        } else if (fileExtension === '.txt') {
            documentText = req.file.buffer.toString('utf-8');
        } else {
            return res.status(400).json({ error: 'Unsupported file type. Please upload PDF, DOCX, or TXT files.' });
        }

        if (!documentText || documentText.trim().length === 0) {
            return res.status(400).json({ error: 'Could not extract text from document' });
        }

        console.log(`✅ Extracted ${documentText.length} characters from document`);

        // Truncate if too long (keep first 10000 chars)
        if (documentText.length > 10000) {
            documentText = documentText.substring(0, 10000) + '\n\n[Document truncated for analysis...]';
        }

        // Now analyze the document text the same way we analyze website content
        if (MOCK_MODE) {
            const analysis = generateMockBusinessAnalysis(documentText);
            req.session.businessContext = documentText;
            req.session.workTypes = analysis.workTypes;
            req.session.conversationHistory = [];
            console.log(`✅ [MOCK] Analyzed document: ${analysis.industry} - Generated ${analysis.workTypes.length} work types`);
            return res.json(analysis);
        }

        // REAL MODE: Use Claude API
        const systemPrompt = `You are a Field Service consultant analyzing a business document to design appropriate Work Types and Service Territories.

Work Types are the types of service jobs/visits that field workers perform. Each work type should have:
- Name (clear, specific)
- Duration (in minutes - use your best guess based on typical work)
- dueDateOffset (in minutes - how urgent is this work? Emergency: 240, Urgent: 1440, Standard: 4320, Planned: 10080)
- Required Skills (what competencies/certifications needed)
- Description (when this work is performed)
- trackParts (boolean - should this work type track parts/products?)
- partsRequired (array of product names if trackParts is true, otherwise empty array)

Service Territories define WHERE technicians operate, NOT WHAT services they provide:
- **Geographical territories**: Named after locations (cities, regions, states) - e.g., "San Francisco", "Northern California", "Southwest Region"
- **Functional territories**: Named after specializations when technicians can work anywhere - e.g., "Commercial HVAC Team", "Residential Services", "Emergency Response"
- **Hybrid**: Combination of both - e.g., "San Francisco - Commercial" and "San Francisco - Residential"

IMPORTANT:
- If locations are mentioned (San Francisco, Sacramento), create GEOGRAPHICAL territories named after those locations
- Only create FUNCTIONAL territories if the business has specialized teams that work across all locations
- Do NOT name territories after work types - territories are about WHERE/WHO, not WHAT
- If operating locally/regionally, use geographical territories
- If operating nationally with specialized divisions, use functional territories

Analyze the business document and generate 5-8 realistic work types AND service territories.

Return ONLY valid JSON in this exact format:
{
  "industry": "brief industry classification",
  "businessModel": "brief description of their service model",
  "serviceLocations": ["City/Region 1", "City/Region 2"],
  "workTypes": [
    {
      "name": "Work Type Name",
      "duration": 120,
      "dueDateOffset": 4320,
      "skills": ["Skill 1", "Skill 2"],
      "description": "Brief description of when this work is performed",
      "trackParts": true,
      "partsRequired": ["Part A", "Part B"]
    }
  ],
  "territories": [
    {
      "name": "Territory Name",
      "type": "Geographical or Functional",
      "description": "Brief description of coverage area or specialization"
    }
  ],
  "territoryStrategy": "geographical, functional, or hybrid",
  "reasoning": "1-2 sentence explanation of the work types chosen"
}`;

        const userPrompt = `Analyze this business document and generate appropriate work types and service territories:\n\n${documentText}`;

        const message = await anthropic.messages.create({
            model: 'claude-sonnet-4-20250514',
            max_tokens: 4096,
            messages: [{
                role: 'user',
                content: userPrompt
            }],
            system: systemPrompt
        });

        const responseText = message.content[0].text;
        const jsonMatch = responseText.match(/\{[\s\S]*\}/);
        if (!jsonMatch) {
            throw new Error('Could not parse JSON response from Claude');
        }

        const analysis = JSON.parse(jsonMatch[0]);

        // Store in session
        req.session.businessContext = documentText;
        req.session.workTypes = analysis.workTypes;
        req.session.territories = analysis.territories || [];
        req.session.serviceLocations = analysis.serviceLocations || [];
        req.session.conversationHistory = [{
            role: 'user',
            content: userPrompt
        }, {
            role: 'assistant',
            content: responseText
        }];

        console.log(`✅ Analyzed document: ${analysis.industry} - Generated ${analysis.workTypes.length} work types, ${(analysis.territories || []).length} territories`);

        res.json(analysis);
    } catch (error) {
        console.error('Document analysis error:', error);
        res.status(500).json({
            error: 'Failed to analyze document',
            details: error.message
        });
    }
});

// Generate next question based on conversation
app.post('/api/next-question', async (req, res) => {
    const { questionNumber } = req.body;
    const conversationHistory = req.session.conversationHistory || [];
    const workTypes = req.session.workTypes || [];
    const businessContext = req.session.businessContext || '';
    const serviceLocations = req.session.serviceLocations || [];
    const territories = req.session.territories || [];

    if (questionNumber > 10) {
        return res.json({ question: null, complete: true });
    }

    // MOCK MODE: Use predefined questions
    if (MOCK_MODE) {
        const question = generateMockQuestion(questionNumber, workTypes);

        if (!question) {
            return res.json({ question: null, complete: true });
        }

        console.log(`✅ [MOCK] Generated question ${questionNumber}: ${question.substring(0, 50)}...`);
        return res.json({ question });
    }

    // REAL MODE: Use Claude API
    try {
        const systemPrompt = `You are conducting an interview to refine Field Service work types AND service territories for this business:

${businessContext}

Current work types: ${JSON.stringify(workTypes)}
Current territories: ${JSON.stringify(territories)}
Service locations detected: ${JSON.stringify(serviceLocations)}

Focus on 4 key areas:
1. **Work Type Granularity** (PRIMARY): Should work types be broad (Installation, Repair, Maintenance) or more specific (HVAC Installation, Boiler Repair) or highly detailed (HVAC Installation - Carrier Model X)?
2. **Due Date Urgency** (MINIMAL - only ask if unclear from context): How urgent is each type of work? (Emergency: 4hrs, Urgent: 24hrs, Standard: 3 days, Planned: 1 week)
3. **Parts Tracking**: Do any work types need to track specific parts/products required for the job?
4. **Service Territory Design** (NEW): How should service territories be organized - geography-based, lines of business (functional), or both?

Ask question ${questionNumber} of 10. Questions should help determine:
- Questions 1-4: **Granularity level** - Do different equipment types need separate work types? Do brands/models matter? Do site types (hospital vs office) matter? Are there service tiers (basic vs premium)?
- Question 5: **Urgency** - ONLY if not already clear from previous answers. Otherwise skip to parts.
- Questions 6-7: **Parts tracking** - Are parts tracked? What parts are needed? Do different work types need different parts?
- Questions 8-10: **Service Territories** - Are services geography-based or can technicians travel anywhere? If geography-based, how granular (city, region, state)? Do different lines of business need separate territories?

IMPORTANT: Don't ask multiple questions about due date/urgency. If you already understand their response times from previous answers, skip urgency questions entirely.

CRITICAL FORMAT REQUIREMENT:
Every question MUST have three parts in this exact format:

**Question:** [Your question here]

**Why I'm asking:** [1-2 sentences explaining why this matters for Field Service setup and what you're trying to understand]

**Impact:** [1-2 sentences explaining how their answer will affect the work type or territory design]

Example:
**Question:** Do you need separate work types for different HVAC brands like Carrier, Trane, and Lennox?

**Why I'm asking:** Some companies track service separately by manufacturer because technicians specialize in specific brands or warranty requirements differ.

**Impact:** If yes, I'll create brand-specific work types (e.g., "HVAC Repair - Carrier") so you can schedule techs with the right certifications and track warranty work accurately. If no, I'll keep one general "HVAC Repair" work type.`;

        const message = await anthropic.messages.create({
            model: 'claude-sonnet-4-20250514',
            max_tokens: 400,
            system: systemPrompt,
            messages: conversationHistory.concat([{
                role: 'user',
                content: `Generate question ${questionNumber} following the exact format with Question, Why I'm asking, and Impact sections.`
            }])
        });

        const question = message.content[0].text;

        console.log(`✅ Generated question ${questionNumber}: ${question.substring(0, 50)}...`);

        res.json({ question });
    } catch (error) {
        console.error('Claude API error:', error);
        res.status(500).json({
            error: 'Failed to generate question',
            details: error.message
        });
    }
});

// Refine work types based on answer
app.post('/api/refine-worktypes', async (req, res) => {
    const { answer, questionNumber } = req.body;
    const conversationHistory = req.session.conversationHistory || [];
    const currentWorkTypes = req.session.workTypes || [];
    const currentTerritories = req.session.territories || [];
    const businessContext = req.session.businessContext || '';

    if (!answer || answer.trim().length === 0) {
        return res.status(400).json({ error: 'Answer is required' });
    }

    // MOCK MODE: Use rule-based refinements
    if (MOCK_MODE) {
        try {
            const refinement = generateMockRefinement(answer, questionNumber, currentWorkTypes);

            // Update session
            req.session.workTypes = refinement.workTypes;

            console.log(`✅ [MOCK] Refined work types: ${refinement.changes}`);

            return res.json(refinement);
        } catch (error) {
            console.error('Mock refinement error:', error);
            return res.status(500).json({
                error: 'Failed to refine work types in mock mode',
                details: error.message
            });
        }
    }

    // REAL MODE: Use Claude API
    try {
        // Add user answer to history
        conversationHistory.push({
            role: 'user',
            content: answer
        });

        const systemPrompt = `You are refining Field Service work types AND service territories for this business:

${businessContext}

Current work types: ${JSON.stringify(currentWorkTypes)}
Current territories: ${JSON.stringify(currentTerritories)}

The user just answered question ${questionNumber}: "${answer}"

Focus on 4 areas:
1. **Work Type Granularity**: Should work types split by equipment type? By brand/model? By site type?
2. **Due Date Offset** (in minutes): Emergency: 240, Urgent: 1440, Standard: 4320, Planned: 10080
3. **Parts Tracking**: Set trackParts to true and populate partsRequired array with realistic product names
4. **Territory Refinement**: Should territories be adjusted based on this answer? Split, merge, or add territories?

Based on this answer, refine the work types AND territories. You can:
- Split work types if granularity needs to be more detailed (e.g., "HVAC Repair" → "HVAC Repair - Carrier", "HVAC Repair - Trane")
- Merge work types if granularity should be broader
- Adjust dueDateOffset based on urgency level discussed
- Set trackParts to true and add realistic partsRequired if parts tracking was confirmed
- Modify durations (but don't ask about duration - use best guess)
- Add/remove skills based on specialization needed
- Update descriptions
- For territories: Split geographical territories into smaller regions, merge territories, add functional territories based on work type specialization, or adjust names/descriptions

Each work type must have: name, duration, dueDateOffset, skills, description, trackParts, partsRequired
Each territory must have: name, type, description

Return ONLY valid JSON:
{
  "workTypes": [...updated work types array with all fields...],
  "territories": [...updated territories array...],
  "changes": "Brief explanation of what you changed and why"
}`;

        const message = await anthropic.messages.create({
            model: 'claude-sonnet-4-20250514',
            max_tokens: 2000,
            system: systemPrompt,
            messages: conversationHistory
        });

        const responseText = message.content[0].text;
        // Strip markdown code blocks if present
        const jsonText = responseText.replace(/```json\n?|\n?```/g, '').trim();
        const refinement = JSON.parse(jsonText);

        // Update session
        req.session.workTypes = refinement.workTypes;
        if (refinement.territories) {
            req.session.territories = refinement.territories;
        }
        conversationHistory.push({
            role: 'assistant',
            content: responseText
        });
        req.session.conversationHistory = conversationHistory;

        console.log(`✅ Refined: ${refinement.changes}`);

        res.json(refinement);
    } catch (error) {
        console.error('Claude API error:', error);
        res.status(500).json({
            error: 'Failed to refine work types',
            details: error.message
        });
    }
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
            // Create WorkType
            const response = await axios.post(
                `${instanceUrl}/services/data/v60.0/sobjects/WorkType`,
                {
                    Name: wt.workType,
                    EstimatedDuration: parseInt(wt.duration) || 60,
                    DurationType: 'Minutes',
                    FSL__Due_Date_Offset__c: parseInt(wt.dueDateOffset) || 4320
                },
                {
                    headers: {
                        'Authorization': `Bearer ${accessToken}`,
                        'Content-Type': 'application/json'
                    }
                }
            );

            const workTypeId = response.data.id;
            console.log(`✅ Created WorkType: ${wt.workType} (${workTypeId})`);

            // Create Products and ProductsRequired if trackParts is true
            const createdProducts = [];
            if (wt.trackParts && Array.isArray(wt.partsRequired) && wt.partsRequired.length > 0) {
                for (const partName of wt.partsRequired) {
                    try {
                        const productResponse = await axios.post(
                            `${instanceUrl}/services/data/v60.0/sobjects/Product2`,
                            {
                                Name: partName,
                                IsActive: true,
                                ProductCode: partName.replace(/\s+/g, '_').toUpperCase()
                            },
                            {
                                headers: {
                                    'Authorization': `Bearer ${accessToken}`,
                                    'Content-Type': 'application/json'
                                }
                            }
                        );

                        const productId = productResponse.data.id;
                        console.log(`  ✅ Created Product: ${partName} (${productId})`);

                        // Create ProductRequired junction
                        const productRequiredResponse = await axios.post(
                            `${instanceUrl}/services/data/v60.0/sobjects/ProductRequired`,
                            {
                                ParentRecordId: workTypeId,
                                Product2Id: productId,
                                QuantityRequired: 1
                            },
                            {
                                headers: {
                                    'Authorization': `Bearer ${accessToken}`,
                                    'Content-Type': 'application/json'
                                }
                            }
                        );

                        console.log(`  ✅ Linked Product to WorkType: ${partName}`);
                        createdProducts.push(partName);
                    } catch (productError) {
                        console.error(`  ❌ Failed to create product ${partName}:`, productError.response?.data?.[0]?.message || productError.message);
                    }
                }
            }

            results.push({
                name: wt.workType,
                success: true,
                id: workTypeId,
                products: createdProducts
            });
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
                            DurationType: 'Minutes',
                            FSL__Due_Date_Offset__c: parseInt(wt.dueDateOffset) || 4320
                        },
                        {
                            headers: {
                                'Authorization': `Bearer ${accessToken}`,
                                'Content-Type': 'application/json'
                            }
                        }
                    );

                    const workTypeId = retryResponse.data.id;
                    console.log(`✅ Created WorkType: ${wt.workType} (${workTypeId})`);

                    // Create Products and ProductsRequired if trackParts is true (retry path)
                    const createdProducts = [];
                    if (wt.trackParts && Array.isArray(wt.partsRequired) && wt.partsRequired.length > 0) {
                        for (const partName of wt.partsRequired) {
                            try {
                                const productResponse = await axios.post(
                                    `${instanceUrl}/services/data/v60.0/sobjects/Product2`,
                                    {
                                        Name: partName,
                                        IsActive: true,
                                        ProductCode: partName.replace(/\s+/g, '_').toUpperCase()
                                    },
                                    {
                                        headers: {
                                            'Authorization': `Bearer ${accessToken}`,
                                            'Content-Type': 'application/json'
                                        }
                                    }
                                );

                                const productId = productResponse.data.id;
                                const productRequiredResponse = await axios.post(
                                    `${instanceUrl}/services/data/v60.0/sobjects/ProductRequired`,
                                    {
                                        ParentRecordId: workTypeId,
                                        Product2Id: productId,
                                        QuantityRequired: 1
                                    },
                                    {
                                        headers: {
                                            'Authorization': `Bearer ${accessToken}`,
                                            'Content-Type': 'application/json'
                                        }
                                    }
                                );
                                createdProducts.push(partName);
                            } catch (productError) {
                                console.error(`  ❌ Failed to create product ${partName}:`, productError.response?.data?.[0]?.message || productError.message);
                            }
                        }
                    }

                    results.push({
                        name: wt.workType,
                        success: true,
                        id: workTypeId,
                        products: createdProducts
                    });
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

// Generate service territories based on conversation
app.post('/api/generate-territories', async (req, res) => {
    const conversationHistory = req.session.conversationHistory || [];
    const businessContext = req.session.businessContext || '';
    const serviceLocations = req.session.serviceLocations || [];
    const workTypes = req.session.workTypes || [];

    // MOCK MODE: Generate simple territories
    if (MOCK_MODE) {
        const territories = serviceLocations.length > 0
            ? serviceLocations.map(loc => ({ name: loc, type: 'Primary' }))
            : [{ name: 'Central Region', type: 'Primary' }];

        return res.json({
            territories,
            reasoning: 'Generated geographical territories based on service locations.'
        });
    }

    // REAL MODE: Use Claude API to analyze conversation and generate territories
    try {
        const systemPrompt = `You are designing Service Territories for a Field Service organization.

Business context: ${businessContext}
Service locations detected: ${JSON.stringify(serviceLocations)}
Work types: ${JSON.stringify(workTypes.map(wt => wt.name))}

Based on the entire conversation, determine:
1. Should territories be **geographical** (city/region-based), **functional** (lines of business), or **both**?
2. What level of granularity? (city, region, state, by work type specialization?)
3. What should each territory be named?

Return ONLY valid JSON:
{
  "territories": [
    {
      "name": "Territory Name",
      "type": "Primary|Secondary",
      "description": "Brief description of what this territory covers"
    }
  ],
  "reasoning": "2-3 sentences explaining the territory design strategy"
}`;

        const message = await anthropic.messages.create({
            model: 'claude-sonnet-4-20250514',
            max_tokens: 2000,
            system: systemPrompt,
            messages: conversationHistory
        });

        const responseText = message.content[0].text;
        const jsonText = responseText.replace(/```json\n?|\n?```/g, '').trim();
        const territoryData = JSON.parse(jsonText);

        // Store territories in session
        req.session.territories = territoryData.territories;

        console.log(`✅ Generated ${territoryData.territories.length} service territories`);

        res.json(territoryData);
    } catch (error) {
        console.error('Territory generation error:', error);
        res.status(500).json({
            error: 'Failed to generate territories',
            details: error.message
        });
    }
});

// Create service territories in Salesforce
app.post('/api/create-territories', async (req, res) => {
    const { territories } = req.body;
    let accessToken = req.session.accessToken;
    const instanceUrl = req.session.instanceUrl;

    if (!accessToken) {
        return res.status(401).json({
            error: 'Not authenticated',
            needsAuth: true
        });
    }

    const results = [];

    // First, check if Operating Hours exists, create if not
    let operatingHoursId;
    try {
        const ohQuery = await axios.get(
            `${instanceUrl}/services/data/v60.0/query?q=${encodeURIComponent("SELECT Id FROM OperatingHours WHERE Name='Default' LIMIT 1")}`,
            {
                headers: {
                    'Authorization': `Bearer ${accessToken}`,
                    'Content-Type': 'application/json'
                }
            }
        );

        if (ohQuery.data.totalSize > 0) {
            operatingHoursId = ohQuery.data.records[0].Id;
            console.log(`✅ Found existing Operating Hours: ${operatingHoursId}`);
        } else {
            // Create default Operating Hours
            const ohResponse = await axios.post(
                `${instanceUrl}/services/data/v60.0/sobjects/OperatingHours`,
                {
                    Name: 'Default',
                    TimeZone: 'America/Los_Angeles'
                },
                {
                    headers: {
                        'Authorization': `Bearer ${accessToken}`,
                        'Content-Type': 'application/json'
                    }
                }
            );
            operatingHoursId = ohResponse.data.id;
            console.log(`✅ Created Operating Hours: ${operatingHoursId}`);
        }
    } catch (error) {
        console.error('Operating Hours error:', error.response?.data || error.message);
        return res.status(500).json({
            error: 'Failed to create/find Operating Hours',
            details: error.response?.data?.[0]?.message || error.message
        });
    }

    // Create territories
    for (const territory of territories) {
        try {
            const response = await axios.post(
                `${instanceUrl}/services/data/v60.0/sobjects/ServiceTerritory`,
                {
                    Name: territory.name,
                    Description: territory.description,
                    OperatingHoursId: operatingHoursId,
                    IsActive: true
                },
                {
                    headers: {
                        'Authorization': `Bearer ${accessToken}`,
                        'Content-Type': 'application/json'
                    }
                }
            );

            results.push({
                name: territory.name,
                success: true,
                id: response.data.id
            });

            console.log(`✅ Created Service Territory: ${territory.name} (${response.data.id})`);
        } catch (error) {
            // If token expired, try to refresh once
            if (error.response?.status === 401 && req.session.refreshToken) {
                try {
                    console.log('🔄 Access token expired, attempting refresh...');
                    accessToken = await refreshAccessToken(req);

                    // Retry
                    const retryResponse = await axios.post(
                        `${instanceUrl}/services/data/v60.0/sobjects/ServiceTerritory`,
                        {
                            Name: territory.name,
                            Description: territory.description,
                            OperatingHoursId: operatingHoursId,
                            IsActive: true
                        },
                        {
                            headers: {
                                'Authorization': `Bearer ${accessToken}`,
                                'Content-Type': 'application/json'
                            }
                        }
                    );

                    results.push({
                        name: territory.name,
                        success: true,
                        id: retryResponse.data.id
                    });

                    console.log(`✅ Created Service Territory: ${territory.name} (${retryResponse.data.id})`);
                } catch (retryError) {
                    const errorMessage = retryError.response?.data?.[0]?.message || retryError.message;
                    results.push({
                        name: territory.name,
                        success: false,
                        error: errorMessage
                    });
                    console.error(`❌ Failed to create ${territory.name}:`, errorMessage);
                }
            } else {
                const errorMessage = error.response?.data?.[0]?.message || error.message;
                results.push({
                    name: territory.name,
                    success: false,
                    error: errorMessage
                });
                console.error(`❌ Failed to create ${territory.name}:`, errorMessage);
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

app.listen(PORT, '0.0.0.0', () => {
    console.log('\x1b[32m%s\x1b[0m', `✅ FS Data Designer server running on port ${PORT}`);
    console.log('📝 Connected App Configuration:');
    console.log(`   Client ID: ${SF_CLIENT_ID.substring(0, 20)}...`);
    console.log(`   Redirect URI: ${SF_REDIRECT_URI}`);

    if (MOCK_MODE) {
        console.log('\x1b[33m%s\x1b[0m', '\n🎭 RUNNING IN MOCK MODE');
        console.log('   AI responses are template-based (no API calls)');
        console.log('   Perfect for demos and testing');
        console.log('   Set ANTHROPIC_API_KEY to enable real AI\n');
    } else {
        console.log('\x1b[36m%s\x1b[0m', '\n🤖 AI MODE ENABLED');
        console.log('   Using Claude API for intelligent analysis\n');
    }
});
