// api/index.js
// Node.js service to fetch runway data from AirportDB.io and enrich airport data
// Adapted for Vercel Serverless Functions

const express = require('express');
const path = require('path');
const axios = require('axios');
const NodeCache = require('node-cache');
const dotenv = require('dotenv');
const cors = require('cors');
// Static require ensures Vercel/NFT bundles the file correctly
const MISSING_AIRPORTS = require('./utils/missing-airports.json');
const ivaoService = require('./utils/ivao-service');



dotenv.config();

const app = express();
const cache = new NodeCache({ stdTTL: 3600 }); // Cache for 1 hour

// Enable CORS for frontend dev servers
app.use(cors({
    origin: ['http://localhost:3001', 'http://localhost:3000', 'http://localhost:3002', 'https://aip.ma.ivao.aero'],
    credentials: true,
    optionsSuccessStatus: 200
}));

// Serve static files from React app (Plesk deployment)
app.use(express.static(path.join(__dirname, '../eaip-frontend/build')));

// Configuration
const AIRPORT_DB_TOKEN = process.env.AIRPORT_DB_TOKEN || 'YOUR_DEFAULT_TOKEN';
const AIRPORT_DB_URL = 'https://airportdb.io/api/v1/airport';

// Morocco (MA) and Southern Territories (EH) ICAO codes
const MOROCCAN_AIRPORTS = [
    'GMMN', 'GMMX', 'GMFF', 'GMTT', 'GMAD', 'GMME', 'GMFO', 'GMMZ', 'GMMI', 'GMMW',
    'GMTA', 'GMFK', 'GMAT', 'GMTN', 'GMMY', 'GMMD', 'GMFB', 'GMFM', 'GMMB', 'GMAG',
    'GMFI', 'GMSL', 'GMAZ', 'GMFA', 'GMMO', 'GMFZ', 'GMAA', 'GMMT',
    'GMML', 'GMMH', 'GMMA'
];

/**
 * Fetch single airport runway data from AirportDB.io or local fallback
 */
async function fetchAirportRunways(icaoCode) {
    icaoCode = icaoCode.toUpperCase();

    // Check cache first
    const cached = cache.get(icaoCode);
    if (cached) {
        console.log(`✓ Cache hit for ${icaoCode}`);
        return cached;
    }

    // Check local fallback
    if (MISSING_AIRPORTS[icaoCode]) {
        console.log(`📍 ${icaoCode} missing from API — using local fallback`);
        const fallback = MISSING_AIRPORTS[icaoCode];

        const runways = (fallback.runways || []).map(rwy => ({
            identifier: `${rwy.le_ident}/${rwy.he_ident}`,
            length_m: rwy.length_ft ? Math.round(rwy.length_ft * 0.3048) : null,
            length_ft: rwy.length_ft || null,
            width_m: rwy.width_ft ? Math.round(rwy.width_ft * 0.3048) : null,
            width_ft: rwy.width_ft || null,
            surface: rwy.surface || 'Unknown',
            lighting: rwy.lighted || false,
            closed: rwy.closed || false,
            le_ident: rwy.le_ident,
            he_ident: rwy.he_ident,
            le_heading: rwy.le_heading || null,
            he_heading: rwy.he_heading || null,
            le_elevation_ft: rwy.le_elevation_ft || null,
            he_elevation_ft: rwy.he_elevation_ft || null,
            le_ils: rwy.le_ils || null,
            he_ils: rwy.he_ils || null
        }));

        const freqs = (fallback.freqs || []).reduce((acc, freq) => {
            const type = (freq.type || 'other').toLowerCase();
            if (!acc[type]) acc[type] = [];
            acc[type].push(freq.frequency_mhz || freq.frequency);
            return acc;
        }, {});

        const enrichedFallback = {
            icao: fallback.icao,
            iata: fallback.iata || null,
            name: fallback.name,
            city: fallback.city || null,
            country: fallback.country || 'MA',
            latitude: fallback.latitude_deg,
            longitude: fallback.longitude_deg,
            elevation_ft: fallback.elevation_ft,
            elevation_m: fallback.elevation_ft ? Math.round(fallback.elevation_ft * 0.3048) : null,
            type: fallback.type,
            scheduled_service: fallback.scheduled_service === 'yes',
            runways,
            frequencies: {
                tower: freqs.twr ? freqs.twr[0] : null,
                ground: freqs.gnd ? freqs.gnd[0] : null,
                approach: freqs.app ? freqs.app[0] : null,
                atis: freqs.atis ? freqs.atis[0] : null,
                unicom: freqs.unicom ? freqs.unicom[0] : null,
                all_frequencies: fallback.freqs || []
            },
            navaids: fallback.navaids || [],
            wikipedia_link: fallback.wikipedia_link || null,
            home_link: fallback.home_link || null
        };

        cache.set(icaoCode, enrichedFallback);
        return enrichedFallback;
    }

    // Fetch from AirportDB API
    try {
        const url = `${AIRPORT_DB_URL}/${icaoCode}?apiToken=${AIRPORT_DB_TOKEN}`;
        const response = await axios.get(url, { timeout: 15000, headers: { 'User-Agent': 'vAIP-Morocco/1.0' } });
        const airportData = response.data;

        // Extract runways
        const runways = airportData.runways ? airportData.runways.map(rwy => ({
            identifier: `${rwy.le_ident}/${rwy.he_ident}`,
            length_m: rwy.length_ft ? Math.round(parseInt(rwy.length_ft) * 0.3048) : null,
            length_ft: parseInt(rwy.length_ft),
            width_m: rwy.width_ft ? Math.round(parseInt(rwy.width_ft) * 0.3048) : null,
            width_ft: parseInt(rwy.width_ft),
            surface: rwy.surface === 'ASP' ? 'Asphalt' : rwy.surface === 'CON' ? 'Concrete' : rwy.surface,
            lighting: rwy.lighted === '1',
            closed: rwy.closed === '1',
            le_ident: rwy.le_ident,
            he_ident: rwy.he_ident,
            le_heading: rwy.le_heading_degT,
            he_heading: rwy.he_heading_degT,
            le_elevation_ft: rwy.le_elevation_ft,
            he_elevation_ft: rwy.he_elevation_ft,
            le_ils: rwy.le_ils || null,
            he_ils: rwy.he_ils || null
        })) : [];

        // Extract frequencies
        const freqs = airportData.freqs ? airportData.freqs.reduce((acc, freq) => {
            const type = freq.type.toLowerCase();
            if (!acc[type]) acc[type] = [];
            acc[type].push(freq.frequency_mhz);
            return acc;
        }, {}) : {};

        const enrichedData = {
            icao: airportData.ident || airportData.icao_code,
            iata: airportData.iata_code || null,
            name: airportData.name || null,
            city: airportData.municipality || null,
            country: 'MA', // Always Morocco - southern airports should not show as EH
            latitude: parseFloat(airportData.latitude_deg),
            longitude: parseFloat(airportData.longitude_deg),
            elevation_ft: parseInt(airportData.elevation_ft),
            elevation_m: airportData.elevation_ft ? Math.round(parseInt(airportData.elevation_ft) * 0.3048) : null,
            type: airportData.type || null,
            scheduled_service: airportData.scheduled_service === 'yes',
            runways,
            frequencies: {
                tower: freqs.twr ? freqs.twr[0] : null,
                ground: freqs.gnd ? freqs.gnd[0] : null,
                approach: freqs.app ? freqs.app[0] : null,
                atis: freqs.atis ? freqs.atis[0] : null,
                unicom: freqs.unicom ? freqs.unicom[0] : null,
                all_frequencies: airportData.freqs || []
            },
            navaids: airportData.navaids || [],
            wikipedia_link: airportData.wikipedia_link || null,
            home_link: airportData.home_link || null
        };

        cache.set(icaoCode, enrichedData);
        console.log(`✓ Fetched and cached ${icaoCode}`);
        return enrichedData;

    } catch (error) {
        // Redundant fallback: Check backup-airports.json
        try {
            // Lazy load backup file to avoid header bloat involved with requiring large JSONs unconditionally
            // However, for Vercel, static imports are better. Let's rely on a static require determined at top or here.
            // Since we want to update the file, we can require it at the top.
            const BACKUP_AIRPORTS = require('./utils/backup-airports.json');

            if (BACKUP_AIRPORTS[icaoCode]) {
                console.warn(`! API Error for ${icaoCode}. Using local BACKUP data.`);
                const backupData = BACKUP_AIRPORTS[icaoCode];
                cache.set(icaoCode, backupData);
                return backupData;
            }
        } catch (backupError) {
            console.error('Backup lookup failed:', backupError.message);
        }

        console.error(`✗ Error fetching ${icaoCode}:`, error.message);
        return {
            icao: icaoCode,
            error: error.message,
            runways: []
        };
    }
}

/**
 * Batch fetch all Moroccan airports including missing ones
 */
async function fetchAllAirports() {
    const cachedData = cache.get('all_airports');
    if (cachedData) {
        console.log('✓ Using cached all_airports data');
        return cachedData;
    }

    console.log(`Fetching data for ${MOROCCAN_AIRPORTS.length} airports...`);

    const results = [];
    for (let i = 0; i < MOROCCAN_AIRPORTS.length; i += 3) {
        const batch = MOROCCAN_AIRPORTS.slice(i, i + 3);
        const batchResults = await Promise.all(batch.map(icao => fetchAirportRunways(icao)));
        results.push(...batchResults);

        if (i + 3 < MOROCCAN_AIRPORTS.length) await new Promise(r => setTimeout(r, 500));
    }

    // Cache all results
    cache.set('all_airports', results);
    console.log(`✓ Fetched all ${results.length} airports`);

    return results;
}

/**
 * API Endpoints
 */
app.get('/api/airport/:icao', async (req, res) => {
    try {
        const airportData = await fetchAirportRunways(req.params.icao);
        res.json({ success: true, data: airportData });
    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

app.get('/api/airports', async (req, res) => {
    try {
        const airports = await fetchAllAirports();
        res.json({ success: true, count: airports.length, data: airports });
    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

// IVAO API Endpoints
app.get('/api/ivao/gmmm-ctr', async (req, res) => {
    try {
        const status = await ivaoService.getGMMMCTRStatus();
        res.json({ success: true, data: status });
    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

app.get('/api/ivao/controllers', async (req, res) => {
    try {
        const controllers = await ivaoService.getMoroccanControllers();
        res.json({ success: true, count: controllers.length, data: controllers });
    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

// Mock Flight Data Generator
function generateMockFlights(icao) {
    const airlines = [
        { codeIATA: 'AT', codeICAO: 'RAM', name: 'Royal Air Maroc' },
        { codeIATA: '3O', codeICAO: 'MAC', name: 'Air Arabia Maroc' },
        { codeIATA: 'FR', codeICAO: 'RYR', name: 'Ryanair' },
        { codeIATA: 'TO', codeICAO: 'TVF', name: 'Transavia' },
        { codeIATA: 'AF', codeICAO: 'AFR', name: 'Air France' }
    ];

    const destinations = [
        { icao: 'LFPG', iata: 'CDG', name: 'Paris Charles de Gaulle' },
        { icao: 'LFPO', iata: 'ORY', name: 'Paris Orly' },
        { icao: 'LEMD', iata: 'MAD', name: 'Madrid Barajas' },
        { icao: 'LEBL', iata: 'BCN', name: 'Barcelona El Prat' },
        { icao: 'EGLL', iata: 'LHR', name: 'London Heathrow' },
        { icao: 'EHAM', iata: 'AMS', name: 'Amsterdam Schiphol' },
        { icao: 'OMDB', iata: 'DXB', name: 'Dubai Int\'l' },
        { icao: 'KJFK', iata: 'JFK', name: 'New York JFK' }
    ];

    const flights = [];
    const now = new Date();

    // Generate 5-10 flights
    const numFlights = 5 + Math.floor(Math.random() * 6);

    for (let i = 0; i < numFlights; i++) {
        const airline = airlines[Math.floor(Math.random() * airlines.length)];
        const dest = destinations[Math.floor(Math.random() * destinations.length)];
        const flightNum = 100 + Math.floor(Math.random() * 899);

        // Departure time between now - 1 hour and now + 8 hours
        const depTime = new Date(now.getTime() + (Math.random() * 9 * 60 * 60 * 1000) - (1 * 60 * 60 * 1000));
        const durationMins = 90 + Math.floor(Math.random() * 180);
        const arrTime = new Date(depTime.getTime() + durationMins * 60000);

        let status = 'scheduled';
        const minutesUntilDep = (depTime - now) / 60000;

        if (minutesUntilDep < -10) status = 'departed';
        else if (minutesUntilDep < 30) status = 'boarding';
        else if (minutesUntilDep < 0) status = 'closed';

        flights.push({
            id: `${icao}-${i}-${Date.now()}`,
            flightNumber: `${airline.codeIATA} ${flightNum}`,
            callsignIATA: `${airline.codeIATA}${flightNum}`,
            callsignICAO: `${airline.codeICAO}${flightNum}`,
            airline: {
                codeIATA: airline.codeIATA,
                codeICAO: airline.codeICAO,
                name: airline.name,
                logoUrl: null // Placeholder
            },
            origin: { icao: icao, iata: 'XXX', name: 'Origin Airport' }, // In a real app we'd look this up
            destination: dest,
            departure: {
                scheduled: depTime.toISOString()
            },
            arrival: {
                scheduled: arrTime.toISOString()
            },
            aircraft: {
                type: Math.random() > 0.5 ? 'B738' : 'A320',
                wakeTurbulence: 'M'
            },
            status: status,
            route: 'DCT',
            distance: Math.floor(Math.random() * 1000) + 200
        });
    }

    return flights.sort((a, b) => new Date(a.departure.scheduled) - new Date(b.departure.scheduled));
}

// Flight API Endpoints
app.get('/api/flights/:icao', (req, res) => {
    try {
        const { icao } = req.params;
        const upperIcao = icao.toUpperCase();

        // 1. Try to load from local JSON file
        try {
            // Note: In Vercel, we need to be careful with dynamic paths, but for local this works fine.
            // For production/Vercel, we might need to pre-load these or use path.join with __dirname
            const schedulePath = `./data/schedules/${upperIcao}.json`;
            // Check if file exists (sync is fine for startup/low load prototype)
            // But we'll try-catch the require/read
            const flightData = require(schedulePath);

            // Adjust dates to be today/tomorrow relative to now so data doesn't go stale
            const today = new Date();
            const adjustedFlights = flightData.map((f, index) => {
                // Simple logic: Keep time, update date to today or tomorrow
                const originalDep = new Date(f.departure.scheduled);
                const newDep = new Date(today);
                newDep.setHours(originalDep.getHours(), originalDep.getMinutes(), 0, 0);

                // If original was heavily in future, maybe push to tomorrow
                // For now, let's just make them relative to "today" + random offset to spread them out?
                // Actually, USER will provide valid ISO strings ideally.
                // BUT, to make life easy, let's trust the user provided recent dates OR
                // if the dates are old, we might want to auto-bump them. 
                // Let's just return raw data for now, user said "I'll fill them".
                return {
                    ...f,
                    id: `${upperIcao}-MANUAL-${index}`
                };
            });

            console.log(`✓ Serving manual schedule for ${upperIcao}`);
            return res.json({ success: true, source: 'manual', data: adjustedFlights });

        } catch (fileErr) {
            // File not found or invalid, fall back to generator
            // console.warn(`No manual schedule for ${upperIcao}, using generator.`);
        }

        const flights = generateMockFlights(upperIcao);
        res.json({ success: true, source: 'generated', data: flights });
    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

app.get('/api/health', (req, res) => {
    res.json({ success: true, message: 'Airport service is running', cacheStats: cache.getStats() });
});

app.get('/api/debug', (req, res) => {
    res.json({
        success: true,
        env: process.env.NODE_ENV,
        hasToken: !!process.env.AIRPORT_DB_TOKEN,
        nodeVersion: process.version
    });
});

/**
 * Fetch METAR data from Aviation Weather Center
 */
async function fetchMetar(icaoCode) {
    // Check cache first (short TTL for weather)
    const cacheKey = `metar_${icaoCode}`;
    const cached = cache.get(cacheKey);
    if (cached) {
        return cached;
    }

    try {
        const url = `https://aviationweather.gov/api/data/metar?ids=${icaoCode}&format=json`;
        console.log(`Fetching METAR for ${icaoCode} from ${url}`);
        const response = await axios.get(url, {
            timeout: 8000, // Increased timeout
            headers: { 'User-Agent': 'vAIP-Morocco/1.0 (contact@example.com)' }
        });

        const data = response.data && response.data.length > 0 ? response.data[0] : null;

        if (data) {
            console.log(`✓ METAR fetched for ${icaoCode}`);
            cache.set(cacheKey, data, 300); // Cache for 5 minutes
        } else {
            console.warn(`! No METAR data found for ${icaoCode}`);
        }
        return data;
    } catch (error) {
        console.error(`✗ Error fetching METAR for ${icaoCode}:`, error.message);
        if (error.response) {
            console.error(`Status: ${error.response.status}, Data: ${JSON.stringify(error.response.data)}`);
        }
        return null;
    }
}

app.get('/api/metar/:icao', async (req, res) => {
    try {
        const data = await fetchMetar(req.params.icao);
        res.json({ success: true, data });
    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

app.post('/api/cache/clear', (req, res) => {
    cache.flushAll();
    res.json({ success: true, message: 'Cache cleared' });
});

// Catch-all to serve React app for non-API routes
app.get('*', (req, res) => {
    if (!req.path.startsWith('/api')) {
        res.sendFile(path.join(__dirname, '../eaip-frontend/build', 'index.html'));
    } else {
        res.status(404).json({ success: false, error: 'Endpoint not found' });
    }
});

app.use((err, req, res, next) => {
    console.error('Unhandled error:', err);
    res.status(500).json({ success: false, error: 'Internal server error' });
});

// For local testing, can still run this file directly if needed, but for Vercel exports are key
if (process.env.NODE_ENV !== 'production') {
    const PORT = process.env.PORT || 3001;
    // Only listen if this file is run directly
    if (require.main === module) {
        app.listen(PORT, () => {
            console.log(`\n🛫 vAIP Morocco Airport Service (Local)`);
            console.log(`Server running on http://localhost:${PORT}`);
        });
    }
}

// Export the app for Vercel
module.exports = app;
