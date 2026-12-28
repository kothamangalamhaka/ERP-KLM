// middlewares/auth.js
const jwt = require('jsonwebtoken');
require('dotenv').config();

const JWT_SECRET = process.env.JWT_SECRET;

const verifyToken = async (req, res, next) => {
    const token = req.headers.authorization?.split(' ')[1];
    if (!token) return res.status(401).json({ success: false, message: 'No token provided' });
    let decoded;
    try {
        decoded = jwt.verify(token, JWT_SECRET);
        if (decoded.scope || decoded.purpose || decoded.module || (!decoded.id && !decoded.role)) {
            return res.status(403).json({ success: false, message: 'Access Denied: Invalid token scope.' });
        }
    } catch (e) {
        return res.status(401).json({ success: false, message: 'Invalid session' });
    }

    try {
        if (!decoded.id || !decoded.username) {
            return res.status(401).json({ success: false, message: 'Invalid token identity.' });
        }
        let userRes = await pool.query(
            'SELECT role, status FROM users WHERE id = $1 AND LOWER(username) = LOWER($2)',
            [decoded.id, String(decoded.username).trim()],
        );
        if (userRes.rows.length === 0) {
            userRes = await pool.query(
                'SELECT role, status FROM timesheet_users WHERE id = $1 AND LOWER(username) = LOWER($2)',
                [decoded.id, String(decoded.username).trim()],
            );
        }
        if (userRes.rows.length === 0) {
            userRes = await pool.query(
                'SELECT role, status FROM invoicedatauser WHERE id = $1 AND LOWER(username) = LOWER($2)',
                [decoded.id, String(decoded.username).trim()],
            );
            if (userRes.rows.length > 0 && userRes.rows[0].status === 'Approved') {
                userRes.rows[0].status = 'Active';
            }
        }
        if (userRes.rows.length === 0 || userRes.rows[0].status !== 'Active') {
            return res.status(401).json({ success: false, message: 'Account disabled or not found.' });
        }
        req.user = { ...decoded, role: userRes.rows[0].role };
        next();
    } catch (dbErr) {
        console.error('Auth DB check error:', dbErr.message);
        return res.status(503).json({ success: false, message: 'Temporary authentication error.' });
    }
};

const verifyModuleToken = (...allowedModules) => (req, res, next) => {
    const token = req.headers.authorization?.split(' ')[1];
    if (!token) return res.status(401).json({ success: false, message: 'No token provided' });
    try {
        const decoded = jwt.verify(token, JWT_SECRET);
        if (decoded.scope || decoded.purpose || (!decoded.id && !decoded.role)) {
            return res.status(403).json({ success: false, message: 'Access Denied: Invalid token scope.' });
        }
        if (!decoded.module || !allowedModules.includes(decoded.module)) {
            return res.status(403).json({ success: false, message: 'Access Denied: Invalid module token.' });
        }
        req.user = decoded;
        next();
    } catch (e) {
        return res.status(401).json({ success: false, message: 'Invalid session' });
    }
};

const verifySuperAdmin = async (req, res, next) => {
    const token = req.headers.authorization?.split(' ')[1];
    if (!token) return res.status(401).json({ success: false, message: 'No token provided' });
    let decoded;
    try {
        decoded = jwt.verify(token, JWT_SECRET);
        if (decoded.scope || decoded.purpose || decoded.module || (!decoded.id && !decoded.role)) {
            return res.status(403).json({ success: false, message: 'Access Denied: Invalid token scope.' });
        }
    } catch (e) {
        return res.status(401).json({ success: false, message: 'Invalid token' });
    }

    try {
        if (!decoded.id || !decoded.username) {
            return res.status(401).json({ success: false, message: 'Invalid token identity.' });
        }
        let userRes = await pool.query(
            'SELECT role, status FROM users WHERE id = $1 AND LOWER(username) = LOWER($2)',
            [decoded.id, String(decoded.username).trim()],
        );
        if (userRes.rows.length === 0) {
            userRes = await pool.query(
                'SELECT role, status FROM timesheet_users WHERE id = $1 AND LOWER(username) = LOWER($2)',
                [decoded.id, String(decoded.username).trim()],
            );
        }
        if (userRes.rows.length === 0 || userRes.rows[0].status !== 'Active') {
            return res.status(401).json({ success: false, message: 'Account disabled or not found.' });
        }
        const roleNorm = String(userRes.rows[0].role || '').trim().toLowerCase();
        if (!['super admin', 'super_admin', 'superadmin'].includes(roleNorm)) {
            return res.status(403).json({ success: false, message: 'Access Denied: Super Admin only.' });
        }
        req.user = { ...decoded, role: userRes.rows[0].role };
        next();
    } catch (dbErr) {
        console.error('SuperAdmin DB check error:', dbErr.message);
        return res.status(503).json({ success: false, message: 'Temporary authentication error.' });
    }
};

const pool = require('../config/db');

const verifyEditor = async (req, res, next) => {
    const token = req.headers.authorization?.split(' ')[1];
    if (!token) return res.status(401).json({ success: false, message: 'No token provided' });
    
    let decoded;
    try {
        // Step 1: Verify the JWT Token first
        decoded = jwt.verify(token, JWT_SECRET);
        if (decoded.scope || decoded.purpose || (decoded.module && decoded.module !== 'timesheet')) {
            return res.status(403).json({ success: false, message: 'Access Denied: Invalid token scope.' });
        }
        if (!decoded.id || !decoded.username) {
            return res.status(401).json({ success: false, message: 'Invalid token identity.' });
        }
    } catch (e) {
        // Only trigger token errors for actual JWT failures
        return res.status(401).json({ success: false, message: 'Invalid token' });
    }

    try {
        // Step 2: Match BOTH id AND username in timesheet_users (prevents cross-table ID confusion)
        const userRes = await pool.query(
            "SELECT role, status FROM timesheet_users WHERE id = $1 AND LOWER(username) = LOWER($2)",
            [decoded.id, String(decoded.username).trim()]
        );
        if (userRes.rows.length === 0 || userRes.rows[0].status !== 'Active') {
            return res.status(401).json({ success: false, message: 'User inactive or not found.' });
        }

        const currentRole = userRes.rows[0].role;
        const allowedRoles = ['Super Admin', 'Admin', 'Site Coordinator', 'Editor'];
        
        if (!allowedRoles.includes(currentRole)) {
            return res.json({ success: false, message: 'Access Denied.' });
        }

        req.user = { ...decoded, role: currentRole };
        next();
    } catch (dbError) {
        console.error("Database Error in Auth Middleware:", dbError.message);
        // Return a general error so the frontend doesn't log the user out
        return res.json({ success: false, message: 'Database connection error. Please try again.' });
    }
};

const verifyOwnEqToken = async (req, res, next) => {
    const token = req.headers.authorization?.split(' ')[1];
    if (!token) return res.status(401).json({ success: false, message: 'No token provided' });

    let decoded;
    try {
        decoded = jwt.verify(token, JWT_SECRET);
        if (decoded.scope || decoded.purpose || decoded.module !== 'own_equipment') {
            return res.status(403).json({ success: false, message: 'Access Denied: Invalid token scope.' });
        }
        if (!decoded.id || !decoded.username) {
            return res.status(401).json({ success: false, message: 'Invalid token identity.' });
        }
    } catch (e) {
        return res.status(401).json({ success: false, message: 'Invalid session' });
    }

    try {
        const userRes = await pool.query(
            'SELECT role, status FROM employloguser WHERE id = $1 AND LOWER(username) = LOWER($2)',
            [decoded.id, String(decoded.username).trim()],
        );
        if (userRes.rows.length === 0 || userRes.rows[0].status !== 'approved') {
            return res.status(401).json({ success: false, message: 'Account disabled or not found.' });
        }
        req.user = { ...decoded, role: userRes.rows[0].role };
        next();
    } catch (dbErr) {
        console.error('Own EQ Auth DB check error:', dbErr.message);
        return res.status(503).json({ success: false, message: 'Temporary authentication error.' });
    }
};

const verifyOwnEqEditor = async (req, res, next) => {
    verifyOwnEqToken(req, res, () => {
        const roleNorm = String(req.user?.role || '').trim().toLowerCase().replace(/[_\s-]+/g, '');
        if (!['superadmin', 'admin', 'editor', 'sitecoordinator', 'user'].includes(roleNorm)) {
            return res.status(403).json({ success: false, message: 'Access Denied.' });
        }
        next();
    });
};

module.exports = {
    verifyToken,
    verifyModuleToken,
    verifySuperAdmin,
    verifyEditor,
    verifyOwnEqToken,
    verifyOwnEqEditor
};