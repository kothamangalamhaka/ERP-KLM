const express = require('express');
const router = express.Router();
const pool = require('../config/db');
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const jwt = require('jsonwebtoken');

const verifyEinvToken = (req, res, next) => {
    if (req.path === '/api/verify-security') return next();
    const token = req.headers.authorization?.split(' ')[1];
    if (!token) return res.status(401).json({ success: false, message: 'Access code required' });
    try {
        const decoded = jwt.verify(token, process.env.JWT_SECRET);
        const allowOwnEqCompanies =
            req.method === 'GET' &&
            req.path === '/api/companies' &&
            decoded.module === 'own_equipment';
        if (decoded.scope !== 'einvoice' && !allowOwnEqCompanies) {
            return res.status(401).json({ success: false, message: 'Invalid E-Invoice session' });
        }
        req.einv = decoded;
        next();
    } catch (e) {
        return res.status(401).json({ success: false, message: 'Session expired' });
    }
};
router.use(verifyEinvToken);

const uploadDir = path.join(__dirname, '../public/uploads/einvoice');
if (!fs.existsSync(uploadDir)) {
    fs.mkdirSync(uploadDir, { recursive: true });
}

const storage = multer.diskStorage({
    destination: function (req, file, cb) {
        cb(null, uploadDir);
    },
    filename: function (req, file, cb) {
        const ext = path.extname(file.originalname);
        const uniqueName = `${file.fieldname}_${Date.now()}_${Math.round(Math.random() * 1e9)}${ext}`;
        cb(null, uniqueName);
    },
});

const upload = multer({ storage: storage });

// ZATCA Phase 1 TLV Base64 Encoder Function
function getZatcaTLV(tag, value) {
    const str = String(value || '');
    const valBuf = Buffer.from(str, 'utf8');
    const tagBuf = Buffer.from([tag]);
    const lenBuf = Buffer.from([valBuf.length]);
    return Buffer.concat([tagBuf, lenBuf, valBuf]);
}

function generateZatcaQrBase64(sellerName, vatNumber, invoiceTimestamp, invoiceTotal, vatTotal) {
    const tlv1 = getZatcaTLV(1, sellerName);
    const tlv2 = getZatcaTLV(2, vatNumber);
    const tlv3 = getZatcaTLV(3, invoiceTimestamp);
    const tlv4 = getZatcaTLV(4, invoiceTotal);
    const tlv5 = getZatcaTLV(5, vatTotal);

    const qrBuffer = Buffer.concat([tlv1, tlv2, tlv3, tlv4, tlv5]);
    return qrBuffer.toString('base64');
}

// 1. Fetch all companies for dropdown
router.get('/api/companies', async (req, res) => {
    try {
        const result = await pool.query('SELECT * FROM e_invoice_companies ORDER BY id ASC');
        res.json({ success: true, companies: result.rows });
    } catch (error) {
        res.json({ success: false, message: error.message });
    }
});

// 2. Add or Update company
router.post(
    '/api/save-company',
    upload.fields([
        { name: 'logo_file', maxCount: 1 },
        { name: 'seal_file', maxCount: 1 },
        { name: 'sign_file', maxCount: 1 },
    ]),
    async (req, res) => {
        try {
            const {
                id,
                company_name_en,
                company_name_ar,
                short_code,
                cr_number,
                vat_number,
                address_line_en,
                address_line_ar,
                phone,
                email,
                existing_logo,
                existing_seal,
                existing_sign,
            } = req.body;

            const cleanCode = (short_code || '').trim().toUpperCase();
            let logo_url = existing_logo || null;
            let seal_url = existing_seal || null;
            let signature_url = existing_sign || null;

            if (req.files && req.files['logo_file'] && req.files['logo_file'][0])
                logo_url = `/uploads/einvoice/${req.files['logo_file'][0].filename}`;
            if (req.files && req.files['seal_file'] && req.files['seal_file'][0])
                seal_url = `/uploads/einvoice/${req.files['seal_file'][0].filename}`;
            if (req.files && req.files['sign_file'] && req.files['sign_file'][0])
                signature_url = `/uploads/einvoice/${req.files['sign_file'][0].filename}`;

            if (id) {
                await pool.query(
                    `UPDATE e_invoice_companies SET 
            company_name_en = $1, company_name_ar = $2, short_code = $3, cr_number = $4, vat_number = $5,
            address_line_en = $6, address_line_ar = $7, phone = $8, email = $9,
            logo_url = $10, seal_url = $11, signature_url = $12, updated_at = CURRENT_TIMESTAMP
           WHERE id = $13`,
                    [
                        company_name_en,
                        company_name_ar,
                        cleanCode,
                        cr_number,
                        vat_number,
                        address_line_en,
                        address_line_ar,
                        phone,
                        email,
                        logo_url,
                        seal_url,
                        signature_url,
                        id,
                    ],
                );
            } else {
                await pool.query(
                    `INSERT INTO e_invoice_companies 
            (company_name_en, company_name_ar, short_code, cr_number, vat_number, address_line_en, address_line_ar, phone, email, logo_url, seal_url, signature_url)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
                    [
                        company_name_en,
                        company_name_ar,
                        cleanCode,
                        cr_number,
                        vat_number,
                        address_line_en,
                        address_line_ar,
                        phone,
                        email,
                        logo_url,
                        seal_url,
                        signature_url,
                    ],
                );
            }
            res.json({ success: true });
        } catch (error) {
            res.json({ success: false, message: error.message });
        }
    },
);

// 3. Delete company
router.post('/api/delete-company', async (req, res) => {
    try {
        const { id } = req.body;
        await pool.query('DELETE FROM e_invoice_companies WHERE id = $1', [id]);
        res.json({ success: true });
    } catch (error) {
        res.json({ success: false, message: error.message });
    }
});

// 4. Generate ZATCA Base64
router.post('/api/generate-zatca-qr', (req, res) => {
    try {
        const { seller_name, vat_number, timestamp, total_with_vat, vat_total } = req.body;
        const base64Str = generateZatcaQrBase64(seller_name, vat_number, timestamp, total_with_vat, vat_total);
        res.json({ success: true, base64: base64Str });
    } catch (error) {
        res.json({ success: false, message: error.message });
    }
});

// 5. Unique Auto-Increment Invoice Number Generator
router.get('/api/next-invoice-no', async (req, res) => {
    try {
        const { company_id, invoice_date } = req.query;
        let shortCode = 'NV';

        if (company_id) {
            const compRes = await pool.query(
                'SELECT short_code, company_name_en FROM e_invoice_companies WHERE id = $1',
                [company_id],
            );
            if (compRes.rows.length > 0) {
                shortCode = compRes.rows[0].short_code || compRes.rows[0].company_name_en.substring(0, 3).toUpperCase();
            }
        }

        const cleanCode = (shortCode || '').trim().toUpperCase();

        // 🟢 4 കമ്പനികളുടെ ബേസ് നമ്പറുകൾ (2026 ഒക്ടോബർ / Month 10 ന് അടിസ്ഥാനമാക്കി)
        let startBase = 5645;
        if (cleanCode.includes('HAK')) {
            startBase = 4238;
        } else if (cleanCode.includes('WE')) {
            startBase = 2598;
        } else if (cleanCode.includes('MW')) {
            startBase = 3111;
        } else if (cleanCode.includes('AL')) {
            startBase = 5645;
        }

        // Bill Date-ൽ നിന്നുള്ള Year, Month കൃത്യമായി എടുക്കുന്നു
        let targetYear = 2026;
        let targetMonth = 10;
        if (invoice_date && typeof invoice_date === 'string' && invoice_date.includes('-')) {
            const parts = invoice_date.split('T')[0].split('-');
            if (parts.length >= 2) {
                targetYear = parseInt(parts[0], 10) || 2026;
                targetMonth = parseInt(parts[1], 10) || 10;
            }
        } else {
            const now = new Date();
            targetYear = now.getFullYear();
            targetMonth = now.getMonth() + 1;
        }

        const yyStr = String(targetYear).slice(-2); // e.g. 26
        const mStr = String(targetMonth); // e.g. 7, 8, 9, 10
        const prefix = `${shortCode}-${yyStr}-${mStr}`;

        // 🟢 കമ്പനിയുടെ മൊത്തം ബില്ലുകൾ പരിശോധിച്ച് ലാസ്റ്റ് 5 അക്കം എപ്പോഴും Increment ചെയ്യുന്നു (മാസം മാറിയാലും റിപ്പീറ്റ് വരില്ല)
        const companyBillsRes = await pool.query(
            'SELECT invoice_no FROM generated_e_invoices WHERE invoice_no LIKE $1',
            [`${shortCode}-%`],
        );

        let highestExistingSeq = startBase - 1;

        if (companyBillsRes.rows.length > 0) {
            companyBillsRes.rows.forEach((r) => {
                const parts = (r.invoice_no || '').split('-');
                const lastPart = parseInt(parts[parts.length - 1], 10);
                if (!isNaN(lastPart) && lastPart > highestExistingSeq) {
                    highestExistingSeq = lastPart;
                }
            });
        }

        const nextSeq = highestExistingSeq + 1;

        // 5 അക്കങ്ങളിലേക്ക് ഫോർമാറ്റ് ചെയ്യുന്നു (e.g. 03111, 03112, 03113...)
        const seqStr = String(nextSeq).padStart(5, '0');
        const invNo = `${prefix}-${seqStr}`;

        res.json({ success: true, invoice_no: invNo });
    } catch (err) {
        res.json({ success: false, message: err.message });
    }
});

// 6. Save Final E-Invoice Record to DB
router.post('/api/save-invoice-record', async (req, res) => {
    try {
        const {
            invoice_no,
            company_id,
            company_name,
            vendor_name,
            billing_month,
            invoice_date,
            invoice_time,
            subtotal,
            vat_amount,
            grand_total,
            has_seal,
            mode,
            manual_items,
            raw_payload,
        } = req.body;

        const cleanInvoiceNo = String(invoice_no || '').trim().toUpperCase();
        if (!cleanInvoiceNo || cleanInvoiceNo === '------') {
            return res.status(400).json({
                success: false,
                message: 'Invoice number is mandatory',
            });
        }

        if (!company_id) {
            return res.status(400).json({
                success: false,
                message: 'Company selection is mandatory',
            });
        }

        const isEditMode = mode === 'editbill';
        const extractedRemarks = raw_payload && raw_payload.remarks ? raw_payload.remarks : '';

        const finalPayload = {
            ...(raw_payload || {}),
            remarks: extractedRemarks,
            manual_items: manual_items || (raw_payload ? raw_payload.manual_items : []),
            mode: isEditMode ? 'editbill' : 'newbill',
            has_seal: !!has_seal,
        };

        // തീയതി ശൂന്യമാണെങ്കിലോ അസാധുവാണെങ്കിലോ മാത്രം ഇന്നത്തെ തീയതി നൽകുക
        const validInvoiceDate =
            invoice_date && String(invoice_date).trim() !== '------'
                ? invoice_date
                : new Date().toLocaleDateString('en-CA');

        const conflictClause = isEditMode
            ? `ON CONFLICT (invoice_no) DO UPDATE SET
        company_id = EXCLUDED.company_id,
        company_name = EXCLUDED.company_name,
        vendor_name = EXCLUDED.vendor_name,
        billing_month = EXCLUDED.billing_month,
        invoice_date = EXCLUDED.invoice_date,
        invoice_time = EXCLUDED.invoice_time,
        subtotal = EXCLUDED.subtotal,
        vat_amount = EXCLUDED.vat_amount,
        grand_total = EXCLUDED.grand_total,
        remarks = EXCLUDED.remarks,
        raw_payload = EXCLUDED.raw_payload`
            : `ON CONFLICT (invoice_no) DO NOTHING`;

        const result = await pool.query(
            `INSERT INTO generated_e_invoices 
        (invoice_no, company_id, company_name, vendor_name, billing_month, invoice_date, invoice_time, subtotal, vat_amount, grand_total, remarks, raw_payload)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       ${conflictClause}
       RETURNING id`,
            [
                cleanInvoiceNo,
                company_id || null,
                company_name,
                vendor_name,
                billing_month,
                validInvoiceDate,
                invoice_time,
                subtotal || 0,
                vat_amount || 0,
                grand_total || 0,
                extractedRemarks,
                finalPayload,
            ],
        );

        if (result.rows.length === 0) {
            return res.status(409).json({
                success: false,
                duplicate: true,
                message: `Invoice number ${cleanInvoiceNo} already exists. Please refresh to get a new invoice number.`,
            });
        }

        res.json({ success: true, id: result.rows[0].id, invoice_no: cleanInvoiceNo });
    } catch (err) {
        res.json({ success: false, message: err.message });
    }
});

// 7. Customers / Suppliers Management Endpoints

router.get('/api/suppliers', async (req, res) => {
    try {
        const result = await pool.query('SELECT * FROM e_invoice_suppliers WHERE is_deleted = FALSE ORDER BY id DESC');
        res.json({ success: true, suppliers: result.rows });
    } catch (err) {
        res.json({ success: false, message: err.message });
    }
});

router.post('/api/save-supplier', async (req, res) => {
    try {
        const { id, customer_name, nickname, vat_number } = req.body;
        if (!customer_name || !customer_name.trim()) {
            return res.json({ success: false, message: 'Customer name is required' });
        }

        if (id) {
            await pool.query(
                `UPDATE e_invoice_suppliers 
         SET customer_name = $1, nickname = $2, vat_number = $3, updated_at = CURRENT_TIMESTAMP 
         WHERE id = $4`,
                [customer_name.trim(), (nickname || '').trim(), (vat_number || '').trim(), id],
            );
        } else {
            const countRes = await pool.query('SELECT COUNT(*) as total FROM e_invoice_suppliers');
            const nextSeq = parseInt(countRes.rows[0].total || 0, 10) + 1;
            const customerCode = `CUS-${String(nextSeq).padStart(5, '0')}`;

            await pool.query(
                `INSERT INTO e_invoice_suppliers (customer_code, customer_name, nickname, vat_number, is_deleted) 
         VALUES ($1, $2, $3, $4, FALSE)`,
                [customerCode, customer_name.trim(), (nickname || '').trim(), (vat_number || '').trim()],
            );
        }
        res.json({ success: true });
    } catch (err) {
        res.json({ success: false, message: err.message });
    }
});

router.post('/api/delete-supplier', async (req, res) => {
    try {
        const { id } = req.body;
        if (!id) return res.json({ success: false, message: 'Customer ID required' });

        // Soft delete to prevent permanent data loss
        await pool.query(
            'UPDATE e_invoice_suppliers SET is_deleted = TRUE, updated_at = CURRENT_TIMESTAMP WHERE id = $1',
            [id],
        );
        res.json({ success: true, message: 'Customer archived successfully' });
    } catch (err) {
        res.json({ success: false, message: err.message });
    }
});

// 8. Items / Vehicles Management Endpoints
router.get('/api/items', async (req, res) => {
    try {
        const result = await pool.query('SELECT * FROM e_invoice_items WHERE is_deleted = FALSE ORDER BY id DESC');
        res.json({ success: true, items: result.rows });
    } catch (err) {
        res.json({ success: false, message: err.message });
    }
});

router.post('/api/save-item', async (req, res) => {
    try {
        const { id, item_name, item_name_ar, rate } = req.body;
        if (!item_name || !item_name.trim()) {
            return res.json({ success: false, message: 'Item name required' });
        }

        if (id) {
            await pool.query('UPDATE e_invoice_items SET item_name = $1, item_name_ar = $2, rate = $3 WHERE id = $4', [
                item_name.trim(),
                (item_name_ar || '').trim(),
                parseFloat(rate) || 0,
                id,
            ]);
        } else {
            const countRes = await pool.query('SELECT COUNT(*) as total FROM e_invoice_items');
            const nextSeq = parseInt(countRes.rows[0].total || 0, 10) + 1;
            const itemCode = `IT-${String(nextSeq).padStart(5, '0')}`;

            await pool.query(
                'INSERT INTO e_invoice_items (item_code, item_name, item_name_ar, rate, is_deleted) VALUES ($1, $2, $3, $4, FALSE)',
                [itemCode, item_name.trim(), (item_name_ar || '').trim(), parseFloat(rate) || 0],
            );
        }
        res.json({ success: true });
    } catch (err) {
        res.json({ success: false, message: err.message });
    }
});

router.post('/api/delete-item', async (req, res) => {
    try {
        const { id } = req.body;
        if (!id) return res.json({ success: false, message: 'Item ID required' });

        await pool.query('UPDATE e_invoice_items SET is_deleted = TRUE WHERE id = $1', [id]);
        res.json({ success: true, message: 'Item archived successfully' });
    } catch (err) {
        res.json({ success: false, message: err.message });
    }
});

// 9. Dashboard API
router.get('/api/dashboard-invoices', async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT g.id, g.invoice_no, g.company_name, g.vendor_name, g.billing_month, 
              TO_CHAR(g.invoice_date, 'YYYY-MM-DD') as invoice_date, g.invoice_time, 
              g.subtotal, g.vat_amount, g.grand_total, g.created_at, g.raw_payload,
              s.nickname
       FROM generated_e_invoices g
       LEFT JOIN LATERAL (
         SELECT nickname
         FROM e_invoice_suppliers s
         WHERE TRIM(g.vendor_name) = TRIM(s.customer_name)
           AND s.is_deleted = FALSE
         ORDER BY s.id ASC
         LIMIT 1
       ) s ON TRUE
       WHERE (g.bill_source IS NULL OR g.bill_source != 'VB')
       ORDER BY g.id DESC`,
        );
        res.json({ success: true, invoices: result.rows });
    } catch (err) {
        res.json({ success: false, message: err.message });
    }
});

// 10. Fetch Single Invoice
router.get('/api/invoice/:id', async (req, res) => {
    try {
        const { id } = req.params;
        const result = await pool.query('SELECT * FROM generated_e_invoices WHERE id = $1', [id]);
        if (result.rows.length === 0) return res.json({ success: false, message: 'Invoice not found' });
        res.json({ success: true, invoice: result.rows[0] });
    } catch (err) {
        res.json({ success: false, message: err.message });
    }
});

// 11. Security Check
router.post('/api/verify-security', (req, res) => {
    try {
        const { code } = req.body;
        const validCode = process.env.EINV; // Using EINV from .env
        if (!validCode)
            return res.status(500).json({
                success: false,
                message: 'Security code not configured in .env',
            });
        if (code && String(code).trim() === String(validCode).trim()) {
            const token = jwt.sign(
                { scope: 'einvoice', module: 'e-invoice' },
                process.env.JWT_SECRET,
                { expiresIn: '12h' }
            );
            return res.json({ success: true, message: 'Access Granted', token });
        } else {
            return res.json({ success: false, message: 'Invalid Security Code' });
        }
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
});

module.exports = router;
