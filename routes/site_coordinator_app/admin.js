const express = require('express');
const pool = require('../../config/db');
const liveHub = require('../../services/liveHub');
const { verifyToken } = require('../../middlewares/auth');

const router = express.Router();

function requireAdmin(req, res, next) {
    const roleNorm = String(req.user?.role || '').trim().toLowerCase();
    if (!['super_admin', 'super admin', 'superadmin', 'admin'].includes(roleNorm)) {
        return res.status(403).json({ success: false, message: 'Admin access required.' });
    }
    return next();
}

router.use(verifyToken, requireAdmin);
router.use((req, res, next) => {
    const roleNorm = String(req.user?.role || '').trim().toLowerCase();
    if (!['admin', 'super admin', 'super_admin', 'superadmin'].includes(roleNorm)) {
        return res.status(403).json({
            success: false,
            message: 'Access Denied: Admin or Super Admin only.',
        });
    }
    next();
});

function publicUserRow(row) {
    return {
        id: row.id,
        full_name: row.full_name,
        phone: row.phone,
        requested_site: row.requested_site,
        approval_status: row.approval_status,
        reject_reason: row.reject_reason || null,
        approved_by: row.approved_by || null,
        approved_at: row.approved_at || null,
        last_login_at: row.last_login_at || null,
        created_at: row.created_at,
        updated_at: row.updated_at,
    };
}

// ==========================================
// 1. LIST ALL COORDINATORS
//    Sort order: Pending FIRST (newest first) -> Approved (A-Z) -> Rejected (A-Z)
// ==========================================
router.get('/list', async (req, res) => {
    try {
        const result = await pool.query(`
            SELECT id, full_name, phone, requested_site, approval_status, reject_reason,
                   approved_by, approved_at, last_login_at, created_at, updated_at
            FROM site_coordinator_users
            ORDER BY
                CASE approval_status
                    WHEN 'pending' THEN 0
                    WHEN 'approved' THEN 1
                    ELSE 2
                END ASC,
                CASE WHEN approval_status = 'pending' THEN created_at END DESC,
                LOWER(full_name) ASC
        `);

        const coordinators = result.rows.map(publicUserRow);
        const counts = {
            total: coordinators.length,
            pending: coordinators.filter((c) => c.approval_status === 'pending').length,
            approved: coordinators.filter((c) => c.approval_status === 'approved').length,
            rejected: coordinators.filter((c) => c.approval_status === 'rejected').length,
        };

        return res.json({ success: true, counts, coordinators });
    } catch (err) {
        console.error('[SiteCoordinator Admin] List error:', err);
        return res.status(500).json({ success: false, message: 'Failed to load coordinators.' });
    }
});

// ==========================================
// 2. APPROVE / REJECT / RESET TO PENDING
// ==========================================
router.patch('/:id/decision', async (req, res) => {
    try {
        const id = parseInt(req.params.id, 10);
        const decision = String(req.body.decision || '').trim().toLowerCase();
        const reason = String(req.body.reason || '').trim() || null;
        const adminName = String(req.user?.username || req.body.admin_name || 'Admin').trim();

        if (!Number.isInteger(id) || id <= 0) {
            return res.status(400).json({ success: false, message: 'Invalid coordinator ID.' });
        }
        if (!['approved', 'rejected', 'pending'].includes(decision)) {
            return res.status(400).json({
                success: false,
                message: "Decision must be 'approved', 'rejected', or 'pending'.",
            });
        }

        const updateRes = await pool.query(
            `UPDATE site_coordinator_users
             SET approval_status = $1::varchar,
                 reject_reason = $2::text,
                 approved_by = CASE WHEN $1::varchar = 'approved' THEN $3::varchar ELSE approved_by END,
                 approved_at = CASE WHEN $1::varchar = 'approved' THEN CURRENT_TIMESTAMP ELSE approved_at END,
                 updated_at = CURRENT_TIMESTAMP
             WHERE id = $4::integer
             RETURNING id, full_name, phone, requested_site, approval_status, reject_reason,
                       approved_by, approved_at, last_login_at, created_at, updated_at`,
            [decision, decision === 'rejected' ? reason : null, adminName, id],
        );

        if (updateRes.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'Coordinator not found.' });
        }

        const user = publicUserRow(updateRes.rows[0]);

        liveHub.publish('site_coordinator', {
            action: 'decision',
            user,
        });

        return res.json({
            success: true,
            message: `Coordinator ${decision}.`,
            user,
        });
    } catch (err) {
        console.error('[SiteCoordinator Admin] Decision error:', err);
        return res.status(500).json({ success: false, message: 'Failed to update status.' });
    }
});

// ==========================================
// 3. DELETE COORDINATOR (For rejected/test accounts)
// ==========================================
router.delete('/:id', async (req, res) => {
    try {
        const id = parseInt(req.params.id, 10);
        if (!Number.isInteger(id) || id <= 0) {
            return res.status(400).json({ success: false, message: 'Invalid coordinator ID.' });
        }

        const delRes = await pool.query(
            'DELETE FROM site_coordinator_users WHERE id = $1 RETURNING id, full_name',
            [id],
        );

        if (delRes.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'Coordinator not found.' });
        }

        liveHub.publish('site_coordinator', {
            action: 'deleted',
            id,
        });

        return res.json({
            success: true,
            message: 'Coordinator deleted.',
            deleted: delRes.rows[0],
        });
    } catch (err) {
        console.error('[SiteCoordinator Admin] Delete error:', err);
        return res.status(500).json({ success: false, message: 'Failed to delete coordinator.' });
    }
});

module.exports = router;