const express = require('express');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const multer = require('multer');
const pool = require('../../config/db');
const liveHub = require('../../services/liveHub');
const { verifyCoordinatorToken } = require('./app');

const router = express.Router();

const PUBLIC_ROOT = path.resolve(__dirname, '../../public');
const UPLOAD_ROOT = path.resolve(__dirname, '../../public/uploads/Site_Coordinator_Expenses');
fs.mkdirSync(UPLOAD_ROOT, { recursive: true });

const ALLOWED_EXT = new Set(['.pdf', '.png', '.jpg', '.jpeg']);
const ALLOWED_MIME = new Set(['application/pdf', 'image/png', 'image/jpeg', 'image/jpg']);

function safeFolderName(name, fallbackId) {
    const cleaned = String(name || '')
        .trim()
        .replace(/[^a-zA-Z0-9 _-]+/g, '')
        .replace(/\s+/g, '_')
        .slice(0, 60);
    return cleaned || `user_${fallbackId}`;
}

function safeUnlinkPublicPath(publicPath) {
    if (!publicPath || typeof publicPath !== 'string') return;
    const rel = publicPath.replace(/^\/+/, '');
    const full = path.resolve(PUBLIC_ROOT, rel);
    if (!full.startsWith(UPLOAD_ROOT + path.sep)) return;
    fs.unlink(full, () => {});
}

function mergeLegacyFiles(row) {
    const list = Array.isArray(row.bill_files_json) ? [...row.bill_files_json] : [];
    if (row.bill_file_path && !list.some((f) => f.file_path === row.bill_file_path)) {
        list.unshift({
            file_id: 'legacy',
            file_name: row.bill_file_name || path.basename(row.bill_file_path),
            file_path: row.bill_file_path,
            mime_type: row.bill_file_mime || '',
            size: 0,
            uploaded_at: row.bill_file_uploaded_at || row.updated_at || null,
        });
    }
    return list;
}

const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        const folder = safeFolderName(req.coordinator.full_name, req.coordinator.id);
        req._scUploadFolder = folder;
        const dir = path.join(UPLOAD_ROOT, folder);
        fs.mkdirSync(dir, { recursive: true });
        cb(null, dir);
    },
    filename: (req, file, cb) => {
        const ext = path.extname(file.originalname || '').toLowerCase();
        const safeUuid = String(req.params.clientUuid || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48) || 'bill';
        const suffix = crypto.randomBytes(5).toString('hex');
        cb(null, `${safeUuid}_${suffix}${ext}`);
    },
});

const upload = multer({
    storage,
    limits: { fileSize: 15 * 1024 * 1024, files: 10 }, // up to 10 files, 15MB each
    fileFilter: (req, file, cb) => {
        const ext = path.extname(file.originalname || '').toLowerCase();
        const mime = String(file.mimetype || '').toLowerCase();
        if (!ALLOWED_EXT.has(ext) || !ALLOWED_MIME.has(mime)) {
            return cb(new Error('Only PDF, PNG, JPG, and JPEG files are allowed.'));
        }
        cb(null, true);
    },
});

// 1. UPLOAD SINGLE OR MULTIPLE FILES (saves under public/uploads/Site_Coordinator_Expenses/<User_Name>/)
router.post('/upload/:clientUuid', verifyCoordinatorToken, (req, res) => {
    upload.array('bill_file', 10)(req, res, async (err) => {
        if (err) {
            return res.status(400).json({ success: false, message: err.message || 'File upload failed.' });
        }
        const files = Array.isArray(req.files) ? req.files : [];
        if (!files.length) {
            return res.status(400).json({ success: false, message: 'No file received.' });
        }

        const clientUuid = String(req.params.clientUuid || '').trim();
        const folder = req._scUploadFolder || safeFolderName(req.coordinator.full_name, req.coordinator.id);
        const nowIso = new Date().toISOString();

        const newItems = files.map((f) => ({
            file_id: crypto.randomUUID(),
            file_name: path.basename(f.originalname || f.filename).slice(0, 255),
            file_path: `/uploads/Site_Coordinator_Expenses/${folder}/${f.filename}`,
            mime_type: f.mimetype || '',
            size: f.size || 0,
            uploaded_at: nowIso,
        }));

        try {
            const existingRes = await pool.query(
                `SELECT id, bill_files_json, bill_file_name, bill_file_path, bill_file_mime, bill_file_uploaded_at, updated_at
                 FROM site_coordinator_expenses
                 WHERE client_uuid = $1::varchar
                   AND coordinator_id = $2::integer
                   AND deleted_at IS NULL`,
                [clientUuid, req.coordinator.id],
            );

            if (existingRes.rows.length === 0) {
                files.forEach((f) => fs.unlink(f.path, () => {}));
                return res.status(404).json({
                    success: false,
                    message: 'Expense entry not found. Please sync the expense first.',
                });
            }

            const merged = [...mergeLegacyFiles(existingRes.rows[0]), ...newItems];
            const latest = merged[merged.length - 1];

            await pool.query(
                `UPDATE site_coordinator_expenses
                 SET bill_files_json = $1::jsonb,
                     bill_file_name = $2::varchar,
                     bill_file_path = $3::text,
                     bill_file_mime = $4::varchar,
                     bill_file_uploaded_at = CURRENT_TIMESTAMP,
                     updated_at = CURRENT_TIMESTAMP
                 WHERE client_uuid = $5::varchar
                   AND coordinator_id = $6::integer`,
                [
                    JSON.stringify(merged),
                    latest ? latest.file_name : null,
                    latest ? latest.file_path : null,
                    latest ? latest.mime_type : null,
                    clientUuid,
                    req.coordinator.id,
                ],
            );

            liveHub.publish('site_coordinator_expense', {
                action: 'file_upload',
                coordinator_id: req.coordinator.id,
                client_uuid: clientUuid,
                bill_files: merged,
            });

            return res.json({
                success: true,
                client_uuid: clientUuid,
                bill_files: merged,
                uploaded_count: newItems.length,
            });
        } catch (dbErr) {
            files.forEach((f) => fs.unlink(f.path, () => {}));
            console.error('[SiteCoordinator ExpenseFiles] Upload DB error:', dbErr);
            return res.status(500).json({ success: false, message: 'Failed to save file metadata.' });
        }
    });
});

// 2. REMOVE A SINGLE ATTACHED FILE (from disk + DB)
router.delete('/:clientUuid/:fileId', verifyCoordinatorToken, async (req, res) => {
    try {
        const clientUuid = String(req.params.clientUuid || '').trim();
        const fileId = String(req.params.fileId || '').trim();
        if (!clientUuid || !fileId) {
            return res.status(400).json({ success: false, message: 'Invalid file request.' });
        }

        const existingRes = await pool.query(
            `SELECT id, bill_files_json, bill_file_name, bill_file_path, bill_file_mime, bill_file_uploaded_at, updated_at
             FROM site_coordinator_expenses
             WHERE client_uuid = $1::varchar
               AND coordinator_id = $2::integer`,
            [clientUuid, req.coordinator.id],
        );

        if (existingRes.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'Expense entry not found.' });
        }

        const allFiles = mergeLegacyFiles(existingRes.rows[0]);
        const target = allFiles.find((f) => f.file_id === fileId);
        const remaining = allFiles.filter((f) => f.file_id !== fileId);

        if (target && target.file_path) {
            safeUnlinkPublicPath(target.file_path);
        }

        const latest = remaining[remaining.length - 1] || null;
        await pool.query(
            `UPDATE site_coordinator_expenses
             SET bill_files_json = $1::jsonb,
                 bill_file_name = $2::varchar,
                 bill_file_path = $3::text,
                 bill_file_mime = $4::varchar,
                 updated_at = CURRENT_TIMESTAMP
             WHERE client_uuid = $5::varchar
               AND coordinator_id = $6::integer`,
            [
                JSON.stringify(remaining),
                latest ? latest.file_name : null,
                latest ? latest.file_path : null,
                latest ? latest.mime_type : null,
                clientUuid,
                req.coordinator.id,
            ],
        );

        liveHub.publish('site_coordinator_expense', {
            action: 'file_delete',
            coordinator_id: req.coordinator.id,
            client_uuid: clientUuid,
            bill_files: remaining,
        });

        return res.json({ success: true, client_uuid: clientUuid, bill_files: remaining });
    } catch (err) {
        console.error('[SiteCoordinator ExpenseFiles] Delete error:', err);
        return res.status(500).json({ success: false, message: 'Failed to delete file.' });
    }
});

module.exports = { router, safeUnlinkPublicPath, mergeLegacyFiles };