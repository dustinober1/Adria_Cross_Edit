const express = require('express');
const { Pool } = require('pg');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const session = require('express-session');
const PgSession = require('connect-pg-simple')(session);
const path = require('path');
const multer = require('multer');
const fs = require('fs');
const rateLimit = require('express-rate-limit');
require('dotenv').config();
const nodemailer = require('nodemailer');
const helmet = require('helmet');
const logger = require('./logger');
const Joi = require('joi');
const { runMigrations } = require('./scripts/migrate');
const passport = require('passport');
const cookieParser = require('cookie-parser');
const configurePassport = require('./config/passport');
const authRoutes = require('./routes/auth');
const { isAuthenticated, createRequireAdmin } = require('./middleware/auth');

const IS_PRODUCTION = process.env.NODE_ENV === 'production';
const SITE_URL = 'https://www.adriacrossedit.com';
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'adria@adriacrossedit.com';
const KNOWN_DEFAULT_ADMIN_PASSWORDS = ['adria2025', 'your_secure_admin_password'];

// ============================================
// Square SDK Configuration
// ============================================
const { Client, Environment } = require('square');

let paymentsApi = null;
let invoicesApi = null;
let customersApi = null;
let checkoutApi = null;
let ordersApi = null;

if (process.env.SQUARE_ACCESS_TOKEN) {
    const squareClient = new Client({
        accessToken: process.env.SQUARE_ACCESS_TOKEN,
        environment: process.env.SQUARE_ENVIRONMENT === 'production'
            ? Environment.Production
            : Environment.Sandbox
    });
    paymentsApi = squareClient.paymentsApi;
    invoicesApi = squareClient.invoicesApi;
    customersApi = squareClient.customersApi;
    checkoutApi = squareClient.checkoutApi;
    ordersApi = squareClient.ordersApi;
    logger.info(`Square SDK initialized in ${process.env.SQUARE_ENVIRONMENT || 'sandbox'} mode`);
} else {
    logger.warn('SQUARE_ACCESS_TOKEN not set. Payment features will be disabled.');
}

// Prices are set here on the server; the browser only sends a service id.
const SERVICE_CATALOG = {
    'closet-edit': { name: 'The Closet Edit - 2 Hours', price: 395 },
    'wardrobe-overhaul': { name: 'Complete Wardrobe Overhaul', price: 1200 },
    'one-event': { name: 'One-Event Styling', price: 250 },
    'color-analysis': { name: 'Color Analysis', price: 200 },
    'personal-shopping': { name: 'Personal Shopping Experience (3-hour minimum)', price: 450 }
};

const app = express();
const port = process.env.PORT || 3000;
app.set('trust proxy', 1);

logger.info(`Server starting in ${process.env.NODE_ENV || 'development'} mode on port ${port}`);

// API docs are a development aid only; never expose the full API map in production.
if (!IS_PRODUCTION) {
    const swaggerJsdoc = require('swagger-jsdoc');
    const swaggerUi = require('swagger-ui-express');
    const swaggerSpec = swaggerJsdoc({
        definition: {
            openapi: '3.0.0',
            info: { title: 'Adria Cross Edit API', version: '1.0.0' },
            servers: [{ url: process.env.BASE_URL || `http://localhost:${port}` }],
        },
        apis: ['./server.js'],
    });
    app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(swaggerSpec));
}

// Security: Enforce Environment Variables
if (!process.env.DATABASE_URL) {
    logger.error('CRITICAL: DATABASE_URL (PostgreSQL) is missing. Exiting.');
    process.exit(1);
}
if (!process.env.SESSION_SECRET) {
    if (IS_PRODUCTION) {
        logger.error('CRITICAL: SESSION_SECRET is missing in production. Exiting.');
        process.exit(1);
    }
    logger.warn('WARNING: SESSION_SECRET is missing. Using insecure default for development.');
}
if (!process.env.ADMIN_PASSWORD || KNOWN_DEFAULT_ADMIN_PASSWORDS.includes(process.env.ADMIN_PASSWORD)) {
    if (IS_PRODUCTION) {
        logger.error('CRITICAL: ADMIN_PASSWORD is missing or set to a publicly known default. Set a new, strong ADMIN_PASSWORD. Exiting.');
        process.exit(1);
    }
    logger.warn('WARNING: ADMIN_PASSWORD is missing or a known default. Set a strong ADMIN_PASSWORD.');
}

const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: process.env.DATABASE_SSL === 'false' ? false : { rejectUnauthorized: false }
});

const requireAdmin = createRequireAdmin(pool);

// Rate Limiting
const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 5,
    skipSuccessfulRequests: true, // only failed attempts count
    message: { error: 'Too many login attempts. Please try again in 15 minutes.' }
});

const appointmentLimiter = rateLimit({
    windowMs: 60 * 60 * 1000,
    max: 10,
    message: { error: 'Too many requests. Please try again later.' }
});

const intakeLimiter = rateLimit({
    windowMs: 60 * 60 * 1000,
    max: 5,
    message: { error: 'Too many submissions. Please try again later.' }
});

const lookupLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 20,
    message: { error: 'Too many requests. Please try again later.' }
});

const paymentLimiter = rateLimit({
    windowMs: 60 * 60 * 1000,
    max: 10,
    message: { error: 'Too many payment requests. Please try again later.' }
});

const globalLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 1000,
    message: { error: 'Too many requests from this IP.' }
});

app.use(globalLimiter);

// Uploads are kept in memory and stored in PostgreSQL, because Render's container
// disk is wiped on every deploy and restart.
const imageFileFilter = (allowed) => (req, file, cb) => {
    const extOk = allowed.test(path.extname(file.originalname).toLowerCase());
    const mimeOk = allowed.test(file.mimetype);
    if (extOk && mimeOk) return cb(null, true);
    cb(new Error('Only image files are allowed.'));
};

const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 5 * 1024 * 1024, files: 5 },
    fileFilter: imageFileFilter(/jpeg|jpg|png|webp/)
});

async function storeFile(kind, file, owner = {}) {
    const result = await pool.query(
        `INSERT INTO stored_files (kind, original_name, mime_type, file_size, data, owner_user_id, owner_session_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
        [kind, file.originalname, file.mimetype, file.size, file.buffer, owner.userId || null, owner.sessionId || null]
    );
    return result.rows[0].id;
}

function sendStoredFile(res, row) {
    res.set({
        'Content-Type': row.mime_type,
        'Content-Length': row.file_size,
        'Cache-Control': 'private, max-age=86400',
        'X-Content-Type-Options': 'nosniff'
    });
    res.send(row.data);
}

// ============================================
// Helpers
// ============================================
const escapeHtml = (value) => String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const generateToken = () => crypto.randomBytes(24).toString('hex');

const baseUrl = (req) => process.env.BASE_URL || `${req.protocol}://${req.get('host')}`;

// Log in a user on a fresh session (prevents session fixation).
const startUserSession = (req, userId) => new Promise((resolve, reject) => {
    req.session.regenerate((err) => {
        if (err) return reject(err);
        req.session.userId = userId;
        req.session.save((saveErr) => (saveErr ? reject(saveErr) : resolve()));
    });
});

// Initialize database: migrations, admin account, availability defaults.
const initDb = async () => {
    await runMigrations(pool);

    // The admin password always follows the ADMIN_PASSWORD environment variable,
    // so rotating it on Render takes effect on the next deploy.
    const adminPassword = process.env.ADMIN_PASSWORD || 'dev-admin-password';
    const userCheck = await pool.query('SELECT * FROM users WHERE username = $1', ['admin']);
    if (userCheck.rows.length === 0) {
        const hash = bcrypt.hashSync(adminPassword, 10);
        await pool.query('INSERT INTO users (username, password, role, tos_accepted_at) VALUES ($1, $2, $3, CURRENT_TIMESTAMP)', ['admin', hash, 'admin']);
        logger.info('Created admin user');
    } else {
        const adminUser = userCheck.rows[0];
        if (adminUser.role !== 'admin') {
            await pool.query('UPDATE users SET role = $1 WHERE id = $2', ['admin', adminUser.id]);
        }
        if (!adminUser.password || !bcrypt.compareSync(adminPassword, adminUser.password)) {
            await pool.query('UPDATE users SET password = $1 WHERE id = $2', [bcrypt.hashSync(adminPassword, 10), adminUser.id]);
            logger.info('Admin password updated from ADMIN_PASSWORD');
        }
    }

    const availCheck = await pool.query('SELECT COUNT(*) AS count FROM availability_config');
    if (parseInt(availCheck.rows[0].count, 10) === 0) {
        const defaultSlots = JSON.stringify(["09:00 AM", "10:00 AM", "11:00 AM", "01:00 PM", "02:00 PM", "03:00 PM", "04:00 PM"]);
        for (let i = 0; i < 7; i++) {
            const enabled = (i > 0 && i < 6) ? 1 : 0;
            await pool.query('INSERT INTO availability_config (day_of_week, slots, is_enabled) VALUES ($1, $2, $3)', [i, enabled ? defaultSlots : '[]', enabled]);
        }
    }
};

// ============================================
// Email Configuration
// ============================================
const emailConfigured = () => Boolean(process.env.EMAIL_HOST);

const transporter = nodemailer.createTransport({
    host: process.env.EMAIL_HOST,
    port: Number(process.env.EMAIL_PORT) || 587,
    secure: Number(process.env.EMAIL_PORT) === 465,
    auth: {
        user: process.env.EMAIL_USER,
        pass: process.env.EMAIL_PASS
    }
});

// Returns true if the email was sent, false otherwise. Never throws.
const sendEmail = async (to, subject, html, retries = 3) => {
    if (!emailConfigured()) {
        logger.warn('Email not configured (EMAIL_HOST missing). Skipping email.');
        return false;
    }

    for (let attempt = 1; attempt <= retries; attempt++) {
        try {
            await transporter.sendMail({
                from: process.env.EMAIL_FROM || '"Adria Cross" <info@adriacrossedit.com>',
                to,
                subject,
                html
            });
            return true;
        } catch (error) {
            logger.error(`Email attempt ${attempt} failed: ${error.message}`);
            if (attempt < retries) {
                await new Promise(resolve => setTimeout(resolve, Math.pow(2, attempt) * 500));
            }
        }
    }
    logger.error(`Failed to send email "${subject}" after ${retries} attempts.`);
    return false;
};

// Middleware
app.use(helmet({
    contentSecurityPolicy: {
        directives: {
            defaultSrc: ["'self'"],
            scriptSrc: ["'self'", "'unsafe-inline'", "https://js.squareupsandbox.com", "https://js.squareup.com", "https://*.squarecdn.com", "https://*.googletagmanager.com", "https://cdn.jsdelivr.net"],
            scriptSrcAttr: ["'unsafe-inline'"], // Allow inline onclick handlers
            styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com", "https://cdn.jsdelivr.net", "https://*.squarecdn.com"],
            imgSrc: ["'self'", "data:", "https://*.google-analytics.com", "https://*.googletagmanager.com", "https://*.cdninstagram.com", "https://*.fbcdn.net", "https://*.gstatic.com", "https://*.googleusercontent.com", "https://ui-avatars.com"],
            connectSrc: ["'self'", "https://*.google-analytics.com", "https://*.analytics.google.com", "https://*.googletagmanager.com", "https://stats.g.doubleclick.net", "https://*.squareup.com", "https://*.squareupsandbox.com", "https://*.squarecdn.com"],
            fontSrc: ["'self'", "https://fonts.gstatic.com", "https://*.squarecdn.com"],
            objectSrc: ["'none'"],
            mediaSrc: ["'self'"],
            frameSrc: ["'self'", "https://www.instagram.com", "https://calendar.google.com", "https://*.squarecdn.com", "https://*.squareup.com", "https://*.squareupsandbox.com"],
        },
    },
}));

// HTTPS Redirect in production (health checks come from inside the container over plain HTTP)
if (IS_PRODUCTION) {
    app.use((req, res, next) => {
        if (req.path !== '/health' && req.headers['x-forwarded-proto'] !== 'https') {
            return res.redirect(301, `https://${req.headers.host}${req.url}`);
        }
        next();
    });
}

const JSON_BODY_LIMIT = process.env.JSON_BODY_LIMIT || '10mb';
const URLENCODED_BODY_LIMIT = process.env.URLENCODED_BODY_LIMIT || '1mb';

// Keep the raw body so Square webhook signatures can be verified.
app.use(express.json({
    limit: JSON_BODY_LIMIT,
    verify: (req, res, buf) => { if (req.originalUrl === '/api/square/webhook') req.rawBody = buf.toString('utf8'); }
}));
app.use(express.urlencoded({ extended: true, limit: URLENCODED_BODY_LIMIT }));
app.use(cookieParser());

app.use((err, req, res, next) => {
    if (err && (err.type === 'entity.too.large' || err.status === 413)) {
        logger.warn(`Payload too large: ${req.method} ${req.originalUrl}`);
        return res.status(413).json({ error: 'Request is too large.' });
    }
    if (err && err.type === 'entity.parse.failed') {
        return res.status(400).json({ error: 'Invalid request body.' });
    }
    return next(err);
});

// Sessions live in PostgreSQL so logins survive deploys and restarts.
app.use(session({
    store: new PgSession({ pool, tableName: 'user_sessions', createTableIfMissing: true }),
    secret: process.env.SESSION_SECRET || 'dev-only-insecure-secret',
    resave: false,
    saveUninitialized: false,
    cookie: {
        secure: IS_PRODUCTION,
        httpOnly: true,
        sameSite: 'lax',
        maxAge: 24 * 60 * 60 * 1000 // 24 hours
    }
}));

// Initialize Passport
configurePassport(app, pool);

// Auth Routes
app.use('/auth', authRoutes);
app.use(authRoutes); // For API routes mounted at root/api level inside authRoutes

// Ensure Passport (Google) users also have session.userId set
app.use((req, res, next) => {
    if (req.isAuthenticated() && req.user && req.user.id && !req.session.userId) {
        req.session.userId = req.user.id;
    }
    next();
});

// User Profile Endpoints
app.get('/api/user/profile', isAuthenticated, async (req, res) => {
    try {
        const userId = req.user ? req.user.id : req.session.userId;
        const result = await pool.query('SELECT id, username, email, display_name, profile_picture, role FROM users WHERE id = $1', [userId]);

        if (result.rows.length > 0) {
            const user = result.rows[0];
            res.json({
                id: user.id,
                username: user.username,
                email: user.email,
                displayName: user.display_name,
                profilePicture: user.profile_picture,
                role: user.role
            });
        } else {
            res.status(404).json({ error: 'User not found' });
        }
    } catch (err) {
        logger.error('Profile fetch error:', err);
        res.status(500).json({ error: 'Server error' });
    }
});

app.put('/api/user/profile', isAuthenticated, async (req, res) => {
    const { error } = Joi.object({ displayName: Joi.string().trim().min(1).max(100).required() }).validate(req.body, { allowUnknown: true });
    if (error) return res.status(400).json({ error: 'Please enter a name of up to 100 characters.' });
    try {
        const userId = req.user ? req.user.id : req.session.userId;
        await pool.query('UPDATE users SET display_name = $1 WHERE id = $2', [req.body.displayName.trim(), userId]);
        res.json({ success: true });
    } catch (err) {
        logger.error('Profile update error:', err);
        res.status(500).json({ error: 'Update failed' });
    }
});

// Health Check
app.get('/health', (req, res) => {
    res.json({ status: 'OK', timestamp: new Date() });
});

// ============================================
// Newsletter
// ============================================
app.post('/api/newsletter', rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 3,
    message: { error: 'Too many subscription attempts. Please try again later.' }
}), async (req, res) => {
    const { error } = Joi.object({ email: Joi.string().email().max(254).required() }).validate(req.body);
    if (error) {
        return res.status(400).json({ error: 'Please enter a valid email address.' });
    }

    const email = req.body.email.trim().toLowerCase();

    try {
        const token = generateToken();

        await pool.query(
            'INSERT INTO newsletter_subscriptions (email, confirmation_token) VALUES ($1, $2) ON CONFLICT (email) DO UPDATE SET confirmation_token = $2, is_confirmed = FALSE',
            [email, token]
        );

        const confirmUrl = `${baseUrl(req)}/confirm-newsletter?token=${token}&email=${encodeURIComponent(email)}`;
        const emailHtml = `
            <h3>Confirm Your Newsletter Subscription</h3>
            <p>Hi there!</p>
            <p>Thank you for subscribing to Adria Cross's style tips newsletter. Please confirm your email address by clicking the button below:</p>
            <div style="text-align: center; margin: 2rem 0;">
                <a href="${escapeHtml(confirmUrl)}" style="background: #8a6a2f; color: white; padding: 1rem 2rem; text-decoration: none; border-radius: 8px; font-weight: 600; display: inline-block;">Confirm Subscription</a>
            </div>
            <p>If you didn't request this subscription, you can safely ignore this email.</p>
            <p>Best,<br>Adria Cross</p>
        `;

        const sent = await sendEmail(email, 'Please Confirm Your Newsletter Subscription', emailHtml);
        if (!sent) {
            return res.status(503).json({ error: "We couldn't send the confirmation email right now. Please try again later." });
        }

        res.status(201).json({ success: true, message: 'Please check your email to confirm your subscription.' });
    } catch (err) {
        logger.error('Newsletter subscription error:', err);
        res.status(500).json({ error: 'Failed to subscribe. Please try again.' });
    }
});

app.get('/confirm-newsletter', async (req, res) => {
    const { token, email } = req.query;

    if (typeof token !== 'string' || typeof email !== 'string') {
        return res.status(400).send('Invalid confirmation link.');
    }

    try {
        const result = await pool.query(
            'UPDATE newsletter_subscriptions SET is_confirmed = TRUE, confirmed_at = CURRENT_TIMESTAMP WHERE email = $1 AND confirmation_token = $2 AND is_confirmed = FALSE RETURNING id',
            [email, token]
        );

        if (result.rows.length === 0) {
            return res.status(400).send('Invalid or expired confirmation link.');
        }

        const welcomeHtml = `
            <h3>Welcome to the Adria Cross Newsletter!</h3>
            <p>Hi there,</p>
            <p>You're now subscribed! Get ready for wardrobe tips, seasonal trends, and special offers delivered straight to your inbox.</p>
            <p>Can't wait to help you transform your wardrobe!</p>
            <p>Best,<br>Adria Cross</p>
        `;

        sendEmail(email, 'Welcome to Adria Cross Newsletter!', welcomeHtml);
        sendEmail(ADMIN_EMAIL, 'New Newsletter Subscriber!', `<h3>New Subscriber</h3><p><strong>Email:</strong> ${escapeHtml(email)}</p>`);

        res.redirect('/index.html?newsletter=confirmed');
    } catch (err) {
        logger.error('Newsletter confirmation error:', err);
        res.status(500).send('Confirmation failed. Please try again.');
    }
});

// ============================================
// Appointments & Intake (public forms)
// ============================================
const BOOKING_SERVICES = {
    'consultation': 'Free 15-Minute Consultation',
    'closet-edit': 'The Closet Edit',
    'wardrobe-overhaul': 'Complete Wardrobe Overhaul',
    'one-event': 'One-Event Styling',
    'color-analysis': 'Color Analysis',
    'luxe-shopping': 'Personal Shopping Experience',
    'other': 'General Inquiry'
};
const serviceLabel = (service) => BOOKING_SERVICES[service] || service || 'Appointment';

app.post('/api/appointments', appointmentLimiter, async (req, res) => {
    const schema = Joi.object({
        name: Joi.string().trim().min(2).max(100).required(),
        email: Joi.string().email().max(254).required(),
        date: Joi.string().pattern(/^\d{4}-\d{2}-\d{2}$/).required(),
        // Empty time = "any time" (only for requests outside the open calendar)
        time: Joi.string().trim().max(20).allow('').default(''),
        service: Joi.string().valid(...Object.keys(BOOKING_SERVICES), '').default(''),
        message: Joi.string().max(2000).allow('').default('')
    });

    const { error, value } = schema.validate(req.body);
    if (error) {
        return res.status(400).json({ error: error.details[0].message });
    }

    const { name, email, date, service, message } = value;
    const time = value.time || 'Any time';

    try {
        // A time Adria opened (and still free) is a booking request. Any other date or
        // time can still be requested, as long as the visitor explains in a message;
        // it is saved with status 'requested' so Adria can tell the two apart.
        let status = 'pending';
        if (service !== 'other') {
            const openSlots = await getAvailableSlotsForDate(date);
            if (!openSlots.includes(time)) {
                const today = new Date().toISOString().slice(0, 10);
                if (date <= today) {
                    return res.status(400).json({ error: 'Please choose a date after today.' });
                }
                if (message.trim().length < 10) {
                    return res.status(409).json({
                        error: "That date or time isn't open on the calendar. You can still request it: add a short message (for example, which times work for you) and send it again.",
                        code: 'message_required'
                    });
                }
                status = 'requested';
            }
        }

        await pool.query('INSERT INTO appointments (name, email, date, time, service, message, status) VALUES ($1, $2, $3, $4, $5, $6, $7)', [name, email, date, time, service, message, status]);

        const n = escapeHtml(name), e = escapeHtml(email), m = escapeHtml(message).replace(/\n/g, '<br>');
        const s = escapeHtml(serviceLabel(service)), d = escapeHtml(date), t = escapeHtml(time);
        let adminHtml, userHtml, emailSubject, adminSubject;

        if (service === 'other') {
            adminHtml = `<h3>New General Inquiry</h3><p><strong>Name:</strong> ${n}</p><p><strong>Email:</strong> ${e}</p><p><strong>Message:</strong> ${m}</p>`;
            userHtml = `<h3>Inquiry Received</h3><p>Hi ${n},</p><p>Thanks for reaching out! I've received your inquiry and will be in contact soon.</p><p>Best,<br>Adria Cross</p>`;
            emailSubject = 'Inquiry Received - Adria Cross';
            adminSubject = 'New Inquiry';
        } else {
            adminHtml = `<h3>New Appointment Request</h3><p><strong>Name:</strong> ${n}</p><p><strong>Email:</strong> ${e}</p><p><strong>Date:</strong> ${d} at ${t}</p><p><strong>Service:</strong> ${s}</p><p><strong>Message:</strong> ${m}</p>`;
            userHtml = `<h3>Appointment Request Received</h3><p>Hi ${n},</p><p>Thanks for requesting <strong>${s}</strong> on ${d} at ${t}.</p><p>I will review your request and get back to you shortly to confirm.</p><p>Best,<br>Adria Cross</p>`;
            emailSubject = 'Appointment Request Received - Adria Cross';
            adminSubject = `New Booking Request - ${date}`;
            if (status === 'requested') {
                adminHtml = `<h3>New Date Request (not on your calendar)</h3>${adminHtml.replace('<h3>New Appointment Request</h3>', '')}<p>This date/time wasn't open online. Confirm it, propose other times, or decline in the admin panel.</p>`;
                userHtml = `<h3>Request Received</h3><p>Hi ${n},</p><p>Thanks for asking about <strong>${s}</strong> on ${d} (${t}). That time isn't on my open calendar yet, so I'll check my schedule and reply by email to confirm or suggest other times.</p><p>Best,<br>Adria Cross</p>`;
                adminSubject = `Date Request (not on calendar) - ${date}`;
            }
        }

        sendEmail(ADMIN_EMAIL, adminSubject, adminHtml);
        const confirmationSent = await sendEmail(email, emailSubject, userHtml);

        const what = service === 'other' ? 'Your message was sent'
            : status === 'requested' ? "Your request was sent! That time isn't on Adria's open calendar, so she'll check her schedule and reply"
                : 'Your appointment request was received';
        if (status === 'requested') {
            return res.status(201).json({
                status,
                message: confirmationSent
                    ? `${what}. A copy of your request is on its way to ${email}.`
                    : `${what} by email.`
            });
        }
        res.status(201).json({
            status,
            message: confirmationSent
                ? `${what}! A confirmation email is on its way to ${email}.`
                : `${what}! Adria will follow up by email to confirm.`
        });
    } catch (err) {
        logger.error('Appointment Error:', err);
        res.status(500).json({ error: 'Something went wrong. Please try again or email adria@adriacrossedit.com.' });
    }
});

app.post('/api/intake', intakeLimiter, (req, res, next) => {
    upload.array('photos', 5)(req, res, (err) => {
        if (err) {
            const msg = err.code === 'LIMIT_FILE_SIZE' ? 'Each photo must be 5MB or smaller.'
                : err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE' ? 'Please upload at most 5 photos.'
                    : err.message;
            return res.status(400).json({ error: msg });
        }
        next();
    });
}, async (req, res) => {
    try {
        const { form_type, name, email, ...formData } = req.body;
        const { error } = Joi.object({
            form_type: Joi.string().pattern(/^[a-z0-9-]{1,50}$/).required(),
            name: Joi.string().trim().min(1).max(100).required(),
            email: Joi.string().email().max(254).required()
        }).validate({ form_type, name, email });
        if (error) {
            return res.status(400).json({ error: 'Name, a valid email, and form type are required.' });
        }
        // The Color Analysis profile needs photos to work from.
        if (form_type === 'color-analysis' && !(req.files || []).length) {
            return res.status(400).json({ error: 'Please add at least one photo (up to 5).' });
        }
        const fileIds = [];
        for (const file of req.files || []) {
            fileIds.push(await storeFile('intake', file));
        }
        await pool.query('INSERT INTO intake_submissions (form_type, name, email, data, files) VALUES ($1, $2, $3, $4, $5)', [form_type, name, email, JSON.stringify(formData), JSON.stringify(fileIds)]);

        const n = escapeHtml(name);
        const adminHtml = `<h3>New Intake Form Submission</h3><p><strong>Type:</strong> ${escapeHtml(form_type)}</p><p><strong>Name:</strong> ${n}</p><p><strong>Email:</strong> ${escapeHtml(email)}</p><p>Photos: ${fileIds.length}</p><p>See the admin panel for full details.</p>`;
        const userHtml = `<h3>Profile Received</h3><p>Hi ${n},</p><p>Thank you for submitting your style profile. I have received your information${fileIds.length ? ' and photos' : ''}.</p><p>I'll be in touch soon!</p><p>Best,<br>Adria Cross</p>`;

        sendEmail(ADMIN_EMAIL, `New Intake: ${name}`, adminHtml);
        const sent = await sendEmail(email, 'Style Profile Received - Adria Cross', userHtml);

        res.status(201).json({
            message: sent
                ? 'Profile submitted! A confirmation email is on its way.'
                : 'Profile submitted! Adria will be in touch soon.'
        });
    } catch (err) {
        logger.error('Intake submission error:', err);
        res.status(500).json({ error: 'Something went wrong saving your profile. Please try again.' });
    }
});

// Intake photos are private client photos: admin only.
app.get('/api/intake/photo/:id', requireAdmin, async (req, res) => {
    if (!/^\d+$/.test(req.params.id)) return res.status(404).end();
    const result = await pool.query("SELECT mime_type, file_size, data FROM stored_files WHERE id = $1 AND kind = 'intake'", [req.params.id]);
    if (!result.rows[0]) return res.status(404).end();
    sendStoredFile(res, result.rows[0]);
});

// ============================================
// Accounts
// ============================================
app.post('/api/login', loginLimiter, async (req, res) => {
    const { error } = Joi.object({
        username: Joi.string().max(254).required(),
        password: Joi.string().max(200).required()
    }).validate(req.body);
    if (error) {
        return res.status(400).json({ error: 'Please enter your username or email and password.' });
    }

    try {
        const { username, password } = req.body;
        const result = await pool.query('SELECT id, password, role FROM users WHERE username = $1 OR email = $2', [username, username.toLowerCase()]);
        const user = result.rows[0];

        if (user && !user.password) {
            return res.status(401).json({ error: 'This account uses Google sign-in. Please continue with Google.' });
        }
        if (!user || !bcrypt.compareSync(password, user.password)) {
            return res.status(401).json({ error: 'Invalid username or password' });
        }

        await startUserSession(req, user.id);
        res.json({ success: true, role: user.role });
    } catch (err) {
        logger.error('Login error:', err);
        res.status(500).json({ error: 'Server error.' });
    }
});

app.post('/api/register', rateLimit({
    windowMs: 60 * 60 * 1000,
    max: 5,
    message: { error: 'Too many accounts created from this IP. Please try again later.' }
}), async (req, res) => {
    const schema = Joi.object({
        username: Joi.string().pattern(/^[A-Za-z0-9_.-]{3,30}$/).required()
            .messages({ 'string.pattern.base': 'Username must be 3-30 letters, numbers, dots, dashes or underscores.' }),
        email: Joi.string().email().max(254).required(),
        password: Joi.string().min(8).max(200).required()
            .messages({ 'string.min': 'Password must be at least 8 characters.' }),
        displayName: Joi.string().max(100).allow(''),
        tosAcceptedAt: Joi.string().isoDate().required()
    });

    const { error } = schema.validate(req.body);
    if (error) {
        return res.status(400).json({ error: error.details[0].message });
    }

    try {
        const { username, password, displayName, tosAcceptedAt } = req.body;
        const email = req.body.email.trim().toLowerCase();

        const existing = await pool.query('SELECT id FROM users WHERE username = $1 OR email = $2', [username, email]);
        if (existing.rows.length > 0) {
            return res.status(400).json({ error: 'Username or email already exists.' });
        }

        const hash = bcrypt.hashSync(password, 10);
        const result = await pool.query(
            'INSERT INTO users (username, email, password, display_name, role, provider, tos_accepted_at) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id',
            [username, email, hash, displayName || username, 'client', 'local', tosAcceptedAt]
        );

        await startUserSession(req, result.rows[0].id);
        res.status(201).json({ success: true, message: 'Account created successfully.' });
    } catch (err) {
        logger.error('Registration error:', err);
        res.status(500).json({ error: 'Failed to create account.' });
    }
});

app.post('/api/logout', (req, res) => {
    const finish = () => req.session.destroy(() => {
        res.clearCookie('connect.sid');
        res.json({ success: true });
    });
    if (req.logout) req.logout(finish); else finish();
});

app.post('/api/auth/accept-tos', async (req, res) => {
    const { error } = Joi.object({ tosAcceptedAt: Joi.string().isoDate().required() }).validate(req.body);
    if (error) {
        return res.status(400).json({ error: error.details[0].message });
    }

    try {
        const pendingUser = req.session && req.session.pendingOAuthUser;
        if (!pendingUser || !req.user || req.user.id !== pendingUser.id) {
            return res.status(400).json({ error: 'No pending registration found' });
        }

        await pool.query('UPDATE users SET tos_accepted_at = $1 WHERE id = $2', [req.body.tosAcceptedAt, pendingUser.id]);
        delete req.session.pendingOAuthUser;

        const returnTo = req.session.returnTo || '/member-portal.html';
        delete req.session.returnTo;

        res.json({ success: true, redirect: returnTo });
    } catch (err) {
        logger.error('TOS acceptance error:', err);
        res.status(500).json({ error: 'Failed to accept Terms of Service' });
    }
});

// Used by the purchase flow to decide between "log in" and "create account".
app.post('/api/check-email-exists', lookupLimiter, async (req, res) => {
    const { error } = Joi.object({ email: Joi.string().email().required() }).validate(req.body);
    if (error) {
        return res.status(400).json({ error: error.details[0].message });
    }

    try {
        const result = await pool.query('SELECT provider FROM users WHERE email = $1', [req.body.email.toLowerCase()]);
        const exists = result.rows.length > 0;
        res.json({ exists, provider: exists ? result.rows[0].provider : null });
    } catch (err) {
        logger.error('Email check error:', err);
        res.status(500).json({ error: 'Failed to check email' });
    }
});

app.get('/api/appointments', requireAdmin, async (req, res) => {
    const data = await pool.query('SELECT * FROM appointments ORDER BY created_at DESC');
    res.json(data.rows);
});
// Helper function to get the next 30-minute slot
function getNextTimeSlot(timeStr, minutesOffset = 30) {
    // Parse time string like "9:00 AM" into minutes
    const match = timeStr.match(/(\d+):(\d+)\s+(AM|PM)/i);
    if (!match) return null;

    let hours = parseInt(match[1]);
    let minutes = parseInt(match[2]);
    const period = match[3].toUpperCase();

    // Convert to 24-hour format
    if (period === 'PM' && hours !== 12) hours += 12;
    if (period === 'AM' && hours === 12) hours = 0;

    // Add the offset minutes
    minutes += minutesOffset;
    if (minutes >= 60) {
        hours += Math.floor(minutes / 60);
        minutes = minutes % 60;
    }

    // Convert back to 12-hour format
    let newPeriod = hours >= 12 ? 'PM' : 'AM';
    let newHours = hours % 12 || 12;

    return `${newHours}:${minutes.toString().padStart(2, '0')} ${newPeriod}`;
}

// Helper function to determine all blocked times based on existing appointments
async function getBlockedTimes(date, pool) {
    const booked = await pool.query(
        // Declined/cancelled bookings free their slot; date requests only block once confirmed.
        "SELECT time, service FROM appointments WHERE date = $1 AND status NOT IN ('cancelled', 'declined', 'requested')",
        [date]
    );

    const blockedTimes = new Set();

    // Service duration configuration based on requirements
    const serviceDurations = {
        'consultation': 30,  // 15min consult books 30min window
        '15-min-consultation': 30,
        'closet-edit-virtual': 120, // Virtual Closet Edit: 2 hours
        'closet-edit-in-person': 'all-day',  // In-person Closet Edit: all day
        'closet-edit': 'all-day',  // Default closet edit: all day
        'color-analysis': 'all-day',  // In person color analysis: all day
        'color-analysis-in-person': 'all-day',
        'lux-shopping-experience': 'all-day',  // Lux shopping: all day
        'lux-shopping': 'all-day',
        'luxe-shopping': 'all-day',  // value sent by the booking form
        'wardrobe-overhaul': 'all-day'
    };

    // Process each booked appointment
    for (const appointment of booked.rows) {
        const service = appointment.service || '';
        const serviceLower = service.toLowerCase().trim();
        
        // Always block the booked time itself
        blockedTimes.add(appointment.time);

        // Get duration for this service
        const duration = serviceDurations[serviceLower];

        if (duration === 'all-day') {
            // Block all times for the entire day - get all slots from availability
            // For now, block common slots throughout the day
            const allDaySlots = [
                '8:00 AM', '8:30 AM', '9:00 AM', '9:30 AM', '10:00 AM', '10:30 AM', '11:00 AM', '11:30 AM',
                '12:00 PM', '12:30 PM', '1:00 PM', '1:30 PM', '2:00 PM', '2:30 PM', '3:00 PM', '3:30 PM',
                '4:00 PM', '4:30 PM', '5:00 PM', '5:30 PM', '6:00 PM', '6:30 PM', '7:00 PM', '7:30 PM', '8:00 PM'
            ];
            allDaySlots.forEach(slot => blockedTimes.add(slot));
        } else if (duration && typeof duration === 'number') {
            // Block specific duration in minutes
            let currentTime = appointment.time;
            let minutesBlocked = 0;
            
            while (minutesBlocked < duration) {
                const nextSlot = getNextTimeSlot(currentTime, 30);
                if (nextSlot) {
                    blockedTimes.add(nextSlot);
                    currentTime = nextSlot;
                    minutesBlocked += 30;
                } else {
                    break;
                }
            }
        } else if (serviceLower.includes('closet') || serviceLower.includes('edit')) {
            // Default for any closet edit service: block entire day
            const allDaySlots = [
                '8:00 AM', '8:30 AM', '9:00 AM', '9:30 AM', '10:00 AM', '10:30 AM', '11:00 AM', '11:30 AM',
                '12:00 PM', '12:30 PM', '1:00 PM', '1:30 PM', '2:00 PM', '2:30 PM', '3:00 PM', '3:30 PM',
                '4:00 PM', '4:30 PM', '5:00 PM', '5:30 PM', '6:00 PM', '6:30 PM', '7:00 PM', '7:30 PM', '8:00 PM'
            ];
            allDaySlots.forEach(slot => blockedTimes.add(slot));
        }
    }

    return blockedTimes;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

async function getAvailableSlotsForDate(date) {
    if (!DATE_RE.test(date)) return [];
    // Past dates (and today) can't be booked online.
    const today = new Date().toISOString().slice(0, 10);
    if (date <= today) return [];

    // Dates Adria opened in the admin calendar are the only bookable dates.
    const override = await pool.query('SELECT slots, is_enabled FROM availability_overrides WHERE date = $1', [date]);
    const row = override.rows[0];
    if (!row || Number(row.is_enabled) !== 1) return [];

    let allSlots = [];
    try { allSlots = JSON.parse(row.slots); } catch { allSlots = []; }
    const blockedTimes = await getBlockedTimes(date, pool);
    return allSlots.filter(s => !blockedTimes.has(s));
}

app.get('/api/available-slots', async (req, res) => {
    try {
        res.json(await getAvailableSlotsForDate(String(req.query.date || '')));
    } catch (err) {
        logger.error('Available slots error:', err);
        res.status(500).json({ error: 'Could not load times.' });
    }
});

// Dates in the next 60 days that still have open slots (for "next available" on the booking form).
app.get('/api/available-dates', async (req, res) => {
    try {
        const today = new Date().toISOString().slice(0, 10);
        const until = new Date(Date.now() + 60 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
        const overrides = await pool.query(
            'SELECT date FROM availability_overrides WHERE is_enabled = 1 AND date > $1 AND date <= $2 ORDER BY date ASC',
            [today, until]
        );
        const result = [];
        for (const { date } of overrides.rows) {
            const slots = await getAvailableSlotsForDate(date);
            if (slots.length) result.push({ date, slots });
        }
        res.json(result);
    } catch (err) {
        logger.error('Available dates error:', err);
        res.status(500).json({ error: 'Could not load dates.' });
    }
});

app.get('/api/availability-overrides', requireAdmin, async (req, res) => {
    const data = await pool.query('SELECT * FROM availability_overrides');
    res.json(data.rows.map(r => ({ ...r, slots: JSON.parse(r.slots) })));
});

app.post('/api/availability-overrides', requireAdmin, async (req, res) => {
    const { date, slots, is_enabled } = req.body;
    if (!DATE_RE.test(String(date)) || !Array.isArray(slots) || !slots.every(s => typeof s === 'string' && s.length <= 20)) {
        return res.status(400).json({ error: 'Invalid date or time slots.' });
    }
    await pool.query(
        'INSERT INTO availability_overrides (date, slots, is_enabled) VALUES ($1, $2, $3) ON CONFLICT (date) DO UPDATE SET slots = $2, is_enabled = $3',
        [date, JSON.stringify(slots), is_enabled ? 1 : 0]
    );
    res.json({ success: true });
});

app.delete('/api/availability-overrides/:date', requireAdmin, async (req, res) => {
    await pool.query('DELETE FROM availability_overrides WHERE date = $1', [req.params.date]);
    res.json({ success: true });
});

app.get('/api/availability', requireAdmin, async (req, res) => {
    const data = await pool.query('SELECT * FROM availability_config ORDER BY day_of_week ASC');
    res.json(data.rows.map(c => ({ ...c, slots: JSON.parse(c.slots) })));
});

app.post('/api/availability', requireAdmin, async (req, res) => {
    const { day_of_week, slots, is_enabled } = req.body;
    if (!Number.isInteger(day_of_week) || day_of_week < 0 || day_of_week > 6 || !Array.isArray(slots)) {
        return res.status(400).json({ error: 'Invalid availability settings.' });
    }
    await pool.query('UPDATE availability_config SET slots = $1, is_enabled = $2 WHERE day_of_week = $3', [JSON.stringify(slots), is_enabled ? 1 : 0, day_of_week]);
    res.json({ success: true });
});

app.get('/api/intake', requireAdmin, async (req, res) => {
    const data = await pool.query('SELECT * FROM intake_submissions ORDER BY created_at DESC');
    res.json(data.rows);
});

const APPOINTMENT_STATUSES = ['pending', 'requested', 'confirmed', 'completed', 'cancelled', 'declined', 'proposed'];

app.patch('/api/appointments/:id', requireAdmin, async (req, res) => {
    if (!APPOINTMENT_STATUSES.includes(req.body.status)) {
        return res.status(400).json({ error: 'Invalid status.' });
    }
    const result = await pool.query('UPDATE appointments SET status = $1 WHERE id = $2 RETURNING id', [req.body.status, req.params.id]);
    if (!result.rows.length) return res.status(404).json({ error: 'Appointment not found.' });
    res.json({ success: true });
});

app.post('/api/appointments/:id/decline', requireAdmin, async (req, res) => {
    const reason = typeof req.body.reason === 'string' ? req.body.reason.trim() : '';
    if (!reason) {
        return res.status(400).json({ error: 'Decline reason is required.' });
    }
    if (!emailConfigured()) {
        return res.status(503).json({ error: 'Email is not configured, so the client cannot be notified. The appointment was not changed.' });
    }

    try {
        const appointmentResult = await pool.query('SELECT * FROM appointments WHERE id = $1', [req.params.id]);
        if (appointmentResult.rows.length === 0) {
            return res.status(404).json({ error: 'Appointment not found.' });
        }
        const appointment = appointmentResult.rows[0];

        const declineHtml = `
            <h3>Appointment Declined</h3>
            <p>Hi ${escapeHtml(appointment.name)},</p>
            <p>Unfortunately, I need to decline your appointment request for <strong>${escapeHtml(serviceLabel(appointment.service))}</strong> on ${escapeHtml(appointment.date)} at ${escapeHtml(appointment.time)}.</p>
            <p><strong>Reason:</strong></p>
            <p>${escapeHtml(reason).replace(/\n/g, '<br>')}</p>
            <p>Please feel free to contact me if you'd like to discuss alternative times or have any questions.</p>
            <p>Best,<br>Adria Cross</p>
        `;

        const sent = await sendEmail(appointment.email, 'Appointment Declined - Adria Cross', declineHtml);
        if (!sent) {
            return res.status(502).json({ error: 'The decline email could not be sent, so the appointment was not changed. Please try again.' });
        }

        await pool.query('UPDATE appointments SET status = $1 WHERE id = $2', ['declined', req.params.id]);
        res.json({ success: true });
    } catch (err) {
        logger.error('Error declining appointment:', err);
        res.status(500).json({ error: 'Internal Server Error' });
    }
});

app.post('/api/appointments/:id/propose-times', requireAdmin, async (req, res) => {
    const { proposed_times, message } = req.body;

    if (!Array.isArray(proposed_times) || proposed_times.length === 0 || !proposed_times.every(t => typeof t === 'string' && t.length <= 100)) {
        return res.status(400).json({ error: 'At least one proposed time is required.' });
    }
    if (!emailConfigured()) {
        return res.status(503).json({ error: 'Email is not configured, so the client cannot be notified. The appointment was not changed.' });
    }

    try {
        const appointmentResult = await pool.query('SELECT * FROM appointments WHERE id = $1', [req.params.id]);
        if (appointmentResult.rows.length === 0) {
            return res.status(404).json({ error: 'Appointment not found.' });
        }
        const appointment = appointmentResult.rows[0];

        const timesList = proposed_times.map(time => `<li>${escapeHtml(time)}</li>`).join('');
        const note = typeof message === 'string' && message.trim()
            ? `<p><strong>Message:</strong></p><p>${escapeHtml(message).replace(/\n/g, '<br>')}</p>` : '';

        const proposeHtml = `
            <h3>Alternative Times Proposed</h3>
            <p>Hi ${escapeHtml(appointment.name)},</p>
            <p>I wanted to follow up on your appointment request for <strong>${escapeHtml(serviceLabel(appointment.service))}</strong>. Unfortunately, the originally requested time on ${escapeHtml(appointment.date)} doesn't work for my schedule.</p>
            <p>However, I have the following times available:</p>
            <ul>${timesList}</ul>
            ${note}
            <p>Please let me know which time works best for you by replying to this email.</p>
            <p>Best,<br>Adria Cross</p>
        `;

        const sent = await sendEmail(appointment.email, 'Alternative Times Proposed - Adria Cross', proposeHtml);
        if (!sent) {
            return res.status(502).json({ error: 'The email could not be sent, so the appointment was not changed. Please try again.' });
        }

        await pool.query(
            'UPDATE appointments SET status = $1, proposed_times = $2 WHERE id = $3',
            ['proposed', JSON.stringify(proposed_times), req.params.id]
        );
        res.json({ success: true });
    } catch (err) {
        logger.error('Error proposing times:', err);
        res.status(500).json({ error: 'Internal Server Error' });
    }
});
// Clothing Matcher database initialization is now handled by global migrations.

// ============================================
// Clothing Matcher Helper Functions
// ============================================
const normalizeUserId = (userId) => {
    if (!userId) return null;
    if (typeof userId === 'number') return Number.isNaN(userId) ? null : userId;
    if (typeof userId === 'string') {
        if (!/^\d+$/.test(userId)) return null;
        const parsed = parseInt(userId, 10);
        return Number.isNaN(parsed) ? null : parsed;
    }
    return null;
};

const checkClientStatus = async (userId) => {
    const id = normalizeUserId(userId);
    if (!id) return false;
    const result = await pool.query('SELECT is_client FROM users WHERE id = $1', [id]);
    return result.rows[0]?.is_client || false;
};

const checkUploadLimit = async (categoryId, userId = null, sessionId = null) => {
    // Ensure categoryId is numeric to avoid passing strings into integer DB fields
    const catId = (typeof categoryId === 'number') ? categoryId : parseInt(categoryId, 10);
    if (Number.isNaN(catId)) return { allowed: false, used: 0, limit: 2 };

    const normalizedUserId = normalizeUserId(userId);
    const isClient = await checkClientStatus(normalizedUserId);
    if (isClient) return { allowed: true, used: 0, limit: 'unlimited' };

    const countResult = await pool.query(`
                SELECT COUNT(*) as count FROM clothing_items 
                WHERE category_id = $1 
                AND (user_id = $2 OR session_id = $3)
                AND (expires_at IS NULL OR expires_at > CURRENT_TIMESTAMP)
            `, [catId, normalizedUserId, sessionId]);

    // COUNT(*) comes back as a string from pg
    const countRow = countResult.rows[0];
    const used = parseInt(countRow?.count || countRow?.['COUNT(*)'] || 0);
    return {
        allowed: used < 2,
        used: used,
        limit: 2
    };
};

const generateSessionId = () => {
    return 'session_' + Date.now() + '_' + Math.random().toString(36).substr(2, 9);
};

const COLOR_WHEEL = {
    'red': { complementary: ['green'], analogous: ['orange', 'purple'] },
    'orange': { complementary: ['blue'], analogous: ['red', 'yellow'] },
    'yellow': { complementary: ['purple'], analogous: ['orange', 'green'] },
    'green': { complementary: ['red'], analogous: ['yellow', 'blue'] },
    'blue': { complementary: ['orange'], analogous: ['green', 'purple'] },
    'purple': { complementary: ['yellow'], analogous: ['blue', 'red'] },
    'teal': { complementary: ['coral', 'orange'], analogous: ['blue', 'green'] },
    'pink': { complementary: ['green'], analogous: ['red', 'purple'] }
};

const NEUTRALS = ['black', 'white', 'gray', 'grey', 'beige', 'navy', 'denim', 'brown', 'cream'];

const calculateMatchScore = (item1, item2) => {
    let score = 0;

    // 1. Color Harmony (45% weight)
    if (item1.color_tags && item2.color_tags) {
        const colors1 = Array.isArray(item1.color_tags) ? item1.color_tags : item1.color_tags.split(',').map(c => c.trim().toLowerCase());
        const colors2 = Array.isArray(item2.color_tags) ? item2.color_tags : item2.color_tags.split(',').map(c => c.trim().toLowerCase());

        let colorScore = 0;
        let combinations = 0;

        for (const c1 of colors1) {
            for (const c2 of colors2) {
                combinations++;
                if (c1 === c2) colorScore += 45; // Exact match
                else if (NEUTRALS.includes(c1) || NEUTRALS.includes(c2)) colorScore += 40; // Neutrals match everything
                else if (COLOR_WHEEL[c1]?.complementary?.includes(c2)) colorScore += 45; // High score for complementary
                else if (COLOR_WHEEL[c1]?.analogous?.includes(c2)) colorScore += 35; // Good score for analogous
                else colorScore += 10; // Low base compatibility
            }
        }
        score += colorScore / combinations;
    }

    // 2. Style & Occasion Compatibility (35% weight)
    if (item1.style_tags && item2.style_tags) {
        const styles1 = Array.isArray(item1.style_tags) ? item1.style_tags : item1.style_tags.split(',').map(s => s.trim().toLowerCase());
        const styles2 = Array.isArray(item2.style_tags) ? item2.style_tags : item2.style_tags.split(',').map(s => s.trim().toLowerCase());

        const commonStyles = styles1.filter(style => styles2.includes(style));

        // Bonus for sharing specific style vibes
        if (commonStyles.includes('formal')) score += 35;
        else if (commonStyles.includes('business') || commonStyles.includes('professional')) score += 30;
        else if (commonStyles.includes('casual')) score += 25;
        else if (commonStyles.length > 0) score += (commonStyles.length / Math.max(styles1.length, styles2.length)) * 35;
        else score += 10; // Default style match
    }

    // 3. Pattern Mixing Rules (15% weight)
    const p1 = (item1.pattern || 'solid').toLowerCase();
    const p2 = (item2.pattern || 'solid').toLowerCase();

    if (p1 === 'solid' || p2 === 'solid') {
        score += 15; // Solid with anything is safe
    } else if (p1 === p2) {
        score += 5; // Same pattern (e.g. stripe on stripe) is risky
    } else {
        score += 8; // Mixed patterns (could be bold)
    }

    // 4. Season Compatibility (5% weight)
    if (item1.season_tags && item2.season_tags) {
        const seasons1 = Array.isArray(item1.season_tags) ? item1.season_tags : item1.season_tags.split(',').map(s => s.trim().toLowerCase());
        const seasons2 = Array.isArray(item2.season_tags) ? item2.season_tags : item2.season_tags.split(',').map(s => s.trim().toLowerCase());

        const commonSeasons = seasons1.filter(s => seasons2.includes(s));
        if (commonSeasons.length > 0) score += 5;
    }

    return Math.min(100, Math.max(0, Math.round(score)));
};

// ============================================
// Clothing Matcher API Endpoints
// ============================================

// Client verification (unlocks unlimited Clothing Matcher uploads for Adria's clients)
const verifyLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 5, message: { error: 'Too many attempts. Please try again in 15 minutes.' } });
const VERIFICATION_TTL_MS = 15 * 60 * 1000;

app.post('/api/clothing/verify-client', verifyLimiter, async (req, res) => {
    try {
        const email = String(req.body.email || '').trim().toLowerCase();
        const code = String(req.body.verification_code || '').trim();
        if (!email || !/^\d{6}$/.test(code)) {
            return res.status(400).json({ error: 'Invalid verification code' });
        }

        const user = await pool.query(
            `SELECT id, verification_code, verification_expires_at FROM users
             WHERE (email = $1 OR username = $1) AND is_client = TRUE`,
            [email]
        );
        const row = user.rows[0];
        const valid = row && row.verification_code && row.verification_expires_at &&
            new Date(row.verification_expires_at).getTime() > Date.now() &&
            crypto.timingSafeEqual(Buffer.from(row.verification_code), Buffer.from(code));

        if (!valid) {
            return res.status(400).json({ error: 'Invalid or expired verification code' });
        }

        await pool.query('UPDATE users SET verification_code = NULL, verification_expires_at = NULL WHERE id = $1', [row.id]);
        await startUserSession(req, row.id);
        req.session.isClient = true;
        res.json({ success: true, isClient: true });
    } catch (err) {
        logger.error('Verification error:', err);
        res.status(500).json({ error: 'Verification failed' });
    }
});

// Request verification code (sent only to the email address on the client's account)
app.post('/api/clothing/request-verification', rateLimit({ windowMs: 60 * 60 * 1000, max: 3, message: { error: 'Too many requests. Please try again later.' } }), async (req, res) => {
    const generic = { success: true, message: 'If that email belongs to a client account, a verification code has been sent.' };
    try {
        const email = String(req.body.email || '').trim().toLowerCase();
        if (!email) return res.status(400).json({ error: 'Email is required.' });

        const user = await pool.query('SELECT id, email FROM users WHERE (email = $1 OR username = $1) AND is_client = TRUE', [email]);
        const row = user.rows[0];
        if (!row || !row.email) return res.json(generic);

        const code = crypto.randomInt(100000, 1000000).toString();
        await pool.query(
            'UPDATE users SET verification_code = $1, verification_expires_at = $2 WHERE id = $3',
            [code, new Date(Date.now() + VERIFICATION_TTL_MS), row.id]
        );

        const emailHtml = `<h3>Clothing Matcher Access</h3><p>Your verification code is: <strong>${code}</strong></p><p>It expires in 15 minutes. Enter it to unlock unlimited uploads.</p>`;
        await sendEmail(row.email, 'Your Clothing Matcher Verification Code', emailHtml);
        res.json(generic);
    } catch (err) {
        logger.error('Request verification error:', err);
        res.status(500).json({ error: 'Failed to send verification code' });
    }
});

const clothingImageUrl = (item) => /^\d+$/.test(String(item.image_path)) ? `/api/clothing/image/${item.image_path}` : null;
const withImageUrl = (item) => (item ? { ...item, image_url: clothingImageUrl(item) } : item);

// Upload clothing item
app.post('/api/clothing/upload', rateLimit({ windowMs: 60 * 60 * 1000, max: 30, message: { error: 'Too many uploads. Please try again later.' } }), upload.single('image'), async (req, res) => {
    try {
        const { category_id, color_tags, style_tags, season_tags, brand, pattern } = req.body;
        const userId = normalizeUserId(req.session.userId);

        // Generate or get session ID for non-authenticated users
        let sessionId = req.session.sessionId;
        if (!userId && !sessionId) {
            sessionId = generateSessionId();
            req.session.sessionId = sessionId;
        }

        if (!req.file) {
            return res.status(400).json({ error: 'Image file is required' });
        }

        const limitCheck = await checkUploadLimit(category_id, userId, sessionId);
        if (!limitCheck.allowed) {
            return res.status(400).json({
                error: 'Upload limit reached',
                used: limitCheck.used,
                limit: limitCheck.limit
            });
        }

        const toTags = (v) => (typeof v === 'string' ? v.split(',').map(t => t.trim().slice(0, 40)).filter(Boolean).slice(0, 20) : []);
        const expiresAt = userId ? null : new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

        const fileId = await storeFile('clothing', req.file, { userId, sessionId });

        const result = await pool.query(`
                    INSERT INTO clothing_items
                    (session_id, user_id, category_id, image_path, color_tags, style_tags, season_tags, brand, pattern, expires_at)
                    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
                    RETURNING *
                `, [sessionId, userId, parseInt(category_id, 10), String(fileId), toTags(color_tags), toTags(style_tags), toTags(season_tags),
            typeof brand === 'string' ? brand.slice(0, 100) : null, typeof pattern === 'string' ? pattern.slice(0, 40) : null, expiresAt]);

        res.json({
            success: true,
            item: withImageUrl(result.rows[0]),
            limitStatus: limitCheck
        });
    } catch (err) {
        logger.error('Clothing upload error:', err);
        res.status(500).json({ error: 'Upload failed' });
    }
});

// Clothing images: only the owner (account or anonymous session) can view them.
app.get('/api/clothing/image/:id', async (req, res) => {
    if (!/^\d+$/.test(req.params.id)) return res.status(404).end();
    const userId = normalizeUserId(req.session.userId);
    const sessionId = req.session.sessionId || null;
    const result = await pool.query(
        `SELECT mime_type, file_size, data FROM stored_files
         WHERE id = $1 AND kind = 'clothing' AND (owner_user_id = $2 OR owner_session_id = $3)`,
        [req.params.id, userId, sessionId]
    );
    if (!result.rows[0]) return res.status(404).end();
    sendStoredFile(res, result.rows[0]);
});
// Handle multer errors for clothing upload
app.use('/api/clothing/upload', (err, req, res, next) => {
    if (err instanceof multer.MulterError) {
        if (err.code === 'LIMIT_FILE_SIZE') {
            return res.status(413).json({ error: 'File size exceeds 5MB limit' });
        }
        return res.status(400).json({ error: err.message });
    }
    if (err) {
        return res.status(400).json({ error: err.message });
    }
    next();
});

// Get user's clothing items
app.get('/api/clothing/', async (req, res) => {
    try {
        const userId = normalizeUserId(req.session.userId);
        const sessionId = req.session.sessionId || null;
        const categoryId = req.query.category_id;

        let query = `
                    SELECT ci.*, cc.name as category_name 
                    FROM clothing_items ci 
                    JOIN clothing_categories cc ON ci.category_id = cc.id 
                    WHERE (ci.user_id = $1 OR ci.session_id = $2)
                    AND (ci.expires_at IS NULL OR ci.expires_at > CURRENT_TIMESTAMP)
                `;
        let params = [userId, sessionId];

        if (categoryId) {
            query += ' AND ci.category_id = $3';
            params.push(categoryId);
        }

        query += ' ORDER BY ci.created_at DESC';

        const result = await pool.query(query, params);
        res.json({ items: result.rows.map(withImageUrl) });
    } catch (err) {
        logger.error('Get clothing error:', err);
        res.status(500).json({ error: 'Failed to retrieve clothing' });
    }
});

// Check upload limits
app.get('/api/clothing/check-limit', async (req, res) => {
    try {
        const userId = normalizeUserId(req.session.userId);
        const sessionId = req.session.sessionId || null;

        const categories = await pool.query('SELECT * FROM clothing_categories');
        const limits = {};

        for (const category of categories.rows) {
            limits[category.name] = await checkUploadLimit(category.id, userId, sessionId);
        }

        res.json({
            isClient: userId ? await checkClientStatus(userId) : false,
            limits
        });
    } catch (err) {
        logger.error('Check limit error:', err);
        res.status(500).json({ error: 'Failed to check limits' });
    }
});

// Alias for robustness
app.get('/api/clothing/limits', async (req, res) => {
    // Re-use logic from check-limit
    try {
        const userId = normalizeUserId(req.session.userId);
        const sessionId = req.session.sessionId || null;
        const categories = await pool.query('SELECT * FROM clothing_categories');
        const limits = {};
        for (const category of categories.rows) {
            limits[category.name] = await checkUploadLimit(category.id, userId, sessionId);
        }
        res.json({
            isClient: userId ? await checkClientStatus(userId) : false,
            limits
        });
    } catch (err) {
        logger.error('Check limit error (alias):', err);
        res.status(500).json({ error: 'Failed to check limits' });
    }
});

// Get clothing categories
app.get('/api/clothing/categories', async (req, res) => {
    try {
        const result = await pool.query('SELECT * FROM clothing_categories ORDER BY name');
        res.json({ categories: result.rows });
    } catch (err) {
        logger.error('Get categories error:', err);
        res.status(500).json({ error: 'Failed to get categories' });
    }
});

// Get matching items
app.get('/api/matches', async (req, res) => {
    try {
        const userId = normalizeUserId(req.session.userId);
        const sessionId = req.session.sessionId || null;
        const excludeId = req.query.exclude_id;

        // Get user's items
        const itemsQuery = `
                    SELECT * FROM clothing_items 
                    WHERE (user_id = $1 OR session_id = $2)
                    AND (expires_at IS NULL OR expires_at > CURRENT_TIMESTAMP)
                `;
        const itemsResult = await pool.query(itemsQuery, [userId, sessionId]);
        const userItems = itemsResult.rows;

        if (userItems.length < 2) {
            return res.json({ match: null, message: 'Upload more items to get matches' });
        }

        // Find a match (exclude current item if specified)
        const availableItems = excludeId
            ? userItems.filter(item => item.id !== parseInt(excludeId))
            : userItems;

        if (availableItems.length < 1) {
            return res.json({ match: null, message: 'No more items to match' });
        }

        // Simple matching: find items with different categories for variety
        const currentItem = excludeId
            ? userItems.find(item => item.id === parseInt(excludeId))
            : availableItems[Math.floor(Math.random() * availableItems.length)];

        const potentialMatches = availableItems.filter(item =>
            item.id !== currentItem.id &&
            item.category_id !== currentItem.category_id
        );

        if (potentialMatches.length === 0) {
            // Fallback: same category if no different categories available
            potentialMatches.push(...availableItems.filter(item => item.id !== currentItem.id));
        }

        if (potentialMatches.length > 0) {
            // Calculate match scores and pick best one
            const scoredMatches = potentialMatches.map(item => ({
                item: item,
                score: calculateMatchScore(currentItem, item)
            }));

            scoredMatches.sort((a, b) => b.score - a.score);
            const bestMatch = scoredMatches[0];

            // Generate style-based occasion
            const styles = [
                ...(Array.isArray(currentItem.style_tags) ? currentItem.style_tags : (currentItem.style_tags || '').split(',')),
                ...(Array.isArray(bestMatch.item.style_tags) ? bestMatch.item.style_tags : (bestMatch.item.style_tags || '').split(','))
            ].map(s => s.trim().toLowerCase());

            let occasion = 'Everyday Wear';
            if (styles.includes('formal')) {
                const choices = ['Gala Event', 'Wedding Guest', 'Black Tie Dinner', 'Award Ceremony'];
                occasion = choices[Math.floor(Math.random() * choices.length)];
            } else if (styles.includes('business') || styles.includes('professional')) {
                const choices = ['Board Meeting', 'Job Interview', 'Client Presentation', 'Corporate Event'];
                occasion = choices[Math.floor(Math.random() * choices.length)];
            } else if (styles.includes('stylish') || styles.includes('chic') || styles.includes('elegant')) {
                const choices = ['Dinner Date', 'Cocktail Hour', 'Art Gallery Opening', 'Fashion Event'];
                occasion = choices[Math.floor(Math.random() * choices.length)];
            } else if (styles.includes('casual')) {
                const choices = ['Weekend Brunch', 'Coffee Date', 'Casual Friday', 'Movie Night'];
                occasion = choices[Math.floor(Math.random() * choices.length)];
            }

            res.json({
                current_item: withImageUrl(currentItem),
                match: withImageUrl(bestMatch.item),
                score: bestMatch.score,
                occasion: occasion
            });
        } else {
            res.json({ match: null, message: 'No matches available' });
        }
    } catch (err) {
        logger.error('Match error:', err);
        res.status(500).json({ error: 'Failed to find match' });
    }
});

// Delete clothing item
app.delete('/api/clothing/:id', async (req, res) => {
    try {
        const userId = normalizeUserId(req.session.userId);
        const sessionId = req.session.sessionId || null;
        const itemId = req.params.id;

        const result = await pool.query(`
                    DELETE FROM clothing_items 
                    WHERE id = $1 AND (user_id = $2 OR session_id = $3)
                    RETURNING image_path
                `, [itemId, userId, sessionId]);

        if (result.rows.length > 0) {
            const imagePath = String(result.rows[0].image_path);
            if (/^\d+$/.test(imagePath)) {
                await pool.query("DELETE FROM stored_files WHERE id = $1 AND kind = 'clothing'", [imagePath]);
            }
            res.json({ success: true });
        } else {
            res.status(404).json({ error: 'Item not found' });
        }
    } catch (err) {
        logger.error('Delete error:', err);
        res.status(500).json({ error: 'Failed to delete item' });
    }
});

// ============================================
// Blog
// ============================================
// The four original posts are committed HTML files in blog/. Posts written or edited
// in the admin panel are stored in the blog_posts table (Render's disk is wiped on
// every deploy). A blog_posts row overrides the file with the same slug, and a row
// with status 'deleted' hides it.
const BLOG_DIR = path.join(__dirname, 'blog');
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const isValidSlug = (slug) => typeof slug === 'string' && slug.length <= 120 && SLUG_RE.test(slug);
const formatPostDate = (d = new Date()) => d.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'America/Los_Angeles' });

const blogUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 10 * 1024 * 1024 },
    fileFilter: imageFileFilter(/jpeg|jpg|png|webp|gif/)
});

app.post('/api/blog/upload-image', requireAdmin, (req, res, next) => {
    blogUpload.single('image')(req, res, (err) => {
        if (err) {
            return res.status(err.code === 'LIMIT_FILE_SIZE' ? 413 : 400)
                .json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'File size exceeds 10MB limit' : err.message });
        }
        next();
    });
}, async (req, res) => {
    if (!req.file) {
        return res.status(400).json({ error: 'No file uploaded' });
    }
    try {
        const result = await pool.query(
            `INSERT INTO blog_images (filename, original_name, mime_type, file_size, image_data)
             VALUES ($1, $2, $3, $4, $5) RETURNING id`,
            [`blog-${Date.now()}${path.extname(req.file.originalname).toLowerCase()}`, req.file.originalname, req.file.mimetype, req.file.size, req.file.buffer]
        );
        const imageId = result.rows[0].id;
        res.json({ success: true, url: `/api/blog/image/${imageId}`, imageId });
    } catch (error) {
        logger.error('Error storing blog image in database:', error);
        res.status(500).json({ error: 'Failed to store image in database' });
    }
});

app.get('/api/blog/image/:id', async (req, res) => {
    if (!/^\d+$/.test(req.params.id)) return res.status(404).json({ error: 'Image not found' });
    try {
        const result = await pool.query('SELECT mime_type, file_size, image_data FROM blog_images WHERE id = $1', [req.params.id]);
        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Image not found' });
        }
        const image = result.rows[0];
        res.set({
            'Content-Type': image.mime_type,
            'Content-Length': image.file_size,
            'Cache-Control': 'public, max-age=31536000, immutable',
            'X-Content-Type-Options': 'nosniff'
        });
        res.send(image.image_data);
    } catch (error) {
        logger.error('Error retrieving blog image from database:', error);
        res.status(500).json({ error: 'Failed to retrieve image' });
    }
});

function decodeEntities(text) {
    return String(text || '')
        .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

function readStaticPost(slug) {
    if (!isValidSlug(slug)) return null;
    const filePath = path.join(BLOG_DIR, `${slug}.html`);
    if (!fs.existsSync(filePath)) return null;
    const html = fs.readFileSync(filePath, 'utf8');
    const title = (html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/) || [])[1] || slug;
    const date = ((html.match(/Published on ([^•<(]+)/) || [])[1] || '').trim();
    const summary = (html.match(/<meta\s+name=["']description["']\s+content="([^"]*)"/i) || html.match(/<meta\s+name=["']description["']\s+content='([^']*)'/i) || [])[1] || '';
    let image = (html.match(/<meta\s+property=["']og:image["']\s+content=["']([^"']+)["']/i) || [])[1] || '';
    image = image.replace(SITE_URL, '');
    const content = ((html.match(/<div class="blog-content">([\s\S]*?)<a href="\.\.\/blog\.html" class="back-link">/) || [])[1] || '').trim();
    return { slug, title: decodeEntities(title.replace(/<[^>]+>/g, '').trim()), date, summary: decodeEntities(summary), image, content, source: 'file' };
}

function listStaticSlugs() {
    if (!fs.existsSync(BLOG_DIR)) return [];
    return fs.readdirSync(BLOG_DIR)
        .filter(f => f.endsWith('.html') && f !== 'index.html')
        .map(f => f.slice(0, -5))
        .filter(isValidSlug);
}

async function getBlogRows() {
    const result = await pool.query('SELECT * FROM blog_posts');
    return new Map(result.rows.map(r => [r.slug, r]));
}

const rowToPost = (row) => ({
    slug: row.slug, title: row.title, date: row.published_on, summary: row.summary,
    image: row.image || '', content: row.content, source: 'database', updatedAt: row.updated_at
});

// All visible posts, newest first.
async function listAllPosts() {
    const rows = await getBlogRows();
    const posts = [];
    for (const slug of listStaticSlugs()) {
        if (rows.has(slug)) continue;
        const post = readStaticPost(slug);
        if (post) posts.push(post);
    }
    for (const row of rows.values()) {
        if (row.status === 'published') posts.push(rowToPost(row));
    }
    posts.forEach(p => { p.url = `/blog/${p.slug}.html`; p.filename = `${p.slug}.html`; });
    posts.sort((a, b) => new Date(b.date) - new Date(a.date));
    return posts;
}

function renderBlogPost(post) {
    const url = `${SITE_URL}/blog/${post.slug}.html`;
    const title = escapeHtml(post.title);
    const summary = escapeHtml(post.summary);
    const image = post.image ? escapeHtml(post.image.startsWith('http') ? post.image : SITE_URL + post.image) : `${SITE_URL}/images/adria-hero-new.jpg`;
    const updated = post.updatedAt ? ` (Updated ${escapeHtml(formatPostDate(new Date(post.updatedAt)))})` : '';
    const jsonLd = JSON.stringify({
        '@context': 'https://schema.org',
        '@type': 'BlogPosting',
        headline: post.title,
        description: post.summary,
        datePublished: new Date(post.date).toString() === 'Invalid Date' ? undefined : new Date(post.date).toISOString().slice(0, 10),
        author: { '@type': 'Person', name: 'Adria Cross' },
        mainEntityOfPage: url,
        image
    }).replace(/</g, '\\u003c');
    return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>${title} | Adria Cross</title>
    <meta name="description" content="${summary}">
    <link rel="canonical" href="${url}">
    <meta property="og:type" content="article">
    <meta property="og:title" content="${title}">
    <meta property="og:description" content="${summary}">
    <meta property="og:url" content="${url}">
    <meta property="og:image" content="${image}">
    <meta name="twitter:card" content="summary_large_image">
    <link rel="icon" href="/images/icon-152x152.png">
    <link rel="stylesheet" href="/css/landing.min.css?v=3">
    <script type="application/ld+json">${jsonLd}</script>
    <style>
        .blog-post-header { text-align: center; margin-top: 8rem; margin-bottom: 3rem; padding: 0 1rem; }
        .blog-post-header h1 { font-size: 2.5rem; margin-bottom: 1rem; }
        .blog-meta { color: #595959; font-size: 0.9rem; }
        .blog-content { max-width: 800px; margin: 0 auto 4rem auto; padding: 2rem; background: #fff; border-radius: 16px; box-shadow: 0 4px 24px rgba(212, 165, 116, 0.08); line-height: 1.8; color: #444; }
        .blog-content h2, .blog-content h3 { margin-top: 2rem; margin-bottom: 1rem; }
        .blog-content ul { margin-left: 1.5rem; margin-bottom: 1.5rem; }
        .blog-content img { max-width: 100%; height: auto; border-radius: 8px; margin: 1rem 0; }
        .back-link { display: block; margin: 2rem auto; text-align: center; font-weight: 600; text-decoration: none; }
    </style>
</head>
<body>
    <nav class="top-nav">
        <div class="nav-container">
            <div class="nav-logo"><a href="/index.html" class="has-logo"><img src="/images/icon-152x152.png" class="logo-image" alt="" width="40" height="40"><span class="logo-text">Adria Cross</span></a></div>
            <ul class="nav-menu">
                <li><a href="/index.html">Home</a></li>
                <li><a href="/about.html">About</a></li>
                <li><a href="/services.html">Services</a></li>
                <li><a href="/blog.html" class="active">Blog</a></li>
                <li><a href="/contact.html">Contact</a></li>
            </ul>
        </div>
    </nav>
    <main id="main-content">
        <article>
            <div class="blog-post-header">
                <h1>${title}</h1>
                <p class="blog-meta">Published on ${escapeHtml(post.date)} • By Adria Cross${updated}</p>
            </div>
            <div class="blog-content">
                ${post.content}
                <a href="../blog.html" class="back-link">← Back to Blog</a>
            </div>
        </article>
    </main>
    <footer class="site-footer"><div class="footer-bottom"><p class="footer-copyright">© ${new Date().getFullYear()} Adria Cross. All rights reserved.</p></div></footer>
</body>
</html>`;
}

const blogPostSchema = Joi.object({
    title: Joi.string().trim().min(3).max(150).required(),
    summary: Joi.string().trim().min(10).max(300).required(),
    content: Joi.string().min(1).max(2 * 1024 * 1024).required(),
    image: Joi.string().max(500).allow('', null)
});

// Create Blog Post
app.post('/api/blog', requireAdmin, async (req, res) => {
    const { error, value } = blogPostSchema.validate(req.body, { stripUnknown: true });
    if (error) return res.status(400).json({ error: error.details[0].message });

    try {
        const slug = value.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '').slice(0, 100).replace(/-$/, '');
        if (!isValidSlug(slug)) {
            return res.status(400).json({ error: 'Please use a title with letters or numbers.' });
        }
        const rows = await getBlogRows();
        const existing = rows.get(slug);
        if ((existing && existing.status === 'published') || (!existing && readStaticPost(slug))) {
            return res.status(409).json({ error: 'A post with this title already exists. Please choose a different title.' });
        }

        await pool.query(
            `INSERT INTO blog_posts (slug, title, summary, content, image, status, published_on)
             VALUES ($1, $2, $3, $4, $5, 'published', $6)
             ON CONFLICT (slug) DO UPDATE SET title = $2, summary = $3, content = $4, image = $5, status = 'published', published_on = $6, updated_at = NULL`,
            [slug, value.title, value.summary, value.content, value.image || null, formatPostDate()]
        );
        res.status(201).json({ success: true, url: `/blog/${slug}.html` });
    } catch (err) {
        logger.error('Blog create error:', err);
        res.status(500).json({ error: 'Failed to publish post.' });
    }
});

// Public list of Blog Posts
app.get('/api/blog/public', async (req, res) => {
    try {
        const posts = (await listAllPosts()).map(({ content, source, updatedAt, ...p }) => p);
        res.setHeader('Cache-Control', 'no-store');
        res.json(posts);
    } catch (err) {
        logger.error('Public blog list error:', err);
        res.status(500).json({ error: 'Failed to list blog posts' });
    }
});

// List all Blog Posts (admin)
app.get('/api/blog', requireAdmin, async (req, res) => {
    try {
        res.json((await listAllPosts()).map(({ content, ...p }) => p));
    } catch (err) {
        logger.error('Blog list error:', err);
        res.status(500).json({ error: 'Failed to list blog posts' });
    }
});

// Get single Blog Post for editing
app.get('/api/blog/:slug', requireAdmin, async (req, res) => {
    const { slug } = req.params;
    if (!isValidSlug(slug)) return res.status(404).json({ error: 'Blog post not found' });
    try {
        const row = (await getBlogRows()).get(slug);
        const post = row ? (row.status === 'published' ? rowToPost(row) : null) : readStaticPost(slug);
        if (!post) return res.status(404).json({ error: 'Blog post not found' });
        res.json({ slug, title: post.title, summary: post.summary, content: post.content, image: post.image });
    } catch (err) {
        logger.error('Blog get error:', err);
        res.status(500).json({ error: 'Failed to get blog post' });
    }
});

// Update Blog Post
app.put('/api/blog/:slug', requireAdmin, async (req, res) => {
    const { slug } = req.params;
    if (!isValidSlug(slug)) return res.status(404).json({ error: 'Blog post not found' });
    const { error, value } = blogPostSchema.validate(req.body, { stripUnknown: true });
    if (error) return res.status(400).json({ error: error.details[0].message });

    try {
        const row = (await getBlogRows()).get(slug);
        const original = row ? (row.status === 'published' ? rowToPost(row) : null) : readStaticPost(slug);
        if (!original) return res.status(404).json({ error: 'Blog post not found' });

        await pool.query(
            `INSERT INTO blog_posts (slug, title, summary, content, image, status, published_on, updated_at)
             VALUES ($1, $2, $3, $4, $5, 'published', $6, CURRENT_TIMESTAMP)
             ON CONFLICT (slug) DO UPDATE SET title = $2, summary = $3, content = $4, image = $5, status = 'published', updated_at = CURRENT_TIMESTAMP`,
            [slug, value.title, value.summary, value.content, value.image || original.image || null, original.date || formatPostDate()]
        );
        res.json({ success: true, message: 'Blog post updated' });
    } catch (err) {
        logger.error('Blog update error:', err);
        res.status(500).json({ error: 'Failed to update blog post' });
    }
});

// Delete Blog Post
app.delete('/api/blog/:slug', requireAdmin, async (req, res) => {
    const { slug } = req.params;
    if (!isValidSlug(slug)) return res.status(404).json({ error: 'Blog post not found' });
    try {
        const row = (await getBlogRows()).get(slug);
        const hasFile = Boolean(readStaticPost(slug));
        if ((!row || row.status !== 'published') && !hasFile) {
            return res.status(404).json({ error: 'Blog post not found' });
        }
        if (hasFile) {
            // Keep a 'deleted' marker so the committed file stays hidden.
            await pool.query(
                `INSERT INTO blog_posts (slug, title, summary, content, status, published_on)
                 VALUES ($1, '', '', '', 'deleted', '')
                 ON CONFLICT (slug) DO UPDATE SET status = 'deleted'`,
                [slug]
            );
        } else {
            await pool.query('DELETE FROM blog_posts WHERE slug = $1', [slug]);
        }
        res.json({ success: true, message: 'Blog post deleted' });
    } catch (err) {
        logger.error('Blog delete error:', err);
        res.status(500).json({ error: 'Failed to delete blog post' });
    }
});

// Public pages that include admin-written posts
const notFoundPage = (res) => res.status(404).sendFile(path.join(__dirname, '404.html'));

app.get('/blog/:file', async (req, res, next) => {
    const match = req.params.file.match(/^(.+)\.html$/);
    if (!match || !isValidSlug(match[1])) return next();
    try {
        const row = (await getBlogRows()).get(match[1]);
        if (!row) return next(); // committed file (or 404)
        if (row.status !== 'published') return notFoundPage(res);
        res.set('Cache-Control', 'public, max-age=0, must-revalidate');
        res.type('html').send(renderBlogPost(rowToPost(row)));
    } catch (err) {
        next(err);
    }
});

app.get('/blog.html', async (req, res, next) => {
    try {
        let html = fs.readFileSync(path.join(__dirname, 'blog.html'), 'utf8');
        const rows = await getBlogRows();
        if (rows.size) {
            // Drop the static teaser of any post that was edited or deleted in admin.
            for (const slug of rows.keys()) {
                const re = new RegExp(`<article class="blog-article">(?:(?!</article>)[\\s\\S])*?href="blog/${slug}\\.html"[\\s\\S]*?</article>\\s*`, 'g');
                html = html.replace(re, '');
            }
            const published = [...rows.values()].filter(r => r.status === 'published')
                .sort((a, b) => new Date(b.published_on) - new Date(a.published_on));
            const teasers = published.map(r => `
            <article class="blog-article">
                <h2><a href="blog/${r.slug}.html" style="text-decoration: none; color: inherit;">${escapeHtml(r.title)}</a></h2>
                <p class="blog-meta">Published on ${escapeHtml(r.published_on)}</p>
                <p>${escapeHtml(r.summary)}</p>
                <a href="blog/${r.slug}.html" class="btn-cta btn-secondary-cta" style="padding: 0.5rem 1rem; font-size: 0.9rem; margin-top: 1rem; display: inline-block;">Read Article →</a>
            </article>`).join('');
            html = html.replace('<!-- Blog Article Summaries -->', `<!-- Blog Article Summaries -->${teasers}`);

            // Keep the structured data in step with the visible list.
            html = html.replace(/(<script type="application\/ld\+json">)([\s\S]*?)(<\/script>)/, (whole, open, json, close) => {
                try {
                    const data = JSON.parse(json);
                    if (!Array.isArray(data.blogPost)) return whole;
                    data.blogPost = data.blogPost.filter(p => !rows.has(((p.url || '').match(/\/blog\/([a-z0-9-]+)\.html$/) || [])[1]));
                    for (const r of published) {
                        data.blogPost.unshift({
                            '@type': 'BlogPosting',
                            headline: r.title,
                            description: r.summary,
                            url: `${SITE_URL}/blog/${r.slug}.html`,
                            author: { '@type': 'Person', name: 'Adria Cross' }
                        });
                    }
                    return `${open}\n${JSON.stringify(data, null, 2).replace(/</g, '\\u003c')}\n    ${close}`;
                } catch {
                    return whole;
                }
            });
        }
        res.set('Cache-Control', 'public, max-age=0, must-revalidate');
        res.type('html').send(html);
    } catch (err) {
        next(err);
    }
});

app.get('/search.json', async (req, res, next) => {
    try {
        let entries = JSON.parse(fs.readFileSync(path.join(__dirname, 'search.json'), 'utf8'));
        const rows = await getBlogRows();
        entries = entries.filter(e => !rows.has(((e.url || '').match(/^\/blog\/([a-z0-9-]+)\.html/) || [])[1]));
        for (const r of rows.values()) {
            if (r.status !== 'published') continue;
            entries.push({ title: r.title, category: 'Blog', url: `/blog/${r.slug}.html`, keywords: `blog, ${r.title.toLowerCase()}`, summary: r.summary });
        }
        res.set('Cache-Control', 'public, max-age=300');
        res.json(entries);
    } catch (err) {
        next(err);
    }
});

app.get('/sitemap.xml', async (req, res, next) => {
    try {
        let xml = fs.readFileSync(path.join(__dirname, 'sitemap.xml'), 'utf8');
        const rows = await getBlogRows();
        for (const r of rows.values()) {
            const re = new RegExp(`\\s*<url>\\s*<loc>${SITE_URL.replace(/\./g, '\\.')}/blog/${r.slug}\\.html</loc>[\\s\\S]*?</url>`, 'g');
            xml = xml.replace(re, '');
            if (r.status === 'published') {
                const lastmod = new Date(r.updated_at || r.created_at).toISOString().slice(0, 10);
                xml = xml.replace('</urlset>', `  <url>\n    <loc>${SITE_URL}/blog/${r.slug}.html</loc>\n    <lastmod>${lastmod}</lastmod>\n  </url>\n</urlset>`);
            }
        }
        res.type('application/xml').send(xml);
    } catch (err) {
        next(err);
    }
});
// ============================================
// Square Payment & Invoice Endpoints
// ============================================

app.get('/api/square/config', (req, res) => {
    if (!process.env.SQUARE_APPLICATION_ID) {
        return res.status(503).json({ error: 'Square not configured' });
    }
    res.json({
        applicationId: process.env.SQUARE_APPLICATION_ID,
        locationId: process.env.SQUARE_LOCATION_ID,
        environment: process.env.SQUARE_ENVIRONMENT || 'sandbox'
    });
});

const lookupService = (serviceId) => (Object.prototype.hasOwnProperty.call(SERVICE_CATALOG, serviceId) ? SERVICE_CATALOG[serviceId] : null);

// Card payment for a catalog service (price decided by the server)
app.post('/api/payments/create', paymentLimiter, async (req, res) => {
    if (!paymentsApi) {
        return res.status(503).json({ error: 'Payment processing not available' });
    }

    const { error, value } = Joi.object({
        sourceId: Joi.string().max(500).required(),
        serviceId: Joi.string().required(),
        customerEmail: Joi.string().email().max(254).required()
    }).validate(req.body, { stripUnknown: true });
    if (error) return res.status(400).json({ error: error.details[0].message });

    const service = lookupService(value.serviceId);
    if (!service) return res.status(400).json({ error: 'Unknown service.' });

    try {
        const paymentResult = await paymentsApi.createPayment({
            sourceId: value.sourceId,
            idempotencyKey: crypto.randomUUID(),
            amountMoney: { amount: BigInt(service.price * 100), currency: 'USD' },
            locationId: process.env.SQUARE_LOCATION_ID,
            note: service.name,
            buyerEmailAddress: value.customerEmail
        });
        const payment = paymentResult.result.payment;

        sendEmail(value.customerEmail, 'Payment Confirmation - Adria Cross', `
            <h2>Payment Confirmation</h2>
            <p>Thank you for your payment!</p>
            <p><strong>Amount:</strong> $${service.price.toFixed(2)}</p>
            <p><strong>Service:</strong> ${escapeHtml(service.name)}</p>
            <p><strong>Transaction ID:</strong> ${escapeHtml(payment.id)}</p>
            <p>We look forward to working with you!</p>
            <p>Best,<br>Adria Cross</p>`);
        sendEmail(ADMIN_EMAIL, `Payment received: ${service.name}`, `<p><strong>${escapeHtml(value.customerEmail)}</strong> paid $${service.price.toFixed(2)} for ${escapeHtml(service.name)}.</p>`);

        res.json({ success: true, paymentId: payment.id, status: payment.status });
    } catch (err) {
        logger.error('Payment Error:', { message: err.message, errors: err.result?.errors });
        res.status(502).json({ error: 'Payment failed. Your card was not charged. Please check your details and try again.' });
    }
});

// Create and send an invoice (admin)
app.post('/api/invoices/create', requireAdmin, async (req, res) => {
    if (!invoicesApi || !customersApi || !ordersApi || !process.env.SQUARE_LOCATION_ID) {
        return res.status(503).json({ error: 'Invoice creation not available' });
    }

    const { error, value } = Joi.object({
        customerEmail: Joi.string().email().required(),
        customerName: Joi.string().max(100).allow(''),
        amount: Joi.number().positive().max(100000).required(),
        description: Joi.string().max(1000).required(),
        dueDate: Joi.string().pattern(DATE_RE).allow('')
    }).validate(req.body, { stripUnknown: true });
    if (error) return res.status(400).json({ error: error.details[0].message });

    try {
        const { customerEmail, customerName, amount, description, dueDate } = value;
        let customerId;
        const searchResult = await customersApi.searchCustomers({
            query: { filter: { emailAddress: { exact: customerEmail } } }
        });
        if (searchResult.result.customers && searchResult.result.customers.length > 0) {
            customerId = searchResult.result.customers[0].id;
        } else {
            const createResult = await customersApi.createCustomer({ emailAddress: customerEmail, givenName: customerName || 'Client' });
            customerId = createResult.result.customer.id;
        }

        const idempotencyKey = crypto.randomUUID();
        // Square invoices need an order that carries the amount.
        const orderResult = await squareOrder(amount, description, customerId);

        const invoiceResult = await invoicesApi.createInvoice({
            invoice: {
                locationId: process.env.SQUARE_LOCATION_ID,
                orderId: orderResult,
                primaryRecipient: { customerId },
                paymentRequests: [{
                    requestType: 'BALANCE',
                    dueDate: dueDate || new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString().split('T')[0],
                    automaticPaymentSource: 'NONE'
                }],
                deliveryMethod: 'EMAIL',
                acceptedPaymentMethods: { card: true, squareGiftCard: false, bankAccount: false, buyNowPayLater: false, cashAppPay: false },
                invoiceNumber: `ACE-${Date.now()}`,
                title: 'Style Consultation Services',
                description
            },
            idempotencyKey
        });

        const invoice = invoiceResult.result.invoice;
        await invoicesApi.publishInvoice(invoice.id, { version: invoice.version, idempotencyKey: crypto.randomUUID() });

        res.json({ success: true, invoiceId: invoice.id, invoiceNumber: invoice.invoiceNumber, status: 'SENT' });
    } catch (err) {
        logger.error('Invoice Error:', { message: err.message, errors: err.result?.errors });
        res.status(502).json({ error: 'Invoice creation failed', details: err.result?.errors?.[0]?.detail || err.message });
    }
});

async function squareOrder(amount, description, customerId) {
    const result = await ordersApi.createOrder({
        order: {
            locationId: process.env.SQUARE_LOCATION_ID,
            customerId,
            lineItems: [{ name: description.slice(0, 500), quantity: '1', basePriceMoney: { amount: BigInt(Math.round(amount * 100)), currency: 'USD' } }]
        },
        idempotencyKey: crypto.randomUUID()
    });
    return result.result.order.id;
}

// List invoices (admin)
app.get('/api/invoices', requireAdmin, async (req, res) => {
    if (!invoicesApi || !process.env.SQUARE_LOCATION_ID) {
        return res.json({ invoices: [], notConfigured: true });
    }

    try {
        const result = await invoicesApi.listInvoices(process.env.SQUARE_LOCATION_ID, undefined, 50);
        const invoices = (result.result?.invoices || []).map(inv => ({
            id: inv.id,
            invoiceNumber: inv.invoiceNumber,
            title: inv.title,
            description: inv.description,
            status: inv.status,
            dueDate: inv.paymentRequests?.[0]?.dueDate,
            createdAt: inv.createdAt,
            publicUrl: inv.publicUrl
        }));
        res.json({ invoices });
    } catch (err) {
        logger.error('List Invoices Error:', { message: err.message, errors: err.result?.errors });
        res.status(502).json({ error: 'Failed to list invoices', details: err.result?.errors?.[0]?.detail || err.message });
    }
});

// Square-hosted checkout for a catalog service. The browser is redirected to Square;
// nothing is emailed to the address typed in, so this can't be used to send mail.
app.post('/api/payments/checkout', paymentLimiter, async (req, res) => {
    if (!checkoutApi || !process.env.SQUARE_LOCATION_ID) {
        return res.status(503).json({ error: 'Online checkout is not available right now. Please email adria@adriacrossedit.com to book.' });
    }

    const { error, value } = Joi.object({
        serviceId: Joi.string().required(),
        customerEmail: Joi.string().email().max(254).required(),
        customerName: Joi.string().max(100).allow('')
    }).validate(req.body, { stripUnknown: true });
    if (error) return res.status(400).json({ error: error.details[0].message });

    const service = lookupService(value.serviceId);
    if (!service) return res.status(400).json({ error: 'Unknown service.' });

    try {
        const paymentLinkResult = await checkoutApi.createPaymentLink({
            idempotencyKey: crypto.randomUUID(),
            description: service.name,
            quickPay: {
                name: service.name,
                locationId: process.env.SQUARE_LOCATION_ID,
                priceMoney: { amount: BigInt(service.price * 100), currency: 'USD' }
            },
            prePopulatedData: { buyerEmail: value.customerEmail },
            checkoutOptions: { redirectUrl: `${baseUrl(req)}/services.html?payment=complete` }
        });

        const checkoutUrl = paymentLinkResult.result?.paymentLink?.url;
        if (!checkoutUrl) throw new Error('Square API did not return a payment link URL');

        res.json({ success: true, checkoutUrl });
    } catch (err) {
        logger.error('Payment Link Error:', { message: err.message, errors: err.result?.errors });
        res.status(502).json({ error: 'Could not start checkout. Please try again or email adria@adriacrossedit.com.' });
    }
});

// Admin: custom-amount payment link emailed to a client (the "Invoices" tab).
app.post('/api/admin/payment-link', requireAdmin, async (req, res) => {
    if (!checkoutApi || !process.env.SQUARE_LOCATION_ID) {
        return res.status(503).json({ error: 'Square is not connected yet. Add the Square settings in Render.' });
    }
    const { error, value } = Joi.object({
        amount: Joi.number().positive().max(100000).required(),
        description: Joi.string().trim().max(500).required(),
        customerEmail: Joi.string().email().max(254).required(),
        customerName: Joi.string().max(100).allow('')
    }).validate(req.body, { stripUnknown: true });
    if (error) return res.status(400).json({ error: error.details[0].message });

    try {
        const { amount, description, customerEmail } = value;
        const cents = Math.round(amount * 100);
        const result = await checkoutApi.createPaymentLink({
            idempotencyKey: crypto.randomUUID(),
            description,
            quickPay: { name: description, locationId: process.env.SQUARE_LOCATION_ID, priceMoney: { amount: BigInt(cents), currency: 'USD' } },
            prePopulatedData: { buyerEmail: customerEmail }
        });
        const checkoutUrl = result.result?.paymentLink?.url;
        if (!checkoutUrl) throw new Error('Square API did not return a payment link URL');

        const formatted = `$${(cents / 100).toFixed(2)}`;
        const name = escapeHtml(value.customerName || 'there');
        const sent = await sendEmail(customerEmail, `Payment Request: ${description} - ${formatted}`, `
            <h3>Payment Request</h3>
            <p>Hi ${name},</p>
            <p>Thank you for your business! A payment of <strong>${formatted}</strong> is requested for:</p>
            <p><em>${escapeHtml(description)}</em></p>
            <p style="text-align: center; margin: 30px 0;">
                <a href="${escapeHtml(checkoutUrl)}" style="background: #8a6a2f; color: white; padding: 15px 30px; text-decoration: none; border-radius: 5px; display: inline-block; font-weight: bold;">Pay Now - ${formatted}</a>
            </p>
            <p>Or copy and paste this link into your browser:</p>
            <p style="word-break: break-all; color: #666;">${escapeHtml(checkoutUrl)}</p>
            <p>Best,<br>Adria Cross</p>`);

        res.json({ success: true, checkoutUrl, emailed: sent });
    } catch (err) {
        logger.error('Admin payment link error:', { message: err.message, errors: err.result?.errors });
        res.status(502).json({ error: 'Could not create the payment link.', details: err.result?.errors?.[0]?.detail || err.message });
    }
});

// Square webhooks must be signed with the subscription's signature key.
app.post('/api/square/webhook', (req, res) => {
    const signatureKey = process.env.SQUARE_WEBHOOK_SIGNATURE_KEY;
    const notificationUrl = process.env.SQUARE_WEBHOOK_URL || `${SITE_URL}/api/square/webhook`;
    if (!signatureKey) {
        return res.status(503).json({ error: 'Webhook not configured' });
    }
    const expected = crypto.createHmac('sha256', signatureKey).update(notificationUrl + (req.rawBody || '')).digest('base64');
    const given = String(req.get('x-square-hmacsha256-signature') || '');
    if (given.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected))) {
        return res.status(401).json({ error: 'Invalid signature' });
    }

    const event = req.body || {};
    logger.info(`Received Square Webhook: ${event.type}`);
    if (event.type === 'payment.updated' || event.type === 'invoice.payment_made') {
        const money = event.data?.object?.payment?.amount_money;
        const amount = money ? `${(Number(money.amount) / 100).toFixed(2)} ${money.currency}` : 'N/A';
        sendEmail(ADMIN_EMAIL, 'Square Payment Notification', `<h3>Payment Event</h3><p>Type: ${escapeHtml(event.type)}</p><p>Amount: ${escapeHtml(amount)}</p>`);
    }
    res.sendStatus(200);
});

// ============================================
// Static files, redirects and 404
// ============================================
const cacheOptions = {
    maxAge: '1d',
    index: ['index.html'],
    setHeaders: (res, filePath) => {
        if (filePath.endsWith('.html')) {
            res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
        } else if (/\.(js|css)$/.test(filePath)) {
            // Versioned with ?v=N in the HTML.
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        } else if (/\.(webp|png|jpe?g|gif|ico|svg|woff2?)$/.test(filePath)) {
            res.setHeader('Cache-Control', 'public, max-age=2592000');
        }
    }
};

// Only these parts of the project folder are public. Everything else in the repo
// (server code, logs, databases, configs, docs) must never be served.
const PUBLIC_DIRS = ['/css/', '/js/', '/images/', '/blog/', '/clothing-matcher/', '/uploads/blog/'];
const PUBLIC_ROOT_FILES = new Set(['/', '/robots.txt', '/manifest.json', '/sw.js', '/favicon.ico']);
const PUBLIC_EXTENSIONS = /\.(html|css|js|png|jpe?g|webp|gif|svg|ico|woff2?)$/i;
const isPublicPath = (p) => {
    if (p.includes('/.') || p.includes('..')) return false;
    if (PUBLIC_ROOT_FILES.has(p)) return true;
    if (/^\/[a-z0-9-]+\.html$/i.test(p)) return true;
    return PUBLIC_DIRS.some(dir => p.startsWith(dir)) && (p.endsWith('/') || PUBLIC_EXTENSIONS.test(p));
};

// Old and duplicate URLs
app.get(['/blog', '/blog/', '/blog/index.html'], (req, res) => res.redirect(301, '/blog.html'));
app.get('/blog/posts/:file', (req, res) => {
    const slug = (req.params.file.match(/^([a-z0-9-]+)\.html$/) || [])[1];
    res.redirect(301, slug ? `/blog/${slug}.html` : '/blog.html');
});
app.get('/favicon.ico', (req, res) => res.redirect(301, '/images/icon-152x152.png'));
app.get('/admin', (req, res) => res.redirect(301, '/admin.html'));

// Private pages should never be indexed or cached by shared caches.
app.use(['/admin.html', '/member-portal.html', '/login.html', '/intake-form.html'], (req, res, next) => {
    res.set('X-Robots-Tag', 'noindex, nofollow');
    next();
});

app.use('/clothing-matcher', (req, res, next) => {
    if (!req.session.userId && !req.session.sessionId) {
        req.session.sessionId = generateSessionId();
    }
    next();
});
app.get('/clothing-matcher', (req, res, next) => {
    // Express ignores the trailing slash when matching, so check the raw path.
    if (req.originalUrl.split('?')[0] === '/clothing-matcher') return res.redirect(301, '/clothing-matcher/');
    next();
});

const staticFiles = express.static(__dirname, { ...cacheOptions, dotfiles: 'deny' });
app.use((req, res, next) => {
    if ((req.method === 'GET' || req.method === 'HEAD') && isPublicPath(req.path)) {
        return staticFiles(req, res, next);
    }
    next();
});

// 404: JSON for the API, the site's 404 page for everything else
app.use((req, res) => {
    if (req.path.startsWith('/api/')) {
        return res.status(404).json({ error: 'Not found' });
    }
    notFoundPage(res);
});

// Error handling middleware
app.use((err, req, res, next) => {
    logger.error(`${err.message}\n${err.stack}`);
    if (res.headersSent) return next(err);
    res.status(err.status && err.status < 500 ? err.status : 500).json({ error: err.status && err.status < 500 ? err.message : 'Internal Server Error' });
});

// Remove expired anonymous Clothing Matcher items and their images every hour.
async function cleanupExpiredClothing() {
    try {
        await pool.query(`DELETE FROM stored_files WHERE kind = 'clothing' AND id::text IN (
            SELECT image_path FROM clothing_items WHERE expires_at IS NOT NULL AND expires_at < CURRENT_TIMESTAMP)`);
        await pool.query('DELETE FROM clothing_items WHERE expires_at IS NOT NULL AND expires_at < CURRENT_TIMESTAMP');
    } catch (err) {
        logger.error('Clothing cleanup failed:', err);
    }
}

const ready = initDb();

if (require.main === module) {
    // Don't accept traffic until migrations have finished.
    ready.then(() => {
        setInterval(cleanupExpiredClothing, 60 * 60 * 1000).unref();
        app.listen(port, () => logger.info(`Run: http://localhost:${port}`));
    }).catch((err) => {
        logger.error('Fatal: database initialization failed:', err);
        process.exit(1);
    });
}

module.exports = { app, pool, ready };
