/**
 * Adds people who tick the "style tips by email" box to Adria's Flodesk list.
 * Off unless FLODESK_API_KEY is set. A Flodesk problem is logged and never
 * breaks a booking; the admin notification also says who asked to join.
 */
const logger = require('../logger');

const API = 'https://api.flodesk.com/v1';
const SEGMENT_NAME = 'Website opt-ins';
const TIMEOUT_MS = 10000;

let segmentId = null;

const isConfigured = () => Boolean((process.env.FLODESK_API_KEY || '').trim());

async function request(path, body) {
    const key = process.env.FLODESK_API_KEY.trim();
    const response = await fetch(`${API}${path}`, {
        method: body ? 'POST' : 'GET',
        headers: {
            Authorization: `Basic ${Buffer.from(`${key}:`).toString('base64')}`,
            'Content-Type': 'application/json',
            'User-Agent': 'website-signup/1.0'
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(TIMEOUT_MS)
    });
    if (!response.ok) throw new Error(`Flodesk answered ${response.status} for ${path}`);
    return response.json();
}

// Looked up by name so nobody has to find or copy a segment id.
async function findSegment() {
    if (segmentId) return segmentId;
    let page = 1, totalPages = 1;
    do {
        const result = await request(`/segments?page=${page}&per_page=100`);
        const match = (result.data || []).find((s) => s.name.trim().toLowerCase() === SEGMENT_NAME.toLowerCase());
        if (match) {
            segmentId = match.id;
            return segmentId;
        }
        totalPages = (result.meta && result.meta.total_pages) || 1;
        page += 1;
    } while (page <= totalPages);
    return null;
}

// Only call this for someone who ticked the box. Resolves to true when they were added.
async function addSubscriber({ name, email, ip }) {
    if (!isConfigured()) {
        logger.warn('FLODESK_API_KEY not set: email list signup skipped.');
        return false;
    }
    try {
        const segment = await findSegment();
        if (!segment) logger.warn(`Flodesk segment "${SEGMENT_NAME}" not found: adding without a segment.`);
        const [firstName, ...rest] = name.trim().split(/\s+/);
        await request('/subscribers', {
            email,
            first_name: firstName,
            ...(rest.length && { last_name: rest.join(' ') }),
            ...(segment && { segment_ids: [segment] }),
            optin_ip: ip,
            optin_timestamp: new Date().toISOString()
        });
        logger.info('Flodesk: subscriber added.');
        return true;
    } catch (err) {
        logger.error(`Flodesk signup failed: ${err.message}`);
        return false;
    }
}

// Startup check, so a wrong key or missing segment shows in the logs right away.
async function checkConnection() {
    if (!isConfigured()) {
        logger.warn('FLODESK_API_KEY not set. Email list signups from the forms are disabled.');
        return;
    }
    try {
        logger.info(await findSegment()
            ? `Flodesk connected; segment "${SEGMENT_NAME}" found.`
            : `Flodesk connected, but segment "${SEGMENT_NAME}" does not exist yet.`);
    } catch (err) {
        logger.error(`Flodesk connection check failed: ${err.message}`);
    }
}

module.exports = { addSubscriber, checkConnection };
