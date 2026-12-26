const express = require('express');
const pool = require('../config/db');
const { getPlateForMonth } = require('../utils/plateHistory');
const router = express.Router();

const verifyAccessCode = (req, res, next) => {
    const clientCode = req.headers['x-vat-code'];
    const serverCode = process.env.VAT_TRACKER_CODE;

    if (!serverCode) {
        return res.status(500).json({
            success: false,
            message: 'Server configuration error: VAT_TRACKER_CODE not set',
        });
    }

    if (clientCode === serverCode) {
        next();
    } else {
        res.status(401).json({ success: false, message: 'Invalid Access Code' });
    }
};

// 🟢 അനുവദനീയമായ സൈറ്റുകളുടെ മാസ്റ്റർ ലിസ്റ്റ് (Afif, Bisha, Humaij, Khushaibi, Taif)
const KNOWN_SITES = ['afif', 'bisha', 'humaij', 'khushaibi', 'taif'];

function getSiteFirstName(siteName) {
    if (!siteName) return '';
    const clean = siteName.trim().toLowerCase();

    // 🟢 ലിസ്റ്റിലുള്ള സൈറ്റ് പേര് എവിടെയുണ്ടെങ്കിലും (Z-Prefix, Case വ്യത്യാസങ്ങൾ ഉൾപ്പെടെ) കൃത്യമായി കണ്ടെത്തുന്നു
    for (const site of KNOWN_SITES) {
        if (clean.includes(site)) {
            return site;
        }
    }

    let noZ = clean.replace(/^z[\s\-_]+/i, '').trim();
    let firstWord = noZ.split(/\s+/)[0] || '';
    return firstWord.replace(/[^a-zA-Z0-9]/g, '');
}

function isZSite(siteName) {
    if (!siteName) return true;
    const clean = siteName.trim().toLowerCase();

    // നമ്മുടെ ലിസ്റ്റിലുള്ള പ്രധാന സൈറ്റുകൾ (Bisha, Khushaibi, etc.) ഉണ്ടെങ്കിൽ Z ആണെങ്കിലും തള്ളിക്കളയില്ല
    for (const site of KNOWN_SITES) {
        if (clean.includes(site)) return false;
    }

    return /^z(\s*[-_]?\s*(site|dummy|closed|na|none|$))/i.test(clean);
}

// 🟢 ഇവിടെയാണ് ഈ ഫംഗ്ഷൻ പേസ്റ്റ് ചെയ്യേണ്ടത് 👇
function getCompanyFromSite(siteName, fallback = 'Haka') {
    if (!siteName) return fallback;
    let s = siteName.toUpperCase().replace(/[\s\-_]/g, '');
    if (s.includes('ALJODA')) return 'Aljoda';
    if (s.includes('MASARWHEELS') || s.includes('MASAR')) return 'Masar Wheels';
    if (s.includes('WE1TRACK') || s.includes('WE1') || s.includes('WETRACK')) return 'We1 Track';
    if (s.includes('HAKA')) return 'Haka';
    return fallback;
}

router.get('/data', verifyAccessCode, async (req, res) => {
    try {
        const { year } = req.query;
        if (!year) throw new Error('Year is required');
        const currentYear = parseInt(year);

        const shortYear = currentYear.toString().slice(-2);
        const monthNames = [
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

        // Phase 1: Run all independent queries in parallel
        const [vehicleResult, plateLogRes, billingResult, erpResult] = await Promise.all([
            pool.query(`
            SELECT plate_no, owner_name, vat, COALESCE(ledger_folio, '') as ledger_folio 
            FROM timesheet_vehicles 
        `),
            pool
                .query(
                    `
            SELECT old_plate_no, new_plate_no,
                   TO_CHAR(change_date, 'YYYY-MM-DD') AS change_date
            FROM vehicle_plate_log
            ORDER BY change_date ASC, id ASC
          `,
                )
                .catch((err) => {
                    console.warn('vehicle_plate_log query warning:', err.message);
                    return { rows: [] };
                }),
            pool.query(
                `
            SELECT supplier, site_name, COALESCE(ledger_folio, '') as ledger_folio, month_index, quick_dice 
            FROM vat_billing_records 
            WHERE year = $1 AND company = 'NON_VAT'
        `,
                [currentYear],
            ),
            pool.query(
                `
            SELECT 
                COALESCE(NULLIF(TRIM(plate_no), ''), '') as plate_no,
                LOWER(REGEXP_REPLACE(TRIM(COALESCE(owner, '')), '[^a-zA-Z0-9]', '', 'g')) as clean_owner,
                LOWER(TRIM(COALESCE(owner, ''))) as norm_owner,
                LOWER(TRIM(COALESCE(site_name, ''))) as clean_site_name,
                LOWER(TRIM(COALESCE(billing_month, ''))) as raw_billing_month,
                ROUND(COALESCE(
                    NULLIF(after_adjustment::numeric, 0), 
                    NULLIF(rent::numeric, 0), 
                    NULLIF(total::numeric, 0), 
                    0
                ), 2) as row_total
            FROM billing_records
            WHERE billing_month ILIKE $1 OR billing_month ILIKE $2
            ORDER BY id DESC
        `,
                [`%${currentYear}%`, `%${shortYear}%`],
            ),
        ]);

        if (vehicleResult.rows.length === 0) return res.json({ success: true, data: [] });

        const vehicles = vehicleResult.rows;
        const plateLogs = plateLogRes.rows || [];
        const billingData = billingResult.rows || [];
        const erpData = erpResult.rows || [];

        let plates = vehicles.map((v) => v.plate_no);
        plateLogs.forEach((pl) => {
            if (pl.old_plate_no && !plates.includes(pl.old_plate_no)) {
                plates.push(pl.old_plate_no);
            }
        });

        // Phase 2: Run plate-dependent queries in parallel
        const [ownerLogRes, siteLogResult] = await Promise.all([
            pool
                .query(
                    `
            SELECT plate_no, owner_name, vat, COALESCE(ledger_folio, '') as ledger_folio, work_start_date, work_end_date 
            FROM vehicle_owner_log 
            WHERE plate_no = ANY($1) 
            ORDER BY COALESCE(work_start_date, '2000-01-01') ASC
        `,
                    [plates],
                )
                .catch((e) => {
                    console.warn('vehicle_owner_log query warning:', e.message);
                    return { rows: [] };
                }),
            pool.query(
                `
            SELECT plate_no, site_name, work_start_date, work_end_date, status 
            FROM vehicle_site_log 
            WHERE plate_no = ANY($1) AND site_name IS NOT NULL AND TRIM(site_name) != ''
        `,
                [plates],
            ),
        ]);
        const ownerLogs = ownerLogRes.rows || [];

        const getMonthOwnerInfo = (plateNo, mIdx, fallbackOwner, fallbackVat, fallbackLf = '') => {
            const mStart = new Date(currentYear, mIdx, 1, 0, 0, 0, 0);
            const mEnd = new Date(currentYear, mIdx + 1, 0, 23, 59, 59, 999);

            const matchedLogs = ownerLogs.filter((l) => {
                if ((l.plate_no || '').trim().toUpperCase() !== plateNo.trim().toUpperCase()) return false;
                const sDate = l.work_start_date ? new Date(l.work_start_date) : new Date(2000, 0, 1);
                const eDate = l.work_end_date ? new Date(l.work_end_date) : new Date(2099, 11, 31);
                return sDate <= mEnd && eDate >= mStart;
            });

            if (matchedLogs.length > 0) {
                const active = matchedLogs[matchedLogs.length - 1];
                return {
                    owner: active.owner_name && active.owner_name.trim() ? active.owner_name.trim() : fallbackOwner,
                    vat: String(active.vat || '')
                        .trim()
                        .toLowerCase(),
                    ledger_folio: (active.ledger_folio || '').trim() || fallbackLf,
                };
            }

            return {
                owner: fallbackOwner,
                vat: String(fallbackVat || '')
                    .trim()
                    .toLowerCase(),
                ledger_folio: fallbackLf,
            };
        };

        const suppliersMap = {};

        siteLogResult.rows.forEach((log) => {
            if (isZSite(log.site_name)) return;

            const logPlateUpper = (log.plate_no || '').trim().toUpperCase();

            // Master vehicle-o athallekil plate_log vazhi link cheytha current plate-o kandethunnu
            let vehicle = vehicles.find((v) => (v.plate_no || '').trim().toUpperCase() === logPlateUpper);

            if (!vehicle && plateLogs.length > 0) {
                const foundLog = plateLogs.find((pl) => (pl.old_plate_no || '').trim().toUpperCase() === logPlateUpper);
                if (foundLog) {
                    vehicle = vehicles.find(
                        (v) =>
                            (v.plate_no || '').trim().toUpperCase() ===
                            (foundLog.new_plate_no || '').trim().toUpperCase(),
                    );
                }
            }

            if (!vehicle) return;

            const defaultOwner = (vehicle.owner_name || '').trim();
            const defaultVat = vehicle.vat;

            let sd = log.work_start_date ? new Date(log.work_start_date) : new Date(2000, 0, 1);
            let ed = log.work_end_date
                ? new Date(log.work_end_date)
                : log.status === 'Running'
                  ? new Date(2099, 11, 31)
                  : new Date(sd);

            for (let m = 0; m < 12; m++) {
                let mStart = new Date(currentYear, m, 1, 0, 0, 0, 0);
                let mEnd = new Date(currentYear, m + 1, 0, 23, 59, 59, 999);

                if (sd <= mEnd && ed >= mStart) {
                    const defaultLf = (vehicle.ledger_folio || '').trim();
                    const ownerInfo = getMonthOwnerInfo(log.plate_no, m, defaultOwner, defaultVat, defaultLf);

                    // 🟢 VAT 'Yes', 'True', '15' ഒഴികെയുള്ള എല്ലാ VAT 'No', Blank, NULL റെക്കോർഡുകളും എടുക്കുന്നു
                    const isVat = ['yes', 'true', '15'].includes(ownerInfo.vat);
                    if (isVat) continue;

                    const supName = ownerInfo.owner;
                    if (!supName || supName === 'Unknown' || supName === 'COMPANY VEHICLE') continue;

                    const siteFirst = getSiteFirstName(log.site_name);
                    if (!siteFirst) continue;

                    const lfVal = (ownerInfo.ledger_folio || '').trim();
                    const siteGroupKey = `${siteFirst}__${lfVal}`;

                    if (!suppliersMap[supName]) {
                        suppliersMap[supName] = {
                            supplier: supName,
                            sites: {},
                        };
                    }

                    if (!suppliersMap[supName].sites[siteGroupKey]) {
                        suppliersMap[supName].sites[siteGroupKey] = {
                            site_first_name: siteFirst,
                            ledger_folio: lfVal,
                            site_group_key: siteGroupKey,
                            active_months: Array(12).fill(false),
                            is_running: false,
                            last_active_ts: 0,
                            billing: {},
                            plateCompanies: {},
                            plates: [],
                        };
                        for (let i = 0; i < 12; i++) {
                            suppliersMap[supName].sites[siteGroupKey].billing[i] = {
                                vendor_ts: 0,
                                quick_dice: '',
                            };
                        }
                    }

                    const siteTarget = suppliersMap[supName].sites[siteGroupKey];
                    siteTarget.active_months[m] = true;
                    const isLogStillRunning = log.status === 'Running' && !log.work_end_date;
                    if (isLogStillRunning) {
                        siteTarget.is_running = true;
                    } else {
                        const endTs = ed.getTime();
                        if (endTs > (siteTarget.last_active_ts || 0)) {
                            siteTarget.last_active_ts = endTs;
                        }
                    }
                    const pKeyLog = (log.plate_no || '').trim().toUpperCase();
                    if (pKeyLog && !suppliersMap[supName].sites[siteGroupKey].plates.includes(pKeyLog)) {
                        suppliersMap[supName].sites[siteGroupKey].plates.push(pKeyLog);
                    }
                    // 🟢 വണ്ടിയുടെ കമ്പനി രേഖപ്പെടുത്തുന്നു (Fixed siteGroupKey)
                    if (pKeyLog && suppliersMap[supName].sites[siteGroupKey]) {
                        if (!suppliersMap[supName].sites[siteGroupKey].plateCompanies) {
                            suppliersMap[supName].sites[siteGroupKey].plateCompanies = {};
                        }
                        suppliersMap[supName].sites[siteGroupKey].plateCompanies[pKeyLog] = getCompanyFromSite(
                            log.site_name,
                        );
                    }
                }
            }
        });

        Object.values(suppliersMap).forEach((sup) => {
            const normSup = sup.supplier.toLowerCase().trim();

            Object.values(sup.sites).forEach((siteObj) => {
                const sFirst = siteObj.site_first_name.toLowerCase();

                for (let m = 0; m < 12; m++) {
                    const shortM = monthNames[m].substring(0, 3).toLowerCase();
                    const fullM = monthNames[m].toLowerCase();

                    let monthTsTotal = 0;
                    const cleanSup = normSup.replace(/[^a-zA-Z0-9]/g, '');
                    const processedPlates = new Set();

                    // 🟢 ഒരേ ഓണറുടെ ഒന്നിലധികം വണ്ടികൾ വെവ്വേറെ സേവ് ചെയ്താലും ആ മാസത്തെ മൊത്തം തുക കൃത്യമായി കൂട്ടിയെടുക്കുന്നു
                    erpData.forEach((e) => {
                        const bMonth = (e.raw_billing_month || '').trim().toLowerCase();
                        const isMonthMatch = bMonth.includes(shortM) || bMonth.includes(fullM);
                        const eSiteFirst = getSiteFirstName(e.clean_site_name);
                        const isSiteMatch = eSiteFirst === sFirst || e.clean_site_name.includes(sFirst);

                        if (isMonthMatch && isSiteMatch && !isZSite(e.clean_site_name)) {
                            const isOwnerMatch = e.norm_owner === normSup || e.clean_owner === cleanSup;

                            if (isOwnerMatch) {
                                const rawPKey = (e.plate_no || '').trim().toUpperCase();

                                // '2380 XSB ➔ 1999 NTA' pole varunna arrow plate names clean cheythu base plates edukkunnu
                                const candidatePlates = rawPKey.includes('➔')
                                    ? rawPKey.split('➔').map((p) => p.trim())
                                    : rawPKey.includes('->')
                                      ? rawPKey.split('->').map((p) => p.trim())
                                      : [rawPKey];

                                let isVatVeh = false;
                                let vehicleMonthLf = '';
                                let resolvedPlateKey = rawPKey;

                                for (const pKey of candidatePlates) {
                                    if (!pKey) continue;

                                    let rowVeh = vehicles.find((v) => (v.plate_no || '').trim().toUpperCase() === pKey);
                                    let activePlateKey = pKey;

                                    if (!rowVeh && plateLogs.length > 0) {
                                        const matchedPlateLog = plateLogs.find(
                                            (pl) =>
                                                (pl.old_plate_no || '').trim().toUpperCase() === pKey ||
                                                (pl.new_plate_no || '').trim().toUpperCase() === pKey,
                                        );
                                        if (matchedPlateLog) {
                                            rowVeh = vehicles.find(
                                                (v) =>
                                                    (v.plate_no || '').trim().toUpperCase() ===
                                                        (matchedPlateLog.new_plate_no || '').trim().toUpperCase() ||
                                                    (v.plate_no || '').trim().toUpperCase() ===
                                                        (matchedPlateLog.old_plate_no || '').trim().toUpperCase(),
                                            );
                                            activePlateKey = matchedPlateLog.new_plate_no || pKey;
                                        }
                                    }

                                    const ownerInfo = getMonthOwnerInfo(
                                        activePlateKey,
                                        m,
                                        rowVeh ? rowVeh.owner_name : '',
                                        rowVeh ? rowVeh.vat : '',
                                        rowVeh ? rowVeh.ledger_folio : '',
                                    );
                                    isVatVeh = ['yes', 'true', '15'].includes(ownerInfo.vat);
                                    vehicleMonthLf = (ownerInfo.ledger_folio || '').trim().toLowerCase();
                                    resolvedPlateKey = activePlateKey;

                                    if (rowVeh) break;
                                }

                                const currentCardLf = (siteObj.ledger_folio || '').trim().toLowerCase();

                                if (!isVatVeh && vehicleMonthLf === currentCardLf) {
                                    // ഒരേ സൈറ്റ് നെയിം ഡ്യൂപ്ലിക്കേറ്റ് ആവാതിരിക്കാനും വ്യത്യസ്ത സൈറ്റുകൾ കൂട്ടിയെടുക്കാനും കീ പ്ലേറ്റും സൈറ്റും ചേർക്കുന്നു
                                    const uniqueRowKey = `${resolvedPlateKey}_${e.clean_site_name}_${vehicleMonthLf}`;
                                    if (!processedPlates.has(uniqueRowKey)) {
                                        processedPlates.add(uniqueRowKey);
                                        monthTsTotal += parseFloat(e.row_total || 0);
                                    }
                                }
                            }
                        }
                    });

                    const currentCardLf = String(siteObj.ledger_folio || '')
                        .trim()
                        .toLowerCase();
                    // 🟢 Supplier + Site + Ledger Folio match cheythu mathram saved quick dice edukkkunnu (Prevents cross-supplier collision on same LF)
                    const savedBill = billingData.find(
                        (b) =>
                            String(b.supplier || '')
                                .trim()
                                .toLowerCase() === normSup &&
                            String(b.site_name || '')
                                .toLowerCase()
                                .trim() === sFirst &&
                            String(b.ledger_folio || '')
                                .trim()
                                .toLowerCase() === currentCardLf &&
                            Number(b.month_index) === m,
                    );

                    siteObj.billing[m] = {
                        vendor_ts: Number(monthTsTotal.toFixed(2)),
                        quick_dice: savedBill ? savedBill.quick_dice || '' : '',
                    };

                    if (monthTsTotal > 0) siteObj.active_months[m] = true;
                }
            });

            sup.sites = Object.values(sup.sites).filter((s) => s.active_months.includes(true));
        });

        const finalArray = Object.values(suppliersMap)
            .filter((s) => s.sites.length > 0)
            .sort((a, b) => a.supplier.localeCompare(b.supplier));
        // 🟢 ഓരോ സൈറ്റിലെയും കമ്പനി തിരിച്ചുള്ള വണ്ടികളുടെ എണ്ണം കണക്കാക്കുന്നു
        Object.values(suppliersMap).forEach((sup) => {
            Object.values(sup.sites).forEach((siteObj) => {
                const companyCounts = {};
                if (siteObj.plateCompanies) {
                    Object.values(siteObj.plateCompanies).forEach((comp) => {
                        companyCounts[comp] = (companyCounts[comp] || 0) + 1;
                    });
                }
                delete siteObj.plateCompanies;
                siteObj.company_counts = companyCounts;
            });
        });

        res.json({ success: true, data: finalArray });
    } catch (error) {
        res.json({ success: false, message: error.message });
    }
});

// 2. Breakdown Route for Popup (Matches accurately like /data route)
router.get('/vendor-breakdown', verifyAccessCode, async (req, res) => {
    try {
        const { supplier, site_first, ledger_folio, year, month } = req.query;
        if (!supplier || !site_first || !year || !month) {
            return res.status(400).json({ success: false, message: 'Missing required query params' });
        }

        const cleanReqLf = (ledger_folio || '').trim().toLowerCase();

        // 🟢 വാഹനം VAT ആണോ എന്നും ledger_folio എന്താണെന്നും പരിശോധിക്കാൻ ഡാറ്റ എടുക്കുന്നു
        const vRes = await pool.query(
            `SELECT plate_no, owner_name, vat, COALESCE(ledger_folio, '') as ledger_folio FROM timesheet_vehicles`,
        );
        const allVehs = vRes.rows;
        const allPlates = allVehs.map((v) => v.plate_no);

        let oLogs = [];
        let sLogs = [];
        try {
            const [oRes, sRes] = await Promise.all([
                pool.query(
                    `SELECT plate_no, owner_name, vat, COALESCE(ledger_folio, '') as ledger_folio, work_start_date, work_end_date FROM vehicle_owner_log WHERE plate_no = ANY($1) ORDER BY COALESCE(work_start_date, '2000-01-01') ASC`,
                    [allPlates],
                ),
                pool.query(
                    `SELECT plate_no, site_name, work_start_date, work_end_date FROM vehicle_site_log WHERE plate_no = ANY($1)`,
                    [allPlates],
                ),
            ]);
            oLogs = oRes.rows;
            sLogs = sRes.rows;
        } catch (err) {}

        let plateLogs = [];
        try {
            const plateLogRes = await pool.query(`
        SELECT old_plate_no, new_plate_no,
               TO_CHAR(change_date, 'YYYY-MM-DD') AS change_date
        FROM vehicle_plate_log
        ORDER BY change_date ASC, id ASC
      `);
            plateLogs = plateLogRes.rows;
        } catch (err) {
            console.warn('vehicle_plate_log query warning:', err.message);
        }

        const monthNames = [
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
        const mIdx = parseInt(month) - 1;
        const mName = monthNames[mIdx];
        const shortM = mName.substring(0, 3);
        const shortY = year.toString().slice(-2);

        const normSup = supplier.trim().toLowerCase();
        const cleanSup = normSup.replace(/[^a-zA-Z0-9]/g, '');
        const targetSiteFirst = getSiteFirstName(site_first).toLowerCase();

        const query = `
            SELECT 
                COALESCE(NULLIF(TRIM(plate_no), ''), 'N/A') AS plate_no,
                LOWER(TRIM(COALESCE(owner, ''))) AS norm_owner,
                LOWER(REGEXP_REPLACE(TRIM(COALESCE(owner, '')), '[^a-zA-Z0-9]', '', 'g')) AS clean_owner,
                TRIM(COALESCE(billing_month, '')) AS billing_month,
                site_name,
                COALESCE(TRIM(company), '') AS company,
                COALESCE(nhr::numeric, 0) AS nhr,
                COALESCE(othr::numeric, 0) AS othr,
                ROUND(COALESCE(
                    NULLIF(after_adjustment::numeric, 0), 
                    NULLIF(rent::numeric, 0), 
                    NULLIF(total::numeric, 0), 
                    0
                ), 2) AS after_adjustment
            FROM billing_records
            WHERE billing_month ILIKE $1 OR billing_month ILIKE $2
            ORDER BY id DESC
        `;

        const result = await pool.query(query, [`%${shortM}%${year}%`, `%${shortM}%${shortY}%`]);

        const plateGroups = {};

        result.rows.forEach((row) => {
            if (isZSite(row.site_name)) return;

            const rowSiteClean = (row.site_name || '').trim().toLowerCase();
            const rowSiteFirst = getSiteFirstName(row.site_name);
            const siteMatched = rowSiteFirst === targetSiteFirst || rowSiteClean.includes(targetSiteFirst);

            if (!siteMatched) return;

            const isOwnerMatch = row.norm_owner === normSup || row.clean_owner === cleanSup;

            if (isOwnerMatch) {
                const rawP = row.plate_no;
                const candidateP = rawP.includes('➔')
                    ? rawP.split('➔').map((x) => x.trim().toUpperCase())
                    : rawP.includes('->')
                      ? rawP.split('->').map((x) => x.trim().toUpperCase())
                      : [rawP.trim().toUpperCase()];

                const mStart = new Date(parseInt(year, 10), mIdx, 1, 0, 0, 0, 0);
                const mEnd = new Date(parseInt(year, 10), mIdx + 1, 0, 23, 59, 59, 999);

                let p = candidateP[0] || rawP;
                let curVat = '';
                let curLf = '';

                for (const pKey of candidateP) {
                    if (!pKey) continue;

                    let vObj = allVehs.find((v) => (v.plate_no || '').trim().toUpperCase() === pKey);
                    let activePlateKey = pKey;

                    if (!vObj && plateLogs.length > 0) {
                        const matchedPlateLog = plateLogs.find(
                            (pl) =>
                                (pl.old_plate_no || '').trim().toUpperCase() === pKey ||
                                (pl.new_plate_no || '').trim().toUpperCase() === pKey,
                        );
                        if (matchedPlateLog) {
                            vObj = allVehs.find(
                                (v) =>
                                    (v.plate_no || '').trim().toUpperCase() ===
                                        (matchedPlateLog.new_plate_no || '').trim().toUpperCase() ||
                                    (v.plate_no || '').trim().toUpperCase() ===
                                        (matchedPlateLog.old_plate_no || '').trim().toUpperCase(),
                            );
                            activePlateKey = matchedPlateLog.new_plate_no || pKey;
                        }
                    }

                    const matched = oLogs.filter((l) => {
                        if ((l.plate_no || '').trim().toUpperCase() !== activePlateKey.trim().toUpperCase())
                            return false;
                        const s = l.work_start_date ? new Date(l.work_start_date) : new Date(2000, 0, 1);
                        const e = l.work_end_date ? new Date(l.work_end_date) : new Date(2099, 11, 31);
                        return s <= mEnd && e >= mStart;
                    });

                    if (matched.length > 0) {
                        const activeLog = matched[matched.length - 1];
                        curVat = String(activeLog.vat || '')
                            .trim()
                            .toLowerCase();
                        curLf = String(activeLog.ledger_folio || (vObj ? vObj.ledger_folio : '') || '')
                            .trim()
                            .toLowerCase();
                    } else {
                        curVat = String(vObj ? vObj.vat : '')
                            .trim()
                            .toLowerCase();
                        curLf = String(vObj ? vObj.ledger_folio : '')
                            .trim()
                            .toLowerCase();
                    }

                    p = activePlateKey;
                    if (vObj) break;
                }

                // 🟢 VAT ഉള്ള വാഹനം ആണെങ്കിൽ Non-VAT ബ്രേക്ക്ഡൗണിൽ ഉൾപ്പെടുത്തില്ല
                if (['yes', 'true', '15'].includes(curVat)) return;

                if (curLf !== cleanReqLf) return;

                const displayPlate = getPlateForMonth(p, parseInt(year, 10), mIdx, plateLogs);

                // 🟢 ഒരേ പ്ലേറ്റിന് ഒന്നിലധികം സൈറ്റ് എൻട്രികൾ വന്നാൽ വെവ്വേറെ നിലനിർത്താൻ uniqueKey-യിൽ site_name കൂടി ചേർക്കുന്നു
                const rowSiteName = (row.site_name || '').trim();
                const uniqueKey =
                    p !== 'N/A'
                        ? `${p}__${rowSiteName.toLowerCase()}`
                        : `${p}_${row.after_adjustment}_${Math.random()}`;

                // 🟢 row.company നോക്കാതെ, ആ മാസത്തെ site_log നേരിട്ട് പരിശോധിച്ച് കമ്പനി നിർണ്ണയിക്കുന്നു
                const matchedSiteLog = sLogs.find((l) => {
                    if ((l.plate_no || '').trim().toUpperCase() !== (p || '').trim().toUpperCase()) return false;
                    const s = l.work_start_date ? new Date(l.work_start_date) : new Date(2000, 0, 1);
                    const e = l.work_end_date ? new Date(l.work_end_date) : new Date(2099, 11, 31);
                    return s <= mEnd && e >= mStart;
                });

                const activeSiteName =
                    matchedSiteLog && matchedSiteLog.site_name ? matchedSiteLog.site_name : row.site_name || '';

                // Khushaibi L&T പോലെയുള്ള സൈറ്റുകളിൽ We1 ഇല്ലാത്തതിനാൽ അത് We1 ആയി മാറില്ല
                const monthCompany = getCompanyFromSite(activeSiteName, 'Haka');

                if (!plateGroups[uniqueKey]) {
                    plateGroups[uniqueKey] = {
                        plate_no: displayPlate,
                        site_name: rowSiteName,
                        nr_hours: parseFloat(row.nhr || 0),
                        ot_hours: parseFloat(row.othr || 0),
                        total_amount: parseFloat(row.after_adjustment || 0),
                        company: monthCompany,
                    };
                } else {
                    // ഒരേ പ്ലേറ്റും ഒരേ സൈറ്റും തന്നെയുള്ള യഥാർത്ഥ ഡ്യൂപ്ലിക്കേറ്റുകൾ വരികയാണെങ്കിൽ മാത്രം കൂട്ടിച്ചേർക്കുന്നു
                    plateGroups[uniqueKey].nr_hours += parseFloat(row.nhr || 0);
                    plateGroups[uniqueKey].ot_hours += parseFloat(row.othr || 0);
                    plateGroups[uniqueKey].total_amount += parseFloat(row.after_adjustment || 0);
                }
            }
        });

        const finalRows = Object.values(plateGroups)
            .map((p) => ({
                plate_no: p.plate_no,
                site_name: p.site_name || '',
                nr_hours: Number(p.nr_hours.toFixed(2)),
                ot_hours: Number(p.ot_hours.toFixed(2)),
                total_amount: Number(p.total_amount.toFixed(2)),
                company: p.company || 'Haka',
            }))
            .sort((a, b) => a.plate_no.localeCompare(b.plate_no));

        res.json({ success: true, data: finalRows });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// Keep track of connected SSE clients for Non-VAT live sync
let sseNonVatClients = [];

// SSE Connection Endpoint
router.get('/live-updates', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    const clientId = Date.now();
    const newClient = { id: clientId, res };
    sseNonVatClients.push(newClient);

    req.on('close', () => {
        sseNonVatClients = sseNonVatClients.filter((c) => c.id !== clientId);
    });
});

const liveHub = require('../services/liveHub');

// Broadcast changes to all connected users
function broadcastNonVatUpdate(payload) {
    liveHub.publish('non_vat', payload);
    sseNonVatClients.forEach((c) => {
        c.res.write(`data: ${JSON.stringify(payload)}\n\n`);
    });
}

// 3. UPSERT Quick Dice for Non-VAT per Supplier + Site + Ledger Folio
router.post('/update-cell', verifyAccessCode, async (req, res) => {
    const client = await pool.connect();
    try {
        const { year, supplier, site_first_name, ledger_folio, month_index, value } = req.body;
        if (!year || !supplier || !site_first_name || month_index === undefined) throw new Error('Missing parameters');

        const parsedYear = parseInt(year, 10);
        const parsedMonth = parseInt(month_index, 10);
        let valToSave =
            value === null || value === undefined || String(value).trim() === '' ? null : String(value).trim();
        const cleanLf = (ledger_folio || '').trim();
        const cleanLfStr = cleanLf || '';
        const cleanSup = String(supplier).trim();
        const cleanSiteName = site_first_name.trim().toLowerCase();
        const lockKey = `non_vat_${parsedYear}_${cleanSup.toLowerCase()}_${cleanSiteName}_${cleanLfStr.toLowerCase()}_${parsedMonth}`;

        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [lockKey]);

        const existingCheck = await client.query(
            `SELECT id FROM vat_billing_records 
       WHERE year = $1 AND company = 'NON_VAT' 
         AND LOWER(TRIM(supplier)) = LOWER(TRIM($2))
         AND LOWER(TRIM(site_name)) = $3 
         AND LOWER(TRIM(COALESCE(ledger_folio, ''))) = LOWER(TRIM($4)) 
         AND month_index = $5 LIMIT 1 FOR UPDATE`,
            [parsedYear, cleanSup, cleanSiteName, cleanLfStr, parsedMonth],
        );

        if (existingCheck.rows.length > 0) {
            await client.query(
                `UPDATE vat_billing_records 
         SET quick_dice = $1, updated_at = CURRENT_TIMESTAMP 
         WHERE id = $2`,
                [valToSave, existingCheck.rows[0].id],
            );
        } else {
            await client.query(
                `INSERT INTO vat_billing_records (year, company, supplier, site_name, ledger_folio, month_index, quick_dice)
         VALUES ($1, 'NON_VAT', $2, $3, $4, $5, $6)`,
                [parsedYear, cleanSup, cleanSiteName, cleanLfStr, parsedMonth, valToSave],
            );
        }
        await client.query('COMMIT');

        broadcastNonVatUpdate({
            year: parsedYear,
            supplier: cleanSup,
            site_first_name: cleanSiteName,
            ledger_folio: cleanLf,
            month_index: parsedMonth,
            value: valToSave || '',
        });

        res.json({ success: true });
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        res.json({ success: false, message: error.message });
    } finally {
        client.release();
    }
});

// ==========================================
// SUPPLIER NOTES / REMARKS APIS
// ==========================================
router.get('/notes', verifyAccessCode, async (req, res) => {
    try {
        const { supplier, ledger_folio, month, site_name } = req.query;
        if (!supplier) {
            return res.status(400).json({ success: false, message: 'Supplier name is required' });
        }

        let query = `
      SELECT id, supplier_name, note_title, note_content, 
             COALESCE(ledger_folio, '') as ledger_folio,
             COALESCE(site_name, '') as site_name,
             note_month, note_year,
             TO_CHAR(created_at, 'DD-Mon-YYYY hh12:MI AM') as formatted_date,
             created_at
      FROM supplier_notes
      WHERE LOWER(TRIM(supplier_name)) = LOWER(TRIM($1))
    `;
        const params = [supplier.trim()];

        if (ledger_folio !== undefined && ledger_folio !== null && String(ledger_folio).trim() !== '') {
            params.push(String(ledger_folio).trim());
            query += ` AND (ledger_folio IS NULL OR ledger_folio = '' OR LOWER(TRIM(ledger_folio)) = LOWER(TRIM($${params.length})))`;
        }

        if (site_name !== undefined && site_name !== null && String(site_name).trim() !== '') {
            params.push(String(site_name).trim());
            query += ` AND (site_name IS NULL OR site_name = '' OR LOWER(TRIM(site_name)) = LOWER(TRIM($${params.length})))`;
        }

        if (month !== undefined && month !== null && String(month).trim() !== '') {
            params.push(parseInt(month, 10));
            query += ` AND (note_month IS NULL OR note_month = $${params.length})`;
        }

        query += ` ORDER BY created_at DESC, id DESC`;

        const result = await pool.query(query, params);
        res.json({ success: true, data: result.rows });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
});

router.post('/notes', verifyAccessCode, async (req, res) => {
    try {
        const { supplier, title, content, ledger_folio, site_name, note_month, note_year } = req.body;
        if (!supplier || !content || !content.trim()) {
            return res.status(400).json({
                success: false,
                message: 'Supplier and note content are required',
            });
        }

        const cleanTitle = (title || '').trim() || 'Remark';
        const cleanContent = content.trim();
        const cleanLf = ledger_folio ? String(ledger_folio).trim() : null;
        const cleanSite = site_name ? String(site_name).trim() : null;
        const cleanMonth =
            note_month !== undefined && note_month !== null && note_month !== '' ? parseInt(note_month, 10) : null;
        const cleanYear =
            note_year !== undefined && note_year !== null && note_year !== '' ? parseInt(note_year, 10) : null;

        const insertRes = await pool.query(
            `INSERT INTO supplier_notes (supplier_name, note_title, note_content, ledger_folio, site_name, note_month, note_year)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id, supplier_name, note_title, note_content, ledger_folio, site_name, note_month, note_year,
                 TO_CHAR(created_at, 'DD-Mon-YYYY hh12:MI AM') as formatted_date,
                 created_at`,
            [supplier.trim(), cleanTitle, cleanContent, cleanLf, cleanSite, cleanMonth, cleanYear],
        );

        res.json({ success: true, data: insertRes.rows[0] });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
});

// Update an existing note
router.put('/notes/:id', verifyAccessCode, async (req, res) => {
    try {
        const { id } = req.params;
        const { title, content, ledger_folio, site_name, note_month, note_year } = req.body;
        if (!content || !content.trim()) {
            return res.status(400).json({ success: false, message: 'Content is required' });
        }

        const cleanTitle = (title || '').trim() || 'Remark';
        const cleanContent = content.trim();
        const cleanLf = ledger_folio ? String(ledger_folio).trim() : null;
        const cleanSite = site_name ? String(site_name).trim() : null;
        const cleanMonth =
            note_month !== undefined && note_month !== null && note_month !== '' ? parseInt(note_month, 10) : null;
        const cleanYear =
            note_year !== undefined && note_year !== null && note_year !== '' ? parseInt(note_year, 10) : null;

        const updateRes = await pool.query(
            `UPDATE supplier_notes 
       SET note_title = $1, 
           note_content = $2, 
           ledger_folio = $3, 
           site_name = $4, 
           note_month = $5,
           note_year = COALESCE($6, note_year)
       WHERE id = $7 
       RETURNING id, supplier_name, note_title, note_content, ledger_folio, site_name, note_month, note_year,
                 TO_CHAR(created_at, 'DD-Mon-YYYY hh12:MI AM') as formatted_date`,
            [cleanTitle, cleanContent, cleanLf, cleanSite, cleanMonth, cleanYear, parseInt(id)],
        );

        if (updateRes.rows.length === 0) {
            return res.status(404).json({ success: false, message: 'Note not found' });
        }

        res.json({ success: true, data: updateRes.rows[0] });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
});

// Delete a note
router.delete('/notes/:id', verifyAccessCode, async (req, res) => {
    try {
        const { id } = req.params;
        await pool.query(`DELETE FROM supplier_notes WHERE id = $1`, [parseInt(id)]);
        res.json({ success: true });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
});

module.exports = router;
