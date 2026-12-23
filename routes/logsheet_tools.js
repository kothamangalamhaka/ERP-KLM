const express = require('express');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { exec, execFile } = require('child_process');
const { promisify } = require('util');
const execFileAsync = promisify(execFile);
const sharp = require('sharp');

let pdfLib;
try {
    pdfLib = require('pdf-lib');
} catch (e) {
    console.warn('pdf-lib not loaded:', e.message);
}

const { verifyEditor } = require('../middlewares/auth');

const router = express.Router();

const BASE_DIR = path.resolve(process.env.LOGSHEET_BASE_PATH || '/home/fefei/Server_DB');

function resolveSafePath(relPath) {
    if (!relPath || typeof relPath !== 'string') return null;
    const cleaned = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
    const resolved = path.resolve(BASE_DIR, cleaned);
    if (resolved !== BASE_DIR && !resolved.startsWith(BASE_DIR + path.sep)) {
        return null;
    }
    return resolved;
}

async function syncSambaPermissions(targetPath, isDir = false) {
    try {
        await fs.promises.chmod(targetPath, isDir ? 0o775 : 0o664);
        const baseStat = await fs.promises.stat(BASE_DIR);
        await fs.promises.chown(targetPath, baseStat.uid, baseStat.gid);
    } catch (_) {}
}

// 1. ROTATE & SAVE DIRECTLY ON LOCAL DISK
router.post('/rotate-file', verifyEditor, async (req, res) => {
    try {
        const { filePath, rotation } = req.body;
        if (!filePath) {
            return res.status(400).json({ success: false, message: 'No path provided' });
        }

        const absPath = resolveSafePath(filePath);
        if (!absPath) {
            return res.status(403).json({ success: false, message: 'Invalid path' });
        }

        if (!fs.existsSync(absPath)) {
            return res.status(404).json({ success: false, message: 'File not found' });
        }

        const ext = path.extname(absPath).toLowerCase();
        const rotDeg = parseInt(rotation, 10) || 0;

        if (rotDeg === 0 || rotDeg % 90 !== 0) {
            return res.json({ success: true, message: 'No rotation needed' });
        }

        const fileBuffer = await fs.promises.readFile(absPath);

        if (['.jpg', '.jpeg', '.png', '.webp'].includes(ext)) {
            const rotatedBuffer = await sharp(fileBuffer).rotate(rotDeg).withMetadata().toBuffer();

            await fs.promises.writeFile(absPath, rotatedBuffer);
            await syncSambaPermissions(absPath, false);
            return res.json({
                success: true,
                message: 'Image rotated and saved successfully',
            });
        } else if (ext === '.pdf') {
            if (!pdfLib || !pdfLib.PDFDocument) {
                return res.status(500).json({ success: false, message: 'pdf-lib library not installed' });
            }

            const pdfDoc = await pdfLib.PDFDocument.load(fileBuffer);
            const pages = pdfDoc.getPages();
            pages.forEach((page) => {
                const currentRot = page.getRotation().angle;
                page.setRotation(pdfLib.degrees((currentRot + rotDeg) % 360));
            });

            const savedBytes = await pdfDoc.save();
            await fs.promises.writeFile(absPath, Buffer.from(savedBytes));
            await syncSambaPermissions(absPath, false);
            return res.json({
                success: true,
                message: 'PDF rotated and saved successfully',
            });
        } else {
            return res.status(400).json({
                success: false,
                message: 'Unsupported file type for rotation',
            });
        }
    } catch (err) {
        console.error('Local Rotate Save Error:', err);
        res.status(500).json({ success: false, message: err.message });
    }
});

// 2. RENAME FILE ON LOCAL DISK
router.post('/rename-file', verifyEditor, async (req, res) => {
    try {
        const { oldPath, newName } = req.body;
        if (!oldPath) {
            return res.status(400).json({ success: false, message: 'Old path missing' });
        }

        const absOldPath = resolveSafePath(oldPath);
        if (!absOldPath) {
            return res.status(403).json({ success: false, message: 'Invalid path' });
        }

        if (!fs.existsSync(absOldPath)) {
            return res.status(404).json({
                success: false,
                message: 'Original file not found',
            });
        }

        const relDir = path.posix.dirname(oldPath);
        const absDir = path.dirname(absOldPath);
        const ext = path.extname(absOldPath);
        let cleanBaseName = path.basename(newName, ext).trim();

        cleanBaseName = cleanBaseName.replace(/[/\\?%*:|"<>]/g, '-');
        if (!cleanBaseName) {
            return res.status(400).json({ success: false, message: 'Invalid file name' });
        }

        const newFileName = cleanBaseName + ext;
        const absTargetPath = path.join(absDir, newFileName);
        const relTargetPath = path.posix.join(relDir, newFileName);

        if (absOldPath !== absTargetPath && fs.existsSync(absTargetPath)) {
            return res.status(400).json({
                success: false,
                message: 'A file with this name already exists',
            });
        }

        await fs.promises.rename(absOldPath, absTargetPath);
        await syncSambaPermissions(absTargetPath, false);
        res.json({
            success: true,
            newPath: relTargetPath,
            newBaseName: newFileName,
        });
    } catch (err) {
        console.error('Local Rename Error:', err);
        res.status(500).json({ success: false, message: err.message });
    }
});

// 3. EXTRACT PDF TO IMAGES & MOVE PDF TO TEMP ON LOCAL DISK
router.post('/extract-pdf', verifyEditor, async (req, res) => {
    const tempLocalDir = path.join(os.tmpdir(), `extract_${Date.now()}`);
    try {
        const { filePath } = req.body;
        if (!filePath) {
            return res.status(400).json({ success: false, message: 'PDF path missing' });
        }

        const absPdfPath = resolveSafePath(filePath);
        if (!absPdfPath) {
            return res.status(403).json({ success: false, message: 'Invalid path' });
        }

        if (!fs.existsSync(absPdfPath)) {
            return res.status(404).json({ success: false, message: 'PDF not found' });
        }

        const ext = path.extname(absPdfPath).toLowerCase();
        if (ext !== '.pdf') {
            return res.status(400).json({ success: false, message: 'File is not a PDF' });
        }

        await fs.promises.mkdir(tempLocalDir, { recursive: true });
        const pdfBaseName = path.basename(absPdfPath, ext);
        const outputPrefix = path.join(tempLocalDir, `${pdfBaseName}_img`);

        res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache');
        if (typeof res.flushHeaders === 'function') res.flushHeaders();

        const sendProgress = (obj) => {
            res.write(JSON.stringify(obj) + '\n');
        };

        let totalPages = 0;
        try {
            const { stdout } = await execFileAsync('pdfinfo', [absPdfPath]);
            const match = stdout.match(/Pages:\s+(\d+)/i);
            if (match) totalPages = parseInt(match[1], 10);
        } catch (_) {}

        sendProgress({ phase: 'extracting', percent: 5, message: 'Reading PDF pages...' });

        let pollTimer = setInterval(async () => {
            try {
                const files = await fs.promises.readdir(tempLocalDir);
                const count = files.filter((f) => f.endsWith('.png') || f.endsWith('.jpg')).length;
                const pct = totalPages > 0 ? Math.min(65, Math.round((count / totalPages) * 65)) : Math.min(60, 10 + count * 3);
                sendProgress({
                    phase: 'extracting',
                    percent: pct,
                    message: totalPages > 0 ? `Extracting ${count} / ${totalPages} pages...` : `Extracted ${count} images...`,
                });
            } catch (_) {}
        }, 250);

        let extractedFiles = [];
        try {
            await execFileAsync('pdfimages', ['-png', absPdfPath, outputPrefix]);
            const files = await fs.promises.readdir(tempLocalDir);
            extractedFiles = files.filter((f) => f.endsWith('.png') || f.endsWith('.jpg'));
        } catch (pdfImgErr) {
            console.warn('pdfimages failed, trying pdftoppm fallback:', pdfImgErr.stderr || pdfImgErr.message);
        }

        if (extractedFiles.length === 0) {
            try {
                await execFileAsync('pdftoppm', ['-png', '-r', '200', absPdfPath, outputPrefix]);
                const files = await fs.promises.readdir(tempLocalDir);
                extractedFiles = files.filter((f) => f.endsWith('.png') || f.endsWith('.jpg'));
            } catch (ppmErr) {
                clearInterval(pollTimer);
                console.error('pdftoppm exec error:', ppmErr.stderr || ppmErr.message);
                await fs.promises.rm(tempLocalDir, { recursive: true, force: true }).catch(() => {});
                sendProgress({
                    phase: 'error',
                    success: false,
                    message: `Failed to extract images from PDF: ${ppmErr.stderr || ppmErr.message}`,
                });
                return res.end();
            }
        }

        clearInterval(pollTimer);

        if (extractedFiles.length === 0) {
            await fs.promises.rm(tempLocalDir, { recursive: true, force: true }).catch(() => {});
            sendProgress({ phase: 'error', success: false, message: 'No images found or rendered from PDF' });
            return res.end();
        }

        const targetFolder = path.dirname(absPdfPath);
        for (let i = 0; i < extractedFiles.length; i++) {
            const f = extractedFiles[i];
            const srcImgPath = path.join(tempLocalDir, f);
            const destImgPath = path.join(targetFolder, f);
            await fs.promises.copyFile(srcImgPath, destImgPath);
            await syncSambaPermissions(destImgPath, false);

            const pct = 65 + Math.round(((i + 1) / extractedFiles.length) * 30);
            sendProgress({
                phase: 'saving',
                percent: pct,
                message: `Saving ${i + 1} / ${extractedFiles.length} images...`,
            });
        }

        sendProgress({ phase: 'finishing', percent: 97, message: 'Moving original PDF to Temp...' });

        const tempFolder = path.join(targetFolder, 'Temp');
        if (!fs.existsSync(tempFolder)) {
            await fs.promises.mkdir(tempFolder, { recursive: true });
            await syncSambaPermissions(tempFolder, true);
        }

        const targetTempPdfPath = path.join(tempFolder, path.basename(absPdfPath));
        await fs.promises.rename(absPdfPath, targetTempPdfPath);
        await syncSambaPermissions(targetTempPdfPath, false);

        await fs.promises.rm(tempLocalDir, { recursive: true, force: true }).catch(() => {});

        sendProgress({
            phase: 'done',
            percent: 100,
            success: true,
            message: 'Images extracted in original quality. PDF moved to Temp.',
        });
        res.end();
    } catch (err) {
        console.error('Extract PDF Local Error:', err);
        await fs.promises.rm(tempLocalDir, { recursive: true, force: true }).catch(() => {});
        res.status(500).json({ success: false, message: err.message });
    }
});

module.exports = router;
