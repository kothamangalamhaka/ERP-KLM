const fs = require('fs');
const path = require('path');
const pool = require('../config/db');
const nodemailer = require('nodemailer');
const fetch = require('node-fetch');

const MAIL_STATE_FILE = path.join(__dirname, 'we1_expiry_mail_state.json');

function getTodayIST() {
    return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
}

function getLastSentDate() {
    try {
        if (fs.existsSync(MAIL_STATE_FILE)) {
            const data = JSON.parse(fs.readFileSync(MAIL_STATE_FILE, 'utf8'));
            if (data && data.lastSentDate) return data.lastSentDate;
        }
    } catch (e) {}
    return '2026-12-06';
}

function updateLastSentDate() {
    try {
        fs.writeFileSync(MAIL_STATE_FILE, JSON.stringify({ lastSentDate: getTodayIST() }, null, 2), 'utf8');
    } catch (e) {}
}

function daysBetweenDates(fromYmd, toYmd) {
    const [y1, m1, d1] = fromYmd.split('-').map(Number);
    const [y2, m2, d2] = toYmd.split('-').map(Number);
    const dt1 = new Date(y1, m1 - 1, d1);
    const dt2 = new Date(y2, m2 - 1, d2);
    return Math.floor((dt2.getTime() - dt1.getTime()) / (1000 * 60 * 60 * 24));
}

async function hasAnyPendingExpiryData() {
    try {
        const res = await fetch('http://127.0.0.1:8001/py/api/we1-own-eq/expiry-tracker');
        if (!res.ok) return false;
        const json = await res.json();
        const rows = json.data || [];
        const keys = [
            'iqama_expiry_days',
            'licence_expiry_days',
            'passport_expiry_days',
            'eq_insurance_exp_days',
            'fahs_mvpi_exp_days',
            'op_card_exp_days',
            'isthimaara_exp_days',
        ];
        for (const r of rows) {
            for (const k of keys) {
                const d = r[k];
                if (d !== null && d !== undefined && d <= 30) {
                    return true;
                }
            }
        }
        return false;
    } catch (e) {
        return false;
    }
}

function formatDate(dateVal) {
    if (!dateVal) return '-';
    let d;
    if (dateVal instanceof Date) {
        d = dateVal;
    } else {
        const cleanStr = String(dateVal).split('T')[0].trim();
        d = new Date(cleanStr);
    }
    if (isNaN(d.getTime())) return '-';

    const day = String(d.getDate()).padStart(2, '0');
    const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const month = monthNames[d.getMonth()];
    return `${day}-${month}-${d.getFullYear()}`;
}

function getDaysRemaining(dateVal) {
    if (!dateVal || dateVal === 'null' || dateVal === 'undefined') return null;

    let target;
    if (dateVal instanceof Date) {
        target = new Date(dateVal.getTime());
    } else {
        const cleanStr = String(dateVal).split('T')[0].trim();
        target = new Date(cleanStr);
    }

    if (isNaN(target.getTime())) return null;

    const today = new Date();
    today.setHours(0, 0, 0, 0);
    target.setHours(0, 0, 0, 0);

    const diffTime = target.getTime() - today.getTime();
    return Math.ceil(diffTime / (1000 * 60 * 60 * 24));
}

async function sendTelegramMessage(text) {
    const token = process.env.TELEGRAM_BOT_TOKEN;
    const chatId = process.env.TELEGRAM_OWN_EXPIRY_ID;

    if (!token || !chatId) {
        console.warn('⚠️ Telegram configuration missing: TELEGRAM_BOT_TOKEN or TELEGRAM_OWN_EXPIRY_ID not set.');
        return false;
    }

    try {
        const response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                chat_id: chatId,
                text: text,
                parse_mode: 'HTML',
            }),
        });
        const resData = await response.json();
        if (!resData.ok) {
            console.error('❌ Telegram API Error Response:', resData.description);
            return false;
        }
        return true;
    } catch (err) {
        console.error('❌ Telegram Send Exception:', err.message);
        return false;
    }
}

async function fetchExpiryExcelBuffer() {
    const response = await fetch('http://127.0.0.1:8001/py/api/we1-own-eq/expiry-tracker/export');
    if (!response.ok) {
        throw new Error(`Python Excel export failed (${response.status})`);
    }
    return await response.buffer();
}

async function sendExpiryEmail(htmlTable, targetEmail = 'we1trackco@gmail.com') {
    const envRecipients = (process.env.OWN_EQ_EXP_ALERT_MAIL || '')
        .split(',')
        .map((e) => e.trim())
        .filter(Boolean);
    const recipients = Array.from(new Set([...envRecipients, targetEmail].filter(Boolean))).join(', ');

    const user = process.env.EMAIL_USER;
    const pass = process.env.EMAIL_PASS;

    if (!recipients || !user || !pass) {
        console.warn('⚠️ Email configuration missing: EMAIL_USER or EMAIL_PASS not set.');
        return false;
    }

    let excelBuffer = null;
    try {
        excelBuffer = await fetchExpiryExcelBuffer();
    } catch (exErr) {
        console.warn('⚠️ Could not attach Excel to expiry email:', exErr.message);
    }

    const transporter = nodemailer.createTransport({
        service: 'gmail',
        auth: { user, pass },
    });

    const todayStr = new Date().toLocaleDateString('en-CA');
    const mailOptions = {
        from: `"We1 Track Web Admin" <${user}>`,
        to: recipients,
        subject: `⚠️ We1 Own Equipment Expiry Report - ${formatDate(new Date())}`,
        html: `
      <h3>We1 Own Equipment Expiry Alert Report</h3>
      <p>Following equipment items are expired or expiring within 30 days (full multi-tab Excel report attached):</p>
      ${htmlTable || '<p>Please find the attached multi-tab Expiry Report Excel.</p>'}
      <br>
      <p style="font-size:12px; color:#666;">Sent by We1 Track Web Admin.</p>
    `,
        ...(excelBuffer
            ? {
                  attachments: [
                      {
                          filename: `We1_Own_EQ_Expiry_Tracker_${todayStr}.xlsx`,
                          content: excelBuffer,
                          contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
                      },
                  ],
              }
            : {}),
    };

    try {
        const info = await transporter.sendMail(mailOptions);
        updateLastSentDate();
        console.log('📧 Expiry Alert Email Sent Successfully! Message ID:', info.messageId);
        return true;
    } catch (err) {
        console.error('❌ Email Send Exception:', err.message);
        return false;
    }
}

async function checkAndSendOwnEqAlerts(isTest = false) {
    try {
        console.log('🔍 Fetching Running/Mobilizing Equipment from DB...');
        const query = `
      SELECT 
        m.plate_no,
        m.vehicle_type,
        m.site_name,
        m.driver_name,
        m.chassis_no,
        m.serial_no,
        m.eq_insurance_exp,
        m.fahs_mvpi_exp,
        m.op_card_exp,
        m.isthimaara_exp,
        d.iqama_no,
        d.iqama_expiry,
        d.licence_expiry,
        d.passport_no,
        d.passport_expiry
      FROM we1_own_eq_master m
      LEFT JOIN LATERAL (
        SELECT iqama_no, iqama_expiry, licence_expiry, passport_no, passport_expiry
        FROM we1_driver_log
        WHERE UPPER(TRIM(plate_no)) = UPPER(TRIM(m.plate_no))
        ORDER BY COALESCE(join_date, '1970-01-01'::date) DESC, id DESC
        LIMIT 1
      ) d ON true
      WHERE m.status = 'Running' OR m.status = 'Mobilizing'
      ORDER BY m.id ASC
    `;

        const result = await pool.query(query);
        const rows = result.rows;
        console.log(`📊 Found ${rows.length} active equipment records.`);

        const alertItems = [];
        let shouldTriggerEmail = false;
        const emailMilestoneDays = [5, 10, 15, 20, 25, 30];

        for (const row of rows) {
            const iqamaDays = getDaysRemaining(row.iqama_expiry);
            const licenceDays = getDaysRemaining(row.licence_expiry);
            const passportDays = getDaysRemaining(row.passport_expiry);
            const insuranceDays = getDaysRemaining(row.eq_insurance_exp);
            const fahsDays = getDaysRemaining(row.fahs_mvpi_exp);
            const opCardDays = getDaysRemaining(row.op_card_exp);
            const isthimaaraDays = getDaysRemaining(row.isthimaara_exp);

            // Condition: Expired (< 0) or Expiring in next 30 days (<= 30)
            const hasAlert =
                (iqamaDays !== null && iqamaDays <= 30) ||
                (licenceDays !== null && licenceDays <= 30) ||
                (passportDays !== null && passportDays <= 30) ||
                (insuranceDays !== null && insuranceDays <= 30) ||
                (fahsDays !== null && fahsDays <= 30) ||
                (opCardDays !== null && opCardDays <= 30) ||
                (isthimaaraDays !== null && isthimaaraDays <= 30);

            if (!hasAlert) continue;

            alertItems.push({
                ...row,
                iqamaDays,
                licenceDays,
                passportDays,
                insuranceDays,
                fahsDays,
                opCardDays,
                isthimaaraDays,
            });

            // Email Rule: Trigger ONLY if at least one item hits 5, 10, 15, 20, 25, or 30 days
            [iqamaDays, licenceDays, passportDays, insuranceDays, fahsDays, opCardDays, isthimaaraDays].forEach((d) => {
                if (d !== null && (emailMilestoneDays.includes(d) || (isTest && d <= 30))) {
                    shouldTriggerEmail = true;
                }
            });
        }

        console.log(`⚠️ Total Expiry Alert Items found: ${alertItems.length}`);

        if (alertItems.length === 0) {
            console.log('✅ All equipment and driver documents are valid (> 30 days). No alerts needed.');
            return;
        }

        // 1. Send Individual Telegram Message per Plate
        console.log('📲 Sending Telegram Alerts...');
        for (const item of alertItems) {
            let msg = `<b>Plate NO ::</b> ${item.plate_no || '-'}\n`;
            msg += `<b>Vehicle Type ::</b> ${item.vehicle_type || '-'}\n`;
            msg += `<b>Site Name ::</b> ${item.site_name || '-'}\n\n`;
            msg += `<b>Driver Name ::</b> ${item.driver_name || '-'}\n`;

            if (item.iqamaDays !== null && item.iqamaDays <= 30) {
                const tag =
                    item.iqamaDays < 0
                        ? `(EXPIRED ${Math.abs(item.iqamaDays)} days ago)`
                        : `(${item.iqamaDays} days count)`;
                msg += `IQAMA Exp :: ${formatDate(item.iqama_expiry)} ${tag}\n`;
                msg += `IQAMA No :: ${item.iqama_no || '-'}\n`;
            }

            if (item.licenceDays !== null && item.licenceDays <= 30) {
                const tag =
                    item.licenceDays < 0
                        ? `(EXPIRED ${Math.abs(item.licenceDays)} days ago)`
                        : `(${item.licenceDays} days count)`;
                msg += `Licence Exp :: ${formatDate(item.licence_expiry)} ${tag}\n`;
            }

            if (item.passportDays !== null && item.passportDays <= 30) {
                const tag =
                    item.passportDays < 0
                        ? `(EXPIRED ${Math.abs(item.passportDays)} days ago)`
                        : `(${item.passportDays} days count)`;
                msg += `Passport Exp :: ${formatDate(item.passport_expiry)} ${tag}\n`;
                msg += `Passport No :: ${item.passport_no || '-'}\n`;
            }

            let eqSection = '';
            let hasEq = false;

            if (item.insuranceDays !== null && item.insuranceDays <= 30) {
                const tag =
                    item.insuranceDays < 0
                        ? `(EXPIRED ${Math.abs(item.insuranceDays)} days ago)`
                        : `(${item.insuranceDays} days count)`;
                eqSection += `EQ Insurance :: ${formatDate(item.eq_insurance_exp)} ${tag}\n`;
                hasEq = true;
            }

            if (item.fahsDays !== null && item.fahsDays <= 30) {
                const tag =
                    item.fahsDays < 0
                        ? `(EXPIRED ${Math.abs(item.fahsDays)} days ago)`
                        : `(${item.fahsDays} days count)`;
                eqSection += `FAHS :: ${formatDate(item.fahs_mvpi_exp)} ${tag}\n`;
                eqSection += `Chassis No :: ${item.chassis_no || '-'}\n`;
                eqSection += `Serial No :: ${item.serial_no || '-'}\n`;
                hasEq = true;
            }

            if (item.opCardDays !== null && item.opCardDays <= 30) {
                const tag =
                    item.opCardDays < 0
                        ? `(EXPIRED ${Math.abs(item.opCardDays)} days ago)`
                        : `(${item.opCardDays} days count)`;
                eqSection += `Operation Card Exp :: ${formatDate(item.op_card_exp)} ${tag}\n`;
                hasEq = true;
            }

            if (item.isthimaaraDays !== null && item.isthimaaraDays <= 30) {
                const tag =
                    item.isthimaaraDays < 0
                        ? `(EXPIRED ${Math.abs(item.isthimaaraDays)} days ago)`
                        : `(${item.isthimaaraDays} days count)`;
                eqSection += `Isthimaara Exp :: ${formatDate(item.isthimaara_exp)} ${tag}\n`;
                hasEq = true;
            }

            if (hasEq) {
                msg += `\n${eqSection}`;
            }

            const sent = await sendTelegramMessage(msg);
            if (sent) console.log(`   ✔️ Telegram sent for Plate: ${item.plate_no}`);
            await new Promise((r) => setTimeout(r, 500));
        }

        // 2. Send Consolidated Email Table
        if (shouldTriggerEmail && alertItems.length > 0) {
            console.log('📨 Generating and Sending Expiry Email Table...');
            const getExpiryCellStyle = (days) => {
                if (days === null || days === undefined) return '';
                if (days < 0) {
                    return 'background-color: #dc3545; color: #ffffff; font-weight: bold; text-align: center;';
                } else if (days <= 30) {
                    return 'background-color: #fff3cd; color: #d97706; font-weight: bold; text-align: center;';
                }
                return '';
            };

            let tableHtml = `
        <table border="1" cellpadding="6" cellspacing="0" style="border-collapse:collapse; font-family:Arial, sans-serif; font-size:12px; width:100%;">
          <tr style="background:#f2f2f2; text-align:left;">
            <th>SN</th>
            <th>Vehicle Type</th>
            <th>Plate No</th>
            <th>Driver Name</th>
            <th>Site Name</th>
            <th>IQAMA No</th>
            <th>IQAMA Exp</th>
            <th>License Expiry</th>
            <th>Passport No</th>
            <th>Passport Exp</th>
            <th>Chassis No</th>
            <th>Serial No</th>
            <th>EQ Insurance Exp</th>
            <th>FAHS/MVPI</th>
            <th>Operation Card Exp</th>
            <th>Isthimaara Exp</th>
          </tr>
      `;

            alertItems.forEach((r, idx) => {
                tableHtml += `
          <tr>
            <td style="text-align: center;">${idx + 1}</td>
            <td>${r.vehicle_type || '-'}</td>
            <td><strong>${r.plate_no || '-'}</strong></td>
            <td>${r.driver_name || '-'}</td>
            <td>${r.site_name || '-'}</td>
            <td>${r.iqama_no || '-'}</td>
            <td style="${getExpiryCellStyle(r.iqamaDays)}">${formatDate(r.iqama_expiry)}</td>
            <td style="${getExpiryCellStyle(r.licenceDays)}">${formatDate(r.licence_expiry)}</td>
            <td>${r.passport_no || '-'}</td>
            <td style="${getExpiryCellStyle(r.passportDays)}">${formatDate(r.passport_expiry)}</td>
            <td>${r.chassis_no || '-'}</td>
            <td>${r.serial_no || '-'}</td>
            <td style="${getExpiryCellStyle(r.insuranceDays)}">${formatDate(r.eq_insurance_exp)}</td>
            <td style="${getExpiryCellStyle(r.fahsDays)}">${formatDate(r.fahs_mvpi_exp)}</td>
            <td style="${getExpiryCellStyle(r.opCardDays)}">${formatDate(r.op_card_exp)}</td>
            <td style="${getExpiryCellStyle(r.isthimaaraDays)}">${formatDate(r.isthimaara_exp)}</td>
          </tr>
        `;
            });

            tableHtml += `</table>`;
            await sendExpiryEmail(tableHtml);
        } else {
            const lastSent = getLastSentDate();
            const todayIst = getTodayIST();
            const gapDays = daysBetweenDates(lastSent, todayIst);

            if (gapDays >= 7) {
                const hasData = await hasAnyPendingExpiryData();
                if (hasData) {
                    console.log(`📧 7-Day Backup Trigger (${gapDays} days since last mail): Sending Expiry Excel...`);
                    await sendExpiryExcelReportNow('we1trackco@gmail.com');
                } else {
                    console.log('ℹ️ 7-Day Backup skipped: No expired or expiring (≤ 30 days) records found.');
                }
            } else {
                console.log(`ℹ️ Email not triggered (No milestone met today; ${gapDays}/7 days since last mail).`);
            }
        }
    } catch (error) {
        console.error('❌ Error in checkAndSendOwnEqAlerts:', error.message);
    }
}

async function buildExpirySummaryHtml() {
    try {
        const res = await fetch('http://127.0.0.1:8001/py/api/we1-own-eq/expiry-tracker');
        if (!res.ok) return '';
        const json = await res.json();
        const rows = json.data || [];

        const categories = [
            { key: 'iqama_expiry', label: 'IQAMA' },
            { key: 'licence_expiry', label: 'Driving Licence' },
            { key: 'passport_expiry', label: 'Passport' },
            { key: 'eq_insurance_exp', label: 'Equipment Insurance' },
            { key: 'fahs_mvpi_exp', label: 'FAHS / MVPI' },
            { key: 'op_card_exp', label: 'Operation Card' },
            { key: 'isthimaara_exp', label: 'Isthimaara' },
        ];

        let totalExpired = 0;
        let totalSoon = 0;

        const tableRows = categories
            .map((cat) => {
                let expired = 0;
                let soon = 0;
                for (const r of rows) {
                    const d = r[`${cat.key}_days`];
                    if (d !== null && d !== undefined) {
                        if (d < 0) expired++;
                        else if (d <= 30) soon++;
                    }
                }
                totalExpired += expired;
                totalSoon += soon;
                const catTotal = expired + soon;
                return `
          <tr>
            <td style="padding:9px 12px; border-bottom:1px solid #e2e8f0; font-weight:600; color:#0f172a;">${cat.label}</td>
            <td style="padding:9px 12px; border-bottom:1px solid #e2e8f0; text-align:center; color:${expired > 0 ? '#dc2626' : '#64748b'}; font-weight:700;">${expired}</td>
            <td style="padding:9px 12px; border-bottom:1px solid #e2e8f0; text-align:center; color:${soon > 0 ? '#d97706' : '#64748b'}; font-weight:700;">${soon}</td>
            <td style="padding:9px 12px; border-bottom:1px solid #e2e8f0; text-align:center; font-weight:700; color:#0f172a;">${catTotal}</td>
          </tr>
        `;
            })
            .join('');

        return `
      <table style="width:100%; border-collapse:collapse; margin:16px 0; font-size:13px; border:1px solid #cbd5e1;">
        <thead>
          <tr style="background:#0f172a; color:#ffffff;">
            <th style="padding:10px 12px; text-align:left;">Document Category</th>
            <th style="padding:10px 12px; text-align:center;">Expired</th>
            <th style="padding:10px 12px; text-align:center;">Expiring (≤ 30 Days)</th>
            <th style="padding:10px 12px; text-align:center;">Total Pending</th>
          </tr>
        </thead>
        <tbody>
          ${tableRows}
          <tr style="background:#f8fafc;">
            <td style="padding:10px 12px; font-weight:800; color:#0f172a;">Grand Total</td>
            <td style="padding:10px 12px; text-align:center; font-weight:800; color:#dc2626;">${totalExpired}</td>
            <td style="padding:10px 12px; text-align:center; font-weight:800; color:#d97706;">${totalSoon}</td>
            <td style="padding:10px 12px; text-align:center; font-weight:800; color:#0f172a;">${totalExpired + totalSoon}</td>
          </tr>
        </tbody>
      </table>
    `;
    } catch (err) {
        return '';
    }
}

async function sendExpiryExcelReportNow(targetEmail = 'we1trackco@gmail.com') {
    const user = process.env.EMAIL_USER;
    const pass = process.env.EMAIL_PASS;
    if (!user || !pass) {
        throw new Error('EMAIL_USER or EMAIL_PASS is not configured in .env');
    }

    const [excelBuffer, summaryTableHtml] = await Promise.all([fetchExpiryExcelBuffer(), buildExpirySummaryHtml()]);

    const transporter = nodemailer.createTransport({
        service: 'gmail',
        auth: { user, pass },
    });

    const todayStr = new Date().toLocaleDateString('en-CA');
    const displayDate = formatDate(new Date());
    const info = await transporter.sendMail({
        from: `"We1 Track Web Admin" <${user}>`,
        to: targetEmail,
        subject: `Action Required: We1 Own Equipment & Driver Document Expiry Report (${displayDate})`,
        html: `
      <div style="font-family:Segoe UI,Arial,sans-serif; max-width:680px; margin:0 auto; border:1px solid #e2e8f0; border-radius:10px; overflow:hidden; color:#1e293b;">
        <div style="background:#0f172a; color:#ffffff; padding:18px 24px;">
          <h2 style="margin:0; font-size:18px;">We1 Track — Document Renewal &amp; Expiry Notice</h2>
          <p style="margin:4px 0 0; font-size:12px; color:#94a3b8;">Report Date: ${displayDate}</p>
        </div>
        <div style="padding:22px 24px; line-height:1.6; font-size:14px;">
          <p style="margin-top:0;">Dear Team,</p>
          <p>
            Please find attached the consolidated multi-tab Excel report listing all <strong>expired</strong> and <strong>expiring (within 30 days)</strong> driver and equipment compliance documents.
          </p>
          ${summaryTableHtml}
          <div style="background:#fef2f2; border-left:4px solid #dc2626; padding:12px 14px; border-radius:6px; margin:16px 0; font-size:13px;">
            <strong style="color:#991b1b;">Required Action:</strong>
            <ul style="margin:6px 0 0; padding-left:18px; color:#7f1d1d;">
              <li>Prioritize all <strong>Expired</strong> documents for immediate renewal to prevent site or legal disruptions.</li>
              <li>Initiate renewals for items expiring within the next <strong>30 days</strong>.</li>
              <li>Please share updated document copies and new expiry dates so records can be updated in We1 Track.</li>
            </ul>
          </div>
          <p style="margin-bottom:0;">
            Best regards,<br />
            <strong>We1 Track Web Admin</strong><br />
            <span style="font-size:12px; color:#64748b;">Automated Fleet &amp; Compliance System</span>
          </p>
        </div>
      </div>
    `,
        attachments: [
            {
                filename: `We1_Own_EQ_Expiry_Tracker_${todayStr}.xlsx`,
                content: excelBuffer,
                contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            },
        ],
    });
    updateLastSentDate();
    return info;
}

module.exports = { checkAndSendOwnEqAlerts, sendExpiryExcelReportNow };
