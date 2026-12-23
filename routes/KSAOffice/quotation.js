const express = require('express');
const router = express.Router();
const pool = require('../../config/db');

// 1. Next Quotation number per company
router.get('/api/next-no', async (req, res) => {
    const { company_id } = req.query;
    const year = new Date().getFullYear();
    let prefix = `QT-${year}-`;

    try {
        if (company_id) {
            const compRes = await pool.query(
                'SELECT short_code FROM e_invoice_companies WHERE id = $1',
                [company_id]
            );
            const code = (compRes.rows[0]?.short_code || '').trim().toUpperCase();
            if (code) prefix = `QT-${code}-${year}-`;
        }

        const result = await pool.query(
            `SELECT MAX(CAST(SUBSTRING(qt_no FROM '[0-9]+$') AS INTEGER)) AS max_seq
             FROM quotations
             WHERE qt_no LIKE $1`,
            [`${prefix}%`]
        );
        const nextSeq = (result.rows[0]?.max_seq || 0) + 1;
        res.json({ success: true, qt_no: `${prefix}${String(nextSeq).padStart(4, '0')}` });
    } catch (err) {
        console.error('QT next-no error:', err);
        res.status(500).json({ success: false, message: 'Failed to generate Quotation number' });
    }
});

// 2. Check duplicate Quotation number
router.get('/api/check-no', async (req, res) => {
    const rawNo = String(req.query.qt_no || '').trim().toUpperCase();
    const excludeId = req.query.exclude_id ? Number(req.query.exclude_id) : null;
    if (!rawNo) return res.json({ success: true, exists: false });

    try {
        const result = excludeId
            ? await pool.query('SELECT id FROM quotations WHERE UPPER(qt_no) = $1 AND id <> $2 LIMIT 1', [rawNo, excludeId])
            : await pool.query('SELECT id FROM quotations WHERE UPPER(qt_no) = $1 LIMIT 1', [rawNo]);
        res.json({ success: true, exists: result.rows.length > 0 });
    } catch (err) {
        console.error('QT check-no error:', err);
        res.status(500).json({ success: false, message: 'Failed to check Quotation number' });
    }
});

// 3. Save or update Quotation (multi-user overlap protection)
router.post('/api/save', async (req, res) => {
    const {
        id, company_id, qt_no: rawQtNo, qt_date, valid_until,
        customer_name, customer_attn, customer_email, customer_phone, customer_address,
        project_name, project_location, subject,
        items, subtotal, discount, vat_enabled, vat_rate, vat_amount, grand_total,
        terms, notes, sender_name, sender_email, sender_phone
    } = req.body;

    if (!company_id) {
        return res.status(400).json({ success: false, message: 'Company is required' });
    }

    const customNo = String(rawQtNo || '').trim().toUpperCase();
    const cleanCustomNo = customNo && customNo !== 'QT-DRAFT' ? customNo : '';

    try {
        if (id) {
            if (cleanCustomNo) {
                const dup = await pool.query(
                    'SELECT id FROM quotations WHERE UPPER(qt_no) = $1 AND id <> $2 LIMIT 1',
                    [cleanCustomNo, id]
                );
                if (dup.rows.length > 0) {
                    return res.status(409).json({
                        success: false,
                        duplicate: true,
                        message: `Quotation No "${cleanCustomNo}" is already reserved/used. Please use a different number.`
                    });
                }
            }

            const result = await pool.query(
                `UPDATE quotations SET
                    company_id = $1,
                    qt_no = COALESCE(NULLIF($2, ''), qt_no),
                    qt_date = $3, valid_until = $4,
                    customer_name = $5, customer_attn = $6, customer_email = $7,
                    customer_phone = $8, customer_address = $9,
                    project_name = $10, project_location = $11, subject = $12,
                    items = $13::jsonb, subtotal = $14, discount = $15,
                    vat_enabled = $16, vat_rate = $17, vat_amount = $18, grand_total = $19,
                    terms = $20::jsonb, notes = $21,
                    sender_name = $22, sender_email = $23, sender_phone = $24,
                    updated_at = CURRENT_TIMESTAMP
                 WHERE id = $25
                 RETURNING id, qt_no`,
                [
                    company_id, cleanCustomNo, qt_date || new Date(), valid_until || null,
                    customer_name || '', customer_attn || '', customer_email || '',
                    customer_phone || '', customer_address || '',
                    project_name || '', project_location || '', subject || '',
                    JSON.stringify(items || []), Number(subtotal || 0), Number(discount || 0),
                    Boolean(vat_enabled), Number(vat_rate || 15), Number(vat_amount || 0), Number(grand_total || 0),
                    JSON.stringify(terms || []), notes || '',
                    sender_name || '', sender_email || '', sender_phone || '',
                    id
                ]
            );
            if (!result.rows.length) {
                return res.status(404).json({ success: false, message: 'Quotation not found' });
            }
            return res.json({ success: true, id: result.rows[0].id, qt_no: result.rows[0].qt_no });
        }

        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            await client.query('SELECT pg_advisory_xact_lock(9842104)');

            let finalQtNo = cleanCustomNo;
            if (finalQtNo) {
                const dup = await client.query(
                    'SELECT id FROM quotations WHERE UPPER(qt_no) = $1 LIMIT 1',
                    [finalQtNo]
                );
                if (dup.rows.length > 0) {
                    await client.query('ROLLBACK');
                    return res.status(409).json({
                        success: false,
                        duplicate: true,
                        message: `Quotation No "${finalQtNo}" is already reserved/used. Please choose another number.`
                    });
                }
            } else {
                const year = new Date().getFullYear();
                const compRes = await client.query(
                    'SELECT short_code FROM e_invoice_companies WHERE id = $1',
                    [company_id]
                );
                const code = (compRes.rows[0]?.short_code || '').trim().toUpperCase();
                const prefix = code ? `QT-${code}-${year}-` : `QT-${year}-`;

                const seqRes = await client.query(
                    `SELECT MAX(CAST(SUBSTRING(qt_no FROM '[0-9]+$') AS INTEGER)) AS max_seq
                     FROM quotations
                     WHERE qt_no LIKE $1`,
                    [`${prefix}%`]
                );
                const nextSeq = (seqRes.rows[0]?.max_seq || 0) + 1;
                finalQtNo = `${prefix}${String(nextSeq).padStart(4, '0')}`;
            }

            const insertRes = await client.query(
                `INSERT INTO quotations (
                    company_id, qt_no, qt_date, valid_until,
                    customer_name, customer_attn, customer_email, customer_phone, customer_address,
                    project_name, project_location, subject,
                    items, subtotal, discount, vat_enabled, vat_rate, vat_amount, grand_total,
                    terms, notes, sender_name, sender_email, sender_phone, created_by
                ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14,$15,$16,$17,$18,$19,$20::jsonb,$21,$22,$23,$24,$25)
                RETURNING id, qt_no`,
                [
                    company_id, finalQtNo, qt_date || new Date(), valid_until || null,
                    customer_name || '', customer_attn || '', customer_email || '',
                    customer_phone || '', customer_address || '',
                    project_name || '', project_location || '', subject || '',
                    JSON.stringify(items || []), Number(subtotal || 0), Number(discount || 0),
                    Boolean(vat_enabled), Number(vat_rate || 15), Number(vat_amount || 0), Number(grand_total || 0),
                    JSON.stringify(terms || []), notes || '',
                    sender_name || '', sender_email || '', sender_phone || '',
                    req.user?.id || null
                ]
            );
            await client.query('COMMIT');
            res.json({ success: true, id: insertRes.rows[0].id, qt_no: insertRes.rows[0].qt_no });
        } catch (e) {
            await client.query('ROLLBACK');
            if (e.code === '23505') {
                return res.status(409).json({
                    success: false,
                    duplicate: true,
                    message: `Quotation No "${cleanCustomNo || 'selected'}" is already reserved/used.`
                });
            }
            throw e;
        } finally {
            client.release();
        }
    } catch (err) {
        if (err.code === '23505') {
            return res.status(409).json({
                success: false,
                duplicate: true,
                message: `Quotation No "${cleanCustomNo || 'selected'}" is already reserved/used.`
            });
        }
        console.error('QT save error:', err);
        res.status(500).json({ success: false, message: 'Failed to save Quotation' });
    }
});

// 4. List all Quotations
router.get('/api/list', async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT q.id, q.qt_no, q.qt_date, q.valid_until, q.customer_name,
                    q.project_name, q.project_location, q.grand_total, q.company_id,
                    c.company_name_en, c.short_code
             FROM quotations q
             LEFT JOIN e_invoice_companies c ON c.id = q.company_id
             ORDER BY q.id DESC`
        );
        res.json({ success: true, quotations: result.rows });
    } catch (err) {
        console.error('QT list error:', err);
        res.status(500).json({ success: false, message: 'Failed to load Quotations' });
    }
});

// 5. Get single Quotation
router.get('/api/:id', async (req, res) => {
    try {
        const result = await pool.query('SELECT * FROM quotations WHERE id = $1', [req.params.id]);
        if (!result.rows.length) {
            return res.status(404).json({ success: false, message: 'Quotation not found' });
        }
        res.json({ success: true, quotation: result.rows[0] });
    } catch (err) {
        console.error('QT get error:', err);
        res.status(500).json({ success: false, message: 'Failed to load Quotation' });
    }
});

// 6. Delete Quotation
router.delete('/api/:id', async (req, res) => {
    try {
        const result = await pool.query(
            'DELETE FROM quotations WHERE id = $1 RETURNING id, qt_no',
            [req.params.id]
        );
        if (!result.rows.length) {
            return res.status(404).json({ success: false, message: 'Quotation not found' });
        }
        res.json({ success: true, deleted: result.rows[0] });
    } catch (err) {
        console.error('QT delete error:', err);
        res.status(500).json({ success: false, message: 'Failed to delete Quotation' });
    }
});

// Default terms for future NEW Quotations (does not affect saved Quotations)
router.get('/api/defaults/terms', async (req, res) => {
    try {
        const result = await pool.query(
            "SELECT items FROM office_doc_defaults WHERE doc_key = 'qt_terms'"
        );
        res.json({ success: true, items: result.rows[0]?.items || null });
    } catch (err) {
        console.error('QT defaults get error:', err);
        res.status(500).json({ success: false, message: 'Failed to load defaults' });
    }
});

router.post('/api/defaults/terms', async (req, res) => {
    const clean = Array.isArray(req.body.items)
        ? req.body.items.map((x) => String(x || '').trim()).filter(Boolean)
        : [];
    try {
        await pool.query(
            `INSERT INTO office_doc_defaults (doc_key, items, updated_at)
             VALUES ('qt_terms', $1::jsonb, CURRENT_TIMESTAMP)
             ON CONFLICT (doc_key)
             DO UPDATE SET items = EXCLUDED.items, updated_at = CURRENT_TIMESTAMP`,
            [JSON.stringify(clean)]
        );
        res.json({ success: true, items: clean });
    } catch (err) {
        console.error('QT defaults save error:', err);
        res.status(500).json({ success: false, message: 'Failed to save defaults' });
    }
});

module.exports = router;