const express = require('express');
const jwt = require('jsonwebtoken');
const router = express.Router();
const pool = require('../config/db');
const { verifyToken } = require('../middlewares/auth');

const JWT_SECRET = process.env.JWT_SECRET;

function issuePaymentEditToken(scope, user) {
    return jwt.sign({ scope, username: user?.username || 'user' }, JWT_SECRET, { expiresIn: '12h' });
}

function recalcBillingRecordValues(prev, row) {
    const billNrChanged = row.bill_nr !== undefined;
    const billOtChanged = row.bill_ot !== undefined;
    const effNhr = billNrChanged ? parseFloat(row.bill_nr) || 0 : parseFloat(prev.nhr) || 0;
    const effOthr = billOtChanged ? parseFloat(row.bill_ot) || 0 : parseFloat(prev.othr) || 0;
    const effNrate = parseFloat(prev.nrate) || 0;
    const existingOtrate = parseFloat(prev.otrate) || 0;
    const effOtrate =
        existingOtrate > 0
            ? existingOtrate
            : effOthr > 0 && effNrate > 0
              ? Number((effNrate * 0.7).toFixed(4))
              : 0;
    const effVatPct = parseFloat(prev.vat_percent) || 0;
    const effAdjAmt = parseFloat(prev.adjusted_amount) || 0;
    const shouldRecalc = (billNrChanged || billOtChanged) && (effNrate > 0 || effOtrate > 0);

    if (!shouldRecalc) return { shouldRecalc: false };

    const newRent = Number((effNhr * effNrate + effOthr * effOtrate).toFixed(2));
    const newVatAmt = Number((newRent * (effVatPct / 100)).toFixed(2));
    const newTotal = Number((newRent + newVatAmt).toFixed(2));
    const newAfterAdj = Number((newTotal + effAdjAmt).toFixed(2));

    return {
        shouldRecalc: true,
        otrate: effOtrate,
        rent: newRent,
        vat_amount: newVatAmt,
        total: newTotal,
        after_adjustment: newAfterAdj,
    };
}

function requirePaymentEditScope(allowedScopes) {
    return (req, res, next) => {
        const editToken = String(req.headers['x-edit-token'] || req.body?.editToken || '').trim();
        if (!editToken) {
            return res.status(403).json({ success: false, message: 'Security code verification required.' });
        }
        try {
            const decoded = jwt.verify(editToken, JWT_SECRET);
            if (!allowedScopes.includes(decoded.scope)) {
                return res.status(403).json({ success: false, message: 'Insufficient edit scope.' });
            }
            req.editScope = decoded.scope;
            next();
        } catch (_) {
            return res.status(403).json({ success: false, message: 'Edit session expired. Re-enter security code.' });
        }
    };
}

const requireNormalOrMasterEdit = requirePaymentEditScope(['payment_edit', 'payment_master_edit']);
const requireSpecialOrMasterEdit = requirePaymentEditScope(['payment_special_edit', 'payment_master_edit']);
const requireMasterEdit = requirePaymentEditScope(['payment_master_edit']);

// Protect all /payment routes (SSE /events validates query/header token directly)
router.use((req, res, next) => {
    if (req.path === '/events') return next();
    return verifyToken(req, res, next);
});

// 🟢 Live SSE Sync Subscriptions Manager
let reportSseClients = [];

const liveHub = require('../services/liveHub');

function broadcastReportSync(eventPayload) {
    liveHub.publish('payment', eventPayload);
    const dataString = `data: ${JSON.stringify(eventPayload)}\n\n`;
    reportSseClients.forEach((client) => {
        try {
            client.res.write(dataString);
        } catch (e) {
            // dead client will be cleaned up on close
        }
    });
}

// 🟢 SSE Stream Endpoint for Realtime Dashboard
router.get('/events', (req, res) => {
    const token = req.query.token || req.headers['authorization']?.replace('Bearer ', '');
    if (!token) {
        return res.status(401).json({ success: false, message: 'Unauthorized stream' });
    }
    try {
        const decoded = jwt.verify(token, JWT_SECRET);
        if (decoded.scope || decoded.purpose || decoded.module || (!decoded.id && !decoded.role)) {
            return res.status(403).json({ success: false, message: 'Invalid token scope' });
        }
    } catch (_) {
        return res.status(401).json({ success: false, message: 'Invalid or expired stream token' });
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    if (typeof res.flushHeaders === 'function') res.flushHeaders();

    const clientId = req.query.cid || Date.now() + Math.random().toString(36).substr(2, 5);
    reportSseClients.push({ id: clientId, res });

    // Initial connection handshake with current active drafts & locks
    res.write(
        `data: ${JSON.stringify({
            type: 'CONNECTED',
            clientId,
            activeDrafts: Object.values(activeLiveDrafts),
            activeLocks: Object.entries(activeCellLocks).map(([sId, lKey]) => ({
                senderId: sId,
                lockKey: lKey,
            })),
        })}\n\n`,
    );

    // Heartbeat ping every 20 seconds
    const heartbeat = setInterval(() => {
        try {
            res.write(': ping\n\n');
        } catch (e) {
            clearInterval(heartbeat);
        }
    }, 20000);

    req.on('close', () => {
        clearInterval(heartbeat);
        reportSseClients = reportSseClients.filter((c) => c.id !== clientId);
        if (activeCellLocks[clientId]) {
            const lockKey = activeCellLocks[clientId];
            delete activeCellLocks[clientId];
            broadcastReportSync({ type: 'CELL_UNLOCKED_BY_KEY', lockKey });
        }

        const cancelledKeys = [];
        Object.keys(activeLiveDrafts).forEach((key) => {
            if (activeLiveDrafts[key].senderId === clientId) {
                cancelledKeys.push(activeLiveDrafts[key]);
                delete activeLiveDrafts[key];
            }
        });

        if (cancelledKeys.length > 0) {
            broadcastReportSync({
                type: 'LIVE_DRAFTS_CANCELLED',
                senderId: clientId,
                drafts: cancelledKeys,
            });
        }
    });
});

// 🟢 Get existing invoice data
router.get('/get-invoice', async (req, res) => {
    try {
        const { plate_no, month } = req.query;
        const result = await pool.query('SELECT * FROM invoice_records WHERE plate_no = $1 AND month = $2', [
            plate_no,
            month,
        ]);
        res.json({ success: true, data: result.rows });
    } catch (err) {
        res.json({ success: false, message: err.message });
    }
});

// 🟢 Save or Update Invoice Data (Single Entry)
router.post('/save-invoice', async (req, res) => {
    try {
        const { plate_no, month, site_name, invoice_no, bill_no, bill_nr, bill_ot, invoice_amount } = req.body;

        const check = await pool.query(
            'SELECT id FROM invoice_records WHERE plate_no = $1 AND month = $2 AND site_name = $3',
            [plate_no, month, site_name],
        );

        if (check.rows.length > 0) {
            await pool.query(
                'UPDATE invoice_records SET invoice_no=$1, bill_no=$2, bill_nr=$3, bill_ot=$4, invoice_amount=$5, updated_at=CURRENT_TIMESTAMP WHERE plate_no=$6 AND month=$7 AND site_name=$8',
                [invoice_no, bill_no, bill_nr, bill_ot, invoice_amount, plate_no, month, site_name],
            );
        } else {
            await pool.query(
                'INSERT INTO invoice_records (plate_no, month, site_name, invoice_no, bill_no, bill_nr, bill_ot, invoice_amount) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
                [plate_no, month, site_name, invoice_no, bill_no, bill_nr, bill_ot, invoice_amount],
            );
        }
        res.json({ success: true, message: 'Invoice Info Saved Successfully!' });
    } catch (err) {
        res.json({ success: false, message: err.message });
    }
});

// 🟢 Verify Security Code for Edit Mode
router.post('/verify-security', (req, res) => {
    const { code } = req.body;
    const validCode = process.env.EDIT_SECURITY_CODE;
    if (!validCode) {
        return res.status(500).json({ success: false, message: 'EDIT_SECURITY_CODE is not configured!' });
    }

    if (code === validCode) {
        res.json({ success: true, editToken: issuePaymentEditToken('payment_edit', req.user) });
    } else {
        res.json({ success: false, message: 'Invalid Security Code!' });
    }
});

// 🟢 Verify Security Code for Special Edit Mode (Clear & V.Bill)
router.post('/verify-special-security', (req, res) => {
    const { code } = req.body;
    const validCode = process.env.SPECIAL_EDIT_CODE;
    if (!validCode) {
        return res.status(500).json({ success: false, message: 'SPECIAL_EDIT_CODE is not configured!' });
    }

    if (code === validCode) {
        res.json({ success: true, editToken: issuePaymentEditToken('payment_special_edit', req.user) });
    } else {
        res.json({ success: false, message: 'Invalid Security Code!' });
    }
});

// 🟢 Verify Security Code for Master Edit Mode (Both Normal & Special)
router.post('/verify-master-security', (req, res) => {
    const { code } = req.body;
    const validCode = process.env.MASTER_EDIT_CODE;
    if (!validCode) {
        return res.status(500).json({ success: false, message: 'MASTER_EDIT_CODE is not configured!' });
    }

    if (code === validCode) {
        res.json({ success: true, editToken: issuePaymentEditToken('payment_master_edit', req.user) });
    } else {
        res.json({ success: false, message: 'Invalid Master Security Code!' });
    }
});

// 🟢 Save Inline Edited Bulk Data from Table
router.post('/save-inline-edits', requireNormalOrMasterEdit, async (req, res) => {
    let client;
    try {
        const { records } = req.body;
        if (!records || !Array.isArray(records)) {
            return res.json({
                success: false,
                message: 'Invalid data format received.',
            });
        }

        client = await pool.connect();
        await client.query('BEGIN');

        for (let row of records) {
            const { month, plate, site, inv_nr, inv_ot, inv_no, inv_amount, bill_no } = row;
            if (!month || !plate) continue;

            const checkInv = await client.query(
                'SELECT id FROM invoice_records WHERE plate_no = $1 AND month = $2 AND site_name = $3',
                [plate, month, site],
            );

            if (checkInv.rows.length > 0) {
                await client.query(
                    'UPDATE invoice_records SET invoice_no=$1, bill_no=$2, bill_nr=$3, bill_ot=$4, invoice_amount=$5, updated_at=CURRENT_TIMESTAMP WHERE plate_no=$6 AND month=$7 AND site_name=$8',
                    [inv_no, bill_no, inv_nr ?? null, inv_ot ?? null, inv_amount ?? null, plate, month, site],
                );
            } else {
                if (inv_no !== '' || bill_no !== '' || inv_nr !== null || inv_ot !== null || inv_amount !== null) {
                    await client.query(
                        'INSERT INTO invoice_records (plate_no, month, site_name, invoice_no, bill_no, bill_nr, bill_ot, invoice_amount, zoho) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)',
                        [plate, month, site, inv_no, bill_no, inv_nr, inv_ot, inv_amount, 'No'],
                    );
                }
            }
        }

        await client.query('COMMIT');
        records.forEach((r) => {
            const p = String(r.plate || '').trim();
            const s = String(r.site || '').trim();
            const m = String(r.month || '').trim();
            Object.keys(activeLiveDrafts).forEach((k) => {
                if (k.startsWith(`${p}_${s}_${m}_`)) {
                    delete activeLiveDrafts[k];
                }
            });
        });
        broadcastReportSync({ type: 'INLINE_EDITS_SAVED', records });
        res.json({ success: true, message: 'Edits saved successfully!' });
    } catch (err) {
        if (client) await client.query('ROLLBACK');
        console.error('Bulk Edit Error:', err);
        res.json({ success: false, message: err.message });
    } finally {
        if (client) client.release();
    }
});

// 🟢 Broadcast Hook for Python Bulk Save
router.post('/notify-sync', (req, res) => {
    const { eventType, records } = req.body;
    if (records && Array.isArray(records)) {
        records.forEach((r) => {
            const p = String(r.plate || r.plate_no || '').trim();
            const s = String(r.site || r.site_name || '').trim();
            const m = String(r.month || '').trim();
            Object.keys(activeLiveDrafts).forEach((k) => {
                if (k.startsWith(`${p}_${s}_${m}_`)) {
                    delete activeLiveDrafts[k];
                }
            });
        });
        broadcastReportSync({ type: eventType || 'INLINE_EDITS_SAVED', records });
    }
    res.json({ success: true });
});

// 🟢 In-memory Active Cell Locks and Active Unsaved Drafts
let activeCellLocks = {};
let activeLiveDrafts = {}; // Key: plate_site_month_field -> { plate, site, month, field, value, senderId }

// 🟢 Realtime Input Keystroke Sync (without saving to DB)
router.post('/live-typing-sync', (req, res) => {
    const { senderId, plate, site, month, field, value } = req.body;
    if (plate && field !== undefined) {
        const cleanPlate = String(plate).trim();
        const cleanSite = String(site || '').trim();
        const cleanMonth = String(month || '').trim();
        const cleanField = String(field).trim();
        const draftKey = `${cleanPlate}_${cleanSite}_${cleanMonth}_${cleanField}`;

        activeLiveDrafts[draftKey] = {
            plate: cleanPlate,
            site: cleanSite,
            month: cleanMonth,
            field: cleanField,
            value: value !== null && value !== undefined ? String(value) : '',
            senderId,
        };

        broadcastReportSync({
            type: 'LIVE_TYPING_UPDATE',
            senderId,
            plate: cleanPlate,
            site: cleanSite,
            month: cleanMonth,
            field: cleanField,
            value: value !== null && value !== undefined ? String(value) : '',
        });
    }
    res.json({ success: true });
});

// 🟢 Cell Focus Lock/Unlock Sync
router.post('/cell-lock-sync', (req, res) => {
    const { senderId, action, plate, site, month, field } = req.body;
    const lockKey = `${String(plate).trim()}_${String(site || '').trim()}_${String(month || '').trim()}_${String(field).trim()}`;

    if (action === 'LOCK') {
        activeCellLocks[senderId] = lockKey;
        broadcastReportSync({
            type: 'CELL_LOCKED',
            senderId,
            lockKey,
            plate: String(plate).trim(),
            site: String(site || '').trim(),
            month: String(month || '').trim(),
            field: String(field).trim(),
        });
    } else if (action === 'UNLOCK') {
        delete activeCellLocks[senderId];
        broadcastReportSync({
            type: 'CELL_UNLOCKED',
            senderId,
            lockKey,
            plate: String(plate).trim(),
            site: String(site || '').trim(),
            month: String(month || '').trim(),
            field: String(field).trim(),
        });
    }
    res.json({ success: true });
});

// 🟢 Clear all locks and unsaved live drafts held by a client (on Save, Cancel or Exit edit mode)
router.post('/clear-client-locks', (req, res) => {
    const { senderId } = req.body;
    if (senderId) {
        if (activeCellLocks[senderId]) {
            const lockKey = activeCellLocks[senderId];
            delete activeCellLocks[senderId];
            broadcastReportSync({
                type: 'CELL_UNLOCKED_BY_KEY',
                lockKey,
            });
        }

        const cancelledKeys = [];
        Object.keys(activeLiveDrafts).forEach((key) => {
            if (activeLiveDrafts[key].senderId === senderId) {
                cancelledKeys.push(activeLiveDrafts[key]);
                delete activeLiveDrafts[key];
            }
        });

        if (cancelledKeys.length > 0) {
            broadcastReportSync({
                type: 'LIVE_DRAFTS_CANCELLED',
                senderId,
                drafts: cancelledKeys,
            });
        }
    }
    res.json({ success: true });
});

// 🟢 Internal Fallback for Special Rules (Avoids 401 token mismatch across modules)
router.get('/special-rules-cache', async (req, res) => {
    try {
        const rules = await pool.query('SELECT * FROM timesheet_special_rules WHERE is_active = true');
        res.json({ success: true, data: rules.rows });
    } catch (err) {
        res.json({ success: false, data: [] });
    }
});

// 🟢 Fetch Master Report Data (With Owner, Rate & Plate Change Logs)
router.get('/master-report-data', async (req, res) => {
    try {
        const { month, year } = req.query;
        const fullMonth = `${month} ${year}`;

        const [vehicles, sites, drivers, timesheets, invoices, billing, owners, rates, plateChanges] =
            await Promise.all([
                pool.query(
                    'SELECT plate_no, owner_name, site_name, vehicle_type, vat, asset_code FROM timesheet_vehicles ORDER BY plate_no ASC',
                ),
                pool.query(
                    "SELECT plate_no, site_name, TO_CHAR(work_start_date, 'YYYY-MM-DD') AS work_start_date, TO_CHAR(work_end_date, 'YYYY-MM-DD') AS work_end_date, rate, field_co, site_co, vehicle_type, status, work_order_no, asset_code FROM vehicle_site_log ORDER BY work_start_date ASC NULLS LAST, site_name ASC",
                ),
                pool.query(
                    "SELECT plate_no, driver_name, TO_CHAR(work_start_date, 'YYYY-MM-DD') AS work_start_date, TO_CHAR(work_end_date, 'YYYY-MM-DD') AS work_end_date FROM vehicle_driver_log ORDER BY work_start_date ASC NULLS LAST",
                ),
                pool.query(
                    'SELECT plate_no, record_date, calc_time, bd FROM timesheet_daily_records WHERE month=$1 AND year=$2',
                    [month, year],
                ),
                pool.query('SELECT * FROM invoice_records WHERE month=$1 ORDER BY id DESC', [fullMonth]),
                pool.query('SELECT * FROM billing_records WHERE billing_month=$1 ORDER BY id DESC', [fullMonth]),
                pool.query(
                    "SELECT plate_no, owner_name, vat, TO_CHAR(work_start_date, 'YYYY-MM-DD') AS work_start_date, TO_CHAR(work_end_date, 'YYYY-MM-DD') AS work_end_date, status FROM vehicle_owner_log ORDER BY work_start_date DESC NULLS LAST",
                ),
                pool.query(
                    "SELECT plate_no, site_name, rate, TO_CHAR(work_start_date, 'YYYY-MM-DD') AS work_start_date, TO_CHAR(work_end_date, 'YYYY-MM-DD') AS work_end_date, status FROM vehicle_rate_log ORDER BY work_start_date DESC NULLS LAST",
                ),
                pool.query(
                    "SELECT old_plate_no, new_plate_no, TO_CHAR(change_date, 'YYYY-MM-DD') as change_date FROM vehicle_plate_log ORDER BY change_date ASC",
                ),
            ]);

        res.json({
            success: true,
            vehicles: vehicles.rows,
            sites: sites.rows,
            drivers: drivers.rows,
            timesheets: timesheets.rows,
            invoices: invoices.rows,
            billing: billing.rows,
            owners: owners.rows,
            rates: rates.rows,
            plateChanges: plateChanges.rows,
        });
    } catch (err) {
        res.json({ success: false, message: err.message });
    }
});

// Fetch several report months in one request. The vehicle and history tables are
// shared by every month, so reading and transferring them once avoids flooding
// the database pool when the batch report screen is opened.
router.post('/master-report-data-batch', async (req, res) => {
    try {
        const validMonths = [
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
        const requestedMonths = Array.isArray(req.body?.months) ? req.body.months : [];

        if (requestedMonths.length === 0 || requestedMonths.length > 24) {
            return res.status(400).json({
                success: false,
                message: 'Select between 1 and 24 months.',
            });
        }

        const normalizedMonths = requestedMonths.map((item) => ({
            month: String(item.month || '').trim(),
            year: Number(item.year),
        }));
        const hasInvalidMonth = normalizedMonths.some(
            (item) =>
                !validMonths.includes(item.month) ||
                !Number.isInteger(item.year) ||
                item.year < 2000 ||
                item.year > 2100,
        );

        if (hasInvalidMonth) {
            return res.status(400).json({
                success: false,
                message: 'Invalid month or year in batch request.',
            });
        }

        const uniqueMonths = Array.from(
            new Map(normalizedMonths.map((item) => [`${item.month} ${item.year}`, item])).values(),
        );
        const timesheetParams = [];
        const timesheetConditions = uniqueMonths.map((item, index) => {
            timesheetParams.push(item.month, item.year);
            return `(month=$${index * 2 + 1} AND year=$${index * 2 + 2})`;
        });
        const fullMonths = uniqueMonths.map((item) => `${item.month} ${item.year}`);

        const [vehicles, sites, drivers, timesheets, invoices, billing, owners, rates, plateChanges] =
            await Promise.all([
                pool.query(
                    'SELECT plate_no, owner_name, site_name, vehicle_type, vat, asset_code FROM timesheet_vehicles ORDER BY plate_no ASC',
                ),
                pool.query(
                    "SELECT plate_no, site_name, TO_CHAR(work_start_date, 'YYYY-MM-DD') AS work_start_date, TO_CHAR(work_end_date, 'YYYY-MM-DD') AS work_end_date, rate, field_co, site_co, vehicle_type, status, work_order_no, asset_code FROM vehicle_site_log ORDER BY work_start_date ASC NULLS LAST, site_name ASC",
                ),
                pool.query(
                    "SELECT plate_no, driver_name, TO_CHAR(work_start_date, 'YYYY-MM-DD') AS work_start_date, TO_CHAR(work_end_date, 'YYYY-MM-DD') AS work_end_date FROM vehicle_driver_log ORDER BY work_start_date ASC NULLS LAST",
                ),
                pool.query(
                    `SELECT plate_no, record_date, calc_time, bd, month, year
         FROM timesheet_daily_records
         WHERE ${timesheetConditions.join(' OR ')}`,
                    timesheetParams,
                ),
                pool.query('SELECT * FROM invoice_records WHERE month = ANY($1::text[]) ORDER BY id DESC', [
                    fullMonths,
                ]),
                pool.query('SELECT * FROM billing_records WHERE billing_month = ANY($1::text[]) ORDER BY id DESC', [
                    fullMonths,
                ]),
                pool.query(
                    "SELECT plate_no, owner_name, vat, TO_CHAR(work_start_date, 'YYYY-MM-DD') AS work_start_date, TO_CHAR(work_end_date, 'YYYY-MM-DD') AS work_end_date, status FROM vehicle_owner_log ORDER BY work_start_date DESC NULLS LAST",
                ),
                pool.query(
                    "SELECT plate_no, site_name, rate, TO_CHAR(work_start_date, 'YYYY-MM-DD') AS work_start_date, TO_CHAR(work_end_date, 'YYYY-MM-DD') AS work_end_date, status FROM vehicle_rate_log ORDER BY work_start_date DESC NULLS LAST",
                ),
                pool.query(
                    "SELECT old_plate_no, new_plate_no, TO_CHAR(change_date, 'YYYY-MM-DD') as change_date FROM vehicle_plate_log ORDER BY change_date ASC",
                ),
            ]);

        res.json({
            success: true,
            vehicles: vehicles.rows,
            sites: sites.rows,
            drivers: drivers.rows,
            timesheets: timesheets.rows,
            invoices: invoices.rows,
            billing: billing.rows,
            owners: owners.rows,
            rates: rates.rows,
            plateChanges: plateChanges.rows,
        });
    } catch (err) {
        console.error('Batch master report error:', err.message);
        res.status(500).json({ success: false, message: err.message });
    }
});

// 🟢 Save Accounts Note via Double Click
router.post('/save-accounts-note', async (req, res) => {
    try {
        const { plate_no, month, site_name, accounts_note } = req.body;
        const check = await pool.query(
            'SELECT id FROM invoice_records WHERE plate_no = $1 AND month = $2 AND site_name = $3',
            [plate_no, month, site_name],
        );

        if (check.rows.length > 0) {
            await pool.query(
                'UPDATE invoice_records SET accounts_note=$1, updated_at=CURRENT_TIMESTAMP WHERE plate_no=$2 AND month=$3 AND site_name=$4',
                [accounts_note, plate_no, month, site_name],
            );
        } else {
            await pool.query(
                'INSERT INTO invoice_records (plate_no, month, site_name, invoice_no, bill_nr, accounts_note) VALUES ($1, $2, $3, $4, $5, $6)',
                [plate_no, month, site_name, '', 0, accounts_note],
            );
        }
        res.json({ success: true });
    } catch (err) {
        res.json({ success: false, message: err.message });
    }
});

// 🟢 Save Bulk Special Edits (V.Bill Notes, Supplier, Driver values & Invoice Deduct)
router.post('/save-bulk-vbill-notes', requireSpecialOrMasterEdit, async (req, res) => {
    let client;
    try {
        const { records } = req.body;
        if (!records || !Array.isArray(records)) {
            return res.json({ success: false, message: 'Invalid data format.' });
        }
        client = await pool.connect();
        await client.query('BEGIN');

        const savedRecords = [];
        const failedRows = [];

        for (let i = 0; i < records.length; i++) {
            const row = records[i];
            const spName = `sp_vbill_${i}`;
            try {
                await client.query(`SAVEPOINT ${spName}`);

                const checkBill = await client.query(
                    'SELECT id, nhr, nrate, othr, otrate, vat_percent, adjusted_amount FROM billing_records WHERE plate_no=$1 AND billing_month=$2 AND site_name=$3',
                    [row.plate_no, row.month, row.site_name],
                );

                const hasBillingChange =
                    row.remark !== undefined ||
                    row.bill_nr !== undefined ||
                    row.bill_ot !== undefined ||
                    row.driver_ot !== undefined ||
                    row.driver_amount !== undefined;

                if (hasBillingChange) {
                    if (checkBill.rows.length > 0) {
                        const recalc = recalcBillingRecordValues(checkBill.rows[0], row);
                        await client.query(
                            `UPDATE billing_records
                 SET remark = CASE WHEN $5 THEN $1 ELSE remark END,
                     nhr = CASE WHEN $6 THEN $7 ELSE nhr END,
                     othr = CASE WHEN $8 THEN $9 ELSE othr END,
                     driver_ot = CASE WHEN $10 THEN $11 ELSE driver_ot END,
                     driver_amount = CASE WHEN $12 THEN $13 ELSE driver_amount END,
                     otrate = CASE WHEN $14 THEN $15 ELSE otrate END,
                     rent = CASE WHEN $14 THEN $16 ELSE rent END,
                     vat_amount = CASE WHEN $14 THEN $17 ELSE vat_amount END,
                     total = CASE WHEN $14 THEN $18 ELSE total END,
                     after_adjustment = CASE WHEN $14 THEN $19 ELSE after_adjustment END
                 WHERE plate_no=$2 AND billing_month=$3 AND site_name=$4`,
                            [
                                row.remark ?? '-',
                                row.plate_no,
                                row.month,
                                row.site_name,
                                row.remark !== undefined,
                                row.bill_nr !== undefined,
                                row.bill_nr ?? null,
                                row.bill_ot !== undefined,
                                row.bill_ot ?? null,
                                row.driver_ot !== undefined,
                                row.driver_ot ?? null,
                                row.driver_amount !== undefined,
                                row.driver_amount ?? null,
                                recalc.shouldRecalc,
                                recalc.shouldRecalc ? recalc.otrate : null,
                                recalc.shouldRecalc ? recalc.rent : null,
                                recalc.shouldRecalc ? recalc.vat_amount : null,
                                recalc.shouldRecalc ? recalc.total : null,
                                recalc.shouldRecalc ? recalc.after_adjustment : null,
                            ],
                        );
                    } else {
                        await client.query(
                            `INSERT INTO billing_records
                 (plate_no, billing_month, site_name, remark, nhr, othr, driver_ot, driver_amount)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
                            [
                                row.plate_no,
                                row.month,
                                row.site_name,
                                row.remark ?? '-',
                                row.bill_nr ?? null,
                                row.bill_ot ?? null,
                                row.driver_ot ?? null,
                                row.driver_amount ?? null,
                            ],
                        );
                    }
                }

                if (row.inv_deduct !== undefined || row.deduct_reason !== undefined || row.crn_no !== undefined) {
                    const checkInv = await client.query(
                        'SELECT id FROM invoice_records WHERE plate_no = $1 AND month = $2 AND site_name = $3',
                        [row.plate_no, row.month, row.site_name],
                    );
                    if (checkInv.rows.length > 0) {
                        await client.query(
                            `UPDATE invoice_records SET 
                  inv_deduct = CASE WHEN $7 THEN $1 ELSE inv_deduct END,
                  deduct_reason = CASE WHEN $8 THEN $2 ELSE deduct_reason END,
                  crn_no = CASE WHEN $9 THEN $3 ELSE crn_no END,
                  updated_at = CURRENT_TIMESTAMP 
                 WHERE plate_no = $4 AND month = $5 AND site_name = $6`,
                            [
                                row.inv_deduct ?? 0,
                                row.deduct_reason ?? '',
                                row.crn_no ?? '',
                                row.plate_no,
                                row.month,
                                row.site_name,
                                row.inv_deduct !== undefined,
                                row.deduct_reason !== undefined,
                                row.crn_no !== undefined,
                            ],
                        );
                    } else {
                        await client.query(
                            "INSERT INTO invoice_records (plate_no, month, site_name, inv_deduct, deduct_reason, crn_no, invoice_no, bill_nr, bill_ot) VALUES ($1, $2, $3, $4, $5, $6, '', 0, 0)",
                            [
                                row.plate_no,
                                row.month,
                                row.site_name,
                                row.inv_deduct ?? 0,
                                row.deduct_reason ?? '',
                                row.crn_no ?? '',
                            ],
                        );
                    }
                }

                await client.query(`RELEASE SAVEPOINT ${spName}`);
                savedRecords.push(row);
            } catch (rowErr) {
                await client.query(`ROLLBACK TO SAVEPOINT ${spName}`);
                failedRows.push({
                    plate: row.plate_no,
                    month: row.month,
                    site: row.site_name,
                    column: 'Database',
                    reason: rowErr.message,
                });
            }
        }
        await client.query('COMMIT');
        savedRecords.forEach((r) => {
            const p = String(r.plate_no || '').trim();
            const s = String(r.site_name || '').trim();
            const m = String(r.month || '').trim();
            Object.keys(activeLiveDrafts).forEach((k) => {
                if (k.startsWith(`${p}_${s}_${m}_`)) {
                    delete activeLiveDrafts[k];
                }
            });
        });
        if (savedRecords.length > 0) {
            broadcastReportSync({ type: 'SPECIAL_EDITS_SAVED', records: savedRecords });
        }
        res.json({ success: true, savedCount: savedRecords.length, failedRows });
    } catch (err) {
        if (client) await client.query('ROLLBACK');
        res.json({ success: false, message: err.message });
    } finally {
        if (client) client.release();
    }
});

// 🟢 Save Generic Text Notes (PWAS, ERP, Payment Status, Accounts Note, diff_clear) via Double Click / Checkbox
router.post('/save-text-note', async (req, res) => {
    try {
        const { plate_no, month, site_name, field, value } = req.body;

        const allowedFields = ['accounts_note', 'pwas', 'erp', 'payment_status', 'zoho', 'diff_clear'];
        if (!allowedFields.includes(field)) {
            return res.json({
                success: false,
                message: 'Invalid field name: ' + field,
            });
        }

        // 🟢 ഡാറ്റ കൃത്യമായി ഉണ്ടോ എന്ന് നോക്കി Update അല്ലെങ്കിൽ Insert ചെയ്യുന്നു
        const check = await pool.query(
            'SELECT id FROM invoice_records WHERE plate_no = $1 AND month = $2 AND site_name = $3',
            [plate_no, month, site_name],
        );

        if (check.rows.length > 0) {
            await pool.query(
                `UPDATE invoice_records SET ${field} = $1, updated_at = CURRENT_TIMESTAMP WHERE plate_no = $2 AND month = $3 AND site_name = $4`,
                [value, plate_no, month, site_name],
            );
        } else {
            await pool.query(
                `INSERT INTO invoice_records (plate_no, month, site_name, ${field}, invoice_no, bill_nr, bill_ot) 
         VALUES ($1, $2, $3, $4, '', 0, 0)`,
                [plate_no, month, site_name, value],
            );
        }

        broadcastReportSync({
            type: 'TEXT_NOTE_SAVED',
            record: { plate_no, month, site_name, field, value },
        });
        res.json({ success: true });
    } catch (err) {
        console.error(`Error saving text note (${field}):`, err.message);
        res.json({ success: false, message: err.message });
    }
});

// 🟢 Save Master Edits (Both Invoice Data and Special Billing Data in ONE Transaction)
router.post('/save-master-edits', requireMasterEdit, async (req, res) => {
    let client;
    try {
        const { invoiceRecords, billingRecords } = req.body;
        client = await pool.connect();
        await client.query('BEGIN');

        const failedRows = [];

        // 1. Save Normal Invoice Records (including inv_deduct & deduct_reason)
        if (Array.isArray(invoiceRecords)) {
            for (let i = 0; i < invoiceRecords.length; i++) {
                let row = invoiceRecords[i];
                const spName = `sp_master_inv_${i}`;
                try {
                    await client.query(`SAVEPOINT ${spName}`);
                    let {
                        month,
                        plate,
                        site,
                        inv_nr,
                        inv_ot,
                        inv_nr_rate,
                        inv_ot_rate,
                        inv_no,
                        inv_amount,
                        bill_no,
                        inv_deduct,
                        deduct_reason,
                        crn_no,
                    } = row;
                    if (!month || !plate) continue;

                    const checkInv = await client.query(
                        'SELECT id, bill_nr, bill_ot, inv_nr_rate, inv_ot_rate, invoice_amount, deduct_reason FROM invoice_records WHERE plate_no = $1 AND month = $2 AND site_name = $3',
                        [plate, month, site],
                    );

                    const ex = checkInv.rows[0] || {};
                    if (
                        inv_nr_rate !== undefined ||
                        inv_ot_rate !== undefined ||
                        inv_amount !== undefined ||
                        inv_nr !== undefined ||
                        inv_ot !== undefined
                    ) {
                        const effNr = Number(inv_nr !== undefined ? inv_nr : ex.bill_nr || 0) || 0;
                        const effOt = Number(inv_ot !== undefined ? inv_ot : ex.bill_ot || 0) || 0;
                        const effNrRate = inv_nr_rate !== undefined ? inv_nr_rate : ex.inv_nr_rate;
                        const effOtRate = inv_ot_rate !== undefined ? inv_ot_rate : ex.inv_ot_rate;
                        const effAmt = inv_amount !== undefined ? inv_amount : ex.invoice_amount;
                        const effReason = deduct_reason !== undefined ? deduct_reason : ex.deduct_reason || '';

                        if (
                            (effNrRate !== null && effNrRate !== undefined) ||
                            (effOtRate !== null && effOtRate !== undefined)
                        ) {
                            const expectedSub = Number(
                                (effNr * Number(effNrRate || 0) + effOt * Number(effOtRate || 0)).toFixed(2),
                            );
                            if (
                                effAmt === null ||
                                effAmt === undefined ||
                                (Number(effAmt) === 0 && inv_amount === undefined)
                            ) {
                                inv_amount = expectedSub;
                            } else {
                                const diff = Number((Number(effAmt) - expectedSub).toFixed(2));
                                const baseReason = String(effReason || '')
                                    .replace(/\s*\|\s*Inv Rate Diff:\s*[+-]?\d+(?:\.\d+)?/g, '')
                                    .replace(/Inv Rate Diff:\s*[+-]?\d+(?:\.\d+)?\s*\|\s*/g, '')
                                    .replace(/Inv Rate Diff:\s*[+-]?\d+(?:\.\d+)?/g, '')
                                    .trim();
                                if (Math.abs(diff) >= 0.01) {
                                    const sign = diff > 0 ? '+' : '';
                                    const tag = `Inv Rate Diff: ${sign}${diff.toFixed(2)}`;
                                    deduct_reason = baseReason ? `${baseReason} | ${tag}` : tag;
                                } else if (baseReason !== String(effReason || '').trim()) {
                                    deduct_reason = baseReason;
                                }
                            }
                        }
                    }

                    if (checkInv.rows.length > 0) {
                        await client.query(
                            `UPDATE invoice_records SET 
              invoice_no = CASE WHEN $14 THEN $1 ELSE invoice_no END,
              bill_no = CASE WHEN $15 THEN $2 ELSE bill_no END,
              bill_nr = CASE WHEN $16 THEN $3 ELSE bill_nr END,
              bill_ot = CASE WHEN $17 THEN $4 ELSE bill_ot END,
              inv_nr_rate = CASE WHEN $18 THEN $5 ELSE inv_nr_rate END,
              inv_ot_rate = CASE WHEN $19 THEN $6 ELSE inv_ot_rate END,
              invoice_amount = CASE WHEN $20 THEN $7 ELSE invoice_amount END,
              inv_deduct = CASE WHEN $21 THEN $8 ELSE inv_deduct END,
              deduct_reason = CASE WHEN $22 THEN $9 ELSE deduct_reason END,
              crn_no = CASE WHEN $23 THEN $10 ELSE crn_no END,
              updated_at = CURRENT_TIMESTAMP 
             WHERE plate_no=$11 AND month=$12 AND site_name=$13`,
                            [
                                inv_no ?? '',
                                bill_no ?? '',
                                inv_nr ?? null,
                                inv_ot ?? null,
                                inv_nr_rate ?? null,
                                inv_ot_rate ?? null,
                                inv_amount ?? null,
                                inv_deduct ?? 0,
                                deduct_reason ?? '',
                                crn_no ?? '',
                                plate,
                                month,
                                site,
                                inv_no !== undefined,
                                bill_no !== undefined,
                                inv_nr !== undefined,
                                inv_ot !== undefined,
                                inv_nr_rate !== undefined,
                                inv_ot_rate !== undefined,
                                inv_amount !== undefined,
                                inv_deduct !== undefined,
                                deduct_reason !== undefined,
                                crn_no !== undefined,
                            ],
                        );
                    } else {
                        await client.query(
                            "INSERT INTO invoice_records (plate_no, month, site_name, invoice_no, bill_no, bill_nr, bill_ot, inv_nr_rate, inv_ot_rate, invoice_amount, inv_deduct, deduct_reason, crn_no, zoho) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 'No')",
                            [
                                plate,
                                month,
                                site,
                                inv_no ?? '',
                                bill_no ?? '',
                                inv_nr ?? null,
                                inv_ot ?? null,
                                inv_nr_rate ?? null,
                                inv_ot_rate ?? null,
                                inv_amount ?? null,
                                inv_deduct ?? 0,
                                deduct_reason ?? '',
                                crn_no ?? '',
                            ],
                        );
                    }
                    await client.query(`RELEASE SAVEPOINT ${spName}`);
                } catch (rowErr) {
                    await client.query(`ROLLBACK TO SAVEPOINT ${spName}`);
                    failedRows.push({
                        plate: row.plate || '',
                        month: row.month || '',
                        site: row.site || '',
                        column: 'Invoice Row',
                        reason: rowErr.message,
                    });
                }
            }
        }

        // 2. Save Special Billing Records
        if (Array.isArray(billingRecords)) {
            for (let row of billingRecords) {
                const checkBill = await client.query(
                    'SELECT id, nhr, nrate, othr, otrate, vat_percent, adjusted_amount FROM billing_records WHERE plate_no=$1 AND billing_month=$2 AND site_name=$3',
                    [row.plate_no, row.month, row.site_name],
                );

                if (checkBill.rows.length > 0) {
                    const recalc = recalcBillingRecordValues(checkBill.rows[0], row);
                    await client.query(
                        `UPDATE billing_records
             SET remark = CASE WHEN $5 THEN $1 ELSE remark END,
                 nhr = CASE WHEN $6 THEN $7 ELSE nhr END,
                 othr = CASE WHEN $8 THEN $9 ELSE othr END,
                 driver_ot = CASE WHEN $10 THEN $11 ELSE driver_ot END,
                 driver_amount = CASE WHEN $12 THEN $13 ELSE driver_amount END,
                 otrate = CASE WHEN $14 THEN $15 ELSE otrate END,
                 rent = CASE WHEN $14 THEN $16 ELSE rent END,
                 vat_amount = CASE WHEN $14 THEN $17 ELSE vat_amount END,
                 total = CASE WHEN $14 THEN $18 ELSE total END,
                 after_adjustment = CASE WHEN $14 THEN $19 ELSE after_adjustment END
             WHERE plate_no=$2 AND billing_month=$3 AND site_name=$4`,
                        [
                            row.remark ?? '-',
                            row.plate_no,
                            row.month,
                            row.site_name,
                            row.remark !== undefined,
                            row.bill_nr !== undefined,
                            row.bill_nr ?? null,
                            row.bill_ot !== undefined,
                            row.bill_ot ?? null,
                            row.driver_ot !== undefined,
                            row.driver_ot ?? null,
                            row.driver_amount !== undefined,
                            row.driver_amount ?? null,
                            recalc.shouldRecalc,
                            recalc.shouldRecalc ? recalc.otrate : null,
                            recalc.shouldRecalc ? recalc.rent : null,
                            recalc.shouldRecalc ? recalc.vat_amount : null,
                            recalc.shouldRecalc ? recalc.total : null,
                            recalc.shouldRecalc ? recalc.after_adjustment : null,
                        ],
                    );
                } else {
                    await client.query(
                        `INSERT INTO billing_records
             (plate_no, billing_month, site_name, remark, nhr, othr, driver_ot, driver_amount)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
                        [
                            row.plate_no,
                            row.month,
                            row.site_name,
                            row.remark ?? '-',
                            row.bill_nr ?? null,
                            row.bill_ot ?? null,
                            row.driver_ot ?? null,
                            row.driver_amount ?? null,
                        ],
                    );
                }
            }
        }

        await client.query('COMMIT');
        if (Array.isArray(invoiceRecords)) {
            invoiceRecords.forEach((r) => {
                const p = String(r.plate || '').trim();
                const s = String(r.site || '').trim();
                const m = String(r.month || '').trim();
                Object.keys(activeLiveDrafts).forEach((k) => {
                    if (k.startsWith(`${p}_${s}_${m}_`)) delete activeLiveDrafts[k];
                });
            });
        }
        if (Array.isArray(billingRecords)) {
            billingRecords.forEach((r) => {
                const p = String(r.plate_no || '').trim();
                const s = String(r.site_name || '').trim();
                const m = String(r.month || '').trim();
                Object.keys(activeLiveDrafts).forEach((k) => {
                    if (k.startsWith(`${p}_${s}_${m}_`)) delete activeLiveDrafts[k];
                });
            });
        }
        broadcastReportSync({
            type: 'MASTER_EDITS_SAVED',
            invoiceRecords,
            billingRecords,
        });
        res.json({
            success: true,
            failedRows,
            message: 'Master Edits Saved Successfully!',
        });
    } catch (err) {
        if (client) await client.query('ROLLBACK');
        console.error('Master Edit Save Error:', err);
        res.json({ success: false, message: err.message });
    } finally {
        if (client) client.release();
    }
});

module.exports = router;
