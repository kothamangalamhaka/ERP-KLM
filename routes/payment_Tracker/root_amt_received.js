// routes/payment_Tracker/root_amt_received.js
const express = require('express');
const pool = require('../../config/db');
const { requirePtAuth, requirePtRole } = require('../../middlewares/payment_tracker_auth');

const router = express.Router();

// Strictly Super Admin ONLY for all Root Amount Received endpoints
router.use(requirePtAuth, requirePtRole('super_admin'));

function cleanText(v) {
    return v === null || v === undefined ? '' : String(v).trim();
}

function normalizeInvoiceNo(v) {
    return cleanText(v).replace(/^D\s*::\s*/i, '').trim();
}

function normalizeInvoiceKey(v) {
    return normalizeInvoiceNo(v).toUpperCase();
}

function parseAmount(v) {
    if (v === null || v === undefined || String(v).trim() === '') return NaN;
    const cleaned = String(v)
        .replace(/,/g, '')
        .replace(/SAR|AED|INR|\$|₹/gi, '')
        .trim();
    if (!/^-?\d+(\.\d+)?$/.test(cleaned)) return NaN;
    const n = Number(cleaned);
    return Number.isFinite(n) ? Number(n.toFixed(2)) : NaN;
}

const MONTH_MAP = {
    jan: 1, january: 1,
    feb: 2, february: 2,
    mar: 3, march: 3,
    apr: 4, april: 4,
    may: 5,
    jun: 6, june: 6,
    jul: 7, july: 7,
    aug: 8, august: 8,
    sep: 9, sept: 9, september: 9,
    oct: 10, october: 10,
    nov: 11, november: 11,
    dec: 12, december: 12,
};

function isValidYmd(y, m, d) {
    if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return false;
    if (y < 2000 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return false;
    const dt = new Date(Date.UTC(y, m - 1, d));
    return (
        dt.getUTCFullYear() === y &&
        dt.getUTCMonth() === m - 1 &&
        dt.getUTCDate() === d
    );
}

function toIsoDate(y, m, d) {
    if (!isValidYmd(y, m, d)) return null;
    return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function normalizeDateStr(v) {
    const s = cleanText(v);
    if (!s) return null;

    // 1. YYYY-MM-DD or YYYY/MM/DD
    let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T\s].*)?$/);
    if (m) return toIsoDate(Number(m[1]), Number(m[2]), Number(m[3]));

    // 2. DD-MM-YYYY or DD/MM/YYYY
    m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
    if (m) return toIsoDate(Number(m[3]), Number(m[2]), Number(m[1]));

    // 3. DD-MM-YY or DD/MM/YY
    m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2})$/);
    if (m) return toIsoDate(2000 + Number(m[3]), Number(m[2]), Number(m[1]));

    // 4. DD-MMM-YYYY or DD MMM YY (e.g. 15-Dec-2025, 5 Jan 26)
    m = s.match(/^(\d{1,2})[-\s,]+([A-Za-z]+)[-\s,]+(\d{2,4})$/);
    if (m) {
        const mon = MONTH_MAP[m[2].toLowerCase()];
        let yr = Number(m[3]);
        if (yr < 100) yr += 2000;
        if (mon) return toIsoDate(yr, mon, Number(m[1]));
    }

    // 5. Fallback native Date parse
    const dt = new Date(s);
    if (!Number.isNaN(dt.getTime())) {
        return toIsoDate(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
    }
    return null;
}

async function fetchInvoiceLookupMap(clientOrPool, invoiceKeys) {
    if (!invoiceKeys.length) return new Map();

    const recRes = await clientOrPool.query(
        `SELECT r.id,
                r.invoice_number,
                r.client_name,
                r.site_name,
                r.invoice_amount,
                r.invoice_amount_manual,
                r.subtotal,
                r.deductions,
                UPPER(REGEXP_REPLACE(TRIM(COALESCE(r.invoice_number, '')), '^D\\s*::\\s*', '', 'i')) AS norm_key,
                COALESCE(SUM(rc.received_amount), 0) AS already_received
         FROM payment_tracker_records r
         LEFT JOIN payment_tracker_receipts rc ON rc.record_id = r.id
         WHERE UPPER(REGEXP_REPLACE(TRIM(COALESCE(r.invoice_number, '')), '^D\\s*::\\s*', '', 'i')) = ANY($1::text[])
         GROUP BY r.id`,
        [invoiceKeys],
    );

    const recordIds = recRes.rows.map((r) => r.id);
    const existingReceiptsByRecord = new Map();
    if (recordIds.length > 0) {
        const rcRes = await clientOrPool.query(
            `SELECT record_id, received_date, received_amount
             FROM payment_tracker_receipts
             WHERE record_id = ANY($1::int[])`,
            [recordIds],
        );
        for (const row of rcRes.rows) {
            if (!existingReceiptsByRecord.has(row.record_id)) {
                existingReceiptsByRecord.set(row.record_id, new Set());
            }
            const dIso = row.received_date ? new Date(row.received_date).toISOString().slice(0, 10) : '';
            const amtKey = Number(row.received_amount || 0).toFixed(2);
            existingReceiptsByRecord.get(row.record_id).add(`${dIso}|${amtKey}`);
        }
    }

    const map = new Map();
    for (const r of recRes.rows) {
        const subtotal = Number(r.subtotal || 0);
        const deductions = Number(r.deductions || 0);
        const autoInvAmt = Number(((subtotal + deductions) * 1.15).toFixed(2));
        const invAmt = r.invoice_amount_manual ? Number(r.invoice_amount || autoInvAmt) : autoInvAmt;
        const alreadyReceived = Number(Number(r.already_received || 0).toFixed(2));
        const remaining = Number((invAmt - alreadyReceived).toFixed(2));

        map.set(r.norm_key, {
            record_id: r.id,
            invoice_number: r.invoice_number,
            client_name: r.client_name || '',
            site_name: r.site_name || '',
            invoice_amount: invAmt,
            already_received: alreadyReceived,
            remaining_balance: remaining,
            existing_receipt_keys: existingReceiptsByRecord.get(r.id) || new Set(),
        });
    }
    return map;
}

// ---------- 1. VERIFY PASTED ROWS AGAINST SERVER ----------
router.post('/verify', async (req, res) => {
    try {
        const mode = req.body?.mode === 'row_date' ? 'row_date' : 'single_date';
        const defaultDate = normalizeDateStr(req.body?.payment_date);
        const rawRows = Array.isArray(req.body?.rows) ? req.body.rows : [];

        if (rawRows.length === 0) {
            return res.status(400).json({ success: false, message: 'No rows provided to verify.' });
        }
        if (rawRows.length > 2000) {
            return res.status(400).json({ success: false, message: 'Maximum 2000 rows per batch.' });
        }
        if (mode === 'single_date' && !defaultDate) {
            return res.status(400).json({ success: false, message: 'Please select a valid Payment Date.' });
        }

        const keys = [
            ...new Set(
                rawRows
                    .map((r) => normalizeInvoiceKey(r?.invoice_no))
                    .filter(Boolean),
            ),
        ];

        const invMap = await fetchInvoiceLookupMap(pool, keys);
        const runningAddedByRecord = new Map();

        const results = rawRows.map((row, idx) => {
            const rawInv = cleanText(row?.invoice_no);
            const normKey = normalizeInvoiceKey(rawInv);
            const amount = parseAmount(row?.amount);
            const rowDate = mode === 'row_date' ? normalizeDateStr(row?.date) : defaultDate;
            const rowZoho = cleanText(row?.zoho_payment_record_no).slice(0, 120);

            if (!normKey) {
                return {
                    row_index: idx + 1,
                    input_invoice_no: rawInv,
                    input_amount: cleanText(row?.amount),
                    input_date: cleanText(row?.date) || defaultDate || '',
                    status: 'drop',
                    reason: 'Missing Invoice No',
                    matched: false,
                };
            }
            if (!rowDate) {
                return {
                    row_index: idx + 1,
                    input_invoice_no: rawInv,
                    input_amount: Number.isFinite(amount) ? amount : cleanText(row?.amount),
                    input_date: cleanText(row?.date),
                    status: 'drop',
                    reason: 'Invalid Payment Date',
                    matched: false,
                };
            }
            if (!Number.isFinite(amount) || amount <= 0) {
                return {
                    row_index: idx + 1,
                    input_invoice_no: rawInv,
                    input_amount: cleanText(row?.amount),
                    input_date: rowDate,
                    status: 'drop',
                    reason: 'Invalid Amount (must be > 0)',
                    matched: false,
                };
            }

            const hit = invMap.get(normKey);
            if (!hit) {
                return {
                    row_index: idx + 1,
                    input_invoice_no: rawInv,
                    input_amount: amount,
                    input_date: rowDate,
                    status: 'drop',
                    reason: 'Invoice not found on server',
                    matched: false,
                };
            }

            const prevBatchAdded = runningAddedByRecord.get(hit.record_id) || 0;
            const newRemaining = Number((hit.remaining_balance - prevBatchAdded - amount).toFixed(2));
            runningAddedByRecord.set(hit.record_id, Number((prevBatchAdded + amount).toFixed(2)));

            const warnings = [];
            const dupKey = `${rowDate}|${amount.toFixed(2)}`;
            if (hit.existing_receipt_keys.has(dupKey)) {
                warnings.push('Same date & amount already exists');
            }
            if (newRemaining < -0.05) {
                warnings.push(`Exceeds balance by ${Math.abs(newRemaining).toFixed(2)}`);
            }

            return {
                row_index: idx + 1,
                matched: true,
                status: 'ok',
                record_id: hit.record_id,
                invoice_number: hit.invoice_number,
                client_name: hit.client_name,
                site_name: hit.site_name,
                received_date: rowDate,
                received_amount: amount,
                zoho_payment_record_no: rowZoho,
                invoice_amount: hit.invoice_amount,
                already_received: hit.already_received,
                remaining_before: hit.remaining_balance,
                remaining_after: newRemaining,
                warnings,
            };
        });

        const matchedCount = results.filter((r) => r.matched).length;
        const droppedCount = results.length - matchedCount;
        const matchedTotal = Number(
            results
                .filter((r) => r.matched)
                .reduce((sum, r) => sum + Number(r.received_amount || 0), 0)
                .toFixed(2),
        );

        return res.json({
            success: true,
            mode,
            total: results.length,
            matched_count: matchedCount,
            dropped_count: droppedCount,
            matched_total: matchedTotal,
            rows: results,
        });
    } catch (err) {
        console.error('Root Amount Received /verify error:', err.message);
        return res.status(500).json({ success: false, message: 'Failed to verify rows against server.' });
    }
});

// ---------- 2. PUSH ONLY MATCHED ROWS (Drops unmatched silently, never errors batch) ----------
router.post('/push', async (req, res) => {
    const mode = req.body?.mode === 'row_date' ? 'row_date' : 'single_date';
    const defaultDate = normalizeDateStr(req.body?.payment_date);
    const zohoRef = cleanText(req.body?.zoho_payment_record_no).slice(0, 120);
    const rawRows = Array.isArray(req.body?.rows) ? req.body.rows : [];

    if (rawRows.length === 0) {
        return res.status(400).json({ success: false, message: 'No rows provided to push.' });
    }
    if (rawRows.length > 2000) {
        return res.status(400).json({ success: false, message: 'Maximum 2000 rows per batch.' });
    }
    if (mode === 'single_date' && !defaultDate) {
        return res.status(400).json({ success: false, message: 'Please select a valid Payment Date.' });
    }

    const client = await pool.connect();
    try {
        const keys = [
            ...new Set(
                rawRows
                    .map((r) => normalizeInvoiceKey(r?.invoice_no))
                    .filter(Boolean),
            ),
        ];

        await client.query('BEGIN');
        const invMap = await fetchInvoiceLookupMap(client, keys);

        let inserted = 0;
        let dropped = 0;
        let insertedTotal = 0;

        for (const row of rawRows) {
            const normKey = normalizeInvoiceKey(row?.invoice_no);
            const amount = parseAmount(row?.amount);
            const rowDate = mode === 'row_date' ? normalizeDateStr(row?.date) : defaultDate;
            const rowZoho = cleanText(row?.zoho_payment_record_no).slice(0, 120) || zohoRef;

            if (!normKey || !rowDate || !Number.isFinite(amount) || amount <= 0) {
                dropped++;
                continue;
            }
            const hit = invMap.get(normKey);
            if (!hit) {
                dropped++;
                continue;
            }

            await client.query(
                `INSERT INTO payment_tracker_receipts (record_id, received_date, received_amount, zoho_payment_record_no)
                 VALUES ($1, $2, $3, $4)`,
                [hit.record_id, rowDate, amount, rowZoho],
            );
            inserted++;
            insertedTotal = Number((insertedTotal + amount).toFixed(2));
        }

        await client.query('COMMIT');

        return res.json({
            success: true,
            inserted,
            dropped,
            inserted_total: insertedTotal,
            message:
                inserted > 0
                    ? `Pushed ${inserted} matched payment(s) totaling ${insertedTotal.toFixed(2)}${dropped > 0 ? ` (${dropped} unmatched dropped).` : '.'}`
                    : `No matching rows to push (${dropped} dropped).`,
        });
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        console.error('Root Amount Received /push error:', err.message);
        return res.status(500).json({ success: false, message: 'Failed to push matched payments.' });
    } finally {
        client.release();
    }
});

module.exports = router;