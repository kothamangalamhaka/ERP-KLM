const express = require('express');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const nodemailer = require('nodemailer');
const pool = require('../../config/db');
const liveHub = require('../../services/liveHub');
const { verifyToken } = require('../../middlewares/auth');

function requireAdmin(req, res, next) {
    const roleNorm = String(req.user?.role || '').trim().toLowerCase();
    if (!['admin', 'super admin', 'super_admin', 'superadmin'].includes(roleNorm)) {
        return res.status(403).json({ success: false, message: 'Access Denied: Admin only.' });
    }
    next();
}

const router = express.Router();
const JWT_SECRET = process.env.JWT_SECRET;

function normalizePhone(raw) {
    return String(raw || '').trim().replace(/\s+/g, '');
}

function publicUserRow(row) {
    return {
        id: row.id,
        full_name: row.full_name,
        phone: row.phone,
        requested_site: row.requested_site,
        approval_status: row.approval_status,
        reject_reason: row.reject_reason || null,
        approved_by: row.approved_by || null,
        approved_at: row.approved_at || null,
        last_login_at: row.last_login_at || null,
        created_at: row.created_at,
        updated_at: row.updated_at,
    };
}

function verifyCoordinatorToken(req, res, next) {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!token) {
        return res.status(401).json({ success: false, message: 'No token provided.' });
    }
    try {
        const decoded = jwt.verify(token, JWT_SECRET);
        if (decoded.scope !== 'site_coordinator') {
            return res.status(403).json({ success: false, message: 'Invalid token scope.' });
        }
        req.coordinator = decoded;
        next();
    } catch (err) {
        return res.status(401).json({ success: false, message: 'Session expired. Please login again.' });
    }
}

// ==========================================
// 1. SIGNUP / REQUEST ACCESS (Creates Pending Card)
// ==========================================
router.post('/signup', async (req, res) => {
    try {
        const fullName = String(req.body.full_name || '').trim();
        const phone = normalizePhone(req.body.phone);
        const requestedSite = String(req.body.requested_site || '').trim();
        const password = String(req.body.password || '');

        if (!fullName || !phone || !requestedSite || !password) {
            return res.status(400).json({
                success: false,
                message: 'Please fill in Name, Phone/Username, Site, and Password.',
            });
        }
        if (password.length < 4) {
            return res.status(400).json({
                success: false,
                message: 'Password must be at least 4 characters.',
            });
        }

        const existing = await pool.query(
            'SELECT id, approval_status FROM site_coordinator_users WHERE LOWER(phone) = LOWER($1)',
            [phone],
        );

        if (existing.rows.length > 0) {
            const st = existing.rows[0].approval_status;
            const msg =
                st === 'pending'
                    ? 'A signup request with this phone/username is already pending admin approval.'
                    : st === 'approved'
                        ? 'This phone/username is already approved. Please login.'
                        : 'A request with this phone/username was previously rejected. Contact admin.';
            return res.status(409).json({
                success: false,
                approval_status: st,
                message: msg,
            });
        }

        const passwordHash = await bcrypt.hash(password, 10);
        const insertRes = await pool.query(
            `INSERT INTO site_coordinator_users (full_name, phone, password_hash, requested_site, approval_status)
             VALUES ($1, $2, $3, $4, 'pending')
             RETURNING id, full_name, phone, requested_site, approval_status, reject_reason,
                       approved_by, approved_at, last_login_at, created_at, updated_at`,
            [fullName, phone, passwordHash, requestedSite],
        );

        const user = publicUserRow(insertRes.rows[0]);

        // Push live card creation to office ERP screen
        liveHub.publish('site_coordinator', {
            action: 'signup',
            user,
        });

        return res.status(201).json({
            success: true,
            message: 'Request submitted. Waiting for admin approval.',
            user,
        });
    } catch (err) {
        if (err.code === '23505') {
            return res.status(409).json({
                success: false,
                message: 'Phone/username already registered.',
            });
        }
        console.error('[SiteCoordinator] Signup error:', err);
        return res.status(500).json({ success: false, message: 'Server error during signup.' });
    }
});

// ==========================================
// 2. LOGIN (Approved Coordinators Only)
// ==========================================
router.post('/login', async (req, res) => {
    try {
        const phone = normalizePhone(req.body.phone);
        const password = String(req.body.password || '');

        if (!phone || !password) {
            return res.status(400).json({
                success: false,
                message: 'Phone/username and password are required.',
            });
        }

        const result = await pool.query(
            'SELECT * FROM site_coordinator_users WHERE LOWER(phone) = LOWER($1)',
            [phone],
        );

        if (result.rows.length === 0) {
            return res.status(401).json({
                success: false,
                message: 'Account not found. Please sign up first.',
            });
        }

        const row = result.rows[0];
        const valid = await bcrypt.compare(password, row.password_hash);
        if (!valid) {
            return res.status(401).json({
                success: false,
                message: 'Invalid password.',
            });
        }

        if (row.approval_status === 'pending') {
            return res.status(403).json({
                success: false,
                approval_status: 'pending',
                user: publicUserRow(row),
                message: 'Your account is still pending admin approval.',
            });
        }

        if (row.approval_status === 'rejected') {
            return res.status(403).json({
                success: false,
                approval_status: 'rejected',
                user: publicUserRow(row),
                message: row.reject_reason
                    ? `Access rejected: ${row.reject_reason}`
                    : 'Your access request was rejected by admin.',
            });
        }

        await pool.query(
            'UPDATE site_coordinator_users SET last_login_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = $1',
            [row.id],
        );

        const user = publicUserRow({ ...row, last_login_at: new Date().toISOString() });

        // Long-lived token (90d) so remote coordinators stay logged in offline
        const token = jwt.sign(
            {
                id: user.id,
                phone: user.phone,
                full_name: user.full_name,
                site: user.requested_site,
                scope: 'site_coordinator',
            },
            JWT_SECRET,
            { expiresIn: '90d' },
        );

        return res.json({
            success: true,
            token,
            user,
        });
    } catch (err) {
        console.error('[SiteCoordinator] Login error:', err);
        return res.status(500).json({ success: false, message: 'Server error during login.' });
    }
});

// ==========================================
// 3. CHECK SIGNUP APPROVAL STATUS (Public Lightweight)
// ==========================================
router.get('/status/:phone', async (req, res) => {
    try {
        const phone = normalizePhone(req.params.phone);
        if (!phone) {
            return res.status(400).json({ success: false, message: 'Phone/username required.' });
        }

        const result = await pool.query(
            `SELECT id, full_name, phone, requested_site, approval_status, reject_reason,
                    approved_by, approved_at, last_login_at, created_at, updated_at
             FROM site_coordinator_users
             WHERE LOWER(phone) = LOWER($1)`,
            [phone],
        );

        if (result.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'No request found for this phone/username.' });
        }

        return res.json({
            success: true,
            user: publicUserRow(result.rows[0]),
        });
    } catch (err) {
        console.error('[SiteCoordinator] Status check error:', err);
        return res.status(500).json({ success: false, message: 'Failed to check status.' });
    }
});

// ==========================================
// 4. VERIFY ACTIVE COORDINATOR SESSION
// ==========================================
router.get('/me', verifyCoordinatorToken, async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT id, full_name, phone, requested_site, approval_status, reject_reason,
                    approved_by, approved_at, last_login_at, created_at, updated_at
             FROM site_coordinator_users
             WHERE id = $1`,
            [req.coordinator.id],
        );

        if (result.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'Coordinator not found.' });
        }

        const user = publicUserRow(result.rows[0]);
        if (user.approval_status !== 'approved') {
            return res.status(403).json({
                success: false,
                approval_status: user.approval_status,
                message: 'Account access is no longer approved.',
            });
        }

        return res.json({ success: true, user });
    } catch (err) {
        console.error('[SiteCoordinator] /me error:', err);
        return res.status(500).json({ success: false, message: 'Failed to verify session.' });
    }
});

// ==========================================
// 5. ADMIN LIST (Pending FIRST, then Approved A–Z)
// ==========================================
router.get('/admin/list', verifyToken, requireAdmin, async (req, res) => {
    try {
        const result = await pool.query(`
            SELECT id, full_name, phone, requested_site, approval_status, reject_reason,
                   approved_by, approved_at, last_login_at, created_at, updated_at
            FROM site_coordinator_users
            ORDER BY
                CASE approval_status
                    WHEN 'pending' THEN 0
                    WHEN 'approved' THEN 1
                    ELSE 2
                END ASC,
                CASE WHEN approval_status = 'pending' THEN created_at END DESC,
                LOWER(full_name) ASC
        `);

        const coordinators = result.rows.map(publicUserRow);
        const counts = {
            total: coordinators.length,
            pending: coordinators.filter((c) => c.approval_status === 'pending').length,
            approved: coordinators.filter((c) => c.approval_status === 'approved').length,
            rejected: coordinators.filter((c) => c.approval_status === 'rejected').length,
        };

        return res.json({ success: true, counts, coordinators });
    } catch (err) {
        console.error('[SiteCoordinator] Admin list error:', err);
        return res.status(500).json({ success: false, message: 'Failed to load coordinators.' });
    }
});

// ==========================================
// 6. ADMIN APPROVE / REJECT DECISION
// ==========================================
router.patch('/admin/:id/decision', verifyToken, requireAdmin, async (req, res) => {
    try {
        const id = parseInt(req.params.id, 10);
        const decision = String(req.body.decision || '').trim().toLowerCase();
        const reason = String(req.body.reason || '').trim() || null;
        const adminName = String(req.user?.username || 'Admin').trim();

        if (!Number.isInteger(id) || id <= 0) {
            return res.status(400).json({ success: false, message: 'Invalid coordinator ID.' });
        }
        if (!['approved', 'rejected', 'pending'].includes(decision)) {
            return res.status(400).json({
                success: false,
                message: "Decision must be 'approved', 'rejected', or 'pending'.",
            });
        }

        const updateRes = await pool.query(
            `UPDATE site_coordinator_users
             SET approval_status = $1,
                 reject_reason = $2,
                 approved_by = CASE WHEN $1 = 'approved' THEN $3 ELSE approved_by END,
                 approved_at = CASE WHEN $1 = 'approved' THEN CURRENT_TIMESTAMP ELSE approved_at END,
                 updated_at = CURRENT_TIMESTAMP
             WHERE id = $4
             RETURNING id, full_name, phone, requested_site, approval_status, reject_reason,
                       approved_by, approved_at, last_login_at, created_at, updated_at`,
            [decision, decision === 'rejected' ? reason : null, adminName, id],
        );

        if (updateRes.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'Coordinator not found.' });
        }

        const user = publicUserRow(updateRes.rows[0]);

        liveHub.publish('site_coordinator', {
            action: 'decision',
            user,
        });

        return res.json({
            success: true,
            message: `Coordinator ${decision}.`,
            user,
        });
    } catch (err) {
        console.error('[SiteCoordinator] Decision error:', err);
        return res.status(500).json({ success: false, message: 'Failed to update status.' });
    }
});

// ==========================================
// 7. BACKUP EMAIL FOR UNSYNCED OFFLINE DATA ON LOGOUT / EXPIRY
// ==========================================
const PENDING_BACKUP_TO = 'kothamangalamhaka@gmail.com';
const backupRateMap = new Map(); // key -> lastSentTimestamp

function escMail(str) {
    return String(str ?? '').replace(/[&<>"']/g, (c) => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
    })[c]);
}

router.post('/backup-pending-email', async (req, res) => {
    try {
        const items = Array.isArray(req.body.pending_items) ? req.body.pending_items : [];
        if (!items.length) {
            return res.json({ success: true, skipped: true, message: 'No pending items.' });
        }

        const userInfo = req.body.user && typeof req.body.user === 'object' ? req.body.user : {};
        const reason = String(req.body.reason || 'logout_with_pending').slice(0, 60);
        const ownerId = String(userInfo.id || req.body.owner_id || 'unknown');
        const rateKey = `${ownerId}:${req.ip}`;
        const now = Date.now();
        const lastSent = backupRateMap.get(rateKey) || 0;

        // Simple rate limit: max 1 backup email per 2 minutes per user/IP
        if (now - lastSent < 2 * 60 * 1000) {
            return res.status(429).json({ success: false, message: 'Backup email sent recently. Please wait.' });
        }

        if (!process.env.EMAIL_USER || !process.env.EMAIL_PASS) {
            return res.status(500).json({ success: false, message: 'Email credentials not configured.' });
        }

        const safeItems = items.slice(0, 200);
        const rowsHtml = safeItems
            .map((entry, i) => {
                const p = entry && entry.payload ? entry.payload : entry || {};
                const action = entry && entry.action ? entry.action : 'upsert';
                const payments = Array.isArray(p.payments)
                    ? p.payments.map((x) => `${x.paid_by || ''}${x.bank_name ? ` (${x.bank_name})` : ''}: ${x.amount || 0}`).join(', ')
                    : '';
                return `
                    <tr>
                        <td style="border:1px solid #ddd;padding:6px;">${i + 1}</td>
                        <td style="border:1px solid #ddd;padding:6px;">${escMail(action)}</td>
                        <td style="border:1px solid #ddd;padding:6px;">${escMail(p.bill_date || '—')}</td>
                        <td style="border:1px solid #ddd;padding:6px;">${escMail(p.bill_no || '—')}</td>
                        <td style="border:1px solid #ddd;padding:6px;">${escMail(p.particulars || '—')}</td>
                        <td style="border:1px solid #ddd;padding:6px;">${escMail(payments || '—')}</td>
                        <td style="border:1px solid #ddd;padding:6px;text-align:right;">${escMail(p.total_amount ?? '0')}</td>
                    </tr>
                `;
            })
            .join('');

        const coordName = userInfo.full_name || `Coordinator #${ownerId}`;
        const coordSite = userInfo.requested_site || '—';
        const coordPhone = userInfo.phone || '—';
        const timeStr = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' });

        const transporter = nodemailer.createTransport({
            service: 'gmail',
            auth: { user: process.env.EMAIL_USER, pass: process.env.EMAIL_PASS },
        });

        await transporter.sendMail({
            from: process.env.EMAIL_USER,
            to: PENDING_BACKUP_TO,
            subject: `[ERP Backup] ${safeItems.length} Unsynced Offline Expense(s) — ${coordName}`,
            html: `
                <h3>Site Coordinator Pending Offline Data Backup</h3>
                <p>
                    <strong>Coordinator:</strong> ${escMail(coordName)}<br/>
                    <strong>Phone/ID:</strong> ${escMail(coordPhone)}<br/>
                    <strong>Site:</strong> ${escMail(coordSite)}<br/>
                    <strong>Reason:</strong> ${escMail(reason)}<br/>
                    <strong>Time (IST):</strong> ${escMail(timeStr)}<br/>
                    <strong>Pending Count:</strong> ${safeItems.length}
                </p>
                <table style="border-collapse:collapse;width:100%;font-family:Arial,sans-serif;font-size:13px;">
                    <thead>
                        <tr style="background:#0f172a;color:#ffffff;">
                            <th style="border:1px solid #ddd;padding:6px;">#</th>
                            <th style="border:1px solid #ddd;padding:6px;">Action</th>
                            <th style="border:1px solid #ddd;padding:6px;">Date</th>
                            <th style="border:1px solid #ddd;padding:6px;">Bill No</th>
                            <th style="border:1px solid #ddd;padding:6px;">Particulars</th>
                            <th style="border:1px solid #ddd;padding:6px;">Payment</th>
                            <th style="border:1px solid #ddd;padding:6px;">Amount</th>
                        </tr>
                    </thead>
                    <tbody>${rowsHtml}</tbody>
                </table>
                <p style="font-size:12px;color:#64748b;margin-top:12px;">
                    Note: Full raw JSON queue is attached. Offline data remains safely on the user's device until they re-login and sync.
                </p>
            `,
            attachments: [
                {
                    filename: `pending_expenses_${ownerId}_${Date.now()}.json`,
                    content: JSON.stringify({ coordinator: userInfo, reason, exported_at: new Date().toISOString(), pending_items: safeItems }, null, 2),
                    contentType: 'application/json',
                },
            ],
        });

        backupRateMap.set(rateKey, now);
        return res.json({ success: true, message: 'Backup email sent.' });
    } catch (err) {
        console.error('[SiteCoordinator] Backup email error:', err);
        return res.status(500).json({ success: false, message: 'Failed to send backup email.' });
    }
});

module.exports = router;
module.exports.verifyCoordinatorToken = verifyCoordinatorToken;