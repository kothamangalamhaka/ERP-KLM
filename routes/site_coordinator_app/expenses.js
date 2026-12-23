const express = require('express');
const pool = require('../../config/db');
const liveHub = require('../../services/liveHub');
const { verifyCoordinatorToken } = require('./app');
const { safeUnlinkPublicPath, mergeLegacyFiles } = require('./expense_files');

const router = express.Router();

const ALLOWED_MODES = ['Cash', 'Credit Purchase', 'Card', 'Bank'];

function sanitizePayments(rawPayments) {
    if (!Array.isArray(rawPayments) || rawPayments.length === 0) {
        return { error: 'At least one payment entry is required.' };
    }
    const cleaned = [];
    let total = 0;

    for (const p of rawPayments) {
        const mode = String(p?.paid_by || '').trim();
        if (!ALLOWED_MODES.includes(mode)) {
            return { error: `Invalid payment mode: ${mode}` };
        }
        const amount = Number(p?.amount);
        if (!Number.isFinite(amount) || amount <= 0) {
            return { error: 'Each payment amount must be greater than 0.' };
        }
        const bankName = mode === 'Bank' ? String(p?.bank_name || '').trim() : '';
        if (mode === 'Bank' && !bankName) {
            return { error: 'Bank name is required when Paid By is Bank.' };
        }
        cleaned.push({
            paid_by: mode,
            bank_name: bankName,
            amount: Math.round(amount * 100) / 100,
        });
        total += amount;
    }

    return {
        payments: cleaned,
        total: Math.round(total * 100) / 100,
    };
}

function formatExpenseRow(row) {
    return {
        id: row.id,
        client_uuid: row.client_uuid,
        coordinator_id: row.coordinator_id,
        bill_date: row.bill_date,
        bill_no: row.bill_no || '',
        particulars: row.particulars,
        payments: Array.isArray(row.payments_json) ? row.payments_json : [],
        total_amount: Number(row.total_amount || 0),
        bill_file_name: row.bill_file_name || '',
        bill_file_path: row.bill_file_path || '',
        bill_file_mime: row.bill_file_mime || '',
        bill_files: mergeLegacyFiles(row),
        created_at: row.created_at,
        updated_at: row.updated_at,
    };
}

// 1. LIST MY EXPENSES (Statement View)
router.get('/list', verifyCoordinatorToken, async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT id, client_uuid, coordinator_id, bill_date, bill_no, particulars,
                    payments_json, total_amount, bill_file_name, bill_file_path, bill_file_mime,
                    bill_files_json, bill_file_uploaded_at, created_at, updated_at
             FROM site_coordinator_expenses
             WHERE coordinator_id = $1::integer
               AND deleted_at IS NULL
             ORDER BY bill_date DESC, id DESC`,
            [req.coordinator.id],
        );
        return res.json({
            success: true,
            expenses: result.rows.map(formatExpenseRow),
        });
    } catch (err) {
        console.error('[SiteCoordinator Expenses] List error:', err);
        return res.status(500).json({ success: false, message: 'Failed to load expenses.' });
    }
});

// 2. CREATE / SYNC EXPENSE (Idempotent via client_uuid)
router.post('/sync', verifyCoordinatorToken, async (req, res) => {
    try {
        const clientUuid = String(req.body.client_uuid || '').trim();
        const billDate = String(req.body.bill_date || '').trim();
        const billNo = String(req.body.bill_no || '').trim();
        const particulars = String(req.body.particulars || '').trim();

        if (!clientUuid) {
            return res.status(400).json({ success: false, message: 'client_uuid is required.' });
        }
        if (!/^\d{4}-\d{2}-\d{2}$/.test(billDate)) {
            return res.status(400).json({ success: false, message: 'Valid Bill Date is required.' });
        }
        if (!particulars) {
            return res.status(400).json({ success: false, message: 'Particulars is required.' });
        }

        const payCheck = sanitizePayments(req.body.payments);
        if (payCheck.error) {
            return res.status(400).json({ success: false, message: payCheck.error });
        }

        const upsertRes = await pool.query(
            `INSERT INTO site_coordinator_expenses
                (client_uuid, coordinator_id, bill_date, bill_no, particulars, payments_json, total_amount, deleted_at, updated_at)
             VALUES ($1::varchar, $2::integer, $3::date, $4::varchar, $5::text, $6::jsonb, $7::numeric, NULL, CURRENT_TIMESTAMP)
             ON CONFLICT (client_uuid) DO UPDATE SET
                bill_date = EXCLUDED.bill_date,
                bill_no = EXCLUDED.bill_no,
                particulars = EXCLUDED.particulars,
                payments_json = EXCLUDED.payments_json,
                total_amount = EXCLUDED.total_amount,
                deleted_at = NULL,
                updated_at = CURRENT_TIMESTAMP
             WHERE site_coordinator_expenses.coordinator_id = $2::integer
             RETURNING id, client_uuid, coordinator_id, bill_date, bill_no, particulars,
                       payments_json, total_amount, bill_file_name, bill_file_path, bill_file_mime,
                       bill_files_json, bill_file_uploaded_at, created_at, updated_at`,
            [
                clientUuid,
                req.coordinator.id,
                billDate,
                billNo || null,
                particulars,
                JSON.stringify(payCheck.payments),
                payCheck.total,
            ],
        );

        if (upsertRes.rows.length === 0) {
            return res.status(403).json({ success: false, message: 'Entry belongs to another coordinator.' });
        }

        const expense = formatExpenseRow(upsertRes.rows[0]);
        liveHub.publish('site_coordinator_expense', {
            action: 'upsert',
            coordinator_id: req.coordinator.id,
            expense,
        });

        return res.json({ success: true, expense });
    } catch (err) {
        console.error('[SiteCoordinator Expenses] Sync error:', err);
        return res.status(500).json({ success: false, message: 'Failed to save expense.' });
    }
});

// 3. SOFT DELETE EXPENSE (Offline-safe)
router.delete('/:clientUuid', verifyCoordinatorToken, async (req, res) => {
    try {
        const clientUuid = String(req.params.clientUuid || '').trim();
        if (!clientUuid) {
            return res.status(400).json({ success: false, message: 'Invalid entry ID.' });
        }

        const existingRes = await pool.query(
            `SELECT bill_files_json, bill_file_name, bill_file_path, bill_file_mime, bill_file_uploaded_at, updated_at
             FROM site_coordinator_expenses
             WHERE client_uuid = $1::varchar
               AND coordinator_id = $2::integer`,
            [clientUuid, req.coordinator.id],
        );

        if (existingRes.rows.length > 0) {
            mergeLegacyFiles(existingRes.rows[0]).forEach((f) => safeUnlinkPublicPath(f.file_path));
        }

        const delRes = await pool.query(
            `UPDATE site_coordinator_expenses
             SET deleted_at = CURRENT_TIMESTAMP,
                 bill_files_json = '[]'::jsonb,
                 bill_file_name = NULL,
                 bill_file_path = NULL,
                 bill_file_mime = NULL,
                 updated_at = CURRENT_TIMESTAMP
             WHERE client_uuid = $1::varchar
               AND coordinator_id = $2::integer
             RETURNING id, client_uuid`,
            [clientUuid, req.coordinator.id],
        );

        if (delRes.rows.length > 0) {
            liveHub.publish('site_coordinator_expense', {
                action: 'delete',
                coordinator_id: req.coordinator.id,
                client_uuid: clientUuid,
            });
        }

        return res.json({ success: true, client_uuid: clientUuid });
    } catch (err) {
        console.error('[SiteCoordinator Expenses] Delete error:', err);
        return res.status(500).json({ success: false, message: 'Failed to delete expense.' });
    }
});

module.exports = router;