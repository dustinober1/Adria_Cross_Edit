// middleware/auth.js

// Logged-in user id from either Passport (Google) or a password login session.
// Anonymous Clothing Matcher visitors only get a string session id, never a numeric userId.
const currentUserId = (req) => {
    if (req.isAuthenticated && req.isAuthenticated() && req.user) return req.user.id;
    if (req.session && typeof req.session.userId === 'number' && req.session.userId) return req.session.userId;
    return null;
};

// Google sign-ups must accept the Terms of Service before using their account.
const needsTos = (req) => Boolean(req.user && !req.user.tos_accepted_at && req.user.role !== 'admin');

const isAuthenticated = (req, res, next) => {
    if (!currentUserId(req)) {
        return res.status(401).json({ error: 'Unauthorized', message: 'Please log in to continue.' });
    }
    if (needsTos(req)) {
        return res.status(403).json({ error: 'tos_required', message: 'Please accept the Terms of Service to continue.', redirect: '/auth/tos-acceptance' });
    }
    next();
};

// Admin check: the role is read from the database on every request, so a demoted
// or deleted admin loses access immediately.
const createRequireAdmin = (pool) => async (req, res, next) => {
    const userId = currentUserId(req);
    if (!userId) {
        return res.status(401).json({ error: 'Unauthorized', message: 'Please log in to continue.' });
    }
    try {
        const result = await pool.query('SELECT role FROM users WHERE id = $1', [userId]);
        if (result.rows[0] && result.rows[0].role === 'admin') return next();
        return res.status(403).json({ error: 'Forbidden', message: 'Admin access required.' });
    } catch (err) {
        return next(err);
    }
};

module.exports = {
    currentUserId,
    isAuthenticated,
    createRequireAdmin
};
