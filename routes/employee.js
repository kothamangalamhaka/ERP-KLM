const express = require('express');
const router = express.Router();
const pool = require('../config/db');
const jwt = require('jsonwebtoken');
const { verifyModuleToken } = require('../middlewares/auth');
const { loginLimiter } = require('../middlewares/otpSecurity');
const verifyToken = verifyModuleToken('employee_admin');

const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET || JWT_SECRET === 'fallback_secret') {
    throw new Error('CRITICAL SECURITY ERROR: JWT_SECRET must be set in .env');
}

// 🟢 Secure PIN Verification (Generates JWT Token)
router.post('/verify-pin', loginLimiter, (req, res) => {
    const { pin } = req.body;
    const validPin = process.env.EMP_PIN;

    if (validPin && pin && pin === validPin) {
        const token = jwt.sign({ module: 'employee_admin', role: 'admin_access' }, JWT_SECRET, {
            expiresIn: '12h',
        });
        res.json({ success: true, token });
    } else {
        res.status(401).json({ success: false, message: 'Invalid PIN' });
    }
});

// Apply JWT verification middleware to ALL routes below this line
router.use(verifyToken);

// Isolated role check: only tokens issued by /api/employees/verify-pin can access employee records
router.use((req, res, next) => {
    if (!req.user || req.user.role !== 'admin_access') {
        return res.status(403).json({ success: false, message: 'Access Denied: Employee admin only.' });
    }
    next();
});

// 1. Get all employees
router.get('/', async (req, res) => {
    try {
        const result = await pool.query('SELECT * FROM employee_data ORDER BY id DESC');
        res.json(result.rows);
    } catch (err) {
        console.error(err.message);
        res.status(500).send('Server Error');
    }
});

// 2. Add a new employee (Modified for Accounting Sync)
router.post('/new', async (req, res) => {
    try {
        // Added mobile_allowance here
        const { name, mobile, base_salary, shift_hours, mobile_allowance, start, end } = req.body;

        // Insert Employee
        const newEmployee = await pool.query(
            'INSERT INTO employee_data (name, mobile, base_salary, shift_hours, mobile_allowance, start_date, end_date) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *',
            [
                name,
                mobile,
                base_salary || 0,
                shift_hours || 10,
                mobile_allowance || 0, // Added to position $5
                start || null, // Moved to position $6
                end || null, // Moved to position $7
            ],
        );

        const empId = newEmployee.rows[0].id;

        // Auto-create Ledger in Accounting System
        await pool.query(
            "INSERT INTO oe_accounts (ledger_name, main_group, sub_group, is_employee, emp_id) VALUES ($1, 'Liabilities', 'Current Liabilities', TRUE, $2)",
            [`${name} - Payable`, empId],
        );

        res.status(201).json(newEmployee.rows[0]);
    } catch (err) {
        console.error(err.message);
        res.status(500).send('Server Error');
    }
});

// 3. Update an existing employee
router.put('/:id', async (req, res) => {
    try {
        const { id } = req.params;
        // Added mobile_allowance here
        const { name, mobile, base_salary, shift_hours, mobile_allowance, start, end } = req.body;
        const updateEmployee = await pool.query(
            'UPDATE employee_data SET name = $1, mobile = $2, base_salary = $3, shift_hours = $4, mobile_allowance = $5, start_date = $6, end_date = $7 WHERE id = $8',
            [
                name,
                mobile,
                base_salary || 0,
                shift_hours || 10,
                mobile_allowance || 0, // Added to position $5
                start || null, // Moved to position $6
                end || null, // Moved to position $7
                id, // Moved to position $8
            ],
        );
        res.json(updateEmployee.rows[0]);
    } catch (err) {
        console.error(err.message);
        res.status(500).send('Server Error');
    }
});

// ================= MONTHLY LOCK ================= //
// Lock set on the staff salary sheet (monthly_payroll_summary.is_locked)
async function isMonthLocked(date) {
    const r = await pool.query('SELECT 1 FROM monthly_payroll_summary WHERE month_year = $1 AND is_locked = true', [
        String(date).slice(0, 7),
    ]);
    return r.rows.length > 0;
}

const sendLocked = (res) =>
    res.status(423).json({ success: false, message: 'This month is locked and cannot be edited.' });

router.get('/locked-months', async (req, res) => {
    try {
        const r = await pool.query('SELECT month_year FROM monthly_payroll_summary WHERE is_locked = true');
        res.json(r.rows.map((x) => x.month_year));
    } catch (err) {
        console.error(err.message);
        res.status(500).send('Server Error');
    }
});

// 4. Get attendance logs
router.get('/logs', async (req, res) => {
    try {
        const { empId, from, to } = req.query;
        const result = await pool.query(
            `SELECT * FROM attendance_logs 
             WHERE emp_id = $1 AND log_date >= $2 AND log_date <= $3 
             ORDER BY log_date ASC`,
            [empId, from, to],
        );
        res.json(result.rows);
    } catch (err) {
        console.error(err.message);
        res.status(500).send('Server Error');
    }
});

// 5. Save or Update Daily Log (Fixed Race Condition with UPSERT)
router.post('/logs/save', async (req, res) => {
    try {
        const {
            emp_id,
            log_date,
            day_name,
            shift_start,
            shift_end,
            absent,
            break_start,
            break_end,
            remarks,
            break_hr,
            shift_hr,
            worked_hr,
            normal_hr,
            ot_hr,
        } = req.body;

        if (await isMonthLocked(log_date)) return sendLocked(res);

        const query = `
            INSERT INTO attendance_logs (emp_id, log_date, day_name, shift_start, shift_end, absent, break_start, break_end, remarks, break_hr, shift_hr, worked_hr, normal_hr, ot_hr) 
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
            ON CONFLICT (emp_id, log_date) 
            DO UPDATE SET 
                shift_start = EXCLUDED.shift_start, 
                shift_end = EXCLUDED.shift_end, 
                absent = EXCLUDED.absent, 
                break_start = EXCLUDED.break_start, 
                break_end = EXCLUDED.break_end, 
                remarks = EXCLUDED.remarks, 
                break_hr = EXCLUDED.break_hr, 
                shift_hr = EXCLUDED.shift_hr, 
                worked_hr = EXCLUDED.worked_hr, 
                normal_hr = EXCLUDED.normal_hr, 
                ot_hr = EXCLUDED.ot_hr
        `;

        await pool.query(query, [
            emp_id,
            log_date,
            day_name,
            shift_start,
            shift_end,
            absent,
            break_start,
            break_end,
            remarks,
            break_hr,
            shift_hr,
            worked_hr,
            normal_hr,
            ot_hr,
        ]);

        res.json({ success: true });
    } catch (err) {
        console.error(err.message);
        res.status(500).send('Server Error');
    }
});

// ================= EXPENSES APIs ================= //

// 6. Get expenses for an employee within date range
router.get('/expenses', async (req, res) => {
    try {
        const { empId, from, to } = req.query;
        const result = await pool.query(
            `SELECT * FROM employee_expenses 
             WHERE emp_id = $1 AND exp_date >= $2 AND exp_date <= $3 
             ORDER BY exp_date ASC`,
            [empId, from, to],
        );
        res.json(result.rows);
    } catch (err) {
        console.error(err.message);
        res.status(500).send('Server Error');
    }
});

// 7. Save a new expense
router.post('/expenses/save', async (req, res) => {
    try {
        const { emp_id, exp_date, description, amount } = req.body;
        if (await isMonthLocked(exp_date)) return sendLocked(res);
        const newExp = await pool.query(
            `INSERT INTO employee_expenses (emp_id, exp_date, description, amount) 
             VALUES ($1, $2, $3, $4) RETURNING *`,
            [emp_id, exp_date, description, amount],
        );
        res.json({ success: true, expense: newExp.rows[0] });
    } catch (err) {
        console.error(err.message);
        res.status(500).send('Server Error');
    }
});

// 8. Delete an expense
router.delete('/expenses/:id', async (req, res) => {
    try {
        const { id } = req.params;
        const cur = await pool.query('SELECT exp_date::text AS d FROM employee_expenses WHERE id = $1', [id]);
        if (cur.rows.length && (await isMonthLocked(cur.rows[0].d))) return sendLocked(res);
        await pool.query('DELETE FROM employee_expenses WHERE id = $1', [id]);
        res.json({ success: true });
    } catch (err) {
        console.error(err.message);
        res.status(500).send('Server Error');
    }
});

// 9. Update an expense (NEWLY ADDED)
router.put('/expenses/:id', async (req, res) => {
    try {
        const { id } = req.params;
        const { description, amount } = req.body;
        const cur = await pool.query('SELECT exp_date::text AS d FROM employee_expenses WHERE id = $1', [id]);
        if (cur.rows.length && (await isMonthLocked(cur.rows[0].d))) return sendLocked(res);
        await pool.query('UPDATE employee_expenses SET description = $1, amount = $2 WHERE id = $3', [
            description,
            amount,
            id,
        ]);
        res.json({ success: true });
    } catch (err) {
        console.error(err.message);
        res.status(500).send('Server Error');
    }
});

// 10. Get Employee Salary History
router.get('/:id/salary-history', async (req, res) => {
    try {
        const { id } = req.params;
        const result = await pool.query(
            'SELECT * FROM employee_salary_history WHERE emp_id = $1 ORDER BY start_date DESC',
            [id],
        );
        res.json(result.rows);
    } catch (err) {
        console.error(err.message);
        res.status(500).send('Server Error');
    }
});

// 11. Add Salary Hike (Auto-closes previous record)
router.post('/:id/salary-history', async (req, res) => {
    try {
        const { id } = req.params;
        const { base_salary, start_date } = req.body;

        // Previous active salary close cheyyunnu (start_date - 1 day)
        await pool.query(
            `UPDATE employee_salary_history 
       SET end_date = ($2::date - INTERVAL '1 day') 
       WHERE emp_id = $1 AND (end_date IS NULL OR end_date >= $2::date)`,
            [id, start_date],
        );

        // Puthiya record insert cheyyunnu
        const newHike = await pool.query(
            'INSERT INTO employee_salary_history (emp_id, base_salary, start_date) VALUES ($1, $2, $3) RETURNING *',
            [id, base_salary, start_date],
        );

        // employee_data table-il current base_salary update cheyyunnu
        await pool.query('UPDATE employee_data SET base_salary = $1 WHERE id = $2', [base_salary, id]);

        res.status(201).json(newHike.rows[0]);
    } catch (err) {
        console.error(err.message);
        res.status(500).send('Server Error');
    }
});

// 12. Delete a Salary Hike Record
router.delete('/salary-history/:id', async (req, res) => {
    try {
        const { id } = req.params;
        await pool.query('DELETE FROM employee_salary_history WHERE id = $1', [id]);
        res.json({ success: true });
    } catch (err) {
        console.error(err.message);
        res.status(500).send('Server Error');
    }
});

module.exports = router;