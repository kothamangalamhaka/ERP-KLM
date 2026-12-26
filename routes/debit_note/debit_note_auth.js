// /home/fefei/ERP_System/routes/debit_note_auth.js
const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const nodemailer = require('nodemailer');
const pool = require('../../config/db');
const liveHub = require('../../services/liveHub');
const {
    generateSecureOtp,
    safeOtpMatch,
    resetOtpAttempts,
    registerFailedOtpAttempt,
    otpRequestLimiter,
    otpVerifyLimiter,
} = require('../../middlewares/otpSecurity');

const router = express.Router();

const JWT_SECRET = process.env.DEBIT_NOTE_JWT_SECRET;
if (!JWT_SECRET) {
    throw new Error('DEBIT_NOTE_JWT_SECRET is missing in .env');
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

function signDnToken(user) {
    return jwt.sign(
        {
            module: 'debit_note',
            id: user.id,
            username: user.username,
            full_name: user.full_name,
            email: user.email,
            role: user.role,
        },
        JWT_SECRET,
        { expiresIn: '12h' },
    );
}

function getBearerToken(req) {
    const authHeader = req.headers.authorization || req.headers['x-dn-token'] || '';
    if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
        return authHeader.slice(7).trim();
    }
    if (req.query && req.query.token) return String(req.query.token).trim();
    return '';
}

async function requireDnAuth(req, res, next) {
    try {
        const token = getBearerToken(req);
        if (!token) {
            return res.status(401).json({ success: false, message: 'Authentication required. Please log in.' });
        }
        const decoded = jwt.verify(token, JWT_SECRET);
        if (decoded.module !== 'debit_note') {
            return res.status(401).json({ success: false, message: 'Invalid token for Debit Notes module.' });
        }
        const dbRes = await pool.query(
            `SELECT id, username, full_name, email, role, is_verified
             FROM debit_note_users WHERE id = $1`,
            [decoded.id],
        );
        if (dbRes.rows.length === 0) {
            return res.status(401).json({ success: false, message: 'User account not found.' });
        }
        const user = dbRes.rows[0];
        if (!user.is_verified) {
            return res.status(403).json({ success: false, message: 'Account pending Super Admin approval.' });
        }
        req.dnUser = user;
        next();
    } catch (err) {
        return res.status(401).json({ success: false, message: 'Session expired. Please log in again.' });
    }
}

function requireDnRole(...allowedRoles) {
    return (req, res, next) => {
        if (!req.dnUser) {
            return res.status(401).json({ success: false, message: 'Authentication required.' });
        }
        if (!allowedRoles.includes(req.dnUser.role)) {
            return res.status(403).json({ success: false, message: 'Permission denied for your role.' });
        }
        next();
    };
}

function getMailer() {
    const user = process.env.EMAIL_USER;
    const pass = process.env.EMAIL_PASS;
    if (!user || !pass) {
        throw new Error('EMAIL_USER / EMAIL_PASS not configured in .env');
    }
    return nodemailer.createTransport({
        service: 'gmail',
        auth: { user, pass },
    });
}

// ---------- SIGNUP (Request Access) ----------
router.post('/signup', async (req, res) => {
    try {
        const username = String(req.body.username || '')
            .trim()
            .toLowerCase();
        const fullName = String(req.body.full_name || '').trim();
        const email = String(req.body.email || '')
            .trim()
            .toLowerCase();
        const password = String(req.body.password || '');

        if (!username || !fullName || !email || password.length < 6) {
            return res.status(400).json({
                success: false,
                message: 'Username, Full Name, Email, and password (min 6 chars) are required.',
            });
        }

        const existing = await pool.query(`SELECT id FROM debit_note_users WHERE LOWER(username) = $1`, [username]);
        if (existing.rows.length > 0) {
            return res.status(409).json({
                success: false,
                message: 'This username is already taken. Please choose another username.',
            });
        }

        const hash = await bcrypt.hash(password, 10);
        await pool.query(
            `INSERT INTO debit_note_users (username, full_name, email, password_hash, role, is_verified)
             VALUES ($1, $2, $3, $4, 'viewer', FALSE)`,
            [username, fullName, email, hash],
        );

        return res.json({
            success: true,
            message: 'Access request submitted! Super Admin will verify and assign your role.',
        });
    } catch (err) {
        if (err.code === '23505') {
            return res.status(409).json({ success: false, message: 'This username is already taken.' });
        }
        return res.status(500).json({ success: false, message: err.message });
    }
});

// ---------- LOGIN ----------
router.post('/login', async (req, res) => {
    try {
        const username = String(req.body.username || '')
            .trim()
            .toLowerCase();
        const password = String(req.body.password || '');

        const q = await pool.query(
            `SELECT id, username, full_name, email, password_hash, role, is_verified, (face_descriptor IS NOT NULL) AS has_face
             FROM debit_note_users WHERE LOWER(username) = $1`,
            [username],
        );
        if (q.rows.length === 0) {
            return res.status(401).json({ success: false, message: 'Invalid username or password.' });
        }

        const user = q.rows[0];
        const ok = await bcrypt.compare(password, user.password_hash);
        if (!ok) {
            return res.status(401).json({ success: false, message: 'Invalid username or password.' });
        }
        if (!user.is_verified) {
            return res.status(403).json({
                success: false,
                message: 'Your account is awaiting Super Admin verification.',
            });
        }

        const token = signDnToken(user);
        return res.json({
            success: true,
            token,
            user: {
                id: user.id,
                username: user.username,
                full_name: user.full_name,
                email: user.email,
                role: user.role,
                has_face: user.has_face,
            },
        });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

// ---------- ME ----------
router.get('/me', requireDnAuth, async (req, res) => {
    const faceRes = await pool.query(
        `SELECT (face_descriptor IS NOT NULL) AS has_face FROM debit_note_users WHERE id = $1`,
        [req.dnUser.id],
    );
    return res.json({
        success: true,
        user: {
            ...req.dnUser,
            has_face: Boolean(faceRes.rows[0]?.has_face),
        },
    });
});

// ---------- FORGOT PASSWORD (SEND EMAIL OTP) ----------
router.post('/forgot-password', otpRequestLimiter, async (req, res) => {
    try {
        const username = String(req.body.username || '')
            .trim()
            .toLowerCase();
        const email = String(req.body.email || '')
            .trim()
            .toLowerCase();

        const q = await pool.query(
            `SELECT id, username, full_name, email FROM debit_note_users
             WHERE LOWER(username) = $1 AND LOWER(email) = $2`,
            [username, email],
        );
        if (q.rows.length === 0) {
            return res.status(404).json({
                success: false,
                message: 'No account found matching that username and email.',
            });
        }

        const user = q.rows[0];
        const otp = generateSecureOtp();
        const expiresAt = new Date(Date.now() + 10 * 60 * 1000);

        await pool.query(`UPDATE debit_note_otps SET used = TRUE WHERE user_id = $1 AND used = FALSE`, [user.id]);
        await pool.query(`INSERT INTO debit_note_otps (user_id, otp_code, expires_at) VALUES ($1, $2, $3)`, [
            user.id,
            otp,
            expiresAt,
        ]);
        resetOtpAttempts(`debit_note:${user.id}`);

        const transporter = getMailer();
        await transporter.sendMail({
            from: `"Debit Notes Portal" <${process.env.EMAIL_USER}>`,
            to: user.email,
            subject: 'Debit Notes — Password Reset OTP',
            html: `<div style="font-family:Arial,sans-serif;padding:16px;">
                <h2 style="color:#0f172a;">Password Reset OTP</h2>
                <p>Hello <b>${user.full_name}</b>,</p>
                <p>Your OTP code to reset your Debit Notes password is:</p>
                <div style="font-size:28px;font-weight:bold;letter-spacing:6px;color:#0284c7;margin:14px 0;">${otp}</div>
                <p style="color:#64748b;font-size:12px;">This OTP expires in 10 minutes.</p>
            </div>`,
        });

        return res.json({ success: true, message: 'OTP sent to your registered email.' });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

// ---------- RESET PASSWORD WITH OTP ----------
router.post('/reset-password', otpVerifyLimiter, async (req, res) => {
    try {
        const username = String(req.body.username || '')
            .trim()
            .toLowerCase();
        const otp = String(req.body.otp || '').trim();
        const newPassword = String(req.body.new_password || '');

        if (!username || !otp || newPassword.length < 6) {
            return res.status(400).json({
                success: false,
                message: 'Username, OTP, and new password (min 6 chars) are required.',
            });
        }

        const uRes = await pool.query(`SELECT id FROM debit_note_users WHERE LOWER(username) = $1`, [username]);
        if (uRes.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'User not found.' });
        }
        const userId = uRes.rows[0].id;

        const attemptKey = `debit_note:${userId}`;
        const otpRes = await pool.query(
            `SELECT id, otp_code, expires_at FROM debit_note_otps
             WHERE user_id = $1 AND used = FALSE
             ORDER BY id DESC LIMIT 1`,
            [userId],
        );
        if (otpRes.rows.length === 0) {
            return res.status(400).json({ success: false, message: 'No active OTP found. Request a new OTP.' });
        }
        if (new Date(otpRes.rows[0].expires_at) < new Date()) {
            await pool.query(`UPDATE debit_note_otps SET used = TRUE WHERE id = $1`, [otpRes.rows[0].id]);
            resetOtpAttempts(attemptKey);
            return res.status(400).json({ success: false, message: 'OTP expired. Request a new OTP.' });
        }
        if (!safeOtpMatch(otpRes.rows[0].otp_code, otp)) {
            const { exceeded, remaining } = registerFailedOtpAttempt(attemptKey);
            if (exceeded) {
                await pool.query(`UPDATE debit_note_otps SET used = TRUE WHERE user_id = $1 AND used = FALSE`, [
                    userId,
                ]);
                return res.status(429).json({
                    success: false,
                    message: 'Too many invalid OTP attempts. OTP cancelled. Request a new OTP.',
                });
            }
            return res.status(400).json({
                success: false,
                message: `Invalid OTP code. ${remaining} attempt(s) remaining.`,
            });
        }

        const hash = await bcrypt.hash(newPassword, 10);
        await pool.query(`UPDATE debit_note_users SET password_hash = $1, updated_at = NOW() WHERE id = $2`, [
            hash,
            userId,
        ]);
        await pool.query(`UPDATE debit_note_otps SET used = TRUE WHERE id = $1`, [otpRes.rows[0].id]);
        resetOtpAttempts(attemptKey);

        return res.json({ success: true, message: 'Password reset successful! You can now log in.' });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

// ---------- FACE REGISTER (Optional — using username + password) ----------
router.post('/face/register', async (req, res) => {
    try {
        const username = String(req.body.username || '')
            .trim()
            .toLowerCase();
        const password = String(req.body.password || '');
        const faceDescriptor = req.body.faceDescriptor;

        if (!username || !password || !Array.isArray(faceDescriptor) || faceDescriptor.length === 0) {
            return res.status(400).json({ success: false, message: 'Username, password, and face scan are required.' });
        }

        const q = await pool.query(
            `SELECT id, username, full_name, email, password_hash, role, is_verified
             FROM debit_note_users WHERE LOWER(username) = $1`,
            [username],
        );
        if (q.rows.length === 0) {
            return res.status(401).json({ success: false, message: 'Invalid username or password.' });
        }
        const user = q.rows[0];
        const ok = await bcrypt.compare(password, user.password_hash);
        if (!ok) {
            return res.status(401).json({ success: false, message: 'Invalid username or password.' });
        }
        if (!user.is_verified) {
            return res.status(403).json({ success: false, message: 'Account not yet verified by Super Admin.' });
        }

        await pool.query(`UPDATE debit_note_users SET face_descriptor = $1::jsonb, updated_at = NOW() WHERE id = $2`, [
            JSON.stringify(faceDescriptor),
            user.id,
        ]);

        const token = signDnToken(user);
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
            message: 'Face Unlock registered for your account!',
        });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

// ---------- FACE VERIFY LOGIN ----------
router.post('/face/verify', async (req, res) => {
    try {
        const faceDescriptor = req.body.faceDescriptor;
        if (!Array.isArray(faceDescriptor) || faceDescriptor.length === 0) {
            return res.status(400).json({ success: false, message: 'Face scan data missing.' });
        }

        const q = await pool.query(
            `SELECT id, username, full_name, email, role, is_verified, face_descriptor
             FROM debit_note_users
             WHERE is_verified = TRUE AND face_descriptor IS NOT NULL`,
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
            return res
                .status(401)
                .json({ success: false, message: 'Face not recognized. Please use username & password.' });
        }

        const token = signDnToken(bestUser);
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
        return res.status(500).json({ success: false, message: err.message });
    }
});

// ---------- ADMIN: LIST USERS (super_admin ONLY) ----------
router.get('/admin/users', requireDnAuth, requireDnRole('super_admin'), async (req, res) => {
    try {
        const q = await pool.query(
            `SELECT id, username, full_name, email, role, is_verified, (face_descriptor IS NOT NULL) AS has_face, created_at
             FROM debit_note_users ORDER BY id ASC`,
        );
        return res.json({ success: true, users: q.rows });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

// ---------- ADMIN: UPDATE USER ROLE / VERIFY / NAME (super_admin ONLY) ----------
router.post('/admin/users/:id/update', requireDnAuth, requireDnRole('super_admin'), async (req, res) => {
    try {
        const targetId = Number(req.params.id);
        const { role, is_verified, full_name } = req.body;
        const allowed = ['viewer', 'editor', 'admin', 'super_admin'];
        if (role && !allowed.includes(role)) {
            return res.status(400).json({ success: false, message: 'Invalid role.' });
        }

        await pool.query(
            `UPDATE debit_note_users
             SET role = COALESCE($1, role),
                 is_verified = COALESCE($2, is_verified),
                 full_name = COALESCE($3, full_name),
                 updated_at = NOW()
             WHERE id = $4`,
            [
                role || null,
                typeof is_verified === 'boolean' ? is_verified : null,
                full_name ? String(full_name).trim() : null,
                targetId,
            ],
        );

        return res.json({ success: true, message: 'User updated.' });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

// ---------- ADMIN: DELETE USER (super_admin ONLY) ----------
router.delete('/admin/users/:id', requireDnAuth, requireDnRole('super_admin'), async (req, res) => {
    try {
        const targetId = Number(req.params.id);
        if (targetId === req.dnUser.id) {
            return res.status(400).json({ success: false, message: 'You cannot delete your own active account.' });
        }
        await pool.query(`DELETE FROM debit_note_users WHERE id = $1`, [targetId]);
        return res.json({ success: true, message: 'User deleted.' });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

// ---------- APPROVAL: LIST PENDING & APPROVED BY ME (admin / super_admin ONLY) ----------
router.get('/approval/list', requireDnAuth, requireDnRole('admin', 'super_admin'), async (req, res) => {
    try {
        const myName = String(req.dnUser.username || '')
            .trim()
            .toLowerCase();
        const pendingRes = await pool.query(
            `SELECT id, received_date, month_year, approved_by, particulars, plate_no, driver_name,
                    site, company, customer, amount, vat_status, total_amount, qc_entry,
                    owner_name, status, ref_no, work_order, remark, approval_remark, attachment_path
             FROM debit_notes
             WHERE TRIM(COALESCE(approved_by, '')) = ''
             ORDER BY COALESCE(received_date, '1900-01-01') DESC, id DESC`,
        );

        const mineRes = await pool.query(
            `SELECT id, received_date, month_year, approved_by, particulars, plate_no, driver_name,
                    site, company, customer, amount, vat_status, total_amount, qc_entry,
                    owner_name, status, ref_no, work_order, remark, approval_remark, approved_at, attachment_path
             FROM debit_notes
             WHERE LOWER(TRIM(COALESCE(approved_by, ''))) = $1
             ORDER BY COALESCE(approved_at, NOW()) DESC, id DESC`,
            [myName],
        );

        return res.json({
            success: true,
            pending: pendingRes.rows,
            mine: mineRes.rows,
        });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

// ---------- APPROVAL: GRANT (Remark optional) ----------
router.post('/approval/grant', requireDnAuth, requireDnRole('admin', 'super_admin'), async (req, res) => {
    try {
        const id = Number(req.body.id);
        const remark = String(req.body.remark || '').trim() || null;
        if (!id) return res.status(400).json({ success: false, message: 'Row ID required.' });

        const upd = await pool.query(
            `UPDATE debit_notes
             SET approved_by = $1,
                 approved_by_user_id = $2,
                 approved_at = NOW(),
                 approval_remark = $3
             WHERE id = $4
               AND TRIM(COALESCE(approved_by, '')) = ''
             RETURNING *`,
            [req.dnUser.username, req.dnUser.id, remark, id],
        );
        if (upd.rows.length === 0) {
            const existsRes = await pool.query(`SELECT approved_by FROM debit_notes WHERE id = $1`, [id]);
            if (existsRes.rows.length === 0) {
                return res.status(404).json({ success: false, message: 'Record not found.' });
            }
            return res.status(409).json({
                success: false,
                message: `Already approved by ${existsRes.rows[0].approved_by}. Please refresh the list.`,
            });
        }

        liveHub.publish('debit_note', { action: 'UPSERT', data: upd.rows[0], sender: null });
        return res.json({ success: true, data: upd.rows[0], message: 'Approval granted.' });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

// ---------- APPROVAL: REVOKE (Remark MANDATORY) ----------
router.post('/approval/revoke', requireDnAuth, requireDnRole('admin', 'super_admin'), async (req, res) => {
    try {
        const id = Number(req.body.id);
        const remark = String(req.body.remark || '').trim();
        if (!id) return res.status(400).json({ success: false, message: 'Row ID required.' });
        if (!remark) {
            return res.status(400).json({
                success: false,
                message: 'Remark is mandatory when removing an existing approval.',
            });
        }

        const upd = await pool.query(
            `UPDATE debit_notes
             SET approved_by = NULL,
                 approved_by_user_id = NULL,
                 approved_at = NULL,
                 approval_remark = $1
             WHERE id = $2
             RETURNING *`,
            [remark, id],
        );
        if (upd.rows.length === 0) return res.status(404).json({ success: false, message: 'Record not found.' });

        liveHub.publish('debit_note', { action: 'UPSERT', data: upd.rows[0], sender: null });
        return res.json({ success: true, data: upd.rows[0], message: 'Approval removed.' });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
});

module.exports = { router, requireDnAuth, requireDnRole };
