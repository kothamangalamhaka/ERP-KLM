const express = require('express');
const router = express.Router();
const pool = require('../config/db');
const crypto = require('crypto');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const nodemailer = require('nodemailer');
const {
    safeOtpMatch,
    resetOtpAttempts,
    registerFailedOtpAttempt,
    otpRequestLimiter,
    otpVerifyLimiter,
} = require('../middlewares/otpSecurity');
const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET || JWT_SECRET === 'fallback_secret') {
    throw new Error('CRITICAL SECURITY ERROR: JWT_SECRET must be set in .env');
}

// Local middleware scoped strictly to the Accounting module
function verifyAccountingToken(req, res, next) {
    const token = req.headers.authorization?.split(' ')[1];
    if (!token) {
        return res.status(401).json({ success: false, message: 'No token provided' });
    }
    try {
        const decoded = jwt.verify(token, JWT_SECRET);
        if (decoded.module !== 'accounting') {
            return res.status(403).json({ success: false, message: 'Access Denied: Accounting token required.' });
        }
        req.user = decoded;
        next();
    } catch (e) {
        return res.status(401).json({ success: false, message: 'Invalid or expired session' });
    }
}

// ============================================================
// HELPER: Generate Voucher Number
// ============================================================
async function generateVoucherNo(type) {
    const prefix =
        {
            Payment: 'PMT',
            Receipt: 'RCT',
            Journal: 'JNL',
            Contra: 'CTR',
            Sales: 'SLS',
            Purchase: 'PUR',
            Expense: 'EXP',
        }[type] || 'VCH';
    const res = await pool.query('SELECT COUNT(*) FROM oe_vouchers WHERE voucher_type = $1', [type]);
    const seq = parseInt(res.rows[0].count) + 1;
    return `${prefix}-${String(seq).padStart(5, '0')}`;
}

// ============================================================
// AUTH
// ============================================================
router.post('/login', async (req, res) => {
    try {
        const { username, password } = req.body;
        const result = await pool.query('SELECT * FROM oeledger WHERE username = $1', [username]);
        if (result.rows.length === 0) return res.json({ success: false, message: 'User not found.' });
        const user = result.rows[0];
        const isValid = await bcrypt.compare(password, user.password_hash);
        if (!isValid) return res.json({ success: false, message: 'Invalid password.' });
        if (user.status === 'Pending') {
            return res.json({
                success: false,
                message: 'Your account is pending Admin approval. Please wait for activation.',
            });
        }
        if (user.status === 'Rejected') {
            return res.json({
                success: false,
                message: 'Your account request was rejected by the Admin.',
            });
        }
        if (user.status !== 'Active') {
            return res.json({ success: false, message: 'Account is inactive. Contact Admin.' });
        }

        const token = jwt.sign(
            {
                id: user.id,
                username: user.username,
                role: user.role,
                module: 'accounting',
            },
            JWT_SECRET,
            { expiresIn: '12h' },
        );
        await pool.query("INSERT INTO oe_audit_log (username, action, details) VALUES ($1, 'LOGIN', '{}')", [
            user.username,
        ]);
        res.json({
            success: true,
            token,
            user: { username: user.username, role: user.role },
        });
    } catch (err) {
        res.json({ success: false, message: err.message });
    }
});

// Helper: Mask email for privacy in API response
function maskEmail(email) {
    const [local, domain] = email.split('@');
    if (!local || !domain) return '***';
    const visible = local.length <= 2 ? local[0] : local.slice(0, 2);
    return `${visible}${'*'.repeat(Math.max(3, local.length - 2))}@${domain}`;
}

// Public Signup
router.post('/signup', async (req, res) => {
    try {
        const username = (req.body.username || '').trim();
        const email = (req.body.email || '').trim().toLowerCase();
        const password = req.body.password || '';

        if (!username || !email || !password) {
            return res.json({ success: false, message: 'All fields are required.' });
        }
        if (username.length < 3) {
            return res.json({ success: false, message: 'Username must be at least 3 characters.' });
        }
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            return res.json({ success: false, message: 'Please enter a valid email address.' });
        }
        if (password.length < 6) {
            return res.json({ success: false, message: 'Password must be at least 6 characters.' });
        }

        const existing = await pool.query(
            'SELECT username, email FROM oeledger WHERE LOWER(username) = LOWER($1) OR LOWER(email) = LOWER($2)',
            [username, email],
        );
        if (existing.rows.length > 0) {
            const match = existing.rows[0];
            if (match.username && match.username.toLowerCase() === username.toLowerCase()) {
                return res.json({ success: false, message: 'Username is already taken.' });
            }
            return res.json({ success: false, message: 'Email address is already registered.' });
        }

        const hash = await bcrypt.hash(password, 10);
        await pool.query(
            "INSERT INTO oeledger (username, email, password_hash, role, status) VALUES ($1, $2, $3, 'User', 'Pending')",
            [username, email, hash],
        );
        await pool.query("INSERT INTO oe_audit_log (username, action, details) VALUES ($1, 'SIGNUP_PENDING', $2)", [
            username,
            JSON.stringify({ email, status: 'Pending' }),
        ]);

        res.json({
            success: true,
            message: 'Registration submitted! Please wait for Admin approval before signing in.',
        });
    } catch (err) {
        res.json({ success: false, message: err.message });
    }
});

// Forgot Password - Step 1: Send OTP to Email
router.post('/forgot-password/request', otpRequestLimiter, async (req, res) => {
    try {
        const identifier = (req.body.identifier || req.body.email || req.body.username || '').trim();
        if (!identifier) {
            return res.json({ success: false, message: 'Please enter your registered email or username.' });
        }

        const userRes = await pool.query(
            'SELECT id, username, email FROM oeledger WHERE LOWER(email) = LOWER($1) OR LOWER(username) = LOWER($1)',
            [identifier],
        );
        if (userRes.rows.length === 0) {
            return res.json({ success: false, message: 'No accounting account found with that email or username.' });
        }

        const user = userRes.rows[0];
        if (!user.email || !user.email.includes('@')) {
            return res.json({ success: false, message: 'No valid email linked to this account. Contact Admin.' });
        }

        const otp = crypto.randomInt(100000, 1000000).toString();
        const expiry = new Date(Date.now() + 10 * 60 * 1000); // 10 minutes

        await pool.query('UPDATE oeledger SET reset_otp = $1, otp_expiry = $2 WHERE id = $3', [
            otp,
            expiry,
            user.id,
        ]);
        resetOtpAttempts(`oeledger:${user.id}`);

        const transporter = nodemailer.createTransport({
            service: 'gmail',
            auth: { user: process.env.EMAIL_USER, pass: process.env.EMAIL_PASS },
        });

        await transporter.sendMail({
            from: `"ERP Accounting Security" <${process.env.EMAIL_USER}>`,
            to: user.email,
            subject: 'Password Reset OTP - ERP Accounting',
            html: `
              <div style="background:#070b14;padding:36px 20px;font-family:'Segoe UI',Arial,sans-serif;color:#f8fafc;">
                <div style="max-width:480px;margin:0 auto;background:#0f172a;border:1px solid rgba(212,175,55,0.35);border-radius:16px;padding:32px;text-align:center;">
                  <div style="font-size:12px;letter-spacing:3px;text-transform:uppercase;color:#d4af37;margin-bottom:8px;">ERP Accounting</div>
                  <h2 style="margin:0 0 12px;font-size:22px;color:#ffffff;font-weight:600;">Password Reset Verification</h2>
                  <p style="color:#94a3b8;font-size:14px;line-height:1.6;margin:0 0 24px;">
                    Hello <strong style="color:#f8fafc;">${user.username}</strong>, use the verification code below to reset your password.
                  </p>
                  <div style="display:inline-block;background:rgba(212,175,55,0.12);border:1px solid rgba(212,175,55,0.5);border-radius:12px;padding:16px 32px;margin-bottom:24px;">
                    <span style="font-size:32px;font-weight:700;letter-spacing:10px;color:#f3d98b;">${otp}</span>
                  </div>
                  <p style="color:#64748b;font-size:12px;margin:0;">
                    This code expires in <strong style="color:#cbd5e1;">10 minutes</strong>. If you did not request this, you can safely ignore this email.
                  </p>
                </div>
              </div>`,
        });

        res.json({
            success: true,
            maskedEmail: maskEmail(user.email),
            message: `OTP sent successfully to ${maskEmail(user.email)}.`,
        });
    } catch (err) {
        res.json({ success: false, message: err.message });
    }
});

// Forgot Password - Step 2: Verify OTP & Reset Password
router.post('/forgot-password/reset', otpVerifyLimiter, async (req, res) => {
    try {
        const identifier = (req.body.identifier || req.body.email || req.body.username || '').trim();
        const otp = (req.body.otp || '').trim();
        const newPassword = req.body.newPassword || '';

        if (!identifier || !otp || !newPassword) {
            return res.json({ success: false, message: 'All fields are required.' });
        }
        if (newPassword.length < 6) {
            return res.json({ success: false, message: 'New password must be at least 6 characters.' });
        }

        const userRes = await pool.query(
            'SELECT id, username, reset_otp, otp_expiry FROM oeledger WHERE LOWER(email) = LOWER($1) OR LOWER(username) = LOWER($1)',
            [identifier],
        );
        if (userRes.rows.length === 0) {
            return res.json({ success: false, message: 'No active OTP request found. Please try again.' });
        }

        const user = userRes.rows[0];
        if (!user.reset_otp) {
            return res.json({ success: false, message: 'No active OTP request found. Please request a new OTP.' });
        }
        const attemptKey = `oeledger:${user.id}`;
        if (new Date() > new Date(user.otp_expiry)) {
            await pool.query('UPDATE oeledger SET reset_otp = NULL, otp_expiry = NULL WHERE id = $1', [user.id]);
            resetOtpAttempts(attemptKey);
            return res.json({ success: false, message: 'OTP has expired. Please request a new one.' });
        }
        if (!safeOtpMatch(user.reset_otp, otp)) {
            const { exceeded, remaining } = registerFailedOtpAttempt(attemptKey);
            if (exceeded) {
                await pool.query('UPDATE oeledger SET reset_otp = NULL, otp_expiry = NULL WHERE id = $1', [user.id]);
                return res.status(429).json({
                    success: false,
                    message: 'Too many invalid OTP attempts. OTP has been cancelled. Please request a new one.',
                });
            }
            return res.json({
                success: false,
                message: `Incorrect OTP entered. ${remaining} attempt(s) remaining.`,
            });
        }

        const hashedNew = await bcrypt.hash(newPassword, 10);
        await pool.query(
            'UPDATE oeledger SET password_hash = $1, reset_otp = NULL, otp_expiry = NULL WHERE id = $2',
            [hashedNew, user.id],
        );
        resetOtpAttempts(attemptKey);

        await pool.query("INSERT INTO oe_audit_log (username, action, details) VALUES ($1, 'RESET_PASSWORD', $2)", [
            user.username,
            JSON.stringify({ method: 'email_otp' }),
        ]);

        res.json({
            success: true,
            message: 'Password reset successful! You can now sign in with your new password.',
        });
    } catch (err) {
        res.json({ success: false, message: err.message });
    }
});

router.post('/users/add', verifyAccountingToken, async (req, res) => {
    if (req.user.role !== 'Admin' && req.user.role !== 'Super Admin') {
        return res.json({ success: false, message: 'Access Denied: Admin only.' });
    }
    try {
        const { username, password, role } = req.body;
        const check = await pool.query('SELECT id FROM oeledger WHERE username = $1', [username]);
        if (check.rows.length > 0) return res.json({ success: false, message: 'Username already exists.' });
        const hash = await bcrypt.hash(password, 10);
        await pool.query('INSERT INTO oeledger (username, password_hash, role) VALUES ($1, $2, $3)', [
            username,
            hash,
            role || 'User',
        ]);
        await pool.query("INSERT INTO oe_audit_log (username, action, details) VALUES ($1, 'CREATE_USER', $2)", [
            req.user.username,
            JSON.stringify({ target_user: username, role }),
        ]);
        res.json({ success: true, message: 'User created.' });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// Get all users (Admin only)
router.get('/users', verifyAccountingToken, async (req, res) => {
    if (req.user.role !== 'Admin' && req.user.role !== 'Super Admin') {
        return res.json({ success: false, message: 'Access Denied.' });
    }
    try {
        const result = await pool.query(
            "SELECT id, username, email, role, status, created_at FROM oeledger ORDER BY CASE status WHEN 'Pending' THEN 1 WHEN 'Active' THEN 2 WHEN 'Inactive' THEN 3 WHEN 'Rejected' THEN 4 ELSE 5 END, id DESC",
        );
        res.json({ success: true, users: result.rows });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// Approve / Reject / Update user status & role (Admin only)
router.patch('/users/status/:id', verifyAccountingToken, async (req, res) => {
    if (req.user.role !== 'Admin' && req.user.role !== 'Super Admin') {
        return res.json({ success: false, message: 'Access Denied: Admin only.' });
    }
    try {
        const id = req.params.id;
        const { status, role } = req.body;
        const allowedStatuses = ['Pending', 'Active', 'Rejected', 'Inactive'];
        const allowedRoles = ['User', 'Admin', 'Super Admin'];

        if (status && !allowedStatuses.includes(status)) {
            return res.json({ success: false, message: 'Invalid status value.' });
        }
        if (role && !allowedRoles.includes(role)) {
            return res.json({ success: false, message: 'Invalid role value.' });
        }

        const userRes = await pool.query('SELECT id, username, role, status FROM oeledger WHERE id = $1', [id]);
        if (userRes.rows.length === 0) {
            return res.json({ success: false, message: 'User not found.' });
        }
        const target = userRes.rows[0];

        if (target.username === req.user.username && status && status !== 'Active') {
            return res.json({ success: false, message: 'You cannot deactivate your own logged-in account.' });
        }

        const newStatus = status || target.status;
        const newRole = role || target.role;

        await pool.query('UPDATE oeledger SET status = $1, role = $2 WHERE id = $3', [newStatus, newRole, id]);

        await pool.query("INSERT INTO oe_audit_log (username, action, details) VALUES ($1, 'UPDATE_USER_STATUS', $2)", [
            req.user.username,
            JSON.stringify({ target_user: target.username, status: newStatus, role: newRole }),
        ]);

        res.json({
            success: true,
            message: `${target.username} updated to ${newStatus} (${newRole}).`,
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// Delete user (Admin only)
router.delete('/users/delete/:id', verifyAccountingToken, async (req, res) => {
    if (req.user.role !== 'Admin' && req.user.role !== 'Super Admin') {
        return res.json({ success: false, message: 'Access Denied.' });
    }
    try {
        const id = req.params.id;
        const userRes = await pool.query('SELECT username FROM oeledger WHERE id = $1', [id]);

        if (userRes.rows.length === 0) {
            return res.json({ success: false, message: 'User not found.' });
        }

        // സ്വന്തം അക്കൗണ്ട് ഡിലീറ്റ് ചെയ്യുന്നത് തടയാൻ
        if (userRes.rows[0].username === req.user.username) {
            return res.json({
                success: false,
                message: 'You cannot delete your own logged-in account.',
            });
        }

        await pool.query('DELETE FROM oeledger WHERE id = $1', [id]);

        await pool.query("INSERT INTO oe_audit_log (username, action, details) VALUES ($1, 'DELETE_USER', $2)", [
            req.user.username,
            JSON.stringify({ deleted_user: userRes.rows[0].username }),
        ]);

        res.json({ success: true, message: 'User deleted successfully.' });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// ============================================================
// CHART OF ACCOUNTS
// ============================================================

// Get all ledgers (grouped)
router.get('/ledgers', verifyAccountingToken, async (req, res) => {
    try {
        const result = await pool.query('SELECT * FROM oe_accounts ORDER BY main_group, sub_group, ledger_name ASC');
        res.json({ success: true, ledgers: result.rows });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// Add new ledger
router.post('/ledgers/add', verifyAccountingToken, async (req, res) => {
    try {
        const { ledger_name, main_group, sub_group, account_type, is_employee, opening_balance, opening_balance_type } =
            req.body;
        const result = await pool.query(
            `INSERT INTO oe_accounts (ledger_name, main_group, sub_group, account_type, is_employee, opening_balance, opening_balance_type)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
            [
                ledger_name,
                main_group,
                sub_group,
                account_type || 'general',
                is_employee || false,
                opening_balance || 0,
                opening_balance_type || 'Dr',
            ],
        );
        await pool.query("INSERT INTO oe_audit_log (username, action, details) VALUES ($1, 'CREATE_LEDGER', $2)", [
            req.user.username,
            JSON.stringify({ ledger: ledger_name, group: main_group, sub_group }),
        ]);
        res.json({ success: true, ledger: result.rows[0] });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// Rename / Edit ledger name
router.put('/ledgers/rename/:id', verifyAccountingToken, async (req, res) => {
    try {
        const id = req.params.id;
        const newName = String(req.body.ledger_name || '').trim();

        if (!newName) {
            return res.json({ success: false, message: 'Ledger name cannot be empty.' });
        }

        const oldRes = await pool.query('SELECT ledger_name FROM oe_accounts WHERE id = $1', [id]);
        if (oldRes.rows.length === 0) {
            return res.json({ success: false, message: 'Ledger not found.' });
        }
        const oldName = oldRes.rows[0].ledger_name;

        const result = await pool.query(
            'UPDATE oe_accounts SET ledger_name = $1 WHERE id = $2 RETURNING *',
            [newName, id],
        );

        await pool.query(
            "INSERT INTO oe_audit_log (username, action, details) VALUES ($1, 'UPDATE_LEDGER_NAME', $2)",
            [
                req.user.username,
                JSON.stringify({
                    ledger_id: id,
                    old_name: oldName,
                    new_name: newName,
                }),
            ],
        );

        res.json({
            success: true,
            message: 'Ledger name updated.',
            ledger: result.rows[0],
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// Update ledger opening balance with Financial Year (1 Apr date)
router.put('/ledgers/opening-balance/:id', verifyAccountingToken, async (req, res) => {
    try {
        const id = req.params.id;
        const { opening_balance, opening_balance_type, financial_year } = req.body;
        const amt = parseFloat(opening_balance);
        const fy = parseInt(financial_year, 10);
        const obType = opening_balance_type === 'Cr' ? 'Cr' : 'Dr';

        if (isNaN(amt) || amt < 0) {
            return res.json({ success: false, message: 'Enter a valid opening balance amount.' });
        }
        if (isNaN(fy) || fy < 2000 || fy > 2100) {
            return res.json({ success: false, message: 'Select a valid Financial Year.' });
        }

        const opDate = `${fy}-04-01`; // First day of chosen Financial Year (1 Apr)

        const result = await pool.query(
            `UPDATE oe_accounts
             SET opening_balance = $1,
                 opening_balance_type = $2,
                 opening_balance_date = $3
             WHERE id = $4
             RETURNING *`,
            [amt, obType, opDate, id],
        );

        if (result.rows.length === 0) {
            return res.json({ success: false, message: 'Ledger not found.' });
        }

        await pool.query(
            "INSERT INTO oe_audit_log (username, action, details) VALUES ($1, 'UPDATE_OPENING_BALANCE', $2)",
            [
                req.user.username,
                JSON.stringify({
                    ledger_id: id,
                    ledger: result.rows[0].ledger_name,
                    financial_year: `${fy}-${fy + 1}`,
                    opening_balance_date: opDate,
                    opening_balance: amt,
                    opening_balance_type: obType,
                }),
            ],
        );

        res.json({
            success: true,
            message: `Opening balance saved for FY ${fy}-${fy + 1} (${opDate}).`,
            ledger: result.rows[0],
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// Delete ledger (only if no transactions)
router.delete('/ledgers/delete/:id', verifyAccountingToken, async (req, res) => {
    if (req.user.role !== 'Admin' && req.user.role !== 'Super Admin') {
        return res.json({ success: false, message: 'Access Denied: Admin only.' });
    }
    try {
        const id = req.params.id;
        // Check if used in voucher lines
        const used = await pool.query('SELECT COUNT(*) FROM oe_voucher_lines WHERE account_id = $1', [id]);
        if (parseInt(used.rows[0].count) > 0)
            return res.json({
                success: false,
                message: 'Cannot delete — this account has transactions.',
            });
        const acc = await pool.query('SELECT * FROM oe_accounts WHERE id = $1', [id]);
        await pool.query('DELETE FROM oe_accounts WHERE id = $1', [id]);
        await pool.query("INSERT INTO oe_audit_log (username, action, details) VALUES ($1, 'DELETE_LEDGER', $2)", [
            req.user.username,
            JSON.stringify({ ledger_name: acc.rows[0]?.ledger_name }),
        ]);
        res.json({ success: true, message: 'Ledger deleted.' });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// ============================================================
// VOUCHERS — MULTI-LINE (Tally-style)
// ============================================================

// Add voucher with multiple lines
router.post('/vouchers/add', verifyAccountingToken, async (req, res) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const { voucher_date, voucher_type, inv_no, narration, lines } = req.body;
        // lines = [{ account_id, entry_type: 'Dr'|'Cr', amount, line_narration }]

        if (!lines || lines.length < 2)
            return res.json({
                success: false,
                message: 'Minimum 2 lines required (at least one Dr and one Cr).',
            });

        const drLines = lines.filter((l) => l.entry_type === 'Dr');
        const crLines = lines.filter((l) => l.entry_type === 'Cr');

        if (drLines.length === 0 || crLines.length === 0)
            return res.json({
                success: false,
                message: 'Must have at least one Debit and one Credit line.',
            });

        const totalDr = drLines.reduce((s, l) => s + parseFloat(l.amount), 0);
        const totalCr = crLines.reduce((s, l) => s + parseFloat(l.amount), 0);

        if (Math.abs(totalDr - totalCr) > 0.01)
            return res.json({
                success: false,
                message: `Voucher is not balanced. Dr: ${totalDr.toFixed(2)}, Cr: ${totalCr.toFixed(2)}`,
            });

        const voucherNo = await generateVoucherNo(voucher_type);

        // Insert voucher master
        const vRes = await client.query(
            'INSERT INTO oe_vouchers (voucher_no, voucher_date, voucher_type, inv_no, narration, created_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id',
            [voucherNo, voucher_date, voucher_type, (inv_no || '').trim() || null, narration, req.user.username],
        );
        const voucherId = vRes.rows[0].id;

        // Insert lines
        for (const line of lines) {
            await client.query(
                'INSERT INTO oe_voucher_lines (voucher_id, account_id, entry_type, amount, line_narration) VALUES ($1, $2, $3, $4, $5)',
                [voucherId, line.account_id, line.entry_type, parseFloat(line.amount), line.line_narration || null],
            );
        }

        // Audit
        const accountIds = lines.map((l) => l.account_id);
        const accRes = await client.query('SELECT id, ledger_name FROM oe_accounts WHERE id = ANY($1)', [accountIds]);
        const accMap = {};
        accRes.rows.forEach((r) => (accMap[r.id] = r.ledger_name));

        await client.query("INSERT INTO oe_audit_log (username, action, details) VALUES ($1, 'VOUCHER_ENTRY', $2)", [
            req.user.username,
            JSON.stringify({
                voucher_no: voucherNo,
                type: voucher_type,
                amount: totalDr,
                date: voucher_date,
                lines: lines.map((l) => ({
                    account: accMap[l.account_id],
                    type: l.entry_type,
                    amount: l.amount,
                })),
            }),
        ]);

        await client.query('COMMIT');
        res.json({
            success: true,
            message: `Voucher ${voucherNo} saved successfully!`,
            voucher_id: voucherId,
            voucher_no: voucherNo,
        });
    } catch (err) {
        await client.query('ROLLBACK');
        res.status(500).json({ success: false, message: err.message });
    } finally {
        client.release();
    }
});

// Get vouchers list (daybook) — summarized view
router.get('/vouchers', verifyAccountingToken, async (req, res) => {
    try {
        const { fromDate, toDate, type } = req.query;
        let params = [];
        let where = [];
        let paramIdx = 1;

        if (fromDate && toDate) {
            where.push(`v.voucher_date >= $${paramIdx++} AND v.voucher_date <= $${paramIdx++}`);
            params.push(fromDate, toDate);
        }
        if (type) {
            where.push(`v.voucher_type = $${paramIdx++}`);
            params.push(type);
        }

        const whereClause = where.length ? 'WHERE ' + where.join(' AND ') : '';

        // Get vouchers with full line details as JSON for Tally style display
        const query = `
      SELECT 
        v.id, v.voucher_no, v.voucher_date, v.voucher_type, v.inv_no, v.narration, v.created_by,
        v.created_at, v.unlocked_until, v.unlocked_by,
        (NOW() >= (COALESCE(v.created_at, v.voucher_date::timestamptz) + INTERVAL '15 days')) AS is_older_than_15_days,
        (v.unlocked_until IS NOT NULL AND v.unlocked_until > NOW()) AS is_temp_unlocked,
        (
          NOW() >= (COALESCE(v.created_at, v.voucher_date::timestamptz) + INTERVAL '15 days')
          AND NOT (v.unlocked_until IS NOT NULL AND v.unlocked_until > NOW())
        ) AS is_locked,
        (
          SELECT json_agg(json_build_object(
            'entry_type', vl.entry_type, 
            'ledger_name', a.ledger_name, 
            'amount', vl.amount, 
            'line_narration', vl.line_narration
          ) ORDER BY vl.entry_type DESC, vl.id ASC)
          FROM oe_voucher_lines vl 
          JOIN oe_accounts a ON vl.account_id = a.id 
          WHERE vl.voucher_id = v.id
        ) as lines,
        (SELECT COALESCE(SUM(amount), 0) FROM oe_voucher_lines WHERE voucher_id = v.id AND entry_type = 'Dr') AS amount
      FROM oe_vouchers v
      ${whereClause}
      ORDER BY v.voucher_date DESC, v.id DESC
    `;
        const result = await pool.query(query, params);
        res.json({ success: true, vouchers: result.rows });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// Get single voucher with all lines (for editing)
router.get('/vouchers/:id', verifyAccountingToken, async (req, res) => {
    try {
        const vRes = await pool.query('SELECT * FROM oe_vouchers WHERE id = $1', [req.params.id]);
        if (vRes.rows.length === 0) return res.json({ success: false, message: 'Voucher not found.' });
        const lRes = await pool.query(
            `SELECT vl.*, a.ledger_name, a.main_group FROM oe_voucher_lines vl
       JOIN oe_accounts a ON vl.account_id = a.id WHERE vl.voucher_id = $1 ORDER BY vl.entry_type DESC, vl.id ASC`,
            [req.params.id],
        );
        res.json({ success: true, voucher: vRes.rows[0], lines: lRes.rows });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// Edit voucher (delete lines, re-insert)
router.put('/vouchers/edit/:id', verifyAccountingToken, async (req, res) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const id = req.params.id;
        const { voucher_date, voucher_type, inv_no, narration, lines } = req.body;

        if (!lines || lines.length < 2) return res.json({ success: false, message: 'Minimum 2 lines required.' });
        const totalDr = lines.filter((l) => l.entry_type === 'Dr').reduce((s, l) => s + parseFloat(l.amount), 0);
        const totalCr = lines.filter((l) => l.entry_type === 'Cr').reduce((s, l) => s + parseFloat(l.amount), 0);
        if (Math.abs(totalDr - totalCr) > 0.01)
            return res.json({
                success: false,
                message: `Not balanced. Dr: ${totalDr.toFixed(2)}, Cr: ${totalCr.toFixed(2)}`,
            });

        const old = await client.query(
            `SELECT *,
                (
                    NOW() >= (COALESCE(created_at, voucher_date::timestamptz) + INTERVAL '15 days')
                    AND NOT (unlocked_until IS NOT NULL AND unlocked_until > NOW())
                ) AS is_locked
             FROM oe_vouchers WHERE id = $1`,
            [id],
        );
        if (old.rows.length === 0) {
            await client.query('ROLLBACK');
            return res.status(404).json({ success: false, message: 'Voucher not found.' });
        }
        if (old.rows[0].is_locked) {
            await client.query('ROLLBACK');
            return res.status(403).json({
                success: false,
                message: 'This voucher is locked (older than 15 days). Ask an Admin or Super Admin to unlock it.',
            });
        }
        await client.query(
            'UPDATE oe_vouchers SET voucher_date=$1, voucher_type=$2, inv_no=$3, narration=$4 WHERE id=$5',
            [voucher_date, voucher_type, (inv_no || '').trim() || null, narration, id],
        );
        await client.query('DELETE FROM oe_voucher_lines WHERE voucher_id = $1', [id]);

        for (const line of lines) {
            await client.query(
                'INSERT INTO oe_voucher_lines (voucher_id, account_id, entry_type, amount, line_narration) VALUES ($1,$2,$3,$4,$5)',
                [id, line.account_id, line.entry_type, parseFloat(line.amount), line.line_narration || null],
            );
        }

        await client.query("INSERT INTO oe_audit_log (username, action, details) VALUES ($1,'UPDATE_VOUCHER',$2)", [
            req.user.username,
            JSON.stringify({
                voucher_id: id,
                voucher_no: old.rows[0]?.voucher_no,
                old_date: old.rows[0]?.voucher_date,
                new_date: voucher_date,
                status: 'Voucher Modified',
            }),
        ]);

        await client.query('COMMIT');
        res.json({ success: true, message: 'Voucher updated successfully.' });
    } catch (err) {
        await client.query('ROLLBACK');
        res.status(500).json({ success: false, message: err.message });
    } finally {
        client.release();
    }
});

// Unlock voucher for 24 hours (Admin / Super Admin only)
router.put('/vouchers/unlock/:id', verifyAccountingToken, async (req, res) => {
    try {
        if (req.user.role !== 'Admin' && req.user.role !== 'Super Admin') {
            return res.status(403).json({ success: false, message: 'Only Admin or Super Admin can unlock vouchers.' });
        }
        const result = await pool.query(
            `UPDATE oe_vouchers
             SET unlocked_until = NOW() + INTERVAL '24 hours', unlocked_by = $1
             WHERE id = $2
             RETURNING id, voucher_no, unlocked_until`,
            [req.user.username, req.params.id],
        );
        if (result.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'Voucher not found.' });
        }
        await pool.query("INSERT INTO oe_audit_log (username, action, details) VALUES ($1,'UNLOCK_VOUCHER',$2)", [
            req.user.username,
            JSON.stringify({
                voucher_id: req.params.id,
                voucher_no: result.rows[0].voucher_no,
                unlocked_until: result.rows[0].unlocked_until,
                status: 'Unlocked for 24 hours',
            }),
        ]);
        res.json({
            success: true,
            message: 'Voucher unlocked for 24 hours.',
            unlocked_until: result.rows[0].unlocked_until,
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// Re-lock voucher immediately (Admin / Super Admin only)
router.put('/vouchers/lock/:id', verifyAccountingToken, async (req, res) => {
    try {
        if (req.user.role !== 'Admin' && req.user.role !== 'Super Admin') {
            return res.status(403).json({ success: false, message: 'Only Admin or Super Admin can lock vouchers.' });
        }
        const result = await pool.query(
            `UPDATE oe_vouchers
             SET unlocked_until = NULL, unlocked_by = NULL
             WHERE id = $1
             RETURNING id, voucher_no`,
            [req.params.id],
        );
        if (result.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'Voucher not found.' });
        }
        await pool.query("INSERT INTO oe_audit_log (username, action, details) VALUES ($1,'LOCK_VOUCHER',$2)", [
            req.user.username,
            JSON.stringify({
                voucher_id: req.params.id,
                voucher_no: result.rows[0].voucher_no,
                status: 'Manually Re-locked',
            }),
        ]);
        res.json({ success: true, message: 'Voucher locked.' });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// Delete voucher
router.delete('/vouchers/delete/:id', verifyAccountingToken, async (req, res) => {
    try {
        const old = await pool.query(
            `SELECT *,
                (
                    NOW() >= (COALESCE(created_at, voucher_date::timestamptz) + INTERVAL '15 days')
                    AND NOT (unlocked_until IS NOT NULL AND unlocked_until > NOW())
                ) AS is_locked
             FROM oe_vouchers WHERE id = $1`,
            [req.params.id],
        );
        if (old.rows.length === 0) return res.json({ success: false, message: 'Voucher not found.' });
        if (old.rows[0].is_locked) {
            return res.status(403).json({
                success: false,
                message: 'This voucher is locked (older than 15 days). Ask an Admin or Super Admin to unlock it.',
            });
        }
        await pool.query('DELETE FROM oe_vouchers WHERE id = $1', [req.params.id]); // lines cascade
        await pool.query("INSERT INTO oe_audit_log (username, action, details) VALUES ($1,'DELETE_VOUCHER',$2)", [
            req.user.username,
            JSON.stringify({
                voucher_id: req.params.id,
                voucher_no: old.rows[0].voucher_no,
                deleted_date: old.rows[0].voucher_date,
                warning: 'Permanently Deleted',
            }),
        ]);
        res.json({ success: true, message: 'Voucher deleted.' });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// ============================================================
// FINANCIAL REPORTS
// ============================================================

// Trial Balance / P&L / Balance Sheet data
router.get('/reports/financials', verifyAccountingToken, async (req, res) => {
    try {
        const { fromDate, toDate } = req.query;

        const query = `
      SELECT
        a.id, a.ledger_name, a.main_group, a.sub_group, a.account_type,
        a.opening_balance, a.opening_balance_type, a.opening_balance_date,
        COALESCE(SUM(CASE WHEN v.voucher_date >= $1 AND v.voucher_date <= $2 AND vl.entry_type = 'Dr' THEN vl.amount ELSE 0 END), 0) AS period_dr,
        COALESCE(SUM(CASE WHEN v.voucher_date >= $1 AND v.voucher_date <= $2 AND vl.entry_type = 'Cr' THEN vl.amount ELSE 0 END), 0) AS period_cr,
        COALESCE(SUM(CASE WHEN v.voucher_date <= $2 AND vl.entry_type = 'Dr' THEN vl.amount ELSE 0 END), 0) AS cum_dr,
        COALESCE(SUM(CASE WHEN v.voucher_date <= $2 AND vl.entry_type = 'Cr' THEN vl.amount ELSE 0 END), 0) AS cum_cr,
        COALESCE(SUM(CASE WHEN v.voucher_date < $1 AND vl.entry_type = 'Dr' THEN vl.amount ELSE 0 END), 0) AS prev_dr,
        COALESCE(SUM(CASE WHEN v.voucher_date < $1 AND vl.entry_type = 'Cr' THEN vl.amount ELSE 0 END), 0) AS prev_cr
      FROM oe_accounts a
      LEFT JOIN oe_voucher_lines vl ON a.id = vl.account_id
      LEFT JOIN oe_vouchers v ON vl.voucher_id = v.id
      GROUP BY a.id, a.ledger_name, a.main_group, a.sub_group, a.account_type, a.opening_balance, a.opening_balance_type, a.opening_balance_date
      ORDER BY a.main_group, a.sub_group, a.ledger_name
    `;

        const result = await pool.query(query, [fromDate, toDate]);

        // Calculate previous periods' cumulative earnings to roll over to Balance Sheet
        let prev_retained_earnings = 0;
        result.rows.forEach((l) => {
            if (l.main_group === 'Revenue') prev_retained_earnings += parseFloat(l.prev_cr) - parseFloat(l.prev_dr);
            if (l.main_group === 'Expenses') prev_retained_earnings -= parseFloat(l.prev_dr) - parseFloat(l.prev_cr);
        });

        const ledgers = result.rows
            .map((l) => {
                const obDateStr = l.opening_balance_date
                    ? new Date(l.opening_balance_date).toISOString().split('T')[0]
                    : null;
                const includeOb = !obDateStr || obDateStr <= toDate;
                const ob_dr = includeOb && l.opening_balance_type === 'Dr' ? parseFloat(l.opening_balance || 0) : 0;
                const ob_cr = includeOb && l.opening_balance_type === 'Cr' ? parseFloat(l.opening_balance || 0) : 0;

                // Pure Cumulative for Trial Balance (ALL accounts)
                const cum_total_dr = parseFloat(l.cum_dr) + ob_dr;
                const cum_total_cr = parseFloat(l.cum_cr) + ob_cr;
                const tb_net_dr = cum_total_dr > cum_total_cr ? cum_total_dr - cum_total_cr : 0;
                const tb_net_cr = cum_total_cr > cum_total_dr ? cum_total_cr - cum_total_dr : 0;

                // Periodic for P&L, Cumulative for Balance Sheet
                let bs_pl_dr = 0,
                    bs_pl_cr = 0;
                if (l.main_group === 'Revenue' || l.main_group === 'Expenses') {
                    bs_pl_dr = parseFloat(l.period_dr);
                    bs_pl_cr = parseFloat(l.period_cr);
                } else {
                    bs_pl_dr = cum_total_dr;
                    bs_pl_cr = cum_total_cr;
                }
                const net_dr = bs_pl_dr > bs_pl_cr ? bs_pl_dr - bs_pl_cr : 0;
                const net_cr = bs_pl_cr > bs_pl_dr ? bs_pl_cr - bs_pl_dr : 0;

                return { ...l, tb_net_dr, tb_net_cr, net_dr, net_cr };
            })
            .filter((l) => l.tb_net_dr > 0 || l.tb_net_cr > 0 || l.net_dr > 0 || l.net_cr > 0);

        // Current period P&L metrics
        let revenue = 0,
            expenses = 0;
        ledgers.forEach((l) => {
            if (l.main_group === 'Revenue') revenue += l.net_cr - l.net_dr;
            if (l.main_group === 'Expenses') expenses += l.net_dr - l.net_cr;
        });
        const netProfit = revenue - expenses;

        // Balance Sheet structural metrics
        let assets = 0,
            liabilities = 0,
            capital = 0;
        ledgers.forEach((l) => {
            if (l.main_group === 'Assets') assets += l.net_dr - l.net_cr;
            if (l.main_group === 'Liabilities') liabilities += l.net_cr - l.net_dr;
            if (l.main_group === 'Capital & Reserves') capital += l.net_cr - l.net_dr;
        });

        // The core equation balance point (Adding previous years profit to this year)
        const totalCumulativeProfit = prev_retained_earnings + netProfit;

        res.json({
            success: true,
            trial_balance: ledgers,
            profit_loss: { revenue, expenses, net_profit: netProfit },
            balance_sheet: {
                assets,
                liabilities,
                capital,
                net_profit: totalCumulativeProfit,
            },
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// Individual Ledger Statement
router.get('/reports/ledger-statement/:id', verifyAccountingToken, async (req, res) => {
    try {
        const { fromDate, toDate } = req.query;
        const accountId = req.params.id;

        // Opening balance before fromDate
        const obRes = await pool.query(
            `
      SELECT
        COALESCE(SUM(CASE WHEN vl.entry_type='Dr' THEN vl.amount ELSE 0 END),0) AS ob_dr,
        COALESCE(SUM(CASE WHEN vl.entry_type='Cr' THEN vl.amount ELSE 0 END),0) AS ob_cr
      FROM oe_voucher_lines vl
      JOIN oe_vouchers v ON vl.voucher_id = v.id
      WHERE vl.account_id = $1 AND v.voucher_date < $2`,
            [accountId, fromDate],
        );

        const accInfo = await pool.query('SELECT * FROM oe_accounts WHERE id = $1', [accountId]);
        const acc = accInfo.rows[0];
        const accObDate = acc.opening_balance_date
            ? new Date(acc.opening_balance_date).toISOString().split('T')[0]
            : null;
        const includeAccOb = !accObDate || accObDate <= toDate;
        const obDr =
            parseFloat(obRes.rows[0].ob_dr) +
            (includeAccOb && acc.opening_balance_type === 'Dr' ? parseFloat(acc.opening_balance || 0) : 0);
        const obCr =
            parseFloat(obRes.rows[0].ob_cr) +
            (includeAccOb && acc.opening_balance_type === 'Cr' ? parseFloat(acc.opening_balance || 0) : 0);

        const query = `
      SELECT
        v.voucher_no, v.voucher_date, v.voucher_type, v.narration,
        CASE WHEN vl.entry_type='Dr' THEN vl.amount ELSE 0 END AS debit,
        CASE WHEN vl.entry_type='Cr' THEN vl.amount ELSE 0 END AS credit,
        -- Opposite account name(s)
        (SELECT STRING_AGG(a2.ledger_name, ' / ')
         FROM oe_voucher_lines vl2
         JOIN oe_accounts a2 ON vl2.account_id = a2.id
         WHERE vl2.voucher_id = v.id AND vl2.account_id != $1
         AND vl2.entry_type != vl.entry_type) AS particulars
      FROM oe_voucher_lines vl
      JOIN oe_vouchers v ON vl.voucher_id = v.id
      WHERE vl.account_id = $1
        AND v.voucher_date >= $2 AND v.voucher_date <= $3
      ORDER BY v.voucher_date ASC, v.id ASC
    `;
        const result = await pool.query(query, [accountId, fromDate, toDate]);

        res.json({
            success: true,
            account: acc,
            opening: { dr: obDr, cr: obCr },
            statement: result.rows,
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// Debtors / Creditors Outstanding
router.get('/reports/outstanding/:type', verifyAccountingToken, async (req, res) => {
    try {
        // type = 'debtors' or 'creditors'
        const subGroup = req.params.type === 'debtors' ? 'Debtors' : 'Creditors';
        const query = `
      SELECT
        a.id, a.ledger_name,
        COALESCE(SUM(CASE WHEN vl.entry_type='Dr' THEN vl.amount ELSE 0 END),0) AS total_dr,
        COALESCE(SUM(CASE WHEN vl.entry_type='Cr' THEN vl.amount ELSE 0 END),0) AS total_cr,
        COALESCE(SUM(CASE WHEN vl.entry_type='Dr' THEN vl.amount ELSE -vl.amount END),0) AS balance
      FROM oe_accounts a
      LEFT JOIN oe_voucher_lines vl ON a.id = vl.account_id
      WHERE a.sub_group = $1
      GROUP BY a.id, a.ledger_name
      ORDER BY ABS(COALESCE(SUM(CASE WHEN vl.entry_type='Dr' THEN vl.amount ELSE -vl.amount END),0)) DESC
    `;
        const result = await pool.query(query, [subGroup]);
        res.json({ success: true, data: result.rows });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// GST Report
router.get('/reports/gst', verifyAccountingToken, async (req, res) => {
    try {
        const { fromDate, toDate } = req.query;
        const query = `
      SELECT
        a.ledger_name, a.account_type,
        COALESCE(SUM(CASE WHEN vl.entry_type='Dr' THEN vl.amount ELSE 0 END),0) AS total_dr,
        COALESCE(SUM(CASE WHEN vl.entry_type='Cr' THEN vl.amount ELSE 0 END),0) AS total_cr
      FROM oe_accounts a
      JOIN oe_voucher_lines vl ON a.id = vl.account_id
      JOIN oe_vouchers v ON vl.voucher_id = v.id
      WHERE a.account_type = 'gst'
        AND v.voucher_date >= $1 AND v.voucher_date <= $2
      GROUP BY a.id, a.ledger_name, a.account_type
      ORDER BY a.main_group, a.ledger_name
    `;
        const result = await pool.query(query, [fromDate, toDate]);
        res.json({ success: true, gst: result.rows });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// Audit Logs
router.get('/logs', verifyAccountingToken, async (req, res) => {
    try {
        const result = await pool.query('SELECT * FROM oe_audit_log ORDER BY created_at DESC LIMIT 500');
        res.json({ success: true, logs: result.rows });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

module.exports = router;
