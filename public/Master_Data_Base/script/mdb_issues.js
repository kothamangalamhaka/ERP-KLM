const MDB_REVIEW_KEY = '_MDB_ISSUE_REVIEWS';
const DAY_MS = 24 * 60 * 60 * 1000;
const EXCLUDED_OWNER_MOBILES = new Set(['966553610195', '9660553610195', '553610195', '0553610195']);
const EXCLUDED_OWNER_MOBILE_NAMES = new Set(['DRIVER IS THE OWNER']);
const ACTIVE_RECORD_STATUSES = new Set(['RUNNING', 'MOBILIZING', 'MOBILISING']);
const NO_DATA_FIELD_KEYS = [
    'plate',
    'site',
    'iqamaNo',
    'iqamaExpiry',
    'licenceExpiry',
    'insuranceExpiry',
    'fahsExpiry',
    'eqTuvExpiry',
    'operatorTuvExpiry',
    'driver',
    'driverMobile',
    'owner',
    'ownerMobile',
];

const issueToken = localStorage.getItem('erpToken');
const issueUser = JSON.parse(localStorage.getItem('erpUser') || 'null');
let issueRecords = [];
let toastTimer;
let activeExcelFilter = null;
let isWorkStartEditing = false;
let pendingWorkStartEdits = new Map();
let isPlateOwnerEditing = false;
let pendingPlateOwnerEdits = new Map();
let isOwnerMobileEditing = false;
let pendingOwnerMobileEdits = new Map();
const tableExcelFilters = new Map();
const tableSorts = new Map();
const EXPIRY_EXPORT_SCOPES = {
    site: { label: 'Site', columnLabel: 'Site' },
    fieldCo: { label: 'Field CO', columnLabel: 'Field Co' },
    siteCo: { label: 'Site CO', columnLabel: 'Site Co' },
};

const FIELD_ALIASES = {
    plate: ['PLATE NUMBER', 'PLATE NO'],
    vehicleType: ['TYPE OF VEHICLE', 'VEHICLE TYPE', 'EQUIPMENT TYPE', 'EQ TYPE'],
    workStart: ['WORK START'],
    equipmentReached: ['EQUIPMENT REACHED AT SITE'],
    lastWorking: ['LAST WORKING DAY'],
    site: ['SITE', 'SITE NAME'],
    ifSub: ['IF SUB', 'SUB COMPANY'],
    company: ['COMPANY'],
    customer: ['CUSTOMER'],
    status: ['STATUS'],
    owner: ['OWNER NAME', 'OWNER'],
    ownerMobile: ['OWNER NUMBER', 'MOBILE (OWNER)', 'OWNER MOBILE', 'OWNER MOBILE NO'],
    driver: ['DRIVER NAME', 'DRIVER'],
    driverMobile: ['MOBILE', 'MOBILE (DRIVER)', 'DRIVER MOBILE', 'DRIVER MOBILE NO', 'DRIVER NUMBER'],
    chassisNo: ['CHASSIS NUMBER', 'CHASSIS NO', 'CHASIS NUMBER', 'CHASIS NO', 'VIN', 'VIN NO'],
    serialNo: ['SERIAL NUMBER', 'SERIAL NO', 'EQ SERIAL NO', 'EQUIPMENT SERIAL NO'],
    iqamaNo: ['IQAMA NUMBER', 'IQAMA NO'],
    iqamaExpiry: ['IQAMA EXPIRE DATE', 'IQAMA EXPIRE'],
    licenceExpiry: ['LICENSE EXPIRE DATE', 'LICENSE EXPIRE', 'LICENCE EXPIRE DATE', 'LICENCE EXPIRE'],
    insuranceExpiry: ['EQ INSURANSE EXPIRE DATE', 'EQ INSURANCE EXPIRE DATE', 'EQ INSURAN', 'EQ INSURANCE'],
    fahsExpiry: ['FAHS MVPI EXPIRE', 'FAHS MVPI', 'FAHS MVPI EXPIRE DATE'],
    operatorTuvExpiry: [
        'OPERATOR TUV EXPIRE DATE',
        'OPERATOR TUV EXPIRY DATE',
        'OPERATOR TUV EXPIRE',
        'OPERATOR TUV EXPIRY',
        'OPERATOR TUV',
    ],
    eqTuvExpiry: ['EQ TUV EXPIRE DATE', 'EQ TUV EXPIRY DATE', 'EQ TUV EXPIRE', 'EQ TUV EXPIRY', 'EQ TUV'],
    fieldCo: ['FIELD COORDINATOR', 'FIELD CO'],
    siteCo: ['SITE COORDINATOR', 'SITE CO'],
};

if (!issueToken || !issueUser) {
    window.location.replace('index.html');
} else {
    document.getElementById('currentUserName').innerText = issueUser.username || 'User';
    initializeIssueScreen();
}

function initializeIssueScreen() {
    document.querySelectorAll('.ribbon-button').forEach((button) => {
        button.addEventListener('click', () => {
            document.querySelectorAll('.ribbon-button').forEach((item) => item.classList.remove('active'));
            document.querySelectorAll('.issue-panel').forEach((panel) => panel.classList.remove('active'));
            button.classList.add('active');
            document.getElementById(button.dataset.panel).classList.add('active');
        });
    });

    document.addEventListener('click', (event) => {
        const popup = document.getElementById('excelFilterPopup');
        if (!event.target.closest('#excelFilterPopup') && !event.target.closest('.excel-filter-button')) {
            popup.classList.remove('show');
        }

        if (!event.target.closest('#expiryExportControl')) {
            closeExpiryExportMenu();
        }
    });

    document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') closeExpiryExportMenu();
    });

    loadIssueData();
}

async function loadIssueData() {
    setLoading(true);
    try {
        const response = await fetch('/api/mdb-issues', {
            headers: { Authorization: `Bearer ${issueToken}` },
        });

        if (response.status === 401 || response.status === 403) {
            clearIssueSession();
            return;
        }

        const data = await response.json();
        if (!response.ok || !data.success) {
            throw new Error(data.message || 'Unable to load Master Database issues.');
        }

        issueRecords = (data.records || []).map(normalizeRecord);
        tableExcelFilters.clear();
        tableSorts.clear();
        renderAllIssues();
        showToast(`Checked ${issueRecords.length} Master Database records.`);
    } catch (error) {
        showToast(error.message || 'Unable to load issue data.', true);
    } finally {
        setLoading(false);
    }
}

function applySilentRecordUpdate(dbId, fieldUpdates = {}, reviewUpdate = null) {
    const idx = issueRecords.findIndex((r) => r.id === dbId);
    if (idx === -1) return;

    const current = issueRecords[idx];
    const updatedData = { ...(current.data || {}) };

    Object.entries(fieldUpdates).forEach(([key, val]) => {
        const targetKey = Object.keys(updatedData).find((k) => normalizeKey(k) === normalizeKey(key)) || key;
        updatedData[targetKey] = val;
    });

    if (reviewUpdate && reviewUpdate.issueKey) {
        const existingReviews =
            updatedData[MDB_REVIEW_KEY] && typeof updatedData[MDB_REVIEW_KEY] === 'object'
                ? { ...updatedData[MDB_REVIEW_KEY] }
                : {};
        existingReviews[reviewUpdate.issueKey] = reviewUpdate.review;
        updatedData[MDB_REVIEW_KEY] = existingReviews;
    }

    // Open expiry sub-tables & scroll positions save cheyyunnu
    const openExpiryIds = [...document.querySelectorAll('#expiryTables .table-card')]
        .filter((card) => getComputedStyle(card).display !== 'none')
        .map((card) => card.dataset.tableId);

    const scrollPositions = new Map();
    document.querySelectorAll('.table-card').forEach((card) => {
        const scroller = card.querySelector('.table-scroll');
        if (scroller && card.dataset.tableId) {
            scrollPositions.set(card.dataset.tableId, {
                top: scroller.scrollTop,
                left: scroller.scrollLeft,
            });
        }
    });

    // Single record maathram re-normalize cheyyunnu (filters/sorts clear cheyyathe)
    issueRecords[idx] = normalizeRecord({
        id: current.id,
        sn: current.sn,
        plate_number: current.plate,
        site: current.site,
        record_data: updatedData,
    });

    renderAllIssues();

    // Open expiry sub-tables restore cheyyunnu
    openExpiryIds.forEach((tableId) => {
        const card = document.querySelector(`[data-table-id="${cssEscape(tableId)}"]`);
        if (card) card.style.display = 'block';
    });

    // Ella tables-ilum നിലവിലുള്ള Excel filters & sorts veendum apply cheyyunnu
    document.querySelectorAll('.table-card').forEach((card) => {
        const tableId = card.dataset.tableId;
        if (tableId) applyTableExcelFilters(tableId);
    });

    // Scroll positions restore cheyyunnu
    scrollPositions.forEach((pos, tableId) => {
        const card = document.querySelector(`[data-table-id="${cssEscape(tableId)}"]`);
        const scroller = card?.querySelector('.table-scroll');
        if (scroller) {
            scroller.scrollTop = pos.top;
            scroller.scrollLeft = pos.left;
        }
    });
}

function normalizeRecord(record) {
    const data = record.record_data || {};
    const reviewRoot = data[MDB_REVIEW_KEY];
    const reviews = reviewRoot && typeof reviewRoot === 'object' && !Array.isArray(reviewRoot) ? reviewRoot : {};

    return {
        id: record.id,
        sn: record.sn,
        data,
        reviews,
        plate: getField(data, FIELD_ALIASES.plate) || record.plate_number || '',
        vehicleType: getField(data, FIELD_ALIASES.vehicleType),
        workStart: getField(data, FIELD_ALIASES.workStart),
        equipmentReached: getField(data, FIELD_ALIASES.equipmentReached),
        lastWorking: getField(data, FIELD_ALIASES.lastWorking),
        site: getField(data, FIELD_ALIASES.site) || record.site || '',
        ifSub: getField(data, FIELD_ALIASES.ifSub),
        company: getField(data, FIELD_ALIASES.company),
        customer: getField(data, FIELD_ALIASES.customer),
        status: getField(data, FIELD_ALIASES.status),
        owner: getField(data, FIELD_ALIASES.owner),
        ownerMobile: getField(data, FIELD_ALIASES.ownerMobile),
        driver: getField(data, FIELD_ALIASES.driver),
        driverMobile: getField(data, FIELD_ALIASES.driverMobile),
        chassisNo: getField(data, FIELD_ALIASES.chassisNo),
        serialNo: getField(data, FIELD_ALIASES.serialNo),
        iqamaNo: getField(data, FIELD_ALIASES.iqamaNo),
        iqamaExpiry: getField(data, FIELD_ALIASES.iqamaExpiry),
        licenceExpiry: getField(data, FIELD_ALIASES.licenceExpiry),
        insuranceExpiry: getField(data, FIELD_ALIASES.insuranceExpiry),
        fahsExpiry: getField(data, FIELD_ALIASES.fahsExpiry),
        operatorTuvExpiry: getField(data, FIELD_ALIASES.operatorTuvExpiry),
        eqTuvExpiry: getField(data, FIELD_ALIASES.eqTuvExpiry),
        fieldCo: getField(data, FIELD_ALIASES.fieldCo),
        siteCo: getField(data, FIELD_ALIASES.siteCo),
    };
}

function normalizeKey(value) {
    return String(value || '')
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, '');
}

function normalizeName(value) {
    return String(value || '')
        .normalize('NFKC')
        .replace(/[\u200B-\u200D\uFEFF]/g, '')
        .trim()
        .toUpperCase()
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .replace(/\s+/g, ' ');
}

function normalizeMobile(value) {
    return String(value || '')
        .replace(/\D/g, '')
        .replace(/^00/, '');
}

function getField(data, aliases) {
    const normalizedAliases = aliases.map(normalizeKey);
    const key = Object.keys(data).find((item) => normalizedAliases.includes(normalizeKey(item)));
    const value = key ? data[key] : '';
    return value === null || value === undefined ? '' : String(value).trim();
}

function parseDateValue(value) {
    if (!value) return null;
    const input = String(value).trim();
    let match;

    if ((match = input.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/))) {
        return validUtcDate(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
    }

    if ((match = input.match(/^(\d{1,2})[\s./-]([A-Za-z]{3,9}|\d{1,2})[\s./-](\d{2,4})$/))) {
        const monthPart = match[2];
        const monthNames = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
        const month = /^\d+$/.test(monthPart)
            ? Number(monthPart) - 1
            : monthNames.indexOf(monthPart.substring(0, 3).toUpperCase());
        const year = match[3].length === 2 ? 2000 + Number(match[3]) : Number(match[3]);
        return validUtcDate(year, month, Number(match[1]));
    }

    return null;
}

function validUtcDate(year, month, day) {
    if (!Number.isInteger(year) || month < 0 || month > 11 || day < 1 || day > 31) return null;
    const date = new Date(Date.UTC(year, month, day));
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month || date.getUTCDate() !== day) return null;
    return date;
}

function dayDifference(later, earlier) {
    return Math.round((later.getTime() - earlier.getTime()) / DAY_MS);
}

function renderAllIssues() {
    const workStartIssues = buildWorkStartIssues();
    const ownerIssues = buildOwnerIssues();
    const siteEndIssues = buildSiteEndIssues();
    const noOwnerIssues = buildNoOwnerIssues();
    const expiryIssues = buildExpiryIssues();
    const noDataIssues = buildNoDataIssues();

    renderWorkStartIssues(workStartIssues);
    renderOwnerIssues(ownerIssues);
    renderSiteEndIssues(siteEndIssues);
    renderNoOwnerIssues(noOwnerIssues);
    renderExpiryIssues(expiryIssues);
    renderNoDataIssues(noDataIssues);

    setCount('workStartCount', workStartIssues.filter((row) => !row.cleared).length);
    setCount('ownerCount', getOpenOwnerIssueCount(ownerIssues));
    setCount('siteEndCount', siteEndIssues.length);
    setCount('noOwnerCount', noOwnerIssues.length);
    setCount('expiryCount', getExpiryIssueCount(expiryIssues));
    setCount('noDataCount', noDataIssues.length);

    applyMdbDeepLink();
}

function applyMdbDeepLink() {
    if (window._mdbDeepLinkApplied) return;
    window._mdbDeepLinkApplied = true;
    const params = new URLSearchParams(window.location.search);
    const targetPanel = params.get('panel');
    const targetSub = params.get('sub');
    if (!targetPanel) return;

    const ribbonBtn = document.querySelector(`.ribbon-button[data-panel="${cssEscape(targetPanel)}"]`);
    if (ribbonBtn) {
        ribbonBtn.click();
    }

    if (targetSub) {
        const subCard = document.querySelector(`[data-table-id="${cssEscape(targetSub)}"]`);
        const subBtn = document.querySelector(`.expiry-sub-btn[onclick*="'${targetSub}'"]`);
        if (subCard && subBtn) {
            const isHidden = subCard.style.display === 'none' || getComputedStyle(subCard).display === 'none';
            if (isHidden) {
                subBtn.click();
            }
            subCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
    }
}

function buildWorkStartIssues() {
    return issueRecords
        .map((record) => {
            const workStartDate = parseDateValue(record.workStart);
            const reachedDate = parseDateValue(record.equipmentReached);
            if (!record.workStart && !record.equipmentReached) return null;
            const gap = workStartDate && reachedDate ? dayDifference(workStartDate, reachedDate) : null;
            if (gap !== null && (gap === 0 || (gap > 0 && gap <= 10))) return null;
            const review = record.reviews.work_start_gap || {};
            return { ...record, gap, review, cleared: review.cleared === true };
        })
        .filter(Boolean)
        .sort((a, b) => {
            if (Number(a.cleared) !== Number(b.cleared)) {
                return Number(a.cleared) - Number(b.cleared);
            }
            const aGap = Number.isFinite(a.gap) ? a.gap : 0;
            const bGap = Number.isFinite(b.gap) ? b.gap : 0;
            const aNeg = aGap < 0;
            const bNeg = bGap < 0;
            if (aNeg && !bNeg) return -1;
            if (!aNeg && bNeg) return 1;
            if (aNeg && bNeg) return aGap - bGap;
            return bGap - aGap;
        });
}

function buildOwnerIssues() {
    const plateGroups = groupBy(issueRecords, (record) => normalizeKey(record.plate));
    const mobileGroups = groupBy(issueRecords, (record) => normalizeMobile(record.ownerMobile));
    const ownerGroups = groupBy(issueRecords, (record) => normalizeName(record.owner));

    const byPlate = buildPlateOwnerConflicts(plateGroups);
    const byMobile = buildMobileOwnerConflicts(mobileGroups);
    const byOwner = buildOwnerMobileConflicts(ownerGroups);

    return { byPlate, byMobile, byOwner };
}

function buildPlateOwnerConflicts(groups) {
    const output = [];

    groups.forEach((rows) => {
        const ownerGroups = new Map();
        rows.forEach((row) => {
            const ownerKey = normalizeName(row.owner);
            if (!ownerKey) return;
            if (!ownerGroups.has(ownerKey)) ownerGroups.set(ownerKey, []);
            ownerGroups.get(ownerKey).push(row);
        });
        if (ownerGroups.size < 2) return;

        const reviewRecord = rows.find((row) => row.reviews.plate_owner_conflict);
        const record = reviewRecord || rows.reduce((first, row) => (row.id < first.id ? row : first));
        const review = reviewRecord?.reviews.plate_owner_conflict || {};
        const owners = [...ownerGroups.values()]
            .map((ownerRows) => buildOwnerDetail(ownerRows))
            .sort((a, b) => normalizeName(a.name).localeCompare(normalizeName(b.name)));
        output.push({
            recordId: record.id,
            plate: record.plate,
            owners,
            review,
            cleared: review.cleared === true,
        });
    });

    return output.sort(
        (a, b) => Number(a.cleared) - Number(b.cleared) || normalizeKey(a.plate).localeCompare(normalizeKey(b.plate)),
    );
}

function groupBy(rows, keyGetter) {
    const groups = new Map();
    rows.forEach((row) => {
        const key = keyGetter(row);
        if (!key) return;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(row);
    });
    return groups;
}

function buildOwnerDetail(rows, includePlates = false) {
    const siteGroups = new Map();
    rows.forEach((row) => {
        const siteKey = normalizeName(row.site) || 'NO SITE';
        if (!siteGroups.has(siteKey)) {
            siteGroups.set(siteKey, {
                name: row.site || 'No Site',
                plates: new Map(),
            });
        }
        if (includePlates) {
            const plateKey = normalizeKey(row.plate);
            if (plateKey && !siteGroups.get(siteKey).plates.has(plateKey)) {
                siteGroups.get(siteKey).plates.set(plateKey, row.plate);
            }
        }
    });

    return {
        name: rows[0]?.owner || '',
        sites: [...siteGroups.values()]
            .map((site) => ({
                name: site.name,
                plates: [...site.plates.values()].sort((a, b) =>
                    normalizeKey(a).localeCompare(normalizeKey(b), undefined, {
                        numeric: true,
                    }),
                ),
            }))
            .sort((a, b) => normalizeName(a.name).localeCompare(normalizeName(b.name))),
    };
}

function buildMobileOwnerConflicts(groups) {
    const output = [];
    groups.forEach((rows) => {
        const eligible = rows.filter((record) => {
            const mobile = normalizeMobile(record.ownerMobile);
            return Boolean(mobile && !EXCLUDED_OWNER_MOBILES.has(mobile) && normalizeName(record.owner));
        });
        const owners = new Map();
        eligible.forEach((record) => {
            const ownerKey = normalizeName(record.owner);
            if (!owners.has(ownerKey)) owners.set(ownerKey, []);
            owners.get(ownerKey).push(record);
        });
        if (owners.size < 2) return;

        output.push({
            mobile: eligible[0].ownerMobile,
            owners: [...owners.values()]
                .map((ownerRows) => buildOwnerDetail(ownerRows, true))
                .sort((a, b) => normalizeName(a.name).localeCompare(normalizeName(b.name))),
        });
    });
    return output.sort((a, b) => normalizeMobile(a.mobile).localeCompare(normalizeMobile(b.mobile)));
}

function buildOwnerMobileConflicts(groups) {
    const output = [];
    groups.forEach((rows, ownerKey) => {
        if (EXCLUDED_OWNER_MOBILE_NAMES.has(ownerKey)) return;

        const mobiles = new Map();
        rows.forEach((record) => {
            const mobileKey = normalizeMobile(record.ownerMobile);
            if (mobileKey && !mobiles.has(mobileKey)) mobiles.set(mobileKey, record.ownerMobile);
        });
        if (mobiles.size < 2) return;

        const reviewRecord = rows.find((row) => row.reviews.owner_mobile_conflict);
        const record = reviewRecord || rows.reduce((first, row) => (row.id < first.id ? row : first));
        const review = reviewRecord?.reviews.owner_mobile_conflict || {};

        output.push({
            recordId: record.id,
            owner: rows[0].owner,
            review,
            cleared: review.cleared === true,
            mobiles: [...mobiles.values()].sort((a, b) => normalizeMobile(a).localeCompare(normalizeMobile(b))),
        });
    });
    return output.sort(
        (a, b) => Number(a.cleared) - Number(b.cleared) || normalizeName(a.owner).localeCompare(normalizeName(b.owner)),
    );
}

function getOpenOwnerIssueCount(issues) {
    return (
        issues.byPlate.filter((row) => !row.cleared).length +
        issues.byMobile.length +
        issues.byOwner.filter((row) => !row.cleared).length
    );
}

function buildSiteEndIssues() {
    const plateGroups = groupBy(issueRecords, (record) => normalizeKey(record.plate));
    const issues = [];

    plateGroups.forEach((rows) => {
        if (rows.length < 2) return;
        const ordered = rows
            .map((record) => ({
                ...record,
                workStartDate: parseDateValue(record.workStart),
            }))
            .filter((record) => record.workStartDate)
            .sort((a, b) => a.workStartDate - b.workStartDate);

        for (let previousIndex = 0; previousIndex < ordered.length - 1; previousIndex++) {
            const previous = ordered[previousIndex];
            const previousEnd = parseDateValue(previous.lastWorking);
            if (!previousEnd) continue;

            for (let currentIndex = previousIndex + 1; currentIndex < ordered.length; currentIndex++) {
                const current = ordered[currentIndex];
                if (normalizeName(current.site) === normalizeName(previous.site)) continue;
                if (current.workStartDate >= previousEnd) continue;
                const gap = dayDifference(current.workStartDate, previousEnd);
                issues.push({
                    id: `${previous.id}-${current.id}`,
                    plate: current.plate,
                    workStart: current.workStart,
                    lastWorking: previous.lastWorking,
                    site: `${previous.site || '-'} → ${current.site || '-'}`,
                    gap,
                });
            }
        }
    });

    return issues.sort((a, b) => normalizeKey(a.plate).localeCompare(normalizeKey(b.plate)) || a.gap - b.gap);
}

function getExpiryState(value) {
    if (!value) return null;
    const lines = String(value)
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
    if (lines.length === 0) return null;

    const now = new Date();
    const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

    let bestState = null;
    for (const line of lines) {
        const date = parseDateValue(line);
        if (!date) continue;
        const days = dayDifference(date, today);
        if (days <= 30) {
            if (!bestState || days < bestState.days) {
                bestState = { date, days, value: line };
            }
        }
    }
    return bestState;
}

function buildExpiryIssues() {
    const categories = {
        iqamaOnly: [],
        licenceOnly: [],
        iqamaAndLicence: [],
        insuranceOnly: [],
        fahsOnly: [],
        insuranceAndFahs: [],
        operatorTuv: [],
        eqTuv: [],
        combined: [],
    };
    const combinedByPlate = new Map();

    const splitLines = (val) =>
        String(val || '')
            .split(/\r?\n/)
            .map((s) => s.trim());

    issueRecords.forEach((record) => {
        if (!isActiveRecord(record)) return;

        const dNames = splitLines(record.driver);
        const dMobs = splitLines(record.driverMobile);
        const dIqamas = splitLines(record.iqamaNo);
        const dIqamaExps = splitLines(record.iqamaExpiry);
        const dLicExps = splitLines(record.licenceExpiry);
        const driverCount = Math.max(
            1,
            dNames.length,
            dMobs.length,
            dIqamas.length,
            dIqamaExps.length,
            dLicExps.length,
        );

        for (let dIdx = 0; dIdx < driverCount; dIdx++) {
            const driverRec =
                driverCount === 1
                    ? { ...record, _driverIdx: 0 }
                    : {
                          ...record,
                          _driverIdx: dIdx,
                          driver: dNames[dIdx] || dNames[0] || '',
                          driverMobile: dMobs[dIdx] || '',
                          iqamaNo: dIqamas[dIdx] || '',
                          iqamaExpiry: dIqamaExps[dIdx] || '',
                          licenceExpiry: dLicExps[dIdx] || '',
                      };

            const dIqama = getExpiryState(driverRec.iqamaExpiry);
            const dLicence = getExpiryState(driverRec.licenceExpiry);

            if (dIqama) categories.iqamaOnly.push({ ...driverRec, expiry: dIqama });
            if (dLicence) categories.licenceOnly.push({ ...driverRec, expiry: dLicence });
            if (dIqama && dLicence)
                categories.iqamaAndLicence.push({
                    ...driverRec,
                    iqama: dIqama,
                    licence: dLicence,
                });
        }

        const iqama = getExpiryState(record.iqamaExpiry);
        const licence = getExpiryState(record.licenceExpiry);
        const insurance = getExpiryState(record.insuranceExpiry);
        const fahs = getExpiryState(record.fahsExpiry);
        const operatorTuv = getExpiryState(record.operatorTuvExpiry);
        const eqTuv = getExpiryState(record.eqTuvExpiry);

        if (insurance && fahs) categories.insuranceAndFahs.push({ ...record, insurance, fahs });
        if (insurance) categories.insuranceOnly.push({ ...record, expiry: insurance });
        if (fahs) categories.fahsOnly.push({ ...record, expiry: fahs });

        if (operatorTuv) categories.operatorTuv.push({ ...record, expiry: operatorTuv });
        if (eqTuv) categories.eqTuv.push({ ...record, expiry: eqTuv });

        const expiryStates = {
            iqama,
            licence,
            insurance,
            fahs,
            operatorTuv,
            eqTuv,
        };
        if (Object.values(expiryStates).some(Boolean)) {
            const plateKey = normalizeKey(record.plate) || `RECORD-${record.id}`;
            const existing = combinedByPlate.get(plateKey);
            if (!existing) {
                combinedByPlate.set(plateKey, { ...record, ...expiryStates });
            } else {
                [
                    'site',
                    'chassisNo',
                    'serialNo',
                    'iqamaNo',
                    'driver',
                    'driverMobile',
                    'owner',
                    'ownerMobile',
                    'fieldCo',
                    'siteCo',
                ].forEach((key) => {
                    existing[key] = mergeDisplayValues(existing[key], record[key]);
                });
                Object.entries(expiryStates).forEach(([key, state]) => {
                    existing[key] = selectRelevantExpiryState(existing[key], state);
                });
            }
        }
    });

    categories.combined = [...combinedByPlate.values()];

    Object.values(categories).forEach((rows) => rows.sort(expiryRowComparator));
    return categories;
}

function isActiveRecord(record) {
    return ACTIVE_RECORD_STATUSES.has(normalizeName(record.status));
}

function selectRelevantExpiryState(current, candidate) {
    if (!candidate) return current;
    if (!current) return candidate;
    const currentExpired = current.days < 0;
    const candidateExpired = candidate.days < 0;
    if (currentExpired !== candidateExpired) return currentExpired ? candidate : current;
    if (currentExpired) return candidate.days > current.days ? candidate : current;
    return candidate.days < current.days ? candidate : current;
}

function mergeDisplayValues(current, candidate) {
    const values = String(current || '')
        .split(' • ')
        .filter(Boolean);
    if (candidate && !values.some((value) => normalizeName(value) === normalizeName(candidate))) {
        values.push(candidate);
    }
    return values.join(' • ');
}

function isTuvExemptVehicle(vehicleType) {
    const v = String(vehicleType || '')
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, '');
    return (
        v.includes('DUMP') ||
        v.includes('FLATBED') ||
        v.includes('FLAT') ||
        v.includes('WATER') ||
        v.includes('WHATER') ||
        v.includes('SEWAGE') ||
        v.includes('LOW') ||
        v.includes('SEW') ||
        v.includes('DYNA')
    );
}

function buildNoDataIssues() {
    return issueRecords
        .filter((record) => {
            if (!isActiveRecord(record)) return false;
            const isExempt = isTuvExemptVehicle(record.vehicleType);
            return NO_DATA_FIELD_KEYS.some((key) => {
                if (isExempt && (key === 'eqTuvExpiry' || key === 'operatorTuvExpiry')) {
                    return false;
                }
                return !record[key];
            });
        })
        .sort(
            (a, b) =>
                normalizeName(a.site).localeCompare(normalizeName(b.site)) ||
                normalizeKey(a.plate).localeCompare(normalizeKey(b.plate), undefined, {
                    numeric: true,
                }),
        );
}

function getExpiryIssueCount(issues) {
    return Object.entries(issues)
        .filter(([category]) => category !== 'combined')
        .reduce((sum, [, rows]) => sum + rows.length, 0);
}

function expiryRowComparator(a, b) {
    const aDays =
        a.expiry?.days ??
        Math.min(
            a.iqama?.days ?? Infinity,
            a.licence?.days ?? Infinity,
            a.insurance?.days ?? Infinity,
            a.fahs?.days ?? Infinity,
            a.operatorTuv?.days ?? Infinity,
            a.eqTuv?.days ?? Infinity,
        );
    const bDays =
        b.expiry?.days ??
        Math.min(
            b.iqama?.days ?? Infinity,
            b.licence?.days ?? Infinity,
            b.insurance?.days ?? Infinity,
            b.fahs?.days ?? Infinity,
            b.operatorTuv?.days ?? Infinity,
            b.eqTuv?.days ?? Infinity,
        );
    const aExpired = aDays < 0;
    const bExpired = bDays < 0;
    if (aExpired !== bExpired) return aExpired ? 1 : -1;
    return aExpired ? bDays - aDays : aDays - bDays;
}

function renderWorkStartIssues(rows) {
    const canEdit = issueUser.role !== 'Viewer';
    const columns = [
        textColumn('Work Start', 'workStart'),
        textColumn('EQ Reached', 'equipmentReached'),
        textColumn('Plate No', 'plate'),
        textColumn('Site Name', 'site'),
        textColumn('If Sub', 'ifSub'),
        textColumn('Company', 'company'),
        textColumn('Customer', 'customer'),
        textColumn('Status', 'status'),
        {
            label: 'Days Gap',
            value: (row) => (Number.isFinite(row.gap) ? row.gap : 'Missing / invalid date'),
            render: (row) =>
                Number.isFinite(row.gap)
                    ? `<span class="gap-badge ${row.gap >= 0 ? 'gap-positive' : 'gap-negative'}">${row.gap > 0 ? '+' : ''}${row.gap} days</span>`
                    : '<span class="gap-badge gap-negative">Missing / invalid date</span>',
        },

        {
            label: 'Check',
            value: (row) => {
                const pending = pendingWorkStartEdits.get(row.id);
                const isCleared = pending !== undefined ? pending.cleared : row.cleared;
                return isCleared ? 'Cleared' : 'Open';
            },
            render: (row) => {
                const pending = pendingWorkStartEdits.get(row.id);
                const isCleared = pending !== undefined ? pending.cleared : row.cleared;
                return `<input class="review-checkbox" type="checkbox" ${isCleared ? 'checked' : ''} ${canEdit && isWorkStartEditing ? '' : 'disabled'} aria-label="Mark gap cleared" onchange="onWorkStartFieldChange(${row.id}, this.checked, this.closest('tr').querySelector('.review-remark').value)" />`;
            },
        },
        {
            label: 'Check Data Remark',
            value: (row) => {
                const pending = pendingWorkStartEdits.get(row.id);
                return (pending !== undefined ? pending.remark : row.review.remark) || '';
            },
            render: (row) => {
                const pending = pendingWorkStartEdits.get(row.id);
                const remarkVal = (pending !== undefined ? pending.remark : row.review.remark) || '';
                return `<textarea class="review-remark" maxlength="2000" placeholder="Reason…" ${canEdit && isWorkStartEditing ? '' : 'disabled'} oninput="onWorkStartFieldChange(${row.id}, this.closest('tr').querySelector('.review-checkbox').checked, this.value)">${escapeHtml(remarkVal)}</textarea>`;
            },
        },
    ];

    document.getElementById('workStartTables').innerHTML = tableCardMarkup({
        id: 'work-start-issues',
        title: 'Work Start vs Equipment Reached',
        subtitle: 'Open issues stay at the top. Checked rows are highlighted and moved below.',
        columns,
        rows,
        rowClass: (row) => (row.cleared ? 'review-cleared' : ''),
        customActionsHtml: canEdit ? getWorkStartActionButtonsHtml() : '',
    });
    applyTableExcelFilters('work-start-issues');
}

function renderOwnerIssues(issues) {
    const canEdit = issueUser.role !== 'Viewer';
    const plateOwnerColumnCount = Math.max(1, ...issues.byPlate.map((row) => row.owners.length));
    const mobileOwnerColumnCount = Math.max(1, ...issues.byMobile.map((row) => row.owners.length));
    const ownerMobileColumnCount = Math.max(1, ...issues.byOwner.map((row) => row.mobiles.length));
    const plateOwnerColumns = [];
    for (let index = 0; index < plateOwnerColumnCount; index++) {
        plateOwnerColumns.push({
            label: `Owner Name ${index + 1}`,
            value: (row) => row.owners[index]?.name || '',
            render: (row) => escapeHtml(row.owners[index]?.name || ''),
        });
        plateOwnerColumns.push({
            label: `Site Name ${index + 1}`,
            cellClass: () => 'site-cell-gray',
            value: (row) => {
                const sites = row.owners[index]?.sites.map((s) => s.name).filter(Boolean) || [];
                return sites.map((s, idx) => `${idx + 1}. ${s}`).join('\n');
            },
            render: (row) => {
                const sites = row.owners[index]?.sites.map((s) => s.name).filter(Boolean) || [];
                if (sites.length === 0) return '-';
                return `<div class="site-number-list">${sites.map((s, idx) => `<div>${idx + 1}. ${escapeHtml(s)}</div>`).join('')}</div>`;
            },
        });
    }
    const mobileOwnerColumns = Array.from({ length: mobileOwnerColumnCount }, (_, index) => ({
        label: `Name ${index + 1}`,
        value: (row) => ownerDetailText(row.owners[index], true),
        render: (row) => ownerDetailMarkup(row.owners[index], true),
    }));
    const ownerMobileColumns = Array.from({ length: ownerMobileColumnCount }, (_, index) => ({
        label: `Mobile ${index + 1}`,
        value: (row) => row.mobiles[index] || '',
    }));

    document.getElementById('plateOwnerTable').innerHTML = tableCardMarkup({
        id: 'plate-owner-issues',
        title: 'Same Plate · Different Owner',
        subtitle:
            'Each owner cell includes the owner name and all associated sites. Excel keeps the details in one cell.',
        columns: [
            textColumn('Plate No', 'plate'),
            ...plateOwnerColumns,
            {
                label: 'Check',
                value: (row) => {
                    const pending = pendingPlateOwnerEdits.get(row.recordId);
                    const isCleared = pending !== undefined ? pending.cleared : row.cleared;
                    return isCleared ? 'Cleared' : 'Open';
                },
                render: (row) => {
                    const pending = pendingPlateOwnerEdits.get(row.recordId);
                    const isCleared = pending !== undefined ? pending.cleared : row.cleared;
                    return `<input class="review-checkbox" type="checkbox" ${isCleared ? 'checked' : ''} ${canEdit && isPlateOwnerEditing ? '' : 'disabled'} aria-label="Mark owner conflict cleared" onchange="onPlateOwnerFieldChange(${row.recordId}, this.checked, this.closest('tr').querySelector('.review-remark')?.value ?? '${escapeHtml(row.review.remark || '')}')" />`;
                },
            },
            {
                label: 'Owner Change Remark',
                value: (row) => {
                    const pending = pendingPlateOwnerEdits.get(row.recordId);
                    return (pending !== undefined ? pending.remark : row.review.remark) || '';
                },
                render: (row) => {
                    const pending = pendingPlateOwnerEdits.get(row.recordId);
                    const remarkVal = (pending !== undefined ? pending.remark : row.review.remark) || '';
                    if (!isPlateOwnerEditing) {
                        return remarkVal
                            ? `<span class="inline-remark-display">${escapeHtml(remarkVal)}</span>`
                            : `<span class="inline-remark-empty">-</span>`;
                    }
                    return `<textarea class="review-remark inline-remark-input" maxlength="2000" rows="1" placeholder="Owner change reason…" oninput="onPlateOwnerFieldChange(${row.recordId}, this.closest('tr').querySelector('.review-checkbox').checked, this.value)">${escapeHtml(remarkVal)}</textarea>`;
                },
            },
        ],
        rows: issues.byPlate,
        rowClass: (row) => (row.cleared ? 'review-cleared' : ''),
        customActionsHtml: canEdit ? getPlateOwnerActionButtonsHtml() : '',
    });

    document.getElementById('mobileOwnerTable').innerHTML = tableCardMarkup({
        id: 'mobile-owner-issues',
        title: 'Same Mobile · Different Owner',
        subtitle: 'Each owner cell groups plate numbers by site. Excel keeps the full group in one cell.',
        columns: [textColumn('Mobile No', 'mobile'), ...mobileOwnerColumns],
        rows: issues.byMobile,
    });

    document.getElementById('ownerMobileTable').innerHTML = tableCardMarkup({
        id: 'owner-mobile-issues',
        title: 'Same Owner · Different Mobile',
        subtitle: 'Each owner name is shown once with all of its different mobile numbers.',
        columns: [
            textColumn('Owner Name', 'owner'),
            ...ownerMobileColumns,
            {
                label: 'Check',
                value: (row) => {
                    const pending = pendingOwnerMobileEdits.get(row.recordId);
                    const isCleared = pending !== undefined ? pending.cleared : row.cleared;
                    return isCleared ? 'Cleared' : 'Open';
                },
                render: (row) => {
                    const pending = pendingOwnerMobileEdits.get(row.recordId);
                    const isCleared = pending !== undefined ? pending.cleared : row.cleared;
                    return `<input class="review-checkbox" type="checkbox" ${isCleared ? 'checked' : ''} ${canEdit && isOwnerMobileEditing ? '' : 'disabled'} aria-label="Mark owner mobile conflict cleared" onchange="onOwnerMobileFieldChange(${row.recordId}, this.checked, this.closest('tr').querySelector('.review-remark')?.value ?? '${escapeHtml(row.review.remark || '')}')" />`;
                },
            },
            {
                label: 'Remark',
                value: (row) => {
                    const pending = pendingOwnerMobileEdits.get(row.recordId);
                    return (pending !== undefined ? pending.remark : row.review.remark) || '';
                },
                render: (row) => {
                    const pending = pendingOwnerMobileEdits.get(row.recordId);
                    const remarkVal = (pending !== undefined ? pending.remark : row.review.remark) || '';
                    if (!isOwnerMobileEditing) {
                        return remarkVal
                            ? `<span class="inline-remark-display">${escapeHtml(remarkVal)}</span>`
                            : `<span class="inline-remark-empty">-</span>`;
                    }
                    return `<textarea class="review-remark inline-remark-input" maxlength="2000" rows="1" placeholder="Mobile review remark…" oninput="onOwnerMobileFieldChange(${row.recordId}, this.closest('tr').querySelector('.review-checkbox').checked, this.value)">${escapeHtml(remarkVal)}</textarea>`;
                },
            },
        ],
        rows: issues.byOwner,
        rowClass: (row) => (row.cleared ? 'review-cleared' : ''),
        customActionsHtml: canEdit ? getOwnerMobileActionButtonsHtml() : '',
    });

    setCount('countPlateOwner', issues.byPlate.filter((row) => !row.cleared).length);
    setCount('countMobileOwner', issues.byMobile.length);
    setCount('countOwnerMobile', issues.byOwner.filter((row) => !row.cleared).length);

    applyTableExcelFilters('plate-owner-issues');
    applyTableExcelFilters('mobile-owner-issues');
    applyTableExcelFilters('owner-mobile-issues');
}

function ownerDetailText(detail, includePlates = false) {
    if (!detail) return '';
    const siteLines = detail.sites.map((site) => {
        if (!includePlates) return site.name;
        return `${site.name} ::${site.plates.length ? `\n${site.plates.join('\n')}` : ' -'}`;
    });
    return [detail.name, ...siteLines].join('\n');
}

function ownerDetailMarkup(detail, includePlates = false) {
    if (!detail) return '';
    if (!includePlates) {
        const siteNames = detail.sites
            .map((site) => escapeHtml(site.name))
            .filter(Boolean)
            .join(' &nbsp;||&nbsp; ');
        return `
      <div class="owner-detail-cell">
        <strong class="owner-detail-name">${escapeHtml(detail.name)}</strong>
        <div class="owner-sites-inline">${siteNames || '-'}</div>
      </div>
    `;
    }
    const sites = detail.sites
        .map(
            (site) => `
    <div class="owner-site-group">
      <span class="owner-site-name">${escapeHtml(site.name)} ::</span>
      <span class="owner-plate-list">${site.plates.length ? site.plates.map(escapeHtml).join('<br>') : '-'}</span>
    </div>
  `,
        )
        .join('');
    return `
    <div class="owner-detail-cell">
      <strong class="owner-detail-name">${escapeHtml(detail.name)}</strong>
      <div class="owner-site-list">${sites}</div>
    </div>
  `;
}

function renderSiteEndIssues(rows) {
    const columns = [
        textColumn('Site A Work End', 'lastWorking'),
        textColumn('Site B Work Start', 'workStart'),
        textColumn('Plate No', 'plate'),
        textColumn('Site', 'site'),
        {
            label: 'Relation',
            value: (row) => relationText(row.gap),
            render: (row) => relationBadge(row.gap),
        },
    ];

    document.getElementById('siteEndTables').innerHTML = tableCardMarkup({
        id: 'site-end-issues',
        title: 'Site End Timeline',
        subtitle: 'Only overlapping site periods are listed: Site B starts before Site A ends.',
        columns,
        rows,
    });
}

function buildNoOwnerIssues() {
    const ownerToMobiles = new Map();
    const mobileToOwners = new Map();

    issueRecords.forEach((r) => {
        const oName = normalizeName(r.owner);
        const oMob = normalizeMobile(r.ownerMobile);
        if (oName && oMob) {
            if (!ownerToMobiles.has(oName)) ownerToMobiles.set(oName, new Set());
            ownerToMobiles.get(oName).add(r.ownerMobile.trim());

            if (!mobileToOwners.has(oMob)) mobileToOwners.set(oMob, new Set());
            mobileToOwners.get(oMob).add(r.owner.trim());
        }
    });

    return issueRecords
        .filter((record) => !record.owner || !record.ownerMobile)
        .map((record) => {
            const oName = normalizeName(record.owner);
            const oMob = normalizeMobile(record.ownerMobile);
            let reference = '';

            if (!record.ownerMobile && oName && ownerToMobiles.has(oName)) {
                reference = [...ownerToMobiles.get(oName)].join(', ');
            } else if (!record.owner && oMob && mobileToOwners.has(oMob)) {
                reference = [...mobileToOwners.get(oMob)].join(', ');
            }

            return {
                ...record,
                reference,
            };
        })
        .sort((a, b) => {
            const aOwner = normalizeName(a.owner);
            const bOwner = normalizeName(b.owner);
            if (!aOwner && bOwner) return 1;
            if (aOwner && !bOwner) return -1;
            return aOwner.localeCompare(bOwner) || normalizeKey(a.plate).localeCompare(normalizeKey(b.plate));
        });
}

function renderNoOwnerIssues(rows) {
    document.getElementById('noOwnerTables').innerHTML = tableCardMarkup({
        id: 'no-owner-issues',
        title: 'Missing Owner Details',
        subtitle: 'Owner name missing, mobile missing, or both fields missing.',
        columns: [
            textColumn('Plate No', 'plate'),
            textColumn('Site', 'site'),
            textColumn('Owner Name', 'owner', ''),
            textColumn('Owner Mobile', 'ownerMobile', ''),
            {
                label: 'Reference',
                value: (row) => row.reference || '',
                render: (row) =>
                    row.reference
                        ? `<span style="color: #0284c7; font-weight: 700;">${escapeHtml(row.reference)}</span>`
                        : '',
            },
        ],
        rows,
    });
}
function renderNoDataIssues(rows) {
    document.getElementById('noDataTables').innerHTML = tableCardMarkup({
        id: 'missing-master-data',
        title: 'Missing Master Data',
        subtitle: 'Running and mobilizing equipment with one or more blank data fields.',
        columns: [
            textColumn('Plate No', 'plate', ''),
            textColumn('Vehicle Type', 'vehicleType', ''),
            textColumn('Site Name', 'site', ''),
            textColumn('Iqama No', 'iqamaNo', ''),
            textColumn('Iqama Expiry', 'iqamaExpiry', ''),
            textColumn('Licence Expiry', 'licenceExpiry', ''),
            textColumn('Insurance Expiry', 'insuranceExpiry', ''),
            textColumn('FAHS / MVPI Expiry', 'fahsExpiry', ''),
            {
                label: 'EQ TUV Expiry',
                value: (row) => row.eqTuvExpiry || (isTuvExemptVehicle(row.vehicleType) ? '-' : ''),
            },
            {
                label: 'Operator TUV Expiry',
                value: (row) => row.operatorTuvExpiry || (isTuvExemptVehicle(row.vehicleType) ? '-' : ''),
            },
            textColumn('Driver Name', 'driver', ''),
            textColumn('Driver Mobile', 'driverMobile', ''),
            textColumn('Owner Name', 'owner', ''),
            textColumn('Owner Mobile', 'ownerMobile', ''),
        ],
        rows,
    });
}

function renderExpiryIssues(issues) {
    const driverBase = [
        textColumn('Plate No', 'plate'),
        textColumn('Driver Name', 'driver'),
        textColumn('Driver Mobile', 'driverMobile'),
        textColumn('Iqama No', 'iqamaNo'),
    ];
    const equipmentBase = [textColumn('Plate No', 'plate'), textColumn('Owner Mobile', 'ownerMobile')];
    const siteColumn = textColumn('Site', 'site');
    const coordinators = [textColumn('Field Co', 'fieldCo'), textColumn('Site Co', 'siteCo')];
    const ownerColumn = textColumn('Owner Name', 'owner');
    const ownerMobileColumn = textColumn('Owner Mobile', 'ownerMobile');

    const cards = [
        tableCardMarkup({
            id: 'iqama-expiry',
            title: 'Iqama Expiry',
            subtitle: 'Iqama-only alerts: next 30 days first, expired records below.',
            columns: [
                ...driverBase,
                siteColumn,
                expiryDateColumn('Iqama Expiry', 'expiry'),
                expiryGapColumn('expiry'),
                ...coordinators,
                ownerColumn,
                ownerMobileColumn,
            ],
            rows: issues.iqamaOnly,
        }),
        tableCardMarkup({
            id: 'licence-expiry',
            title: 'Licence Expiry',
            subtitle: 'Licence-only alerts: next 30 days first, expired records below.',
            columns: [
                textColumn('Plate No', 'plate'),
                textColumn('Driver Name', 'driver'),
                siteColumn,
                expiryDateColumn('Licence Expiry', 'expiry'),
                expiryGapColumn('expiry'),
                ...coordinators,
                ownerColumn,
                ownerMobileColumn,
            ],
            rows: issues.licenceOnly,
        }),
        tableCardMarkup({
            id: 'iqama-licence-expiry',
            title: 'Iqama + Licence Expiry',
            subtitle: 'Both documents are due or already expired.',
            columns: [
                ...driverBase,
                siteColumn,
                expiryDateColumn('Iqama Expiry', 'iqama'),
                expiryGapColumn('iqama', 'Iqama Gap'),
                expiryDateColumn('Licence Expiry', 'licence'),
                expiryGapColumn('licence', 'Licence Gap'),
                ...coordinators,
                ownerColumn,
                ownerMobileColumn,
            ],
            rows: issues.iqamaAndLicence,
        }),
        tableCardMarkup({
            id: 'insurance-expiry',
            title: 'Equipment Insurance Expiry',
            subtitle: 'All Insurance alerts for equipment (including Insurance + FAHS).',
            columns: [
                ...equipmentBase,
                siteColumn,
                expiryDateColumn('Expiry Date', 'expiry'),
                expiryGapColumn('expiry'),
                ...coordinators,
                ownerColumn,
            ],
            rows: issues.insuranceOnly,
        }),
        tableCardMarkup({
            id: 'fahs-expiry',
            title: 'FAHS / MVPI Expiry',
            subtitle: 'All FAHS/MVPI alerts for equipment (including Insurance + FAHS).',
            columns: [
                ...equipmentBase,
                textColumn('Chassis No', 'chassisNo'),
                textColumn('Serial No', 'serialNo'),
                siteColumn,
                expiryDateColumn('Expiry Date', 'expiry'),
                expiryGapColumn('expiry'),
                ...coordinators,
                ownerColumn,
            ],
            rows: issues.fahsOnly,
        }),
        tableCardMarkup({
            id: 'insurance-fahs-expiry',
            title: 'Insurance + FAHS / MVPI Expiry',
            subtitle: 'Both equipment documents are due or already expired.',
            columns: [
                ...equipmentBase,
                textColumn('Chassis No', 'chassisNo'),
                textColumn('Serial No', 'serialNo'),
                siteColumn,
                expiryDateColumn('Insurance Expiry', 'insurance'),
                expiryGapColumn('insurance', 'Insurance Gap'),
                expiryDateColumn('FAHS Expiry', 'fahs'),
                expiryGapColumn('fahs', 'FAHS Gap'),
                ...coordinators,
                ownerColumn,
            ],
            rows: issues.insuranceAndFahs,
        }),
        tableCardMarkup({
            id: 'operator-tuv-expiry',
            title: 'Operator TUV Expire Date',
            subtitle: 'Operator TUV alerts due within 30 days or already expired.',
            columns: [
                textColumn('Plate No', 'plate'),
                textColumn('Driver Name', 'driver'),
                textColumn('Driver Mobile', 'driverMobile'),
                siteColumn,
                expiryDateColumn('Operator TUV Expire Date', 'expiry'),
                expiryGapColumn('expiry'),
                ...coordinators,
                ownerColumn,
            ],
            rows: issues.operatorTuv,
        }),
        tableCardMarkup({
            id: 'eq-tuv-expiry',
            title: 'EQ TUV Expire Date',
            subtitle: 'Equipment TUV alerts due within 30 days or already expired.',
            columns: [
                ...equipmentBase,
                siteColumn,
                expiryDateColumn('EQ TUV Expire Date', 'expiry'),
                expiryGapColumn('expiry'),
                ...coordinators,
                ownerColumn,
            ],
            rows: issues.eqTuv,
        }),
        tableCardMarkup({
            id: 'combined-expiry',
            title: 'Combined',
            subtitle: 'All due expiry data combined into one row per plate number.',
            columns: [
                textColumn('Plate No', 'plate'),
                siteColumn,
                textColumn('Driver Name', 'driver'),
                textColumn('Driver Mobile', 'driverMobile'),
                textColumn('Iqama No', 'iqamaNo'),
                textColumn('Chassis No', 'chassisNo'),
                textColumn('Serial No', 'serialNo'),
                textColumn('Owner Mobile', 'ownerMobile'),
                expiryDateColumn('Iqama Expiry', 'iqama'),
                expiryGapColumn('iqama', 'Iqama Gap'),
                expiryDateColumn('Licence Expiry', 'licence'),
                expiryGapColumn('licence', 'Licence Gap'),
                expiryDateColumn('Insurance Expiry', 'insurance'),
                expiryGapColumn('insurance', 'Insurance Gap'),
                expiryDateColumn('FAHS Expiry', 'fahs'),
                expiryGapColumn('fahs', 'FAHS Gap'),
                expiryDateColumn('Operator TUV Expire Date', 'operatorTuv'),
                expiryGapColumn('operatorTuv', 'Operator TUV Gap'),
                expiryDateColumn('EQ TUV Expire Date', 'eqTuv'),
                expiryGapColumn('eqTuv', 'EQ TUV Gap'),
                ...coordinators,
                ownerColumn,
            ],
            rows: issues.combined,
        }),
    ];

    document.getElementById('expiryTables').innerHTML = cards.join('');

    setCount('countIqamaExpiry', issues.iqamaOnly.length);
    setCount('countLicenceExpiry', issues.licenceOnly.length);
    setCount('countIqamaLicenceExpiry', issues.iqamaAndLicence.length);
    setCount('countInsuranceExpiry', issues.insuranceOnly.length);
    setCount('countFahsExpiry', issues.fahsOnly.length);
    setCount('countInsuranceFahsExpiry', issues.insuranceAndFahs.length);
    setCount('countOperatorTuvExpiry', issues.operatorTuv.length);
    setCount('countEqTuvExpiry', issues.eqTuv.length);
    setCount('countCombinedExpiry', issues.combined.length);
}

function toggleExpiryTable(cardId, buttonEl, ev = window.event) {
    const card = document.querySelector(`[data-table-id="${cssEscape(cardId)}"]`);
    if (!card) return;
    const isMulti = Boolean(ev && (ev.ctrlKey || ev.metaKey));
    const isHidden = card.style.display === 'none' || getComputedStyle(card).display === 'none';

    if (!isMulti) {
        const otherOpen = [...document.querySelectorAll('#expiryTables .table-card')].some(
            (c) => c !== card && c.style.display !== 'none' && getComputedStyle(c).display !== 'none',
        );
        document.querySelectorAll('#expiryTables .table-card').forEach((c) => {
            c.style.display = 'none';
        });
        document.querySelectorAll('.expiry-sub-btn').forEach((btn) => {
            btn.classList.remove('active');
        });
        const shouldOpen = isHidden || otherOpen;
        card.style.display = shouldOpen ? 'block' : 'none';
        if (buttonEl) buttonEl.classList.toggle('active', shouldOpen);
        return;
    }

    card.style.display = isHidden ? 'block' : 'none';
    if (buttonEl) buttonEl.classList.toggle('active', isHidden);
}

function textColumn(label, key, emptyText = '-') {
    return {
        label,
        value: (row) => row[key] || emptyText,
    };
}

function expiryDateColumn(label, key) {
    return {
        label,
        value: (row) => row[key]?.value || '-',
    };
}

function expiryGapColumn(key, label = 'Days Gap') {
    return {
        label,
        value: (row) => (Number.isFinite(row[key]?.days) ? row[key].days : '-'),
        cellClass: (row) => (row[key]?.days < 0 ? 'expiry-expired-cell' : 'expiry-future-cell'),
    };
}
function tableCardMarkup({ id, title, subtitle, columns, rows, rowClass = () => '', customActionsHtml = '' }) {
    const headerCells = columns
        .map(
            (column, index) => `
    <th>
      <div class="table-header-content">
        <span>${escapeHtml(column.label)}</span>
        <button
          class="excel-filter-button"
          type="button"
          data-filter-button="${escapeAttribute(id)}-${index}"
          data-html2canvas-ignore="true"
          onclick="openExcelFilter(event, '${escapeAttribute(id)}', ${index}, '${escapeAttribute(column.label)}')"
          title="Excel-style filter"
        ><span class="material-icons">filter_list</span></button>
      </div>
    </th>
  `,
        )
        .join('');
    const body =
        rows.length > 0
            ? rows
                  .map((row) => {
                      const cells = columns
                          .map((column) => {
                              const rawValue = column.value ? column.value(row) : '';
                              const display = column.render ? column.render(row) : escapeHtml(rawValue);
                              const cellClass = column.cellClass ? column.cellClass(row) : '';
                              const isPlateCol = column.label === 'Plate No';
                              const isCopyableDocCol = ['Iqama No', 'Chassis No', 'Serial No'].includes(column.label);
                              let clickAttr = '';
                              if (isPlateCol) {
                                  if (id === 'work-start-issues') {
                                      clickAttr = `data-record-id="${row.id}" oncontextmenu="openWorkStartModal(event, ${row.id})" style="cursor:context-menu;" title="Right-click to Update Work Start & Timeline"`;
                                  } else if (id === 'no-owner-issues') {
                                      clickAttr = `data-record-id="${row.id}" oncontextmenu="openOwnerModal(event, ${row.id})" style="cursor:context-menu;" title="Right-click to Update Owner Info"`;
                                  } else if (id.includes('expiry')) {
                                      clickAttr = `data-record-id="${row.id}" oncontextmenu="openQuickExpiryModal(event, ${row.id}, '${escapeAttribute(id)}', ${row._driverIdx ?? 0})" style="cursor:context-menu;" title="Right-click to Update Expiry"`;
                                  }
                              } else if (isCopyableDocCol) {
                                  clickAttr = `oncontextmenu="copyCellText(event, this, '${escapeAttribute(column.label)}')" style="cursor:copy;" title="Right-click to copy ${escapeAttribute(column.label)}"`;
                              }
                              return `<td class="${escapeAttribute(cellClass)}" data-filter-value="${escapeAttribute(rawValue)}" ${clickAttr}>${display}</td>`;
                          })
                          .join('');
                      return `<tr class="data-row ${escapeAttribute(rowClass(row))}">${cells}</tr>`;
                  })
                  .join('')
            : `<tr><td colspan="${columns.length}"><div class="empty-state"><span class="material-icons">task_alt</span>No issues found</div></td></tr>`;

    return `
    <article class="table-card" data-table-id="${escapeAttribute(id)}">
      <div class="copy-area" id="copy-${escapeAttribute(id)}">
        <div class="table-card-header">
          <div>
            <h2>${escapeHtml(title)} · <span class="table-count" data-total-count="${rows.length}">${rows.length}</span></h2>
            <p>${escapeHtml(subtitle)}</p>
          </div>
          <div class="export-actions" data-html2canvas-ignore="true">
            ${customActionsHtml}
            <button class="excel-export-button" type="button" onclick="downloadIssueTableExcel('${escapeAttribute(id)}')" title="Export visible rows to themed Excel">📊</button>
            <button class="copy-button" type="button" onclick="copyIssueTable('${escapeAttribute(id)}')" title="Copy table as HQ PNG">📋</button>
            <button class="pdf-button" type="button" onclick="downloadIssueTablePdf('${escapeAttribute(id)}')" title="Download print-ready A4 PDF">📄</button>
          </div>
        </div>
        <div class="table-scroll">
          <table class="issue-table">
            <thead>
              <tr>${headerCells}</tr>
            </thead>
            <tbody>${body}</tbody>
          </table>
        </div>
      </div>
    </article>
  `;
}

function relationText(gap) {
    if (gap < 0) return `Overlap ${Math.abs(gap)} days`;
    if (gap === 0) return 'Same day';
    return `Starts after ${gap} days`;
}

function relationBadge(gap) {
    const className = gap < 0 ? 'overlap' : gap === 0 ? 'same-day' : 'after-end';
    return `<span class="relation-badge ${className}">${escapeHtml(relationText(gap))}</span>`;
}

function openExcelFilter(event, tableId, columnIndex, label) {
    event.stopPropagation();
    const card = document.querySelector(`[data-table-id="${cssEscape(tableId)}"]`);
    if (!card) return;

    const filterKey = `${tableId}:${columnIndex}`;
    const otherFilters = [...tableExcelFilters.entries()]
        .filter(([key]) => key.startsWith(`${tableId}:`) && key !== filterKey)
        .map(([key, selectedSet]) => ({
            column: Number(key.split(':').pop()),
            selectedSet,
        }));

    const eligibleRows = [...card.querySelectorAll('tbody .data-row')].filter((row) =>
        otherFilters.every((f) => f.selectedSet.has(row.cells[f.column]?.dataset.filterValue || '')),
    );

    const values = eligibleRows
        .map((row) => row.cells[columnIndex]?.dataset.filterValue || '')
        .filter((value, index, all) => all.indexOf(value) === index)
        .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));

    const existingSelection = tableExcelFilters.get(filterKey);
    const selected = existingSelection ? new Set(values.filter((v) => existingSelection.has(v))) : new Set(values);
    activeExcelFilter = { tableId, columnIndex, filterKey, values };
    const activeSort = tableSorts.get(tableId);

    document.getElementById('excelFilterTitle').innerText = `Filter: ${label}`;
    document
        .getElementById('excelSortAsc')
        .classList.toggle('active', activeSort?.columnIndex === columnIndex && activeSort.direction === 'asc');
    document
        .getElementById('excelSortDesc')
        .classList.toggle('active', activeSort?.columnIndex === columnIndex && activeSort.direction === 'desc');
    document.getElementById('excelFilterSearch').value = '';
    document.getElementById('excelFilterOptions').innerHTML = values
        .map(
            (value) => `
    <label class="excel-option">
      <input type="checkbox" value="${escapeAttribute(value)}" ${selected.has(value) ? 'checked' : ''} onchange="updateExcelSelectAllState()" />
      <span title="${escapeAttribute(value || '(Blank)')}">${escapeHtml(value || '(Blank)')}</span>
    </label>
  `,
        )
        .join('');
    updateExcelSelectAllState();

    const popup = document.getElementById('excelFilterPopup');
    popup.classList.add('show');
    const left = Math.min(event.clientX, window.innerWidth - 275);
    const top = Math.min(event.clientY + 8, window.innerHeight - 430);
    popup.style.left = `${Math.max(8, left)}px`;
    popup.style.top = `${Math.max(8, top)}px`;
    document.getElementById('excelFilterSearch').focus();
}

function searchExcelFilterOptions(query) {
    const normalized = String(query || '').toLowerCase();
    document.querySelectorAll('#excelFilterOptions .excel-option').forEach((option) => {
        option.style.display = option.innerText.toLowerCase().includes(normalized) ? 'flex' : 'none';
    });
    updateExcelSelectAllState();
}

function toggleExcelFilterOptions(checked) {
    document.querySelectorAll('#excelFilterOptions .excel-option').forEach((option) => {
        if (option.style.display !== 'none') option.querySelector('input').checked = checked;
    });
}

function updateExcelSelectAllState() {
    const visible = [...document.querySelectorAll('#excelFilterOptions .excel-option')].filter(
        (option) => option.style.display !== 'none',
    );
    document.getElementById('excelFilterSelectAll').checked =
        visible.length > 0 && visible.every((option) => option.querySelector('input').checked);
}

function applyActiveExcelFilter() {
    if (!activeExcelFilter) return;
    const selected = new Set(
        [...document.querySelectorAll('#excelFilterOptions input:checked')].map((input) => input.value),
    );
    if (selected.size === activeExcelFilter.values.length) tableExcelFilters.delete(activeExcelFilter.filterKey);
    else tableExcelFilters.set(activeExcelFilter.filterKey, selected);
    applyTableExcelFilters(activeExcelFilter.tableId);
    document.getElementById('excelFilterPopup').classList.remove('show');
}

function clearActiveExcelFilter() {
    if (!activeExcelFilter) return;
    tableExcelFilters.delete(activeExcelFilter.filterKey);
    applyTableExcelFilters(activeExcelFilter.tableId);
    document.getElementById('excelFilterPopup').classList.remove('show');
}

function sortActiveExcelColumn(direction) {
    if (!activeExcelFilter || !['asc', 'desc'].includes(direction)) return;
    tableSorts.set(activeExcelFilter.tableId, {
        columnIndex: activeExcelFilter.columnIndex,
        direction,
    });
    applyTableExcelFilters(activeExcelFilter.tableId);
    document.getElementById('excelFilterPopup').classList.remove('show');
}

function applyTableExcelFilters(tableId) {
    const card = document.querySelector(`[data-table-id="${cssEscape(tableId)}"]`);
    if (!card) return;
    const filters = [...tableExcelFilters.entries()]
        .filter(([key]) => key.startsWith(`${tableId}:`))
        .map(([key, selected]) => ({
            column: Number(key.split(':').pop()),
            selected,
        }));
    const body = card.querySelector('tbody');
    const rows = [...body.querySelectorAll('.data-row')];
    const activeSort = tableSorts.get(tableId);
    if (activeSort) {
        const direction = activeSort.direction === 'asc' ? 1 : -1;
        rows.sort((a, b) => {
            const aValue = a.cells[activeSort.columnIndex]?.dataset.filterValue || '';
            const bValue = b.cells[activeSort.columnIndex]?.dataset.filterValue || '';
            return (
                aValue.localeCompare(bValue, undefined, {
                    numeric: true,
                    sensitivity: 'base',
                }) * direction
            );
        });
        rows.forEach((row) => body.appendChild(row));
    }

    let visibleCount = 0;
    rows.forEach((row) => {
        row.style.display = filters.every((filter) =>
            filter.selected.has(row.cells[filter.column]?.dataset.filterValue || ''),
        )
            ? ''
            : 'none';
        if (row.style.display !== 'none') visibleCount++;
    });

    if (visibleCount === 0 && filters.length > 1) {
        const validFirstFilter = filters[0];
        const resetRows = rows.filter((row) =>
            validFirstFilter.selected.has(row.cells[validFirstFilter.column]?.dataset.filterValue || ''),
        );
        if (resetRows.length > 0) {
            filters.slice(1).forEach((f) => {
                tableExcelFilters.delete(`${tableId}:${f.column}`);
            });
            return applyTableExcelFilters(tableId);
        }
    }
    card.querySelectorAll('.excel-filter-button').forEach((button) => {
        const key = button.dataset.filterButton.replace(`${tableId}-`, `${tableId}:`);
        button.classList.toggle('active', tableExcelFilters.has(key));
    });
    const count = card.querySelector('.table-count');
    if (count) {
        const totalCount = Number(count.dataset.totalCount) || 0;
        count.innerText = filters.length > 0 ? `${visibleCount}/${totalCount}` : totalCount;
    }
}

function toggleExpiryExportMenu(event) {
    event.stopPropagation();
    const menu = document.getElementById('expiryExportMenu');
    const button = document.getElementById('expiryWorkbookButton');
    const willOpen = !menu.classList.contains('show');
    menu.classList.toggle('show', willOpen);
    button.setAttribute('aria-expanded', String(willOpen));
}

function closeExpiryExportMenu() {
    const menu = document.getElementById('expiryExportMenu');
    const button = document.getElementById('expiryWorkbookButton');
    if (!menu || !button) return;
    menu.classList.remove('show');
    button.setAttribute('aria-expanded', 'false');
}

function selectExpiryExportScope(event, scopeKey) {
    event.stopPropagation();
    if (scopeKey === 'all') {
        closeExpiryExportMenu();
        downloadExpiryWorkbook({ scopeKey: 'all', value: 'All' });
        return;
    }

    const scope = EXPIRY_EXPORT_SCOPES[scopeKey];
    if (!scope) return;
    document.querySelectorAll('[data-expiry-scope]').forEach((button) => {
        button.classList.toggle('active', button.dataset.expiryScope === scopeKey);
    });

    const values = getExpiryExportScopeValues(scope.columnLabel);
    const valuesPanel = document.getElementById('expiryExportValues');
    const valuesList = document.getElementById('expiryExportValueList');
    document.getElementById('expiryExportValuesTitle').innerText = `Choose ${scope.label}`;
    valuesPanel.hidden = false;
    valuesList.replaceChildren();

    if (values.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'expiry-export-empty';
        empty.innerText = `No ${scope.label} values found in expiry issues.`;
        valuesList.appendChild(empty);
        return;
    }

    values.forEach((value) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'expiry-export-value-button';
        button.title = value;
        button.innerText = value;
        button.addEventListener('click', (clickEvent) => {
            clickEvent.stopPropagation();
            closeExpiryExportMenu();
            downloadExpiryWorkbook({ scopeKey, value });
        });

        valuesList.appendChild(button);
    });
}
function getExpiryExportScopeValues(columnLabel) {
    const uniqueValues = new Map();
    document.querySelectorAll('#expiryTables .table-card').forEach((card) => {
        const headers = getIssueTableHeaders(card);
        const columnIndex = headers.indexOf(columnLabel);
        if (columnIndex < 0) return;
        card.querySelectorAll('tbody .data-row').forEach((row) => {
            const value = (row.cells[columnIndex]?.dataset.filterValue || '').trim();
            getMergedDisplayValues(value).forEach((displayValue) => {
                const normalized = normalizeName(displayValue);
                if (normalized && displayValue !== '-' && !uniqueValues.has(normalized)) {
                    uniqueValues.set(normalized, displayValue);
                }
            });
        });
    });
    return [...uniqueValues.values()].sort((a, b) =>
        a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }),
    );
}

function getMergedDisplayValues(value) {
    return String(value || '')
        .split(' • ')
        .map((item) => item.trim())
        .filter(Boolean);
}

function getWorkStartActionButtonsHtml() {
    if (!isWorkStartEditing) {
        return `<button class="excel-export-button" type="button" onclick="startWorkStartEdit()" title="Edit Work Start Issues">✏️</button>`;
    }
    return `
    <button class="excel-export-button" type="button" onclick="saveAllWorkStartEdits()" title="Save all changes">💾</button>
    <button class="excel-export-button" type="button" onclick="cancelWorkStartEdit()" title="Cancel changes">❌</button>
  `;
}

function startWorkStartEdit() {
    isWorkStartEditing = true;
    pendingWorkStartEdits.clear();
    renderWorkStartIssues(buildWorkStartIssues());
}

function cancelWorkStartEdit() {
    isWorkStartEditing = false;
    pendingWorkStartEdits.clear();
    renderWorkStartIssues(buildWorkStartIssues());
    showToast('Edit cancelled.');
}

function onWorkStartFieldChange(recordId, cleared, remark) {
    pendingWorkStartEdits.set(recordId, { cleared, remark });
}

async function saveAllWorkStartEdits() {
    if (pendingWorkStartEdits.size === 0) {
        isWorkStartEditing = false;
        renderWorkStartIssues(buildWorkStartIssues());
        showToast('No changes to save.');
        return;
    }

    setLoading(true);
    try {
        for (const [recordId, editData] of pendingWorkStartEdits.entries()) {
            const response = await fetch('/api/mdb-issues/review', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${issueToken}`,
                },
                body: JSON.stringify({
                    recordId,
                    issueKey: 'work_start_gap',
                    cleared: editData.cleared,
                    remark: editData.remark,
                }),
            });
            const data = await response.json();
            if (response.ok && data.success) {
                const record = issueRecords.find((item) => item.id === recordId);
                if (record) record.reviews.work_start_gap = data.review;
            }
        }
        isWorkStartEditing = false;
        pendingWorkStartEdits.clear();
        const workStartIssues = buildWorkStartIssues();
        renderWorkStartIssues(workStartIssues);
        setCount('workStartCount', workStartIssues.filter((row) => !row.cleared).length);
        showToast('All changes saved successfully.');
    } catch (error) {
        showToast(error.message || 'Failed to save some changes.', true);
    } finally {
        setLoading(false);
    }
}

function toggleOwnerTable(containerId, buttonEl) {
    const container = document.getElementById(containerId);
    if (!container) return;
    const isHidden = container.style.display === 'none';
    container.style.display = isHidden ? 'block' : 'none';
    buttonEl.classList.toggle('active', isHidden);
}

function getPlateOwnerActionButtonsHtml() {
    if (!isPlateOwnerEditing) {
        return `<button class="excel-export-button" type="button" onclick="startPlateOwnerEdit()" title="Edit Owner Issues">✏️</button>`;
    }
    return `
    <button class="excel-export-button" type="button" onclick="saveAllPlateOwnerEdits()" title="Save all changes">💾</button>
    <button class="excel-export-button" type="button" onclick="cancelPlateOwnerEdit()" title="Cancel changes">❌</button>
  `;
}

function startPlateOwnerEdit() {
    isPlateOwnerEditing = true;
    pendingPlateOwnerEdits.clear();
    renderOwnerIssues(buildOwnerIssues());
}

function cancelPlateOwnerEdit() {
    isPlateOwnerEditing = false;
    pendingPlateOwnerEdits.clear();
    renderOwnerIssues(buildOwnerIssues());
    showToast('Edit cancelled.');
}

function onPlateOwnerFieldChange(recordId, cleared, remark) {
    pendingPlateOwnerEdits.set(recordId, { cleared, remark });
}

function getOwnerMobileActionButtonsHtml() {
    if (!isOwnerMobileEditing) {
        return `<button class="excel-export-button" type="button" onclick="startOwnerMobileEdit()" title="Edit Owner Mobile Issues">✏️</button>`;
    }
    return `
    <button class="excel-export-button" type="button" onclick="saveAllOwnerMobileEdits()" title="Save all changes">💾</button>
    <button class="excel-export-button" type="button" onclick="cancelOwnerMobileEdit()" title="Cancel changes">❌</button>
  `;
}

function startOwnerMobileEdit() {
    isOwnerMobileEditing = true;
    pendingOwnerMobileEdits.clear();
    renderOwnerIssues(buildOwnerIssues());
}

function cancelOwnerMobileEdit() {
    isOwnerMobileEditing = false;
    pendingOwnerMobileEdits.clear();
    renderOwnerIssues(buildOwnerIssues());
    showToast('Edit cancelled.');
}

function onOwnerMobileFieldChange(recordId, cleared, remark) {
    pendingOwnerMobileEdits.set(recordId, { cleared, remark });
}

async function saveAllOwnerMobileEdits() {
    if (pendingOwnerMobileEdits.size === 0) {
        isOwnerMobileEditing = false;
        renderOwnerIssues(buildOwnerIssues());
        showToast('No changes to save.');
        return;
    }

    setLoading(true);
    try {
        for (const [recordId, editData] of pendingOwnerMobileEdits.entries()) {
            const response = await fetch('/api/mdb-issues/review', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${issueToken}`,
                },
                body: JSON.stringify({
                    recordId,
                    issueKey: 'owner_mobile_conflict',
                    cleared: editData.cleared,
                    remark: editData.remark,
                }),
            });
            const data = await response.json();
            if (response.ok && data.success) {
                const record = issueRecords.find((item) => item.id === recordId);
                if (record) record.reviews.owner_mobile_conflict = data.review;
            }
        }
        isOwnerMobileEditing = false;
        pendingOwnerMobileEdits.clear();
        const ownerIssues = buildOwnerIssues();
        renderOwnerIssues(ownerIssues);
        setCount('ownerCount', getOpenOwnerIssueCount(ownerIssues));
        showToast('Owner mobile changes saved successfully.');
    } catch (error) {
        showToast(error.message || 'Failed to save changes.', true);
    } finally {
        setLoading(false);
    }
}

async function saveAllPlateOwnerEdits() {
    if (pendingPlateOwnerEdits.size === 0) {
        isPlateOwnerEditing = false;
        renderOwnerIssues(buildOwnerIssues());
        showToast('No changes to save.');
        return;
    }

    setLoading(true);
    try {
        for (const [recordId, editData] of pendingPlateOwnerEdits.entries()) {
            const response = await fetch('/api/mdb-issues/review', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${issueToken}`,
                },
                body: JSON.stringify({
                    recordId,
                    issueKey: 'plate_owner_conflict',
                    cleared: editData.cleared,
                    remark: editData.remark,
                }),
            });
            const data = await response.json();
            if (response.ok && data.success) {
                const record = issueRecords.find((item) => item.id === recordId);
                if (record) record.reviews.plate_owner_conflict = data.review;
            }
        }
        isPlateOwnerEditing = false;
        pendingPlateOwnerEdits.clear();
        const ownerIssues = buildOwnerIssues();
        renderOwnerIssues(ownerIssues);
        setCount('ownerCount', getOpenOwnerIssueCount(ownerIssues));
        showToast('All owner changes saved successfully.');
    } catch (error) {
        showToast(error.message || 'Failed to save some owner changes.', true);
    } finally {
        setLoading(false);
    }
}

async function copyIssueTable(tableId) {
    const card = document.querySelector(`[data-table-id="${cssEscape(tableId)}"]`);
    if (!card || typeof html2canvas !== 'function') {
        showToast('Image copy library is unavailable.', true);
        return;
    }

    const copyArea = card.querySelector('.copy-area').cloneNode(true);
    copyArea.querySelectorAll('.export-actions, .excel-filter-button').forEach((element) => element.remove());
    copyArea.querySelectorAll('tbody .data-row').forEach((row) => {
        if (row.style.display === 'none') row.remove();
    });
    const columnCount = copyArea.querySelectorAll('thead th').length;
    const exportWidth = Math.min(2200, Math.max(1400, columnCount * 150));
    Object.assign(copyArea.style, {
        position: 'fixed',
        left: '-100000px',
        top: '0',
        width: `${exportWidth}px`,
        background: '#ffffff',
        zIndex: '-1',
    });
    const scrollArea = copyArea.querySelector('.table-scroll');
    scrollArea.style.maxHeight = 'none';
    scrollArea.style.overflow = 'visible';
    const table = copyArea.querySelector('table');
    table.style.width = '100%';
    table.style.minWidth = '0';
    copyArea.querySelectorAll('th').forEach((header) => {
        header.style.position = 'static';
    });
    document.body.appendChild(copyArea);
    setLoading(true);

    try {
        const canvas = await html2canvas(copyArea, {
            scale: 2,
            useCORS: true,
            backgroundColor: '#ffffff',
            logging: false,
            width: copyArea.scrollWidth,
            height: copyArea.scrollHeight,
            windowWidth: copyArea.scrollWidth,
        });
        const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png', 1));
        if (!blob) throw new Error('Unable to create table image.');

        if (navigator.clipboard && window.isSecureContext && typeof ClipboardItem !== 'undefined') {
            await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
            showToast('High-quality table image copied.');
        } else {
            const link = document.createElement('a');
            link.download = `${tableId}.png`;
            const objectUrl = URL.createObjectURL(blob);
            link.href = objectUrl;
            link.click();
            setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
            showToast('Clipboard unavailable; PNG downloaded instead.');
        }
    } catch (error) {
        showToast(error.message || 'Unable to copy table image.', true);
    } finally {
        copyArea.remove();
        setLoading(false);
    }
}

function getIssueTableHeaders(card) {
    return [...card.querySelectorAll('thead th')].map(
        (cell) => cell.querySelector('.table-header-content > span')?.innerText.trim() || cell.innerText.trim(),
    );
}

function getIssueTableExportData(card, rowPredicate = () => true) {
    const headers = getIssueTableHeaders(card);
    const rowElements = [...card.querySelectorAll('tbody .data-row')].filter((row) => rowPredicate(row, headers));
    const rows = rowElements.map((row) =>
        [...row.cells].map((cell) => ({
            value: cell.dataset.filterValue || cell.innerText.trim(),
            className: [
                cell.className,
                ...[...cell.querySelectorAll('[class]')].map((element) => element.className),
            ].join(' '),
        })),
    );
    return {
        title:
            card
                .querySelector('h2')
                ?.childNodes[0]?.textContent.replace(/\s*·\s*$/, '')
                .trim() || 'MDB Issues',
        headers,
        rowElements,
        rows,
    };
}

function addIssueWorksheet(workbook, tableData) {
    const { title, headers, rowElements, rows } = tableData;
    const worksheet = workbook.addWorksheet(getUniqueExcelSheetName(workbook, title), {
        views: [{ state: 'frozen', ySplit: 2, xSplit: 0 }],
    });
    const border = {
        top: { style: 'thin', color: { argb: 'FFD7E0EA' } },
        left: { style: 'thin', color: { argb: 'FFD7E0EA' } },
        bottom: { style: 'thin', color: { argb: 'FFD7E0EA' } },
        right: { style: 'thin', color: { argb: 'FFD7E0EA' } },
    };

    worksheet.mergeCells(1, 1, 1, headers.length);
    const titleCell = worksheet.getCell('A1');
    titleCell.value = title;
    titleCell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FF0F2942' },
    };
    titleCell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 14 };
    titleCell.alignment = { horizontal: 'left', vertical: 'middle' };
    worksheet.getRow(1).height = 25;

    const headerRow = worksheet.addRow(headers);
    headerRow.height = 24;
    headerRow.eachCell((cell) => {
        cell.fill = {
            type: 'pattern',
            pattern: 'solid',
            fgColor: { argb: 'FF1A4D80' },
        };
        cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
        cell.alignment = {
            horizontal: 'center',
            vertical: 'middle',
            wrapText: true,
        };
        cell.border = border;
    });

    rows.forEach((cells, index) => {
        const excelRow = worksheet.addRow(cells.map((cell) => cell.value));
        const isCleared = rowElements[index].classList.contains('review-cleared');
        excelRow.eachCell((cell, columnIndex) => {
            const sourceCell = cells[columnIndex - 1];
            cell.alignment = {
                horizontal: 'center',
                vertical: 'middle',
                wrapText: true,
            };
            cell.border = border;
            const theme = getExcelExportCellTheme(sourceCell.className, isCleared);
            if (theme) Object.assign(cell, theme);
        });
    });

    worksheet.autoFilter = {
        from: { row: 2, column: 1 },
        to: { row: 2, column: headers.length },
    };
    headers.forEach((header, index) => {
        const longestValue = Math.max(header.length, ...rows.map((row) => String(row[index]?.value || '').length));
        worksheet.getColumn(index + 1).width = Math.min(36, Math.max(12, longestValue + 2));
    });
    return worksheet;
}

async function downloadIssueTableExcel(tableId) {
    const card = document.querySelector(`[data-table-id="${cssEscape(tableId)}"]`);
    if (!card || typeof ExcelJS === 'undefined' || typeof saveAs !== 'function') {
        showToast('Excel export library is unavailable.', true);
        return;
    }

    const tableData = getIssueTableExportData(card, (row) => row.style.display !== 'none');
    if (tableData.rows.length === 0) {
        showToast('No visible rows to export.', true);
        return;
    }

    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'Haka ERP';
    workbook.created = new Date();
    addIssueWorksheet(workbook, tableData);

    setLoading(true);
    try {
        const buffer = await workbook.xlsx.writeBuffer();
        const blob = new Blob([buffer], {
            type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        });
        saveAs(blob, `${getExcelFileName(tableData.title)}.xlsx`);
        showToast(`Exported ${tableData.rows.length} visible row${tableData.rows.length === 1 ? '' : 's'} to Excel.`);
    } catch (error) {
        showToast(error.message || 'Unable to create Excel export.', true);
    } finally {
        setLoading(false);
    }
}
async function downloadExpiryWorkbook({ scopeKey, value }) {
    if (typeof ExcelJS === 'undefined' || typeof saveAs !== 'function') {
        showToast('Excel export library is unavailable.', true);
        return;
    }

    const scope = EXPIRY_EXPORT_SCOPES[scopeKey];
    const selectedValue = normalizeName(value);
    const cards = [...document.querySelectorAll('#expiryTables .table-card')];
    const tables = cards.map((card) =>
        getIssueTableExportData(card, (row, headers) => {
            if (scopeKey === 'all') return true;
            const columnIndex = headers.indexOf(scope?.columnLabel);
            if (columnIndex < 0) return false;
            return getMergedDisplayValues(row.cells[columnIndex]?.dataset.filterValue || '').some(
                (displayValue) => normalizeName(displayValue) === selectedValue,
            );
        }),
    );
    const totalRows = tables.reduce((sum, table) => sum + table.rows.length, 0);

    if (cards.length === 0 || totalRows === 0) {
        showToast('No matching expiry rows to export.', true);
        return;
    }

    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'Haka ERP';
    workbook.created = new Date();
    tables.forEach((table) => addIssueWorksheet(workbook, table));

    const scopeName = scopeKey === 'all' ? 'All' : `${scope.label}_${value}`;
    setLoading(true);
    try {
        const buffer = await workbook.xlsx.writeBuffer();
        const blob = new Blob([buffer], {
            type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        });
        saveAs(blob, `${getExcelFileName(`MDB_Expiry_${scopeName}`)}.xlsx`);
        showToast(
            `Exported ${totalRows} expiry row${totalRows === 1 ? '' : 's'} across ${tables.length} Excel sheets.`,
        );
    } catch (error) {
        showToast(error.message || 'Unable to create expiry Excel export.', true);
    } finally {
        setLoading(false);
    }
}

function getExcelSheetName(title) {
    return (
        String(title || 'MDB Issues')
            .replace(/[\\\\/*?:\[\]]/g, ' ')
            .trim()
            .substring(0, 31) || 'MDB Issues'
    );
}

function getUniqueExcelSheetName(workbook, title) {
    const baseName = getExcelSheetName(title);
    let sheetName = baseName;
    let suffix = 2;
    while (workbook.getWorksheet(sheetName)) {
        const suffixText = ` ${suffix}`;
        sheetName = `${baseName.substring(0, 31 - suffixText.length)}${suffixText}`;
        suffix++;
    }
    return sheetName;
}

function getExcelSheetName(title) {
    return (
        String(title || 'MDB Issues')
            .replace(/[\\\\/*?:\[\]]/g, ' ')
            .trim()
            .substring(0, 31) || 'MDB Issues'
    );
}

function getExcelFileName(title) {
    return (
        String(title || 'MDB_Issues')
            .replace(/[^a-z0-9]+/gi, '_')
            .replace(/^_+|_+$/g, '') || 'MDB_Issues'
    );
}

function getExcelExportCellTheme(className, isCleared) {
    const classes = String(className || '');
    if (/(expiry-expired-cell|gap-negative|expired|overlap)/.test(classes)) {
        return {
            fill: {
                type: 'pattern',
                pattern: 'solid',
                fgColor: { argb: 'FFFFE4E6' },
            },
            font: { bold: true, color: { argb: 'FF9F1239' } },
        };
    }
    if (/(expiry-future-cell|gap-positive|future)/.test(classes)) {
        return {
            fill: {
                type: 'pattern',
                pattern: 'solid',
                fgColor: { argb: 'FFFEF3C7' },
            },
            font: { bold: true, color: { argb: 'FF92400E' } },
        };
    }
    if (/same-day/.test(classes)) {
        return {
            fill: {
                type: 'pattern',
                pattern: 'solid',
                fgColor: { argb: 'FFE0F2FE' },
            },
            font: { bold: true, color: { argb: 'FF075985' } },
        };
    }
    if (/after-end/.test(classes) || isCleared) {
        return {
            fill: {
                type: 'pattern',
                pattern: 'solid',
                fgColor: { argb: 'FFDCFCE7' },
            },
            font: { color: { argb: 'FF14532D' } },
        };
    }
    if (/site-cell-gray/.test(classes)) {
        return {
            fill: {
                type: 'pattern',
                pattern: 'solid',
                fgColor: { argb: 'FFF1F5F9' },
            },
            font: { color: { argb: 'FF334155' }, bold: false },
        };
    }
    return null;
}

function downloadIssueTablePdf(tableId) {
    const card = document.querySelector(`[data-table-id="${cssEscape(tableId)}"]`);
    const jsPdfClass = window.jspdf?.jsPDF;
    if (!card || !jsPdfClass) {
        showToast('PDF library is unavailable.', true);
        return;
    }

    const table = card.querySelector('table');
    const allHeaders = [...table.querySelectorAll('thead th')].map(
        (cell) => cell.querySelector('.table-header-content > span')?.innerText.trim() || cell.innerText.trim(),
    );

    // PDF-ൽ ഒഴിവാക്കേണ്ട കോളങ്ങൾ (Check, Remarks മുതലായവ)
    const excludedPdfColumns = new Set(['CHECK', 'OWNER CHANGE REMARK', 'CHECK DATA REMARK', 'REMARK']);

    const activeIndices = [];
    const headers = [];
    allHeaders.forEach((h, idx) => {
        if (!excludedPdfColumns.has(h.trim().toUpperCase())) {
            activeIndices.push(idx);
            headers.push(h);
        }
    });

    const rowElements = [...table.querySelectorAll('tbody .data-row')].filter((row) => row.style.display !== 'none');
    const rows = rowElements.map((row) =>
        activeIndices.map((idx) => {
            const cell = row.cells[idx];
            return {
                text: cell ? cell.dataset.filterValue || cell.innerText.trim() : '',
                className: cell ? cell.className : '',
            };
        }),
    );
    if (rows.length === 0) {
        showToast('No visible rows to export.', true);
        return;
    }

    setLoading(true);
    try {
        const orientation = headers.length > 6 ? 'landscape' : 'portrait';
        const documentPdf = new jsPdfClass({
            orientation,
            unit: 'mm',
            format: 'a4',
            compress: true,
        });
        const pageWidth = documentPdf.internal.pageSize.getWidth();
        const pageHeight = documentPdf.internal.pageSize.getHeight();
        const margin = 10;
        const title = card.querySelector('h2')?.innerText.trim() || 'MDB Issues';
        const usableWidth = pageWidth - margin * 2;
        const fontSize = headers.length > 9 ? 6 : headers.length > 6 ? 7 : 8;
        const lineHeight = fontSize * 0.42;
        const columnWeights = headers.map((header, index) => {
            const maxLength = Math.max(header.length, ...rows.slice(0, 100).map((row) => row[index]?.text.length || 0));
            return Math.min(28, Math.max(8, maxLength));
        });
        const totalWeight = columnWeights.reduce((sum, value) => sum + value, 0);
        const columnWidths = columnWeights.map((weight) => (usableWidth * weight) / totalWeight);
        let pageNumber = 1;
        let cursorY = margin;

        const drawPageHeading = () => {
            documentPdf.setTextColor(15, 41, 66);
            documentPdf.setFont('helvetica', 'bold');
            documentPdf.setFontSize(11);
            documentPdf.text(title, margin, cursorY + 4);
            documentPdf.setFont('helvetica', 'normal');
            documentPdf.setFontSize(7);
            documentPdf.setTextColor(100, 116, 139);
            documentPdf.text(`Page ${pageNumber}`, pageWidth - margin, cursorY + 4, {
                align: 'right',
            });
            cursorY += 9;
        };

        const drawRow = (cells, isHeader = false, rowClass = '') => {
            documentPdf.setFontSize(fontSize);
            documentPdf.setFont('helvetica', isHeader ? 'bold' : 'normal');
            const lines = cells.map((cell, index) =>
                documentPdf.splitTextToSize(String(cell.text ?? cell), Math.max(4, columnWidths[index] - 3)),
            );
            const rowHeight = Math.max(7, ...lines.map((lineSet) => lineSet.length * lineHeight + 3));
            if (!isHeader && cursorY + rowHeight > pageHeight - margin) {
                documentPdf.addPage();
                pageNumber++;
                cursorY = margin;
                drawPageHeading();
                drawRow(headers, true);
            }

            let cursorX = margin;
            lines.forEach((lineSet, index) => {
                const sourceCell = cells[index];
                const className = typeof sourceCell === 'object' ? sourceCell.className : '';
                if (isHeader) documentPdf.setFillColor(26, 77, 128);
                else if (className.includes('expiry-expired-cell')) documentPdf.setFillColor(255, 228, 230);
                else if (className.includes('expiry-future-cell')) documentPdf.setFillColor(254, 243, 199);
                else if (rowClass.includes('review-cleared')) documentPdf.setFillColor(220, 252, 231);
                else documentPdf.setFillColor(255, 255, 255);
                documentPdf.setDrawColor(203, 213, 225);
                documentPdf.rect(cursorX, cursorY, columnWidths[index], rowHeight, 'FD');
                documentPdf.setTextColor(isHeader ? 255 : 30, isHeader ? 255 : 41, isHeader ? 255 : 59);
                documentPdf.text(lineSet, cursorX + 1.5, cursorY + 3.2, {
                    baseline: 'top',
                });
                cursorX += columnWidths[index];
            });
            cursorY += rowHeight;
        };

        drawPageHeading();
        drawRow(headers, true);
        rows.forEach((row, index) => drawRow(row, false, rowElements[index].className));
        documentPdf.save(`${tableId}.pdf`);
        showToast('Print-ready A4 PDF downloaded.');
    } catch (error) {
        showToast(error.message || 'Unable to create PDF.', true);
    } finally {
        setLoading(false);
    }
}

function cssEscape(value) {
    return String(value).replace(/["\\]/g, '\\$&');
}

function setCount(elementId, value) {
    document.getElementById(elementId).innerText = value;
}

function setLoading(show) {
    document.getElementById('loadingOverlay').classList.toggle('show', show);
}

function showToast(message, isError = false) {
    const toast = document.getElementById('toast');
    clearTimeout(toastTimer);
    toast.innerText = message;
    toast.className = isError ? 'show error' : 'show';
    toastTimer = setTimeout(() => {
        toast.className = '';
    }, 3000);
}

function clearIssueSession() {
    localStorage.removeItem('erpToken');
    localStorage.removeItem('erpUser');
    window.location.replace('index.html');
}

function escapeHtml(value) {
    return String(value ?? '').replace(
        /[&<>'"]/g,
        (character) =>
            ({
                '&': '&amp;',
                '<': '&lt;',
                '>': '&gt;',
                "'": '&#39;',
                '"': '&quot;',
            })[character],
    );
}

function escapeAttribute(value) {
    return escapeHtml(value).replace(/`/g, '&#96;');
}

async function copyCellText(event, cellEl, label) {
    event.preventDefault();
    event.stopPropagation();
    const raw = (cellEl?.dataset?.filterValue || cellEl?.innerText || '').trim();
    if (!raw || raw === '-') {
        showToast(`No ${label} available to copy.`, true);
        return;
    }

    try {
        if (navigator.clipboard && window.isSecureContext) {
            await navigator.clipboard.writeText(raw);
        } else {
            const ta = document.createElement('textarea');
            ta.value = raw;
            ta.style.position = 'fixed';
            ta.style.left = '-9999px';
            document.body.appendChild(ta);
            ta.select();
            document.execCommand('copy');
            ta.remove();
        }
        showToast(`${label} copied: ${raw}`);
    } catch (err) {
        showToast(`Failed to copy ${label}.`, true);
    }
}

// 🟢 Helper to format date into YYYY-MM-DD for input[type=date]
function toIsoDate(dStr) {
    const d = parseDateValue(dStr);
    if (!d) return '';
    const y = d.getUTCFullYear();
    const m = String(d.getUTCMonth() + 1).padStart(2, '0');
    const day = String(d.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
}

function openQuickExpiryModal(event, dbId, tableId = '', driverIdx = 0) {
    event.preventDefault();
    event.stopPropagation();

    const record = issueRecords.find((r) => r.id === dbId);
    if (!record) return;

    const dIdx = Number(driverIdx) || 0;
    window._modalExpiryDriverIdx = dIdx;

    const getLineAt = (val, idx) => {
        const lines = String(val || '')
            .split(/\r?\n/)
            .map((s) => s.trim());
        return lines[idx] ?? lines[0] ?? '';
    };

    document.getElementById('modalExpiryDbId').value = dbId;
    const isMultiDriver =
        String(record.iqamaExpiry || '').includes('\n') || String(record.licenceExpiry || '').includes('\n');
    const driverLabel =
        isMultiDriver && (tableId.includes('iqama') || tableId.includes('licence'))
            ? ` — ${getLineAt(record.driver, dIdx) || `Driver ${dIdx + 1}`}`
            : '';
    document.getElementById('modalPlateBadge').innerText = `${record.plate || 'N/A'}${driverLabel}`;

    document.getElementById('expInputIqama').value = toIsoDate(getLineAt(record.iqamaExpiry, dIdx));
    document.getElementById('expInputLicence').value = toIsoDate(getLineAt(record.licenceExpiry, dIdx));
    document.getElementById('expInputInsurance').value = toIsoDate(record.insuranceExpiry);
    document.getElementById('expInputFahs').value = toIsoDate(record.fahsExpiry);
    document.getElementById('expInputOpTuv').value = toIsoDate(record.operatorTuvExpiry);
    document.getElementById('expInputEqTuv').value = toIsoDate(record.eqTuvExpiry);
    document.getElementById('expInputChassisNo').value = record.chassisNo || '';
    document.getElementById('expInputSerialNo').value = record.serialNo || '';

    // Parent div-kal eduthu hide/show cheyyunnu
    const wrapIqama = document.getElementById('expInputIqama').closest('div');
    const wrapLicence = document.getElementById('expInputLicence').closest('div');
    const wrapInsurance = document.getElementById('expInputInsurance').closest('div');
    const wrapFahs = document.getElementById('expInputFahs').closest('div');
    const wrapOpTuv = document.getElementById('expInputOpTuv').closest('div');
    const wrapEqTuv = document.getElementById('expInputEqTuv').closest('div');
    const wrapChassisNo = document.getElementById('expInputChassisNo').closest('div');
    const wrapSerialNo = document.getElementById('expInputSerialNo').closest('div');

    const modalBox = document.querySelector('#expiryUpdateModal > div');
    const modalGrid = wrapFahs ? wrapFahs.parentElement : null;
    if (modalBox) modalBox.style.width = tableId === 'fahs-expiry' ? '620px' : '450px';
    if (modalGrid) modalGrid.style.gridTemplateColumns = tableId === 'fahs-expiry' ? '1fr 1fr 1fr' : '1fr 1fr';

    // Default aayi ellam hide & order reset cheyyunnu
    [wrapIqama, wrapLicence, wrapInsurance, wrapFahs, wrapOpTuv, wrapEqTuv, wrapChassisNo, wrapSerialNo].forEach(
        (el) => {
            if (el) {
                el.style.display = 'none';
                el.style.order = '';
            }
        },
    );

    // Ethu table aano athinu vendath maathram show cheyyunnu
    if (tableId === 'iqama-expiry') {
        if (wrapIqama) wrapIqama.style.display = 'block';
    } else if (tableId === 'licence-expiry') {
        if (wrapLicence) wrapLicence.style.display = 'block';
    } else if (tableId === 'iqama-licence-expiry') {
        if (wrapIqama) wrapIqama.style.display = 'block';
        if (wrapLicence) wrapLicence.style.display = 'block';
    } else if (tableId === 'insurance-expiry') {
        if (wrapInsurance) wrapInsurance.style.display = 'block';
    } else if (tableId === 'fahs-expiry') {
        if (wrapChassisNo) {
            wrapChassisNo.style.display = 'block';
            wrapChassisNo.style.order = '1';
        }
        if (wrapSerialNo) {
            wrapSerialNo.style.display = 'block';
            wrapSerialNo.style.order = '2';
        }
        if (wrapFahs) {
            wrapFahs.style.display = 'block';
            wrapFahs.style.order = '3';
        }
    } else if (tableId === 'insurance-fahs-expiry') {
        if (wrapInsurance) wrapInsurance.style.display = 'block';
        if (wrapFahs) wrapFahs.style.display = 'block';
    } else if (tableId === 'operator-tuv-expiry') {
        if (wrapOpTuv) wrapOpTuv.style.display = 'block';
    } else if (tableId === 'eq-tuv-expiry') {
        if (wrapEqTuv) wrapEqTuv.style.display = 'block';
    } else {
        // Combined Expiry allengil mattulla tables: Ellam kaanikkum
        [wrapIqama, wrapLicence, wrapInsurance, wrapFahs, wrapOpTuv, wrapEqTuv, wrapChassisNo, wrapSerialNo].forEach(
            (el) => {
                if (el) el.style.display = 'block';
            },
        );
    }

    const modal = document.getElementById('expiryUpdateModal');
    modal.style.display = 'flex';
}

function closeExpiryModal() {
    document.getElementById('expiryUpdateModal').style.display = 'none';
}

async function submitExpiryModal() {
    const dbId = parseInt(document.getElementById('modalExpiryDbId').value, 10);
    if (!dbId) return;

    const dIdx = Number(window._modalExpiryDriverIdx) || 0;
    const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const formatDdMmmYyyy = (val) => {
        if (!val) return '';
        const p = val.split('-');
        if (p.length === 3) {
            return `${p[2]}-${monthNames[parseInt(p[1], 10) - 1]}-${p[0]}`;
        }
        return val;
    };

    const mergeLineAt = (originalVal, idx, newVal) => {
        const raw = String(originalVal || '');
        if (!raw.includes('\n') && idx === 0) return newVal;
        const lines = raw.split(/\r?\n/);
        while (lines.length <= idx) lines.push('');
        lines[idx] = newVal;
        return lines.join('\n');
    };

    const targetRec = issueRecords.find((r) => r.id === dbId);

    // Screen-il visible aayi nilkkunna inputs mathram DB-ilekk update cheyyunnu
    const updates = {};
    const isVisible = (id) => {
        const el = document.getElementById(id);
        return el && el.closest('div') && el.closest('div').style.display !== 'none';
    };

    if (isVisible('expInputIqama')) {
        updates['IQAMA EXPIRE DATE'] = mergeLineAt(
            targetRec?.iqamaExpiry,
            dIdx,
            formatDdMmmYyyy(document.getElementById('expInputIqama').value),
        );
    }
    if (isVisible('expInputLicence')) {
        updates['LICENSE EXPIRE DATE'] = mergeLineAt(
            targetRec?.licenceExpiry,
            dIdx,
            formatDdMmmYyyy(document.getElementById('expInputLicence').value),
        );
    }
    if (isVisible('expInputInsurance')) {
        updates['EQ INSURANSE EXPIRE DATE'] = formatDdMmmYyyy(document.getElementById('expInputInsurance').value);
    }
    if (isVisible('expInputFahs')) {
        updates['FAHS MVPI EXPIRE'] = formatDdMmmYyyy(document.getElementById('expInputFahs').value);
    }
    if (isVisible('expInputOpTuv')) {
        updates['OPERATOR TUV EXPIRE DATE'] = formatDdMmmYyyy(document.getElementById('expInputOpTuv').value);
    }
    if (isVisible('expInputEqTuv')) {
        updates['EQ TUV EXPIRE DATE'] = formatDdMmmYyyy(document.getElementById('expInputEqTuv').value);
    }

    const currentRecord = issueRecords.find((r) => r.id === dbId);
    const resolveAliasKey = (dataObj, aliases, fallback) => {
        const keys = Object.keys(dataObj || {});
        for (const alias of aliases) {
            const matched = keys.find((k) => normalizeKey(k) === normalizeKey(alias));
            if (matched) return matched;
        }
        return fallback;
    };

    if (isVisible('expInputChassisNo')) {
        const newChassis = document.getElementById('expInputChassisNo').value.trim();
        const oldChassis = String(currentRecord?.chassisNo || '').trim();
        if (newChassis !== oldChassis) {
            const chassisKey = resolveAliasKey(currentRecord?.data, FIELD_ALIASES.chassisNo, 'CHASSIS NUMBER');
            updates[chassisKey] = newChassis;
        }
    }
    if (isVisible('expInputSerialNo')) {
        const newSerial = document.getElementById('expInputSerialNo').value.trim();
        const oldSerial = String(currentRecord?.serialNo || '').trim();
        if (newSerial !== oldSerial) {
            const serialKey = resolveAliasKey(currentRecord?.data, FIELD_ALIASES.serialNo, 'SERIAL NUMBER');
            updates[serialKey] = newSerial;
        }
    }

    closeExpiryModal();
    setLoading(true);

    try {
        const res = await fetch('/api/update-expiry-dates', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${issueToken}`,
            },
            body: JSON.stringify({ dbId, updates }),
        });

        const data = await res.json();
        if (data.success) {
            applySilentRecordUpdate(dbId, updates);
            showToast('Expiry updated silently in Master DB!');
        } else {
            showToast(data.message || 'Failed to update', true);
        }
    } catch (err) {
        showToast('Server error updating expiry.', true);
    } finally {
        setLoading(false);
    }
}

// ==========================================
// 🟢 1. WORK START & EQ REACHED QUICK MODAL
// ==========================================
function openWorkStartModal(event, dbId) {
    event.preventDefault();
    event.stopPropagation();

    const record = issueRecords.find((r) => r.id === dbId);
    if (!record) return;

    document.getElementById('modalWsDbId').value = dbId;
    document.getElementById('modalWsPlateBadge').innerText = record.plate || 'N/A';

    document.getElementById('inputWsDate').value = toIsoDate(record.workStart);
    document.getElementById('inputEqReachedDate').value = toIsoDate(record.equipmentReached);

    const review = record.reviews.work_start_gap || {};
    document.getElementById('inputWsRemark').value = review.remark || '';
    document.getElementById('inputWsCleared').checked = review.cleared === true;

    document.getElementById('workStartUpdateModal').style.display = 'flex';
}

function closeWorkStartModal() {
    document.getElementById('workStartUpdateModal').style.display = 'none';
}

async function submitWorkStartModal() {
    const dbId = parseInt(document.getElementById('modalWsDbId').value, 10);
    if (!dbId) return;

    const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const formatDdMmmYyyy = (val) => {
        if (!val) return '';
        const p = val.split('-');
        if (p.length === 3) {
            return `${p[2]}-${monthNames[parseInt(p[1], 10) - 1]}-${p[0]}`;
        }
        return val;
    };

    const wsVal = formatDdMmmYyyy(document.getElementById('inputWsDate').value);
    const eqVal = formatDdMmmYyyy(document.getElementById('inputEqReachedDate').value);
    const remarkVal = document.getElementById('inputWsRemark').value.trim();
    const clearedVal = document.getElementById('inputWsCleared').checked;

    closeWorkStartModal();
    setLoading(true);

    try {
        // 1. Update Master DB row fields (Work Start & Equipment Reached)
        const cellUpdates = {
            'WORK START': wsVal,
            'EQUIPMENT REACHED AT SITE': eqVal,
        };

        const updateRes = await fetch('/api/update-expiry-dates', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${issueToken}`,
            },
            body: JSON.stringify({ dbId, updates: cellUpdates }),
        });
        const updateData = await updateRes.json();
        if (!updateData.success) {
            throw new Error(updateData.message || 'Failed to update record dates.');
        }

        // 2. Update Issue Review & Remark in jsonb
        const reviewRes = await fetch('/api/mdb-issues/review', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${issueToken}`,
            },
            body: JSON.stringify({
                recordId: dbId,
                issueKey: 'work_start_gap',
                cleared: clearedVal,
                remark: remarkVal,
            }),
        });
        const reviewData = await reviewRes.json();
        if (!reviewData.success) {
            throw new Error(reviewData.message || 'Failed to update review status.');
        }

        applySilentRecordUpdate(dbId, cellUpdates, {
            issueKey: 'work_start_gap',
            review: reviewData.review,
        });
        showToast('Work Start and Review updated silently!');
    } catch (err) {
        showToast(err.message || 'Error updating Work Start issue.', true);
    } finally {
        setLoading(false);
    }
}

// ==========================================
// 🟢 2. MISSING OWNER DETAILS QUICK MODAL
// ==========================================
function openOwnerModal(event, dbId) {
    event.preventDefault();
    event.stopPropagation();

    const record = issueRecords.find((r) => r.id === dbId);
    if (!record) return;

    document.getElementById('modalOwnerDbId').value = dbId;
    document.getElementById('modalOwnerPlateBadge').innerText = record.plate || 'N/A';

    document.getElementById('inputOwnerName').value = record.owner || '';
    document.getElementById('inputOwnerMobile').value = record.ownerMobile || '';

    document.getElementById('ownerUpdateModal').style.display = 'flex';
}

function closeOwnerModal() {
    document.getElementById('ownerUpdateModal').style.display = 'none';
}

async function submitOwnerModal() {
    const dbId = parseInt(document.getElementById('modalOwnerDbId').value, 10);
    if (!dbId) return;

    const ownerName = document.getElementById('inputOwnerName').value.trim();
    const ownerMobile = document.getElementById('inputOwnerMobile').value.trim();

    closeOwnerModal();
    setLoading(true);

    try {
        const updates = {
            'OWNER NAME': ownerName,
            'OWNER NUMBER': ownerMobile,
            'OWNER MOBILE': ownerMobile,
        };

        const res = await fetch('/api/update-expiry-dates', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${issueToken}`,
            },
            body: JSON.stringify({ dbId, updates }),
        });

        const data = await res.json();
        if (data.success) {
            applySilentRecordUpdate(dbId, updates);
            showToast('Owner details updated silently!');
        } else {
            showToast(data.message || 'Failed to update owner.', true);
        }
    } catch (err) {
        showToast('Server error updating owner details.', true);
    } finally {
        setLoading(false);
    }
}
