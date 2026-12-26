const express = require('express');
const router = express.Router();
const pool = require('../config/db');
const { verifyOwnEqToken } = require('../middlewares/auth');

router.use(verifyOwnEqToken);

router.get('/data', async (req, res) => {
    const year = req.query.year || new Date().getFullYear();
    try {
        const yearNum = parseInt(year, 10) || new Date().getFullYear();
        const [equipments, logs, siteLogsRes] = await Promise.all([
            pool.query(
                `SELECT id, plate_no, TO_CHAR(purchase_date, 'YYYY-MM-DD') AS purchase_date FROM equipments ORDER BY id ASC`,
            ),
            pool.query(`SELECT * FROM equipment_monthly_logs WHERE year = $1`, [yearNum]),
            pool
                .query(
                    `SELECT plate_no, site_name,
                  TO_CHAR(work_start_date, 'YYYY-MM-DD') AS work_start_date,
                  TO_CHAR(work_end_date, 'YYYY-MM-DD') AS work_end_date
           FROM vehicle_site_log
           ORDER BY COALESCE(work_start_date, '1970-01-01') ASC, id ASC`,
                )
                .catch(() => ({ rows: [] })),
        ]);

        const normalizeCompanyName = (rawSite) => {
            if (!rawSite) return null;
            const s = rawSite.trim().toLowerCase();
            if (s.includes('haka')) return 'Haka';
            if (s.includes('aljoda') || s.includes('al joda') || s.includes('joda')) return 'Al Joda';
            if (s.includes('masar') || s.includes('wheel')) return 'Masar Wheels';
            if (s.includes('we1') || s.includes('we 1') || s.includes('we-1')) return 'We1';
            return null;
        };

        const cleanSiteName = (rawSite) => {
            if (!rawSite) return '';
            let clean = rawSite.toString().trim();
            [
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
            ].forEach((p) => {
                clean = clean.replace(p, ' ');
            });
            return clean
                .replace(/[-–—_/\\,|]+/g, ' ')
                .replace(/\s+/g, ' ')
                .trim();
        };

        const companies = {};
        for (let m = 1; m <= 12; m++) {
            const mStart = `${yearNum}-${String(m).padStart(2, '0')}-01`;
            const lastDay = new Date(yearNum, m, 0).getDate();
            const mEnd = `${yearNum}-${String(m).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;

            siteLogsRes.rows.forEach((log) => {
                const pNo = (log.plate_no || '').trim().toUpperCase();
                if (!pNo) return;
                const isStarted = !log.work_start_date || log.work_start_date <= mEnd;
                const isNotEnded = !log.work_end_date || log.work_end_date >= mStart;
                if (!isStarted || !isNotEnded) return;

                const comp = normalizeCompanyName(log.site_name);
                const site = cleanSiteName(log.site_name);
                if (!comp && !site) return;

                if (!companies[pNo]) companies[pNo] = {};
                if (!companies[pNo][m]) companies[pNo][m] = { comps: [], sites: [] };
                if (comp && !companies[pNo][m].comps.includes(comp)) companies[pNo][m].comps.push(comp);
                if (site && !companies[pNo][m].sites.includes(site)) companies[pNo][m].sites.push(site);
            });
        }

        Object.keys(companies).forEach((pNo) => {
            for (let m = 1; m <= 12; m++) {
                const item = companies[pNo][m];
                companies[pNo][m] =
                    !item || item.comps.length === 0
                        ? { company: 'Not Work', site: item ? item.sites.join(' & ') : '' }
                        : { company: item.comps.join(' & '), site: item.sites.join(' & ') };
            }
        });

        res.json({ equipments: equipments.rows, logs: logs.rows, companies });
    } catch (err) {
        console.error(err);
        res.status(500).json({ message: 'Database Error fetching monthly summary' });
    }
});

module.exports = router;
