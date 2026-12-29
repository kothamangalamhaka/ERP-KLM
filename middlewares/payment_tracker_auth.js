// middlewares/payment_tracker_auth.js
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const pool = require('../config/db');

const VALID_ROLES = ['viewer', 'editor', 'admin', 'super_admin'];
const PT_MODULE_NAME = 'payment_tracker';

// Pre-computed dummy bcrypt hash (12 rounds) for constant-time login response
// when username/email does not exist (prevents timing-based user enumeration).
const DUMMY_PASSWORD_HASH = '$2b$12$C6UzMDM.H6dfI/f/IKxGhu6cY1n4r0l1lB3C0Y4mC8X6aV9Q2W7mK';

function getPtJwtSecret() {
    const secret = process.env.PAYMENT_TRACKER_JWT_SECRET || process.env.JWT_SECRET;
    if (!secret || secret === 'fallback_secret' || secret.length < 16) {
        throw new Error('PAYMENT_TRACKER_JWT_SECRET (or strong JWT_SECRET) must be configured in .env');
    }
    return secret;
}

function getPtOtpSecret() {
    return process.env.PAYMENT_TRACKER_OTP_SECRET || getPtJwtSecret();
}

function hashPtOtp(userId, otp) {
    return crypto
        .createHmac('sha256', getPtOtpSecret())
        .update(`${String(userId)}:${String(otp || '').trim()}`)
        .digest('hex');
}

function safeHexMatch(expectedHex, actualHex) {
    try {
        const a = Buffer.from(String(expectedHex || ''), 'hex');
        const b = Buffer.from(String(actualHex || ''), 'hex');
        if (a.length === 0 || a.length !== b.length) return false;
        return crypto.timingSafeEqual(a, b);
    } catch (_) {
        return false;
    }
}

function signPtToken(user) {
    return jwt.sign(
        {
            module: PT_MODULE_NAME,
            id: Number(user.id),
            username: user.username,
            full_name: user.full_name,
            email: user.email,
            role: user.role,
            tv: Number(user.token_version || 1),
        },
        getPtJwtSecret(),
        {
            algorithm: 'HS256',
            expiresIn: '12h',
        },
    );
}

function extractBearerToken(req) {
    const authHeader = req.headers.authorization || '';
    if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
        return authHeader.slice(7).trim();
    }
    return '';
}

async function requirePtAuth(req, res, next) {
    const token = extractBearerToken(req);
    if (!token) {
        return res.status(401).json({
            success: false,
            code: 'AUTH_REQUIRED',
            message: 'Authentication required. Please sign in.',
        });
    }

    let decoded;
    try {
        decoded = jwt.verify(token, getPtJwtSecret(), { algorithms: ['HS256'] });
        if (
            !decoded ||
            decoded.module !== PT_MODULE_NAME ||
            decoded.scope ||
            decoded.purpose ||
            !Number.isInteger(Number(decoded.id)) ||
            !decoded.username
        ) {
            return res.status(403).json({
                success: false,
                code: 'INVALID_SCOPE',
                message: 'Access denied: invalid Payment Tracker session token.',
            });
        }
    } catch (err) {
        return res.status(401).json({
            success: false,
            code: 'TOKEN_INVALID',
            message: 'Session expired or invalid. Please sign in again.',
        });
    }

    try {
        const dbRes = await pool.query(
            `SELECT id, username, full_name, email, role, is_approved, is_active, token_version
             FROM invoice_payment_tracker
             WHERE id = $1 AND LOWER(username) = LOWER($2)
             LIMIT 1`,
            [Number(decoded.id), String(decoded.username).trim()],
        );

        if (dbRes.rows.length === 0) {
            return res.status(401).json({
                success: false,
                code: 'ACCOUNT_NOT_FOUND',
                message: 'Account not found. Please sign in again.',
            });
        }

        const user = dbRes.rows[0];
        if (!user.is_active) {
            return res.status(403).json({
                success: false,
                code: 'ACCOUNT_DISABLED',
                message: 'Your account has been deactivated. Contact Super Admin.',
            });
        }
        if (!user.is_approved) {
            return res.status(403).json({
                success: false,
                code: 'PENDING_APPROVAL',
                message: 'Your account is pending Admin/Super Admin approval.',
            });
        }
        if (Number(decoded.tv || 0) !== Number(user.token_version || 1)) {
            return res.status(401).json({
                success: false,
                code: 'SESSION_REVOKED',
                message: 'Session invalidated. Please sign in again.',
            });
        }
        if (!VALID_ROLES.includes(user.role)) {
            return res.status(403).json({
                success: false,
                code: 'INVALID_ROLE',
                message: 'Invalid account role. Contact Super Admin.',
            });
        }

        req.ptUser = {
            id: user.id,
            username: user.username,
            full_name: user.full_name,
            email: user.email,
            role: user.role,
        };
        next();
    } catch (dbErr) {
        console.error('Payment Tracker auth DB check error:', dbErr.message);
        return res.status(503).json({
            success: false,
            message: 'Temporary authentication error. Please try again.',
        });
    }
}

function requirePtRole(...allowedRoles) {
    const normalizedAllowed = allowedRoles.map((r) => String(r).trim().toLowerCase());
    return (req, res, next) => {
        if (!req.ptUser) {
            return res.status(401).json({
                success: false,
                code: 'AUTH_REQUIRED',
                message: 'Authentication required.',
            });
        }
        const role = String(req.ptUser.role || '').trim().toLowerCase();
        if (!normalizedAllowed.includes(role)) {
            return res.status(403).json({
                success: false,
                code: 'FORBIDDEN',
                message: 'Permission denied for your role.',
            });
        }
        next();
    };
}

module.exports = {
    VALID_ROLES,
    PT_MODULE_NAME,
    DUMMY_PASSWORD_HASH,
    getPtJwtSecret,
    hashPtOtp,
    safeHexMatch,
    signPtToken,
    requirePtAuth,
    requirePtRole,
};