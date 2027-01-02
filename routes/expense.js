const express = require('express');
const crypto = require('crypto');
const router = express.Router();
const pool = require('../config/db');
const jwt = require('jsonwebtoken');
const ExcelJS = require('exceljs');
const { verifyModuleToken } = require('../middlewares/auth');
const verifyToken = verifyModuleToken('expense');

const JWT_SECRET = process.env.JWT_SECRET;

// Isolated constant-time string comparison (anti-timing attack)
function _safeEqual(a, b) {
    if (typeof a !== 'string' || typeof b !== 'string') return false;
    const bufA = Buffer.from(a);
    const bufB = Buffer.from(b);
    if (bufA.length !== bufB.length) return false;
    return crypto.timingSafeEqual(bufA, bufB);
}

// Isolated in-memory rate limiter for /login and /delete (anti-brute-force)
const _attemptStore = new Map();
function _checkRateLimit(key, maxAttempts = 5, windowMs = 10 * 60 * 1000) {
    const now = Date.now();
    const entry = _attemptStore.get(key);
    if (!entry || now > entry.resetAt) {
        _attemptStore.set(key, { count: 1, resetAt: now + windowMs });
        return true;
    }
    if (entry.count >= maxAttempts) return false;
    entry.count += 1;
    return true;
}

function _validateEntryPayload(body) {
    const { date, particulars, ledger, type, amount } = body || {};
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) {
        return 'Invalid date format';
    }
    const numAmount = Number(amount);
    if (!Number.isFinite(numAmount) || numAmount <= 0) {
        return 'Amount must be a positive number';
    }
    const cleanPart = String(particulars || '').trim();
    if (!cleanPart || cleanPart.length > 255) {
        return 'Particulars must be between 1 and 255 characters';
    }
    if (!type || !ledger) {
        return 'Category and Source are required';
    }
    return null;
}

// 🟢 Secure Admin Login Route
router.post('/login', (req, res) => {
    const clientIp = req.ip || 'unknown';
    if (!_checkRateLimit(`login:${clientIp}`)) {
        return res.status(429).json({
            success: false,
            message: 'Too many login attempts. Try again later.',
        });
    }

    const { passcode } = req.body || {};
    const validPasscode = process.env.KLM_EXPENSE_CODE;

    if (!validPasscode || !JWT_SECRET) {
        return res.status(500).json({
            success: false,
            message: 'Server security configuration missing.',
        });
    }

    if (_safeEqual(passcode, validPasscode)) {
        _attemptStore.delete(`login:${clientIp}`);
        const token = jwt.sign({ module: 'expense', role: 'expense_admin' }, JWT_SECRET, {
            expiresIn: '12h',
        });
        res.json({ success: true, token });
    } else {
        res.status(401).json({ success: false, message: 'Invalid Passcode' });
    }
});

router.use(verifyToken);

// Isolated role check: only tokens issued by /expenses/login can access /expenses/*
router.use((req, res, next) => {
    if (!req.user || req.user.role !== 'expense_admin') {
        return res.status(403).json({ success: false, message: 'Access Denied' });
    }
    next();
});

let _catTableReady = false;
async function ensureCategoriesTable() {
    if (_catTableReady) return;
    await pool.query(`
        CREATE TABLE IF NOT EXISTS expense_categories (
            id SERIAL PRIMARY KEY,
            name VARCHAR(100) NOT NULL UNIQUE,
            prefix VARCHAR(160) DEFAULT '',
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
    `);
    _catTableReady = true;
}

// 0. Get custom categories & prefixes
router.get('/categories', async (req, res) => {
    try {
        await ensureCategoriesTable();
        const result = await pool.query('SELECT id, name, prefix FROM expense_categories ORDER BY LOWER(name) ASC');
        res.json({ success: true, categories: result.rows });
    } catch (err) {
        console.error('Categories Fetch Error:', err);
        res.status(500).json({ success: false, message: 'Failed to load categories' });
    }
});

// 0b. Add or update custom category & prefix
router.post('/categories', async (req, res) => {
    const rawName = String(req.body?.name || '').trim();
    const rawPrefix = String(req.body?.prefix || '');
    if (!rawName || rawName.length > 100) {
        return res.status(400).json({
            success: false,
            message: 'Category name must be between 1 and 100 characters',
        });
    }
    if (rawName === '__ADD_NEW__') {
        return res.status(400).json({ success: false, message: 'Invalid category name' });
    }
    if (rawPrefix.length > 160) {
        return res.status(400).json({
            success: false,
            message: 'Prefix must be 160 characters or fewer',
        });
    }
    try {
        await ensureCategoriesTable();
        const result = await pool.query(
            `INSERT INTO expense_categories (name, prefix)
             VALUES ($1, $2)
             ON CONFLICT (name) DO UPDATE SET prefix = EXCLUDED.prefix
             RETURNING id, name, prefix`,
            [rawName, rawPrefix],
        );
        res.json({ success: true, category: result.rows[0] });
    } catch (err) {
        console.error('Category Save Error:', err);
        res.status(500).json({ success: false, message: 'Failed to save category' });
    }
});

// 0c. Rename category & bulk-apply prefix across entire journal_entries table
router.post('/categories/rename-apply', async (req, res) => {
    const oldName = String(req.body?.oldName || '').trim();
    const newName = String(req.body?.newName || '').trim();
    const rawPrefix = String(req.body?.prefix || '');
    const normalizedPrefix = rawPrefix ? (/\s$/.test(rawPrefix) ? rawPrefix : `${rawPrefix} `) : '';

    if (!oldName || !newName || newName.length > 100) {
        return res.status(400).json({
            success: false,
            message: 'Category name must be between 1 and 100 characters',
        });
    }
    if (newName === '__ADD_NEW__') {
        return res.status(400).json({ success: false, message: 'Invalid category name' });
    }
    if (normalizedPrefix.length > 160) {
        return res.status(400).json({
            success: false,
            message: 'Prefix must be 160 characters or fewer',
        });
    }

    const client = await pool.connect();
    try {
        await ensureCategoriesTable();
        await client.query('BEGIN');

        if (oldName !== newName) {
            await client.query('DELETE FROM expense_categories WHERE name = $1', [oldName]);
        }
        const catRes = await client.query(
            `INSERT INTO expense_categories (name, prefix)
             VALUES ($1, $2)
             ON CONFLICT (name) DO UPDATE SET prefix = EXCLUDED.prefix
             RETURNING id, name, prefix`,
            [newName, normalizedPrefix],
        );

        let renamedCount = 0;
        if (oldName !== newName) {
            const renRes = await client.query(`UPDATE journal_entries SET entry_type = $1 WHERE entry_type = $2`, [
                newName,
                oldName,
            ]);
            renamedCount = renRes.rowCount || 0;
        }

        let prefixedCount = 0;
        if (normalizedPrefix) {
            const prefTrim = normalizedPrefix.trim().toLowerCase();
            const prefRes = await client.query(
                `UPDATE journal_entries
                 SET particulars = $1 || particulars
                 WHERE entry_type = $2
                   AND LEFT(LOWER(LTRIM(COALESCE(particulars, ''))), $3) <> $4`,
                [normalizedPrefix, newName, prefTrim.length, prefTrim],
            );
            prefixedCount = prefRes.rowCount || 0;
        }

        await client.query('COMMIT');
        res.json({
            success: true,
            category: catRes.rows[0],
            renamedCount,
            prefixedCount,
        });
    } catch (err) {
        await client.query('ROLLBACK');
        console.error('Category Rename/Apply Error:', err);
        res.status(500).json({ success: false, message: 'Failed to update category and ledger entries' });
    } finally {
        client.release();
    }
});

// 1. Get all entries
router.get('/', async (req, res) => {
    try {
        const result = await pool.query('SELECT * FROM journal_entries ORDER BY entry_date ASC, id ASC');
        res.json(result.rows);
    } catch (err) {
        res.status(500).json({ success: false, message: 'Server Error Fetching Data' });
    }
});

// 1b. Bulk Find & Replace across journal_entries (literal match, safe against regex chars)
function _escapeRegExpLiteral(str) {
    return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

router.post('/find-replace', async (req, res) => {
    const fieldMap = {
        particulars: { col: 'particulars', maxLen: 255 },
        category: { col: 'entry_type', maxLen: 100 },
        source: { col: 'ledger_head', maxLen: 100 },
    };
    const fieldKey = String(req.body?.field || '').toLowerCase();
    const spec = fieldMap[fieldKey];
    if (!spec) {
        return res.status(400).json({ success: false, message: 'Invalid field selected' });
    }

    const findText = String(req.body?.findText ?? '');
    const replaceText = String(req.body?.replaceText ?? '');
    const matchCase = Boolean(req.body?.matchCase);
    const rawIds = req.body?.ids;

    if (!findText || findText.length > spec.maxLen) {
        return res.status(400).json({ success: false, message: `Find text must be 1 to ${spec.maxLen} characters` });
    }
    if (replaceText.length > spec.maxLen) {
        return res
            .status(400)
            .json({ success: false, message: `Replace text must be ${spec.maxLen} characters or fewer` });
    }

    let filterIds = null;
    if (Array.isArray(rawIds)) {
        filterIds = rawIds.map((v) => parseInt(v, 10)).filter((n) => Number.isInteger(n) && n > 0);
        if (filterIds.length === 0) {
            return res.json({ success: true, updatedCount: 0 });
        }
    }

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const col = spec.col;
        const likeOp = matchCase ? 'LIKE' : 'ILIKE';
        const escapedPattern = `%${findText.replace(/[\\%_]/g, '\\$&')}%`;

        let selectSql = `SELECT id, ${col} AS val FROM journal_entries WHERE ${col} ${likeOp} $1 ESCAPE '\\'`;
        const params = [escapedPattern];
        if (filterIds) {
            selectSql += ` AND id = ANY($2::int[])`;
            params.push(filterIds);
        }

        const { rows } = await client.query(selectSql, params);
        const re = matchCase ? null : new RegExp(_escapeRegExpLiteral(findText), 'gi');

        let updatedCount = 0;
        let skippedCount = 0;
        for (const row of rows) {
            const orig = String(row.val ?? '');
            const nextRaw = matchCase ? orig.split(findText).join(replaceText) : orig.replace(re, () => replaceText);
            const nextVal = nextRaw.trim();
            if (nextVal === orig) continue;
            if (!nextVal || nextVal.length > spec.maxLen) {
                skippedCount += 1;
                continue;
            }
            await client.query(`UPDATE journal_entries SET ${col} = $1 WHERE id = $2`, [nextVal, row.id]);
            updatedCount += 1;
        }

        await client.query('COMMIT');
        res.json({ success: true, updatedCount, skippedCount });
    } catch (err) {
        await client.query('ROLLBACK');
        console.error('Find & Replace Error:', err);
        res.status(500).json({ success: false, message: 'Failed to apply find & replace' });
    } finally {
        client.release();
    }
});

// 2. Add New Entry
router.post('/add', async (req, res) => {
    const validationError = _validateEntryPayload(req.body);
    if (validationError) {
        return res.status(400).json({ success: false, message: validationError });
    }
    try {
        const { date, particulars, ledger, type, amount } = req.body;
        await pool.query(
            'INSERT INTO journal_entries (entry_date, particulars, ledger_head, entry_type, amount) VALUES ($1, $2, $3, $4, $5)',
            [date, String(particulars).trim(), ledger, type, Number(amount)],
        );
        res.json({ success: true, message: 'Entry Added Successfully' });
    } catch (err) {
        res.status(500).json({ success: false, message: 'Failed to add entry' });
    }
});

// 3. Update Existing Entry
router.put('/update/:id', async (req, res) => {
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({ success: false, message: 'Invalid Entry ID' });
    }
    const validationError = _validateEntryPayload(req.body);
    if (validationError) {
        return res.status(400).json({ success: false, message: validationError });
    }
    try {
        const { date, particulars, ledger, type, amount } = req.body;
        const result = await pool.query(
            'UPDATE journal_entries SET entry_date=$1, particulars=$2, ledger_head=$3, entry_type=$4, amount=$5 WHERE id=$6',
            [date, String(particulars).trim(), ledger, type, Number(amount), id],
        );
        if (result.rowCount === 0) {
            return res.status(404).json({ success: false, message: 'Entry not found' });
        }
        res.json({ success: true, message: 'Entry Updated Successfully' });
    } catch (err) {
        res.status(500).json({ success: false, message: 'Failed to update entry' });
    }
});

// 4. Secure Delete Entry with Environment Key validation
router.delete('/delete/:id', async (req, res) => {
    const clientIp = req.ip || 'unknown';
    if (!_checkRateLimit(`delete:${clientIp}`)) {
        return res.status(429).json({
            success: false,
            message: 'Too many delete attempts. Try again later.',
        });
    }
    const id = parseInt(req.params.id, 10);
    if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({ success: false, message: 'Invalid Entry ID' });
    }
    try {
        const { key } = req.body || {};
        const validKey = process.env.DELETE_KEY;
        if (!validKey) {
            return res.status(500).json({
                success: false,
                message: 'Delete key not configured on server',
            });
        }

        if (!_safeEqual(key, validKey)) {
            return res.status(401).json({ success: false, message: 'Invalid Delete Security Key' });
        }

        _attemptStore.delete(`delete:${clientIp}`);
        const result = await pool.query('DELETE FROM journal_entries WHERE id=$1', [id]);
        if (result.rowCount === 0) {
            return res.status(404).json({ success: false, message: 'Entry not found' });
        }
        res.json({ success: true, message: 'Entry Deleted Successfully' });
    } catch (err) {
        res.status(500).json({ success: false, message: 'Failed to delete entry' });
    }
});

// 5. Excel Export Route 🟢
router.get('/export-excel', async (req, res) => {
    try {
        const { from, to } = req.query;
        const dateRe = /^\d{4}-\d{2}-\d{2}$/;
        if ((from && !dateRe.test(from)) || (to && !dateRe.test(to))) {
            return res.status(400).send('Invalid date filter');
        }

        let query = 'SELECT * FROM journal_entries';
        let params = [];

        if (from && to) {
            query += ' WHERE entry_date >= $1 AND entry_date <= $2';
            params = [from, to];
        } else if (from) {
            query += ' WHERE entry_date >= $1';
            params = [from];
        } else if (to) {
            query += ' WHERE entry_date <= $1';
            params = [to];
        }

        query += ' ORDER BY entry_date ASC, id ASC';

        const result = await pool.query(query, params);

        const workbook = new ExcelJS.Workbook();
        const worksheet = workbook.addWorksheet('Expense Report');

        // 🟢 പ്രധാന മാറ്റം: Date കോളത്തിന് എക്സൽ ഫോർമാറ്റ് (numFmt) നൽകുന്നു
        worksheet.columns = [
            {
                header: 'Date',
                key: 'date',
                width: 15,
                style: { numFmt: 'dd/mm/yyyy' },
            },
            { header: 'Particulars', key: 'particulars', width: 40 },
            { header: 'Category', key: 'category', width: 25 },
            { header: 'Source', key: 'source', width: 25 },
            { header: 'Debit', key: 'debit', width: 15 },
            { header: 'Credit', key: 'credit', width: 15 },
        ];

        result.rows.forEach((row) => {
            let excelDate = null;
            if (typeof row.entry_date === 'string' && row.entry_date.trim() !== '') {
                const [yr, mo, dy] = row.entry_date.slice(0, 10).split('-').map(Number);
                if (yr && mo && dy) {
                    excelDate = new Date(Date.UTC(yr, mo - 1, dy));
                }
            } else if (row.entry_date instanceof Date && !isNaN(row.entry_date)) {
                excelDate = new Date(
                    Date.UTC(row.entry_date.getFullYear(), row.entry_date.getMonth(), row.entry_date.getDate()),
                );
            }

            const isCredit = row.entry_type === 'Opening Balance' || row.entry_type === 'Office Account';
            const numAmt = parseFloat(row.amount) || 0;

            worksheet.addRow({
                date: excelDate, // 🟢 സ്ട്രിംഗിന് പകരം ഒറിജിനൽ Date Object തന്നെ നൽകുന്നു
                particulars: row.particulars,
                category: row.entry_type,
                source: row.ledger_head,
                debit: !isCredit ? numAmt : '',
                credit: isCredit ? numAmt : '',
            });
        });

        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', 'attachment; filename=KLM_Expense_Report.xlsx');

        await workbook.xlsx.write(res);
        res.end();
    } catch (error) {
        console.error('Export Error:', error);
        res.status(500).send('Error generating Excel');
    }
});

module.exports = router;
