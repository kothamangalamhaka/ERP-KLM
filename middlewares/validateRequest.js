// middlewares/validateRequest.js
// Global request validation & sanitization middleware for POST/PUT/PATCH endpoints.

const MAX_OBJECT_DEPTH = 12;
const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function sanitizeAndValidate(value, depth = 0) {
    if (depth > MAX_OBJECT_DEPTH) {
        return { valid: false, reason: 'Request payload nesting depth exceeded.' };
    }
    if (typeof value === 'string') {
        if (value.includes('\u0000')) {
            return { valid: false, reason: 'Invalid null byte detected in request payload.' };
        }
        return { valid: true };
    }
    if (Array.isArray(value)) {
        for (let i = 0; i < value.length; i++) {
            const res = sanitizeAndValidate(value[i], depth + 1);
            if (!res.valid) return res;
        }
        return { valid: true };
    }
    if (value && typeof value === 'object') {
        for (const key of Object.keys(value)) {
            if (DANGEROUS_KEYS.has(key)) {
                delete value[key];
                continue;
            }
            const res = sanitizeAndValidate(value[key], depth + 1);
            if (!res.valid) return res;
        }
        return { valid: true };
    }
    return { valid: true };
}

function validateWriteRequests(req, res, next) {
    if (req.query && typeof req.query === 'object') {
        const qRes = sanitizeAndValidate(req.query);
        if (!qRes.valid) {
            return res.status(400).json({ success: false, message: qRes.reason });
        }
    }

    if (!['POST', 'PUT', 'PATCH'].includes(req.method)) {
        return next();
    }

    const contentType = String(req.headers['content-type'] || '').toLowerCase();
    if (contentType.includes('multipart/form-data')) {
        return next();
    }

    if (req.body === undefined || req.body === null) {
        return next();
    }

    if (contentType.includes('application/json') && typeof req.body !== 'object') {
        return res.status(400).json({
            success: false,
            message: 'Invalid JSON request body. Expected an object or array.',
        });
    }

    const bodyRes = sanitizeAndValidate(req.body);
    if (!bodyRes.valid) {
        return res.status(400).json({ success: false, message: bodyRes.reason });
    }

    return next();
}

module.exports = { validateWriteRequests };