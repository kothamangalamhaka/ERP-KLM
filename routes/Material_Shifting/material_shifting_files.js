const express = require('express');
const router = express.Router();
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const multer = require('multer');
const jwt = require('jsonwebtoken');
const archiver = require('archiver');
const pool = require('../../config/db');

const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET || JWT_SECRET === 'fallback_secret') {
    throw new Error('CRITICAL SECURITY ERROR: JWT_SECRET must be explicitly set in .env');
}

const UPLOAD_ROOT = path.resolve(__dirname, '../../public/uploads/Material_Shifting');
fs.mkdirSync(UPLOAD_ROOT, { recursive: true });

const DOC_COL_MAP = {
    po: 'po_file',
    quote: 'quote_file',
    delivery_note: 'delivery_note_file',
};

const ALLOWED_EXT = new Set(['.pdf', '.png', '.jpg', '.jpeg', '.webp', '.xlsx', '.xls', '.doc', '.docx']);

async function authenticateMSUser(req, res, next) {
    try {
        let token = null;
        const authHeader = req.headers.authorization;
        if (authHeader && authHeader.startsWith('Bearer ')) {
            token = authHeader.split(' ')[1].trim();
        } else if (req.query && req.query.token) {
            token = String(req.query.token).trim();
        }
        if (!token) {
            return res.status(401).json({ success: false, detail: 'Authentication required.' });
        }

        const decoded = jwt.verify(token, JWT_SECRET);
        if (decoded.module !== 'material_shifting') {
            return res.status(403).json({ success: false, detail: 'Invalid module token.' });
        }

        const { rows } = await pool.query(
            'SELECT id, username, role, is_verified FROM material_shifting_users WHERE id = $1',
            [decoded.user_id],
        );
        if (!rows.length || !rows[0].is_verified) {
            return res.status(403).json({
                success: false,
                detail: 'Account not verified by Super Admin.',
            });
        }
        req.msUser = rows[0];
        next();
    } catch (err) {
        return res.status(401).json({ success: false, detail: 'Invalid or expired session.' });
    }
}

const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        cb(null, UPLOAD_ROOT);
    },
    filename: (req, file, cb) => {
        const ext = path.extname(file.originalname || '').toLowerCase();
        const safeBase = path
            .basename(file.originalname || 'file', ext)
            .replace(/[^a-zA-Z0-9_-]/g, '_')
            .slice(0, 40);
        const unique = crypto.randomBytes(6).toString('hex');
        cb(null, `${Date.now()}_${unique}_${safeBase}${ext}`);
    },
});

const upload = multer({
    storage,
    limits: { fileSize: 25 * 1024 * 1024 },
    fileFilter: (req, file, cb) => {
        const ext = path.extname(file.originalname || '').toLowerCase();
        if (!ALLOWED_EXT.has(ext)) {
            return cb(new Error('Unsupported file type. Allowed: PDF, Images, Excel, Word.'));
        }
        cb(null, true);
    },
});

function resolveSafeFilePath(storedFilename) {
    if (!storedFilename) return null;
    const cleaned = String(storedFilename).replace(/\\/g, '/').replace(/^\/+/, '');
    if (!cleaned || cleaned.includes('..')) return null;
    const resolved = path.resolve(UPLOAD_ROOT, cleaned);
    if (!resolved.startsWith(UPLOAD_ROOT + path.sep)) {
        return null;
    }
    return resolved;
}

function findFileInUploadRoot(targetName, dir = UPLOAD_ROOT) {
    const safeBase = path.basename(String(targetName || ''));
    if (!safeBase) return null;
    let entries = [];
    try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
        return null;
    }
    for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isFile() && entry.name === safeBase) {
            return full;
        }
        if (entry.isDirectory()) {
            const found = findFileInUploadRoot(safeBase, full);
            if (found) return found;
        }
    }
    return null;
}

function verifyDeleteCode(req, res) {
    const expectedCode = process.env.MS_DELETE_CODE;
    if (!expectedCode) {
        res.status(500).json({
            success: false,
            detail: 'MS_DELETE_CODE is not configured in .env.',
        });
        return false;
    }
    const providedCode = String(req.headers['x-delete-code'] || '');
    if (
        providedCode.length !== expectedCode.length ||
        !crypto.timingSafeEqual(Buffer.from(providedCode), Buffer.from(expectedCode))
    ) {
        res.status(403).json({ success: false, detail: 'Invalid delete security code.' });
        return false;
    }
    return true;
}

router.post('/upload-doc-json', authenticateMSUser, async (req, res) => {
    try {
        const origName = String(req.body?.filename || 'file');
        const rawB64 = String(req.body?.content_base64 || '');
        if (!rawB64) {
            return res.status(400).json({ success: false, detail: 'No file content provided.' });
        }
        const ext = path.extname(origName).toLowerCase();
        if (!ALLOWED_EXT.has(ext)) {
            return res.status(400).json({
                success: false,
                detail: 'Unsupported file type. Allowed: PDF, Images, Excel, Word.',
            });
        }
        const base64Data = rawB64.includes(',') ? rawB64.split(',', 2)[1] : rawB64;
        const buf = Buffer.from(base64Data, 'base64');
        if (!buf.length || buf.length > 25 * 1024 * 1024) {
            return res.status(400).json({ success: false, detail: 'File empty or exceeds 25MB limit.' });
        }
        const safeBase = path
            .basename(origName, ext)
            .replace(/[^a-zA-Z0-9_-]/g, '_')
            .slice(0, 40);
        const unique = crypto.randomBytes(6).toString('hex');
        const finalName = `${Date.now()}_${unique}_${safeBase}${ext}`;
        const destPath = resolveSafeFilePath(finalName);
        if (!destPath) {
            return res.status(400).json({ success: false, detail: 'Invalid filename.' });
        }
        fs.writeFileSync(destPath, buf);
        return res.json({ success: true, filename: finalName });
    } catch (err) {
        return res.status(500).json({ success: false, detail: err.message });
    }
});

router.post('/upload-doc', authenticateMSUser, upload.single('file'), async (req, res) => {
    if (!req.file) {
        return res.status(400).json({ success: false, detail: 'No file uploaded.' });
    }
    return res.json({ success: true, filename: req.file.filename });
});

router.get(/^\/view-file\/(.+)$/, authenticateMSUser, async (req, res) => {
    let relName = '';
    try {
        relName = decodeURIComponent(req.params[0] || '');
    } catch {
        return res.status(400).json({ success: false, detail: 'Invalid path.' });
    }
    let filePath = resolveSafeFilePath(relName);
    if (!filePath || !fs.existsSync(filePath)) {
        filePath = findFileInUploadRoot(relName);
    }
    if (!filePath || !fs.existsSync(filePath)) {
        return res.status(404).json({ success: false, detail: 'File not found.' });
    }
    if (req.query.download === '1') {
        return res.download(filePath, path.basename(filePath));
    }
    return res.sendFile(filePath);
});

router.delete(/^\/delete-file\/(.+)$/, authenticateMSUser, async (req, res) => {
    if (!verifyDeleteCode(req, res)) return;
    let relName = '';
    try {
        relName = decodeURIComponent(req.params[0] || '');
    } catch {
        return res.status(400).json({ success: false, detail: 'Invalid path.' });
    }
    const filePath = resolveSafeFilePath(relName);
    if (filePath && fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
    }
    return res.json({ success: true });
});

// Upload or Replace File for an Entry
router.post('/upload/:entryId/:docType', authenticateMSUser, upload.single('file'), async (req, res) => {
    const entryId = parseInt(req.params.entryId, 10);
    const colName = DOC_COL_MAP[req.params.docType];
    if (!entryId || !colName) {
        if (req.file && req.file.path && fs.existsSync(req.file.path)) {
            fs.unlinkSync(req.file.path);
        }
        return res.status(400).json({ success: false, detail: 'Invalid entry ID or document type.' });
    }
    if (!req.file) {
        return res.status(400).json({ success: false, detail: 'No file uploaded.' });
    }

    try {
        const existing = await pool.query(
            `SELECT ${colName} AS old_file FROM material_shifting_entries WHERE id = $1`,
            [entryId],
        );
        if (!existing.rows.length) {
            fs.unlinkSync(req.file.path);
            return res.status(404).json({ success: false, detail: 'Entry not found.' });
        }

        const oldFile = existing.rows[0].old_file;
        await pool.query(
            `UPDATE material_shifting_entries SET ${colName} = $1, updated_at = CURRENT_TIMESTAMP WHERE id = $2`,
            [req.file.filename, entryId],
        );

        if (oldFile) {
            const oldPath = resolveSafeFilePath(oldFile);
            if (oldPath && fs.existsSync(oldPath)) {
                fs.unlinkSync(oldPath);
            }
        }

        return res.json({ success: true, filename: req.file.filename });
    } catch (err) {
        if (req.file && req.file.path && fs.existsSync(req.file.path)) {
            fs.unlinkSync(req.file.path);
        }
        return res.status(500).json({ success: false, detail: err.message });
    }
});

// View Inline or Download File
router.get('/view/:entryId/:docType', authenticateMSUser, async (req, res) => {
    const entryId = parseInt(req.params.entryId, 10);
    const colName = DOC_COL_MAP[req.params.docType];
    if (!entryId || !colName) {
        return res.status(400).json({ success: false, detail: 'Invalid request.' });
    }

    try {
        const { rows } = await pool.query(
            `SELECT ${colName} AS file_name FROM material_shifting_entries WHERE id = $1`,
            [entryId],
        );
        if (!rows.length || !rows[0].file_name) {
            return res.status(404).json({ success: false, detail: 'File not found.' });
        }

        const filePath = resolveSafeFilePath(rows[0].file_name);
        if (!filePath || !fs.existsSync(filePath)) {
            return res.status(404).json({ success: false, detail: 'File missing on server.' });
        }

        if (req.query.download === '1') {
            return res.download(filePath, rows[0].file_name);
        }
        return res.sendFile(filePath);
    } catch (err) {
        return res.status(500).json({ success: false, detail: err.message });
    }
});

// Delete File
router.delete('/:entryId/:docType', authenticateMSUser, async (req, res) => {
    const expectedCode = process.env.MS_DELETE_CODE;
    if (!expectedCode) {
        return res.status(500).json({
            success: false,
            detail: 'MS_DELETE_CODE is not configured in .env.',
        });
    }
    const providedCode = String(req.headers['x-delete-code'] || '');
    if (
        providedCode.length !== expectedCode.length ||
        !crypto.timingSafeEqual(Buffer.from(providedCode), Buffer.from(expectedCode))
    ) {
        return res.status(403).json({ success: false, detail: 'Invalid delete security code.' });
    }

    const entryId = parseInt(req.params.entryId, 10);
    const colName = DOC_COL_MAP[req.params.docType];
    if (!entryId || !colName) {
        return res.status(400).json({ success: false, detail: 'Invalid request.' });
    }

    try {
        const { rows } = await pool.query(
            `SELECT ${colName} AS file_name FROM material_shifting_entries WHERE id = $1`,
            [entryId],
        );
        if (!rows.length) {
            return res.status(404).json({ success: false, detail: 'Entry not found.' });
        }

        const oldFile = rows[0].file_name;
        await pool.query(
            `UPDATE material_shifting_entries SET ${colName} = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = $1`,
            [entryId],
        );

        if (oldFile) {
            const oldPath = resolveSafeFilePath(oldFile);
            if (oldPath && fs.existsSync(oldPath)) {
                fs.unlinkSync(oldPath);
            }
        }

        return res.json({ success: true });
    } catch (err) {
        return res.status(500).json({ success: false, detail: err.message });
    }
});

// Bulk ZIP Download for Purchase Bills (named by Bill No)
router.post('/download-bills-zip', authenticateMSUser, async (req, res) => {
    try {
        const bills = Array.isArray(req.body?.bills) ? req.body.bills : [];
        if (!bills.length) {
            return res.status(400).json({ success: false, detail: 'No bill files provided.' });
        }

        const usedNames = new Set();
        const entries = [];

        for (let i = 0; i < bills.length; i++) {
            const rawFile = String(bills[i]?.file_name || '').trim();
            if (!rawFile) continue;

            let filePath = resolveSafeFilePath(rawFile);
            if (!filePath || !fs.existsSync(filePath)) {
                filePath = findFileInUploadRoot(rawFile);
            }
            if (!filePath || !fs.existsSync(filePath)) continue;

            const ext = path.extname(filePath) || path.extname(rawFile) || '';
            const rawBillNo = String(bills[i]?.bill_no || '').trim();
            let baseName = rawBillNo
                .replace(/[<>:"/\\|?*\x00-\x1F]+/g, '_')
                .replace(/^\.+|\.+$/g, '')
                .trim();
            if (!baseName) baseName = `Bill_${i + 1}`;

            let entryName = `${baseName}${ext}`;
            let counter = 2;
            while (usedNames.has(entryName.toLowerCase())) {
                entryName = `${baseName}_${counter}${ext}`;
                counter++;
            }
            usedNames.add(entryName.toLowerCase());
            entries.push({ filePath, entryName });
        }

        if (!entries.length) {
            return res.status(404).json({ success: false, detail: 'No bill files found on server to zip.' });
        }

        const rawZipName = String(req.body?.zip_name || 'Purchase_Bills.zip')
            .replace(/[<>:"/\\|?*\x00-\x1F]+/g, '_')
            .trim();
        const zipFileName = rawZipName.toLowerCase().endsWith('.zip') ? rawZipName : `${rawZipName}.zip`;

        res.setHeader('Content-Type', 'application/zip');
        res.setHeader('Content-Disposition', `attachment; filename="${zipFileName}"`);

        const archive = archiver('zip', { zlib: { level: 6 } });
        archive.on('error', (err) => {
            if (!res.headersSent) {
                res.status(500).json({ success: false, detail: err.message });
            } else {
                res.destroy(err);
            }
        });
        archive.pipe(res);

        for (const item of entries) {
            archive.file(item.filePath, { name: item.entryName });
        }

        await archive.finalize();
    } catch (err) {
        if (!res.headersSent) {
            return res.status(500).json({ success: false, detail: err.message || 'Failed to create ZIP.' });
        }
    }
});

module.exports = router;
