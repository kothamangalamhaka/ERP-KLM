let currentLockedRecord = null;
const TAB_LOCK_ID = `tab_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
const TAB_LOCKS_STORAGE_KEY = 'timesheet_open_lock_tabs';

function getLockStorageKey(rec) {
    if (!rec || !rec.plate || !rec.month || !rec.year) return '';
    return `${String(rec.plate).replace(/\s+/g, '').toUpperCase()}_${rec.month}_${rec.year}`;
}

function registerTabLock(rec) {
    const key = getLockStorageKey(rec);
    if (!key) return;
    try {
        const map = JSON.parse(localStorage.getItem(TAB_LOCKS_STORAGE_KEY) || '{}');
        const now = Date.now();
        if (!map[key]) map[key] = {};
        // 12 മണിക്കൂറിൽ പഴയ dead tab entries ഒഴിവാക്കുക
        Object.keys(map[key]).forEach((tid) => {
            if (now - map[key][tid] > 12 * 60 * 60 * 1000) delete map[key][tid];
        });
        map[key][TAB_LOCK_ID] = now;
        localStorage.setItem(TAB_LOCKS_STORAGE_KEY, JSON.stringify(map));
    } catch {}
}

function unregisterTabLockAndCheckIfLast(rec) {
    const key = getLockStorageKey(rec);
    if (!key) return true;
    try {
        const map = JSON.parse(localStorage.getItem(TAB_LOCKS_STORAGE_KEY) || '{}');
        const now = Date.now();
        if (map[key]) {
            delete map[key][TAB_LOCK_ID];
            Object.keys(map[key]).forEach((tid) => {
                if (now - map[key][tid] > 12 * 60 * 60 * 1000) delete map[key][tid];
            });
            const remaining = Object.keys(map[key]).length;
            if (remaining === 0) delete map[key];
            localStorage.setItem(TAB_LOCKS_STORAGE_KEY, JSON.stringify(map));
            return remaining === 0;
        }
    } catch {}
    return true;
}

// 🟢 FIX: Token dynamic getter aakkunnu, token refresh aayal ellaa requestilum puthiya token kittum
function getAuthToken() {
    return localStorage.getItem('timesheetToken') || '';
}

let token = getAuthToken();
const userStr = localStorage.getItem('timesheetUser');
let isVerifyingSession = false;

if (!token || !userStr) {
    const currentPage = encodeURIComponent(window.location.pathname.split('/').pop() + window.location.search);
    window.location.replace('index.html?redirect=' + currentPage);
    throw new Error('Redirecting to login');
} else {
    localStorage.setItem('lastActive', String(Date.now()));
}

// 🟢 Verify session immediately on page load, back-forward cache, or tab wake-up (before user feeds data)
async function verifyEntrySessionOnLoad(runInitAfter = false) {
    const activeToken = getAuthToken();
    const activeUser = localStorage.getItem('timesheetUser');
    if (!activeToken || !activeUser) {
        return logout();
    }
    if (isVerifyingSession) return true;
    isVerifyingSession = true;
    try {
        const res = await fetch('/timesheet/api/verify-session', {
            headers: {
                Authorization: 'Bearer ' + activeToken,
                'Cache-Control': 'no-cache',
            },
            cache: 'no-store',
        });
        if (res.status === 401 || res.status === 403) {
            openTimesheetReLoginModal(() => init());
            return false;
        }
        const vData = await res.json().catch(() => ({}));
        if (vData && vData.success && vData.token) {
            localStorage.setItem('timesheetToken', vData.token);
            token = vData.token;
            if (vData.user) {
                localStorage.setItem('timesheetUser', JSON.stringify(vData.user));
            }
            localStorage.setItem('lastActive', String(Date.now()));
        }
        if (runInitAfter) {
            await init();
        }
        return true;
    } catch (e) {
        console.warn('Session verify network bypass:', e.message);
        if (runInitAfter) {
            await init();
        }
        return true;
    } finally {
        isVerifyingSession = false;
    }
}

window.addEventListener('pageshow', function (event) {
    if (event.persisted || !getAuthToken()) {
        verifyEntrySessionOnLoad();
    }
});

document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible') {
        verifyEntrySessionOnLoad();
    }
});

const dDate = new Date();
document.getElementById('selYear').value = dDate.getFullYear();
const months = [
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
document.getElementById('selMonth').value = months[dDate.getMonth()];

if (userStr) {
    const u = JSON.parse(userStr);
    const uiEl = document.getElementById('userInfo');
    if (uiEl) uiEl.innerText = `${u.username} (${u.role})`;
}

let rulesCache = [];
let specialRulesCache = [];
let breakRulesCache = [];
let vehiclesCache = [];
let currentFocus = -1;
let plateSearchMode = 'plate'; // 'plate' | 'asset' | 'workorder' | 'combined'

let systemLockData = { month: null, year: null };
let isEditingInvoice = false;
let currentInvoices = [];
let loggedRowsTracker = new Set();
let recordPollGeneration = 0; // 🟢 പുതിയ വേരിയബിൾ: പഴയ പോളിംഗ് തടയാൻ

// 🟢 NEW: Variables for Live Lock Transfer
let isReadOnlyMode = false;
let recordPollTimer = null;
let incomingRequestActive = false;
let amIWaitingForApproval = false;
let editCountdownInterval = null; // 🟢 കൗണ്ട്ഡൗൺ ടൈമർ ട്രാക്ക് ചെയ്യാൻ

// 🟢 NEW: Month Navigation Arrow Functions
function prevMonth() {
    if (!canLeaveCurrentGrid()) return;
    const sel = document.getElementById('selMonth');
    const yr = document.getElementById('selYear');
    if (sel.selectedIndex > 0) {
        sel.selectedIndex--;
    } else {
        sel.selectedIndex = 11;
        yr.value = parseInt(yr.value) - 1;
    }
    syncMonthPickerUI();
    releaseLock();
    if (document.getElementById('selPlate').value) triggerFetch();
}

function nextMonth() {
    if (!canLeaveCurrentGrid()) return;
    const sel = document.getElementById('selMonth');
    const yr = document.getElementById('selYear');
    if (sel.selectedIndex < 11) {
        sel.selectedIndex++;
    } else {
        sel.selectedIndex = 0;
        yr.value = parseInt(yr.value) + 1;
    }
    syncMonthPickerUI();
    releaseLock();
    if (document.getElementById('selPlate').value) triggerFetch();
}

function releaseLock() {
    if (currentLockedRecord) {
        const isLastTab = unregisterTabLockAndCheckIfLast(currentLockedRecord);
        const lockToken = localStorage.getItem('timesheetToken');
        if (isLastTab && lockToken) {
            const payload = JSON.stringify(currentLockedRecord);
            fetch('/timesheet/api/record-lock/release', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: 'Bearer ' + lockToken,
                },
                body: payload,
                keepalive: true,
            }).catch((e) => console.error('Lock release error:', e));
        }
        currentLockedRecord = null;
    }
}

document.getElementById('selMonth').addEventListener('change', releaseLock);
document.getElementById('selYear').addEventListener('change', releaseLock);

async function init() {
    const activeInitToken = getAuthToken();
    token = activeInitToken;
    const ts = new Date().getTime();

    let rRes;
    try {
        rRes = await fetch(`/timesheet/api/rules?_t=${ts}`, {
            headers: {
                Authorization: 'Bearer ' + activeInitToken,
                'Cache-Control': 'no-cache',
                Pragma: 'no-cache',
            },
            cache: 'no-store',
        });
    } catch (netErr) {
        console.warn('Offline/Network glitch during init:', netErr);
        return;
    }

    if (rRes.status === 401 || rRes.status === 403) {
        openTimesheetReLoginModal(() => init());
        return;
    }

    let rData;
    try {
        rData = await rRes.json();
    } catch (e) {
        return;
    }

    if (rData && rData.success) rulesCache = rData.data;

    const authHeader = {
        Authorization: 'Bearer ' + getAuthToken(),
        'Cache-Control': 'no-cache',
        Pragma: 'no-cache',
    };
    const [srData, brData, vData, lData] = await Promise.all([
        fetch(`/timesheet/api/special-rules?_t=${ts}`, { headers: authHeader, cache: 'no-store' })
            .then((r) => r.json())
            .catch(() => ({})),
        fetch(`/timesheet/api/break-rules?_t=${ts}`, { headers: authHeader, cache: 'no-store' })
            .then((r) => r.json())
            .catch(() => ({})),
        fetch(`/timesheet/api/vehicle-info?_t=${ts}`, { headers: authHeader, cache: 'no-store' })
            .then((r) => r.json())
            .catch(() => ({})),
        fetch(`/api/lock/status?_t=${ts}`, { headers: { Authorization: 'Bearer ' + getAuthToken() } })
            .then((r) => r.json())
            .catch(() => ({})),
    ]);

    if (srData.success) specialRulesCache = srData.data;
    if (brData.success) breakRulesCache = brData.data;
    if (vData.success) vehiclesCache = vData.data;
    if (lData.success && lData.data) {
        systemLockData = {
            month: lData.data.lock_month,
            year: lData.data.lock_year,
        };
    }
}

// 🟢 FIX 1: searchPlate ലെ തെറ്റായ releaseLock() ഒഴിവാക്കി
function searchPlate() {
    const inputEl = document.getElementById('selPlate');
    // 🟢 User manual type cheyyumbol pazhaya cached selection clear aakkunnu
    delete inputEl.dataset.actualPlate;

    const val = inputEl.value.trim().toUpperCase();
    const sug = document.getElementById('plateSuggestions');
    sug.innerHTML = '';
    currentFocus = -1;

    if (!val) {
        let history = JSON.parse(localStorage.getItem('plateSearchHistory') || '[]');
        if (history.length > 0) {
            sug.style.display = 'block';
            sug.style.maxHeight = '105px';
            sug.style.overflowY = 'auto';
            history.forEach((hPlate) => {
                let div = document.createElement('div');
                div.innerHTML = `<b>${hPlate}</b>`;
                let masterObj = vehiclesCache.find((v) => v.plate_no.toUpperCase() === hPlate) || { plate_no: hPlate };
                div.onclick = () => selectPlate(masterObj);
                sug.appendChild(div);
            });
        } else {
            sug.style.display = 'none';
        }
        return;
    }

    sug.style.maxHeight = '250px';
    sug.style.overflowY = 'auto';

    const selMonthName = document.getElementById('selMonth').value;
    const selYearNum = parseInt(document.getElementById('selYear').value);
    const selMonthIdx = months.indexOf(selMonthName);
    const selMonthStart = new Date(selYearNum, selMonthIdx, 1);
    const selMonthEnd = new Date(selYearNum, selMonthIdx + 1, 0);

    const getVehicleDisplayPlate = (v) => {
        let currentPlate = (v.plate_no || '').trim().toUpperCase();
        if (!v.plate_logs || v.plate_logs.length === 0) return currentPlate;

        for (let log of v.plate_logs) {
            if (!log.change_date) continue;
            let [cYear, cMonth, cDay] = log.change_date.split('-').map(Number);
            let cDate = new Date(cYear, cMonth - 1, cDay);

            let oPlate = (log.old_plate_no || '').trim().toUpperCase();
            let nPlate = (log.new_plate_no || '').trim().toUpperCase();

            if (cYear === selYearNum && cMonth - 1 === selMonthIdx) {
                return `${oPlate} ➔ ${nPlate}`;
            } else if (selMonthEnd < cDate) {
                return oPlate;
            } else if (selMonthStart >= cDate) {
                return nPlate;
            }
        }
        return currentPlate;
    };

    const rankedMatches = vehiclesCache
        .map((v) => {
            let dispPlate = getVehicleDisplayPlate(v);
            let allRelated = [dispPlate, v.plate_no];
            if (v.plate_logs) {
                v.plate_logs.forEach((pl) => {
                    allRelated.push(pl.old_plate_no);
                    allRelated.push(pl.new_plate_no);
                });
            }
            allRelated = allRelated.filter(Boolean).map((p) => String(p).trim().toUpperCase());

            let assetUpper = v.asset_code ? String(v.asset_code).trim().toUpperCase() : '';
            let woUpper = v.wrk_order_no ? String(v.wrk_order_no).trim().toUpperCase() : '';
            let driverUpper = v.driver_name ? String(v.driver_name).trim().toUpperCase() : '';

            let plateExact = allRelated.some((p) => p === val);
            let plateStarts = allRelated.some((p) => p.startsWith(val));
            let plateIncludes = allRelated.some((p) => p.includes(val));

            let assetExact = Boolean(assetUpper && assetUpper === val);
            let assetStarts = Boolean(assetUpper && assetUpper.startsWith(val));
            let assetIncludes = Boolean(assetUpper && assetUpper.includes(val));

            let woExact = Boolean(woUpper && woUpper === val);
            let woStarts = Boolean(woUpper && woUpper.startsWith(val));
            let woIncludes = Boolean(woUpper && woUpper.includes(val));

            let driverIncludes = Boolean(driverUpper && driverUpper.includes(val));

            let priority = -1;
            if (plateSearchMode === 'plate') {
                if (plateExact) priority = 0;
                else if (plateStarts) priority = 1;
                else if (plateIncludes) priority = 2;
            } else if (plateSearchMode === 'asset') {
                if (assetExact) priority = 0;
                else if (assetStarts) priority = 1;
                else if (assetIncludes) priority = 2;
            } else if (plateSearchMode === 'workorder') {
                if (woExact) priority = 0;
                else if (woStarts) priority = 1;
                else if (woIncludes) priority = 2;
            } else {
                // combined mode: plate first, then asset code, then work order, then driver
                if (plateExact) priority = 0;
                else if (assetExact) priority = 1;
                else if (woExact) priority = 2;
                else if (plateStarts) priority = 3;
                else if (assetStarts) priority = 4;
                else if (woStarts) priority = 5;
                else if (plateIncludes) priority = 6;
                else if (assetIncludes) priority = 7;
                else if (woIncludes) priority = 8;
                else if (driverIncludes) priority = 9;
            }

            if (priority === -1) return null;
            return {
                vehicle: v,
                resolvedPlate: dispPlate,
                priority,
                isRunning: Boolean(v.is_running),
                assetIncludes,
                woIncludes,
                driverIncludes,
            };
        })
        .filter(Boolean)
        .sort((a, b) => {
            if (a.isRunning !== b.isRunning) return a.isRunning ? -1 : 1;
            return a.priority - b.priority || a.resolvedPlate.localeCompare(b.resolvedPlate);
        });

    if (rankedMatches.length > 0) {
        sug.style.display = 'block';
        let nonRunningDividerAdded = false;
        rankedMatches.forEach(({ vehicle: m, resolvedPlate, isRunning, assetIncludes, woIncludes, driverIncludes }) => {
            if (!isRunning && !nonRunningDividerAdded) {
                const divider = document.createElement('div');
                divider.className = 'suggestion-divider';
                divider.innerText = 'Not Running';
                sug.appendChild(divider);
                nonRunningDividerAdded = true;
            }

            let div = document.createElement('div');
            if (!isRunning) div.classList.add('suggestion-not-running');
            let displayText = resolvedPlate;

            if (plateSearchMode === 'asset' && assetIncludes) {
                displayText += ` (${m.asset_code})`;
            } else if (plateSearchMode === 'workorder' && woIncludes) {
                displayText += ` [${m.wrk_order_no}]`;
            } else if (plateSearchMode === 'combined') {
                if (assetIncludes) displayText += ` (${m.asset_code})`;
                else if (woIncludes) displayText += ` [${m.wrk_order_no}]`;
                else if (driverIncludes) displayText += ` - ${m.driver_name}`;
            }

            div.innerText = displayText;
            div.onclick = () => selectPlate(m, resolvedPlate);
            sug.appendChild(div);
        });
    } else {
        sug.style.display = 'none';
    }
}

function setPlateSearchMode(mode) {
    if (!['plate', 'asset', 'workorder', 'combined'].includes(mode)) return;
    plateSearchMode = mode;

    const toggleEl = document.getElementById('searchModeToggle');
    if (toggleEl) {
        toggleEl.querySelectorAll('.search-mode-btn').forEach((btn) => {
            const isActive = btn.dataset.mode === mode;
            btn.classList.toggle('active', isActive);
            btn.setAttribute('aria-pressed', String(isActive));
        });
        toggleEl.classList.remove('open');
    }

    const labelEl = document.getElementById('plateSearchLabel');
    const inputEl = document.getElementById('selPlate');
    if (labelEl) {
        if (mode === 'plate') labelEl.innerText = 'Plate No (Search)';
        else if (mode === 'asset') labelEl.innerText = 'Asset Code (Search)';
        else if (mode === 'workorder') labelEl.innerText = 'Work Order (Search)';
        else labelEl.innerText = 'Combined (Search)';
    }
    if (inputEl) {
        if (mode === 'plate') inputEl.placeholder = 'Type Plate...';
        else if (mode === 'asset') inputEl.placeholder = 'Type Asset Code...';
        else if (mode === 'workorder') inputEl.placeholder = 'Type Work Order...';
        else inputEl.placeholder = 'Plate, Asset, WO, Driver...';
        if (inputEl.value.trim()) {
            searchPlate();
        }
        inputEl.focus();
    }
}

function selectPlate(vObj, resolvedPlate) {
    const inputEl = document.getElementById('selPlate');
    inputEl.value = (resolvedPlate || vObj.plate_no).toUpperCase();
    inputEl.dataset.actualPlate = vObj.plate_no.toUpperCase();
    document.getElementById('plateSuggestions').style.display = 'none';
}

document.getElementById('selPlate').addEventListener('keydown', function (e) {
    let sug = document.getElementById('plateSuggestions');
    if (sug.style.display === 'none') {
        if (e.key === 'Enter') {
            e.preventDefault();
            triggerFetch();
        }
        return;
    }
    let items = sug.querySelectorAll('div:not(.suggestion-divider)');
    if (e.key === 'ArrowDown') {
        e.preventDefault();
        currentFocus++;
        addActive(items);
    } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        currentFocus--;
        addActive(items);
    } else if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        if (currentFocus > -1 && items[currentFocus]) items[currentFocus].click();
        else if (items.length > 0) items[0].click();
        if (e.key === 'Enter') setTimeout(() => triggerFetch(), 100);
    }
});

function addActive(items) {
    if (!items) return false;
    removeActive(items);
    if (currentFocus >= items.length) currentFocus = 0;
    if (currentFocus < 0) currentFocus = items.length - 1;
    items[currentFocus].classList.add('suggestion-active');
    items[currentFocus].scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

function removeActive(items) {
    for (let i = 0; i < items.length; i++) items[i].classList.remove('suggestion-active');
}

function parseLogDate(dStr, defaultDate) {
    if (!dStr) return defaultDate;
    let parts = dStr.split('T')[0].split('-');
    return new Date(parts[0], parts[1] - 1, parts[2]);
}

function getGapStatus(d, sLogs, dLogs) {
    let sActive = false,
        sGap = false,
        isReplaced = false,
        isBeforeStart = false,
        isAfterEnd = false;
    let dActive = false,
        dGap = false;

    if (sLogs && sLogs.length > 0) {
        let ascSLogs = [...sLogs].sort(
            (a, b) =>
                parseLogDate(a.work_start_date, new Date('2000-01-01')) -
                parseLogDate(b.work_start_date, new Date('2000-01-01')),
        );
        for (let i = 0; i < ascSLogs.length; i++) {
            let st = parseLogDate(ascSLogs[i].work_start_date, new Date('2000-01-01'));
            let ed = parseLogDate(ascSLogs[i].work_end_date, new Date('2099-01-01'));
            if (d >= st && d <= ed) {
                sActive = true;
                break;
            }
            if (d > ed) {
                if (ascSLogs[i].status === 'Replaced') isReplaced = true;
                else isReplaced = false;
            }
        }
        if (!sActive) {
            let firstStart = parseLogDate(ascSLogs[0].work_start_date, new Date('2000-01-01'));
            let lastEnd = parseLogDate(ascSLogs[ascSLogs.length - 1].work_end_date, new Date('2099-01-01'));
            if (d >= firstStart && d <= lastEnd) sGap = true;
            else if (d < firstStart) isBeforeStart = true;
            else if (d > lastEnd) isAfterEnd = true;
        }
    } else {
        sActive = true;
    }

    if (!sActive) {
        if (isReplaced) return 'R';
        if (sGap) return 'SC';
        if (isBeforeStart) return 'WS';
        if (isAfterEnd) return 'Re';
        return 'AB';
    }

    if (dLogs && dLogs.length > 0) {
        let ascDLogs = [...dLogs].sort(
            (a, b) =>
                parseLogDate(a.work_start_date, new Date('2000-01-01')) -
                parseLogDate(b.work_start_date, new Date('2000-01-01')),
        );
        for (let i = 0; i < ascDLogs.length; i++) {
            let st = parseLogDate(ascDLogs[i].work_start_date, new Date('2000-01-01'));
            let ed = parseLogDate(ascDLogs[i].work_end_date, new Date('2099-01-01'));
            if (d >= st && d <= ed) {
                dActive = true;
                break;
            }
        }
    } else {
        dActive = true;
    }

    if (!dActive) return 'DC';
    return 'ACTIVE';
}

function getDaysInMonth(monthStr, year) {
    return new Date(year, months.indexOf(monthStr) + 1, 0).getDate();
}
function getDayName(dayNum, monthStr, year) {
    return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(`${monthStr} ${dayNum}, ${year}`).getDay()];
}
function formatDateUI(dStr) {
    if (!dStr || dStr === 'N/A') return 'N/A';
    let p = dStr.split('-');
    return `${p[2]}-${p[1]}-${p[0]}`;
}

async function triggerFetch() {
    const inputEl = document.getElementById('selPlate');
    let rawVal = inputEl.value.trim().toUpperCase();

    // 🟢 User box-il type cheytha text-il ninnum direct match edukkuka
    let p = rawVal;
    if (p.includes('➔')) p = p.split('➔').pop().trim();
    else if (p.includes('->')) p = p.split('->').pop().trim();

    // Box-ilulla val-um actualPlate-um thammil mismatch aanenkil dataset clear aakkuka
    if (inputEl.dataset.actualPlate && !rawVal.includes(inputEl.dataset.actualPlate)) {
        delete inputEl.dataset.actualPlate;
    }
    if (inputEl.dataset.actualPlate) {
        p = inputEl.dataset.actualPlate;
    }

    document.getElementById('plateSuggestions').style.display = 'none';

    if (!p) {
        await customAlert('Please enter a Plate No.', 'Missing Information');
        return;
    }

    if (!canLeaveCurrentGrid()) return;

    // 🟢 FIX 2: പഴയ പോൾ റിസൾട്ടുകൾ പുതിയ പ്ലേറ്റിനെ ബാധിക്കുന്നത് തടയാൻ ജനറേഷൻ വർദ്ധിപ്പിക്കുന്നു
    recordPollGeneration++;
    clearInterval(recordPollTimer);
    recordPollTimer = null;
    isReadOnlyMode = false;
    amIWaitingForApproval = false;
    incomingRequestActive = false;

    // 🟢 ക്ലിയറിങ് ഇവിടെ ചെയ്യുന്നു
    if (document.getElementById('actualLogsheetCount')) {
        document.getElementById('actualLogsheetCount').innerHTML = '';
    }
    document.getElementById('dispDName').innerText = 'N/A';
    document.getElementById('dispDMob').innerText = 'N/A';
    document.getElementById('dispOName').innerText = 'N/A';
    document.getElementById('dispOMob').innerText = 'N/A';
    document.getElementById('dispSite').innerText = 'N/A';
    document.getElementById('dispVType').innerText = 'N/A';
    document.getElementById('dispFieldCo').innerText = 'N/A';
    document.getElementById('dispSiteCo').innerText = 'N/A';
    document.getElementById('dispAsset').innerText = 'N/A';
    document.getElementById('dispWorkOrder').innerText = 'N/A';
    document.getElementById('dispSiteStart').innerText = 'N/A';
    document.getElementById('dispSiteEnd').innerText = 'N/A';
    if (document.getElementById('oldVehRow')) document.getElementById('oldVehRow').style.display = 'none';
    if (document.getElementById('newVehRow')) document.getElementById('newVehRow').style.display = 'none';
    document.getElementById('invSiteSelect').innerHTML = '<option value="">Waiting for data...</option>';
    clearInvoiceForm();
    isEditingInvoice = false;
    currentInvoices = [];

    const btnReq = document.getElementById('btnRequestEdit');
    if (btnReq) {
        btnReq.style.display = 'none';
        btnReq.disabled = false;
        btnReq.style.opacity = '1';
    }

    loggedRowsTracker.clear();
    resetBellButton();
    savePlateHistory(p);

    const inlineLogsheet = document.getElementById('inlineLogsheet');
    if (inlineLogsheet && inlineLogsheet.style.display !== 'none') openLogsheetViewer(p);

    const m = document.getElementById('selMonth').value;
    const y = document.getElementById('selYear').value;

    if (
        currentLockedRecord &&
        (currentLockedRecord.plate !== p || currentLockedRecord.month !== m || currentLockedRecord.year !== y)
    ) {
        releaseLock();
    }

    const tbody = document.getElementById('gridBody');
    const btn = document.getElementById('fetchBtn');
    const loader = document.getElementById('fetchLoader');
    const text = document.getElementById('fetchText');

    btn.disabled = true;
    text.innerText = 'Wait...';
    loader.style.display = 'block';
    tbody.innerHTML = '<tr class="loading-row"><td colspan="13">Fetching database records...</td></tr>';

    try {
        const activeAuthToken = getAuthToken();
        token = activeAuthToken;
        const ts = new Date().getTime();
        const headers = {
            Authorization: 'Bearer ' + activeAuthToken,
            'Cache-Control': 'no-cache',
            Pragma: 'no-cache',
        };

        // 🟢 vehiclesCache fresh aayi irikkaan
        if (!vehiclesCache || vehiclesCache.length === 0) {
            const vRes = await fetch(`/timesheet/api/vehicle-info?_t=${ts}`, {
                headers,
                cache: 'no-store',
            });
            const vData = await vRes.json();
            if (vData.success) vehiclesCache = vData.data;
        }

        let lockRes, lockData;
        try {
            lockRes = await fetch('/timesheet/api/record-lock/request', {
                method: 'POST',
                headers: {
                    Authorization: 'Bearer ' + activeAuthToken,
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({ plate: p, month: m, year: y }),
            });
            lockData = await lockRes.json();
        } catch (e) {
            await customAlert('Network connection lost. Please check your internet and try again.', 'Connection Error');
            throw e;
        }

        if (lockRes.status === 401 || lockRes.status === 403) {
            btn.disabled = false;
            text.innerText = 'Fetch Data';
            loader.style.display = 'none';
            openTimesheetReLoginModal(() => triggerFetch());
            return;
        }

        let currentLoggedUser = '';
        try {
            currentLoggedUser = String(JSON.parse(localStorage.getItem('timesheetUser') || '{}').username || '')
                .trim()
                .toLowerCase();
        } catch (e) {}

        const returnedOwner = String(lockData.lockedBy || lockData.owner || '')
            .trim()
            .toLowerCase();
        const isOwnedByMe = returnedOwner === currentLoggedUser;

        // 🟢 Same user aano atho fresh lock aano ennu nokki athinanusarichu maathram read-only aakkunnu
        if (!isOwnedByMe && lockData.lockedBy) {
            let lockedUser = String(lockData.lockedBy).toUpperCase();

            Swal.fire({
                toast: true,
                position: 'top-end',
                icon: 'warning',
                title: `Locked by [ ${lockedUser} ]`,
                text: 'Opening in Read-Only mode',
                showConfirmButton: false,
                timer: 3000,
                timerProgressBar: true,
            });

            isReadOnlyMode = true;
            currentLockedRecord = null;
            let btnReq = document.getElementById('btnRequestEdit');
            if (btnReq) {
                btnReq.style.display = 'inline-block';
                btnReq.style.opacity = '1';
                btnReq.disabled = false;
            }
            amIWaitingForApproval = false;
        } else {
            // 🟢 Same user thanne vere tab-il thurannaalum poornnamaaya edit access nalkunnu
            isReadOnlyMode = false;
            currentLockedRecord = { plate: p, month: m, year: y };
            registerTabLock(currentLockedRecord);
            const btnReq = document.getElementById('btnRequestEdit');
            if (btnReq) btnReq.style.display = 'none';
        }

        const res = await fetch(`/timesheet/api/grid-data?month=${m}&year=${y}&plate=${p}&_t=${ts}`, {
            headers,
            cache: 'no-store',
        });

        if (res.status === 401 || res.status === 403) {
            releaseLock();
            btn.disabled = false;
            text.innerText = 'Fetch Data';
            loader.style.display = 'none';
            openTimesheetReLoginModal(() => triggerFetch());
            return;
        }

        let data;
        try {
            data = await res.json();
        } catch (e) {
            releaseLock();
            throw new Error('Server returned invalid response. Check connection.');
        }

        if (data.success === false) {
            releaseLock();
            if (
                data.message &&
                (data.message.toLowerCase().includes('session') || data.message.toLowerCase().includes('token'))
            ) {
                openTimesheetReLoginModal(() => triggerFetch());
                return;
            }
            throw new Error(data.message);
        }

        const logRes = await fetch(`/timesheet/api/vehicle-logs?plate=${p}&_t=${ts}`, { headers, cache: 'no-store' });
        let logs;
        try {
            logs = await logRes.json();
        } catch (e) {
            logs = { drivers: [], sites: [], owners: [], rates: [] };
        }

        let mIdx = months.indexOf(m);
        let monthStart = new Date(y, mIdx, 1);
        let monthEnd = new Date(y, mIdx + 1, 0);

        let dNameArr = [],
            dMobArr = [],
            siteArr = [],
            activeSites = [];
        let oNameArr = [],
            oMobArr = [];

        if (logs.success) {
            // 1. Driver Logs
            let activeDrivers = (logs.drivers || []).filter((d) => {
                let st = d.work_start_date ? new Date(d.work_start_date) : new Date('2000-01-01');
                let ed = d.work_end_date ? new Date(d.work_end_date) : new Date('2099-01-01');
                return st <= monthEnd && ed >= monthStart;
            });
            if (activeDrivers.length === 0 && logs.drivers && logs.drivers.length > 0) {
                activeDrivers = [
                    [...logs.drivers].sort(
                        (a, b) =>
                            new Date(b.work_start_date || '2000-01-01') - new Date(a.work_start_date || '2000-01-01'),
                    )[0],
                ];
            }
            if (activeDrivers.length > 0) {
                dNameArr = [...new Set(activeDrivers.map((d) => d.driver_name))].filter(Boolean);
                dMobArr = [...new Set(activeDrivers.map((d) => d.driver_mobile))].filter(Boolean);
            }

            // 2. Site Logs
            activeSites = (logs.sites || []).filter((s) => {
                let st = s.work_start_date ? new Date(s.work_start_date) : new Date('2000-01-01');
                let ed = s.work_end_date ? new Date(s.work_end_date) : new Date('2099-01-01');
                return st <= monthEnd && ed >= monthStart;
            });
            if (activeSites.length === 0 && logs.sites && logs.sites.length > 0) {
                activeSites = [
                    [...logs.sites].sort(
                        (a, b) =>
                            new Date(b.work_start_date || '2000-01-01') - new Date(a.work_start_date || '2000-01-01'),
                    )[0],
                ];
            }
            if (activeSites.length > 0) {
                siteArr = [...new Set(activeSites.map((s) => s.site_name))].filter(Boolean);
            }

            // 3. Owner Logs
            let activeOwners = (logs.owners || []).filter((o) => {
                let st = o.work_start_date ? new Date(o.work_start_date) : new Date('2000-01-01');
                let ed = o.work_end_date ? new Date(o.work_end_date) : new Date('2099-01-01');
                return st <= monthEnd && ed >= monthStart;
            });
            if (activeOwners.length === 0 && logs.owners && logs.owners.length > 0) {
                activeOwners = (logs.owners || []).filter((o) => o.status === 'Running');
                if (activeOwners.length === 0) {
                    activeOwners = [
                        [...logs.owners].sort(
                            (a, b) =>
                                new Date(b.work_start_date || '2000-01-01') -
                                new Date(a.work_start_date || '2000-01-01'),
                        )[0],
                    ];
                }
            }
            if (activeOwners.length > 0) {
                oNameArr = [...new Set(activeOwners.map((o) => o.owner_name))].filter(Boolean);
                oMobArr = [...new Set(activeOwners.map((o) => o.owner_mobile))].filter(Boolean);
            }
        }

        let vObjMaster = vehiclesCache.find((v) => v.plate_no.toUpperCase() === p);
        document.getElementById('dispDName').innerText =
            dNameArr.length > 0 ? dNameArr.join(' & ') : vObjMaster ? vObjMaster.driver_name || 'N/A' : 'N/A';
        document.getElementById('dispDMob').innerText =
            dMobArr.length > 0 ? dMobArr.join(' & ') : vObjMaster ? vObjMaster.driver_mobile || 'N/A' : 'N/A';
        document.getElementById('dispSite').innerText =
            siteArr.length > 0 ? siteArr.join(' & ') : vObjMaster ? vObjMaster.site_name || 'N/A' : 'N/A';

        document.getElementById('dispOName').innerText =
            oNameArr.length > 0 ? oNameArr.join(' & ') : vObjMaster ? vObjMaster.owner_name || 'N/A' : 'N/A';
        document.getElementById('dispOMob').innerText =
            oMobArr.length > 0 ? oMobArr.join(' & ') : vObjMaster ? vObjMaster.owner_mobile || 'N/A' : 'N/A';

        document.getElementById('dispVType').innerText = vObjMaster ? vObjMaster.vehicle_type || 'N/A' : 'N/A';

        window.currentActiveSitesList = activeSites;
        window.currentVehicleMasterObj = vObjMaster;

        updateSiteLogDetailsCard(activeSites.length > 0 ? activeSites[0] : null);

        let sStartVal =
            activeSites.length > 0 && activeSites[0].work_start_date
                ? activeSites[0].work_start_date.split('T')[0]
                : null;
        let sEndVal =
            activeSites.length > 0 && activeSites[0].work_end_date ? activeSites[0].work_end_date.split('T')[0] : null;

        try {
            const invRes = await fetch(`/payment/get-invoice?plate_no=${p}&month=${m + ' ' + y}&_t=${ts}`, {
                headers,
                cache: 'no-store',
            });
            const invData = await invRes.json();
            currentInvoices = invData.success && invData.data ? invData.data : [];
        } catch (e) {
            currentInvoices = [];
        }

        const invSiteSelect = document.getElementById('invSiteSelect');
        invSiteSelect.innerHTML = '';
        if (siteArr.length > 0) {
            siteArr.forEach((siteName) => {
                let opt = document.createElement('option');
                opt.value = siteName;
                opt.text = siteName;
                invSiteSelect.appendChild(opt);
            });

            let hasNAHours = (data.data || []).some((r) => {
                let rDate = parseInt(r.record_date);
                let cDate = new Date(parseInt(y), mIdx, rDate, 12, 0, 0, 0);
                let inActiveSite = activeSites.some((s) => {
                    let sSt = s.work_start_date ? new Date(s.work_start_date) : new Date(parseInt(y), mIdx, 1);
                    sSt.setHours(0, 0, 0, 0);
                    let sEd = s.work_end_date ? new Date(s.work_end_date) : new Date(parseInt(y), mIdx + 1, 0);
                    sEd.setHours(23, 59, 59, 999);
                    return cDate >= sSt && cDate <= sEd;
                });
                let tm = parseFloat(r.calc_time) || 0;
                let bd = String(r.bd || '')
                    .trim()
                    .toUpperCase();
                return !inActiveSite && (tm > 0 || ['ID', 'NP'].includes(bd));
            });

            if (hasNAHours) {
                let naOpt = document.createElement('option');
                naOpt.value = 'N/A';
                naOpt.text = 'No Active Site (N/A)';
                invSiteSelect.appendChild(naOpt);
            }

            loadInvoiceForSelectedSite();
        } else {
            let hasNAHoursOnly = (data.data || []).some((r) => (parseFloat(r.calc_time) || 0) > 0);
            if (hasNAHoursOnly) {
                invSiteSelect.innerHTML = '<option value="N/A">No Active Site (N/A)</option>';
                loadInvoiceForSelectedSite();
            } else {
                invSiteSelect.innerHTML = '<option value="">No Site Active</option>';
                clearInvoiceForm();
            }
        }

        fetch('/timesheet/api/logsheets/list', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: 'Bearer ' + getAuthToken(),
            },
            body: JSON.stringify({ month: m, year: y, plate_no: p }),
        })
            .then((res) => res.json())
            .then((lsData) => {
                const actualLsSpan = document.getElementById('actualLogsheetCount');
                if (actualLsSpan) {
                    if (lsData.success && lsData.files && lsData.files.length > 0) {
                        let validCount = 0;
                        let zeroCount = 0;

                        lsData.files.forEach((f) => {
                            if (f.size === 0) zeroCount++;
                            else validCount++;
                        });

                        let htmlStr = `<span style="font-weight: 700;">[ ${validCount} ]</span>`;

                        if (zeroCount > 0) {
                            htmlStr += `<span style="color: #ef4444; font-weight: 700; margin-left: 6px; font-size: 13px;" title="${zeroCount} Empty (0B) files">${zeroCount}</span>`;
                        }

                        actualLsSpan.innerHTML = htmlStr;
                    } else {
                        actualLsSpan.innerHTML = '';
                    }
                }
            })
            .catch((e) => console.log('Error fetching logsheet count:', e));

        let existingData = data.success ? data.data : [];
        let pLogsForGrid = data.plateLogs || logs.plateChanges || [];

        try {
            renderGrid(m, y, p, existingData, sStartVal, sEndVal, logs, pLogsForGrid);
            await applyLockStatus(m, y, false);

            const saveLabel = document.getElementById('saveStatus');
            if (saveLabel) {
                if (isReadOnlyMode) {
                    saveLabel.innerText = 'Read Only';
                    saveLabel.className = 'save-indicator status-saving';
                } else {
                    saveLabel.innerText = 'Editable';
                    saveLabel.className = 'save-indicator';
                }
            }

            if (typeof startRecordPoll === 'function') {
                startRecordPoll(p, m, y);
            }
        } catch (renderError) {
            console.error('Render Grid Error:', renderError);
        } finally {
            btn.disabled = false;
            text.innerText = 'Fetch Data';
            loader.style.display = 'none';
        }
    } catch (error) {
        tbody.innerHTML =
            '<tr class="loading-row"><td colspan="13" style="color:red;">Error fetching data. Check connection.</td></tr>';
        btn.disabled = false;
        text.innerText = 'Fetch Data';
        loader.style.display = 'none';
    }
}

function calculateHoursForSite(targetSiteLog) {
    const siteHoursBlock = document.getElementById('siteHoursBlock');
    if (!siteHoursBlock) return;

    if (!targetSiteLog) {
        siteHoursBlock.style.display = 'none';
        return;
    }

    const monthStr = document.getElementById('selMonth').value;
    const year = parseInt(document.getElementById('selYear').value);
    const mIdx = months.indexOf(monthStr);
    const days = getDaysInMonth(monthStr, year);

    const isNASite = targetSiteLog.site_name === 'N/A' || targetSiteLog.site_name === 'No Active Site (N/A)';
    let stDate = targetSiteLog.work_start_date ? new Date(targetSiteLog.work_start_date) : new Date(year, mIdx, 1);
    stDate.setHours(0, 0, 0, 0);
    let edDate = targetSiteLog.work_end_date ? new Date(targetSiteLog.work_end_date) : new Date(year, mIdx + 1, 0);
    edDate.setHours(23, 59, 59, 999);

    let siteNormal = 0,
        siteOT = 0;

    for (let i = 1; i <= days; i++) {
        let curDate = new Date(year, mIdx, i);
        curDate.setHours(12, 0, 0, 0);

        let isDateMatch = false;
        if (isNASite) {
            isDateMatch = !window.currentActiveSitesList.some((s) => {
                if (!s || s.site_name === 'N/A') return false;
                let sSt = s.work_start_date ? new Date(s.work_start_date) : new Date(year, mIdx, 1);
                sSt.setHours(0, 0, 0, 0);
                let sEd = s.work_end_date ? new Date(s.work_end_date) : new Date(year, mIdx + 1, 0);
                sEd.setHours(23, 59, 59, 999);
                return curDate >= sSt && curDate <= sEd;
            });
        } else {
            isDateMatch = curDate >= stDate && curDate <= edDate;
        }

        if (isDateMatch) {
            let tm = parseFloat(document.getElementById(`time_${i}`)?.value) || 0;
            let bd =
                document.querySelector(`.grid-input[data-row="${i}"][data-col="bd"]`)?.value.trim().toUpperCase() || '';
            let dayName = getDayName(i, monthStr, year);

            let formattedDateForSum = new Date(year, mIdx, i)
                .toLocaleDateString('en-GB', {
                    day: '2-digit',
                    month: 'short',
                    year: 'numeric',
                })
                .replace(/ /g, ' ');

            let targetSiteName = (targetSiteLog.site_name || '').trim().toUpperCase();
            let sumOtRule = specialRulesCache.find(
                (r) =>
                    r.is_active &&
                    r.rule_type === 'FULL_OT' &&
                    (r.sites.includes('ALL') || r.sites.includes(targetSiteName)) &&
                    r.dates.includes(formattedDateForSum),
            );

            let isFullOT = dayName === 'Fri' || i === 31 || !!sumOtRule;
            let nr = 0,
                ot = 0;

            if (bd === 'ID' || bd === 'NP') {
                if (isFullOT) ot = 10;
                else nr = 10;
            } else if (['BD', 'NW', 'NS', 'NR', 'H', 'AB', 'DC', 'SC', 'R', 'WS', 'RE', 'FRI', 'Fri'].includes(bd)) {
            } else if (tm > 0) {
                if (isFullOT) {
                    ot = tm;
                } else {
                    if (tm > 10) {
                        nr = 10;
                        ot = tm - 10;
                    } else {
                        nr = tm;
                    }
                }
            }
            // Z Afif: OT illa
            if (String(targetSiteName).toUpperCase().includes('Z AFIF L&T WE1')) {
                nr += ot;
                ot = 0;
            }
            siteNormal += nr;
            siteOT += ot;
        }
    }

    document.getElementById('dispSiteNR').innerText = siteNormal;
    document.getElementById('dispSiteOT').innerText = siteOT;
    document.getElementById('dispSiteTot').innerText = siteNormal + siteOT;
    siteHoursBlock.style.display = 'block';
}

function updateSiteLogDetailsCard(targetSiteLog) {
    const vMaster = window.currentVehicleMasterObj;
    const oldVehRow = document.getElementById('oldVehRow');
    const newVehRow = document.getElementById('newVehRow');

    if (!targetSiteLog) {
        document.getElementById('dispFieldCo').innerText = vMaster ? vMaster.field_co || 'N/A' : 'N/A';
        document.getElementById('dispSiteCo').innerText = vMaster ? vMaster.site_co || 'N/A' : 'N/A';
        document.getElementById('dispSiteStart').innerText = 'N/A';
        document.getElementById('dispSiteEnd').innerText = 'N/A';
        document.getElementById('dispAsset').innerText = vMaster ? vMaster.asset_code || 'N/A' : 'N/A';
        document.getElementById('dispWorkOrder').innerText = vMaster ? vMaster.wrk_order_no || 'N/A' : 'N/A';
        if (oldVehRow) oldVehRow.style.display = 'none';
        if (newVehRow) newVehRow.style.display = 'none';
        const siteHoursBlock = document.getElementById('siteHoursBlock');
        if (siteHoursBlock) siteHoursBlock.style.display = 'none';
        return;
    }

    const sStart = targetSiteLog.work_start_date ? targetSiteLog.work_start_date.split('T')[0] : null;
    const sEnd = targetSiteLog.work_end_date ? targetSiteLog.work_end_date.split('T')[0] : null;

    document.getElementById('dispFieldCo').innerText = targetSiteLog.field_co || (vMaster ? vMaster.field_co : 'N/A');
    document.getElementById('dispSiteCo').innerText = targetSiteLog.site_co || (vMaster ? vMaster.site_co : 'N/A');
    const startRow = document.getElementById('dispSiteStart')?.closest('.detail-row');
    const endRow = document.getElementById('dispSiteEnd')?.closest('.detail-row');
    const isNASite = targetSiteLog.site_name === 'N/A' || targetSiteLog.site_name === 'No Active Site (N/A)';

    if (isNASite) {
        if (startRow) startRow.style.display = 'none';
        if (endRow) endRow.style.display = 'none';
    } else {
        if (startRow) startRow.style.display = 'flex';
        if (endRow) endRow.style.display = 'flex';
        document.getElementById('dispSiteStart').innerText = formatDateUI(sStart || 'N/A');
        document.getElementById('dispSiteEnd').innerText = sEnd
            ? formatDateUI(sEnd) + (targetSiteLog.new_vehicle_no ? ' (Replaced)' : ' (Released)')
            : 'Running';
    }
    const dispAssetEl = document.getElementById('dispAsset');
    dispAssetEl.style.whiteSpace = 'pre-line';
    dispAssetEl.style.lineHeight = '1.4';

    const monthSites = Array.isArray(window.currentActiveSitesList) ? window.currentActiveSitesList : [];

    if (monthSites.length > 1) {
        // Old site first (top line), New site second (bottom line)
        const orderedSites = [...monthSites].sort((a, b) => {
            const da = a.work_start_date ? String(a.work_start_date).split('T')[0] : '1970-01-01';
            const db = b.work_start_date ? String(b.work_start_date).split('T')[0] : '1970-01-01';
            if (da !== db) return da.localeCompare(db);
            return (a.id || 0) - (b.id || 0);
        });

        const assetLines = orderedSites.map((s) => {
            const code = s.asset_code ? String(s.asset_code).trim() : '';
            return code && code !== 'null' ? code : '-';
        });
        dispAssetEl.innerText = assetLines.join('\n');
    } else {
        dispAssetEl.innerText = targetSiteLog.asset_code || (vMaster ? vMaster.asset_code : 'N/A');
    }

    document.getElementById('dispWorkOrder').innerText =
        targetSiteLog.work_order_no || (vMaster ? vMaster.wrk_order_no : 'N/A');

    if (
        targetSiteLog.old_vehicle_no &&
        targetSiteLog.old_vehicle_no.trim() !== '' &&
        targetSiteLog.old_vehicle_no !== 'null'
    ) {
        document.getElementById('dispOldVeh').innerText = targetSiteLog.old_vehicle_no.toUpperCase();
        if (oldVehRow) oldVehRow.style.display = 'flex';
    } else {
        if (oldVehRow) oldVehRow.style.display = 'none';
    }

    if (
        targetSiteLog.new_vehicle_no &&
        targetSiteLog.new_vehicle_no.trim() !== '' &&
        targetSiteLog.new_vehicle_no !== 'null'
    ) {
        document.getElementById('dispNewVeh').innerText = targetSiteLog.new_vehicle_no.toUpperCase();
        if (newVehRow) newVehRow.style.display = 'flex';
    } else {
        if (newVehRow) newVehRow.style.display = 'none';
    }

    calculateHoursForSite(targetSiteLog);
}

function loadInvoiceForSelectedSite() {
    const selectedSite = document.getElementById('invSiteSelect').value;
    if (!selectedSite) {
        clearInvoiceForm();
        updateSiteLogDetailsCard(null);
        return;
    }

    if (window.currentActiveSitesList && window.currentActiveSitesList.length > 0) {
        let matchedSiteLog = window.currentActiveSitesList.find((s) => s.site_name === selectedSite);
        if (!matchedSiteLog && (selectedSite === 'N/A' || selectedSite === 'No Active Site (N/A)')) {
            matchedSiteLog = {
                site_name: 'N/A',
                field_co: 'N/A',
                site_co: 'N/A',
                asset_code: 'N/A',
                work_order_no: 'N/A',
                work_start_date: null,
                work_end_date: null,
            };
        }
        updateSiteLogDetailsCard(matchedSiteLog || window.currentActiveSitesList[0]);
    }

    const inv = currentInvoices.find(
        (i) => i.site_name === selectedSite || (selectedSite === 'N/A' && (!i.site_name || i.site_name === 'N/A')),
    );
    if (inv) {
        isEditingInvoice = true;
        document.getElementById('invNo').value = inv.invoice_no || '';
        document.getElementById('invBillNo').value = inv.bill_no || '';
        document.getElementById('invNr').value = inv.bill_nr || '';
        document.getElementById('invOt').value = inv.bill_ot || '';
        document.getElementById('invAmt').value = inv.invoice_amount || '';
    } else {
        isEditingInvoice = false;
        clearInvoiceForm();
    }
}

function clearInvoiceForm() {
    document.getElementById('invNo').value = '';
    document.getElementById('invBillNo').value = '';
    document.getElementById('invNr').value = '';
    document.getElementById('invOt').value = '';
    document.getElementById('invAmt').value = '';
    isEditingInvoice = false;
}

function renderGrid(
    month,
    year,
    plate,
    existingData,
    siteStart,
    siteEnd,
    logs = { drivers: [], sites: [] },
    plateLogs = [],
) {
    const tbody = document.getElementById('gridBody');
    tbody.innerHTML = '';
    const siteLogs = logs.sites || [];
    const driverLogs = logs.drivers || [];
    const days = getDaysInMonth(month, year);
    const mIdx = months.indexOf(month);

    const cleanVal = (val) => (val === null || val === 'null' || val === undefined ? '' : val);

    let activeMonthChanges = [];
    if (plateLogs && plateLogs.length > 0) {
        activeMonthChanges = plateLogs.filter((pl) => {
            if (!pl.change_date) return false;
            let cDate = new Date(pl.change_date);
            return cDate.getFullYear() === parseInt(year) && cDate.getMonth() === mIdx;
        });
    }

    let cleanMasterPlate = plate;
    if (cleanMasterPlate.includes('➔')) cleanMasterPlate = cleanMasterPlate.split('➔').pop().trim();
    else if (cleanMasterPlate.includes('->')) cleanMasterPlate = cleanMasterPlate.split('->').pop().trim();

    for (let i = 1; i <= days; i++) {
        const rowData = existingData.find((r) => parseInt(r.record_date) === i) || {};
        let dbDist = cleanVal(rowData.calc_distance);
        if (dbDist !== '') dbDist = parseFloat(dbDist).toFixed(1);

        let dayPlate = cleanMasterPlate;
        let curDateObj = new Date(parseInt(year), mIdx, i);
        curDateObj.setHours(0, 0, 0, 0);

        if (plateLogs && plateLogs.length > 0) {
            for (let pl of plateLogs) {
                if (!pl.change_date) continue;
                let cParts = String(pl.change_date).split('T')[0].split('-').map(Number);
                let cDate = new Date(cParts[0], cParts[1] - 1, cParts[2]);
                cDate.setHours(0, 0, 0, 0);

                let oPlate = String(pl.old_plate_no || '')
                    .trim()
                    .toUpperCase();
                let nPlate = String(pl.new_plate_no || '')
                    .trim()
                    .toUpperCase();

                if (curDateObj < cDate) {
                    dayPlate = oPlate;
                } else {
                    dayPlate = nPlate;
                }
            }
        }

        let dayName = getDayName(i, month, year);
        let rowClass = dayName === 'Fri' ? 'row-friday' : '';
        let currentDateObj = new Date(year, mIdx, i);
        currentDateObj.setHours(0, 0, 0, 0);
        let currentSiteStr = document.getElementById('dispSite').innerText.split('&')[0].trim().toUpperCase();
        let formattedDate = currentDateObj
            .toLocaleDateString('en-GB', {
                day: '2-digit',
                month: 'short',
                year: 'numeric',
            })
            .replace(/ /g, ' ');

        const monthShortNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
        const padDay = String(i).padStart(2, '0');
        const formattedDateStd = `${padDay} ${monthShortNames[mIdx]} ${year}`;
        const altDateStd = `${i} ${monthShortNames[mIdx]} ${year}`;

        let specialRule = specialRulesCache.find((r) => {
            if (!r.is_active) return false;
            let sitesArr = Array.isArray(r.sites) ? r.sites : [];
            if (typeof r.sites === 'string') {
                try {
                    sitesArr = JSON.parse(r.sites);
                } catch (e) {
                    sitesArr = [r.sites];
                }
            }
            let datesArr = Array.isArray(r.dates) ? r.dates : [];
            if (typeof r.dates === 'string') {
                try {
                    datesArr = JSON.parse(r.dates);
                } catch (e) {
                    datesArr = [r.dates];
                }
            }
            const siteMatch =
                sitesArr.includes('ALL') ||
                sitesArr.some((s) => s && currentSiteStr.includes(String(s).trim().toUpperCase()));
            const dateMatch = datesArr.some((d) => {
                let dStr = String(d).trim();
                return dStr === formattedDateStd || dStr === altDateStd || dStr === formattedDate;
            });
            return siteMatch && dateMatch;
        });

        let displayBd = cleanVal(rowData.bd).toUpperCase();
        if (displayBd === 'B') displayBd = 'BD';
        else if (displayBd === 'N') displayBd = 'NW';
        else if (displayBd === 'S') displayBd = 'NS';

        let ws = cleanVal(rowData.wrk_start);
        let we = cleanVal(rowData.wrk_end);
        let hmr = cleanVal(rowData.hmr_start);
        let rowRemark = cleanVal(rowData.remark);

        if (ws !== '' && we !== '') {
            if (isNaN(parseFloat(displayBd))) {
                displayBd = '';
            }
        }

        let statusCode = getGapStatus(currentDateObj, siteLogs, driverLogs);
        let hasData = (displayBd !== '' && displayBd !== null) || (ws !== '' && we !== '') || hmr !== '';

        if (!hasData) {
            if (specialRule && specialRule.rule_type !== 'FULL_OT') {
                displayBd = specialRule.rule_type;
                if (!rowRemark) rowRemark = specialRule.reason || '';
            } else if (statusCode !== 'ACTIVE') {
                displayBd = statusCode;
            }
        }

        let disabledAttr = isReadOnlyMode ? 'disabled style="background-color: #f1f5f9; cursor: not-allowed;"' : '';

        let modHtml = renderModifiedCellHtml(i, rowData.modified_by, rowData.edit_history);

        // Pazhaya entry ulla row maattilla
        const has = (c) => cleanVal(rowData[c]) !== '';
        const hasShiftHmr = ['day_hmr_start', 'day_hmr_end', 'night_hmr_start', 'night_hmr_end'].some(has);
        const hasDn = hasShiftHmr || ['day_start', 'day_end', 'night_start', 'night_end'].some(has);
        const isBlankRow =
            !cleanVal(rowData.wrk_start) && !cleanVal(rowData.wrk_end) && (!displayBd || cleanVal(rowData.bd) !== '');
        const isDnRow = isDnSiteOnDate(currentDateObj, siteLogs) && (hasDn || isBlankRow);

        const timeCell = (part) => {
            const single = part.startsWith('hmr') ? part : 'wrk_' + part;
            if (!isDnRow) {
                const col = single;
                return `<input type="text" class="grid-input" data-col="${col}" data-row="${i}" value="${cleanVal(rowData[col])}" ${disabledAttr}>`;
            }
            const box = (shift, icon) =>
                `<input type="text" class="grid-input dn-input" data-col="${shift}_${part}" data-row="${i}" value="${cleanVal(rowData[shift + '_' + part])}" placeholder="${icon}" title="${shift} ${part}" ${disabledAttr}>`;
            return (
                box('day', '☀') +
                box('night', '🌙') +
                `<input type="hidden" class="grid-input" data-col="${single}" data-row="${i}" value="${cleanVal(rowData[single])}" ${hasShiftHmr ? 'data-auto="1"' : ''}>`
            );
        };

        let tr = document.createElement('tr');
        tr.className = rowClass;
        tr.innerHTML = `
      <td><input type="text" class="grid-readonly" value="${dayPlate}" tabindex="-1" readonly style="font-weight:600; color:#0f172a; text-align:center;"></td>
      <td><input type="text" class="grid-readonly" value="${i}" tabindex="-1" readonly></td>
      <td><input type="text" class="grid-readonly" value="${dayName}" tabindex="-1" readonly style="color:#64748b;"></td>
      <td>${timeCell('start')}</td>
      <td>${timeCell('end')}</td>
      <td>${timeCell('hmr_start')}</td>
      <td>${timeCell('hmr_end')}</td>
      <td><input type="text" class="grid-input" data-col="fuel" data-row="${i}" value="${cleanVal(rowData.fuel)}" ${disabledAttr}></td>
      <td><input type="text" class="grid-input" data-col="bd" data-row="${i}" value="${displayBd}" ${disabledAttr}></td>
      <td><input type="checkbox" class="grid-input" data-col="nl_checked" data-row="${i}" ${rowData.nl_checked ? 'checked' : ''} ${isReadOnlyMode ? 'disabled' : ''}></td>
      <td><input type="text" class="grid-readonly" id="dist_${i}" value="${dbDist}" tabindex="-1" readonly></td>
      <td><input type="text" class="grid-readonly" id="time_${i}" value="${cleanVal(rowData.calc_time)}" tabindex="-1" readonly></td>
      <td><textarea class="grid-input" data-col="remark" data-row="${i}" ${disabledAttr}>${rowRemark}</textarea></td>
      <td id="mod_cell_${i}">${modHtml}</td>
    `;
        tbody.appendChild(tr);
    }
    attachGridEvents();
    updateSummaryBox();

    if (typeof loadInvoiceForSelectedSite === 'function') {
        loadInvoiceForSelectedSite();
    }
}

function updateSummaryBox() {
    let tNormal = 0,
        tOT = 0,
        tTime = 0,
        tDist = 0,
        tFuel = 0,
        logCount = 0;
    const monthStr = document.getElementById('selMonth').value;
    const year = document.getElementById('selYear').value;
    const days = getDaysInMonth(monthStr, year);

    for (let i = 1; i <= days; i++) {
        let tm = parseFloat(document.getElementById(`time_${i}`)?.value) || 0;
        let dt = parseFloat(document.getElementById(`dist_${i}`)?.value) || 0;
        let fl = parseFloat(document.querySelector(`.grid-input[data-row="${i}"][data-col="fuel"]`)?.value) || 0;
        let bd =
            document.querySelector(`.grid-input[data-row="${i}"][data-col="bd"]`)?.value.trim().toUpperCase() || '';
        let ws = document.querySelector(`.grid-input[data-row="${i}"][data-col="wrk_start"]`)?.value.trim() || '';
        let we = document.querySelector(`.grid-input[data-row="${i}"][data-col="wrk_end"]`)?.value.trim() || '';

        let hasLog = (bd !== '' && !isNaN(parseFloat(bd))) || (ws !== '' && we !== '');
        if (hasLog) logCount++;

        let dayName = getDayName(i, monthStr, year);
        let siteForSum = document.getElementById('dispSite').innerText.split('&')[0].trim().toUpperCase();
        let formattedDateForSum = new Date(year, months.indexOf(monthStr), i)
            .toLocaleDateString('en-GB', {
                day: '2-digit',
                month: 'short',
                year: 'numeric',
            })
            .replace(/ /g, ' ');

        let sumOtRule = specialRulesCache.find(
            (r) =>
                r.is_active &&
                r.rule_type === 'FULL_OT' &&
                (r.sites.includes('ALL') || r.sites.includes(siteForSum)) &&
                r.dates.includes(formattedDateForSum),
        );
        let isFullOT = dayName === 'Fri' || i === 31 || !!sumOtRule;
        let normalHr = 0,
            otHr = 0;

        if (bd === 'ID' || bd === 'NP') {
            if (isFullOT) otHr = 10;
            else normalHr = 10;
        } else if (['BD', 'NW', 'NS', 'NR', 'H', 'AB', 'DC', 'SC', 'R', 'WS', 'RE', 'FRI', 'Fri'].includes(bd)) {
        } else if (tm > 0) {
            if (isFullOT) {
                otHr = tm;
            } else {
                if (tm > 10) {
                    normalHr = 10;
                    otHr = tm - 10;
                } else {
                    normalHr = tm;
                }
            }
        }
        // Z Afif: OT illa
        if (isDnSiteOnDate(new Date(year, months.indexOf(monthStr), i), window.currentActiveSitesList)) {
            normalHr += otHr;
            otHr = 0;
        }
        tNormal += normalHr;
        tOT += otHr;
        tDist += dt;
        tFuel += fl;
    }
    tTime = tNormal + tOT;
    document.getElementById('logSheetCount').innerText = logCount > 0 ? `( ${logCount} )` : '';
    document.getElementById('sumNormal').innerText = tNormal > 0 ? tNormal : '0';
    document.getElementById('sumOT').innerText = tOT > 0 ? tOT : '0';
    document.getElementById('sumTime').innerText = tTime > 0 ? tTime : '0';
    document.getElementById('sumDist').innerText = tDist.toFixed(1);
    document.getElementById('sumFuel').innerText = tFuel.toFixed(1);

    let mileage = '0.00';
    if (tFuel > 0) mileage = (tDist / tFuel).toFixed(2);
    document.getElementById('sumMileage').innerText = mileage;

    const curSite = document.getElementById('invSiteSelect')?.value;
    if (curSite && window.currentActiveSitesList && window.currentActiveSitesList.length > 0) {
        const matchedLog =
            window.currentActiveSitesList.find((s) => s.site_name === curSite) || window.currentActiveSitesList[0];
        if (typeof calculateHoursForSite === 'function') {
            calculateHoursForSite(matchedLog);
        }
    }
}

function attachGridEvents() {
    const inputs = document.querySelectorAll('.grid-input');
    inputs.forEach((input) => {
        if (input.tagName !== 'TEXTAREA') {
            input.addEventListener('keydown', function (e) {
                const row = parseInt(this.getAttribute('data-row'));
                const col = this.getAttribute('data-col');
                let nextEl = null;
                if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                    e.preventDefault();
                    const down = e.key === 'ArrowDown';
                    const cell = (r, c) => document.querySelector(`.grid-input[data-row="${r}"][data-col="${c}"]`);
                    const found = col.match(/^(day_|night_|wrk_)?((?:hmr_)?(?:start|end))$/);
                    const nextRow = row + (down ? 1 : -1);
                    if (!found) nextEl = cell(nextRow, col);
                    else {
                        const [, shift, part] = found;
                        const single = part.startsWith('hmr') ? part : 'wrk_' + part;
                        if (shift === 'day_' && down) nextEl = cell(row, 'night_' + part);
                        else if (shift === 'night_' && !down) nextEl = cell(row, 'day_' + part);
                        else nextEl = cell(nextRow, (down ? 'day_' : 'night_') + part) || cell(nextRow, single);
                    }
                } else if (e.key === 'ArrowRight' && this.selectionStart === this.value.length) {
                    e.preventDefault();
                    let td = this.closest('td').nextElementSibling;
                    while (td && !td.querySelector('.grid-input')) td = td.nextElementSibling;
                    if (td) nextEl = td.querySelector('.grid-input');
                } else if (e.key === 'ArrowLeft' && this.selectionStart === 0) {
                    e.preventDefault();
                    let td = this.closest('td').previousElementSibling;
                    while (td && !td.querySelector('.grid-input')) td = td.previousElementSibling;
                    if (td) nextEl = td.querySelector('.grid-input');
                }
                // Day Start > End > HMR Start > HMR End > Night Start > End > HMR Start > HMR End > Fuel
                const order = [
                    'day_start',
                    'day_end',
                    'day_hmr_start',
                    'day_hmr_end',
                    'night_start',
                    'night_end',
                    'night_hmr_start',
                    'night_hmr_end',
                    'fuel',
                ];
                const pick = (c) => this.closest('tr').querySelector(`[data-col="${c}"]`);
                const at = order.indexOf(col);
                const arrow = (e.key === 'ArrowRight' || e.key === 'ArrowLeft') && e.defaultPrevented;
                if (at !== -1 && pick('day_start') && (arrow || e.key === 'Tab')) {
                    const back = e.key === 'ArrowLeft' || (e.key === 'Tab' && e.shiftKey);
                    const target = order[at + (back ? -1 : 1)];
                    if (target) {
                        e.preventDefault();
                        nextEl = pick(target);
                    } else if (back) nextEl = null;
                }
                if (nextEl) nextEl.focus();
            });
        }

        input.addEventListener('focus', function () {
            this.dataset.oldVal = this.type === 'checkbox' ? this.checked : this.value;
        });

        input.addEventListener('blur', function () {
            const row = this.getAttribute('data-row');
            const col = this.getAttribute('data-col');
            let currentVal = this.type === 'checkbox' ? this.checked : this.value;

            // Check if this row actually exists in DB (neither modified_by nor audit history exists)
            const modUser = document.getElementById(`mod_${row}`)?.value || '';
            const hasHistory =
                window.rowAuditTrails &&
                window.rowAuditTrails[row] &&
                Array.isArray(window.rowAuditTrails[row].hist) &&
                window.rowAuditTrails[row].hist.length > 0;
            const isUnsavedAutoValue = !modUser && !hasHistory && currentVal !== '';

            if (String(this.dataset.oldVal) !== String(currentVal) || isUnsavedAutoValue) {
                const inputEl = this;
                const prevVal = inputEl.dataset.oldVal ?? '';
                calculateRow(row);
                const finalVal = inputEl.type === 'checkbox' ? inputEl.checked : inputEl.value;
                const calcHours = parseFloat(document.getElementById(`time_${row}`)?.value) || 0;

                if (['wrk_start', 'wrk_end', 'bd'].includes(col) && calcHours > 30) {
                    Swal.fire({
                        icon: 'warning',
                        title: 'Unusual Hours Detected',
                        html: `Date <b>${row}</b> shows <b>${calcHours} hrs</b> in the Time column.<br>Is this actual working time?`,
                        showCancelButton: true,
                        confirmButtonText: 'Yes, Save it',
                        cancelButtonText: 'No, Fix it',
                        confirmButtonColor: '#2563eb',
                        cancelButtonColor: '#dc2626',
                        allowOutsideClick: false,
                    }).then((result) => {
                        if (result.isConfirmed) {
                            saveCellData(row, col, finalVal);
                            updateSummaryBox();
                            inputEl.dataset.oldVal = finalVal;
                        } else {
                            inputEl.value = prevVal;
                            calculateRow(row);
                            updateSummaryBox();
                            inputEl.focus();
                        }
                    });
                } else {
                    saveCellData(row, col, finalVal);
                    updateSummaryBox();
                    inputEl.dataset.oldVal = finalVal;
                }
            }
        });

        if (input.type === 'checkbox') {
            input.addEventListener('change', function () {
                const row = this.getAttribute('data-row');
                const col = this.getAttribute('data-col');
                let currentVal = this.checked;

                if (String(this.dataset.oldVal) !== String(currentVal)) {
                    calculateRow(row);
                    const finalVal = this.checked;
                    saveCellData(row, col, finalVal);
                    updateSummaryBox();
                    this.dataset.oldVal = finalVal;
                }
            });
        }
    });
}

function parseRailwayTime(val) {
    if (!val) return 0;
    let [hStr, mStr] = String(val).split(/[.:]/);
    let h = parseInt(hStr) || 0;
    let m = 0;
    if (mStr) {
        mStr = mStr.length === 1 ? mStr + '0' : mStr.substring(0, 2);
        m = parseInt(mStr);
    }
    return h + m / 60;
}

function customRound(val) {
    let h = Math.floor(val);
    let m = Math.round((val - h) * 60);
    return m >= 45 ? h + 1 : h;
}

// Day + Night shift ulla sites
const DN_SITES = ['Z AFIF L&T WE1'];
const DN_CODES = ['BD', 'NW', 'NS', 'NR', 'H', 'ID', 'NP'];

function isDnSiteOnDate(d, siteLogs) {
    const match = (name) =>
        DN_SITES.includes(
            String(name || '')
                .trim()
                .toUpperCase(),
        );
    if (!siteLogs || siteLogs.length === 0) return match(document.getElementById('dispSite').innerText);
    return siteLogs.some(
        (s) =>
            match(s.site_name) &&
            d >= parseLogDate(s.work_start_date, new Date(2000, 0, 1)) &&
            d <= parseLogDate(s.work_end_date, new Date(2099, 0, 1)),
    );
}

function dnShiftHours(rowIdx, shift) {
    const get = (col) => document.querySelector(`.grid-input[data-row="${rowIdx}"][data-col="${col}"]`);
    const sEl = get(shift + '_start');
    const eEl = get(shift + '_end');
    const short = { B: 'BD', N: 'NW', S: 'NS' };
    let s = sEl.value.trim().toUpperCase();
    s = short[s] || s;
    const e = eEl.value.trim();

    if (DN_CODES.includes(s)) {
        sEl.value = s;
        return { done: true, code: s, hours: s === 'ID' || s === 'NP' ? 10 : 0 };
    }
    if (isNaN(parseFloat(s)) || isNaN(parseFloat(e))) return { done: false, code: '', hours: 0 };

    const sHour = parseRailwayTime(s);
    const eHour = parseRailwayTime(e);
    let diff = eHour - sHour;
    if (diff < 0) diff += 24;

    const monthIdx = months.indexOf(document.getElementById('selMonth').value);
    const date = new Date(document.getElementById('selYear').value, monthIdx, rowIdx);
    const dateStr = date.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
    const site = DN_SITES[0];
    const fullOt = specialRulesCache.some(
        (r) =>
            r.is_active &&
            r.rule_type === 'FULL_OT' &&
            (r.sites.includes('ALL') || r.sites.includes(site)) &&
            r.dates.includes(dateStr),
    );
    if (get('nl_checked').checked || fullOt) return { done: true, code: '', hours: customRound(diff) };

    // Night: 10 hr-il kooduthal aanengil 1 hr break
    if (shift === 'night') return { done: true, code: '', hours: customRound(diff > 10 ? diff - 1 : diff) };

    // Day: break rule undengil athu, allengil 1 hr
    const rule = breakRulesCache.find((r) => {
        if (!r.is_active) return false;
        let sites = [];
        try {
            sites = typeof r.sites === 'string' ? JSON.parse(r.sites) : r.sites;
        } catch (err) {}
        if (!(sites.includes('ALL') || sites.some((k) => site.includes(k)))) return false;
        const from = new Date(r.start_date);
        from.setHours(0, 0, 0, 0);
        const to = new Date(r.end_date);
        to.setHours(23, 59, 59, 999);
        return date >= from && date <= to;
    });
    let deduct = diff > 10 ? 1 : Math.max(0, Math.min(eHour, 13) - Math.max(sHour, 12));
    if (rule) {
        deduct = Math.max(
            0,
            Math.min(eHour, parseRailwayTime(rule.break_end)) - Math.max(sHour, parseRailwayTime(rule.break_start)),
        );
    }
    return { done: true, code: '', hours: customRound(diff - deduct) };
}

function calculateDnRow(rowIdx) {
    const get = (col) => document.querySelector(`.grid-input[data-row="${rowIdx}"][data-col="${col}"]`);
    const day = dnShiftHours(rowIdx, 'day');
    const night = dnShiftHours(rowIdx, 'night');
    const total = day.hours + night.hours;

    // BD-il user type cheythathinu munganana; allengil randu shift-um illengil code
    let bd = total === 0 && day.code && night.code ? day.code : '';
    let time = total > 0 ? total : bd ? 0 : '';
    const manual = get('bd').value.trim().toUpperCase();
    const hasShift = get('day_start').value.trim() !== '' || get('night_start').value.trim() !== '';
    if (manual && !isNaN(parseFloat(manual))) {
        bd = manual;
        time = parseFloat(manual);
    } else if (manual && !hasShift) {
        bd = { B: 'BD', N: 'NW', S: 'NS' }[manual] || manual;
        time = bd === 'ID' || bd === 'NP' ? 10 : 0;
    }

    const dayWorked = day.done && !day.code;
    const nightWorked = night.done && !night.code;
    const start = dayWorked ? get('day_start').value : nightWorked ? get('night_start').value : '';
    const end = nightWorked ? get('night_end').value : dayWorked ? get('day_end').value : '';

    // Shift HMR undengil: aadyathe start, avasaanathe end
    let hmrStart = get('hmr_start').value;
    let hmrEnd = get('hmr_end').value;
    const flag = get('hmr_start');
    const dayHs = get('day_hmr_start').value;
    const dayHe = get('day_hmr_end').value;
    const nightHs = get('night_hmr_start').value;
    const nightHe = get('night_hmr_end').value;
    if (dayHs || dayHe || nightHs || nightHe) flag.dataset.auto = '1';
    if (flag.dataset.auto) {
        hmrStart = dayHs || nightHs;
        hmrEnd = nightHe || dayHe;
    }
    const hs = parseFloat(hmrStart);
    const he = parseFloat(hmrEnd);
    document.getElementById(`dist_${rowIdx}`).value = !isNaN(hs) && !isNaN(he) ? (he - hs).toFixed(1) : '';
    document.getElementById(`time_${rowIdx}`).value = time;

    // BD, WRK, HMR - pazhaya reports-inu vendi auto save
    [
        ['hmr_start', hmrStart],
        ['hmr_end', hmrEnd],
        ['bd', bd],
        ['wrk_start', start],
        ['wrk_end', end],
    ].forEach(([col, val]) => {
        const el = get(col);
        if (el.value !== val) {
            el.value = val;
            saveCellData(rowIdx, col, val, true);
        }
    });
}

function calculateRow(rowIdx) {
    if (document.querySelector(`.grid-input[data-row="${rowIdx}"][data-col="day_start"]`)) {
        calculateDnRow(rowIdx);
        return;
    }
    const hs = parseFloat(document.querySelector(`.grid-input[data-row="${rowIdx}"][data-col="hmr_start"]`).value);
    const he = parseFloat(document.querySelector(`.grid-input[data-row="${rowIdx}"][data-col="hmr_end"]`).value);
    let dist = '';
    if (!isNaN(hs) && !isNaN(he)) dist = (he - hs).toFixed(1);
    document.getElementById(`dist_${rowIdx}`).value = dist;

    const ws = document.querySelector(`.grid-input[data-row="${rowIdx}"][data-col="wrk_start"]`).value;
    const we = document.querySelector(`.grid-input[data-row="${rowIdx}"][data-col="wrk_end"]`).value;
    let bdInput = document.querySelector(`.grid-input[data-row="${rowIdx}"][data-col="bd"]`);
    let bd = bdInput.value.trim().toUpperCase();

    if (bd === 'B') bd = 'BD';
    else if (bd === 'N') bd = 'NW';
    else if (bd === 'S') bd = 'NS';
    else if (bd === 'NR') bd = 'NR';
    else if (bd === 'F') bd = 'Fri';

    bdInput.value = bd;
    let bdCheck = bd.toUpperCase();

    if (ws !== '' && we !== '') {
        if (isNaN(parseFloat(bdCheck)) && bdCheck !== '') {
            bd = '';
            bdInput.value = '';
            saveCellData(rowIdx, 'bd', '');
        }
    }

    const nl = document.querySelector(`.grid-input[data-row="${rowIdx}"][data-col="nl_checked"]`).checked;
    const site = document.getElementById('dispSite').innerText.split('&')[0].trim().toUpperCase();

    let finalTime = '';
    if (bd) {
        let bdNum = parseFloat(bd);
        if (!isNaN(bdNum)) finalTime = bdNum;
        else if (['ID', 'NP'].includes(bdCheck)) finalTime = 10;
        else if (['BD', 'NW', 'NS', 'NR', 'H', 'AB', 'DC', 'SC', 'R', 'WS', 'RE', 'FRI'].includes(bdCheck))
            finalTime = 0;
    } else if (ws && we) {
        let sHour = parseRailwayTime(ws);
        let eHour = parseRailwayTime(we);
        let diff = eHour - sHour;
        if (diff < 0) diff += 24;

        let endIsMorning = eHour >= 6 && eHour <= 12.5;
        let isOvernightShift = eHour < sHour;
        let isNightShift = sHour >= 15 || isOvernightShift || (endIsMorning && diff > 10);

        let monthStr = document.getElementById('selMonth').value;
        let year = document.getElementById('selYear').value;
        let currentDate = new Date(year, months.indexOf(monthStr), rowIdx);

        let formattedDateForOT = currentDate
            .toLocaleDateString('en-GB', {
                day: '2-digit',
                month: 'short',
                year: 'numeric',
            })
            .replace(/ /g, ' ');

        let otRule = specialRulesCache.find(
            (r) =>
                r.is_active &&
                r.rule_type === 'FULL_OT' &&
                (r.sites.includes('ALL') || r.sites.includes(site)) &&
                r.dates.includes(formattedDateForOT),
        );

        let breakOverlap = 0;
        let activeBreakRule = breakRulesCache.find((r) => {
            if (!r.is_active) return false;
            let sitesArray = [];
            try {
                sitesArray = typeof r.sites === 'string' ? JSON.parse(r.sites) : r.sites;
            } catch (e) {
                sitesArray = [];
            }

            let siteMatch = sitesArray.includes('ALL') || sitesArray.some((keyword) => site.includes(keyword));

            if (!siteMatch) return false;
            let ruleStart = new Date(r.start_date);
            ruleStart.setHours(0, 0, 0, 0);
            let ruleEnd = new Date(r.end_date);
            ruleEnd.setHours(23, 59, 59, 999);
            return currentDate >= ruleStart && currentDate <= ruleEnd;
        });

        if (activeBreakRule && !isNightShift) {
            let bStart = parseRailwayTime(activeBreakRule.break_start);
            let bEnd = parseRailwayTime(activeBreakRule.break_end);
            let overlapStart = Math.max(sHour, bStart);
            let overlapEnd = Math.min(eHour, bEnd);
            if (overlapStart < overlapEnd) breakOverlap = overlapEnd - overlapStart;
        }

        if (nl || !!otRule) {
            finalTime = customRound(diff);
        } else if (activeBreakRule && !isNightShift) {
            finalTime = customRound(diff - breakOverlap);
        } else if (isNightShift) {
            finalTime = customRound(diff);
        } else if (diff <= 10) {
            let lunchOverlap = Math.max(0, Math.min(eHour, 13) - Math.max(sHour, 12));
            finalTime = customRound(diff - lunchOverlap);
        } else {
            let rule =
                rulesCache.find((r) => site.includes(r.site_keyword)) ||
                rulesCache.find((r) => r.site_keyword === 'DEFAULT');
            let deduction = rule ? rule.default_deduct : 1;
            if (rule && diff <= 11) deduction = rule.deduct_under_11;
            else if (rule && diff >= 12) deduction = rule.deduct_over_12;
            finalTime = customRound(diff - deduction);
        }
    }
    document.getElementById(`time_${rowIdx}`).value = finalTime;
}

let saveTimeout;
let pendingSaves = 0;
let isFlushingRetryQueue = false;
const SAVE_RETRY_KEY = 'ts_retry_queue_v1';

function getRetryQueue() {
    try {
        const raw = localStorage.getItem(SAVE_RETRY_KEY);
        const arr = raw ? JSON.parse(raw) : [];
        return Array.isArray(arr) ? arr : [];
    } catch {
        return [];
    }
}

function setRetryQueue(queue) {
    try {
        if (queue.length === 0) localStorage.removeItem(SAVE_RETRY_KEY);
        else localStorage.setItem(SAVE_RETRY_KEY, JSON.stringify(queue));
    } catch (e) {
        console.error('Retry queue storage error:', e);
    }
}

function getRetryKey(payload) {
    return `${payload.year}|${payload.month}|${payload.plate_no}|${payload.record_date}|${payload.col_name}`;
}

function enqueueFailedSave(payload) {
    const queue = getRetryQueue();
    const key = getRetryKey(payload);
    const idx = queue.findIndex((item) => getRetryKey(item) === key);
    if (idx > -1) queue[idx] = payload;
    else queue.push(payload);
    setRetryQueue(queue);
    return queue.length;
}

function removeFromRetryQueue(payload) {
    const key = getRetryKey(payload);
    const next = getRetryQueue().filter((item) => getRetryKey(item) !== key);
    setRetryQueue(next);
    return next.length;
}

function updateSaveBadgeSaved() {
    const statusLabel = document.getElementById('saveStatus');
    if (!statusLabel) return;
    const queuedCount = getRetryQueue().length;
    if (queuedCount > 0) {
        statusLabel.innerText = `✗ Retry (${queuedCount})`;
        statusLabel.className = 'save-indicator';
        statusLabel.style.backgroundColor = '#dc3545';
        statusLabel.style.color = '#ffffff';
        statusLabel.style.cursor = 'pointer';
        statusLabel.title = 'Click to retry unsaved entries';
        statusLabel.onclick = flushRetryQueue;
        return;
    }
    clearTimeout(saveTimeout);
    statusLabel.style.backgroundColor = '';
    statusLabel.style.color = '';
    statusLabel.style.cursor = '';
    statusLabel.title = '';
    statusLabel.onclick = null;
    statusLabel.innerText = '✓ Saved';
    statusLabel.className = 'save-indicator status-saved';
    saveTimeout = setTimeout(() => {
        statusLabel.className = 'save-indicator';
    }, 2000);
}

function canLeaveCurrentGrid() {
    const queuedCount = getRetryQueue().length;
    if (pendingSaves > 0 || queuedCount > 0) {
        return confirm(
            `${pendingSaves > 0 ? 'Some entries are still saving. ' : ''}${
                queuedCount > 0 ? `${queuedCount} unsaved entry(s) are waiting to retry. ` : ''
            }Switch anyway?`,
        );
    }
    return true;
}

async function flushRetryQueue() {
    if (isFlushingRetryQueue || !navigator.onLine) return;
    const queue = getRetryQueue();
    if (queue.length === 0) return;

    isFlushingRetryQueue = true;
    try {
        for (const item of [...queue]) {
            await saveCellData(item.record_date, item.col_name, item.col_value, !!item.auto, item);
        }
    } finally {
        isFlushingRetryQueue = false;
    }
}

window.addEventListener('online', () => {
    flushRetryQueue();
});
setInterval(flushRetryQueue, 15000);
if (getRetryQueue().length > 0) {
    setTimeout(() => {
        updateSaveBadgeSaved();
        flushRetryQueue();
    }, 500);
}

window.addEventListener('beforeunload', function (e) {
    if (pendingSaves > 0 || getRetryQueue().length > 0) {
        e.preventDefault();
        e.returnValue = 'Unsaved data is still pending. Are you sure you want to leave?';
        return e.returnValue;
    }
});

window.addEventListener('pagehide', function () {
    releaseLock();
});

function rejectCellValue(payload, message) {
    removeFromRetryQueue(payload);

    const sameGrid =
        document.getElementById('selMonth').value === payload.month &&
        String(document.getElementById('selYear').value) === String(payload.year) &&
        document.getElementById('selPlate').value.trim().toUpperCase() ===
            String(payload.plate_no).trim().toUpperCase();
    const inputEl = sameGrid
        ? document.querySelector(`.grid-input[data-row="${payload.record_date}"][data-col="${payload.col_name}"]`)
        : null;

    if (inputEl) {
        if (inputEl.type === 'checkbox') {
            inputEl.checked = inputEl.defaultChecked;
            inputEl.dataset.oldVal = String(inputEl.checked);
        } else {
            inputEl.value = inputEl.defaultValue;
            inputEl.dataset.oldVal = inputEl.value;
        }
        calculateRow(payload.record_date);
        updateSummaryBox();
    }

    updateSaveBadgeSaved();
    Swal.fire({
        toast: true,
        position: 'top-end',
        icon: 'error',
        title: `Not saved (${payload.plate_no}, date ${payload.record_date}): ${message || 'Invalid value'}`,
        showConfirmButton: false,
        timer: 5000,
    });
}

async function saveCellData(rowIdx, colName, colValue, auto = false, queuedPayload = null) {
    let payload = queuedPayload;
    if (!payload) {
        const mainPlateInput = document.getElementById('selPlate');
        let p = mainPlateInput.dataset.actualPlate || mainPlateInput.value.trim().toUpperCase();
        if (p.includes('➔')) p = p.split('➔').pop().trim();
        else if (p.includes('->')) p = p.split('->').pop().trim();

        const plate = p;
        if (!plate || !colName) return;

        payload = {
            month: document.getElementById('selMonth').value,
            year: document.getElementById('selYear').value,
            plate_no: plate,
            record_date: rowIdx,
            col_name: colName,
            col_value: colValue,
            auto: auto,
            calc_distance: document.getElementById(`dist_${rowIdx}`)?.value || null,
            calc_time: document.getElementById(`time_${rowIdx}`)?.value || null,
        };
    }

    pendingSaves++;
    const statusLabel = document.getElementById('saveStatus');
    if (statusLabel) {
        statusLabel.style.backgroundColor = '';
        statusLabel.style.color = '';
        statusLabel.innerText = 'Saving...';
        statusLabel.className = 'save-indicator status-saving';
    }

    const controller = new AbortController();
    const abortTimer = setTimeout(() => controller.abort(), 12000);

    try {
        const currentValidToken = getAuthToken();
        const response = await fetch('/timesheet/api/upsert-grid-cell', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: 'Bearer ' + currentValidToken,
            },
            body: JSON.stringify(payload),
            keepalive: true,
            signal: controller.signal,
        });

        const data = await response.json().catch(() => ({}));

        if (response.status === 400 || response.status === 423) {
            rejectCellValue(payload, data.message);
            return;
        }

        if (
            response.status === 401 ||
            response.status === 403 ||
            (data &&
                data.message &&
                (data.message.includes('inactive') ||
                    data.message.includes('token') ||
                    data.message.includes('session')))
        ) {
            enqueueFailedSave(payload);
            openTimesheetReLoginModal(() =>
                saveCellData(payload.record_date, payload.col_name, payload.col_value, payload.auto, payload),
            );
            return;
        }

        if (!response.ok || data.success === false) {
            throw new Error(data.message || 'Database rejected the save. Possible sync issue.');
        }

        removeFromRetryQueue(payload);

        const savedEl = document.querySelector(
            `.grid-input[data-row="${payload.record_date}"][data-col="${payload.col_name}"]`,
        );
        if (savedEl && savedEl.type === 'checkbox') savedEl.defaultChecked = !!payload.col_value;
        else if (savedEl) savedEl.defaultValue = payload.col_value ?? '';

        try {
            const modCell = document.getElementById(`mod_cell_${payload.record_date}`);
            if (!payload.auto && modCell && (data.modified_by || data.edit_history)) {
                modCell.innerHTML = renderModifiedCellHtml(payload.record_date, data.modified_by, data.edit_history);
            }
        } catch (e) {}

        updateSaveBadgeSaved();

        try {
            const user = JSON.parse(localStorage.getItem('timesheetUser'));
            const mIdx = months.indexOf(payload.month) + 1;
            const padMonth = String(mIdx).padStart(2, '0');
            const padDay = String(payload.record_date).padStart(2, '0');
            const formattedDate = `${payload.year}-${padMonth}-${padDay}`;
            const logKey = `${payload.plate_no}_${formattedDate}`;

            if (!loggedRowsTracker.has(logKey)) {
                loggedRowsTracker.add(logKey);
                await fetch('/api/entrylog/add', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        Authorization: `Bearer ${localStorage.getItem('timesheetToken')}`,
                    },
                    body: JSON.stringify({
                        username: user ? user.username : 'Unknown',
                        plate_number: payload.plate_no,
                        entry_date: formattedDate,
                        action: 'UPDATE',
                    }),
                    keepalive: true,
                });
            }
        } catch (logErr) {}
    } catch (e) {
        console.error('Save Error:', e);
        const queuedCount = enqueueFailedSave(payload);

        // Allow re-blurring the same cell to re-trigger save
        const inputEl = document.querySelector(
            `.grid-input[data-row="${payload.record_date}"][data-col="${payload.col_name}"]`,
        );
        if (inputEl) inputEl.dataset.oldVal = '__RETRY_PENDING__';

        if (statusLabel) {
            statusLabel.innerText = `✗ Retry (${queuedCount})`;
            statusLabel.className = 'save-indicator';
            statusLabel.style.backgroundColor = '#dc3545';
            statusLabel.style.color = '#ffffff';
            statusLabel.style.cursor = 'pointer';
            statusLabel.title = 'Click to retry unsaved entries';
            statusLabel.onclick = flushRetryQueue;
        }

        if (!queuedPayload) {
            const msg = e.name === 'AbortError' ? 'Request timed out (12s)' : e.message || 'Connection issue';
            Swal.fire({
                toast: true,
                position: 'top-end',
                icon: 'error',
                title: `Save queued for auto-retry (${queuedCount}): ${msg}`,
                showConfirmButton: false,
                timer: 4000,
            });
        }
    } finally {
        clearTimeout(abortTimer);
        pendingSaves = Math.max(0, pendingSaves - 1);
    }
}

// 🟢 NEW: Navbar-ലെ 🔒 Lock ഐക്കണിൽ ക്ലിക്ക് ചെയ്യുമ്പോൾ അൺലോക്ക് പോപ്പ്-അപ്പ് ഓപ്പൺ ആകുന്നു
function openPeriodUnlockModal() {
    if (systemLockData && systemLockData.month && systemLockData.year) {
        customAlert(
            `The period up to ${systemLockData.month} ${systemLockData.year} is locked. You cannot edit this data without unlocking.`,
            'Period Locked 🔒',
        );
    }
}

function customAlert(message, title = 'Notice') {
    return new Promise((resolve) => {
        document.getElementById('customAlertTitle').innerText = title;
        document.getElementById('customAlertTitle').style.color =
            title.includes('Success') || title.includes('Unlocked') || title.includes('Transferred')
                ? '#10b981'
                : '#ef4444';
        document.getElementById('customAlertMessage').innerText = message;

        const logoutBtn = document.getElementById('alertLogoutBtn');
        const unlockBtn = document.getElementById('alertUnlockBtn');
        const reqOtpBtn = document.getElementById('alertRequestOtpBtn');
        const okBtn = document.getElementById('alertOkBtn');
        const closeBtn = document.getElementById('alertCloseBtn');
        const otpInput = document.getElementById('gridUnlockInput');

        if (logoutBtn) {
            if (title === 'Database Error' || title === 'Connection Error') {
                logoutBtn.style.display = 'inline-block';
            } else {
                logoutBtn.style.display = 'none';
            }
        }

        if (unlockBtn && reqOtpBtn && otpInput) {
            if (title === 'Period Locked' || title === 'Period Locked 🔒') {
                unlockBtn.style.display = 'inline-block';
                reqOtpBtn.style.display = 'inline-block';
                otpInput.style.display = 'none';
                otpInput.value = '';
                if (okBtn) okBtn.style.display = 'none'; // 🟢 OK ബട്ടൺ മറയ്ക്കുന്നു
                if (closeBtn) closeBtn.style.display = 'inline-block'; // 🟢 Close ബട്ടൺ കാണിക്കുന്നു
            } else {
                unlockBtn.style.display = 'none';
                reqOtpBtn.style.display = 'none';
                otpInput.style.display = 'none';
                if (okBtn) okBtn.style.display = 'inline-block';
                if (closeBtn) closeBtn.style.display = 'none';
            }
        }

        document.getElementById('customAlertModal').style.display = 'flex';
        window.closeCustomAlert = function () {
            document.getElementById('customAlertModal').style.display = 'none';
            resolve();
        };
    });
}

// --------------------------------------------------------
// 🟢 OTP & UNLOCK FUNCTIONS
// --------------------------------------------------------

async function requestOtpFromGrid() {
    const btn = document.getElementById('alertRequestOtpBtn');
    btn.disabled = true;
    btn.innerText = 'Sending...';
    try {
        const token = localStorage.getItem('timesheetToken');
        const res = await fetch('/api/lock/request-unlock', {
            method: 'POST',
            headers: { Authorization: 'Bearer ' + getAuthToken() },
        });
        const data = await res.json();

        if (data.success) {
            document.getElementById('customAlertTitle').innerText = 'OTP Sent 📩';
            document.getElementById('customAlertTitle').style.color = '#3b82f6';
            document.getElementById('customAlertMessage').innerText = data.message;
            document.getElementById('gridUnlockInput').style.display = 'block';
            document.getElementById('gridUnlockInput').focus();
        } else {
            document.getElementById('customAlertMessage').innerText = data.message;
        }
    } catch (e) {
        document.getElementById('customAlertMessage').innerText = 'Network issue while sending OTP.';
    } finally {
        btn.disabled = false;
        btn.innerText = '📩 Req OTP';
    }
}

async function triggerGridUnlock() {
    const otpInput = document.getElementById('gridUnlockInput');

    if (otpInput && otpInput.style.display === 'none') {
        otpInput.style.display = 'block';
        otpInput.focus();
        return;
    }

    const code = otpInput ? otpInput.value.trim() : '';

    if (!code) {
        if (otpInput) {
            otpInput.style.borderColor = '#ef4444';
            otpInput.placeholder = 'Enter Code First!';
            setTimeout(() => {
                otpInput.style.borderColor = '#cbd5e1';
                otpInput.placeholder = 'Enter OTP or Master Code';
            }, 2000);
        }
        return;
    }

    const btn = document.getElementById('alertUnlockBtn');
    btn.disabled = true;
    btn.innerText = 'Wait...';

    try {
        const token = localStorage.getItem('timesheetToken');
        const res = await fetch('/api/lock/verify-unlock', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: 'Bearer ' + getAuthToken(),
            },
            body: JSON.stringify({ code }),
        });
        const data = await res.json();

        if (data.success) {
            closeCustomAlert();
            await customAlert('System unlocked successfully! You can now edit the data.', 'Success');

            systemLockData = { month: null, year: null };

            const lockBtn = document.getElementById('btnPeriodLock');
            if (lockBtn) lockBtn.style.display = 'none';

            document.querySelectorAll('.grid-input').forEach((el) => {
                el.disabled = false;
                el.style.backgroundColor = '';
                el.style.cursor = 'text';
                el.style.color = '';
                el.style.opacity = '1';
            });

            const invBtn = document.querySelector('.btn-inv-save');
            if (invBtn) {
                invBtn.disabled = false;
                invBtn.style.opacity = '1';
                invBtn.innerText = 'Save Invoice Data';
            }
        } else {
            if (otpInput) {
                otpInput.value = '';
                otpInput.style.borderColor = '#ef4444';
                otpInput.placeholder = 'Invalid Code!';
                setTimeout(() => {
                    otpInput.style.borderColor = '#cbd5e1';
                    otpInput.placeholder = 'Enter OTP or Master Code';
                }, 2000);
            }
        }
    } catch (e) {
        document.getElementById('customAlertMessage').innerText = 'Verification failed. Check network.';
    } finally {
        btn.disabled = false;
        btn.innerText = '🔑 Unlock';
    }
}

function customPrompt(message, isPassword = false, title = 'Input Required') {
    return new Promise((resolve) => {
        document.getElementById('customPromptTitle').innerText = title;
        document.getElementById('customPromptMessage').innerText = message;
        const inputEl = document.getElementById('customPromptInput');
        inputEl.type = isPassword ? 'password' : 'text';
        inputEl.value = '';
        document.getElementById('customPromptModal').style.display = 'flex';

        const submitAction = () => {
            const val = inputEl.value;
            inputEl.onkeydown = null;
            document.getElementById('customPromptModal').style.display = 'none';
            resolve(val);
        };

        const cancelAction = () => {
            inputEl.onkeydown = null;
            document.getElementById('customPromptModal').style.display = 'none';
            resolve(null);
        };

        inputEl.onkeydown = (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                submitAction();
            } else if (e.key === 'Escape') {
                e.preventDefault();
                cancelAction();
            }
        };

        window.submitCustomPrompt = submitAction;
        window.closeCustomPrompt = cancelAction;
        setTimeout(() => inputEl.focus(), 50);
    });
}

async function saveInvoiceData() {
    const plate_no = document.getElementById('selPlate').value.trim().toUpperCase();
    if (!plate_no) {
        await customAlert('Please fetch a Plate Number first.', 'Action Required');
        return;
    }
    const site_name = document.getElementById('invSiteSelect').value;
    if (!site_name) {
        await customAlert('Please select a Site before saving.', 'Action Required');
        return;
    }
    const month = document.getElementById('selMonth').value + ' ' + document.getElementById('selYear').value;
    const invoice_no = document.getElementById('invNo').value.trim();
    const bill_no = document.getElementById('invBillNo').value.trim();
    const bill_nr = document.getElementById('invNr').value.trim();
    const bill_ot = document.getElementById('invOt').value.trim();
    const invoice_amount = document.getElementById('invAmt').value.trim();

    if (!invoice_no || !bill_nr) {
        await customAlert('Invoice Number and Bill N.Hr are mandatory!', 'Validation Error');
        return;
    }

    let edit_reason = '';
    if (isEditingInvoice) {
        let code = await customPrompt('Enter Secret Code to edit existing record:', true, 'Security Check');
        if (code !== 'imissu') {
            await customAlert('Incorrect Secret Code. Editing cancelled.', 'Access Denied');
            return;
        }
        edit_reason = await customPrompt('Please enter the reason for editing:', false, 'Edit Reason');
        if (!edit_reason || edit_reason.trim() === '') {
            await customAlert('Edit reason is required!', 'Validation Error');
            return;
        }
    }

    const payload = {
        plate_no,
        month,
        site_name,
        invoice_no,
        bill_no,
        bill_nr,
        bill_ot,
        invoice_amount,
        edit_reason,
    };
    try {
        const res = await fetch('/payment/save-invoice', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: 'Bearer ' + getAuthToken(),
            },
            body: JSON.stringify(payload),
        });
        const data = await res.json().catch(() => ({}));
        if (res.status === 401 || res.status === 403) {
            openTimesheetReLoginModal(() => saveInvoiceData());
            return;
        }
        if (res.ok && data.success) {
            await customAlert(data.message, 'Success');
            isEditingInvoice = true;
            let existingIdx = currentInvoices.findIndex((i) => i.site_name === site_name);
            if (existingIdx > -1) currentInvoices[existingIdx] = payload;
            else currentInvoices.push(payload);
        } else {
            await customAlert('Error: ' + (data.message || `Server error (${res.status})`), 'Error');
        }
    } catch (e) {
        await customAlert('Failed to save data. Check connection.', 'Network Error');
    }
}

function savePlateHistory(plate) {
    if (!plate) return;
    let history = JSON.parse(localStorage.getItem('plateSearchHistory') || '[]');
    history = history.filter((p) => p !== plate);
    history.unshift(plate);
    if (history.length > 30) history = history.slice(0, 30);
    localStorage.setItem('plateSearchHistory', JSON.stringify(history));
}

function toggleUserMenu(e) {
    e.stopPropagation();
    const menu = document.getElementById('userDropdownMenu');
    menu.style.display = menu.style.display === 'grid' ? 'none' : 'grid';
}

// 🟢 NEW: Options dropdown menu toggle function
function toggleOptionsMenu(e) {
    e.stopPropagation();
    const menu = document.getElementById('optionsDropdownMenu');
    if (menu) {
        menu.style.display = menu.style.display === 'grid' ? 'none' : 'grid';
    }
}

document.addEventListener('click', function (e) {
    if (!e.target.closest('.user-profile-container')) {
        const menu = document.getElementById('userDropdownMenu');
        if (menu) menu.style.display = 'none';
    }
    // 🟢 NEW: Options menu purathu click cheyyumbol close aavunnu
    if (!e.target.closest('.options-dropdown-container')) {
        const optMenu = document.getElementById('optionsDropdownMenu');
        if (optMenu) optMenu.style.display = 'none';
    }
    // 🟢 Month 3x4 grid picker purathu click cheyyumbol close aavan
    if (!e.target.closest('#monthPickerWrap')) {
        const mpGrid = document.getElementById('monthPickerGrid');
        if (mpGrid) mpGrid.classList.remove('open');
    }
    // 🟢 Small screen search mode grid dropdown purathu click cheyyumbol close aavan
    if (!e.target.closest('#searchModeWrapper')) {
        const smToggle = document.getElementById('searchModeToggle');
        if (smToggle) smToggle.classList.remove('open');
    }
    // 🟢 പുറത്ത് ക്ലിക്ക് ചെയ്യുമ്പോൾ suggestions ക്ലോസ് ആകാൻ
    if (!e.target.closest('.autocomplete-container')) {
        const sug = document.getElementById('plateSuggestions');
        if (sug) sug.style.display = 'none';
    }
});

// 🟢 3x4 Grid Month Picker (keeps #selMonth intact for all existing logic)
function syncMonthPickerUI() {
    const sel = document.getElementById('selMonth');
    const label = document.getElementById('monthPickerLabel');
    const grid = document.getElementById('monthPickerGrid');
    if (!sel) return;

    const currentOpt = sel.options[sel.selectedIndex];
    if (label && currentOpt) {
        label.innerText = currentOpt.text;
    }
    if (grid) {
        grid.querySelectorAll('.month-grid-btn').forEach((btn) => {
            btn.classList.toggle('active', Number(btn.dataset.index) === sel.selectedIndex);
        });
    }
}

function toggleMonthPicker(e) {
    if (e) e.stopPropagation();
    const grid = document.getElementById('monthPickerGrid');
    if (!grid) return;
    syncMonthPickerUI();
    grid.classList.toggle('open');
}

function selectMonthFromGrid(index) {
    const sel = document.getElementById('selMonth');
    const grid = document.getElementById('monthPickerGrid');
    if (!sel) return;

    if (sel.selectedIndex !== index) {
        sel.dataset.prevIdx = sel.selectedIndex;
        if (typeof canLeaveCurrentGrid === 'function' && !canLeaveCurrentGrid()) {
            if (grid) grid.classList.remove('open');
            return;
        }
        sel.selectedIndex = index;
        sel.dataset.prevIdx = index;
        syncMonthPickerUI();
        releaseLock();
        if (document.getElementById('selPlate').value) triggerFetch();
    }
    if (grid) grid.classList.remove('open');
}

document.addEventListener('DOMContentLoaded', syncMonthPickerUI);

// 🟢 Small screen: Search Mode Grid Dropdown Toggle
function toggleSearchModeDropdown(e) {
    if (e) e.stopPropagation();
    const toggleEl = document.getElementById('searchModeToggle');
    if (toggleEl) toggleEl.classList.toggle('open');
}

// 🟢 Small screen: Move Options & Logsheet buttons into the black top ribbon
function syncResponsiveNavbarActions() {
    const isMobile = window.matchMedia('(max-width: 768px)').matches;
    const mobileSlot = document.getElementById('mobileNavbarActions');
    const desktopRow = document.querySelector('.nav-buttons-row');
    const optionsEl = document.getElementById('optionsDropdownContainer');
    const logsheetBtn = document.querySelector('.logsheet-btn');

    if (!mobileSlot || !desktopRow) return;

    if (isMobile) {
        if (optionsEl && optionsEl.parentElement !== mobileSlot) mobileSlot.appendChild(optionsEl);
        if (logsheetBtn && logsheetBtn.parentElement !== mobileSlot) mobileSlot.appendChild(logsheetBtn);
    } else {
        if (optionsEl && optionsEl.parentElement !== desktopRow) desktopRow.appendChild(optionsEl);
        if (logsheetBtn && logsheetBtn.parentElement !== desktopRow) desktopRow.appendChild(logsheetBtn);
        const toggleEl = document.getElementById('searchModeToggle');
        if (toggleEl) toggleEl.classList.remove('open');
    }
}

document.addEventListener('DOMContentLoaded', syncResponsiveNavbarActions);
window.addEventListener('resize', syncResponsiveNavbarActions);

// 🟢 ഇൻപുട്ടിൽ ഫോക്കസ് ചെയ്യുമ്പോഴും ക്ലിക്ക് ചെയ്യുമ്പോഴും suggestions ഉടൻ വരാൻ
document.getElementById('selPlate').addEventListener('focus', searchPlate);
document.getElementById('selPlate').addEventListener('click', searchPlate);
function toggleDarkMode() {
    const isDark = document.body.classList.toggle('dark-mode');
    localStorage.setItem('timesheetTheme', isDark ? 'dark' : 'light');
    document.getElementById('userDropdownMenu').style.display = 'none';
}
function logout() {
    releaseLock();
    localStorage.removeItem('timesheetToken');
    localStorage.removeItem('timesheetUser');

    const currentPage = encodeURIComponent(window.location.pathname.split('/').pop() + window.location.search);

    setTimeout(() => {
        window.location.replace('index.html?redirect=' + currentPage);
    }, 300);
}

(function initTheme() {
    const savedTheme = localStorage.getItem('timesheetTheme');
    if (savedTheme === 'dark') {
        document.body.classList.add('dark-mode');
    }
})();

async function exportExcel() {
    const token = localStorage.getItem('timesheetToken');
    const m = document.getElementById('bulkMonth').value;
    const y = document.getElementById('bulkYear').value;
    try {
        const res = await fetch(`/timesheet/api/grid-data?month=${m}&year=${y}`, {
            headers: { Authorization: 'Bearer ' + getAuthToken() },
        });
        const data = await res.json();
        let ws_data = [
            [
                'Plate No',
                'Date',
                'Wrk Start',
                'Wrk end',
                'HMR Start',
                'HMR End',
                'Fuel',
                'BD',
                'Remark',
                'NL',
                'Distance',
                'Time',
            ],
        ];
        if (data.success && data.data && data.data.length > 0) {
            data.data.forEach((row) => {
                ws_data.push([
                    row.plate_no,
                    row.record_date,
                    row.wrk_start || '',
                    row.wrk_end || '',
                    row.hmr_start || '',
                    row.hmr_end || '',
                    row.fuel || '',
                    row.bd || '',
                    row.remark || '',
                    row.nl_checked ? 'TRUE' : 'FALSE',
                    row.calc_distance || '',
                    row.calc_time || '',
                ]);
            });
        } else {
            ws_data.push([
                'EXAMPLE-123',
                '1',
                '6.00',
                '18.00',
                '1000',
                '1150',
                '150',
                '',
                'Sample Entry',
                'FALSE',
                '',
                '',
            ]);
            await customAlert('Notice', 'No data found for this month. Exporting blank template.');
        }
        var ws = XLSX.utils.aoa_to_sheet(ws_data);
        var wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, 'Timesheet');
        var wbout = XLSX.write(wb, { bookType: 'xlsx', type: 'binary' });
        let blob = new Blob([s2ab(wbout)], { type: 'application/octet-stream' });
        let url = window.URL.createObjectURL(blob);
        let a = document.createElement('a');
        document.body.appendChild(a);
        a.href = url;
        a.download = `Timesheet_DailyData_${m}_${y}.xlsx`;
        a.click();
        document.body.removeChild(a);
    } catch (error) {
        customAlert('Error', 'Failed to export data. Check server connection.');
    }
}

function s2ab(s) {
    var buf = new ArrayBuffer(s.length);
    var view = new Uint8Array(buf);
    for (var i = 0; i < s.length; i++) view[i] = s.charCodeAt(i) & 0xff;
    return buf;
}

async function importExcel() {
    const file = document.getElementById('excelFile').files[0];
    if (!file) {
        customAlert('Warning', 'Please select an Excel file first.');
        return;
    }
    const m = document.getElementById('bulkMonth').value;
    const y = document.getElementById('bulkYear').value;
    const sts = document.getElementById('importStatus');
    sts.innerText = 'Parsing Excel... Please wait.';
    sts.style.color = '#ffc107';
    sts.style.backgroundColor = '#fff3cd';
    sts.style.border = '1px solid #ffe69c';

    const token = localStorage.getItem('timesheetToken');
    let rules = [];
    let spRules = [];
    let bkRules = [];
    try {
        const rRes = await fetch('/timesheet/api/rules', {
            headers: { Authorization: 'Bearer ' + getAuthToken() },
        });
        const rData = await rRes.json();
        if (rData.success) rules = rData.data;

        let vInfo = [];
        const vRes = await fetch('/timesheet/api/vehicle-info', {
            headers: { Authorization: 'Bearer ' + getAuthToken() },
        });
        const vData = await vRes.json();
        if (vData.success) vInfo = vData.data;

        const srRes = await fetch('/timesheet/api/special-rules', {
            headers: { Authorization: 'Bearer ' + getAuthToken() },
        });
        const srData = await srRes.json();
        if (srData.success) spRules = srData.data;

        const brRes = await fetch('/timesheet/api/break-rules', {
            headers: { Authorization: 'Bearer ' + getAuthToken() },
        });
        const brData = await brRes.json();
        if (brData.success) bkRules = brData.data;

        function calcRowDistTime(row, site, recordDate) {
            let hs = parseFloat(row['HMR Start']);
            let he = parseFloat(row['HMR End']);
            let dist = null;
            if (!isNaN(hs) && !isNaN(he)) dist = (he - hs).toFixed(2);
            let finalTime = null;
            let ws = String(row['Wrk Start'] || '').trim();
            let we = String(row['Wrk end'] || '').trim();
            let bd = String(row['BD'] || '')
                .trim()
                .toUpperCase();

            if (bd === 'B') bd = 'BD';
            else if (bd === 'N') bd = 'NW';
            else if (bd === 'S') bd = 'NS';
            else if (bd === 'NR') bd = 'NR';
            else if (bd === 'F') bd = 'FRI';

            let nlRaw = String(row['NL']).trim().toUpperCase();
            let nl = nlRaw === 'TRUE' || nlRaw === 'Y' || nlRaw === '1';

            if (ws && we && isNaN(parseFloat(bd))) {
                bd = '';
            }

            if (bd) {
                let bdNum = parseFloat(bd);
                if (!isNaN(bdNum)) finalTime = bdNum;
                else if (['ID', 'NP'].includes(bd)) finalTime = 10;
                else if (['BD', 'NW', 'NS', 'NR', 'H', 'FRI'].includes(bd)) finalTime = 0;
            } else if (ws && we) {
                let parseRT = (val) => {
                    let [hStr, mStr] = String(val).split(/[.:]/);
                    let h = parseInt(hStr) || 0;
                    let m = 0;
                    if (mStr) {
                        mStr = mStr.length === 1 ? mStr + '0' : mStr.substring(0, 2);
                        m = parseInt(mStr);
                    }
                    return h + m / 60;
                };
                let sHour = parseRT(ws);
                let eHour = parseRT(we);
                let diff = eHour - sHour;
                if (diff < 0) diff += 24;
                let cRound = (val) => {
                    let h = Math.floor(val);
                    let mm = Math.round((val - h) * 60);
                    return mm >= 45 ? h + 1 : h;
                };

                let endIsMorning = eHour >= 6 && eHour <= 12.5;
                let isOvernightShift = eHour < sHour;
                let isNightShift = sHour >= 15 || isOvernightShift || (endIsMorning && diff > 10);
                let currentDate = new Date(y, months.indexOf(m), parseInt(recordDate));
                let formattedDateForOT = currentDate
                    .toLocaleDateString('en-GB', {
                        day: '2-digit',
                        month: 'short',
                        year: 'numeric',
                    })
                    .replace(/ /g, ' ');

                let otRule = spRules.find(
                    (r) =>
                        r.is_active &&
                        r.rule_type === 'FULL_OT' &&
                        (r.sites.includes('ALL') || r.sites.includes(site)) &&
                        r.dates.includes(formattedDateForOT),
                );

                let breakOverlap = 0;
                let activeBreakRule = bkRules.find((r) => {
                    if (!r.is_active) return false;
                    let sitesArray = [];
                    try {
                        sitesArray = typeof r.sites === 'string' ? JSON.parse(r.sites) : r.sites;
                    } catch (e) {
                        sitesArray = [];
                    }

                    let siteMatch = sitesArray.includes('ALL') || sitesArray.some((keyword) => site.includes(keyword));

                    if (!siteMatch) return false;
                    let ruleStart = new Date(r.start_date);
                    ruleStart.setHours(0, 0, 0, 0);
                    let ruleEnd = new Date(r.end_date);
                    ruleEnd.setHours(23, 59, 59, 999);
                    return currentDate >= ruleStart && currentDate <= ruleEnd;
                });

                if (activeBreakRule && !isNightShift) {
                    let bStart = parseRT(activeBreakRule.break_start);
                    let bEnd = parseRT(activeBreakRule.break_end);
                    let overlapStart = Math.max(sHour, bStart);
                    let overlapEnd = Math.min(eHour, bEnd);
                    if (overlapStart < overlapEnd) breakOverlap = overlapEnd - overlapStart;
                }

                if (nl || !!otRule) {
                    finalTime = cRound(diff);
                } else if (activeBreakRule && !isNightShift) {
                    finalTime = cRound(diff - breakOverlap);
                } else if (isNightShift) {
                    finalTime = cRound(diff);
                } else if (diff <= 10) {
                    let lunchOverlap = Math.max(0, Math.min(eHour, 13) - Math.max(sHour, 12));
                    finalTime = cRound(diff - lunchOverlap);
                } else {
                    let rule =
                        rules.find((r) => site.includes(r.site_keyword)) ||
                        rules.find((r) => r.site_keyword === 'DEFAULT');
                    let ded = rule ? rule.default_deduct : 1;
                    if (rule && diff <= 11) ded = rule.deduct_under_11;
                    else if (rule && diff >= 12) ded = rule.deduct_over_12;
                    finalTime = cRound(diff - ded);
                }
            }
            return { dist, finalTime };
        }

        const reader = new FileReader();
        reader.onload = async function (e) {
            const data = new Uint8Array(e.target.result);
            const workbook = XLSX.read(data, { type: 'array' });
            const firstSheet = workbook.Sheets[workbook.SheetNames[0]];
            const jsonData = XLSX.utils.sheet_to_json(firstSheet, {
                defval: '',
                raw: false,
            });
            let processedRecords = [];
            jsonData.forEach((row) => {
                let pNo = String(row['Plate No']).trim();
                let rDateRaw = String(row['Date']).trim();
                let rDate = parseInt(rDateRaw);
                if (!pNo || isNaN(rDate) || rDate < 1 || rDate > 31 || pNo.includes('EXAMPLE')) return;
                let vehicle = vInfo.find((v) => v.plate_no === pNo);
                let site = vehicle ? (vehicle.site_name || '').toUpperCase() : '';
                let calcRes = calcRowDistTime(row, site, rDate);
                let nlRaw = String(row['NL']).trim().toUpperCase();
                let isNlChecked = nlRaw === 'TRUE' || nlRaw === 'Y' || nlRaw === '1';
                processedRecords.push({
                    month: m,
                    year: y,
                    plate_no: pNo,
                    record_date: rDate.toString(),
                    wrk_start: String(row['Wrk Start']).trim() || null,
                    wrk_end: String(row['Wrk end']).trim() || null,
                    hmr_start: String(row['HMR Start']).trim() || null,
                    hmr_end: String(row['HMR End']).trim() || null,
                    fuel: String(row['Fuel']).trim() || null,
                    bd: String(row['BD']).trim() || null,
                    remark: String(row['Remark']).trim() || '',
                    nl_checked: isNlChecked,
                    calc_distance: calcRes.dist,
                    calc_time: calcRes.finalTime,
                });
            });

            if (processedRecords.length === 0) {
                sts.innerText = 'No valid data found in Excel.';
                sts.style.color = '#842029';
                sts.style.backgroundColor = '#f8d7da';
                return;
            }
            sts.innerText = `Saving ${processedRecords.length} exact records...`;
            try {
                const sendRes = await fetch('/timesheet/api/bulk-import', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        Authorization: 'Bearer ' + getAuthToken(),
                    },
                    body: JSON.stringify({ records: processedRecords }),
                });
                const resData = await sendRes.json();
                if (sendRes.ok && resData.success) {
                    sts.innerText = '✓ Import Successful! Zero Errors.';
                    sts.style.color = '#0f5132';
                    sts.style.backgroundColor = '#d1e7dd';
                    document.getElementById('excelFile').value = '';
                } else {
                    sts.innerText = 'Error: ' + (resData.message || 'Upload Failed');
                    sts.style.color = '#842029';
                    sts.style.backgroundColor = '#f8d7da';
                }
            } catch (err) {
                sts.innerText = 'Network Error: Check Server connection.';
                sts.style.color = '#842029';
                sts.style.backgroundColor = '#f8d7da';
            }
        };
        reader.readAsArrayBuffer(file);
    } catch (err) {
        sts.innerText = 'Error initializing process. Try again.';
        sts.style.color = '#842029';
        sts.style.backgroundColor = '#f8d7da';
    }
}

verifyEntrySessionOnLoad(true);

// ==========================================
// 🔒 LOCK PERIOD CHECKER (UPDATED)
// ==========================================
async function applyLockStatus(selectedMonthStr, selectedYearStr, silent = false) {
    try {
        const ts = new Date().getTime();
        const lRes = await fetch(`/api/lock/status?_t=${ts}`, {
            headers: { Authorization: 'Bearer ' + getAuthToken() },
        });

        if (lRes.status === 401 || lRes.status === 403) {
            openTimesheetReLoginModal(() => applyLockStatus(selectedMonthStr, selectedYearStr, silent));
            return;
        }

        const lData = await lRes.json();
        if (lData.success && lData.data && lData.data.lock_month) {
            systemLockData = {
                month: lData.data.lock_month,
                year: lData.data.lock_year,
            };
        } else {
            systemLockData = { month: null, year: null };
        }
    } catch (e) {
        console.error('Lock fetch error:', e);
    }

    const sYear = parseInt(selectedYearStr);
    const sMonthIdx = months.indexOf(selectedMonthStr);
    const lockYear = systemLockData.year ? parseInt(systemLockData.year) : 0;
    const lockMonthIdx = systemLockData.month ? months.indexOf(systemLockData.month) : -1;

    const selectedAbsolute = sYear * 12 + sMonthIdx;
    const lockAbsolute = lockYear * 12 + lockMonthIdx;

    const isCurrentlyLockedInDB = systemLockData.month && systemLockData.year && selectedAbsolute <= lockAbsolute;

    if (isCurrentlyLockedInDB) {
        document.querySelectorAll(".grid-input:not([data-col='remark'])").forEach((el) => {
            el.disabled = true;
            el.style.backgroundColor = 'transparent';
            el.style.cursor = 'not-allowed';
            el.style.color = 'Black';
            el.style.opacity = '0.9';
        });

        const remarkInputs = document.querySelectorAll(".grid-input[data-col='remark']");
        if (!isReadOnlyMode) {
            remarkInputs.forEach((el) => {
                el.disabled = false;
                el.style.backgroundColor = '';
                el.style.cursor = 'text';
                el.style.color = '';
                el.style.opacity = '1';
            });
        }

        const invBtn = document.querySelector('.btn-inv-save');
        if (invBtn) {
            invBtn.disabled = true;
            invBtn.style.opacity = '0.5';
            invBtn.innerText = '🔒 Locked Period';
        }

        // 🟢 പീരിയഡ് ലോക്ക്ഡ് ആണെങ്കിൽ Pending-ന് അരികിൽ 🔒 ഐക്കൺ ദൃശ്യമാക്കുന്നു
        const lockBtn = document.getElementById('btnPeriodLock');
        if (lockBtn) lockBtn.style.display = 'inline-block';

        // (ഓട്ടോമാറ്റിക് പോപ്പ്-അപ്പ് പൂർണ്ണമായും ഒഴിവാക്കി, ഉപയോക്താവിന് സുഗമമായി റീഡ്-മോഡിൽ ഡാറ്റ കാണാം)
    } else {
        // 🟢 അൺലോക്ക്ഡ് ആണെങ്കിൽ 🔒 ഐക്കൺ മറയ്ക്കുന്നു
        const lockBtn = document.getElementById('btnPeriodLock');
        if (lockBtn) lockBtn.style.display = 'none';

        // 🟢 റെക്കോർഡ് ലോക്ക് കാരണം Read-Only മോഡിൽ ആണെങ്കിൽ ഇൻപുട്ടുകൾ എനേബിൾ ചെയ്യരുത്!
        if (isReadOnlyMode) {
            document.querySelectorAll('.grid-input').forEach((el) => {
                el.disabled = true;
                el.style.backgroundColor = '#f1f5f9';
                el.style.cursor = 'not-allowed';
            });
            return;
        }

        let isUIDisabled = document.querySelector('.grid-input')?.disabled === true;
        if (isUIDisabled) {
            document.querySelectorAll('.grid-input').forEach((el) => {
                el.disabled = false;
                el.style.backgroundColor = '';
                el.style.cursor = 'text';
                el.style.color = '';
                el.style.opacity = '1';
            });

            const invBtn = document.querySelector('.btn-inv-save');
            if (invBtn) {
                invBtn.disabled = false;
                invBtn.style.opacity = '1';
                invBtn.innerText = 'Save Invoice Data';
            }
        }
    }
}

let lastFocusReloadAt = 0;
window.addEventListener('focus', async () => {
    const now = Date.now();
    if (now - lastFocusReloadAt < 2500) return;
    const plateVal = document.getElementById('selPlate')?.value?.trim();
    const activeTag = document.activeElement?.tagName;
    if (!plateVal || pendingSaves > 0 || activeTag === 'INPUT' || activeTag === 'TEXTAREA') return;
    lastFocusReloadAt = now;
    try {
        await triggerFetch();
    } catch {}
});

// ==========================================
// 🟢 LIVE LOCK TRANSFER & POLLING LOGIC
// ==========================================

let lockSseSource = null;
function startLockSse(p, m, y) {
    if (typeof lockSseSource === 'function') {
        lockSseSource();
        lockSseSource = null;
    }
    const tok = getAuthToken();
    if (!tok || !window.LiveHub) return;
    if ('Notification' in window && Notification.permission === 'default') {
        Notification.requestPermission().catch(() => {});
    }
    lockSseSource = window.LiveHub.subscribe('timesheet_lock', (ev) => {
        try {
            if (!ev) return;
            const userStr = localStorage.getItem('timesheetUser');
            const currentUser = userStr
                ? String(JSON.parse(userStr).username || '')
                      .trim()
                      .toLowerCase()
                : '';
            if (ev.ownerUsername && currentUser && ev.ownerUsername !== currentUser) return;

            const cleanP = String(p || '')
                .replace(/\s+/g, '')
                .toUpperCase();
            if (
                ev.type === 'transfer-request' &&
                ev.plate === cleanP &&
                String(ev.month) === String(m) &&
                String(ev.year) === String(y) &&
                !incomingRequestActive
            ) {
                incomingRequestActive = true;
                playTransferAlertSound();
                showTransferRequestPopup(ev.requestedBy, p, m, y);
            }
        } catch {}
    });
}

let isRecordPollInFlight = false;
function startRecordPoll(p, m, y) {
    clearInterval(recordPollTimer);
    isRecordPollInFlight = false;
    startLockSse(p, m, y);
    const generation = recordPollGeneration;
    recordPollTimer = setInterval(async () => {
        if (generation !== recordPollGeneration) return;
        if (window.pauseEntryRecordPoll || isRecordPollInFlight) return;
        isRecordPollInFlight = true;

        try {
            const ts = new Date().getTime();
            const res = await fetch(`/timesheet/api/record-lock/poll?plate=${p}&month=${m}&year=${y}&_t=${ts}`, {
                headers: {
                    Authorization: 'Bearer ' + getAuthToken(),
                    'Cache-Control': 'no-cache',
                    Pragma: 'no-cache',
                },
                cache: 'no-store',
            });
            if (res.status === 401 || res.status === 403) {
                clearInterval(recordPollTimer);
                if (typeof lockSseSource === 'function') {
                    lockSseSource();
                    lockSseSource = null;
                }
                return;
            }
            if (!res.ok) return;
            const data = await res.json();
            if (generation !== recordPollGeneration) return;
            const userStr = localStorage.getItem('timesheetUser');
            if (!userStr) return;
            const user = JSON.parse(userStr).username.trim().toLowerCase();

            const isMe = data.owner && data.owner.trim().toLowerCase() === user;
            const isRequestedByMe = data.requestedBy && data.requestedBy.trim().toLowerCase() === user;
            const isRejected = data.requestedBy === 'REJECTED';

            if (!data.locked) {
                return;
            }

            const currentLockOwner = String(data.owner || '')
                .trim()
                .toLowerCase();
            const amITheRealOwner = currentLockOwner === user;

            if (amITheRealOwner) {
                currentLockedRecord = { plate: p, month: m, year: y };

                if (isReadOnlyMode) {
                    isReadOnlyMode = false;
                    amIWaitingForApproval = false;
                    resetBellButton();
                    clearInterval(recordPollTimer);

                    Swal.fire({
                        title: 'Access Granted! 🔓',
                        text: 'You now have full edit access.',
                        icon: 'success',
                        timer: 1500,
                        showConfirmButton: false,
                    }).then(() => {
                        triggerFetch();
                    });
                    return;
                }

                if (
                    data.requestedBy &&
                    data.requestedBy !== 'REJECTED' &&
                    data.requestedBy.trim().toLowerCase() !== user &&
                    !incomingRequestActive
                ) {
                    incomingRequestActive = true;
                    playTransferAlertSound();
                    showTransferRequestPopup(data.requestedBy, p, m, y);
                }
            } else {
                // 🟢 Owner vere user aanengil mathrame Read-Only aakkoo
                if (currentLockOwner !== '' && currentLockOwner !== user && !isReadOnlyMode) {
                    isReadOnlyMode = true;
                    currentLockedRecord = null;
                    makeGridReadOnlyLive();
                    Swal.fire({
                        toast: true,
                        position: 'top-end',
                        icon: 'warning',
                        title: `Locked by ${String(data.owner).toUpperCase()}`,
                        text: 'You are now in Read-Only mode.',
                        showConfirmButton: false,
                        timer: 4000,
                        timerProgressBar: true,
                    });
                }

                // 3. I AM THE REQUESTER WAITING FOR RESPONSE
                if (amIWaitingForApproval) {
                    if (isRejected) {
                        amIWaitingForApproval = false;
                        resetBellButton();
                        Swal.fire({
                            toast: true,
                            position: 'top-end',
                            icon: 'error',
                            title: 'Request Rejected by the active user.',
                            showConfirmButton: false,
                            timer: 4000,
                        });

                        fetch('/timesheet/api/record-lock/clear-rejection', {
                            method: 'POST',
                            headers: {
                                Authorization: 'Bearer ' + getAuthToken(),
                                'Content-Type': 'application/json',
                            },
                            body: JSON.stringify({ plate: p, month: m, year: y }),
                        });
                    } else if (isRequestedByMe) {
                        if (data.requestTime && Date.now() - data.requestTime >= 30000) {
                            forceClaimLock(p, m, y);
                        }
                    } else if (!data.requestedBy) {
                        amIWaitingForApproval = false;
                        const btn = document.getElementById('btnRequestEdit');
                        if (btn) {
                            btn.style.opacity = '1';
                            btn.disabled = false;
                        }
                    }
                }
            }
        } catch (e) {
        } finally {
            isRecordPollInFlight = false;
        }
    }, 5000);
}

// 🟢 FIX: ബാക്ക്‌ഗ്രൗണ്ട് വഴി അറിയാതെ ലോക്ക് റീ-ക്ലെയിം ചെയ്യുന്നത് ഒഴിവാക്കി
async function claimLockSilently(p, m, y) {
    // Disabled to prevent stealing lock back from active user
    return;
}

// 🟢 ബെൽ ബട്ടൺ കൗണ്ട്ഡൗൺ നിർത്തി പഴയ ബെൽ ഐക്കൺ (🔔) ആക്കുന്ന ഫംഗ്ഷൻ
function resetBellButton() {
    if (editCountdownInterval) {
        clearInterval(editCountdownInterval);
        editCountdownInterval = null;
    }
    const btn = document.getElementById('btnRequestEdit');
    if (btn) {
        btn.innerText = '🔔';
        btn.style.opacity = '1';
        btn.disabled = false;
    }
}

async function requestEditAccess() {
    const p = document.getElementById('selPlate').value.trim().toUpperCase();
    const m = document.getElementById('selMonth').value;
    const y = document.getElementById('selYear').value;

    const btn = document.getElementById('btnRequestEdit');
    btn.style.opacity = '0.7';
    btn.disabled = true;

    try {
        const res = await fetch('/timesheet/api/record-lock/request-transfer', {
            method: 'POST',
            headers: {
                Authorization: 'Bearer ' + getAuthToken(),
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ plate: p, month: m, year: y }),
        });
        const data = await res.json();
        if (data.success) {
            Swal.fire({
                toast: true,
                position: 'top-end',
                icon: 'info',
                title: 'Request sent. Waiting for approval...',
                showConfirmButton: false,
                timer: 3000,
            });
            amIWaitingForApproval = true;

            // 🟢 ബെല്ലിന് പകരം 29 സെക്കൻഡ് ലൈവ് കൗണ്ട്ഡൗൺ കാണിക്കുന്നു
            let timeLeft = 29;
            btn.innerText = `⏳ ${timeLeft}s`;

            if (editCountdownInterval) clearInterval(editCountdownInterval);
            editCountdownInterval = setInterval(() => {
                timeLeft--;
                if (timeLeft > 0) {
                    btn.innerText = `⏳ ${timeLeft}s`;
                } else {
                    clearInterval(editCountdownInterval);
                    editCountdownInterval = null;
                    if (amIWaitingForApproval) {
                        forceClaimLock(p, m, y);
                    }
                }
            }, 1000);
        } else {
            // 🟢 FIX: റെക്കോർഡ് നിലവിൽ ഫ്രീ ആണെങ്കിൽ (ആരും ലോക്ക് ചെയ്തിട്ടില്ലെങ്കിൽ) ഉടൻ ഈ യൂസർക്ക് എഡിറ്റ് ആക്സസ് നൽകുന്നു
            resetBellButton();

            if (data.message && data.message.toLowerCase().includes('not currently locked')) {
                const claimRes = await fetch('/timesheet/api/record-lock/request', {
                    method: 'POST',
                    headers: {
                        Authorization: 'Bearer ' + getAuthToken(),
                        'Content-Type': 'application/json',
                    },
                    body: JSON.stringify({ plate: p, month: m, year: y }),
                });
                const claimData = await claimRes.json();

                if (claimData.success) {
                    isReadOnlyMode = false;
                    currentLockedRecord = { plate: p, month: m, year: y };

                    // എല്ലാ ഇൻപുട്ടുകളും എഡിറ്റബിൾ ആക്കുന്നു
                    document.querySelectorAll('.grid-input').forEach((el) => {
                        el.disabled = false;
                        el.style.backgroundColor = '';
                        el.style.cursor = 'text';
                        el.style.color = '';
                        el.style.opacity = '1';
                    });

                    const btnReq = document.getElementById('btnRequestEdit');
                    if (btnReq) btnReq.style.display = 'none';

                    const saveLabel = document.getElementById('saveStatus');
                    if (saveLabel) {
                        saveLabel.innerText = '✓ Editable';
                        saveLabel.className = 'save-indicator status-saved';
                        setTimeout(() => {
                            saveLabel.className = 'save-indicator';
                        }, 2000);
                    }

                    Swal.fire({
                        toast: true,
                        position: 'top-end',
                        icon: 'success',
                        title: 'Unlocked! You have full edit access.',
                        showConfirmButton: false,
                        timer: 2500,
                    });
                    return;
                }
            }

            customAlert(data.message, 'Notice');
        }
    } catch (e) {
        resetBellButton();
    }
}

// 🟢 Audio track cheyyaan global variable
let currentTransferAudio = null;

function playTransferAlertSound() {
    try {
        // Munpu enthenkilum play aakunundengil stop cheyyunnu
        stopTransferAlertSound();

        currentTransferAudio = new Audio('../alert_mp3/bell_alert.mp3');
        currentTransferAudio.volume = 1.0;

        let playPromise = currentTransferAudio.play();
        if (playPromise !== undefined) {
            playPromise.catch((error) => {
                console.warn('Audio autoplay blocked or failed:', error);
            });
        }
    } catch (e) {
        console.error('Audio trigger error:', e);
    }
}

// 🟢 Popup close aavumbol audio udan nirthunna function
function stopTransferAlertSound() {
    if (currentTransferAudio) {
        currentTransferAudio.pause();
        currentTransferAudio.currentTime = 0;
        currentTransferAudio = null;
    }
}

function showTransferRequestPopup(requester, p, m, y) {
    let timerInterval;
    let sysNotif = null;
    const origTitle = document.title;
    document.title = `🔔 EDIT REQUEST: ${String(requester).toUpperCase()}`;

    if ('Notification' in window && Notification.permission === 'granted') {
        try {
            sysNotif = new Notification('🔔 Edit Access Requested', {
                body: `${String(requester).toUpperCase()} is requesting Plate ${p} (${m} ${y}). Click to respond.`,
                requireInteraction: true,
                tag: 'ts-lock-transfer',
            });
            sysNotif.onclick = () => {
                window.focus();
                sysNotif?.close();
            };
        } catch {}
    }

    Swal.fire({
        title: 'Edit Access Requested',
        html: `<b>${requester.toUpperCase()}</b> is requesting to edit this record.<br><br>Auto-approving in <b id="swal-timer" style="color:red; font-size:18px;"></b> seconds.`,
        timer: 29000,
        timerProgressBar: true,
        showCancelButton: true,
        confirmButtonColor: '#10b981',
        cancelButtonColor: '#ef4444',
        confirmButtonText: 'Approve',
        cancelButtonText: 'Reject',
        allowOutsideClick: false,
        didOpen: () => {
            const b = Swal.getHtmlContainer().querySelector('#swal-timer');
            if (b) {
                timerInterval = setInterval(() => {
                    b.textContent = Math.ceil(Swal.getTimerLeft() / 1000);
                }, 1000);
            }
        },
        willClose: () => {
            clearInterval(timerInterval);
            document.title = origTitle;
            if (sysNotif) sysNotif.close();
            stopTransferAlertSound(); // 🛑 Popup close aayi thudangumbol thanne sound nilkkum
        },
    }).then((result) => {
        document.title = origTitle;
        if (sysNotif) sysNotif.close();
        stopTransferAlertSound(); // 🛑 Approve / Reject click cheythaal udan sound nilkkum
        incomingRequestActive = false;
        if (result.isConfirmed || result.dismiss === Swal.DismissReason.timer) {
            resolveTransfer(p, m, y, 'approve');
        } else {
            resolveTransfer(p, m, y, 'reject');
        }
    });
}

async function resolveTransfer(p, m, y, action) {
    await fetch('/timesheet/api/record-lock/resolve-transfer', {
        method: 'POST',
        headers: {
            Authorization: 'Bearer ' + getAuthToken(),
            'Content-Type': 'application/json',
        },
        body: JSON.stringify({ plate: p, month: m, year: y, action: action }),
    });
}

async function forceClaimLock(p, m, y) {
    await fetch('/timesheet/api/record-lock/resolve-transfer', {
        method: 'POST',
        headers: {
            Authorization: 'Bearer ' + getAuthToken(),
            'Content-Type': 'application/json',
        },
        body: JSON.stringify({ plate: p, month: m, year: y, action: 'force' }),
    });
}

function makeGridReadOnlyLive() {
    document.querySelectorAll('.grid-input').forEach((el) => {
        el.disabled = true;
        el.style.backgroundColor = '#f1f5f9';
        el.style.cursor = 'not-allowed';
    });
    const saveLabel = document.getElementById('saveStatus');
    saveLabel.innerText = 'Read Only';
    saveLabel.className = 'save-indicator status-saving';
    saveLabel.style.opacity = '1';
}

// Format column labels for readable tooltip
function formatColName(c) {
    const map = {
        day_start: 'Day Start',
        day_end: 'Day End',
        night_start: 'Night Start',
        night_end: 'Night End',
        day_hmr_start: 'Day HMR Start',
        day_hmr_end: 'Day HMR End',
        night_hmr_start: 'Night HMR Start',
        night_hmr_end: 'Night HMR End',
        wrk_start: 'Work Start',
        wrk_end: 'Work End',
        hmr_start: 'HMR Start',
        hmr_end: 'HMR End',
        fuel: 'Fuel',
        bd: 'BD',
        nl_checked: 'NL',
        remark: 'Remark',
    };
    return map[c] || c || 'Cell';
}

// Format ISO date into: 07-Nov-2026 11:15:30 AM
function formatAuditTime(tStr) {
    if (!tStr) return '';
    const d = new Date(tStr);
    if (isNaN(d.getTime())) return tStr;
    const pad = (n) => String(n).padStart(2, '0');
    const monthsArr = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    let hh = d.getHours();
    const ampm = hh >= 12 ? 'PM' : 'AM';
    hh = hh % 12 || 12;
    return `${pad(d.getDate())}-${monthsArr[d.getMonth()]}-${d.getFullYear()} ${pad(hh)}:${pad(d.getMinutes())}:${pad(d.getSeconds())} ${ampm}`;
}

// Global memory store for row-level audit trails to avoid inline JSON string escape issues
window.rowAuditTrails = window.rowAuditTrails || {};

function showAuditModal(rowIdx) {
    const auditData = window.rowAuditTrails[rowIdx];
    if (!auditData || !auditData.hist || auditData.hist.length === 0) {
        if (auditData && auditData.user) {
            Swal.fire({
                title: `Row ${rowIdx} - Edit History`,
                html: `<p style="font-size: 13px; color: #475569;">Created / Modified by: <b>${auditData.user}</b></p>`,
                confirmButtonColor: '#0ea5e9',
            });
        }
        return;
    }

    // Group edits by user and minute-level timestamp to prevent repeated username rows
    const groupedEdits = [];
    auditData.hist.forEach((item) => {
        const timeFormatted = formatAuditTime(item.t);
        const userClean = (item.u || 'User').trim().toLowerCase();
        const lastGroup = groupedEdits[groupedEdits.length - 1];

        if (lastGroup && lastGroup.userKey === userClean && lastGroup.timeStr === timeFormatted) {
            lastGroup.changes.push(item);
        } else {
            groupedEdits.push({
                userKey: userClean,
                userName: item.u || 'User',
                timeStr: timeFormatted,
                changes: [item],
            });
        }
    });

    const tableRows = groupedEdits
        .map((group, index) => {
            const changesHtml = group.changes
                .map((item, cIdx) => {
                    const colName = formatColName(item.c);
                    const oldValDisplay =
                        item.o === '' || item.o === null || item.o === undefined
                            ? '<span style="color:#94a3b8; font-style:italic;">(blank)</span>'
                            : `<span style="color:#dc2626; word-break:break-all;">${item.o}</span>`;
                    const newValDisplay =
                        item.v === '' || item.v === null || item.v === undefined
                            ? '<span style="color:#94a3b8; font-style:italic;">(cleared)</span>'
                            : `<span style="color:#16a34a; font-weight:600; word-break:break-all;">${item.v}</span>`;

                    const separatorBorder =
                        cIdx > 0 ? 'border-top: 1px dashed #e2e8f0; margin-top: 5px; padding-top: 5px;' : '';

                    return `
        <div style="font-size:12px; line-height:1.6; ${separatorBorder}">
          <b style="color:#0f172a;">${colName}</b> <span style="color:#cbd5e1; margin:0 4px;">::</span> ${oldValDisplay} <span style="color:#0284c7; font-weight:bold; margin:0 4px;">➔</span> ${newValDisplay}
        </div>
      `;
                })
                .join('');

            const nameLen = (group.userName || '').length;
            let userFontSize = '12px';
            if (nameLen > 18) userFontSize = '10px';
            else if (nameLen > 13) userFontSize = '11px';

            return `
      <tr>
        <td style="padding: 8px 6px; border: 1px solid #cbd5e1; font-weight:600; text-align:center; vertical-align:top;">${index + 1}</td>
        <td style="padding: 8px; border: 1px solid #cbd5e1; color:#0284c7; font-weight:700; text-transform:capitalize; vertical-align:top; font-size:${userFontSize}; line-height:1.3; word-break:break-word;">${group.userName}</td>
        <td style="padding: 8px; border: 1px solid #cbd5e1; white-space:nowrap; font-size:11px; color:#64748b; vertical-align:top;">${group.timeStr}</td>
        <td style="padding: 8px; border: 1px solid #cbd5e1; text-align:left; vertical-align:top;">
          ${changesHtml}
        </td>
      </tr>
    `;
        })
        .join('');

    const modalHtml = `
    <div style="max-height: 420px; overflow-y: auto; overflow-x: hidden; margin-top: 10px;">
      <table style="width: 100%; border-collapse: collapse; font-size: 12px; table-layout: fixed;">
        <thead>
          <tr style="background: #0f172a; color: #ffffff;">
            <th style="padding: 8px 6px; border: 1px solid #0f172a; width: 35px; text-align:center;">#</th>
            <th style="padding: 8px; border: 1px solid #0f172a; width: 135px; text-align:center;">User</th>
            <th style="padding: 8px; border: 1px solid #0f172a; width: 175px; text-align:center;">Date & Time</th>
            <th style="padding: 8px; border: 1px solid #0f172a; text-align:left;">Changes (Column :: Old ➔ New)</th>
          </tr>
        </thead>
        <tbody>
          ${tableRows}
        </tbody>
      </table>
    </div>
  `;

    Swal.fire({
        title: `<span style="font-size: 16px; font-weight:700;">Date ${rowIdx} - Audit History (${auditData.hist.length})</span>`,
        html: modalHtml,
        width: '850px',
        confirmButtonColor: '#0ea5e9',
        confirmButtonText: 'Close',
    });
}

// Generate clickable badge with count indicator
function renderModifiedCellHtml(rowIdx, modifiedBy, history) {
    const cleanMod = (modifiedBy || '').trim();
    let hist = [];
    if (Array.isArray(history)) {
        hist = history;
    } else if (typeof history === 'string' && history.trim() !== '') {
        try {
            hist = JSON.parse(history);
        } catch (e) {
            hist = [];
        }
    }

    window.rowAuditTrails[rowIdx] = { user: cleanMod, hist: hist };

    if (hist.length === 0 && !cleanMod) {
        return `<input type="text" class="grid-readonly" id="mod_${rowIdx}" value="" tabindex="-1" readonly style="font-size: 11px; color: #64748b; background: transparent;">`;
    }

    const uniqueUsers = hist.length > 0 ? [...new Set(hist.map((h) => h.u || 'User'))] : [cleanMod];

    const firstUser = hist.length > 0 ? hist[0].u || cleanMod : cleanMod;
    const totalEdits = hist.length > 0 ? hist.length : 1;
    const otherUsersCount = Math.max(0, uniqueUsers.length - 1);

    let labelText = firstUser;
    if (otherUsersCount > 0) {
        labelText = `${firstUser} +${otherUsersCount}`;
    } else if (totalEdits > 1) {
        labelText = `${firstUser} (${totalEdits})`;
    }

    return `
    <div class="mod-cell-wrapper" id="mod_wrapper_${rowIdx}" onclick="showAuditModal(${rowIdx})" title="Click to view history">
      <span class="mod-tag clickable-mod-tag">${labelText} 🔍</span>
      <input type="hidden" id="mod_${rowIdx}" value="${cleanMod}">
    </div>
  `;
}

/* ==========================================================
   🟢 TIMESHEET DYNAMIC RE-LOGIN & AUDIO ALERT ON SESSION EXPIRY
   ========================================================== */
let pendingTimesheetActions = [];

function playTimesheetAlertSound() {
    const audio = document.getElementById('sessionAlertAudio');
    if (audio) {
        audio.currentTime = 0;
        audio.play().catch((err) => console.log('Audio play blocked:', err));
    }
}

function openTimesheetReLoginModal(resumeCallback) {
    let currentUsername = '';
    const latestUserStr = localStorage.getItem('timesheetUser');
    if (latestUserStr) {
        try {
            const uObj = JSON.parse(latestUserStr);
            currentUsername = (uObj.username || '').trim();
        } catch (e) {}
    }
    if (!currentUsername) {
        const lToken = localStorage.getItem('timesheetToken');
        if (lToken) {
            try {
                const payload = JSON.parse(atob(lToken.split('.')[1]));
                currentUsername = (payload.username || payload.user || '').trim();
            } catch (e) {}
        }
    }

    // 🟢 Username കണ്ടെത്താൻ കഴിഞ്ഞില്ലെങ്കിൽ കാലിയായ പോപ്പപ്പ് കാണിക്കാതെ ഉടൻ Logout ആക്കുന്നു
    if (!currentUsername) {
        return logout();
    }

    if (typeof resumeCallback === 'function') {
        pendingTimesheetActions.push(resumeCallback);
    }

    const modal = document.getElementById('reLoginModal');
    if (modal && modal.style.display === 'flex') return;

    playTimesheetAlertSound();

    const userInput = document.getElementById('reLoginUser');
    const passInput = document.getElementById('reLoginPass');
    const errDiv = document.getElementById('reLoginError');

    if (errDiv) errDiv.style.display = 'none';
    if (passInput) passInput.value = '';

    if (userInput) userInput.value = currentUsername;
    if (modal) modal.style.display = 'flex';

    setTimeout(() => {
        if (passInput) passInput.focus();
    }, 200);
}

function closeTimesheetReLoginModal() {
    const modal = document.getElementById('reLoginModal');
    if (modal) modal.style.display = 'none';
    pendingTimesheetActions = [];
}

async function executeReLoginAndResume() {
    const userInput = document.getElementById('reLoginUser');
    const passInput = document.getElementById('reLoginPass');
    const errDiv = document.getElementById('reLoginError');

    const username = userInput ? userInput.value.trim() : '';
    const password = passInput ? passInput.value.trim() : '';

    if (!password) {
        errDiv.innerText = 'Please enter your password';
        errDiv.style.display = 'block';
        if (passInput) passInput.focus();
        return;
    }

    errDiv.innerText = 'Verifying...';
    errDiv.style.color = '#0284c7';
    errDiv.style.display = 'block';

    try {
        const res = await fetch('/timesheet/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username: username, password: password }),
        });

        const data = await res.json();
        if (data.success && data.token) {
            localStorage.setItem('timesheetToken', data.token);
            token = data.token; // 🟢 FIX: Global memory-ilulla token-um udan thanne update cheyyunnu!
            if (data.user) {
                localStorage.setItem('timesheetUser', JSON.stringify(data.user));
            }
            localStorage.setItem('lastActive', String(Date.now()));

            const actionsToResume = pendingTimesheetActions.splice(0);
            closeTimesheetReLoginModal();

            // Toast message
            Swal.fire({
                toast: true,
                position: 'top-end',
                icon: 'success',
                title: 'Session Restored! Syncing pending saves...',
                showConfirmButton: false,
                timer: 2000,
            });

            setTimeout(async () => {
                await init();
                for (const fn of actionsToResume) {
                    try {
                        await fn();
                    } catch (e) {}
                }
                await flushRetryQueue();
            }, 300);
        } else {
            errDiv.style.color = '#ef4444';
            errDiv.innerText = data.message || 'Invalid Password!';
        }
    } catch (err) {
        errDiv.style.color = '#ef4444';
        errDiv.innerText = 'Connection error. Try again.';
    }
}
