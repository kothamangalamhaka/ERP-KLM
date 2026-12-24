const express = require('express');
const pool = require('../config/db');
const { verifyOwnEqToken, verifyOwnEqEditor } = require('../middlewares/auth');
const jwt = require('jsonwebtoken');
const router = express.Router();

const JWT_SECRET = process.env.JWT_SECRET;

const logTableMapping = {
    SiteLog: 'we1_site_log',
    DriverLog: 'we1_driver_log',
    VehicleTypeLog: 'we1_vtype_log',
    OwnerLog: 'we1_owner_log',
    SanthookLog: 'we1_santhook_log',
};

// 1. Fetch all EQ Master Data (With Latest Driver Log Details Joined)
router.get('/data', verifyOwnEqToken, async (req, res) => {
    try {
        const query = `
      SELECT 
        m.*,
        d.iqama_no,
        d.iqama_expiry,
        d.licence_expiry,
        d.passport_no,
        d.passport_expiry,
        ad.active_drivers
      FROM we1_own_eq_master m
      LEFT JOIN LATERAL (
        SELECT iqama_no, iqama_expiry, licence_expiry, passport_no, passport_expiry
        FROM we1_driver_log
        WHERE UPPER(TRIM(plate_no)) = UPPER(TRIM(m.plate_no))
        ORDER BY COALESCE(join_date, '1970-01-01'::date) DESC, id DESC
        LIMIT 1
      ) d ON true
      LEFT JOIN LATERAL (
        SELECT COALESCE(
          json_agg(
            json_build_object(
              'id', dl.id,
              'driver_name', dl.driver_name,
              'driver_mobile', dl.driver_mobile,
              'join_date', dl.join_date,
              'iqama_no', dl.iqama_no,
              'iqama_expiry', dl.iqama_expiry,
              'licence_expiry', dl.licence_expiry,
              'passport_no', dl.passport_no,
              'passport_expiry', dl.passport_expiry
            )
            ORDER BY COALESCE(dl.join_date, '1970-01-01'::date) DESC, dl.id DESC
          ) FILTER (WHERE dl.id IS NOT NULL),
          '[]'::json
        ) AS active_drivers
        FROM we1_driver_log dl
        WHERE UPPER(TRIM(dl.plate_no)) = UPPER(TRIM(m.plate_no))
          AND dl.work_end_date IS NULL
      ) ad ON true
      ORDER BY m.id ASC
    `;
        const result = await pool.query(query);
        res.json({ success: true, data: result.rows });
    } catch (error) {
        res.json({ success: false, message: error.message });
    }
});

// 2. Fetch Log History by Type & Plate (Changed to POST to avoid URL space/character issues)
const dateColumnMapping = {
    SiteLog: 'mob_date',
    DriverLog: 'join_date',
    VehicleTypeLog: 'start_date',
    OwnerLog: 'start_date',
    SanthookLog: 'start_date',
};

router.post('/log/history', verifyOwnEqToken, async (req, res) => {
    try {
        const { type, plate } = req.body;
        const tableName = logTableMapping[type];
        if (!tableName) throw new Error('Invalid Log Type');

        const dateCol = dateColumnMapping[type] || 'id';

        // 🟢 തീയതി പ്രകാരം ലേറ്റസ്റ്റ് എൻട്രി മുകളിൽ വരാൻ Date DESC സോർട്ട് ചെയ്യുന്നു
        const result = await pool.query(
            `SELECT * FROM ${tableName} 
         WHERE UPPER(TRIM(plate_no)) = UPPER(TRIM($1)) 
         ORDER BY COALESCE(${dateCol}, '1970-01-01'::date) DESC, id DESC`,
            [plate],
        );
        res.json({ success: true, data: result.rows });
    } catch (error) {
        res.json({ success: false, message: error.message });
    }
});

const allowedLogColumns = {
    SiteLog: ['site_name', 'mob_date', 'work_end_date', 'replaced_date', 'old_eq', 'new_eq'],
    DriverLog: [
        'driver_name',
        'driver_mobile',
        'salary',
        'join_date',
        'work_end_date',
        'iqama_no',
        'iqama_expiry',
        'licence_expiry',
        'passport_no',
        'passport_expiry',
    ],
    VehicleTypeLog: ['vehicle_type', 'start_date', 'end_date'],
    OwnerLog: ['owner_name', 'start_date', 'end_date'],
    SanthookLog: ['santhook_name', 'start_date', 'end_date'],
};

// 3. Add or Update Log Entry
router.post('/log/save', verifyOwnEqEditor, async (req, res) => {
    const client = await pool.connect();
    try {
        const { type, plate_no, id, data } = req.body;
        const tableName = logTableMapping[type];
        const allowedCols = allowedLogColumns[type];
        if (!tableName || !allowedCols) throw new Error('Invalid Log Type');
        if (!data || typeof data !== 'object') throw new Error('Invalid log data');

        const columns = Object.keys(data).filter((col) => allowedCols.includes(col));
        if (columns.length === 0) throw new Error('No valid fields provided');
        const values = columns.map((col) => data[col]);

        await client.query('BEGIN');

        if (id) {
            const setString = columns.map((col, index) => `${col} = $${index + 1}`).join(', ');
            values.push(id);
            await client.query(`UPDATE ${tableName} SET ${setString} WHERE id = $${values.length}`, values);
        } else {
            columns.push('plate_no');
            values.push(plate_no);

            const placeholders = values.map((_, index) => `$${index + 1}`).join(', ');
            await client.query(`INSERT INTO ${tableName} (${columns.join(', ')}) VALUES (${placeholders})`, values);
        }

        // 🟢 Auto-Sync Main Master Table from Latest Logs
        let syncQuery = '';
        let syncVals = [plate_no];

        if (type === 'SiteLog') {
            const latest = await client.query(
                `SELECT site_name, mob_date, work_end_date, replaced_date, old_eq, new_eq FROM we1_site_log WHERE UPPER(TRIM(plate_no)) = UPPER(TRIM($1)) ORDER BY COALESCE(mob_date, '1970-01-01'::date) DESC, id DESC LIMIT 1`,
                [plate_no],
            );
            if (latest.rows.length > 0) {
                const r = latest.rows[0];
                let status = 'Running';
                if (r.replaced_date) status = 'Replaced';
                else if (r.work_end_date) status = 'Released';
                else if (!r.mob_date) status = 'Ideal';

                // 🟢 Master table ലേക്ക് old_eq, new_eq സിങ്ക് ചെയ്യുന്നു
                syncQuery = `UPDATE we1_own_eq_master SET site_name=$2, mob_date=$3, status=$4, old_eq=$5, new_eq=$6 WHERE UPPER(TRIM(plate_no)) = UPPER(TRIM($1))`;
                syncVals.push(r.site_name, r.mob_date, status, r.old_eq || null, r.new_eq || null);
            }

            const siteEndDate = data.work_end_date || data.replaced_date || null;
            if (siteEndDate) {
                await client.query(
                    `UPDATE we1_santhook_log
           SET end_date = $2
           WHERE UPPER(TRIM(plate_no)) = UPPER(TRIM($1))
             AND end_date IS NULL
             AND (start_date IS NULL OR start_date <= $2::date)`,
                    [plate_no, siteEndDate],
                );
            }
        } else if (type === 'DriverLog') {
            const latest = await client.query(
                `SELECT driver_name, driver_mobile, join_date, salary, iqama_no, iqama_expiry, licence_expiry, passport_no, passport_expiry FROM we1_driver_log WHERE UPPER(TRIM(plate_no)) = UPPER(TRIM($1)) ORDER BY COALESCE(join_date, '1970-01-01'::date) DESC, id DESC LIMIT 1`,
                [plate_no],
            );
            if (latest.rows.length > 0) {
                const r = latest.rows[0];
                syncQuery = `UPDATE we1_own_eq_master SET driver_name=$2, driver_mobile=$3, joining_date=$4, salary=$5 WHERE UPPER(TRIM(plate_no)) = UPPER(TRIM($1))`;
                syncVals.push(r.driver_name, r.driver_mobile || null, r.join_date, r.salary);
            }
        } else if (type === 'VehicleTypeLog') {
            const latest = await client.query(
                `SELECT vehicle_type FROM we1_vtype_log WHERE UPPER(TRIM(plate_no)) = UPPER(TRIM($1)) ORDER BY COALESCE(start_date, '1970-01-01'::date) DESC, id DESC LIMIT 1`,
                [plate_no],
            );
            if (latest.rows.length > 0) {
                syncQuery = `UPDATE we1_own_eq_master SET vehicle_type=$2 WHERE UPPER(TRIM(plate_no)) = UPPER(TRIM($1))`;
                syncVals.push(latest.rows[0].vehicle_type);
            }
        } else if (type === 'OwnerLog') {
            const latest = await client.query(
                `SELECT owner_name FROM we1_owner_log WHERE UPPER(TRIM(plate_no)) = UPPER(TRIM($1)) ORDER BY COALESCE(start_date, '1970-01-01'::date) DESC, id DESC LIMIT 1`,
                [plate_no],
            );
            if (latest.rows.length > 0) {
                syncQuery = `UPDATE we1_own_eq_master SET vehicle_owner=$2 WHERE UPPER(TRIM(plate_no)) = UPPER(TRIM($1))`;
                syncVals.push(latest.rows[0].owner_name);
            }
        } else if (type === 'SanthookLog') {
            const latest = await client.query(
                `SELECT santhook_name FROM we1_santhook_log WHERE UPPER(TRIM(plate_no)) = UPPER(TRIM($1)) ORDER BY COALESCE(start_date, '1970-01-01'::date) DESC, id DESC LIMIT 1`,
                [plate_no],
            );
            if (latest.rows.length > 0) {
                syncQuery = `UPDATE we1_own_eq_master SET santhook=$2 WHERE UPPER(TRIM(plate_no)) = UPPER(TRIM($1))`;
                syncVals.push(latest.rows[0].santhook_name);
            }
        }

        if (syncQuery) await client.query(syncQuery, syncVals);

        await client.query('COMMIT');
        res.json({ success: true, message: 'Log saved successfully' });
    } catch (error) {
        await client.query('ROLLBACK');
        res.json({ success: false, message: error.message });
    } finally {
        client.release();
    }
});

// 3.1 Delete Log Entry & Re-sync Master Table
router.post('/log/delete', verifyOwnEqEditor, async (req, res) => {
    const client = await pool.connect();
    try {
        const { type, plate_no, id, santhook_log_id } = req.body;
        const tableName = logTableMapping[type];
        if (!tableName) throw new Error('Invalid Log Type');

        await client.query('BEGIN');

        if (type === 'VehicleTypeLog') {
            if (id) {
                await client.query(`DELETE FROM we1_vtype_log WHERE id = $1`, [id]);
            }
            if (santhook_log_id) {
                await client.query(`DELETE FROM we1_santhook_log WHERE id = $1`, [santhook_log_id]);
            }
        } else {
            if (!id) throw new Error('Log ID is required for deletion.');
            await client.query(`DELETE FROM ${tableName} WHERE id = $1`, [id]);
        }

        // Re-sync Master Table after delete
        if (plate_no) {
            if (type === 'SiteLog') {
                const latest = await client.query(
                    `SELECT site_name, mob_date, work_end_date, replaced_date, old_eq, new_eq FROM we1_site_log WHERE UPPER(TRIM(plate_no)) = UPPER(TRIM($1)) ORDER BY COALESCE(mob_date, '1970-01-01'::date) DESC, id DESC LIMIT 1`,
                    [plate_no],
                );
                if (latest.rows.length > 0) {
                    const r = latest.rows[0];
                    let status = 'Running';
                    if (r.replaced_date) status = 'Replaced';
                    else if (r.work_end_date) status = 'Released';
                    else if (!r.mob_date) status = 'Ideal';
                    await client.query(
                        `UPDATE we1_own_eq_master SET site_name=$2, mob_date=$3, status=$4, old_eq=$5, new_eq=$6 WHERE UPPER(TRIM(plate_no)) = UPPER(TRIM($1))`,
                        [plate_no, r.site_name, r.mob_date, status, r.old_eq || null, r.new_eq || null],
                    );
                } else {
                    await client.query(
                        `UPDATE we1_own_eq_master SET site_name=NULL, mob_date=NULL, status='Ideal', old_eq=NULL, new_eq=NULL WHERE UPPER(TRIM(plate_no)) = UPPER(TRIM($1))`,
                        [plate_no],
                    );
                }
            } else if (type === 'DriverLog') {
                const latest = await client.query(
                    `SELECT driver_name, driver_mobile, join_date, salary FROM we1_driver_log WHERE UPPER(TRIM(plate_no)) = UPPER(TRIM($1)) ORDER BY COALESCE(join_date, '1970-01-01'::date) DESC, id DESC LIMIT 1`,
                    [plate_no],
                );
                if (latest.rows.length > 0) {
                    const r = latest.rows[0];
                    await client.query(
                        `UPDATE we1_own_eq_master SET driver_name=$2, driver_mobile=$3, joining_date=$4, salary=$5 WHERE UPPER(TRIM(plate_no)) = UPPER(TRIM($1))`,
                        [plate_no, r.driver_name, r.driver_mobile || null, r.join_date, r.salary],
                    );
                } else {
                    await client.query(
                        `UPDATE we1_own_eq_master SET driver_name=NULL, driver_mobile=NULL, joining_date=NULL, salary=NULL WHERE UPPER(TRIM(plate_no)) = UPPER(TRIM($1))`,
                        [plate_no],
                    );
                }
            } else if (type === 'VehicleTypeLog') {
                const latestVT = await client.query(
                    `SELECT vehicle_type FROM we1_vtype_log WHERE UPPER(TRIM(plate_no)) = UPPER(TRIM($1)) ORDER BY COALESCE(start_date, '1970-01-01'::date) DESC, id DESC LIMIT 1`,
                    [plate_no],
                );
                await client.query(
                    `UPDATE we1_own_eq_master SET vehicle_type=$2 WHERE UPPER(TRIM(plate_no)) = UPPER(TRIM($1))`,
                    [plate_no, latestVT.rows.length > 0 ? latestVT.rows[0].vehicle_type : null],
                );
                const latestST = await client.query(
                    `SELECT santhook_name FROM we1_santhook_log WHERE UPPER(TRIM(plate_no)) = UPPER(TRIM($1)) ORDER BY COALESCE(start_date, '1970-01-01'::date) DESC, id DESC LIMIT 1`,
                    [plate_no],
                );
                await client.query(
                    `UPDATE we1_own_eq_master SET santhook=$2 WHERE UPPER(TRIM(plate_no)) = UPPER(TRIM($1))`,
                    [plate_no, latestST.rows.length > 0 ? latestST.rows[0].santhook_name : null],
                );
            } else if (type === 'OwnerLog') {
                const latest = await client.query(
                    `SELECT owner_name FROM we1_owner_log WHERE UPPER(TRIM(plate_no)) = UPPER(TRIM($1)) ORDER BY COALESCE(start_date, '1970-01-01'::date) DESC, id DESC LIMIT 1`,
                    [plate_no],
                );
                await client.query(
                    `UPDATE we1_own_eq_master SET vehicle_owner=$2 WHERE UPPER(TRIM(plate_no)) = UPPER(TRIM($1))`,
                    [plate_no, latest.rows.length > 0 ? latest.rows[0].owner_name : null],
                );
            }
        }

        await client.query('COMMIT');
        res.json({ success: true, message: 'Log deleted successfully' });
    } catch (error) {
        await client.query('ROLLBACK');
        res.json({ success: false, message: error.message });
    } finally {
        client.release();
    }
});

// 3.2 Plate Change Log History, Save (Cascade Update) & Delete
router.post('/plate-log/history', verifyOwnEqToken, async (req, res) => {
    try {
        const { plate } = req.body;
        const result = await pool.query(
            `SELECT * FROM we1_plate_log
       WHERE UPPER(TRIM(old_plate_no)) = UPPER(TRIM($1))
          OR UPPER(TRIM(new_plate_no)) = UPPER(TRIM($1))
       ORDER BY COALESCE(change_date, '1970-01-01'::date) DESC, id DESC`,
            [plate],
        );
        res.json({ success: true, data: result.rows });
    } catch (error) {
        res.json({ success: false, message: error.message });
    }
});

router.post('/plate-log/save', verifyOwnEqEditor, async (req, res) => {
    const client = await pool.connect();
    try {
        const { id, old_plate_no, new_plate_no, change_date, reason, fix_typo_only } = req.body;
        const oldPlate = String(old_plate_no || '')
            .replace(/\s+/g, ' ')
            .trim()
            .toUpperCase();
        const newPlate = String(new_plate_no || '')
            .replace(/\s+/g, ' ')
            .trim()
            .toUpperCase();
        const effectiveDate = change_date && String(change_date).trim() !== '' ? change_date : null;
        const username = req.user ? req.user.username : 'Editor';

        if (!oldPlate || !newPlate) {
            throw new Error('Both Old Plate No and New Plate No are required.');
        }

        const cascadePlateRename = async (fromPlate, toPlate) => {
            await client.query(`UPDATE we1_own_eq_master SET plate_no=$1 WHERE UPPER(TRIM(plate_no))=$2`, [
                toPlate,
                fromPlate,
            ]);
            await client.query(`UPDATE we1_own_eq_master SET old_eq=$1 WHERE UPPER(TRIM(old_eq))=$2`, [
                toPlate,
                fromPlate,
            ]);
            await client.query(`UPDATE we1_own_eq_master SET new_eq=$1 WHERE UPPER(TRIM(new_eq))=$2`, [
                toPlate,
                fromPlate,
            ]);
            await client.query(`UPDATE we1_site_log SET plate_no=$1 WHERE UPPER(TRIM(plate_no))=$2`, [
                toPlate,
                fromPlate,
            ]);
            await client.query(`UPDATE we1_site_log SET old_eq=$1 WHERE UPPER(TRIM(old_eq))=$2`, [toPlate, fromPlate]);
            await client.query(`UPDATE we1_site_log SET new_eq=$1 WHERE UPPER(TRIM(new_eq))=$2`, [toPlate, fromPlate]);
            await client.query(`UPDATE we1_driver_log SET plate_no=$1 WHERE UPPER(TRIM(plate_no))=$2`, [
                toPlate,
                fromPlate,
            ]);
            await client.query(`UPDATE we1_vtype_log SET plate_no=$1 WHERE UPPER(TRIM(plate_no))=$2`, [
                toPlate,
                fromPlate,
            ]);
            await client.query(`UPDATE we1_owner_log SET plate_no=$1 WHERE UPPER(TRIM(plate_no))=$2`, [
                toPlate,
                fromPlate,
            ]);
            await client.query(`UPDATE we1_santhook_log SET plate_no=$1 WHERE UPPER(TRIM(plate_no))=$2`, [
                toPlate,
                fromPlate,
            ]);
            await client.query(`UPDATE we1_payroll SET plate_no=$1 WHERE UPPER(TRIM(plate_no))=$2`, [
                toPlate,
                fromPlate,
            ]);
        };

        await client.query('BEGIN');

        if (id) {
            const prevRes = await client.query(`SELECT old_plate_no, new_plate_no FROM we1_plate_log WHERE id=$1`, [
                id,
            ]);
            if (prevRes.rows.length === 0) throw new Error('Plate log record not found.');
            const prevNewPlate = String(prevRes.rows[0].new_plate_no || '')
                .trim()
                .toUpperCase();

            if (prevNewPlate !== newPlate) {
                const dupCheck = await client.query(
                    `SELECT 1 FROM we1_own_eq_master WHERE UPPER(TRIM(plate_no)) = $1 LIMIT 1`,
                    [newPlate],
                );
                if (dupCheck.rows.length > 0) {
                    throw new Error(`Plate No "${newPlate}" already exists in Master table.`);
                }
                await cascadePlateRename(prevNewPlate, newPlate);
                await client.query(
                    `UPDATE we1_plate_log SET old_plate_no=$1 WHERE UPPER(TRIM(old_plate_no))=$2 AND id <> $3`,
                    [newPlate, prevNewPlate, id],
                );
            }

            await client.query(`UPDATE we1_plate_log SET new_plate_no=$1, change_date=$2, reason=$3 WHERE id=$4`, [
                newPlate,
                effectiveDate,
                reason || null,
                id,
            ]);
            await client.query('COMMIT');
            return res.json({ success: true, message: 'Plate log updated.', new_plate_no: newPlate });
        }

        if (oldPlate === newPlate) {
            throw new Error('New Plate No must be different from Old Plate No.');
        }

        const dupCheck = await client.query(
            `SELECT 1 FROM we1_own_eq_master WHERE UPPER(TRIM(plate_no)) = $1 LIMIT 1`,
            [newPlate],
        );
        if (dupCheck.rows.length > 0) {
            throw new Error(`Plate No "${newPlate}" already exists in Master table.`);
        }

        if (!fix_typo_only) {
            await client.query(
                `INSERT INTO we1_plate_log (old_plate_no, new_plate_no, change_date, reason, changed_by)
         VALUES ($1, $2, $3, $4, $5)`,
                [oldPlate, newPlate, effectiveDate, reason || null, username],
            );
        } else {
            await client.query(`UPDATE we1_plate_log SET old_plate_no=$1 WHERE UPPER(TRIM(old_plate_no))=$2`, [
                newPlate,
                oldPlate,
            ]);
            await client.query(`UPDATE we1_plate_log SET new_plate_no=$1 WHERE UPPER(TRIM(new_plate_no))=$2`, [
                newPlate,
                oldPlate,
            ]);
        }

        await cascadePlateRename(oldPlate, newPlate);

        await client.query('COMMIT');
        res.json({
            success: true,
            message: fix_typo_only
                ? `Plate corrected from ${oldPlate} to ${newPlate}.`
                : `Plate changed from ${oldPlate} to ${newPlate}.`,
            new_plate_no: newPlate,
        });
    } catch (error) {
        await client.query('ROLLBACK');
        res.json({ success: false, message: error.message });
    } finally {
        client.release();
    }
});

router.post('/plate-log/delete', verifyOwnEqEditor, async (req, res) => {
    try {
        const { id } = req.body;
        if (!id) throw new Error('Log ID is required.');
        await pool.query(`DELETE FROM we1_plate_log WHERE id=$1`, [id]);
        res.json({ success: true, message: 'Plate log deleted.' });
    } catch (error) {
        res.json({ success: false, message: error.message });
    }
});

// 4. Add New Vehicle (With Auto-Log Generation and Full Details)
router.post('/add', verifyOwnEqEditor, async (req, res) => {
    const client = await pool.connect();
    try {
        const {
            plate_no,
            mob_date,
            vehicle_type,
            driver_name,
            driver_mobile,
            joining_date,
            site_name,
            vehicle_owner,
            santhook,
            salary,
            status,
            note,
            old_eq,
            new_eq,
            iqama_no,
            iqama_expiry,
            licence_expiry,
            passport_no,
            passport_expiry,
            chassis_no,
            serial_no,
            eq_insurance_exp,
            fahs_mvpi_exp,
            op_card_exp,
            isthimaara_exp,
        } = req.body;

        if (!plate_no) throw new Error('Plate number is required.');

        const cleanPlate = plate_no.trim().toUpperCase();
        const val = (v) => (v && String(v).trim() !== '' ? v : null);

        await client.query('BEGIN');

        // 1. Insert to Master Table
        const query = `
        INSERT INTO we1_own_eq_master 
        (
          plate_no, mob_date, vehicle_type, driver_name, driver_mobile, 
          joining_date, site_name, vehicle_owner, santhook, salary, 
          status, note, old_eq, new_eq, chassis_no, 
          serial_no, eq_insurance_exp, fahs_mvpi_exp, op_card_exp, isthimaara_exp
        ) 
        VALUES (
          $1, $2, $3, $4, $5, 
          $6, $7, $8, $9, $10, 
          $11, $12, $13, $14, $15, 
          $16, $17, $18, $19, $20
        ) 
        ON CONFLICT (plate_no) DO UPDATE SET
          mob_date = EXCLUDED.mob_date,
          vehicle_type = EXCLUDED.vehicle_type,
          driver_name = EXCLUDED.driver_name,
          driver_mobile = EXCLUDED.driver_mobile,
          joining_date = EXCLUDED.joining_date,
          site_name = EXCLUDED.site_name,
          vehicle_owner = EXCLUDED.vehicle_owner,
          santhook = EXCLUDED.santhook,
          salary = EXCLUDED.salary,
          status = EXCLUDED.status,
          note = EXCLUDED.note,
          old_eq = EXCLUDED.old_eq,
          new_eq = EXCLUDED.new_eq,
          chassis_no = EXCLUDED.chassis_no,
          serial_no = EXCLUDED.serial_no,
          eq_insurance_exp = EXCLUDED.eq_insurance_exp,
          fahs_mvpi_exp = EXCLUDED.fahs_mvpi_exp,
          op_card_exp = EXCLUDED.op_card_exp,
          isthimaara_exp = EXCLUDED.isthimaara_exp
        `;
        const values = [
            cleanPlate,
            val(mob_date),
            val(vehicle_type),
            val(driver_name),
            val(driver_mobile),
            val(joining_date),
            val(site_name),
            val(vehicle_owner),
            val(santhook),
            val(salary),
            val(mob_date) ? val(status) || 'Running' : 'Ideal',
            val(note),
            val(old_eq),
            val(new_eq),
            val(chassis_no),
            val(serial_no),
            val(eq_insurance_exp),
            val(fahs_mvpi_exp),
            val(op_card_exp),
            val(isthimaara_exp),
        ];
        await client.query(query, values);

        // 2. Insert into Specific Logs Automatically (Always creates an initial row)
        await client.query(
            `INSERT INTO we1_site_log (plate_no, site_name, mob_date, old_eq, new_eq) VALUES ($1, $2, $3, $4, $5)`,
            [cleanPlate, val(site_name), val(mob_date), val(old_eq), val(new_eq)],
        );

        await client.query(
            `INSERT INTO we1_driver_log (plate_no, driver_name, driver_mobile, join_date, salary, iqama_no, iqama_expiry, licence_expiry, passport_no, passport_expiry) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
            [
                cleanPlate,
                val(driver_name),
                val(driver_mobile),
                val(joining_date),
                val(salary),
                val(iqama_no),
                val(iqama_expiry),
                val(licence_expiry),
                val(passport_no),
                val(passport_expiry),
            ],
        );

        await client.query(`INSERT INTO we1_vtype_log (plate_no, vehicle_type, start_date) VALUES ($1, $2, $3)`, [
            cleanPlate,
            val(vehicle_type),
            val(mob_date),
        ]);

        await client.query(`INSERT INTO we1_owner_log (plate_no, owner_name, start_date) VALUES ($1, $2, $3)`, [
            cleanPlate,
            val(vehicle_owner),
            val(mob_date),
        ]);

        await client.query(`INSERT INTO we1_santhook_log (plate_no, santhook_name, start_date) VALUES ($1, $2, $3)`, [
            cleanPlate,
            val(santhook),
            val(mob_date),
        ]);

        await client.query('COMMIT');
        res.json({
            success: true,
            message: 'Vehicle and initial logs successfully added.',
        });
    } catch (error) {
        await client.query('ROLLBACK');
        res.json({ success: false, message: error.message });
    } finally {
        client.release();
    }
});

// 5. Update Note (Double-click inline edit)
router.post('/update-note', verifyOwnEqEditor, async (req, res) => {
    try {
        const { plate_no, note } = req.body;
        if (!plate_no) throw new Error('Plate number is missing.');

        await pool.query('UPDATE we1_own_eq_master SET note = $1 WHERE UPPER(TRIM(plate_no)) = UPPER(TRIM($2))', [
            note,
            plate_no,
        ]);
        res.json({ success: true, message: 'Note updated successfully.' });
    } catch (error) {
        res.json({ success: false, message: error.message });
    }
});

// 5.1 Update Equipment Master Specs (Direct Data Edit)
router.post('/equipment/update-specs', verifyOwnEqEditor, async (req, res) => {
    try {
        const { plate_no, chassis_no, serial_no, eq_insurance_exp, fahs_mvpi_exp, op_card_exp, isthimaara_exp } =
            req.body;
        if (!plate_no) throw new Error('Plate number is missing.');

        const val = (v) => (v && String(v).trim() !== '' ? v : null);

        await pool.query(
            `UPDATE we1_own_eq_master 
       SET chassis_no = $1, 
           serial_no = $2, 
           eq_insurance_exp = $3, 
           fahs_mvpi_exp = $4,
           op_card_exp = $5,
           isthimaara_exp = $6 
       WHERE UPPER(TRIM(plate_no)) = UPPER(TRIM($7))`,
            [
                val(chassis_no),
                val(serial_no),
                val(eq_insurance_exp),
                val(fahs_mvpi_exp),
                val(op_card_exp),
                val(isthimaara_exp),
                plate_no.trim(),
            ],
        );

        res.json({
            success: true,
            message: 'Equipment specifications updated successfully.',
        });
    } catch (error) {
        res.json({ success: false, message: error.message });
    }
});

// 6. Verify Access Code for External Users
router.post('/verify-code', async (req, res) => {
    try {
        const { code } = req.body;
        const validCode = process.env.We1_own_EQ_DB;

        if (!validCode) {
            return res.json({
                success: false,
                message: 'Security code not configured in server.',
            });
        }

        if (code === validCode) {
            // 🟢 കോഡ് ശരിയാണെങ്കിൽ 12 മണിക്കൂർ വാലിഡിറ്റി ഉള്ള ഒരു Guest Token നൽകുന്നു
            const token = jwt.sign(
                {
                    module: 'we1_own_eq',
                    id: 9999,
                    username: 'External User',
                    role: 'Editor',
                    site_access: 'All',
                },
                JWT_SECRET,
                { expiresIn: '12h' },
            );
            res.json({ success: true, token: token });
        } else {
            res.json({ success: false, message: 'Invalid Access Code.' });
        }
    } catch (error) {
        res.json({ success: false, message: 'Server Error: ' + error.message });
    }
});

module.exports = router;
