// Number inputs-il mouse scroll vazhi value maarunnath thadayunnu
document.addEventListener(
    'wheel',
    function (e) {
        if (
            document.activeElement &&
            document.activeElement.type === 'number' &&
            document.activeElement.classList.contains('modal-input')
        ) {
            document.activeElement.blur();
        }
    },
    { passive: true },
);

// ? FONT & THEME LOGIC
function changeFont(fontName) {
    document.body.style.fontFamily = fontName;
    localStorage.setItem('erpFont', fontName);
}

function toggleHighlights() {
    const isOff = document.body.classList.contains('no-highlights');
    if (isOff) {
        document.body.classList.remove('no-highlights');
        localStorage.setItem('erpHighlights', 'on');
        showToast('Highlights Enabled', 'info');
    } else {
        document.body.classList.add('no-highlights');
        localStorage.setItem('erpHighlights', 'off');
        showToast('Highlights Disabled', 'info');
    }
}

function initSettings() {
    const savedTheme = localStorage.getItem('erpThemeMaster');
    if (savedTheme === 'dark') {
        document.body.classList.add('dark-mode');
        document.getElementById('themeIcon').innerText = 'light_mode';
    } else {
        document.body.classList.remove('dark-mode');
        document.getElementById('themeIcon').innerText = 'dark_mode';
    }

    const savedFont = localStorage.getItem('erpFont');
    if (savedFont) {
        document.body.style.fontFamily = savedFont;
        if (document.getElementById('fontSelector')) document.getElementById('fontSelector').value = savedFont;
    }
    if (localStorage.getItem('erpHighlights') === 'off') {
        document.body.classList.add('no-highlights');
    }
}

function toggleTheme() {
    const isDark = document.body.classList.contains('dark-mode');
    if (isDark) {
        document.body.classList.remove('dark-mode');
        localStorage.setItem('erpThemeMaster', 'light');
        document.getElementById('themeIcon').innerText = 'dark_mode';
    } else {
        document.body.classList.add('dark-mode');
        localStorage.setItem('erpThemeMaster', 'dark');
        document.getElementById('themeIcon').innerText = 'light_mode';
    }
}
initSettings();

// ? DATE FORMATTER (100% TIMEZONE SAFE)
const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function formatToDDMMMYYYY(dateStr) {
    if (!dateStr) return '';
    dateStr = String(dateStr).trim();

    // 1. If Already Formatted (e.g., 15-Sep-2025)
    if (/^\d{2}-[A-Za-z]{3}-\d{4}$/i.test(dateStr)) return dateStr;

    // 2. Direct from HTML <input type="date"> (Format: YYYY-MM-DD)
    if (/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
        let p = dateStr.split('-');
        let m = parseInt(p[1], 10) - 1;
        return `${p[2]}-${monthNames[m]}-${p[0]}`;
    }

    // 3. From Excel Paste or Other formats (DD-MM-YYYY, DD/MM/YYYY)
    let p = dateStr.split(/[\/\- \.]/);
    if (p.length === 3) {
        let d, m, y;

        if (p[0].length === 4) {
            // Format: YYYY/MM/DD
            y = p[0];
            m = p[1];
            d = p[2];
        } else {
            // Format: DD/MM/YYYY
            d = p[0];
            m = p[1];
            y = p[2];
        }

        d = String(d).padStart(2, '0');
        y = y.length === 2 ? '20' + y : y;

        let mInt;
        if (isNaN(m)) {
            // If month is string like 'Sep'
            mInt = monthNames.findIndex((mon) => mon.toLowerCase() === m.toLowerCase().substring(0, 3));
        } else {
            mInt = parseInt(m, 10) - 1;
        }

        if (mInt >= 0 && mInt <= 11) {
            return `${d}-${monthNames[mInt]}-${y}`;
        }
    }

    // Fallback
    return dateStr;
}

function convertToInputDate(val) {
    if (!val) return '';
    let p = String(val)
        .trim()
        .split(/[\/\- \.]/);
    if (p.length === 3) {
        let dy = p[0].padStart(2, '0');
        let moStr = p[1].substring(0, 3);
        let moMap = {
            Jan: '01',
            Feb: '02',
            Mar: '03',
            Apr: '04',
            May: '05',
            Jun: '06',
            Jul: '07',
            Aug: '08',
            Sep: '09',
            Oct: '10',
            Nov: '11',
            Dec: '12',
        };
        let mo = moMap[moStr] || String(p[1]).padStart(2, '0');
        let yr = p[2].length === 2 ? '20' + p[2] : p[2];
        return `${yr}-${mo}-${dy}`;
    }
    return '';
}

function parseDateStr(dStr) {
    if (!dStr) return null;
    const p = String(dStr)
        .trim()
        .split(/[\/\- \.]/);
    const mNames = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
    if (p.length === 3) {
        let d = parseInt(p[0]),
            m = mNames.indexOf(p[1].toUpperCase().substring(0, 3)),
            y = p[2].length === 2 ? 2000 + parseInt(p[2]) : parseInt(p[2]);
        if (!isNaN(d) && m !== -1 && !isNaN(y)) {
            // UTC noon aayi edukkunnu, timezone backlottu povan chance illa
            return new Date(Date.UTC(y, m, d, 12, 0, 0));
        }
    }
    return null;
}

// 🟢 Custom Chronological Date Sorting Plugin for DataTables
function isDateColumnHeader(h) {
    if (!h) return false;
    let colTypeObj = (cachedColTypes || []).find((c) => c.name === h);
    let cType = colTypeObj ? colTypeObj.type : 'varchar';
    let colHead = String(h).replace(/\s+/g, ' ').trim().toUpperCase();
    return (
        cType === 'date' ||
        colHead.includes('DATE') ||
        colHead.includes('EXPIRE') ||
        colHead.includes('EQUIPMENT REACHED') ||
        colHead === 'LAST WORKING DAY' ||
        colHead === 'WORK START'
    );
}

if ($.fn.dataTable && $.fn.dataTable.ext) {
    $.fn.dataTable.ext.type.order['date-custom-pre'] = function (d) {
        if (!d || String(d).trim() === '' || d === '-' || d === 'N/A') {
            return 0;
        }
        let parsed = parseDateStr(d);
        return parsed ? parsed.getTime() : 0;
    };

    $.fn.dataTable.ext.type.order['date-custom-asc'] = function (a, b) {
        if (a === 0 && b === 0) return 0;
        if (a === 0) return 1;
        if (b === 0) return -1;
        return a < b ? -1 : a > b ? 1 : 0;
    };

    $.fn.dataTable.ext.type.order['date-custom-desc'] = function (a, b) {
        if (a === 0 && b === 0) return 0;
        if (a === 0) return 1;
        if (b === 0) return -1;
        return a < b ? 1 : a > b ? -1 : 0;
    };
}

const FIXED_COLUMNS = [
    'EQUIPMENT REACHED AT SITE',
    'WORK START',
    'LAST WORKING DAY',
    'RELEASE DATE',
    'REPLACED DATE',
    'OD WRK END',
    'OLD DRIVER NAME',
    'OD MOB',
    'DAYS WORKED',
    'DRIVER STATUS REMARK',
];

let currentUser = JSON.parse(localStorage.getItem('erpUser'));
let token = localStorage.getItem('erpToken');
if (!token || !currentUser) window.location.replace('index.html');

// 🟢 BACK BUTTON FIX (BFCache Protection)
// Browser back button vazhiyo cache vazhiyo page vannal udan check cheyyum
window.addEventListener('pageshow', function (event) {
    if (event.persisted || !localStorage.getItem('erpToken')) {
        window.location.replace('index.html');
    }
});

document.getElementById('userInfoDisplay').innerText = currentUser ? currentUser.username : '';
if (currentUser.role === 'Super Admin') document.getElementById('btnAlerts').style.display = 'inline-flex';

function buildUserMenu() {
    const menu = document.getElementById('userDropdownMenu');
    if (currentUser.role === 'Super Admin') {
        menu.insertAdjacentHTML(
            'beforeend',
            `<a href="./admin/index.html" class="user-dropdown-item"><span class="material-icons" style="font-size:16px; color:var(--primary);">admin_panel_settings</span> Admin Console</a><a href="./log/index.html" class="user-dropdown-item"><span class="material-icons" style="font-size:16px; color:#14b8a6;">history</span> View Logs</a><button class="user-dropdown-item" onclick="runLegacyMigration()"><span class="material-icons" style="font-size:16px; color:#f59e0b;">sync_alt</span> Sync Legacy Logs</button><a href="./recycle_bin.html" class="user-dropdown-item"><span class="material-icons" style="font-size:16px; color:var(--danger);">delete_sweep</span> Recycle Bin</a><div class="user-dropdown-divider"></div>`,
        );
    }
    if (currentUser.role === 'Admin' || currentUser.role === 'Super Admin') {
        menu.insertAdjacentHTML(
            'beforeend',
            `<button class="user-dropdown-item" onclick="openSiteProjectsModal()"><span class="material-icons" style="font-size:16px; color:#8b5cf6;">work</span> Project Names</button>`,
        );
    }
    if (currentUser.role !== 'Viewer') {
        menu.insertAdjacentHTML(
            'beforeend',
            `<button class="user-dropdown-item" onclick="recalculateAllDaysWorked()"><span class="material-icons" style="font-size:16px; color:#0284c7;">calculate</span> Recalculate Days Worked</button><div class="user-dropdown-divider"></div>`,
        );
    }
    menu.insertAdjacentHTML(
        'beforeend',
        `<button class="user-dropdown-item" onclick="exportDatabaseAsPDF()"><span class="material-icons" style="font-size:16px; color:#dc2626;">picture_as_pdf</span> Export as PDF</button><div class="user-dropdown-divider"></div><button class="user-dropdown-item danger" onclick="performLogout()"><span class="material-icons" style="font-size:16px;">logout</span> Logout</button>`,
    );
}
buildUserMenu();

async function exportDatabaseAsPDF() {
    const menu = document.getElementById('userDropdownMenu');
    if (menu) menu.classList.remove('show');

    if (!erpDataTable) {
        showToast('Table data is not loaded yet!', 'warning');
        return;
    }

    if (!window.jspdf || !window.jspdf.jsPDF) {
        showToast('PDF library not loaded!', 'error');
        return;
    }

    Swal.fire({
        title: 'Generating PDF...',
        text: 'Please wait while we prepare your document',
        allowOutsideClick: false,
        allowEscapeKey: false,
        didOpen: () => Swal.showLoading(),
    });
    await new Promise((r) => setTimeout(r, 50));

    try {
        const visibleHeaders = [];
        const colIndices = [];
        erpDataTable.columns({ visible: true }).every(function (idx) {
            const title = $(this.header()).find('.col-title-text').text().trim() || $(this.header()).text().trim();
            visibleHeaders.push(title);
            colIndices.push(idx);
        });

        const tmpDiv = document.createElement('div');
        const cleanCellText = (val) => {
            if (val === null || val === undefined) return '';
            const str = String(val);
            if (!str.includes('<') && !str.includes('&')) return str.trim();
            tmpDiv.innerHTML = str;
            return (tmpDiv.textContent || tmpDiv.innerText || '').trim();
        };

        const visibleRows = [];
        erpDataTable.rows({ search: 'applied' }).every(function () {
            const rowData = this.data();
            visibleRows.push(colIndices.map((idx) => cleanCellText(rowData[idx])));
        });

        if (visibleRows.length === 0) {
            showToast('No visible rows to export!', 'warning');
            return;
        }

        const wrapColNames = new Set(['information received by', 'remark', 'remarks']);
        const statusColIdx = visibleHeaders.findIndex((h) => h.trim().toUpperCase() === 'STATUS');

        const { jsPDF } = window.jspdf;
        const margin = 12;
        const fontSize = 8.5;
        const headerFontSize = 9;
        const cellPadX = 10;
        const wrapMaxWidth = 145;

        // Measure exact fit-to-content widths
        const measureDoc = new jsPDF({
            orientation: 'landscape',
            unit: 'pt',
            format: [2000, 2000],
        });

        const colWidths = visibleHeaders.map((hdr, cIdx) => {
            measureDoc.setFont('helvetica', 'bold');
            measureDoc.setFontSize(headerFontSize);
            let maxW = measureDoc.getTextWidth(String(hdr).toUpperCase()) + cellPadX + 4;

            measureDoc.setFont('helvetica', 'normal');
            measureDoc.setFontSize(fontSize);
            for (let r = 0; r < visibleRows.length; r++) {
                const txt = String(visibleRows[r][cIdx] || '');
                if (!txt) continue;
                const lines = txt.split(/\r?\n/);
                for (const line of lines) {
                    const w = measureDoc.getTextWidth(line) + cellPadX;
                    if (w > maxW) maxW = w;
                }
            }

            const isWrapCol = wrapColNames.has(hdr.trim().toLowerCase());
            if (isWrapCol) {
                return Math.min(wrapMaxWidth, Math.max(85, Math.ceil(maxW)));
            }
            return Math.max(42, Math.ceil(maxW));
        });

        const maxPdfDim = 14000;
        const totalTableWidth = colWidths.reduce((a, b) => a + b, 0);
        const pageWidth = Math.min(maxPdfDim, totalTableWidth + margin * 2);

        const columnStyles = {};
        visibleHeaders.forEach((hdr, idx) => {
            const isWrapCol = wrapColNames.has(hdr.trim().toLowerCase());
            columnStyles[idx] = {
                cellWidth: colWidths[idx],
                overflow: isWrapCol ? 'linebreak' : 'visible',
                halign: 'left',
            };
        });

        const buildTableConfig = () => ({
            head: [visibleHeaders.map((h) => h.toUpperCase())],
            body: visibleRows,
            startY: margin,
            margin: { top: margin, right: margin, bottom: margin, left: margin },
            tableWidth: totalTableWidth,
            theme: 'grid',
            pageBreak: 'auto',
            rowPageBreak: 'avoid',
            showHead: 'everyPage',
            styles: {
                font: 'helvetica',
                fontSize: fontSize,
                cellPadding: { top: 4, right: 5, bottom: 4, left: 5 },
                textColor: [15, 23, 42],
                lineColor: [203, 213, 225],
                lineWidth: 0.5,
                valign: 'middle',
            },
            headStyles: {
                fillColor: [0, 176, 240],
                textColor: [255, 255, 255],
                fontStyle: 'bold',
                fontSize: headerFontSize,
                halign: 'center',
                valign: 'middle',
            },
            columnStyles,
            didParseCell: function (data) {
                if (data.section === 'body' && statusColIdx !== -1) {
                    const st = String(visibleRows[data.row.index]?.[statusColIdx] || '')
                        .trim()
                        .toLowerCase();
                    if (st === 'replaced') {
                        data.cell.styles.fillColor = [255, 229, 204];
                    } else if (st === 'released') {
                        data.cell.styles.fillColor = [255, 204, 204];
                    }
                }
            },
        });

        // Dry-run within 14000pt limit to check if it fits on 1 page or needs clean pagination
        const dryDoc = new jsPDF({
            orientation: pageWidth >= maxPdfDim ? 'landscape' : 'portrait',
            unit: 'pt',
            format: [Math.max(pageWidth, 500), maxPdfDim],
        });
        dryDoc.autoTable(buildTableConfig());
        const totalPages = dryDoc.internal.getNumberOfPages();
        const finalY = dryDoc.lastAutoTable.finalY || margin + 100;
        const pageHeight = totalPages > 1 ? maxPdfDim : Math.min(maxPdfDim, Math.ceil(finalY + margin));

        const finalDoc = new jsPDF({
            orientation: pageWidth >= pageHeight ? 'landscape' : 'portrait',
            unit: 'pt',
            format: [pageWidth, pageHeight],
        });
        finalDoc.autoTable(buildTableConfig());

        finalDoc.save(`Master_Data_Base_${new Date().toLocaleDateString('en-CA')}.pdf`);
        Swal.close();
        showToast('PDF Downloaded Successfully!', 'success');
    } catch (err) {
        console.error('PDF Export Error:', err);
        Swal.close();
        showToast('Failed to export PDF', 'error');
    }
}

function performLogout(isAuto = false) {
    clearTimeout(inactivityTimeout);
    if (isAuto) {
        localStorage.removeItem('erpUser');
        localStorage.removeItem('erpToken');
        Swal.fire({
            title: 'Session Expired',
            text: 'You have been logged out due to 60 minutes of inactivity.',
            icon: 'warning',
            confirmButtonText: 'Login Again',
            allowOutsideClick: false,
            allowEscapeKey: false,
        }).then(() => clearSession());
    } else clearSession();
}

function clearSession() {
    localStorage.removeItem('erpUser');
    localStorage.removeItem('erpToken');
    window.location.href = 'index.html';
}

let inactivityTimeout;
function resetInactivityTimer() {
    clearTimeout(inactivityTimeout);
    inactivityTimeout = setTimeout(() => performLogout(true), 60 * 60 * 1000);
}
['mousemove', 'keydown', 'scroll', 'click', 'touchstart'].forEach((evt) =>
    document.addEventListener(evt, resetInactivityTimer, true),
);
resetInactivityTimer();

window.addEventListener('beforeunload', function (e) {
    if (saveQueue.length > 0 || isBatchAlertActive) {
        if (saveQueue.length > 0) {
            clearTimeout(editDebounceTimer);
            processQueue();
        }

        const confirmationMessage = isBatchAlertActive
            ? 'Batch Telegram Alert timer is still running! Please stop the timer before leaving.'
            : 'Data is saving in background. Leave site?';
        e.returnValue = confirmationMessage;
        return confirmationMessage;
    }
});

function toggleActiveUsersMenu(event) {
    event.stopPropagation();
    const activeMenu = document.getElementById('activeUsersDropdown');
    const userMenu = document.getElementById('userDropdownMenu');
    if (userMenu) userMenu.classList.remove('show');
    if (activeMenu) activeMenu.classList.toggle('show');
}

function toggleUserMenu(event) {
    event.stopPropagation();
    const activeMenu = document.getElementById('activeUsersDropdown');
    if (activeMenu) activeMenu.classList.remove('show');
    document.getElementById('userDropdownMenu').classList.toggle('show');
}

function toggleMobileTools(event) {
    event.stopPropagation();
    document.querySelector('.dt-buttons').classList.toggle('show');
}

document.addEventListener('click', function (event) {
    const userMenu = document.getElementById('userDropdownMenu');
    if (userMenu && !event.target.closest('.user-dropdown-container')) userMenu.classList.remove('show');
    const activeMenu = document.getElementById('activeUsersDropdown');
    if (activeMenu && !event.target.closest('.active-users-dropdown-wrap')) activeMenu.classList.remove('show');
    const toolsMenu = document.querySelector('.dt-buttons');
    if (toolsMenu && window.innerWidth <= 768 && !event.target.closest('.ribbon-left'))
        toolsMenu.classList.remove('show');
    $('#headerContextMenu').fadeOut(100);
    $('#driverContextMenu').fadeOut(100);
    $('#rowContextMenu').fadeOut(100);
    if (!$(event.target).closest('#excelFilterMenu').length && !$(event.target).hasClass('filter-icon'))
        $('#excelFilterMenu').hide();
});

let erpDataTable = null,
    cachedHeaders = [],
    cachedAlignments = [],
    cachedColTypes = [],
    cachedColWidths = [];

let DYNAMIC_COMPANIES = ['Haka', 'Aljoda', 'Masar Wheels', 'We1'];
let globalNextSN = 1,
    saveQueue = [],
    isProcessingQueue = false,
    editDebounceTimer = null,
    activeFilters = {},
    currentFilterColName = '';
let globalLockedCols = [],
    lastDataHash = '',
    undoStack = [],
    redoStack = [];
let contextColName = '',
    contextColIdx = -1,
    contextDriverDbId = null,
    contextRowDbId = null,
    contextDriverPlate = '',
    contextDriverName = '',
    contextDriverMob = '',
    contextDriverStart = '',
    contextDriverIqamaNo = '',
    contextDriverIqamaExp = '',
    contextDriverLicenceExp = '',
    contextDriverNationality = '';

let globalSearchMode = 'general';

function updateUndoRedoUI() {
    $('.dt-undo-btn').prop('disabled', undoStack.length === 0);
    $('.dt-redo-btn').prop('disabled', redoStack.length === 0);
}

document.addEventListener('keydown', function (e) {
    let isInputActive = $(document.activeElement).is('input, textarea, select');
    if (e.ctrlKey && e.key.toLowerCase() === 'z' && !isInputActive) {
        e.preventDefault();
        performUndo();
    }
    if (e.ctrlKey && e.key.toLowerCase() === 'y' && !isInputActive) {
        e.preventDefault();
        performRedo();
    }
});

function showToast(msg, color) {
    const t = document.getElementById('toastMsg');
    t.innerText = msg;
    t.style.background = color === 'error' ? '#ef4444' : color === 'info' ? '#0ea5e9' : '#10b981';
    t.style.display = 'block';
    setTimeout(() => (t.style.display = 'none'), 3000);
}

function updateSyncUI(state) {
    const el = document.getElementById('syncStatus');
    if (state === 'saving') {
        el.style.color = '#d97706';
        el.style.background = '#fffbeb';
        el.style.borderColor = '#fde68a';
        el.innerHTML = `<span class="material-icons" style="font-size: 14px; animation: spin 2s linear infinite;">sync</span> Saving (${saveQueue.length})`;
    } else if (state === 'live') {
        el.style.color = '#059669';
        el.style.background = '#ecfdf5';
        el.style.borderColor = '#a7f3d0';
        el.innerHTML = `<span class="material-icons" style="font-size: 14px;">cloud_done</span> Up to date`;
    } else if (state === 'error') {
        el.style.color = '#dc2626';
        el.style.background = '#fef2f2';
        el.style.borderColor = '#fecaca';
        el.innerHTML = `<span class="material-icons" style="font-size: 14px;">error</span> Sync Error`;
    }
}

function formatPlateNumber(val) {
    if (!val) return '';
    let p = val.toString().toUpperCase().trim(),
        raw = p.replace(/\s+/g, ''),
        jMatch = raw.match(/^J(\d+)$/);
    if (jMatch) return 'J' + jMatch[1];
    let normalMatch = raw.match(/^(\d+)([A-Z]+)$/);
    if (normalMatch) return normalMatch[1] + ' ' + normalMatch[2];
    return p.replace(/\s+/g, ' ');
}

// 🟢 Title Case Formatter for Driver Name, Owner Name, Nationality, Remarks & Notes
function isPersonNameColumn(colName) {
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

    // Preserve line breaks (\n) while converting every word to Title Case
    return str
        .split('\n')
        .map((line) =>
            line
                .trim()
                .replace(/\s+/g, ' ')
                .split(' ')
                .map((word) => {
                    if (!word) return '';
                    return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
                })
                .join(' '),
        )
        .join('\n');
}

async function fetchData(isSilent = false) {
    if (!isSilent) document.getElementById('loader').style.display = 'flex';
    $('#excelFilterMenu').hide();

    try {
        const res = await fetch('/api/get-master-data', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${token}`,
            },
        });
        if (res.status === 401 || res.status === 403) return performLogout();
        const data = await res.json();
        if (data.success && data.version) {
            currentDbVersionSignature = data.version;
        }
        if (
            !data.success &&
            data.message &&
            (data.message.includes('Access Denied') ||
                data.message.toLowerCase().includes('invalid') ||
                data.message.toLowerCase().includes('expired'))
        )
            return performLogout();

        globalNextSN = data.nextSN || globalNextSN;

        let currentHash =
            JSON.stringify(data.lockedCols) +
            JSON.stringify(data.alignments) +
            JSON.stringify(data.colTypes) +
            JSON.stringify(data.colWidths);

        if (isSilent) {
            if (currentHash !== lastDataHash || JSON.stringify(data.headers) !== JSON.stringify(serverHeaders)) {
                lastDataHash = currentHash;
                renderTable(data, true);
            } else {
                updateTableDataSmoothly(data.rows);
                updateSyncUI('live');
            }
            return;
        }

        lastDataHash = currentHash;
        renderTable(data, false);
    } catch (e) {
        console.error('Fetch Data Error:', e);
        showToast('Connection failed', 'error');
    }
}

let currentDbVersionSignature = null;
let previousActiveUsersList = [];
let isVersionPollInFlight = false;

// 🟢 LIVE POLLING: 4 seconds-il version-um active users-um sync cheyyunnu
setInterval(async () => {
    if (isVersionPollInFlight || document.visibilityState !== 'visible' || isProcessingQueue) {
        return;
    }
    isVersionPollInFlight = true;
    try {
        const res = await fetch('/api/master-data-version', {
            headers: { Authorization: `Bearer ${token}` },
        });
        const data = await res.json();

        if (data.success) {
            // 🟢 Live Active User Badge Update & Sound Alert Logic
            if (data.activeUsers && Array.isArray(data.activeUsers)) {
                if (previousActiveUsersList.length > 0) {
                    let newlyJoinedUsers = data.activeUsers.filter(
                        (u) => !previousActiveUsersList.includes(u) && u !== currentUser.username,
                    );

                    if (newlyJoinedUsers.length > 0) {
                        playUserJoinedSound();
                        showToast(`👤 ${newlyJoinedUsers.join(', ')} joined online!`, 'info');
                    }
                }

                previousActiveUsersList = [...data.activeUsers];

                if (typeof updateActiveUsersUI === 'function') {
                    updateActiveUsersUI(data.activeUsers);
                }
            }

            if (
                data.version &&
                $('.modal-overlay:visible').length === 0 &&
                $('#excelFilterMenu').css('display') === 'none'
            ) {
                if (currentDbVersionSignature === null) {
                    currentDbVersionSignature = data.version;
                } else if (currentDbVersionSignature !== data.version) {
                    currentDbVersionSignature = data.version;
                    await fetchData(true);
                }
            }
        }
    } catch (e) {
        console.warn('Version check silent bypass:', e);
    } finally {
        isVersionPollInFlight = false;
    }
}, 60000); // Calm 60s heartbeat (activeUsers + SSE reconnect safety net)

// Fast in-memory dbId -> DataTables rowIndex map (zero DOM scan, safe at 10k+ rows)
function buildDbIdRowIndexMap() {
    const map = new Map();
    if (!erpDataTable) return map;
    erpDataTable.rows().every(function () {
        const d = this.data();
        const dbId = d && d._dbId ? String(d._dbId) : null;
        if (dbId) map.set(dbId, this.index());
    });
    return map;
}

function findHeaderColIndex(colName) {
    if (!colName || !Array.isArray(cachedHeaders)) return -1;
    let idx = cachedHeaders.indexOf(colName);
    if (idx !== -1) return idx;
    const targetNorm = String(colName)
        .replace(/[^A-Z0-9]/gi, '')
        .toUpperCase();
    return cachedHeaders.findIndex(
        (h) =>
            String(h)
                .replace(/[^A-Z0-9]/gi, '')
                .toUpperCase() === targetNorm,
    );
}

// 🟢 ZERO-LOAD CELL-LEVEL DELTA UPDATE (no full fetch, no freeze)
function applyLiveCellDeltas(cells) {
    if (!erpDataTable || !Array.isArray(cells) || cells.length === 0) return;

    const editingCell = $('.edit-input').closest('td');
    const editingDbId = editingCell.length ? String(editingCell.closest('tr').attr('data-sheetrow') || '') : '';
    const editingCol = editingCell.length ? String(editingCell.attr('data-colname') || '') : '';
    const queuedKeys = new Set(saveQueue.map((q) => `${String(q.dbId)}::${q.colName}`));

    const rowMap = buildDbIdRowIndexMap();
    const cellsToFlash = [];
    let hasMissingRow = false;
    let changedCount = 0;

    for (const c of cells) {
        const dbId = String(c.dbId || '');
        const colIdx = findHeaderColIndex(c.colName);
        if (!dbId || colIdx === -1) continue;

        const actualColName = cachedHeaders[colIdx];
        // Never overwrite the exact cell this user is currently typing in or has queued
        if (dbId === editingDbId && actualColName === editingCol) continue;
        if (queuedKeys.has(`${dbId}::${actualColName}`)) continue;

        const rowIdx = rowMap.get(dbId);
        if (rowIdx === undefined) {
            hasMissingRow = true;
            continue;
        }

        const dtCell = erpDataTable.cell(rowIdx, colIdx);
        const oldVal = dtCell.data();
        const newVal = c.newValue !== undefined && c.newValue !== null ? String(c.newValue) : '';
        if (String(oldVal ?? '') === newVal) continue;

        dtCell.data(newVal);
        changedCount++;

        const tdNode = dtCell.node();
        if (tdNode) cellsToFlash.push(tdNode);
    }

    if (changedCount > 0) {
        erpDataTable.draw(false);
        cellsToFlash.forEach((td) => {
            const $td = $(td);
            $td.css({ transition: 'background-color 0.25s ease', 'background-color': '#bbf7d0' });
            setTimeout(() => $td.css('background-color', ''), 1200);
        });
    }

    if (hasMissingRow && !isProcessingQueue && $('.modal-overlay:visible').length === 0) {
        clearTimeout(liveHubRefreshTimer);
        liveHubRefreshTimer = setTimeout(() => fetchData(true), 600);
    }
}

function applyLiveRowDelete(dbId) {
    if (!erpDataTable || !dbId) return;
    const rowMap = buildDbIdRowIndexMap();
    const rowIdx = rowMap.get(String(dbId));
    if (rowIdx === undefined) return;
    erpDataTable.row(rowIdx).remove().draw(false);
}

// 🟢 INSTANT LIVE HUB (SSE) — Shared 1 connection even with 10+ tabs open
let liveHubRefreshTimer = null;
function initMasterDbLiveHub() {
    if (!window.LiveHub || typeof window.LiveHub.subscribe !== 'function') return;
    window.LiveHub.subscribe('master_db', (event) => {
        if (!event || !event.action) return;

        if (event.action === 'cells_updated' && Array.isArray(event.cells)) {
            applyLiveCellDeltas(event.cells);
            return;
        }

        if (event.action === 'row_deleted' && event.id) {
            applyLiveRowDelete(event.id);
            return;
        }

        // For row_added / rows_added / headers_updated / driver_updated: debounced silent sync
        if (event.action === 'row_added') {
            if (event.sn && event.sn >= globalNextSN) globalNextSN = event.sn + 1;
            const role = currentUser?.role || '';
            const isGlobalViewer = ['Admin', 'Super Admin', 'Viewer'].includes(role);
            if (!isGlobalViewer && event.site && currentUser?.site) {
                if (String(event.site).trim().toLowerCase() !== String(currentUser.site).trim().toLowerCase()) {
                    return; // Row belongs to another site — skip wasted refresh
                }
            }
        }

        if (document.visibilityState !== 'visible') return;
        clearTimeout(liveHubRefreshTimer);
        liveHubRefreshTimer = setTimeout(() => {
            if (!isProcessingQueue && $('.edit-input').length === 0 && $('.modal-overlay:visible').length === 0) {
                fetchData(true);
            }
        }, 500);
    });
}
initMasterDbLiveHub();

fetchData();

// 🟢 Instant Silent Refresh (Preserves Active Filters, Search & Custom Views)
async function fetchMasterDataInstant() {
    try {
        // 1. Nilavile search value-um custom column filters-um save cheythu vekkunnu
        const preservedSearchText = $('.dataTables_filter input').val() || '';
        const preservedSearchMode = $('#searchModeSelector').val() || globalSearchMode;
        const preservedFilters = { ...activeFilters }; // Clone active filters

        const res = await fetch('/api/get-master-data', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${token}`,
            },
        });
        if (res.status === 401 || res.status === 403) return performLogout();
        const data = await res.json();

        if (data.success) {
            globalNextSN = data.nextSN || globalNextSN;
            lastDataHash =
                JSON.stringify(data.lockedCols) +
                JSON.stringify(data.alignments) +
                JSON.stringify(data.colTypes) +
                JSON.stringify(data.colWidths);

            // 2. Table fresh aayi render cheyyunnu
            renderTable(data);

            // 3. Saved filters & search thirike apply cheyyunnu
            activeFilters = preservedFilters;
            globalSearchMode = preservedSearchMode;

            // Filter icons update cheyyunnu
            for (let colName in activeFilters) {
                if (activeFilters[colName] && activeFilters[colName].length > 0) {
                    let targetTh = $('#erpTable th').filter(function () {
                        return $(this).find('.col-title-text').text().trim() === colName;
                    });
                    if (targetTh.length > 0) {
                        targetTh.find('.filter-icon').addClass('filter-active').text('filter_alt');
                    }
                }
            }

            // Search box-il text thirike set cheyyunnu
            if ($('.dataTables_filter input').length) {
                $('.dataTables_filter input').val(preservedSearchText);
                if ($('#searchModeSelector').length) {
                    $('#searchModeSelector').val(preservedSearchMode);
                }
            }

            // 4. DataTables filter trigger cheyyunnu (Puthiya row match aavanenkil ithil kerivarum)
            if (erpDataTable) {
                erpDataTable.columns().search('');
                let getColIdxByMatch = (aliases) => {
                    return cachedHeaders.findIndex((h) => {
                        const norm = h.replace(/[^A-Z0-9]/gi, '').toUpperCase();
                        return aliases.some((a) => norm.includes(a.replace(/[^A-Z0-9]/gi, '').toUpperCase()));
                    });
                };

                if (preservedSearchMode === 'general') {
                    erpDataTable.search(preservedSearchText).draw();
                } else {
                    erpDataTable.search('');
                    let targetColIdx = -1;
                    if (preservedSearchMode === 'plate') targetColIdx = getColIdxByMatch(['PLATENUMBER', 'PLATENO']);
                    else if (preservedSearchMode === 'iqama')
                        targetColIdx = getColIdxByMatch(['IQAMANUMBER', 'IQAMANO']);
                    else if (preservedSearchMode === 'driver') targetColIdx = getColIdxByMatch(['DRIVERNAME']);
                    else if (preservedSearchMode === 'driver_mob')
                        targetColIdx = getColIdxByMatch(['MOBILE', 'DRIVERMOBILE']);
                    else if (preservedSearchMode === 'owner') targetColIdx = getColIdxByMatch(['OWNERNAME', 'OWNER']);
                    else if (preservedSearchMode === 'owner_mob')
                        targetColIdx = getColIdxByMatch(['OWNERNUMBER', 'OWNERMOBILE', 'MOBILEOWNER']);

                    if (targetColIdx !== -1) {
                        erpDataTable.column(targetColIdx).search(preservedSearchText).draw();
                    } else {
                        erpDataTable.search(preservedSearchText).draw();
                    }
                }
            }

            updateSyncUI('live');
        }
    } catch (e) {
        console.error('Instant Sync Error with Filters:', e);
    }
}

let _liveColIdxMap = {};
let _liveVisibleCols = [];
let _cachedColWraps = {};
let _cachedTodayMs = 0;
let _cachedStatusIdx = -1;

function rebuildLiveColCache(api) {
    const dt = api || erpDataTable;
    _liveColIdxMap = {};
    _liveVisibleCols = [];
    _cachedColWraps = JSON.parse(localStorage.getItem('erpColWraps') || '{}');
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    _cachedTodayMs = today.getTime();
    _cachedStatusIdx = -1;

    if (!dt) {
        cachedHeaders.forEach((h, i) => {
            _liveColIdxMap[h] = i;
            if (String(h).trim().toLowerCase() === 'status') _cachedStatusIdx = i;
        });
        return;
    }

    dt.columns().every(function (idx) {
        const hdr = this.header();
        const titleEl = hdr ? hdr.querySelector('.col-title-text') : null;
        const colName = titleEl ? titleEl.textContent.trim() : hdr ? hdr.textContent.trim() : cachedHeaders[idx] || '';
        if (colName) _liveColIdxMap[colName] = idx;

        const colHead = String(colName).replace(/\s+/g, ' ').trim().toUpperCase();
        if (colHead === 'STATUS') _cachedStatusIdx = idx;

        if (this.visible()) {
            const isAlertCol =
                colHead.includes('IQAMA EXPIRE') ||
                colHead.includes('LICENSE EXPIRE') ||
                colHead.includes('LICENCE EXPIRE') ||
                colHead.includes('EQ INSURAN') ||
                colHead.includes('FAHS MVPI');
            const isReleaseCol =
                colHead === 'RELEASE DATE' ||
                colHead === 'RELEASED DATE' ||
                colHead.includes('RELEASE DATE') ||
                colHead.includes('RELEASED DATE');
            _liveVisibleCols.push({
                dataIdx: idx,
                colName,
                colHead,
                isAlertCol,
                isReleaseCol,
            });
        }
    });
}

function getLiveColIdxByName(colName) {
    if (_liveColIdxMap[colName] !== undefined) return _liveColIdxMap[colName];
    return cachedHeaders.indexOf(colName);
}

function getWorstExpiryDiffDays(rawVal, todayMs) {
    if (!rawVal) return null;
    const lines = String(rawVal).split(/\r?\n/);
    let worstDiff = null;
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i].trim();
        if (!line) continue;
        const parsedDateStr = convertToInputDate(line);
        if (!parsedDateStr) continue;
        const expDate = new Date(`${parsedDateStr}T00:00:00`);
        if (isNaN(expDate.getTime())) continue;
        expDate.setHours(0, 0, 0, 0);
        const diffDays = Math.ceil((expDate.getTime() - todayMs) / 86400000);
        if (worstDiff === null || diffDays < worstDiff) {
            worstDiff = diffDays;
        }
    }
    return worstDiff;
}

const pinnedVisibleDbIds = new Set();

$.fn.dataTable.ext.search.push(function (settings, searchData, index, rowData, counter) {
    const rowDbId = rowData && rowData._dbId ? String(rowData._dbId) : null;
    if (rowDbId && pinnedVisibleDbIds.has(rowDbId)) return true;

    for (let colName in activeFilters) {
        let allowedValues = activeFilters[colName];
        if (!allowedValues || allowedValues.length === 0) continue;
        let cIdx = getLiveColIdxByName(colName);
        if (cIdx === -1) continue;

        // --- COLOR FILTER LOGIC ---
        let colorFilterVal = allowedValues.find((v) => String(v).startsWith('__COLOR_'));
        if (colorFilterVal) {
            let statusIdx =
                _cachedStatusIdx !== -1
                    ? _cachedStatusIdx
                    : cachedHeaders.findIndex((h) => String(h).toUpperCase().trim() === 'STATUS');
            let statusVal = statusIdx !== -1 ? String(rowData[statusIdx]).trim().toLowerCase() : '';
            let cellColor = '__COLOR_NONE__';

            if (statusVal === 'running') {
                let todayMs = _cachedTodayMs;
                if (!todayMs) {
                    let t = new Date();
                    t.setHours(0, 0, 0, 0);
                    todayMs = t.getTime();
                }
                let diffDays = getWorstExpiryDiffDays(rowData[cIdx], todayMs);
                if (diffDays !== null) {
                    if (diffDays < 0) cellColor = '__COLOR_EXPIRED__';
                    else if (diffDays <= 15) cellColor = '__COLOR_15_DAYS__';
                    else if (diffDays <= 30) cellColor = '__COLOR_30_DAYS__';
                }
            }
            if (colorFilterVal !== cellColor) return false;
            continue;
        }
        // --- END COLOR FILTER LOGIC ---

        let cellVal = cleanCellText(rowData[cIdx]);
        if (!allowedValues.includes(cellVal)) return false;
    }
    return true;
});

let isQuickEditMode = false;

function toggleQuickEditMode() {
    isQuickEditMode = !isQuickEditMode;
    const btn = $('.quick-edit-btn');

    if (isQuickEditMode) {
        btn.addClass('active-green');
        showToast('Quick Edit Mode ON (Single tap to edit)', 'success');
    } else {
        btn.removeClass('active-green');
        showToast('Quick Edit Mode OFF (Double click to edit)', 'info');
    }
}

let currentDriverModalMode = 'handover';
function setDriverMode(mode) {
    currentDriverModalMode = mode;
    const activeStyle = {
        background: 'white',
        color: '#0f172a',
        'box-shadow': '0 1px 3px rgba(0,0,0,0.1)',
    };
    const inactiveStyle = {
        background: 'transparent',
        color: '#64748b',
        'box-shadow': 'none',
    };

    $('#tabHandover').css(mode === 'handover' ? activeStyle : inactiveStyle);
    $('#tabCurrentUpdate').css(mode === 'current_update' ? activeStyle : inactiveStyle);
    $('#tabPastLog').css(mode === 'past' ? activeStyle : inactiveStyle);

    const splitPair = (val, stripNum = false) => {
        const parts = String(val || '').split(/\r?\n/);
        const clean = (s) =>
            stripNum
                ? String(s || '')
                      .replace(/^\d+\.\s*/, '')
                      .trim()
                : String(s || '').trim();
        return [clean(parts[0] || ''), clean(parts[1] || '')];
    };

    if (mode === 'handover') {
        $('#formHandoverMode').show();
        $('#formCurrentUpdateMode').hide();
        $('#formPastMode').hide();
        $('#handoverStartDateBlock').show();
        $('#pastLogDates').hide();
        $('#documentsBlock').show();
        $('#dualDriverToggleWrap').show();
        toggleDualDriverSection(false);
        $('#lblDriverName').text('New Driver Name');
        $('#lblDriverStart').text('New Driver Start Date').css('color', 'var(--success)');
        $('#btnSaveDriverAction')
            .text('Save & Change Driver')
            .removeClass('btn-primary')
            .removeClass('btn-info')
            .addClass('btn-success')
            .css('background', '')
            .css('color', '');

        $('#drvUpdateNewName').val('');
        $('#drvUpdateNewMob').val('');
        $('#drvUpdateNewStart').val('');
        $('#drvUpdateIqamaNo').val('');
        $('#drvUpdateIqamaExp').val('');
        $('#drvUpdateLicenceExp').val('');
        $('#drvUpdateNationality').val('');
    } else if (mode === 'current_update') {
        $('#formHandoverMode').hide();
        $('#formCurrentUpdateMode').show();
        $('#formPastMode').hide();
        $('#handoverStartDateBlock').show();
        $('#pastLogDates').hide();
        $('#documentsBlock').show();
        $('#dualDriverToggleWrap').show();
        $('#lblDriverName').text('Current Driver Name (Edit)');
        $('#lblDriverStart').text('Current Driver Start Date (Edit)').css('color', 'var(--primary)');
        $('#btnSaveDriverAction')
            .text('Update Current Details')
            .removeClass('btn-success')
            .removeClass('btn-primary')
            .css('background', 'var(--primary)')
            .css('color', 'white');

        const [d1Name, d2Name] = splitPair(contextDriverName, true);
        const [d1Mob, d2Mob] = splitPair(contextDriverMob);
        const [d1Iqama, d2Iqama] = splitPair(contextDriverIqamaNo);
        const [d1IqamaExp, d2IqamaExp] = splitPair(contextDriverIqamaExp);
        const [d1LicExp, d2LicExp] = splitPair(contextDriverLicenceExp);
        const [d1Nat, d2Nat] = splitPair(contextDriverNationality);

        $('#drvUpdateNewName').val(d1Name);
        $('#drvUpdateNewMob').val(d1Mob);
        if (contextDriverStart && contextDriverStart !== 'IDK') {
            $('#drvUpdateNewStart').val(convertToInputDate(contextDriverStart));
        } else {
            $('#drvUpdateNewStart').val('');
        }
        $('#drvUpdateIqamaNo').val(d1Iqama);
        $('#drvUpdateIqamaExp').val(convertToInputDate(d1IqamaExp));
        $('#drvUpdateLicenceExp').val(convertToInputDate(d1LicExp));
        $('#drvUpdateNationality').val(d1Nat);

        const hasDual = Boolean(d2Name || d2Mob || d2Iqama || d2IqamaExp || d2LicExp);
        toggleDualDriverSection(hasDual);
        if (hasDual) {
            $('#drv2Name').val(d2Name);
            $('#drv2Mob').val(d2Mob);
            $('#drv2IqamaNo').val(d2Iqama);
            $('#drv2IqamaExp').val(convertToInputDate(d2IqamaExp));
            $('#drv2LicenceExp').val(convertToInputDate(d2LicExp));
            $('#drv2Nationality').val(d2Nat);
        }
    } else {
        $('#formHandoverMode').hide();
        $('#formCurrentUpdateMode').hide();
        $('#formPastMode').show();
        $('#handoverStartDateBlock').hide();
        $('#pastLogDates').show();
        $('#documentsBlock').hide();
        $('#dualDriverToggleWrap').hide();
        toggleDualDriverSection(false);
        $('#lblDriverName').text('Driver Name');
        $('#btnSaveDriverAction')
            .text('Add to History')
            .removeClass('btn-success')
            .removeClass('btn-info')
            .addClass('btn-primary')
            .css('background', '')
            .css('color', '');
    }
}

function toggleDualDriverSection(forceState) {
    const sec = $('#dualDriverSection');
    const show = typeof forceState === 'boolean' ? forceState : !sec.is(':visible');
    if (show) {
        sec.slideDown(150);
        $('#btnToggleDualDriver').hide();
    } else {
        sec.slideUp(150);
        $('#btnToggleDualDriver').show();
        $('#drv2Name, #drv2Mob, #drv2IqamaNo, #drv2IqamaExp, #drv2LicenceExp, #drv2Nationality').val('');
    }
}

function combineDualDriverFields() {
    const d1Name = formatPersonName($('#drvUpdateNewName').val().trim());
    const d1Mob = $('#drvUpdateNewMob').val().trim();
    const d1IqamaNo = $('#drvUpdateIqamaNo').val().trim();
    const d1IqamaExp = $('#drvUpdateIqamaExp').val() ? formatToDDMMMYYYY($('#drvUpdateIqamaExp').val()) : '';
    const d1LicExp = $('#drvUpdateLicenceExp').val() ? formatToDDMMMYYYY($('#drvUpdateLicenceExp').val()) : '';
    const d1Nat = formatPersonName($('#drvUpdateNationality').val().trim());

    const isDual = $('#dualDriverSection').is(':visible');
    const d2Name = isDual ? formatPersonName($('#drv2Name').val().trim()) : '';
    const d2Mob = isDual ? $('#drv2Mob').val().trim() : '';
    const d2IqamaNo = isDual ? $('#drv2IqamaNo').val().trim() : '';
    const d2IqamaExp = isDual && $('#drv2IqamaExp').val() ? formatToDDMMMYYYY($('#drv2IqamaExp').val()) : '';
    const d2LicExp = isDual && $('#drv2LicenceExp').val() ? formatToDDMMMYYYY($('#drv2LicenceExp').val()) : '';
    const d2Nat = isDual ? formatPersonName($('#drv2Nationality').val().trim()) : '';

    const hasSecond = Boolean(d2Name || d2Mob || d2IqamaNo || d2IqamaExp || d2LicExp);
    const joinLines = (a, b) => (hasSecond ? `${a || ''}\n${b || ''}`.trimEnd() : a);

    return {
        name:
            hasSecond && d1Name && d2Name
                ? `1. ${d1Name}\n2. ${d2Name}`
                : hasSecond && d2Name
                  ? `1. ${d1Name}\n2. ${d2Name}`
                  : d1Name,
        mob: joinLines(d1Mob, d2Mob),
        iqamaNo: joinLines(d1IqamaNo, d2IqamaNo),
        iqamaExp: joinLines(d1IqamaExp, d2IqamaExp),
        licenceExp: joinLines(d1LicExp, d2LicExp),
        nationality: joinLines(d1Nat, d2Nat),
    };
}

function reuseDriverDetails(name, mobile) {
    $('#drvUpdateNewName').val(name);
    $('#drvUpdateNewMob').val(mobile);
    showToast('Details copied!', 'info');
}

function handleDriverAction(action) {
    if (action === 'update') {
        if (currentUser.role === 'Viewer') return showToast('Super Admin / Admin Only', 'error');
        setDriverMode('handover');
        $('#drvUpdatePlateDisplay').text('Plate: ' + contextDriverPlate);
        $('#drvUpdateCurrentName').text(contextDriverName || 'N/A');
        $('#drvUpdateCurrentMob').text(contextDriverMob || 'N/A');
        $('#drvUpdateOldStart').val('');
        $('#drvUpdateEnd').val('');
        $('#drvUpdateNewName').val('');
        $('#drvUpdateNewMob').val('');
        $('#drvUpdateNewStart').val('');

        // 🟢 FIX: മോഡൽ ഓപ്പൺ ചെയ്യുമ്പോൾ പഴയ ഡോക്യുമെന്റ് വാല്യൂസ് ലീക്ക് ആവാതിരിക്കാൻ ക്ലിയർ ചെയ്യുന്നു
        $('#drvUpdateIqamaNo').val('');
        $('#drvUpdateIqamaExp').val('');
        $('#drvUpdateLicenceExp').val('');
        $('#drvUpdateNationality').val('');

        const natColIdx = cachedHeaders.findIndex((h) => h.replace(/[^A-Z0-9]/gi, '').toUpperCase() === 'NATIONALITY');
        if (natColIdx !== -1 && erpDataTable) {
            const natSet = new Set();
            erpDataTable
                .column(natColIdx)
                .data()
                .each((val) => {
                    if (val && String(val).trim() !== '') {
                        String(val)
                            .split(/\r?\n/)
                            .forEach((p) => {
                                const clean = formatPersonName(p.trim());
                                if (clean) natSet.add(clean);
                            });
                    }
                });
            $('#datalist_drv_mgmt_nat').html(
                Array.from(natSet)
                    .sort()
                    .map((v) => `<option value="${String(v).replace(/"/g, '&quot;')}">`)
                    .join(''),
            );
        }

        fetchDriverLogsForSidePanel(contextDriverDbId);
        $('#driverUpdateModalOverlay').css('display', 'flex');
    } else if (action === 'view_log') {
        $('#drvLogPlateDisplay').text('Plate: ' + contextDriverPlate);
        $('#driverLogTableBody').html('<tr><td colspan="9" style="text-align:center;">Loading logs...</td></tr>');
        $('#driverLogModalOverlay').css('display', 'flex');
        fetchDriverLogsForModal(contextDriverDbId);
    }
}

async function fetchDriverLogsForModal(dbId) {
    try {
        const res = await fetch('/api/get-driver-logs', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({ dbId: dbId }),
        });
        const data = await res.json();
        if (data.success) {
            let html = '';
            data.logs.forEach((l) => {
                let isCurrent = l.id === 'current' || l.is_current;
                let badge = isCurrent
                    ? '<span style="background:#059669; color:#ffffff; padding:2px 8px; border-radius:20px; font-size:10px; font-weight:700; margin-left:8px; letter-spacing:0.5px; box-shadow:0 1px 2px rgba(0,0,0,0.1);">CURRENT</span>'
                    : '';
                let rowClass = isCurrent
                    ? 'class="current-driver-row" style="background:#ecfdf5; font-weight:600;"'
                    : '';
                let endVal = isCurrent
                    ? '<span style="color:#059669; font-weight:700;">Present</span>'
                    : l.end || l.work_end || '-';

                const escLog = (v) =>
                    String(v || '-')
                        .replace(/&/g, '&amp;')
                        .replace(/</g, '&lt;')
                        .replace(/>/g, '&gt;')
                        .replace(/\n/g, '<br>');
                html += `<tr ${rowClass}>
          <td style="font-weight: 600;">${escLog(l.name || l.driver_name)}${badge}</td>
          <td>${escLog(l.mob || l.mobile)}</td>
          <td>${escLog(l.iqama_no)}</td>
          <td style="text-align: center;">${escLog(l.iqama_exp)}</td>
          <td style="text-align: center;">${escLog(l.licence_exp)}</td>
          <td style="text-align: center;">${l.start || l.work_start || '-'}</td>
          <td style="text-align: center;">${endVal}</td>
          <td>${l.updated_by || '-'}</td>
          <td style="text-align: center; color: #94a3b8;">-</td>
        </tr>`;
            });
            if (data.logs.length === 0)
                html =
                    '<tr><td colspan="9" style="text-align:center; padding: 24px; color: #64748b;">No history records found.</td></tr>';
            $('#driverLogTableBody').html(html);
        }
    } catch (e) {
        $('#driverLogTableBody').html(
            '<tr><td colspan="9" style="text-align:center; color:var(--danger); padding: 20px;">Failed to load driver history.</td></tr>',
        );
    }
}

async function fetchDriverLogsForSidePanel(dbId) {
    $('#sidePanelDriverLogs').html(
        '<tr><td colspan="8" style="text-align:center; padding: 20px;">Loading history...</td></tr>',
    );
    try {
        const res = await fetch('/api/get-driver-logs', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({ dbId: dbId }),
        });
        const data = await res.json();
        if (data.success) {
            let html = '';
            let logs = data.logs || [];

            // 🟢 FIX: കറന്റ് ഡ്രൈവറുടെ Start Date ഹിസ്റ്ററിയിൽ നിന്നോ DB റെക്കോർഡിൽ നിന്നോ എടുക്കുന്നു
            if (data.currentDriverStart) {
                contextDriverStart = data.currentDriverStart;
            } else if (logs.length > 0) {
                // ഹിസ്റ്ററി ഉണ്ടെങ്കിൽ അവസാനത്തെ ഡ്രൈവറുടെ End Date ആയിരിക്കും കറന്റ് ഡ്രൈവറുടെ തുടക്കം
                let sortedLogs = [...logs].sort(
                    (a, b) =>
                        new Date(a.end === '01-Jan-1990' ? 0 : a.end) - new Date(b.end === '01-Jan-1990' ? 0 : b.end),
                );
                let lastPastLog = sortedLogs[sortedLogs.length - 1];
                contextDriverStart = lastPastLog.end;
            }

            $('#drvUpdateOldStart').val(convertToInputDate(contextDriverStart));
            if (currentDriverModalMode === 'current_update') {
                $('#drvUpdateNewStart').val(convertToInputDate(contextDriverStart));
            }

            logs.forEach((l) => {
                let isCurrent = l.id === 'current';
                let rowStyle = isCurrent
                    ? 'background:rgba(14, 165, 233, 0.05);'
                    : 'transition-colors hover:bg-slate-50';
                let badge = isCurrent
                    ? '<span style="background:#0ea5e9; color:white; padding:2px 4px; border-radius:4px; font-size:9px; margin-left:5px;">CURRENT</span>'
                    : '';
                const escLogCell = (v) =>
                    String(v || '-')
                        .replace(/&/g, '&amp;')
                        .replace(/</g, '&lt;')
                        .replace(/>/g, '&gt;')
                        .replace(/\n/g, '<br>');
                const escJs = (v) =>
                    String(v || '')
                        .replace(/\\/g, '\\\\')
                        .replace(/'/g, "\\'")
                        .replace(/\r?\n/g, '\\n');

                let reuseBtn = `<i class="material-icons" style="font-size:16px; cursor:pointer; color:#10b981;" onclick="reuseDriverDetails('${escJs(l.name || l.driver_name)}', '${escJs(l.mob || l.mobile)}')" title="Copy Details to Form">content_copy</i>`;
                let editBtn = '',
                    deleteBtn = '';

                if (currentUser.role !== 'Viewer') {
                    editBtn = `<i class="material-icons" style="font-size:16px; cursor:pointer; color:var(--primary);" onclick="openEditLogModal('${l.id}', '${escJs(l.name || l.driver_name)}', '${escJs(l.mob || l.mobile)}', '${escJs(l.start || l.work_start)}', '${escJs(l.end || l.work_end)}', '${escJs(l.status_remark)}', '${escJs(l.iqama_no)}', '${escJs(l.iqama_exp)}', '${escJs(l.licence_exp)}')" title="Edit Log">edit</i>`;
                    if (!isCurrent)
                        deleteBtn = `<i class="material-icons" style="font-size:16px; cursor:pointer; color:var(--danger);" onclick="deleteDriverLog('${l.id}')" title="Delete Log">delete</i>`;
                }

                let actionButtons = `<div style="display:flex; justify-content:center; gap:10px;">${reuseBtn}${editBtn}${deleteBtn}</div>`;
                html += `<tr style="${rowStyle}"><td style="padding:8px; border-bottom:1px solid var(--border-color); font-weight:600;">${escLogCell(l.name || l.driver_name)}${badge}</td><td style="padding:8px; border-bottom:1px solid var(--border-color);">${escLogCell(l.mob || l.mobile)}</td><td style="padding:8px; border-bottom:1px solid var(--border-color);">${escLogCell(l.iqama_no)}</td><td style="padding:8px; border-bottom:1px solid var(--border-color);">${escLogCell(l.iqama_exp)}</td><td style="padding:8px; border-bottom:1px solid var(--border-color);">${escLogCell(l.licence_exp)}</td><td style="padding:8px; border-bottom:1px solid var(--border-color);">${l.start || l.work_start || '-'}</td><td style="padding:8px; border-bottom:1px solid var(--border-color);">${l.end || l.work_end || '-'}</td><td style="padding:8px; border-bottom:1px solid var(--border-color); text-align:center;">${actionButtons}</td></tr>`;
            });
            if (logs.length === 0)
                html = '<tr><td colspan="8" style="text-align:center; padding: 20px;">No history found.</td></tr>';
            $('#sidePanelDriverLogs').html(html);
        }
    } catch (e) {
        $('#sidePanelDriverLogs').html(
            '<tr><td colspan="8" style="text-align:center; color:red; padding: 20px;">Failed to load.</td></tr>',
        );
    }
}

function openEditLogModal(id, name, mob, start, end, remark, iqamaNo = '', iqamaExp = '', licenceExp = '') {
    const splitLogPair = (val, stripNum = false) => {
        const parts = String(val || '').split(/\r?\n/);
        const clean = (s) =>
            stripNum
                ? String(s || '')
                      .replace(/^\d+\.\s*/, '')
                      .trim()
                : String(s || '').trim();
        return [clean(parts[0] || ''), clean(parts[1] || '')];
    };

    const [n1, n2] = splitLogPair(name, true);
    const [m1, m2] = splitLogPair(mob);
    const [iq1, iq2] = splitLogPair(iqamaNo);
    const [ie1, ie2] = splitLogPair(iqamaExp);
    const [le1, le2] = splitLogPair(licenceExp);

    $('#editLogId').val(id);
    $('#editLogName').val(n1);
    $('#editLogMob').val(m1);
    $('#editLogIqamaNo').val(iq1);
    $('#editLogIqamaExp').val(ie1 ? convertToInputDate(ie1) : '');
    $('#editLogLicenceExp').val(le1 ? convertToInputDate(le1) : '');

    const isDual = Boolean(n2 || m2 || iq2 || ie2 || le2);
    if (isDual) {
        $('#editLogDualSection').show();
        $('#editLogName2').val(n2);
        $('#editLogMob2').val(m2);
        $('#editLogIqamaNo2').val(iq2);
        $('#editLogIqamaExp2').val(ie2 ? convertToInputDate(ie2) : '');
        $('#editLogLicenceExp2').val(le2 ? convertToInputDate(le2) : '');
    } else {
        $('#editLogDualSection').hide();
        $('#editLogName2, #editLogMob2, #editLogIqamaNo2, #editLogIqamaExp2, #editLogLicenceExp2').val('');
    }

    if (start === 'IDK') $('#editLogStart').val('');
    else $('#editLogStart').val(convertToInputDate(start));
    if (id === 'current') $('#editLogEnd').val('').prop('disabled', true);
    else $('#editLogEnd').val(convertToInputDate(end)).prop('disabled', false);
    $('#editLogStatusRemark').val(remark || '');
    $('#editLogModalOverlay').css('display', 'flex');
}

async function submitEditLog() {
    let id = $('#editLogId').val(),
        n1 = formatPersonName($('#editLogName').val().trim()),
        m1 = $('#editLogMob').val().trim(),
        iq1 = $('#editLogIqamaNo').val().trim(),
        ie1 = $('#editLogIqamaExp').val() ? formatToDDMMMYYYY($('#editLogIqamaExp').val()) : '',
        le1 = $('#editLogLicenceExp').val() ? formatToDDMMMYYYY($('#editLogLicenceExp').val()) : '',
        isDual = $('#editLogDualSection').is(':visible'),
        n2 = isDual ? formatPersonName($('#editLogName2').val().trim()) : '',
        m2 = isDual ? $('#editLogMob2').val().trim() : '',
        iq2 = isDual ? $('#editLogIqamaNo2').val().trim() : '',
        ie2 = isDual && $('#editLogIqamaExp2').val() ? formatToDDMMMYYYY($('#editLogIqamaExp2').val()) : '',
        le2 = isDual && $('#editLogLicenceExp2').val() ? formatToDDMMMYYYY($('#editLogLicenceExp2').val()) : '',
        hasSecond = Boolean(n2 || m2 || iq2 || ie2 || le2),
        name = hasSecond ? `1. ${n1}\n2. ${n2}` : n1,
        mob = hasSecond ? `${m1}\n${m2}`.trimEnd() : m1,
        iqamaNo = hasSecond ? `${iq1}\n${iq2}`.trimEnd() : iq1,
        iqamaExp = hasSecond ? `${ie1}\n${ie2}`.trimEnd() : ie1,
        licenceExp = hasSecond ? `${le1}\n${le2}`.trimEnd() : le1,
        startRaw = $('#editLogStart').val(),
        end = $('#editLogEnd').val();
    if (!name) return showToast('Name is required', 'error');
    if (id !== 'current' && !end) return showToast('End Date required for past logs', 'error');
    let start = startRaw ? formatToDDMMMYYYY(startRaw) : 'IDK';
    $('#editLogModalOverlay').hide();
    showToast('Updating log...', 'info');

    try {
        if (id === 'current') {
            let dNameCol = cachedHeaders.find((h) => h.toUpperCase() === 'DRIVER NAME') || 'Driver Name';
            let mobCol = cachedHeaders.find((h) => h.toUpperCase() === 'MOBILE') || 'Mobile';
            // 🟢 FIX: മെയിൻ WORK START മാറ്റി DRIVER START DATE ആക്കുന്നു
            let dStartCol =
                cachedHeaders.find((h) => h.replace(/\s+/g, '').toUpperCase() === 'DRIVERSTARTDATE') ||
                'DRIVER START DATE';
            let srCol =
                cachedHeaders.find((h) => h.replace(/\s+/g, '').toUpperCase() === 'DRIVERSTATUSREMARK') ||
                'Driver Status Remark';
            let iqamaNoCol =
                cachedHeaders.find((h) => ['IQAMANUMBER', 'IQAMANO'].includes(h.replace(/\s+/g, '').toUpperCase())) ||
                'Iqama Number';
            let iqamaExpCol =
                cachedHeaders.find((h) =>
                    ['IQAMAEXPIREDATE', 'IQAMAEXPIRE'].includes(h.replace(/\s+/g, '').toUpperCase()),
                ) || 'Iqama Expire Date';
            let licExpCol =
                cachedHeaders.find((h) =>
                    ['LICENSEEXPIREDATE', 'LICENCEEXPIREDATE', 'LICENSEEXPIRE', 'LICENCEEXPIRE'].includes(
                        h.replace(/\s+/g, '').toUpperCase(),
                    ),
                ) || 'License Expire Date';

            let edits = [
                { dbId: contextDriverDbId, colName: dNameCol, newValue: name },
                { dbId: contextDriverDbId, colName: mobCol, newValue: mob },
                { dbId: contextDriverDbId, colName: iqamaNoCol, newValue: iqamaNo },
                { dbId: contextDriverDbId, colName: iqamaExpCol, newValue: iqamaExp },
                { dbId: contextDriverDbId, colName: licExpCol, newValue: licenceExp },
                { dbId: contextDriverDbId, colName: dStartCol, newValue: start },
                {
                    dbId: contextDriverDbId,
                    colName: srCol,
                    newValue: $('#editLogStatusRemark').val().trim(),
                },
            ];
            const res = await fetch('/api/update-cells-batch', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${token}`,
                },
                body: JSON.stringify({ edits: edits }),
            });
            const data = await res.json();
            if (data.success) {
                showToast('Current driver updated!', 'success');
                fetchData(true);
                fetchDriverLogsForSidePanel(contextDriverDbId);
                contextDriverName = name;
                contextDriverMob = mob;
                contextDriverIqamaNo = iqamaNo;
                contextDriverIqamaExp = iqamaExp;
                contextDriverLicenceExp = licenceExp;
                contextDriverStart = start;
                $('#drvUpdateCurrentName').text(name);
                $('#drvUpdateCurrentMob').text(mob);
                $('#drvUpdateOldStart').val(convertToInputDate(start));
            } else showToast(data.message, 'error');
        } else {
            const res = await fetch('/api/edit-driver-log', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${token}`,
                },
                body: JSON.stringify({
                    dbId: contextDriverDbId,
                    logId: id,
                    driverName: name,
                    mobile: mob,
                    iqamaNo: iqamaNo,
                    iqamaExp: iqamaExp,
                    licenceExp: licenceExp,
                    workStart: start,
                    workEnd: formatToDDMMMYYYY(end),
                    statusRemark: $('#editLogStatusRemark').val().trim(),
                }),
            });
            const data = await res.json();
            if (data.success) {
                showToast(data.message, 'success');
                fetchData(true);
                fetchDriverLogsForSidePanel(contextDriverDbId);
            } else showToast(data.message, 'error');
        }
    } catch (e) {
        showToast('Error updating log', 'error');
    }
}

function deleteDriverLog(id) {
    Swal.fire({
        title: 'Delete this log?',
        text: "You won't be able to revert this!",
        icon: 'warning',
        showCancelButton: true,
        confirmButtonColor: 'var(--danger)',
        cancelButtonColor: '#64748b',
        confirmButtonText: 'Yes, delete it!',
        didOpen: () => {
            document.querySelector('.swal2-container').style.zIndex = '99999';
        },
    }).then(async (result) => {
        if (result.isConfirmed) {
            try {
                const res = await fetch('/api/delete-driver-log', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        Authorization: `Bearer ${token}`,
                    },
                    body: JSON.stringify({ dbId: contextDriverDbId, logId: id }),
                });
                const data = await res.json();
                if (data.success) {
                    showToast('Log deleted!', 'success');
                    fetchData(true);
                    fetchDriverLogsForSidePanel(contextDriverDbId);
                } else showToast(data.message, 'error');
            } catch (e) {
                showToast('Failed to delete log', 'error');
            }
        }
    });
}

// FIX: Driver Strict Date Validation and Release Handling
async function submitDriverUpdate() {
    const combined = combineDualDriverFields();
    let nName = combined.name;
    let nMob = combined.mob;

    if (currentDriverModalMode === 'current_update') {
        let nStartRaw = $('#drvUpdateNewStart').val();
        if (!nName) return showToast('Name is required', 'error');

        let start = nStartRaw ? formatToDDMMMYYYY(nStartRaw) : 'IDK';
        let iqamaNo = combined.iqamaNo;
        let iqamaExp = combined.iqamaExp;
        let licenceExp = combined.licenceExp;
        let nationality = combined.nationality;

        showToast('Updating Current Driver...', 'info');

        let edits = [
            {
                dbId: contextDriverDbId,
                colName: cachedHeaders.find((h) => h.toUpperCase() === 'DRIVER NAME') || 'Driver Name',
                newValue: nName,
            },
            {
                dbId: contextDriverDbId,
                colName: cachedHeaders.find((h) => h.toUpperCase() === 'MOBILE') || 'Mobile',
                newValue: nMob,
            },
            {
                dbId: contextDriverDbId,
                colName:
                    cachedHeaders.find((h) => h.replace(/\s+/g, '').toUpperCase() === 'DRIVERSTARTDATE') ||
                    'DRIVER START DATE',
                newValue: start,
            },
            {
                dbId: contextDriverDbId,
                colName:
                    cachedHeaders.find((h) => h.replace(/\s+/g, '').toUpperCase() === 'IQAMANUMBER') || 'Iqama Number',
                newValue: iqamaNo,
            },
            {
                dbId: contextDriverDbId,
                colName:
                    cachedHeaders.find(
                        (h) =>
                            h.replace(/\s+/g, '').toUpperCase() === 'IQAMAEXPIREDATE' ||
                            h.replace(/\s+/g, '').toUpperCase() === 'IQAMAEXPIRE',
                    ) || 'Iqama Expire Date',
                newValue: iqamaExp,
            },
            {
                dbId: contextDriverDbId,
                colName:
                    cachedHeaders.find(
                        (h) =>
                            h.replace(/\s+/g, '').toUpperCase() === 'LICENSEEXPIREDATE' ||
                            h.replace(/\s+/g, '').toUpperCase() === 'LICENSEEXPIRE' ||
                            h.replace(/\s+/g, '').toUpperCase() === 'LICENCEEXPIREDATE',
                    ) || 'License Expire Date',
                newValue: licenceExp,
            },
            {
                dbId: contextDriverDbId,
                colName:
                    cachedHeaders.find((h) => h.replace(/\s+/g, '').toUpperCase() === 'NATIONALITY') || 'Nationality',
                newValue: nationality,
            },
        ];

        try {
            const res = await fetch('/api/update-cells-batch', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${token}`,
                },
                body: JSON.stringify({ edits: edits }),
            });
            const data = await res.json();
            if (data.success) {
                showToast('Current driver updated!', 'success');
                fetchData(true);
                fetchDriverLogsForSidePanel(contextDriverDbId);
                contextDriverName = nName;
                contextDriverMob = nMob;
                contextDriverStart = start;
                contextDriverIqamaNo = iqamaNo;
                contextDriverIqamaExp = iqamaExp;
                contextDriverLicenceExp = licenceExp;
                contextDriverNationality = nationality;
                $('#drvUpdateCurrentName').text(nName);
                $('#drvUpdateCurrentMob').text(nMob);
                $('#drvUpdateOldStart').val(convertToInputDate(start));
                $('#driverUpdateModalOverlay').hide();
            } else {
                showToast(data.message, 'error');
            }
        } catch (e) {
            showToast('Failed to update driver', 'error');
        }
    } else if (currentDriverModalMode === 'handover') {
        let oldStartRaw = $('#drvUpdateOldStart').val();
        let oldStart = oldStartRaw ? formatToDDMMMYYYY(oldStartRaw) : 'IDK';
        let endRaw = $('#drvUpdateEnd').val();
        let nStartRaw = $('#drvUpdateNewStart').val();

        let iqamaNo = combined.iqamaNo;
        let iqamaExp = combined.iqamaExp;
        let licenceExp = combined.licenceExp;
        let nationality = combined.nationality;

        if (!endRaw) return showToast('Current Driver End Date is required', 'error');

        let oldStartObj = oldStartRaw ? new Date(oldStartRaw) : null;
        let endObj = new Date(endRaw);
        let newStartObj = nStartRaw ? new Date(nStartRaw) : null;

        if (oldStartObj && endObj < oldStartObj) {
            return showToast('Error: End Date cannot be before the Start Date', 'error');
        }

        if (nName) {
            if (!nStartRaw) return showToast('New Driver Start Date is required when assigning a new driver', 'error');
            if (newStartObj < endObj) {
                return showToast('Error: New Driver Start Date cannot be before Old Driver End Date', 'error');
            }
        }

        let end = formatToDDMMMYYYY(endRaw);
        let finalNewStart = nStartRaw ? formatToDDMMMYYYY(nStartRaw) : '';

        showToast('Updating Driver Log...', 'info');
        try {
            const res = await fetch('/api/update-driver', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${token}`,
                },
                body: JSON.stringify({
                    dbId: contextDriverDbId,
                    plate_number: contextDriverPlate,
                    currentDriver: contextDriverName,
                    currentMob: contextDriverMob,
                    oldWorkStart: oldStart,
                    workEnd: end,
                    newDriver: nName,
                    newMob: nMob,
                    newWorkStart: finalNewStart,
                    statusRemark: $('#drvUpdateStatusRemark').val().trim(),
                    currentIqamaNo: contextDriverIqamaNo || '',
                    currentIqamaExp: contextDriverIqamaExp || '',
                    currentLicenceExp: contextDriverLicenceExp || '',
                    iqamaNo: iqamaNo,
                    iqamaExp: iqamaExp,
                    licenceExp: licenceExp,
                    nationality: nationality,
                }),
            });
            const data = await res.json();
            if (data.success) {
                showToast(nName ? 'Driver updated!' : 'Vehicle Released!', 'success');
                fetchData(true);
                fetchDriverLogsForSidePanel(contextDriverDbId);
                $('#drvUpdateEnd').val('');
                $('#drvUpdateNewName').val('');
                $('#drvUpdateNewMob').val('');
                $('#drvUpdateNewStart').val('');
                $('#drvUpdateStatusRemark').val('');
            } else showToast(data.message, 'error');
        } catch (e) {
            showToast('Failed to update driver', 'error');
        }
    } else {
        // Past Log Mode
        let pStartRaw = $('#drvPastStart').val();
        let pEndRaw = $('#drvPastEnd').val();
        let pRemark = $('#drvPastStatusRemark').val().trim();
        if (!nName || !pStartRaw || !pEndRaw) return showToast('Name, Start Date, and End Date are required', 'error');

        let pStartObj = new Date(pStartRaw);
        let pEndObj = new Date(pEndRaw);
        if (pEndObj < pStartObj) {
            return showToast('Error: End Date cannot be before the Start Date', 'error');
        }

        showToast('Adding to history...', 'info');
        try {
            const res = await fetch('/api/add-past-driver-log', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${token}`,
                },
                body: JSON.stringify({
                    dbId: contextDriverDbId,
                    driverName: nName,
                    mobile: nMob,
                    workStart: formatToDDMMMYYYY(pStartRaw),
                    workEnd: formatToDDMMMYYYY(pEndRaw),
                    statusRemark: pRemark,
                }),
            });
            const data = await res.json();
            if (data.success) {
                showToast('Added to history!', 'success');
                fetchData(true);
                fetchDriverLogsForSidePanel(contextDriverDbId);
                $('#drvPastStart').val('');
                $('#drvPastEnd').val('');
                $('#drvPastStatusRemark').val('');
            } else showToast(data.message, 'error');
        } catch (e) {
            showToast('Failed to add past log', 'error');
        }
    }
}

function openImportModal() {
    if (currentUser.role !== 'Super Admin') return showToast('Super Admin Only.', 'error');
    document.querySelector('.dt-buttons').classList.remove('show');
    $('#importExcelFile').val('');
    $('#importModalOverlay').css('display', 'flex');
}

function updateImportUI() {
    const mode = document.querySelector('input[name="importMode"]:checked').value;
    const warningText = document.getElementById('importWarningText');
    const submitBtn = document.getElementById('btnImportSubmit');
    if (mode === 'rewrite') {
        warningText.style.color = 'var(--danger)';
        warningText.innerText =
            'WARNING: This will rewrite the entire database! A backup will be mailed to you automatically before wiping.';
        submitBtn.className = 'btn btn-warning';
        submitBtn.innerText = 'Import & Rewrite';
    } else {
        warningText.style.color = 'var(--primary)';
        warningText.innerText = 'Info: This will safely add new records below the existing data.';
        submitBtn.className = 'btn btn-primary';
        submitBtn.innerText = 'Import & Append';
    }
}

function processBulkImport() {
    const fileInput = document.getElementById('importExcelFile');
    if (!fileInput.files.length) return showToast('Please select a file.', 'error');
    const importMode = document.querySelector('input[name="importMode"]:checked').value;
    const file = fileInput.files[0],
        reader = new FileReader();

    $('#btnImportSubmit').prop('disabled', true).text('Processing via Python...');
    reader.onload = async function (e) {
        const base64Data = e.target.result;
        try {
            showToast('Validating & Processing with Python Engine...', 'info');
            const res = await fetch('/api/admin/import-excel-py', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${token}`,
                },
                body: JSON.stringify({
                    fileBase64: base64Data,
                    importMode: importMode,
                }),
            });
            const data = await res.json();
            updateImportUI();
            $('#btnImportSubmit').prop('disabled', false);
            if (data.success) {
                showToast(data.message, 'success');
                $('#importModalOverlay').hide();
                setTimeout(() => location.reload(), 1500);
            } else {
                showToast(data.message, 'error');
            }
        } catch (error) {
            updateImportUI();
            $('#btnImportSubmit').prop('disabled', false);
            showToast('Failed to upload to Python engine.', 'error');
        }
    };
    reader.readAsDataURL(file);
}

async function renameColumn(event, oldName) {
    event.stopPropagation();
    if (currentUser.role !== 'Super Admin') return;
    const modal = $('#renameColModalOverlay'),
        input = $('#renameColInput'),
        typeSelect = $('#renameColType'),
        confirmBtn = $('#btnConfirmRename');
    input.val(oldName);
    let existType = cachedColTypes.find((c) => c.name === oldName)?.type || 'varchar';
    typeSelect.val(existType);
    modal.css('display', 'flex');
    input.focus();
    confirmBtn.off('click').on('click', async function () {
        const newName = input.val().trim(),
            newType = typeSelect.val();
        if (!newName) return showToast('Name cannot be empty', 'error');
        const normOld = String(oldName).replace(/\s+/g, ' ').trim().toUpperCase();
        if (FIXED_COLUMNS.includes(normOld)) return showToast('Cannot rename a core system column.', 'error');
        modal.hide();
        showToast('Updating column...', 'info');
        try {
            const res = await fetch('/api/admin/rename-column', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${token}`,
                },
                body: JSON.stringify({
                    oldName: oldName,
                    newName: newName,
                    colType: newType,
                }),
            });
            const data = await res.json();
            if (data.success) {
                showToast(data.message, 'success');
                fetchData(true);
            } else showToast(data.message, 'error');
        } catch (e) {
            showToast('Error updating column.', 'error');
        }
    });
    input.off('keypress').on('keypress', function (e) {
        if (e.key === 'Enter') confirmBtn.click();
    });
}

async function toggleColumnLock(event, colName, newState) {
    event.stopPropagation();
    if (currentUser.role !== 'Super Admin') return;
    try {
        showToast(newState ? 'Locking...' : 'Unlocking...', 'info');
        const res = await fetch('/api/admin/toggle-lock', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({ colName: colName, isLocked: newState }),
        });
        const data = await res.json();
        if (data.success) {
            showToast(`Column ${newState ? 'Locked' : 'Unlocked'}`, 'success');
            fetchData(true);
        } else showToast(data.message, 'error');
    } catch (e) {
        showToast('Error updating lock.', 'error');
    }
}

async function triggerTelegramAlerts() {
    document.getElementById('userDropdownMenu').classList.remove('show');
    try {
        showToast('Sending alerts to Telegram...', 'info');
        const res = await fetch('/api/admin/trigger-alerts', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${token}`,
            },
        });
        const data = await res.json();
        if (data.success) showToast(data.message, 'success');
        else showToast(data.message, 'error');
    } catch (e) {
        showToast('Failed to send alerts.', 'error');
    }
}

function attachContextMenus() {
    if (currentUser.role === 'Super Admin') $('.admin-only-menu').show();
    else $('.admin-only-menu').hide();

    $('#erpTable thead')
        .off('contextmenu', 'th')
        .on('contextmenu', 'th', function (e) {
            e.preventDefault();
            contextColName = $(this).find('.col-title-text').text().trim();
            contextColIdx = erpDataTable.column(this).index();
            const normCol = String(contextColName).replace(/\s+/g, ' ').trim().toUpperCase();
            if (FIXED_COLUMNS.includes(normCol)) {
                $('.admin-only-menu').hide();
            } else {
                if (currentUser.role === 'Super Admin') $('.admin-only-menu').show();
            }
            let colWraps = JSON.parse(localStorage.getItem('erpColWraps')) || {};
            let currentWrap = colWraps[contextColName] || 'nowrap';
            $('#contextWrapText').text(currentWrap === 'wrap' ? 'Unwrap Text' : 'Wrap Text');

            if (isDateColumnHeader(contextColName)) {
                $('#contextSortAscText').text('Sort Oldest ➔ Newest');
                $('#contextSortDescText').text('Sort Newest ➔ Oldest');
            } else {
                $('#contextSortAscText').text('Sort A-Z / Low');
                $('#contextSortDescText').text('Sort Z-A / High');
            }

            $('#headerContextMenu')
                .css({ top: e.pageY + 'px', left: e.pageX + 'px' })
                .fadeIn(200);
        });

    $(document)
        .off('contextmenu', '#erpTable tbody td')
        .on('contextmenu', '#erpTable tbody td', function (e) {
            if ($(this).hasClass('sn-column')) {
                e.preventDefault();
                e.stopPropagation();
                let $row = $(this).closest('tr');
                contextRowDbId = $row.data('sheetrow');
                contextDriverDbId = contextRowDbId;

                let plateIdx = cachedHeaders.findIndex((h) => h.trim().toLowerCase() === 'plate number');
                contextDriverPlate = plateIdx !== -1 ? $row.find('td').eq(plateIdx).text().trim() : '';

                let getCellVal = (matchStr) => {
                    let foundH = cachedHeaders.find(
                        (h) => h.replace(/\s+/g, '').toUpperCase() === matchStr.replace(/\s+/g, '').toUpperCase(),
                    );
                    return foundH ? $row.find(`td[data-colname="${foundH}"]`).text().trim() : '';
                };

                contextDriverName = getCellVal('DRIVERNAME');
                contextDriverMob = getCellVal('MOBILE');
                contextDriverStart = getCellVal('DRIVERSTARTDATE') || getCellVal('DRIVERSTART') || '';
                contextDriverIqamaNo = getCellVal('IQAMANUMBER') || getCellVal('IQAMANO');
                contextDriverIqamaExp = getCellVal('IQAMAEXPIREDATE') || getCellVal('IQAMAEXPIRE');
                contextDriverLicenceExp =
                    getCellVal('LICENSEEXPIREDATE') ||
                    getCellVal('LICENCEEXPIREDATE') ||
                    getCellVal('LICENSEEXPIRE') ||
                    getCellVal('LICENCEEXPIRE');
                contextDriverNationality = getCellVal('NATIONALITY');

                $('#rowContextMenu')
                    .css({ top: e.pageY + 'px', left: e.pageX + 'px' })
                    .fadeIn(200);
                return;
            }

            let colName = $(this).data('colname');
            if (colName && colName.toUpperCase() === 'DRIVER NAME') {
                e.preventDefault();
                let plateIdx = cachedHeaders.findIndex((h) => h.trim().toLowerCase() === 'plate number');
                let $row = $(this).closest('tr');
                contextDriverDbId = $row.data('sheetrow');
                contextDriverPlate = $row.find('td').eq(plateIdx).text().trim();
                contextDriverName = $(this).text().trim();

                let getCellVal = (matchStr) => {
                    let foundH = cachedHeaders.find(
                        (h) => h.replace(/\s+/g, '').toUpperCase() === matchStr.replace(/\s+/g, '').toUpperCase(),
                    );
                    return foundH ? $row.find(`td[data-colname="${foundH}"]`).text().trim() : '';
                };

                contextDriverMob = getCellVal('MOBILE');
                contextDriverStart = getCellVal('DRIVERSTARTDATE') || getCellVal('DRIVERSTART') || '';
                contextDriverIqamaNo = getCellVal('IQAMANUMBER') || getCellVal('IQAMANO');
                contextDriverIqamaExp = getCellVal('IQAMAEXPIREDATE') || getCellVal('IQAMAEXPIRE');
                contextDriverLicenceExp =
                    getCellVal('LICENSEEXPIREDATE') ||
                    getCellVal('LICENCEEXPIREDATE') ||
                    getCellVal('LICENSEEXPIRE') ||
                    getCellVal('LICENCEEXPIRE');
                contextDriverNationality = getCellVal('NATIONALITY');

                $('#driverContextMenu')
                    .css({ top: e.pageY + 'px', left: e.pageX + 'px' })
                    .fadeIn(200);
            }
        });
}

async function handleMenuAction(action) {
    if (action === 'add_left' || action === 'add_right') {
        const pos = action === 'add_left' ? 'left' : 'right';
        $('#relativeColTitle').text(`Add Column ${pos === 'left' ? 'Left' : 'Right'} of "${contextColName}"`);
        $('#relativeColPosition').val(pos);
        $('#relativeColInput').val('');
        $('#relativeColType').val('varchar');
        $('#relativeColModal').css('display', 'flex');
        $('#relativeColInput').focus();
    } else if (action === 'delete_column') {
        if (currentUser.role !== 'Super Admin') return showToast('Super Admin only.', 'error');
        $('#deleteColNameDisplay').text(contextColName);
        $('#deleteColPassword').val('');
        $('#deleteColModalOverlay').css('display', 'flex');
        $('#deleteColPassword').focus();
    } else if (action.startsWith('align_')) {
        const align = action.split('_')[1];

        // 1. Local Storage-ൽ സേവ് ചെയ്യുന്നു
        let userAligns = JSON.parse(localStorage.getItem('erpColAligns_' + currentUser.username)) || {};
        userAligns[contextColName] = align;
        localStorage.setItem('erpColAligns_' + currentUser.username, JSON.stringify(userAligns));

        // 2. Cache-ൽ അപ്‌ഡേറ്റ് ചെയ്യുന്നു (പിന്നീട് ടേബിൾ വരയ്ക്കുമ്പോൾ നഷ്ടപ്പെടാതിരിക്കാൻ)
        let existingAlign = cachedAlignments.find((a) => a.name === contextColName);
        if (existingAlign) {
            existingAlign.align = align;
        } else {
            cachedAlignments.push({ name: contextColName, align: align });
        }

        // 3. Header-ന്റെ Alignment അപ്പോൾ തന്നെ മാറ്റുന്നു (Live DOM Update)
        let $header = $(erpDataTable.column(contextColIdx).header());
        let justify = align === 'center' ? 'center' : align === 'right' ? 'flex-end' : 'space-between';
        $header.find('.header-content').css('justify-content', justify);
        $header.find('.col-title-text').css('text-align', align);

        // 4. ആ കോളത്തിലെ എല്ലാ സെല്ലുകളുടെയും Alignment അപ്പോൾ തന്നെ മാറ്റുന്നു (Live DOM Update)
        erpDataTable.column(contextColIdx).nodes().to$().css('text-align', align);

        showToast('Alignment applied!', 'success');
    } else if (action === 'toggle_col_wrap') {
        let colWraps = JSON.parse(localStorage.getItem('erpColWraps')) || {};
        let currentWrap = colWraps[contextColName] || 'nowrap';
        let newWrap = currentWrap === 'wrap' ? 'nowrap' : 'wrap';
        colWraps[contextColName] = newWrap;
        localStorage.setItem('erpColWraps', JSON.stringify(colWraps));
        showToast(newWrap === 'wrap' ? 'Column Wrapped' : 'Column Unwrapped', 'info');
        if (erpDataTable) erpDataTable.rows().invalidate().draw(false);
    } else if (action === 'sort_asc') {
        erpDataTable.order([contextColIdx, 'asc']).draw();
        let isDate = isDateColumnHeader(contextColName);
        showToast(isDate ? 'Sorted Oldest ➔ Newest' : 'Sorted A-Z', 'info');
    } else if (action === 'sort_desc') {
        erpDataTable.order([contextColIdx, 'desc']).draw();
        let isDate = isDateColumnHeader(contextColName);
        showToast(isDate ? 'Sorted Newest ➔ Oldest' : 'Sorted Z-A', 'info');
    } else if (action === 'hide_column') {
        erpDataTable.column(contextColIdx).visible(false);
        showToast('Column Hidden', 'info');
    } else if (action === 'copy_col_data') {
        if (erpDataTable) {
            let colData = erpDataTable.column(contextColIdx, { search: 'applied', order: 'applied' }).data().toArray();
            let textToCopy = colData.join('\n');
            navigator.clipboard
                .writeText(textToCopy)
                .then(() => {
                    showToast('Column data copied to clipboard!', 'success');
                })
                .catch((err) => {
                    showToast('Failed to copy data', 'error');
                    console.error('Clipboard Error:', err);
                });
        }
    }
}

function handleDriverActionFromRow(action) {
    $('#rowContextMenu').hide();
    handleDriverAction(action);
}

function openEditRowModal() {
    $('#rowContextMenu').hide();
    if (contextRowDbId) {
        openAddEntryModal(contextRowDbId, false);
    }
}

function openCloneRowModal() {
    $('#rowContextMenu').hide();
    if (contextRowDbId) {
        openAddEntryModal(contextRowDbId, true);
    }
}

function deleteSelectedRow() {
    $('#rowContextMenu').hide();
    if (!contextRowDbId) return;

    if (currentUser.role !== 'Super Admin' && currentUser.role !== 'Admin') {
        return showToast('Only Admins can delete rows.', 'error');
    }

    Swal.fire({
        title: 'Move Row to Recycle Bin?',
        text: 'This row and all its data will be hidden from the master DB.',
        icon: 'warning',
        showCancelButton: true,
        confirmButtonColor: 'var(--danger)',
        cancelButtonColor: '#64748b',
        confirmButtonText: 'Yes, move it!',
    }).then(async (result) => {
        if (result.isConfirmed) {
            showToast('Moving to recycle bin...', 'info');
            try {
                const res = await fetch('/api/delete-row', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        Authorization: `Bearer ${token}`,
                    },
                    body: JSON.stringify({ dbId: contextRowDbId }),
                });
                const data = await res.json();
                if (data.success) {
                    showToast('Row moved to Recycle Bin', 'success');
                    fetchData(true);
                } else {
                    showToast(data.message, 'error');
                }
            } catch (e) {
                showToast('Delete failed', 'error');
            }
        }
    });
}

async function submitRelativeColumn() {
    const newName = $('#relativeColInput').val().trim(),
        pos = $('#relativeColPosition').val(),
        type = $('#relativeColType').val();
    if (!newName) return showToast('Name cannot be empty.', 'error');
    $('#relativeColModal').hide();
    showToast('Creating column...', 'info');
    try {
        const res = await fetch('/api/add-column-relative', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({
                colName: newName,
                relativeTo: contextColName,
                position: pos,
                colType: type,
            }),
        });
        const data = await res.json();
        if (data.success) {
            showToast('Column added!', 'success');
            fetchData(true);
        } else showToast(data.message, 'error');
    } catch (e) {
        showToast('Failed to add column', 'error');
    }
}

async function submitDeleteColumn() {
    const adminPass = $('#deleteColPassword').val();
    if (!adminPass) return showToast('Password is required.', 'error');
    $('#deleteColModalOverlay').hide();
    Swal.fire({
        title: 'Moving to Recycle Bin...',
        allowOutsideClick: false,
        didOpen: () => Swal.showLoading(),
    });
    try {
        const res = await fetch('/api/admin/delete-column', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({
                colName: contextColName,
                adminPassword: adminPass,
            }),
        });
        const data = await res.json();
        if (data.success) {
            Swal.fire('Moved!', 'Column moved to Recycle Bin (30 Days).', 'success');
            setTimeout(() => location.reload(), 1500);
        } else {
            Swal.fire('Error', data.message, 'error');
        }
    } catch (e) {
        Swal.fire('Error', 'Failed to delete column securely.', 'error');
    }
}

function toggleTextWrap() {
    const table = $('#erpTable');
    if (table.hasClass('truncate-text')) {
        table.removeClass('truncate-text').addClass('wrap-text');
        localStorage.setItem('erpTextWrap', 'wrap');
        showToast('Table Text Wrap Enabled', 'info');
    } else {
        table.removeClass('wrap-text').addClass('truncate-text');
        localStorage.setItem('erpTextWrap', 'truncate');
        showToast('Table Text Truncate Enabled', 'info');
    }
    if (erpDataTable) erpDataTable.columns.adjust().draw(false);
}

function toggleHeaderWrap() {
    const table = $('#erpTable');
    if (table.hasClass('header-wrap')) {
        table.removeClass('header-wrap');
        localStorage.setItem('erpHeaderWrap', 'nowrap');
        showToast('Header Wrap Disabled', 'info');
    } else {
        table.addClass('header-wrap');
        localStorage.setItem('erpHeaderWrap', 'wrap');
        showToast('Header Wrap Enabled', 'info');
    }
    if (erpDataTable) erpDataTable.columns.adjust().draw(false);
}

function updateActiveUsersUI(users) {
    const safeUsers = Array.isArray(users) ? users : [];
    const count = safeUsers.length;
    const countEl = document.getElementById('activeCountDisplay');
    if (countEl) countEl.innerText = `${count} active`;

    const badge = document.getElementById('activeUsersBadge');
    if (badge) badge.removeAttribute('title');

    const listEl = document.getElementById('activeUsersList');
    if (!listEl) return;

    listEl.innerHTML = '';
    if (count === 0) {
        const empty = document.createElement('div');
        empty.className = 'active-users-empty';
        empty.textContent = 'No active users';
        listEl.appendChild(empty);
        return;
    }

    safeUsers.forEach((user) => {
        const item = document.createElement('div');
        item.className = 'active-users-item';

        const icon = document.createElement('span');
        icon.className = 'material-icons';
        icon.textContent = 'account_circle';

        const name = document.createElement('span');
        name.textContent = String(user);

        item.appendChild(icon);
        item.appendChild(name);
        listEl.appendChild(item);
    });
}

// ===== USER COLUMN ORDER (drag & drop) =====
let serverHeaders = []; // order in which the server sends row values
const COL_ORDER_KEY = 'erpColOrder_' + currentUser.username;
let userColOrder = JSON.parse(localStorage.getItem(COL_ORDER_KEY) || '[]');

function applyColOrder(response) {
    serverHeaders = [...response.headers];
    const headers = userColOrder.filter((h) => serverHeaders.includes(h));
    serverHeaders.forEach((h) => {
        if (!headers.includes(h)) headers.push(h);
    });
    const idx = headers.map((h) => serverHeaders.indexOf(h));
    const rows = response.rows.map((r) => [...idx.map((i) => r[i]), r[r.length - 1]]);
    return { ...response, headers, rows };
}

function handleColumnReorder() {
    $('.edit-input').blur(); // save any open cell first

    const newHeaders = erpDataTable
        .columns()
        .header()
        .toArray()
        .map((th) => cachedHeaders[Number(th.getAttribute('data-colidx'))]);

    // Table data is already in the new order; convert back to server order
    const rows = erpDataTable
        .rows({ order: 'index' })
        .data()
        .toArray()
        .map((r) => [...serverHeaders.map((h) => r[newHeaders.indexOf(h)]), r._dbId]);

    // destroy() also fires this event: nothing to do if the order is unchanged
    if (newHeaders.join('|') === cachedHeaders.join('|')) return;

    userColOrder = newHeaders;
    localStorage.setItem(COL_ORDER_KEY, JSON.stringify(userColOrder));

    // Rebuild so that every column index matches the screen again
    renderTable(
        {
            success: true,
            headers: [...serverHeaders],
            rows,
            alignments: cachedAlignments,
            colTypes: cachedColTypes,
            colWidths: cachedColWidths,
            nextSN: globalNextSN,
            lockedCols: globalLockedCols,
        },
        true,
        true,
    );
}

function renderTable(response, preserveState = true, force = false) {
    if (!force && ($('.edit-input').length > 0 || saveQueue.length > 0)) return;
    let scrollWrapper = document.querySelector('.table-scroll-wrapper'),
        preserveScrollTop = scrollWrapper ? scrollWrapper.scrollTop : 0,
        preserveScrollLeft = scrollWrapper ? scrollWrapper.scrollLeft : 0;
    let currentPage = 0;
    let currentOrder = [];
    let currentSearch = '';
    let hiddenCols = [];
    const searchText = $('.dataTables_filter input').val() || '';
    if ($.fn.DataTable.isDataTable('#erpTable')) {
        const existingDt = $('#erpTable').DataTable();
        existingDt.columns().every(function () {
            if (!this.visible()) hiddenCols.push(cachedHeaders[Number(this.header().getAttribute('data-colidx'))]);
        });
        currentPage = existingDt.page();
        currentOrder = existingDt.order();
        currentSearch = existingDt.search();
    }
    document.getElementById('loader').style.display = 'none';
    if (response.success) {
        updateSyncUI('live');
        if (response.activeUsers) {
            updateActiveUsersUI(response.activeUsers);
        }
    }
    const tableEl = document.getElementById('erpTable');
    tableEl.style.display = 'table';

    if ($.fn.DataTable.isDataTable('#erpTable')) {
        $('#erpTable').DataTable().destroy();
        $('#erpTable').empty();
    }
    if (!response.success) {
        if (
            response.message &&
            (response.message.includes('Access Denied') ||
                response.message.toLowerCase().includes('invalid') ||
                response.message.toLowerCase().includes('expired'))
        )
            return performLogout();
        return showToast(response.message, 'error');
    }

    let wrapPref = localStorage.getItem('erpTextWrap') || 'truncate';
    if (wrapPref === 'wrap') $(tableEl).addClass('wrap-text').removeClass('truncate-text');
    else $(tableEl).addClass('truncate-text').removeClass('wrap-text');

    let headerWrapPref = localStorage.getItem('erpHeaderWrap') || 'nowrap';
    if (headerWrapPref === 'wrap') $(tableEl).addClass('header-wrap');
    else $(tableEl).removeClass('header-wrap');

    response = applyColOrder(response);
    cachedHeaders = response.headers;
    cachedAlignments = response.alignments || [];
    cachedColTypes = response.colTypes || [];
    cachedColWidths = response.colWidths || [];

    // 🟢 Extract all unique companies from DB rows dynamically
    let compIdx = cachedHeaders.findIndex((h) => h.replace(/\s+/g, '').toUpperCase() === 'COMPANY');
    let dbCompanies = [];
    if (compIdx !== -1 && response.rows) {
        response.rows.forEach((r) => {
            let val = String(r[compIdx] || '').trim();
            if (val && !dbCompanies.includes(val)) dbCompanies.push(val);
        });
    }
    DYNAMIC_COMPANIES = [...new Set(['Haka', 'Aljoda', 'Masar Wheels', 'We1', ...dbCompanies])].sort();

    // Merge per-user alignments and column widths from localStorage
    let userAligns = JSON.parse(localStorage.getItem('erpColAligns_' + currentUser.username)) || {};
    cachedAlignments = cachedHeaders.map((h) => ({
        name: h,
        align: userAligns[h] || cachedAlignments.find((a) => a.name === h)?.align || 'left',
    }));

    let userWidths = JSON.parse(localStorage.getItem('erpColWidths_' + currentUser.username)) || {};
    cachedColWidths = cachedHeaders.map((h) => ({
        name: h,
        width: userWidths[h] || cachedColWidths.find((w) => w.name === h)?.width || '100px',
    }));
    globalNextSN = response.nextSN || 1;
    globalLockedCols = response.lockedCols || [];

    let snCounter = 1;
    let plateIdx = cachedHeaders.findIndex((h) => h.replace(/\s+/g, '').toUpperCase().includes('PLATENUMBER')),
        statusIdx = cachedHeaders.findIndex((h) => h.replace(/\s+/g, '').toUpperCase() === 'STATUS'),
        mobIdx = cachedHeaders.findIndex((h) => h.replace(/\s+/g, '').toUpperCase() === 'EQUIPMENTREACHEDATSITE'),
        lwdIdx = cachedHeaders.findIndex((h) => h.replace(/\s+/g, '').toUpperCase() === 'LASTWORKINGDAY');
    let plateMap = {},
        conflictMap = {};

    response.rows.forEach((row) => {
        let sheetRow = row[row.length - 1],
            pRaw =
                plateIdx !== -1 && row[plateIdx]
                    ? String(row[plateIdx])
                          .toUpperCase()
                          .replace(/[^A-Z0-9]/g, '')
                    : '';
        if (pRaw) {
            if (!plateMap[pRaw]) plateMap[pRaw] = [];
            let mobVal = mobIdx !== -1 && row[mobIdx] ? parseDateStr(row[mobIdx])?.getTime() : null;
            let lwdVal = lwdIdx !== -1 && row[lwdIdx] ? parseDateStr(row[lwdIdx])?.getTime() : null;
            plateMap[pRaw].push({
                sheetRow: sheetRow,
                status: statusIdx !== -1 ? String(row[statusIdx]).trim().toLowerCase() : '',
                mobTime: mobVal,
                lwdTime: lwdVal,
            });
        }
    });

    Object.keys(plateMap).forEach((pRaw) => {
        let entries = plateMap[pRaw];
        if (entries.length > 1) {
            let runningRows = entries.filter((e) => e.status === 'running').map((e) => e.sheetRow);
            if (runningRows.length > 1) runningRows.forEach((r) => (conflictMap[r] = 'conflict-running'));
            let validEntries = entries.filter((e) => e.mobTime !== null).sort((a, b) => a.mobTime - b.mobTime);
            for (let k = 0; k < validEntries.length - 1; k++) {
                if (validEntries[k].lwdTime !== null && validEntries[k + 1].mobTime < validEntries[k].lwdTime) {
                    conflictMap[validEntries[k].sheetRow] = 'conflict-date';
                    conflictMap[validEntries[k + 1].sheetRow] = 'conflict-date';
                }
            }
        }
    });

    let theadHtml = "<thead><tr class='main-header'>";
    response.headers.forEach((h, i) => {
        let alignObj = cachedAlignments.find((a) => a.name === h),
            alignVal = alignObj ? alignObj.align : 'left',
            colTypeObj = cachedColTypes.find((c) => c.name === h),
            cType = colTypeObj ? colTypeObj.type : 'varchar',
            colHead = String(h).replace(/\s+/g, ' ').trim().toUpperCase(),
            isCenter =
                [
                    'PLATE NUMBER',
                    'SITE',
                    'IF SUB',
                    'COMPANY',
                    'CUSTOMER',
                    'ASSET CODE',
                    'VAT BILL OR NOT',
                    'LAST WORKING DAY',
                    'WORK START',
                    'DAYS WORKED',
                ].includes(colHead) ||
                cType === 'date' ||
                colHead.includes('DATE') ||
                colHead.includes('EXPIRE') ||
                colHead.includes('EQUIPMENT REACHED') ||
                alignVal === 'center',
            isRight = alignVal === 'right';
        let alignStyle = `justify-content: ${isCenter ? 'center' : isRight ? 'flex-end' : 'space-between'};`,
            textAlign = isCenter ? 'text-align: center;' : isRight ? 'text-align: right;' : 'text-align: left;';
        let isSN = colHead === 'SN',
            isPlate = colHead === 'PLATE NUMBER' || colHead === 'PLATE NO',
            thClass = isSN ? 'sn-column' : isPlate ? 'plate-column' : '',
            iconsContainerHTML = '',
            renameFn = '';
        if (!isSN) {
            let isLocked = globalLockedCols.includes(h),
                lockClass = isLocked ? 'lock-icon is-locked' : 'lock-icon',
                lockStyle = isLocked ? 'color:#dc2626;' : 'color:#cbd5e1;',
                lockIconHTML = '';
            if (currentUser.role === 'Super Admin') {
                lockIconHTML = `<span class="material-icons ${lockClass}" style="${lockStyle}" onclick="toggleColumnLock(event, '${h}', ${!isLocked})" title="${isLocked ? 'Unlock Column' : 'Lock Column'}">${isLocked ? 'lock' : 'lock_open'}</span>`;
            } else if (isLocked) {
                lockIconHTML = `<span class="material-icons ${lockClass}" style="${lockStyle} cursor:not-allowed;" title="Locked by Admin">lock</span>`;
            }
            let filterIconHTML = `<span class="material-icons filter-icon" onclick="openFilterMenu(event, '${h}', this)">filter_list</span>`;
            iconsContainerHTML = `<div class="header-icons">${lockIconHTML}${filterIconHTML}</div>`;
            renameFn =
                currentUser.role === 'Super Admin' && !FIXED_COLUMNS.includes(colHead)
                    ? `ondblclick="renameColumn(event, '${h}')"`
                    : '';
        }
        theadHtml += `<th class="${thClass}" data-colidx="${i}" title="${isSN ? '' : 'Right click for Column Options'}"><div class="header-content" style="${alignStyle}"><span class="col-title-text" style="${textAlign}" ${renameFn}>${h}</span>${iconsContainerHTML}</div></th>`;
    });
    theadHtml += '</tr></thead><tbody>';

    const centerHeadersSet = new Set([
        'PLATE NUMBER',
        'SITE',
        'IF SUB',
        'COMPANY',
        'CUSTOMER',
        'ASSET CODE',
        'VAT BILL OR NOT',
        'LAST WORKING DAY',
        'WORK START',
        'DAYS WORKED',
    ]);
    const colMeta = response.headers.map((colName) => {
        const colTypeObj = cachedColTypes.find((c) => c.name === colName);
        const cType = colTypeObj ? colTypeObj.type : 'varchar';
        const colHead = String(colName).replace(/\s+/g, ' ').trim().toUpperCase();
        const alignObj = cachedAlignments.find((a) => a.name === colName);
        const alignVal = alignObj ? alignObj.align : 'left';
        const isSN = colHead === 'SN';
        const isPlate = colHead === 'PLATE NUMBER' || colHead === 'PLATE NO';
        const isCenter =
            centerHeadersSet.has(colHead) ||
            cType === 'date' ||
            colHead.includes('DATE') ||
            colHead.includes('EXPIRE') ||
            colHead.includes('EQUIPMENT REACHED') ||
            alignVal === 'center';
        const isRight = alignVal === 'right';
        let baseStyle = '';
        if (isSN) {
            baseStyle = 'width: 40px; min-width: 40px; max-width: 40px; text-align: center';
        } else if (isCenter) {
            baseStyle = 'text-align: center';
        } else if (isRight) {
            baseStyle = 'text-align: right';
        }
        const tdClass = isSN ? ' class="sn-column"' : isPlate ? ' class="plate-column"' : '';
        return {
            colName,
            isSN,
            isPlate,
            isCenter,
            isRight,
            isPersonName: isPersonNameColumn(colName),
            tdClass,
            baseStyle,
        };
    });

    const tableDataArray = [];
    for (let r = 0; r < response.rows.length; r++) {
        const row = response.rows[r];
        const dbId = row.pop();
        for (let index = 0; index < row.length; index++) {
            const meta = colMeta[index];
            if (meta.isPersonName && row[index]) {
                row[index] = formatPersonName(row[index]);
            }
            if (meta.isSN) {
                row[index] = snCounter++;
            }
        }
        row._dbId = dbId;
        tableDataArray.push(row);
    }
    tableEl.innerHTML = theadHtml + '<tbody></tbody>';

    // Pagination buttons purathekku povathe 1 2 3 ... 14 aayi churukkaan
    $.fn.DataTable.ext.pager.numbers_length = 5;

    erpDataTable = $('#erpTable').DataTable({
        data: tableDataArray,
        deferRender: true,
        bDestroy: true,
        processing: true,
        dom: '<"top-ribbon"<"ribbon-left"B> f <"right-controls"l i p>><"table-scroll-wrapper"t>',
        ordering: true,
        order: preserveState && currentOrder && currentOrder.length > 0 ? currentOrder : [],
        createdRow: function (row, data) {
            const dbId = data._dbId;
            if (dbId) row.setAttribute('data-sheetrow', dbId);
            const cClass = conflictMap[dbId];
            if (cClass) row.classList.add(cClass);
        },
        columnDefs: [
            {
                targets: '_all',
                createdCell: function (td, cellData, rowData, rowIdx, colIdx) {
                    const meta = colMeta[colIdx];
                    if (!meta) return;
                    td.setAttribute('data-colname', meta.colName);
                    if (meta.isSN) {
                        td.classList.add('sn-column');
                        td.style.width = '40px';
                        td.style.minWidth = '40px';
                        td.style.maxWidth = '40px';
                        td.style.textAlign = 'center';
                    } else {
                        if (meta.isPlate) td.classList.add('plate-column');
                        if (meta.isCenter) td.style.textAlign = 'center';
                        else if (meta.isRight) td.style.textAlign = 'right';
                    }
                    if (typeof cellData === 'string' && cellData.includes('\n')) {
                        td.style.setProperty('white-space', 'pre-line', 'important');
                    }
                },
            },
            ...cachedHeaders
                .map((h, idx) => {
                    if (isDateColumnHeader(h)) {
                        return { type: 'date-custom', targets: idx };
                    }
                    return null;
                })
                .filter(Boolean),
        ],
        colReorder: { realtime: false },
        orderCellsTop: true,
        language: {
            search: '',
            searchPlaceholder: 'Search records...',
            lengthMenu: '_MENU_ rows',
            info: '_START_ - _END_ of _TOTAL_',
            infoFiltered: '(_MAX_)',
            paginate: { previous: 'Prev', next: 'Next' },
        },
        lengthMenu: [
            [50, 100, 200, 500, 1000, 2500, 5000],
            ['50', '100', '200', '500', '1000', '2500', '5000'],
        ],
        pageLength: 50, // പേജ് സൈസ് 50 ആയി നിലനിർത്തുന്നത് മെമ്മറി ക്രാഷ് ഒഴിവാക്കും
        autoWidth: false,
        stateSave: false, // ബ്രൗസർ ലോക്കൽ സ്റ്റോറേജ് ഓവർഫ്ലോ ആയി ക്രാഷ് ആവാതിരിക്കാൻ stateSave ഒഴിവാക്കുന്നു

        preDrawCallback: function () {
            rebuildLiveColCache(this.api());
        },
        rowCallback: function (row, data) {
            if (data._dbId) row.setAttribute('data-sheetrow', data._dbId);

            const sIdx = _cachedStatusIdx;
            let statusVal = '';
            if (sIdx !== -1) {
                statusVal = String(data[sIdx] || '')
                    .trim()
                    .toLowerCase();
                row.classList.remove('status-released', 'status-replaced', 'status-mobilizing', 'status-ideal');
                if (statusVal === 'released') row.classList.add('status-released');
                else if (statusVal === 'replaced') row.classList.add('status-replaced');
                else if (statusVal === 'mobilizing') row.classList.add('status-mobilizing');
                else if (statusVal === 'ideal') row.classList.add('status-ideal');
            }

            const cells = row.cells;
            const visCols = _liveVisibleCols;
            const colWraps = _cachedColWraps;
            const todayMs = _cachedTodayMs;

            for (let i = 0, len = cells.length; i < len; i++) {
                const td = cells[i];
                const colInfo = visCols[i];
                const colName = td.getAttribute('data-colname') || (colInfo ? colInfo.colName : '');
                const idx =
                    _liveColIdxMap[colName] !== undefined ? _liveColIdxMap[colName] : colInfo ? colInfo.dataIdx : -1;
                if (idx === -1) continue;

                const wrapMode = colWraps[colName];
                if (wrapMode === 'wrap') {
                    td.style.setProperty('white-space', 'normal', 'important');
                    td.style.setProperty('word-break', 'break-word', 'important');
                    td.style.removeProperty('text-overflow');
                    td.style.removeProperty('overflow');
                } else if (wrapMode === 'nowrap') {
                    td.style.setProperty('white-space', 'nowrap', 'important');
                    td.style.setProperty('text-overflow', 'ellipsis', 'important');
                    td.style.setProperty('overflow', 'hidden', 'important');
                    td.style.removeProperty('word-break');
                } else {
                    td.style.removeProperty('white-space');
                    td.style.removeProperty('word-break');
                    td.style.removeProperty('text-overflow');
                    td.style.removeProperty('overflow');
                }

                const cellData = data[idx];
                if (typeof cellData === 'string' && cellData.includes('\n')) {
                    td.style.setProperty('white-space', 'pre-line', 'important');
                }

                if (colInfo && colInfo.isAlertCol) {
                    td.style.removeProperty('background-color');
                    td.style.removeProperty('color');

                    if (statusVal === 'running' && cellData && String(cellData).trim() !== '') {
                        const diffDays = getWorstExpiryDiffDays(cellData, todayMs);
                        if (diffDays !== null) {
                            if (diffDays < 0) {
                                td.style.setProperty('background-color', '#800000', 'important');
                                td.style.setProperty('color', '#ffffff', 'important');
                            } else if (diffDays <= 15) {
                                td.style.setProperty('background-color', '#FF9999', 'important');
                                td.style.setProperty('color', '#000000', 'important');
                            } else if (diffDays <= 30) {
                                td.style.setProperty('background-color', '#FFFF71', 'important');
                                td.style.setProperty('color', '#000000', 'important');
                            }
                        }
                    }
                } else if (colInfo && colInfo.isReleaseCol) {
                    td.style.removeProperty('background-color');
                    td.style.removeProperty('color');

                    if (
                        statusVal === 'running' &&
                        cellData !== null &&
                        cellData !== undefined &&
                        String(cellData).trim() !== ''
                    ) {
                        td.style.setProperty('background-color', '#86efac', 'important');
                        td.style.setProperty('color', '#000000', 'important');
                    }
                }
            }
        },
        buttons: [
            {
                text: '<span class="material-icons" style="font-size:16px;">download</span> Export',
                className: 'dt-button btn-outline',
                action: async function (e, dt, node, config) {
                    document.querySelector('.dt-buttons').classList.remove('show');
                    showToast('Generating Premium Excel via Python Engine...', 'info');

                    const $btn = $(node);
                    const originalText = $btn.html();
                    $btn.prop('disabled', true).html(
                        '<span class="material-icons" style="font-size:16px; animation: spin 1s linear infinite;">sync</span> Exporting...',
                    );

                    try {
                        let visibleHeaders = [];
                        erpDataTable.columns({ visible: true }).every(function () {
                            let title =
                                $(this.header()).find('.col-title-text').text().trim() ||
                                $(this.header()).text().trim();
                            visibleHeaders.push(title);
                        });

                        let visibleRows = [];
                        erpDataTable.rows({ search: 'applied' }).every(function () {
                            let rowData = this.data();
                            let rowObj = [];
                            erpDataTable.columns({ visible: true }).every(function (index) {
                                rowObj.push(rowData[index] || '');
                            });
                            visibleRows.push(rowObj);
                        });

                        const res = await fetch('/api/export-excel-py', {
                            method: 'POST',
                            headers: {
                                'Content-Type': 'application/json',
                                Authorization: `Bearer ${token}`,
                            },
                            body: JSON.stringify({
                                headers: visibleHeaders,
                                rows: visibleRows,
                            }),
                        });

                        if (!res.ok) throw new Error('Export failed');

                        const blob = await res.blob();
                        const url = window.URL.createObjectURL(blob);
                        const a = document.createElement('a');
                        a.href = url;
                        a.download = `Master_Data_Base_${new Date().toLocaleDateString('en-CA')}.xlsx`;
                        document.body.appendChild(a);
                        a.click();
                        a.remove();
                        window.URL.revokeObjectURL(url);

                        showToast('Excel Downloaded Successfully!', 'success');
                    } catch (e) {
                        console.error('Export Error:', e);
                        showToast('Failed to export Excel', 'error');
                    } finally {
                        $btn.prop('disabled', false).html(originalText);
                    }
                },
            },
            {
                text: '<span class="material-icons" style="font-size:16px;">edit_note</span> Bulk Edit',
                className: 'dt-button btn-outline bulk-edit-toggle-btn',
                action: function () {
                    document.querySelector('.dt-buttons').classList.remove('show');
                    toggleBulkEditMode();
                },
                init: function (api, node, config) {
                    if (currentUser.role !== 'Super Admin') {
                        $(node).css('display', 'none').remove();
                    }
                },
            },
            {
                text: '<span class="material-icons" style="font-size:16px;">backup</span> Backup',
                className: 'dt-button btn-outline',
                action: function () {
                    document.querySelector('.dt-buttons').classList.remove('show');
                    if (currentUser.role === 'Viewer') return showToast('Access Denied.', 'error');
                    $('#tempBackupEmail').val('');
                    $('#emailBackupModalOverlay').css('display', 'flex');
                    $('#tempBackupEmail').focus();
                },
            },
            {
                text: '<span class="material-icons" style="font-size:16px;">visibility</span> Columns',
                className: 'dt-button btn-outline',
                action: () => {
                    document.querySelector('.dt-buttons').classList.remove('show');
                    openColVisModal();
                },
            },
            {
                text: '<span class="material-icons" style="font-size:16px;">wrap_text</span> Data Wrap',
                className: 'dt-button btn-outline',
                action: function () {
                    toggleTextWrap();
                },
            },
            {
                text: '<span class="material-icons" style="font-size:16px;">view_headline</span> Header Wrap',
                className: 'dt-button btn-outline',
                action: function () {
                    toggleHeaderWrap();
                },
            },
            {
                text: '<span class="material-icons" style="font-size:16px;">filter_alt_off</span> Clear Filters',
                className: 'dt-button btn-outline',
                action: function () {
                    document.querySelector('.dt-buttons').classList.remove('show');
                    activeFilters = {};
                    pinnedVisibleDbIds.clear();
                    $('.filter-icon').removeClass('filter-active').text('filter_list');

                    // 🟢 Preserve search text when clearing column filters
                    const $searchInput = $('.dataTables_filter input');
                    const currentSearchText = $searchInput.val() || '';
                    const currentMode = $('#searchModeSelector').val() || globalSearchMode || 'general';

                    if (currentMode === 'general') {
                        erpDataTable.search(currentSearchText).draw();
                    } else {
                        erpDataTable.draw();
                    }
                    $searchInput.val(currentSearchText);
                    showToast('All Column Filters Cleared', 'success');
                },
            },
            {
                text: '<span class="material-icons" style="font-size:16px;">edit</span> Edit Data',
                className: 'dt-button btn-outline quick-edit-btn',
                action: function () {
                    document.querySelector('.dt-buttons').classList.remove('show');
                    toggleQuickEditMode();
                },
            },
            {
                text: '<span class="material-icons" style="font-size:16px;">restart_alt</span> Reset',
                className: 'dt-button btn-outline',
                action: function () {
                    document.querySelector('.dt-buttons').classList.remove('show');
                    localStorage.removeItem('erpColWidths_' + currentUser.username);
                    localStorage.removeItem('erpColAligns_' + currentUser.username);
                    localStorage.removeItem(COL_ORDER_KEY);
                    showToast('Resetting...', 'info');
                    location.reload();
                },
            },
            {
                text: '<span class="material-icons" style="font-size:16px;">undo</span>',
                className: 'dt-button btn-outline dt-undo-btn',
                action: function () {
                    document.querySelector('.dt-buttons').classList.remove('show');
                    performUndo();
                },
                init: function (api, node, config) {
                    $(node).prop('disabled', true);
                },
            },
            {
                text: '<span class="material-icons" style="font-size:16px;">redo</span>',
                className: 'dt-button btn-outline dt-redo-btn',
                action: function () {
                    document.querySelector('.dt-buttons').classList.remove('show');
                    performRedo();
                },
                init: function (api, node, config) {
                    $(node).prop('disabled', true);
                },
            },
        ],
        initComplete: function () {
            $('#erpTable thead th').off('click.DT');
            if ($('.mobile-tools-btn').length === 0) {
                $('.ribbon-left').prepend(
                    '<button class="mobile-tools-btn" onclick="toggleMobileTools(event)"><span class="material-icons" style="font-size:16px;">settings</span> Tools</button>',
                );
            }
            if (currentUser.role !== 'Super Admin') {
                $('.bulk-edit-toggle-btn').remove();
                $('.dt-button')
                    .filter(function () {
                        return $(this).text().includes('Import') || $(this).text().includes('Bulk Edit');
                    })
                    .remove();
            }

            // --- CUSTOM SEARCH DROPDOWN LOGIC ---
            if ($('#searchModeSelector').length === 0) {
                let $searchLabel = $('.dataTables_filter label');
                $searchLabel.css({
                    display: 'flex',
                    'align-items': 'center',
                    gap: '5px',
                });
                $searchLabel.prepend(`
            <select id="searchModeSelector" style="padding: 5px 8px; border: 1px solid #cbd5e1; border-radius: 4px; font-size: 13px; outline: none; cursor: pointer; background: #f8fafc; color: #0f172a; font-weight: normal;">
                <option value="general" ${globalSearchMode === 'general' ? 'selected' : ''}>General</option>
                <option value="plate" ${globalSearchMode === 'plate' ? 'selected' : ''}>Plate No</option>
                <option value="iqama" ${globalSearchMode === 'iqama' ? 'selected' : ''}>Iqama</option>
                <option value="driver" ${globalSearchMode === 'driver' ? 'selected' : ''}>Driver</option>
                <option value="driver_mob" ${globalSearchMode === 'driver_mob' ? 'selected' : ''}>Drv Mobile</option>
                <option value="owner" ${globalSearchMode === 'owner' ? 'selected' : ''}>Owner</option>
                <option value="owner_mob" ${globalSearchMode === 'owner_mob' ? 'selected' : ''}>Ownr Mob</option>
            </select>
        `);

                let $searchInput = $('.dataTables_filter input');
                $searchInput.off(); // Remove default DataTables search behavior

                let getColIdxByMatch = (aliases) => {
                    return cachedHeaders.findIndex((h) => {
                        const norm = h.replace(/[^A-Z0-9]/gi, '').toUpperCase();
                        return aliases.some((a) => norm.includes(a.replace(/[^A-Z0-9]/gi, '').toUpperCase()));
                    });
                };

                let applyCustomSearch = () => {
                    let val = $searchInput.val();
                    let mode = $('#searchModeSelector').val();

                    // Clear all specific column searches first
                    erpDataTable.columns().search('');

                    if (mode === 'general') {
                        erpDataTable.search(val).draw();
                    } else {
                        erpDataTable.search(''); // Clear global search
                        let targetColIdx = -1;
                        if (mode === 'plate') targetColIdx = getColIdxByMatch(['PLATENUMBER', 'PLATENO']);
                        else if (mode === 'iqama') targetColIdx = getColIdxByMatch(['IQAMANUMBER', 'IQAMANO']);
                        else if (mode === 'driver') targetColIdx = getColIdxByMatch(['DRIVERNAME']);
                        else if (mode === 'driver_mob') targetColIdx = getColIdxByMatch(['MOBILE', 'DRIVERMOBILE']);
                        else if (mode === 'owner') targetColIdx = getColIdxByMatch(['OWNERNAME', 'OWNER']);
                        else if (mode === 'owner_mob')
                            targetColIdx = getColIdxByMatch(['OWNERNUMBER', 'OWNERMOBILE', 'MOBILEOWNER']);

                        if (targetColIdx !== -1) {
                            erpDataTable.column(targetColIdx).search(val).draw();
                        } else {
                            erpDataTable.search(val).draw();
                        }
                    }
                };

                // Bind our custom search function
                $searchInput.on('keyup input search clear', applyCustomSearch);

                // Handle Dropdown change
                $('#searchModeSelector').on('change', function () {
                    globalSearchMode = $(this).val(); // Save state
                    applyCustomSearch();
                    $searchInput.focus();
                });
            }
            // ------------------------------------

            applyColumnResizing();
            attachContextMenus();
            for (let colName in activeFilters) {
                if (activeFilters[colName].length > 0) {
                    let targetTh = $('#erpTable th').filter(function () {
                        return $(this).find('.col-title-text').text().trim() === colName;
                    });
                    if (targetTh.length > 0) targetTh.find('.filter-icon').addClass('filter-active').text('filter_alt');
                }
            }
            let newScrollWrapper = document.querySelector('.table-scroll-wrapper');
            if (newScrollWrapper) {
                newScrollWrapper.style.scrollBehavior = 'auto';
                newScrollWrapper.scrollTop = preserveScrollTop;
                newScrollWrapper.scrollLeft = preserveScrollLeft;
                setTimeout(() => (newScrollWrapper.style.scrollBehavior = 'smooth'), 50);
            }
        },
    });

    hiddenCols.forEach((name) => {
        const i = cachedHeaders.indexOf(name);
        if (i !== -1) erpDataTable.column(i).visible(false);
    });

    erpDataTable.on('column-reorder.dt', () => setTimeout(handleColumnReorder, 0));

    erpDataTable.on('order.dt', function () {
        let i = 1;
        const snCol = cachedHeaders.findIndex((h) => String(h).trim().toUpperCase() === 'SN');
        if (snCol === -1) return;
        erpDataTable.cells(null, snCol, { search: 'none', order: 'applied' }).every(function (cell) {
            this.data(i++);
        });
    });

    if (preserveState && searchText) {
        $('.dataTables_filter input').val(searchText).trigger('input');
    } else if (preserveState && currentSearch) {
        erpDataTable.search(currentSearch);
    }
    if (preserveState && currentPage > 0) {
        erpDataTable.page(currentPage).draw(false);
    } else {
        erpDataTable.draw(false);
    }
    if (preserveState && searchText) $('.dataTables_filter input').val(searchText);
    updateUndoRedoUI();
    attachEditListeners();
}

function toggleTree(iconEl) {
    let $icon = $(iconEl),
        $children = $icon.closest('.tree-node').children('.tree-children');
    if ($children.is(':visible')) {
        $children.slideUp(150);
        $icon.text('►');
        $icon.removeClass('text-blue-600');
    } else {
        $children.slideDown(150);
        $icon.text('▼');
        $icon.addClass('text-blue-600');
    }
}

function updateParentCheckboxes() {
    $('.month-cb').each(function () {
        let y = $(this).data('year'),
            m = $(this).data('month'),
            totalDays = $(`.day-cb[data-year="${y}"][data-month="${m}"]`).length,
            checkedDays = $(`.day-cb[data-year="${y}"][data-month="${m}"]:checked`).length;
        $(this).prop('checked', totalDays > 0 && totalDays === checkedDays);
    });
    $('.year-cb').each(function () {
        let y = $(this).data('year'),
            totalMonths = $(`.month-cb[data-year="${y}"]`).length,
            checkedMonths = $(`.month-cb[data-year="${y}"]:checked`).length;
        $(this).prop('checked', totalMonths > 0 && totalMonths === checkedMonths);
    });
    let visibleLeaves = $('.col-filter-cb:visible');
    if (visibleLeaves.length > 0) {
        let checkedLeaves = visibleLeaves.filter(':checked').length;
        $('#filterSelectAll').prop('checked', visibleLeaves.length === checkedLeaves);
    } else {
        $('#filterSelectAll').prop('checked', false);
    }
}

const _cleanCellCache = new Map();
const _decodeBox = document.createElement('textarea');
function cleanCellText(v) {
    const raw = String(v == null ? '' : v);
    let out = _cleanCellCache.get(raw);
    if (out === undefined) {
        _decodeBox.innerHTML = raw;
        out = _decodeBox.value.replace(/[\r\n\u2028]/g, ' ').trim();
        if (_cleanCellCache.size > 50000) _cleanCellCache.clear();
        _cleanCellCache.set(raw, out);
    }
    return out;
}
function escFilterHtml(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function openFilterMenu(event, colName, iconElement) {
    event.stopPropagation();
    currentFilterColName = colName;
    const menu = $('#excelFilterMenu'),
        listContainer = $('#filterChecklist');
    listContainer.empty();
    rebuildLiveColCache(erpDataTable);
    let colIdx = erpDataTable.column($(iconElement).closest('th')).index();

    // --- COLOR FILTER UI INJECTION ---
    $('#colorFilterContainer').remove();
    let colUpperForColor = String(colName).toUpperCase();
    let isDateAlertCol =
        colUpperForColor.includes('IQAMA EXPIRE') ||
        colUpperForColor.includes('LICENSE EXPIRE') ||
        colUpperForColor.includes('LICENCE EXPIRE') ||
        colUpperForColor.includes('EQ INSURAN') ||
        colUpperForColor.includes('FAHS MVPI');

    let prevSelectedColorData = activeFilters[colName] || [];
    let selectedColor = prevSelectedColorData.find((v) => String(v).startsWith('__COLOR_'));

    if (isDateAlertCol) {
        let getBorder = (val) =>
            selectedColor === val
                ? '3px solid #0f172a'
                : val === '__COLOR_NONE__' && selectedColor !== val
                  ? '1px solid #cbd5e1'
                  : '2px solid transparent';

        let colorFilterHtml = `
      <div id="colorFilterContainer" style="border-bottom: 1px solid #e2e8f0; background: #fff; padding: 12px 15px;">
        <div style="font-size: 12px; font-weight: 700; color: #475569; margin-bottom: 10px;">Filter by Color:</div>
        <div style="display:flex; gap: 12px; align-items:center;">
          <div class="color-filter-btn" data-color="__COLOR_EXPIRED__" style="width: 26px; height: 26px; background: #800000; border-radius: 4px; cursor: pointer; border: ${getBorder('__COLOR_EXPIRED__')}; box-shadow: 0 1px 3px rgba(0,0,0,0.1);" title="Expired (Red)"></div>
          <div class="color-filter-btn" data-color="__COLOR_15_DAYS__" style="width: 26px; height: 26px; background: #FF9999; border-radius: 4px; cursor: pointer; border: ${getBorder('__COLOR_15_DAYS__')}; box-shadow: 0 1px 3px rgba(0,0,0,0.1);" title="15 Days Gap (Light Red)"></div>
          <div class="color-filter-btn" data-color="__COLOR_30_DAYS__" style="width: 26px; height: 26px; background: #FFFF71; border-radius: 4px; cursor: pointer; border: ${getBorder('__COLOR_30_DAYS__')}; box-shadow: 0 1px 3px rgba(0,0,0,0.1);" title="30 Days Gap (Yellow)"></div>
          <div class="color-filter-btn" data-color="__COLOR_NONE__" style="width: 26px; height: 26px; background: #ffffff; border-radius: 4px; cursor: pointer; border: ${getBorder('__COLOR_NONE__')}; display:flex; align-items:center; justify-content:center; box-shadow: 0 1px 3px rgba(0,0,0,0.1);" title="Clear Color Filter">
             <span class="material-icons" style="font-size: 14px; color: #94a3b8;">format_color_reset</span>
          </div>
        </div>
      </div>
    `;
        $(colorFilterHtml).insertBefore($('.excel-filter-menu .filter-item').first());

        $('#colorFilterContainer')
            .off('click', '.color-filter-btn')
            .on('click', '.color-filter-btn', function () {
                let colorVal = $(this).data('color');
                if (selectedColor === colorVal || colorVal === '__COLOR_NONE__') {
                    activeFilters[currentFilterColName] = []; // Deselect or Clear
                } else {
                    activeFilters[currentFilterColName] = [colorVal]; // Select Color
                }
                closeCustomFilter();
                erpDataTable.draw();

                let targetTh = $('#erpTable th').filter(function () {
                    return $(this).find('.col-title-text').text().trim() === currentFilterColName;
                });
                if (activeFilters[currentFilterColName].length > 0) {
                    targetTh.find('.filter-icon').addClass('filter-active').text('filter_alt');
                } else {
                    targetTh.find('.filter-icon').removeClass('filter-active').text('filter_list');
                }
            });
    }
    // --- END COLOR FILTER UI INJECTION ---

    let allOptions = new Set();

    // 🟢 FIX: Cascading filter logic - Check other active column filters, color filters, and global search
    erpDataTable.rows().every(function (rowIdx) {
        let rowData = this.data();
        let passesOtherFilters = true;

        // 1. Check all other active column filters
        for (let filterCol in activeFilters) {
            if (filterCol === colName) continue;
            let allowedValues = activeFilters[filterCol];
            if (!allowedValues || allowedValues.length === 0) continue;
            let fIdx = getLiveColIdxByName(filterCol);
            if (fIdx === -1) continue;

            // Handle Color Filter in cascading check
            let colorFilterVal = allowedValues.find((v) => String(v).startsWith('__COLOR_'));
            if (colorFilterVal) {
                let statusIdx = cachedHeaders.findIndex((h) => String(h).toUpperCase().trim() === 'STATUS');
                let statusVal = statusIdx !== -1 ? String(rowData[statusIdx]).trim().toLowerCase() : '';
                let cellColor = '__COLOR_NONE__';

                if (statusVal === 'running') {
                    let diffDays = getWorstExpiryDiffDays(rowData[fIdx], _cachedTodayMs);
                    if (diffDays !== null) {
                        if (diffDays < 0) cellColor = '__COLOR_EXPIRED__';
                        else if (diffDays <= 15) cellColor = '__COLOR_15_DAYS__';
                        else if (diffDays <= 30) cellColor = '__COLOR_30_DAYS__';
                    }
                }
                if (colorFilterVal !== cellColor) {
                    passesOtherFilters = false;
                    break;
                }
                continue;
            }

            let cellVal = cleanCellText(rowData[fIdx]);
            if (!allowedValues.includes(cellVal)) {
                passesOtherFilters = false;
                break;
            }
        }

        // 2. Check active search box / dropdown filter (if user typed something in search)
        if (passesOtherFilters) {
            let searchVal = ($('.dataTables_filter input').val() || '').trim().toLowerCase();
            if (searchVal) {
                let mode = $('#searchModeSelector').val() || globalSearchMode || 'general';
                let getColIdxByMatch = (aliases) => {
                    return cachedHeaders.findIndex((h) => {
                        const norm = h.replace(/[^A-Z0-9]/gi, '').toUpperCase();
                        return aliases.some((a) => norm.includes(a.replace(/[^A-Z0-9]/gi, '').toUpperCase()));
                    });
                };

                if (mode === 'general') {
                    let rowTextBlob = rowData
                        .map((v) => String(v || ''))
                        .join(' ')
                        .toLowerCase();
                    if (!rowTextBlob.includes(searchVal)) passesOtherFilters = false;
                } else {
                    let targetColIdx = -1;
                    if (mode === 'plate') targetColIdx = getColIdxByMatch(['PLATENUMBER', 'PLATENO']);
                    else if (mode === 'iqama') targetColIdx = getColIdxByMatch(['IQAMANUMBER', 'IQAMANO']);
                    else if (mode === 'driver') targetColIdx = getColIdxByMatch(['DRIVERNAME']);
                    else if (mode === 'driver_mob') targetColIdx = getColIdxByMatch(['MOBILE', 'DRIVERMOBILE']);
                    else if (mode === 'owner') targetColIdx = getColIdxByMatch(['OWNERNAME', 'OWNER']);
                    else if (mode === 'owner_mob')
                        targetColIdx = getColIdxByMatch(['OWNERNUMBER', 'OWNERMOBILE', 'MOBILEOWNER']);

                    if (targetColIdx !== -1) {
                        let targetText = String(rowData[targetColIdx] || '').toLowerCase();
                        if (!targetText.includes(searchVal)) passesOtherFilters = false;
                    }
                }
            }
        }

        if (passesOtherFilters) {
            allOptions.add(cleanCellText(rowData[colIdx]));
        }
    });

    let allData = Array.from(allOptions).sort(),
        isDateCol = isDateColumnHeader(colName);
    if (!isDateCol && allData.length > 0) {
        let sample = allData.find((v) => v && v.trim() !== '');
        if (sample && /^\d{1,2}-[a-zA-Z]{3}-\d{2,4}$/.test(sample.trim().split(/\s+/)[0])) isDateCol = true;
    }
    let previouslySelected = activeFilters[colName] || [],
        isAllSelected = previouslySelected.length === 0 && !selectedColor;
    $('#filterSelectAll').prop('checked', isAllSelected);
    $('#filterSelectAll')
        .off('change')
        .on('change', function () {
            let isChecked = $(this).is(':checked'),
                keyword = $('#filterSearchInput').val().toLowerCase();
            if (keyword === '') {
                $('.col-filter-cb').prop('checked', isChecked);
                $('.tree-cb').prop('checked', isChecked);
            } else {
                $('.col-filter-cb:visible').prop('checked', isChecked);
                $('.tree-cb:visible').prop('checked', isChecked);
            }
            updateParentCheckboxes();
        });

    if (isDateCol) {
        let dateTree = {},
            hasBlank = false,
            monthOrder = {
                Jan: 1,
                Feb: 2,
                Mar: 3,
                Apr: 4,
                May: 5,
                Jun: 6,
                Jul: 7,
                Aug: 8,
                Sep: 9,
                Oct: 10,
                Nov: 11,
                Dec: 12,
            };
        const dateKeyToVals = {};
        const otherDateVals = [];
        allData.forEach((val) => {
            if (!val || val.trim() === '') {
                hasBlank = true;
                return;
            }
            const firstDatePart = val.trim().split(/\s+/)[0];
            const parts = firstDatePart.split(/[\/\- \.]/);
            let y = '',
                m = '',
                d = '';

            if (parts.length === 3) {
                if (/^\d{4}$/.test(parts[0])) {
                    // YYYY-MM-DD (or Hijri YYYY/MM/DD)
                    y = parts[0];
                    const moNum = parseInt(parts[1], 10);
                    m = !isNaN(moNum) && moNum >= 1 && moNum <= 12 ? monthNames[moNum - 1] : '';
                    d = parts[2].padStart(2, '0');
                } else {
                    // DD-MMM-YYYY / DD-MM-YYYY / DD-MMM-YY
                    d = parts[0].padStart(2, '0');
                    const yrNum = parts[2].length === 2 ? '20' + parts[2] : parts[2];
                    y = /^\d{4}$/.test(yrNum) ? yrNum : '';
                    if (/^\d+$/.test(parts[1])) {
                        const moNum = parseInt(parts[1], 10);
                        m = moNum >= 1 && moNum <= 12 ? monthNames[moNum - 1] : '';
                    } else {
                        const mRaw = parts[1].substring(0, 3);
                        const mCap = mRaw.charAt(0).toUpperCase() + mRaw.slice(1).toLowerCase();
                        m = monthOrder[mCap] ? mCap : '';
                    }
                }
            }

            const yInt = parseInt(y, 10);
            const dInt = parseInt(d, 10);
            if (y && m && monthOrder[m] && yInt >= 1900 && yInt <= 2100 && dInt >= 1 && dInt <= 31) {
                if (!dateTree[y]) dateTree[y] = {};
                if (!dateTree[y][m]) dateTree[y][m] = [];
                if (!dateTree[y][m].includes(d)) dateTree[y][m].push(d);
                const key = `${y}_${m}_${d}`;
                if (!dateKeyToVals[key]) dateKeyToVals[key] = [];
                dateKeyToVals[key].push(val);
            } else {
                otherDateVals.push(val);
            }
        });

        if (hasBlank) {
            let isChecked = isAllSelected || previouslySelected.includes('');
            listContainer.append(
                `<div class="filter-item filter-row-item" style="padding-left:15px;"><input type="checkbox" value="" ${isChecked ? 'checked' : ''} class="col-filter-cb leaf-cb"><label>(Blank)</label></div>`,
            );
        }
        Object.keys(dateTree)
            .sort((a, b) => b - a)
            .forEach((year) => {
                let yId = `flt_y_${year}`,
                    yearHtml = `<div class="tree-node"><div class="filter-item tree-header" style="background:#f8fafc; border-top:1px solid #f1f5f9;"><span class="toggle-icon" onclick="toggleTree(this)">►</span><input type="checkbox" id="${yId}" class="tree-cb year-cb" data-year="${year}"><label for="${yId}" style="font-weight:700;">${year}</label></div><div class="tree-children" style="display:none; padding-left: 20px;">`;
                Object.keys(dateTree[year])
                    .sort((a, b) => monthOrder[a] - monthOrder[b])
                    .forEach((month) => {
                        let mId = `flt_m_${year}_${month}`;
                        yearHtml += `<div class="tree-node"><div class="filter-item tree-header"><span class="toggle-icon" onclick="toggleTree(this)">►</span><input type="checkbox" id="${mId}" class="tree-cb month-cb" data-year="${year}" data-month="${month}"><label for="${mId}" style="font-weight:600; color:#475569;">${month}</label></div><div class="tree-children" style="display:none; padding-left: 20px;">`;
                        dateTree[year][month]
                            .sort((a, b) => parseInt(a) - parseInt(b))
                            .forEach((day) => {
                                const key = `${year}_${month}_${day}`;
                                const valsForDay = dateKeyToVals[key] || [`${day}-${month}-${year}`];
                                valsForDay.forEach((exactVal, idx) => {
                                    let dId = `flt_d_${year}_${month}_${day}_${idx}`,
                                        isChecked = isAllSelected || previouslySelected.includes(exactVal);
                                    yearHtml += `<div class="filter-item filter-row-item"><input type="checkbox" id="${dId}" value="${escFilterHtml(exactVal)}" ${isChecked ? 'checked' : ''} class="col-filter-cb leaf-cb day-cb" data-year="${year}" data-month="${month}"><label for="${dId}" style="color:#64748b;">${day}${valsForDay.length > 1 ? ` (${escFilterHtml(exactVal)})` : ''}</label></div>`;
                                });
                            });
                        yearHtml += `</div></div>`;
                    });
                yearHtml += `</div></div>`;
                listContainer.append(yearHtml);
            });
        otherDateVals.forEach((val, idx) => {
            let id = `flt_other_${idx}`,
                isChecked = isAllSelected || previouslySelected.includes(val);
            listContainer.append(
                `<div class="filter-item filter-row-item" style="padding-left:15px;"><input type="checkbox" id="${id}" value="${escFilterHtml(val)}" ${isChecked ? 'checked' : ''} class="col-filter-cb leaf-cb"><label for="${id}">${escFilterHtml(val)}</label></div>`,
            );
        });
        updateParentCheckboxes();
        $('.year-cb').on('change', function () {
            let y = $(this).data('year'),
                isChecked = $(this).is(':checked');
            $(`.month-cb[data-year="${y}"], .day-cb[data-year="${y}"]`).prop('checked', isChecked);
            updateParentCheckboxes();
        });
        $('.month-cb').on('change', function () {
            let y = $(this).data('year'),
                m = $(this).data('month'),
                isChecked = $(this).is(':checked');
            $(`.day-cb[data-year="${y}"][data-month="${m}"]`).prop('checked', isChecked);
            updateParentCheckboxes();
        });
        $('.day-cb, .leaf-cb').on('change', updateParentCheckboxes);
    } else {
        const itemsHtml = [];
        for (let i = 0; i < allData.length; i++) {
            const val = allData[i];
            const displayVal = val.trim() === '' ? '(Blank)' : escFilterHtml(val);
            const isChecked = isAllSelected || previouslySelected.includes(val);
            const id = 'flt_' + i;
            itemsHtml.push(
                `<div class="filter-item filter-row-item"><input type="checkbox" id="${id}" value="${escFilterHtml(val)}" ${isChecked ? 'checked' : ''} class="col-filter-cb"><label for="${id}">${displayVal}</label></div>`,
            );
        }
        listContainer.html(itemsHtml.join(''));
        listContainer.off('change', '.col-filter-cb').on('change', '.col-filter-cb', updateParentCheckboxes);
    }

    $('#filterSearchInput')
        .off('keyup')
        .on('keyup', function () {
            let keyword = $(this).val().toLowerCase();
            if (keyword === '') {
                $('.tree-node, .filter-row-item').show();
            } else {
                if ($('.tree-node').length === 0) {
                    $('.filter-row-item').each(function () {
                        $(this).toggle($(this).text().toLowerCase().indexOf(keyword) > -1);
                    });
                } else {
                    $('.tree-node, .filter-row-item').hide();
                    $('.filter-row-item, .tree-header').each(function () {
                        if ($(this).text().toLowerCase().indexOf(keyword) > -1) {
                            $(this).show();
                            $(this).parents('.tree-node').show();
                            $(this).parents('.tree-children').show();
                            $(this)
                                .parents('.tree-node')
                                .find('> .tree-header .toggle-icon')
                                .text('▼')
                                .addClass('text-blue-600');
                            if ($(this).hasClass('tree-header'))
                                $(this).siblings('.tree-children').find('.filter-row-item, .tree-node').show();
                        }
                    });
                }
            }
            updateParentCheckboxes();
        });

    if (window.innerWidth <= 768) {
        menu.css({
            top: '50%',
            left: '50%',
            transform: 'translate(-50%, -50%)',
            width: '90%',
            maxWidth: '350px',
            maxHeight: '80vh',
        }).show();
        if (!document.getElementById('mobileFilterOverlay')) {
            const overlay = document.createElement('div');
            overlay.id = 'mobileFilterOverlay';
            overlay.style.position = 'fixed';
            overlay.style.top = '0';
            overlay.style.left = '0';
            overlay.style.width = '100vw';
            overlay.style.height = '100vh';
            overlay.style.background = 'rgba(0,0,0,0.5)';
            overlay.style.zIndex = '9998';
            overlay.onclick = closeCustomFilter;
            document.body.appendChild(overlay);
        } else document.getElementById('mobileFilterOverlay').style.display = 'block';
    } else {
        let offset = $(iconElement).offset(),
            leftPos = offset.left - 200;
        if (leftPos < 0) leftPos = 10;
        menu.css({
            top: offset.top + 25 + 'px',
            left: leftPos + 'px',
            transform: 'none',
        }).show();
    }
    $('#filterSearchInput').val('').focus();
}

function closeCustomFilter() {
    $('#excelFilterMenu').hide();
    const overlay = document.getElementById('mobileFilterOverlay');
    if (overlay) overlay.style.display = 'none';
}

function applyCustomFilter() {
    const cbs = document.querySelectorAll('#filterChecklist .col-filter-cb');
    const selectedValues = [];
    const totalVisible = cbs.length;
    let checkedCount = 0;

    for (let i = 0; i < totalVisible; i++) {
        if (cbs[i].checked) {
            selectedValues.push(cbs[i].value);
            checkedCount++;
        }
    }

    closeCustomFilter();
    pinnedVisibleDbIds.clear();

    let targetTh = $('#erpTable th').filter(function () {
        return $(this).find('.col-title-text').text().trim() === currentFilterColName;
    });
    if (targetTh.length > 0) {
        const icon = targetTh.find('.filter-icon');
        if (checkedCount === totalVisible || checkedCount === 0) {
            activeFilters[currentFilterColName] = [];
            icon.removeClass('filter-active').text('filter_list');
        } else {
            activeFilters[currentFilterColName] = selectedValues;
            icon.addClass('filter-active').text('filter_alt');
        }
    }

    const $searchInput = $('.dataTables_filter input');
    const currentSearchText = $searchInput.val() || '';
    const currentMode = $('#searchModeSelector').val() || globalSearchMode || 'general';

    const getColIdxByMatch = (aliases) => {
        return cachedHeaders.findIndex((h) => {
            const norm = h.replace(/[^A-Z0-9]/gi, '').toUpperCase();
            return aliases.some((a) => norm.includes(a.replace(/[^A-Z0-9]/gi, '').toUpperCase()));
        });
    };

    requestAnimationFrame(() => {
        if (currentMode === 'general') {
            erpDataTable.search(currentSearchText).draw();
        } else {
            erpDataTable.search('');
            let targetColIdx = -1;
            if (currentMode === 'plate') targetColIdx = getColIdxByMatch(['PLATENUMBER', 'PLATENO']);
            else if (currentMode === 'iqama') targetColIdx = getColIdxByMatch(['IQAMANUMBER', 'IQAMANO']);
            else if (currentMode === 'driver') targetColIdx = getColIdxByMatch(['DRIVERNAME']);
            else if (currentMode === 'driver_mob') targetColIdx = getColIdxByMatch(['MOBILE', 'DRIVERMOBILE']);
            else if (currentMode === 'owner') targetColIdx = getColIdxByMatch(['OWNERNAME', 'OWNER']);
            else if (currentMode === 'owner_mob')
                targetColIdx = getColIdxByMatch(['OWNERNUMBER', 'OWNERMOBILE', 'MOBILEOWNER']);

            if (targetColIdx !== -1) {
                erpDataTable.column(targetColIdx).search(currentSearchText).draw();
            } else {
                erpDataTable.search(currentSearchText).draw();
            }
        }
        $searchInput.val(currentSearchText);
    });
}

function openAddColumnModal() {
    document.getElementById('userDropdownMenu').classList.remove('show');
    if (currentUser.role === 'Viewer') return showToast('Access Denied.', 'error');
    $('#newColName').val('');
    $('#newColType').val('varchar');
    $('#colModalOverlay').css('display', 'flex');
    $('#newColName').focus();
}

async function submitNewColumn() {
    let colName = $('#newColName').val().trim(),
        colType = $('#newColType').val();
    if (colName === '') return showToast('Name cannot be empty.', 'error');
    $('#colModalOverlay').hide();
    showToast('Adding...', 'info');
    const res = await fetch('/api/add-column', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ colName: colName, colType: colType }),
    });
    const data = await res.json();
    if (data.success) {
        showToast('Added!', 'success');
        fetchData(true);
    } else showToast(data.message, 'error');
}

function toggleAllColumns(show) {
    $('.col-vis-cb').prop('checked', show);
    if (erpDataTable) {
        erpDataTable.columns().visible(show, false);
        erpDataTable.columns.adjust().draw(false);
    }
}

function openColVisModal() {
    $('#colVisSearch').val(''); // Clear search input when opening
    document.getElementById('colVisList').innerHTML = '';
    erpDataTable.columns().every(function (index) {
        let title = cachedHeaders[index];
        if (!title) return;
        $('#colVisList').append(
            `<div class="col-vis-item"><input type="checkbox" class="col-vis-cb" id="col_${index}" ${this.visible() ? 'checked' : ''} onchange="erpDataTable.column(${index}).visible(this.checked)" style="margin:0; width: 16px; height: 16px;"><label for="col_${index}" style="cursor:pointer; width:100%; font-size:13px; font-weight:600;">${title}</label></div>`,
        );
    });
    $('#colVisModalOverlay').css('display', 'flex');
    setTimeout(() => $('#colVisSearch').focus(), 100); // Auto focus on search box
}

// 🟢 NEW FUNCTION: Filter columns based on search input
function filterColVis(keyword) {
    const lowerKw = keyword.toLowerCase().trim();
    $('.col-vis-item').each(function () {
        const labelText = $(this).find('label').text().toLowerCase();
        if (labelText.includes(lowerKw)) {
            $(this).show();
        } else {
            $(this).hide();
        }
    });
}

let editingRowDbId = null;
let isCloneMode = false;
let editingRowOriginalValues = {};
let isSubmittingEntry = false;
function openAddEntryModal(dbId = null, clone = false) {
    if (typeof dbId === 'object') dbId = null; // Click object block
    document.getElementById('userDropdownMenu').classList.remove('show');
    if (currentUser.role === 'Viewer') return showToast('Access Denied.', 'error');

    isCloneMode = Boolean(clone);
    editingRowDbId = isCloneMode ? null : dbId;
    const sourceDbId = dbId; // For populating data from the existing row

    // 🟢 SN വാല്യൂ കണ്ടുപിടിച്ച് ഹെഡർ ബാഡ്ജിൽ സെറ്റ് ചെയ്യുന്നു
    let currentModalSN = globalNextSN;
    if (sourceDbId && !isCloneMode) {
        let $sourceRow = $(`#erpTable tbody tr[data-sheetrow="${sourceDbId}"]`);
        currentModalSN =
            $sourceRow.find(`td[data-colname="SN"]`).text().trim() ||
            $sourceRow.find('td.sn-column').text().trim() ||
            globalNextSN;
    }
    $('#entryModalSnBadge').text('SN :: ' + currentModalSN);
    $('#entryModalSnInput').val(currentModalSN);

    if (isCloneMode) {
        $('#entryModalTitle').text('Clone Record (New Cycle Entry)');
        $('#entryModalOverlay .btn-primary').show(); // Save & New
        $('#entryModalOverlay .btn-success').text('Save Cloned Entry');
    } else if (editingRowDbId) {
        $('#entryModalTitle').text('Edit Entire Row');
        $('#entryModalOverlay .btn-primary').hide(); // Hide 'Save & New' when editing
        $('#entryModalOverlay .btn-success').text('Update Record');
    } else {
        $('#entryModalTitle').text('Create New Entry');
        $('#entryModalOverlay .btn-primary').show();
        $('#entryModalOverlay .btn-success').text('Save Entry');
    }

    $('#dynamicFormFields').empty();
    let listsHtml = '';
    const suggestionTargetCols = [
        'PLATE NO',
        'PLATE NUMBER',
        'TYPE OF VEHICLE',
        'VEHICLE TYPE',
        'SITE',
        'CUSTOMER',
        'OWNER',
        'OWNER NAME',
        'DRIVER NAME',
        'NATIONALITY',
        'FIELD COORDINATOR',
        'FIELD CO',
        'SITE COORDINATOR',
        'SITE CO',
    ];
    cachedHeaders.forEach((header, index) => {
        let colUpper = header.replace(/\s+/g, ' ').trim().toUpperCase();
        if (suggestionTargetCols.includes(colUpper)) {
            let uniqueVals = new Set();
            if (erpDataTable) {
                erpDataTable
                    .column(index)
                    .data()
                    .each((val) => {
                        if (val && String(val).trim() !== '') {
                            String(val)
                                .split(/\r?\n/)
                                .forEach((part) => {
                                    let p = part.replace(/^\d+\.\s*/, '').trim();
                                    if (!p) return;
                                    let cleanVal = isPersonNameColumn(header) ? formatPersonName(p) : p;
                                    uniqueVals.add(cleanVal);
                                });
                        }
                    });
            }
            let optionsHtml = Array.from(uniqueVals)
                .sort()
                .map((v) => `<option value="${String(v).replace(/"/g, '&quot;')}">`)
                .join('');
            listsHtml += `<datalist id="datalist_entry_${index}">${optionsHtml}</datalist>`;
        }
    });

    // 🟢 Dynamic Dependent Datalists (Populated on Owner / Driver / Plate selection)
    listsHtml += `
    <datalist id="datalist_dyn_owner_mob"></datalist>
    <datalist id="datalist_dyn_driver_mob"></datalist>
    <datalist id="datalist_dyn_driver_nat"></datalist>
    <datalist id="datalist_dyn_driver_iqama"></datalist>
    <datalist id="datalist_dyn_plate_chassis"></datalist>
    <datalist id="datalist_dyn_plate_serial"></datalist>
  `;
    $('#dynamicFormFields').append(listsHtml);

    // 🟢 ഒഴിവാക്കേണ്ട കോളങ്ങൾ (PAY FROM, OFFICE REMARK എന്നിവ Others-ലേക്ക് വരാൻ അനുവദിച്ചു)
    const excludedCols = [
        'SN',
        'DAYS WORKED',
        'MUBARAK REMARK',
        'LAST WORKING DAY',
        'RELEASE DATE',
        'RELEASED DATE',
        'REPLACED DATE',
        'REPLACEDATE',
        'REPLACED NEW VEHICLE',
        'DRIVER STATUS REMARK',
        'OD WRK END',
        'OLD DRIVER NAME',
        'OD MOB',
        'INFORMATION RECEIVED BY',
        'INFORMATIONRECEIVEDBY',
        'LAST LOG SHEET AVAILABLE ON',
        'LASTLOGSHEETAVAILABLEON',
        'VAT NO',
        'CRN',
        'CR NO',
        'PROJECT NAME',
        'PROJECTNAME',
    ];

    // നോർമലൈസേഷൻ ഹെൽപ്പർ (Spaces, punctuations നീക്കം ചെയ്ത് താരതമ്യം ചെയ്യാൻ)
    const normStr = (s) =>
        String(s || '')
            .replace(/[^A-Z0-9]/gi, '')
            .toUpperCase();

    // 5 സെക്ഷനുകളിലെയും കൃത്യമായ ഫീൽഡ് ഓർഡർ
    const section1Keys = [
        'ASSETCODE',
        'EQUIPMENTREACHEDATSITE',
        'WORKSTART',
        'PLATENUMBER',
        'PLATENO',
        'TYPEOFVEHICLE',
        'VEHICLETYPE',
        'RATE',
        'SITE',
        'IFSUB',
        'COMPANY',
        'CUSTOMER',
        'STATUS',
        'STATUSREMARK',
        'OLDVEHICLE',
        'CHASISNO',
        'CHASISNO.',
        'SERIALNUMBER',
        'SERIALNO',
        'MODEL',
        'ORIGINALMODEL',
        'EQINSURANSEEXPIREDATE',
        'EQINSURAN',
        'FAHSMVPIEXPIRE',
        'FAHSMVPI',
        'EQTUVEXPIREDATE',
        'EQTUVEXPIRE',
        'REMARK',
        'PROJECTNAME',
    ];

    const section2Keys = [
        'OWNER',
        'OWNERNAME',
        'OWNERNUMBER',
        'MOBILEOWNER',
        'MOBILENUMBEROWNER',
        'VATBILLORNOT',
        'VATBILLSTATUS',
    ];

    const section3Keys = [
        'DRIVERNAME',
        'MOBILE',
        'MOBILES',
        'NATIONALITY',
        'IQAMANUMBER',
        'IQAMANO',
        'IQAMAEXPIREDATE',
        'IQAMAEXPIRE',
        'LICENSEEXPIREDATE',
        'LICENCEEXPIREDATE',
        'LICENSEEXPIRE',
        'LICENCEEXPIRE',
        'OPERATORTUVEXPIREDATE',
        'OPERATORTUVEXPIRE',
    ];

    const section4Keys = ['FIELDCOORDINATOR', 'FIELDCO', 'SITECOORDINATOR', 'SITECO', 'REMARKS'];

    // ഹെഡർ ഇൻപുട്ട് ജനറേഷൻ
    let generatedHtmlMap = {};
    cachedHeaders.forEach((header, index) => {
        let colTypeObj = cachedColTypes.find((c) => c.name === header),
            cType = colTypeObj ? colTypeObj.type : 'varchar',
            colUpper = header.replace(/\s+/g, ' ').trim().toUpperCase(),
            norm = normStr(header);

        if (excludedCols.some((exc) => normStr(exc) === norm)) return;

        let isDateCol =
            cType === 'date' ||
            colUpper.includes('DATE') ||
            colUpper.includes('EXPIRE') ||
            colUpper.includes('EQUIPMENT REACHED') ||
            colUpper === 'LAST WORKING DAY' ||
            colUpper === 'WORK START';
        let isIntCol = cType === 'int';

        let isSuggestionCol = suggestionTargetCols.includes(colUpper);
        let listAttr = isSuggestionCol ? `list="datalist_entry_${index}"` : '';

        if (colUpper === 'OLD VEHICLE') {
            let plateIdx = cachedHeaders.findIndex(
                (h) => h.replace(/\s+/g, ' ').trim().toUpperCase() === 'PLATE NUMBER',
            );
            if (plateIdx !== -1) {
                listAttr = `list="datalist_entry_${plateIdx}"`;
            }
        } else if (['OWNERNUMBER', 'MOBILEOWNER', 'MOBILENUMBEROWNER'].includes(norm)) {
            listAttr = `list="datalist_dyn_owner_mob"`;
        } else if (['MOBILE', 'MOBILES', 'DRIVERMOBILE'].includes(norm)) {
            listAttr = `list="datalist_dyn_driver_mob"`;
        } else if (['IQAMANUMBER', 'IQAMANO'].includes(norm)) {
            listAttr = `list="datalist_dyn_driver_iqama"`;
        } else if (['CHASISNO', 'CHASSISNO', 'CHASSISNUMBER'].includes(norm)) {
            listAttr = `list="datalist_dyn_plate_chassis"`;
        } else if (['SERIALNUMBER', 'SERIALNO'].includes(norm)) {
            listAttr = `list="datalist_dyn_plate_serial"`;
        }

        let inputHtml = `<input type="text" class="modal-input entry-input" data-colname="${header}" ${listAttr}>`;

        if (isDateCol) {
            inputHtml = `<input type="date" class="modal-input entry-input" data-colname="${header}">`;
        } else if (isIntCol) {
            inputHtml = `<input type="number" class="modal-input entry-input" data-colname="${header}">`;
        } else if (['REMARK', 'REMARKS', 'DRIVER LOG'].includes(colUpper) || colUpper.includes('REMARK')) {
            inputHtml = `<textarea class="modal-input entry-input" data-colname="${header}" style="height: 38px; min-height: 38px; padding: 7px 10px; resize: vertical; margin-bottom: 0; box-sizing: border-box; line-height: 1.4;"></textarea>`;
        } else if (colUpper === 'IF SUB') {
            inputHtml = `<select class="modal-input entry-input" data-colname="${header}"><option value="">(Blank)</option><option value="Sub">Sub</option></select>`;
        } else if (colUpper === 'STATUS') {
            inputHtml = `<select class="modal-input entry-input" data-colname="${header}"><option value="">Select Status</option><option value="Running">Running</option><option value="Released">Released</option><option value="Replaced">Replaced</option><option value="Ideal">Ideal</option><option value="Mobilizing">Mobilizing</option></select>`;
        } else if (colUpper === 'COMPANY') {
            let optionsCompHtml = DYNAMIC_COMPANIES.map(function (o) {
                return `<option value="${o.replace(/"/g, '&quot;')}">${o}</option>`;
            }).join('');
            optionsCompHtml += `<option value="ADD_NEW_COMPANY" style="font-weight:bold; color:#2563eb;">+ Add New Company</option>`;
            inputHtml = `<select class="modal-input entry-input company-modal-select" data-colname="${header}" onchange="handleModalCompanyChange(this)"><option value="">Select Company</option>${optionsCompHtml}</select>`;
        } else if (colUpper === 'VAT BILL OR NOT') {
            inputHtml = `<select class="modal-input entry-input" data-colname="${header}"><option value="">Select Option</option><option value="Yes">Yes</option><option value="No">No</option><option value="Partial">Partial</option></select>`;
        } else if (colUpper === 'SITE' && currentUser.role !== 'Admin' && currentUser.role !== 'Super Admin') {
            inputHtml = `<input type="text" class="modal-input entry-input" data-colname="${header}" value="${currentUser.site}" readonly style="background-color:#f8fafc; cursor:not-allowed;">`;
        }

        generatedHtmlMap[norm] =
            `<div class="form-group"><label class="form-label" style="display:block; margin-bottom:5px; font-weight:600; color:#334155; font-size:12px;">${header}</label>${inputHtml}</div>`;
    });

    // Dynamic Status Fields (Status field-ന് സമീപം കാണിക്കാൻ)
    const statusDynamicBlock = `
    <div class="form-group dyn-status-field" id="group_dyn_lwd" style="display: none;">
      <label class="form-label" style="display:block; margin-bottom:5px; font-weight:600; color:#0284c7; font-size:12px;">Last Working Day <span style="color:#ef4444;">*</span></label>
      <input type="date" class="modal-input entry-input" data-colname="LAST WORKING DAY" id="dyn_input_lwd">
    </div>
    <div class="form-group dyn-status-field" id="group_dyn_rel_date" style="display: none;">
      <label class="form-label" style="display:block; margin-bottom:5px; font-weight:600; color:#0284c7; font-size:12px;">Release Date <span style="color:#ef4444;">*</span></label>
      <input type="date" class="modal-input entry-input" data-colname="RELEASE DATE" id="dyn_input_reldate">
    </div>
    <div class="form-group dyn-status-field" id="group_dyn_rep_date" style="display: none;">
      <label class="form-label" style="display:block; margin-bottom:5px; font-weight:600; color:#0284c7; font-size:12px;">Replaced Date <span style="color:#ef4444;">*</span></label>
      <input type="date" class="modal-input entry-input" data-colname="REPLACED DATE" id="dyn_input_repdate">
    </div>
    <div class="form-group dyn-status-field" id="group_dyn_rep_veh" style="display: none;">
      <label class="form-label" style="display:block; margin-bottom:5px; font-weight:600; color:#0284c7; font-size:12px;">Replaced New Vehicle</label>
      <input type="text" class="modal-input entry-input uppercase-input" data-colname="REPLACED NEW VEHICLE" id="dyn_input_repveh" placeholder="e.g. 5678 BCD">
    </div>
    <div class="form-group dyn-status-field" id="group_dyn_info_received" style="display: none;">
      <label class="form-label" style="display:block; margin-bottom:5px; font-weight:600; color:#0284c7; font-size:12px;">Information Received By</label>
      <input type="text" class="modal-input entry-input" data-colname="INFORMATION RECEIVED BY" id="dyn_input_inforeceived" placeholder="Received by...">
    </div>
  `;

    let usedNorms = new Set();
    const buildSectionHtml = (targetKeys, includeStatusDyn = false) => {
        let html = '';
        targetKeys.forEach((k) => {
            let matchedNorm = Object.keys(generatedHtmlMap).find((n) => n === k && !usedNorms.has(n));
            if (matchedNorm) {
                html += generatedHtmlMap[matchedNorm];
                usedNorms.add(matchedNorm);
                if (includeStatusDyn && matchedNorm === 'STATUS') {
                    html += statusDynamicBlock;
                }
            }
        });
        return html;
    };

    let sec1Html = buildSectionHtml(section1Keys, true);
    let sec2Html = buildSectionHtml(section2Keys);
    let sec3Html = buildSectionHtml(section3Keys);
    let sec4Html = buildSectionHtml(section4Keys);

    // Others കാറ്റഗറി: ബാക്കി വന്ന എല്ലാ ഫീൽഡുകളും ഇതിൽ ചേർക്കുന്നു
    let sec5Html = '';
    Object.keys(generatedHtmlMap).forEach((norm) => {
        if (!usedNorms.has(norm)) {
            sec5Html += generatedHtmlMap[norm];
            usedNorms.add(norm);
        }
    });

    const wrapSection = (title, icon, content) => {
        if (!content || content.trim() === '') return '';
        return `
      <div class="entry-section-container">
        <div class="entry-section-header">
          <span class="material-icons" style="font-size: 16px;">${icon}</span>
          <span>${title}</span>
        </div>
        <div class="entry-section-grid">
          ${content}
        </div>
      </div>
    `;
    };

    let fullFormHtml = '';
    fullFormHtml += wrapSection('1. Vehicle & Company Info', 'directions_car', sec1Html);
    const natColIdx = cachedHeaders.findIndex((h) => normStr(h) === 'NATIONALITY');
    const natDatalistAttr = natColIdx !== -1 ? `list="datalist_entry_${natColIdx}"` : '';

    const modalDualDriverBlock = sec3Html
        ? `
      <div class="form-group" style="display: flex; align-items: flex-end;">
        <button type="button" id="btnModalDualDriver" class="btn btn-outline" onclick="toggleModalDualDriver()" style="width: 100%; height: 40px; margin-bottom: 15px; padding: 0 12px; display: inline-flex; align-items: center; justify-content: center; gap: 6px; font-size: 12px; font-weight: 600; border-style: dashed; color: #0284c7; border-color: #38bdf8; background: #f0f9ff; white-space: nowrap;">
          <span class="material-icons" style="font-size: 16px;">group_add</span>
          + Add Dual Driver
        </button>
      </div>
      <div id="modalDualDriverSection" style="grid-column: 1 / -1; display: none; margin-top: 6px; padding: 12px; border: 1px dashed #38bdf8; border-radius: 8px; background: #f0f9ff;">
        <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px;">
          <span style="font-size: 12px; font-weight: 700; color: #0284c7;">2ND SHIFT / DUAL DRIVER DETAILS</span>
          <button type="button" onclick="toggleModalDualDriver(false)" style="border: none; background: transparent; color: #dc2626; font-size: 12px; font-weight: 700; cursor: pointer;">Remove</button>
        </div>
        <div class="entry-section-grid">
          <div class="form-group"><label class="form-label" style="display:block; margin-bottom:5px; font-weight:600; color:#334155; font-size:12px;">Driver 2 Name</label><input type="text" class="modal-input" id="mDrv2Name"></div>
          <div class="form-group"><label class="form-label" style="display:block; margin-bottom:5px; font-weight:600; color:#334155; font-size:12px;">Driver 2 Mobile</label><input type="text" class="modal-input" id="mDrv2Mob"></div>
          <div class="form-group"><label class="form-label" style="display:block; margin-bottom:5px; font-weight:600; color:#334155; font-size:12px;">Driver 2 Nationality</label><input type="text" class="modal-input" id="mDrv2Nat" ${natDatalistAttr}></div>
          <div class="form-group"><label class="form-label" style="display:block; margin-bottom:5px; font-weight:600; color:#334155; font-size:12px;">Driver 2 Iqama Number</label><input type="text" class="modal-input" id="mDrv2IqamaNo"></div>
          <div class="form-group"><label class="form-label" style="display:block; margin-bottom:5px; font-weight:600; color:#334155; font-size:12px;">Driver 2 Iqama Expire Date</label><input type="date" class="modal-input" id="mDrv2IqamaExp"></div>
          <div class="form-group"><label class="form-label" style="display:block; margin-bottom:5px; font-weight:600; color:#334155; font-size:12px;">Driver 2 License Expire Date</label><input type="date" class="modal-input" id="mDrv2LicExp"></div>
        </div>
      </div>`
        : '';

    fullFormHtml += wrapSection('2. Owner Info', 'badge', sec2Html);
    fullFormHtml += wrapSection('3. Driver Info', 'person', sec3Html + modalDualDriverBlock);
    fullFormHtml += wrapSection('4. Co-Ordinators Info', 'support_agent', sec4Html);
    fullFormHtml += wrapSection('5. Others', 'more_horiz', sec5Html);

    $('#dynamicFormFields').append(fullFormHtml);

    // 🟢 Status select cheyyumbol inline aayi flow cheyyunna toggle function
    function updateModalStatusToggle(statusVal) {
        let s = String(statusVal || '')
            .trim()
            .toLowerCase();
        const grpLwd = $('#group_dyn_lwd');
        const grpRel = $('#group_dyn_rel_date');
        const grpRep = $('#group_dyn_rep_date');
        const grpRepVeh = $('#group_dyn_rep_veh');
        const grpInfoRec = $('#group_dyn_info_received');

        if (s === 'released') {
            grpLwd.show();
            grpRel.show();
            grpRep.hide();
            grpRepVeh.hide();
            grpInfoRec.show();
        } else if (s === 'replaced') {
            grpLwd.show();
            grpRel.hide();
            grpRep.show();
            grpRepVeh.show();
            grpInfoRec.show();
        } else if (s === 'ideal') {
            grpLwd.hide();
            grpRel.hide();
            grpRep.hide();
            grpRepVeh.hide();
            grpInfoRec.show();
        } else {
            grpLwd.hide();
            grpRel.hide();
            grpRep.hide();
            grpRepVeh.hide();
            grpInfoRec.hide();
        }
    }

    // Event listener for Status Select Dropdown
    $(document).off('change', ".entry-input[data-colname='STATUS'], .entry-input[data-colname='Status']");
    $(document).on('change', ".entry-input[data-colname='STATUS'], .entry-input[data-colname='Status']", function () {
        updateModalStatusToggle($(this).val());
    });

    // 🟢 FIX: WORK START മാറ്റുമ്പോൾ DRIVER START DATE തനിയെ അപ്ഡേറ്റ് ആകാൻ ഈവന്റ് നൽകുന്നു
    $(document).off('change', ".entry-input[data-colname='WORK START'], .entry-input[data-colname='Work Start']");
    $(document).on(
        'change',
        ".entry-input[data-colname='WORK START'], .entry-input[data-colname='Work Start']",
        function () {
            let wsVal = $(this).val();
            let $drvStart = $('.entry-input').filter(function () {
                let c = String($(this).data('colname')).replace(/\s+/g, '').toUpperCase();
                return c === 'DRIVERSTARTDATE' || c === 'DRIVERSTART';
            });
            if ($drvStart.length && (!$drvStart.val() || $drvStart.val() === '')) {
                $drvStart.val(wsVal);
            }
        },
    );

    $(document)
        .off('contextmenu.dateSync', '#dynamicFormFields .form-group label.form-label')
        .on('contextmenu.dateSync', '#dynamicFormFields .form-group label.form-label', function (e) {
            const $thisInput = $(this).closest('.form-group').find('.entry-input');
            if (!$thisInput.length) return;
            const thisNorm = normStr($thisInput.data('colname'));
            if (thisNorm !== 'EQUIPMENTREACHEDATSITE' && thisNorm !== 'WORKSTART') return;

            e.preventDefault();
            const $eqInput = $('#dynamicFormFields .entry-input').filter(function () {
                return normStr($(this).data('colname')) === 'EQUIPMENTREACHEDATSITE';
            });
            const $wsInput = $('#dynamicFormFields .entry-input').filter(function () {
                return normStr($(this).data('colname')) === 'WORKSTART';
            });
            if (!$eqInput.length || !$wsInput.length) return;

            const eqVal = $eqInput.val();
            const wsVal = $wsInput.val();

            if (thisNorm === 'EQUIPMENTREACHEDATSITE') {
                if (eqVal) {
                    $wsInput.val(eqVal).trigger('change');
                    showToast('Work Start synced with Equipment Reached at Site', 'success');
                } else if (wsVal) {
                    $eqInput.val(wsVal).trigger('change');
                    showToast('Equipment Reached at Site synced with Work Start', 'success');
                }
            } else {
                if (wsVal) {
                    $eqInput.val(wsVal).trigger('change');
                    showToast('Equipment Reached at Site synced with Work Start', 'success');
                } else if (eqVal) {
                    $wsInput.val(eqVal).trigger('change');
                    showToast('Work Start synced with Equipment Reached at Site', 'success');
                }
            }
        });

    // If editing an existing row OR cloning an existing row:
    if (sourceDbId) {
        let $row = $(`#erpTable tbody tr[data-sheetrow="${sourceDbId}"]`);

        // Strict fields that MUST be wiped clean on clone
        const cloneBlankCols = [
            'LASTWORKINGDAY',
            'RELEASEDATE',
            'RELEASEDDATE',
            'REPLACEDDATE',
            'REPLACEDATE',
            'DAYSWORKED',
            'REPLACEDNEWVEHICLE',
            'OLDVEHICLE',
            'ODWRKEND',
            'OLDDRIVERNAME',
            'ODMOB',
            'DRIVERSTATUSREMARK',
            'WORKSTART',
            'EQUIPMENTREACHEDATSITE',
            'INFORMATIONRECEIVEDBY',
        ];

        $('.entry-input').each(function () {
            let colName = $(this).data('colname');
            if (colName === 'SN') return;
            let colClean = String(colName)
                .replace(/[^A-Z0-9]/gi, '')
                .toUpperCase();

            if (isCloneMode) {
                if (colClean === 'STATUS') {
                    $(this).val('Running');
                    return;
                }

                if (cloneBlankCols.includes(colClean)) {
                    $(this).val('');
                    return;
                }
            }

            let val = $row.find(`td[data-colname="${colName}"]`).text().trim();
            const firstLine = val.split(/\r?\n/)[0].trim();
            if (colClean === 'DRIVERNAME' && val.includes('\n')) {
                const lines = val.split(/\r?\n/);
                $(this).val(lines[0].replace(/^\d+\.\s*/, '').trim());
                $('#mDrv2Name').val((lines[1] || '').replace(/^\d+\.\s*/, '').trim());
                toggleModalDualDriver(true);
            } else if (
                val.includes('\n') &&
                [
                    'MOBILE',
                    'MOBILES',
                    'NATIONALITY',
                    'IQAMANUMBER',
                    'IQAMANO',
                    'IQAMAEXPIREDATE',
                    'IQAMAEXPIRE',
                    'LICENSEEXPIREDATE',
                    'LICENCEEXPIREDATE',
                    'LICENSEEXPIRE',
                    'LICENCEEXPIRE',
                ].includes(colClean)
            ) {
                const lines = val.split(/\r?\n/);
                const l1 = (lines[0] || '').trim();
                const l2 = (lines[1] || '').trim();
                $(this).val($(this).attr('type') === 'date' && l1 ? convertToInputDate(l1) : l1);
                if (colClean === 'MOBILE' || colClean === 'MOBILES') $('#mDrv2Mob').val(l2);
                else if (colClean === 'NATIONALITY') $('#mDrv2Nat').val(l2);
                else if (colClean === 'IQAMANUMBER' || colClean === 'IQAMANO') $('#mDrv2IqamaNo').val(l2);
                else if (colClean.includes('IQAMAEXPIRE')) $('#mDrv2IqamaExp').val(l2 ? convertToInputDate(l2) : '');
                else if (colClean.includes('LICEN')) $('#mDrv2LicExp').val(l2 ? convertToInputDate(l2) : '');
                toggleModalDualDriver(true);
            } else if ($(this).attr('type') === 'date' && firstLine) {
                $(this).val(convertToInputDate(firstLine));
            } else {
                $(this).val(val);
            }

            // Lock Driver Name & Mobile only in normal Edit Entire Row (NOT in Clone)
            if (!isCloneMode && (colClean === 'DRIVERNAME' || colClean === 'MOBILE' || colClean === 'MOBILES')) {
                $(this)
                    .prop('readonly', true)
                    .css({
                        'background-color': '#f1f5f9',
                        cursor: 'not-allowed',
                        border: '1px solid #cbd5e1',
                    })
                    .attr(
                        'title',
                        'Please update driver details via Driver Management (Right-click Driver Name or SN)',
                    );
            }
        });

        if (!isCloneMode) {
            let snVal = $row.find(`td[data-colname="SN"]`).text().trim() || $row.find('td.sn-column').text().trim();
            $(".entry-input[data-colname='SN']").val(snVal);
        } else {
            $(".entry-input[data-colname='SN']").val(globalNextSN);
        }
    }

    let currentModalStatus = $('.entry-input')
        .filter(function () {
            return String($(this).data('colname')).toUpperCase() === 'STATUS';
        })
        .val();
    updateModalStatusToggle(currentModalStatus);

    // 🟢 ISOLATED DEPENDENT SUGGESTIONS ENGINE (Suggestions Only - Never Auto-Fills)
    function refreshDependentSuggestions() {
        if (!erpDataTable) return;
        const allRows = erpDataTable.rows().data().toArray();
        const findColIdx = (norms) => cachedHeaders.findIndex((h) => norms.includes(normStr(h)));

        const idxOwner = findColIdx(['OWNER', 'OWNERNAME']);
        const idxOwnerMob = findColIdx(['OWNERNUMBER', 'MOBILEOWNER', 'MOBILENUMBEROWNER']);
        const idxDrv = findColIdx(['DRIVERNAME']);
        const idxDrvMob = findColIdx(['MOBILE', 'MOBILES', 'DRIVERMOBILE']);
        const idxDrvNat = findColIdx(['NATIONALITY']);
        const idxDrvIqama = findColIdx(['IQAMANUMBER', 'IQAMANO']);
        const idxPlate = findColIdx(['PLATENUMBER', 'PLATENO']);
        const idxChassis = findColIdx(['CHASISNO', 'CHASSISNO', 'CHASSISNUMBER']);
        const idxSerial = findColIdx(['SERIALNUMBER', 'SERIALNO']);

        const getModalVal = (norms) => {
            let val = '';
            $('.entry-input').each(function () {
                if (norms.includes(normStr($(this).data('colname')))) {
                    val = String($(this).val() || '').trim();
                }
            });
            return val;
        };

        const buildDatalistOpts = (setObj) =>
            Array.from(setObj)
                .sort()
                .map((v) => `<option value="${String(v).replace(/"/g, '&quot;')}">`)
                .join('');

        // 1. Owner -> Owner Number Suggestions
        const selOwner = getModalVal(['OWNER', 'OWNERNAME']).toLowerCase();
        const ownerMobs = new Set();
        if (idxOwner !== -1 && idxOwnerMob !== -1 && selOwner) {
            allRows.forEach((r) => {
                const rOwner = String(r[idxOwner] || '')
                    .trim()
                    .toLowerCase();
                const rMob = String(r[idxOwnerMob] || '').trim();
                if (rOwner === selOwner && rMob) ownerMobs.add(rMob);
            });
        }
        $('#datalist_dyn_owner_mob').html(buildDatalistOpts(ownerMobs));

        // 2. Driver Name -> Mobile, Nationality, Iqama Number Suggestions
        const selDrv = getModalVal(['DRIVERNAME']).toLowerCase();
        const drvMobs = new Set();
        const drvNats = new Set();
        const drvIqamas = new Set();
        if (idxDrv !== -1 && selDrv) {
            allRows.forEach((r) => {
                const rDrv = String(r[idxDrv] || '')
                    .trim()
                    .toLowerCase();
                if (rDrv === selDrv) {
                    if (idxDrvMob !== -1 && r[idxDrvMob]) drvMobs.add(String(r[idxDrvMob]).trim());
                    if (idxDrvNat !== -1 && r[idxDrvNat]) drvNats.add(formatPersonName(String(r[idxDrvNat]).trim()));
                    if (idxDrvIqama !== -1 && r[idxDrvIqama]) drvIqamas.add(String(r[idxDrvIqama]).trim());
                }
            });
        }
        $('#datalist_dyn_driver_mob').html(buildDatalistOpts(drvMobs));
        $('#datalist_dyn_driver_iqama').html(buildDatalistOpts(drvIqamas));

        // Update Nationality list: If driver has known nationalities, show them; otherwise keep all DB nationalities
        const natInput = $('.entry-input').filter(function () {
            return normStr($(this).data('colname')) === 'NATIONALITY';
        });
        if (natInput.length) {
            if (drvNats.size > 0) {
                $('#datalist_dyn_driver_nat').html(buildDatalistOpts(drvNats));
                natInput.attr('list', 'datalist_dyn_driver_nat');
            } else if (idxDrvNat !== -1) {
                natInput.attr('list', `datalist_entry_${idxDrvNat}`);
            }
        }

        // 3. Plate Number -> Chassis No & Serial Number Suggestions
        const selPlate = formatPlateNumber(getModalVal(['PLATENUMBER', 'PLATENO'])).toUpperCase();
        const plateChassis = new Set();
        const plateSerials = new Set();
        if (idxPlate !== -1 && selPlate) {
            allRows.forEach((r) => {
                const rPlate = formatPlateNumber(String(r[idxPlate] || '')).toUpperCase();
                if (rPlate === selPlate) {
                    if (idxChassis !== -1 && r[idxChassis]) plateChassis.add(String(r[idxChassis]).trim());
                    if (idxSerial !== -1 && r[idxSerial]) plateSerials.add(String(r[idxSerial]).trim());
                }
            });
        }
        $('#datalist_dyn_plate_chassis').html(buildDatalistOpts(plateChassis));
        $('#datalist_dyn_plate_serial').html(buildDatalistOpts(plateSerials));
    }

    $(document)
        .off('input.depSuggest change.depSuggest', '.entry-input')
        .on('input.depSuggest change.depSuggest', '.entry-input', function () {
            const colClean = normStr($(this).data('colname'));
            if (['OWNER', 'OWNERNAME', 'DRIVERNAME', 'PLATENUMBER', 'PLATENO'].includes(colClean)) {
                refreshDependentSuggestions();
            }
        });

    // Run once on open (useful when Editing or Cloning a row)
    refreshDependentSuggestions();

    // Snapshot initial modal values so Edit mode only sends changed columns (prevents overwriting other users)
    editingRowOriginalValues = {};
    if (editingRowDbId) {
        $('.entry-input').each(function () {
            const cName = String($(this).data('colname') || '').trim();
            if (!cName) return;
            let val = ($(this).val() || '').trim();
            const colTypeObj = cachedColTypes.find((c) => c.name === cName);
            const cType = colTypeObj ? colTypeObj.type : 'varchar';
            const colUpper = cName.toUpperCase();
            const isDateCol =
                cType === 'date' ||
                colUpper.includes('DATE') ||
                colUpper.includes('EXPIRE') ||
                colUpper.includes('EQUIPMENT REACHED') ||
                colUpper === 'LAST WORKING DAY' ||
                colUpper === 'WORK START';
            if (isDateCol && val) val = formatToDDMMMYYYY(val);
            else if (isPersonNameColumn(cName) && val) val = formatPersonName(val);
            editingRowOriginalValues[cName] = val;
        });
    }

    $('#entryModalOverlay').css('display', 'flex');
}

function toggleModalDualDriver(forceState) {
    const sec = $('#modalDualDriverSection');
    const show = typeof forceState === 'boolean' ? forceState : !sec.is(':visible');
    if (show) {
        sec.slideDown(150);
        $('#btnModalDualDriver').hide();
    } else {
        sec.slideUp(150);
        $('#btnModalDualDriver').show();
        $('#mDrv2Name, #mDrv2Mob, #mDrv2Nat, #mDrv2IqamaNo, #mDrv2IqamaExp, #mDrv2LicExp').val('');
    }
}

async function submitNewEntry(keepOpen = false) {
    if (isSubmittingEntry) return;
    isSubmittingEntry = true;
    $('#entryModalOverlay .btn').prop('disabled', true);
    let rowDataObj = {};
    $('.entry-input').each(function () {
        let val = $(this).val().trim(),
            cName = String($(this).data('colname')).trim(),
            colTypeObj = cachedColTypes.find((c) => c.name === cName),
            cType = colTypeObj ? colTypeObj.type : 'varchar',
            colUpper = cName.toUpperCase(),
            isDateCol =
                cType === 'date' ||
                colUpper.includes('DATE') ||
                colUpper.includes('EXPIRE') ||
                colUpper.includes('EQUIPMENT REACHED') ||
                colUpper === 'LAST WORKING DAY' ||
                colUpper === 'WORK START';
        if (isDateCol && val) val = formatToDDMMMYYYY(val);
        else if (isPersonNameColumn(cName) && val) val = formatPersonName(val);
        rowDataObj[$(this).data('colname')] = val;
    });

    if ($('#modalDualDriverSection').is(':visible')) {
        const d2Name = formatPersonName($('#mDrv2Name').val().trim());
        const d2Mob = $('#mDrv2Mob').val().trim();
        const d2Nat = formatPersonName($('#mDrv2Nat').val().trim());
        const d2IqamaNo = $('#mDrv2IqamaNo').val().trim();
        const d2IqamaExp = $('#mDrv2IqamaExp').val() ? formatToDDMMMYYYY($('#mDrv2IqamaExp').val()) : '';
        const d2LicExp = $('#mDrv2LicExp').val() ? formatToDDMMMYYYY($('#mDrv2LicExp').val()) : '';

        if (d2Name || d2Mob || d2IqamaNo || d2IqamaExp || d2LicExp) {
            const findKey = (norms) =>
                Object.keys(rowDataObj).find((k) => norms.includes(k.replace(/[^A-Z0-9]/gi, '').toUpperCase()));
            const mergePair = (norms, v2, isName = false) => {
                const key = findKey(norms);
                if (!key) return;
                const v1 = String(rowDataObj[key] || '').trim();
                if (isName) {
                    const clean1 = v1.replace(/^\d+\.\s*/, '').trim();
                    const clean2 = v2.replace(/^\d+\.\s*/, '').trim();
                    rowDataObj[key] = `1. ${clean1}\n2. ${clean2}`;
                } else {
                    rowDataObj[key] = `${v1}\n${v2}`.trimEnd();
                }
            };

            mergePair(['DRIVERNAME'], d2Name, true);
            mergePair(['MOBILE', 'MOBILES', 'DRIVERMOBILE'], d2Mob);
            mergePair(['NATIONALITY'], d2Nat);
            mergePair(['IQAMANUMBER', 'IQAMANO'], d2IqamaNo);
            mergePair(['IQAMAEXPIREDATE', 'IQAMAEXPIRE'], d2IqamaExp);
            mergePair(['LICENSEEXPIREDATE', 'LICENCEEXPIREDATE', 'LICENSEEXPIRE', 'LICENCEEXPIRE'], d2LicExp);
        }
    }

    // 🟢 FIX: DRIVER START DATE അല്ലെങ്കിൽ EQUIPMENT REACHED AT SITE എംപ്റ്റി ആണെങ്കിൽ WORK START ഓട്ടോമാറ്റിക് ആയി വെക്കുന്നു
    let wsColKey = Object.keys(rowDataObj).find((k) => k.replace(/\s+/g, '').toUpperCase() === 'WORKSTART');
    let drvStartKey = Object.keys(rowDataObj).find((k) => k.replace(/\s+/g, '').toUpperCase() === 'DRIVERSTARTDATE');
    let eqReachedKey = Object.keys(rowDataObj).find(
        (k) => k.replace(/\s+/g, '').toUpperCase() === 'EQUIPMENTREACHEDATSITE',
    );
    if (wsColKey && rowDataObj[wsColKey]) {
        if (drvStartKey && (!rowDataObj[drvStartKey] || rowDataObj[drvStartKey] === '')) {
            rowDataObj[drvStartKey] = rowDataObj[wsColKey];
        } else if (!drvStartKey) {
            rowDataObj['DRIVER START DATE'] = rowDataObj[wsColKey];
        }
        if (eqReachedKey && (!rowDataObj[eqReachedKey] || rowDataObj[eqReachedKey] === '')) {
            rowDataObj[eqReachedKey] = rowDataObj[wsColKey];
        }
    }

    if (!keepOpen) {
        $('#entryModalOverlay').hide();
    } else {
        $('#entryModalOverlay .btn').prop('disabled', true);
        showToast('Saving...', 'info');
    }

    updateSyncUI('saving');

    try {
        let res, data;

        if (editingRowDbId) {
            let edits = [];
            for (let col in rowDataObj) {
                if (col.toUpperCase() === 'SN') continue;
                const oldVal = editingRowOriginalValues[col] !== undefined ? editingRowOriginalValues[col] : '';
                if (String(rowDataObj[col] || '').trim() !== String(oldVal).trim()) {
                    edits.push({
                        dbId: editingRowDbId,
                        colName: col,
                        newValue: rowDataObj[col],
                        expectedOldValue: oldVal,
                    });
                }
            }
            if (edits.length === 0) {
                showToast('No changes detected.', 'info');
                updateSyncUI('live');
                return;
            }
            res = await fetch('/api/update-cells-batch', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${token}`,
                },
                body: JSON.stringify({ edits: edits }),
            });
            data = await res.json();
        } else {
            const clientRequestId = `${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
            res = await fetch('/api/add-row', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${token}`,
                },
                body: JSON.stringify({ rowDataObj: rowDataObj, clientRequestId }),
            });
            data = await res.json();
        }

        if (data.success) {
            if (Array.isArray(data.conflicts) && data.conflicts.length > 0) {
                const lines = data.conflicts
                    .map(
                        (c) =>
                            `• <b>${c.colName}</b>: DB has "<b>${c.currentDbValue || '(Blank)'}</b>" (updated by another user)`,
                    )
                    .join('<br>');
                Swal.fire({
                    icon: 'warning',
                    title: 'Live Conflict Prevented',
                    html: `Some cells were already updated by another user, so your old value did not overwrite them:<br><br>${lines}`,
                });
            } else {
                showToast(editingRowDbId ? 'Record Updated!' : `Added! (SN: ${data.sn || ''})`, 'success');
            }
            if (!editingRowDbId) globalNextSN = data.sn ? data.sn + 1 : globalNextSN + 1;

            await fetchMasterDataInstant();

            if (keepOpen && !editingRowDbId) {
                openAddEntryModal();
            }
        } else {
            updateSyncUI('error');
            showToast(data.message, 'error');
        }
    } catch (error) {
        updateSyncUI('error');
        showToast('Network Error', 'error');
    } finally {
        isSubmittingEntry = false;
        $('#entryModalOverlay .btn').prop('disabled', false);
    }
}

async function sendCustomBackup() {
    let targetEmail = $('#tempBackupEmail').val().trim();
    if (!targetEmail) return showToast('Please enter an email address.', 'error');
    $('#emailBackupModalOverlay').hide();
    showToast(`Generating Backup for ${targetEmail}...`, 'info');
    try {
        const res = await fetch('/api/custom-backup', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({ targetEmail: targetEmail }),
        });
        const data = await res.json();
        if (data.success) showToast(`Backup sent!`, 'success');
        else showToast(data.message, 'error');
    } catch (error) {
        showToast('Server connection failed.', 'error');
    }
}

function applyColumnResizing() {
    const table = document.getElementById('erpTable'),
        cols = table.querySelectorAll('.main-header th');
    cols.forEach((col, index) => {
        let colName = col.querySelector('.col-title-text').innerText.trim();
        if (colName.toUpperCase() === 'SN') return;
        let widthObj = cachedColWidths.find((w) => w.name === colName);
        let widthToApply = widthObj && widthObj.width ? widthObj.width : '100px';
        col.style.width = widthToApply;
        col.style.minWidth = widthToApply;
        col.style.maxWidth = widthToApply;
        const resizer = document.createElement('div');
        resizer.classList.add('col-resizer');
        col.appendChild(resizer);
        let startX,
            startWidth,
            isResizing = false;

        resizer.addEventListener('mousedown', function (e) {
            startX = e.clientX;
            startWidth = col.offsetWidth;
            isResizing = true;
            resizer.classList.add('resizing');
            document.addEventListener('mousemove', mouseMoveHandler);
            document.addEventListener('mouseup', mouseUpHandler);
            e.stopPropagation();
            e.preventDefault();
        });

        const mouseMoveHandler = function (e) {
            if (isResizing) {
                requestAnimationFrame(() => {
                    const newWidth = Math.max(40, startWidth + (e.clientX - startX));
                    col.style.width = `${newWidth}px`;
                    col.style.minWidth = `${newWidth}px`;
                    col.style.maxWidth = `${newWidth}px`;
                });
            }
        };
        const mouseUpHandler = function () {
            if (isResizing) {
                isResizing = false;
                resizer.classList.remove('resizing');
                document.removeEventListener('mousemove', mouseMoveHandler);
                document.removeEventListener('mouseup', mouseUpHandler);
                let finalWidth = col.style.width;
                let userWidths = JSON.parse(localStorage.getItem('erpColWidths_' + currentUser.username)) || {};
                userWidths[colName] = finalWidth;
                localStorage.setItem('erpColWidths_' + currentUser.username, JSON.stringify(userWidths));

                let existingWidthObj = cachedColWidths.find((w) => w.name === colName);
                if (existingWidthObj) {
                    existingWidthObj.width = finalWidth;
                } else {
                    cachedColWidths.push({ name: colName, width: finalWidth });
                }
                showToast('Column width saved', 'info');
            }
        };
    });
}

const SAVE_QUEUE_STORAGE_KEY = 'mdb_pending_save_queue';

function persistSaveQueue(items) {
    try {
        if (items && items.length > 0) {
            localStorage.setItem(SAVE_QUEUE_STORAGE_KEY, JSON.stringify(items));
        } else {
            localStorage.removeItem(SAVE_QUEUE_STORAGE_KEY);
        }
    } catch (e) {
        console.warn('Could not persist save queue:', e);
    }
}

// Restore unsaved edits if page was reloaded/closed before sync finished
(function restorePendingSaveQueue() {
    try {
        const raw = localStorage.getItem(SAVE_QUEUE_STORAGE_KEY);
        if (raw) {
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed) && parsed.length > 0) {
                saveQueue.push(...parsed);
                setTimeout(() => processQueue(), 1500);
            }
        }
    } catch (e) {
        console.warn('Could not restore save queue:', e);
    }
})();

async function processQueue() {
    if (isProcessingQueue || saveQueue.length === 0) {
        if (saveQueue.length === 0) {
            persistSaveQueue([]);
            updateSyncUI('live');
        }
        return;
    }
    isProcessingQueue = true;
    updateSyncUI('saving');
    let currentBatch = [...saveQueue];
    saveQueue = [];
    persistSaveQueue(currentBatch);

    const bodyStr = JSON.stringify({
        edits: currentBatch,
        batchAlertMode: isBatchAlertActive,
    });
    const useKeepalive = bodyStr.length < 60000;

    try {
        const res = await fetch('/api/update-cells-batch-py', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${token}`,
            },
            body: bodyStr,
            keepalive: useKeepalive,
        });
        const data = await res.json();
        isProcessingQueue = false;
        if (data.success) {
            persistSaveQueue(saveQueue);
            if (Array.isArray(data.conflicts) && data.conflicts.length > 0) {
                const lines = data.conflicts
                    .map(
                        (c) =>
                            `• <b>${c.plate || c.dbId}</b> / <b>${c.colName}</b>: latest value is "<b>${c.currentDbValue || '(Blank)'}</b>"`,
                    )
                    .join('<br>');
                Swal.fire({
                    icon: 'warning',
                    title: 'Conflict Prevented (Live Sync)',
                    html: `Another user updated the same cell first. Your edit was not saved over theirs:<br><br>${lines}`,
                });
                fetchData(true);
            }
            if (saveQueue.length > 0) processQueue();
            else updateSyncUI('live');
        } else {
            updateSyncUI('error');
            Swal.fire({ icon: 'error', title: 'Save Failed', text: data.message });
            saveQueue = [...currentBatch, ...saveQueue];
            persistSaveQueue(saveQueue);
        }
    } catch (e) {
        isProcessingQueue = false;
        updateSyncUI('error');
        saveQueue = [...currentBatch, ...saveQueue];
        persistSaveQueue(saveQueue);
        setTimeout(() => processQueue(), 3000);
    }
}

function performUndo() {
    if (undoStack.length === 0) return;
    let action = undoStack.pop();
    redoStack.push(action);
    updateUndoRedoUI();
    applyHistoricalState(action.sheetRow, action.colName, action.oldVal);
    showToast('Undo applied', 'info');
}
function performRedo() {
    if (redoStack.length === 0) return;
    let action = redoStack.pop();
    undoStack.push(action);
    updateUndoRedoUI();
    applyHistoricalState(action.sheetRow, action.colName, action.newVal);
    showToast('Redo applied', 'info');
}

function applyHistoricalState(dbId, colName, value) {
    let rowIndex = erpDataTable.row(`[data-sheetrow="${dbId}"]`).index(),
        colIndex = cachedHeaders.indexOf(colName);
    const prevCellVal =
        rowIndex !== undefined && colIndex !== -1 ? String(erpDataTable.cell(rowIndex, colIndex).data() ?? '') : '';
    if (rowIndex !== undefined && colIndex !== -1) erpDataTable.cell(rowIndex, colIndex).data(value).draw(false);
    let colUpper = String(colName).replace(/\s+/g, ' ').trim().toUpperCase(),
        $row = $(`#erpTable tbody tr[data-sheetrow="${dbId}"]`);
    if (colUpper === 'STATUS' && $row.length) {
        $row.removeClass('status-released status-replaced status-mobilizing status-ideal');
        let sVal = value.trim().toLowerCase();
        if (sVal === 'released') $row.addClass('status-released');
        else if (sVal === 'replaced') $row.addClass('status-replaced');
        else if (sVal === 'mobilizing') $row.addClass('status-mobilizing');
        else if (sVal === 'ideal') $row.addClass('status-ideal');
    }
    if ($row.length) {
        let $cell = $row.find(`td[data-colname="${colName}"]`);
        if ($cell.length) {
            $cell[0].scrollIntoView({
                behavior: 'smooth',
                block: 'center',
                inline: 'center',
            });
            $cell.css('transition', 'background-color 0.3s ease');
            $cell.css('background-color', '#fef08a');
            setTimeout(() => {
                $cell.css('background-color', '');
            }, 1500);
        }
    }
    saveQueue.push({ dbId: dbId, colName: colName, newValue: value, expectedOldValue: prevCellVal });
    processQueue();
}

// 🟢 INSTANT FRONT-END CALCULATION ENGINE
function autoCalculateRow(dbId) {
    let $row = $(`#erpTable tbody tr[data-sheetrow="${dbId}"]`);
    if (!$row.length) return;

    let getVal = (headerMatch) => {
        let colIdx = cachedHeaders.findIndex((h) =>
            h.replace(/\s+/g, '').toUpperCase().includes(headerMatch.replace(/\s+/g, '').toUpperCase()),
        );
        if (colIdx === -1) return '';
        return $row.find(`td[data-colname="${cachedHeaders[colIdx]}"]`).text().trim();
    };

    let setVal = (headerMatch, val) => {
        let colIdx = cachedHeaders.findIndex((h) =>
            h.replace(/\s+/g, '').toUpperCase().includes(headerMatch.replace(/\s+/g, '').toUpperCase()),
        );
        if (colIdx === -1) return;
        let colName = cachedHeaders[colIdx];
        let $td = $row.find(`td[data-colname="${colName}"]`);
        let oldVal = $td.text().trim();
        let targetVal = val !== undefined && val !== null ? String(val) : '';

        if (oldVal !== targetVal) {
            $td.text(targetVal);
            if (erpDataTable) erpDataTable.cell($td[0]).data(targetVal);

            let plateIdx = cachedHeaders.findIndex((h) => h.replace(/\s+/g, '').toUpperCase().includes('PLATENUMBER'));
            let plateNo = plateIdx !== -1 ? $row.find('td').eq(plateIdx).text().trim() : 'N/A';

            // Queue for instant backend sync (with conflict protection + deduplication)
            const qIdx = saveQueue.findIndex((q) => String(q.dbId) === String(dbId) && q.colName === colName);
            if (qIdx !== -1) {
                saveQueue[qIdx].newValue = targetVal;
                saveQueue[qIdx].plate = plateNo;
            } else {
                saveQueue.push({
                    dbId: dbId,
                    colName: colName,
                    newValue: targetVal,
                    expectedOldValue: oldVal,
                    plate: plateNo,
                });
            }
        }
    };

    let wsVal = getVal('WORKSTART');
    let lwdVal = getVal('LASTWORKINGDAY');
    let statusVal = getVal('STATUS').toLowerCase();
    let mobVal = getVal('EQUIPMENTREACHED');

    if (wsVal && !mobVal) {
        setVal('EQUIPMENTREACHED', wsVal);
        mobVal = wsVal;
    }

    if (wsVal && lwdVal && String(lwdVal).trim() !== '') {
        let d1 = parseDateStr(wsVal);
        let d2 = parseDateStr(lwdVal);
        if (d1 && d2 && !isNaN(d1) && !isNaN(d2)) {
            let diffDays = Math.round((d2 - d1) / (1000 * 60 * 60 * 24)) + 1;
            if (diffDays > 0) {
                setVal('DAYSWORKED', diffDays);
            } else {
                setVal('DAYSWORKED', '');
            }
        } else {
            setVal('DAYSWORKED', '');
        }
    } else {
        // Last Working Day ഒഴിവാക്കിയാൽ DAYS WORKED ഉം അപ്പോൾ തന്നെ ക്ലിയർ ആകുന്നു
        setVal('DAYSWORKED', '');
    }

    if (statusVal === 'released' && lwdVal) {
        if (!getVal('RELEASEDATE')) setVal('RELEASEDATE', lwdVal);
    }
    if (statusVal === 'replaced' && lwdVal) {
        if (!getVal('REPLACEDDATE')) setVal('REPLACEDDATE', lwdVal);
    }
}

function attachEditListeners() {
    $('#erpTable tbody')
        .off('click', 'td')
        .on('click', 'td', function (e) {
            if ($(this).find('.edit-input').length > 0) return;
            if (isQuickEditMode) {
                let $openInputs = $('.edit-input');
                if ($openInputs.length > 0) {
                    $openInputs.blur();
                }
                $(this).trigger('dblclick');
                return;
            }
            const range = document.createRange(),
                sel = window.getSelection();
            range.selectNodeContents(this);
            sel.removeAllRanges();
            sel.addRange(range);
        });

    $('#erpTable tbody')
        .off('dblclick', 'td')
        .on('dblclick', 'td', function () {
            if ($(this).find('.edit-input').length > 0) return;
            if (currentUser.role === 'Viewer') return showToast('Access Denied.', 'error');

            let $cell = $(this),
                colName = $cell.data('colname'),
                colUpper = String(colName).replace(/\s+/g, ' ').trim().toUpperCase();

            if (globalLockedCols.includes(colName) && currentUser.role !== 'Super Admin')
                return showToast('Column is locked by Super Admin.', 'error');
            if (colUpper === 'SN') return showToast('Access Denied: SN is auto-generated.', 'error');
            if (colUpper === 'DAYS WORKED') return showToast('Auto calculated column.', 'warning');

            // STRICT READ-ONLY COLUMNS TO PREVENT DATA LOSS & MAINTAIN ACCURACY
            const strictReadOnlyCols = [
                'OLD DRIVER NAME',
                'OD MOB',
                'OD WRK END',
                'DRIVER STATUS REMARK',
                'DRIVER NAME',
                'VAT NO',
                'CRN',
                'CR NO',
                'PROJECT NAME',
            ];
            if (strictReadOnlyCols.includes(colUpper)) {
                return showToast(`Access Denied: '${colUpper}' is strictly Read-Only.`, 'error');
            }

            let oldVal = $cell.text(),
                sheetRow = $cell.closest('tr').data('sheetrow');

            const dualProtectedCols = [
                'MOBILE',
                'MOBILES',
                'IQAMA NUMBER',
                'IQAMA NO',
                'IQAMA EXPIRE DATE',
                'IQAMA EXPIRE',
                'LICENSE EXPIRE DATE',
                'LICENCE EXPIRE DATE',
                'LICENSE EXPIRE',
                'LICENCE EXPIRE',
                'NATIONALITY',
            ];
            let $tr = $cell.closest('tr');
            let drvCellTxt = $tr.find('td[data-colname="Driver Name"]').text().trim();
            if (dualProtectedCols.includes(colUpper) && (oldVal.includes('\n') || drvCellTxt.includes('\n'))) {
                let plateIdx = cachedHeaders.findIndex((h) => h.trim().toLowerCase() === 'plate number');
                let getRowColVal = (matchStr) => {
                    let foundH = cachedHeaders.find(
                        (h) => h.replace(/\s+/g, '').toUpperCase() === matchStr.replace(/\s+/g, '').toUpperCase(),
                    );
                    return foundH ? $tr.find(`td[data-colname="${foundH}"]`).text().trim() : '';
                };
                contextDriverDbId = sheetRow;
                contextDriverPlate = plateIdx !== -1 ? $tr.find('td').eq(plateIdx).text().trim() : '';
                contextDriverName = getRowColVal('DRIVERNAME');
                contextDriverMob = getRowColVal('MOBILE');
                contextDriverStart = getRowColVal('DRIVERSTARTDATE') || getRowColVal('DRIVERSTART') || '';
                contextDriverIqamaNo = getRowColVal('IQAMANUMBER') || getRowColVal('IQAMANO');
                contextDriverIqamaExp = getRowColVal('IQAMAEXPIREDATE') || getRowColVal('IQAMAEXPIRE');
                contextDriverLicenceExp =
                    getRowColVal('LICENSEEXPIREDATE') ||
                    getRowColVal('LICENCEEXPIREDATE') ||
                    getRowColVal('LICENSEEXPIRE') ||
                    getRowColVal('LICENCEEXPIRE');
                contextDriverNationality = getRowColVal('NATIONALITY');
                handleDriverAction('update');
                setDriverMode('current_update');
                showToast('Dual driver record — edit safely in Driver Management!', 'info');
                return;
            }

            // Helper function to open cell (Safe Fallback)
            const openCellForEditing = () => {
                let colTypeObj = cachedColTypes.find((c) => c.name === colName),
                    cType = colTypeObj ? colTypeObj.type : 'varchar';
                let inputHtml = '',
                    isSelect = false,
                    isDateCol =
                        cType === 'date' ||
                        colUpper.includes('DATE') ||
                        colUpper.includes('EXPIRE') ||
                        colUpper.includes('EQUIPMENT REACHED') ||
                        colUpper === 'LAST WORKING DAY' ||
                        colUpper === 'WORK START',
                    isIntCol = cType === 'int';

                if (isDateCol) {
                    inputHtml = `<input type="date" class="edit-input" value="${convertToInputDate(oldVal)}">`;
                } else if (isIntCol) {
                    inputHtml = `<input type="number" class="edit-input" value="${oldVal.replace(/"/g, '&quot;')}">`;
                } else if (['REMARK', 'REMARKS', 'DRIVER LOG'].includes(colUpper)) {
                    inputHtml = `<textarea class="edit-input">${oldVal}</textarea>`;
                } else if (colUpper === 'STATUS') {
                    let optsStatus = ['Running', 'Released', 'Replaced', 'Mobilizing', 'Ideal'],
                        optionsStatusHtml = optsStatus
                            .map(function (o) {
                                return `<option value="${o}" ${oldVal.toLowerCase() === o.toLowerCase() ? 'selected' : ''}>${o}</option>`;
                            })
                            .join('');
                    inputHtml = `<select class="edit-input"><option value=""></option>${optionsStatusHtml}</select>`;
                    isSelect = true;
                } else if (colUpper === 'IF SUB') {
                    let optsSub = ['Sub'],
                        optionsSubHtml = optsSub
                            .map(function (o) {
                                return `<option value="${o}" ${oldVal === o ? 'selected' : ''}>${o}</option>`;
                            })
                            .join('');
                    inputHtml = `<select class="edit-input"><option value=""></option>${optionsSubHtml}</select>`;
                    isSelect = true;
                } else if (colUpper === 'COMPANY') {
                    let optionsCompHtml = DYNAMIC_COMPANIES.map(function (o) {
                        return `<option value="${o.replace(/"/g, '&quot;')}" ${oldVal === o ? 'selected' : ''}>${o}</option>`;
                    }).join('');
                    optionsCompHtml += `<option value="ADD_NEW_COMPANY" style="font-weight:bold; color:#2563eb;">+ Add New</option>`;
                    inputHtml = `<select class="edit-input"><option value=""></option>${optionsCompHtml}</select>`;
                    isSelect = true;
                } else if (colUpper === 'VAT BILL OR NOT') {
                    let optsVat = ['Yes', 'No', 'Partial'],
                        optionsVatHtml = optsVat
                            .map(function (o) {
                                return `<option value="${o}" ${oldVal.toLowerCase() === o.toLowerCase() ? 'selected' : ''}>${o}</option>`;
                            })
                            .join('');
                    inputHtml = `<select class="edit-input"><option value=""></option>${optionsVatHtml}</select>`;
                    isSelect = true;
                } else {
                    inputHtml = `<input type="text" class="edit-input" value="${oldVal.replace(/"/g, '&quot;')}">`;
                }

                let $input = $(inputHtml);
                $cell.html($input);
                $input.focus();

                if (colUpper === 'STATUS') {
                    $input.on('change', function () {
                        const chosen = String($(this).val() || '')
                            .trim()
                            .toLowerCase();
                        if (chosen === 'replaced' || chosen === 'released') {
                            $(this).blur();
                        }
                    });
                }

                if (colUpper === 'COMPANY') {
                    $input.on('change', function () {
                        if ($(this).val() === 'ADD_NEW_COMPANY') {
                            let newComp = prompt('Enter New Company Name:')?.trim();
                            if (newComp) {
                                if (!DYNAMIC_COMPANIES.includes(newComp)) {
                                    DYNAMIC_COMPANIES.push(newComp);
                                    DYNAMIC_COMPANIES.sort();
                                }
                                $(this).append(
                                    `<option value="${newComp.replace(/"/g, '&quot;')}" selected>${newComp}</option>`,
                                );
                                $(this).val(newComp);
                            } else {
                                $(this).val(oldVal);
                            }
                        }
                    });
                }

                if (!isSelect && !isDateCol) {
                    let v = $input.val();
                    $input.val('');
                    $input.val(v);
                    if ($input.is('textarea')) {
                        $input.css('height', Math.max($cell.outerHeight(), $input[0].scrollHeight) + 'px');
                    } else {
                        $input.css('height', $cell.outerHeight() + 'px');
                    }
                }

                $input.on('keydown', function (e) {
                    if (e.key === 'Escape') {
                        $cell.text(oldVal);
                        erpDataTable.cell($cell[0]).data(oldVal);

                        // Unlock cell if cancelled
                        fetch('/api/unlock-cell', {
                            method: 'POST',
                            headers: {
                                'Content-Type': 'application/json',
                                Authorization: `Bearer ${token}`,
                            },
                            body: JSON.stringify({ dbId: sheetRow, colName: colName }),
                        }).catch(() => console.warn('Unlock bypass'));
                        return;
                    }
                    if (e.key === 'Enter' && e.altKey && $(this).is('textarea')) {
                        e.preventDefault();
                        let start = this.selectionStart,
                            end = this.selectionEnd,
                            val = $(this).val();
                        $(this).val(val.substring(0, start) + '\n' + val.substring(end));
                        this.selectionStart = this.selectionEnd = start + 1;
                        $(this).css('height', 'auto');
                        $(this).css('height', this.scrollHeight + 'px');
                        return;
                    }
                    if (['Enter', 'Tab', 'ArrowUp', 'ArrowDown'].includes(e.key)) {
                        if (!isSelect || ['Enter', 'Tab'].includes(e.key)) {
                            if (e.key === 'Enter') e.preventDefault();
                            let direction = '';
                            if (e.key === 'Enter') direction = e.shiftKey ? 'UP' : 'DOWN';
                            else if (e.key === 'Tab') {
                                direction = e.shiftKey ? 'LEFT' : 'RIGHT';
                                e.preventDefault();
                            } else if (e.key === 'ArrowUp' && !isDateCol) direction = 'UP';
                            else if (e.key === 'ArrowDown' && !isDateCol) direction = 'DOWN';

                            if (direction) {
                                let $currentRow = $cell.closest('tr'),
                                    colIndex = $cell.index(),
                                    $nextCell = null;
                                function getValidHorizontalCell($td, dir) {
                                    let $nxt = dir === 'RIGHT' ? $td.next('td') : $td.prev('td');
                                    if ($nxt.length) {
                                        if (
                                            String($nxt.data('colname')).trim().toUpperCase() === 'SN' ||
                                            $nxt.css('display') === 'none'
                                        )
                                            return getValidHorizontalCell($nxt, dir);
                                        return $nxt;
                                    }
                                    return null;
                                }
                                if (direction === 'DOWN') $nextCell = $currentRow.next('tr').find('td').eq(colIndex);
                                else if (direction === 'UP') $nextCell = $currentRow.prev('tr').find('td').eq(colIndex);
                                else if (direction === 'RIGHT') $nextCell = getValidHorizontalCell($cell, 'RIGHT');
                                else if (direction === 'LEFT') $nextCell = getValidHorizontalCell($cell, 'LEFT');

                                $(this).blur();

                                if ($nextCell && $nextCell.length) {
                                    requestAnimationFrame(() => $nextCell.trigger('dblclick'));
                                }
                            }
                        }
                    }
                });

                // BLUR EVENT TO RELEASE LOCK AND SAVE
                $input.on('blur', function () {
                    if ($cell.find('.edit-input').length === 0) return;
                    let newVal = $(this).val();
                    if (isDateCol && newVal) newVal = formatToDDMMMYYYY(newVal);
                    else if (colUpper === 'PLATE NUMBER') newVal = formatPlateNumber(newVal);
                    else if (isPersonNameColumn(colName) && newVal) newVal = formatPersonName(newVal);

                    $cell.removeClass('editing-cell').css({ height: '', width: '', 'min-width': '' });
                    $cell.text(newVal);

                    // Release the lock in backend
                    fetch('/api/unlock-cell', {
                        method: 'POST',
                        headers: {
                            'Content-Type': 'application/json',
                            Authorization: `Bearer ${token}`,
                        },
                        body: JSON.stringify({ dbId: sheetRow, colName: colName }),
                    }).catch(() => console.warn('Unlock bypass'));

                    if (newVal !== oldVal) {
                        const statusLower = String(newVal || '')
                            .trim()
                            .toLowerCase();
                        if (colUpper === 'STATUS' && (statusLower === 'replaced' || statusLower === 'released')) {
                            $cell.text(oldVal);
                            erpDataTable.cell($cell[0]).data(oldVal);
                            openStatusDetailsModal(
                                statusLower === 'replaced' ? 'Replaced' : 'Released',
                                sheetRow,
                                colName,
                                oldVal,
                                $cell[0],
                            );
                            return;
                        }

                        if (Object.values(activeFilters).some((arr) => arr && arr.length > 0)) {
                            pinnedVisibleDbIds.add(String(sheetRow));
                        }
                        erpDataTable.cell($cell[0]).data(newVal).draw(false);

                        undoStack.push({
                            sheetRow: sheetRow,
                            colName: colName,
                            oldVal: oldVal,
                            newVal: newVal,
                        });
                        if (undoStack.length > 50) undoStack.shift();
                        redoStack = [];
                        updateUndoRedoUI();

                        let plateIdxInTable = cachedHeaders.findIndex((h) =>
                            h.replace(/\s+/g, '').toUpperCase().includes('PLATENUMBER'),
                        );
                        let rowPlateNo =
                            plateIdxInTable !== -1
                                ? $cell.closest('tr').find('td').eq(plateIdxInTable).text().trim()
                                : 'N/A';

                        const existingIdx = saveQueue.findIndex(
                            (q) => String(q.dbId) === String(sheetRow) && q.colName === colName,
                        );
                        if (existingIdx !== -1) {
                            // Keep original expectedOldValue so conflict detection stays accurate
                            saveQueue[existingIdx].newValue = newVal;
                            saveQueue[existingIdx].plate = rowPlateNo;
                        } else {
                            saveQueue.push({
                                dbId: sheetRow,
                                colName: colName,
                                newValue: newVal,
                                expectedOldValue: oldVal,
                                plate: rowPlateNo,
                            });
                        }

                        autoCalculateRow(sheetRow);

                        clearTimeout(editDebounceTimer);
                        editDebounceTimer = setTimeout(() => {
                            processQueue();
                        }, 800);
                    }
                });
            };

            // 🟢 Check Lock with Safe Fallback
            fetch('/api/lock-cell', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${token}`,
                },
                body: JSON.stringify({ dbId: sheetRow, colName: colName }),
            })
                .then(async (res) => {
                    if (!res.ok) throw new Error('API not ready');
                    return res.json();
                })
                .then((lockData) => {
                    if (lockData && lockData.locked) {
                        showToast(`This cell is currently being edited by @${lockData.lockedBy}`, 'error');
                        return; // Cell is locked by someone else
                    }
                    openCellForEditing(); // Open successfully
                })
                .catch((err) => {
                    console.warn('Lock API offline, opening anyway.');
                    openCellForEditing(); // Safe Fallback: Open even if API fails!
                });
        });
}

// ==========================================
// REPLACED / RELEASED STATUS POPUP MODAL LOGIC
// ==========================================
let pendingStatusCtx = null;

function normStatusColKey(name) {
    return String(name || '')
        .replace(/[^A-Z0-9]/gi, '')
        .toUpperCase();
}

function findHeaderForStatusModal(possibleKeys) {
    return cachedHeaders.find((h) => possibleKeys.includes(normStatusColKey(h))) || null;
}

function populateStatusModalPlateSuggestions(excludePlate) {
    const plateHdr = findHeaderForStatusModal(['PLATENUMBER', 'PLATENO']);
    const $list = $('#statusModalPlateList');
    $list.empty();
    if (!plateHdr) return;

    const plateIdx = cachedHeaders.indexOf(plateHdr);
    if (plateIdx === -1) return;

    const seen = new Set();
    const excludeNorm = String(excludePlate || '')
        .trim()
        .toUpperCase();
    const rows = erpDataTable.rows().data().toArray();
    rows.forEach((r) => {
        const val = String(r[plateIdx] || '').trim();
        if (!val) return;
        if (excludeNorm && val.toUpperCase() === excludeNorm) return;
        seen.add(val);
    });

    const sorted = Array.from(seen).sort((a, b) => a.localeCompare(b));
    const html = sorted
        .map((p) => `<option value="${p.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"></option>`)
        .join('');
    $list.html(html);
}

function openStatusDetailsModal(targetStatus, sheetRow, statusColName, oldStatusVal, statusCellEl) {
    const isReplaced = targetStatus === 'Replaced';
    const $tr = $(statusCellEl).closest('tr');
    const rowData = erpDataTable.row($tr).data() || [];

    const getVal = (keys) => {
        const hdr = findHeaderForStatusModal(keys);
        if (!hdr) return '';
        const idx = cachedHeaders.indexOf(hdr);
        return idx !== -1 ? String(rowData[idx] || '').trim() : '';
    };

    const plateVal = getVal(['PLATENUMBER', 'PLATENO']);
    $('#statusModalPlateBadge').text(plateVal ? `Plate: ${plateVal}` : `ID: ${sheetRow}`);

    if (isReplaced) {
        $('#statusModalTitle').text('Replaced Equipment Details');
        $('#statusModalIcon').text('swap_horiz').css('color', '#d97706');
        $('#statusModalPlateBadge').css({ background: '#fef3c7', color: '#92400e' });
        $('#statusModalActionDateLabel').text('Replaced Date');
        $('#statusModalActionDate').val(convertToInputDate(getVal(['REPLACEDDATE', 'REPLACEDATE'])));
        $('#statusModalNewEqGroup').show();
        $('#statusModalInfoGroup').css('grid-column', '1 / -1');
        populateStatusModalPlateSuggestions(plateVal);
        $('#statusModalNewEq').val(getVal(['REPLACEDNEWVEHICLE', 'NEWEQ', 'NEWVEHICLE']));
        $('#statusModalSaveBtn').text('Save Replaced Details');
    } else {
        $('#statusModalTitle').text('Released Equipment Details');
        $('#statusModalIcon').text('event_busy').css('color', '#dc2626');
        $('#statusModalPlateBadge').css({ background: '#fee2e2', color: '#991b1b' });
        $('#statusModalActionDateLabel').text('Release Date');
        $('#statusModalActionDate').val(convertToInputDate(getVal(['RELEASEDATE', 'RELEASEDDATE'])));
        $('#statusModalNewEqGroup').hide();
        $('#statusModalInfoGroup').css('grid-column', 'auto');
        $('#statusModalSaveBtn').text('Save Released Details');
    }

    $('#statusModalLastWorkingDay').val(convertToInputDate(getVal(['LASTWORKINGDAY'])));
    $('#statusModalLastLogsheet').val(convertToInputDate(getVal(['LASTLOGSHEETAVAILABLEON', 'LASTLOGSHEET'])));
    $('#statusModalInfoReceivedBy').val(getVal(['INFORMATIONRECEIVEDBY']));
    $('#statusModalStatusRemark').val(getVal(['STATUSREMARK']));

    pendingStatusCtx = {
        targetStatus,
        sheetRow,
        statusColName,
        oldStatusVal,
        plate: plateVal || 'N/A',
        $tr,
    };

    $('#statusDetailsModalOverlay').css('display', 'flex');
    setTimeout(() => $('#statusModalActionDate').focus(), 50);
}

function cancelStatusDetailsModal() {
    $('#statusDetailsModalOverlay').hide();
    pendingStatusCtx = null;
}

function saveStatusDetailsModal() {
    if (!pendingStatusCtx) return;

    const { targetStatus, sheetRow, statusColName, plate, $tr } = pendingStatusCtx;
    const isReplaced = targetStatus === 'Replaced';
    const rowObj = erpDataTable.row($tr);
    const rowData = rowObj.data() || [];

    const rawActionDate = $('#statusModalActionDate').val();
    const rawLwd = $('#statusModalLastWorkingDay').val();
    const rawLastLog = $('#statusModalLastLogsheet').val();

    const updates = [
        { colName: statusColName, value: targetStatus },
        {
            colName: findHeaderForStatusModal(
                isReplaced ? ['REPLACEDDATE', 'REPLACEDATE'] : ['RELEASEDATE', 'RELEASEDDATE'],
            ),
            value: rawActionDate ? formatToDDMMMYYYY(rawActionDate) : '',
        },
        {
            colName: findHeaderForStatusModal(['LASTWORKINGDAY']),
            value: rawLwd ? formatToDDMMMYYYY(rawLwd) : '',
        },
        {
            colName: findHeaderForStatusModal(['LASTLOGSHEETAVAILABLEON', 'LASTLOGSHEET']),
            value: rawLastLog ? formatToDDMMMYYYY(rawLastLog) : '',
        },
        {
            colName: findHeaderForStatusModal(['INFORMATIONRECEIVEDBY']),
            value: $('#statusModalInfoReceivedBy').val().trim(),
        },
        {
            colName: findHeaderForStatusModal(['STATUSREMARK']),
            value: $('#statusModalStatusRemark').val().trim(),
        },
    ];

    if (isReplaced) {
        updates.push({
            colName: findHeaderForStatusModal(['REPLACEDNEWVEHICLE', 'NEWEQ', 'NEWVEHICLE']),
            value: $('#statusModalNewEq').val().trim(),
        });
    }

    let changedCount = 0;
    updates.forEach((u) => {
        if (!u.colName) return;
        const idx = cachedHeaders.indexOf(u.colName);
        if (idx === -1) return;

        const prevVal = String(rowData[idx] || '').trim();
        const nextVal = String(u.value || '').trim();
        if (prevVal === nextVal) return;

        rowData[idx] = nextVal;
        undoStack.push({
            sheetRow: sheetRow,
            colName: u.colName,
            oldVal: prevVal,
            newVal: nextVal,
        });
        saveQueue.push({
            dbId: sheetRow,
            colName: u.colName,
            newValue: nextVal,
            expectedOldValue: prevVal,
            plate: plate,
        });
        changedCount++;
    });

    if (undoStack.length > 50) undoStack = undoStack.slice(-50);
    redoStack = [];
    updateUndoRedoUI();

    rowObj.data(rowData).draw(false);
    autoCalculateRow(sheetRow);

    $('#statusDetailsModalOverlay').hide();
    pendingStatusCtx = null;

    if (changedCount > 0) {
        clearTimeout(editDebounceTimer);
        processQueue();
        showToast(`${targetStatus} status and details saved.`, 'success');
    }
}

// ==========================================
// ? BULK EDIT EXCEL COPY-PASTE ENGINE
// ==========================================
let isBulkEditModeActive = false;
let isBatchTriggeredByBulkEdit = false;

function toggleBulkEditMode() {
    isBulkEditModeActive = !isBulkEditModeActive;
    const btn = $('.bulk-edit-toggle-btn');

    if (isBulkEditModeActive) {
        $('#erpTable').addClass('bulk-edit-grid-active');
        btn.css({
            background: 'var(--success)',
            color: 'white',
            'border-color': 'var(--success)',
        });

        // 🟢 Auto-enable Batch Alert Clock if not already active
        if (!isBatchAlertActive) {
            isBatchTriggeredByBulkEdit = true;
            toggleBatchAlertSession(true);
        } else {
            isBatchTriggeredByBulkEdit = false;
        }

        showToast('Bulk Edit & Batch Alert Timer Enabled! Paste from Excel (Ctrl+V).', 'success');
    } else {
        $('#erpTable').removeClass('bulk-edit-grid-active');
        btn.css({ background: '', color: '', 'border-color': '' });
        showToast('Bulk Edit Disabled', 'info');

        // 🟢 Auto-stop Batch Alert Clock & send combined Telegram alerts if triggered by Bulk Edit
        if (isBatchAlertActive && isBatchTriggeredByBulkEdit) {
            isBatchTriggeredByBulkEdit = false;
            toggleBatchAlertSession(true);
        }
    }
}

// Intercept Clipboard Paste Event on Table Cells (High-Performance Zero-Lag Mode)
$(document).on('paste', '#erpTable.bulk-edit-grid-active tbody td', function (e) {
    if (currentUser.role !== 'Super Admin') return;
    e.preventDefault();

    let clipboardData = (e.originalEvent || e).clipboardData.getData('text');
    if (!clipboardData) return;

    let rows = clipboardData.split(/\r?\n/);
    let $startTd = $(this);
    let $startTr = $startTd.closest('tr');
    let startColIdx = $startTd.index();

    let $currentTr = $startTr;
    let bulkEditsBatch = [];
    let updatedRowIndexes = new Set();
    let isSmallBatch = rows.length * (rows[0] ? rows[0].split('\t').length : 1) <= 40;

    // 🟢 NEW CODE: AUTO-CREATE ROWS WHEN PASTING FROM EXCEL
    let newRowsToCreate = [];

    rows.forEach((rowText) => {
        if (!rowText.trim() && rows.length > 1) return;
        let cols = rowText.split('\t');

        // 1. നിലവിൽ വരി ഉണ്ടെങ്കിൽ അതിലെ സെല്ലുകൾ അപ്ഡേറ്റ് ചെയ്യുന്നു
        if ($currentTr.length) {
            let dbId = $currentTr.data('sheetrow');
            let dtRowIndex = erpDataTable.row($currentTr).index();

            cols.forEach((cellText, cIdx) => {
                let targetColIdx = startColIdx + cIdx;
                let $targetTd = $currentTr.find('td').eq(targetColIdx);
                if (!$targetTd.length) return;

                let colName = $targetTd.data('colname');
                if (!colName) return;

                let colUpper = String(colName).replace(/\s+/g, ' ').trim().toUpperCase();
                if (['SN', 'DAYS WORKED', 'VAT NO', 'CRN', 'CR NO', 'PROJECT NAME'].includes(colUpper)) return;
                if (globalLockedCols.includes(colName) && currentUser.role !== 'Super Admin') return;

                let newValue = cellText.trim();
                let oldValue = $targetTd.text().trim();

                let colTypeObj = cachedColTypes.find((c) => c.name === colName);
                let cType = colTypeObj ? colTypeObj.type : 'varchar';
                let isDateCol =
                    cType === 'date' ||
                    colUpper.includes('DATE') ||
                    colUpper.includes('EXPIRE') ||
                    colUpper.includes('EQUIPMENT REACHED') ||
                    colUpper === 'LAST WORKING DAY' ||
                    colUpper === 'WORK START';

                if (isDateCol && newValue) newValue = formatToDDMMMYYYY(newValue);
                else if (colUpper === 'PLATE NUMBER') newValue = formatPlateNumber(newValue);
                else if (isPersonNameColumn(colName) && newValue) newValue = formatPersonName(newValue);

                if (oldValue !== newValue) {
                    let colIdxInDataTable = cachedHeaders.indexOf(colName);
                    if (dtRowIndex !== undefined && colIdxInDataTable !== -1) {
                        $targetTd.text(newValue);

                        let rowDataArray = erpDataTable.row(dtRowIndex).data();
                        if (rowDataArray) {
                            rowDataArray[colIdxInDataTable] = newValue;
                            updatedRowIndexes.add(dtRowIndex);
                        }

                        if (isSmallBatch) {
                            $targetTd.css('transition', 'background-color 0.3s');
                            $targetTd.css('background-color', '#fef08a');
                            setTimeout(() => $targetTd.css('background-color', ''), 1500);
                        }

                        bulkEditsBatch.push({
                            dbId: dbId,
                            colName: colName,
                            newValue: newValue,
                        });

                        undoStack.push({
                            sheetRow: dbId,
                            colName: colName,
                            oldVal: oldValue,
                            newVal: newValue,
                        });
                    }
                }
            });

            $currentTr = $currentTr.next('tr');
        }
        // 2. 🟢 അധികമായി വരുന്ന വരികളെ പുതിയ റെക്കോർഡുകളായി മാറ്റുന്നു
        else {
            let newRowData = {};
            cols.forEach((cellText, cIdx) => {
                let targetColIdx = startColIdx + cIdx;
                let colName = cachedHeaders[targetColIdx];
                if (colName) {
                    let colUpper = String(colName).replace(/\s+/g, ' ').trim().toUpperCase();
                    if (!['SN', 'DAYS WORKED', 'VAT NO', 'CRN', 'CR NO', 'PROJECT NAME'].includes(colUpper)) {
                        let val = cellText.trim();
                        if (colUpper === 'PLATE NUMBER') val = formatPlateNumber(val);
                        newRowData[colName] = val;
                    }
                }
            });

            if (Object.keys(newRowData).length > 0) {
                newRowData['SN'] = globalNextSN++;
                newRowsToCreate.push(newRowData);
            }
        }
    });

    if (undoStack.length > 50) undoStack = undoStack.slice(-50);
    updateUndoRedoUI();

    if (undoStack.length > 50) undoStack = undoStack.slice(-50);
    updateUndoRedoUI();

    // 🟢 പുതിയ വരികൾ ഉണ്ടെങ്കിൽ ബാക്കെൻഡിലേക്ക് അയച്ചു ചേർക്കുന്നു
    if (newRowsToCreate.length > 0) {
        showToast(`Creating ${newRowsToCreate.length} new rows...`, 'info');
        fetch('/api/add-rows-batch', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({ newRows: newRowsToCreate }),
        })
            .then((r) => r.json())
            .then((data) => {
                if (data.success) {
                    showToast(`Added ${newRowsToCreate.length} new rows!`, 'success');
                    setTimeout(() => fetchData(true), 1000);
                } else {
                    showToast('Error creating new rows', 'error');
                }
            });
    }

    // നിലവിലുള്ള വരികളിൽ അപ്ഡേറ്റുകൾ ഉണ്ടെങ്കിൽ അവ സേവ് ചെയ്യുന്നു
    if (bulkEditsBatch.length > 0) {
        saveQueue.push(...bulkEditsBatch);

        updatedRowIndexes.forEach((rIdx) => {
            let dbId = erpDataTable.row(rIdx).node().getAttribute('data-sheetrow');
            if (dbId && Object.values(activeFilters).some((arr) => arr && arr.length > 0)) {
                pinnedVisibleDbIds.add(String(dbId));
            }
            // 🟢 AUTO-CALCULATE PASTED ROWS INSTANTLY
            autoCalculateRow(dbId);
            erpDataTable.row(rIdx).invalidate('data');
        });

        erpDataTable.draw(false);
        processQueue();

        showToast(`Pasted ${bulkEditsBatch.length} cells instantly! Syncing to DB...`, 'success');
    } else if (newRowsToCreate.length === 0) {
        showToast('No valid changes detected in paste.', 'info');
    }
});

document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') {
        if (saveQueue.length > 0) {
            clearTimeout(editDebounceTimer); // Cancels the 800ms wait
            processQueue(); // Forces immediate save
        }
    }
});

function updateTableDataSmoothly(newRows) {
    if (!erpDataTable) return;

    const editingDbId =
        $('.edit-input').length > 0 ? String($('.edit-input').closest('tr').attr('data-sheetrow') || '') : '';
    const queuedDbIds = new Set(saveQueue.map((q) => String(q.dbId)));
    const protectedDbIds = new Set([...queuedDbIds]);
    if (editingDbId) protectedDbIds.add(editingDbId);

    let existingRows = {};
    let hasChanges = false;

    erpDataTable.rows().every(function () {
        let node = this.node();
        let dbId = node ? $(node).attr('data-sheetrow') : this.data()._dbId || null;
        if (dbId) existingRows[String(dbId)] = this.index();
    });

    let currentScroll = $('.table-scroll-wrapper').scrollTop();

    newRows.forEach((newRow) => {
        let dbId = String(newRow[newRow.length - 1]);
        const rowDataForTable = cachedHeaders.map((h) => newRow[serverHeaders.indexOf(h)]);
        rowDataForTable._dbId = dbId;

        if (existingRows.hasOwnProperty(dbId)) {
            // Skip only the row currently being edited/queued by this user; update all other rows live
            if (protectedDbIds.has(dbId)) {
                delete existingRows[dbId];
                return;
            }
            let rowIndex = existingRows[dbId];
            let oldRowData = erpDataTable.row(rowIndex).data();

            if (JSON.stringify(oldRowData) !== JSON.stringify(rowDataForTable)) {
                erpDataTable.row(rowIndex).data(rowDataForTable);
                let node = erpDataTable.row(rowIndex).node();
                if (node) $(node).attr('data-sheetrow', dbId);
                hasChanges = true;
            }
            delete existingRows[dbId];
        } else {
            let addedRow = erpDataTable.row.add(rowDataForTable);
            let node = addedRow.node();
            if (node) $(node).attr('data-sheetrow', dbId);
            hasChanges = true;
        }
    });

    for (let dbId in existingRows) {
        erpDataTable.row(existingRows[dbId]).remove();
        hasChanges = true;
    }

    // Only redraw the visible 50-row page (createdRow / createdCell / rowCallback already set attributes & alignment)
    if (hasChanges) {
        erpDataTable.draw(false);
        attachContextMenus();
        attachEditListeners();
        $('.table-scroll-wrapper').scrollTop(currentScroll);
    }
}

// 🟢 Helper for Add New Company in Modal
function handleModalCompanyChange(selectEl) {
    if (selectEl.value === 'ADD_NEW_COMPANY') {
        let newComp = prompt('Enter New Company Name:')?.trim();
        if (newComp) {
            if (!DYNAMIC_COMPANIES.includes(newComp)) {
                DYNAMIC_COMPANIES.push(newComp);
                DYNAMIC_COMPANIES.sort();
            }
            $(selectEl).append(`<option value="${newComp.replace(/"/g, '&quot;')}" selected>${newComp}</option>`);
            selectEl.value = newComp;
        } else {
            selectEl.value = '';
        }
    }
}

// --- LEGACY LOG MIGRATION TRIGGER ---
async function runLegacyMigration() {
    document.getElementById('userDropdownMenu').classList.remove('show');
    Swal.fire({
        title: 'Migrate Legacy Data?',
        text: 'This will scan the database and move all old driver column data into the JSON driver history safely.',
        icon: 'warning',
        showCancelButton: true,
        confirmButtonText: 'Yes, Start Migration!',
        confirmButtonColor: '#0ea5e9',
    }).then(async (result) => {
        if (result.isConfirmed) {
            showToast('Migration Started...', 'info');
            try {
                const res = await fetch('/api/admin/migrate-legacy-logs', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        Authorization: `Bearer ${token}`,
                    },
                });
                const data = await res.json();
                if (data.success) {
                    Swal.fire('Success!', data.message, 'success');
                    fetchData(true);
                } else {
                    Swal.fire('Error', data.message, 'error');
                }
            } catch (e) {
                showToast('Migration failed to start.', 'error');
            }
        }
    });
}

// 🟢 User Online Entry Sound Alert Function
function playUserJoinedSound() {
    try {
        const audio = new Audio('/alert_mp3/entry.mp3');
        audio.volume = 0.8;
        let playPromise = audio.play();
        if (playPromise !== undefined) {
            playPromise.catch((err) => {
                console.warn('Audio autoplay blocked by browser policy:', err);
            });
        }
    } catch (e) {
        console.error('Audio play error:', e);
    }
}

// ==========================================
// ⏱️ ISOLATED BATCH TELEGRAM ALERT CONTROLLER
// ==========================================
let isBatchAlertActive = false;
let batchAlertStartTime = null;
let batchStopwatchInterval = null;
let batchModalAutoCloseTimer = null;
let batchModalCountdownInterval = null;

function formatStopwatchDuration(seconds) {
    const hrs = Math.floor(seconds / 3600);
    const mins = Math.floor((seconds % 3600) / 60);
    const secs = seconds % 60;
    const pad = (n) => String(n).padStart(2, '0');
    return hrs > 0 ? `${pad(hrs)}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
}

async function toggleBatchAlertSession(isAutoFromBulk = false) {
    if (currentUser.role === 'Viewer') {
        return showToast('Access Denied: Viewers cannot send alerts.', 'error');
    }

    // If user manually clicks the clock icon, clear the bulk-edit auto link
    if (!isAutoFromBulk) {
        isBatchTriggeredByBulkEdit = false;
    }

    const btn = document.getElementById('btnBatchClockToggle');
    const timerDisplay = document.getElementById('batchStopwatchDisplay');

    // 1. START BATCH SESSION
    if (!isBatchAlertActive) {
        isBatchAlertActive = true;
        batchAlertStartTime = Date.now();

        btn.style.background = '#fee2e2';
        btn.style.borderColor = '#ef4444';
        btn.style.boxShadow = '0 0 8px rgba(239, 68, 68, 0.4)';

        timerDisplay.innerText = '00:00';
        timerDisplay.style.display = 'block';

        batchStopwatchInterval = setInterval(() => {
            const elapsedSec = Math.floor((Date.now() - batchAlertStartTime) / 1000);
            timerDisplay.innerText = formatStopwatchDuration(elapsedSec);
        }, 1000);

        try {
            await fetch('/api/batch-alert/start', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${token}`,
                },
            });
            if (!isAutoFromBulk) {
                showToast('Batch Alert Timer Started! All edits will be combined.', 'info');
            }
        } catch (e) {
            console.warn('Batch start sync note:', e);
        }
        return;
    }

    // 2. STOP BATCH SESSION & SEND COMBINED ALERTS
    isBatchTriggeredByBulkEdit = false;
    const totalElapsedSec = Math.floor((Date.now() - batchAlertStartTime) / 1000);
    const durationLabel = formatStopwatchDuration(totalElapsedSec);

    clearInterval(batchStopwatchInterval);
    batchStopwatchInterval = null;
    isBatchAlertActive = false;

    btn.style.background = '#f8fafc';
    btn.style.borderColor = 'var(--border-color)';
    btn.style.boxShadow = 'none';
    timerDisplay.style.display = 'none';
    timerDisplay.innerText = '00:00';

    // Open Custom Modal with Spinner
    openBatchTelegramModal();

    // Flush any pending unsaved cell edits in frontend queue first
    if (saveQueue.length > 0) {
        clearTimeout(editDebounceTimer);
        await processQueue();
        // Wait briefly to ensure queue finishes flushing
        while (isProcessingQueue || saveQueue.length > 0) {
            await new Promise((r) => setTimeout(r, 200));
        }
    }

    try {
        const res = await fetch('/api/batch-alert/flush', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({ duration: durationLabel }),
        });
        const data = await res.json();
        completeBatchTelegramModal(data.success, data.message || 'Combined Telegram alerts sent successfully!');
    } catch (err) {
        completeBatchTelegramModal(false, 'Network error while sending combined alerts.');
    }
}

function openBatchTelegramModal() {
    clearTimeout(batchModalAutoCloseTimer);
    clearInterval(batchModalCountdownInterval);

    $('#batchModalStatusText')
        .text(
            'All changes made so far are being combined and sent to Telegram. Please wait until the update completes and do not close this screen.',
        )
        .css('color', '#475569');
    $('#batchModalSpinner').show();
    $('#batchModalCloseContainer').hide();
    $('#batchTelegramModalOverlay').css('display', 'flex');
}

function completeBatchTelegramModal(isSuccess, customMsg) {
    $('#batchModalSpinner').hide();
    $('#batchModalStatusText')
        .text(customMsg)
        .css('color', isSuccess ? '#059669' : '#dc2626');
    $('#batchModalCloseContainer').css('display', 'flex');

    let secondsLeft = 15;
    $('#batchModalAutoCloseHint').text(`Auto-closing in ${secondsLeft}s...`);

    batchModalCountdownInterval = setInterval(() => {
        secondsLeft--;
        if (secondsLeft > 0) {
            $('#batchModalAutoCloseHint').text(`Auto-closing in ${secondsLeft}s...`);
        } else {
            clearInterval(batchModalCountdownInterval);
        }
    }, 1000);

    batchModalAutoCloseTimer = setTimeout(() => {
        closeBatchTelegramModal();
    }, 15000);
}

function closeBatchTelegramModal() {
    clearTimeout(batchModalAutoCloseTimer);
    clearInterval(batchModalCountdownInterval);
    $('#batchTelegramModalOverlay').hide();
}

// ==========================================
async function openSiteProjectsModal() {
    const modal = document.getElementById('siteProjectsModal');
    if (!modal) return;
    modal.style.display = 'flex';
    await loadSiteProjectsTable();
}

function closeSiteProjectsModal() {
    const modal = document.getElementById('siteProjectsModal');
    if (modal) modal.style.display = 'none';
}

async function loadSiteProjectsTable() {
    const tbody = document.getElementById('spTableBody');
    const sel = document.getElementById('spSiteSelect');
    tbody.innerHTML = '<tr><td colspan="5" style="text-align:center; padding:12px;">Loading...</td></tr>';
    try {
        const res = await fetch('/api/site-projects', {
            headers: { Authorization: `Bearer ${localStorage.getItem('erpToken')}` },
        });
        const data = await res.json();
        if (!data.success) throw new Error(data.message || 'Failed to load');

        const mappedKeys = new Set((data.mappings || []).map((m) => String(m.site_key || '').toUpperCase()));
        const unmappedSites = Array.from(new Set(data.sites || []))
            .filter(
                (s) =>
                    !mappedKeys.has(
                        String(s || '')
                            .replace(/\s+/g, ' ')
                            .trim()
                            .toUpperCase(),
                    ),
            )
            .sort((a, b) => a.localeCompare(b));
        sel.innerHTML =
            '<option value="">Select Site Name</option>' +
            unmappedSites.map((s) => `<option value="${s.replace(/"/g, '&quot;')}">${s}</option>`).join('');

        const rows = data.mappings || [];
        if (!rows.length) {
            tbody.innerHTML =
                '<tr><td colspan="5" style="text-align:center; padding:12px; color:#64748b;">No site project mappings saved yet.</td></tr>';
            return;
        }
        tbody.innerHTML = rows
            .map(
                (m, i) => `
        <tr>
          <td style="padding:7px 8px; border:1px solid var(--border, #cbd5e1); text-align:center;">${i + 1}</td>
          <td style="padding:7px 8px; border:1px solid var(--border, #cbd5e1); font-weight:600;">${m.site_display}</td>
          <td style="padding:7px 8px; border:1px solid var(--border, #cbd5e1);">${m.project_name}</td>
          <td style="padding:7px 8px; border:1px solid var(--border, #cbd5e1); text-align:center;">${m.updated_by || '-'}</td>
          <td style="padding:7px 8px; border:1px solid var(--border, #cbd5e1); text-align:center; white-space:nowrap;">
            <button type="button" onclick='editSiteProjectRow(${JSON.stringify(m.site_display)}, ${JSON.stringify(m.project_name)})' style="border:none; background:transparent; cursor:pointer; font-size:14px;" title="Edit">✏️</button>
            <button type="button" onclick="deleteSiteProjectRow(${m.id})" style="border:none; background:transparent; cursor:pointer; font-size:14px;" title="Delete">🗑️</button>
          </td>
        </tr>`,
            )
            .join('');
    } catch (err) {
        tbody.innerHTML = `<tr><td colspan="5" style="text-align:center; padding:12px; color:#dc2626;">${err.message}</td></tr>`;
    }
}

function editSiteProjectRow(siteName, projectName) {
    const sel = document.getElementById('spSiteSelect');
    const hasOpt = Array.from(sel.options).some((o) => o.value === siteName);
    if (!hasOpt) {
        const opt = document.createElement('option');
        opt.value = siteName;
        opt.textContent = siteName;
        sel.appendChild(opt);
    }
    sel.value = siteName;
    document.getElementById('spProjectInput').value = projectName;
    document.getElementById('spProjectInput').focus();
}

async function saveSiteProjectMapping(e) {
    e.preventDefault();
    const site_name = document.getElementById('spSiteSelect').value.trim();
    const project_name = document.getElementById('spProjectInput').value.trim();
    if (!site_name || !project_name) return;
    try {
        const res = await fetch('/api/site-projects/save', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${localStorage.getItem('erpToken')}`,
            },
            body: JSON.stringify({ site_name, project_name }),
        });
        const data = await res.json();
        if (!res.ok || !data.success) throw new Error(data.message || 'Save failed');
        document.getElementById('spProjectInput').value = '';
        showToast(`Project Name updated for ${site_name}`, 'success');
        await loadSiteProjectsTable();
        fetchData(true);
    } catch (err) {
        showToast(err.message, 'error');
    }
}

async function deleteSiteProjectRow(id) {
    const result = await Swal.fire({
        title: 'Delete Mapping?',
        text: 'Remove this Site -> Project Name mapping?',
        icon: 'warning',
        showCancelButton: true,
        confirmButtonText: 'Delete',
    });
    if (!result.isConfirmed) return;
    try {
        const res = await fetch('/api/site-projects/delete', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${localStorage.getItem('erpToken')}`,
            },
            body: JSON.stringify({ id }),
        });
        const data = await res.json();
        if (!res.ok || !data.success) throw new Error(data.message || 'Delete failed');
        showToast('Mapping deleted.', 'success');
        await loadSiteProjectsTable();
    } catch (err) {
        showToast(err.message, 'error');
    }
}

// 🧮 ISOLATED RECALCULATE DAYS WORKED TRIGGER
// ==========================================
async function recalculateAllDaysWorked() {
    const userMenu = document.getElementById('userDropdownMenu');
    if (userMenu) userMenu.classList.remove('show');

    if (currentUser.role === 'Viewer') {
        return showToast('Access Denied: Viewers cannot run recalculation.', 'error');
    }

    Swal.fire({
        title: 'Recalculate Days Worked?',
        text: "This will scan all records and recalculate 'DAYS WORKED' based on Work Start and Last Working Day.",
        icon: 'question',
        showCancelButton: true,
        confirmButtonColor: '#0284c7',
        cancelButtonColor: '#64748b',
        confirmButtonText: 'Yes, Recalculate Now',
    }).then(async (result) => {
        if (!result.isConfirmed) return;

        Swal.fire({
            title: 'Recalculating...',
            text: 'Updating database records, please wait...',
            allowOutsideClick: false,
            didOpen: () => Swal.showLoading(),
        });

        try {
            const res = await fetch('/api/recalculate-days-worked', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${token}`,
                },
            });
            const data = await res.json();

            if (data.success) {
                await fetchMasterDataInstant();
                Swal.fire('Completed!', data.message, 'success');
            } else {
                Swal.fire('Error', data.message || 'Failed to recalculate.', 'error');
            }
        } catch (e) {
            Swal.fire('Error', 'Network error while recalculating.', 'error');
        }
    });
}
