const crypto = require('crypto');
const rateLimit = require('express-rate-limit');

const MAX_OTP_ATTEMPTS = 5;
const otpAttemptMap = new Map();

function generateSecureOtp() {
    return crypto.randomInt(100000, 1000000).toString();
}

function safeOtpMatch(expected, actual) {
    const a = Buffer.from(String(expected || '').trim(), 'utf8');
    const b = Buffer.from(String(actual || '').trim(), 'utf8');
    if (a.length === 0 || a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
}

function resetOtpAttempts(key) {
    otpAttemptMap.delete(key);
}

function registerFailedOtpAttempt(key) {
    const attempts = (otpAttemptMap.get(key) || 0) + 1;
    if (attempts >= MAX_OTP_ATTEMPTS) {
        otpAttemptMap.delete(key);
        return { attempts, exceeded: true, remaining: 0 };
    }
    otpAttemptMap.set(key, attempts);
    return { attempts, exceeded: false, remaining: MAX_OTP_ATTEMPTS - attempts };
}

const otpRequestLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 5,
    standardHeaders: true,
    legacyHeaders: false,
    message: { success: false, message: 'Too many OTP requests. Please try again after 15 minutes.' },
});

const otpVerifyLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 10,
    standardHeaders: true,
    legacyHeaders: false,
    message: { success: false, message: 'Too many OTP verification attempts. Please try again after 15 minutes.' },
});

const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 15,
    skipSuccessfulRequests: true,
    standardHeaders: true,
    legacyHeaders: false,
    message: { success: false, message: 'Too many failed login attempts. Please try again after 15 minutes.' },
});

module.exports = {
    MAX_OTP_ATTEMPTS,
    generateSecureOtp,
    safeOtpMatch,
    resetOtpAttempts,
    registerFailedOtpAttempt,
    otpRequestLimiter,
    otpVerifyLimiter,
    loginLimiter,
};