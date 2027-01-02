const express = require('express');
const excelJS = require('exceljs');
const bcrypt = require('bcrypt');
const axios = require('axios');
const liveHub = require('../services/liveHub');

module.exports = function (pool, middlewares, helpers) {
    const router = express.Router();
    const { verifyToken, verifySuperAdmin, verifyEditor } = middlewares;
    const { sendActivityTelegramMessage, generateAndSendBackup } = helpers;

    // ==========================================
    // 📌 GLOBAL CONFIGURATIONS & CONSTANTS
    // ==========================================
    const COLUMNS = {
        SN: 'SN',
        PLATE_NUMBER: 'PLATE NUMBER',
        SITE: 'SITE',
        STATUS: 'STATUS',
        COMPANY: 'COMPANY',
        CUSTOMER: 'CUSTOMER',
        IF_SUB: 'IF SUB',
        WORK_START: 'WORK START',
        LAST_WORKING_DAY: 'LAST WORKING DAY',
        DAYS_WORKED: 'DAYS WORKED',
        MOBILIZATION: 'EQUIPMENT REACHED AT SITE',
        RELEASE_DATE: 'RELEASE DATE',
        REPLACED_DATE: 'REPLACED DATE',
        OLD_DRIVER: 'OLD DRIVER NAME',
        OD_MOB: 'OD MOB',
        OD_WORK_END: 'OD WRK END',
        DRIVER_NAME: 'DRIVER NAME',
        MOBILE: 'MOBILE',
        DRIVER_START_DATE: 'DRIVER START DATE',
    };

    const FIXED_COLUMNS = [
        COLUMNS.MOBILIZATION,
        COLUMNS.WORK_START,
        COLUMNS.LAST_WORKING_DAY,
        COLUMNS.RELEASE_DATE,
        COLUMNS.REPLACED_DATE,
        COLUMNS.OD_WORK_END,
        COLUMNS.OLD_DRIVER,
        COLUMNS.OD_MOB,
        COLUMNS.DAYS_WORKED,
        'DRIVER STATUS REMARK',
    ];

    const STATUS_ENUM = {
        RUNNING: 'running',
        RELEASED: 'released',
        REPLACED: 'replaced',
        MOBILIZING: 'mobilizing',
    };

    function notifyMasterDbLive(action, payload = {}) {
        try {
            liveHub.publish('master_db', {
                action,
                ...payload,
                ts: Date.now(),
            });
        } catch (e) {
            console.warn('MasterDB LiveHub publish error:', e.message);
        }
    }

    function notifyCustomerDirectorySync() {
        axios.post('http://127.0.0.1:8001/py/customer-directory/notify-sync').catch(() => {});
    }

    function notifyCustomerDirectoryRename(changes) {
        if (!changes || changes.length === 0) {
            return notifyCustomerDirectorySync();
        }
        axios
            .post('http://127.0.0.1:8001/py/customer-directory/sync-rename', {
                changes,
            })
            .catch(() => notifyCustomerDirectorySync());
    }

    function findDataKey(obj, normTargets, fallbackKey) {
        if (!obj || typeof obj !== 'object') return fallbackKey;
        const found = Object.keys(obj).find((k) => normTargets.includes(k.replace(/[^A-Z0-9]/gi, '').toUpperCase()));
        return found || fallbackKey;
    }

    async function syncProjectAndOwnerFields(dbClient, rowObj, { syncSite = true, syncOwner = true } = {}) {
        if (!rowObj || typeof rowObj !== 'object') return {};
        const extraUpdates = {};

        if (syncSite) {
            const siteCol = findDataKey(rowObj, ['SITE', 'SITENAME'], 'SITE');
            const rawSite = String(rowObj[siteCol] || '')
                .replace(/\s+/g, ' ')
                .trim();
            const siteKey = rawSite.toUpperCase();
            const projCol = findDataKey(rowObj, ['PROJECTNAME'], 'Project Name');

            let resolvedProj = '';
            if (siteKey) {
                const spRes = await dbClient.query(
                    'SELECT project_name FROM site_project_mappings WHERE site_key = $1 LIMIT 1',
                    [siteKey],
                );
                if (spRes.rows.length > 0) {
                    resolvedProj = spRes.rows[0].project_name || '';
                }
            }
            rowObj[projCol] = resolvedProj;
            extraUpdates[projCol] = resolvedProj;
        }

        if (syncOwner) {
            const ownerCol = findDataKey(rowObj, ['OWNERNAME', 'OWNER'], 'OWNER NAME');
            const rawOwner = String(rowObj[ownerCol] || '')
                .replace(/\s+/g, ' ')
                .trim();
            const ownerKey = rawOwner.toUpperCase();
            const vatCol = findDataKey(rowObj, ['VATNO'], 'VAT No');
            const crnCol = findDataKey(rowObj, ['CRN', 'CRNO'], 'CRN');

            let resolvedVat = '';
            let resolvedCrn = '';

            if (ownerKey && ownerKey !== '(NO OWNER)') {
                const ownerRes = await dbClient.query(
                    `
          SELECT
            COALESCE(NULLIF(TRIM(record_data->>'VAT No'), ''), NULLIF(TRIM(record_data->>'VAT NO'), ''), '') AS vat_no,
            COALESCE(NULLIF(TRIM(record_data->>'CRN'), ''), NULLIF(TRIM(record_data->>'CR NO'), ''), '') AS crn
          FROM erp_records
          WHERE deleted_at IS NULL
            AND UPPER(REGEXP_REPLACE(TRIM(COALESCE(record_data->>'OWNER NAME', record_data->>'OWNER', '')), '\\s+', ' ', 'g')) = $1
          ORDER BY (
            CASE WHEN COALESCE(
              NULLIF(TRIM(record_data->>'VAT No'), ''),
              NULLIF(TRIM(record_data->>'VAT NO'), ''),
              NULLIF(TRIM(record_data->>'CRN'), ''),
              NULLIF(TRIM(record_data->>'CR NO'), ''),
              ''
            ) <> '' THEN 0 ELSE 1 END
          ), id DESC
          LIMIT 1
          `,
                    [ownerKey],
                );
                if (ownerRes.rows.length > 0) {
                    resolvedVat = ownerRes.rows[0].vat_no || '';
                    resolvedCrn = ownerRes.rows[0].crn || '';
                }

                try {
                    await dbClient.query(
                        `
            INSERT INTO customer_directory_owners (owner_key, vendor_num)
            SELECT $1, COALESCE((SELECT MAX(vendor_num) FROM customer_directory_owners), 0) + 1
            WHERE NOT EXISTS (SELECT 1 FROM customer_directory_owners WHERE owner_key = $1)
            `,
                        [ownerKey],
                    );
                } catch (e) {
                    // Ignore if directory table not present
                }
            }

            rowObj[vatCol] = resolvedVat;
            rowObj[crnCol] = resolvedCrn;
            extraUpdates[vatCol] = resolvedVat;
            extraUpdates[crnCol] = resolvedCrn;
        }

        return extraUpdates;
    }

    router.get('/site-projects', verifyToken, async (req, res) => {
        try {
            const mapRes = await pool.query(
                "SELECT id, site_key, site_display, project_name, updated_by, to_char(updated_at, 'YYYY-MM-DD HH24:MI') AS updated_at FROM site_project_mappings ORDER BY site_display ASC",
            );
            const sitesRes = await pool.query(
                `
        SELECT DISTINCT TRIM(COALESCE(record_data->>'SITE', record_data->>'Site', site, '')) AS site_name
        FROM erp_records
        WHERE deleted_at IS NULL
          AND TRIM(COALESCE(record_data->>'SITE', record_data->>'Site', site, '')) <> ''
        ORDER BY site_name ASC
        `,
            );
            res.json({
                success: true,
                mappings: mapRes.rows,
                sites: sitesRes.rows.map((r) => r.site_name),
            });
        } catch (error) {
            handleError(res, error, req.user.role, 'GET_SITE_PROJECTS');
        }
    });

    router.post('/site-projects/save', verifyToken, async (req, res) => {
        if (!['Admin', 'Super Admin'].includes(req.user.role)) {
            return res.status(403).json({ success: false, message: 'Admin access required.' });
        }
        const rawSite = String(req.body.site_name || '')
            .replace(/\s+/g, ' ')
            .trim();
        const projectName = String(req.body.project_name || '').trim();
        if (!rawSite || !projectName) {
            return res.status(400).json({
                success: false,
                message: 'Site Name and Project Name are required.',
            });
        }
        const siteKey = rawSite.toUpperCase();

        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            await client.query(
                `
        INSERT INTO site_project_mappings (site_key, site_display, project_name, updated_by, updated_at)
        VALUES ($1, $2, $3, $4, CURRENT_TIMESTAMP)
        ON CONFLICT (site_key) DO UPDATE SET
          site_display = EXCLUDED.site_display,
          project_name = EXCLUDED.project_name,
          updated_by = EXCLUDED.updated_by,
          updated_at = CURRENT_TIMESTAMP
        `,
                [siteKey, rawSite, projectName, req.user.username],
            );

            await client.query(
                `
        UPDATE erp_records
        SET record_data = jsonb_set(
              COALESCE(record_data, '{}'::jsonb),
              '{Project Name}',
              to_jsonb($1::text),
              true
            ),
            updated_at = CURRENT_TIMESTAMP
        WHERE deleted_at IS NULL
          AND UPPER(REGEXP_REPLACE(TRIM(COALESCE(record_data->>'SITE', record_data->>'Site', site, '')), '\\s+', ' ', 'g')) = $2
        `,
                [projectName, siteKey],
            );

            await client.query('COMMIT');
            notifyCustomerDirectorySync();
            res.json({ success: true });
        } catch (error) {
            await client.query('ROLLBACK');
            handleError(res, error, req.user.role, 'SAVE_SITE_PROJECT');
        } finally {
            client.release();
        }
    });

    router.post('/site-projects/delete', verifyToken, async (req, res) => {
        if (!['Admin', 'Super Admin'].includes(req.user.role)) {
            return res.status(403).json({ success: false, message: 'Admin access required.' });
        }
        try {
            await pool.query('DELETE FROM site_project_mappings WHERE id = $1', [req.body.id]);
            res.json({ success: true });
        } catch (error) {
            handleError(res, error, req.user.role, 'DELETE_SITE_PROJECT');
        }
    });

    // ==========================================
    // 🛠️ SHARED UTILITY FUNCTIONS (Leak-Free & LIVE)
    // ==========================================

    // 🟢 NEW CODE: In-Memory Cell Lock System (Zero Memory Leak)
    const activeCellLocks = {};

    // Auto-cleanup stale locks (Unlocks cell if abandoned for more than 2 minutes)
    setInterval(() => {
        const now = Date.now();
        for (let key in activeCellLocks) {
            if (now - activeCellLocks[key].time > 120000) {
                delete activeCellLocks[key];
            }
        }
    }, 60000);

    router.post('/lock-cell', verifyToken, (req, res) => {
        const { dbId, colName } = req.body;
        const key = `${dbId}_${colName}`;
        const currentUser = req.user.username;

        if (activeCellLocks[key] && activeCellLocks[key].user !== currentUser) {
            return res.json({ locked: true, lockedBy: activeCellLocks[key].user });
        }

        activeCellLocks[key] = { user: currentUser, time: Date.now() };
        res.json({ locked: false });
    });

    router.post('/unlock-cell', verifyToken, (req, res) => {
        const { dbId, colName } = req.body;
        const key = `${dbId}_${colName}`;

        if (activeCellLocks[key] && activeCellLocks[key].user === req.user.username) {
            delete activeCellLocks[key];
        }
        res.json({ success: true });
    });

    // 🟢 NEW CODE: Live Telegram Alert function (Guaranteed Trigger)
    async function sendLiveTelegramAlert(username, changeLogs) {
        if (!changeLogs || changeLogs.length === 0) return;

        try {
            const timeStr = new Date().toLocaleTimeString('en-IN', {
                timeZone: 'Asia/Kolkata',
                hour: '2-digit',
                minute: '2-digit',
                second: '2-digit',
                hour12: true,
            });

            let alertBlocks = [];
            changeLogs.forEach((item) => {
                const plate = item.plate || 'N/A';
                const colHeader = item.colName || 'N/A';
                const oldVal = item.oldVal !== undefined && item.oldVal !== '' ? item.oldVal : '(Blank)';
                const newVal = item.newVal !== undefined && item.newVal !== '' ? item.newVal : '(Blank)';

                alertBlocks.push(
                    `🚚 <b>PLATE NO:</b> [ <code>${plate}</code> ]\n` +
                        `📌 <b>COLUMN:</b> <b>${colHeader}</b>\n` +
                        `🔄 <b>CHANGE:</b> <del>${oldVal}</del> ➔ <b>${newVal}</b>`,
                );
            });

            const finalMessage =
                `🔔 <b>LIVE MASTER DB UPDATE</b>\n\n` +
                `👤 <b>Modified By:</b> @${username}\n` +
                `⏰ <b>Time:</b> ${timeStr}\n` +
                `-----------------------------------\n\n` +
                alertBlocks.join('\n\n-----------------------------------\n\n');

            await sendActivityTelegramMessage(finalMessage);
        } catch (err) {
            console.error('Live Telegram Alert Error:', err.message);
        }
    }

    // ==========================================
    // ⏱️ ISOLATED BATCH TELEGRAM ALERT BUFFER
    // ==========================================
    const userBatchAlertBuffers = {}; // { username: { active: true, startedAt: Date.now(), items: [] } }

    function addChangesToBatchBuffer(username, changes) {
        if (!userBatchAlertBuffers[username]) {
            userBatchAlertBuffers[username] = {
                active: true,
                startedAt: Date.now(),
                items: [],
            };
        }
        const buffer = userBatchAlertBuffers[username];
        changes.forEach((c) => {
            // Merge edits on the exact same record + column within the same batch session
            const existing = buffer.items.find(
                (item) =>
                    String(item.dbId) === String(c.dbId) &&
                    String(item.colName).toUpperCase() === String(c.colName).toUpperCase(),
            );
            if (existing) {
                existing.newVal = c.newVal;
                if (c.plate && c.plate !== 'N/A') existing.plate = c.plate;
                if (c.sn && c.sn !== 'N/A') existing.sn = c.sn;
            } else {
                buffer.items.push({
                    dbId: c.dbId || 'N/A',
                    sn: c.sn || 'N/A',
                    plate: c.plate || 'N/A',
                    colName: c.colName || 'N/A',
                    oldVal: c.oldVal !== undefined && c.oldVal !== '' ? c.oldVal : '(Blank)',
                    newVal: c.newVal !== undefined && c.newVal !== '' ? c.newVal : '(Blank)',
                });
            }
        });
    }

    async function flushUserBatchAlerts(username, durationLabel = '', keepSessionAlive = false) {
        const buffer = userBatchAlertBuffers[username];
        if (!buffer) {
            return { success: true, message: 'No active batch session found.' };
        }

        // Extract current items safely without losing incoming concurrent edits
        const items = buffer.items.splice(0, buffer.items.length);

        if (keepSessionAlive) {
            // Keep the session active and reset the 20-minute chunk timer while user continues editing
            buffer.active = true;
            buffer.lastFlushedAt = Date.now();
        } else {
            delete userBatchAlertBuffers[username];
        }

        if (items.length === 0) {
            return {
                success: true,
                message: 'Batch timer stopped. No new changes were pending.',
            };
        }

        // Filter out net-zero edits where final value equals initial value
        const effectiveItems = items.filter((it) => it.oldVal !== it.newVal);
        if (effectiveItems.length === 0) {
            return {
                success: true,
                message: 'Batch timer stopped. All edited values reverted to original.',
            };
        }

        const timeStr = new Date().toLocaleTimeString('en-IN', {
            timeZone: 'Asia/Kolkata',
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            hour12: true,
        });

        // Group changes by Record (SN / dbId / Plate)
        const groupedByRecord = {};
        effectiveItems.forEach((item) => {
            const groupKey = item.dbId && item.dbId !== 'N/A' ? `ID_${item.dbId}` : `SN_${item.sn}_${item.plate}`;
            if (!groupedByRecord[groupKey]) {
                groupedByRecord[groupKey] = {
                    sn: item.sn,
                    plate: item.plate,
                    changes: [],
                };
            }
            groupedByRecord[groupKey].changes.push(item);
        });

        let recordBlocks = [];
        Object.values(groupedByRecord).forEach((grp) => {
            let headerLine = `🔢 <b>SN:</b> <code>${grp.sn}</code>  |  🚚 <b>PLATE:</b> [ <code>${grp.plate}</code> ]`;
            let lines = grp.changes.map(
                (ch) => `   • <b>${ch.colName}:</b> <del>${ch.oldVal}</del> ➔ <b>${ch.newVal}</b>`,
            );
            recordBlocks.push(`${headerLine}\n${lines.join('\n')}`);
        });

        const headerTitle = keepSessionAlive
            ? '🔔 <b>COMBINED MASTER DB UPDATE (20-Min Auto Checkpoint)</b>'
            : '🔔 <b>COMBINED MASTER DB UPDATE</b>';

        const headerMeta =
            `${headerTitle}\n\n` +
            `👤 <b>Modified By:</b> @${username}\n` +
            (durationLabel ? `⏱️ <b>Session Duration:</b> ${durationLabel}\n` : '') +
            `⏰ <b>Sent At:</b> ${timeStr}\n` +
            `-----------------------------------\n\n`;

        // Telegram 4096 char limit safe chunking
        const MAX_LEN = 3700;
        let currentMsg = headerMeta;

        for (let i = 0; i < recordBlocks.length; i++) {
            const block = recordBlocks[i] + '\n\n-----------------------------------\n\n';
            if (currentMsg.length + block.length > MAX_LEN && currentMsg !== headerMeta) {
                await sendActivityTelegramMessage(currentMsg);
                currentMsg = headerMeta + `<i>(Continued...)</i>\n\n` + block;
            } else {
                currentMsg += block;
            }
        }

        if (currentMsg.trim() !== headerMeta.trim()) {
            await sendActivityTelegramMessage(currentMsg);
        }

        return {
            success: true,
            message: `Combined ${effectiveItems.length} change(s) across ${Object.keys(groupedByRecord).length} vehicle(s) and sent to Telegram!`,
        };
    }

    // Rolling 20-Minute Auto-Flush (Sends accumulated edits every 20 mins while keeping timer running)
    setInterval(async () => {
        const now = Date.now();
        for (let uname in userBatchAlertBuffers) {
            const buf = userBatchAlertBuffers[uname];
            const lastCheckpoint = buf.lastFlushedAt || buf.startedAt;

            if (now - lastCheckpoint >= 20 * 60 * 1000) {
                const totalMins = Math.floor((now - buf.startedAt) / 60000);
                if (buf.items.length > 0) {
                    await flushUserBatchAlerts(
                        uname,
                        `${totalMins}m elapsed (Auto-Checkpoint)`,
                        true, // Keep session alive for continued editing!
                    ).catch((e) => console.error('Batch Auto-Flush Error:', e.message));
                } else {
                    // If user left timer idle for > 40 mins with zero edits, clean up safely
                    if (now - lastCheckpoint >= 40 * 60 * 1000) {
                        delete userBatchAlertBuffers[uname];
                    } else {
                        buf.lastFlushedAt = now;
                    }
                }
            }
        }
    }, 30000);

    router.post('/batch-alert/start', verifyToken, (req, res) => {
        if (req.user.role === 'Viewer') {
            return res.json({ success: false, message: 'Access Denied.' });
        }
        const uname = req.user.username;
        userBatchAlertBuffers[uname] = {
            active: true,
            startedAt: Date.now(),
            items: userBatchAlertBuffers[uname]?.items || [],
        };
        res.json({ success: true });
    });

    router.post('/batch-alert/flush', verifyToken, async (req, res) => {
        try {
            if (req.user.role === 'Viewer') {
                return res.json({ success: false, message: 'Access Denied.' });
            }
            const { duration } = req.body;
            const result = await flushUserBatchAlerts(req.user.username, duration);
            res.json(result);
        } catch (error) {
            handleError(res, error, req.user.role, 'BATCH_ALERT_FLUSH');
        }
    });

    function formatPlateNumber(val) {
        if (!val) return '';
        let p = String(val).toUpperCase().trim();
        let raw = p.replace(/\s+/g, '');
        let jMatch = raw.match(/^J(\d+)$/);
        if (jMatch) return 'J' + jMatch[1];
        let normalMatch = raw.match(/^(\d+)([A-Z]+)$/);
        if (normalMatch) return normalMatch[1] + ' ' + normalMatch[2];
        return p.replace(/\s+/g, ' ');
    }

    function isPersonNameCol(colName) {
        if (!colName) return false;
        const clean = String(colName)
            .replace(/[^A-Z0-9]/gi, '')
            .toUpperCase();
        return [
            'DRIVERNAME',
            'OLDDRIVERNAME',
            'OWNER',
            'OWNERNAME',
            'NATIONALITY',
            'REMARK',
            'REMARKS',
            'STATUSREMARK',
            'VATBILLSTATUS',
        ].includes(clean);
    }

    function formatPersonName(val) {
        if (!val) return '';
        const str = String(val).trim();
        if (!str) return '';
        const upper = str.toUpperCase();
        if (upper === 'IDK' || upper === 'N/A' || upper === 'NA') return upper;
        return str
            .replace(/\s+/g, ' ')
            .split(' ')
            .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
            .join(' ');
    }

    function resolveDataKey(obj, targetCol) {
        if (!obj || typeof obj !== 'object' || !targetCol) return targetCol;
        if (Object.prototype.hasOwnProperty.call(obj, targetCol)) return targetCol;
        const norm = (s) =>
            String(s || '')
                .replace(/[^A-Z0-9]/gi, '')
                .toUpperCase();
        const targetNorm = norm(targetCol);
        return Object.keys(obj).find((k) => norm(k) === targetNorm) || targetCol;
    }

    function parseDateSafeLocal(dStr) {
        if (!dStr) return null;
        const str = String(dStr).trim();
        if (!str || str === '-' || str.toUpperCase() === 'N/A') return null;

        const mNames = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
        const p = str.split(/[\/\- \.]+/);
        if (p.length === 3) {
            let d, m, y;
            if (/^\d{4}$/.test(p[0])) {
                // YYYY-MM-DD / YYYY/MM/DD
                y = parseInt(p[0], 10);
                m = isNaN(parseInt(p[1], 10))
                    ? mNames.indexOf(p[1].toUpperCase().substring(0, 3))
                    : parseInt(p[1], 10) - 1;
                d = parseInt(p[2], 10);
            } else {
                // DD-MMM-YYYY / DD-MM-YYYY / DD/MM/YY
                d = parseInt(p[0], 10);
                m = isNaN(parseInt(p[1], 10))
                    ? mNames.indexOf(p[1].toUpperCase().substring(0, 3))
                    : parseInt(p[1], 10) - 1;
                y = p[2].length === 2 ? 2000 + parseInt(p[2], 10) : parseInt(p[2], 10);
            }
            if (!isNaN(d) && m >= 0 && m <= 11 && !isNaN(y) && y >= 1900 && y <= 2100 && d >= 1 && d <= 31) {
                return new Date(y, m, d, 12, 0, 0).getTime(); // Pure local noon (no UTC shift, no DST bug)
            }
        }
        const fallback = new Date(str);
        if (!isNaN(fallback.getTime())) {
            return new Date(fallback.getFullYear(), fallback.getMonth(), fallback.getDate(), 12, 0, 0).getTime();
        }
        return null;
    }

    function calculateDependentFields(rowData) {
        const updates = {};
        const normKey = (s) =>
            String(s || '')
                .replace(/[^A-Z0-9]/gi, '')
                .toUpperCase();
        const getExactCol = (aliases, fallback) => {
            const keys = Object.keys(rowData || {});
            const found = keys.find((k) => aliases.includes(normKey(k)));
            return found || fallback;
        };

        const mobCol = getExactCol(['EQUIPMENTREACHEDATSITE', 'MOBILIZATIONDATE'], COLUMNS.MOBILIZATION);
        const wsCol = getExactCol(['WORKSTART', 'WORKSTARTDATE'], COLUMNS.WORK_START);
        const lwdCol = getExactCol(['LASTWORKINGDAY'], COLUMNS.LAST_WORKING_DAY);
        const daysCol = getExactCol(['DAYSWORKED'], COLUMNS.DAYS_WORKED);
        const statusCol = getExactCol(['STATUS'], COLUMNS.STATUS);
        const relCol = getExactCol(['RELEASEDATE', 'RELEASEDDATE'], COLUMNS.RELEASE_DATE);
        const repCol = getExactCol(['REPLACEDDATE', 'REPLACEDATE'], COLUMNS.REPLACED_DATE);

        let mobVal = mobCol ? rowData[mobCol] : '';
        let wsVal = wsCol ? rowData[wsCol] : '';
        let lwdVal = lwdCol ? rowData[lwdCol] : '';
        let statusVal = statusCol
            ? String(rowData[statusCol] || '')
                  .trim()
                  .toLowerCase()
            : '';

        if (mobVal && (!wsVal || String(wsVal).trim() === '') && wsCol) {
            updates[wsCol] = mobVal;
            wsVal = mobVal;
        }

        if (daysCol) {
            if (wsVal && lwdVal && String(lwdVal).trim() !== '') {
                const t1 = parseDateSafeLocal(wsVal);
                const t2 = parseDateSafeLocal(lwdVal);

                if (t1 !== null && t2 !== null) {
                    const diffDays = Math.round((t2 - t1) / 86400000) + 1;
                    updates[daysCol] = diffDays > 0 ? String(diffDays) : '';
                } else {
                    updates[daysCol] = '';
                }
            } else {
                if (rowData[daysCol] && String(rowData[daysCol]).trim() !== '') {
                    updates[daysCol] = '';
                }
            }
        }

        if (
            statusVal === STATUS_ENUM.RELEASED &&
            lwdVal &&
            relCol &&
            (!rowData[relCol] || String(rowData[relCol]).trim() === '')
        )
            updates[relCol] = lwdVal;

        if (
            statusVal === STATUS_ENUM.REPLACED &&
            lwdVal &&
            repCol &&
            (!rowData[repCol] || String(rowData[repCol]).trim() === '')
        )
            updates[repCol] = lwdVal;

        return updates;
    }

    async function autoClosePreviousRecord(dbClient, plateNumber, newWorkStartStr) {
        if (!plateNumber) return;
        try {
            const prevRecordRes = await dbClient.query(
                'SELECT id, record_data FROM erp_records WHERE plate_number = $1 AND deleted_at IS NULL ORDER BY sn DESC LIMIT 1',
                [plateNumber],
            );
            if (prevRecordRes.rows.length > 0) {
                let prevId = prevRecordRes.rows[0].id;
                let prevData = prevRecordRes.rows[0].record_data;
                const getCol = (matchStr) =>
                    Object.keys(prevData).find((k) =>
                        k.replace(/\s+/g, '').toUpperCase().includes(matchStr.replace(/\s+/g, '').toUpperCase()),
                    ) || matchStr;

                const pLwdCol = getCol(COLUMNS.LAST_WORKING_DAY);
                const pStatusCol = Object.keys(prevData).find((k) => k.toUpperCase() === COLUMNS.STATUS);
                const dNameCol = getCol(COLUMNS.DRIVER_NAME);
                const dMobCol = getCol(COLUMNS.MOBILE);
                const dStartCol = getCol(COLUMNS.DRIVER_START_DATE) || getCol('DRIVER START DATE');

                if (pLwdCol && (!prevData[pLwdCol] || String(prevData[pLwdCol]).trim() === '')) {
                    let autoLwdVal = '';
                    if (newWorkStartStr) {
                        const p = String(newWorkStartStr)
                            .trim()
                            .split(/[\/\- \.]/);
                        const mNames = [
                            'JAN',
                            'FEB',
                            'MAR',
                            'APR',
                            'MAY',
                            'JUN',
                            'JUL',
                            'AUG',
                            'SEP',
                            'OCT',
                            'NOV',
                            'DEC',
                        ];
                        if (p.length === 3) {
                            let d = parseInt(p[0], 10),
                                m = mNames.indexOf(p[1].toUpperCase().substring(0, 3)),
                                y = p[2].length === 2 ? 2000 + parseInt(p[2], 10) : parseInt(p[2], 10);
                            if (!isNaN(d) && m !== -1 && !isNaN(y)) {
                                let dObj = new Date(y, m, d);
                                dObj.setDate(dObj.getDate() - 1);
                                const months = [
                                    'Jan',
                                    'Feb',
                                    'Mar',
                                    'Apr',
                                    'May',
                                    'Jun',
                                    'Jul',
                                    'Aug',
                                    'Sep',
                                    'Oct',
                                    'Nov',
                                    'Dec',
                                ];
                                autoLwdVal = `${String(dObj.getDate()).padStart(2, '0')}-${months[dObj.getMonth()]}-${dObj.getFullYear()}`;
                            }
                        }
                    }

                    if (autoLwdVal) {
                        const patch = {};
                        prevData[pLwdCol] = autoLwdVal;
                        patch[pLwdCol] = autoLwdVal;

                        if (pStatusCol) {
                            prevData[pStatusCol] = 'Released';
                            patch[pStatusCol] = 'Released';
                        }

                        if (prevData[dNameCol] && String(prevData[dNameCol]).trim() !== '') {
                            if (!prevData.driver_history) prevData.driver_history = [];
                            prevData.driver_history.push({
                                id: Date.now().toString(36) + Math.random().toString(36).substr(2, 5),
                                name: prevData[dNameCol],
                                mob: prevData[dMobCol] || '',
                                start: dStartCol && prevData[dStartCol] ? prevData[dStartCol] : 'IDK',
                                end: autoLwdVal,
                                updated_by: 'System',
                            });
                            patch.driver_history = prevData.driver_history;
                            prevData[dNameCol] = '';
                            prevData[dMobCol] = '';
                            patch[dNameCol] = '';
                            patch[dMobCol] = '';
                            if (dStartCol) {
                                prevData[dStartCol] = '';
                                patch[dStartCol] = '';
                            }
                        }

                        let calcUpdates = calculateDependentFields(prevData);
                        Object.assign(prevData, calcUpdates);
                        Object.assign(patch, calcUpdates);

                        await dbClient.query(
                            `UPDATE erp_records
                             SET record_data = COALESCE(record_data, '{}'::jsonb) || $1::jsonb,
                                 updated_at = CURRENT_TIMESTAMP
                             WHERE id = $2`,
                            [JSON.stringify(patch), prevId],
                        );
                    }
                }
            }
        } catch (e) {
            console.error('Auto Close Previous Record Error:', e);
        }
    }

    // Atomic server-side SN generator (prevents duplicate SN when 2+ users add at the same time)
    const ADD_ROW_SN_LOCK_KEY = 98451234;
    async function getNextGlobalSN(dbClient) {
        await dbClient.query('SELECT pg_advisory_xact_lock($1)', [ADD_ROW_SN_LOCK_KEY]);
        const snRes = await dbClient.query('SELECT COALESCE(MAX(sn), 0) + 1 AS next_sn FROM erp_records');
        return parseInt(snRes.rows[0].next_sn, 10) || 1;
    }

    function normalizeCompareVal(val) {
        return val !== undefined && val !== null ? String(val).trim() : '';
    }

    // Prevents double entry if the same request is sent twice (double-click / network retry)
    const recentAddRequestIds = new Map();
    setInterval(() => {
        const cutoff = Date.now() - 5 * 60 * 1000;
        for (const [reqId, entry] of recentAddRequestIds.entries()) {
            if (entry.time < cutoff) recentAddRequestIds.delete(reqId);
        }
    }, 60000);

    function handleError(res, error, role, context = 'Error') {
        console.error(`[${context}]`, error);
        const message =
            role === 'Super Admin'
                ? error.message
                : 'A secure server error occurred. Please contact the administrator.';
        return res.json({ success: false, message });
    }

    // ==========================================
    // 🚀 API ROUTES (Memory-Optimized)
    // ==========================================

    // 🟢 NEW CODE: Add Column
    router.post('/add-column', verifyToken, async (req, res) => {
        try {
            if (req.user.role !== 'Super Admin') {
                return res.json({
                    success: false,
                    message: 'Super Admin Access Required.',
                });
            }
            const { colName, colType } = req.body;
            if (!colName) return res.json({ success: false, message: 'Column name required.' });

            // നിലവിൽ ആ പേരിൽ ഒരു കോളം ഉണ്ടോയെന്ന് നോക്കുക
            const checkRes = await pool.query(
                'SELECT id FROM erp_headers WHERE header_name = $1 AND deleted_at IS NULL',
                [colName],
            );
            if (checkRes.rows.length > 0) {
                return res.json({ success: false, message: 'Column already exists.' });
            }

            // ഏറ്റവും വലിയ col_order കണ്ടുപിടിക്കുക
            const orderRes = await pool.query('SELECT MAX(col_order) as max_order FROM erp_headers');
            let nextOrder = (orderRes.rows[0].max_order || 0) + 1;

            // പുതിയ കോളം ടേബിളിൽ ചേർക്കുക
            await pool.query('INSERT INTO erp_headers (header_name, col_type, col_order) VALUES ($1, $2, $3)', [
                colName,
                colType || 'varchar',
                nextOrder,
            ]);

            // ആക്ടിവിറ്റി ലോഗ് ചെയ്യുക
            await pool.query("INSERT INTO activity_logs (username, action, details) VALUES ($1, 'ADD_COLUMN', $2)", [
                req.user.username,
                JSON.stringify({ colName: colName }),
            ]);

            res.json({ success: true, message: 'Column added successfully.' });
        } catch (error) {
            handleError(res, error, req.user.role, 'ADD_COLUMN');
        }
    });

    // 🟢 NEW CODE: Add Column Relative (Right/Left)
    router.post('/add-column-relative', verifyToken, async (req, res) => {
        try {
            if (req.user.role !== 'Super Admin') {
                return res.json({
                    success: false,
                    message: 'Super Admin Access Required.',
                });
            }
            const { colName, relativeTo, position, colType } = req.body;
            if (!colName || !relativeTo) return res.json({ success: false, message: 'Missing data.' });

            // നിലവിൽ ആ പേരിൽ ഒരു കോളം ഉണ്ടോയെന്ന് നോക്കുക
            const checkRes = await pool.query(
                'SELECT id FROM erp_headers WHERE header_name = $1 AND deleted_at IS NULL',
                [colName],
            );
            if (checkRes.rows.length > 0) {
                return res.json({ success: false, message: 'Column already exists.' });
            }

            // relativeTo കോളത്തിന്റെ ഓർഡർ കണ്ടുപിടിക്കുക
            const targetRes = await pool.query(
                'SELECT col_order FROM erp_headers WHERE header_name = $1 AND deleted_at IS NULL',
                [relativeTo],
            );

            if (targetRes.rows.length === 0) {
                return res.json({
                    success: false,
                    message: 'Target column not found.',
                });
            }

            let targetOrder = targetRes.rows[0].col_order;
            let newOrder = position === 'left' ? targetOrder : targetOrder + 1;

            // ബാക്കിയുള്ള കോളങ്ങളുടെ ഓർഡർ അഡ്ജസ്റ്റ് ചെയ്യുക
            await pool.query(
                'UPDATE erp_headers SET col_order = col_order + 1 WHERE col_order >= $1 AND deleted_at IS NULL',
                [newOrder],
            );

            // പുതിയ കോളം ടേബിളിൽ ചേർക്കുക
            await pool.query('INSERT INTO erp_headers (header_name, col_type, col_order) VALUES ($1, $2, $3)', [
                colName,
                colType || 'varchar',
                newOrder,
            ]);

            // ആക്ടിവിറ്റി ലോഗ് ചെയ്യുക
            await pool.query(
                "INSERT INTO activity_logs (username, action, details) VALUES ($1, 'ADD_COLUMN_RELATIVE', $2)",
                [
                    req.user.username,
                    JSON.stringify({
                        colName: colName,
                        relativeTo: relativeTo,
                        position: position,
                    }),
                ],
            );

            res.json({ success: true, message: 'Column added successfully.' });
        } catch (error) {
            handleError(res, error, req.user.role, 'ADD_COLUMN_RELATIVE');
        }
    });

    // 🟢 LIGHTWEIGHT VERSION CHECK + LIVE USER PRESENCE (Zero Server Load)
    router.get('/master-data-version', verifyToken, async (req, res) => {
        try {
            const { username, role, site } = req.user;

            // 1. Current user-nte last_seen update cheyyunnu
            await pool.query(
                `INSERT INTO active_users (username, last_seen) VALUES ($1, CURRENT_TIMESTAMP) 
         ON CONFLICT (username) DO UPDATE SET last_seen = CURRENT_TIMESTAMP`,
                [username],
            );

            // 2. Kazhinja 45 seconds-il active aaya ella users-neyum edukkunnu
            const activeRes = await pool.query(
                `SELECT username FROM active_users WHERE last_seen > NOW() - INTERVAL '45 seconds'`,
            );
            const activeUsersList = activeRes.rows.map((r) => r.username);

            let filterQuery = 'deleted_at IS NULL';
            let params = [];
            if (role !== 'Admin' && role !== 'Super Admin' && role !== 'Viewer') {
                filterQuery += " AND TRIM(LOWER(COALESCE(record_data->>'Site', site, ''))) = TRIM(LOWER($1))";
                params.push(site);
            }

            // 3. Fast, safe version aggregation (separate queries — zero correlated subquery bug)
            const [verRes, hdrVerRes] = await Promise.all([
                pool.query(
                    `SELECT
                       COUNT(*) AS row_count,
                       COALESCE(TO_CHAR(MAX(updated_at), 'YYYY-MM-DD"T"HH24:MI:SS.US'), '0') AS last_row_update
                     FROM erp_records
                     WHERE ${filterQuery}`,
                    params,
                ),
                pool.query(
                    `SELECT
                       COUNT(*) AS hdr_count,
                       COALESCE(
                         MD5(STRING_AGG(
                           CONCAT_WS('|', header_name, COALESCE(col_order::text, ''), COALESCE(is_locked::text, ''), COALESCE(alignment, ''), COALESCE(col_type, ''), COALESCE(col_width, '')),
                           ',' ORDER BY col_order ASC, header_name ASC
                         )),
                         '0'
                       ) AS hdr_hash
                     FROM erp_headers
                     WHERE deleted_at IS NULL`,
                ),
            ]);

            const r = verRes.rows[0];
            const h = hdrVerRes.rows[0];
            const versionSignature = `${r.row_count}_${r.last_row_update}_${h.hdr_count}_${h.hdr_hash}`;

            res.json({
                success: true,
                version: versionSignature,
                activeUsers: activeUsersList,
            });
        } catch (error) {
            res.json({ success: false, version: null, activeUsers: [] });
        }
    });

    router.post('/get-master-data', verifyToken, async (req, res) => {
        try {
            const { username, role, site } = req.user;

            await pool.query(
                `INSERT INTO active_users (username, last_seen) VALUES ($1, CURRENT_TIMESTAMP) 
         ON CONFLICT (username) DO UPDATE SET last_seen = CURRENT_TIMESTAMP`,
                [username],
            );

            // Fetch users active in the last 45 seconds
            const activeRes = await pool.query(
                `SELECT username FROM active_users WHERE last_seen > NOW() - INTERVAL '45 seconds'`,
            );
            const activeUsersList = activeRes.rows.map((r) => r.username);

            const headerResult = await pool.query(
                `SELECT header_name, is_locked, alignment, col_type, col_width FROM erp_headers WHERE deleted_at IS NULL ORDER BY col_order ASC`,
            );
            let headers = headerResult.rows.map((h) => h.header_name);
            let lockedCols = headerResult.rows.filter((h) => h.is_locked).map((h) => h.header_name);
            let alignments = headerResult.rows.map((h) => ({
                name: h.header_name,
                align: h.alignment,
            }));
            let colTypes = headerResult.rows.map((h) => ({
                name: h.header_name,
                type: h.col_type || 'varchar',
            }));
            let colWidths = headerResult.rows.map((h) => ({
                name: h.header_name,
                width: h.col_width || '100px',
            }));

            let query = `
        SELECT * FROM erp_records WHERE deleted_at IS NULL
        ORDER BY COALESCE(record_data->>'Site', '') ASC, COALESCE(record_data->>'Company', '') ASC, COALESCE(record_data->>'If Sub', '') ASC, 
        CASE LOWER(TRIM(record_data->>'Status')) WHEN 'mobilizing' THEN 1 WHEN 'running' THEN 2 WHEN 'replaced' THEN 3 WHEN 'released' THEN 4 ELSE 5 END ASC, sn ASC
      `;
            let params = [];
            if (role !== 'Admin' && role !== 'Super Admin' && role !== 'Viewer') {
                query = `
          SELECT * FROM erp_records WHERE TRIM(LOWER(COALESCE(record_data->>'Site', site, ''))) = TRIM(LOWER($1)) AND deleted_at IS NULL
          ORDER BY COALESCE(record_data->>'Site', '') ASC, COALESCE(record_data->>'Company', '') ASC, COALESCE(record_data->>'If Sub', '') ASC, 
          CASE LOWER(TRIM(record_data->>'Status')) WHEN 'mobilizing' THEN 1 WHEN 'running' THEN 2 WHEN 'replaced' THEN 3 WHEN 'released' THEN 4 ELSE 5 END ASC, sn ASC
        `;
                params = [site];
            }

            const dataResult = await pool.query(query, params);
            let rows = [];
            dataResult.rows.forEach((dbRow) => {
                let rowArray = [];
                headers.forEach((h) => {
                    let val = dbRow.record_data[h];
                    if (val === undefined || val === null || String(val).trim() === '') {
                        // Case-insensitive fallback if exact case is missing or empty
                        let foundKey = Object.keys(dbRow.record_data).find(
                            (k) =>
                                k.replace(/\s+/g, '').toUpperCase() === h.replace(/\s+/g, '').toUpperCase() &&
                                dbRow.record_data[k] !== undefined &&
                                dbRow.record_data[k] !== null &&
                                String(dbRow.record_data[k]).trim() !== '',
                        );
                        if (foundKey) val = dbRow.record_data[foundKey];
                    }
                    rowArray.push(val !== undefined && val !== null ? val : '');
                });
                rowArray.push(dbRow.id);
                rows.push(rowArray);
            });

            // 🟢 FIX: Get global max SN regardless of user role or site filter
            const snResult = await pool.query('SELECT MAX(sn) as max_sn FROM erp_records');
            let globalNextSN = (snResult.rows[0].max_sn || 0) + 1;

            // Match /master-data-version signature exactly (separate queries — no subquery error)
            let verFilter = 'deleted_at IS NULL';
            let verParams = [];
            if (role !== 'Admin' && role !== 'Super Admin' && role !== 'Viewer') {
                verFilter += " AND TRIM(LOWER(COALESCE(record_data->>'Site', site, ''))) = TRIM(LOWER($1))";
                verParams = [site];
            }
            const [verRes, hdrVerRes] = await Promise.all([
                pool.query(
                    `SELECT
                       COUNT(*) AS row_count,
                       COALESCE(TO_CHAR(MAX(updated_at), 'YYYY-MM-DD"T"HH24:MI:SS.US'), '0') AS last_row_update
                     FROM erp_records
                     WHERE ${verFilter}`,
                    verParams,
                ),
                pool.query(
                    `SELECT
                       COUNT(*) AS hdr_count,
                       COALESCE(
                         MD5(STRING_AGG(
                           CONCAT_WS('|', header_name, COALESCE(col_order::text, ''), COALESCE(is_locked::text, ''), COALESCE(alignment, ''), COALESCE(col_type, ''), COALESCE(col_width, '')),
                           ',' ORDER BY col_order ASC, header_name ASC
                         )),
                         '0'
                       ) AS hdr_hash
                     FROM erp_headers
                     WHERE deleted_at IS NULL`,
                ),
            ]);
            const vr = verRes.rows[0];
            const vh = hdrVerRes.rows[0];
            const versionSignature = `${vr.row_count}_${vr.last_row_update}_${vh.hdr_count}_${vh.hdr_hash}`;

            res.json({
                success: true,
                headers,
                lockedCols,
                alignments,
                colTypes,
                colWidths,
                rows,
                nextSN: globalNextSN,
                version: versionSignature,
                activeUsers: activeUsersList,
            });
        } catch (error) {
            handleError(res, error, req.user.role, 'GET_MASTER_DATA');
        }
    });

    // Master Database issue-audit screen. Returns the same role-scoped records as
    // the main grid, including the hidden JSONB review metadata.
    router.get('/mdb-issues', verifyToken, async (req, res) => {
        try {
            const { role, site } = req.user;
            let query = `
        SELECT id, sn, plate_number, site, record_data
        FROM erp_records
        WHERE deleted_at IS NULL
        ORDER BY sn ASC
      `;
            let params = [];

            if (role !== 'Admin' && role !== 'Super Admin' && role !== 'Viewer') {
                query = `
          SELECT id, sn, plate_number, site, record_data
          FROM erp_records
          WHERE deleted_at IS NULL
            AND TRIM(LOWER(COALESCE(record_data->>'Site', site, ''))) = TRIM(LOWER($1))
          ORDER BY sn ASC
        `;
                params = [site];
            }

            const result = await pool.query(query, params);
            res.json({
                success: true,
                records: result.rows.map((row) => ({
                    id: row.id,
                    sn: row.sn,
                    plate_number: row.plate_number || '',
                    site: row.site || '',
                    record_data: row.record_data || {},
                })),
            });
        } catch (error) {
            handleError(res, error, req.user.role, 'GET_MDB_ISSUES');
        }
    });

    router.post('/mdb-issues/review', verifyToken, async (req, res) => {
        try {
            if (req.user.role === 'Viewer') {
                return res.status(403).json({
                    success: false,
                    message: 'Viewers cannot update issue reviews.',
                });
            }

            const recordId = Number.parseInt(req.body.recordId, 10);
            const issueKey = String(req.body.issueKey || '').trim();
            const allowedIssueKeys = new Set(['work_start_gap', 'plate_owner_conflict', 'owner_mobile_conflict']);
            const remark = String(req.body.remark || '')
                .trim()
                .slice(0, 2000);
            const review = {
                cleared: Boolean(req.body.cleared),
                remark,
                updatedBy: req.user.username,
                updatedAt: new Date().toISOString(),
            };
            const canReviewAllSites = req.user.role === 'Admin' || req.user.role === 'Super Admin';

            if (!Number.isInteger(recordId) || recordId <= 0 || !allowedIssueKeys.has(issueKey)) {
                return res.status(400).json({
                    success: false,
                    message: 'Invalid issue review data.',
                });
            }

            const result = await pool.query(
                `UPDATE erp_records
         SET record_data = jsonb_set(
           COALESCE(record_data, '{}'::jsonb),
           '{_MDB_ISSUE_REVIEWS}',
           (CASE
             WHEN jsonb_typeof(record_data->'_MDB_ISSUE_REVIEWS') = 'object'
               THEN record_data->'_MDB_ISSUE_REVIEWS'
             ELSE '{}'::jsonb
           END) || jsonb_build_object($1::text, $2::jsonb),
           true
         ),
         updated_at = CURRENT_TIMESTAMP
         WHERE id = $3
           AND deleted_at IS NULL
           AND (
             $4::boolean = true
             OR TRIM(LOWER(COALESCE(record_data->>'Site', site, ''))) = TRIM(LOWER($5))
           )
         RETURNING id`,
                [issueKey, JSON.stringify(review), recordId, canReviewAllSites, req.user.site || ''],
            );

            if (result.rows.length === 0) {
                return res.status(404).json({ success: false, message: 'Record not found.' });
            }

            await pool.query(
                "INSERT INTO activity_logs (username, action, details) VALUES ($1, 'MDB_ISSUE_REVIEW', $2)",
                [req.user.username, JSON.stringify({ recordId, issueKey, cleared: review.cleared })],
            );

            res.json({ success: true, review });
        } catch (error) {
            handleError(res, error, req.user.role, 'SAVE_MDB_ISSUE_REVIEW');
        }
    });

    // ==========================================
    // 🟢 NEW CODE: DYNAMIC COMPANIES LIST API
    // ==========================================
    router.get('/companies-list', verifyToken, async (req, res) => {
        try {
            // erp_records-ലെ record_data-യിൽ നിന്നും നിലവിലുള്ള എല്ലാ കമ്പനികളുടെയും ലിസ്റ്റ് ഡ്യൂപ്ലിക്കേറ്റ് ഇല്ലാതെ എടുക്കുന്നു
            const companyRes = await pool.query(
                `SELECT DISTINCT TRIM(record_data->>'Company') AS company_name 
         FROM erp_records 
         WHERE deleted_at IS NULL 
           AND record_data->>'Company' IS NOT NULL 
           AND TRIM(record_data->>'Company') != '' 
         ORDER BY company_name ASC`,
            );

            let companies = companyRes.rows.map((r) => r.company_name);

            // ഡാറ്റാബേസിൽ റെക്കോർഡുകൾ ഒന്നും ഇല്ലെങ്കിൽ പോലും ഡിഫോൾട്ട് 4 കമ്പനികൾ എപ്പോഴും ലിസ്റ്റിൽ ഉണ്ടാകും
            const defaultCompanies = ['Haka', 'Aljoda', 'Masar Wheels', 'We1'];
            let combinedCompanies = [...new Set([...defaultCompanies, ...companies])];

            res.json({ success: true, companies: combinedCompanies });
        } catch (error) {
            handleError(res, error, req.user.role, 'GET_COMPANIES_LIST');
        }
    });

    router.post('/update-col-width', verifyToken, async (req, res) => {
        try {
            const { colName, width } = req.body;
            await pool.query('UPDATE erp_headers SET col_width = $1 WHERE header_name = $2', [width, colName]);
            res.json({ success: true });
        } catch (error) {
            handleError(res, error, req.user.role, 'UPDATE_COL_WIDTH');
        }
    });

    router.post('/update-cells-batch', verifyToken, async (req, res) => {
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            const { edits, batchAlertMode } = req.body;

            if (req.user.role === 'Viewer') throw new Error('Access Denied: Viewers cannot edit data.');
            if (!Array.isArray(edits) || edits.length === 0) throw new Error('No edits provided.');

            let changeLogs = [];
            let dirRenameChanges = [];
            let conflicts = [];
            let updatedCells = [];
            let liveDeltaCells = [];

            for (let edit of edits) {
                let { dbId, colName, newValue, expectedOldValue } = edit;
                if (String(colName).trim().toUpperCase() === COLUMNS.PLATE_NUMBER) {
                    newValue = formatPlateNumber(newValue);
                }

                const recordRes = await client.query(
                    'SELECT sn, plate_number, record_data FROM erp_records WHERE id = $1 AND deleted_at IS NULL FOR UPDATE',
                    [dbId],
                );
                if (recordRes.rows.length === 0) continue;

                let currentData = recordRes.rows[0].record_data || {};
                let recordSn = recordRes.rows[0].sn || currentData['SN'] || 'N/A';

                // 🟢 FIX 1: Case-insensitive key lookup (no false conflict, no duplicate JSONB keys)
                const dbKey = resolveDataKey(currentData, colName);
                let rawOldVal = normalizeCompareVal(currentData[dbKey]);
                let rawNewVal = normalizeCompareVal(newValue);

                // 🟢 FIX 2: പ്ലേറ്റ് നമ്പർ കൃത്യമായി കിട്ടാൻ DB കോളവും ഒപ്പം ഫ്രണ്ട്-എൻഡിൽ നിന്ന് വരുന്ന പ്ലേറ്റ് നമ്പറും ചെക്ക് ചെയ്യുന്നു
                let plateNo =
                    edit.plate ||
                    recordRes.rows[0].plate_number ||
                    currentData[COLUMNS.PLATE_NUMBER] ||
                    currentData['PLATE NUMBER'] ||
                    currentData['Plate Number'] ||
                    'N/A';

                // Optimistic Concurrency Control: never silently overwrite another user's newer edit
                if (expectedOldValue !== undefined) {
                    const expectedNorm = normalizeCompareVal(expectedOldValue);
                    if (rawOldVal !== expectedNorm && rawOldVal !== rawNewVal) {
                        conflicts.push({
                            dbId,
                            sn: recordSn,
                            plate: plateNo,
                            colName,
                            expectedOldValue: expectedNorm,
                            currentDbValue: rawOldVal,
                            attemptedValue: rawNewVal,
                        });
                        continue;
                    }
                }

                // 🟢 FIX 3: കൃത്യമായ മാറ്റം ഉണ്ടെങ്കിൽ മാത്രം ലോഗിൽ ചേർക്കുന്നു
                if (rawOldVal !== rawNewVal) {
                    changeLogs.push({
                        dbId: dbId,
                        sn: recordSn,
                        plate: plateNo,
                        colName: colName,
                        oldVal: rawOldVal !== '' ? rawOldVal : '(Blank)',
                        newVal: rawNewVal !== '' ? rawNewVal : '(Blank)',
                    });
                }

                let payload = { [dbKey]: newValue };
                let simulatedRow = { ...currentData, ...payload };

                const colNormEdit = String(colName || '')
                    .replace(/[^A-Z0-9]/gi, '')
                    .toUpperCase();

                if (rawOldVal !== rawNewVal && rawOldVal !== '') {
                    const ownerColKey = findDataKey(currentData, ['OWNERNAME', 'OWNER'], 'OWNER NAME');
                    const compColKey = findDataKey(currentData, ['COMPANY'], 'Company');
                    const siteColKey = findDataKey(currentData, ['SITE', 'SITENAME'], 'Site');
                    if (['PLATENUMBER', 'PLATENO'].includes(colNormEdit)) {
                        dirRenameChanges.push({ type: 'plate', old_val: rawOldVal, new_val: rawNewVal });
                    } else if (['OWNER', 'OWNERNAME'].includes(colNormEdit)) {
                        dirRenameChanges.push({ type: 'owner', old_val: rawOldVal, new_val: rawNewVal });
                    } else if (colNormEdit === 'COMPANY') {
                        dirRenameChanges.push({
                            type: 'company',
                            old_val: rawOldVal,
                            new_val: rawNewVal,
                            owner_val: String(currentData[ownerColKey] || '').trim(),
                            site_val: String(currentData[siteColKey] || '').trim(),
                        });
                    } else if (['SITE', 'SITENAME'].includes(colNormEdit)) {
                        dirRenameChanges.push({
                            type: 'site',
                            old_val: rawOldVal,
                            new_val: rawNewVal,
                            owner_val: String(currentData[ownerColKey] || '').trim(),
                            company_val: String(currentData[compColKey] || '').trim(),
                        });
                    }
                }

                if (['SITE', 'SITENAME', 'OWNER', 'OWNERNAME'].includes(colNormEdit)) {
                    const syncedFields = await syncProjectAndOwnerFields(client, simulatedRow, {
                        syncSite: ['SITE', 'SITENAME'].includes(colNormEdit),
                        syncOwner: ['OWNER', 'OWNERNAME'].includes(colNormEdit),
                    });
                    Object.assign(payload, syncedFields);
                }

                let calculatedUpdates = calculateDependentFields(simulatedRow);
                Object.assign(payload, calculatedUpdates);

                await client.query(
                    `UPDATE erp_records SET record_data = COALESCE(record_data, '{}'::jsonb) || $1::jsonb, plate_number = COALESCE(($1::jsonb->>'${COLUMNS.PLATE_NUMBER}'), ($1::jsonb->>'Plate Number'), plate_number), site = COALESCE(($1::jsonb->>'${COLUMNS.SITE}'), ($1::jsonb->>'Site'), site), updated_at = CURRENT_TIMESTAMP WHERE id = $2 AND deleted_at IS NULL`,
                    [JSON.stringify(payload), dbId],
                );
                updatedCells.push({ dbId, colName, newValue });
                for (const [k, v] of Object.entries(payload)) {
                    liveDeltaCells.push({
                        dbId: String(dbId),
                        colName: k,
                        newValue: v !== undefined && v !== null ? String(v) : '',
                    });
                }
            }

            if (changeLogs.length > 0) {
                await client.query(
                    "INSERT INTO activity_logs (username, action, details) VALUES ($1, 'BATCH_UPDATE', $2)",
                    [req.user.username, JSON.stringify({ count: updatedCells.length, changes: changeLogs })],
                );
            }

            await client.query('COMMIT');
            if (liveDeltaCells.length > 0) {
                notifyMasterDbLive('cells_updated', {
                    by: req.user.username,
                    cells: liveDeltaCells,
                });
            }
            if (dirRenameChanges.length > 0) notifyCustomerDirectoryRename(dirRenameChanges);

            // 🟢 ISOLATED CHECK: Batch Timer ON aanenkil buffer-lekk, allengil Fire-and-forget live alert (Zero UI Lag)
            if (changeLogs.length > 0) {
                if (batchAlertMode || userBatchAlertBuffers[req.user.username]?.active) {
                    addChangesToBatchBuffer(req.user.username, changeLogs);
                } else {
                    sendLiveTelegramAlert(req.user.username, changeLogs).catch((err) =>
                        console.error('Background Telegram Error:', err.message),
                    );
                }
            }

            res.json({ success: true, updatedCells, conflicts });
        } catch (error) {
            await client.query('ROLLBACK');
            handleError(res, error, req.user.role, 'BATCH_UPDATE');
        } finally {
            client.release();
        }
    });

    // 🟢 DELETE ROW (SOFT DELETE)
    router.post('/delete-row', verifyToken, async (req, res) => {
        try {
            if (req.user.role !== 'Super Admin' && req.user.role !== 'Admin') {
                return res.json({ success: false, message: 'Access Denied.' });
            }
            const { dbId } = req.body;

            const recordRes = await pool.query('SELECT plate_number FROM erp_records WHERE id = $1', [dbId]);
            let plate = recordRes.rows.length > 0 ? recordRes.rows[0].plate_number : 'Unknown';

            await pool.query('UPDATE erp_records SET deleted_at = CURRENT_TIMESTAMP WHERE id = $1', [dbId]);
            notifyMasterDbLive('row_deleted', { by: req.user.username, id: String(dbId) });

            await pool.query("INSERT INTO activity_logs (username, action, details) VALUES ($1, 'DELETE_ROW', $2)", [
                req.user.username,
                JSON.stringify({ dbId, plate }),
            ]);

            await sendActivityTelegramMessage(
                `🗑️ <b>ROW DELETED (To Recycle Bin)</b>\n\n<b>Plate:</b> ${plate}\n<b>Deleted by:</b> @${req.user.username}`,
            );

            res.json({ success: true, message: 'Row moved to recycle bin.' });
        } catch (error) {
            handleError(res, error, req.user.role, 'DELETE_ROW');
        }
    });

    router.post('/add-row', verifyToken, async (req, res) => {
        const client = await pool.connect();
        try {
            if (req.user.role === 'Viewer') throw new Error('Viewers cannot add rows.');
            let { rowDataObj, clientRequestId } = req.body;
            if (!rowDataObj || typeof rowDataObj !== 'object') {
                throw new Error('Invalid row data.');
            }

            // Idempotency check: ignore duplicate submission from double-click / retry
            if (clientRequestId) {
                const reqKey = `${req.user.username}:${clientRequestId}`;
                const prev = recentAddRequestIds.get(reqKey);
                if (prev) {
                    return res.json({ success: true, duplicate: true, id: prev.id, sn: prev.sn });
                }
            }

            await client.query('BEGIN');

            const getColName = (matchStr) =>
                Object.keys(rowDataObj).find((k) =>
                    k.replace(/\s+/g, '').toUpperCase().includes(matchStr.replace(/\s+/g, '').toUpperCase()),
                );

            let snCol = getColName('SN') || COLUMNS.SN;
            let plateCol = getColName('PLATENUMBER') || getColName('PLATENO');
            let siteCol = getColName('SITE');

            // Always assign unique SN atomically on the server (never trust client SN)
            let sn = await getNextGlobalSN(client);
            rowDataObj[snCol] = String(sn);

            let plate = formatPlateNumber((plateCol ? rowDataObj[plateCol] : rowDataObj[COLUMNS.PLATE_NUMBER]) || '');
            let site = (siteCol ? rowDataObj[siteCol] : rowDataObj[COLUMNS.SITE]) || '';

            let calculatedUpdates = calculateDependentFields(rowDataObj);
            Object.assign(rowDataObj, calculatedUpdates);

            let wsColNew = getColName(COLUMNS.WORK_START);
            let wsValNew = wsColNew ? rowDataObj[wsColNew] : null;

            // 🟢 FIX 1: WORK START ഉണ്ടെങ്കിൽ DRIVER START DATE-ലേക്കും അസൈൻ ചെയ്യുന്നു
            let drvStartCol = getColName(COLUMNS.DRIVER_START_DATE) || getColName('DRIVER START DATE');
            if (drvStartCol) {
                if (!rowDataObj[drvStartCol] || String(rowDataObj[drvStartCol]).trim() === '') {
                    if (wsValNew && String(wsValNew).trim() !== '') {
                        rowDataObj[drvStartCol] = wsValNew;
                    }
                }
            }

            await autoClosePreviousRecord(client, plate, wsValNew);

            await syncProjectAndOwnerFields(client, rowDataObj, {
                syncSite: true,
                syncOwner: true,
            });

            const insertRes = await client.query(
                'INSERT INTO erp_records (sn, plate_number, site, record_data) VALUES ($1, $2, $3, $4) RETURNING id',
                [sn, plate, site, rowDataObj],
            );
            const insertedId = insertRes.rows[0].id;

            await client.query("INSERT INTO activity_logs (username, action, details) VALUES ($1, 'ADD_ROW', $2)", [
                req.user.username,
                JSON.stringify({ id: insertedId, sn: sn, plate: plate, site: site }),
            ]);

            await client.query('COMMIT');
            notifyMasterDbLive('row_added', { by: req.user.username, id: insertedId, sn, site });

            if (clientRequestId) {
                recentAddRequestIds.set(`${req.user.username}:${clientRequestId}`, {
                    id: insertedId,
                    sn,
                    time: Date.now(),
                });
            }

            notifyCustomerDirectorySync();

            // 🟢 തീയതികളും എക്സ്പയറി അലർട്ടുകളും ഉൾപ്പെടുത്തിക്കൊണ്ടുള്ള ടെലിഗ്രാം മെസ്സേജ് നിർമ്മാണം
            const timeStr = new Date().toLocaleTimeString('en-IN', {
                timeZone: 'Asia/Kolkata',
                hour: '2-digit',
                minute: '2-digit',
                second: '2-digit',
                hour12: true,
            });

            let alertDetails = [
                `🚚 <b>PLATE NO:</b> [ <code>${plate || 'N/A'}</code> ]`,
                `📍 <b>Site:</b> ${site || 'N/A'}`,
            ];

            let compCol = getColName('COMPANY');
            if (compCol && rowDataObj[compCol]) alertDetails.push(`🏢 <b>Company:</b> ${rowDataObj[compCol]}`);

            let custCol = getColName('CUSTOMER');
            if (custCol && rowDataObj[custCol]) alertDetails.push(`🤝 <b>Customer:</b> ${rowDataObj[custCol]}`);

            let statusCol = getColName('STATUS');
            if (statusCol && rowDataObj[statusCol]) alertDetails.push(`⚡ <b>Status:</b> ${rowDataObj[statusCol]}`);

            let drvCol = getColName('DRIVERNAME');
            let mobCol = getColName('MOBILE');
            if (drvCol && rowDataObj[drvCol]) {
                alertDetails.push(
                    `👤 <b>Driver:</b> ${rowDataObj[drvCol]} ${mobCol && rowDataObj[mobCol] ? `(${rowDataObj[mobCol]})` : ''}`,
                );
            }

            // തീയതികളും എക്സ്പയറി അലർട്ടുകളും കണ്ടെത്തുന്നു
            let dateAlerts = [];
            if (wsColNew && rowDataObj[wsColNew]) dateAlerts.push(`📅 <b>Work Start:</b> ${rowDataObj[wsColNew]}`);

            let mobReachedCol = getColName('EQUIPMENTREACHEDATSITE');
            if (mobReachedCol && rowDataObj[mobReachedCol])
                dateAlerts.push(`🚛 <b>Mobilization:</b> ${rowDataObj[mobReachedCol]}`);

            let iqamaExpCol = getColName('IQAMAEXPIREDATE') || getColName('IQAMAEXPIRE');
            if (iqamaExpCol && rowDataObj[iqamaExpCol])
                dateAlerts.push(`🪪 <b>Iqama Expire:</b> <code>${rowDataObj[iqamaExpCol]}</code>`);

            let licExpCol =
                getColName('LICENSEEXPIREDATE') || getColName('LICENCEEXPIREDATE') || getColName('LICENSEEXPIRE');
            if (licExpCol && rowDataObj[licExpCol])
                dateAlerts.push(`💳 <b>License Expire:</b> <code>${rowDataObj[licExpCol]}</code>`);

            let insExpCol = getColName('EQINSURAN');
            if (insExpCol && rowDataObj[insExpCol])
                dateAlerts.push(`🛡️ <b>Insurance Expire:</b> <code>${rowDataObj[insExpCol]}</code>`);

            let fahsExpCol = getColName('FAHSMVPI');
            if (fahsExpCol && rowDataObj[fahsExpCol])
                dateAlerts.push(`🔍 <b>Fahs MVPI Expire:</b> <code>${rowDataObj[fahsExpCol]}</code>`);

            if (dateAlerts.length > 0) {
                alertDetails.push(
                    `-----------------------------------\n<b>📌 DATE & EXPIRY DETAILS:</b>\n` + dateAlerts.join('\n'),
                );
            }

            const telegramMsg =
                `➕ <b>NEW VEHICLE / ENTRY ADDED</b>\n\n` +
                `👤 <b>Added By:</b> @${req.user.username}\n` +
                `⏰ <b>Time:</b> ${timeStr}\n` +
                `-----------------------------------\n` +
                alertDetails.join('\n');

            await sendActivityTelegramMessage(telegramMsg).catch((e) => console.error('Telegram Error:', e));

            res.json({ success: true, id: insertedId, sn });
        } catch (error) {
            await client.query('ROLLBACK').catch(() => {});
            handleError(res, error, req.user.role, 'ADD_ROW');
        } finally {
            client.release();
        }
    });

    // 🟢 NEW CODE: BATCH ADD ROWS ON EXCEL PASTE OVERFLOW
    router.post('/add-rows-batch', verifyToken, async (req, res) => {
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            if (req.user.role === 'Viewer') {
                throw new Error('Viewers cannot add rows.');
            }
            let { newRows } = req.body;
            if (!Array.isArray(newRows) || newRows.length === 0) {
                throw new Error('No rows provided.');
            }

            let nextBatchSN = await getNextGlobalSN(client);
            for (let rowObj of newRows) {
                let sn = nextBatchSN++;
                rowObj[COLUMNS.SN] = String(sn);
                let plate = formatPlateNumber(rowObj[COLUMNS.PLATE_NUMBER] || '');
                let site = rowObj[COLUMNS.SITE] || '';

                let calculatedUpdates = calculateDependentFields(rowObj);
                Object.assign(rowObj, calculatedUpdates);

                await syncProjectAndOwnerFields(client, rowObj, {
                    syncSite: true,
                    syncOwner: true,
                });

                await client.query(
                    'INSERT INTO erp_records (sn, plate_number, site, record_data) VALUES ($1, $2, $3, $4)',
                    [sn, plate, site, rowObj],
                );
            }

            await client.query(
                "INSERT INTO activity_logs (username, action, details) VALUES ($1, 'BATCH_ADD_ROWS', $2)",
                [req.user.username, JSON.stringify({ count: newRows.length })],
            );
            await client.query('COMMIT');
            notifyMasterDbLive('rows_added', { by: req.user.username, count: newRows.length });
            notifyCustomerDirectorySync();

            await sendActivityTelegramMessage(
                `➕ <b>EXCEL PASTE: ${newRows.length} NEW ROWS ADDED</b>\n<b>Added by:</b> @${req.user.username}`,
            );
            res.json({ success: true });
        } catch (error) {
            await client.query('ROLLBACK');
            handleError(res, error, req.user.role, 'BATCH_ADD_ROWS');
        } finally {
            client.release();
        }
    });

    // ==========================================
    // 🐍 PYTHON ENGINE CONNECTED EXCEL EXPORT
    // ==========================================

    router.post('/export-excel-py', verifyToken, async (req, res) => {
        try {
            const { headers, rows } = req.body;

            // Python FastAPI സർവീസിലേക്ക് ഡാറ്റ നൽകുന്നു
            const pyResponse = await axios.post(
                'http://127.0.0.1:8001/py/export-excel',
                {
                    headers: headers,
                    rows: rows,
                    sheet_name: 'Haka Master Database',
                },
                {
                    responseType: 'arraybuffer', // എക്സൽ ബൈനറി ഡാറ്റ കൈപ്പറ്റാൻ
                    headers: {
                        ...(req.headers.authorization ? { Authorization: req.headers.authorization } : {}),
                    },
                },
            );

            res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
            res.setHeader('Content-Disposition', 'attachment; filename=Master_Database_Export.xlsx');
            res.send(pyResponse.data);
        } catch (error) {
            handleError(res, error, req.user.role, 'PYTHON_EXCEL_EXPORT');
        }
    });

    // ==========================================
    // 🐍 HIGH-SPEED PYTHON BULK UPDATE PROXY
    // ==========================================
    router.post('/update-cells-batch-py', verifyToken, async (req, res) => {
        const client = await pool.connect();
        try {
            if (req.user.role === 'Viewer') {
                return res.json({
                    success: false,
                    message: 'Access Denied: Viewers cannot edit data.',
                });
            }

            const { edits, batchAlertMode } = req.body;
            if (!Array.isArray(edits) || edits.length === 0) {
                return res.json({ success: false, message: 'No edits provided.' });
            }

            let changeLogs = [];
            let dirRenameChanges = [];
            let conflicts = [];
            let updatedCells = [];
            let liveDeltaCells = [];
            const editsByRow = new Map();

            for (let edit of edits) {
                const { dbId } = edit;
                if (!editsByRow.has(dbId)) editsByRow.set(dbId, []);
                editsByRow.get(dbId).push(edit);
            }

            await client.query('BEGIN');

            for (const [dbId, rowEdits] of editsByRow.entries()) {
                const recordRes = await client.query(
                    'SELECT sn, plate_number, record_data FROM erp_records WHERE id = $1 AND deleted_at IS NULL FOR UPDATE',
                    [dbId],
                );
                if (recordRes.rows.length === 0) continue;

                let currentData = recordRes.rows[0].record_data || {};
                let recordSn = recordRes.rows[0].sn || currentData['SN'] || 'N/A';
                let simulatedRow = { ...currentData };
                let rowPatch = {};

                for (const edit of rowEdits) {
                    let { colName, newValue, plate, expectedOldValue } = edit;
                    if (String(colName).trim().toUpperCase() === COLUMNS.PLATE_NUMBER) {
                        newValue = formatPlateNumber(newValue);
                    }
                    const dbKey = resolveDataKey(currentData, colName);
                    let rawOldVal = normalizeCompareVal(currentData[dbKey]);
                    let rawNewVal = normalizeCompareVal(newValue);
                    let plateNo =
                        plate ||
                        recordRes.rows[0].plate_number ||
                        currentData['PLATE NUMBER'] ||
                        currentData['Plate Number'] ||
                        'N/A';

                    // Optimistic Concurrency Control: do not overwrite another user's newer value
                    if (expectedOldValue !== undefined) {
                        const expectedNorm = normalizeCompareVal(expectedOldValue);
                        if (rawOldVal !== expectedNorm && rawOldVal !== rawNewVal) {
                            conflicts.push({
                                dbId,
                                sn: recordSn,
                                plate: plateNo,
                                colName,
                                expectedOldValue: expectedNorm,
                                currentDbValue: rawOldVal,
                                attemptedValue: rawNewVal,
                            });
                            continue;
                        }
                    }

                    rowPatch[dbKey] = newValue;
                    simulatedRow[dbKey] = newValue;
                    updatedCells.push({ dbId, colName, newValue });

                    if (rawOldVal !== rawNewVal) {
                        changeLogs.push({
                            dbId: dbId,
                            sn: recordSn,
                            plate: plateNo,
                            colName: colName,
                            oldVal: rawOldVal !== '' ? rawOldVal : '(Blank)',
                            newVal: rawNewVal !== '' ? rawNewVal : '(Blank)',
                        });

                        const colNormPy = String(colName || '')
                            .replace(/[^A-Z0-9]/gi, '')
                            .toUpperCase();
                        if (rawOldVal !== '') {
                            const ownerColKey = findDataKey(currentData, ['OWNERNAME', 'OWNER'], 'OWNER NAME');
                            const compColKey = findDataKey(currentData, ['COMPANY'], 'Company');
                            const siteColKey = findDataKey(currentData, ['SITE', 'SITENAME'], 'Site');
                            if (['PLATENUMBER', 'PLATENO'].includes(colNormPy)) {
                                dirRenameChanges.push({ type: 'plate', old_val: rawOldVal, new_val: rawNewVal });
                            } else if (['OWNER', 'OWNERNAME'].includes(colNormPy)) {
                                dirRenameChanges.push({ type: 'owner', old_val: rawOldVal, new_val: rawNewVal });
                            } else if (colNormPy === 'COMPANY') {
                                dirRenameChanges.push({
                                    type: 'company',
                                    old_val: rawOldVal,
                                    new_val: rawNewVal,
                                    owner_val: String(currentData[ownerColKey] || '').trim(),
                                    site_val: String(currentData[siteColKey] || '').trim(),
                                });
                            } else if (['SITE', 'SITENAME'].includes(colNormPy)) {
                                dirRenameChanges.push({
                                    type: 'site',
                                    old_val: rawOldVal,
                                    new_val: rawNewVal,
                                    owner_val: String(currentData[ownerColKey] || '').trim(),
                                    company_val: String(currentData[compColKey] || '').trim(),
                                });
                            }
                        }
                    }
                }

                if (Object.keys(rowPatch).length === 0) continue;

                // Sync Project Name / VAT No / CRN when Site or Owner is inline-edited
                const editedNorms = Object.keys(rowPatch).map((k) => k.replace(/[^A-Z0-9]/gi, '').toUpperCase());
                const syncSite = editedNorms.some((n) => ['SITE', 'SITENAME'].includes(n));
                const syncOwner = editedNorms.some((n) => ['OWNER', 'OWNERNAME'].includes(n));
                if (syncSite || syncOwner) {
                    const syncedFields = await syncProjectAndOwnerFields(client, simulatedRow, { syncSite, syncOwner });
                    Object.assign(rowPatch, syncedFields);
                }

                // Calculate dependent fields once against the merged non-conflicting row edits
                let calculatedUpdates = calculateDependentFields(simulatedRow);
                for (let calcCol in calculatedUpdates) {
                    if (calculatedUpdates[calcCol] !== currentData[calcCol]) {
                        rowPatch[calcCol] = calculatedUpdates[calcCol];
                    }
                }

                await client.query(
                    `UPDATE erp_records
                     SET record_data = COALESCE(record_data, '{}'::jsonb) || $1::jsonb,
                         plate_number = COALESCE(($1::jsonb->>'PLATE NUMBER'), ($1::jsonb->>'Plate Number'), plate_number),
                         site = COALESCE(($1::jsonb->>'SITE'), ($1::jsonb->>'Site'), site),
                         updated_at = CURRENT_TIMESTAMP
                     WHERE id = $2 AND deleted_at IS NULL`,
                    [JSON.stringify(rowPatch), dbId],
                );
                for (const [k, v] of Object.entries(rowPatch)) {
                    liveDeltaCells.push({
                        dbId: String(dbId),
                        colName: k,
                        newValue: v !== undefined && v !== null ? String(v) : '',
                    });
                }
            }

            if (changeLogs.length > 0) {
                await client.query(
                    "INSERT INTO activity_logs (username, action, details) VALUES ($1, 'BATCH_UPDATE_PY', $2)",
                    [req.user.username, JSON.stringify({ count: updatedCells.length, changes: changeLogs })],
                );
            }

            await client.query('COMMIT');
            if (liveDeltaCells.length > 0) {
                notifyMasterDbLive('cells_updated', {
                    by: req.user.username,
                    cells: liveDeltaCells,
                });
            }

            // 🟢 ISOLATED CHECK: Batch Timer ON aanenkil buffer-lekk, allengil Fire-and-forget live alert (Zero UI Lag)
            if (changeLogs.length > 0) {
                if (batchAlertMode || userBatchAlertBuffers[req.user.username]?.active) {
                    addChangesToBatchBuffer(req.user.username, changeLogs);
                } else {
                    sendLiveTelegramAlert(req.user.username, changeLogs).catch((err) =>
                        console.error('Background Telegram Error:', err.message),
                    );
                }
            }

            if (dirRenameChanges.length > 0) notifyCustomerDirectoryRename(dirRenameChanges);
            res.json({
                success: true,
                message: `Updated ${updatedCells.length} cell(s).`,
                updatedCells,
                conflicts,
            });
        } catch (error) {
            await client.query('ROLLBACK').catch(() => {});
            handleError(res, error, req.user.role, 'PYTHON_BATCH_UPDATE');
        } finally {
            client.release();
        }
    });

    // ==========================================
    // 🐍 HIGH-SPEED PYTHON BULK IMPORT PROXY
    // ==========================================
    router.post('/admin/import-excel-py', verifyToken, async (req, res) => {
        try {
            if (req.user.role !== 'Super Admin') {
                return res.json({
                    success: false,
                    message: 'Super Admin Access Required.',
                });
            }

            const { fileBase64, importMode } = req.body;
            if (!fileBase64) {
                return res.json({ success: false, message: 'No file data received.' });
            }

            // Forwarding Import request to Python Engine (Port 8001)
            const pyResponse = await axios.post(
                'http://127.0.0.1:8001/py/import-excel',
                {
                    fileBase64: fileBase64,
                    importMode: importMode,
                    username: req.user.username,
                },
                {
                    headers: {
                        ...(req.headers.authorization ? { Authorization: req.headers.authorization } : {}),
                    },
                },
            );

            // Log import activity
            pool.query("INSERT INTO activity_logs (username, action, details) VALUES ($1, 'BULK_IMPORT_PY', $2)", [
                req.user.username,
                JSON.stringify({ mode: importMode }),
            ]).catch((err) => console.error('Log error:', err.message));

            res.json(pyResponse.data);
        } catch (error) {
            handleError(res, error, req.user.role, 'PYTHON_BULK_IMPORT');
        }
    });

    // ==========================================
    // 🚀 DRIVER LOGIC & ONE-TIME MIGRATION APIs
    // ==========================================

    router.post('/admin/migrate-legacy-logs', verifyToken, async (req, res) => {
        try {
            if (req.user.role !== 'Super Admin')
                return res.json({
                    success: false,
                    message: 'Super Admin Access Required.',
                });

            const records = await pool.query('SELECT id, record_data FROM erp_records WHERE deleted_at IS NULL');
            let migratedCount = 0;

            for (let row of records.rows) {
                let data = row.record_data;
                const getCol = (matchStr) =>
                    Object.keys(data).find(
                        (k) => k.replace(/\s+/g, '').toUpperCase() === matchStr.replace(/\s+/g, '').toUpperCase(),
                    ) || matchStr;

                let oldDriverCol = getCol('Old Driver Name');
                let odMobCol = getCol('OD Mob');
                let odEndCol = getCol('OD Wrk End');
                let statusRemarkCol = getCol('Driver Status Remark');

                let oldName = data[oldDriverCol];
                if (oldName && String(oldName).trim() !== '') {
                    if (!data.driver_history) data.driver_history = [];

                    let alreadyExists = data.driver_history.find(
                        (h) => h.name === oldName && h.end === (data[odEndCol] || '01-Jan-1990'),
                    );

                    if (!alreadyExists) {
                        data.driver_history.push({
                            id: Date.now().toString(36) + Math.random().toString(36).substr(2, 5),
                            name: oldName,
                            mob: data[odMobCol] || '',
                            start: 'IDK',
                            end:
                                data[odEndCol] && String(data[odEndCol]).trim() !== '' ? data[odEndCol] : '01-Jan-1990',
                            status_remark: data[statusRemarkCol] || '',
                            updated_by: 'System Migration',
                            timestamp: Date.now(),
                        });

                        await pool.query(
                            `UPDATE erp_records
                             SET record_data = COALESCE(record_data, '{}'::jsonb) || jsonb_build_object('driver_history', $1::jsonb),
                                 updated_at = CURRENT_TIMESTAMP
                             WHERE id = $2`,
                            [JSON.stringify(data.driver_history), row.id],
                        );
                        migratedCount++;
                    }
                }
            }
            res.json({
                success: true,
                message: `Successfully migrated ${migratedCount} legacy records.`,
            });
        } catch (error) {
            handleError(res, error, req.user.role, 'MIGRATE_LEGACY');
        }
    });

    // 🟢 /update-driver API: WORK START ഡേറ്റിൽ തൊടാതെ DRIVER START DATE മാത്രം അപ്‌ഡേറ്റ് ചെയ്യുന്നു
    router.post('/update-driver', verifyToken, async (req, res) => {
        const client = await pool.connect();
        try {
            if (req.user.role === 'Viewer') return res.json({ success: false, message: 'Access Denied.' });

            const {
                dbId,
                plate_number,
                currentDriver,
                currentMob,
                oldWorkStart,
                workEnd,
                newDriver,
                newMob,
                newWorkStart,
                statusRemark,
                currentIqamaNo,
                currentIqamaExp,
                currentLicenceExp,
                iqamaNo,
                iqamaExp,
                licenceExp,
                nationality,
            } = req.body;

            await client.query('BEGIN');
            const recordRes = await client.query('SELECT record_data FROM erp_records WHERE id = $1 FOR UPDATE', [
                dbId,
            ]);
            if (recordRes.rows.length === 0) {
                await client.query('ROLLBACK');
                return res.json({ success: false, message: 'Record not found.' });
            }

            let prevData = recordRes.rows[0].record_data || {};
            let driverHistory = Array.isArray(prevData.driver_history) ? [...prevData.driver_history] : [];
            const patch = {};

            let finalWorkEnd = workEnd && workEnd.trim() !== '' ? workEnd : '01-Jan-1990';

            if (currentDriver && currentDriver.trim() !== '') {
                driverHistory.push({
                    id: Date.now().toString(36) + Math.random().toString(36).substr(2, 5),
                    name: currentDriver,
                    mob: currentMob || '',
                    iqama_no: currentIqamaNo || '',
                    iqama_exp: currentIqamaExp || '',
                    licence_exp: currentLicenceExp || '',
                    start: oldWorkStart || 'IDK',
                    end: finalWorkEnd,
                    status_remark: statusRemark || '',
                    updated_by: req.user.username,
                    timestamp: Date.now(),
                });
                patch.driver_history = driverHistory;
            }

            let latestLog = null;
            if (driverHistory.length > 0) {
                let sortedHistory = [...driverHistory].sort((a, b) => {
                    let timeA = new Date(a.end === '01-Jan-1990' ? 0 : a.end).getTime();
                    let timeB = new Date(b.end === '01-Jan-1990' ? 0 : b.end).getTime();
                    return timeA - timeB;
                });
                latestLog = sortedHistory[sortedHistory.length - 1];
            }

            const getCol = (matchStr) =>
                Object.keys(prevData).find(
                    (k) => k.replace(/\s+/g, '').toUpperCase() === matchStr.replace(/\s+/g, '').toUpperCase(),
                ) || matchStr;

            if (latestLog) {
                patch[getCol('Old Driver Name')] = latestLog.name;
                patch[getCol('OD Mob')] = latestLog.mob;
                patch[getCol('OD Wrk End')] = latestLog.end;
                patch[getCol('Driver Status Remark')] = latestLog.status_remark || '';
            }

            const drvStartCol = getCol('DRIVER START DATE') || 'DRIVER START DATE';

            if (newDriver) {
                patch[getCol('DRIVER NAME')] = newDriver;
                patch[getCol('MOBILE')] = newMob !== undefined ? newMob : '';
                patch[drvStartCol] = newWorkStart || '';

                if (iqamaNo !== undefined) patch[getCol('Iqama Number')] = iqamaNo;
                if (iqamaExp !== undefined) patch[getCol('Iqama Expire Date')] = iqamaExp;
                if (licenceExp !== undefined) patch[getCol('License Expire Date')] = licenceExp;
                if (nationality !== undefined) patch[getCol('Nationality')] = nationality;
            } else {
                patch[getCol('DRIVER NAME')] = '';
                patch[getCol('MOBILE')] = '';
                patch[drvStartCol] = '';

                patch[getCol('Iqama Number')] = '';
                patch[getCol('Iqama Expire Date')] = '';
                patch[getCol('License Expire Date')] = '';
                patch[getCol('Nationality')] = '';
            }

            await client.query(
                `UPDATE erp_records
                 SET record_data = COALESCE(record_data, '{}'::jsonb) || $1::jsonb,
                     updated_at = CURRENT_TIMESTAMP
                 WHERE id = $2`,
                [JSON.stringify(patch), dbId],
            );
            await client.query('COMMIT');

            // Telegram Alert
            let alertMsg = `🔄 <b>DRIVER UPDATED / HANDOVER</b>\n\n<b>Plate:</b> ${plate_number || 'N/A'}\n<b>Old Driver:</b> ${currentDriver || 'None'}\n<b>New Driver:</b> ${newDriver || 'None'}\n<b>Updated by:</b> @${req.user.username}`;
            await sendActivityTelegramMessage(alertMsg).catch((e) => console.error('Telegram Error:', e));

            res.json({ success: true, message: 'Driver updated securely.' });
        } catch (error) {
            await client.query('ROLLBACK');
            handleError(res, error, req.user.role, 'UPDATE_DRIVER');
        } finally {
            client.release();
        }
    });

    router.post('/add-past-driver-log', verifyToken, async (req, res) => {
        const client = await pool.connect();
        try {
            if (req.user.role === 'Viewer') return res.json({ success: false, message: 'Access Denied.' });

            const { dbId, driverName, mobile, workStart, workEnd, statusRemark } = req.body;

            await client.query('BEGIN');
            const recordRes = await client.query(
                'SELECT plate_number, record_data FROM erp_records WHERE id = $1 FOR UPDATE',
                [dbId],
            );
            if (recordRes.rows.length === 0) {
                await client.query('ROLLBACK');
                return res.json({ success: false, message: 'Record not found.' });
            }

            let prevData = recordRes.rows[0].record_data || {};
            let driverHistory = Array.isArray(prevData.driver_history) ? [...prevData.driver_history] : [];

            let finalWorkEnd = workEnd && workEnd.trim() !== '' ? workEnd : '01-Jan-1990';

            driverHistory.push({
                id: Date.now().toString(36) + Math.random().toString(36).substr(2, 5),
                name: driverName,
                mob: mobile || '',
                start: workStart || 'IDK',
                end: finalWorkEnd,
                status_remark: statusRemark || '',
                updated_by: req.user.username,
                timestamp: Date.now(),
            });

            let sortedHistory = [...driverHistory].sort((a, b) => {
                let timeA = new Date(a.end === '01-Jan-1990' ? 0 : a.end).getTime();
                let timeB = new Date(b.end === '01-Jan-1990' ? 0 : b.end).getTime();
                return timeA - timeB;
            });
            let latestLog = sortedHistory[sortedHistory.length - 1];

            const getCol = (matchStr) =>
                Object.keys(prevData).find(
                    (k) => k.replace(/\s+/g, '').toUpperCase() === matchStr.replace(/\s+/g, '').toUpperCase(),
                ) || matchStr;

            const patch = { driver_history: driverHistory };
            if (latestLog) {
                patch[getCol('Old Driver Name')] = latestLog.name;
                patch[getCol('OD Mob')] = latestLog.mob;
                patch[getCol('OD Wrk End')] = latestLog.end;
                patch[getCol('Driver Status Remark')] = latestLog.status_remark || '';
            }

            await client.query(
                `UPDATE erp_records
                 SET record_data = COALESCE(record_data, '{}'::jsonb) || $1::jsonb,
                     updated_at = CURRENT_TIMESTAMP
                 WHERE id = $2`,
                [JSON.stringify(patch), dbId],
            );
            await client.query('COMMIT');

            // Telegram Alert
            let alertMsg = `📜 <b>PAST DRIVER LOG ADDED</b>\n\n<b>Plate:</b> ${recordRes.rows[0].plate_number || 'N/A'}\n<b>Driver:</b> ${driverName}\n<b>Updated by:</b> @${req.user.username}`;
            await sendActivityTelegramMessage(alertMsg).catch((e) => console.error('Telegram Error:', e));

            res.json({ success: true, message: 'Past driver log added.' });
        } catch (error) {
            await client.query('ROLLBACK');
            handleError(res, error, req.user.role, 'ADD_PAST_DRIVER');
        } finally {
            client.release();
        }
    });

    router.post('/get-driver-logs', verifyToken, async (req, res) => {
        try {
            const { dbId } = req.body;
            const recordRes = await pool.query('SELECT record_data FROM erp_records WHERE id = $1', [dbId]);
            if (recordRes.rows.length === 0) return res.json({ success: false, logs: [] });

            let recData = recordRes.rows[0].record_data || {};
            let pastLogs = [...(recData.driver_history || [])];

            const getCol = (matchStr) =>
                Object.keys(recData).find(
                    (k) => k.replace(/\s+/g, '').toUpperCase() === matchStr.replace(/\s+/g, '').toUpperCase(),
                ) || matchStr;

            let currentDriverName = recData[getCol('DRIVER NAME')];
            let currentMob = recData[getCol('MOBILE')];
            let currentIqamaNo = recData[getCol('IQAMA NUMBER')] || recData[getCol('IQAMA NO')] || '';
            let currentIqamaExp = recData[getCol('IQAMA EXPIRE DATE')] || recData[getCol('IQAMA EXPIRE')] || '';
            let currentLicenceExp =
                recData[getCol('LICENSE EXPIRE DATE')] ||
                recData[getCol('LICENCE EXPIRE DATE')] ||
                recData[getCol('LICENSE EXPIRE')] ||
                recData[getCol('LICENCE EXPIRE')] ||
                '';
            let currentStart = recData[getCol('DRIVER START DATE')] || recData['driver_start_date'] || '';

            let allLogs = [];

            // 🟢 നിലവിൽ ഡ്രൈവർ ഉണ്ടെങ്കിൽ അയാളെ CURRENT ആയി ഏറ്റവും മുകളിൽ ചേർക്കുന്നു
            if (currentDriverName && String(currentDriverName).trim() !== '') {
                allLogs.push({
                    id: 'current',
                    name: currentDriverName.trim(),
                    mob: currentMob || '-',
                    iqama_no: currentIqamaNo || '-',
                    iqama_exp: currentIqamaExp || '-',
                    licence_exp: currentLicenceExp || '-',
                    start: currentStart || 'IDK',
                    end: 'Present',
                    updated_by: 'Active Driver',
                    is_current: true,
                });
            }

            // പഴയ ഡ്രൈവർമാരെ തീയതി ക്രമത്തിൽ ചേർക്കുന്നു (Newest First)
            pastLogs.sort(
                (a, b) => new Date(b.end === '01-Jan-1990' ? 0 : b.end) - new Date(a.end === '01-Jan-1990' ? 0 : a.end),
            );
            allLogs.push(...pastLogs);

            res.json({
                success: true,
                logs: allLogs,
                currentDriverStart: currentStart,
            });
        } catch (error) {
            handleError(res, error, req.user.role, 'GET_LOGS');
        }
    });

    // 🟢 NEW API: Edit Driver Log
    router.post('/edit-driver-log', verifyToken, async (req, res) => {
        const client = await pool.connect();
        try {
            if (req.user.role === 'Viewer') return res.json({ success: false, message: 'Access Denied.' });

            const { dbId, logId, driverName, mobile, iqamaNo, iqamaExp, licenceExp, workStart, workEnd, statusRemark } =
                req.body;

            await client.query('BEGIN');
            const recordRes = await client.query(
                'SELECT plate_number, record_data FROM erp_records WHERE id = $1 FOR UPDATE',
                [dbId],
            );
            if (recordRes.rows.length === 0) {
                await client.query('ROLLBACK');
                return res.json({ success: false, message: 'Record not found.' });
            }

            let prevData = recordRes.rows[0].record_data || {};
            if (!Array.isArray(prevData.driver_history)) {
                await client.query('ROLLBACK');
                return res.json({ success: false, message: 'History not found.' });
            }

            let driverHistory = [...prevData.driver_history];
            let logIndex = driverHistory.findIndex((l) => l.id === logId);
            if (logIndex === -1) {
                await client.query('ROLLBACK');
                return res.json({ success: false, message: 'Log not found.' });
            }

            driverHistory[logIndex] = {
                ...driverHistory[logIndex],
                name: driverName,
                mob: mobile,
                ...(iqamaNo !== undefined ? { iqama_no: iqamaNo } : {}),
                ...(iqamaExp !== undefined ? { iqama_exp: iqamaExp } : {}),
                ...(licenceExp !== undefined ? { licence_exp: licenceExp } : {}),
                start: workStart || 'IDK',
                end: workEnd || '01-Jan-1990',
                status_remark: statusRemark || '',
                updated_by: req.user.username,
                timestamp: Date.now(),
            };

            let sortedHistory = [...driverHistory].sort((a, b) => {
                let timeA = new Date(a.end === '01-Jan-1990' ? 0 : a.end).getTime();
                let timeB = new Date(b.end === '01-Jan-1990' ? 0 : b.end).getTime();
                return timeA - timeB;
            });
            let latestLog = sortedHistory[sortedHistory.length - 1];

            const getCol = (matchStr) =>
                Object.keys(prevData).find(
                    (k) => k.replace(/\s+/g, '').toUpperCase() === matchStr.replace(/\s+/g, '').toUpperCase(),
                ) || matchStr;

            const patch = { driver_history: driverHistory };
            if (latestLog) {
                patch[getCol('Old Driver Name')] = latestLog.name;
                patch[getCol('OD Mob')] = latestLog.mob;
                patch[getCol('OD Wrk End')] = latestLog.end;
                patch[getCol('Driver Status Remark')] = latestLog.status_remark || '';
            }

            await client.query(
                `UPDATE erp_records
                 SET record_data = COALESCE(record_data, '{}'::jsonb) || $1::jsonb,
                     updated_at = CURRENT_TIMESTAMP
                 WHERE id = $2`,
                [JSON.stringify(patch), dbId],
            );
            await client.query('COMMIT');

            // Telegram Alert
            let alertMsg = `✏️ <b>DRIVER LOG EDITED</b>\n\n<b>Plate:</b> ${recordRes.rows[0].plate_number || 'N/A'}\n<b>Driver:</b> ${driverName}\n<b>Updated by:</b> @${req.user.username}`;
            await sendActivityTelegramMessage(alertMsg).catch((e) => console.error('Telegram Error:', e));

            res.json({ success: true, message: 'Log updated successfully.' });
        } catch (error) {
            await client.query('ROLLBACK');
            handleError(res, error, req.user.role, 'EDIT_DRIVER_LOG');
        } finally {
            client.release();
        }
    });

    // 🟢 NEW API: Delete Driver Log
    router.post('/delete-driver-log', verifyToken, async (req, res) => {
        const client = await pool.connect();
        try {
            if (req.user.role === 'Viewer') return res.json({ success: false, message: 'Access Denied.' });

            const { dbId, logId } = req.body;

            await client.query('BEGIN');
            const recordRes = await client.query(
                'SELECT plate_number, record_data FROM erp_records WHERE id = $1 FOR UPDATE',
                [dbId],
            );
            if (recordRes.rows.length === 0) {
                await client.query('ROLLBACK');
                return res.json({ success: false, message: 'Record not found.' });
            }

            let prevData = recordRes.rows[0].record_data || {};
            if (!Array.isArray(prevData.driver_history)) {
                await client.query('ROLLBACK');
                return res.json({ success: false, message: 'History not found.' });
            }

            let logToDelete = prevData.driver_history.find((l) => l.id === logId);
            let deletedDriverName = logToDelete ? logToDelete.name : 'Unknown';
            let driverHistory = prevData.driver_history.filter((l) => l.id !== logId);

            const getCol = (matchStr) =>
                Object.keys(prevData).find(
                    (k) => k.replace(/\s+/g, '').toUpperCase() === matchStr.replace(/\s+/g, '').toUpperCase(),
                ) || matchStr;

            const patch = { driver_history: driverHistory };
            if (driverHistory.length > 0) {
                let sortedHistory = [...driverHistory].sort((a, b) => {
                    let timeA = new Date(a.end === '01-Jan-1990' ? 0 : a.end).getTime();
                    let timeB = new Date(b.end === '01-Jan-1990' ? 0 : b.end).getTime();
                    return timeA - timeB;
                });
                let latestLog = sortedHistory[sortedHistory.length - 1];

                patch[getCol('OLD DRIVER NAME')] = latestLog.name;
                patch[getCol('OD MOB')] = latestLog.mob;
                patch[getCol('OD WRK END')] = latestLog.end;
                patch[getCol('DRIVER STATUS REMARK')] = latestLog.status_remark || '';
            } else {
                patch[getCol('Old Driver Name')] = '';
                patch[getCol('OD Mob')] = '';
                patch[getCol('OD Wrk End')] = '';
                patch[getCol('Driver Status Remark')] = '';
            }

            await client.query(
                `UPDATE erp_records
                 SET record_data = COALESCE(record_data, '{}'::jsonb) || $1::jsonb,
                     updated_at = CURRENT_TIMESTAMP
                 WHERE id = $2`,
                [JSON.stringify(patch), dbId],
            );
            await client.query('COMMIT');

            // Telegram Alert
            let alertMsg = `🗑️ <b>DRIVER LOG DELETED</b>\n\n<b>Plate:</b> ${recordRes.rows[0].plate_number || 'N/A'}\n<b>Deleted Driver:</b> ${deletedDriverName}\n<b>Deleted by:</b> @${req.user.username}`;
            await sendActivityTelegramMessage(alertMsg).catch((e) => console.error('Telegram Error:', e));

            res.json({ success: true, message: 'Log deleted successfully.' });
        } catch (error) {
            await client.query('ROLLBACK');
            handleError(res, error, req.user.role, 'DELETE_DRIVER_LOG');
        } finally {
            client.release();
        }
    });

    // ==========================================
    // 🟢 COLUMN MANAGEMENT APIs (RENAME, LOCK, DELETE)
    // ==========================================

    // 1. Rename Column API
    router.post('/admin/update-owner-name', verifyToken, async (req, res) => {
        try {
            if (req.user.role !== 'Super Admin') {
                return res.json({ success: false, message: 'Super Admin Access Required.' });
            }
            const oldName = String(req.body?.oldName || '').trim();
            const newName = String(req.body?.newName || '').trim();
            if (!oldName || !newName) return res.json({ success: false, message: 'Names cannot be empty.' });

            const result = await pool.query(
                `UPDATE erp_records
                 SET record_data = record_data || (
                         SELECT jsonb_object_agg(e.key, $2::text) FROM jsonb_each_text(record_data) e
                         WHERE regexp_replace(upper(e.key), '[^A-Z]', '', 'g') IN ('OWNER', 'OWNERNAME')
                           AND btrim(e.value) = $1
                     ),
                     updated_at = CURRENT_TIMESTAMP
                 WHERE deleted_at IS NULL AND EXISTS (
                         SELECT 1 FROM jsonb_each_text(record_data) e
                         WHERE regexp_replace(upper(e.key), '[^A-Z]', '', 'g') IN ('OWNER', 'OWNERNAME')
                           AND btrim(e.value) = $1
                     )`,
                [oldName, newName],
            );
            if (result.rowCount === 0) return res.json({ success: false, message: 'Owner not found.' });

            await pool.query("INSERT INTO activity_logs (username, action, details) VALUES ($1, 'RENAME_OWNER', $2)", [
                req.user.username,
                JSON.stringify({ oldName, newName, rows: result.rowCount }),
            ]);
            notifyCustomerDirectoryRename([{ type: 'owner', old_val: oldName, new_val: newName }]);
            res.json({ success: true, message: `Owner name updated in ${result.rowCount} record(s).` });
        } catch (error) {
            handleError(res, error, req.user.role, 'RENAME_OWNER');
        }
    });

    router.post('/admin/rename-column', verifyToken, async (req, res) => {
        const client = await pool.connect();
        try {
            if (req.user.role !== 'Super Admin') {
                return res.json({
                    success: false,
                    message: 'Super Admin Access Required.',
                });
            }

            const { oldName, newName, colType } = req.body;
            if (!oldName || !newName) {
                return res.json({ success: false, message: 'Names cannot be empty.' });
            }

            await client.query('BEGIN');

            // പുതിയ പേരിൽ കോളം നേരത്തെ ഉണ്ടോ എന്ന് നോക്കുന്നു
            const checkRes = await client.query(
                'SELECT id FROM erp_headers WHERE header_name = $1 AND deleted_at IS NULL',
                [newName],
            );
            if (checkRes.rows.length > 0) {
                throw new Error('A column with this new name already exists.');
            }

            // Header ടേബിളിൽ പേര് മാറ്റുന്നു (Active header മാത്രം)
            await client.query(
                'UPDATE erp_headers SET header_name = $1, col_type = $2, updated_at = CURRENT_TIMESTAMP WHERE header_name = $3 AND deleted_at IS NULL',
                [newName, colType || 'varchar', oldName],
            );

            // JSON റെക്കോർഡുകളിലെ പഴയ കീ മാറ്റി പുതിയ കീ ആക്കുന്നു (existing newName കീ overwrite ചെയ്യാതെ)
            await client.query(
                `UPDATE erp_records 
                 SET record_data = CASE
                         WHEN record_data ? $2 THEN record_data - $1
                         ELSE (record_data - $1) || jsonb_build_object($2::text, record_data->>$1)
                     END,
                     updated_at = CURRENT_TIMESTAMP
                 WHERE record_data ? $1`,
                [oldName, newName],
            );

            await client.query(
                "INSERT INTO activity_logs (username, action, details) VALUES ($1, 'RENAME_COLUMN', $2)",
                [req.user.username, JSON.stringify({ oldName, newName })],
            );

            await client.query('COMMIT');
            res.json({ success: true, message: 'Column renamed successfully.' });
        } catch (error) {
            await client.query('ROLLBACK');
            handleError(res, error, req.user.role, 'RENAME_COLUMN');
        } finally {
            client.release();
        }
    });

    // 2. Toggle Lock API
    router.post('/admin/toggle-lock', verifyToken, async (req, res) => {
        try {
            if (req.user.role !== 'Super Admin') {
                return res.json({
                    success: false,
                    message: 'Super Admin Access Required.',
                });
            }

            const { colName, isLocked } = req.body;
            if (!colName) return res.json({ success: false, message: 'Column name required.' });

            await pool.query('UPDATE erp_headers SET is_locked = $1 WHERE header_name = $2', [isLocked, colName]);

            res.json({
                success: true,
                message: `Column ${isLocked ? 'Locked' : 'Unlocked'} successfully.`,
            });
        } catch (error) {
            handleError(res, error, req.user.role, 'TOGGLE_LOCK');
        }
    });

    // 🟢 GET RECYCLE BIN ROWS WITH HEADERS
    router.get('/admin/recycle-bin/rows', verifyToken, async (req, res) => {
        try {
            if (req.user.role !== 'Super Admin') return res.json({ success: false, message: 'Access Denied.' });

            const headerRes = await pool.query(
                'SELECT header_name FROM erp_headers WHERE deleted_at IS NULL ORDER BY col_order ASC',
            );
            const headers = headerRes.rows.map((h) => h.header_name);

            const result = await pool.query(
                'SELECT id, plate_number, record_data, deleted_at FROM erp_records WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC',
            );
            res.json({ success: true, headers: headers, rows: result.rows });
        } catch (error) {
            handleError(res, error, req.user.role, 'GET_RECYCLE_BIN_ROWS');
        }
    });

    // 🟢 RESTORE DELETED ROW
    router.post('/admin/recycle-bin/restore-row', verifyToken, async (req, res) => {
        try {
            if (req.user.role !== 'Super Admin') return res.json({ success: false, message: 'Access Denied.' });
            const { dbId } = req.body;
            await pool.query('UPDATE erp_records SET deleted_at = NULL WHERE id = $1', [dbId]);
            res.json({ success: true, message: 'Row restored.' });
        } catch (error) {
            handleError(res, error, req.user.role, 'RESTORE_ROW');
        }
    });

    // 🟢 GET RECYCLE BIN COLUMNS
    router.get('/admin/recycle-bin/columns', verifyToken, async (req, res) => {
        try {
            if (req.user.role !== 'Super Admin') return res.json({ success: false, message: 'Access Denied.' });
            const result = await pool.query(
                'SELECT header_name, deleted_at FROM erp_headers WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC',
            );
            res.json({ success: true, columns: result.rows });
        } catch (error) {
            handleError(res, error, req.user.role, 'GET_RECYCLE_BIN_COLUMNS');
        }
    });

    // 🟢 RESTORE DELETED COLUMN
    router.post('/admin/recycle-bin/restore-column', verifyToken, async (req, res) => {
        try {
            if (req.user.role !== 'Super Admin') return res.json({ success: false, message: 'Access Denied.' });
            const { colName } = req.body;
            await pool.query('UPDATE erp_headers SET deleted_at = NULL WHERE header_name = $1', [colName]);
            res.json({ success: true, message: 'Column restored.' });
        } catch (error) {
            handleError(res, error, req.user.role, 'RESTORE_COLUMN');
        }
    });

    // 🟢 PURGE DELETED ROW (PERMANENT DELETE)
    router.post('/admin/recycle-bin/purge-row', verifyToken, async (req, res) => {
        try {
            if (req.user.role !== 'Super Admin') return res.json({ success: false, message: 'Access Denied.' });
            const { dbId } = req.body;
            await pool.query('DELETE FROM erp_records WHERE id = $1 AND deleted_at IS NOT NULL', [dbId]);
            res.json({ success: true, message: 'Row permanently deleted.' });
        } catch (error) {
            handleError(res, error, req.user.role, 'PURGE_ROW');
        }
    });

    // 🟢 PURGE DELETED COLUMN (PERMANENT DELETE)
    router.post('/admin/recycle-bin/purge-column', verifyToken, async (req, res) => {
        try {
            if (req.user.role !== 'Super Admin') return res.json({ success: false, message: 'Access Denied.' });
            const { colName } = req.body;

            // 1. Delete the header definition
            await pool.query('DELETE FROM erp_headers WHERE header_name = $1 AND deleted_at IS NOT NULL', [colName]);

            // 2. Remove the key and data completely from JSON objects in all records to free up DB space
            await pool.query('UPDATE erp_records SET record_data = record_data - $1 WHERE record_data ? $1', [colName]);

            res.json({
                success: true,
                message: 'Column and its data permanently deleted.',
            });
        } catch (error) {
            handleError(res, error, req.user.role, 'PURGE_COLUMN');
        }
    });

    // 3. Delete Column API
    router.post('/admin/delete-column', verifyToken, async (req, res) => {
        try {
            if (req.user.role !== 'Super Admin') {
                return res.json({
                    success: false,
                    message: 'Super Admin Access Required.',
                });
            }

            const { colName, adminPassword } = req.body;
            if (!colName || !adminPassword)
                return res.json({
                    success: false,
                    message: 'Missing required fields.',
                });

            // Super Admin പാസ്സ്‌വേർഡ് ശരിയാണോ എന്ന് നോക്കുന്നു
            const adminRes = await pool.query(
                "SELECT password_hash FROM users WHERE username = $1 AND role = 'Super Admin'",
                [req.user.username],
            );
            if (adminRes.rows.length === 0) return res.json({ success: false, message: 'Admin not found.' });

            const isValid = await bcrypt.compare(adminPassword, adminRes.rows[0].password_hash);
            if (!isValid)
                return res.json({
                    success: false,
                    message: 'Incorrect Admin Password.',
                });

            await pool.query('UPDATE erp_headers SET deleted_at = CURRENT_TIMESTAMP WHERE header_name = $1', [colName]);

            await pool.query("INSERT INTO activity_logs (username, action, details) VALUES ($1, 'DELETE_COLUMN', $2)", [
                req.user.username,
                JSON.stringify({ colName }),
            ]);

            res.json({ success: true, message: 'Column moved to Recycle Bin.' });
        } catch (error) {
            handleError(res, error, req.user.role, 'DELETE_COLUMN');
        }
    });

    // 🟢 NEW CODE: Quick Expiry Update from MDB Issues
    router.post('/update-expiry-dates', verifyToken, async (req, res) => {
        try {
            if (req.user.role === 'Viewer') {
                return res.json({
                    success: false,
                    message: 'Access Denied: Viewers cannot edit.',
                });
            }

            const { dbId, updates } = req.body;
            if (!dbId || !updates) {
                return res.json({ success: false, message: 'Invalid parameters.' });
            }

            const recordRes = await pool.query(
                'SELECT id, plate_number, record_data FROM erp_records WHERE id = $1 AND deleted_at IS NULL',
                [dbId],
            );
            if (recordRes.rows.length === 0) {
                return res.json({ success: false, message: 'Record not found.' });
            }

            let currentData = recordRes.rows[0].record_data || {};

            // 🟢 Plate number DB column-il illenkil JSON record_data-yil ninnu edukkunnu
            let resolvedPlate =
                recordRes.rows[0].plate_number ||
                currentData[COLUMNS.PLATE_NUMBER] ||
                currentData['PLATE NUMBER'] ||
                currentData['Plate Number'] ||
                currentData['PLATE NO'] ||
                'N/A';

            let changeLogs = [];
            let payload = {};

            for (let key in updates) {
                let targetKey =
                    Object.keys(currentData).find(
                        (k) => k.replace(/\s+/g, '').toUpperCase() === key.replace(/\s+/g, '').toUpperCase(),
                    ) || key;

                let oldVal =
                    currentData[targetKey] !== undefined && currentData[targetKey] !== null
                        ? String(currentData[targetKey]).trim()
                        : '';
                let newVal = updates[key] !== undefined && updates[key] !== null ? String(updates[key]).trim() : '';

                if (oldVal !== newVal) {
                    payload[targetKey] = newVal;
                    changeLogs.push({
                        plate: resolvedPlate,
                        colName: targetKey,
                        oldVal: oldVal !== '' ? oldVal : '(Blank)',
                        newVal: newVal !== '' ? newVal : '(Blank)',
                    });
                }
            }

            if (Object.keys(payload).length > 0) {
                await pool.query(
                    'UPDATE erp_records SET record_data = record_data || $1::jsonb, updated_at = CURRENT_TIMESTAMP WHERE id = $2',
                    [JSON.stringify(payload), dbId],
                );

                await pool.query(
                    "INSERT INTO activity_logs (username, action, details) VALUES ($1, 'UPDATE_EXPIRY', $2)",
                    [req.user.username, JSON.stringify({ dbId, changes: changeLogs })],
                );

                if (changeLogs.length > 0) {
                    sendLiveTelegramAlert(req.user.username, changeLogs).catch((err) =>
                        console.error('Background Telegram Error:', err.message),
                    );
                }
            }

            res.json({
                success: true,
                message: 'Expiry dates updated successfully.',
            });
        } catch (error) {
            handleError(res, error, req.user.role, 'UPDATE_EXPIRY');
        }
    });

    // ==========================================
    // 🧮 ISOLATED RECALCULATE DAYS WORKED API
    // ==========================================
    router.post('/recalculate-days-worked', verifyToken, async (req, res) => {
        const client = await pool.connect();
        try {
            if (req.user.role === 'Viewer') {
                return res.json({
                    success: false,
                    message: 'Access Denied: Viewers cannot run recalculation.',
                });
            }

            const { role, site, username } = req.user;
            let query = 'SELECT id, record_data FROM erp_records WHERE deleted_at IS NULL';
            let params = [];

            // Site-restricted editors only recalculate their assigned site
            if (role !== 'Admin' && role !== 'Super Admin') {
                query += " AND TRIM(LOWER(COALESCE(record_data->>'Site', site, ''))) = TRIM(LOWER($1))";
                params = [site];
            }

            await client.query('BEGIN');

            // 🟢 erp_headers ടേബിളിൽ നിന്ന് കൃത്യമായ കോളം പേര് ('Days Worked') എടുക്കുന്നു
            const hdrRes = await client.query('SELECT header_name FROM erp_headers WHERE deleted_at IS NULL');
            const exactDaysHeader =
                hdrRes.rows.find((h) => h.header_name.replace(/\s+/g, '').toUpperCase() === 'DAYSWORKED')
                    ?.header_name || COLUMNS.DAYS_WORKED;

            const recordsRes = await client.query(query, params);
            let updatedCount = 0;
            const liveDeltaCells = [];

            for (const row of recordsRes.rows) {
                const currentData = row.record_data || {};
                const calculated = calculateDependentFields(currentData);

                const calcKey = Object.keys(calculated).find(
                    (k) => k.replace(/[^A-Z0-9]/gi, '').toUpperCase() === 'DAYSWORKED',
                );

                const allDaysKeys = Object.keys(currentData).filter(
                    (k) => k.replace(/[^A-Z0-9]/gi, '').toUpperCase() === 'DAYSWORKED',
                );
                const duplicateKeysToRemove = allDaysKeys.filter((k) => k !== exactDaysHeader);

                const oldDays = normalizeCompareVal(
                    Object.prototype.hasOwnProperty.call(currentData, exactDaysHeader)
                        ? currentData[exactDaysHeader]
                        : allDaysKeys.length > 0
                          ? currentData[allDaysKeys[0]]
                          : '',
                );
                const newDays =
                    calcKey && calculated[calcKey] !== undefined ? normalizeCompareVal(calculated[calcKey]) : oldDays;

                if (oldDays !== newDays || duplicateKeysToRemove.length > 0) {
                    const updatedJson = { [exactDaysHeader]: newDays };
                    await client.query(
                        `UPDATE erp_records
                         SET record_data = (COALESCE(record_data, '{}'::jsonb) - $3::text[]) || $1::jsonb,
                             updated_at = CURRENT_TIMESTAMP
                         WHERE id = $2`,
                        [JSON.stringify(updatedJson), row.id, duplicateKeysToRemove],
                    );
                    updatedCount++;
                    liveDeltaCells.push({
                        dbId: String(row.id),
                        colName: exactDaysHeader,
                        newValue: newDays,
                    });
                }
            }

            await client.query(
                "INSERT INTO activity_logs (username, action, details) VALUES ($1, 'RECALCULATE_DAYS_WORKED', $2)",
                [username, JSON.stringify({ updatedCount })],
            );

            await client.query('COMMIT');
            if (liveDeltaCells.length > 0) {
                notifyMasterDbLive('cells_updated', {
                    by: username,
                    cells: liveDeltaCells,
                });
            }

            res.json({
                success: true,
                message:
                    updatedCount > 0
                        ? `Successfully recalculated and updated ${updatedCount} record(s)!`
                        : 'All records are already up to date!',
            });
        } catch (error) {
            await client.query('ROLLBACK');
            handleError(res, error, req.user.role, 'RECALCULATE_DAYS_WORKED');
        } finally {
            client.release();
        }
    });

    return router;
};
