const express = require('express');
const router = express.Router();
const pool = require('../../config/db');

// 1. Next RFQ number per company
router.get('/api/next-no', async (req, res) => {
    const { company_id } = req.query;
    const year = new Date().getFullYear();
    let prefix = `RFQ-${year}-`;

    try {
        if (company_id) {
            const compRes = await pool.query(
                'SELECT short_code FROM e_invoice_companies WHERE id = $1',
                [company_id]
            );
            const code = (compRes.rows[0]?.short_code || '').trim().toUpperCase();
            if (code) prefix = `RFQ-${code}-${year}-`;
        }

        const result = await pool.query(
            `SELECT MAX(CAST(SUBSTRING(rfq_no FROM '[0-9]+$') AS INTEGER)) AS max_seq
             FROM rfqs
             WHERE rfq_no LIKE $1`,
            [`${prefix}%`]
        );
        const nextSeq = (result.rows[0]?.max_seq || 0) + 1;
        const rfq_no = `${prefix}${String(nextSeq).padStart(4, '0')}`;
        res.json({ success: true, rfq_no });
    } catch (err) {
        console.error('RFQ next-no error:', err);
        res.status(500).json({ success: false, message: 'Failed to generate RFQ number' });
    }
});

// Check if RFQ No already exists / reserved
router.get('/api/check-no', async (req, res) => {
    const rawNo = String(req.query.rfq_no || '').trim().toUpperCase();
    const excludeId = req.query.exclude_id ? Number(req.query.exclude_id) : null;
    if (!rawNo) return res.json({ success: true, exists: false });

    try {
        const result = excludeId
            ? await pool.query('SELECT id FROM rfqs WHERE UPPER(rfq_no) = $1 AND id <> $2 LIMIT 1', [rawNo, excludeId])
            : await pool.query('SELECT id FROM rfqs WHERE UPPER(rfq_no) = $1 LIMIT 1', [rawNo]);
        res.json({ success: true, exists: result.rows.length > 0 });
    } catch (err) {
        console.error('RFQ check-no error:', err);
        res.status(500).json({ success: false, message: 'Failed to check RFQ number' });
    }
});

// 2. Save or update RFQ (with overlap/duplicate protection)
router.post('/api/save', async (req, res) => {
    const {
        id, company_id, rfq_no: rawRfqNo, rfq_date, due_date,
        vendor_name, vendor_attn, vendor_email,
        project_name, project_location, requirement_summary,
        items, checklist, notes,
        sender_name, sender_email, sender_phone
    } = req.body;

    if (!company_id) {
        return res.status(400).json({ success: false, message: 'Company is required' });
    }

    const customNo = String(rawRfqNo || '').trim().toUpperCase();
    const cleanCustomNo = customNo && customNo !== 'RFQ-DRAFT' ? customNo : '';

    try {
        if (id) {
            if (cleanCustomNo) {
                const dup = await pool.query(
                    'SELECT id FROM rfqs WHERE UPPER(rfq_no) = $1 AND id <> $2 LIMIT 1',
                    [cleanCustomNo, id]
                );
                if (dup.rows.length > 0) {
                    return res.status(409).json({
                        success: false,
                        duplicate: true,
                        message: `RFQ No "${cleanCustomNo}" is already reserved/used. Please use a different number.`
                    });
                }
            }

            const result = await pool.query(
                `UPDATE rfqs SET
                    company_id = $1,
                    rfq_no = COALESCE(NULLIF($2, ''), rfq_no),
                    rfq_date = $3, due_date = $4,
                    vendor_name = $5, vendor_attn = $6, vendor_email = $7,
                    project_name = $8, project_location = $9, requirement_summary = $10,
                    items = $11::jsonb, checklist = $12::jsonb, notes = $13,
                    sender_name = $14, sender_email = $15, sender_phone = $16,
                    updated_at = CURRENT_TIMESTAMP
                 WHERE id = $17
                 RETURNING id, rfq_no`,
                [
                    company_id, cleanCustomNo, rfq_date || new Date(), due_date || null,
                    vendor_name || '', vendor_attn || '', vendor_email || '',
                    project_name || '', project_location || '', requirement_summary || '',
                    JSON.stringify(items || []), JSON.stringify(checklist || []), notes || '',
                    sender_name || '', sender_email || '', sender_phone || '',
                    id
                ]
            );
            if (!result.rows.length) {
                return res.status(404).json({ success: false, message: 'RFQ not found' });
            }
            return res.json({ success: true, id: result.rows[0].id, rfq_no: result.rows[0].rfq_no });
        }

        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            // Prevent concurrent users from picking the same number at the exact same moment
            await client.query('SELECT pg_advisory_xact_lock(9842103)');

            let finalRfqNo = cleanCustomNo;
            if (finalRfqNo) {
                const dup = await client.query(
                    'SELECT id FROM rfqs WHERE UPPER(rfq_no) = $1 LIMIT 1',
                    [finalRfqNo]
                );
                if (dup.rows.length > 0) {
                    await client.query('ROLLBACK');
                    return res.status(409).json({
                        success: false,
                        duplicate: true,
                        message: `RFQ No "${finalRfqNo}" is already reserved/used. Please choose another number.`
                    });
                }
            } else {
                const year = new Date().getFullYear();
                const compRes = await client.query(
                    'SELECT short_code FROM e_invoice_companies WHERE id = $1',
                    [company_id]
                );
                const code = (compRes.rows[0]?.short_code || '').trim().toUpperCase();
                const prefix = code ? `RFQ-${code}-${year}-` : `RFQ-${year}-`;

                const seqRes = await client.query(
                    `SELECT MAX(CAST(SUBSTRING(rfq_no FROM '[0-9]+$') AS INTEGER)) AS max_seq
                     FROM rfqs
                     WHERE rfq_no LIKE $1`,
                    [`${prefix}%`]
                );
                const nextSeq = (seqRes.rows[0]?.max_seq || 0) + 1;
                finalRfqNo = `${prefix}${String(nextSeq).padStart(4, '0')}`;
            }

            const insertRes = await client.query(
                `INSERT INTO rfqs (
                    company_id, rfq_no, rfq_date, due_date,
                    vendor_name, vendor_attn, vendor_email,
                    project_name, project_location, requirement_summary,
                    items, checklist, notes,
                    sender_name, sender_email, sender_phone, created_by
                ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12::jsonb,$13,$14,$15,$16,$17)
                RETURNING id, rfq_no`,
                [
                    company_id, finalRfqNo, rfq_date || new Date(), due_date || null,
                    vendor_name || '', vendor_attn || '', vendor_email || '',
                    project_name || '', project_location || '', requirement_summary || '',
                    JSON.stringify(items || []), JSON.stringify(checklist || []), notes || '',
                    sender_name || '', sender_email || '', sender_phone || '',
                    req.user?.id || null
                ]
            );
            await client.query('COMMIT');
            res.json({ success: true, id: insertRes.rows[0].id, rfq_no: insertRes.rows[0].rfq_no });
        } catch (e) {
            await client.query('ROLLBACK');
            if (e.code === '23505') {
                return res.status(409).json({
                    success: false,
                    duplicate: true,
                    message: `RFQ No "${cleanCustomNo || 'selected'}" is already reserved/used. Please choose another number.`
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
                message: `RFQ No "${cleanCustomNo || 'selected'}" is already reserved/used. Please choose another number.`
            });
        }
        console.error('RFQ save error:', err);
        res.status(500).json({ success: false, message: 'Failed to save RFQ' });
    }
});

// 3. List all RFQs
router.get('/api/list', async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT r.id, r.rfq_no, r.rfq_date, r.due_date, r.vendor_name,
                    r.project_name, r.project_location, r.company_id,
                    c.company_name_en, c.short_code
             FROM rfqs r
             LEFT JOIN e_invoice_companies c ON c.id = r.company_id
             ORDER BY r.id DESC`
        );
        res.json({ success: true, rfqs: result.rows });
    } catch (err) {
        console.error('RFQ list error:', err);
        res.status(500).json({ success: false, message: 'Failed to load RFQs' });
    }
});

// 4. Get single RFQ
router.get('/api/:id', async (req, res) => {
    try {
        const result = await pool.query('SELECT * FROM rfqs WHERE id = $1', [req.params.id]);
        if (!result.rows.length) {
            return res.status(404).json({ success: false, message: 'RFQ not found' });
        }
        res.json({ success: true, rfq: result.rows[0] });
    } catch (err) {
        console.error('RFQ get error:', err);
        res.status(500).json({ success: false, message: 'Failed to load RFQ' });
    }
});

// 5. Delete RFQ
router.delete('/api/:id', async (req, res) => {
    try {
        const result = await pool.query(
            'DELETE FROM rfqs WHERE id = $1 RETURNING id, rfq_no',
            [req.params.id]
        );
        if (!result.rows.length) {
            return res.status(404).json({ success: false, message: 'RFQ not found' });
        }
        res.json({ success: true, deleted: result.rows[0] });
    } catch (err) {
        console.error('RFQ delete error:', err);
        res.status(500).json({ success: false, message: 'Failed to delete RFQ' });
    }
});

// Default checklist for future NEW RFQs (does not affect saved RFQs)
router.get('/api/defaults/checklist', async (req, res) => {
    try {
        const result = await pool.query(
            "SELECT items FROM office_doc_defaults WHERE doc_key = 'rfq_checklist'"
        );
        res.json({ success: true, items: result.rows[0]?.items || null });
    } catch (err) {
        console.error('RFQ defaults get error:', err);
        res.status(500).json({ success: false, message: 'Failed to load defaults' });
    }
});

router.post('/api/defaults/checklist', async (req, res) => {
    const clean = Array.isArray(req.body.items)
        ? req.body.items.map((x) => String(x || '').trim()).filter(Boolean)
        : [];
    try {
        await pool.query(
            `INSERT INTO office_doc_defaults (doc_key, items, updated_at)
             VALUES ('rfq_checklist', $1::jsonb, CURRENT_TIMESTAMP)
             ON CONFLICT (doc_key)
             DO UPDATE SET items = EXCLUDED.items, updated_at = CURRENT_TIMESTAMP`,
            [JSON.stringify(clean)]
        );
        res.json({ success: true, items: clean });
    } catch (err) {
        console.error('RFQ defaults save error:', err);
        res.status(500).json({ success: false, message: 'Failed to save defaults' });
    }
});

module.exports = router;