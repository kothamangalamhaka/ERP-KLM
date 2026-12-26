const express = require('express');
const router = express.Router();
const pool = require('../config/db');
const jwt = require('jsonwebtoken');
const nodemailer = require('nodemailer');
const { verifyModuleToken } = require('../middlewares/auth');
const {
    generateSecureOtp,
    safeOtpMatch,
    resetOtpAttempts,
    registerFailedOtpAttempt,
    otpRequestLimiter,
    otpVerifyLimiter,
    loginLimiter,
} = require('../middlewares/otpSecurity');
const verifyToken = verifyModuleToken('klm_payroll');

const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET || JWT_SECRET === 'fallback_secret') {
    throw new Error('CRITICAL SECURITY ERROR: JWT_SECRET must be set in .env');
}

// In-memory OTP storage
let activeOtpStore = { otp: null, expiresAt: 0 };

router.post('/verify-pin', loginLimiter, (req, res) => {
    const { pin } = req.body;
    const validPin = process.env.SAL_PIN;

    if (pin && pin === validPin) {
        const token = jwt.sign({ module: 'klm_payroll', role: 'salary_admin' }, JWT_SECRET, {
            expiresIn: '12h',
        });
        res.json({ success: true, token });
    } else {
        res.status(401).json({ success: false, message: 'Invalid Salary PIN' });
    }
});

function isValidDescriptor(arr) {
    return (
        Array.isArray(arr) &&
        arr.length === 128 &&
        arr.every((v) => typeof v === 'number' && Number.isFinite(v))
    );
}

// Public unlock: compares live face ONLY against descriptor saved in PostgreSQL
router.post('/face-unlock', async (req, res) => {
    try {
        const { liveDescriptor } = req.body || {};
        if (!isValidDescriptor(liveDescriptor)) {
            return res.status(400).json({ success: false, message: 'Invalid face data.' });
        }

        const dbRes = await pool.query(
            `SELECT descriptor FROM salary_face_profiles WHERE profile_key = 'salary_admin' LIMIT 1`,
        );
        if (dbRes.rows.length === 0) {
            return res.status(404).json({
                success: false,
                message: 'No face enrolled on server. Unlock with PIN and enable Face Unlock.',
            });
        }

        const enrolled = dbRes.rows[0].descriptor;
        if (!isValidDescriptor(enrolled)) {
            return res.status(500).json({ success: false, message: 'Stored face profile invalid.' });
        }

        let sumSq = 0;
        for (let i = 0; i < 128; i++) {
            const diff = liveDescriptor[i] - enrolled[i];
            sumSq += diff * diff;
        }
        const distance = Math.sqrt(sumSq);
        if (distance > 0.48) {
            return res.status(401).json({ success: false, message: 'Face does not match enrolled user!' });
        }

        const token = jwt.sign({ module: 'klm_payroll', role: 'salary_admin' }, JWT_SECRET, {
            expiresIn: '12h',
        });
        return res.json({ success: true, token });
    } catch (err) {
        console.error('[Payroll Face Unlock] Error:', err.message);
        return res.status(500).json({ success: false, message: 'Face verification failed.' });
    }
});

router.use(verifyToken);

// Isolated role check: only salary_admin tokens can access payroll data & face enrollment
router.use((req, res, next) => {
    if (!req.user || req.user.role !== 'salary_admin') {
        return res.status(403).json({ success: false, message: 'Access Denied: Salary admin only.' });
    }
    next();
});

// Protected: requires active Salary PIN/JWT session to enroll or disable face
router.post('/face-enroll', async (req, res) => {
    try {
        const { descriptor } = req.body || {};
        if (!isValidDescriptor(descriptor)) {
            return res.status(400).json({ success: false, message: 'Invalid face descriptor.' });
        }
        await pool.query(
            `INSERT INTO salary_face_profiles (profile_key, descriptor, updated_at)
             VALUES ('salary_admin', $1::jsonb, CURRENT_TIMESTAMP)
             ON CONFLICT (profile_key)
             DO UPDATE SET descriptor = EXCLUDED.descriptor, updated_at = CURRENT_TIMESTAMP`,
            [JSON.stringify(descriptor)],
        );
        return res.json({ success: true, message: 'Face enrolled securely on server.' });
    } catch (err) {
        console.error('[Payroll Face Enroll] Error:', err.message);
        return res.status(500).json({ success: false, message: 'Failed to save face profile.' });
    }
});

router.post('/face-disable', async (req, res) => {
    try {
        await pool.query(`DELETE FROM salary_face_profiles WHERE profile_key = 'salary_admin'`);
        return res.json({ success: true, message: 'Face unlock disabled.' });
    } catch (err) {
        console.error('[Payroll Face Disable] Error:', err.message);
        return res.status(500).json({ success: false, message: 'Failed to disable face unlock.' });
    }
});

// 🟢 Recurring Expenses CRUD APIs
router.get('/recurring-expenses', async (req, res) => {
    try {
        const result = await pool.query('SELECT * FROM recurring_expenses ORDER BY id ASC');
        res.json({ success: true, data: result.rows });
    } catch (err) {
        res.status(500).json({ success: false, message: 'Failed to fetch recurring expenses' });
    }
});

router.post('/recurring-expenses/save', async (req, res) => {
    try {
        const { id, expense_head, description, amount, start_month, end_month } = req.body;
        if (!expense_head || !description || !start_month) {
            return res.status(400).json({ success: false, message: 'Missing required fields' });
        }
        const endVal = end_month && end_month.trim() !== '' ? end_month.trim() : null;

        if (id) {
            await pool.query(
                `UPDATE recurring_expenses SET expense_head = $1, description = $2, amount = $3, start_month = $4, end_month = $5 WHERE id = $6`,
                [expense_head, description.trim(), amount || 0, start_month.trim(), endVal, id],
            );
        } else {
            await pool.query(
                `INSERT INTO recurring_expenses (expense_head, description, amount, start_month, end_month) VALUES ($1, $2, $3, $4, $5)`,
                [expense_head, description.trim(), amount || 0, start_month.trim(), endVal],
            );
        }
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ success: false, message: 'Failed to save recurring expense' });
    }
});

router.delete('/recurring-expenses/:id', async (req, res) => {
    try {
        const { id } = req.params;
        await pool.query('DELETE FROM recurring_expenses WHERE id = $1', [id]);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ success: false, message: 'Failed to delete recurring expense' });
    }
});

// Send OTP to unlock
router.post('/send-unlock-otp', otpRequestLimiter, async (req, res) => {
    try {
        const targetEmail = process.env.KLM_STAFF_PAY_ROLL;
        if (!targetEmail) {
            return res.status(400).json({
                success: false,
                message: 'KLM_STAFF_PAY_ROLL email is not configured in .env',
            });
        }

        const otp = generateSecureOtp();
        activeOtpStore = {
            otp: otp,
            expiresAt: Date.now() + 5 * 60 * 1000, // 5 minutes validity
        };
        resetOtpAttempts('klm_emp_payroll');

        const transporter = nodemailer.createTransport({
            service: 'gmail',
            auth: {
                user: process.env.EMAIL_USER || targetEmail,
                pass: process.env.EMAIL_PASS,
            },
        });

        await transporter.sendMail({
            from: `"Payroll Security" <${process.env.EMAIL_USER || targetEmail}>`,
            to: targetEmail,
            subject: 'Security OTP to Unlock Payroll Sheet',
            text: `Your 6-digit OTP to unlock the payroll sheet is: ${otp}. It will expire in 5 minutes.`,
        });

        res.json({ success: true, message: `OTP sent to ${targetEmail}` });
    } catch (err) {
        console.error('OTP Send Error:', err);
        res.status(500).json({ success: false, message: 'Failed to send OTP email' });
    }
});

// Verify OTP to unlock
router.post('/verify-unlock-otp', otpVerifyLimiter, async (req, res) => {
    try {
        const { otp, month_year } = req.body;
        if (!activeOtpStore.otp || Date.now() > activeOtpStore.expiresAt) {
            activeOtpStore = { otp: null, expiresAt: 0 };
            resetOtpAttempts('klm_emp_payroll');
            return res.status(400).json({ success: false, message: 'OTP expired. Request a new one.' });
        }
        if (!safeOtpMatch(activeOtpStore.otp, otp)) {
            const { exceeded, remaining } = registerFailedOtpAttempt('klm_emp_payroll');
            if (exceeded) {
                activeOtpStore = { otp: null, expiresAt: 0 };
                return res.status(429).json({
                    success: false,
                    message: 'Too many invalid OTP attempts. OTP cancelled. Request a new one.',
                });
            }
            return res.status(400).json({
                success: false,
                message: `Invalid OTP. ${remaining} attempt(s) remaining.`,
            });
        }

        activeOtpStore = { otp: null, expiresAt: 0 };
        resetOtpAttempts('klm_emp_payroll');
        if (month_year) {
            await pool.query(
                `UPDATE monthly_payroll_summary SET is_locked = false, updated_at = NOW() WHERE month_year = $1`,
                [month_year],
            );
        }

        res.json({ success: true, message: 'Unlocked successfully' });
    } catch (err) {
        console.error(err);
        res.status(500).json({ success: false, message: 'Unlock operation failed' });
    }
});

// Toggle Direct Lock
router.post('/toggle-lock', async (req, res) => {
    try {
        const { month_year, lock } = req.body;
        await pool.query(
            `INSERT INTO monthly_payroll_summary (month_year, is_locked, updated_at) 
       VALUES ($1, $2, NOW()) 
       ON CONFLICT (month_year) 
       DO UPDATE SET is_locked = EXCLUDED.is_locked, updated_at = NOW()`,
            [month_year, lock],
        );
        res.json({ success: true, is_locked: lock });
    } catch (err) {
        console.error(err);
        res.status(500).json({ success: false, message: 'Failed to update lock status' });
    }
});

function getNonFridayDaysCount(year, monthIndex) {
    const totalDays = new Date(year, monthIndex + 1, 0).getDate();
    let workingDays = 0;
    for (let day = 1; day <= totalDays; day++) {
        const d = new Date(year, monthIndex, day);
        if (d.getDay() !== 5) workingDays++;
    }
    return { totalDays, workingDays };
}

router.get('/data', async (req, res) => {
    try {
        const { month } = req.query;
        if (!month) return res.status(400).json({ error: 'Month is required' });

        const [yearStr, monthStr] = month.split('-');
        const year = parseInt(yearStr);
        const monthIndex = parseInt(monthStr) - 1;
        const isJuneOrLater = year > 2026 || (year === 2026 && monthIndex >= 5);

        const { totalDays, workingDays } = getNonFridayDaysCount(year, monthIndex);
        const startDateStr = `${yearStr}-${monthStr.padStart(2, '0')}-01`;
        const endDateStr = `${yearStr}-${monthStr.padStart(2, '0')}-${String(totalDays).padStart(2, '0')}`;

        const empQuery = `SELECT id, name, mobile, base_salary, shift_hours, mobile_allowance, start_date, end_date FROM employee_data WHERE (start_date IS NULL OR start_date <= $1) AND (end_date IS NULL OR end_date >= $2) ORDER BY id ASC`;
        const empResult = await pool.query(empQuery, [endDateStr, startDateStr]);
        const employees = empResult.rows;

        const staffPayrollList = [];

        for (const emp of employees) {
            const shiftHrs = parseFloat(emp.shift_hours) || 10;
            const histSalRes = await pool.query(
                `SELECT base_salary FROM employee_salary_history 
         WHERE emp_id = $1 AND start_date <= $2 AND (end_date IS NULL OR end_date >= $3) 
         ORDER BY start_date DESC LIMIT 1`,
                [emp.id, endDateStr, startDateStr],
            );
            const baseSalary =
                histSalRes.rows.length > 0
                    ? parseFloat(histSalRes.rows[0].base_salary)
                    : parseFloat(emp.base_salary) || 0;
            const effectiveWorkingDays = Math.min(workingDays, 26);
            const divisorHours = effectiveWorkingDays * shiftHrs;
            const hourlyRate = divisorHours > 0 ? baseSalary / divisorHours : 0;

            const logsRes = await pool.query(
                `SELECT SUM(COALESCE(normal_hr, 0)) as total_normal, SUM(COALESCE(ot_hr, 0)) as total_ot FROM attendance_logs WHERE emp_id = $1 AND log_date >= $2 AND log_date <= $3`,
                [emp.id, startDateStr, endDateStr],
            );

            const totalNormalHr = parseFloat(logsRes.rows[0]?.total_normal) || 0;
            const totalOtHr = parseFloat(logsRes.rows[0]?.total_ot) || 0;

            staffPayrollList.push({
                id: emp.id,
                name: emp.name,
                base_salary: baseSalary,
                shift_hours: shiftHrs,
                mobile_allowance: parseFloat(emp.mobile_allowance) || 0,
                hourly_rate: hourlyRate,
                normal_hr: totalNormalHr,
                ot_hr: totalOtHr,
                basic_earned: totalNormalHr * hourlyRate,
                ot_earned: totalOtHr * hourlyRate,
            });
        }

        const summaryRes = await pool.query(`SELECT * FROM monthly_payroll_summary WHERE month_year = $1`, [month]);
        let summary = summaryRes.rows[0];

        // Always fetch the latest previous month's closing balance dynamically
        const prevDate = new Date(year, monthIndex - 1, 1);
        const prevMonthStr = `${prevDate.getFullYear()}-${String(prevDate.getMonth() + 1).padStart(2, '0')}`;
        const prevSummaryRes = await pool.query(
            `SELECT closing_balance, upcoming_expenses FROM monthly_payroll_summary WHERE month_year = $1`,
            [prevMonthStr],
        );

        let dynamicPrevClosing = 0;
        let prevUpcomingExp = [];

        if (prevSummaryRes.rows.length > 0) {
            dynamicPrevClosing = parseFloat(prevSummaryRes.rows[0].closing_balance) || 0;
            prevUpcomingExp = prevSummaryRes.rows[0].upcoming_expenses || [];
        }

        // Filter out GST Filing from previous upcoming as GST is handled separately per month
        const customPrevUpcomingExp = prevUpcomingExp.filter((ex) => !ex.desc.includes('GST Filing'));

        if (!summary) {
            const recRes = await pool.query(
                `SELECT * FROM recurring_expenses WHERE start_month <= $1 AND (end_month IS NULL OR end_month >= $1) ORDER BY id ASC`,
                [month],
            );
            const recList = recRes.rows;

            const nextMonthDate = new Date(year, monthIndex + 1, 1);
            const nextMonthShort = nextMonthDate.toLocaleString('en-US', {
                month: 'short',
            });
            const nextYearShort = String(nextMonthDate.getFullYear()).slice(-2);

            let curExpenses = [];
            let othExpenses = [];
            let upExpenses = [];

            recList.forEach((item) => {
                let desc = item.description;
                if (item.expense_head === 'upcoming' && desc.toLowerCase().includes('haritha karma sena')) {
                    desc = `Haritha Karma Sena ${nextMonthShort}-${nextYearShort}`;
                }
                const expObj = {
                    desc: desc,
                    amt: parseFloat(item.amount) || 0,
                    fixed: false,
                };
                if (item.expense_head === 'current') curExpenses.push(expObj);
                else if (item.expense_head === 'other') othExpenses.push(expObj);
                else if (item.expense_head === 'upcoming') upExpenses.push(expObj);
            });

            // Add previous upcoming custom expenses into current period
            customPrevUpcomingExp.forEach((pExp) => {
                if (!curExpenses.some((c) => c.desc.trim().toLowerCase() === pExp.desc.trim().toLowerCase())) {
                    curExpenses.push({ desc: pExp.desc, amt: pExp.amt, fixed: false });
                }
            });

            summary = {
                is_locked: false,
                cash_in_hand_cf: dynamicPrevClosing,
                cash_from_ajil: 0,
                staff_adjustments: {},
                current_expenses: curExpenses,
                other_expenses: othExpenses,
                upcoming_expenses: upExpenses,
            };
        } else {
            // If month is not May 2026 (starting month), keep Opening Balance strictly synced
            if (!(year === 2026 && monthIndex === 4)) {
                summary.cash_in_hand_cf = dynamicPrevClosing;
            }

            // Dynamically sync previous upcoming expenses into existing current_expenses if not locked
            if (!summary.is_locked) {
                let curExpenses = summary.current_expenses || [];
                let updated = false;

                customPrevUpcomingExp.forEach((pExp) => {
                    const existingIdx = curExpenses.findIndex(
                        (c) => c.desc.trim().toLowerCase() === pExp.desc.trim().toLowerCase(),
                    );
                    if (existingIdx === -1) {
                        // If item does not exist, append it
                        curExpenses.push({ desc: pExp.desc, amt: pExp.amt, fixed: false });
                        updated = true;
                    } else if (curExpenses[existingIdx].amt !== pExp.amt) {
                        // Update amount if previous month upcoming amount was modified
                        curExpenses[existingIdx].amt = pExp.amt;
                        updated = true;
                    }
                });

                summary.current_expenses = curExpenses;
            }
        }

        res.json({
            month: month,
            working_days: workingDays,
            staff: staffPayrollList,
            summary: summary,
        });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Failed to fetch payroll data' });
    }
});

router.post('/save-summary', async (req, res) => {
    try {
        const {
            month_year,
            cash_in_hand_cf,
            cash_from_ajil,
            cash_from_ajil_details,
            staff_adjustments,
            current_expenses,
            other_expenses,
            upcoming_expenses,
            closing_balance,
        } = req.body;

        // Check if sheet is locked
        const checkLock = await pool.query(`SELECT is_locked FROM monthly_payroll_summary WHERE month_year = $1`, [
            month_year,
        ]);
        if (checkLock.rows.length > 0 && checkLock.rows[0].is_locked) {
            return res.status(403).json({ error: 'This month is locked and cannot be edited.' });
        }

        const query = `
      INSERT INTO monthly_payroll_summary (month_year, cash_in_hand_cf, cash_from_ajil, cash_from_ajil_details, staff_adjustments, current_expenses, other_expenses, upcoming_expenses, closing_balance, updated_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW())
      ON CONFLICT (month_year)
      DO UPDATE SET
        cash_in_hand_cf = EXCLUDED.cash_in_hand_cf,
        cash_from_ajil = EXCLUDED.cash_from_ajil,
        cash_from_ajil_details = EXCLUDED.cash_from_ajil_details,
        staff_adjustments = EXCLUDED.staff_adjustments,
        current_expenses = EXCLUDED.current_expenses,
        other_expenses = EXCLUDED.other_expenses,
        upcoming_expenses = EXCLUDED.upcoming_expenses,
        closing_balance = EXCLUDED.closing_balance,
        updated_at = NOW()
      RETURNING *;
    `;

        const result = await pool.query(query, [
            month_year,
            cash_in_hand_cf || 0,
            cash_from_ajil || 0,
            JSON.stringify(cash_from_ajil_details || []),
            JSON.stringify(staff_adjustments || {}),
            JSON.stringify(current_expenses || []),
            JSON.stringify(other_expenses || []),
            JSON.stringify(upcoming_expenses || []),
            closing_balance || 0,
        ]);

        res.json({ success: true, data: result.rows[0] });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Failed to save summary' });
    }
});

module.exports = router;
