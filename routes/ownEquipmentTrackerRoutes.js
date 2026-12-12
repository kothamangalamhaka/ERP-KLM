const express = require('express');
const router = express.Router();
const pool = require('../config/db');
const excelJS = require('exceljs');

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

        const [equipmentsRes, logsRes, ownerLogsRes, invoiceRes] = await Promise.all([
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
        ]);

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
        });
    } catch (err) {
        console.error('Own EQ Data Error:', err);
        res.status(500).json({ message: 'Error' });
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

// Summary Data logic covering all years
router.get('/summary-data', async (req, res) => {
    try {
        const [eqRes, assetsDivRes, logsRes] = await Promise.all([
            pool.query(`SELECT id, purchase_cost, remaining_purchase_cost FROM equipments`),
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
            pool.query(`SELECT * FROM equipment_monthly_logs ORDER BY year ASC, month ASC`),
        ]);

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

                let grossSal = d.basic + d.ot + d.allowance;
                let netSal = grossSal - d.penalty;
                let opCost =
                    netSal +
                    d.santook +
                    d.kafil +
                    d.owner +
                    d.inv +
                    (d.insurance || 0) +
                    d.debit +
                    (d.pwas || 0) +
                    d.other_exp;
                let currentOpProfitLoss = d.revenue - (d.maint + opCost);

                const totalAssetCost = totalPurchaseCost + totalRemainingCost;
                let expenseSide = totalAssetCost + d.maint + opCost;
                let incomeSide = d.revenue + totalRemainingCost;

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
                    maint: d.maint,
                    opCost: opCost,
                    basic: d.basic,
                    ot: d.ot,
                    allowance: d.allowance,
                    grossSal: grossSal,
                    driverNet: netSal,
                    driverPenalty: d.penalty,
                    santook: d.santook,
                    kafil: d.kafil,
                    owner: d.owner,
                    inv: d.inv,
                    insurance: d.insurance || 0,
                    debit: d.debit,
                    pwas: d.pwas || 0,
                    other_exp: d.other_exp,
                    revenue: d.revenue,
                    prevBalance: prevOpBalance,
                    isNetLoss: isNetLoss,
                    netDiff: netDiff,
                    opDiff: Math.abs(currentOpProfitLoss),
                    isOpLoss: currentOpProfitLoss < 0,
                    totalBal: Math.max(expenseSide, incomeSide),
                });
                prevOpBalance = currentOpProfitLoss;
            });

        res.json(summaryList);
    } catch (err) {
        res.status(500).json({ message: 'Failed' });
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
        sumSheet.views = [{ zoomScale: 85 }];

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
                    totCellF.value = v(incomeSide);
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

            for (let r = 1; r <= 4; r++) {
                for (let c = 1; c <= 4 + monthsToRender.length * 20; c++) {
                    ws.getCell(r, c).border = borderStyle;
                }
            }

            const v = (num) => (num === 0 || num === '0.00' || num === null || isNaN(num) ? '' : Number(num));
            const formatPurchaseDate = (dateStr) => {
                if (!dateStr) return null;
                const date = new Date(dateStr);
                return isNaN(date.getTime()) ? null : date;
            };

            // 🟢 FIXED: carryGL IS NOW INSIDE THE EQUIPMENT LOOP - PREVENTS ACCUMULATION ACROSS VEHICLES
            filteredEquipments.forEach((eq, idx) => {
                let carryGL = 0; // Reset to 0 for each vehicle!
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
                    const own = Number(l.owner_comm || 0);
                    const inv = Number(l.investor_comm || 0);

                    const ins = Number(l.insurance || 0),
                        deb = Number(l.debit || 0),
                        pwas = Number(l.pwas || 0),
                        oth = Number(l.other_expense || 0);
                    const netSal = basic + ot + allowance - pen;
                    const opc = netSal + rent + kaf + own + inv + ins + deb + pwas + oth;
                    const tc = maint + opc;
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
            });
        });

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
