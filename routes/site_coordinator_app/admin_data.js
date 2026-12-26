const express = require('express');
const pool = require('../../config/db');
const liveHub = require('../../services/liveHub');
const { mergeLegacyFiles } = require('./expense_files');
const { verifyToken } = require('../../middlewares/auth');

const router = express.Router();
router.use(verifyToken);

function requireAdmin(req, res, next) {
    const role = String(req.user?.role || '').trim().toLowerCase();
    if (!['admin', 'super_admin', 'super admin', 'superadmin'].includes(role)) {
        return res.status(403).json({ success: false, message: 'Admin access required.' });
    }
    return next();
}
router.use(requireAdmin);

function formatCoordinator(row) {
    return {
        id: row.id,
        full_name: row.full_name,
        phone: row.phone,
        requested_site: row.requested_site,
        approval_status: row.approval_status,
        last_login_at: row.last_login_at || null,
        approved_at: row.approved_at || null,
    };
}

function formatExpenseRow(row) {
    return {
        id: row.id,
        client_uuid: row.client_uuid,
        coordinator_id: row.coordinator_id,
        bill_date: row.bill_date,
        bill_no: row.bill_no || '',
        particulars: row.particulars || '',
        payments: Array.isArray(row.payments_json) ? row.payments_json : [],
        total_amount: Number(row.total_amount || 0),
        bill_file_name: row.bill_file_name || '',
        bill_file_path: row.bill_file_path || '',
        bill_file_mime: row.bill_file_mime || '',
        bill_files: mergeLegacyFiles(row),
        admin_verified: Boolean(row.admin_verified),
        quick_dice_added: Boolean(row.quick_dice_added),
        admin_remark: row.admin_remark || '',
        created_at: row.created_at,
        updated_at: row.updated_at,
    };
}

async function getCoordinatorById(id) {
    const res = await pool.query(
        `SELECT id, full_name, phone, requested_site, approval_status, last_login_at, approved_at
         FROM site_coordinator_users
         WHERE id = $1::integer`,
        [id],
    );
    return res.rows[0] ? formatCoordinator(res.rows[0]) : null;
}

// 1. GET SUMMARY FOR ADMIN DASHBOARD (dynamic per coordinator)
router.get('/:id/summary', async (req, res) => {
    try {
        const id = parseInt(req.params.id, 10);
        if (!Number.isInteger(id) || id <= 0) {
            return res.status(400).json({ success: false, message: 'Invalid coordinator ID.' });
        }

        const coordinator = await getCoordinatorById(id);
        if (!coordinator) {
            return res.status(404).json({ success: false, message: 'Coordinator not found.' });
        }

        const statsRes = await pool.query(
            `SELECT
                COUNT(*)::integer AS expense_count,
                COALESCE(SUM(total_amount), 0)::numeric AS expense_total,
                MAX(bill_date) AS last_expense_date
             FROM site_coordinator_expenses
             WHERE coordinator_id = $1::integer
               AND deleted_at IS NULL`,
            [id],
        );

        const stats = statsRes.rows[0] || {};
        return res.json({
            success: true,
            coordinator,
            stats: {
                expense_count: Number(stats.expense_count || 0),
                expense_total: Number(stats.expense_total || 0),
                last_expense_date: stats.last_expense_date || null,
            },
        });
    } catch (err) {
        console.error('[SiteCoordinator AdminData] Summary error:', err);
        return res.status(500).json({ success: false, message: 'Failed to load coordinator summary.' });
    }
});

// 2. GET ALL EXPENSES FOR A SPECIFIC COORDINATOR
router.get('/:id/expenses', async (req, res) => {
    try {
        const id = parseInt(req.params.id, 10);
        if (!Number.isInteger(id) || id <= 0) {
            return res.status(400).json({ success: false, message: 'Invalid coordinator ID.' });
        }

        const coordinator = await getCoordinatorById(id);
        if (!coordinator) {
            return res.status(404).json({ success: false, message: 'Coordinator not found.' });
        }

        const expRes = await pool.query(
            `SELECT id, client_uuid, coordinator_id, bill_date, bill_no, particulars,
                    payments_json, total_amount, bill_file_name, bill_file_path, bill_file_mime,
                    bill_files_json, bill_file_uploaded_at, admin_verified, quick_dice_added, admin_remark,
                    created_at, updated_at
             FROM site_coordinator_expenses
             WHERE coordinator_id = $1::integer
               AND deleted_at IS NULL
             ORDER BY bill_date DESC, id DESC`,
            [id],
        );

        return res.json({
            success: true,
            coordinator,
            expenses: expRes.rows.map(formatExpenseRow),
        });
    } catch (err) {
        console.error('[SiteCoordinator AdminData] Expenses error:', err);
        return res.status(500).json({ success: false, message: 'Failed to load coordinator expenses.' });
    }
});

// 3. UPDATE ADMIN VERIFY / QUICK DICE / REMARK
router.patch('/:id/expenses/:expenseId/review', async (req, res) => {
    try {
        const id = parseInt(req.params.id, 10);
        const expenseId = parseInt(req.params.expenseId, 10);
        if (!Number.isInteger(id) || id <= 0 || !Number.isInteger(expenseId) || expenseId <= 0) {
            return res.status(400).json({ success: false, message: 'Invalid coordinator or expense ID.' });
        }

        const updates = [];
        const values = [];

        if (typeof req.body.admin_verified === 'boolean') {
            values.push(req.body.admin_verified);
            updates.push(`admin_verified = $${values.length}::boolean`);
        }
        if (typeof req.body.quick_dice_added === 'boolean') {
            values.push(req.body.quick_dice_added);
            updates.push(`quick_dice_added = $${values.length}::boolean`);
        }
        if (typeof req.body.admin_remark === 'string') {
            values.push(req.body.admin_remark.trim().slice(0, 500));
            updates.push(`admin_remark = $${values.length}::text`);
        }

        if (!updates.length) {
            return res.status(400).json({ success: false, message: 'No review fields provided.' });
        }

        values.push(expenseId, id);
        const updateRes = await pool.query(
            `UPDATE site_coordinator_expenses
             SET ${updates.join(', ')}
             WHERE id = $${values.length - 1}::integer
               AND coordinator_id = $${values.length}::integer
               AND deleted_at IS NULL
             RETURNING id, client_uuid, coordinator_id, bill_date, bill_no, particulars,
                       payments_json, total_amount, bill_file_name, bill_file_path, bill_file_mime,
                       bill_files_json, bill_file_uploaded_at, admin_verified, quick_dice_added, admin_remark,
                       created_at, updated_at`,
            values,
        );

        if (updateRes.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'Expense entry not found.' });
        }

        const updated = formatExpenseRow(updateRes.rows[0]);
        liveHub.publish('site_coordinator_expense', {
            action: 'admin_review',
            coordinator_id: id,
            expense_id: expenseId,
        });

        return res.json({ success: true, expense: updated });
    } catch (err) {
        console.error('[SiteCoordinator AdminData] Review update error:', err);
        return res.status(500).json({ success: false, message: 'Failed to save review status.' });
    }
});

module.exports = router;
