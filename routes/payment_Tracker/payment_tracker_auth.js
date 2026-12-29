// routes/payment_Tracker/payment_tracker_auth.js
const express = require('express');
const bcrypt = require('bcryptjs');
const nodemailer = require('nodemailer');
const pool = require('../../config/db');
const {
    MAX_OTP_ATTEMPTS,
    generateSecureOtp,
    otpRequestLimiter,
    otpVerifyLimiter,
    loginLimiter,
} = require('../../middlewares/otpSecurity');
const {
    VALID_ROLES,
    DUMMY_PASSWORD_HASH,
    hashPtOtp,
    safeHexMatch,
    signPtToken,
    requirePtAuth,
    requirePtRole,
} = require('../../middlewares/payment_tracker_auth');

const router = express.Router();

const USERNAME_RE = /^[a-z0-9._-]{3,40}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const BCRYPT_ROUNDS = 12;
const MAX_FAILED_LOGINS = 5;
const LOCK_MINUTES = 15;
const OTP_EXPIRY_MINUTES = 10;

function escapeHtml(str) {
    return String(str || '').replace(/[&<>'"]/g, (ch) => {
        return { '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[ch] || ch;
    });
}

function normalizeUsername(v) {
    return String(v || '').trim().toLowerCase();
}

function normalizeEmail(v) {
    return String(v || '').trim().toLowerCase();
}

function isValidFaceDescriptor(arr) {
    return (
        Array.isArray(arr) &&
        arr.length >= 64 &&
        arr.length <= 512 &&
        arr.every((n) => typeof n === 'number' && Number.isFinite(n))
    );
}

function euclideanDistance(desc1, desc2) {
    if (!Array.isArray(desc1) || !Array.isArray(desc2) || desc1.length !== desc2.length) {
        return 999;
    }
    let sum = 0;
    for (let i = 0; i < desc1.length; i++) {
        const diff = Number(desc1[i]) - Number(desc2[i]);
        sum += diff * diff;
    }
    return Math.sqrt(sum);
}

function getMailer() {
    const user = process.env.EMAIL_USER;
    const pass = process.env.EMAIL_PASS;
    if (!user || !pass) {
        throw new Error('Email service is not configured (EMAIL_USER / EMAIL_PASS missing in .env).');
    }
    return nodemailer.createTransport({
        service: 'gmail',
        auth: { user, pass },
    });
}

// ---------- 1. SIGNUP (Always creates viewer + pending approval) ----------
router.post('/signup', loginLimiter, async (req, res) => {
    try {
        const username = normalizeUsername(req.body?.username);
        const fullName = String(req.body?.full_name || '').trim();
        const email = normalizeEmail(req.body?.email);
        const password = String(req.body?.password || '');

        if (!USERNAME_RE.test(username)) {
            return res.status(400).json({
                success: false,
                message: 'Username must be 3–40 characters (letters, numbers, ., _, -).',
            });
        }
        if (fullName.length < 2 || fullName.length > 120) {
            return res.status(400).json({
                success: false,
                message: 'Full name must be between 2 and 120 characters.',
            });
        }
        if (!EMAIL_RE.test(email) || email.length > 160) {
            return res.status(400).json({
                success: false,
                message: 'Please enter a valid email address.',
            });
        }
        if (password.length < 8 || password.length > 128) {
            return res.status(400).json({
                success: false,
                message: 'Password must be between 8 and 128 characters.',
            });
        }

        const dupCheck = await pool.query(
            `SELECT username, email FROM invoice_payment_tracker
             WHERE LOWER(username) = $1 OR LOWER(email) = $2
             LIMIT 1`,
            [username, email],
        );
        if (dupCheck.rows.length > 0) {
            const hit = dupCheck.rows[0];
            if (String(hit.username || '').toLowerCase() === username) {
                return res.status(409).json({
                    success: false,
                    message: 'This username is already taken. Please choose another.',
                });
            }
            return res.status(409).json({
                success: false,
                message: 'An account with this email already exists.',
            });
        }

        const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);

        // Role is strictly forced to 'viewer' and is_approved to FALSE (never trust client input).
        await pool.query(
            `INSERT INTO invoice_payment_tracker (username, full_name, email, password_hash, role, is_approved, is_active)
             VALUES ($1, $2, $3, $4, 'viewer', FALSE, TRUE)`,
            [username, fullName, email, passwordHash],
        );

        return res.status(201).json({
            success: true,
            message: 'Account request submitted! Please wait for Admin / Super Admin approval before signing in.',
        });
    } catch (err) {
        if (err.code === '23505') {
            return res.status(409).json({
                success: false,
                message: 'Username or email is already registered.',
            });
        }
        console.error('Payment Tracker signup error:', err.message);
        return res.status(500).json({
            success: false,
            message: 'Failed to submit signup request. Please try again.',
        });
    }
});

// ---------- 2. LOGIN (Supports Username or Email) ----------
router.post('/login', loginLimiter, async (req, res) => {
    try {
        const identifier = String(req.body?.identifier || req.body?.username || '').trim().toLowerCase();
        const password = String(req.body?.password || '');

        if (!identifier || !password || identifier.length > 160 || password.length > 128) {
            return res.status(400).json({
                success: false,
                message: 'Username/Email and password are required.',
            });
        }

        const q = await pool.query(
            `SELECT id, username, full_name, email, password_hash, role,
                    is_approved, is_active, failed_login_attempts, locked_until, token_version,
                    (face_descriptor IS NOT NULL) AS has_face
             FROM invoice_payment_tracker
             WHERE LOWER(username) = $1 OR LOWER(email) = $1
             LIMIT 1`,
            [identifier],
        );

        if (q.rows.length === 0) {
            await bcrypt.compare(password, DUMMY_PASSWORD_HASH).catch(() => {});
            return res.status(401).json({
                success: false,
                message: 'Invalid username/email or password.',
            });
        }

        const user = q.rows[0];

        if (user.locked_until && new Date(user.locked_until) > new Date()) {
            const minsLeft = Math.max(1, Math.ceil((new Date(user.locked_until) - Date.now()) / 60000));
            return res.status(423).json({
                success: false,
                message: `Account temporarily locked due to repeated failed attempts. Try again in ${minsLeft} minute(s).`,
            });
        }

        const ok = await bcrypt.compare(password, user.password_hash);
        if (!ok) {
            const nextAttempts = Number(user.failed_login_attempts || 0) + 1;
            if (nextAttempts >= MAX_FAILED_LOGINS) {
                await pool.query(
                    `UPDATE invoice_payment_tracker
                     SET failed_login_attempts = 0,
                         locked_until = NOW() + ($1::int * INTERVAL '1 minute'),
                         updated_at = NOW()
                     WHERE id = $2`,
                    [LOCK_MINUTES, user.id],
                );
                return res.status(423).json({
                    success: false,
                    message: `Too many failed attempts. Account locked for ${LOCK_MINUTES} minutes.`,
                });
            }
            await pool.query(
                `UPDATE invoice_payment_tracker
                 SET failed_login_attempts = $1, updated_at = NOW()
                 WHERE id = $2`,
                [nextAttempts, user.id],
            );
            return res.status(401).json({
                success: false,
                message: 'Invalid username/email or password.',
            });
        }

        if (!user.is_active) {
            return res.status(403).json({
                success: false,
                message: 'Your account has been deactivated. Contact Super Admin.',
            });
        }
        if (!user.is_approved) {
            return res.status(403).json({
                success: false,
                message: 'Your account is pending Admin / Super Admin approval.',
            });
        }

        await pool.query(
            `UPDATE invoice_payment_tracker
             SET failed_login_attempts = 0,
                 locked_until = NULL,
                 last_login_at = NOW(),
                 updated_at = NOW()
             WHERE id = $1`,
            [user.id],
        );

        const token = signPtToken(user);
        return res.json({
            success: true,
            token,
            user: {
                id: user.id,
                username: user.username,
                full_name: user.full_name,
                email: user.email,
                role: user.role,
                has_face: Boolean(user.has_face),
            },
        });
    } catch (err) {
        console.error('Payment Tracker login error:', err.message);
        return res.status(500).json({
            success: false,
            message: 'Login failed due to a server error. Please try again.',
        });
    }
});

// ---------- 3. CURRENT USER (/me) ----------
router.get('/me', requirePtAuth, async (req, res) => {
    try {
        const faceRes = await pool.query(
            `SELECT (face_descriptor IS NOT NULL) AS has_face
             FROM invoice_payment_tracker
             WHERE id = $1`,
            [req.ptUser.id],
        );
        return res.json({
            success: true,
            user: {
                ...req.ptUser,
                has_face: Boolean(faceRes.rows[0]?.has_face),
            },
        });
    } catch (_) {
        return res.json({ success: true, user: req.ptUser });
    }
});

// ---------- 3A. FACE REGISTER / RESET (Credentials + Face Scan) ----------
router.post('/face/register', loginLimiter, async (req, res) => {
    try {
        const identifier = String(req.body?.identifier || req.body?.username || '').trim().toLowerCase();
        const password = String(req.body?.password || '');
        const faceDescriptor = req.body?.faceDescriptor;

        if (!identifier || !password || !isValidFaceDescriptor(faceDescriptor)) {
            return res.status(400).json({
                success: false,
                message: 'Valid credentials and face scan are required.',
            });
        }

        const q = await pool.query(
            `SELECT id, username, full_name, email, password_hash, role,
                    is_approved, is_active, token_version
             FROM invoice_payment_tracker
             WHERE LOWER(username) = $1 OR LOWER(email) = $1
             LIMIT 1`,
            [identifier],
        );

        if (q.rows.length === 0) {
            await bcrypt.compare(password, DUMMY_PASSWORD_HASH).catch(() => {});
            return res.status(401).json({ success: false, message: 'Invalid username/email or password.' });
        }

        const user = q.rows[0];
        const ok = await bcrypt.compare(password, user.password_hash);
        if (!ok) {
            return res.status(401).json({ success: false, message: 'Invalid username/email or password.' });
        }
        if (!user.is_active) {
            return res.status(403).json({ success: false, message: 'Your account has been deactivated.' });
        }
        if (!user.is_approved) {
            return res.status(403).json({ success: false, message: 'Your account is pending Admin / Super Admin approval.' });
        }

        await pool.query(
            `UPDATE invoice_payment_tracker
             SET face_descriptor = $1::jsonb,
                 last_login_at = NOW(),
                 updated_at = NOW()
             WHERE id = $2`,
            [JSON.stringify(faceDescriptor), user.id],
        );

        const token = signPtToken(user);
        return res.json({
            success: true,
            token,
            user: {
                id: user.id,
                username: user.username,
                full_name: user.full_name,
                email: user.email,
                role: user.role,
                has_face: true,
            },
            message: 'Face ID saved successfully!',
        });
    } catch (err) {
        console.error('Payment Tracker face/register error:', err.message);
        return res.status(500).json({ success: false, message: 'Failed to save Face ID.' });
    }
});

// ---------- 3B. FACE VERIFY LOGIN ----------
router.post('/face/verify', loginLimiter, async (req, res) => {
    try {
        const faceDescriptor = req.body?.faceDescriptor;
        if (!isValidFaceDescriptor(faceDescriptor)) {
            return res.status(400).json({ success: false, message: 'Valid face scan data is required.' });
        }

        const q = await pool.query(
            `SELECT id, username, full_name, email, role, token_version, face_descriptor
             FROM invoice_payment_tracker
             WHERE is_approved = TRUE AND is_active = TRUE AND face_descriptor IS NOT NULL`,
        );

        let bestUser = null;
        let bestDist = 999;
        for (const u of q.rows) {
            const dist = euclideanDistance(faceDescriptor, u.face_descriptor);
            if (dist < bestDist) {
                bestDist = dist;
                bestUser = u;
            }
        }

        if (!bestUser || bestDist > 0.5) {
            return res.status(401).json({
                success: false,
                message: 'Face not recognized. Please try again or use Password.',
            });
        }

        await pool.query(
            `UPDATE invoice_payment_tracker SET last_login_at = NOW(), updated_at = NOW() WHERE id = $1`,
            [bestUser.id],
        );

        const token = signPtToken(bestUser);
        return res.json({
            success: true,
            token,
            user: {
                id: bestUser.id,
                username: bestUser.username,
                full_name: bestUser.full_name,
                email: bestUser.email,
                role: bestUser.role,
                has_face: true,
            },
        });
    } catch (err) {
        console.error('Payment Tracker face/verify error:', err.message);
        return res.status(500).json({ success: false, message: 'Face verification failed.' });
    }
});

// ---------- 4. LOGOUT (Invalidates all tokens for this user) ----------
router.post('/logout', requirePtAuth, async (req, res) => {
    try {
        await pool.query(
            `UPDATE invoice_payment_tracker
             SET token_version = token_version + 1,
                 updated_at = NOW()
             WHERE id = $1`,
            [req.ptUser.id],
        );
        return res.json({ success: true, message: 'Signed out successfully.' });
    } catch (err) {
        console.error('Payment Tracker logout error:', err.message);
        return res.status(500).json({ success: false, message: 'Logout error.' });
    }
});

// ---------- 5. FORGOT PASSWORD — SEND EMAIL OTP (Anti-enumeration) ----------
router.post('/forgot-password', otpRequestLimiter, async (req, res) => {
    const neutralMsg = 'If an account matches that email address, a 6-digit OTP has been sent.';
    try {
        const email = normalizeEmail(req.body?.email);
        if (!EMAIL_RE.test(email) || email.length > 160) {
            return res.status(400).json({
                success: false,
                message: 'Please enter a valid registered email address.',
            });
        }

        const q = await pool.query(
            `SELECT id, full_name, email, is_active
             FROM invoice_payment_tracker
             WHERE LOWER(email) = $1
             LIMIT 1`,
            [email],
        );

        if (q.rows.length === 0 || !q.rows[0].is_active) {
            return res.json({ success: true, message: neutralMsg });
        }

        const user = q.rows[0];
        const otp = generateSecureOtp();
        const otpHash = hashPtOtp(user.id, otp);

        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            await client.query(
                `UPDATE invoice_payment_tracker_otps
                 SET used = TRUE
                 WHERE user_id = $1 AND used = FALSE`,
                [user.id],
            );
            await client.query(
                `INSERT INTO invoice_payment_tracker_otps (user_id, otp_hash, attempts, used, expires_at)
                 VALUES ($1, $2, 0, FALSE, NOW() + ($3::int * INTERVAL '1 minute'))`,
                [user.id, otpHash, OTP_EXPIRY_MINUTES],
            );
            await client.query('COMMIT');
        } catch (txErr) {
            await client.query('ROLLBACK').catch(() => {});
            throw txErr;
        } finally {
            client.release();
        }

        const transporter = getMailer();
        await transporter.sendMail({
            from: `"Payment Tracker Portal" <${process.env.EMAIL_USER}>`,
            to: user.email,
            subject: 'Payment Tracker — Password Reset OTP',
            html: `
                <div style="font-family:Segoe UI,Arial,sans-serif;max-width:520px;margin:0 auto;padding:24px;background:#0f172a;color:#f8fafc;border-radius:12px;border:1px solid #d4af37;">
                    <h2 style="color:#d4af37;margin:0 0 12px;">Password Reset OTP</h2>
                    <p style="color:#e2e8f0;font-size:14px;">Hello <strong>${escapeHtml(user.full_name)}</strong>,</p>
                    <p style="color:#cbd5e1;font-size:14px;">Use the verification code below to reset your Payment Tracker password:</p>
                    <div style="font-size:32px;font-weight:700;letter-spacing:8px;color:#fde68a;background:#1e293b;padding:16px;text-align:center;border-radius:8px;margin:18px 0;border:1px solid rgba(212,175,55,0.4);">
                        ${escapeHtml(otp)}
                    </div>
                    <p style="color:#94a3b8;font-size:12px;margin:0;">This code expires in ${OTP_EXPIRY_MINUTES} minutes. If you did not request this, you can safely ignore this email.</p>
                </div>
            `,
        });

        return res.json({ success: true, message: neutralMsg });
    } catch (err) {
        console.error('Payment Tracker forgot-password error:', err.message);
        return res.status(500).json({
            success: false,
            message: 'Could not send OTP right now. Please contact the administrator.',
        });
    }
});

// ---------- 6. RESET PASSWORD WITH OTP ----------
router.post('/reset-password', otpVerifyLimiter, async (req, res) => {
    try {
        const email = normalizeEmail(req.body?.email);
        const otp = String(req.body?.otp || '').trim();
        const newPassword = String(req.body?.new_password || '');

        if (!EMAIL_RE.test(email) || !/^\d{6}$/.test(otp)) {
            return res.status(400).json({
                success: false,
                message: 'Valid email address and 6-digit OTP are required.',
            });
        }
        if (newPassword.length < 8 || newPassword.length > 128) {
            return res.status(400).json({
                success: false,
                message: 'New password must be between 8 and 128 characters.',
            });
        }

        const uRes = await pool.query(
            `SELECT id, is_active FROM invoice_payment_tracker WHERE LOWER(email) = $1 LIMIT 1`,
            [email],
        );
        if (uRes.rows.length === 0 || !uRes.rows[0].is_active) {
            return res.status(400).json({
                success: false,
                message: 'Invalid or expired OTP.',
            });
        }
        const userId = uRes.rows[0].id;

        const otpRes = await pool.query(
            `SELECT id, otp_hash, attempts, expires_at
             FROM invoice_payment_tracker_otps
             WHERE user_id = $1 AND used = FALSE
             ORDER BY id DESC
             LIMIT 1`,
            [userId],
        );
        if (otpRes.rows.length === 0) {
            return res.status(400).json({
                success: false,
                message: 'No active OTP found. Please request a new OTP.',
            });
        }

        const otpRow = otpRes.rows[0];
        if (new Date(otpRow.expires_at) < new Date()) {
            await pool.query(`UPDATE invoice_payment_tracker_otps SET used = TRUE WHERE id = $1`, [otpRow.id]);
            return res.status(400).json({
                success: false,
                message: 'OTP has expired. Please request a new OTP.',
            });
        }

        const candidateHash = hashPtOtp(userId, otp);
        if (!safeHexMatch(otpRow.otp_hash, candidateHash)) {
            const nextAttempts = Number(otpRow.attempts || 0) + 1;
            if (nextAttempts >= MAX_OTP_ATTEMPTS) {
                await pool.query(
                    `UPDATE invoice_payment_tracker_otps
                     SET attempts = $1, used = TRUE
                     WHERE id = $2`,
                    [nextAttempts, otpRow.id],
                );
                return res.status(429).json({
                    success: false,
                    message: 'Too many invalid attempts. OTP invalidated. Please request a new OTP.',
                });
            }
            await pool.query(
                `UPDATE invoice_payment_tracker_otps SET attempts = $1 WHERE id = $2`,
                [nextAttempts, otpRow.id],
            );
            return res.status(400).json({
                success: false,
                message: `Invalid OTP code. ${MAX_OTP_ATTEMPTS - nextAttempts} attempt(s) remaining.`,
            });
        }

        const newHash = await bcrypt.hash(newPassword, BCRYPT_ROUNDS);
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            await client.query(
                `UPDATE invoice_payment_tracker
                 SET password_hash = $1,
                     failed_login_attempts = 0,
                     locked_until = NULL,
                     token_version = token_version + 1,
                     updated_at = NOW()
                 WHERE id = $2`,
                [newHash, userId],
            );
            await client.query(
                `UPDATE invoice_payment_tracker_otps
                 SET used = TRUE
                 WHERE user_id = $1 AND used = FALSE`,
                [userId],
            );
            await client.query('COMMIT');
        } catch (txErr) {
            await client.query('ROLLBACK').catch(() => {});
            throw txErr;
        } finally {
            client.release();
        }

        return res.json({
            success: true,
            message: 'Password reset successful! You can now sign in with your new password.',
        });
    } catch (err) {
        console.error('Payment Tracker reset-password error:', err.message);
        return res.status(500).json({
            success: false,
            message: 'Failed to reset password. Please try again.',
        });
    }
});

// =====================================================================
// SUPER ADMIN ONLY: USER APPROVAL, ROLE ASSIGNMENT & ACCOUNT MANAGEMENT
// =====================================================================

// ---------- 7. LIST ALL USERS (super_admin ONLY) ----------
router.get('/admin/users', requirePtAuth, requirePtRole('super_admin'), async (req, res) => {
    try {
        const q = await pool.query(
            `SELECT id, username, full_name, email, role, is_approved, is_active,
                    approved_by, approved_at, failed_login_attempts, locked_until,
                    last_login_at, created_at, updated_at
             FROM invoice_payment_tracker
             ORDER BY is_approved ASC, created_at DESC, id DESC`,
        );
        return res.json({ success: true, users: q.rows });
    } catch (err) {
        console.error('Payment Tracker admin list users error:', err.message);
        return res.status(500).json({ success: false, message: 'Failed to load users.' });
    }
});

// ---------- 8. UPDATE USER (Approve / Role / Active / Full Name) ----------
router.put('/admin/users/:id', requirePtAuth, requirePtRole('super_admin'), async (req, res) => {
    const targetId = parseInt(req.params.id, 10);
    if (!Number.isInteger(targetId) || targetId <= 0) {
        return res.status(400).json({ success: false, message: 'Invalid user ID.' });
    }

    try {
        const curRes = await pool.query(
            `SELECT id, username, role, is_approved, is_active FROM invoice_payment_tracker WHERE id = $1`,
            [targetId],
        );
        if (curRes.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'User not found.' });
        }
        const current = curRes.rows[0];

        const nextRole = req.body?.role !== undefined ? String(req.body.role).trim().toLowerCase() : current.role;
        if (!VALID_ROLES.includes(nextRole)) {
            return res.status(400).json({ success: false, message: 'Invalid role selected.' });
        }

        const nextApproved =
            typeof req.body?.is_approved === 'boolean' ? req.body.is_approved : Boolean(current.is_approved);
        const nextActive = typeof req.body?.is_active === 'boolean' ? req.body.is_active : Boolean(current.is_active);
        const nextFullName =
            req.body?.full_name !== undefined ? String(req.body.full_name).trim() : null;

        if (nextFullName !== null && (nextFullName.length < 2 || nextFullName.length > 120)) {
            return res.status(400).json({ success: false, message: 'Full name must be 2–120 characters.' });
        }

        if (targetId === req.ptUser.id) {
            if (nextRole !== 'super_admin') {
                return res.status(400).json({
                    success: false,
                    message: 'You cannot remove your own Super Admin role.',
                });
            }
            if (!nextApproved || !nextActive) {
                return res.status(400).json({
                    success: false,
                    message: 'You cannot disable or unapprove your own active account.',
                });
            }
        }

        const shouldBumpTokenVersion =
            nextRole !== current.role ||
            nextApproved !== Boolean(current.is_approved) ||
            nextActive !== Boolean(current.is_active);

        const newlyApproved = nextApproved && !current.is_approved;

        const updRes = await pool.query(
            `UPDATE invoice_payment_tracker
             SET role = $1,
                 is_approved = $2,
                 is_active = $3,
                 full_name = COALESCE($4, full_name),
                 approved_by = CASE WHEN $5 THEN $6 ELSE approved_by END,
                 approved_at = CASE WHEN $5 THEN NOW() ELSE approved_at END,
                 locked_until = CASE WHEN $3 THEN NULL ELSE locked_until END,
                 failed_login_attempts = CASE WHEN $3 THEN 0 ELSE failed_login_attempts END,
                 token_version = CASE WHEN $7 THEN token_version + 1 ELSE token_version END,
                 updated_at = NOW()
             WHERE id = $8
             RETURNING id, username, full_name, email, role, is_approved, is_active,
                       approved_by, approved_at, last_login_at, created_at, updated_at`,
            [
                nextRole,
                nextApproved,
                nextActive,
                nextFullName,
                newlyApproved,
                req.ptUser.username,
                shouldBumpTokenVersion,
                targetId,
            ],
        );

        return res.json({
            success: true,
            user: updRes.rows[0],
            message: newlyApproved
                ? `Approved ${updRes.rows[0].username} as ${updRes.rows[0].role}.`
                : `Updated ${updRes.rows[0].username}.`,
        });
    } catch (err) {
        console.error('Payment Tracker admin update user error:', err.message);
        return res.status(500).json({ success: false, message: 'Failed to update user.' });
    }
});

// ---------- 9. REVOKE USER SESSIONS (super_admin ONLY) ----------
router.post('/admin/users/:id/revoke-sessions', requirePtAuth, requirePtRole('super_admin'), async (req, res) => {
    const targetId = parseInt(req.params.id, 10);
    if (!Number.isInteger(targetId) || targetId <= 0) {
        return res.status(400).json({ success: false, message: 'Invalid user ID.' });
    }
    try {
        const upd = await pool.query(
            `UPDATE invoice_payment_tracker
             SET token_version = token_version + 1,
                 updated_at = NOW()
             WHERE id = $1
             RETURNING username`,
            [targetId],
        );
        if (upd.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'User not found.' });
        }
        return res.json({
            success: true,
            message: `Active sessions revoked for ${upd.rows[0].username}.`,
        });
    } catch (err) {
        console.error('Payment Tracker revoke sessions error:', err.message);
        return res.status(500).json({ success: false, message: 'Failed to revoke sessions.' });
    }
});

// ---------- 10. DELETE USER (super_admin ONLY) ----------
router.delete('/admin/users/:id', requirePtAuth, requirePtRole('super_admin'), async (req, res) => {
    const targetId = parseInt(req.params.id, 10);
    if (!Number.isInteger(targetId) || targetId <= 0) {
        return res.status(400).json({ success: false, message: 'Invalid user ID.' });
    }
    if (targetId === req.ptUser.id) {
        return res.status(400).json({
            success: false,
            message: 'You cannot delete your own active account.',
        });
    }
    try {
        const del = await pool.query(
            `DELETE FROM invoice_payment_tracker WHERE id = $1 RETURNING username`,
            [targetId],
        );
        if (del.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'User not found.' });
        }
        return res.json({
            success: true,
            message: `User ${del.rows[0].username} deleted.`,
        });
    } catch (err) {
        console.error('Payment Tracker delete user error:', err.message);
        return res.status(500).json({ success: false, message: 'Failed to delete user.' });
    }
});

module.exports = router;