const express = require('express');
const router = express.Router();
const pool = require('../../config/db');
const { requirePtAuth, requirePtRole } = require('../../middlewares/payment_tracker_auth');

function toNum(v, fallback = 0) {
    if (v === null || v === undefined || v === '') return fallback;
    const n = Number(v);
    return Number.isFinite(n) ? n : fallback;
}

function toIntOrNull(v) {
    if (v === null || v === undefined || String(v).trim() === '') return null;
    const n = parseInt(String(v).trim(), 10);
    return Number.isFinite(n) && n >= 0 ? n : null;
}

function cleanText(v) {
    return v === null || v === undefined ? '' : String(v).trim();
}

function normalizeInvoiceNo(v) {
    return cleanText(v).replace(/^D\s*::\s*/i, '').trim();
}

function normalizeMatchKey(v) {
    return cleanText(v).toLowerCase().replace(/[^a-z0-9]/g, '');
}

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function formatSupplyMonth(v) {
    if (v === null || v === undefined) return '';
    const s = String(v).trim();
    if (!s) return '';
    let m = s.match(/^(\d{4})[-/](\d{1,2})(?:[-/]\d{1,2})?/);
    if (m) {
        const mi = parseInt(m[2], 10) - 1;
        if (mi >= 0 && mi < 12) return `${SHORT_MONTHS[mi]}-${m[1].slice(-2)}`;
    }
    m = s.match(/^(\d{1,2})[-/](\d{4})$/);
    if (m) {
        const mi = parseInt(m[1], 10) - 1;
        if (mi >= 0 && mi < 12) return `${SHORT_MONTHS[mi]}-${m[2].slice(-2)}`;
    }
    m = s.match(/^([A-Za-z]+)[-\s,]+(\d{2,4})$/);
    if (m) {
        const key = m[1].slice(0, 3).toLowerCase();
        const mi = SHORT_MONTHS.findIndex((x) => x.toLowerCase() === key);
        if (mi !== -1) return `${SHORT_MONTHS[mi]}-${m[2].slice(-2)}`;
    }
    const d = new Date(s);
    if (!Number.isNaN(d.getTime())) {
        return `${SHORT_MONTHS[d.getUTCMonth()]}-${String(d.getUTCFullYear()).slice(-2)}`;
    }
    return s;
}

function normalizeDateStr(v) {
    if (!v) return null;
    const s = String(v).trim();
    if (!s) return null;
    if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
    const d = new Date(s);
    if (Number.isNaN(d.getTime())) return null;
    return d.toISOString().slice(0, 10);
}

function normalizePlatesArray(input) {
    if (Array.isArray(input)) {
        return [...new Set(input.map((p) => cleanText(p).toUpperCase()).filter(Boolean))];
    }
    if (typeof input === 'string') {
        return [
            ...new Set(
                input
                    .split(/[\n,]+/)
                    .map((p) => p.trim().toUpperCase())
                    .filter(Boolean),
            ),
        ];
    }
    return [];
}

function computeDueMeta(invoiceDateStr, paymentGap, remainingBalance) {
    const gap = paymentGap === null || paymentGap === undefined ? null : Number(paymentGap);
    let paymentDate = null;
    let daysDiff = null; // positive = days left, 0 = due today, negative = days overdue
    let overdueDays = 0;
    let statusLabel = 'Pending';
    let statusDetail = 'Pending';

    if (invoiceDateStr && Number.isFinite(gap) && gap >= 0) {
        const [y, m, d] = invoiceDateStr.split('-').map(Number);
        const due = new Date(Date.UTC(y, m - 1, d));
        due.setUTCDate(due.getUTCDate() + gap);
        paymentDate = due.toISOString().slice(0, 10);

        const now = new Date();
        const todayUtc = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
        const dueUtc = Date.UTC(due.getUTCFullYear(), due.getUTCMonth(), due.getUTCDate());
        daysDiff = Math.round((dueUtc - todayUtc) / 86400000);
    }

    if (remainingBalance <= 0.005) {
        statusLabel = 'Paid';
        statusDetail = 'Paid';
        overdueDays = 0;
    } else if (daysDiff === null) {
        statusLabel = 'Pending';
        statusDetail = 'No Due Date';
    } else if (daysDiff < 0) {
        overdueDays = Math.abs(daysDiff); // counts 1, 2, 3... after due date
        statusLabel = 'Overdue';
        statusDetail = `Overdue (${overdueDays}d)`;
    } else if (daysDiff === 0) {
        statusLabel = 'Due Soon';
        statusDetail = 'Due Today';
    } else if (daysDiff <= 7) {
        statusLabel = 'Due Soon';
        statusDetail = `Due in ${daysDiff}d`;
    } else {
        statusLabel = 'Pending';
        statusDetail = `${daysDiff}d Left`;
    }

    return {
        payment_date: paymentDate,
        days_diff: daysDiff,
        overdue_days: overdueDays,
        status_label: statusLabel,
        status_detail: statusDetail,
    };
}

function hydrateRecord(row, receipts = [], plateItems = [], isFromReport = false) {
    const subtotal = toNum(row.subtotal, 0);
    const deductions = toNum(row.deductions, 0);
    // Deductions already stores tracker sign: report +500 => -500 (reduces balance), report -500 => +500 (adds)
    const balanceAmount = Number((subtotal + deductions).toFixed(2));
    const autoInvoiceAmount = Number((balanceAmount * 1.15).toFixed(2));
    const invoiceAmount = row.invoice_amount_manual ? toNum(row.invoice_amount, autoInvoiceAmount) : autoInvoiceAmount;

    const sortedReceipts = [...receipts].sort((a, b) => {
        const da = a.received_date || '';
        const db = b.received_date || '';
        if (da !== db) return da.localeCompare(db);
        return (a.id || 0) - (b.id || 0);
    });

    const totalReceived = Number(
        sortedReceipts.reduce((sum, r) => sum + toNum(r.received_amount, 0), 0).toFixed(2),
    );
    const remainingBalance = Number((invoiceAmount - totalReceived).toFixed(2));
    const invDate = normalizeDateStr(row.invoice_date);
    const dueMeta = computeDueMeta(invDate, row.payment_gap, remainingBalance);

    const plateNos = normalizePlatesArray(row.plate_nos);

    return {
        id: row.id,
        client_name: row.client_name || '',
        payment_gap: row.payment_gap === null || row.payment_gap === undefined ? null : Number(row.payment_gap),
        invoice_date: invDate || '',
        supply_month: formatSupplyMonth(row.supply_month) || '',
        invoice_number: row.invoice_number || '',
        plate_nos: plateNos,
        plate_items: plateItems,
        site_name: row.site_name || '',
        company: row.company || '',
        raw_sites: row.raw_sites || '',
        subtotal,
        deductions,
        deduction_note: row.deduction_note || '',
        balance_amount: balanceAmount,
        invoice_amount: invoiceAmount,
        invoice_amount_manual: Boolean(row.invoice_amount_manual),
        auto_invoice_amount: autoInvoiceAmount,
        amount_received: totalReceived,
        remaining_balance: remainingBalance,
        is_from_report: Boolean(isFromReport),
        receipts: sortedReceipts.map((r) => ({
            id: r.id,
            record_id: r.record_id,
            received_date: normalizeDateStr(r.received_date) || '',
            received_amount: toNum(r.received_amount, 0),
            zoho_payment_record_no: r.zoho_payment_record_no || '',
        })),
        ...dueMeta,
        created_at: row.created_at,
        updated_at: row.updated_at,
    };
}

let _syncSourceReady = null;
function ensureSyncSourceColumn() {
    if (!_syncSourceReady) {
        _syncSourceReady = pool
            .query(`ALTER TABLE payment_tracker_records ADD COLUMN IF NOT EXISTS sync_source VARCHAR(20)`)
            .catch((err) => {
                _syncSourceReady = null;
                throw err;
            });
    }
    return _syncSourceReady;
}

async function isRecordFromReport(row) {
    if (row.sync_source === 'report') return true;
    if (row.sync_source === 'manual') return false;
    const normInv = normalizeInvoiceNo(row.invoice_number).toUpperCase();
    if (!normInv) return false;
    const chk = await pool.query(
        `SELECT 1 FROM invoice_records
         WHERE UPPER(REGEXP_REPLACE(TRIM(COALESCE(invoice_no, '')), '^D\\s*::\\s*', '', 'i')) = $1
         LIMIT 1`,
        [normInv],
    );
    return chk.rows.length > 0;
}

// Require dedicated Payment Tracker login for all routes
router.use(requirePtAuth);

// 1. Get all Payment Tracker records with receipts
router.get('/records', async (req, res) => {
    try {
        await ensureSyncSourceColumn();
        const [recRes, rcptRes, invRes] = await Promise.all([
            pool.query('SELECT * FROM payment_tracker_records ORDER BY invoice_date DESC NULLS LAST, id DESC'),
            pool.query('SELECT * FROM payment_tracker_receipts ORDER BY received_date ASC NULLS LAST, id ASC'),
            pool.query(`
                SELECT UPPER(REGEXP_REPLACE(TRIM(COALESCE(invoice_no, '')), '^D\\s*::\\s*', '', 'i')) AS norm_inv,
                       UPPER(TRIM(COALESCE(plate_no, ''))) AS norm_plate,
                       TRIM(COALESCE(plate_no, '')) AS plate_no,
                       COALESCE(invoice_amount, 0) AS subtotal,
                       COALESCE(inv_deduct, 0) AS inv_deduct,
                       COALESCE(deduct_reason, '') AS deduct_reason
                FROM invoice_records
                WHERE NULLIF(TRIM(COALESCE(invoice_no, '')), '') IS NOT NULL
                ORDER BY id ASC
            `),
        ]);

        const byRecord = new Map();
        for (const r of rcptRes.rows) {
            if (!byRecord.has(r.record_id)) byRecord.set(r.record_id, []);
            byRecord.get(r.record_id).push(r);
        }

        const invByInvoice = new Map();
        const invSummaryByInvoice = new Map();
        for (const ir of invRes.rows) {
            if (!ir.norm_inv) continue;
            const sub = toNum(ir.subtotal, 0);
            const ded = Number((-toNum(ir.inv_deduct, 0)).toFixed(2));
            const note = String(ir.deduct_reason || '').trim();

            if (!invSummaryByInvoice.has(ir.norm_inv)) {
                invSummaryByInvoice.set(ir.norm_inv, {
                    subtotal: 0,
                    deductions: 0,
                    notes: new Set(),
                    plates: new Set(),
                });
            }
            const sumObj = invSummaryByInvoice.get(ir.norm_inv);
            sumObj.subtotal = Number((sumObj.subtotal + sub).toFixed(2));
            sumObj.deductions = Number((sumObj.deductions + ded).toFixed(2));
            if (note) sumObj.notes.add(note);
            if (ir.plate_no) sumObj.plates.add(ir.plate_no.toUpperCase());

            if (!ir.norm_plate) continue;
            if (!invByInvoice.has(ir.norm_inv)) invByInvoice.set(ir.norm_inv, new Map());
            const pMap = invByInvoice.get(ir.norm_inv);
            if (!pMap.has(ir.norm_plate)) {
                pMap.set(ir.norm_plate, {
                    plate_no: ir.plate_no,
                    subtotal: sub,
                    deductions: ded,
                    deduction_note: note,
                    balance_amount: Number((sub + ded).toFixed(2)),
                });
            } else {
                const prev = pMap.get(ir.norm_plate);
                prev.subtotal = Number((prev.subtotal + sub).toFixed(2));
                prev.deductions = Number((prev.deductions + ded).toFixed(2));
                prev.balance_amount = Number((prev.subtotal + prev.deductions).toFixed(2));
                if (note && !prev.deduction_note.includes(note)) {
                    prev.deduction_note = prev.deduction_note ? `${prev.deduction_note}; ${note}` : note;
                }
            }
        }

        const records = recRes.rows.map((row) => {
            const normInv = String(row.invoice_number || '')
                .trim()
                .replace(/^D\s*::\s*/i, '')
                .trim()
                .toUpperCase();
            const pMap = invByInvoice.get(normInv);
            const liveSum = invSummaryByInvoice.get(normInv);
            const isFromReport =
                row.sync_source === 'report' || (row.sync_source !== 'manual' && Boolean(liveSum));

            let effectiveRow = row;
            if (isFromReport && liveSum) {
                const livePlates = [...liveSum.plates];
                effectiveRow = {
                    ...row,
                    plate_nos: livePlates.length ? livePlates.join('\n') : row.plate_nos,
                    subtotal: liveSum.subtotal,
                    deductions: liveSum.deductions,
                    deduction_note: [...liveSum.notes].join(' | '),
                    invoice_amount_manual: false,
                };
            }

            const plateNos = normalizePlatesArray(effectiveRow.plate_nos);
            let plateItems = [];
            if (plateNos.length > 1 && pMap && pMap.size > 0) {
                plateItems = plateNos.map((p) => {
                    const hit = pMap.get(String(p || '').trim().toUpperCase());
                    return (
                        hit || {
                            plate_no: p,
                            subtotal: 0,
                            deductions: 0,
                            deduction_note: '',
                            balance_amount: 0,
                        }
                    );
                });
            }
            return hydrateRecord(effectiveRow, byRecord.get(row.id) || [], plateItems, isFromReport);
        });
        res.json({ success: true, records });
    } catch (err) {
        console.error('Payment Tracker GET /records error:', err);
        res.status(500).json({ success: false, message: 'Failed to load payment tracker records.' });
    }
});

// 2. Get client_name -> payment_gap defaults from Timesheet DB
router.get('/client-defaults', async (req, res) => {
    try {
        const result = await pool.query(`
            SELECT DISTINCT ON (UPPER(TRIM(client_name)))
                   TRIM(client_name) AS client_name,
                   payment_gap
            FROM (
                SELECT client_name, payment_gap, 1 AS prio, id AS sort_id
                FROM vehicle_site_log
                WHERE NULLIF(TRIM(client_name), '') IS NOT NULL
                UNION ALL
                SELECT client_name, payment_gap, 2 AS prio, 0 AS sort_id
                FROM timesheet_vehicles
                WHERE NULLIF(TRIM(client_name), '') IS NOT NULL
            ) src
            ORDER BY UPPER(TRIM(client_name)),
                     CASE WHEN payment_gap IS NOT NULL THEN 0 ELSE 1 END,
                     prio ASC,
                     sort_id DESC
        `);
        res.json({ success: true, clients: result.rows });
    } catch (err) {
        console.error('Payment Tracker GET /client-defaults error:', err);
        res.status(500).json({ success: false, message: 'Failed to load client defaults.' });
    }
});

// 3. Lookup Invoice from report.html source table (invoice_records) + match DB clients, payment gap & keywords
router.get('/lookup-invoice', async (req, res) => {
    const invoiceNo = normalizeInvoiceNo(req.query.invoice_no);
    if (!invoiceNo) {
        return res.status(400).json({ success: false, message: 'Invoice number is required.' });
    }

    try {
       // Check if already added to Payment Tracker
        const existingRes = await pool.query(
            `SELECT id, invoice_number
             FROM payment_tracker_records
             WHERE UPPER(REGEXP_REPLACE(TRIM(COALESCE(invoice_number, '')), '^D\\s*::\\s*', '', 'i'))
                   = UPPER(REGEXP_REPLACE(TRIM($1), '^D\\s*::\\s*', '', 'i'))
             LIMIT 1`,
            [invoiceNo],
        );

        // Fetch all rows from invoice_records matching invoice_no (ignoring leading D:: / D ::)
        const invRes = await pool.query(
            `SELECT id, plate_no, month, site_name, invoice_no, invoice_amount, inv_deduct, deduct_reason, updated_at
             FROM invoice_records
             WHERE UPPER(REGEXP_REPLACE(TRIM(COALESCE(invoice_no, '')), '^D\\s*::\\s*', '', 'i'))
                   = UPPER(REGEXP_REPLACE(TRIM($1), '^D\\s*::\\s*', '', 'i'))
             ORDER BY id ASC`,
            [invoiceNo],
        );

        if (invRes.rows.length === 0) {
            return res.json({
                success: true,
                found: false,
                already_exists: existingRes.rows.length > 0,
                existing_id: existingRes.rows[0]?.id || null,
                message: 'No rows found in report (invoice_records) for this invoice number.',
            });
        }

        const plateNos = [
            ...new Set(invRes.rows.map((r) => cleanText(r.plate_no).toUpperCase()).filter(Boolean)),
        ];
        const rawSites = [...new Set(invRes.rows.map((r) => cleanText(r.site_name)).filter(Boolean))];
        const subtotal = Number(
            invRes.rows.reduce((sum, r) => sum + toNum(r.invoice_amount, 0), 0).toFixed(2),
        );
        const rawInvDeduct = Number(
            invRes.rows.reduce((sum, r) => sum + toNum(r.inv_deduct, 0), 0).toFixed(2),
        );
        // CRITICAL SIGN RULE:
        // Report positive (e.g. +500 deduction) -> Payment Tracker shows -500
        // Report negative (e.g. -500 addition)  -> Payment Tracker shows +500
        const trackerDeductions = rawInvDeduct === 0 ? 0 : Number((-rawInvDeduct).toFixed(2));

        const notes = [...new Set(invRes.rows.map((r) => cleanText(r.deduct_reason)).filter(Boolean))];
        const deductionNote = notes.join(' | ');

        // Lookup client_name, payment_gap, and DB site_name using matched plates
        let clientSuggestions = [];
        let dbSites = [];
        if (plateNos.length > 0) {
            const dbRes = await pool.query(
                `SELECT UPPER(TRIM(plate_no)) AS plate_no,
                        TRIM(client_name) AS client_name,
                        payment_gap,
                        TRIM(site_name) AS site_name,
                        1 AS prio,
                        id AS sort_id
                 FROM vehicle_site_log
                 WHERE UPPER(TRIM(plate_no)) = ANY($1::text[])
                 UNION ALL
                 SELECT UPPER(TRIM(plate_no)) AS plate_no,
                        TRIM(client_name) AS client_name,
                        payment_gap,
                        TRIM(site_name) AS site_name,
                        2 AS prio,
                        0 AS sort_id
                 FROM timesheet_vehicles
                 WHERE UPPER(TRIM(plate_no)) = ANY($1::text[])
                 ORDER BY prio ASC, sort_id DESC`,
                [plateNos],
            );

            const clientMap = new Map();
            const siteSet = new Set();
            for (const row of dbRes.rows) {
                if (row.site_name) siteSet.add(row.site_name);
                if (row.client_name) {
                    const key = row.client_name.toUpperCase();
                    if (!clientMap.has(key)) {
                        clientMap.set(key, {
                            client_name: row.client_name,
                            payment_gap:
                                row.payment_gap === null || row.payment_gap === undefined
                                    ? null
                                    : Number(row.payment_gap),
                        });
                    } else if (clientMap.get(key).payment_gap === null && row.payment_gap !== null) {
                        clientMap.get(key).payment_gap = Number(row.payment_gap);
                    }
                }
            }
            clientSuggestions = Array.from(clientMap.values());
            dbSites = Array.from(siteSet);
        }

        // Load configured keywords to suggest Site Name & Company
        const kwRes = await pool.query(
            'SELECT id, keyword_type, keyword FROM payment_tracker_keywords ORDER BY keyword_type ASC, LENGTH(keyword) DESC, keyword ASC',
        );
        const combinedSiteText = [...rawSites, ...dbSites].join(' | ').toLowerCase();
        const combinedSiteKey = [...rawSites, ...dbSites].map((s) => normalizeMatchKey(s)).join('|');

        const matchedSiteKeywords = [];
        const matchedCompanyKeywords = [];
        for (const k of kwRes.rows) {
            const kwText = cleanText(k.keyword);
            const kwKey = normalizeMatchKey(kwText);
            if (!kwText || !kwKey) continue;
            if (combinedSiteText.includes(kwText.toLowerCase()) || combinedSiteKey.includes(kwKey)) {
                if (k.keyword_type === 'site' && !matchedSiteKeywords.includes(kwText)) {
                    matchedSiteKeywords.push(kwText);
                } else if (k.keyword_type === 'company' && !matchedCompanyKeywords.includes(kwText)) {
                    matchedCompanyKeywords.push(kwText);
                }
            }
        }

        const balanceAmount = Number((subtotal + trackerDeductions).toFixed(2));
        const autoInvoiceAmount = Number((balanceAmount * 1.15).toFixed(2));

        res.json({
            success: true,
            found: true,
            already_exists: existingRes.rows.length > 0,
            existing_id: existingRes.rows[0]?.id || null,
            invoice_number: normalizeInvoiceNo(invRes.rows[0].invoice_no) || invoiceNo,
            matched_rows_count: invRes.rows.length,
            suggested_invoice_date: (() => {
                const dates = invRes.rows
                    .map((r) => normalizeDateStr(r.updated_at))
                    .filter(Boolean)
                    .sort();
                return dates[0] || '';
            })(),
            plate_nos: plateNos,
            raw_sites: rawSites,
            db_sites: dbSites,
            client_suggestions: clientSuggestions,
            site_suggestions: matchedSiteKeywords,
            company_suggestions: matchedCompanyKeywords,
            subtotal,
            raw_inv_deduct: rawInvDeduct,
            deductions: trackerDeductions,
            deduction_note: deductionNote,
            balance_amount: balanceAmount,
            invoice_amount: autoInvoiceAmount,
        });
    } catch (err) {
        console.error('Payment Tracker GET /lookup-invoice error:', err);
        res.status(500).json({ success: false, message: 'Failed to lookup invoice from report.' });
    }
});

// 4. Create Payment Tracker record
router.post('/records', requirePtRole('editor', 'admin', 'super_admin'), async (req, res) => {
    try {
        const invoiceNumber = normalizeInvoiceNo(req.body.invoice_number);
        if (!invoiceNumber) {
            return res.status(400).json({ success: false, message: 'Invoice Number is required.' });
        }

        const clientName = cleanText(req.body.client_name);
        const paymentGap = toIntOrNull(req.body.payment_gap);
        const invoiceDate = normalizeDateStr(req.body.invoice_date);
        const plateNos = normalizePlatesArray(req.body.plate_nos);
        const siteName = cleanText(req.body.site_name);
        const company = cleanText(req.body.company);
        const rawSites = cleanText(req.body.raw_sites);
        const subtotal = Number(toNum(req.body.subtotal, 0).toFixed(2));
        const deductions = Number(toNum(req.body.deductions, 0).toFixed(2));
        const deductionNote = cleanText(req.body.deduction_note);

        const balanceAmount = Number((subtotal + deductions).toFixed(2));
        const autoInvAmt = Number((balanceAmount * 1.15).toFixed(2));
        const isManualInvAmt = Boolean(req.body.invoice_amount_manual);
        const invoiceAmount = isManualInvAmt ? Number(toNum(req.body.invoice_amount, autoInvAmt).toFixed(2)) : autoInvAmt;

        const dup = await pool.query(
            `SELECT id FROM payment_tracker_records
             WHERE UPPER(TRIM(REGEXP_REPLACE(TRIM(invoice_number), '^D\\s*::\\s*', '', 'i'))) = UPPER(TRIM($1))
             LIMIT 1`,
            [invoiceNumber],
        );
        if (dup.rows.length > 0) {
            return res.status(409).json({
                success: false,
                message: `Invoice ${invoiceNumber} already exists in Payment Tracker.`,
            });
        }

        await ensureSyncSourceColumn();
        const insertRes = await pool.query(
            `INSERT INTO payment_tracker_records (
                client_name, payment_gap, invoice_date, invoice_number, plate_nos,
                site_name, company, raw_sites, subtotal, deductions, deduction_note,
                invoice_amount, invoice_amount_manual, sync_source
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'manual')
            RETURNING *`,
            [
                clientName,
                paymentGap,
                invoiceDate,
                invoiceNumber,
                plateNos.join('\n'),
                siteName,
                company,
                rawSites,
                subtotal,
                deductions,
                deductionNote,
                invoiceAmount,
                isManualInvAmt,
            ],
        );

        res.json({ success: true, record: hydrateRecord(insertRes.rows[0], []) });
    } catch (err) {
        console.error('Payment Tracker POST /records error:', err);
        res.status(500).json({ success: false, message: 'Failed to save payment tracker record.' });
    }
});

// 5. Update Payment Tracker record
router.put('/records/:id', requirePtRole('editor', 'admin', 'super_admin'), async (req, res) => {
    const id = parseInt(req.params.id, 10);
    if (!Number.isFinite(id)) {
        return res.status(400).json({ success: false, message: 'Invalid record ID.' });
    }

    try {
        await ensureSyncSourceColumn();
        const curRes = await pool.query('SELECT * FROM payment_tracker_records WHERE id = $1', [id]);
        if (curRes.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'Record not found.' });
        }
        const cur = curRes.rows[0];
        if (await isRecordFromReport(cur)) {
            return res.status(403).json({
                success: false,
                message: 'Report-synced records cannot be edited here. Update them in Report and click Sync Report.',
            });
        }

        const invoiceNumber =
            req.body.invoice_number !== undefined ? cleanText(req.body.invoice_number) : cur.invoice_number;
        const clientName = req.body.client_name !== undefined ? cleanText(req.body.client_name) : cur.client_name;
        const paymentGap = req.body.payment_gap !== undefined ? toIntOrNull(req.body.payment_gap) : cur.payment_gap;
        const invoiceDate =
            req.body.invoice_date !== undefined ? normalizeDateStr(req.body.invoice_date) : normalizeDateStr(cur.invoice_date);
        const plateNos =
            req.body.plate_nos !== undefined
                ? normalizePlatesArray(req.body.plate_nos).join('\n')
                : cur.plate_nos || '';
        const siteName = req.body.site_name !== undefined ? cleanText(req.body.site_name) : cur.site_name;
        const company = req.body.company !== undefined ? cleanText(req.body.company) : cur.company;
        const rawSites = req.body.raw_sites !== undefined ? cleanText(req.body.raw_sites) : cur.raw_sites;
        const subtotal =
            req.body.subtotal !== undefined ? Number(toNum(req.body.subtotal, 0).toFixed(2)) : toNum(cur.subtotal, 0);
        const deductions =
            req.body.deductions !== undefined
                ? Number(toNum(req.body.deductions, 0).toFixed(2))
                : toNum(cur.deductions, 0);
        const deductionNote =
            req.body.deduction_note !== undefined ? cleanText(req.body.deduction_note) : cur.deduction_note;

        const balanceAmount = Number((subtotal + deductions).toFixed(2));
        const autoInvAmt = Number((balanceAmount * 1.15).toFixed(2));

        let isManualInvAmt =
            req.body.invoice_amount_manual !== undefined
                ? Boolean(req.body.invoice_amount_manual)
                : Boolean(cur.invoice_amount_manual);
        let invoiceAmount;
        if (isManualInvAmt) {
            invoiceAmount =
                req.body.invoice_amount !== undefined
                    ? Number(toNum(req.body.invoice_amount, autoInvAmt).toFixed(2))
                    : toNum(cur.invoice_amount, autoInvAmt);
        } else {
            invoiceAmount = autoInvAmt;
        }

        const updRes = await pool.query(
            `UPDATE payment_tracker_records
             SET client_name = $1,
                 payment_gap = $2,
                 invoice_date = $3,
                 invoice_number = $4,
                 plate_nos = $5,
                 site_name = $6,
                 company = $7,
                 raw_sites = $8,
                 subtotal = $9,
                 deductions = $10,
                 deduction_note = $11,
                 invoice_amount = $12,
                 invoice_amount_manual = $13,
                 updated_at = CURRENT_TIMESTAMP
             WHERE id = $14
             RETURNING *`,
            [
                clientName,
                paymentGap,
                invoiceDate,
                invoiceNumber,
                plateNos,
                siteName,
                company,
                rawSites,
                subtotal,
                deductions,
                deductionNote,
                invoiceAmount,
                isManualInvAmt,
                id,
            ],
        );

        const rcptRes = await pool.query(
            'SELECT * FROM payment_tracker_receipts WHERE record_id = $1 ORDER BY received_date ASC NULLS LAST, id ASC',
            [id],
        );

        res.json({ success: true, record: hydrateRecord(updRes.rows[0], rcptRes.rows) });
    } catch (err) {
        console.error('Payment Tracker PUT /records/:id error:', err);
        res.status(500).json({ success: false, message: 'Failed to update record.' });
    }
});

// 6. Delete Payment Tracker record (cascades receipts)
router.delete('/records/:id', requirePtRole('admin', 'super_admin'), async (req, res) => {
    const id = parseInt(req.params.id, 10);
    if (!Number.isFinite(id)) {
        return res.status(400).json({ success: false, message: 'Invalid record ID.' });
    }
    try {
        await ensureSyncSourceColumn();
        const curRes = await pool.query('SELECT * FROM payment_tracker_records WHERE id = $1', [id]);
        if (curRes.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'Record not found.' });
        }
        if (await isRecordFromReport(curRes.rows[0])) {
            return res.status(403).json({
                success: false,
                message: 'Report-synced records cannot be deleted here.',
            });
        }
        await pool.query('DELETE FROM payment_tracker_records WHERE id = $1', [id]);
        res.json({ success: true });
    } catch (err) {
        console.error('Payment Tracker DELETE /records/:id error:', err);
        res.status(500).json({ success: false, message: 'Failed to delete record.' });
    }
});

// 7. Add a payment receipt against an invoice (supports multiple payments per invoice)
router.post('/receipts', requirePtRole('editor', 'admin', 'super_admin'), async (req, res) => {
    const recordId = parseInt(req.body.record_id, 10);
    const receivedDate = normalizeDateStr(req.body.received_date);
    const receivedAmount = Number(toNum(req.body.received_amount, NaN).toFixed(2));
    const zohoRef = cleanText(req.body.zoho_payment_record_no);

    if (!Number.isFinite(recordId)) {
        return res.status(400).json({ success: false, message: 'Please select an invoice.' });
    }
    if (!receivedDate) {
        return res.status(400).json({ success: false, message: 'Amount Received Date is required.' });
    }
    if (!Number.isFinite(receivedAmount) || receivedAmount <= 0) {
        return res.status(400).json({ success: false, message: 'Received Amount must be greater than 0.' });
    }

    try {
        const recCheck = await pool.query('SELECT * FROM payment_tracker_records WHERE id = $1', [recordId]);
        if (recCheck.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'Invoice record not found.' });
        }

        await pool.query(
            `INSERT INTO payment_tracker_receipts (record_id, received_date, received_amount, zoho_payment_record_no)
             VALUES ($1, $2, $3, $4)`,
            [recordId, receivedDate, receivedAmount, zohoRef],
        );

        const rcptRes = await pool.query(
            'SELECT * FROM payment_tracker_receipts WHERE record_id = $1 ORDER BY received_date ASC NULLS LAST, id ASC',
            [recordId],
        );
        res.json({ success: true, record: hydrateRecord(recCheck.rows[0], rcptRes.rows) });
    } catch (err) {
        console.error('Payment Tracker POST /receipts error:', err);
        res.status(500).json({ success: false, message: 'Failed to save payment receipt.' });
    }
});

// 8. Delete a payment receipt
router.put('/receipts/:id', requirePtRole('editor', 'admin', 'super_admin'), async (req, res) => {
    const id = parseInt(req.params.id, 10);
    if (!Number.isFinite(id)) {
        return res.status(400).json({ success: false, message: 'Invalid receipt ID.' });
    }
    const receivedDate = normalizeDateStr(req.body.received_date);
    const receivedAmount = toNum(req.body.received_amount, NaN);
    const zohoRef = cleanText(req.body.zoho_payment_record_no);

    if (!receivedDate) {
        return res.status(400).json({ success: false, message: 'Valid received date is required.' });
    }
    if (!Number.isFinite(receivedAmount) || receivedAmount <= 0) {
        return res.status(400).json({ success: false, message: 'Received amount must be greater than 0.' });
    }

    try {
        const updRes = await pool.query(
            `UPDATE payment_tracker_receipts
             SET received_date = $1,
                 received_amount = $2,
                 zoho_payment_record_no = $3
             WHERE id = $4
             RETURNING record_id`,
            [receivedDate, Number(receivedAmount.toFixed(2)), zohoRef, id],
        );
        if (updRes.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'Receipt not found.' });
        }
        const recordId = updRes.rows[0].record_id;
        const [recRes, rcptRes] = await Promise.all([
            pool.query('SELECT * FROM payment_tracker_records WHERE id = $1', [recordId]),
            pool.query(
                'SELECT * FROM payment_tracker_receipts WHERE record_id = $1 ORDER BY received_date ASC NULLS LAST, id ASC',
                [recordId],
            ),
        ]);
        res.json({
            success: true,
            record: recRes.rows[0] ? hydrateRecord(recRes.rows[0], rcptRes.rows) : null,
        });
    } catch (err) {
        console.error('Payment Tracker PUT /receipts/:id error:', err);
        res.status(500).json({ success: false, message: 'Failed to update payment receipt.' });
    }
});

router.delete('/receipts/:id', requirePtRole('admin', 'super_admin'), async (req, res) => {
    const id = parseInt(req.params.id, 10);
    if (!Number.isFinite(id)) {
        return res.status(400).json({ success: false, message: 'Invalid receipt ID.' });
    }
    try {
        const delRes = await pool.query('DELETE FROM payment_tracker_receipts WHERE id = $1 RETURNING record_id', [
            id,
        ]);
        if (delRes.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'Receipt not found.' });
        }
        const recordId = delRes.rows[0].record_id;
        const [recRes, rcptRes] = await Promise.all([
            pool.query('SELECT * FROM payment_tracker_records WHERE id = $1', [recordId]),
            pool.query(
                'SELECT * FROM payment_tracker_receipts WHERE record_id = $1 ORDER BY received_date ASC NULLS LAST, id ASC',
                [recordId],
            ),
        ]);
        res.json({
            success: true,
            record: recRes.rows[0] ? hydrateRecord(recRes.rows[0], rcptRes.rows) : null,
        });
    } catch (err) {
        console.error('Payment Tracker DELETE /receipts/:id error:', err);
        res.status(500).json({ success: false, message: 'Failed to delete payment receipt.' });
    }
});

// 9. Keywords CRUD (Site & Company)
router.get('/keywords', async (req, res) => {
    try {
        const result = await pool.query(
            'SELECT id, keyword_type, keyword, created_at FROM payment_tracker_keywords ORDER BY keyword_type ASC, keyword ASC',
        );
        res.json({ success: true, keywords: result.rows });
    } catch (err) {
        console.error('Payment Tracker GET /keywords error:', err);
        res.status(500).json({ success: false, message: 'Failed to load keywords.' });
    }
});

router.post('/keywords', requirePtRole('editor', 'admin', 'super_admin'), async (req, res) => {
    const kwType = cleanText(req.body.keyword_type).toLowerCase();
    const keyword = cleanText(req.body.keyword);
    if (!['site', 'company'].includes(kwType)) {
        return res.status(400).json({ success: false, message: 'Keyword type must be site or company.' });
    }
    if (!keyword) {
        return res.status(400).json({ success: false, message: 'Keyword text is required.' });
    }

    try {
        const kwKey = normalizeMatchKey(keyword);
        const dupCheck = await pool.query(
            `SELECT id, keyword FROM payment_tracker_keywords WHERE keyword_type = $1`,
            [kwType],
        );
        const existingKw = dupCheck.rows.find((row) => normalizeMatchKey(row.keyword) === kwKey);
        if (existingKw) {
            return res.status(409).json({
                success: false,
                message: `Keyword already exists as "${existingKw.keyword}".`,
            });
        }

        const ins = await pool.query(
            `INSERT INTO payment_tracker_keywords (keyword_type, keyword)
             VALUES ($1, $2)
             ON CONFLICT (keyword_type, LOWER(TRIM(keyword))) DO NOTHING
             RETURNING id, keyword_type, keyword, created_at`,
            [kwType, keyword],
        );
        if (ins.rows.length === 0) {
            return res.status(409).json({ success: false, message: 'Keyword already exists.' });
        }
        res.json({ success: true, keyword: ins.rows[0] });
    } catch (err) {
        console.error('Payment Tracker POST /keywords error:', err);
        res.status(500).json({ success: false, message: 'Failed to add keyword.' });
    }
});

router.put('/keywords/:id', requirePtRole('editor', 'admin', 'super_admin'), async (req, res) => {
    const id = parseInt(req.params.id, 10);
    const keyword = cleanText(req.body.keyword);
    if (!Number.isFinite(id) || !keyword) {
        return res.status(400).json({ success: false, message: 'Invalid keyword update.' });
    }
    try {
        const curKwRes = await pool.query('SELECT keyword_type FROM payment_tracker_keywords WHERE id = $1', [id]);
        if (curKwRes.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'Keyword not found.' });
        }
        const kwKey = normalizeMatchKey(keyword);
        const allSameType = await pool.query(
            'SELECT id, keyword FROM payment_tracker_keywords WHERE keyword_type = $1 AND id <> $2',
            [curKwRes.rows[0].keyword_type, id],
        );
        const dupKw = allSameType.rows.find((row) => normalizeMatchKey(row.keyword) === kwKey);
        if (dupKw) {
            return res.status(409).json({
                success: false,
                message: `Keyword already exists as "${dupKw.keyword}".`,
            });
        }

        const upd = await pool.query(
            `UPDATE payment_tracker_keywords
             SET keyword = $1
             WHERE id = $2
             RETURNING id, keyword_type, keyword, created_at`,
            [keyword, id],
        );
        if (upd.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'Keyword not found.' });
        }
        res.json({ success: true, keyword: upd.rows[0] });
    } catch (err) {
        console.error('Payment Tracker PUT /keywords/:id error:', err);
        res.status(500).json({ success: false, message: 'Failed to update keyword (may be duplicate).' });
    }
});

router.delete('/keywords/:id', requirePtRole('admin', 'super_admin'), async (req, res) => {
    const id = parseInt(req.params.id, 10);
    if (!Number.isFinite(id)) {
        return res.status(400).json({ success: false, message: 'Invalid keyword ID.' });
    }
    try {
        await pool.query('DELETE FROM payment_tracker_keywords WHERE id = $1', [id]);
        res.json({ success: true });
    } catch (err) {
        console.error('Payment Tracker DELETE /keywords/:id error:', err);
        res.status(500).json({ success: false, message: 'Failed to delete keyword.' });
    }
});

// 8. One-way Sync from report.html (invoice_records) -> payment_tracker_records
// Strictly read-only on invoice_records; never overwrites existing tracker rows or receipts.
router.post('/sync-from-report', requirePtRole('editor', 'admin', 'super_admin'), async (req, res) => {
    const client = await pool.connect();
    try {
        const [existingRes, invRes, kwRes, clientRes] = await Promise.all([
            client.query('SELECT id, invoice_number, supply_month FROM payment_tracker_records'),
            client.query(
                `SELECT id, plate_no, month, site_name, invoice_no, invoice_amount, inv_deduct, deduct_reason, updated_at
                 FROM invoice_records
                 WHERE NULLIF(TRIM(invoice_no), '') IS NOT NULL
                 ORDER BY id ASC`,
            ),
            client.query('SELECT keyword_type, keyword FROM payment_tracker_keywords ORDER BY keyword ASC'),
            client.query(`
                SELECT DISTINCT ON (UPPER(TRIM(plate_no)))
                       UPPER(TRIM(plate_no)) AS plate_no,
                       TRIM(client_name) AS client_name,
                       payment_gap
                FROM (
                    SELECT plate_no, client_name, payment_gap, 1 AS prio, id AS sort_id
                    FROM vehicle_site_log
                    WHERE NULLIF(TRIM(plate_no), '') IS NOT NULL
                      AND NULLIF(TRIM(client_name), '') IS NOT NULL
                    UNION ALL
                    SELECT plate_no, client_name, payment_gap, 2 AS prio, 0 AS sort_id
                    FROM timesheet_vehicles
                    WHERE NULLIF(TRIM(plate_no), '') IS NOT NULL
                      AND NULLIF(TRIM(client_name), '') IS NOT NULL
                ) src
                ORDER BY UPPER(TRIM(plate_no)),
                         CASE WHEN payment_gap IS NOT NULL THEN 0 ELSE 1 END,
                         prio ASC,
                         sort_id DESC
            `),
        ]);

        const existingMap = new Map();
        for (const r of existingRes.rows) {
            const k = normalizeInvoiceNo(r.invoice_number).toUpperCase();
            if (k) existingMap.set(k, r);
        }
        const existingKeys = new Set(existingMap.keys());

        const plateInfoMap = new Map();
        for (const r of clientRes.rows) {
            plateInfoMap.set(r.plate_no, {
                client_name: cleanText(r.client_name),
                payment_gap: toIntOrNull(r.payment_gap),
            });
        }

        const siteKeywords = kwRes.rows
            .filter((k) => k.keyword_type === 'site' && cleanText(k.keyword))
            .map((k) => ({ raw: cleanText(k.keyword), norm: normalizeMatchKey(k.keyword) }))
            .filter((k) => k.norm);
        const companyKeywords = kwRes.rows
            .filter((k) => k.keyword_type === 'company' && cleanText(k.keyword))
            .map((k) => ({ raw: cleanText(k.keyword), norm: normalizeMatchKey(k.keyword) }))
            .filter((k) => k.norm);

        // Group invoice_records rows by normalized invoice_no (strip leading D:: / D ::)
        const grouped = new Map();
        for (const row of invRes.rows) {
            const cleanInv = normalizeInvoiceNo(row.invoice_no);
            if (!cleanInv) continue;
            const key = cleanInv.toUpperCase();

            if (!grouped.has(key)) {
                grouped.set(key, {
                    invoice_number: cleanInv,
                    supplyMonths: new Set(),
                    plates: new Set(),
                    rawSites: new Set(),
                    notes: new Set(),
                    subtotal: 0,
                    rawInvDeduct: 0,
                    latestUpdatedAt: null,
                });
            }
            const g = grouped.get(key);
            const sm = formatSupplyMonth(row.month);
            if (sm) g.supplyMonths.add(sm);
            const plate = cleanText(row.plate_no).toUpperCase();
            if (plate) g.plates.add(plate);
            const site = cleanText(row.site_name);
            if (site) g.rawSites.add(site);
            const note = cleanText(row.deduct_reason);
            if (note) g.notes.add(note);
            g.subtotal += toNum(row.invoice_amount, 0);
            g.rawInvDeduct += toNum(row.inv_deduct, 0);

            if (row.updated_at) {
                const dt = new Date(row.updated_at);
                if (!Number.isNaN(dt.getTime())) {
                    if (!g.latestUpdatedAt || dt > g.latestUpdatedAt) {
                        g.latestUpdatedAt = dt;
                    }
                }
            }
        }

        let inserted = 0;
        let updated = 0;
        let skipped = 0;

        await client.query('BEGIN');
        for (const [key, g] of grouped.entries()) {
            if (existingKeys.has(key)) {
                const exRow = existingMap.get(key);
                const smText = [...g.supplyMonths].join(', ');
                if (exRow && !cleanText(exRow.supply_month) && smText) {
                    await client.query(
                        'UPDATE payment_tracker_records SET supply_month = $1 WHERE id = $2',
                        [smText, exRow.id],
                    );
                    updated++;
                }
                skipped++;
                continue;
            }

            const plateNos = [...g.plates];
            const rawSiteText = [...g.rawSites].join(' | ');
            const normCombinedSite = normalizeMatchKey(rawSiteText);

            // Match client_name & payment_gap from plates
            let clientName = '';
            let paymentGap = null;
            for (const p of plateNos) {
                const info = plateInfoMap.get(p);
                if (info && info.client_name) {
                    if (!clientName) clientName = info.client_name;
                    if (paymentGap === null && info.payment_gap !== null) {
                        paymentGap = info.payment_gap;
                    }
                    if (clientName && paymentGap !== null) break;
                }
            }

            // Match site & company keywords (normalized: Aljoda == Al Joda)
            const matchedSiteKw = siteKeywords.find((k) => normCombinedSite.includes(k.norm));
            const matchedCompanyKw = companyKeywords.find((k) => normCombinedSite.includes(k.norm));
            const siteName = matchedSiteKw ? matchedSiteKw.raw : [...g.rawSites].join(', ');
            const companyName = matchedCompanyKw ? matchedCompanyKw.raw : '';

            const subtotal = Number(g.subtotal.toFixed(2));
            const rawDeduct = Number(g.rawInvDeduct.toFixed(2));
            // Sign inversion: report +500 -> tracker -500; report -500 -> tracker +500
            const trackerDeductions = rawDeduct === 0 ? 0 : Number((-rawDeduct).toFixed(2));
            const balanceAmount = Number((subtotal + trackerDeductions).toFixed(2));
            const autoInvoiceAmount = Number((balanceAmount * 1.15).toFixed(2));
            const deductionNote = [...g.notes].join(' | ');
            const invoiceDate = g.latestUpdatedAt ? g.latestUpdatedAt.toISOString().slice(0, 10) : null;

            await client.query(
                `INSERT INTO payment_tracker_records (
                    client_name, payment_gap, invoice_date, supply_month, invoice_number,
                    plate_nos, site_name, company, raw_sites, subtotal, deductions,
                    deduction_note, invoice_amount, invoice_amount_manual
                 ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,FALSE)`,
                [
                    clientName,
                    paymentGap,
                    invoiceDate,
                    [...g.supplyMonths].join(', '),
                    g.invoice_number,
                    plateNos.join('\n'),
                    siteName,
                    companyName,
                    [...g.rawSites].join(', '),
                    subtotal,
                    trackerDeductions,
                    deductionNote,
                    autoInvoiceAmount,
                ],
            );
            existingKeys.add(key);
            inserted++;
        }
        await client.query('COMMIT');

        res.json({
            success: true,
            inserted,
            updated,
            skipped,
            total_report_invoices: grouped.size,
        });
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        console.error('Payment Tracker POST /sync-from-report error:', err);
        res.status(500).json({ success: false, message: 'Failed to sync invoices from report.' });
    } finally {
        client.release();
    }
});

module.exports = router;