const express = require('express');
const router = express.Router();
const pool = require('../config/db');
const excelJS = require('exceljs');
const jwt = require('jsonwebtoken');

router.use(async (req, res, next) => {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : String(req.query.token || '').trim();
    if (!token) return res.status(401).json({ success: false, message: 'No token provided' });
    let decoded;
    try {
        decoded = jwt.verify(token, process.env.JWT_SECRET);
        if (
            decoded.scope ||
            decoded.purpose ||
            decoded.module !== 'own_equipment' ||
            (!decoded.id && !decoded.username)
        ) {
            return res.status(403).json({ success: false, message: 'Access Denied: Invalid module token.' });
        }
    } catch (_) {
        return res.status(401).json({ success: false, message: 'Invalid session' });
    }
    try {
        const userRes = await pool.query(
            'SELECT role, status FROM employloguser WHERE id = $1 AND LOWER(username) = LOWER($2)',
            [decoded.id, String(decoded.username).trim()],
        );
        if (userRes.rows.length === 0 || userRes.rows[0].status !== 'approved') {
            return res.status(401).json({ success: false, message: 'Account disabled or not found.' });
        }
        req.user = { ...decoded, role: userRes.rows[0].role };
        return next();
    } catch (dbErr) {
        console.error('Own EQ Tracker Auth DB check error:', dbErr.message);
        return res.status(503).json({ success: false, message: 'Temporary authentication error.' });
    }
});

// Active users tracking memory store
const activeUsers = new Map();

router.post('/active-users', (req, res) => {
    const { user } = req.body;
    if (user) {
        activeUsers.set(user, Date.now());
    }

    // Clean up inactive users (no ping for last 15 seconds)
    const now = Date.now();
    activeUsers.forEach((lastSeen, username) => {
        if (now - lastSeen > 15000) {
            activeUsers.delete(username);
        }
    });

    res.json({ active: Array.from(activeUsers.keys()) });
});

router.get('/data', async (req, res) => {
    const year = parseInt(req.query.year, 10) || new Date().getFullYear();
    try {
        // 1. Auto-sync: vehicle_owner_log-ൽ We1 ആയുള്ളതും equipments-ൽ ഇല്ലാത്തതുമായ Plate No-കൾ ചേർക്കുന്നു
        await pool.query(`
      INSERT INTO equipments (plate_no, purchase_date, purchase_cost, remaining_purchase_cost)
      SELECT DISTINCT ON (UPPER(TRIM(vol.plate_no)))
             UPPER(TRIM(vol.plate_no)),
             NULL,
             0,
             0
      FROM vehicle_owner_log vol
      WHERE NULLIF(TRIM(vol.plate_no), '') IS NOT NULL
        AND (
          LOWER(COALESCE(vol.owner_name, '')) LIKE '%we1%'
          OR LOWER(COALESCE(vol.owner_name, '')) LIKE '%we 1%'
          OR LOWER(COALESCE(vol.owner_name, '')) LIKE '%we-1%'
        )
        AND NOT EXISTS (
          SELECT 1 FROM equipments e
          WHERE UPPER(TRIM(e.plate_no)) = UPPER(TRIM(vol.plate_no))
        )
      ORDER BY UPPER(TRIM(vol.plate_no)), vol.id ASC
      ON CONFLICT DO NOTHING
    `);

        const monthNamesFull = [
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
        const fullMonths = monthNamesFull.map((m) => `${m} ${year}`);

        const [equipmentsRes, logsRes, ownerLogsRes, invoiceRes, notesRes] = await Promise.all([
            pool.query(
                `SELECT id, plate_no, purchase_date, purchase_cost, remaining_purchase_cost FROM equipments ORDER BY id ASC`,
            ),
            pool.query(`SELECT * FROM equipment_monthly_logs WHERE year = $1`, [year]),
            pool.query(`
        SELECT UPPER(TRIM(plate_no)) AS plate_no,
               owner_name,
               TO_CHAR(work_start_date, 'YYYY-MM-DD') AS work_start_date,
               TO_CHAR(work_end_date, 'YYYY-MM-DD') AS work_end_date
        FROM vehicle_owner_log
        WHERE NULLIF(TRIM(plate_no), '') IS NOT NULL
      `),
            pool.query(
                `
        SELECT DISTINCT ON (UPPER(TRIM(plate_no)), month, TRIM(COALESCE(site_name, '')))
               UPPER(TRIM(plate_no)) AS plate_no,
               month,
               COALESCE(invoice_amount, 0) AS invoice_amount,
               COALESCE(inv_deduct, 0) AS inv_deduct
        FROM invoice_records
        WHERE month = ANY($1::text[])
          AND NULLIF(TRIM(plate_no), '') IS NOT NULL
        ORDER BY UPPER(TRIM(plate_no)), month, TRIM(COALESCE(site_name, '')), id DESC
      `,
                [fullMonths],
            ),
            pool
                .query(
                    `SELECT id, equipment_id, note_text, created_by, created_at FROM equipment_notes ORDER BY created_at DESC, id DESC`,
                )
                .catch(() => ({ rows: [] })),
        ]);

        const notesMap = {};
        notesRes.rows.forEach((n) => {
            if (!notesMap[n.equipment_id]) notesMap[n.equipment_id] = [];
            notesMap[n.equipment_id].push(n);
        });

        const isWe1Owner = (name) => {
            const s = (name || '').trim().toLowerCase();
            return s.includes('we1') || s.includes('we 1') || s.includes('we-1');
        };

        const ownerLogsByPlate = {};
        ownerLogsRes.rows.forEach((row) => {
            if (!ownerLogsByPlate[row.plate_no]) ownerLogsByPlate[row.plate_no] = [];
            ownerLogsByPlate[row.plate_no].push(row);
        });

        const invSumByPlateMonth = {};
        invoiceRes.rows.forEach((row) => {
            const mName = String(row.month || '').split(' ')[0];
            const mIdx = monthNamesFull.indexOf(mName) + 1;
            if (mIdx < 1) return;
            const invAmt = Number(row.invoice_amount || 0);
            const invDed = Number(row.inv_deduct || 0);
            if (invAmt <= 0 && invDed === 0) return;

            const netAmt = invAmt - invDed;
            if (!invSumByPlateMonth[row.plate_no]) invSumByPlateMonth[row.plate_no] = {};
            invSumByPlateMonth[row.plate_no][mIdx] = (invSumByPlateMonth[row.plate_no][mIdx] || 0) + netAmt;
        });

        const existingLogMap = {};
        logsRes.rows.forEach((l) => {
            existingLogMap[`${l.equipment_id}_${l.month}`] = l;
        });

        const reportRevenueMap = {};
        const autoUpserts = [];

        equipmentsRes.rows.forEach((eq) => {
            const pNo = (eq.plate_no || '').trim().toUpperCase();
            if (!pNo) return;

            for (let m = 1; m <= 12; m++) {
                const monthStartStr = `${year}-${String(m).padStart(2, '0')}-01`;
                const lastDay = new Date(year, m, 0).getDate();
                const monthEndStr = `${year}-${String(m).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;

                const overlappingOwners = (ownerLogsByPlate[pNo] || []).filter(
                    (o) =>
                        (!o.work_start_date || o.work_start_date <= monthEndStr) &&
                        (!o.work_end_date || o.work_end_date >= monthStartStr),
                );

                // ആ മാസത്തിൽ ഒരൊറ്റ We1 owner log മാത്രം (owner change ഇല്ലെങ്കിൽ മാത്രം)
                if (overlappingOwners.length !== 1 || !isWe1Owner(overlappingOwners[0].owner_name)) {
                    continue;
                }

                const reportNet = invSumByPlateMonth[pNo]?.[m];
                if (reportNet === undefined) continue;

                const roundedNet = Number(reportNet.toFixed(2));
                if (!reportRevenueMap[eq.id]) reportRevenueMap[eq.id] = {};
                reportRevenueMap[eq.id][m] = roundedNet;

                const existing = existingLogMap[`${eq.id}_${m}`];
                if (!existing || Number(existing.op_revenue || 0) === 0) {
                    autoUpserts.push({ eqId: eq.id, month: m, rev: roundedNet });
                }
            }
        });

        let finalLogs = logsRes.rows;
        if (autoUpserts.length > 0) {
            await Promise.all(
                autoUpserts.map((item) =>
                    pool.query(
                        `
            INSERT INTO equipment_monthly_logs (equipment_id, year, month, op_revenue)
            VALUES ($1, $2, $3, $4)
            ON CONFLICT (equipment_id, year, month)
            DO UPDATE SET op_revenue = EXCLUDED.op_revenue
            WHERE COALESCE(equipment_monthly_logs.op_revenue, 0) = 0
          `,
                        [item.eqId, year, item.month, item.rev],
                    ),
                ),
            );
            const updatedLogsRes = await pool.query(`SELECT * FROM equipment_monthly_logs WHERE year = $1`, [year]);
            finalLogs = updatedLogsRes.rows;
        }

        res.json({
            equipments: equipmentsRes.rows,
            logs: finalLogs,
            reportRevenueMap,
            notesMap,
        });
    } catch (err) {
        console.error('Own EQ Data Error:', err);
        res.status(500).json({ message: 'Error' });
    }
});

router.post('/add-note', async (req, res) => {
    const { equipment_id, note_text, created_by } = req.body;
    if (!equipment_id || !note_text || !String(note_text).trim()) {
        return res.status(400).json({ success: false, message: 'Note text is required' });
    }
    try {
        const result = await pool.query(
            `INSERT INTO equipment_notes (equipment_id, note_text, created_by)
             VALUES ($1, $2, $3)
             RETURNING id, equipment_id, note_text, created_by, created_at`,
            [Number(equipment_id), String(note_text).trim(), String(created_by || 'Unknown').trim()],
        );
        res.json({ success: true, note: result.rows[0] });
    } catch (err) {
        console.error('Add Note Error:', err);
        res.status(500).json({ success: false, message: err.message });
    }
});

router.put('/update-note/:id', async (req, res) => {
    const { note_text } = req.body;
    if (!note_text || !String(note_text).trim()) {
        return res.status(400).json({ success: false, message: 'Note text is required' });
    }
    try {
        const result = await pool.query(
            `UPDATE equipment_notes
             SET note_text = $1
             WHERE id = $2
             RETURNING id, equipment_id, note_text, created_by, created_at`,
            [String(note_text).trim(), Number(req.params.id)],
        );
        if (result.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'Note not found' });
        }
        res.json({ success: true, note: result.rows[0] });
    } catch (err) {
        console.error('Update Note Error:', err);
        res.status(500).json({ success: false, message: err.message });
    }
});

router.delete('/delete-note/:id', async (req, res) => {
    try {
        await pool.query(`DELETE FROM equipment_notes WHERE id = $1`, [Number(req.params.id)]);
        res.json({ success: true });
    } catch (err) {
        console.error('Delete Note Error:', err);
        res.status(500).json({ success: false, message: err.message });
    }
});

// 1. Add Equipment (Updated with remaining_purchase_cost)
router.post('/add-equipment', async (req, res) => {
    const { plate_no, purchase_date, purchase_cost, remaining_purchase_cost } = req.body;
    try {
        await pool.query(
            `INSERT INTO equipments (plate_no, purchase_date, purchase_cost, remaining_purchase_cost) VALUES ($1, $2, $3, $4)`,
            [plate_no, purchase_date || null, purchase_cost || 0, remaining_purchase_cost || 0],
        );
        res.json({ success: true });
    } catch (err) {
        res.status(400).json({ message: 'Failed' });
    }
});

// 2. 🟢 NEW: Edit & Update Equipment Costs (Purchase Date, Purchase Cost Paid & Remaining Purchase Cost)
router.post('/edit-equipment', async (req, res) => {
    const { id, purchase_date, purchase_cost, remaining_purchase_cost } = req.body;
    try {
        await pool.query(
            `UPDATE equipments SET purchase_date = $1, purchase_cost = $2, remaining_purchase_cost = $3 WHERE id = $4`,
            [purchase_date || null, purchase_cost || 0, remaining_purchase_cost || 0, id],
        );
        res.json({
            success: true,
            message: 'Equipment details updated successfully!',
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.post('/save-log', async (req, res) => {
    const {
        equipment_id,
        year,
        month,
        maintenance_cost,
        basic_salary,
        overtime,
        allowance,
        penalty,
        santook_rent,
        kafil_comm,
        kafil_pct,
        owner_comm,
        investor_comm,
        debit,
        pwas,
        other_expense,
        op_revenue,
    } = req.body;
    try {
        const query = `
            INSERT INTO equipment_monthly_logs (equipment_id, year, month, maintenance_cost, basic_salary, overtime, allowance, penalty, santook_rent, kafil_comm, kafil_pct, owner_comm, investor_comm, debit, pwas, other_expense, op_revenue)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
            ON CONFLICT (equipment_id, year, month)
            DO UPDATE SET maintenance_cost = EXCLUDED.maintenance_cost, basic_salary = EXCLUDED.basic_salary, overtime = EXCLUDED.overtime, allowance = EXCLUDED.allowance, penalty = EXCLUDED.penalty, santook_rent = EXCLUDED.santook_rent, kafil_comm = EXCLUDED.kafil_comm, kafil_pct = EXCLUDED.kafil_pct, owner_comm = EXCLUDED.owner_comm, investor_comm = EXCLUDED.investor_comm, debit = EXCLUDED.debit, pwas = EXCLUDED.pwas, other_expense = EXCLUDED.other_expense, op_revenue = EXCLUDED.op_revenue;
        `;
        await pool.query(query, [
            equipment_id,
            year,
            month,
            maintenance_cost || 0,
            basic_salary || 0,
            overtime || 0,
            allowance || 0,
            penalty || 0,
            santook_rent || 0,
            kafil_comm || 0,
            kafil_pct !== undefined && kafil_pct !== null && kafil_pct !== '' ? Number(kafil_pct) : 3,
            owner_comm || 0,
            investor_comm || 0,
            debit || 0,
            pwas || 0,
            other_expense || 0,
            op_revenue || 0,
        ]);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ message: 'Failed' });
    }
});

const normPlateKey = (p) =>
    String(p || '')
        .trim()
        .toUpperCase()
        .replace(/\s+/g, '');

const normAssetTypeKey = (t) => {
    const s = String(t || '')
        .trim()
        .toLowerCase()
        .replace(/[\s\-_]+/g, '');
    if (s === 'santhook' || s === 'santook') return 'santhook';
    if (s === 'watertank' || s === 'wt') return 'watertank';
    if (s === 'flatbed' || s === 'ft') return 'flatbed';
    return s;
};

const normAssetCodeKey = (c) => {
    const s = String(c || '')
        .trim()
        .toUpperCase();
    return /^\d+$/.test(s) ? String(Number(s)) : s;
};

const parseSanthookAssetKey = (val) => {
    const m = String(val || '')
        .trim()
        .toUpperCase()
        .match(/^(WT|FT|R)\s*[-_]?\s*(\d+)$/i);
    if (!m) return null;
    const prefix = m[1].toUpperCase();
    const typeKey = prefix === 'R' ? 'santhook' : prefix === 'WT' ? 'watertank' : prefix === 'FT' ? 'flatbed' : null;
    return typeKey ? `${typeKey}|${normAssetCodeKey(m[2])}` : null;
};

const toYmTuple = (val) => {
    if (!val) return null;
    const d = val instanceof Date ? val : new Date(val);
    if (isNaN(d.getTime())) return null;
    return d.getFullYear() * 100 + (d.getMonth() + 1);
};

async function buildSummaryData() {
    const [
        eqRes,
        assetsDivRes,
        assetsMaintRes,
        logsRes,
        assetsMasterRes,
        assetRecordsRes,
        santhookLogsRes,
        we1MasterRes,
        santookRentRes,
    ] = await Promise.all([
        pool.query(`SELECT id, plate_no, purchase_cost, remaining_purchase_cost FROM equipments`),
        pool.query(`
                SELECT
                    COALESCE(NULLIF(TRIM(t.type_name), ''), 'Uncategorized') AS type_name,
                    COALESCE(SUM(COALESCE(m.purchase_cost, 0)), 0) AS purchase_cost,
                    COALESCE(SUM(COALESCE(m.remaining_purchase_price, 0)), 0) AS remaining_cost
                FROM assets_types t
                LEFT JOIN assets_master m ON m.asset_type_id = t.id
                GROUP BY t.id, t.type_name
                ORDER BY t.id ASC
            `),
        pool.query(`
                SELECT
                    year,
                    COALESCE(SUM(COALESCE(off_site_exp, 0) + COALESCE(on_site_exp, 0)), 0) AS assets_maint
                FROM asset_monthly_records
                GROUP BY year
            `),
        pool.query(`SELECT * FROM equipment_monthly_logs ORDER BY year ASC, month ASC`),
        pool.query(`
                SELECT m.id, m.asset_code, m.purchase_date,
                       COALESCE(NULLIF(TRIM(t.type_name), ''), 'Uncategorized') AS type_name
                FROM assets_master m
                LEFT JOIN assets_types t ON m.asset_type_id = t.id
                ORDER BY t.id ASC, m.id ASC
            `),
        pool.query(
            `SELECT asset_id, year, month, COALESCE(plate_no, '') AS plate_no, COALESCE(revenue, 0) AS revenue FROM asset_monthly_records`,
        ),
        pool
            .query(
                `
                SELECT id, plate_no, santhook_name, start_date, end_date
                FROM we1_santhook_log
                WHERE NULLIF(TRIM(santhook_name), '') IS NOT NULL
                  AND NULLIF(TRIM(plate_no), '') IS NOT NULL
                ORDER BY COALESCE(start_date, '1970-01-01'::date) ASC, id ASC
            `,
            )
            .catch(() => ({ rows: [] })),
        pool
            .query(
                `
                SELECT plate_no, santhook, mob_date
                FROM we1_own_eq_master
                WHERE NULLIF(TRIM(santhook), '') IS NOT NULL
                  AND NULLIF(TRIM(plate_no), '') IS NOT NULL
            `,
            )
            .catch(() => ({ rows: [] })),
        pool.query(`
                SELECT e.plate_no, l.year, l.month, COALESCE(l.santook_rent, 0) AS santook_rent
                FROM equipment_monthly_logs l
                JOIN equipments e ON l.equipment_id = e.id
                WHERE COALESCE(l.santook_rent, 0) > 0
            `),
    ]);

    const assetsMaintByYear = {};
    assetsMaintRes.rows.forEach((r) => {
        assetsMaintByYear[String(r.year)] = Number(r.assets_maint || 0);
    });

    const santookLogsMap = {};
    santhookLogsRes.rows.forEach((row) => {
        const k = parseSanthookAssetKey(row.santhook_name);
        if (!k) return;
        if (!santookLogsMap[k]) santookLogsMap[k] = [];
        santookLogsMap[k].push({
            plate_no: String(row.plate_no).trim(),
            start_date: row.start_date,
            end_date: row.end_date,
        });
    });
    we1MasterRes.rows.forEach((row) => {
        const k = parseSanthookAssetKey(row.santhook);
        if (!k || santookLogsMap[k]) return;
        santookLogsMap[k] = [
            {
                plate_no: String(row.plate_no).trim(),
                start_date: row.mob_date,
                end_date: null,
            },
        ];
    });

    const santookRentMap = {};
    santookRentRes.rows.forEach((r) => {
        const pKey = normPlateKey(r.plate_no);
        if (!pKey) return;
        const k = `${pKey}_${r.year}_${r.month}`;
        santookRentMap[k] = (santookRentMap[k] || 0) + Number(r.santook_rent || 0);
    });

    const assetRecMap = {};
    assetRecordsRes.rows.forEach((r) => {
        assetRecMap[`${r.asset_id}_${r.year}_${r.month}`] = r;
    });

    const todayNow = new Date();
    const todayYm = todayNow.getFullYear() * 100 + (todayNow.getMonth() + 1);
    const divisionOrder = assetsDivRes.rows.map((r) => r.type_name);

    const eqPurchaseCost = eqRes.rows.reduce((sum, eq) => sum + Number(eq.purchase_cost || 0), 0);
    const eqRemainingCost = eqRes.rows.reduce((sum, eq) => sum + Number(eq.remaining_purchase_cost || 0), 0);
    const assetsDivisions = assetsDivRes.rows.map((r) => ({
        type_name: r.type_name,
        purchase_cost: Number(r.purchase_cost || 0),
        remaining_cost: Number(r.remaining_cost || 0),
    }));
    const assetsPurchaseCost = assetsDivisions.reduce((sum, d) => sum + d.purchase_cost, 0);
    const assetsRemainingCost = assetsDivisions.reduce((sum, d) => sum + d.remaining_cost, 0);
    const totalPurchaseCost = eqPurchaseCost + assetsPurchaseCost;
    const totalRemainingCost = eqRemainingCost + assetsRemainingCost;

    let yearsData = {};
    logsRes.rows.forEach((log) => {
        if (!yearsData[log.year]) {
            yearsData[log.year] = {
                year: log.year,
                maint: 0,
                basic: 0,
                ot: 0,
                allowance: 0,
                penalty: 0,
                santook: 0,
                kafil: 0,
                owner: 0,
                inv: 0,
                insurance: 0,
                debit: 0,
                pwas: 0,
                other_exp: 0,
                revenue: 0,
            };
        }
        let y = yearsData[log.year];
        y.maint += Number(log.maintenance_cost || 0);
        y.basic += Number(log.basic_salary || 0);
        y.ot += Number(log.overtime || 0);
        y.allowance += Number(log.allowance || 0);
        y.penalty += Number(log.penalty || 0);
        y.santook += Number(log.santook_rent || 0);
        y.insurance += Number(log.insurance || 0);
        y.debit += Number(log.debit || 0);
        y.pwas = (y.pwas || 0) + Number(log.pwas || 0);
        y.other_exp += Number(log.other_expense || 0);
        const rev = Number(log.op_revenue || 0);
        y.revenue += rev;
        // 🟢 Kafil: Revenue ഉണ്ടെങ്കിൽ Percentage പ്രകാരമുള്ള തുക, അല്ലെങ്കിൽ നേരിട്ട് നൽകിയ direct kafil_comm തുക
        const pct = log.kafil_pct !== null && log.kafil_pct !== undefined ? Number(log.kafil_pct) : 0;
        const kafilAmt = pct > 0 && rev > 0 ? rev * (pct / 100) : Number(log.kafil_comm || 0);
        y.kafil += kafilAmt;
        y.owner += Number(log.owner_comm || 0);
        y.inv += Number(log.investor_comm || 0);
    });

    let summaryList = [];
    let prevOpBalance = 0; // Negative = Loss, Positive = Profit
    const currentCalYear = new Date().getFullYear();

    Object.keys(yearsData)
        .sort()
        .forEach((yr) => {
            let d = yearsData[yr];
            const hasCoreActivity =
                d.maint !== 0 ||
                d.basic !== 0 ||
                d.ot !== 0 ||
                d.allowance !== 0 ||
                d.penalty !== 0 ||
                d.santook !== 0 ||
                d.kafil !== 0 ||
                d.owner !== 0 ||
                d.inv !== 0 ||
                d.debit !== 0 ||
                (d.pwas || 0) !== 0 ||
                d.other_exp !== 0 ||
                d.revenue !== 0;

            // Data illatha empty years-um, future years-um (2027+ with no operational data) skip cheyyunnu
            if (!hasCoreActivity && (Number(yr) > currentCalYear || (d.insurance || 0) === 0)) {
                return;
            }

            const eqMaint = d.maint;
            const assetsMaint = assetsMaintByYear[String(yr)] || 0;
            const totalMaint = eqMaint + assetsMaint;

            const yrNum = Number(yr);
            const divRevTotals = {};
            divisionOrder.forEach((tName) => {
                divRevTotals[tName] = 0;
            });
            assetsMasterRes.rows.forEach((asset) => {
                const aKey = `${normAssetTypeKey(asset.type_name)}|${normAssetCodeKey(asset.asset_code)}`;
                const entries = santookLogsMap[aKey] || [];
                const pYm = toYmTuple(asset.purchase_date);
                for (let m = 1; m <= 12; m++) {
                    const ym = yrNum * 100 + m;
                    if (ym > todayYm) continue;
                    const rec = assetRecMap[`${asset.id}_${yrNum}_${m}`];
                    let plateVal = (rec?.plate_no || '').trim();
                    if (!plateVal && entries.length > 0) {
                        entries.forEach((e) => {
                            const sYm = toYmTuple(e.start_date) || pYm || 190001;
                            const eYm = toYmTuple(e.end_date) || todayYm;
                            if (sYm <= ym && ym <= eYm) {
                                plateVal = e.plate_no;
                            }
                        });
                    }
                    const dashRent = plateVal ? santookRentMap[`${normPlateKey(plateVal)}_${yrNum}_${m}`] || 0 : 0;
                    const revVal = dashRent > 0 ? dashRent : Number(rec?.revenue || 0);
                    divRevTotals[asset.type_name] = (divRevTotals[asset.type_name] || 0) + revVal;
                }
            });
            const assetRentDivisions = Object.keys(divRevTotals).map((tName) => ({
                type_name: tName,
                revenue: divRevTotals[tName],
            }));
            const assetRentTotal = assetRentDivisions.reduce((s, x) => s + x.revenue, 0);

            let grossSal = d.basic + d.ot + d.allowance;
            let netSal = grossSal - d.penalty;
            let opCost =
                netSal +
                assetRentTotal +
                d.kafil +
                d.owner +
                d.inv +
                (d.insurance || 0) +
                d.debit +
                (d.pwas || 0) +
                d.other_exp;
            const eqRevenue = d.revenue;
            const totalRevenue = eqRevenue + assetRentTotal;
            let currentOpProfitLoss = totalRevenue - (totalMaint + opCost);

            const totalAssetCost = totalPurchaseCost + totalRemainingCost;
            let expenseSide = totalAssetCost + totalMaint + opCost;
            let incomeSide = totalRevenue;

            if (prevOpBalance < 0) expenseSide += Math.abs(prevOpBalance);
            if (prevOpBalance > 0) incomeSide += prevOpBalance;

            let netDiff = Math.abs(incomeSide - expenseSide);
            let isNetLoss = expenseSide > incomeSide;

            summaryList.push({
                year: yr,
                eqPurchaseCost: eqPurchaseCost,
                eqRemainingCost: eqRemainingCost,
                assetsDivisions: assetsDivisions,
                assetsPurchaseCost: assetsPurchaseCost,
                assetsRemainingCost: assetsRemainingCost,
                purchaseCost: totalPurchaseCost,
                remainingCost: totalRemainingCost,
                totalAssetCost: totalAssetCost,
                eqMaint: eqMaint,
                assetsMaint: assetsMaint,
                maint: totalMaint,
                opCost: opCost,
                basic: d.basic,
                ot: d.ot,
                allowance: d.allowance,
                grossSal: grossSal,
                driverNet: netSal,
                driverPenalty: d.penalty,
                santook: d.santook,
                assetRentDivisions: assetRentDivisions,
                assetRentTotal: assetRentTotal,
                kafil: d.kafil,
                owner: d.owner,
                inv: d.inv,
                insurance: d.insurance || 0,
                debit: d.debit,
                pwas: d.pwas || 0,
                other_exp: d.other_exp,
                eqRevenue: eqRevenue,
                revenue: totalRevenue,
                prevBalance: prevOpBalance,
                isNetLoss: isNetLoss,
                netDiff: netDiff,
                opDiff: Math.abs(currentOpProfitLoss),
                isOpLoss: currentOpProfitLoss < 0,
                totalBal: Math.max(expenseSide, incomeSide),
            });
            prevOpBalance = currentOpProfitLoss;
        });

    return summaryList;
}

// Summary Data logic covering all years
router.get('/summary-data', async (req, res) => {
    try {
        const summaryList = await buildSummaryData();
        res.json(summaryList);
    } catch (err) {
        console.error('Summary Data Error:', err);
        res.status(500).json({ message: 'Failed', error: err.message });
    }
});

async function generateAISummaryPoints(rows) {
    const fmtNum = (n) =>
        Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

    let totalEqRev = 0;
    let totalAssetRev = 0;
    let totalRev = 0;
    let totalMaint = 0;
    let totalDriverNet = 0;
    let totalAssetRent = 0;
    let totalOtherExp = 0;
    let totalComm = 0;
    const divTotals = {};

    const perYearStats = rows.map((d) => {
        const eqRev = Number(d.eqRevenue ?? d.revenue ?? 0);
        const assetRev = Number(d.assetRentTotal ?? 0);
        const rev = Number(d.revenue || 0);
        const maint = Number(d.maint || 0);
        const driverNet = Number(d.driverNet || 0);
        const assetRent = Number(d.assetRentTotal ?? d.santook ?? 0);
        const otherExp =
            Number(d.insurance || 0) + Number(d.debit || 0) + Number(d.pwas || 0) + Number(d.other_exp || 0);
        const comm = Number(d.kafil || 0) + Number(d.owner || 0) + Number(d.inv || 0);
        const opAndMaint = maint + driverNet + assetRent + otherExp + comm;
        const opNet = rev - opAndMaint;

        totalEqRev += eqRev;
        totalAssetRev += assetRev;
        totalRev += rev;
        totalMaint += maint;
        totalDriverNet += driverNet;
        totalAssetRent += assetRent;
        totalOtherExp += otherExp;
        totalComm += comm;

        (d.assetRentDivisions || []).forEach((div) => {
            divTotals[div.type_name] = (divTotals[div.type_name] || 0) + Number(div.revenue || 0);
        });

        return {
            year: String(d.year),
            eqRev: Number(eqRev.toFixed(2)),
            assetRev: Number(assetRev.toFixed(2)),
            rev: Number(rev.toFixed(2)),
            maint: Number(maint.toFixed(2)),
            driverNet: Number(driverNet.toFixed(2)),
            assetRent: Number(assetRent.toFixed(2)),
            otherExp: Number(otherExp.toFixed(2)),
            comm: Number(comm.toFixed(2)),
            opAndMaint: Number(opAndMaint.toFixed(2)),
            opNet: Number(opNet.toFixed(2)),
        };
    });

    const totalOpAndMaint = totalMaint + totalDriverNet + totalAssetRent + totalOtherExp + totalComm;
    const totalOpNet = totalRev - totalOpAndMaint;
    const latest = rows[rows.length - 1] || {};
    const topDivEntry = Object.entries(divTotals).sort((a, b) => b[1] - a[1])[0];

    const costBreakdown = [
        { name: 'Maintenance Cost', val: totalMaint },
        { name: 'Driver Salary (Net)', val: totalDriverNet },
        { name: 'Other Expenses', val: totalOtherExp },
        { name: 'Asset Rent', val: totalAssetRent },
        { name: 'Commissions', val: totalComm },
    ].sort((a, b) => b.val - a.val);
    const topCost = costBreakdown[0];
    const topCostPct = totalOpAndMaint > 0 ? ((topCost.val / totalOpAndMaint) * 100).toFixed(1) : '0.0';

    const payloadForAI = {
        years: perYearStats.map((y) => y.year),
        totals: {
            equipmentRevenue: Number(totalEqRev.toFixed(2)),
            assetsRevenue: Number(totalAssetRev.toFixed(2)),
            totalRevenue: Number(totalRev.toFixed(2)),
            totalOperatingAndMaintCost: Number(totalOpAndMaint.toFixed(2)),
            operationalProfitOrLoss: Number(totalOpNet.toFixed(2)),
            topCostDriver: `${topCost.name} (${topCostPct}%)`,
            topAssetDivision: topDivEntry ? `${topDivEntry[0]} (${fmtNum(topDivEntry[1])})` : 'N/A',
            latestTotalAssetPurchaseCost: Number((latest.totalAssetCost ?? latest.purchaseCost ?? 0).toFixed(2)),
            latestRemainingPurchaseCost: Number((latest.remainingCost ?? 0).toFixed(2)),
        },
        yearlyBreakdown: perYearStats,
    };

    const promptText =
        'Write a concise 4 to 5 bullet-point executive financial summary based strictly on this JSON data. ' +
        'Each bullet must be one short clear sentence starting with a label like "Overall Performance:", "Revenue Mix:", "Cost Drivers:", "Trend:", or "Capital Position:". ' +
        'Use exact numbers from the JSON. Do not use markdown bolding (**) or extra intro/outro text.\n\n' +
        JSON.stringify(payloadForAI);

    const geminiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
    const openaiKey = process.env.OPENAI_API_KEY;

    if (typeof fetch === 'function' && geminiKey) {
        try {
            const resp = await fetch(
                `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(geminiKey)}`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        contents: [{ parts: [{ text: promptText }] }],
                        generationConfig: { temperature: 0.2, maxOutputTokens: 450 },
                    }),
                    signal: AbortSignal.timeout(6000),
                },
            );
            if (resp.ok) {
                const json = await resp.json();
                const raw = json?.candidates?.[0]?.content?.parts?.[0]?.text || '';
                const lines = raw
                    .split('\n')
                    .map((l) =>
                        l
                            .replace(/^[-*•\d.)\s]+/, '')
                            .replace(/\*\*/g, '')
                            .trim(),
                    )
                    .filter(Boolean)
                    .slice(0, 5);
                if (lines.length >= 2) {
                    return { source: 'AI Generated (Gemini)', points: lines };
                }
            }
        } catch (_) {}
    }

    if (typeof fetch === 'function' && openaiKey) {
        try {
            const resp = await fetch('https://api.openai.com/v1/chat/completions', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${openaiKey}`,
                },
                body: JSON.stringify({
                    model: 'gpt-4o-mini',
                    messages: [{ role: 'user', content: promptText }],
                    temperature: 0.2,
                    max_tokens: 450,
                }),
                signal: AbortSignal.timeout(6000),
            });
            if (resp.ok) {
                const json = await resp.json();
                const raw = json?.choices?.[0]?.message?.content || '';
                const lines = raw
                    .split('\n')
                    .map((l) =>
                        l
                            .replace(/^[-*•\d.)\s]+/, '')
                            .replace(/\*\*/g, '')
                            .trim(),
                    )
                    .filter(Boolean)
                    .slice(0, 5);
                if (lines.length >= 2) {
                    return { source: 'AI Generated (OpenAI)', points: lines };
                }
            }
        } catch (_) {}
    }

    // Smart Data-Driven Fallback (when no external AI key is configured)
    const eqShare = totalRev > 0 ? ((totalEqRev / totalRev) * 100).toFixed(1) : '0.0';
    const assetShare = totalRev > 0 ? ((totalAssetRev / totalRev) * 100).toFixed(1) : '0.0';
    const opStatus = totalOpNet >= 0 ? 'Operational Profit' : 'Operational Loss';

    const points = [
        `Overall Performance: Across ${perYearStats.map((y) => y.year).join(', ')}, total operational revenue reached ${fmtNum(totalRev)} against ${fmtNum(totalOpAndMaint)} in operating and maintenance costs, resulting in a net ${opStatus} of ${fmtNum(Math.abs(totalOpNet))}.`,
        `Revenue Mix: Equipment rentals generated ${fmtNum(totalEqRev)} (${eqShare}% of revenue), while Assets contributed ${fmtNum(totalAssetRev)} (${assetShare}%)${topDivEntry && topDivEntry[1] > 0 ? `, led by ${topDivEntry[0]} at${fmtNum(topDivEntry[1])}` : ''}.`,
        `Cost Drivers: ${topCost.name} was the largest expense at ${fmtNum(topCost.val)} (${topCostPct}% of operating & maintenance spend), followed by ${costBreakdown[1].name} at ${fmtNum(costBreakdown[1].val)}.`,
    ];

    if (perYearStats.length >= 2) {
        const bestYr = [...perYearStats].sort((a, b) => b.opNet - a.opNet)[0];
        const firstYr = perYearStats[0];
        const lastYr = perYearStats[perYearStats.length - 1];
        const revDelta = lastYr.rev - firstYr.rev;
        points.push(
            `Year-over-Year Trend: ${bestYr.year} recorded the strongest operational result (${bestYr.opNet >= 0 ? 'Profit' : 'Loss'} of ${fmtNum(Math.abs(bestYr.opNet))}), while total revenue ${revDelta >= 0 ? 'increased' : 'decreased'} by ${fmtNum(Math.abs(revDelta))} from ${firstYr.year} to ${lastYr.year}.`,
        );
    }

    points.push(
        `Capital Position: Combined fleet and asset purchase value stands at ${fmtNum(latest.totalAssetCost ?? latest.purchaseCost ?? 0)}, with ${fmtNum(latest.remainingCost ?? 0)} in remaining purchase balance as of ${latest.year || 'latest year'}.`,
    );

    return { source: 'Automated Executive Summary', points };
}

router.get('/export-summary-excel', async (req, res) => {
    try {
        const allSummary = await buildSummaryData();
        const yearsParam = String(req.query.years || '').trim();
        const yearFilter = yearsParam
            ? new Set(
                  yearsParam
                      .split(',')
                      .map((y) => y.trim())
                      .filter(Boolean),
              )
            : null;
        const list = yearFilter ? allSummary.filter((d) => yearFilter.has(String(d.year))) : allSummary;

        const wb = new excelJS.Workbook();
        const sideBorder = {
            left: { style: 'thin' },
            right: { style: 'thin' },
        };
        const fullBorder = {
            top: { style: 'thin' },
            left: { style: 'thin' },
            bottom: { style: 'thin' },
            right: { style: 'thin' },
        };
        const headFill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFBDD7EE' } };
        const totalFill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFB4C6E7' } };
        const subTotalFill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };

        const fmt = (n) => Number(n || 0).toFixed(2);

        const rowsToExport = list.length > 0 ? list : allSummary;

        // ==========================================
        // FIRST TAB: EXECUTIVE SUMMARY (AI + KPI OVERVIEW)
        // ==========================================
        const execSummary = await generateAISummaryPoints(rowsToExport);
        const execWs = wb.addWorksheet('Executive Summary');
        execWs.views = [{ zoomScale: 90 }];

        const execWidths = [10, 18, 17, 18, 17, 18, 15, 16, 15, 21, 22];
        execWidths.forEach((w, i) => {
            execWs.getColumn(i + 1).width = w;
        });

        execWs.mergeCells('A1:K1');
        const bannerCell = execWs.getCell('A1');
        bannerCell.value = 'OWN EQUIPMENT & ASSETS — EXECUTIVE SUMMARY';
        bannerCell.font = { name: 'Segoe UI', bold: true, size: 14, color: { argb: 'FFFFFFFF' } };
        bannerCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E293B' } };
        bannerCell.alignment = { horizontal: 'center', vertical: 'middle' };
        execWs.getRow(1).height = 30;

        execWs.mergeCells('A2:K2');
        const subBanner = execWs.getCell('A2');
        subBanner.value = `Years Covered: ${rowsToExport.map((r) => r.year).join(', ')}   |   Generated: ${new Date().toISOString().slice(0, 10)}   |   ${execSummary.source}`;
        subBanner.font = { name: 'Segoe UI', italic: true, size: 10, color: { argb: 'FF334155' } };
        subBanner.fill = subTotalFill;
        subBanner.alignment = { horizontal: 'center', vertical: 'middle' };
        execWs.getRow(2).height = 22;

        execWs.addRow([]);

        const aiHeadRowNum = execWs.rowCount + 1;
        execWs.mergeCells(`A${aiHeadRowNum}:K${aiHeadRowNum}`);
        const aiHeadCell = execWs.getCell(`A${aiHeadRowNum}`);
        aiHeadCell.value = 'SHORT AI EXECUTIVE SUMMARY';
        aiHeadCell.font = { name: 'Segoe UI', bold: true, size: 11, color: { argb: 'FF0F172A' } };
        aiHeadCell.fill = headFill;
        aiHeadCell.alignment = { horizontal: 'left', vertical: 'middle', indent: 1 };
        execWs.getRow(aiHeadRowNum).height = 24;
        for (let c = 1; c <= 11; c++) execWs.getCell(aiHeadRowNum, c).border = fullBorder;

        execSummary.points.forEach((pt) => {
            const rNum = execWs.rowCount + 1;
            execWs.mergeCells(`A${rNum}:K${rNum}`);
            const cell = execWs.getCell(`A${rNum}`);
            cell.value = `• ${pt}`;
            cell.font = { name: 'Segoe UI', size: 10, color: { argb: 'FF1E293B' } };
            cell.alignment = { horizontal: 'left', vertical: 'middle', wrapText: true, indent: 1 };
            execWs.getRow(rNum).height = Math.max(24, Math.ceil(pt.length / 135) * 16 + 10);
            for (let c = 1; c <= 11; c++) execWs.getCell(rNum, c).border = fullBorder;
        });

        execWs.addRow([]);

        const kpiTitleRow = execWs.rowCount + 1;
        execWs.mergeCells(`A${kpiTitleRow}:K${kpiTitleRow}`);
        const kpiTitleCell = execWs.getCell(`A${kpiTitleRow}`);
        kpiTitleCell.value = 'YEAR-BY-YEAR FINANCIAL OVERVIEW';
        kpiTitleCell.font = { name: 'Segoe UI', bold: true, size: 11, color: { argb: 'FF0F172A' } };
        kpiTitleCell.fill = headFill;
        kpiTitleCell.alignment = { horizontal: 'left', vertical: 'middle', indent: 1 };
        execWs.getRow(kpiTitleRow).height = 24;
        for (let c = 1; c <= 11; c++) execWs.getCell(kpiTitleRow, c).border = fullBorder;

        const kpiHeaders = [
            'Year',
            'Equipment Revenue',
            'Assets Revenue',
            'Total Revenue',
            'Maintenance Cost',
            'Driver Salary (Net)',
            'Asset Rent',
            'Other Expenses',
            'Commissions',
            'Total Op. + Maint.',
            'Operational Profit / (Loss)',
        ];
        const kpiHRow = execWs.addRow(kpiHeaders);
        kpiHRow.height = 28;
        kpiHRow.eachCell((c) => {
            c.fill = subTotalFill;
            c.border = fullBorder;
            c.font = { name: 'Segoe UI', bold: true, size: 10 };
            c.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
        });

        const grand = {
            eqRev: 0,
            assetRev: 0,
            rev: 0,
            maint: 0,
            driverNet: 0,
            assetRent: 0,
            otherExp: 0,
            comm: 0,
            opMaint: 0,
            opNet: 0,
        };

        rowsToExport.forEach((d) => {
            const eqRev = Number(d.eqRevenue ?? d.revenue ?? 0);
            const assetRev = Number(d.assetRentTotal ?? 0);
            const rev = Number(d.revenue || 0);
            const maint = Number(d.maint || 0);
            const driverNet = Number(d.driverNet || 0);
            const assetRent = Number(d.assetRentTotal ?? d.santook ?? 0);
            const otherExp =
                Number(d.insurance || 0) + Number(d.debit || 0) + Number(d.pwas || 0) + Number(d.other_exp || 0);
            const comm = Number(d.kafil || 0) + Number(d.owner || 0) + Number(d.inv || 0);
            const opMaint = maint + driverNet + assetRent + otherExp + comm;
            const opNet = rev - opMaint;

            grand.eqRev += eqRev;
            grand.assetRev += assetRev;
            grand.rev += rev;
            grand.maint += maint;
            grand.driverNet += driverNet;
            grand.assetRent += assetRent;
            grand.otherExp += otherExp;
            grand.comm += comm;
            grand.opMaint += opMaint;
            grand.opNet += opNet;

            const r = execWs.addRow([
                String(d.year),
                eqRev,
                assetRev,
                rev,
                maint,
                driverNet,
                assetRent,
                otherExp,
                comm,
                opMaint,
                opNet,
            ]);
            r.height = 22;
            r.eachCell((c, colNum) => {
                c.border = fullBorder;
                c.font = { name: 'Segoe UI', size: 10, bold: colNum === 1 || colNum === 4 || colNum === 11 };
                if (colNum === 1) {
                    c.alignment = { horizontal: 'center', vertical: 'middle' };
                } else {
                    c.alignment = { horizontal: 'right', vertical: 'middle' };
                    c.numFmt = '#,##0.00';
                }
                if (colNum === 11) {
                    c.font = {
                        name: 'Segoe UI',
                        size: 10,
                        bold: true,
                        color: { argb: opNet >= 0 ? 'FF166534' : 'FFFF0000' },
                    };
                }
            });
        });

        const gRow = execWs.addRow([
            'TOTAL',
            grand.eqRev,
            grand.assetRev,
            grand.rev,
            grand.maint,
            grand.driverNet,
            grand.assetRent,
            grand.otherExp,
            grand.comm,
            grand.opMaint,
            grand.opNet,
        ]);
        gRow.height = 24;
        gRow.eachCell((c, colNum) => {
            c.border = fullBorder;
            c.fill = totalFill;
            c.font = { name: 'Segoe UI', size: 10, bold: true };
            if (colNum === 1) {
                c.alignment = { horizontal: 'center', vertical: 'middle' };
            } else {
                c.alignment = { horizontal: 'right', vertical: 'middle' };
                c.numFmt = '#,##0.00';
            }
            if (colNum === 11) {
                c.font = {
                    name: 'Segoe UI',
                    size: 10,
                    bold: true,
                    color: { argb: grand.opNet >= 0 ? 'FF166534' : 'FFFF0000' },
                };
            }
        });

        rowsToExport.forEach((d) => {
            const ws = wb.addWorksheet(String(d.year));
            ws.views = [{ zoomScale: 90 }];
            ws.getColumn(1).width = 8;
            ws.getColumn(2).width = 42;
            ws.getColumn(3).width = 16;
            ws.getColumn(4).width = 8;
            ws.getColumn(5).width = 42;
            ws.getColumn(6).width = 16;

            ws.mergeCells('A1:F1');
            const titleCell = ws.getCell('A1');
            titleCell.value = `Annual Summary - ${d.year}`;
            titleCell.font = { name: 'Segoe UI', bold: true, size: 14 };
            titleCell.alignment = { horizontal: 'center', vertical: 'center' };
            ws.getRow(1).height = 28;

            const hRow = ws.addRow(['Date', 'Expense', 'Amount', 'Date', 'Income', 'Amount']);
            hRow.height = 24;
            hRow.eachCell((c) => {
                c.fill = headFill;
                c.border = fullBorder;
                c.font = { name: 'Segoe UI', bold: true, size: 11 };
                c.alignment = { horizontal: 'center', vertical: 'middle' };
            });

            const leftRows = [];
            const rightRows = [];

            const pushLeft = (yr, text, amt, opts = {}) => leftRows.push({ yr, text, amt, ...opts });
            const pushRight = (yr, text, amt, opts = {}) => rightRows.push({ yr, text, amt, ...opts });

            // Left: Purchase Cost
            pushLeft(d.year, 'Total Purchase Cost', null, { bold: true });
            pushLeft('', `   Equipment Purchase Cost :: ${fmt(d.eqPurchaseCost ?? d.purchaseCost)}`, null, {
                bold: true,
            });
            pushLeft('', `   Remaining Purchase Cost :: ${fmt(d.eqRemainingCost ?? d.remainingCost)}`, null, {
                bold: true,
            });
            pushLeft('', '   Assets Purchase Cost', null, { bold: true });
            (d.assetsDivisions || []).forEach((div) => {
                pushLeft('', `      ${div.type_name}`, null, { bold: true });
                pushLeft('', `         Purchase : ${fmt(div.purchase_cost)}`, null);
                pushLeft('', `         Remaining : ${fmt(div.remaining_cost)}`, null);
            });
            pushLeft('', `   Total Asset Value :: ${fmt(d.totalAssetCost)}`, Number(d.totalAssetCost || 0), {
                bold: true,
                color: 'FF1E40AF',
                fill: subTotalFill,
            });

            // Left: Maintenance Cost
            pushLeft(d.year, 'Total Maintenance Cost', null, { bold: true });
            pushLeft('', `   Equipment Maintenance Cost :: ${fmt(d.eqMaint ?? d.maint)}`, null);
            pushLeft('', `   Assets Maintenance Cost :: ${fmt(d.assetsMaint)}`, Number(d.maint || 0), { bold: true });

            if (d.prevBalance < 0) {
                pushLeft(d.year, 'Previous Year OP Loss', Math.abs(d.prevBalance), { bold: true });
            }

            // Left: Operating Expenses
            pushLeft(d.year, 'Total Operating Expenses', null, { bold: true });
            pushLeft('', '   Driver Salary', null, { bold: true });
            pushLeft('', `      Basic Salary : ${fmt(d.basic)}`, null);
            pushLeft('', `      Over Time : ${fmt(d.ot)}`, null);
            pushLeft('', `      Allowance : ${fmt(d.allowance)}`, null);
            pushLeft('', `      Gross Salary :: ${fmt(d.grossSal)}`, null, { bold: true });
            pushLeft('', `      less:: Penalty : ${fmt(d.driverPenalty)}`, null, { color: 'FFFF0000' });
            pushLeft('', `      Net Salary :: ${fmt(d.driverNet)}`, Number(d.driverNet || 0), {
                bold: true,
                fill: subTotalFill,
            });

            pushLeft('', '   Asset Rent Revenue', null, { bold: true });
            const rentDivs = d.assetRentDivisions || [];
            rentDivs.forEach((div, idx) => {
                const isLast = idx === rentDivs.length - 1;
                pushLeft(
                    '',
                    `      ${div.type_name} : ${fmt(div.revenue)}`,
                    isLast ? Number(d.assetRentTotal ?? d.santook ?? 0) : null,
                    {
                        bold: isLast,
                    },
                );
            });
            if (rentDivs.length === 0) {
                pushLeft('', `      Total Rent : ${fmt(d.santook)}`, Number(d.santook || 0), { bold: true });
            }

            const otherTotal =
                Number(d.insurance || 0) + Number(d.debit || 0) + Number(d.pwas || 0) + Number(d.other_exp || 0);
            pushLeft('', '   Other Expenses', null, { bold: true });
            pushLeft('', `      Insurance : ${fmt(d.insurance)}`, null);
            pushLeft('', `      Debit : ${fmt(d.debit)}`, null);
            pushLeft('', `      PWAS : ${fmt(d.pwas)}`, null);
            pushLeft('', `      Other : ${fmt(d.other_exp)}`, null);
            pushLeft('', `      Total Other Expenses :: ${fmt(otherTotal)}`, otherTotal, {
                bold: true,
                color: 'FF7C3AED',
                fill: subTotalFill,
            });

            // Left: Commissions
            const commTotal = Number(d.kafil || 0) + Number(d.owner || 0) + Number(d.inv || 0);
            pushLeft(d.year, 'Total Commissions Paid', null, { bold: true });
            pushLeft('', '   Commission Breakdown', null, { bold: true });
            pushLeft('', `      Kafil : ${fmt(d.kafil)}`, null);
            pushLeft('', `      Owner : ${fmt(d.owner)}`, null);
            pushLeft('', `      Investor : ${fmt(d.inv)}`, null);
            pushLeft('', `      Total Commissions :: ${fmt(commTotal)}`, commTotal, {
                bold: true,
                color: 'FFB45309',
                fill: subTotalFill,
            });

            // Right: Operational Revenue
            pushRight(d.year, 'Total Operational Revenue', Number(d.revenue || 0), {
                bold: true,
                color: 'FF166534',
            });
            pushRight('', `   Equipment Rental Revenue :: ${fmt(d.eqRevenue ?? d.revenue)}`, null, { bold: true });
            pushRight('', '   Assets Revenue', null, { bold: true });
            (d.assetRentDivisions || []).forEach((div) => {
                pushRight('', `      ${div.type_name} : ${fmt(div.revenue)}`, null);
            });
            pushRight('', `   Total Assets Revenue :: ${fmt(d.assetRentTotal)}`, null, {
                bold: true,
                color: 'FF166534',
                fill: subTotalFill,
            });

            if (d.prevBalance > 0) {
                pushRight(d.year, 'Previous Year OP Profit', Number(d.prevBalance), { bold: true });
            }

            // Right (or Left) Net Loss / Profit at bottom
            if (d.isNetLoss) {
                const pad = Math.max(0, leftRows.length - rightRows.length - 3);
                for (let i = 0; i < pad; i++) pushRight('', '', null);
                pushRight(d.year, 'Net Loss ::', Number(d.netDiff || 0), { bold: true, color: 'FFFF0000' });
                pushRight('', `   Asset Cost : ${fmt(d.totalAssetCost ?? d.purchaseCost)}`, null);
                pushRight('', `   Operational Loss : ${fmt(d.opDiff)}`, null);
            } else {
                pushLeft(d.year, 'Net Profit ::', Number(d.netDiff || 0), { bold: true, color: 'FF008000' });
                pushLeft('', `   Operational Profit : ${fmt(d.opDiff)}`, null);
            }

            const maxRows = Math.max(leftRows.length, rightRows.length);
            for (let i = 0; i < maxRows; i++) {
                const L = leftRows[i] || { yr: '', text: '', amt: null };
                const R = rightRows[i] || { yr: '', text: '', amt: null };
                const row = ws.addRow([
                    L.yr,
                    L.text,
                    L.amt !== null && L.amt !== undefined ? Number(L.amt) : '',
                    R.yr,
                    R.text,
                    R.amt !== null && R.amt !== undefined ? Number(R.amt) : '',
                ]);
                row.height = 20;
                row.eachCell({ includeEmpty: true }, (c, colNum) => {
                    c.border = sideBorder;
                    const side = colNum <= 3 ? L : R;
                    c.font = {
                        name: 'Segoe UI',
                        size: 10,
                        bold: Boolean(side.bold),
                        color: side.color ? { argb: side.color } : undefined,
                    };
                    if (side.fill && (colNum === 2 || colNum === 3 || colNum === 5 || colNum === 6)) {
                        c.fill = side.fill;
                    }
                    if (colNum === 1 || colNum === 4) {
                        c.alignment = { horizontal: 'center', vertical: 'middle' };
                    } else if (colNum === 3 || colNum === 6) {
                        c.alignment = { horizontal: 'right', vertical: 'middle' };
                        if (typeof c.value === 'number') c.numFmt = '#,##0.00';
                    } else {
                        c.alignment = { horizontal: 'left', vertical: 'middle' };
                    }
                });
            }

            const totRowNum = ws.rowCount + 1;
            ws.mergeCells(`A${totRowNum}:B${totRowNum}`);
            ws.mergeCells(`D${totRowNum}:E${totRowNum}`);
            ws.getCell(`A${totRowNum}`).value = 'Total';
            ws.getCell(`C${totRowNum}`).value = Number(d.totalBal || 0);
            ws.getCell(`D${totRowNum}`).value = 'Total';
            ws.getCell(`F${totRowNum}`).value = Number(d.totalBal || 0);
            ws.getRow(totRowNum).height = 24;
            for (let col = 1; col <= 6; col++) {
                const cell = ws.getCell(totRowNum, col);
                cell.border = fullBorder;
                cell.fill = totalFill;
                cell.font = { name: 'Segoe UI', bold: true, size: 11 };
                if (col === 3 || col === 6) {
                    cell.alignment = { horizontal: 'right', vertical: 'middle' };
                    cell.numFmt = '#,##0.00';
                } else {
                    cell.alignment = { horizontal: 'center', vertical: 'middle' };
                }
            }
        });

        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', 'attachment; filename=Annual_Summary_Report.xlsx');
        await wb.xlsx.write(res);
        return res.end();
    } catch (err) {
        console.error('Export Summary Excel Error:', err);
        res.status(500).json({ message: 'Failed to export Excel', error: err.message });
    }
});

function normalizeCompanyNameForExcel(rawSite) {
    if (!rawSite) return null;
    const s = rawSite.trim().toLowerCase();
    if (s.includes('haka')) return 'Haka';
    if (s.includes('aljoda') || s.includes('al joda') || s.includes('joda')) return 'Al Joda';
    if (s.includes('masar') || s.includes('wheel')) return 'Masar Wheels';
    if (s.includes('we1') || s.includes('we 1') || s.includes('we-1')) return 'We1';
    return null;
}

function cleanSiteNameForExcel(rawSite) {
    if (!rawSite) return '';
    let clean = rawSite.toString().trim();
    const unwanted = [
        /\bL\s*&\s*T\s+Solar\b/gi,
        /\bL\s*&\s*T\b/gi,
        /\bHydro\b/gi,
        /\brerunning\b/gi,
        /\b22\b/g,
        /\bZ\b/gi,
        /\bHaka\b/gi,
        /\bAl\s*Joda\b/gi,
        /\bAljoda\b/gi,
        /\bMasar\s*Wheels\b/gi,
        /\bMasar\b/gi,
        /\bWe\s*1\b/gi,
        /\bWe1\b/gi,
        /\bWe-1\b/gi,
    ];
    unwanted.forEach((p) => {
        clean = clean.replace(p, ' ');
    });
    return clean
        .replace(/[-–—_/\\,|]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

// EXPORT EXCEL ROUTE (SINGLE, BATCH, PERIOD & CURRENT UI)
router.get('/export-excel', async (req, res) => {
    const type = req.query.type;
    const includeNonKafil = req.query.include_non_kafil === '1';
    const targetYear = req.query.year || new Date().getFullYear();
    const monthsParam = req.query.months || '1,2,3,4,5,6,7,8,9,10,11,12';
    const visibleMonths = monthsParam.split(',').map(Number);

    const startYear = Number(req.query.start_year) || Number(targetYear);
    const startMonth = Number(req.query.start_month) || 1;
    const endYear = Number(req.query.end_year) || Number(targetYear);
    const endMonth = Number(req.query.end_month) || 12;

    const platesParam = (req.query.plates || '').trim();
    const plateFilterSet = platesParam
        ? new Set(
              platesParam
                  .split(',')
                  .map((p) => p.trim().toUpperCase())
                  .filter(Boolean),
          )
        : null;

    const workbook = new excelJS.Workbook();
    const fullMonthNames = [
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

    try {
        const eqRes = await pool.query(`SELECT * FROM equipments ORDER BY purchase_date ASC NULLS LAST, id ASC`);
        const logsRes = await pool.query(`SELECT * FROM equipment_monthly_logs ORDER BY year ASC`);
        const siteLogsRes = await pool.query(
            `SELECT plate_no, site_name, work_start_date, work_end_date FROM vehicle_site_log ORDER BY id ASC`,
        );
        const siteLogs = siteLogsRes.rows;

        const notesExportRes = await pool
            .query(
                `SELECT equipment_id, note_text, created_by, created_at FROM equipment_notes ORDER BY created_at DESC, id DESC`,
            )
            .catch(() => ({ rows: [] }));
        const notesByEqId = {};
        notesExportRes.rows.forEach((n) => {
            if (!notesByEqId[n.equipment_id]) notesByEqId[n.equipment_id] = [];
            const dt = n.created_at ? new Date(n.created_at) : null;
            const dtStr =
                dt && !isNaN(dt.getTime())
                    ? dt.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
                    : '';
            const userStr = n.created_by ? ` | ${n.created_by}` : '';
            notesByEqId[n.equipment_id].push(`[${dtStr}${userStr}]\n${n.note_text}`);
        });

        const filteredEquipments = plateFilterSet
            ? eqRes.rows.filter((eq) => plateFilterSet.has((eq.plate_no || '').trim().toUpperCase()))
            : eqRes.rows;

        let years = [];
        if (type === 'batch') {
            years = [...new Set(logsRes.rows.map((x) => x.year))];
            if (years.length === 0) years = [new Date().getFullYear()];
        } else if (type === 'period') {
            for (let y = startYear; y <= endYear; y++) {
                years.push(y);
            }
            if (years.length === 0) years = [Number(targetYear)];
        } else {
            years = [Number(targetYear)];
        }

        // ==========================================
        // 1. CREATE SUMMARY SHEET (MATCHING EXACT IMAGE DESIGN & TIMES NEW ROMAN FONT)
        // ==========================================
        const sumSheet = workbook.addWorksheet('Summary');
        sumSheet.properties.defaultRowHeight = 24;
        sumSheet.views = [{ zoomScale: 80 }];

        sumSheet.getColumn(1).width = 10; // Date
        sumSheet.getColumn(2).width = 38; // Expense
        sumSheet.getColumn(3).width = 16; // Amount
        sumSheet.getColumn(4).width = 10; // Date
        sumSheet.getColumn(5).width = 38; // Income
        sumSheet.getColumn(6).width = 16; // Amount

        const borderStyle = {
            top: { style: 'thin' },
            left: { style: 'thin' },
            bottom: { style: 'thin' },
            right: { style: 'thin' },
        };
        const summaryHeadFill = {
            type: 'pattern',
            pattern: 'solid',
            fgColor: { argb: 'FFBDD7EE' },
        };
        const totalRowFill = {
            type: 'pattern',
            pattern: 'solid',
            fgColor: { argb: 'FFB4C6E7' },
        };

        let yearsData = {};
        const totalPurchaseCost = eqRes.rows.reduce((sum, eq) => sum + Number(eq.purchase_cost || 0), 0);
        const totalRemainingCost = eqRes.rows.reduce((sum, eq) => sum + Number(eq.remaining_purchase_cost || 0), 0);
        const totalAssetValue = totalPurchaseCost + totalRemainingCost;

        logsRes.rows.forEach((log) => {
            if (!yearsData[log.year]) {
                yearsData[log.year] = {
                    maint: 0,
                    basic: 0,
                    ot: 0,
                    penalty: 0,
                    santook: 0,
                    kafil: 0,
                    owner: 0,
                    inv: 0,
                    insurance: 0,
                    debit: 0,
                    pwas: 0,
                    other_exp: 0,
                    revenue: 0,
                };
            }
            let y = yearsData[log.year];
            y.maint += Number(log.maintenance_cost || 0);
            y.basic += Number(log.basic_salary || 0);
            y.ot += Number(log.overtime || 0);
            y.penalty += Number(log.penalty || 0);
            y.santook += Number(log.santook_rent || 0);
            y.insurance += Number(log.insurance || 0);
            y.debit += Number(log.debit || 0);
            y.pwas += Number(log.pwas || 0);
            y.other_exp += Number(log.other_expense || 0);

            const rev = Number(log.op_revenue || 0);
            y.revenue += rev;
            const kPct = log.kafil_pct !== null && log.kafil_pct !== undefined ? Number(log.kafil_pct) : 0;
            const kafilAmt =
                kPct > 0 && rev > 0 ? Number(((rev * kPct) / 100).toFixed(1)) : Number(log.kafil_comm || 0);
            y.kafil += kafilAmt;
            y.owner += Number(log.owner_comm || 0);
            y.inv += Number(log.investor_comm || 0);
        });

        let prevOpBalance = 0;

        Object.keys(yearsData)
            .sort()
            .forEach((yr) => {
                let d = yearsData[yr];
                let grossSal = d.basic + d.ot;
                let netSal = grossSal - d.penalty;
                let totalOtherExp = (d.insurance || 0) + d.debit + d.pwas + d.other_exp;
                let totalComm = d.kafil + d.owner + d.inv;
                let opCost = netSal + d.santook + totalOtherExp;
                let currentOpProfitLoss = d.revenue - (d.maint + opCost + totalComm);

                let expenseSide = totalAssetValue + d.maint + opCost + totalComm;
                let incomeSide = d.revenue;
                if (prevOpBalance < 0) expenseSide += Math.abs(prevOpBalance);
                if (prevOpBalance > 0) incomeSide += prevOpBalance;
                let netDiff = Math.abs(incomeSide - expenseSide);
                let isNetLoss = expenseSide > incomeSide;

                if (type === 'batch' || yr == targetYear) {
                    let startRow = sumSheet.rowCount + 2;

                    // Title Row
                    sumSheet.mergeCells(`A${startRow}:F${startRow}`);
                    let titleCell = sumSheet.getCell(`A${startRow}`);
                    titleCell.value = `Annual Summary - ${yr}`;
                    titleCell.font = {
                        name: 'Times New Roman',
                        bold: true,
                        size: 16,
                        color: { argb: 'FF000000' },
                    };
                    titleCell.alignment = { horizontal: 'center', vertical: 'center' };
                    sumSheet.getRow(startRow).height = 30;
                    sumSheet.addRow([]);

                    // Table Header
                    let headRow = sumSheet.addRow(['Date', 'Expense', 'Amount', 'Date', 'Income', 'Amount']);
                    headRow.font = { name: 'Times New Roman', bold: true, size: 12 };
                    headRow.alignment = { vertical: 'middle', horizontal: 'center' };
                    headRow.eachCell((c) => {
                        c.fill = summaryHeadFill;
                        c.border = borderStyle;
                        c.font = { name: 'Times New Roman', bold: true, size: 11 };
                    });
                    headRow.height = 25;

                    const addStyledRow = (dataArray, isBold = false, textColor = null) => {
                        let r = sumSheet.addRow(dataArray);
                        r.height = 22;
                        r.eachCell({ includeEmpty: true }, (c, colNum) => {
                            c.border = borderStyle;
                            c.font = { name: 'Times New Roman', size: 11, bold: isBold };
                            if (textColor && (colNum === 3 || colNum === 6)) {
                                c.font = {
                                    name: 'Times New Roman',
                                    bold: isBold,
                                    color: { argb: textColor },
                                    size: 11,
                                };
                            }
                            if (colNum === 1 || colNum === 3 || colNum === 4 || colNum === 6) {
                                c.alignment = { vertical: 'middle', horizontal: 'center' };
                            } else {
                                c.alignment = { vertical: 'middle', horizontal: 'left' };
                            }
                        });
                        return r;
                    };

                    const v = (num) => (num === 0 || num === null || isNaN(num) ? '' : Number(num));
                    const subItem = (label, amount) => {
                        let valStr =
                            amount === 0 || amount === null || isNaN(amount) ? '0.00' : Number(amount).toFixed(2);
                        return `${label} : ${valStr}`;
                    };

                    // 1. Purchase Cost
                    addStyledRow(
                        [
                            yr,
                            'Purchase Cost (Total Asset Value)',
                            v(totalAssetValue),
                            yr,
                            'Total Operational Revenue',
                            v(d.revenue),
                        ],
                        true,
                        'FF1E40AF',
                    );
                    addStyledRow(
                        [
                            '',
                            subItem('  Actual Purchase Cost Paid', totalPurchaseCost),
                            '',
                            '',
                            subItem('Remaining Purchase Cost', totalRemainingCost),
                            '',
                        ],
                        false,
                        'FFB91C1C',
                    );
                    addStyledRow(['', subItem('  Remaining Purchase Cost', totalRemainingCost), '', '', '', '']);

                    // 2. Maintenance Cost
                    addStyledRow([yr, 'Total Maintenance Cost', v(d.maint), '', '', '']);

                    // 3. Operating Expenses
                    addStyledRow([yr, 'Total Operating Expenses', v(opCost), '', '', ''], true);
                    addStyledRow(['', subItem('   Basic Salary', d.basic), '', '', '', '']);
                    addStyledRow(['', subItem('   Over Time', d.ot), '', '', '', '']);
                    addStyledRow(['', subItem('   Gross Salary ::', grossSal), '', '', '', ''], true);
                    addStyledRow(['', subItem('   less:: Penalty', d.penalty), '', '', '', '']);
                    addStyledRow(['', subItem('   Net Salary ::', netSal), '', '', '', ''], true);
                    addStyledRow(['', subItem('   Santook Rent', d.santook), '', '', '', '']);
                    addStyledRow(['', subItem('   Insurance', d.insurance || 0), '', '', '', '']);
                    addStyledRow(['', subItem('   Debit Note', d.debit), '', '', '', '']);
                    addStyledRow(['', subItem('   PWAS', d.pwas), '', '', '', '']);
                    addStyledRow(['', subItem('   Other Expense', d.other_exp), '', '', '', '']);
                    addStyledRow(
                        ['', subItem('   Total Other Expenses ::', totalOtherExp), '', '', '', ''],
                        true,
                        'FF7C3AED',
                    );

                    // 4. Commissions
                    addStyledRow([yr, 'Total Commissions Paid', v(totalComm), '', '', ''], true);
                    addStyledRow(['', subItem('   Kafil Commission', d.kafil), '', '', '', '']);
                    addStyledRow(['', subItem('   Owner Commission', d.owner), '', '', '', '']);
                    addStyledRow(['', subItem('   Investor Commission', d.inv), '', '', '', '']);
                    addStyledRow(['', subItem('   Total Commissions ::', totalComm), '', '', '', ''], true, 'FFB45309');

                    // 5. Net Loss / Profit & Inner Asset Cost / Operational Loss
                    // 5. Net Loss / Profit & Inner Asset Cost / Operational Loss (Values inside Income Text Column E)
                    let expSideTotal = totalAssetValue + d.maint + opCost + totalComm;
                    let incSideTotal = d.revenue;
                    let diffVal = Math.abs(incSideTotal - expSideTotal);

                    if (isNetLoss) {
                        addStyledRow(['', '', '', yr, 'Net Loss ::', v(diffVal)], true, 'FFFF0000');
                        addStyledRow(['', '', '', '', subItem('   Asset Cost', totalAssetValue), '']);
                        addStyledRow([
                            '',
                            '',
                            '',
                            yr,
                            subItem('   Operational Loss', Math.abs(currentOpProfitLoss)),
                            '',
                        ]);
                    } else {
                        addStyledRow(['', '', '', yr, 'Net Profit ::', v(diffVal)], true, 'FF008000');
                        addStyledRow([
                            '',
                            '',
                            '',
                            yr,
                            subItem('   Operational Profit', Math.abs(currentOpProfitLoss)),
                            '',
                        ]);
                    }

                    // 6. Total Row
                    let totRowNumber = sumSheet.rowCount + 1;
                    sumSheet.mergeCells(`A${totRowNumber}:B${totRowNumber}`);
                    sumSheet.mergeCells(`D${totRowNumber}:E${totRowNumber}`);

                    let totCellA = sumSheet.getCell(`A${totRowNumber}`);
                    totCellA.value = 'Total';
                    totCellA.font = { name: 'Times New Roman', bold: true, size: 11 };
                    totCellA.alignment = { horizontal: 'center', vertical: 'center' };

                    let totCellC = sumSheet.getCell(`C${totRowNumber}`);
                    totCellC.value = v(expenseSide);
                    totCellC.font = { name: 'Times New Roman', bold: true, size: 11 };
                    totCellC.alignment = { horizontal: 'center', vertical: 'center' };

                    let totCellD = sumSheet.getCell(`D${totRowNumber}`);
                    totCellD.value = 'Total';
                    totCellD.font = { name: 'Times New Roman', bold: true, size: 11 };
                    totCellD.alignment = { horizontal: 'center', vertical: 'center' };

                    let totCellF = sumSheet.getCell(`F${totRowNumber}`);
                    totCellF.value = v(isNetLoss ? incomeSide + netDiff : incomeSide);
                    totCellF.font = { name: 'Times New Roman', bold: true, size: 11 };
                    totCellF.alignment = { horizontal: 'center', vertical: 'center' };

                    sumSheet.getRow(totRowNumber).height = 24;

                    for (let c = 1; c <= 6; c++) {
                        let cell = sumSheet.getCell(totRowNumber, c);
                        cell.border = borderStyle;
                        cell.fill = totalRowFill;
                    }

                    sumSheet.addRow([]);
                }
                prevOpBalance = currentOpProfitLoss;
            });

        // ==========================================
        // 2. CREATE TABS FOR EACH YEAR (TRACKER FORMAT)
        // ==========================================
        const centerAlign = {
            vertical: 'middle',
            horizontal: 'center',
            wrapText: true,
        };
        const colors = {
            master: 'FFD9E1F2',
            month: 'FFD9EBD3',
            sub: 'FFF2F2F2',
            opc: 'FFFFF2CC',
            total: 'FFFCE4D6',
            rev: 'FFE2EFDA',
            gl: 'FFEDD9FF',
            net: 'FFFDE9D9', // 🟢 CHANGED TO #FDE9D9 AS REQUESTED
        };

        const setMergedCell = (ws, r1, c1, r2, c2, value, bgColor) => {
            if (r1 !== r2 || c1 !== c2) ws.mergeCells(r1, c1, r2, c2);
            let cell = ws.getCell(r1, c1);
            cell.value = value;
            cell.font = { bold: true };
            cell.alignment = centerAlign;
            if (bgColor)
                cell.fill = {
                    type: 'pattern',
                    pattern: 'solid',
                    fgColor: { argb: bgColor },
                };
        };

        years.forEach((yr) => {
            const ws = workbook.addWorksheet(`${yr}`);
            ws.properties.defaultRowHeight = 33;
            ws.views = [{ state: 'frozen', xSplit: 4, ySplit: 4, zoomScale: 80 }];

            ws.getColumn(1).width = 5;
            ws.getColumn(2).width = 15;
            ws.getColumn(3).width = 15;
            ws.getColumn(4).width = 15;

            setMergedCell(ws, 1, 1, 4, 1, 'SN', colors.master);
            setMergedCell(ws, 1, 2, 4, 2, 'Plate No', colors.master);
            setMergedCell(ws, 1, 3, 4, 3, 'Date of Purchase', colors.master);
            setMergedCell(ws, 1, 4, 4, 4, 'Purchase Cost', colors.master);

            let monthsToRender = [];
            if (type === 'batch') {
                monthsToRender = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
            } else if (type === 'period') {
                const mStart = yr === startYear ? startMonth : 1;
                const mEnd = yr === endYear ? endMonth : 12;
                for (let m = mStart; m <= mEnd; m++) {
                    monthsToRender.push(m);
                }
            } else {
                monthsToRender = visibleMonths;
            }

            monthsToRender.forEach((m, idx) => {
                let sC = 5 + idx * 20;
                for (let i = 0; i < 20; i++) ws.getColumn(sC + i).width = i === 6 || i === 7 ? 14 : 12;

                setMergedCell(ws, 1, sC, 1, sC + 19, `${fullMonthNames[m - 1]} ${yr}`, colors.month);

                setMergedCell(ws, 2, sC, 4, sC, 'Maint. Cost', colors.sub);
                setMergedCell(ws, 2, sC + 1, 2, sC + 14, 'Operating Expenses', colors.opc);
                setMergedCell(ws, 2, sC + 15, 4, sC + 15, 'Total Cost', colors.total);
                setMergedCell(ws, 2, sC + 16, 4, sC + 16, 'OP Revenue', colors.rev);
                setMergedCell(ws, 2, sC + 17, 4, sC + 17, 'Gain / Loss', colors.gl);
                setMergedCell(ws, 2, sC + 18, 4, sC + 18, 'Prv Month', colors.sub);
                setMergedCell(ws, 2, sC + 19, 4, sC + 19, 'Net OP G/L', colors.net);

                setMergedCell(ws, 3, sC + 1, 3, sC + 4, 'For Driver', colors.opc);
                setMergedCell(ws, 3, sC + 5, 4, sC + 5, 'Santook Rent', colors.opc);
                setMergedCell(ws, 3, sC + 6, 4, sC + 6, 'Company', colors.opc);
                setMergedCell(ws, 3, sC + 7, 4, sC + 7, 'Site Name', colors.opc);
                setMergedCell(ws, 3, sC + 8, 3, sC + 10, 'Commission Paid', colors.opc);
                setMergedCell(ws, 3, sC + 11, 3, sC + 14, 'Other Expense', colors.opc);

                setMergedCell(ws, 4, sC + 1, 4, sC + 1, 'Basic Sal', colors.opc);
                setMergedCell(ws, 4, sC + 2, 4, sC + 2, 'OT', colors.opc);
                setMergedCell(ws, 4, sC + 3, 4, sC + 3, 'Penalty', colors.opc);
                setMergedCell(ws, 4, sC + 4, 4, sC + 4, 'Net Salary', colors.opc);

                setMergedCell(ws, 4, sC + 8, 4, sC + 8, 'Kafil', colors.opc);
                setMergedCell(ws, 4, sC + 9, 4, sC + 9, 'Owner', colors.opc);
                setMergedCell(ws, 4, sC + 10, 4, sC + 10, 'Investor', colors.opc);
                setMergedCell(ws, 4, sC + 11, 4, sC + 11, 'Insurance', colors.opc);
                setMergedCell(ws, 4, sC + 12, 4, sC + 12, 'Debit', colors.opc);
                setMergedCell(ws, 4, sC + 13, 4, sC + 13, 'PWAS', colors.opc);
                setMergedCell(ws, 4, sC + 14, 4, sC + 14, 'Other', colors.opc);
            });

            const colLetterYr = (n) => {
                let s = '';
                while (n > 0) {
                    const rem = (n - 1) % 26;
                    s = String.fromCharCode(65 + rem) + s;
                    n = Math.floor((n - 1) / 26);
                }
                return s;
            };

            const lastMonthColYr = 4 + monthsToRender.length * 20;
            const gapColYr = lastMonthColYr + 1;
            const sumRevColIdxYr = gapColYr + 1;
            const sumCostColIdxYr = gapColYr + 2;
            const gainLossColIdxYr = gapColYr + 3;
            const gapCol2Yr = gapColYr + 4; // 1 blank column after Gain or Loss
            const costNoKafColIdxYr = gapColYr + 5;
            const qdDebitColIdxYr = gapColYr + 6;
            const diffColIdxYr = gapColYr + 7;
            const gapCol3Yr = gapColYr + 8; // 1 blank column before Kafil Commission
            const kafilCommColIdxYr = gapColYr + 9;

            ws.getColumn(gapColYr).width = 4;
            ws.getColumn(sumRevColIdxYr).width = 15;
            ws.getColumn(sumCostColIdxYr).width = 15;
            ws.getColumn(gainLossColIdxYr).width = 15;
            ws.getColumn(gapCol2Yr).width = 4;
            ws.getColumn(costNoKafColIdxYr).width = 20;
            ws.getColumn(qdDebitColIdxYr).width = 16;
            ws.getColumn(diffColIdxYr).width = 15;
            ws.getColumn(gapCol3Yr).width = 4;
            ws.getColumn(kafilCommColIdxYr).width = 16;

            setMergedCell(ws, 1, sumRevColIdxYr, 4, sumRevColIdxYr, 'Sheet Revenue', colors.rev);
            setMergedCell(ws, 1, sumCostColIdxYr, 4, sumCostColIdxYr, 'Sheet Cost', colors.total);
            setMergedCell(ws, 1, gainLossColIdxYr, 4, gainLossColIdxYr, 'Gain or Loss', colors.gl);
            setMergedCell(
                ws,
                1,
                costNoKafColIdxYr,
                4,
                costNoKafColIdxYr,
                'Sheet Cost Without Kafil Comm',
                colors.total,
            );
            setMergedCell(ws, 1, qdDebitColIdxYr, 4, qdDebitColIdxYr, 'Quick Dice Debit', colors.opc);
            setMergedCell(ws, 1, diffColIdxYr, 4, diffColIdxYr, 'Difference', colors.net);
            setMergedCell(ws, 1, kafilCommColIdxYr, 4, kafilCommColIdxYr, 'Kafil Commission', colors.opc);

            for (let r = 1; r <= 4; r++) {
                for (let c = 1; c <= lastMonthColYr; c++) {
                    ws.getCell(r, c).border = borderStyle;
                }
                for (let c = sumRevColIdxYr; c <= gainLossColIdxYr; c++) {
                    ws.getCell(r, c).border = borderStyle;
                }
                for (let c = costNoKafColIdxYr; c <= diffColIdxYr; c++) {
                    ws.getCell(r, c).border = borderStyle;
                }
                ws.getCell(r, kafilCommColIdxYr).border = borderStyle;
            }

            const kafilColLettersYr = monthsToRender.map((_, i) => colLetterYr(5 + i * 20 + 8));
            const costColLettersYr = monthsToRender.map((_, i) => colLetterYr(5 + i * 20 + 15));
            const revColLettersYr = monthsToRender.map((_, i) => colLetterYr(5 + i * 20 + 16));
            const sumRevLetterYr = colLetterYr(sumRevColIdxYr);
            const sumCostLetterYr = colLetterYr(sumCostColIdxYr);

            const v = (num) => (num === 0 || num === '0.00' || num === null || isNaN(num) ? '' : Number(num));
            const formatPurchaseDate = (dateStr) => {
                if (!dateStr) return null;
                const date = new Date(dateStr);
                return isNaN(date.getTime()) ? null : date;
            };

            // 🟢 FIXED: carryGL IS NOW INSIDE THE EQUIPMENT LOOP - PREVENTS ACCUMULATION ACROSS VEHICLES
            filteredEquipments.forEach((eq, idx) => {
                let carryGL = 0; // Reset to 0 for each vehicle!
                let totalRevYr = 0;
                let totalCostWithKafilYr = 0;
                let totalKafilCommYr = 0;
                let totalQcCostYr = 0;
                let totalCostNoKafilYr = 0;
                let rowData = [idx + 1, eq.plate_no, formatPurchaseDate(eq.purchase_date), v(eq.purchase_cost)];
                const cleanPlate = (eq.plate_no || '').trim().toUpperCase();

                monthsToRender.forEach((m) => {
                    const l =
                        logsRes.rows.find((x) => x.equipment_id === eq.id && x.year === yr && x.month === m) || {};
                    const maint = Number(l.maintenance_cost || 0),
                        basic = Number(l.basic_salary || 0),
                        ot = Number(l.overtime || 0),
                        allowance = Number(l.allowance || 0),
                        pen = Number(l.penalty || 0),
                        rent = Number(l.santook_rent || 0),
                        rev = Number(l.op_revenue || 0);

                    // Identify Company & Site for vehicle & month
                    const mStart = new Date(yr, m - 1, 1);
                    const mEnd = new Date(yr, m, 0);
                    let matchedCompanies = [];
                    let matchedSites = [];
                    siteLogs.forEach((sLog) => {
                        if ((sLog.plate_no || '').trim().toUpperCase() === cleanPlate) {
                            const sStart = sLog.work_start_date ? new Date(sLog.work_start_date) : null;
                            const sEnd = sLog.work_end_date ? new Date(sLog.work_end_date) : null;
                            if ((!sStart || sStart <= mEnd) && (!sEnd || sEnd >= mStart)) {
                                const cName = normalizeCompanyNameForExcel(sLog.site_name);
                                const sClean = cleanSiteNameForExcel(sLog.site_name);
                                if (cName && !matchedCompanies.includes(cName)) matchedCompanies.push(cName);
                                if (sClean && !matchedSites.includes(sClean)) matchedSites.push(sClean);
                            }
                        }
                    });
                    const compDisplay = matchedCompanies.length > 0 ? matchedCompanies.join(' & ') : 'Not Work';
                    const siteDisplay = matchedSites.length > 0 ? matchedSites.join(' & ') : '';

                    let kafilPctVal = 0;
                    if (l.kafil_pct !== null && l.kafil_pct !== undefined) {
                        kafilPctVal = Number(l.kafil_pct);
                    } else if (Number(l.kafil_comm || 0) > 0) {
                        kafilPctVal = 0;
                    } else {
                        const isSingleNonWe1 =
                            compDisplay !== 'Not Work' && compDisplay !== 'We1' && !compDisplay.includes('&');
                        kafilPctVal = isSingleNonWe1 ? 3 : 0;
                    }

                    const kaf =
                        kafilPctVal > 0 && rev > 0
                            ? Number(((rev * kafilPctVal) / 100).toFixed(1))
                            : Number(l.kafil_comm || 0);
                    totalKafilCommYr += kaf;
                    const own = Number(l.owner_comm || 0);
                    const inv = Number(l.investor_comm || 0);

                    const ins = Number(l.insurance || 0),
                        deb = Number(l.debit || 0),
                        pwas = Number(l.pwas || 0),
                        oth = Number(l.other_expense || 0);
                    totalQcCostYr += Number(l.qc_cost || 0);
                    const netSal = basic + ot + allowance - pen;
                    const opc = netSal + rent + kaf + own + inv + ins + deb + pwas + oth;
                    const tc = maint + opc;
                    totalRevYr += rev;
                    totalCostWithKafilYr += tc;
                    totalCostNoKafilYr += tc - kaf;
                    let gl = tc > 0 || rev > 0 ? rev - tc : 0;
                    let net = gl !== 0 || carryGL !== 0 ? gl + carryGL : 0;

                    let prvMonthDisplay = carryGL;
                    carryGL = net;

                    rowData.push(
                        v(maint),
                        v(basic),
                        v(ot),
                        v(pen),
                        v(netSal),
                        v(rent),
                        compDisplay,
                        siteDisplay,
                        v(kaf),
                        v(own),
                        v(inv),
                        v(ins),
                        v(deb),
                        v(pwas),
                        v(oth),
                        v(tc),
                        v(rev),
                        v(gl),
                        v(prvMonthDisplay),
                        v(net),
                    );
                });

                let rowObj = ws.addRow(rowData);
                if (notesByEqId[eq.id] && notesByEqId[eq.id].length > 0) {
                    rowObj.getCell(2).note = notesByEqId[eq.id].join('\n\n----------------\n\n');
                }
                rowObj.height = 33;
                rowObj.alignment = centerAlign;
                if (rowData[2] instanceof Date) {
                    rowObj.getCell(3).numFmt = 'dd-mmm-yy';
                }

                for (let c = 1; c <= 4 + monthsToRender.length * 20; c++) {
                    let cell = rowObj.getCell(c);
                    cell.border = borderStyle;
                    if (c > 4) {
                        let colIdx = (c - 5) % 20;
                        if (colIdx >= 1 && colIdx <= 14) {
                            cell.fill = {
                                type: 'pattern',
                                pattern: 'solid',
                                fgColor: { argb: colors.opc },
                            };
                            if (colIdx === 6) {
                                cell.font = {
                                    bold: true,
                                    color: {
                                        argb: cell.value === 'Not Work' ? 'FF94A3B8' : 'FF0F172A',
                                    },
                                };
                            } else if (colIdx === 7) {
                                cell.font = { bold: true, color: { argb: 'FF1E293B' } };
                            }
                        } else if (colIdx === 15) {
                            cell.fill = {
                                type: 'pattern',
                                pattern: 'solid',
                                fgColor: { argb: colors.total },
                            };
                            cell.font = { bold: true };
                        } else if (colIdx === 16) {
                            cell.fill = {
                                type: 'pattern',
                                pattern: 'solid',
                                fgColor: { argb: colors.rev },
                            };
                            cell.font = { bold: true };
                        } else if (colIdx === 17) {
                            cell.fill = {
                                type: 'pattern',
                                pattern: 'solid',
                                fgColor: { argb: colors.gl },
                            };
                            cell.font = {
                                bold: true,
                                color: {
                                    argb: Number(cell.value) < 0 ? 'FFFF0000' : 'FF008000',
                                },
                            };
                        } else if (colIdx === 19) {
                            cell.fill = {
                                type: 'pattern',
                                pattern: 'solid',
                                fgColor: { argb: colors.net },
                            };
                            cell.font = {
                                bold: true,
                                color: {
                                    argb: Number(cell.value) < 0 ? 'FFFF0000' : 'FF000000',
                                },
                            };
                        }

                        if (colIdx === 3 && cell.value !== '') cell.font = { color: { argb: 'FFFF0000' } };
                    }
                }

                const rNumYr = rowObj.number;
                const revCellYr = rowObj.getCell(sumRevColIdxYr);
                revCellYr.value = { formula: `SUM(${revColLettersYr.map((cl) => `${cl}${rNumYr}`).join(',')})` };
                revCellYr.border = borderStyle;
                revCellYr.alignment = centerAlign;
                revCellYr.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: colors.rev } };
                revCellYr.font = { bold: true };
                revCellYr.numFmt = '0.00';

                const costCellYr = rowObj.getCell(sumCostColIdxYr);
                costCellYr.value = {
                    formula: `SUM(${costColLettersYr.map((cl) => `${cl}${rNumYr}`).join(',')})`,
                };
                costCellYr.border = borderStyle;
                costCellYr.alignment = centerAlign;
                costCellYr.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: colors.total } };
                costCellYr.font = { bold: true };
                costCellYr.numFmt = '0.00';

                const glValYr = Number((totalRevYr - totalCostWithKafilYr).toFixed(2));
                const glCellYr = rowObj.getCell(gainLossColIdxYr);
                glCellYr.value = {
                    formula: `IF(AND(${sumRevLetterYr}${rNumYr}="",${sumCostLetterYr}${rNumYr}=""),"",${sumRevLetterYr}${rNumYr}-${sumCostLetterYr}${rNumYr})`,
                };
                glCellYr.border = borderStyle;
                glCellYr.alignment = centerAlign;
                glCellYr.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: colors.gl } };
                glCellYr.font = { bold: true, color: { argb: glValYr < 0 ? 'FFFF0000' : 'FF008000' } };
                glCellYr.numFmt = '0.00';

                const costNoKafCellYr = rowObj.getCell(costNoKafColIdxYr);
                costNoKafCellYr.value = {
                    formula: `SUM(${costColLettersYr.map((cl) => `${cl}${rNumYr}`).join(',')})-SUM(${kafilColLettersYr.map((cl) => `${cl}${rNumYr}`).join(',')})`,
                };
                costNoKafCellYr.border = borderStyle;
                costNoKafCellYr.alignment = centerAlign;
                costNoKafCellYr.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: colors.total } };
                costNoKafCellYr.font = { bold: true };
                costNoKafCellYr.numFmt = '0.00';

                const qdCellYr = rowObj.getCell(qdDebitColIdxYr);
                qdCellYr.value = v(Number(totalQcCostYr.toFixed(2)));
                qdCellYr.border = borderStyle;
                qdCellYr.alignment = centerAlign;
                qdCellYr.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: colors.opc } };
                qdCellYr.font = { bold: true };
                qdCellYr.numFmt = '0.00';

                const qdRoundedYr = Number(totalQcCostYr.toFixed(2));
                const diffValYr = Number((totalCostNoKafilYr - qdRoundedYr).toFixed(2));
                const diffCellYr = rowObj.getCell(diffColIdxYr);
                diffCellYr.value = qdRoundedYr === 0 || diffValYr === 0 ? '' : diffValYr;
                diffCellYr.border = borderStyle;
                diffCellYr.alignment = centerAlign;
                diffCellYr.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: colors.net } };
                diffCellYr.font = { bold: true };
                diffCellYr.numFmt = '0.00';

                const kafCellYr = rowObj.getCell(kafilCommColIdxYr);
                kafCellYr.value = v(Number(totalKafilCommYr.toFixed(2)));
                kafCellYr.border = borderStyle;
                kafCellYr.alignment = centerAlign;
                kafCellYr.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: colors.opc } };
                kafCellYr.font = { bold: true };
                kafCellYr.numFmt = '0.00';
            });

            ws.autoFilter = {
                from: { row: 4, column: 1 },
                to: { row: 4 + filteredEquipments.length, column: kafilCommColIdxYr },
            };
        });

        // ==========================================
        // 4. CREATE NON-KAFIL YEAR TAB(S) WHEN CHECKED
        // ==========================================
        if (includeNonKafil) {
            const vNk = (num) => (num === 0 || num === '0.00' || num === null || isNaN(num) ? '' : Number(num));
            const formatPurchaseDateNk = (dateStr) => {
                if (!dateStr) return null;
                const date = new Date(dateStr);
                return isNaN(date.getTime()) ? null : date;
            };

            years.forEach((yr) => {
                const wsNk = workbook.addWorksheet(`${yr} - Non Kafil`);
                wsNk.properties.defaultRowHeight = 33;
                wsNk.views = [{ state: 'frozen', xSplit: 4, ySplit: 4, zoomScale: 80 }];

                wsNk.getColumn(1).width = 5;
                wsNk.getColumn(2).width = 15;
                wsNk.getColumn(3).width = 15;
                wsNk.getColumn(4).width = 15;

                setMergedCell(wsNk, 1, 1, 4, 1, 'SN', colors.master);
                setMergedCell(wsNk, 1, 2, 4, 2, 'Plate No', colors.master);
                setMergedCell(wsNk, 1, 3, 4, 3, 'Date of Purchase', colors.master);
                setMergedCell(wsNk, 1, 4, 4, 4, 'Purchase Cost', colors.master);

                let monthsToRender = [];
                if (type === 'batch') {
                    monthsToRender = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
                } else if (type === 'period') {
                    const mStart = yr === startYear ? startMonth : 1;
                    const mEnd = yr === endYear ? endMonth : 12;
                    for (let m = mStart; m <= mEnd; m++) {
                        monthsToRender.push(m);
                    }
                } else {
                    monthsToRender = visibleMonths;
                }

                // 19 columns per month (Kafil column removed)
                monthsToRender.forEach((m, idx) => {
                    let sC = 5 + idx * 19;
                    for (let i = 0; i < 19; i++) wsNk.getColumn(sC + i).width = i === 6 || i === 7 ? 14 : 12;

                    setMergedCell(wsNk, 1, sC, 1, sC + 18, `${fullMonthNames[m - 1]} ${yr}`, colors.month);

                    setMergedCell(wsNk, 2, sC, 4, sC, 'Maint. Cost', colors.sub);
                    setMergedCell(wsNk, 2, sC + 1, 2, sC + 13, 'Operating Expenses', colors.opc);
                    setMergedCell(wsNk, 2, sC + 14, 4, sC + 14, 'Total Cost', colors.total);
                    setMergedCell(wsNk, 2, sC + 15, 4, sC + 15, 'OP Revenue', colors.rev);
                    setMergedCell(wsNk, 2, sC + 16, 4, sC + 16, 'Gain / Loss', colors.gl);
                    setMergedCell(wsNk, 2, sC + 17, 4, sC + 17, 'Prv Month', colors.sub);
                    setMergedCell(wsNk, 2, sC + 18, 4, sC + 18, 'Net OP G/L', colors.net);

                    setMergedCell(wsNk, 3, sC + 1, 3, sC + 4, 'For Driver', colors.opc);
                    setMergedCell(wsNk, 3, sC + 5, 4, sC + 5, 'Santook Rent', colors.opc);
                    setMergedCell(wsNk, 3, sC + 6, 4, sC + 6, 'Company', colors.opc);
                    setMergedCell(wsNk, 3, sC + 7, 4, sC + 7, 'Site Name', colors.opc);
                    setMergedCell(wsNk, 3, sC + 8, 3, sC + 9, 'Commission Paid', colors.opc);
                    setMergedCell(wsNk, 3, sC + 10, 3, sC + 13, 'Other Expense', colors.opc);

                    setMergedCell(wsNk, 4, sC + 1, 4, sC + 1, 'Basic Sal', colors.opc);
                    setMergedCell(wsNk, 4, sC + 2, 4, sC + 2, 'OT', colors.opc);
                    setMergedCell(wsNk, 4, sC + 3, 4, sC + 3, 'Penalty', colors.opc);
                    setMergedCell(wsNk, 4, sC + 4, 4, sC + 4, 'Net Salary', colors.opc);

                    setMergedCell(wsNk, 4, sC + 8, 4, sC + 8, 'Owner', colors.opc);
                    setMergedCell(wsNk, 4, sC + 9, 4, sC + 9, 'Investor', colors.opc);
                    setMergedCell(wsNk, 4, sC + 10, 4, sC + 10, 'Insurance', colors.opc);
                    setMergedCell(wsNk, 4, sC + 11, 4, sC + 11, 'Debit', colors.opc);
                    setMergedCell(wsNk, 4, sC + 12, 4, sC + 12, 'PWAS', colors.opc);
                    setMergedCell(wsNk, 4, sC + 13, 4, sC + 13, 'Other', colors.opc);
                });

                const colLetter = (n) => {
                    let s = '';
                    while (n > 0) {
                        const rem = (n - 1) % 26;
                        s = String.fromCharCode(65 + rem) + s;
                        n = Math.floor((n - 1) / 26);
                    }
                    return s;
                };

                const lastMonthCol = 4 + monthsToRender.length * 19;
                const gapCol = lastMonthCol + 1; // 1 blank gap column (e.g. HY)
                const sumRevColIdx = gapCol + 1; // Sheet Revenue
                const sumCostColIdx = gapCol + 2; // Sheet Cost
                const qdDebitColIdx = gapCol + 3; // Quick Dice Debit
                const diffColIdx = gapCol + 4; // Difference
                const gapCol2 = gapCol + 5; // 1 blank gap column before Kafil Commission
                const kafilCommColIdx = gapCol + 6; // Kafil Commission

                wsNk.getColumn(gapCol).width = 4;
                wsNk.getColumn(sumRevColIdx).width = 15;
                wsNk.getColumn(sumCostColIdx).width = 15;
                wsNk.getColumn(qdDebitColIdx).width = 16;
                wsNk.getColumn(diffColIdx).width = 15;
                wsNk.getColumn(gapCol2).width = 4;
                wsNk.getColumn(kafilCommColIdx).width = 16;

                setMergedCell(wsNk, 1, sumRevColIdx, 4, sumRevColIdx, 'Sheet Revenue', colors.rev);
                setMergedCell(wsNk, 1, sumCostColIdx, 4, sumCostColIdx, 'Sheet Cost', colors.total);
                setMergedCell(wsNk, 1, qdDebitColIdx, 4, qdDebitColIdx, 'Quick Dice Debit', colors.opc);
                setMergedCell(wsNk, 1, diffColIdx, 4, diffColIdx, 'Difference', colors.net);
                setMergedCell(wsNk, 1, kafilCommColIdx, 4, kafilCommColIdx, 'Kafil Commission', colors.opc);

                for (let r = 1; r <= 4; r++) {
                    for (let c = 1; c <= lastMonthCol; c++) {
                        wsNk.getCell(r, c).border = borderStyle;
                    }
                    for (let c = sumRevColIdx; c <= diffColIdx; c++) {
                        wsNk.getCell(r, c).border = borderStyle;
                    }
                    wsNk.getCell(r, kafilCommColIdx).border = borderStyle;
                }

                const costColLetters = monthsToRender.map((_, i) => colLetter(5 + i * 19 + 14));
                const revColLetters = monthsToRender.map((_, i) => colLetter(5 + i * 19 + 15));
                const sumRevLetter = colLetter(sumRevColIdx);
                const sumCostLetter = colLetter(sumCostColIdx);
                const qdDebitLetter = colLetter(qdDebitColIdx);

                filteredEquipments.forEach((eq, idx) => {
                    let carryGL = 0;
                    let totalKafilComm = 0;
                    let totalQcCost = 0;
                    let totalCostNk = 0;
                    let rowData = [idx + 1, eq.plate_no, formatPurchaseDateNk(eq.purchase_date), vNk(eq.purchase_cost)];
                    const cleanPlate = (eq.plate_no || '').trim().toUpperCase();

                    monthsToRender.forEach((m) => {
                        const l =
                            logsRes.rows.find((x) => x.equipment_id === eq.id && x.year === yr && x.month === m) || {};
                        const maint = Number(l.maintenance_cost || 0),
                            basic = Number(l.basic_salary || 0),
                            ot = Number(l.overtime || 0),
                            allowance = Number(l.allowance || 0),
                            pen = Number(l.penalty || 0),
                            rent = Number(l.santook_rent || 0),
                            rev = Number(l.op_revenue || 0);

                        const mStart = new Date(yr, m - 1, 1);
                        const mEnd = new Date(yr, m, 0);
                        let matchedCompanies = [];
                        let matchedSites = [];
                        siteLogs.forEach((sLog) => {
                            if ((sLog.plate_no || '').trim().toUpperCase() === cleanPlate) {
                                const sStart = sLog.work_start_date ? new Date(sLog.work_start_date) : null;
                                const sEnd = sLog.work_end_date ? new Date(sLog.work_end_date) : null;
                                if ((!sStart || sStart <= mEnd) && (!sEnd || sEnd >= mStart)) {
                                    const cName = normalizeCompanyNameForExcel(sLog.site_name);
                                    const sClean = cleanSiteNameForExcel(sLog.site_name);
                                    if (cName && !matchedCompanies.includes(cName)) matchedCompanies.push(cName);
                                    if (sClean && !matchedSites.includes(sClean)) matchedSites.push(sClean);
                                }
                            }
                        });
                        const compDisplay = matchedCompanies.length > 0 ? matchedCompanies.join(' & ') : 'Not Work';
                        const siteDisplay = matchedSites.length > 0 ? matchedSites.join(' & ') : '';

                        let kafilPctVal = 0;
                        if (l.kafil_pct !== null && l.kafil_pct !== undefined) {
                            kafilPctVal = Number(l.kafil_pct);
                        } else if (Number(l.kafil_comm || 0) > 0) {
                            kafilPctVal = 0;
                        } else {
                            const isSingleNonWe1 =
                                compDisplay !== 'Not Work' && compDisplay !== 'We1' && !compDisplay.includes('&');
                            kafilPctVal = isSingleNonWe1 ? 3 : 0;
                        }
                        const kaf =
                            kafilPctVal > 0 && rev > 0
                                ? Number(((rev * kafilPctVal) / 100).toFixed(2))
                                : Number(l.kafil_comm || 0);
                        totalKafilComm += kaf;

                        const own = Number(l.owner_comm || 0);
                        const inv = Number(l.investor_comm || 0);
                        const ins = Number(l.insurance || 0),
                            deb = Number(l.debit || 0),
                            pwas = Number(l.pwas || 0),
                            oth = Number(l.other_expense || 0);
                        totalQcCost += Number(l.qc_cost || 0);

                        const netSal = basic + ot + allowance - pen;
                        // Kafil commission excluded from Operating Expenses & Total Cost
                        const opc = netSal + rent + own + inv + ins + deb + pwas + oth;
                        const tc = Number((maint + opc).toFixed(2));
                        totalCostNk += tc;
                        let gl = tc > 0 || rev > 0 ? Number((rev - tc).toFixed(2)) : 0;
                        let net = gl !== 0 || carryGL !== 0 ? Number((gl + carryGL).toFixed(2)) : 0;

                        let prvMonthDisplay = carryGL;
                        carryGL = net;

                        rowData.push(
                            vNk(maint),
                            vNk(basic),
                            vNk(ot),
                            vNk(pen),
                            vNk(netSal),
                            vNk(rent),
                            compDisplay,
                            siteDisplay,
                            vNk(own),
                            vNk(inv),
                            vNk(ins),
                            vNk(deb),
                            vNk(pwas),
                            vNk(oth),
                            vNk(tc),
                            vNk(rev),
                            vNk(gl),
                            vNk(prvMonthDisplay),
                            vNk(net),
                        );
                    });

                    let rowObj = wsNk.addRow(rowData);
                    if (notesByEqId[eq.id] && notesByEqId[eq.id].length > 0) {
                        rowObj.getCell(2).note = notesByEqId[eq.id].join('\n\n----------------\n\n');
                    }
                    rowObj.height = 33;
                    rowObj.alignment = centerAlign;
                    if (rowData[2] instanceof Date) {
                        rowObj.getCell(3).numFmt = 'dd-mmm-yy';
                    }

                    for (let c = 1; c <= 4 + monthsToRender.length * 19; c++) {
                        let cell = rowObj.getCell(c);
                        cell.border = borderStyle;
                        if (c > 4) {
                            let colIdx = (c - 5) % 19;
                            if (colIdx >= 1 && colIdx <= 13) {
                                cell.fill = {
                                    type: 'pattern',
                                    pattern: 'solid',
                                    fgColor: { argb: colors.opc },
                                };
                                if (colIdx === 6) {
                                    cell.font = {
                                        bold: true,
                                        color: {
                                            argb: cell.value === 'Not Work' ? 'FF94A3B8' : 'FF0F172A',
                                        },
                                    };
                                } else if (colIdx === 7) {
                                    cell.font = { bold: true, color: { argb: 'FF1E293B' } };
                                }
                            } else if (colIdx === 14) {
                                cell.fill = {
                                    type: 'pattern',
                                    pattern: 'solid',
                                    fgColor: { argb: colors.total },
                                };
                                cell.font = { bold: true };
                            } else if (colIdx === 15) {
                                cell.fill = {
                                    type: 'pattern',
                                    pattern: 'solid',
                                    fgColor: { argb: colors.rev },
                                };
                                cell.font = { bold: true };
                            } else if (colIdx === 16) {
                                cell.fill = {
                                    type: 'pattern',
                                    pattern: 'solid',
                                    fgColor: { argb: colors.gl },
                                };
                                cell.font = {
                                    bold: true,
                                    color: {
                                        argb: Number(cell.value) < 0 ? 'FFFF0000' : 'FF008000',
                                    },
                                };
                            } else if (colIdx === 18) {
                                cell.fill = {
                                    type: 'pattern',
                                    pattern: 'solid',
                                    fgColor: { argb: colors.net },
                                };
                                cell.font = {
                                    bold: true,
                                    color: {
                                        argb: Number(cell.value) < 0 ? 'FFFF0000' : 'FF000000',
                                    },
                                };
                            }

                            if (colIdx === 3 && cell.value !== '') cell.font = { color: { argb: 'FFFF0000' } };
                        }
                    }

                    const rNum = rowObj.number;
                    const revCell = rowObj.getCell(sumRevColIdx);
                    revCell.value = { formula: `SUM(${revColLetters.map((cl) => `${cl}${rNum}`).join(',')})` };
                    revCell.border = borderStyle;
                    revCell.alignment = centerAlign;
                    revCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: colors.rev } };
                    revCell.font = { bold: true };
                    revCell.numFmt = '0.00';

                    const costCell = rowObj.getCell(sumCostColIdx);
                    costCell.value = { formula: `SUM(${costColLetters.map((cl) => `${cl}${rNum}`).join(',')})` };
                    costCell.border = borderStyle;
                    costCell.alignment = centerAlign;
                    costCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: colors.total } };
                    costCell.font = { bold: true };
                    costCell.numFmt = '0.00';

                    const qdCell = rowObj.getCell(qdDebitColIdx);
                    qdCell.value = vNk(Number(totalQcCost.toFixed(2)));
                    qdCell.border = borderStyle;
                    qdCell.alignment = centerAlign;
                    qdCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: colors.opc } };
                    qdCell.font = { bold: true };
                    qdCell.numFmt = '0.00';

                    const qdRoundedNk = Number(totalQcCost.toFixed(2));
                    const diffValNk = Number((totalCostNk - qdRoundedNk).toFixed(2));
                    const diffCell = rowObj.getCell(diffColIdx);
                    diffCell.value = qdRoundedNk === 0 || diffValNk === 0 ? '' : diffValNk;
                    diffCell.border = borderStyle;
                    diffCell.alignment = centerAlign;
                    diffCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: colors.net } };
                    diffCell.font = { bold: true };
                    diffCell.numFmt = '0.00';

                    const kafCell = rowObj.getCell(kafilCommColIdx);
                    kafCell.value = vNk(Number(totalKafilComm.toFixed(2)));
                    kafCell.border = borderStyle;
                    kafCell.alignment = centerAlign;
                    kafCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: colors.opc } };
                    kafCell.font = { bold: true };
                    kafCell.numFmt = '0.00';
                });

                wsNk.autoFilter = {
                    from: { row: 4, column: 1 },
                    to: { row: 4 + filteredEquipments.length, column: kafilCommColIdx },
                };
            });
        }

        const fileName =
            type === 'batch'
                ? 'Batch_Equipment_Tracker.xlsx'
                : type === 'period'
                  ? `Equipment_Tracker_${startYear}_${String(startMonth).padStart(2, '0')}_to_${endYear}_${String(endMonth).padStart(2, '0')}.xlsx`
                  : `Equipment_Tracker_${targetYear}.xlsx`;
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', `attachment; filename=${fileName}`);

        await workbook.xlsx.write(res);
        return res.end();
    } catch (err) {
        console.error('Export Error:', err);
        res.status(500).json({ message: 'Failed to generate Excel.' });
    }
});

module.exports = router;
