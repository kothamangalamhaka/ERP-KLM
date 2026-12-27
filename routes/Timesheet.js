const express = require('express');
const pool = require('../config/db');
const bcrypt = require('bcrypt');
const { bumpDbSyncVersion } = require('./TSDB_part2');
const jwt = require('jsonwebtoken');
const nodemailer = require('nodemailer');
const {
    generateRegistrationOptions,
    verifyRegistrationResponse,
    generateAuthenticationOptions,
    verifyAuthenticationResponse,
} = require('@simplewebauthn/server');
const { verifyToken, verifySuperAdmin, verifyEditor } = require('../middlewares/auth');
const {
    generateSecureOtp,
    safeOtpMatch,
    resetOtpAttempts,
    registerFailedOtpAttempt,
    otpRequestLimiter,
    otpVerifyLimiter,
} = require('../middlewares/otpSecurity');
const liveHub = require('../services/liveHub');
const router = express.Router();

const JWT_SECRET = process.env.JWT_SECRET;

// Helper function for Audit Logging
async function logAudit(user, action, details) {
    try {
        const userInfo = user ? user.username || user.email || 'Admin' : 'System';
        await pool.query(`INSERT INTO audit_logs (user_info, action_type, details) VALUES ($1, $2, $3)`, [
            userInfo,
            action,
            details,
        ]);
    } catch (e) {
        console.error('Audit Log Failed:', e.message);
    }
}

// ==========================================
// AUDIT LOGS API
// ==========================================
router.get('/api/audit-logs', verifySuperAdmin, async (req, res) => {
    try {
        const result = await pool.query('SELECT * FROM audit_logs ORDER BY timestamp DESC LIMIT 500');
        res.json({ success: true, logs: result.rows });
    } catch (error) {
        res.json({ success: false, message: error.message });
    }
});

// ==========================================
// AUTH & ADMIN
// ==========================================
router.post('/register', async (req, res) => {
    try {
        const { username, email, password, faceDescriptor } = req.body;
        const userCheck = await pool.query('SELECT * FROM timesheet_users WHERE username = $1 OR email = $2', [
            username,
            email,
        ]);
        if (userCheck.rows.length > 0) return res.json({ success: false, message: 'Username or Email exists.' });
        const hashedPassword = await bcrypt.hash(password, 10);
        await pool.query(
            'INSERT INTO timesheet_users (username, email, password_hash, role, status, face_descriptor) VALUES ($1, $2, $3, $4, $5, $6)',
            [
                username,
                email,
                hashedPassword,
                'Viewer',
                'Pending',
                faceDescriptor ? JSON.stringify(faceDescriptor) : null,
            ],
        );
        await logAudit({ username }, 'REGISTER', `New user registration request for ${username}`);
        res.json({ success: true, message: 'Registration successful!' });
    } catch (error) {
        res.json({ success: false, message: error.message });
    }
});

router.post('/verify-credentials', async (req, res) => {
    try {
        const { username, password } = req.body;
        if (!username || !password) {
            return res.json({ success: false, message: 'Missing credentials.' });
        }
        const result = await pool.query('SELECT * FROM timesheet_users WHERE username = $1', [username]);
        if (result.rows.length === 0) {
            return res.json({ success: false, message: 'User not found.' });
        }
        const user = result.rows[0];
        const isValid = await bcrypt.compare(password, user.password_hash);
        if (!isValid) {
            return res.json({ success: false, message: 'Invalid credentials.' });
        }
        res.json({ success: true, message: 'Credentials verified.' });
    } catch (error) {
        res.json({ success: false, message: error.message });
    }
});

router.post('/reset-face-data', async (req, res) => {
    try {
        const { username, password, faceDescriptor } = req.body;
        if (!username || !password || !faceDescriptor) {
            return res.json({
                success: false,
                message: 'All fields and face scan required.',
            });
        }
        const result = await pool.query('SELECT * FROM timesheet_users WHERE username = $1', [username]);
        if (result.rows.length === 0) {
            return res.json({ success: false, message: 'User not found.' });
        }
        const user = result.rows[0];
        const isValid = await bcrypt.compare(password, user.password_hash);
        if (!isValid) {
            return res.json({ success: false, message: 'Invalid credentials.' });
        }
        await pool.query('UPDATE timesheet_users SET face_descriptor = $1 WHERE id = $2', [
            JSON.stringify(faceDescriptor),
            user.id,
        ]);
        try {
            await fetch('http://127.0.0.1:8001/py/timesheet-invalidate-cache', {
                method: 'POST',
            });
        } catch (e) {
            console.warn('Timesheet cache invalidate failed:', e.message);
        }
        await logAudit(user, 'RESET_FACE', `Face data re-registered for ${username}`);
        const faceTrustToken =
            user.status === 'Active'
                ? jwt.sign(
                      { username: user.username, purpose: 'timesheet_face_device_trust' },
                      process.env.JWT_SECRET,
                      { expiresIn: '30d' },
                  )
                : null;
        res.json({
            success: true,
            message: 'Face data updated successfully!',
            faceTrustToken,
        });
    } catch (error) {
        res.json({ success: false, message: error.message });
    }
});

router.post('/login', async (req, res) => {
    try {
        const { username, password } = req.body;
        const result = await pool.query('SELECT * FROM timesheet_users WHERE username = $1', [username]);
        if (result.rows.length === 0) return res.json({ success: false, message: 'User not found.' });
        const user = result.rows[0];
        const isValid = await bcrypt.compare(password, user.password_hash);
        if (!isValid) return res.json({ success: false, message: 'Invalid password.' });
        if (user.status !== 'Active') return res.json({ success: false, message: 'Account Pending.' });

        const token = jwt.sign(
            {
                id: user.id,
                username: user.username,
                role: user.role,
                email: user.email,
            },
            JWT_SECRET,
            { expiresIn: '7d' },
        );
        await logAudit(user, 'LOGIN', `User logged in successfully`);
        res.json({
            success: true,
            token,
            user: { username: user.username, role: user.role, email: user.email },
        });
    } catch (error) {
        res.json({ success: false, message: error.message });
    }
});

// 🟢 Instant Session Verification & Auto-Refresh on Page Load / Focus
router.get('/api/verify-session', verifyToken, async (req, res) => {
    try {
        if (!req.user?.id || !req.user?.username) {
            return res.status(401).json({ success: false, message: 'Invalid session identity.' });
        }
        const userRes = await pool.query(
            'SELECT id, username, role, email, status FROM timesheet_users WHERE id = $1 AND LOWER(username) = LOWER($2)',
            [req.user.id, String(req.user.username).trim()],
        );
        const dbUser = userRes.rows[0];
        if (!dbUser || dbUser.status !== 'Active') {
            return res.status(401).json({ success: false, message: 'Account inactive or not found.' });
        }

        const refreshedToken = jwt.sign(
            {
                id: dbUser.id,
                username: dbUser.username,
                role: dbUser.role,
                email: dbUser.email,
            },
            JWT_SECRET,
            { expiresIn: '7d' },
        );

        res.json({
            success: true,
            token: refreshedToken,
            user: {
                username: dbUser.username,
                role: dbUser.role,
                email: dbUser.email,
            },
        });
    } catch (err) {
        res.status(500).json({ success: false, message: 'Session verification failed.' });
    }
});

router.post('/forgot-password/request', otpRequestLimiter, async (req, res) => {
    try {
        const { email } = req.body;
        const userRes = await pool.query('SELECT username FROM timesheet_users WHERE email = $1', [email]);
        if (userRes.rows.length === 0) return res.json({ success: false, message: 'Email not found.' });

        const username = userRes.rows[0].username;
        const otp = generateSecureOtp();
        const expiry = new Date(Date.now() + 10 * 60 * 1000);

        await pool.query('UPDATE timesheet_users SET reset_otp = $1, otp_expiry = $2 WHERE email = $3', [
            otp,
            expiry,
            email,
        ]);
        resetOtpAttempts(`timesheet:${String(email || '').trim().toLowerCase()}`);

        let transporter = nodemailer.createTransport({
            service: 'gmail',
            auth: { user: process.env.EMAIL_USER, pass: process.env.EMAIL_PASS },
        });
        await transporter.sendMail({
            from: `"Timesheet System" <${process.env.EMAIL_USER}>`,
            to: email,
            subject: `Password Reset OTP`,
            html: `<div style="padding:20px;"><h2>Password Reset Request</h2><p>Hello ${username},</p><p>Your OTP is: <b style="font-size:24px; color:#0d6efd;">${otp}</b></p></div>`,
        });

        await logAudit({ username: email }, 'OTP_REQUEST', `Password reset OTP generated`);
        res.json({ success: true, message: `OTP sent successfully.` });
    } catch (error) {
        res.json({ success: false, message: error.message });
    }
});

router.post('/forgot-password/reset', otpVerifyLimiter, async (req, res) => {
    try {
        const { email, otp, newPassword } = req.body;
        const attemptKey = `timesheet:${String(email || '').trim().toLowerCase()}`;
        const userRes = await pool.query(
            'SELECT username, reset_otp, otp_expiry FROM timesheet_users WHERE email = $1',
            [email],
        );
        if (userRes.rows.length === 0)
            return res.json({
                success: false,
                message: 'No active OTP request found.',
            });

        const storedData = userRes.rows[0];
        if (!storedData.reset_otp)
            return res.json({
                success: false,
                message: 'No active OTP request found.',
            });

        if (new Date() > new Date(storedData.otp_expiry)) {
            await pool.query('UPDATE timesheet_users SET reset_otp = NULL, otp_expiry = NULL WHERE email = $1', [
                email,
            ]);
            resetOtpAttempts(attemptKey);
            return res.json({ success: false, message: 'OTP expired.' });
        }

        if (!safeOtpMatch(storedData.reset_otp, otp)) {
            const { exceeded, remaining } = registerFailedOtpAttempt(attemptKey);
            if (exceeded) {
                await pool.query('UPDATE timesheet_users SET reset_otp = NULL, otp_expiry = NULL WHERE email = $1', [
                    email,
                ]);
                return res.status(429).json({
                    success: false,
                    message: 'Too many invalid OTP attempts. OTP has been cancelled. Please request a new one.',
                });
            }
            return res.json({ success: false, message: `Incorrect OTP. ${remaining} attempt(s) remaining.` });
        }

        const hashedNew = await bcrypt.hash(newPassword, 10);
        await pool.query(
            'UPDATE timesheet_users SET password_hash = $1, reset_otp = NULL, otp_expiry = NULL WHERE email = $2',
            [hashedNew, email],
        );
        resetOtpAttempts(attemptKey);

        await logAudit({ username: storedData.username }, 'PASSWORD_RESET', `Password successfully reset via OTP`);
        res.json({ success: true, message: 'Password reset successful!' });
    } catch (error) {
        res.json({ success: false, message: error.message });
    }
});

router.get('/admin/users', verifySuperAdmin, async (req, res) => {
    try {
        const result = await pool.query(
            'SELECT id, username, email, role, status, created_at FROM timesheet_users ORDER BY created_at DESC',
        );
        res.json({ success: true, users: result.rows });
    } catch (error) {
        res.json({ success: false, message: error.message });
    }
});

router.post('/admin/update-user', verifySuperAdmin, async (req, res) => {
    try {
        const { userId, role, status } = req.body;
        await pool.query('UPDATE timesheet_users SET role = $1, status = $2 WHERE id = $3', [role, status, userId]);
        await logAudit(req.user, 'USER_UPDATE', `Updated user ID ${userId} to Role: ${role}, Status: ${status}`);
        res.json({ success: true });
    } catch (error) {
        res.json({ success: false, message: error.message });
    }
});

router.get('/read-erp-data', verifyToken, async (req, res) => {
    try {
        const headerResult = await pool.query('SELECT header_name FROM erp_headers ORDER BY col_order ASC');
        let headers = headerResult.rows.map((h) => h.header_name);
        const dataResult = await pool.query(
            'SELECT sn, plate_number, site, record_data FROM erp_records ORDER BY sn ASC',
        );
        res.json({ success: true, headers: headers, records: dataResult.rows });
    } catch (error) {
        res.json({ success: false, message: error.message });
    }
});

// ==========================================
// RULES
// ==========================================
router.get('/api/rules', verifyToken, async (req, res) => {
    try {
        const result = await pool.query('SELECT * FROM timesheet_rules ORDER BY id ASC');
        res.json({ success: true, data: result.rows });
    } catch (error) {
        res.json({ success: false, message: error.message });
    }
});

router.post('/api/update-rule', verifySuperAdmin, async (req, res) => {
    try {
        const { id, site_keyword, deduct_under_11, deduct_over_12, default_deduct } = req.body;
        await pool.query(
            'UPDATE timesheet_rules SET site_keyword=$1, deduct_under_11=$2, deduct_over_12=$3, default_deduct=$4 WHERE id=$5',
            [site_keyword, deduct_under_11, deduct_over_12, default_deduct, id],
        );
        await logAudit(req.user, 'RULE_UPDATE', `Updated timesheet rule ID ${id}`);
        res.json({ success: true });
    } catch (error) {
        res.json({ success: false, message: error.message });
    }
});

router.post('/api/add-rule', verifySuperAdmin, async (req, res) => {
    try {
        const { site_keyword, deduct_under_11, deduct_over_12, default_deduct } = req.body;
        await pool.query(
            'INSERT INTO timesheet_rules (site_keyword, deduct_under_11, deduct_over_12, default_deduct) VALUES ($1, $2, $3, $4)',
            [site_keyword, deduct_under_11, deduct_over_12, default_deduct],
        );
        await logAudit(req.user, 'RULE_ADD', `Added new timesheet rule for site ${site_keyword}`);
        res.json({ success: true });
    } catch (error) {
        res.json({ success: false, message: error.message });
    }
});

// ==========================================
// SPECIAL DAYS & EXCEPTION RULES API
// ==========================================

// Fetch all special rules
router.get('/api/special-rules', verifyToken, async (req, res) => {
    try {
        const result = await pool.query('SELECT * FROM special_days_rules ORDER BY created_at DESC');
        res.json({ success: true, data: result.rows });
    } catch (error) {
        res.json({ success: false, message: error.message });
    }
});

// Add a new special rule
router.post('/api/add-special-rule', verifySuperAdmin, async (req, res) => {
    try {
        const { sites, dates, rule_type, reason, is_active } = req.body;
        await pool.query(
            'INSERT INTO special_days_rules (sites, dates, rule_type, reason, is_active) VALUES ($1, $2, $3, $4, $5)',
            [
                JSON.stringify(sites),
                JSON.stringify(dates),
                rule_type,
                reason,
                is_active !== undefined ? is_active : true,
            ],
        );
        await logAudit(req.user, 'SPECIAL_RULE_ADD', `Added new special rule: ${rule_type}`);
        res.json({ success: true });
    } catch (error) {
        res.json({ success: false, message: error.message });
    }
});

// Update an existing special rule
router.post('/api/update-special-rule', verifySuperAdmin, async (req, res) => {
    try {
        const { id, sites, dates, rule_type, reason, is_active } = req.body;
        await pool.query(
            'UPDATE special_days_rules SET sites=$1, dates=$2, rule_type=$3, reason=$4, is_active=$5 WHERE id=$6',
            [JSON.stringify(sites), JSON.stringify(dates), rule_type, reason, is_active, id],
        );
        await logAudit(req.user, 'SPECIAL_RULE_UPDATE', `Updated special rule ID ${id}`);
        res.json({ success: true });
    } catch (error) {
        res.json({ success: false, message: error.message });
    }
});

// Delete a special rule
router.post('/api/delete-special-rule', verifySuperAdmin, async (req, res) => {
    try {
        const { id } = req.body;
        await pool.query('DELETE FROM special_days_rules WHERE id=$1', [id]);
        await logAudit(req.user, 'SPECIAL_RULE_DELETE', `Deleted special rule ID ${id}`);
        res.json({ success: true });
    } catch (error) {
        res.json({ success: false, message: error.message });
    }
});

// ==========================================
// VEHICLE DRIVER & SITE LOGS
// ==========================================
router.get('/api/vehicle-info', async (req, res) => {
    try {
        const { plate } = req.query;
        let query = 'SELECT * FROM timesheet_vehicles';
        let params = [];
        if (plate) {
            query += ' WHERE plate_no ILIKE $1 LIMIT 1';
            params = [`%${plate}%`];
        }
        const result = await pool.query(query, params);

        // 🟢 എല്ലാ പ്ലേറ്റ് മാറ്റങ്ങളുടെയും ലോഗുകൾ എടുത്ത് അയക്കുന്നു
        const plateLogsRes = await pool.query(
            "SELECT old_plate_no, new_plate_no, TO_CHAR(change_date, 'YYYY-MM-DD') as change_date FROM vehicle_plate_log ORDER BY change_date ASC",
        );
        const plateLogs = plateLogsRes.rows;

        let vehicles = result.rows.map((v) => {
            let vPlate = (v.plate_no || '').trim().toUpperCase();
            let matchedLogs = plateLogs.filter(
                (pl) =>
                    (pl.new_plate_no || '').trim().toUpperCase() === vPlate ||
                    (pl.old_plate_no || '').trim().toUpperCase() === vPlate,
            );
            return {
                ...v,
                plate_logs: matchedLogs,
            };
        });

        res.json({ success: true, data: plate ? vehicles[0] : vehicles });
    } catch (error) {
        res.json({ success: false, message: error.message });
    }
});

// ==========================================
// VEHICLE LOGS (Driver, Site, Owner, Rate)
// ==========================================
router.get('/api/vehicle-logs', verifyToken, async (req, res) => {
    try {
        const { plate } = req.query;
        const [driverLogs, siteLogs, ownerLogs, rateLogs, plateLogs] = await Promise.all([
            pool.query(
                `SELECT * FROM vehicle_driver_log WHERE plate_no=$1 ORDER BY CASE WHEN status = 'Running' THEN 1 ELSE 2 END ASC, COALESCE(work_start_date, work_end_date, '1970-01-01') DESC, id DESC`,
                [plate],
            ),
            pool.query(
                `SELECT * FROM vehicle_site_log WHERE plate_no=$1 ORDER BY CASE WHEN status = 'Running' THEN 1 ELSE 2 END ASC, COALESCE(work_start_date, work_end_date, '1970-01-01') DESC, id DESC`,
                [plate],
            ),
            pool.query(
                `SELECT * FROM vehicle_owner_log WHERE plate_no=$1 ORDER BY CASE WHEN status = 'Running' THEN 1 ELSE 2 END ASC, COALESCE(work_start_date, work_end_date, '1970-01-01') DESC, id DESC`,
                [plate],
            ),
            pool.query(
                `SELECT * FROM vehicle_rate_log WHERE plate_no=$1 ORDER BY CASE WHEN status = 'Running' THEN 1 ELSE 2 END ASC, COALESCE(work_start_date, work_end_date, '1970-01-01') DESC, id DESC`,
                [plate],
            ),
            pool.query(
                `SELECT * FROM vehicle_plate_log WHERE UPPER(new_plate_no)=UPPER($1) OR UPPER(old_plate_no)=UPPER($1) ORDER BY change_date DESC, id DESC`,
                [plate],
            ),
        ]);

        res.json({
            success: true,
            drivers: driverLogs.rows,
            sites: siteLogs.rows,
            owners: ownerLogs.rows,
            rates: rateLogs.rows,
            plateChanges: plateLogs.rows,
        });
    } catch (error) {
        res.json({ success: false, message: error.message });
    }
});

// Update Owner Log (With Period-splitting and auto-closure for existing active logs including ledger_folio)
router.post('/api/update-owner-log', verifyEditor, async (req, res) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const {
            id,
            plate_no,
            owner_name,
            owner_mobile,
            vat,
            vat_no,
            ledger_folio,
            company_display_name,
            company_arabic_name,
            work_start_date,
            work_end_date,
            status,
            reason,
        } = req.body;
        const cleanPlate = plate_no ? plate_no.trim().toUpperCase() : '';
        const cleanLf = ledger_folio ? ledger_folio.trim() : '';
        const cleanArabic = company_arabic_name ? company_arabic_name.trim() : '';
        const calculatedStatus = work_end_date ? 'Released' : status || 'Running';

        let finalStartDate = work_start_date || null;
        if (!finalStartDate && !id) {
            const minSiteRes = await client.query(
                `SELECT MIN(work_start_date) as first_start FROM vehicle_site_log WHERE UPPER(plate_no) = UPPER($1) AND work_start_date IS NOT NULL`,
                [cleanPlate],
            );
            finalStartDate = minSiteRes.rows[0]?.first_start || null;
        }

        // 🟢 UPDATE ചെയ്യുന്നതിന് മുൻപ് തന്നെ പഴയ Owner Name എടുത്തു വെക്കുന്നു
        let oldOwnerVal = null;
        if (id) {
            const prevOwnerRes = await client.query(`SELECT owner_name FROM vehicle_owner_log WHERE id = $1`, [id]);
            oldOwnerVal = prevOwnerRes.rows[0]?.owner_name ? prevOwnerRes.rows[0].owner_name.trim() : null;

            await client.query(
                `UPDATE vehicle_owner_log SET owner_name=$1, owner_mobile=$2, vat=$3, vat_no=$4, company_display_name=$5, work_start_date=$6, work_end_date=$7, status=$8, reason=$9, ledger_folio=$10, company_arabic_name=$11 WHERE id=$12`,
                [
                    owner_name,
                    owner_mobile,
                    vat,
                    vat_no || null,
                    company_display_name,
                    finalStartDate,
                    work_end_date || null,
                    calculatedStatus,
                    reason || null,
                    cleanLf,
                    cleanArabic || null,
                    id,
                ],
            );
        } else {
            if (calculatedStatus === 'Running') {
                let prevEnd = finalStartDate || new Date().toLocaleDateString('en-CA');
                await client.query(
                    `UPDATE vehicle_owner_log 
           SET status = 'Released', 
               work_end_date = COALESCE(work_end_date, $1::date)
           WHERE UPPER(plate_no) = UPPER($2) AND status = 'Running'`,
                    [prevEnd, cleanPlate],
                );
            }

            await client.query(
                `INSERT INTO vehicle_owner_log (plate_no, owner_name, owner_mobile, vat, vat_no, company_display_name, work_start_date, work_end_date, status, reason, ledger_folio, company_arabic_name) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
                [
                    cleanPlate,
                    owner_name,
                    owner_mobile,
                    vat,
                    vat_no || null,
                    company_display_name,
                    finalStartDate,
                    work_end_date || null,
                    calculatedStatus,
                    reason || null,
                    cleanLf,
                    cleanArabic || null,
                ],
            );
        }

        if (calculatedStatus === 'Running') {
            await client.query(
                `UPDATE timesheet_vehicles SET owner_name=$1, owner_mobile=$2, vat=$3, vat_no=$4, company_display_name_=$5, ledger_folio=$6, company_arabic_name=$7 WHERE UPPER(plate_no)=UPPER($8)`,
                [
                    owner_name,
                    owner_mobile,
                    vat,
                    vat_no || null,
                    company_display_name,
                    cleanLf,
                    cleanArabic || null,
                    cleanPlate,
                ],
            );
        }

        // 🟢 Sync past billing records for the edited owner period
        if (finalStartDate) {
            const periodStart = new Date(finalStartDate);
            const periodEnd = work_end_date ? new Date(work_end_date) : new Date(2099, 11, 31);

            await client.query(
                `UPDATE billing_records br
         SET owner = $1
         WHERE UPPER(TRIM(br.plate_no)) = UPPER(TRIM($2))
           AND TO_DATE(br.billing_month, 'Month YYYY') >= DATE_TRUNC('month', $3::date)
           AND TO_DATE(br.billing_month, 'Month YYYY') <= DATE_TRUNC('month', $4::date)
           AND EXISTS (
             SELECT 1 FROM vehicle_site_log vsl
             WHERE UPPER(TRIM(vsl.plate_no)) = UPPER(TRIM(br.plate_no))
               AND LOWER(TRIM(vsl.site_name)) = LOWER(TRIM(br.site_name))
               AND COALESCE(vsl.work_start_date, DATE '2000-01-01')
                   <= LEAST($4::date, (TO_DATE(br.billing_month, 'Month YYYY') + INTERVAL '1 month')::date - 1)
               AND COALESCE(vsl.work_end_date, DATE '2099-12-31')
                   >= GREATEST($3::date, TO_DATE(br.billing_month, 'Month YYYY'))
           )`,
                [owner_name.trim(), cleanPlate, periodStart, periodEnd],
            );
        } else if (id && oldOwnerVal && owner_name && oldOwnerVal.toLowerCase() !== owner_name.trim().toLowerCase()) {
            // Start date ഇല്ലാത്ത സാഹചര്യത്തിലും past billing_records അപ്ഡേറ്റ് ചെയ്യുന്നു
            await client.query(
                `UPDATE billing_records
         SET owner = $1
         WHERE UPPER(TRIM(plate_no)) = UPPER(TRIM($2))
           AND LOWER(TRIM(owner)) = LOWER(TRIM($3))`,
                [owner_name.trim(), cleanPlate, oldOwnerVal],
            );
        }

        // 🟢 Start date ഉണ്ടെങ്കിലും ഇല്ലെങ്കിലും Owner Name മാറിയാൽ VAT, Non-VAT, Notes എന്നിവയിൽ അപ്ഡേറ്റ് ചെയ്യുന്നു
        if (id && oldOwnerVal && owner_name && oldOwnerVal.toLowerCase() !== owner_name.trim().toLowerCase()) {
            const newOwnerClean = owner_name.trim();

            // 1. പുതിയ പേരിൽ നിലവിൽ ഒഴിഞ്ഞു കിടക്കുന്ന ഡ്യൂപ്ലിക്കേറ്റ് റോകൾ ഉണ്ടെങ്കിൽ Conflict ഒഴിവാക്കാൻ നീക്കം ചെയ്യുന്നു
            await client.query(
                `DELETE FROM vat_billing_records dup
         WHERE LOWER(TRIM(dup.supplier)) = LOWER(TRIM($1))
           AND COALESCE(TRIM(dup.bill_no), '') = ''
           AND COALESCE(TRIM(dup.amount), '') = ''
           AND COALESCE(TRIM(dup.quick_dice), '') = ''
           AND EXISTS (
             SELECT 1 FROM vat_billing_records old_rec
             WHERE LOWER(TRIM(old_rec.supplier)) = LOWER(TRIM($2))
               AND old_rec.year = dup.year
               AND old_rec.company = dup.company
               AND LOWER(TRIM(old_rec.site_name)) = LOWER(TRIM(dup.site_name))
               AND COALESCE(TRIM(old_rec.ledger_folio), '') = COALESCE(TRIM(dup.ledger_folio), '')
               AND old_rec.month_index = dup.month_index
           )`,
                [newOwnerClean, oldOwnerVal],
            );

            // 2. Cascade rename across all companies in vat_billing_records (VAT & NON_VAT)
            await client.query(
                `UPDATE vat_billing_records vbr
         SET supplier = $1, updated_at = CURRENT_TIMESTAMP 
         WHERE LOWER(TRIM(vbr.supplier)) = LOWER(TRIM($2))
           AND NOT EXISTS (
             SELECT 1 FROM vat_billing_records ex
             WHERE LOWER(TRIM(ex.supplier)) = LOWER(TRIM($1))
               AND ex.year = vbr.year
               AND ex.company = vbr.company
               AND LOWER(TRIM(ex.site_name)) = LOWER(TRIM(vbr.site_name))
               AND COALESCE(TRIM(ex.ledger_folio), '') = COALESCE(TRIM(vbr.ledger_folio), '')
               AND ex.month_index = vbr.month_index
           )`,
                [newOwnerClean, oldOwnerVal],
            );

            // 3. Cascade rename in supplier_notes as well
            await client.query(
                `UPDATE supplier_notes 
         SET supplier_name = $1 
         WHERE LOWER(TRIM(supplier_name)) = LOWER(TRIM($2))`,
                [newOwnerClean, oldOwnerVal],
            );
        }

        await logAudit(req.user, 'OWNER_LOG_UPDATE', `Updated owner log for ${cleanPlate} to ${owner_name}`);
        await client.query('COMMIT');
        res.json({ success: true });
    } catch (error) {
        await client.query('ROLLBACK');
        res.json({ success: false, message: error.message });
    } finally {
        client.release();
    }
});

// Update Rate Log
router.post('/api/update-rate-log', verifyEditor, async (req, res) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const { id, plate_no, site_name, rate, work_start_date, work_end_date, status, reason } = req.body;
        const calculatedStatus = work_end_date ? 'Released' : status || 'Running';

        if (id) {
            await client.query(
                `UPDATE vehicle_rate_log SET site_name=$1, rate=$2, work_start_date=$3, work_end_date=$4, status=$5, reason=$6 WHERE id=$7`,
                [
                    site_name,
                    rate || null,
                    work_start_date || null,
                    work_end_date || null,
                    calculatedStatus,
                    reason || null,
                    id,
                ],
            );
        } else {
            await client.query(
                `INSERT INTO vehicle_rate_log (plate_no, site_name, rate, work_start_date, work_end_date, status, reason) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
                [
                    plate_no,
                    site_name,
                    rate || null,
                    work_start_date || null,
                    work_end_date || null,
                    calculatedStatus,
                    reason || null,
                ],
            );
        }

        if (calculatedStatus === 'Running') {
            let siteCondition = site_name && site_name.trim() !== '' ? 'AND UPPER(site_name)=UPPER($3)' : '';
            let siteParams = [rate || null, plate_no];
            if (siteCondition) siteParams.push(site_name);

            await client.query(
                `UPDATE vehicle_site_log SET rate=$1 WHERE UPPER(plate_no)=UPPER($2) ${siteCondition}`,
                siteParams,
            );
            await client.query(`UPDATE timesheet_vehicles SET rate=$1 WHERE UPPER(plate_no)=UPPER($2)`, [
                rate || null,
                plate_no,
            ]);
        }

        await logAudit(req.user, 'RATE_LOG_UPDATE', `Updated rate log for ${plate_no}`);
        await client.query('COMMIT');
        res.json({ success: true });
    } catch (error) {
        await client.query('ROLLBACK');
        res.json({ success: false, message: error.message });
    } finally {
        client.release();
    }
});

// Delete Log Entry support for Owner & Rate
router.post('/api/delete-log-entry', verifyEditor, async (req, res) => {
    try {
        const { type, id } = req.body;
        if (!id) throw new Error('Log ID missing');

        if (type === 'driver') {
            await pool.query('DELETE FROM vehicle_driver_log WHERE id=$1', [id]);
        } else if (type === 'site') {
            await pool.query('DELETE FROM vehicle_site_log WHERE id=$1', [id]);
        } else if (type === 'owner') {
            await pool.query('DELETE FROM vehicle_owner_log WHERE id=$1', [id]);
        } else if (type === 'rate') {
            await pool.query('DELETE FROM vehicle_rate_log WHERE id=$1', [id]);
        } else {
            throw new Error('Invalid log type');
        }
        await logAudit(req.user, 'LOG_DELETE', `Deleted ${type} log ID ${id}`);
        res.json({ success: true });
    } catch (error) {
        res.json({ success: false, message: error.message });
    }
});

router.get('/api/all-logs', verifyToken, async (req, res) => {
    try {
        const driverLogs = await pool.query(`
            SELECT id, plate_no, driver_name, driver_mobile, reason,
            TO_CHAR(work_start_date, 'YYYY-MM-DD') as start_date, 
            TO_CHAR(work_end_date, 'YYYY-MM-DD') as end_date, status
            FROM vehicle_driver_log 
            ORDER BY plate_no ASC,
            CASE WHEN status = 'Running' THEN 1 ELSE 2 END ASC,
            COALESCE(work_start_date, work_end_date, '1970-01-01') DESC
        `);

        const siteColCheck = await pool.query(
            "SELECT column_name FROM information_schema.columns WHERE table_name='vehicle_site_log' AND column_name='asset_code'",
        );

        let selectCols =
            "id, plate_no, site_name, rate, old_vehicle_no, new_vehicle_no, field_co, site_co, reason, TO_CHAR(work_start_date, 'YYYY-MM-DD') as start_date, TO_CHAR(work_end_date, 'YYYY-MM-DD') as end_date, status, replaced_by, vehicle_type, project_name";
        if (siteColCheck.rows.length > 0) {
            selectCols += ', asset_code, work_order_no';
        }

        const siteLogs = await pool.query(`
            SELECT ${selectCols}
            FROM vehicle_site_log 
            ORDER BY plate_no ASC,
            CASE WHEN status = 'Running' THEN 1 ELSE 2 END ASC,
            COALESCE(work_start_date, work_end_date, '1970-01-01') DESC
        `);

        const ownerLogs = await pool.query(`
            SELECT id, plate_no, owner_name, owner_mobile, vat, vat_no, COALESCE(ledger_folio, '') as ledger_folio, company_display_name, COALESCE(company_arabic_name, '') as company_arabic_name, reason,
            TO_CHAR(work_start_date, 'YYYY-MM-DD') as start_date, 
            TO_CHAR(work_end_date, 'YYYY-MM-DD') as end_date, status
            FROM vehicle_owner_log
            ORDER BY plate_no ASC,
            CASE WHEN status = 'Running' THEN 1 ELSE 2 END ASC,
            COALESCE(work_start_date, work_end_date, '1970-01-01') DESC
        `);

        const rateLogs = await pool.query(`
            SELECT id, plate_no, site_name, rate, reason,
            TO_CHAR(work_start_date, 'YYYY-MM-DD') as start_date,
            TO_CHAR(work_end_date, 'YYYY-MM-DD') as end_date, status
            FROM vehicle_rate_log
            ORDER BY plate_no ASC,
            CASE WHEN status = 'Running' THEN 1 ELSE 2 END ASC,
            COALESCE(work_start_date, work_end_date, '1970-01-01') DESC
        `);

        res.json({
            success: true,
            drivers: driverLogs.rows,
            sites: siteLogs.rows,
            owners: ownerLogs.rows,
            rates: rateLogs.rows,
        });
    } catch (error) {
        res.json({ success: false, message: error.message });
    }
});

// 🟢 Fast inline update for Driver & Site Logs from Main Table (Optimized with Transactions)
router.post('/api/fast-update-log', verifyEditor, async (req, res) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const { type, id, plate_no, field, value } = req.body;
        if (!id) throw new Error('Log ID missing. Please create a log first.');

        let dateVal = value || null;

        if (type === 'driver') {
            if (field === 'end') {
                let status = dateVal ? 'Released' : 'Running';
                await client.query('UPDATE vehicle_driver_log SET work_end_date=$1, status=$2 WHERE id=$3', [
                    dateVal,
                    status,
                    id,
                ]);
                if (status === 'Running') {
                    const dLog = await client.query(
                        'SELECT driver_name, driver_mobile FROM vehicle_driver_log WHERE id=$1',
                        [id],
                    );
                    if (dLog.rows.length > 0) {
                        await client.query(
                            `UPDATE timesheet_vehicles SET driver_name=$1, driver_mobile=$2 WHERE UPPER(plate_no)=UPPER($3)`,
                            [dLog.rows[0].driver_name, dLog.rows[0].driver_mobile, plate_no],
                        );
                    }
                }
            } else if (field === 'start') {
                await client.query('UPDATE vehicle_driver_log SET work_start_date=$1 WHERE id=$2', [dateVal, id]);
            }
        } else if (type === 'site') {
            if (field === 'end') {
                let status = dateVal ? 'Released' : 'Running';
                await client.query('UPDATE vehicle_site_log SET work_end_date=$1, status=$2 WHERE id=$3', [
                    dateVal,
                    status,
                    id,
                ]);

                // 🟢 സൈറ്റ് എൻഡ് ഡേറ്റ് കൊടുത്താൽ ആ സൈറ്റിലെ active rate log-ഉം close ആക്കുന്നു
                const sLogData = await client.query('SELECT site_name FROM vehicle_site_log WHERE id=$1', [id]);
                if (sLogData.rows.length > 0) {
                    const targetSite = sLogData.rows[0].site_name;
                    if (dateVal) {
                        await client.query(
                            `UPDATE vehicle_rate_log 
               SET work_end_date = COALESCE(work_end_date, $1::date), 
                   status = 'Released' 
               WHERE UPPER(TRIM(plate_no)) = UPPER(TRIM($2)) 
                 AND UPPER(TRIM(site_name)) = UPPER(TRIM($3)) 
                 AND status = 'Running'`,
                            [dateVal, plate_no, targetSite],
                        );
                    } else {
                        // End date റിമൂവ് ചെയ്ത് വീണ്ടും Running ആക്കുകയാണെങ്കിൽ
                        await client.query(
                            `UPDATE vehicle_rate_log 
               SET work_end_date = NULL, 
                   status = 'Running' 
               WHERE UPPER(TRIM(plate_no)) = UPPER(TRIM($2)) 
                 AND UPPER(TRIM(site_name)) = UPPER(TRIM($3)) 
               ORDER BY id DESC LIMIT 1`,
                            [plate_no, targetSite],
                        );
                    }
                }

                if (status === 'Running') {
                    const sLog = await client.query('SELECT site_name FROM vehicle_site_log WHERE id=$1', [id]);
                    if (sLog.rows.length > 0) {
                        await client.query(
                            `UPDATE timesheet_vehicles SET site_name=$1 WHERE UPPER(plate_no)=UPPER($2)`,
                            [sLog.rows[0].site_name, plate_no],
                        );
                    }
                }
            } else if (field === 'start') {
                await client.query('UPDATE vehicle_site_log SET work_start_date=$1 WHERE id=$2', [dateVal, id]);
            } else if (field === 'rate') {
                await client.query('UPDATE vehicle_site_log SET rate=$1 WHERE id=$2', [dateVal, id]);
                let sLog = await client.query('SELECT status FROM vehicle_site_log WHERE id=$1', [id]);
                if (sLog.rows[0].status === 'Running')
                    await client.query('UPDATE timesheet_vehicles SET rate=$1 WHERE UPPER(plate_no)=UPPER($2)', [
                        dateVal,
                        plate_no,
                    ]);
            } else if (field === 'old_veh') {
                await client.query('UPDATE vehicle_site_log SET old_vehicle_no=$1 WHERE id=$2', [dateVal, id]);
            } else if (field === 'new_veh') {
                await client.query('UPDATE vehicle_site_log SET new_vehicle_no=$1 WHERE id=$2', [dateVal, id]);
            } else if (field === 'field_co' || field === 'site_co') {
                await client.query(`UPDATE vehicle_site_log SET ${field}=$1 WHERE id=$2`, [dateVal, id]);
                let sLog = await client.query('SELECT status FROM vehicle_site_log WHERE id=$1', [id]);
                if (sLog.rows[0].status === 'Running')
                    await client.query(`UPDATE timesheet_vehicles SET ${field}=$1 WHERE UPPER(plate_no)=UPPER($2)`, [
                        dateVal,
                        plate_no,
                    ]);
            }
        }

        await logAudit(req.user, 'FAST_UPDATE', `Updated ${type} log for vehicle ${plate_no}. Field: ${field}`);
        await client.query('COMMIT');
        bumpDbSyncVersion();
        res.json({ success: true });
    } catch (e) {
        await client.query('ROLLBACK');
        res.json({ success: false, message: e.message });
    } finally {
        client.release();
    }
});

// 🟢 Reverse Sync for Driver Updates (Optimized with Transactions)
router.post('/api/update-driver-log', verifyEditor, async (req, res) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const { id, plate_no, driver_name, driver_mobile, work_start_date, work_end_date, reason } = req.body;
        const status = work_end_date ? 'Released' : 'Running';

        if (id) {
            await client.query(
                'UPDATE vehicle_driver_log SET driver_name=$1, driver_mobile=$2, work_start_date=$3, work_end_date=$4, status=$5, reason=$6 WHERE id=$7',
                [
                    driver_name,
                    driver_mobile,
                    work_start_date || null,
                    work_end_date || null,
                    status,
                    reason || null,
                    id,
                ],
            );
        } else {
            await client.query(
                'INSERT INTO vehicle_driver_log (plate_no, driver_name, driver_mobile, work_start_date, work_end_date, status, reason) VALUES ($1, $2, $3, $4, $5, $6, $7)',
                [
                    plate_no,
                    driver_name,
                    driver_mobile,
                    work_start_date || null,
                    work_end_date || null,
                    status,
                    reason || null,
                ],
            );
        }

        if (status === 'Running') {
            await client.query(
                `UPDATE timesheet_vehicles SET driver_name=$1, driver_mobile=$2 WHERE UPPER(plate_no)=UPPER($3)`,
                [driver_name, driver_mobile, plate_no],
            );
        }

        await logAudit(req.user, 'DRIVER_LOG_UPDATE', `Updated driver log for ${plate_no}`);
        await client.query('COMMIT');
        res.json({ success: true, calculated_status: status });
    } catch (error) {
        await client.query('ROLLBACK');
        res.json({ success: false, message: error.message });
    } finally {
        client.release();
    }
});

// 🟢 Reverse Sync for Site Updates (Optimized with Transactions & Field/Site CO)
router.post('/api/update-site-log', verifyEditor, async (req, res) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const {
            id,
            plate_no,
            site_name,
            work_start_date,
            work_end_date,
            status,
            replaced_by,
            asset_code,
            work_order_no,
            rate,
            old_vehicle_no,
            new_vehicle_no,
            field_co,
            site_co,
            reason,
            vehicle_type,
            project_name,
        } = req.body;

        let updateCols = [
            'site_name=$1',
            'work_start_date=$2',
            'work_end_date=$3',
            'status=$4',
            'replaced_by=$5',
            'rate=$6',
            'old_vehicle_no=$7',
            'new_vehicle_no=$8',
            'field_co=$9',
            'site_co=$10',
            'reason=$11',
            'vehicle_type=$12',
            'project_name=$13',
        ];
        let updateVals = [
            site_name,
            work_start_date || null,
            work_end_date || null,
            status,
            replaced_by || null,
            rate || null,
            old_vehicle_no || null,
            new_vehicle_no || null,
            field_co || null,
            site_co || null,
            reason || null,
            vehicle_type || null,
            project_name || null,
        ];

        let insertCols = [
            'plate_no',
            'site_name',
            'work_start_date',
            'work_end_date',
            'status',
            'replaced_by',
            'rate',
            'old_vehicle_no',
            'new_vehicle_no',
            'field_co',
            'site_co',
            'reason',
            'vehicle_type',
            'project_name',
        ];
        let insertVals = [
            plate_no,
            site_name,
            work_start_date || null,
            work_end_date || null,
            status,
            replaced_by || null,
            rate || null,
            old_vehicle_no || null,
            new_vehicle_no || null,
            field_co || null,
            site_co || null,
            reason || null,
            vehicle_type || null,
            project_name || null,
        ];

        if (asset_code !== undefined) {
            updateCols.push(`asset_code=$${updateVals.length + 1}`);
            updateVals.push(asset_code || null);
            insertCols.push('asset_code');
            insertVals.push(asset_code || null);
        }
        if (work_order_no !== undefined) {
            updateCols.push(`work_order_no=$${updateVals.length + 1}`);
            updateVals.push(work_order_no || null);
            insertCols.push('work_order_no');
            insertVals.push(work_order_no || null);
        }

        let previousSiteName = null;
        if (id) {
            const prevRes = await client.query(`SELECT site_name FROM vehicle_site_log WHERE id = $1`, [id]);
            if (prevRes.rows.length > 0) {
                previousSiteName = prevRes.rows[0].site_name ? prevRes.rows[0].site_name.trim() : null;
            }

            updateVals.push(id);
            await client.query(
                `UPDATE vehicle_site_log SET ${updateCols.join(', ')} WHERE id=$${updateVals.length}`,
                updateVals,
            );
        } else {
            let placeholders = insertVals.map((_, i) => `$${i + 1}`).join(', ');
            await client.query(
                `INSERT INTO vehicle_site_log (${insertCols.join(', ')}) VALUES (${placeholders})`,
                insertVals,
            );
        }

        // 🟢 Cascade site_name change to billing_records, invoice_records, and vat_billing_records for this period
        if (id && previousSiteName && site_name && previousSiteName.toLowerCase() !== site_name.trim().toLowerCase()) {
            const cleanPlate = plate_no ? plate_no.trim().toUpperCase() : '';
            const sDate = work_start_date ? new Date(work_start_date) : new Date(2000, 0, 1);
            const eDate = work_end_date ? new Date(work_end_date) : new Date(2099, 11, 31);
            const newSite = site_name.trim();

            // 1. Update billing_records
            await client.query(
                `UPDATE billing_records 
         SET site_name = $1 
         WHERE UPPER(TRIM(plate_no)) = $2 
           AND LOWER(TRIM(site_name)) = LOWER(TRIM($3))
           AND TO_DATE(billing_month, 'Month YYYY') >= DATE_TRUNC('month', $4::date)
           AND TO_DATE(billing_month, 'Month YYYY') <= DATE_TRUNC('month', $5::date)`,
                [newSite, cleanPlate, previousSiteName, sDate, eDate],
            );

            // 2. Update invoice_records strictly within the active site log period
            await client.query(
                `UPDATE invoice_records 
         SET site_name = $1 
         WHERE UPPER(TRIM(plate_no)) = $2 
           AND LOWER(TRIM(site_name)) = LOWER(TRIM($3))
           AND TO_DATE(month, 'Month YYYY') >= DATE_TRUNC('month', $4::date)
           AND TO_DATE(month, 'Month YYYY') <= DATE_TRUNC('month', $5::date)`,
                [newSite, cleanPlate, previousSiteName, sDate, eDate],
            );

            // 3. Update vehicle_rate_log
            await client.query(
                `UPDATE vehicle_rate_log 
         SET site_name = $1 
         WHERE UPPER(TRIM(plate_no)) = $2 AND LOWER(TRIM(site_name)) = LOWER(TRIM($3))`,
                [newSite, cleanPlate, previousSiteName],
            );

            // 4. Update vat_billing_records ONLY for this vehicle's owner(s), active period, and without duplicate constraint conflict
            await client.query(
                `UPDATE vat_billing_records vbr
         SET site_name = $1, updated_at = CURRENT_TIMESTAMP
         WHERE LOWER(TRIM(vbr.site_name)) = LOWER(TRIM($2))
           AND vbr.company != 'NON_VAT'
           AND (vbr.year * 12 + vbr.month_index) >= (EXTRACT(YEAR FROM $4::date)::int * 12 + EXTRACT(MONTH FROM $4::date)::int - 1)
           AND (vbr.year * 12 + vbr.month_index) <= (EXTRACT(YEAR FROM $5::date)::int * 12 + EXTRACT(MONTH FROM $5::date)::int - 1)
           AND (
             EXISTS (
               SELECT 1 FROM timesheet_vehicles tv
               WHERE UPPER(TRIM(tv.plate_no)) = $3
                 AND LOWER(TRIM(tv.owner_name)) = LOWER(TRIM(vbr.supplier))
             )
             OR EXISTS (
               SELECT 1 FROM vehicle_owner_log vol
               WHERE UPPER(TRIM(vol.plate_no)) = $3
                 AND LOWER(TRIM(vol.owner_name)) = LOWER(TRIM(vbr.supplier))
             )
           )
           AND NOT EXISTS (
             SELECT 1 FROM vat_billing_records ex
             WHERE ex.year = vbr.year
               AND ex.company = vbr.company
               AND LOWER(TRIM(ex.supplier)) = LOWER(TRIM(vbr.supplier))
               AND LOWER(TRIM(ex.site_name)) = LOWER(TRIM($1))
               AND COALESCE(ex.ledger_folio, '') = COALESCE(vbr.ledger_folio, '')
               AND ex.month_index = vbr.month_index
           )`,
                [newSite, previousSiteName, cleanPlate, sDate, eDate],
            );
        }

        // 🟢 Check if this log is the latest site log for this vehicle
        const latestLogCheck = await client.query(
            `SELECT id FROM vehicle_site_log 
       WHERE UPPER(TRIM(plate_no)) = UPPER(TRIM($1)) 
       ORDER BY COALESCE(work_start_date, '1970-01-01') DESC, id DESC LIMIT 1`,
            [plate_no],
        );
        const isLatestLog = latestLogCheck.rows.length === 0 || latestLogCheck.rows[0].id === parseInt(id || 0);

        // 🟢 SYNC RATE LOG WITH SITE LOG LIFECYCLE
        const cleanPlateUpper = plate_no ? plate_no.trim().toUpperCase() : '';
        const cleanSiteUpper = site_name ? site_name.trim().toUpperCase() : '';

        // 1. Site end ആയാൽ (Released / Replaced / work_end_date ഉണ്ടെങ്കിൽ) ആ സൈറ്റിന്റെ active rate log-ഉം ക്ലോസ് ചെയ്യുന്നു
        if (work_end_date || status === 'Released' || status === 'Replaced') {
            const siteEndDateVal = work_end_date || new Date().toLocaleDateString('en-CA');
            await client.query(
                `UPDATE vehicle_rate_log 
         SET work_end_date = $1::date, 
             status = 'Released'
         WHERE UPPER(TRIM(plate_no)) = $2 
           AND UPPER(TRIM(site_name)) = $3 
           AND (status = 'Running' OR work_end_date IS NULL)`,
                [siteEndDateVal, cleanPlateUpper, cleanSiteUpper],
            );
        }

        // 2. സൈറ്റ് Running ആണെങ്കിൽ അല്ലെങ്കിൽ പുതിയ സൈറ്റ് തുടങ്ങുമ്പോൾ റേറ്റ് ഉണ്ടെങ്കിൽ റേറ്റ് ലോഗ് ഉറപ്പുവരുത്തുന്നു
        if (rate && status === 'Running' && !work_end_date) {
            const activeRateCheck = await client.query(
                `SELECT id, rate FROM vehicle_rate_log 
         WHERE UPPER(TRIM(plate_no)) = $1 
           AND UPPER(TRIM(site_name)) = $2 
           AND status = 'Running'
         ORDER BY id DESC LIMIT 1`,
                [cleanPlateUpper, cleanSiteUpper],
            );

            if (activeRateCheck.rows.length === 0) {
                // ആ സൈറ്റിന് റണ്ണിങ് റേറ്റ് ലോഗ് ഇല്ലെങ്കിൽ സൈറ്റിന്റെ സ്റ്റാർട്ട് ഡേറ്റ് വെച്ച് ക്രിയേറ്റ് ചെയ്യുന്നു
                await client.query(
                    `INSERT INTO vehicle_rate_log (plate_no, site_name, rate, work_start_date, work_end_date, status, reason)
           VALUES ($1, $2, $3, $4, NULL, 'Running', 'Auto-created from Site Log')`,
                    [cleanPlateUpper, site_name.trim(), rate, work_start_date || null],
                );
            } else if (String(activeRateCheck.rows[0].rate) !== String(rate)) {
                // സൈറ്റ് ലോഗിൽ റേറ്റ് മാറ്റിയാൽ നിലവിലെ റണ്ണിങ് റേറ്റ് ലോഗ് അപ്ഡേറ്റ് ചെയ്യുന്നു
                await client.query(`UPDATE vehicle_rate_log SET rate = $1 WHERE id = $2`, [
                    rate,
                    activeRateCheck.rows[0].id,
                ]);
            }
        }

        // Update timesheet_vehicles if Running OR if it's the latest site log
        if (status === 'Running' || isLatestLog) {
            let tsUpdates = ['site_name=$1', 'rate=$2', 'field_co=$3', 'site_co=$4'];
            let tsVals = [site_name, rate || null, field_co || null, site_co || null];

            if (vehicle_type && vehicle_type.trim() !== '') {
                tsUpdates.push(`vehicle_type=$${tsVals.length + 1}`);
                tsVals.push(vehicle_type.trim());
            }

            if (project_name !== undefined) {
                tsUpdates.push(`project_name=$${tsVals.length + 1}`);
                tsVals.push(project_name ? project_name.trim() : null);
            }

            if (asset_code !== undefined) {
                tsUpdates.push(`asset_code=$${tsVals.length + 1}`);
                tsVals.push(asset_code || null);
            }
            if (work_order_no !== undefined) {
                tsUpdates.push(`wrk_order_no=$${tsVals.length + 1}`);
                tsVals.push(work_order_no || null);
            }
            tsVals.push(plate_no);
            await client.query(
                `UPDATE timesheet_vehicles SET ${tsUpdates.join(', ')} WHERE UPPER(plate_no)=UPPER($${tsVals.length})`,
                tsVals,
            );
        }

        await logAudit(req.user, 'SITE_LOG_UPDATE', `Updated site log for ${plate_no}`);
        await client.query('COMMIT');
        res.json({ success: true });
    } catch (error) {
        await client.query('ROLLBACK');
        res.json({ success: false, message: error.message });
    } finally {
        client.release();
    }
});

// ==========================================
// RECORD LOCKING (CONCURRENCY CONTROL & LIVE TRANSFER)
// ==========================================
const activeRecordLocks = new Map();
// Structure: { username, timestamp, requestedBy, requestTime }

// 🟢 ROBUST MULTI-USER CONCURRENCY CONTROL
router.post('/api/record-lock/request', verifyToken, (req, res) => {
    const { plate, month, year } = req.body;
    if (!plate || !month || !year) {
        return res.json({ success: false, message: 'Missing lock parameters' });
    }

    // Normalize key
    const cleanP = String(plate).replace(/\s+/g, '').toUpperCase();
    const lockKey = `${cleanP}_${month}_${year}`;
    const currentUsername = String(req.user.username).trim();
    const now = Date.now();

    const existingLock = activeRecordLocks.get(lockKey);

    if (existingLock) {
        const lockOwner = String(existingLock.username || '').trim();

        // 🟢 1. Swantham lock aanenkil (case-insensitive check) eppozhum access nalkuka
        if (lockOwner.toLowerCase() === currentUsername.toLowerCase()) {
            existingLock.timestamp = now;
            existingLock.username = currentUsername; // ensure exact casing
            return res.json({ success: true, owner: lockOwner });
        }

        // 🟢 2. Mattoraalude lock 10 min-il kooduthal inactive aanenkil release cheyyuka
        if (now - existingLock.timestamp > 10 * 60 * 1000) {
            activeRecordLocks.delete(lockKey);
        } else {
            return res.json({ success: false, lockedBy: lockOwner });
        }
    }

    // പുതിയ ലോക്ക് ഓണർഷിപ്പ് നൽകുന്നു
    activeRecordLocks.set(lockKey, {
        username: currentUsername,
        timestamp: now,
        requestedBy: null,
        requestTime: null,
    });
    res.json({ success: true, owner: currentUsername });
});

// 🟢 INSTANT RELEASE: ടാബ് മാറുമ്പോഴോ ക്ലോസ് ചെയ്യുമ്പോഴോ ഉടനടി റിലീസ് ചെയ്യുന്നു
router.post('/api/record-lock/release', verifyToken, (req, res) => {
    const { plate, month, year } = req.body;
    if (!plate || !month || !year) return res.json({ success: true });

    const cleanP = String(plate).replace(/\s+/g, '').toUpperCase();
    const lockKey = `${cleanP}_${month}_${year}`;
    const currentUsername = String(req.user.username).trim().toLowerCase();

    const existingLock = activeRecordLocks.get(lockKey);
    if (existingLock) {
        // ആ വ്യക്തി തന്നെയാണ് റിലീസ് ചെയ്യുന്നതെങ്കിൽ ഉടൻ മായ്ക്കുന്നു
        if (String(existingLock.username).trim().toLowerCase() === currentUsername) {
            activeRecordLocks.delete(lockKey);
        }
    }
    res.json({ success: true });
});

function pushLockTransferEvent(ownerUsername, payload) {
    const key = String(ownerUsername || '')
        .trim()
        .toLowerCase();
    if (!key) return;
    liveHub.publish('timesheet_lock', { ...payload, ownerUsername: key });
}

// 🟢 NEW: API for User B to request edit access
router.post('/api/record-lock/request-transfer', verifyToken, (req, res) => {
    const { plate, month, year } = req.body;
    if (!plate || !month || !year) return res.json({ success: false, message: 'Missing parameters' });

    const cleanP = String(plate).replace(/\s+/g, '').toUpperCase();
    const lockKey = `${cleanP}_${month}_${year}`;
    const lock = activeRecordLocks.get(lockKey);

    if (lock) {
        lock.requestedBy = req.user.username;
        lock.requestTime = Date.now();
        pushLockTransferEvent(lock.username, {
            type: 'transfer-request',
            plate: cleanP,
            month: String(month),
            year: String(year),
            requestedBy: req.user.username,
        });
        res.json({ success: true });
    } else {
        res.json({ success: false, message: 'Record is not currently locked.' });
    }
});

// 🟢 POLL CHECK: തത്സമയം നിലവിലെ സ്റ്റാറ്റസ് ഉറപ്പുവരുത്തുന്നു
router.get('/api/record-lock/poll', verifyToken, (req, res) => {
    const { plate, month, year } = req.query;
    const cleanP = String(plate || '')
        .replace(/\s+/g, '')
        .toUpperCase();
    const lockKey = `${cleanP}_${month}_${year}`;
    const lock = activeRecordLocks.get(lockKey);

    // 15 minutes timeout logic included
    if (!lock || Date.now() - lock.timestamp >= 15 * 60 * 1000) {
        activeRecordLocks.delete(lockKey);
        return res.json({ locked: false });
    }

    // 🟢 FIX: Current owner thanneyannu poll cheyyunnathanenkil timestamp refresh cheyyuka (Prevents accidental lock loss)
    if (req.user && req.user.username && lock.username.toLowerCase() === req.user.username.trim().toLowerCase()) {
        lock.timestamp = Date.now();
    }

    res.json({
        locked: true,
        owner: lock.username,
        requestedBy: lock.requestedBy,
        requestTime: lock.requestTime,
    });
});

// 🟢 RESOLVE TRANSFER: Resolve Transfer (Approve/Reject/Force)
router.post('/api/record-lock/resolve-transfer', verifyToken, (req, res) => {
    const { plate, month, year, action } = req.body;
    const cleanP = String(plate).replace(/\s+/g, '').toUpperCase();
    const lockKey = `${cleanP}_${month}_${year}`;
    const lock = activeRecordLocks.get(lockKey);
    const currentUser = String(req.user.username).trim().toLowerCase();

    if (!lock) return res.json({ success: false, message: 'No active lock' });

    const requester = lock.requestedBy;

    if (action === 'force' && requester && String(requester).trim().toLowerCase() === currentUser) {
        if (lock.requestTime && Date.now() - lock.requestTime >= 27000) {
            lock.username = req.user.username;
            lock.timestamp = Date.now();
            lock.requestedBy = null;
            lock.requestTime = null;
            return res.json({ success: true, newOwner: lock.username });
        }
    } else if (String(lock.username).trim().toLowerCase() === currentUser) {
        if (action === 'approve' && requester) {
            lock.username = requester;
            lock.timestamp = Date.now();
            lock.requestedBy = null;
            lock.requestTime = null;
            return res.json({ success: true, newOwner: lock.username });
        } else if (action === 'reject') {
            lock.requestedBy = 'REJECTED';
            lock.requestTime = null;
            return res.json({ success: true });
        }
    }

    res.json({ success: false });
});

// 🟢 NEW: Clear Rejection Status
router.post('/api/record-lock/clear-rejection', verifyToken, (req, res) => {
    const { plate, month, year } = req.body;
    const lockKey = `${plate}_${month}_${year}`;
    const lock = activeRecordLocks.get(lockKey);

    if (lock && lock.requestedBy === 'REJECTED') {
        lock.requestedBy = null;
    }
    res.json({ success: true });
});

// ==========================================
// GRID DATA ENTRY & BULK IMPORT
// ==========================================
router.get('/api/grid-data', verifyToken, async (req, res) => {
    try {
        const { month, year, plate } = req.query;
        let query = 'SELECT * FROM timesheet_daily_records WHERE month=$1 AND year=$2';
        let params = [month, year];
        let allRelatedPlates = [];
        let plateLogs = [];

        if (plate) {
            const cleanPlate = plate.trim().toUpperCase();
            allRelatedPlates.push(cleanPlate);

            // Fetch all plate change history where this plate is involved as old or new
            const pLogs = await pool.query(
                `SELECT * FROM vehicle_plate_log 
         WHERE UPPER(TRIM(old_plate_no)) = $1 OR UPPER(TRIM(new_plate_no)) = $1
         ORDER BY change_date ASC, id ASC`,
                [cleanPlate],
            );
            plateLogs = pLogs.rows;

            plateLogs.forEach((pl) => {
                const oP = (pl.old_plate_no || '').trim().toUpperCase();
                const nP = (pl.new_plate_no || '').trim().toUpperCase();
                if (oP && !allRelatedPlates.includes(oP)) allRelatedPlates.push(oP);
                if (nP && !allRelatedPlates.includes(nP)) allRelatedPlates.push(nP);
            });

            // Also check if master vehicle table references this
            const masterCheck = await pool.query(
                `SELECT plate_no FROM timesheet_vehicles WHERE UPPER(TRIM(plate_no)) = $1`,
                [cleanPlate],
            );
            if (masterCheck.rows.length > 0 && !allRelatedPlates.includes(cleanPlate)) {
                allRelatedPlates.push(cleanPlate);
            }

            query += ' AND UPPER(TRIM(plate_no)) = ANY($3::text[])';
            params.push(allRelatedPlates);
        }

        const result = await pool.query(query, params);
        let sortedData = result.rows.sort((a, b) => {
            return parseInt(a.record_date || 0) - parseInt(b.record_date || 0);
        });

        res.json({
            success: true,
            data: sortedData,
            plateLogs: plateLogs,
            relatedPlates: allRelatedPlates,
        });
    } catch (error) {
        res.json({ success: false, message: error.message });
    }
});

const VALID_MONTHS = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December',
];

// HH, HH.MM, HH:MM (0-24 മണിക്കൂർ, 0-59 മിനിറ്റ്)
const TIME_RE = /^(([01]?\d|2[0-3])([.:]([0-5]\d?)?)?|24([.:]0{0,2})?)$/;
const TIME_COLS = ['wrk_start', 'wrk_end', 'day_start', 'day_end', 'night_start', 'night_end'];
const SHIFT_CODES = ['B', 'N', 'S', 'BD', 'NW', 'NS', 'NR', 'H', 'ID', 'NP'];

function invalidTime(col, value) {
    const v = String(value ?? '').trim().toUpperCase();
    if (!TIME_COLS.includes(col) || v === '') return false;
    if (col.endsWith('_start') && SHIFT_CODES.includes(v)) return false;
    return !TIME_RE.test(v);
}

async function vehicleExists(plate) {
    const result = await pool.query(
        `SELECT 1 FROM (
             SELECT plate_no AS p FROM timesheet_vehicles
             UNION ALL SELECT old_plate_no FROM vehicle_plate_log
             UNION ALL SELECT new_plate_no FROM vehicle_plate_log
         ) v WHERE UPPER(REPLACE(p, ' ', '')) = $1 LIMIT 1`,
        [String(plate).replace(/\s+/g, '').toUpperCase()],
    );
    return result.rows.length > 0;
}

async function checkServerLocksAndValidate({ month, year, plate_no, record_date, username }) {
    const monthIdx = VALID_MONTHS.indexOf(String(month || '').trim());
    const yr = parseInt(year, 10);
    const day = parseInt(record_date, 10);
    const cleanPlate = String(plate_no || '').trim().toUpperCase();

    if (monthIdx === -1 || isNaN(yr) || yr < 2020 || yr > 2100 || !cleanPlate || isNaN(day) || day < 1 || day > 31) {
        return { ok: false, status: 400, message: 'Invalid month, year, plate, or date.' };
    }

    // 1. Server-side Record Lock check (മറ്റൊരാൾ lock ചെയ്തിട്ടുണ്ടെങ്കിൽ block)
    const lockKey = `${cleanPlate.replace(/\s+/g, '')}_${month}_${yr}`;
    const recLock = activeRecordLocks.get(lockKey);
    if (recLock && Date.now() - recLock.timestamp <= 10 * 60 * 1000) {
        const owner = String(recLock.username || '').trim();
        if (owner.toLowerCase() !== String(username || '').trim().toLowerCase()) {
            return { ok: false, status: 423, message: `Record is currently locked by ${owner}.` };
        }
    }

    // 2. Server-side Period Lock check (timesheet_lock_period)
    const lockRes = await pool.query('SELECT lock_month, lock_year FROM timesheet_lock_period WHERE id = 1');
    if (lockRes.rows.length > 0 && lockRes.rows[0].lock_month && lockRes.rows[0].lock_year) {
        const lockMIdx = VALID_MONTHS.indexOf(String(lockRes.rows[0].lock_month).trim());
        const lockY = parseInt(lockRes.rows[0].lock_year, 10);
        if (lockMIdx !== -1 && !isNaN(lockY)) {
            if (yr < lockY || (yr === lockY && monthIdx <= lockMIdx)) {
                return {
                    ok: false,
                    status: 423,
                    message: `Period ${month} ${yr} is locked. Unlock with OTP or Master Code first.`,
                };
            }
        }
    }

    if (!(await vehicleExists(cleanPlate))) {
        return { ok: false, status: 400, message: `Vehicle ${cleanPlate} not found.` };
    }

    return { ok: true, cleanPlate };
}

router.post('/api/upsert-grid-cell', verifyEditor, async (req, res) => {
    const client = await pool.connect();
    try {
        const { month, year, plate_no, record_date, col_name, col_value, calc_distance, calc_time, auto } = req.body;
        const allowedCols = ['wrk_start', 'wrk_end', 'hmr_start', 'hmr_end', 'fuel', 'bd', 'remark', 'nl_checked',
            'day_start', 'day_end', 'night_start', 'night_end',
            'day_hmr_start', 'day_hmr_end', 'night_hmr_start', 'night_hmr_end'];
        if (!allowedCols.includes(col_name)) return res.status(400).json({ success: false, message: 'Invalid column parameter' });

        const username = req.user.username;
        const guard = await checkServerLocksAndValidate({ month, year, plate_no, record_date, username });
        if (!guard.ok) {
            return res.status(guard.status).json({ success: false, message: guard.message });
        }

        // Numeric sanity check for fuel / HMR fields
        if (['fuel', 'hmr_start', 'hmr_end', 'day_hmr_start', 'day_hmr_end', 'night_hmr_start', 'night_hmr_end'].includes(col_name)) {
            const strVal = col_value === null || col_value === undefined ? '' : String(col_value).trim();
            if (strVal !== '' && (isNaN(Number(strVal)) || Number(strVal) < 0)) {
                return res.status(400).json({ success: false, message: `Invalid numeric value for ${col_name}.` });
            }
        }

        if (invalidTime(col_name, col_value)) {
            return res.status(400).json({ success: false, message: `Invalid time "${col_value}". Use 7, 7.30 or 07:30.` });
        }

        const cleanPlate = guard.cleanPlate;

        await client.query('BEGIN');

        // Lock existing row inside transaction to prevent concurrent edit_history races
        const oldRowRes = await client.query(
            `SELECT "${col_name}", modified_by, edit_history, updated_at
             FROM timesheet_daily_records
             WHERE month=$1 AND year=$2 AND UPPER(TRIM(plate_no))=$3 AND record_date=$4
             FOR UPDATE`,
            [month, year, cleanPlate, record_date],
        );
        const existingRow = oldRowRes.rows.length > 0 ? oldRowRes.rows[0] : null;
        const prevVal = existingRow ? (existingRow[col_name] ?? '') : '';
        const newVal = col_value === null || col_value === undefined ? '' : String(col_value);

        const historyItems = [];
        if (
            existingRow &&
            existingRow.modified_by &&
            (!Array.isArray(existingRow.edit_history) || existingRow.edit_history.length === 0)
        ) {
            historyItems.push({
                u: existingRow.modified_by,
                t: existingRow.updated_at ? new Date(existingRow.updated_at).toISOString() : new Date().toISOString(),
                c: 'Initial Entry',
                o: '',
                v: 'Previous Record',
            });
        }

        historyItems.push({
            u: username,
            t: new Date().toISOString(),
            c: col_name,
            o: String(prevVal),
            v: newVal,
        });

        const newAuditEntry = JSON.stringify(auto ? [] : historyItems);

        const query = `
            INSERT INTO timesheet_daily_records (month, year, plate_no, record_date, "${col_name}", calc_distance, calc_time, modified_by, edit_history) 
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb) 
            ON CONFLICT (month, year, plate_no, record_date) 
            DO UPDATE SET 
                "${col_name}" = EXCLUDED."${col_name}", 
                calc_distance = EXCLUDED.calc_distance, 
                calc_time = EXCLUDED.calc_time, 
                modified_by = COALESCE(EXCLUDED.modified_by, timesheet_daily_records.modified_by),
                edit_history = CASE 
                    WHEN timesheet_daily_records.edit_history IS NULL OR jsonb_typeof(timesheet_daily_records.edit_history) != 'array' 
                        THEN $9::jsonb
                    ELSE timesheet_daily_records.edit_history || $9::jsonb
                END,
                updated_at = CURRENT_TIMESTAMP
            RETURNING modified_by, edit_history
        `;
        const upsertRes = await client.query(query, [
            month,
            year,
            cleanPlate,
            record_date,
            col_value,
            calc_distance,
            calc_time,
            auto ? null : username,
            newAuditEntry,
        ]);

        await client.query('COMMIT');
        const row = upsertRes.rows[0];
        res.json({
            success: true,
            modified_by: row?.modified_by || username,
            edit_history: row?.edit_history || [],
        });
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        res.status(500).json({ success: false, message: error.message });
    } finally {
        client.release();
    }
});

// 🟢 Bulk Import Optimization (Batched Transactions for Performance)
router.post('/api/bulk-import', verifyEditor, async (req, res) => {
    const client = await pool.connect();
    try {
        const { records } = req.body;
        if (!records || !Array.isArray(records)) {
            return res.json({
                success: false,
                message: 'Invalid data format received.',
            });
        }

        const username = req.user.username; // Extracting user from token via verifyEditor

        // ഒരു row എങ്കിലും തെറ്റാണെങ്കിൽ ഒന്നും import ചെയ്യില്ല
        for (const row of records) {
            const guard = await checkServerLocksAndValidate({ ...row, username });
            const badCol = TIME_COLS.find((col) => invalidTime(col, row[col]));
            if (!guard.ok || badCol) {
                const reason = !guard.ok ? guard.message : `Invalid time "${row[badCol]}".`;
                return res.json({
                    success: false,
                    message: `${row.plate_no}, date ${row.record_date}: ${reason}`,
                });
            }
            row.plate_no = guard.cleanPlate;
        }

        await client.query('BEGIN');

        // Batch Processing Logic to speed up large imports (reduces overhead)
        for (let i = 0; i < records.length; i += 1000) {
            const batch = records.slice(i, i + 1000);
            for (let row of batch) {
                await client.query(
                    `
                    INSERT INTO timesheet_daily_records 
                    (month, year, plate_no, record_date, wrk_start, wrk_end, hmr_start, hmr_end, fuel, bd, remark, nl_checked, calc_distance, calc_time, modified_by) 
                    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) 
                    ON CONFLICT (month, year, plate_no, record_date) 
                    DO UPDATE SET 
                        wrk_start = EXCLUDED.wrk_start, 
                        wrk_end = EXCLUDED.wrk_end, 
                        hmr_start = EXCLUDED.hmr_start, 
                        hmr_end = EXCLUDED.hmr_end, 
                        fuel = EXCLUDED.fuel, 
                        bd = EXCLUDED.bd, 
                        remark = EXCLUDED.remark, 
                        nl_checked = EXCLUDED.nl_checked, 
                        calc_distance = EXCLUDED.calc_distance, 
                        calc_time = EXCLUDED.calc_time, 
                        modified_by = EXCLUDED.modified_by,
                        updated_at = CURRENT_TIMESTAMP
                `,
                    [
                        row.month,
                        row.year,
                        row.plate_no,
                        row.record_date,
                        row.wrk_start,
                        row.wrk_end,
                        row.hmr_start,
                        row.hmr_end,
                        row.fuel,
                        row.bd,
                        row.remark,
                        row.nl_checked,
                        row.calc_distance,
                        row.calc_time,
                        username,
                    ],
                );
            }
        }

        await logAudit(req.user, 'BULK_IMPORT_GRID', `Imported ${records.length} timesheet records`);
        await client.query('COMMIT');
        res.json({
            success: true,
            message: `Successfully imported ${records.length} records.`,
        });
    } catch (error) {
        await client.query('ROLLBACK');
        res.json({ success: false, message: error.message });
    } finally {
        client.release();
    }
});

// ==========================================
// MASTER DATABASE MANAGEMENT
// ==========================================
router.get('/api/db/columns', verifyToken, async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT column_name FROM information_schema.columns WHERE table_name = 'timesheet_vehicles' AND column_name != 'plate_no' ORDER BY ordinal_position`,
        );
        res.json({ success: true, columns: result.rows.map((r) => r.column_name) });
    } catch (error) {
        res.json({ success: false, message: error.message });
    }
});

router.get('/api/db/data', verifyToken, async (req, res) => {
    try {
        // Auto-heal logic moved to Initialization block to improve DB read speed.
        const result = await pool.query('SELECT * FROM timesheet_vehicles ORDER BY plate_no ASC');
        res.json({ success: true, data: result.rows });
    } catch (error) {
        res.json({ success: false, message: error.message });
    }
});

router.post('/api/db/update-cell', verifyEditor, async (req, res) => {
    try {
        const { plate_no, col_name, value } = req.body;
        const cleanCol = col_name.replace(/[^a-zA-Z0-9_]/g, '');

        // 1. Update the Main Master Table
        await pool.query(`UPDATE timesheet_vehicles SET "${cleanCol}" = $1 WHERE plate_no = $2`, [value, plate_no]);

        // 2. Auto-Sync to Active Driver Log (if applicable)
        if (['driver_name', 'driver_mobile'].includes(cleanCol)) {
            await pool.query(
                `UPDATE vehicle_driver_log SET ${cleanCol} = $1 WHERE UPPER(plate_no) = UPPER($2) AND status = 'Running'`,
                [value, plate_no],
            );
        }

        // 3. Auto-Sync to Active Site Log & Cascading Period Sync to Billing, Invoices and VAT Records (Including vehicle_type & project_name)
        if (
            [
                'site_name',
                'rate',
                'field_co',
                'site_co',
                'asset_code',
                'work_order_no',
                'old_vehicle_no',
                'new_vehicle_no',
                'vehicle_type',
                'project_name',
            ].includes(cleanCol)
        ) {
            await pool.query(
                `UPDATE vehicle_site_log SET ${cleanCol} = $1 WHERE UPPER(plate_no) = UPPER($2) AND status = 'Running'`,
                [value, plate_no],
            );
            // Also sync to latest site log if no running log exists
            await pool.query(
                `UPDATE vehicle_site_log SET ${cleanCol} = $1 
         WHERE id = (SELECT id FROM vehicle_site_log WHERE UPPER(plate_no) = UPPER($2) ORDER BY COALESCE(work_start_date, '1970-01-01') DESC, id DESC LIMIT 1)`,
                [value, plate_no],
            );
            // Find the old site name before updating
            let oldSiteName = null;
            let siteStartDate = null;
            let siteEndDate = null;

            if (cleanCol === 'site_name') {
                const curSiteLogRes = await pool.query(
                    `SELECT site_name, work_start_date, work_end_date 
           FROM vehicle_site_log 
           WHERE UPPER(TRIM(plate_no)) = UPPER(TRIM($1)) AND status = 'Running' 
           ORDER BY id DESC LIMIT 1`,
                    [plate_no],
                );
                if (curSiteLogRes.rows.length > 0) {
                    oldSiteName = curSiteLogRes.rows[0].site_name ? curSiteLogRes.rows[0].site_name.trim() : null;
                    siteStartDate = curSiteLogRes.rows[0].work_start_date
                        ? new Date(curSiteLogRes.rows[0].work_start_date)
                        : new Date(2000, 0, 1);
                    siteEndDate = curSiteLogRes.rows[0].work_end_date
                        ? new Date(curSiteLogRes.rows[0].work_end_date)
                        : new Date(2099, 11, 31);
                }
            }

            await pool.query(
                `UPDATE vehicle_site_log SET ${cleanCol} = $1 WHERE UPPER(plate_no) = UPPER($2) AND status = 'Running'`,
                [value, plate_no],
            );

            // 🟢 Cascade update site_name across billing_records, invoice_records, vat_billing_records, and rate logs
            if (cleanCol === 'site_name' && value && value.trim()) {
                const cleanPlate = plate_no.trim().toUpperCase();
                const newSite = value.trim();

                if (oldSiteName && oldSiteName.toLowerCase() !== newSite.toLowerCase()) {
                    const sDate = siteStartDate || new Date(2000, 0, 1);
                    const eDate = siteEndDate || new Date(2099, 11, 31);

                    // 1. Update billing_records for this vehicle and period
                    await pool.query(
                        `UPDATE billing_records 
             SET site_name = $1 
             WHERE UPPER(TRIM(plate_no)) = $2 
               AND LOWER(TRIM(site_name)) = LOWER(TRIM($3))
               AND TO_DATE(billing_month, 'Month YYYY') >= DATE_TRUNC('month', $4::date)
               AND TO_DATE(billing_month, 'Month YYYY') <= DATE_TRUNC('month', $5::date)`,
                        [newSite, cleanPlate, oldSiteName, sDate, eDate],
                    );

                    // 2. Update invoice_records for this vehicle strictly within site period
                    await pool.query(
                        `UPDATE invoice_records 
             SET site_name = $1 
             WHERE UPPER(TRIM(plate_no)) = $2 
               AND LOWER(TRIM(site_name)) = LOWER(TRIM($3))
               AND TO_DATE(month, 'Month YYYY') >= DATE_TRUNC('month', $4::date)
               AND TO_DATE(month, 'Month YYYY') <= DATE_TRUNC('month', $5::date)`,
                        [newSite, cleanPlate, oldSiteName, sDate, eDate],
                    );

                    // 3. Update vehicle_rate_log for this vehicle
                    await pool.query(
                        `UPDATE vehicle_rate_log 
             SET site_name = $1 
             WHERE UPPER(TRIM(plate_no)) = $2 AND LOWER(TRIM(site_name)) = LOWER(TRIM($3))`,
                        [newSite, cleanPlate, oldSiteName],
                    );

                    // 4. Update vat_billing_records ONLY for this vehicle's owner, active period, and without duplicate constraint conflict
                    await pool.query(
                        `UPDATE vat_billing_records vbr
             SET site_name = $1, updated_at = CURRENT_TIMESTAMP
             WHERE LOWER(TRIM(vbr.site_name)) = LOWER(TRIM($2))
               AND vbr.company != 'NON_VAT'
               AND (vbr.year * 12 + vbr.month_index) >= (EXTRACT(YEAR FROM $4::date)::int * 12 + EXTRACT(MONTH FROM $4::date)::int - 1)
               AND (vbr.year * 12 + vbr.month_index) <= (EXTRACT(YEAR FROM $5::date)::int * 12 + EXTRACT(MONTH FROM $5::date)::int - 1)
               AND (
                 EXISTS (
                   SELECT 1 FROM timesheet_vehicles tv
                   WHERE UPPER(TRIM(tv.plate_no)) = $3
                     AND LOWER(TRIM(tv.owner_name)) = LOWER(TRIM(vbr.supplier))
                 )
                 OR EXISTS (
                   SELECT 1 FROM vehicle_owner_log vol
                   WHERE UPPER(TRIM(vol.plate_no)) = $3
                     AND LOWER(TRIM(vol.owner_name)) = LOWER(TRIM(vbr.supplier))
                 )
               )
               AND NOT EXISTS (
                 SELECT 1 FROM vat_billing_records ex
                 WHERE ex.year = vbr.year
                   AND ex.company = vbr.company
                   AND LOWER(TRIM(ex.supplier)) = LOWER(TRIM(vbr.supplier))
                   AND LOWER(TRIM(ex.site_name)) = LOWER(TRIM($1))
                   AND COALESCE(ex.ledger_folio, '') = COALESCE(vbr.ledger_folio, '')
                   AND ex.month_index = vbr.month_index
               )`,
                        [newSite, oldSiteName, cleanPlate, sDate, eDate],
                    );
                }
            }
        }

        // 4. Auto-Sync to Active Owner Log & Billing Records (Including ledger_folio & company_arabic_name)
        if (
            [
                'owner_name',
                'owner_mobile',
                'vat',
                'vat_no',
                'ledger_folio',
                'company_display_name',
                'company_display_name_',
                'company_arabic_name',
            ].includes(cleanCol)
        ) {
            let targetCol = cleanCol === 'company_display_name_' ? 'company_display_name' : cleanCol;

            // Find the old active owner log values before updating
            let oldOwnerName = null;
            let oldLedgerFolio = null;

            const checkActive = await pool.query(
                `SELECT id, owner_name, ledger_folio FROM vehicle_owner_log WHERE UPPER(TRIM(plate_no)) = UPPER(TRIM($1)) AND status = 'Running' ORDER BY id DESC LIMIT 1`,
                [plate_no],
            );

            if (checkActive.rows.length > 0) {
                oldOwnerName = checkActive.rows[0].owner_name ? checkActive.rows[0].owner_name.trim() : null;
                oldLedgerFolio = checkActive.rows[0].ledger_folio ? checkActive.rows[0].ledger_folio.trim() : null;

                await pool.query(`UPDATE vehicle_owner_log SET "${targetCol}" = $1 WHERE id = $2`, [
                    value,
                    checkActive.rows[0].id,
                ]);
            } else {
                await pool.query(
                    `INSERT INTO vehicle_owner_log (plate_no, "${targetCol}", status) VALUES ($1, $2, 'Running')`,
                    [plate_no.trim().toUpperCase(), value],
                );
            }

            // 🟢 Cascade ledger_folio change to vat_billing_records
            if (cleanCol === 'ledger_folio' && value && value.trim()) {
                const newLf = value.trim();
                // If owner name exists, update by owner name; otherwise update by old LF
                if (oldOwnerName) {
                    await pool.query(
                        `UPDATE vat_billing_records 
             SET ledger_folio = $1, updated_at = CURRENT_TIMESTAMP 
             WHERE LOWER(TRIM(supplier)) = LOWER(TRIM($2))`,
                        [newLf, oldOwnerName],
                    );
                } else if (oldLedgerFolio && oldLedgerFolio !== newLf) {
                    await pool.query(
                        `UPDATE vat_billing_records 
             SET ledger_folio = $1, updated_at = CURRENT_TIMESTAMP 
             WHERE ledger_folio = $2`,
                        [newLf, oldLedgerFolio],
                    );
                }
            }

            // 🟢 Period-Aware Sync for Owner Name across Billing and VAT records
            if (cleanCol === 'owner_name' && value && value.trim()) {
                const cleanPlate = plate_no.trim().toUpperCase();
                const newOwner = value.trim();

                // 1. Find the active running owner log period
                const activeLogRes = await pool.query(
                    `SELECT owner_name, work_start_date, work_end_date 
           FROM vehicle_owner_log 
           WHERE UPPER(TRIM(plate_no)) = UPPER(TRIM($1)) AND status = 'Running' 
           ORDER BY id DESC LIMIT 1`,
                    [cleanPlate],
                );

                if (activeLogRes.rows.length > 0) {
                    const activeLog = activeLogRes.rows[0];
                    const oldOwnerName = activeLog.owner_name ? activeLog.owner_name.trim() : null;
                    const startDate = activeLog.work_start_date
                        ? new Date(activeLog.work_start_date)
                        : new Date(2000, 0, 1);
                    const endDate = activeLog.work_end_date
                        ? new Date(activeLog.work_end_date)
                        : new Date(2099, 11, 31);

                    // Update billing_records belonging strictly to this date period
                    await pool.query(
                        `UPDATE billing_records 
             SET owner = $1 
             WHERE UPPER(TRIM(plate_no)) = $2 
               AND TO_DATE(billing_month, 'Month YYYY') >= DATE_TRUNC('month', $3::date)
               AND TO_DATE(billing_month, 'Month YYYY') <= DATE_TRUNC('month', $4::date)`,
                        [newOwner, cleanPlate, startDate, endDate],
                    );

                    // Sync vat_billing_records for matching periods and supplier names
                    if (oldOwnerName && oldOwnerName.toLowerCase() !== newOwner.toLowerCase()) {
                        await pool.query(
                            `UPDATE vat_billing_records 
               SET supplier = $1, updated_at = CURRENT_TIMESTAMP 
               WHERE LOWER(TRIM(supplier)) = LOWER(TRIM($2))`,
                            [newOwner, oldOwnerName],
                        );

                        await pool.query(
                            `UPDATE supplier_notes 
               SET supplier_name = $1 
               WHERE LOWER(TRIM(supplier_name)) = LOWER(TRIM($2))`,
                            [newOwner, oldOwnerName],
                        );
                    }
                } else {
                    // Fallback: update running vehicle billing if no specific log found
                    await pool.query(`UPDATE billing_records SET owner = $1 WHERE UPPER(TRIM(plate_no)) = $2`, [
                        newOwner,
                        cleanPlate,
                    ]);
                }
            }
        }

        bumpDbSyncVersion();
        res.json({ success: true });
    } catch (error) {
        res.json({ success: false, message: error.message });
    }
});

router.post('/api/db/delete-row', verifyEditor, async (req, res) => {
    try {
        const { plate_no } = req.body;
        await pool.query(`DELETE FROM timesheet_vehicles WHERE plate_no = $1`, [plate_no]);
        await logAudit(req.user, 'VEHICLE_DELETE', `Deleted vehicle ${plate_no}`);
        bumpDbSyncVersion();
        res.json({ success: true });
    } catch (error) {
        res.json({ success: false, message: error.message });
    }
});

router.post('/api/db/add-row', verifyEditor, async (req, res) => {
    try {
        let { plate_no } = req.body;
        plate_no = plate_no.trim().toUpperCase();
        await pool.query(`INSERT INTO timesheet_vehicles (plate_no) VALUES ($1) ON CONFLICT DO NOTHING`, [plate_no]);
        await logAudit(req.user, 'VEHICLE_ADD', `Added new vehicle ${plate_no}`);
        bumpDbSyncVersion();
        res.json({ success: true });
    } catch (error) {
        res.json({ success: false, message: error.message });
    }
});

const PROTECTED_TS_COLS = new Set([
    'id',
    'sn',
    'plate_no',
    'owner_name',
    'site_name',
    'driver_name',
    'mobile',
    'company',
    'status',
    'vat',
    'ledger_folio',
    'created_at',
    'updated_at',
    'deleted_at',
]);

function validateTsColumnName(raw, allowUpper = false) {
    const cleaned = String(raw || '').trim();
    const normalized = allowUpper
        ? cleaned.replace(/[^a-zA-Z0-9_]/g, '')
        : cleaned.toLowerCase().replace(/[^a-z0-9_]/g, '_');
    if (!/^[a-zA-Z_][a-zA-Z0-9_]{0,50}$/.test(normalized)) {
        throw new Error('Invalid column name.');
    }
    return normalized;
}

router.post('/api/db/add-column', verifySuperAdmin, async (req, res) => {
    try {
        const cleanCol = validateTsColumnName(req.body?.col_name, false);
        if (PROTECTED_TS_COLS.has(cleanCol.toLowerCase())) {
            return res.status(400).json({ success: false, message: 'Reserved column name.' });
        }
        await pool.query(`ALTER TABLE timesheet_vehicles ADD COLUMN "${cleanCol}" VARCHAR(255)`);
        await logAudit(req.user, 'COLUMN_ADD', `Added column ${cleanCol} to timesheet_vehicles`);
        res.json({ success: true });
    } catch (error) {
        res.json({ success: false, message: error.message });
    }
});

router.post('/api/db/rename-column', verifySuperAdmin, async (req, res) => {
    try {
        const cleanOld = validateTsColumnName(req.body?.old_name, true);
        const cleanNew = validateTsColumnName(req.body?.new_name, false);
        if (PROTECTED_TS_COLS.has(cleanOld.toLowerCase()) || PROTECTED_TS_COLS.has(cleanNew.toLowerCase())) {
            return res.status(400).json({ success: false, message: 'Cannot rename core system columns.' });
        }
        await pool.query(`ALTER TABLE timesheet_vehicles RENAME COLUMN "${cleanOld}" TO "${cleanNew}"`);
        await logAudit(req.user, 'COLUMN_RENAME', `Renamed column ${cleanOld} to ${cleanNew}`);
        res.json({ success: true });
    } catch (error) {
        res.json({ success: false, message: error.message });
    }
});

router.post('/api/db/delete-column', verifySuperAdmin, async (req, res) => {
    try {
        const cleanCol = validateTsColumnName(req.body?.col_name, true);
        if (PROTECTED_TS_COLS.has(cleanCol.toLowerCase())) {
            return res.status(400).json({ success: false, message: 'Cannot delete core system columns.' });
        }
        await pool.query(`ALTER TABLE timesheet_vehicles DROP COLUMN "${cleanCol}"`);
        await logAudit(req.user, 'COLUMN_DELETE', `Deleted column ${cleanCol}`);
        res.json({ success: true });
    } catch (error) {
        res.json({ success: false, message: error.message });
    }
});

// 🟢 BULK IMPORT FIX: Optimized with Batch Processing & Safety Checks
router.post('/api/db/bulk-import', verifyEditor, async (req, res) => {
    const client = await pool.connect();
    try {
        const { records, driverLogs, siteLogs, missingAction } = req.body;
        const resolvedAction = ['ask', 'keep', 'delete'].includes(missingAction) ? missingAction : 'keep';

        if (!records || !Array.isArray(records) || records.length === 0) {
            return res.json({
                success: false,
                message: 'Invalid or empty data format received.',
            });
        }

        await client.query('BEGIN');
        const colRes = await client.query(
            `SELECT column_name FROM information_schema.columns WHERE table_name = 'timesheet_vehicles'`,
        );
        const validCols = colRes.rows.map((r) => r.column_name);

        let excelPlates = [];
        for (let row of records) {
            let pNo =
                row['PLATE NO (Key)'] || row['Plate No (Key)'] || row['plate_no'] || row['Plate No'] || row['PLATE NO'];
            if (pNo) excelPlates.push(String(pNo).trim().toUpperCase());
        }

        if (excelPlates.length === 0) {
            throw new Error('Could not find Plate No column. Import aborted to prevent data loss.');
        }

        // Find DB records missing from the uploaded Excel
        const missingRes = await client.query(
            `SELECT plate_no FROM timesheet_vehicles WHERE NOT (UPPER(plate_no) = ANY($1)) ORDER BY plate_no ASC`,
            [excelPlates],
        );
        const missingPlates = missingRes.rows.map((r) => r.plate_no);

        if (resolvedAction === 'ask' && missingPlates.length > 0) {
            await client.query('ROLLBACK');
            return res.json({
                success: false,
                requiresConfirmation: true,
                missingCount: missingPlates.length,
                missingPlates,
            });
        }

        // Only delete missing plates when user explicitly chooses 'delete'
        if (resolvedAction === 'delete' && missingPlates.length > 0) {
            await client.query(`DELETE FROM vehicle_driver_log WHERE NOT (UPPER(plate_no) = ANY($1))`, [excelPlates]);
            await client.query(`DELETE FROM vehicle_site_log WHERE NOT (UPPER(plate_no) = ANY($1))`, [excelPlates]);
            await client.query(`DELETE FROM timesheet_vehicles WHERE NOT (UPPER(plate_no) = ANY($1))`, [excelPlates]);
        }

        // Batch inserting master DB records
        for (let row of records) {
            let pNo =
                row['PLATE NO (Key)'] || row['Plate No (Key)'] || row['plate_no'] || row['Plate No'] || row['PLATE NO'];
            if (!pNo) continue;

            if (row.wrk_start && row.wrk_end && isNaN(parseFloat(row.bd))) {
                row.bd = null;
            }

            pNo = String(pNo).trim().toUpperCase();
            let keys = ['plate_no'];
            let vals = [pNo];
            let updates = [];

            for (let key of Object.keys(row)) {
                let cleanKey = key.toLowerCase().replace(/[^a-z0-9_]/g, '_');

                if (key.toUpperCase() === 'VAT (YES/NO)' || key.toUpperCase() === 'VAT') cleanKey = 'vat';
                if (key.toUpperCase() === 'VEHICLE TYPE') cleanKey = 'vehicle_type';
                if (key.toUpperCase() === 'RATE') cleanKey = 'rate';
                if (key.toUpperCase() === 'FIELD CO') cleanKey = 'field_co';
                if (key.toUpperCase() === 'SITE CO') cleanKey = 'site_co';

                if (cleanKey !== 'plate_no' && validCols.includes(cleanKey)) {
                    keys.push(`"${cleanKey}"`);
                    vals.push(row[key]);
                    updates.push(`"${cleanKey}" = EXCLUDED."${cleanKey}"`);
                }
            }
            let placeholders = keys.map((_, idx) => `$${idx + 1}`).join(', ');
            let updateQuery =
                updates.length > 0
                    ? `ON CONFLICT (plate_no) DO UPDATE SET ${updates.join(', ')}`
                    : `ON CONFLICT (plate_no) DO NOTHING`;
            await client.query(
                `INSERT INTO timesheet_vehicles (${keys.join(', ')}) VALUES (${placeholders}) ${updateQuery}`,
                vals,
            );
        }

        if (Array.isArray(driverLogs) && driverLogs.length > 0) {
            if (excelPlates.length > 0) {
                await client.query(`DELETE FROM vehicle_driver_log WHERE UPPER(plate_no) = ANY($1)`, [excelPlates]);
            }
            for (let row of driverLogs) {
                let pNo = row['Plate No'] || row['plate_no'];
                if (!pNo) continue;
                let dName = row['Driver Name'] || row['driver_name'];
                let dMob = row['Mobile No'] || row['mobile'] || row['driver_mobile'];
                let st = row['Start Date'] || row['start_date'];
                let ed = row['End Date'] || row['end_date'];
                let status = row['Status'] || row['status'] || 'Running';

                st = st && st !== '-' && String(st).trim() !== '' ? st : null;
                ed = ed && ed !== '-' && String(ed).trim() !== '' ? ed : null;

                await client.query(
                    `INSERT INTO vehicle_driver_log (plate_no, driver_name, driver_mobile, work_start_date, work_end_date, status) VALUES ($1, $2, $3, $4, $5, $6)`,
                    [String(pNo).trim().toUpperCase(), dName, dMob, st, ed, status],
                );
            }
        }

        if (Array.isArray(siteLogs) && siteLogs.length > 0) {
            if (excelPlates.length > 0) {
                await client.query(`DELETE FROM vehicle_site_log WHERE UPPER(plate_no) = ANY($1)`, [excelPlates]);
            }
            for (let row of siteLogs) {
                let pNo = row['Plate No'] || row['plate_no'];
                if (!pNo) continue;
                let sName = row['Site Name'] || row['site_name'];
                let st = row['Start Date'] || row['start_date'];
                let ed = row['End Date'] || row['end_date'];
                let status = row['Status'] || row['status'] || 'Running';
                let oldV = row['Old Vehicle No'] || row['old_vehicle_no'];
                let newV = row['New Vehicle No'] || row['new_vehicle_no'];
                let assetCode = row['Asset Code'] || row['asset_code'];
                let workOrder = row['WO No'] || row['Work Order No'] || row['work_order_no'];
                let rate = row['Rate'] || row['rate'];
                let fCo = row['Field CO'] || row['field_co'];
                let sCo = row['Site CO'] || row['site_co'];
                let pName = row['Project Name'] || row['project_name'] || null;

                st = st && st !== '-' && String(st).trim() !== '' ? st : null;
                ed = ed && ed !== '-' && String(ed).trim() !== '' ? ed : null;

                await client.query(
                    `INSERT INTO vehicle_site_log (plate_no, site_name, work_start_date, work_end_date, status, old_vehicle_no, new_vehicle_no, asset_code, work_order_no, rate, field_co, site_co, project_name) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
                    [
                        String(pNo).trim().toUpperCase(),
                        sName,
                        st,
                        ed,
                        status,
                        oldV || null,
                        newV || null,
                        assetCode || null,
                        workOrder || null,
                        rate || null,
                        fCo || null,
                        sCo || null,
                        pName || null,
                    ],
                );
            }
        }

        await client.query(`
        UPDATE vehicle_site_log vsl
        SET rate = tv.rate
        FROM timesheet_vehicles tv
        WHERE UPPER(vsl.plate_no) = UPPER(tv.plate_no)
        AND vsl.status = 'Running'
        AND tv.rate IS NOT NULL
        AND tv.rate != ''
    `);

        await logAudit(req.user, 'BULK_IMPORT_MASTER', `Master Database bulk imported`);
        await client.query('COMMIT');
        res.json({ success: true });
    } catch (error) {
        await client.query('ROLLBACK');
        res.json({ success: false, message: error.message });
    } finally {
        client.release();
    }
});

// ==========================================
// PUBLIC REPORT VIEW
// ==========================================

// ==========================================
// PUBLIC VEHICLE DATA FOR SUGGESTIONS (WITH PLATE LOGS)
// ==========================================
router.get('/api/public/vehicles', async (req, res) => {
    try {
        const result = await pool.query(
            'SELECT plate_no, owner_name, asset_code, site_name FROM timesheet_vehicles ORDER BY plate_no ASC',
        );
        const plateLogsRes = await pool.query(
            "SELECT old_plate_no, new_plate_no, TO_CHAR(change_date, 'YYYY-MM-DD') as change_date FROM vehicle_plate_log ORDER BY change_date ASC",
        );
        res.json({
            success: true,
            data: result.rows,
            plateLogs: plateLogsRes.rows,
        });
    } catch (error) {
        res.json({ success: false, message: error.message });
    }
});

router.post('/api/public/view-report', async (req, res) => {
    try {
        const { month, year, filterType, filterValue } = req.body;

        const monthNames = [
            'January',
            'February',
            'March',
            'April',
            'May',
            'June',
            'July',
            'August',
            'September',
            'October',
            'November',
            'December',
        ];
        const mIdx = monthNames.indexOf(month);
        if (mIdx === -1) throw new Error('Invalid Month Selection');

        const padMonth = String(mIdx + 1).padStart(2, '0');
        const lastDay = new Date(year, mIdx + 1, 0).getDate();
        const targetStartStr = `${year}-${padMonth}-01`;
        const targetEndStr = `${year}-${padMonth}-${lastDay}`;

        let vQuery = `
            SELECT tv.* FROM timesheet_vehicles tv
            WHERE EXISTS (
                SELECT 1 FROM vehicle_site_log vsl
                WHERE vsl.plate_no = tv.plate_no
                AND (vsl.work_start_date IS NULL OR vsl.work_start_date <= $1)
                AND (vsl.work_end_date IS NULL OR vsl.work_end_date >= $2)
        `;

        let vParams = [targetEndStr, targetStartStr];
        let paramCount = 2;

        if (filterValue) {
            if (filterType === 'Plate No') {
                paramCount++;
                vQuery += ` AND (
          tv.plate_no ILIKE $${paramCount}
          OR EXISTS (
            SELECT 1 FROM vehicle_plate_log vpl 
            WHERE (UPPER(vpl.old_plate_no) = UPPER(tv.plate_no) OR UPPER(vpl.new_plate_no) = UPPER(tv.plate_no))
              AND (vpl.old_plate_no ILIKE $${paramCount} OR vpl.new_plate_no ILIKE $${paramCount})
          )
        )`;
                vParams.push(`%${filterValue}%`);
            } else if (filterType === 'Owner Name') {
                paramCount++;
                vQuery += ` AND tv.owner_name ILIKE $${paramCount}`;
                vParams.push(`%${filterValue}%`);
            } else if (filterType === 'Asset Code') {
                const colCheck = await pool.query(
                    "SELECT column_name FROM information_schema.columns WHERE table_name='timesheet_vehicles' AND column_name='asset_code'",
                );
                if (colCheck.rows.length > 0) {
                    paramCount++;
                    vQuery += ` AND tv.asset_code ILIKE $${paramCount}`;
                    vParams.push(`%${filterValue}%`);
                }
            } else if (filterType === 'Site Name') {
                const sites = filterValue
                    .split(',')
                    .map((s) => s.trim())
                    .filter(Boolean);
                paramCount++;
                vQuery += ` AND vsl.site_name = ANY($${paramCount})`;
                vParams.push(sites);
            } else if (filterType === 'Bulk Mode') {
                const items = filterValue
                    .split(/[\n,]+/)
                    .map((p) => p.trim().toUpperCase())
                    .filter((p) => p);
                paramCount++;
                vQuery += ` AND (
          UPPER(TRIM(tv.plate_no)) = ANY($${paramCount})
          OR UPPER(TRIM(COALESCE(tv.asset_code, ''))) = ANY($${paramCount})
          OR EXISTS (
            SELECT 1 FROM vehicle_plate_log vpl
            WHERE (UPPER(TRIM(vpl.old_plate_no)) = UPPER(TRIM(tv.plate_no)) OR UPPER(TRIM(vpl.new_plate_no)) = UPPER(TRIM(tv.plate_no)))
              AND (UPPER(TRIM(vpl.old_plate_no)) = ANY($${paramCount}) OR UPPER(TRIM(vpl.new_plate_no)) = ANY($${paramCount}))
          )
        )`;
                vParams.push(items);
            }
        }

        vQuery += ` ) ORDER BY tv.plate_no ASC`;

        const vehiclesResult = await pool.query(vQuery, vParams);
        let vehicles = vehiclesResult.rows;

        if (vehicles.length === 0) {
            return res.json({
                success: true,
                vehicles: [],
                records: [],
                logs: { drivers: [], sites: [] },
            });
        }

        const plates = vehicles.map((v) => v.plate_no);

        const recordsResult = await pool.query(
            'SELECT * FROM timesheet_daily_records WHERE month=$1 AND year=$2 AND plate_no = ANY($3)',
            [month, year, plates],
        );
        const driverLogs = await pool.query('SELECT * FROM vehicle_driver_log WHERE plate_no = ANY($1)', [plates]);
        const siteLogs = await pool.query('SELECT * FROM vehicle_site_log WHERE plate_no = ANY($1)', [plates]);
        const ownerLogs = await pool.query('SELECT * FROM vehicle_owner_log WHERE plate_no = ANY($1)', [plates]);
        const rateLogs = await pool.query('SELECT * FROM vehicle_rate_log WHERE plate_no = ANY($1)', [plates]);
        const plateLogs = await pool.query(
            "SELECT old_plate_no, new_plate_no, TO_CHAR(change_date, 'YYYY-MM-DD') as change_date FROM vehicle_plate_log ORDER BY change_date ASC",
        );

        res.json({
            success: true,
            vehicles: vehicles,
            records: recordsResult.rows,
            logs: {
                drivers: driverLogs.rows,
                sites: siteLogs.rows,
                owners: ownerLogs.rows,
                rates: rateLogs.rows,
                plates: plateLogs.rows,
            },
        });
    } catch (error) {
        res.json({ success: false, message: error.message });
    }
});

// Add this route anywhere before module.exports = router;

router.post('/api/db/update-plate-no', verifyEditor, async (req, res) => {
    const client = await pool.connect();
    try {
        const { old_plate_no, new_plate_no, change_date, reason } = req.body;
        if (!old_plate_no || !new_plate_no) throw new Error('Missing plate numbers');

        const oldPlate = old_plate_no.replace(/\s+/g, ' ').trim().toUpperCase();
        const newPlate = new_plate_no.replace(/\s+/g, ' ').trim().toUpperCase();
        const effectiveDate = change_date ? change_date : new Date().toLocaleDateString('en-CA');
        const username = req.user ? req.user.username : 'Editor';

        if (oldPlate === newPlate) return res.json({ success: true, new_plate_no: newPlate });

        await client.query('BEGIN');

        // 1. Insert into Plate Change Log Table
        await client.query(
            `INSERT INTO vehicle_plate_log (old_plate_no, new_plate_no, change_date, reason, changed_by)
       VALUES ($1, $2, $3, $4, $5)`,
            [oldPlate, newPlate, effectiveDate, reason || null, username],
        );

        // 2. Update Master Vehicles Table
        await client.query(`UPDATE timesheet_vehicles SET plate_no = $1 WHERE UPPER(TRIM(plate_no)) = $2`, [
            newPlate,
            oldPlate,
        ]);

        // 3. Update Driver Logs
        await client.query(`UPDATE vehicle_driver_log SET plate_no = $1 WHERE UPPER(TRIM(plate_no)) = $2`, [
            newPlate,
            oldPlate,
        ]);

        // 4. Update Site Logs
        await client.query(`UPDATE vehicle_site_log SET plate_no = $1 WHERE UPPER(TRIM(plate_no)) = $2`, [
            newPlate,
            oldPlate,
        ]);

        // 5. Update Grid/Daily Records
        await client.query(`UPDATE timesheet_daily_records SET plate_no = $1 WHERE UPPER(TRIM(plate_no)) = $2`, [
            newPlate,
            oldPlate,
        ]);

        // 6. Update Owner Logs
        await client.query(`UPDATE vehicle_owner_log SET plate_no = $1 WHERE UPPER(TRIM(plate_no)) = $2`, [
            newPlate,
            oldPlate,
        ]);

        // 7. Update Rate Logs
        await client.query(`UPDATE vehicle_rate_log SET plate_no = $1 WHERE UPPER(TRIM(plate_no)) = $2`, [
            newPlate,
            oldPlate,
        ]);

        // 8. Update Billing Records
        await client.query(`UPDATE billing_records SET plate_no = $1 WHERE UPPER(TRIM(plate_no)) = $2`, [
            newPlate,
            oldPlate,
        ]);

        // 9. Update Replacement fields in site logs if referenced
        await client.query(`UPDATE vehicle_site_log SET old_vehicle_no = $1 WHERE UPPER(TRIM(old_vehicle_no)) = $2`, [
            newPlate,
            oldPlate,
        ]);
        await client.query(`UPDATE vehicle_site_log SET new_vehicle_no = $1 WHERE UPPER(TRIM(new_vehicle_no)) = $2`, [
            newPlate,
            oldPlate,
        ]);

        await logAudit(
            req.user,
            'PLATE_NO_UPDATE',
            `Changed plate no from ${oldPlate} to ${newPlate} (Date: ${effectiveDate}, Reason: ${reason || 'N/A'})`,
        );
        await client.query('COMMIT');

        res.json({ success: true, new_plate_no: newPlate });
    } catch (error) {
        await client.query('ROLLBACK');
        if (error.code === '23505') {
            res.json({
                success: false,
                message: 'New Plate No already exists in the database. Merge or use a unique plate.',
            });
        } else {
            res.json({ success: false, message: error.message });
        }
    } finally {
        client.release();
    }
});

// KLM Security Check Route
router.post('/api/verify-klm', (req, res) => {
    try {
        const { code } = req.body;

        // Fetch the security code from the .env file
        const validCode = process.env.KLM_SECURITY_CODE;

        if (code === validCode) {
            res.json({ success: true, message: 'Access Granted' });
        } else {
            res.json({ success: false, message: 'Invalid Code' });
        }
    } catch (error) {
        res.status(500).json({ success: false, message: 'Server Error' });
    }
});

// ==========================================
// AUTO CLEANUP & AUTO LOCK PROCESSES
// ==========================================

// 1. Auto Cleanup (Runs every 24 hours)
setInterval(
    async () => {
        try {
            const cleanupQuery = `
          DELETE FROM timesheet_entry_logs 
          WHERE created_at < NOW() - INTERVAL '100 days'
      `;
            const result = await pool.query(cleanupQuery);
            if (result.rowCount > 0) {
                console.log(`Auto Cleanup: Successfully deleted ${result.rowCount} old entry logs.`);
            }
        } catch (error) {
            console.error('Auto Cleanup Error:', error.message);
        }
    },
    24 * 60 * 60 * 1000,
);

// 2. Auto Lock Process (2 Months Gap)
async function runAutoLock() {
    try {
        const now = new Date();

        const lockTargetDate = new Date(now.getFullYear(), now.getMonth() - 2, 1);

        const monthNames = [
            'January',
            'February',
            'March',
            'April',
            'May',
            'June',
            'July',
            'August',
            'September',
            'October',
            'November',
            'December',
        ];
        const targetMonthStr = monthNames[lockTargetDate.getMonth()];
        const targetYear = lockTargetDate.getFullYear();

        const res = await pool.query('SELECT lock_month, lock_year FROM timesheet_lock_period WHERE id = 1');

        if (res.rows.length > 0) {
            const current = res.rows[0];
            let currentLockDate = new Date(1970, 0, 1);

            if (current.lock_month && current.lock_year) {
                currentLockDate = new Date(current.lock_year, monthNames.indexOf(current.lock_month), 1);
            }

            if (lockTargetDate > currentLockDate) {
                await pool.query('UPDATE timesheet_lock_period SET lock_month = $1, lock_year = $2 WHERE id = 1', [
                    targetMonthStr,
                    targetYear,
                ]);
                console.log(`Auto-Lock Applied: System automatically locked up to ${targetMonthStr} ${targetYear}`);
            }
        }
    } catch (error) {
        console.error('Auto Lock Error:', error.message);
    }
}

runAutoLock();

setInterval(runAutoLock, 12 * 60 * 60 * 1000);

// ==========================================
// 🔐 WINDOWS HELLO / FACE ID (WEBAUTHN PASSKEYS)
// ==========================================
const webauthnChallenges = new Map();

function getRpConfig(req) {
    const hostHeader = req.headers['x-forwarded-host'] || req.headers.host || '';
    const rpID = hostHeader.split(':')[0];
    const proto = req.headers['x-forwarded-proto'] || (req.secure ? 'https' : 'http');
    const origin = `${proto}://${hostHeader}`;
    return { rpID, origin };
}

// 1. Start Windows Hello / Face ID Registration (Requires valid token or username/password)
router.post('/webauthn/register-options', async (req, res) => {
    try {
        const { username, password } = req.body;
        if (!username || !password) {
            return res.json({
                success: false,
                message: 'Username and password required.',
            });
        }
        const userRes = await pool.query(
            'SELECT id, username, email, password_hash, webauthn_credentials FROM timesheet_users WHERE username = $1',
            [username],
        );
        if (userRes.rows.length === 0) {
            return res.json({ success: false, message: 'User not found.' });
        }
        const user = userRes.rows[0];
        const isValid = await bcrypt.compare(password, user.password_hash);
        if (!isValid) {
            return res.json({ success: false, message: 'Invalid credentials.' });
        }

        const { rpID } = getRpConfig(req);
        const existingCreds = Array.isArray(user.webauthn_credentials) ? user.webauthn_credentials : [];

        const options = await generateRegistrationOptions({
            rpName: 'Haka ERP Timesheet',
            rpID,
            userName: user.username,
            userDisplayName: user.username,
            attestationType: 'none',
            authenticatorSelection: {
                authenticatorAttachment: 'platform',
                userVerification: 'required',
                residentKey: 'preferred',
            },
            excludeCredentials: existingCreds.map((c) => ({
                id: c.id,
                transports: c.transports || ['internal'],
            })),
        });

        webauthnChallenges.set(`reg_${user.id}`, options.challenge);
        res.json({ success: true, options, userId: user.id });
    } catch (err) {
        res.json({ success: false, message: err.message });
    }
});

// 2. Verify & Save Windows Hello / Face ID Credential
router.post('/webauthn/register-verify', async (req, res) => {
    try {
        const { userId, credential } = req.body;
        const expectedChallenge = webauthnChallenges.get(`reg_${userId}`);
        if (!expectedChallenge) {
            return res.json({
                success: false,
                message: 'Registration session expired. Try again.',
            });
        }

        const { rpID, origin } = getRpConfig(req);
        const verification = await verifyRegistrationResponse({
            response: credential,
            expectedChallenge,
            expectedOrigin: origin,
            expectedRPID: rpID,
        });

        if (!verification.verified || !verification.registrationInfo) {
            return res.json({
                success: false,
                message: 'Biometric verification failed.',
            });
        }

        const { credential: newCred } = verification.registrationInfo;
        const credRecord = {
            id: newCred.id,
            publicKey: Buffer.from(newCred.publicKey).toString('base64url'),
            counter: newCred.counter,
            transports: credential.response?.transports || ['internal'],
        };

        const userRes = await pool.query('SELECT username, webauthn_credentials FROM timesheet_users WHERE id = $1', [
            userId,
        ]);
        const existing = Array.isArray(userRes.rows[0]?.webauthn_credentials)
            ? userRes.rows[0].webauthn_credentials
            : [];
        existing.push(credRecord);

        await pool.query('UPDATE timesheet_users SET webauthn_credentials = $1::jsonb WHERE id = $2', [
            JSON.stringify(existing),
            userId,
        ]);

        webauthnChallenges.delete(`reg_${userId}`);
        await logAudit(
            { username: userRes.rows[0]?.username },
            'WEBAUTHN_REGISTER',
            'Registered Windows Hello / Device Biometric',
        );
        res.json({
            success: true,
            message: 'Windows Hello / Biometric registered successfully!',
        });
    } catch (err) {
        res.json({ success: false, message: err.message });
    }
});

// 3. Start Windows Hello / Face ID Login
router.post('/webauthn/login-options', async (req, res) => {
    try {
        const { username } = req.body;
        const { rpID } = getRpConfig(req);

        let allowCredentials = [];
        let challengeKey = `auth_discoverable_${Date.now()}`;

        if (username && username.trim() !== '') {
            const userRes = await pool.query(
                'SELECT id, webauthn_credentials FROM timesheet_users WHERE username = $1',
                [username.trim()],
            );
            if (userRes.rows.length > 0) {
                const creds = Array.isArray(userRes.rows[0].webauthn_credentials)
                    ? userRes.rows[0].webauthn_credentials
                    : [];
                allowCredentials = creds.map((c) => ({
                    id: c.id,
                    transports: c.transports || ['internal'],
                }));
            }
        }

        const options = await generateAuthenticationOptions({
            rpID,
            userVerification: 'required',
            allowCredentials,
        });

        webauthnChallenges.set(options.challenge, {
            challenge: options.challenge,
            ts: Date.now(),
        });
        res.json({ success: true, options });
    } catch (err) {
        res.json({ success: false, message: err.message });
    }
});

// 4. Verify Windows Hello / Face ID Login & Issue JWT Token
router.post('/webauthn/login-verify', async (req, res) => {
    try {
        const { credential, challenge } = req.body;
        const stored = webauthnChallenges.get(challenge);
        if (!stored) {
            return res.json({
                success: false,
                message: 'Authentication challenge expired.',
            });
        }

        const usersRes = await pool.query(
            'SELECT id, username, role, email, status, webauthn_credentials FROM timesheet_users WHERE webauthn_credentials IS NOT NULL AND jsonb_array_length(webauthn_credentials) > 0',
        );

        let matchedUser = null;
        let matchedCred = null;

        for (const u of usersRes.rows) {
            const creds = Array.isArray(u.webauthn_credentials) ? u.webauthn_credentials : [];
            const found = creds.find((c) => c.id === credential.id);
            if (found) {
                matchedUser = u;
                matchedCred = found;
                break;
            }
        }

        if (!matchedUser || !matchedCred) {
            return res.json({
                success: false,
                message: 'Device biometric not registered for any user.',
            });
        }

        if (matchedUser.status !== 'Active') {
            return res.json({ success: false, message: 'Account Pending approval.' });
        }

        const { rpID, origin } = getRpConfig(req);
        const verification = await verifyAuthenticationResponse({
            response: credential,
            expectedChallenge: challenge,
            expectedOrigin: origin,
            expectedRPID: rpID,
            credential: {
                id: matchedCred.id,
                publicKey: new Uint8Array(Buffer.from(matchedCred.publicKey, 'base64url')),
                counter: matchedCred.counter || 0,
                transports: matchedCred.transports || ['internal'],
            },
        });

        if (!verification.verified) {
            return res.json({
                success: false,
                message: 'Biometric verification failed.',
            });
        }

        // Update counter
        matchedCred.counter = verification.authenticationInfo.newCounter;
        await pool.query('UPDATE timesheet_users SET webauthn_credentials = $1::jsonb WHERE id = $2', [
            JSON.stringify(matchedUser.webauthn_credentials),
            matchedUser.id,
        ]);

        webauthnChallenges.delete(challenge);

        const token = jwt.sign(
            {
                id: matchedUser.id,
                username: matchedUser.username,
                role: matchedUser.role,
                email: matchedUser.email,
            },
            JWT_SECRET,
            { expiresIn: '7d' },
        );

        await logAudit(matchedUser, 'WEBAUTHN_LOGIN', 'Logged in via Windows Hello / Device Biometric');
        res.json({
            success: true,
            token,
            user: {
                username: matchedUser.username,
                role: matchedUser.role,
                email: matchedUser.email,
            },
        });
    } catch (err) {
        res.json({ success: false, message: err.message });
    }
});

module.exports = router;
