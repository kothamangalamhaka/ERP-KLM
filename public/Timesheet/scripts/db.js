let token = localStorage.getItem('timesheetToken');
if (!token) {
    const currentPage = encodeURIComponent(window.location.pathname.split('/').pop() + window.location.search);
    window.location.replace('index.html?redirect=' + currentPage);
}

let lastSessionCheckTime = 0;

// 🟢 Verify & Auto-Refresh token with server BEFORE loading or editing data
async function verifySessionOnEntry(force = false) {
    const currentToken = localStorage.getItem('timesheetToken');
    if (!currentToken) {
        handleUnauthorizedSession();
        return false;
    }

    // Avoid spamming server if checked within last 60 seconds (unless forced)
    const now = Date.now();
    if (!force && now - lastSessionCheckTime < 60000) {
        return true;
    }

    try {
        const res = await fetch('/timesheet/api/verify-session', {
            headers: { Authorization: 'Bearer ' + currentToken },
        });
        if (res.status === 401 || res.status === 403) {
            handleUnauthorizedSession();
            return false;
        }
        if (res.ok) {
            const data = await res.json();
            if (data.success && data.token) {
                token = data.token;
                localStorage.setItem('timesheetToken', data.token);
            }
            lastSessionCheckTime = Date.now();
            return true;
        }
    } catch (e) {
        console.warn('Session check network bypass:', e.message);
    }
    return true;
}

window.addEventListener('pageshow', function (event) {
    if (event.persisted || !localStorage.getItem('timesheetToken')) {
        verifySessionOnEntry(true);
    }
});

document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible') {
        verifySessionOnEntry(true);
    }
});

// 🟢 Pre-Edit Check: Refresh session silently the moment user clicks any input/cell to edit
document.addEventListener('focusin', function (e) {
    if (e.target.closest('#dbBody') || e.target.closest('.modal-overlay')) {
        verifySessionOnEntry(false);
    }
});

// 🟢 Keep session alive every 10 minutes while user stays on the page
setInterval(
    () => {
        if (document.visibilityState === 'visible' && !isRedirectingToLogin) {
            verifySessionOnEntry(true);
        }
    },
    10 * 60 * 1000,
);

let userRole = '';
const userStr = localStorage.getItem('timesheetUser');
if (userStr) {
    const u = JSON.parse(userStr);
    userRole = u.role;
    document.getElementById('userInfo').innerHTML =
        `<span class="user-icon">👤</span><span class="user-text">${u.username} (${u.role})</span>`;
    const addBtn = document.getElementById('adminAddVehicleBtn');
    if (addBtn && (userRole === 'Super Admin' || userRole === 'Editor')) {
        addBtn.style.display = 'inline-flex';
    }
}

function escapeHTML(str) {
    if (str === null || str === undefined) return '';
    return String(str).replace(
        /[&<>'"]/g,
        (tag) =>
            ({
                '&': '&amp;',
                '<': '&lt;',
                '>': '&gt;',
                "'": '&#39;',
                '"': '&quot;',
            })[tag] || tag,
    );
}

let dynamicCols = [];
let tableData = [];
let activeFilters = {};
let hiddenColumns = JSON.parse(localStorage.getItem('dbHiddenCols')) || [];
let customColOrder = [];
let lastSyncVersion = '';
let isSyncing = false;

const colLabels = {
    vehicle_type: 'Vehicle Type',
    project_name: 'Project Name',
    client_name: 'Client Name',
    payment_gap: 'Payment Gap',
    site_rate: 'Rate',
    plate_no: 'Plate No (Key)',
    ledger_folio: 'Ledger Folio',
    site_start_date: 'Site Start Date',
    site_name: 'Site Name',
    site_end_date: 'Site End Date',
    site_old_veh: 'Old Vehicle No',
    site_new_veh: 'New Vehicle No',
    driver_name: 'Driver Name',
    driver_end_date: 'Last Day',
    vat: 'VAT (Yes/No)',
    vat_no: 'VAT NO',
    field_co: 'Field CO',
    site_co: 'Site CO',
    owner_name: 'Owner Name',
    owner_mobile: 'Owner Mobile',
    company_display_name_: 'Company Display Name',
    company_display_name: 'Company Display Name',
    company_arabic_name: 'Company Arabic Name',
};

let alertResolver, promptResolver, confirmResolver;
function customAlert(message, title = 'Notice') {
    return new Promise((res) => {
        alertResolver = res;
        document.getElementById('alertTitle').innerText = title;
        document.getElementById('alertMessage').innerText = message;
        document.getElementById('alertTitle').style.color =
            title === 'Error'
                ? '#dc3545'
                : title === 'Warning'
                  ? '#f59e0b'
                  : title === 'Success'
                    ? '#198754'
                    : '#0f2027';
        document.getElementById('customAlertModal').style.display = 'flex';
    });
}
function resolveAlert() {
    document.getElementById('customAlertModal').style.display = 'none';
    if (alertResolver) alertResolver();
}
function customPrompt(message, title = 'Input Required') {
    return new Promise((res) => {
        promptResolver = res;
        document.getElementById('promptTitle').innerText = title;
        document.getElementById('promptMessage').innerText = message;
        document.getElementById('promptInput').value = '';
        document.getElementById('customPromptModal').style.display = 'flex';
        setTimeout(() => document.getElementById('promptInput').focus(), 100);
    });
}
function resolvePrompt(val) {
    document.getElementById('customPromptModal').style.display = 'none';
    if (promptResolver) promptResolver(val);
}
function customConfirm(msg) {
    return new Promise((res) => {
        confirmResolver = res;
        document.getElementById('confirmMessage').innerText = msg;
        document.getElementById('customConfirmModal').style.display = 'flex';
    });
}
function resolveConfirm(val) {
    document.getElementById('customConfirmModal').style.display = 'none';
    if (confirmResolver) confirmResolver(val);
}
function closeModal(id) {
    document.getElementById(id).style.display = 'none';
}

function toggleUserMenu(e) {
    e.stopPropagation();
    const menu = document.getElementById('userDropdownMenu');
    menu.style.display = menu.style.display === 'flex' ? 'none' : 'flex';
}

function executeLogout() {
    localStorage.removeItem('timesheetToken');
    window.location.reload();
}

async function openAuditLogModal() {
    document.getElementById('userDropdownMenu').style.display = 'none';
    document.getElementById('auditLogModal').style.display = 'flex';
    document.getElementById('auditLogBody').innerHTML =
        '<tr><td colspan="4" style="text-align:center;">Loading...</td></tr>';

    try {
        const res = await safeFetch('/timesheet/api/audit-logs', {
            headers: { Authorization: 'Bearer ' + token },
        });
        if (res.success) {
            let html = '';
            res.logs.forEach((l) => {
                let d = new Date(l.timestamp).toLocaleString();
                html += `<tr>
                  <td>${d}</td>
                  <td style="font-weight:600; color:#0d6efd;">${escapeHTML(l.user_info)}</td>
                  <td><span class="status-badge" style="background:#e2e8f0; color:#333;">${escapeHTML(l.action_type)}</span></td>
                  <td>${escapeHTML(l.details)}</td>
                </tr>`;
            });
            document.getElementById('auditLogBody').innerHTML =
                html || '<tr><td colspan="4" style="text-align:center;">No logs found.</td></tr>';
        } else {
            document.getElementById('auditLogBody').innerHTML =
                `<tr><td colspan="4" style="text-align:center; color:red;">${res.message}</td></tr>`;
        }
    } catch (e) {
        document.getElementById('auditLogBody').innerHTML =
            `<tr><td colspan="4" style="text-align:center; color:red;">Failed to fetch logs.</td></tr>`;
    }
}

document.addEventListener('click', function (e) {
    if (!e.target.closest('#headerContextMenu') && !e.target.closest('#filterPopup') && !e.target.closest('th')) {
        document.getElementById('headerContextMenu').style.display = 'none';
        document.getElementById('filterPopup').style.display = 'none';
    }
    if (!e.target.closest('#rowContextMenu') && !e.target.closest('.primary-col')) {
        document.getElementById('rowContextMenu').style.display = 'none';
    }
    if (!e.target.closest('.user-profile-container') && !e.target.closest('#auditLogModal')) {
        document.getElementById('userDropdownMenu').style.display = 'none';
    }
});

// Arrow Key Navigation
document.addEventListener('keydown', function (e) {
    const target = e.target;
    if (!target.closest('#dbBody')) return;
    if (['INPUT', 'SELECT', 'TEXTAREA'].includes(target.tagName)) {
        let dx = 0,
            dy = 0;
        if (e.key === 'ArrowUp') dy = -1;
        else if (e.key === 'ArrowDown') dy = 1;
        else if (e.key === 'ArrowLeft') dx = -1;
        else if (e.key === 'ArrowRight') dx = 1;
        else return;

        if (dy !== 0) {
            e.preventDefault();
        } else if (dx !== 0) {
            if (target.tagName === 'INPUT' && (target.type === 'text' || target.type === 'number')) {
                if (dx === -1 && target.selectionStart > 0) return;
                if (dx === 1 && target.selectionEnd < target.value.length) return;
            }
        }
        const currentTd = target.closest('td');
        if (!currentTd) return;
        const currentTr = currentTd.closest('tr');
        const allTrs = Array.from(document.querySelectorAll('#dbBody tr')).filter((tr) => tr.style.display !== 'none');
        const currentTrIndex = allTrs.indexOf(currentTr);
        const allTds = Array.from(currentTr.children);
        const currentTdIndex = allTds.indexOf(currentTd);

        let nextTrIndex = currentTrIndex + dy;
        let nextTdIndex = currentTdIndex + dx;

        if (nextTrIndex >= 0 && nextTrIndex < allTrs.length && nextTdIndex >= 0 && nextTdIndex < allTds.length) {
            let nextTd = allTrs[nextTrIndex].children[nextTdIndex];
            let nextInput = nextTd.querySelector('input:not([readonly]), select, textarea:not([readonly])');
            while (!nextInput && dx !== 0) {
                nextTdIndex += dx;
                if (nextTdIndex < 0 || nextTdIndex >= allTds.length) break;
                nextTd = allTrs[nextTrIndex].children[nextTdIndex];
                nextInput = nextTd.querySelector('input:not([readonly]), select, textarea:not([readonly])');
            }
            if (nextInput) {
                e.preventDefault();
                nextInput.focus();
                if (nextInput.tagName === 'INPUT' && (nextInput.type === 'text' || nextInput.type === 'number'))
                    nextInput.select();
            }
        }
    }
});

let activeHeaderCol = '';
let activeRowPlate = '';

function openHeaderMenu(e, col) {
    e.preventDefault();
    activeHeaderCol = col;
    document.getElementById('filterPopup').style.display = 'none';
    const menu = document.getElementById('headerContextMenu');
    menu.style.display = 'flex';
    menu.style.left = e.pageX + 'px';
    menu.style.top = e.pageY + 'px';

    const clearFilterBtn = document.getElementById('hcm-clear-filter');
    if (clearFilterBtn) {
        clearFilterBtn.style.display = Object.prototype.hasOwnProperty.call(activeFilters, col)
            ? 'block'
            : 'none';
    }

    const unDeletable = [
        'plate_no',
        'site_start_date',
        'site_end_date',
        'driver_end_date',
        'site_rate',
        'site_old_veh',
        'site_new_veh',
        'field_co',
        'site_co',
        'owner_name',
        'owner_mobile',
        'vat_no',
        'company_display_name_',
        'company_display_name',
    ];
    if (userRole !== 'Super Admin' || unDeletable.includes(col)) {
        document.getElementById('hcm-delete').style.display = 'none';
        document.getElementById('hcm-add-r').style.display = 'none';
        document.getElementById('hcm-add-l').style.display = 'none';
        if (col === 'plate_no' && userRole === 'Super Admin')
            document.getElementById('hcm-add-r').style.display = 'block';
    } else {
        document.getElementById('hcm-delete').style.display = 'block';
        document.getElementById('hcm-add-r').style.display = 'block';
        document.getElementById('hcm-add-l').style.display = 'block';
    }
}

function openRowMenu(e, plate) {
    e.preventDefault();
    activeRowPlate = plate;
    const menu = document.getElementById('rowContextMenu');
    menu.style.display = 'flex';
    menu.style.left = e.pageX + 'px';
    menu.style.top = e.pageY + 'px';
    document.getElementById('rcm-delete').style.display =
        userRole === 'Super Admin' || userRole === 'Editor' ? 'block' : 'none';
}

function syncColumnOrder() {
    let defaultCols = [
        'site_rate',
        'plate_no',
        'site_start_date',
        'site_name',
        'site_end_date',
        'site_old_veh',
        'site_new_veh',
        'field_co',
        'site_co',
        'driver_name',
        'driver_end_date',
    ];
    if (dynamicCols.includes('vehicle_type')) defaultCols.unshift('vehicle_type');
    if (dynamicCols.includes('project_name')) {
        let siteIdx = defaultCols.indexOf('site_name');
        if (siteIdx !== -1) defaultCols.splice(siteIdx + 1, 0, 'project_name');
        else defaultCols.push('project_name');
    }
    if (dynamicCols.includes('client_name')) {
        let insertAfter = defaultCols.indexOf('project_name');
        if (insertAfter === -1) insertAfter = defaultCols.indexOf('site_name');
        if (insertAfter !== -1) defaultCols.splice(insertAfter + 1, 0, 'client_name');
        else defaultCols.push('client_name');
    }
    if (dynamicCols.includes('payment_gap')) {
        let insertAfter = defaultCols.indexOf('client_name');
        if (insertAfter === -1) insertAfter = defaultCols.indexOf('project_name');
        if (insertAfter !== -1) defaultCols.splice(insertAfter + 1, 0, 'payment_gap');
        else defaultCols.push('payment_gap');
    }
    if (dynamicCols.includes('owner_name')) defaultCols.push('owner_name');
    if (dynamicCols.includes('vat')) defaultCols.push('vat');

    dynamicCols.forEach((c) => {
        if (
            ![
                'vehicle_type',
                'site_name',
                'driver_name',
                'rate',
                'vat',
                'field_co',
                'site_co',
                'owner_name',
                'company_arabic_name',
                'company_display_name',
            ].includes(c)
        ) {
            defaultCols.push(c);
        }
    });

    if (dynamicCols.includes('company_arabic_name')) {
        const compIdx = defaultCols.indexOf('company_display_name_');
        if (compIdx !== -1) defaultCols.splice(compIdx + 1, 0, 'company_arabic_name');
        else defaultCols.push('company_arabic_name');
    }

    let savedOrder = JSON.parse(localStorage.getItem('dbColOrderPref')) || [];
    savedOrder = savedOrder.filter((c) => defaultCols.includes(c));
    defaultCols.forEach((c) => {
        if (!savedOrder.includes(c)) {
            if (c === 'company_arabic_name') {
                let cdnIdx = savedOrder.indexOf('company_display_name_');
                if (cdnIdx !== -1) savedOrder.splice(cdnIdx + 1, 0, c);
                else savedOrder.push(c);
            } else {
                savedOrder.push(c);
            }
        }
    });

    customColOrder = savedOrder;
    localStorage.setItem('dbColOrderPref', JSON.stringify(customColOrder));
}

function hideCurrentColumn() {
    if (activeHeaderCol === 'plate_no') return customAlert('Warning', 'Cannot hide the Plate No column.');
    if (!hiddenColumns.includes(activeHeaderCol)) {
        hiddenColumns.push(activeHeaderCol);
        saveAndApplyHidden();
    }
    document.getElementById('headerContextMenu').style.display = 'none';
}
function saveAndApplyHidden() {
    localStorage.setItem('dbHiddenCols', JSON.stringify(hiddenColumns));
    renderTable();
}

function copyColumnData() {
    if (!activeHeaderCol) return;
    const trs = document.getElementById('dbBody').getElementsByTagName('tr');
    let copyString = '';
    tableData.forEach((row, index) => {
        if (trs[index] && trs[index].style.display !== 'none') {
            let val = row[activeHeaderCol];
            if (val === null || val === undefined) val = '';
            else val = String(val).replace(/\n/g, ' ');
            copyString += val + '\n';
        }
    });
    navigator.clipboard
        .writeText(copyString)
        .then(() => {
            showStatus('✓ Column Copied', 'saved');
            document.getElementById('headerContextMenu').style.display = 'none';
        })
        .catch(() => customAlert('Error', 'Failed to copy data'));
}

function copyTableData() {
    const trs = document.getElementById('dbBody').getElementsByTagName('tr');
    let copyString = '';
    let headerRow = [];
    customColOrder.forEach((colId) => {
        if (!hiddenColumns.includes(colId)) {
            headerRow.push(colLabels[colId] || colId.replace(/_/g, ' ').toUpperCase());
        }
    });
    copyString += headerRow.join('\t') + '\n';
    tableData.forEach((row, index) => {
        if (trs[index] && trs[index].style.display !== 'none') {
            let rowValues = [];
            customColOrder.forEach((colId) => {
                if (!hiddenColumns.includes(colId)) {
                    let val = row[colId];
                    if (colId === 'vat') {
                        let v = String(val || '')
                            .trim()
                            .toLowerCase();
                        val = v === 'yes' || v === 'true' || v === '15' ? 'Yes' : 'No';
                    } else {
                        if (val === null || val === undefined) val = '';
                        else val = String(val).replace(/\n/g, ' ');
                    }
                    rowValues.push(val);
                }
            });
            copyString += rowValues.join('\t') + '\n';
        }
    });
    navigator.clipboard
        .writeText(copyString)
        .then(() => {
            showStatus('✓ Table Copied', 'saved');
            document.getElementById('headerContextMenu').style.display = 'none';
        })
        .catch(() => customAlert('Error', 'Failed to copy data'));
}

function openColumnAlter() {
    const list = document.getElementById('columnChecklist');
    list.innerHTML = '';
    customColOrder.forEach((colId) => {
        const isChecked = !hiddenColumns.includes(colId);
        const randId = 'alter_' + colId;
        const labelText = colLabels[colId] || colId.replace(/_/g, ' ').toUpperCase();
        list.insertAdjacentHTML(
            'beforeend',
            `
        <div class="column-item" draggable="true" data-id="${colId}">
          <span class="drag-handle" title="Drag to reorder">☰</span>
          <input type="checkbox" id="${randId}" value="${colId}" ${isChecked ? 'checked' : ''} onchange="toggleSingleCol('${colId}', this.checked)">
          <label for="${randId}" style="flex:1;">${escapeHTML(labelText)}</label>
        </div>
      `,
        );
    });
    document.getElementById('columnAlterModal').style.display = 'flex';
    setupDragAndDrop();
}

function toggleSingleCol(colId, isVisible) {
    if (isVisible) hiddenColumns = hiddenColumns.filter((c) => c !== colId);
    else {
        if (colId === 'plate_no') {
            document.getElementById('alter_plate_no').checked = true;
            return customAlert('Warning', 'Cannot hide Plate No.');
        }
        if (!hiddenColumns.includes(colId)) hiddenColumns.push(colId);
    }
    saveAndApplyHidden();
}

function bulkToggleColumns(showAll) {
    if (showAll) hiddenColumns = [];
    else {
        const checkboxes = document.querySelectorAll('#columnChecklist input');
        hiddenColumns = Array.from(checkboxes)
            .map((cb) => cb.value)
            .filter((v) => v !== 'plate_no');
    }
    saveAndApplyHidden();
    openColumnAlter();
}

function setupDragAndDrop() {
    const list = document.getElementById('columnChecklist');
    let draggedItem = null;
    list.addEventListener('dragstart', (e) => {
        if (e.target.classList.contains('column-item')) {
            draggedItem = e.target;
            setTimeout(() => draggedItem.classList.add('dragging'), 0);
        }
    });
    list.addEventListener('dragend', () => {
        if (draggedItem) {
            draggedItem.classList.remove('dragging');
            draggedItem = null;
            saveColumnOrderFromUI();
        }
    });
    list.addEventListener('dragover', (e) => {
        e.preventDefault();
        const afterElement = getDragAfterElement(list, e.clientY);
        const currentObj = document.querySelector('.dragging');
        if (currentObj) {
            if (afterElement == null) list.appendChild(currentObj);
            else list.insertBefore(currentObj, afterElement);
        }
    });
}

function getDragAfterElement(container, y) {
    const draggableElements = [...container.querySelectorAll('.column-item:not(.dragging)')];
    return draggableElements.reduce(
        (closest, child) => {
            const box = child.getBoundingClientRect();
            const offset = y - box.top - box.height / 2;
            if (offset < 0 && offset > closest.offset) return { offset: offset, element: child };
            else return closest;
        },
        { offset: Number.NEGATIVE_INFINITY },
    ).element;
}

function saveColumnOrderFromUI() {
    const items = document.querySelectorAll('#columnChecklist .column-item');
    let newOrder = [];
    items.forEach((item) => {
        newOrder.push(item.getAttribute('data-id'));
    });
    localStorage.setItem('dbColOrderPref', JSON.stringify(newOrder));
    customColOrder = newOrder;
    renderTable();
}

const monthNamesList = [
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

function isDateColumn(colName) {
    const c = (colName || '').toLowerCase();
    return c.includes('date') || c === 'last day' || c === 'driver_end_date';
}

function parseDateComponents(dateStr) {
    if (!dateStr || dateStr === '(Blanks)' || dateStr === '-') return null;
    const parts = String(dateStr).trim().split(/[-/]/);
    if (parts.length === 3) {
        let y, m, d;
        if (parts[0].length === 4) {
            y = parts[0];
            m = parseInt(parts[1], 10);
            d = parts[2].padStart(2, '0');
        } else if (parts[2].length === 4) {
            d = parts[0].padStart(2, '0');
            m = parseInt(parts[1], 10);
            y = parts[2];
        }
        if (y && m >= 1 && m <= 12) {
            return {
                year: y,
                monthIndex: m - 1,
                monthName: monthNamesList[m - 1],
                day: d,
                fullDate: String(dateStr).trim(),
            };
        }
    }
    return null;
}

function openAdvancedFilter(e) {
    e.stopPropagation();
    document.getElementById('headerContextMenu').style.display = 'none';
    const popup = document.getElementById('filterPopup');
    popup.style.display = 'flex';
    popup.style.visibility = 'hidden';
    document.getElementById('filterSearchInput').value = '';

    const globalSearch = document.getElementById('searchInput').value.toUpperCase();

    const uniqueValues = new Set();
    tableData.forEach((row) => {
        let passesOtherFilters = true;

        for (const colName in activeFilters) {
            if (colName === activeHeaderCol) continue;
            const selectedVals = activeFilters[colName];
            let cellVal = row[colName] ? String(row[colName]).trim() : '';
            if (cellVal === '') cellVal = '(Blanks)';
            if (!selectedVals.includes(cellVal)) {
                passesOtherFilters = false;
                break;
            }
        }

        const searchType = document.getElementById('searchType').value;
        if (passesOtherFilters && globalSearch !== '') {
            if (!getSearchableText(row, searchType).includes(globalSearch)) {
                passesOtherFilters = false;
            }
        }

        if (passesOtherFilters) {
            let val = row[activeHeaderCol];
            if (val === null || val === undefined || String(val).trim() === '') uniqueValues.add('(Blanks)');
            else uniqueValues.add(String(val).trim());
        }
    });

    const sortedValues = Array.from(uniqueValues).sort((a, b) => {
        if (a === '(Blanks)') return -1;
        if (b === '(Blanks)') return 1;
        return a.localeCompare(b);
    });
    const listContainer = document.getElementById('filterList');
    listContainer.innerHTML = '';
    let isAllSelected =
        !activeFilters[activeHeaderCol] || activeFilters[activeHeaderCol].length === sortedValues.length;

    listContainer.innerHTML += `<div class="filter-item" style="font-weight:bold; border-bottom: 1px solid var(--border-light, #e2e8f0); padding-bottom: 8px;"><input type="checkbox" id="filterSelectAll" onchange="toggleAllFilters(this)" ${isAllSelected ? 'checked' : ''}><label for="filterSelectAll" style="font-size: 13px;">(Select All Visible)</label></div>`;

    if (isDateColumn(activeHeaderCol)) {
        renderDateHierarchyFilter(listContainer, sortedValues, isAllSelected);
    } else {
        sortedValues.forEach((val) => {
            let isChecked =
                isAllSelected || (activeFilters[activeHeaderCol] && activeFilters[activeHeaderCol].includes(val));
            let safeVal = escapeHTML(val);
            let randId = 'flt_' + Math.random().toString(36).substr(2, 9);
            listContainer.innerHTML += `<div class="filter-item data-item"><input type="checkbox" id="${randId}" class="filter-checkbox" value="${safeVal}" ${isChecked ? 'checked' : ''} onchange="checkSelectAll()"><label for="${randId}" title="${safeVal}">${safeVal}</label></div>`;
        });
    }

    const popupWidth = popup.offsetWidth || 300;
    let left = e.pageX;
    let top = e.pageY;
    if (left + popupWidth > window.innerWidth - 10) {
        left = Math.max(10, window.innerWidth - popupWidth - 15);
    }
    popup.style.left = left + 'px';
    popup.style.top = top + 'px';
    popup.style.visibility = 'visible';
}

function renderDateHierarchyFilter(container, sortedValues, isAllSelected) {
    const yearsMap = {};
    let hasBlanks = false;

    sortedValues.forEach((val) => {
        if (val === '(Blanks)') {
            hasBlanks = true;
            return;
        }
        const parsed = parseDateComponents(val);
        if (!parsed) {
            if (!yearsMap['Other']) yearsMap['Other'] = { months: {} };
            if (!yearsMap['Other'].months['Other']) yearsMap['Other'].months['Other'] = [];
            yearsMap['Other'].months['Other'].push(val);
            return;
        }
        if (!yearsMap[parsed.year]) yearsMap[parsed.year] = { months: {} };
        if (!yearsMap[parsed.year].months[parsed.monthName]) yearsMap[parsed.year].months[parsed.monthName] = [];
        yearsMap[parsed.year].months[parsed.monthName].push(parsed.fullDate);
    });

    const sortedYears = Object.keys(yearsMap).sort((a, b) => b.localeCompare(a));

    sortedYears.forEach((year) => {
        const yearId = 'yr_' + year.replace(/\W/g, '');
        let yearHtml = `
      <div class="date-tree-node data-item">
        <div class="date-tree-row">
          <span class="date-tree-expander" onclick="toggleDateTreeExpand(this)">▶</span>
          <input type="checkbox" id="${yearId}" class="filter-tree-year" onchange="toggleYearCheckbox(this)">
          <label for="${yearId}">${escapeHTML(year)}</label>
        </div>
        <div class="date-tree-children">
    `;

        const monthsObj = yearsMap[year].months;
        const sortedMonths = Object.keys(monthsObj).sort((a, b) => {
            return monthNamesList.indexOf(a) - monthNamesList.indexOf(b);
        });

        sortedMonths.forEach((month) => {
            const monthId = `${yearId}_mo_${month.replace(/\W/g, '')}`;
            yearHtml += `
        <div class="date-tree-node">
          <div class="date-tree-row">
            <span class="date-tree-expander" onclick="toggleDateTreeExpand(this)">▶</span>
            <input type="checkbox" id="${monthId}" class="filter-tree-month" onchange="toggleMonthCheckbox(this)">
            <label for="${monthId}">${escapeHTML(month)}</label>
          </div>
          <div class="date-tree-children">
      `;

            const datesList = monthsObj[month].sort();
            datesList.forEach((fullDate) => {
                const isChecked =
                    isAllSelected ||
                    (activeFilters[activeHeaderCol] && activeFilters[activeHeaderCol].includes(fullDate));
                const dateId = 'dt_' + Math.random().toString(36).substr(2, 9);
                const displayDay = fullDate.split(/[-/]/)[2] || fullDate;
                yearHtml += `
          <div class="date-tree-row data-item">
            <span style="width:14px; display:inline-block;"></span>
            <input type="checkbox" id="${dateId}" class="filter-checkbox filter-tree-date" value="${escapeHTML(fullDate)}" ${isChecked ? 'checked' : ''} onchange="onDateLeafChange(this)">
            <label for="${dateId}" title="${escapeHTML(fullDate)}">${escapeHTML(displayDay)} (${escapeHTML(fullDate)})</label>
          </div>
        `;
            });

            yearHtml += `</div></div>`;
        });

        yearHtml += `</div></div>`;
        container.insertAdjacentHTML('beforeend', yearHtml);
    });

    if (hasBlanks) {
        const isChecked =
            isAllSelected || (activeFilters[activeHeaderCol] && activeFilters[activeHeaderCol].includes('(Blanks)'));
        const blankId = 'dt_blanks';
        container.insertAdjacentHTML(
            'beforeend',
            `<div class="filter-item data-item" style="margin-top: 4px; border-top: 1px dashed var(--border-light, #e2e8f0); padding-top: 4px;"><input type="checkbox" id="${blankId}" class="filter-checkbox" value="(Blanks)" ${isChecked ? 'checked' : ''} onchange="checkSelectAll()"><label for="${blankId}">(Blanks)</label></div>`,
        );
    }

    syncAllDateTreeParentStates();
    checkSelectAll();
}

function toggleDateTreeExpand(el) {
    el.classList.toggle('open');
    const nextChildren = el.closest('.date-tree-row').nextElementSibling;
    if (nextChildren && nextChildren.classList.contains('date-tree-children')) {
        nextChildren.classList.toggle('open');
    }
}

function toggleYearCheckbox(yearCb) {
    const parentNode = yearCb.closest('.date-tree-node');
    const allChildDates = parentNode.querySelectorAll('.filter-tree-date');
    allChildDates.forEach((cb) => {
        cb.checked = yearCb.checked;
    });
    syncAllDateTreeParentStates();
    checkSelectAll();
}

function toggleMonthCheckbox(monthCb) {
    const parentNode = monthCb.closest('.date-tree-node');
    const allChildDates = parentNode.querySelectorAll('.filter-tree-date');
    allChildDates.forEach((cb) => {
        cb.checked = monthCb.checked;
    });
    syncAllDateTreeParentStates();
    checkSelectAll();
}

function onDateLeafChange(leafCb) {
    syncAllDateTreeParentStates();
    checkSelectAll();
}

function syncAllDateTreeParentStates() {
    document.querySelectorAll('.filter-tree-month').forEach((mCb) => {
        const pNode = mCb.closest('.date-tree-node');
        const childDates = Array.from(pNode.querySelectorAll('.filter-tree-date'));
        const total = childDates.length;
        const checked = childDates.filter((c) => c.checked).length;
        mCb.checked = checked === total && total > 0;
        mCb.indeterminate = checked > 0 && checked < total;
    });

    document.querySelectorAll('.filter-tree-year').forEach((yCb) => {
        const pNode = yCb.closest('.date-tree-node');
        const childDates = Array.from(pNode.querySelectorAll('.filter-tree-date'));
        const total = childDates.length;
        const checked = childDates.filter((c) => c.checked).length;
        yCb.checked = checked === total && total > 0;
        yCb.indeterminate = checked > 0 && checked < total;
    });
}

function searchFilterList() {
    const term = document.getElementById('filterSearchInput').value.toLowerCase();
    const items = document.querySelectorAll('#filterList .data-item');
    items.forEach((item) => {
        const label = item.querySelector('label').innerText.toLowerCase();
        const matches = label.includes(term);
        item.style.display = matches ? 'flex' : 'none';
        if (matches && term !== '') {
            let parent = item.closest('.date-tree-children');
            while (parent) {
                parent.classList.add('open');
                const expander = parent.previousElementSibling?.querySelector('.date-tree-expander');
                if (expander) expander.classList.add('open');
                parent = parent.parentElement.closest('.date-tree-children');
            }
        }
    });
}

function toggleAllFilters(source) {
    const checkboxes = document.querySelectorAll('#filterList .filter-checkbox');
    checkboxes.forEach((cb) => {
        const parentRow = cb.closest('.date-tree-row') || cb.parentElement;
        if (parentRow.style.display !== 'none') cb.checked = source.checked;
    });
    syncAllDateTreeParentStates();
}
function checkSelectAll() {
    const total = document.querySelectorAll('#filterList .filter-checkbox:not([style*="display: none"])').length;
    const checked = document.querySelectorAll('#filterList .filter-checkbox:checked').length;
    document.getElementById('filterSelectAll').checked = total === checked && total > 0;
}
function applyAdvancedFilter() {
    const checkboxes = document.querySelectorAll('#filterList .filter-checkbox');
    const selectedValues = [];
    let allSelected = true;
    checkboxes.forEach((cb) => {
        if (cb.checked) selectedValues.push(cb.value);
        else allSelected = false;
    });
    if (allSelected) delete activeFilters[activeHeaderCol];
    else activeFilters[activeHeaderCol] = selectedValues;
    document.getElementById('filterPopup').style.display = 'none';
    renderTable();
}
function clearFilter() {
    delete activeFilters[activeHeaderCol];
    document.getElementById('filterPopup').style.display = 'none';
    renderTable();
}

function getSearchableText(row, searchType) {
    const up = (v) => (v === null || v === undefined ? '' : String(v).toUpperCase());
    if (searchType === 'plate') return [row.plate_no, row.site_old_veh, row.site_new_veh].map(up).join(' ');
    if (searchType === 'owner') return up(row.owner_name);
    if (searchType === 'lf') return up(row.ledger_folio);
    if (searchType === 'vat') return up(row.vat_no);
    return Object.values(row).map(up).join(' ');
}

function applyGridFilters() {
    const globalSearch = document.getElementById('searchInput').value.trim().toUpperCase();
    const trs = Array.from(document.getElementById('dbBody').getElementsByTagName('tr'));
    if (trs.length === 1 && trs[0].cells.length === 1) return;

    const dataMap = new Map();
    tableData.forEach((r) => {
        if (r.plate_no) dataMap.set(String(r.plate_no).trim().toUpperCase(), r);
    });

    const searchType = document.getElementById('searchType').value;

    trs.forEach((tr) => {
        const pInput = tr.querySelector('input.primary-col');
        if (!pInput) return;
        const pNo = (pInput.value || '').trim().toUpperCase();
        const row = dataMap.get(pNo);

        if (!row) {
            tr.style.display = 'none';
            return;
        }

        let showRow = true;
        for (const colName in activeFilters) {
            const selectedVals = activeFilters[colName];
            if (selectedVals.length === 0) {
                showRow = false;
                break;
            }
            const rawVal = row[colName];
            let cellVal =
                rawVal === null || rawVal === undefined || String(rawVal).trim().toLowerCase() === 'null'
                    ? ''
                    : String(rawVal).trim();
            if (cellVal === '') cellVal = '(Blanks)';
            if (
                cellVal === '(Blanks)' &&
                ['vat_no', 'company_display_name', 'company_display_name_', 'company_arabic_name'].includes(
                    String(colName || '').toLowerCase(),
                )
            ) {
                const vStr = String(row.vat || '').trim().toLowerCase();
                const isVatYes = vStr === 'yes' || vStr === 'true' || vStr === '15';
                if (!isVatYes) {
                    showRow = false;
                    break;
                }
            }
            if (!selectedVals.includes(cellVal)) {
                showRow = false;
                break;
            }
        }

        if (showRow && globalSearch !== '') {
            if (!getSearchableText(row, searchType).includes(globalSearch)) {
                showRow = false;
            }
        }

        tr.style.display = showRow ? '' : 'none';
    });
}

async function addColumnRelative(position) {
    const colName = await customPrompt(`Add Column ${position.toUpperCase()}`, 'Enter new column name:');
    if (!colName) return;
    const cleanCol = colName.toLowerCase().replace(/[^a-z0-9_]/g, '_');
    const data = await safeFetch('/timesheet/api/db/add-column', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer ' + token,
        },
        body: JSON.stringify({ col_name: colName }),
    });
    if (data.success) {
        dynamicCols.push(cleanCol);
        const relativeIdx = customColOrder.indexOf(activeHeaderCol);
        if (relativeIdx !== -1) {
            if (position === 'left') customColOrder.splice(relativeIdx, 0, cleanCol);
            else customColOrder.splice(relativeIdx + 1, 0, cleanCol);
        } else customColOrder.push(cleanCol);
        localStorage.setItem('dbColOrderPref', JSON.stringify(customColOrder));
        initDB();
    } else {
        customAlert('Error', data.message);
    }
}

function headerDelete() {
    manageColumn(activeHeaderCol);
}
function rowDelete() {
    deleteRow(activeRowPlate);
}

async function rowAbout() {
    const plate = activeRowPlate;
    document.getElementById('abtPlateNo').innerText = plate;
    let vObj = tableData.find((x) => x.plate_no === plate);
    let infoHtml = '';
    if (vObj) {
        dynamicCols.forEach((k) => {
            if (vObj[k] && vObj[k] !== 'null') {
                let dK = k.replace(/_/g, ' ').toUpperCase();
                infoHtml += `<div style="display:flex; border-bottom: 1px solid #f1f5f9; padding: 5px 0;"><span style="color:#64748b; font-weight:600; width:130px; flex-shrink:0;">${escapeHTML(dK)}</span><span style="color:#0f2027; font-weight:600; flex:1; word-break: break-word;">: &nbsp;${escapeHTML(vObj[k])}</span></div>`;
            }
        });
    }
    document.getElementById('abtDetails').innerHTML =
        infoHtml || '<div style="color:#888;">No details available.</div>';
    document.getElementById('abtDriverLogs').innerHTML = '<tr><td>Loading...</td></tr>';
    document.getElementById('abtSiteLogs').innerHTML = '<tr><td>Loading...</td></tr>';
    document.getElementById('abtRateLogs').innerHTML = '<tr><td>Loading...</td></tr>';
    document.getElementById('abtOwnerLogs').innerHTML = '<tr><td>Loading...</td></tr>';
    document.getElementById('abtPlateLogs').innerHTML = '<tr><td>Loading...</td></tr>';
    document.getElementById('aboutModal').style.display = 'flex';

    const res = await safeFetch(`/timesheet/api/vehicle-logs?plate=${plate}`, {
        headers: { Authorization: 'Bearer ' + token },
    });
    if (res.success) {
        // 1. Driver Logs
        let dlHtml = '';
        (res.drivers || []).forEach((d) => {
            let badge =
                d.status === 'Running'
                    ? '<span class="status-badge bg-run">RUN</span>'
                    : '<span class="status-badge bg-rel">REL</span>';
            let start = d.work_start_date ? d.work_start_date.split('T')[0] : '-';
            let end = d.work_end_date ? d.work_end_date.split('T')[0] : '-';
            dlHtml += `<tr><td><b>${escapeHTML(d.driver_name)}</b><br><span style="font-size:10px;">${escapeHTML(d.driver_mobile || '')}</span></td><td>${start}</td><td>${end}</td><td>${badge}</td></tr>`;

            if (d.reason && d.reason.trim() !== '') {
                dlHtml += `<tr><td colspan="4" style="padding-top:0; border-top:none; font-size:11px; color:#64748b; font-style:italic;">Reason: ${escapeHTML(d.reason)}</td></tr>`;
            }
        });
        document.getElementById('abtDriverLogs').innerHTML =
            res.drivers && res.drivers.length > 0
                ? dlHtml
                : '<tr><td colspan="4" style="color:#888;">No logs found.</td></tr>';

        // 2. Site Logs
        let slHtml = '';
        (res.sites || []).forEach((s) => {
            let badge =
                s.status === 'Running'
                    ? '<span class="status-badge bg-run">RUN</span>'
                    : s.status === 'Replaced'
                      ? '<span class="status-badge bg-rep">REP</span>'
                      : '<span class="status-badge bg-rel">REL</span>';
            let start = s.work_start_date ? s.work_start_date.split('T')[0] : '-';
            let end = s.work_end_date ? s.work_end_date.split('T')[0] : '-';
            let projTxt = s.project_name
                ? `<br><span style="font-size:10px; color:#2563eb;">Project: ${escapeHTML(s.project_name)}</span>`
                : '';
            slHtml += `<tr><td><b>${escapeHTML(s.site_name)}</b>${projTxt}<br><span style="font-size:10px; color:#000;">Rate: ${escapeHTML(s.rate || '-')}</span></td><td>${start}</td><td>${end}</td><td>${badge}</td></tr>`;

            if (s.reason && s.reason.trim() !== '') {
                slHtml += `<tr><td colspan="4" style="padding-top:0; border-top:none; font-size:11px; color:#64748b; font-style:italic;">Reason: ${escapeHTML(s.reason)}</td></tr>`;
            }
        });
        document.getElementById('abtSiteLogs').innerHTML =
            res.sites && res.sites.length > 0
                ? slHtml
                : '<tr><td colspan="4" style="color:#888;">No logs found.</td></tr>';

        // 3. Rate Variation Logs
        let rlHtml = '';
        (res.rates || []).forEach((r) => {
            let badge =
                r.status === 'Running'
                    ? '<span class="status-badge bg-run">RUN</span>'
                    : '<span class="status-badge bg-rel">REL</span>';
            let start = r.work_start_date ? r.work_start_date.split('T')[0] : '-';
            let end = r.work_end_date ? r.work_end_date.split('T')[0] : '-';
            rlHtml += `<tr><td><b>${escapeHTML(r.site_name || '-')}</b></td><td><b style="color:#10b981;">${escapeHTML(r.rate || '-')}</b></td><td>${start}</td><td>${end}</td><td>${badge}</td></tr>`;
            if (r.reason && r.reason.trim() !== '') {
                rlHtml += `<tr><td colspan="5" style="padding-top:0; border-top:none; font-size:11px; color:#64748b; font-style:italic;">Note: ${escapeHTML(r.reason)}</td></tr>`;
            }
        });
        document.getElementById('abtRateLogs').innerHTML =
            res.rates && res.rates.length > 0
                ? rlHtml
                : '<tr><td colspan="5" style="color:#888;">No rate variation logs.</td></tr>';

        // 4. Owner Logs
        let olHtml = '';
        (res.owners || []).forEach((o) => {
            let badge =
                o.status === 'Running'
                    ? '<span class="status-badge bg-run">RUN</span>'
                    : '<span class="status-badge bg-rel">REL</span>';
            let start = o.work_start_date ? o.work_start_date.split('T')[0] : '-';
            let end = o.work_end_date ? o.work_end_date.split('T')[0] : '-';
            olHtml += `<tr><td><b>${escapeHTML(o.owner_name || '-')}</b><br><span style="font-size:10px;">${escapeHTML(o.owner_mobile || '')}</span></td><td>${escapeHTML(o.vat_no || '-')}</td><td>${escapeHTML(o.company_display_name || '-')}</td><td>${start}</td><td>${end}</td><td>${badge}</td></tr>`;
            if (o.reason && o.reason.trim() !== '') {
                olHtml += `<tr><td colspan="6" style="padding-top:0; border-top:none; font-size:11px; color:#64748b; font-style:italic;">Reason: ${escapeHTML(o.reason)}</td></tr>`;
            }
        });
        document.getElementById('abtOwnerLogs').innerHTML =
            res.owners && res.owners.length > 0
                ? olHtml
                : '<tr><td colspan="6" style="color:#888;">No owner logs found.</td></tr>';

        // 5. Plate Change Logs
        let plHtml = '';
        (res.plateChanges || []).forEach((p) => {
            let cDate = p.change_date ? p.change_date.split('T')[0] : '-';
            plHtml += `<tr>
        <td><b>${escapeHTML(p.old_plate_no)} ➔ ${escapeHTML(p.new_plate_no)}</b></td>
        <td>${cDate}</td>
        <td><span style="font-size:11px; color:#64748b;">${escapeHTML(p.reason || '-')}</span></td>
      </tr>`;
        });
        document.getElementById('abtPlateLogs').innerHTML =
            res.plateChanges && res.plateChanges.length > 0
                ? plHtml
                : '<tr><td colspan="3" style="color:#888;">No plate change logs recorded.</td></tr>';
    }
}

let isRedirectingToLogin = false;
function handleUnauthorizedSession() {
    if (isRedirectingToLogin) return;
    isRedirectingToLogin = true;
    if (window.liveSyncTimer) clearInterval(window.liveSyncTimer);
    localStorage.removeItem('timesheetToken');
    localStorage.removeItem('timesheetUser');
    const currentPage = encodeURIComponent(window.location.pathname.split('/').pop() + window.location.search);
    window.location.replace('index.html?redirect=' + currentPage);
}

let reLoginPromise = null;

function promptInPlaceReLogin() {
    if (reLoginPromise) return reLoginPromise;

    reLoginPromise = new Promise((resolve) => {
        const savedUser = JSON.parse(localStorage.getItem('timesheetUser') || '{}');
        const modalId = 'inlineReLoginOverlay';
        let modal = document.getElementById(modalId);

        if (!modal) {
            modal = document.createElement('div');
            modal.id = modalId;
            modal.style.cssText =
                'position:fixed; inset:0; background:rgba(15,23,42,0.8); z-index:99999; display:flex; justify-content:center; align-items:center; backdrop-filter:blur(4px);';
            modal.innerHTML = `
        <div style="background:#fff; padding:24px; border-radius:10px; width:340px; max-width:90vw; box-shadow:0 10px 25px rgba(0,0,0,0.3); font-family:Inter,sans-serif;">
          <h3 style="margin:0 0 8px 0; color:#0f172a; font-size:17px;">Session Expired</h3>
          <p style="margin:0 0 14px 0; color:#475569; font-size:13px;">Please re-enter your password to continue and save your pending changes without losing data.</p>
          <input type="text" id="reLoginUser" value="${escapeHTML(savedUser.username || '')}" placeholder="Username" style="width:100%; padding:9px 12px; margin-bottom:10px; border:1px solid #cbd5e1; border-radius:6px; box-sizing:border-box;">
          <input type="password" id="reLoginPass" placeholder="Password" style="width:100%; padding:9px 12px; margin-bottom:10px; border:1px solid #cbd5e1; border-radius:6px; box-sizing:border-box;">
          <div id="reLoginErr" style="color:#dc2626; font-size:12px; min-height:16px; margin-bottom:8px;"></div>
          <div style="display:flex; gap:8px; justify-content:flex-end;">
            <button type="button" id="reLoginCancelBtn" style="padding:8px 14px; border:1px solid #cbd5e1; background:#f8fafc; border-radius:6px; cursor:pointer;">Logout</button>
            <button type="button" id="reLoginSubmitBtn" style="padding:8px 16px; border:none; background:#0284c7; color:#fff; font-weight:600; border-radius:6px; cursor:pointer;">Unlock & Save</button>
          </div>
        </div>
      `;
            document.body.appendChild(modal);
        } else {
            modal.style.display = 'flex';
        }

        const passInput = document.getElementById('reLoginPass');
        const errDiv = document.getElementById('reLoginErr');
        passInput.value = '';
        errDiv.innerText = '';
        setTimeout(() => passInput.focus(), 100);

        const doReLogin = async () => {
            const u = document.getElementById('reLoginUser').value.trim();
            const p = passInput.value;
            if (!u || !p) {
                errDiv.innerText = 'Please enter username and password.';
                return;
            }
            errDiv.style.color = '#0284c7';
            errDiv.innerText = 'Verifying...';
            try {
                const res = await fetch('/timesheet/login', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ username: u, password: p }),
                });
                const data = await res.json();
                if (data.success && data.token) {
                    token = data.token;
                    localStorage.setItem('timesheetToken', data.token);
                    localStorage.setItem('timesheetUser', JSON.stringify(data.user));
                    modal.style.display = 'none';
                    reLoginPromise = null;
                    resolve(data.token);
                } else {
                    errDiv.style.color = '#dc2626';
                    errDiv.innerText = data.message || 'Invalid credentials.';
                }
            } catch (e) {
                errDiv.style.color = '#dc2626';
                errDiv.innerText = 'Network error.';
            }
        };

        document.getElementById('reLoginSubmitBtn').onclick = doReLogin;
        passInput.onkeydown = (e) => {
            if (e.key === 'Enter') doReLogin();
        };
        document.getElementById('reLoginCancelBtn').onclick = () => {
            modal.style.display = 'none';
            reLoginPromise = null;
            handleUnauthorizedSession();
            resolve(null);
        };
    });

    return reLoginPromise;
}

async function safeFetch(url, options = {}) {
    try {
        const res = await fetch(url, options);
        if (res.status === 401) {
            // If this was a write/edit action (POST), allow user to re-login in-place so their edit is NOT lost!
            const method = (options.method || 'GET').toUpperCase();
            if (method === 'POST') {
                const newToken = await promptInPlaceReLogin();
                if (newToken) {
                    const retryOptions = {
                        ...options,
                        headers: {
                            ...(options.headers || {}),
                            Authorization: 'Bearer ' + newToken,
                        },
                    };
                    const retryRes = await fetch(url, retryOptions);
                    if (retryRes.ok) return await retryRes.json();
                }
            }
            handleUnauthorizedSession();
            throw new Error('Unauthorized');
        }
        if (res.status === 403) {
            return { success: false, message: 'Permission denied for this action.' };
        }
        if (!res.ok) throw new Error(`HTTP Error: ${res.status}`);
        return await res.json();
    } catch (e) {
        throw new Error(e.message);
    }
}

async function initDB() {
    try {
        document.getElementById('errorBanner').style.display = 'none';
        const colData = await safeFetch('/timesheet/api/db/columns', {
            headers: { Authorization: 'Bearer ' + token },
        });
        if (colData.success) {
            dynamicCols = colData.columns;
            syncColumnOrder();
        }

        const [dataJson, logData] = await Promise.all([
            safeFetch('/timesheet/api/db/data', {
                headers: { Authorization: 'Bearer ' + token },
            }),
            safeFetch('/timesheet/api/all-logs', {
                headers: { Authorization: 'Bearer ' + token },
            }),
        ]);

        if (dataJson.success) {
            let drivers = logData.success ? logData.drivers : [];
            let sites = logData.success ? logData.sites : [];
            let owners = logData.success ? logData.owners || [] : [];
            let rates = logData.success ? logData.rates || [] : [];

            const applyRunningDriversToRow = (row, allDrivers) => {
                const plateKey = (row.plate_no || '').trim().toUpperCase();
                const plateDrivers = allDrivers.filter((d) => (d.plate_no || '').trim().toUpperCase() === plateKey);
                const dLog = plateDrivers[0] || null;
                row.current_driver_status = dLog ? dLog.status : 'N/A';
                row.latest_driver_log_id = dLog ? dLog.id : null;
                row.driver_start_date = dLog && dLog.start_date !== '-' ? dLog.start_date : '';
                row.driver_end_date = dLog && dLog.end_date !== '-' ? dLog.end_date : '';

                const runningDrivers = plateDrivers.filter((d) => d.status === 'Running');
                if (runningDrivers.length > 0) {
                    const names = [];
                    const mobiles = [];
                    const seenNames = new Set();
                    const seenMobiles = new Set();
                    runningDrivers.forEach((d) => {
                        const nameVal = String(d.driver_name || '').trim();
                        if (nameVal && nameVal !== '-' && !seenNames.has(nameVal.toLowerCase())) {
                            seenNames.add(nameVal.toLowerCase());
                            names.push(nameVal);
                        }
                        const mobVal = String(d.driver_mobile || '').trim();
                        if (mobVal && mobVal !== '-' && !seenMobiles.has(mobVal)) {
                            seenMobiles.add(mobVal);
                            mobiles.push(mobVal);
                        }
                    });
                    if (names.length > 0) row.driver_name = names.join(' & ');
                    if (mobiles.length > 0) row.driver_mobile = mobiles.join(' & ');
                }
            };

            tableData = dataJson.data.map((row) => {
                applyRunningDriversToRow(row, drivers);

                let sLog = sites.find((s) => s.plate_no === row.plate_no);
                row.current_site_status = sLog ? sLog.status : 'N/A';
                row.latest_site_log_id = sLog ? sLog.id : null;
                row.site_start_date = sLog && sLog.start_date !== '-' ? sLog.start_date : '';
                row.site_end_date = sLog && sLog.end_date !== '-' ? sLog.end_date : '';

                // 🟢 ലേറ്റസ്റ്റ് സൈറ്റ് ലോഗിലുള്ള ശരിയായ പേരും പ്രൊജക്റ്റ് നെയിമും മെയിൻ ടേബിളിൽ കാണിക്കുക
                if (sLog && sLog.site_name) {
                    row.site_name = sLog.site_name;
                }
                if (sLog && sLog.project_name !== undefined) {
                    row.project_name = sLog.project_name || '';
                }
                if (sLog && sLog.client_name !== undefined) {
                    row.client_name = sLog.client_name || '';
                }
                if (sLog && sLog.payment_gap !== undefined) {
                    row.payment_gap = sLog.payment_gap ?? '';
                }

                // 🟢 ലേറ്റസ്റ്റ് റേറ്റ് കണ്ടെത്തുന്നു: ആദ്യം ആക്ടീവ് Rate Log നോക്കും, ഇല്ലെങ്കിൽ Site Log അല്ലെങ്കിൽ Master
                let curSiteName = sLog && sLog.site_name ? sLog.site_name.trim().toUpperCase() : '';
                let rLog = rates.find((r) => {
                    let pMatch = (r.plate_no || '').trim().toUpperCase() === (row.plate_no || '').trim().toUpperCase();
                    let sMatch =
                        !r.site_name || r.site_name.trim() === '' || r.site_name.trim().toUpperCase() === curSiteName;
                    return pMatch && sMatch && r.status === 'Running';
                });
                if (!rLog) {
                    rLog = rates.find(
                        (r) =>
                            (r.plate_no || '').trim().toUpperCase() === (row.plate_no || '').trim().toUpperCase() &&
                            r.status === 'Running',
                    );
                }

                function formatCleanRate(val) {
                    if (val === null || val === undefined || val === '' || val === 'null') return '';
                    let num = parseFloat(val);
                    if (isNaN(num)) return val;
                    return num % 1 !== 0 ? num.toFixed(2) : num.toString();
                }

                if (rLog && rLog.rate) {
                    row.site_rate = formatCleanRate(rLog.rate);
                } else {
                    row.site_rate = formatCleanRate(sLog && sLog.rate ? sLog.rate : row.rate || '');
                }
                row.site_old_veh = sLog && sLog.old_vehicle_no ? sLog.old_vehicle_no : '';
                row.site_new_veh = sLog && sLog.new_vehicle_no ? sLog.new_vehicle_no : '';
                row.field_co = sLog && sLog.field_co ? sLog.field_co : row.field_co || '';
                row.site_co = sLog && sLog.site_co ? sLog.site_co : row.site_co || '';

                // 🟢 Active Owner Log Mapping
                let oLog = owners.find((o) => o.plate_no === row.plate_no && o.status === 'Running');
                if (oLog) {
                    row.owner_name = oLog.owner_name || row.owner_name || '';
                    row.owner_mobile = oLog.owner_mobile || row.owner_mobile || '';
                    row.vat = oLog.vat || row.vat || 'No';
                    row.vat_no = oLog.vat_no !== undefined ? oLog.vat_no || '' : row.vat_no || '';
                    row.ledger_folio =
                        oLog.ledger_folio !== undefined && oLog.ledger_folio !== null
                            ? oLog.ledger_folio
                            : row.ledger_folio || '';
                    row.company_display_name_ =
                        oLog.company_display_name !== undefined
                            ? oLog.company_display_name || ''
                            : row.company_display_name_ || '';
                    row.company_display_name = row.company_display_name_;
                    row.company_arabic_name =
                        oLog.company_arabic_name !== undefined
                            ? oLog.company_arabic_name || ''
                            : row.company_arabic_name || '';
                }

                return row;
            });

            tableData.sort((a, b) => {
                let siteA = (a.site_name || '').toUpperCase();
                let siteB = (b.site_name || '').toUpperCase();
                if (siteA < siteB) return -1;
                if (siteA > siteB) return 1;
                let plateA = (a.plate_no || '').toUpperCase();
                let plateB = (b.plate_no || '').toUpperCase();
                if (plateA < plateB) return -1;
                if (plateA > plateB) return 1;
                return 0;
            });
            renderTable();
            updateGlobalDatalists();
        }
    } catch (err) {
        document.getElementById('errorBanner').style.display = 'block';
        document.getElementById('errorBanner').innerText =
            'Notice: Database sync failed (' + (err.message || 'Network Error') + '). Please refresh.';
        const dbBody = document.getElementById('dbBody');
        if (dbBody) {
            dbBody.innerHTML = `<tr><td colspan="30" style="padding: 20px; text-align: center; color: #ef4444;">Failed to load database. <a href="javascript:location.reload()" style="color:#2563eb; text-decoration:underline;">Click to Retry</a></td></tr>`;
        }
    }
}

function updateGlobalDatalists() {
    const uniqueSites = [...new Set(tableData.map((r) => r.site_name).filter(Boolean))].sort();
    const uniqueProjects = [...new Set(tableData.map((r) => r.project_name).filter(Boolean))].sort();
    const uniqueFieldCos = [...new Set(tableData.map((r) => r.field_co).filter(Boolean))].sort();
    const uniqueSiteCos = [...new Set(tableData.map((r) => r.site_co).filter(Boolean))].sort();
    const uniqueVehicleTypes = [...new Set(tableData.map((r) => r.vehicle_type).filter(Boolean))].sort();
    const uniqueClients = [...new Set(tableData.map((r) => r.client_name).filter(Boolean))].sort();
    const uniqueOwners = [...new Set(tableData.map((r) => (r.owner_name || '').trim()).filter(Boolean))].sort();

    let datalistContainer = document.getElementById('globalDatalists');
    if (!datalistContainer) {
        datalistContainer = document.createElement('div');
        datalistContainer.id = 'globalDatalists';
        document.body.appendChild(datalistContainer);
    }

    datalistContainer.innerHTML = `
    <datalist id="globalSiteNameList">${uniqueSites.map((v) => `<option value="${escapeHTML(v)}">`).join('')}</datalist>
    <datalist id="globalProjectNameList">${uniqueProjects.map((v) => `<option value="${escapeHTML(v)}">`).join('')}</datalist>
    <datalist id="globalFieldCoList">${uniqueFieldCos.map((v) => `<option value="${escapeHTML(v)}">`).join('')}</datalist>
    <datalist id="globalSiteCoList">${uniqueSiteCos.map((v) => `<option value="${escapeHTML(v)}">`).join('')}</datalist>
    <datalist id="globalClientNameList">${uniqueClients.map((v) => `<option value="${escapeHTML(v)}">`).join('')}</datalist>
    <datalist id="globalVehicleTypeList">${uniqueVehicleTypes.map((v) => `<option value="${escapeHTML(v)}">`).join('')}</datalist>
    <datalist id="globalOwnerNameList">${uniqueOwners.map((v) => `<option value="${escapeHTML(v)}">`).join('')}</datalist>
    <datalist id="olMatchedMobList"></datalist>
    <datalist id="olMatchedVatNoList"></datalist>
    <datalist id="olMatchedCompanyList"></datalist>
    <datalist id="olMatchedArabicList"></datalist>
    <datalist id="olMatchedLfList"></datalist>
  `;
}

function prioritizeProjectSuggestions(siteName) {
    const dl = document.getElementById('globalProjectNameList');
    if (!dl) return;

    const targetSite = String(siteName || '').trim().toLowerCase();
    const allProjects = [...new Set(tableData.map((r) => String(r.project_name || '').trim()).filter(Boolean))].sort();

    if (!targetSite) {
        dl.innerHTML = allProjects.map((v) => `<option value="${escapeHTML(v)}">`).join('');
        return;
    }

    const matchedProjects = [
        ...new Set(
            tableData
                .filter((r) => String(r.site_name || '').trim().toLowerCase() === targetSite)
                .map((r) => String(r.project_name || '').trim())
                .filter(Boolean),
        ),
    ].sort();

    const matchedSet = new Set(matchedProjects.map((p) => p.toLowerCase()));
    const otherProjects = allProjects.filter((p) => !matchedSet.has(p.toLowerCase()));
    const ordered = [...matchedProjects, ...otherProjects];

    dl.innerHTML = ordered.map((v) => `<option value="${escapeHTML(v)}">`).join('');
}

async function fastUpdateLog(plate_no, type, field, value, logId) {
    if (!logId) {
        customAlert('Warning', 'No active log found to update! Please open the log (📝) and create one first.');
        initDB();
        return;
    }
    showStatus('Updating...', 'saving');
    try {
        const res = await safeFetch('/timesheet/api/fast-update-log', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: 'Bearer ' + token,
            },
            body: JSON.stringify({ type, id: logId, plate_no, field, value }),
        });
        if (res.success) {
            showStatus('✓ Saved', 'saved');
            initDB();
        } else {
            customAlert('Error', res.message);
            showStatus('Error', 'error');
        }
    } catch (e) {
        customAlert('Error', 'Network failed');
        showStatus('Error', 'error');
    }
}

function renderTable() {
    const thead = document.getElementById('dbHead');
    const tbody = document.getElementById('dbBody');
    const colgroup = document.getElementById('dbColGroup');
    let colgroupHtml = `<col style="width: 50px;">`;
    let headHtml = `<tr><th><div class="col-header" style="justify-content:center; padding-right:10px;"><span>SL</span></div></th>`;

    const addCol = (colId, label, colorStyle = '') => {
        if (hiddenColumns.includes(colId)) return;
        let w = localStorage.getItem(`dbWidth_${colId}`) || '140px';
        colgroupHtml += `<col style="width: ${w};">`;
        let filterIcon = activeFilters[colId] ? " <span style='color:#ffc107; font-size:14px;'>⚡</span>" : '';
        headHtml += `<th data-col="${colId}" oncontextmenu="openHeaderMenu(event, '${colId}')"><div class="col-header" style="${colorStyle}"><span>${label}${filterIcon}</span></div><div class="resizer"></div></th>`;
    };

    customColOrder.forEach((colId) => {
        if (colId === 'vehicle_type') addCol(colId, 'VEHICLE TYPE');
        else if (colId === 'site_rate') addCol(colId, 'RATE', 'justify-content:center; color:#ffffff;');
        else if (colId === 'plate_no') addCol(colId, 'PLATE NO (Key)');
        else if (colId === 'site_start_date') addCol(colId, 'SITE START', 'justify-content:center; color:#ffffff;');
        else if (colId === 'site_name') addCol(colId, 'SITE NAME');
        else if (colId === 'site_end_date') addCol(colId, 'SITE END', 'justify-content:center; color:#ffffff;');
        else if (colId === 'site_old_veh') addCol(colId, 'OLD', 'justify-content:center; color:#f59e0b;');
        else if (colId === 'site_new_veh') addCol(colId, 'NEW', 'justify-content:center; color:#3b82f6;');
        else if (colId === 'driver_name') addCol(colId, 'DRIVER NAME');
        else if (colId === 'driver_end_date') addCol(colId, 'LAST DAY', 'justify-content:center; color:#ffffff;');
        else if (colId === 'vat') addCol(colId, 'VAT', 'justify-content:center; color:#ffffff;');
        else if (colId === 'field_co') addCol(colId, 'FIELD CO', 'justify-content:center; color:#c4b5fd;');
        else if (colId === 'site_co') addCol(colId, 'SITE CO', 'justify-content:center; color:#c4b5fd;');
        else if (colId === 'owner_name') addCol(colId, 'OWNER NAME');
        else addCol(colId, colId.replace(/_/g, ' ').toUpperCase());
    });
    headHtml += `</tr>`;
    colgroup.innerHTML = colgroupHtml;
    thead.innerHTML = headHtml;
    tbody.innerHTML = '';
    if (tableData.length === 0) {
        tbody.innerHTML = '<tr><td colspan="30" style="padding: 20px; text-align:center;">No vehicles found.</td></tr>';
        return;
    }

    tableData.forEach((row, index) => {
        let tr = document.createElement('tr');
        let rowHtml = `<td><div style="text-align:center; font-weight:bold; color:#64748b;">${index + 1}</div></td>`;
        const vDStyle =
            'border:none; padding:4px 8px; font-family:Inter; font-size:12px; width:100%; text-align:center; box-sizing:border-box; background:transparent; color: var(--text-main); cursor:pointer;';
        const vTStyle =
            'border:none; padding:5px 10px; font-family:Inter; font-size:13px; width:100%; text-align:center; box-sizing:border-box; background:transparent; color: var(--text-main);';

        const addCell = (colId, htmlContent) => {
            if (hiddenColumns.includes(colId)) return;
            rowHtml += `<td>${htmlContent}</td>`;
        };

        customColOrder.forEach((colId) => {
            if (colId === 'vehicle_type') {
                addCell(
                    colId,
                    `<input type="text" style="${vTStyle}" data-plate="${row.plate_no}" data-col="vehicle_type" value="${escapeHTML(row.vehicle_type)}" onblur="updateCell(this)">`,
                );
            } else if (colId === 'site_rate') {
                addCell(
                    colId,
                    `<input type="number" step="0.01" style="${vTStyle} font-weight:bold;" value="${row.site_rate === 'null' || !row.site_rate ? '' : escapeHTML(row.site_rate)}" onchange="fastUpdateLog('${row.plate_no}', 'site', 'rate', this.value, ${row.latest_site_log_id})">`,
                );
            } else if (colId === 'plate_no') {
                addCell(
                    colId,
                    `<input type="text" class="primary-col" style="${vTStyle}" value="${escapeHTML(row.plate_no)}" oncontextmenu="openRowMenu(event, '${row.plate_no}')" readonly>`,
                );
            } else if (colId === 'site_start_date') {
                let sStartType = row.site_start_date ? 'date' : 'text';
                addCell(
                    colId,
                    `<input type="${sStartType}" style="${vDStyle}" value="${escapeHTML(row.site_start_date)}" onfocus="this.type='date'" onblur="if(!this.value) this.type='text'" onchange="fastUpdateLog('${row.plate_no}', 'site', 'start', this.value, ${row.latest_site_log_id})">`,
                );
            } else if (colId === 'site_name') {
                addCell(
                    colId,
                    `<div class="cell-log-wrapper"><input type="text" value="${escapeHTML(row.site_name)}" readonly><button type="button" class="cell-log-btn" onclick="openSiteLog(event, '${row.plate_no}')" title="Site Log" style="border:none; outline:none; background:transparent;">&#x1F4DD;</button></div>`,
                );
            } else if (colId === 'site_end_date') {
                if (!row.site_end_date || row.site_end_date === '') {
                    addCell(
                        colId,
                        `<div style="text-align:center; width:100%; padding-top:4px;"><span class="inline-badge" onclick="this.parentElement.innerHTML='<input type=\\'date\\' style=\\'${vDStyle}\\' onblur=\\'fastUpdateLog(&quot;${row.plate_no}&quot;, &quot;site&quot;, &quot;end&quot;, this.value, ${row.latest_site_log_id})\\'>';">RUNNING</span></div>`,
                    );
                } else {
                    let badgeClass = row.current_site_status === 'Replaced' ? 'bg-rep' : '';
                    addCell(
                        colId,
                        `<div class="date-with-tooltip"><input type="date" style="${vDStyle}" value="${escapeHTML(row.site_end_date)}" onchange="fastUpdateLog('${row.plate_no}', 'site', 'end', this.value, ${row.latest_site_log_id})"><span class="tooltip-text ${badgeClass}">${escapeHTML(row.current_site_status).toUpperCase()}</span></div>`,
                    );
                }
            } else if (colId === 'driver_name') {
                addCell(
                    colId,
                    `<div class="cell-log-wrapper"><input type="text" value="${escapeHTML(row.driver_name)}" readonly><button type="button" class="cell-log-btn" onclick="openDriverLog(event, '${row.plate_no}')" title="Driver Log" style="border:none; outline:none; background:transparent;">&#x1F4DD;</button></div>`,
                );
            } else if (colId === 'driver_end_date') {
                if (!row.driver_end_date || row.driver_end_date === '') {
                    addCell(
                        colId,
                        `<div style="text-align:center; width:100%; padding-top:4px;"><span class="inline-badge" onclick="this.parentElement.innerHTML='<input type=\\'date\\' style=\\'${vDStyle}\\' onblur=\\'fastUpdateLog(&quot;${row.plate_no}&quot;, &quot;driver&quot;, &quot;end&quot;, this.value, ${row.latest_driver_log_id})\\'>';">RUNNING</span></div>`,
                    );
                } else {
                    addCell(
                        colId,
                        `<div class="date-with-tooltip"><input type="date" style="${vDStyle}" value="${escapeHTML(row.driver_end_date)}" onchange="fastUpdateLog('${row.plate_no}', 'driver', 'end', this.value, ${row.latest_driver_log_id})"><span class="tooltip-text">${escapeHTML(row.current_driver_status).toUpperCase()}</span></div>`,
                    );
                }
            } else if (colId === 'owner_name') {
                addCell(
                    colId,
                    `<div class="cell-log-wrapper"><input type="text" value="${escapeHTML(row.owner_name || '')}" readonly><button type="button" class="cell-log-btn" onclick="openOwnerLog(event, '${row.plate_no}')" title="Owner Log" style="border:none; outline:none; background:transparent;">&#x1F4DD;</button></div>`,
                );
            } else if (colId === 'site_old_veh') {
                addCell(
                    colId,
                    `<input type="text" style="${vTStyle} text-transform:uppercase;" value="${row.site_old_veh === 'null' || !row.site_old_veh ? '' : escapeHTML(row.site_old_veh)}" onchange="fastUpdateLog('${row.plate_no}', 'site', 'old_veh', this.value, ${row.latest_site_log_id})">`,
                );
            } else if (colId === 'site_new_veh') {
                addCell(
                    colId,
                    `<input type="text" style="${vTStyle} text-transform:uppercase;" value="${row.site_new_veh === 'null' || !row.site_new_veh ? '' : escapeHTML(row.site_new_veh)}" onchange="fastUpdateLog('${row.plate_no}', 'site', 'new_veh', this.value, ${row.latest_site_log_id})">`,
                );
            } else if (colId === 'field_co') {
                addCell(
                    colId,
                    `<input type="text" style="${vTStyle} text-transform:capitalize;" value="${row.field_co === 'null' || !row.field_co ? '' : escapeHTML(row.field_co)}" onchange="fastUpdateLog('${row.plate_no}', 'site', 'field_co', toTitleCase(this.value), ${row.latest_site_log_id})">`,
                );
            } else if (colId === 'site_co') {
                addCell(
                    colId,
                    `<input type="text" style="${vTStyle} text-transform:capitalize;" value="${row.site_co === 'null' || !row.site_co ? '' : escapeHTML(row.site_co)}" onchange="fastUpdateLog('${row.plate_no}', 'site', 'site_co', toTitleCase(this.value), ${row.latest_site_log_id})">`,
                );
            } else if (colId === 'payment_gap') {
                let rawGap = row.payment_gap;
                let cleanGap =
                    rawGap !== null && rawGap !== undefined && rawGap !== '' && rawGap !== 'null'
                        ? String(rawGap).replace(/[^0-9]/g, '')
                        : '';
                let displayGap = cleanGap !== '' ? `${cleanGap} Days` : '';
                addCell(
                    colId,
                    `<input type="text" style="${vTStyle} font-weight:600; color:#0f766e;" data-plate="${row.plate_no}" data-col="payment_gap" value="${escapeHTML(displayGap)}" placeholder=" " onfocus="this.value=this.value.replace(/\\s*Days$/i,'').trim();" onblur="let num=this.value.replace(/[^0-9]/g,''); this.value=num; updateCell(this).then(()=>{ this.value=num!=='' ? num + ' Days' : ''; });">`,
                );
            } else if (colId === 'vat') {
                let isVatYes =
                    String(row.vat || '')
                        .trim()
                        .toLowerCase() === 'yes' ||
                    String(row.vat || '')
                        .trim()
                        .toLowerCase() === 'true' ||
                    String(row.vat || '').trim() === '15';
                addCell(
                    colId,
                    `<select data-plate="${row.plate_no}" data-col="vat" onchange="updateCell(this); toggleVatRowReadonly(this);" style="${vTStyle} cursor:pointer; color:#0d6efd; font-weight:bold;"><option value="No" ${!isVatYes ? 'selected' : ''}>No</option><option value="Yes" ${isVatYes ? 'selected' : ''}>Yes</option></select>`,
                );
            } else if (
                ['vat_no', 'company_display_name', 'company_display_name_', 'company_arabic_name'].includes(
                    colId.toLowerCase(),
                )
            ) {
                let isVatYes =
                    String(row.vat || '')
                        .trim()
                        .toLowerCase() === 'yes' ||
                    String(row.vat || '')
                        .trim()
                        .toLowerCase() === 'true' ||
                    String(row.vat || '').trim() === '15';
                let val = escapeHTML(row[colId] || '');
                let roClass = isVatYes ? '' : 'vat-locked-cell';
                let roAttr = isVatYes ? '' : 'readonly tabindex="-1"';
                let rtlAttr = colId.toLowerCase() === 'company_arabic_name' ? 'dir="rtl"' : '';
                addCell(
                    colId,
                    `<input type="text" class="${roClass}" ${rtlAttr} style="${vTStyle}" data-plate="${row.plate_no}" data-col="${colId}" value="${val}" ${roAttr} onblur="updateCell(this)">`,
                );
            } else {
                let val = escapeHTML(row[colId] || '');
                if (colId.toLowerCase().includes('invoice_info') || colId.toLowerCase() === 'invoice info')
                    addCell(
                        colId,
                        `<textarea data-plate="${row.plate_no}" data-col="${colId}" onblur="updateCell(this)" placeholder="...">${val}</textarea>`,
                    );
                else
                    addCell(
                        colId,
                        `<input type="text" style="${vTStyle}" data-plate="${row.plate_no}" data-col="${colId}" value="${val}" onblur="updateCell(this)">`,
                    );
            }
        });
        tr.innerHTML = rowHtml;
        tbody.appendChild(tr);
    });
    initColumnResizer();
    applyGridFilters();
}

function initColumnResizer() {
    const cols = document.querySelectorAll('th');
    const colGroup = document.getElementById('dbColGroup').querySelectorAll('col');
    cols.forEach((th, index) => {
        const resizer = th.querySelector('.resizer');
        if (!resizer) return;
        let x = 0;
        let w = 0;
        const mouseDownHandler = function (e) {
            x = e.clientX;
            w = parseInt(window.getComputedStyle(colGroup[index]).width, 10);
            document.addEventListener('mousemove', mouseMoveHandler);
            document.addEventListener('mouseup', mouseUpHandler);
            resizer.classList.add('resizing');
        };
        const mouseMoveHandler = function (e) {
            let dx = e.clientX - x;
            let newWidth = Math.max(50, Math.min(500, w + dx));
            colGroup[index].style.width = `${newWidth}px`;
        };
        const mouseUpHandler = function () {
            resizer.classList.remove('resizing');
            document.removeEventListener('mousemove', mouseMoveHandler);
            document.removeEventListener('mouseup', mouseUpHandler);
            let colName = th.getAttribute('data-col');
            if (colName) localStorage.setItem(`dbWidth_${colName}`, colGroup[index].style.width);
        };
        resizer.addEventListener('mousedown', mouseDownHandler);
    });
}

let toastTimer = null;
function showStatus(msg, type) {
    // 1. Update top bar indicator
    const s = document.getElementById('saveStatus');
    if (s) {
        s.innerText = msg;
        s.className = `save-indicator status-${type}`;
        if (type === 'saved' || type === 'error') {
            setTimeout(() => {
                s.className = 'save-indicator';
            }, 3000);
        }
    }

    // 2. Trigger Bottom-Right Floating Toast
    const t = document.getElementById('toast');
    if (t) {
        if (toastTimer) clearTimeout(toastTimer);

        t.innerText = msg;
        let toastTypeClass = type === 'saved' ? 'toast-success' : type === 'error' ? 'toast-error' : 'toast-saving';
        t.className = `bottom-toast show ${toastTypeClass}`;

        toastTimer = setTimeout(() => {
            t.className = 'bottom-toast';
        }, 3000);
    }
}

async function updateCell(inputEl) {
    const plate = inputEl.getAttribute('data-plate');
    const col = inputEl.getAttribute('data-col');
    const val = inputEl.value;

    const existingRow = tableData.find((x) => x.plate_no === plate);
    if (existingRow) {
        const rawOld = existingRow[col];
        const normOld =
            rawOld === null || rawOld === undefined || rawOld === 'null' ? '' : String(rawOld).trim();
        const normNew = val === null || val === undefined ? '' : String(val).trim();
        if (normOld === normNew) {
            return;
        }
    }

    showStatus('Saving...', 'saving');
    try {
        const data = await safeFetch('/timesheet/api/db/update-cell', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: 'Bearer ' + token,
            },
            body: JSON.stringify({ plate_no: plate, col_name: col, value: val }),
        });
        if (data.success) {
            let r = tableData.find((x) => x.plate_no === plate);
            if (r) {
                r[col] = val;
                if (col === 'company_display_name_') r.company_display_name = val;
                if (col === 'company_display_name') r.company_display_name_ = val;
            }
            showStatus('✓ Saved', 'saved');
        } else {
            showStatus(data.message || 'Error', 'error');
        }
    } catch (e) {
        showStatus('Error', 'error');
    }
}

function toggleVatRowReadonly(selectEl) {
    const tr = selectEl.closest('tr');
    if (!tr) return;
    const isVatYes = String(selectEl.value || '').trim().toLowerCase() === 'yes';
    const targetInputs = tr.querySelectorAll(
        'input[data-col="vat_no"], input[data-col="company_display_name"], input[data-col="company_display_name_"], input[data-col="company_arabic_name"]',
    );
    targetInputs.forEach((inp) => {
        if (isVatYes) {
            inp.removeAttribute('readonly');
            inp.removeAttribute('tabindex');
            inp.classList.remove('vat-locked-cell');
        } else {
            inp.setAttribute('readonly', 'readonly');
            inp.setAttribute('tabindex', '-1');
            inp.classList.add('vat-locked-cell');
        }
    });
}

function deleteRow(plate) {
    customConfirm(`⚠️ WARNING: Permanently delete vehicle ${plate} ?`).then(async (sure) => {
        if (!sure) return;
        const data = await safeFetch('/timesheet/api/db/delete-row', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: 'Bearer ' + token,
            },
            body: JSON.stringify({ plate_no: plate }),
        });
        if (data.success) initDB();
    });
}
function manageColumn(colName) {
    customConfirm(
        `Do you want to permanently DELETE column "${colName.toUpperCase()}"? This action cannot be undone.`,
    ).then(async (res) => {
        if (res) {
            const data = await safeFetch('/timesheet/api/db/delete-column', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: 'Bearer ' + token,
                },
                body: JSON.stringify({ col_name: colName }),
            });
            if (data.success) {
                dynamicCols = dynamicCols.filter((c) => c !== colName);
                localStorage.setItem('dbColumnOrder', JSON.stringify(dynamicCols));
                initDB();
            }
        }
    });
}

function toggleNewVehicleVatFields(vatVal) {
    const isYes = vatVal === 'Yes';
    const vatNoEl = document.getElementById('group_vat_no');

    if (vatNoEl) vatNoEl.style.display = isYes ? 'block' : 'none';
}

function autoFillNewVehicleSite(siteVal) {
    const target = (siteVal || '').trim().toLowerCase();
    if (!target) return;

    const matches = tableData.filter((r) => (r.site_name || '').trim().toLowerCase() === target);
    if (matches.length === 0) return;

    const runningMatches = matches.filter(
        (r) =>
            String(r.status || '')
                .trim()
                .toLowerCase() === 'running',
    );
    const pool = runningMatches.length > 0 ? runningMatches : matches;

    let foundProject = '';
    for (let i = pool.length - 1; i >= 0; i--) {
        const pVal = pool[i].project_name;
        if (pVal !== undefined && pVal !== null && String(pVal).trim() !== '') {
            foundProject = String(pVal).trim();
            break;
        }
    }
    if (!foundProject && runningMatches.length > 0) {
        for (let i = matches.length - 1; i >= 0; i--) {
            const pVal = matches[i].project_name;
            if (pVal !== undefined && pVal !== null && String(pVal).trim() !== '') {
                foundProject = String(pVal).trim();
                break;
            }
        }
    }

    const projectEl = document.getElementById('new_project_name');
    if (projectEl) {
        projectEl.value = foundProject;
    }
}

function autoFillNewVehicleOwner(ownerVal) {
    const target = (ownerVal || '').trim().toLowerCase();
    if (!target) return;

    const matches = tableData.filter((r) => (r.owner_name || '').trim().toLowerCase() === target);
    if (matches.length === 0) return;

    const runningMatches = matches.filter(
        (r) =>
            String(r.status || '')
                .trim()
                .toLowerCase() === 'running',
    );
    const bestMatch =
        runningMatches.length > 0 ? runningMatches[runningMatches.length - 1] : matches[matches.length - 1];

    const pickField = (getter) => {
        const val = getter(bestMatch);
        if (val !== undefined && val !== null && String(val).trim() !== '') {
            return String(val).trim();
        }
        const pool = runningMatches.length > 0 ? runningMatches : matches;
        for (let i = pool.length - 1; i >= 0; i--) {
            const alt = getter(pool[i]);
            if (alt !== undefined && alt !== null && String(alt).trim() !== '') {
                return String(alt).trim();
            }
        }
        return '';
    };

    const mobileEl = document.getElementById('new_owner_mobile');
    if (mobileEl) {
        mobileEl.value = pickField((r) => r.owner_mobile);
    }

    const ledgerEl = document.getElementById('new_ledger_folio');
    if (ledgerEl) {
        ledgerEl.value = pickField((r) => r.ledger_folio);
    }

    const isVatYes =
        String(bestMatch.vat || '')
            .trim()
            .toLowerCase() === 'yes';
    const vatVal = isVatYes ? 'Yes' : 'No';

    const vatEl = document.getElementById('new_vat');
    if (vatEl) {
        vatEl.value = vatVal;
    }
    toggleNewVehicleVatFields(vatVal);

    const vatNoEl = document.getElementById('new_vat_no');
    if (vatNoEl) {
        vatNoEl.value = isVatYes ? pickField((r) => r.vat_no) : '';
    }

    const compEl = document.getElementById('new_company_display_name');
    if (compEl) {
        compEl.value = pickField((r) => r.company_display_name || r.company_display_name_);
    }

    const compArabicEl = document.getElementById('new_company_arabic_name');
    if (compArabicEl) {
        compArabicEl.value = pickField((r) => r.company_arabic_name);
    }
}

function openAddVehicleModal() {
    const form = document.getElementById('addVehicleForm');
    form.style.display = 'grid';
    form.style.gridTemplateColumns = 'repeat(3, 1fr)';
    form.style.gap = '15px';
    form.style.width = '100%';

    const uniqueSites = [...new Set(tableData.map((r) => r.site_name).filter(Boolean))].sort();
    const uniqueFieldCos = [...new Set(tableData.map((r) => r.field_co).filter(Boolean))].sort();
    const uniqueSiteCos = [...new Set(tableData.map((r) => r.site_co).filter(Boolean))].sort();
    const uniqueVehicleTypes = [...new Set(tableData.map((r) => r.vehicle_type).filter(Boolean))].sort();
    const uniqueOwnerNames = [...new Set(tableData.map((r) => r.owner_name).filter(Boolean))].sort();
    const uniqueProjects = [...new Set(tableData.map((r) => r.project_name).filter(Boolean))].sort();

    const wrkOrderCol =
        dynamicCols.find((c) => c.toLowerCase() === 'wrk_order_no' || c.toLowerCase() === 'work_order_no') ||
        'wrk_order_no';
    const invoiceCol =
        dynamicCols.find((c) => c.toLowerCase().includes('invoice_info') || c.toLowerCase() === 'invoice info') ||
        'invoice_info';

    let html = `
    <datalist id="siteNameList">${uniqueSites.map((v) => `<option value="${escapeHTML(v)}">`).join('')}</datalist>
    <datalist id="fieldCoList">${uniqueFieldCos.map((v) => `<option value="${escapeHTML(v)}">`).join('')}</datalist>
    <datalist id="siteCoList">${uniqueSiteCos.map((v) => `<option value="${escapeHTML(v)}">`).join('')}</datalist>
    <datalist id="vehicleTypeList">${uniqueVehicleTypes.map((v) => `<option value="${escapeHTML(v)}">`).join('')}</datalist>
    <datalist id="ownerNameList">${uniqueOwnerNames.map((v) => `<option value="${escapeHTML(v)}">`).join('')}</datalist>
    <datalist id="projectNameList">${uniqueProjects.map((v) => `<option value="${escapeHTML(v)}">`).join('')}</datalist>
    
    <div class="form-group">
        <label style="color:#0f2027;">Plate No (Required)</label>
        <input type="text" id="new_plate_no" class="modal-input uppercase-input" style="border-color: #0d6efd; font-weight:bold; margin-bottom:0;">
    </div>
  `;

    let hasDriver = dynamicCols.includes('driver_name');
    let hasSite = dynamicCols.includes('site_name');

    if (hasSite) {
        html += `
      <div style="border: 1px dashed #cbd5e1; padding: 12px; border-radius: 6px; grid-column: 1 / -1; display: grid; grid-template-columns: repeat(4, 1fr); gap: 15px; background: #f8fafc;">
        <div class="form-group"><label style="color:#000000;">Site Name</label><input type="text" id="new_site_name" list="siteNameList" oninput="autoFillNewVehicleSite(this.value)" onchange="autoFillNewVehicleSite(this.value)" class="modal-input" style="margin-bottom:0;"></div>
        <div class="form-group"><label style="color:#000000;">Rate</label><input type="number" step="0.01" id="new_site_rate" class="modal-input" style="margin-bottom:0;"></div>
        <div class="form-group"><label style="color:#000000;">Site Start Date</label><input type="date" id="new_site_start" class="modal-input" style="margin-bottom:0;"></div>
        <div class="form-group"><label style="color:#f59e0b;">Old Vehicle No</label><input type="text" id="new_old_vehicle_no" class="modal-input uppercase-input" placeholder="e.g. 1234 ABC" style="margin-bottom:0;"></div>
      </div>
    `;
    }

    if (hasDriver) {
        html += `
      <div style="border: 1px dashed #cbd5e1; padding: 12px; border-radius: 6px; grid-column: 1 / -1; display: grid; grid-template-columns: repeat(3, 1fr); gap: 15px; background: #f8fafc;">
        <div class="form-group"><label style="color:#2563eb;">Driver Name</label><input type="text" id="new_driver_name" class="modal-input" style="margin-bottom:0;"></div>
        <div class="form-group"><label style="color:#2563eb;">Driver Mobile</label><input type="text" id="new_driver_mobile" class="modal-input" style="margin-bottom:0;"></div>
        <div class="form-group"><label style="color:#2563eb;">Driver Start Date</label><input type="date" id="new_driver_start" class="modal-input" style="margin-bottom:0;"></div>
      </div>
    `;
    }

    // Row: Owner Details & Vehicle Type
    html += `
    <div class="form-group"><label>Owner Name</label><input type="text" id="new_owner_name" list="ownerNameList" oninput="autoFillNewVehicleOwner(this.value)" onchange="autoFillNewVehicleOwner(this.value)" class="modal-input" style="margin-bottom:0;"></div>
    <div class="form-group"><label>Owner Mobile</label><input type="text" id="new_owner_mobile" class="modal-input" style="margin-bottom:0;"></div>
    <div class="form-group"><label>Vehicle Type</label><input type="text" id="new_vehicle_type" list="vehicleTypeList" class="modal-input" style="margin-bottom:0;"></div>
  `;

    // Row: Asset Code | Wrk Order No | Ledger Folio (Eppozhum visible aayirikkum - VAT / Non-VAT)
    html += `
    <div class="form-group"><label>Asset Code</label><input type="text" id="new_asset_code" class="modal-input" style="margin-bottom:0;"></div>
    <div class="form-group"><label>Wrk Order No</label><input type="text" id="new_${wrkOrderCol}" class="modal-input" style="margin-bottom:0;"></div>
    <div class="form-group"><label style="color:#0284c7;">Ledger Folio</label><input type="text" id="new_ledger_folio" class="modal-input uppercase-input" placeholder="e.g. L01" style="margin-bottom:0;"></div>
  `;

    // Row: Auto-Wrapping VAT & Coordinators (No Duplicates)
    html += `
    <div class="form-group">
      <label>VAT (Yes/No)</label>
      <select id="new_vat" class="modal-input" onchange="toggleNewVehicleVatFields(this.value)" style="font-weight:bold; color:#0d6efd; cursor:pointer; margin-bottom:0;">
        <option value="No" selected>No</option>
        <option value="Yes">Yes</option>
      </select>
    </div>

    <div class="form-group" id="group_vat_no" style="display: none;">
      <label style="color:#0284c7;">VAT NO <span style="color:#ef4444;">*</span></label>
      <input type="text" id="new_vat_no" class="modal-input" placeholder="Enter VAT Number" style="margin-bottom:0;">
    </div>

    <div class="form-group" id="group_comp_name">
      <label style="color:#0284c7;">Company English Name</label>
      <input type="text" id="new_company_display_name" class="modal-input" placeholder="Company English Name" style="margin-bottom:0;">
    </div>

    <div class="form-group" id="group_comp_arabic">
      <label style="color:#0284c7;">Company Arabic Name</label>
      <input type="text" id="new_company_arabic_name" class="modal-input" placeholder="Company Arabic Name" style="margin-bottom:0;">
    </div>

    <div class="form-group" id="group_field_co">
      <label style="color:#8b5cf6;">Field CO</label>
      <input type="text" id="new_field_co" list="fieldCoList" class="modal-input titlecase-input" style="margin-bottom:0;">
    </div>

    <div class="form-group" id="group_site_co">
      <label style="color:#8b5cf6;">Site CO</label>
      <input type="text" id="new_site_co" list="siteCoList" class="modal-input titlecase-input" style="margin-bottom:0;">
    </div>

    <div class="form-group" id="group_project_name">
      <label>Project Name</label>
      <input type="text" id="new_project_name" list="projectNameList" class="modal-input" style="margin-bottom:0;">
    </div>
  `;

    // Row: Invoice Info
    html += `
    <div class="form-group" style="grid-column: 1 / -1;"><label>Invoice Info</label><textarea id="new_${invoiceCol}" class="modal-input" style="height: 60px; margin-bottom:0;"></textarea></div>
  `;

    dynamicCols.forEach((col) => {
        let safeColName = col.toLowerCase();
        if (
            [
                'driver_name',
                'driver_mobile',
                'site_name',
                'site_rate',
                'rate',
                'field_co',
                'site_co',
                'owner_name',
                'owner_mobile',
                'vehicle_type',
                'asset_code',
                'work_order_no',
                'wrk_order_no',
                'vat',
                'vat_no',
                'ledger_folio', // 🟢 Thazhe duplicate varathirikkan ledger_folio ozhivaakki
                'company_display_name_',
                'company_display_name',
                'company_arabic_name',
                'project_name',
                'invoice_info',
                'invoice info',
            ].includes(safeColName)
        )
            return;

        let dCol = col.replace(/_/g, ' ').toUpperCase();
        html += `<div class="form-group"><label>${escapeHTML(dCol)}</label><input type="text" id="new_${col}" class="modal-input" style="margin-bottom:0;"></div>`;
    });

    form.innerHTML = html;
    document.getElementById('addVehicleModal').style.display = 'flex';
    setTimeout(() => document.getElementById('new_plate_no').focus(), 100);
}

async function submitNewVehicle() {
    const plate = document.getElementById('new_plate_no').value.trim().toUpperCase();
    if (!plate) return customAlert('Warning', 'Plate No is required!');
    const btn = document.getElementById('saveNewVehicleBtn');
    btn.disabled = true;
    btn.innerText = 'Saving Vehicle...';

    try {
        const addRes = await safeFetch('/timesheet/api/db/add-row', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: 'Bearer ' + token,
            },
            body: JSON.stringify({ plate_no: plate }),
        });
        if (!addRes.success) throw new Error(addRes.message || 'Failed to create vehicle row.');

        for (let col of dynamicCols) {
            if (
                [
                    'driver_name',
                    'driver_mobile',
                    'site_name',
                    'site_rate',
                    'rate',
                    'ledger_folio', // 🟢 Loop update skip cheythu, owner log-le value mathram set aakkunnu
                ].includes(col.toLowerCase())
            )
                continue;
            let el = document.getElementById(`new_${col}`);
            if (el && el.value.trim() !== '') {
                await safeFetch('/timesheet/api/db/update-cell', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        Authorization: 'Bearer ' + token,
                    },
                    body: JSON.stringify({
                        plate_no: plate,
                        col_name: col,
                        value: el.value.trim(),
                    }),
                });
            }
        }

        // Site & Rate Sync (Including Vehicle Type Sync)
        const vehTypeEl = document.getElementById('new_vehicle_type');
        const newVehicleTypeVal = vehTypeEl ? vehTypeEl.value.trim() : '';

        if (dynamicCols.includes('site_name')) {
            let sName = document.getElementById('new_site_name').value.trim();
            let sRate = document.getElementById('new_site_rate').value.trim();
            let sStart = document.getElementById('new_site_start').value;
            let oldVehVal = document.getElementById('new_old_vehicle_no')
                ? document.getElementById('new_old_vehicle_no').value.trim().toUpperCase()
                : null;
            let fCo = document.getElementById('new_field_co') ? document.getElementById('new_field_co').value : null;
            let sCo = document.getElementById('new_site_co') ? document.getElementById('new_site_co').value : null;

            if (sName) {
                await safeFetch('/timesheet/api/update-site-log', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        Authorization: 'Bearer ' + token,
                    },
                    body: JSON.stringify({
                        plate_no: plate,
                        site_name: sName,
                        work_start_date: sStart || null,
                        work_end_date: null,
                        status: 'Running',
                        rate: sRate || null,
                        old_vehicle_no: oldVehVal || null, // 🟢 Old Vehicle No സൈറ്റ് ലോഗിലേക്ക് സേവ് ആകുന്നു
                        new_vehicle_no: null,
                        field_co: fCo,
                        site_co: sCo,
                        vehicle_type: newVehicleTypeVal || null,
                    }),
                });

                if (sRate) {
                    await safeFetch('/timesheet/api/update-rate-log', {
                        method: 'POST',
                        headers: {
                            'Content-Type': 'application/json',
                            Authorization: 'Bearer ' + token,
                        },
                        body: JSON.stringify({
                            plate_no: plate,
                            site_name: sName,
                            rate: sRate,
                            work_start_date: sStart || null,
                            work_end_date: null,
                            status: 'Running',
                        }),
                    });
                }
            }
        }

        // Driver Sync
        if (dynamicCols.includes('driver_name')) {
            let dName = document.getElementById('new_driver_name').value.trim();
            let dMobEl = document.getElementById('new_driver_mobile');
            let dMob = dMobEl ? dMobEl.value.trim() : '';
            let dStart = document.getElementById('new_driver_start').value;
            if (dName || dMob) {
                await safeFetch('/timesheet/api/update-driver-log', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        Authorization: 'Bearer ' + token,
                    },
                    body: JSON.stringify({
                        plate_no: plate,
                        driver_name: dName,
                        driver_mobile: dMob,
                        work_start_date: dStart || null,
                        work_end_date: null,
                    }),
                });
            }
        }

        // Owner Sync (VAT details and Ledger Folio included)
        let oNameEl = document.getElementById('new_owner_name');
        let oMobEl = document.getElementById('new_owner_mobile');
        let oVatEl = document.getElementById('new_vat');
        let vatVal = oVatEl ? oVatEl.value : 'No';

        let vatNoVal =
            vatVal === 'Yes' && document.getElementById('new_vat_no')
                ? document.getElementById('new_vat_no').value.trim()
                : '';
        let compDisplayVal = document.getElementById('new_company_display_name')
            ? document.getElementById('new_company_display_name').value.trim()
            : '';
        let compArabicVal = document.getElementById('new_company_arabic_name')
            ? document.getElementById('new_company_arabic_name').value.trim()
            : '';
        // 🟢 VAT Yes aano No aano ennu nokkathe eppozhum Ledger Folio edukkunnu
        let ledgerFolioVal = document.getElementById('new_ledger_folio')
            ? document.getElementById('new_ledger_folio').value.trim().toUpperCase()
            : '';

        if (oNameEl && oNameEl.value.trim()) {
            await safeFetch('/timesheet/api/update-owner-log', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: 'Bearer ' + token,
                },
                body: JSON.stringify({
                    plate_no: plate,
                    owner_name: oNameEl.value.trim(),
                    owner_mobile: oMobEl ? oMobEl.value.trim() : '',
                    vat: vatVal,
                    vat_no: vatNoVal,
                    company_display_name: compDisplayVal,
                    company_arabic_name: compArabicVal,
                    ledger_folio: ledgerFolioVal, // 🟢 Ledger Folio & VAT വിവരങ്ങൾ നേരിട്ട് Owner ലോഗിലേക്ക്
                    work_start_date: null, // Will automatically fetch earliest site date in backend
                    status: 'Running',
                }),
            });
        }

        closeModal('addVehicleModal');
        customAlert('Success', 'Vehicle and initial logs created successfully!');
        initDB();
    } catch (e) {
        customAlert('Error', e.message);
    } finally {
        btn.disabled = false;
        btn.innerText = '💾 Save';
    }
}

function toggleDlEnd() {
    const val = document.getElementById('dlEnd').value;
    document.getElementById('dlReasonGroup').style.display = val ? 'block' : 'none';
}
function toggleSlEnd() {
    const val = document.getElementById('slStatus').value;
    document.getElementById('slEndGroup').style.display = val === 'Released' || val === 'Replaced' ? 'block' : 'none';
    document.getElementById('slReasonGroup').style.display =
        val === 'Released' || val === 'Replaced' ? 'block' : 'none';
}
function toggleOlEnd() {
    const val = document.getElementById('olEnd').value;
    document.getElementById('olReasonGroup').style.display = val ? 'block' : 'none';
}

function closeLogModals() {
    document.getElementById('driverLogModal').style.display = 'none';
    document.getElementById('siteLogModal').style.display = 'none';
    document.getElementById('ownerLogModal').style.display = 'none';
    document.getElementById('rateLogModal').style.display = 'none';
    const pModal = document.getElementById('plateLogModal');
    if (pModal) pModal.style.display = 'none';
}

async function openPlateLogModal(e, plate) {
    if (e) e.preventDefault();
    const menu = document.getElementById('rowContextMenu');
    if (menu) menu.style.display = 'none';

    const targetPlate = plate || activeRowPlate;
    if (!targetPlate) return;

    document.getElementById('plPlateCurrent').innerText = targetPlate;
    document.getElementById('plOldInput').value = targetPlate;
    document.getElementById('plNewInput').value = '';
    document.getElementById('plDateInput').value = new Date().toISOString().split('T')[0];
    document.getElementById('plReasonInput').value = '';
    document.getElementById('plHistoryBody').innerHTML =
        '<tr><td colspan="4" style="text-align:center;">Loading logs...</td></tr>';
    document.getElementById('plateLogModal').style.display = 'flex';

    try {
        const res = await safeFetch(`/timesheet/api/vehicle-logs?plate=${encodeURIComponent(targetPlate)}`, {
            headers: { Authorization: 'Bearer ' + token },
        });
        if (res.success && res.plateChanges) {
            let html = '';
            res.plateChanges.forEach((p) => {
                let cDate = p.change_date ? p.change_date.split('T')[0] : '-';
                html += `<tr>
          <td><b>${escapeHTML(p.old_plate_no)} ➔ ${escapeHTML(p.new_plate_no)}</b></td>
          <td>${cDate}</td>
          <td><span style="font-size:11px; color:#475569;">${escapeHTML(p.reason || '-')}</span></td>
          <td><span style="font-size:11px; color:#64748b;">${escapeHTML(p.changed_by || '-')}</span></td>
        </tr>`;
            });
            document.getElementById('plHistoryBody').innerHTML =
                html ||
                '<tr><td colspan="4" style="color:#888; text-align:center;">No plate changes recorded.</td></tr>';
        }
    } catch (err) {
        document.getElementById('plHistoryBody').innerHTML =
            '<tr><td colspan="4" style="color:#ef4444; text-align:center;">Failed to load logs.</td></tr>';
    }
}

async function submitPlateChangeFromModal() {
    const oldPlate = document.getElementById('plOldInput').value.trim().toUpperCase();
    const newPlate = document.getElementById('plNewInput').value.trim().toUpperCase();
    const changeDate = document.getElementById('plDateInput').value || new Date().toLocaleDateString('en-CA');
    const reason = document.getElementById('plReasonInput').value.trim();

    if (!newPlate) {
        return customAlert('Warning', 'Please enter a valid new Plate Number.');
    }
    if (oldPlate === newPlate) {
        return customAlert('Warning', 'New Plate No cannot be the same as current Plate No.');
    }

    const btn = document.getElementById('plSaveBtn');
    btn.disabled = true;
    btn.innerText = 'Applying...';

    showStatus('Updating Plate Across System...', 'saving');

    try {
        const res = await safeFetch('/timesheet/api/db/update-plate-no', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: 'Bearer ' + token,
            },
            body: JSON.stringify({
                old_plate_no: oldPlate,
                new_plate_no: newPlate,
                change_date: changeDate,
                reason: reason,
            }),
        });

        if (res.success) {
            showStatus('✓ Saved', 'saved');
            closeModal('plateLogModal');
            await initDB();
            customAlert('Success', `Plate No successfully updated to ${newPlate} and synced across all tables.`);
        } else {
            showStatus('Error', 'error');
            customAlert('Error', res.message || 'Failed to update plate number.');
        }
    } catch (e) {
        showStatus('Error', 'error');
        customAlert('Error', 'Network error occurred.');
    } finally {
        btn.disabled = false;
        btn.innerText = 'Apply Plate Change';
    }
}

function clearDriverForm() {
    document.getElementById('dlId').value = '';
    document.getElementById('dlName').value = '';
    document.getElementById('dlMob').value = '';
    document.getElementById('dlStart').value = '';
    document.getElementById('dlEnd').value = '';
    if (document.getElementById('dlReason')) document.getElementById('dlReason').value = '';
    document.getElementById('dlSaveBtn').innerText = 'Save New Log';
    document.getElementById('dlSaveBtn').className = 'btn btn-success';
    toggleDlEnd();
    document.getElementById('dlName').focus();
}
function clearSiteForm() {
    const currentPlate = document.getElementById('slPlate') ? document.getElementById('slPlate').innerText : '';
    const masterRow = tableData.find((x) => x.plate_no === currentPlate);
    const fallbackType = masterRow && masterRow.vehicle_type ? masterRow.vehicle_type : '';

    document.getElementById('slId').value = '';
    document.getElementById('slName').value = '';
    document.getElementById('slRate').value = '';
    if (document.getElementById('slVehicleType')) {
        document.getElementById('slVehicleType').value = fallbackType;
    }
    if (document.getElementById('slProjectName')) {
        document.getElementById('slProjectName').value = '';
    }
    if (document.getElementById('slClientName')) {
        document.getElementById('slClientName').value = '';
    }
    if (document.getElementById('slPaymentGap')) {
        document.getElementById('slPaymentGap').value = '';
    }
    document.getElementById('slFieldCo').value = '';
    document.getElementById('slSiteCo').value = '';
    document.getElementById('slOldVehicle').value = '';
    document.getElementById('slNewVehicle').value = '';
    document.getElementById('slAsset').value = '';
    document.getElementById('slWorkOrder').value = '';
    document.getElementById('slStart').value = '';
    document.getElementById('slEnd').value = '';
    document.getElementById('slStatus').value = 'Running';
    if (document.getElementById('slReason')) document.getElementById('slReason').value = '';
    document.getElementById('slSaveBtn').innerText = 'Save New Log';
    document.getElementById('slSaveBtn').className = 'btn btn-success';
    toggleSlEnd();
    document.getElementById('slName').focus();
}
function toggleOlVatFields() {
    const vatEl = document.getElementById('olVat');
    const isYes = vatEl && vatEl.value === 'Yes';
    const showStyle = isYes ? 'block' : 'none';
    const vatNoGroup = document.getElementById('olVatNoGroup');
    const compGroup = document.getElementById('olCompanyGroup');
    const arabicGroup = document.getElementById('olCompanyArabicGroup');
    if (vatNoGroup) vatNoGroup.style.display = showStyle;
    if (compGroup) compGroup.style.display = showStyle;
    if (arabicGroup) arabicGroup.style.display = showStyle;
}

const olSuggestData = {
    olName: [],
    olMob: [],
    olVatNo: [],
    olCompany: [],
    olCompanyArabic: [],
    olLedgerFolio: [],
};

function hideAllOlSuggest() {
    document.querySelectorAll('#ownerLogModal .ol-suggest-box').forEach((b) => {
        b.style.display = 'none';
    });
}

function showOlSuggest(inputId) {
    const input = document.getElementById(inputId);
    if (!input) return;
    const wrap = input.closest('.ol-suggest-wrap');
    if (!wrap) return;
    const box = wrap.querySelector('.ol-suggest-box');
    if (!box) return;

    hideAllOlSuggest();

    const list =
        inputId === 'olName'
            ? [...new Set(tableData.map((r) => String(r.owner_name || '').trim()).filter(Boolean))].sort()
            : olSuggestData[inputId] || [];
    const query = String(input.value || '').trim().toLowerCase();
    const filtered = query ? list.filter((v) => v.toLowerCase().includes(query)) : list;

    if (filtered.length === 0) {
        box.style.display = 'none';
        return;
    }

    const isRtl = inputId === 'olCompanyArabic';
    box.innerHTML = filtered
        .slice(0, 50)
        .map(
            (v) =>
                `<div class="ol-suggest-item"${isRtl ? ' dir="rtl"' : ''} onmousedown="event.preventDefault(); selectOlSuggest('${inputId}', this.getAttribute('data-val'))" data-val="${escapeHTML(v)}">${escapeHTML(v)}</div>`,
        )
        .join('');
    box.style.display = 'block';
}

function selectOlSuggest(inputId, value) {
    const input = document.getElementById(inputId);
    if (!input) return;
    input.value = value;
    hideAllOlSuggest();
    if (inputId === 'olName') {
        handleOwnerLogNameMatch(value, true);
    }
}

document.addEventListener('click', function (e) {
    if (!e.target.closest('.ol-suggest-wrap')) {
        hideAllOlSuggest();
    }
});

function handleOwnerLogNameMatch(rawName, autoSetVat = true) {
    const key = String(rawName || '').trim().toLowerCase();
    const matchedRows = key
        ? tableData.filter((r) => String(r.owner_name || '').trim().toLowerCase() === key)
        : [];

    const uniqueClean = (vals) => [...new Set(vals.map((v) => String(v || '').trim()).filter(Boolean))];
    olSuggestData.olMob = uniqueClean(matchedRows.map((r) => r.owner_mobile));
    olSuggestData.olVatNo = uniqueClean(matchedRows.map((r) => r.vat_no));
    olSuggestData.olCompany = uniqueClean(
        matchedRows.map((r) => r.company_display_name_ || r.company_display_name),
    );
    olSuggestData.olCompanyArabic = uniqueClean(matchedRows.map((r) => r.company_arabic_name));
    olSuggestData.olLedgerFolio = uniqueClean(matchedRows.map((r) => r.ledger_folio));

    if (autoSetVat && matchedRows.length > 0) {
        const hasVatYes = matchedRows.some((r) => {
            const v = String(r.vat || '').trim().toLowerCase();
            return v === 'yes' || v === 'true' || v === '15';
        });
        if (hasVatYes) {
            const vatEl = document.getElementById('olVat');
            if (vatEl) vatEl.value = 'Yes';
        }
    }
    toggleOlVatFields();
}

function clearOwnerForm() {
    document.getElementById('olId').value = '';
    document.getElementById('olName').value = '';
    document.getElementById('olMob').value = '';
    document.getElementById('olVat').value = 'No';
    document.getElementById('olVatNo').value = '';
    document.getElementById('olCompany').value = '';
    if (document.getElementById('olCompanyArabic')) document.getElementById('olCompanyArabic').value = '';
    if (document.getElementById('olLedgerFolio')) document.getElementById('olLedgerFolio').value = '';
    document.getElementById('olStart').value = '';
    document.getElementById('olEnd').value = '';
    if (document.getElementById('olReason')) document.getElementById('olReason').value = '';
    document.getElementById('olSaveBtn').innerText = 'Save New Log';
    document.getElementById('olSaveBtn').className = 'btn btn-success';
    toggleOlEnd();
    handleOwnerLogNameMatch('', false);
    hideAllOlSuggest();
    document.getElementById('olName').focus();
}
function clearRateForm() {
    document.getElementById('rlId').value = '';
    document.getElementById('rlRate').value = '';
    document.getElementById('rlStart').value = '';
    document.getElementById('rlEnd').value = '';
    if (document.getElementById('rlReason')) document.getElementById('rlReason').value = '';
    document.getElementById('rlSaveBtn').innerText = 'Save New Rate';
    document.getElementById('rlSaveBtn').className = 'btn btn-success';
    document.getElementById('rlRate').focus();
}

async function openDriverLog(e, plate) {
    if (!plate) return;
    document.getElementById('dlPlate').innerText = plate;
    clearDriverForm();
    document.getElementById('driverLogModal').style.display = 'flex';
    await fetchLogs(plate, 'driver');
}
async function openSiteLog(e, plate) {
    if (!plate) return;
    document.getElementById('slPlate').innerText = plate;
    clearSiteForm();
    document.getElementById('siteLogModal').style.display = 'flex';
    await fetchLogs(plate, 'site');
}
async function openOwnerLog(e, plate) {
    if (!plate) return;
    document.getElementById('olPlate').innerText = plate;
    clearOwnerForm();
    document.getElementById('ownerLogModal').style.display = 'flex';
    await fetchLogs(plate, 'owner');
}
function openRateLogModal(plate, siteName) {
    if (!plate) return;
    document.getElementById('rlPlate').innerText = plate;
    document.getElementById('rlSite').value = siteName || '';
    clearRateForm();
    document.getElementById('rateLogModal').style.display = 'flex';
    fetchLogs(plate, 'rate');
}

async function fetchLogs(plate, type) {
    const res = await safeFetch(`/timesheet/api/vehicle-logs?plate=${plate}`, {
        headers: { Authorization: 'Bearer ' + token },
    });
    if (res.success) {
        if (type === 'driver') {
            let dlHtml =
                '<tr><th style="min-width: 120px;">Driver Name</th><th>Mobile No</th><th>Start Date</th><th>End Date</th><th>Status</th><th style="width: 30px;"></th></tr>';
            (res.drivers || []).forEach((d) => {
                let badge =
                    d.status === 'Running'
                        ? '<span class="status-badge bg-run">RUN</span>'
                        : '<span class="status-badge bg-rel">REL</span>';
                let start = d.work_start_date ? d.work_start_date.split('T')[0] : '-';
                let end = d.work_end_date ? d.work_end_date.split('T')[0] : '-';
                let delBtnHtml =
                    userRole === 'Super Admin' || userRole === 'Editor'
                        ? `<button class="btn-delete-icon" onclick="deleteLogEntry(event, 'driver', ${d.id}, '${plate}')" title="Delete Log">&#x1F5D1;&#xFE0F;</button>`
                        : '';
                let escapedReasonD = escapeHTML(d.reason || '').replace(/'/g, "\\'");
                dlHtml += `<tr style="cursor:pointer;" onclick="editDriverLog(${d.id}, '${escapeHTML(d.driver_name)}', '${escapeHTML(d.driver_mobile)}', '${start}', '${end}', '${escapedReasonD}')">
                <td><span style="font-weight:600; color:#0d6efd;">${escapeHTML(d.driver_name)}</span><br><span style="font-size:10px; color:#888;">Tap to edit &#x270E;</span></td>
                <td><span style="font-weight:bold; color:#475569;">${escapeHTML(d.driver_mobile || '-')}</span></td><td>${start}</td><td>${end}</td><td>${badge}</td>
                <td class="action-cell" onclick="event.stopPropagation()">${delBtnHtml}</td></tr>`;
            });
            document.getElementById('dlHistory').innerHTML =
                res.drivers && res.drivers.length > 0
                    ? dlHtml
                    : '<tr><td colspan="6" style="color:#888;">No driver logs found.</td></tr>';

            clearDriverForm();
        }

        if (type === 'site') {
            let slHtml =
                '<tr><th style="min-width: 110px;">Site Name</th><th style="min-width: 100px;">Project Name</th><th>Rate</th><th>WO No</th><th>Start</th><th>End</th><th>Status</th><th style="min-width: 120px;">Remark</th><th style="width: 30px;"></th></tr>';
            (res.sites || []).forEach((s) => {
                let badge =
                    s.status === 'Running'
                        ? '<span class="status-badge bg-run">RUN</span>'
                        : s.status === 'Replaced'
                          ? '<span class="status-badge bg-rep">REP</span>'
                          : '<span class="status-badge bg-rel">REL</span>';
                let start = s.work_start_date ? s.work_start_date.split('T')[0] : '-';
                let end = s.work_end_date ? s.work_end_date.split('T')[0] : '-';
                let delBtnHtml =
                    userRole === 'Super Admin' || userRole === 'Editor'
                        ? `<button class="btn-delete-icon" onclick="deleteLogEntry(event, 'site', ${s.id}, '${plate}')" title="Delete Log">&#x1F5D1;&#xFE0F;</button>`
                        : '';
                let escapedReasonS = escapeHTML(s.reason || '').replace(/'/g, "\\'");
                let escapedProjS = escapeHTML(s.project_name || '').replace(/'/g, "\\'");
                let escapedClientS = escapeHTML(s.client_name || '').replace(/'/g, "\\'");
                let escapedGapS = escapeHTML(s.payment_gap !== null && s.payment_gap !== undefined ? String(s.payment_gap) : '');
                slHtml += `<tr style="cursor:pointer;" onclick="editSiteLog(${s.id}, '${escapeHTML(s.site_name)}', '${start}', '${end}', '${s.status}', '${escapeHTML(s.old_vehicle_no)}', '${escapeHTML(s.new_vehicle_no)}', '${escapeHTML(s.asset_code)}', '${escapeHTML(s.work_order_no)}', '${escapeHTML(s.rate)}', '${escapeHTML(s.field_co)}', '${escapeHTML(s.site_co)}', '${escapedReasonS}', '${escapeHTML(s.vehicle_type || '')}', '${escapedProjS}', '${escapedClientS}', '${escapedGapS}')">
                <td><span style="font-weight:600; color:#0d6efd;">${escapeHTML(s.site_name)}</span><br><span style="font-size:10px; color:#888;">Tap to edit &#x270E;</span></td>
                <td><span style="font-weight:600; color:#2563eb;">${escapeHTML(s.project_name || '-')}</span></td>
                <td><span style="font-weight:bold; color:#000000;">${escapeHTML(s.rate || '-')}</span></td>
                <td><span style="font-weight:bold; color:#475569;">${escapeHTML(s.work_order_no || '-')}</span></td><td>${start}</td><td>${end}</td><td>${badge}</td>
                <td style="max-width: 180px; white-space: pre-wrap; word-break: break-word; font-size: 11px; color: #475569;">${escapeHTML(s.reason || '-')}</td>
                <td class="action-cell" onclick="event.stopPropagation()">${delBtnHtml}</td></tr>`;
            });
            document.getElementById('slHistory').innerHTML =
                res.sites && res.sites.length > 0
                    ? slHtml
                    : '<tr><td colspan="9" style="color:#888;">No site logs found.</td></tr>';

            clearSiteForm();
        }

        if (type === 'owner') {
            let olHtml = `
        <thead>
          <tr>
            <th>Owner Name</th>
            <th>Mobile</th>
            <th style="text-align:center;">VAT</th>
            <th>VAT NO</th>
            <th>LF</th>
            <th>Company Name</th>
            <th style="text-align:center;">Start</th>
            <th style="text-align:center;">End</th>
            <th style="text-align:center;">Status</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
      `;
            (res.owners || []).forEach((o) => {
                let badge =
                    o.status === 'Running'
                        ? '<span class="status-badge bg-run">RUN</span>'
                        : '<span class="status-badge bg-rel">REL</span>';
                let start = o.work_start_date ? o.work_start_date.split('T')[0] : '-';
                let end = o.work_end_date ? o.work_end_date.split('T')[0] : '-';
                let delBtnHtml =
                    userRole === 'Super Admin' || userRole === 'Editor'
                        ? `<button type="button" class="btn-delete-icon" onclick="deleteLogEntry(event, 'owner', ${o.id}, '${plate}')" title="Delete Log">&#x1F5D1;&#xFE0F;</button>`
                        : '';
                let escapedReasonO = escapeHTML(o.reason || '').replace(/'/g, "\\'");
                let escapedLf = escapeHTML(o.ledger_folio || '').replace(/'/g, "\\'");
                let escapedArabic = escapeHTML(o.company_arabic_name || '').replace(/'/g, "\\'");

                olHtml += `
          <tr style="cursor:pointer;" onclick="editOwnerLog(${o.id}, '${escapeHTML(o.owner_name)}', '${escapeHTML(o.owner_mobile)}', '${escapeHTML(o.vat)}', '${escapeHTML(o.vat_no)}', '${escapeHTML(o.company_display_name)}', '${start}', '${end}', '${escapedReasonO}', '${escapedLf}', '${escapedArabic}')">
            <td>
              <span style="font-weight:600; color:#0d6efd;">${escapeHTML(o.owner_name || '-')}</span><br>
              <span style="font-size:10px; color:#888;">Tap to edit &#x270E;</span>
            </td>
            <td style="white-space:nowrap;">${escapeHTML(o.owner_mobile || '-')}</td>
            <td style="text-align:center; font-weight:600;">${escapeHTML(o.vat || '-')}</td>
            <td style="font-weight:600; color:#0f172a; word-break:break-all;">${escapeHTML(o.vat_no || '-')}</td>
            <td style="font-weight:700; color:#0284c7; white-space:nowrap;">${escapeHTML(o.ledger_folio || '-')}</td>
            <td style="font-size:11px; line-height:1.3;">
              ${escapeHTML(o.company_display_name || '-')}
              ${o.company_arabic_name ? `<br><span style="color:#059669; font-size:10px;">${escapeHTML(o.company_arabic_name)}</span>` : ''}
            </td>
            <td style="text-align:center; white-space:nowrap;">${start}</td>
            <td style="text-align:center; white-space:nowrap;">${end}</td>
            <td style="text-align:center;">${badge}</td>
            <td class="action-cell" onclick="event.stopPropagation()">${delBtnHtml}</td>
          </tr>
        `;
            });
            olHtml += `</tbody>`;

            document.getElementById('olHistory').innerHTML =
                res.owners && res.owners.length > 0
                    ? olHtml
                    : '<tr><td colspan="10" style="color:#888; text-align:center; padding:20px;">No owner logs found.</td></tr>';

            clearOwnerForm();
        }

        if (type === 'rate') {
            let rlHtml =
                '<tr><th>Site Name</th><th>Rate</th><th>Start Date</th><th>End Date</th><th>Status</th><th style="width: 30px;"></th></tr>';
            (res.rates || []).forEach((r) => {
                let badge =
                    r.status === 'Running'
                        ? '<span class="status-badge bg-run">RUN</span>'
                        : '<span class="status-badge bg-rel">REL</span>';
                let start = r.work_start_date ? r.work_start_date.split('T')[0] : '-';
                let end = r.work_end_date ? r.work_end_date.split('T')[0] : '-';
                let delBtnHtml =
                    userRole === 'Super Admin' || userRole === 'Editor'
                        ? `<button class="btn-delete-icon" onclick="deleteLogEntry(event, 'rate', ${r.id}, '${plate}')" title="Delete Log">&#x1F5D1;&#xFE0F;</button>`
                        : '';
                let escapedReasonR = escapeHTML(r.reason || '').replace(/'/g, "\\'");
                rlHtml += `<tr style="cursor:pointer;" onclick="editRateLog(${r.id}, '${escapeHTML(r.site_name)}', '${r.rate}', '${start}', '${end}', '${escapedReasonR}')">
                <td><b>${escapeHTML(r.site_name)}</b></td>
                <td><b style="color:#10b981;">${escapeHTML(r.rate || '-')}</b></td>
                <td>${start}</td><td>${end}</td><td>${badge}</td>
                <td class="action-cell" onclick="event.stopPropagation()">${delBtnHtml}</td></tr>`;
            });
            document.getElementById('rlHistory').innerHTML =
                res.rates && res.rates.length > 0
                    ? rlHtml
                    : '<tr><td colspan="6" style="color:#888;">No rate logs found.</td></tr>';
        }
    }
}

async function deleteLogEntry(event, type, id, plate) {
    event.stopPropagation();
    const isSure = await customConfirm('Are you sure you want to delete this log entry? This action cannot be undone.');
    if (!isSure) return;
    try {
        const res = await safeFetch('/timesheet/api/delete-log-entry', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: 'Bearer ' + token,
            },
            body: JSON.stringify({ type: type, id: id }),
        });
        if (res.success) {
            showStatus('✓ Log Deleted', 'saved');
            await initDB();
            if (type === 'driver') {
                clearDriverForm();
                await fetchLogs(plate, 'driver');
            } else if (type === 'site') {
                clearSiteForm();
                await fetchLogs(plate, 'site');
            } else if (type === 'owner') {
                clearOwnerForm();
                await fetchLogs(plate, 'owner');
            } else if (type === 'rate') {
                clearRateForm();
                await fetchLogs(plate, 'rate');
            }
        } else {
            customAlert(res.message, 'Error');
        }
    } catch (e) {
        customAlert('Failed to delete log.', 'Error');
    }
}

function editDriverLog(id, name, mob, start, end, reason) {
    document.getElementById('dlId').value = id;
    document.getElementById('dlName').value = name;
    document.getElementById('dlMob').value = mob !== 'null' && mob !== 'undefined' ? mob : '';
    document.getElementById('dlStart').value = start !== '-' ? start : '';
    document.getElementById('dlEnd').value = end !== '-' ? end : '';
    if (document.getElementById('dlReason'))
        document.getElementById('dlReason').value = reason !== 'null' && reason !== 'undefined' ? reason : '';
    toggleDlEnd();
    document.getElementById('dlSaveBtn').innerText = 'Update Log';
    document.getElementById('dlSaveBtn').className = 'btn btn-primary';
}

async function saveDriverLog() {
    const payload = {
        id: document.getElementById('dlId').value,
        plate_no: document.getElementById('dlPlate').innerText,
        driver_name: document.getElementById('dlName').value,
        driver_mobile: document.getElementById('dlMob').value,
        work_start_date: document.getElementById('dlStart').value,
        work_end_date: document.getElementById('dlEnd').value,
        reason: document.getElementById('dlReason') ? document.getElementById('dlReason').value : '',
    };

    showStatus('Saving...', 'saving');
    try {
        const res = await safeFetch('/timesheet/api/update-driver-log', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: 'Bearer ' + token,
            },
            body: JSON.stringify(payload),
        });

        if (res.success) {
            showStatus('✓ Driver Log Saved', 'saved');
            await initDB();
            fetchLogs(payload.plate_no, 'driver');
            clearDriverForm();
        } else {
            showStatus('Error', 'error');
            customAlert(res.message || 'Failed to save driver log.', 'Error');
        }
    } catch (e) {
        showStatus('Error', 'error');
        customAlert('Network error occurred.', 'Error');
    }
}

function editSiteLog(
    id,
    name,
    start,
    end,
    status,
    oldVehicle,
    newVehicle,
    assetCode,
    workOrder,
    rate,
    fieldCo,
    siteCo,
    reason,
    vehicleType,
    projectName = '',
    clientName = '',
    paymentGap = '',
) {
    document.getElementById('slId').value = id;
    if (document.getElementById('slVehicleType'))
        document.getElementById('slVehicleType').value = vehicleType && vehicleType !== 'null' ? vehicleType : '';
    if (document.getElementById('slProjectName'))
        document.getElementById('slProjectName').value = projectName && projectName !== 'null' ? projectName : '';
    if (document.getElementById('slClientName'))
        document.getElementById('slClientName').value = clientName && clientName !== 'null' ? clientName : '';
    if (document.getElementById('slPaymentGap'))
        document.getElementById('slPaymentGap').value =
            paymentGap !== '' && paymentGap !== null && paymentGap !== undefined && paymentGap !== 'null'
                ? paymentGap
                : '';
    document.getElementById('slName').value = name;
    document.getElementById('slRate').value = rate && rate !== 'null' ? rate : '';
    document.getElementById('slFieldCo').value = fieldCo && fieldCo !== 'null' ? fieldCo : '';
    document.getElementById('slSiteCo').value = siteCo && siteCo !== 'null' ? siteCo : '';
    document.getElementById('slAsset').value = assetCode && assetCode !== 'null' ? assetCode : '';
    document.getElementById('slWorkOrder').value = workOrder && workOrder !== 'null' ? workOrder : '';
    document.getElementById('slStart').value = start !== '-' ? start : '';
    document.getElementById('slEnd').value = end !== '-' ? end : '';
    document.getElementById('slStatus').value = status;
    document.getElementById('slOldVehicle').value = oldVehicle && oldVehicle !== 'null' ? oldVehicle : '';
    document.getElementById('slNewVehicle').value = newVehicle && newVehicle !== 'null' ? newVehicle : '';
    if (document.getElementById('slReason'))
        document.getElementById('slReason').value = reason && reason !== 'null' && reason !== 'undefined' ? reason : '';
    toggleSlEnd();
    document.getElementById('slSaveBtn').innerText = 'Update Log';
    document.getElementById('slSaveBtn').className = 'btn btn-primary';
}

function toTitleCase(str) {
    if (!str) return '';
    return str
        .toLowerCase()
        .split(' ')
        .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
        .join(' ');
}

async function saveSiteLog() {
    const payload = {
        id: document.getElementById('slId').value,
        plate_no: document.getElementById('slPlate').innerText,
        site_name: document.getElementById('slName').value,
        rate: document.getElementById('slRate').value,
        field_co: toTitleCase(document.getElementById('slFieldCo').value),
        site_co: toTitleCase(document.getElementById('slSiteCo').value),
        asset_code: document.getElementById('slAsset').value,
        work_order_no: document.getElementById('slWorkOrder').value,
        work_start_date: document.getElementById('slStart').value,
        work_end_date: document.getElementById('slEnd').value,
        status: document.getElementById('slStatus').value,
        old_vehicle_no: document.getElementById('slOldVehicle').value.toUpperCase(),
        new_vehicle_no: document.getElementById('slNewVehicle').value.toUpperCase(),
        reason: document.getElementById('slReason') ? document.getElementById('slReason').value : '',
        vehicle_type: document.getElementById('slVehicleType')
            ? document.getElementById('slVehicleType').value.trim()
            : '',
        project_name: document.getElementById('slProjectName')
            ? document.getElementById('slProjectName').value.trim()
            : '',
        client_name: document.getElementById('slClientName')
            ? document.getElementById('slClientName').value.trim()
            : '',
        payment_gap: document.getElementById('slPaymentGap')
            ? document.getElementById('slPaymentGap').value.trim()
            : '',
    };

    showStatus('Saving...', 'saving');
    try {
        const res = await safeFetch('/timesheet/api/update-site-log', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: 'Bearer ' + token,
            },
            body: JSON.stringify(payload),
        });

        if (res.success) {
            showStatus('✓ Site Log Saved', 'saved');
            await initDB();
            fetchLogs(payload.plate_no, 'site');
            clearSiteForm();
        } else {
            showStatus('Error', 'error');
            customAlert(res.message || 'Failed to save site log.', 'Error');
        }
    } catch (e) {
        showStatus('Error', 'error');
        customAlert('Network error occurred.', 'Error');
    }
}

// 🟢 Owner Log Functions
function editOwnerLog(id, name, mob, vat, vat_no, comp, start, end, reason, lf = '', arabicName = '') {
    document.getElementById('olId').value = id;
    document.getElementById('olName').value = name !== 'null' && name ? name : '';
    document.getElementById('olMob').value = mob !== 'null' && mob ? mob : '';
    document.getElementById('olVat').value = vat === 'Yes' || vat === 'true' || vat === '15' ? 'Yes' : 'No';
    document.getElementById('olVatNo').value = vat_no !== 'null' && vat_no ? vat_no : '';
    document.getElementById('olCompany').value = comp !== 'null' && comp ? comp : '';
    if (document.getElementById('olCompanyArabic'))
        document.getElementById('olCompanyArabic').value = arabicName !== 'null' && arabicName ? arabicName : '';
    if (document.getElementById('olLedgerFolio'))
        document.getElementById('olLedgerFolio').value = lf && lf !== 'null' ? lf : '';
    document.getElementById('olStart').value = start !== '-' ? start : '';
    document.getElementById('olEnd').value = end !== '-' ? end : '';
    if (document.getElementById('olReason'))
        document.getElementById('olReason').value = reason !== 'null' && reason ? reason : '';
    toggleOlEnd();
    handleOwnerLogNameMatch(document.getElementById('olName').value, false);
    document.getElementById('olSaveBtn').innerText = 'Update Log';
    document.getElementById('olSaveBtn').className = 'btn btn-primary';
}

async function saveOwnerLog() {
    const btn = document.getElementById('olSaveBtn');
    if (btn && btn.disabled) return;

    const ownerName = document.getElementById('olName').value.trim();
    if (!ownerName) {
        customAlert('Please enter an Owner Name.', 'Validation Error');
        return;
    }

    const payload = {
        id: document.getElementById('olId').value,
        plate_no: document.getElementById('olPlate').innerText.trim(),
        owner_name: ownerName,
        owner_mobile: document.getElementById('olMob').value.trim(),
        vat: document.getElementById('olVat').value,
        vat_no: document.getElementById('olVatNo').value.trim(),
        company_display_name: document.getElementById('olCompany').value.trim(),
        company_arabic_name: document.getElementById('olCompanyArabic')
            ? document.getElementById('olCompanyArabic').value.trim()
            : '',
        ledger_folio: document.getElementById('olLedgerFolio')
            ? document.getElementById('olLedgerFolio').value.trim()
            : '',
        work_start_date: document.getElementById('olStart').value,
        work_end_date: document.getElementById('olEnd').value,
        reason: document.getElementById('olReason') ? document.getElementById('olReason').value.trim() : '',
    };

    const prevText = btn ? btn.innerText : 'Save New Log';
    if (btn) {
        btn.disabled = true;
        btn.innerText = 'Saving...';
    }
    showStatus('Saving...', 'saving');
    try {
        const res = await safeFetch('/timesheet/api/update-owner-log', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: 'Bearer ' + token,
            },
            body: JSON.stringify(payload),
        });

        if (res && res.success) {
            showStatus(res.message ? '✓ ' + res.message : '✓ Owner Log Saved', 'saved');
            await initDB();
            fetchLogs(payload.plate_no, 'owner');
            clearOwnerForm();
        } else {
            showStatus('Error', 'error');
            customAlert((res && res.message) || 'Failed to save owner log.', 'Error');
        }
    } catch (e) {
        showStatus('Error', 'error');
        customAlert('Network error occurred.', 'Error');
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.innerText = document.getElementById('olId').value ? 'Update Log' : prevText;
        }
    }
}

// 🟢 Rate Log Functions
function editRateLog(id, site, rate, start, end, reason) {
    document.getElementById('rlId').value = id;
    document.getElementById('rlSite').value = site;
    document.getElementById('rlRate').value = rate && rate !== 'null' ? rate : '';
    document.getElementById('rlStart').value = start !== '-' ? start : '';
    document.getElementById('rlEnd').value = end !== '-' ? end : '';
    if (document.getElementById('rlReason'))
        document.getElementById('rlReason').value = reason !== 'null' && reason ? reason : '';
    document.getElementById('rlSaveBtn').innerText = 'Update Rate';
    document.getElementById('rlSaveBtn').className = 'btn btn-primary';
}

async function saveRateLog() {
    const payload = {
        id: document.getElementById('rlId').value,
        plate_no: document.getElementById('rlPlate').innerText,
        site_name: document.getElementById('rlSite').value,
        rate: document.getElementById('rlRate').value,
        work_start_date: document.getElementById('rlStart').value,
        work_end_date: document.getElementById('rlEnd').value,
        reason: document.getElementById('rlReason') ? document.getElementById('rlReason').value : '',
    };

    showStatus('Saving...', 'saving');
    try {
        const res = await safeFetch('/timesheet/api/update-rate-log', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: 'Bearer ' + token,
            },
            body: JSON.stringify(payload),
        });

        if (res.success) {
            showStatus('✓ Rate Log Saved', 'saved');
            await initDB();
            fetchLogs(payload.plate_no, 'rate');
            clearRateForm();
        } else {
            showStatus('Error', 'error');
            customAlert(res.message || 'Failed to save rate log.', 'Error');
        }
    } catch (e) {
        showStatus('Error', 'error');
        customAlert('Network error occurred.', 'Error');
    }
}

function s2ab(s) {
    var buf = new ArrayBuffer(s.length);
    var view = new Uint8Array(buf);
    for (var i = 0; i < s.length; i++) view[i] = s.charCodeAt(i) & 0xff;
    return buf;
}

async function exportExcel() {
    var wb = XLSX.utils.book_new();

    // Common UI Styles for Excel
    const headerStyle = {
        fill: { fgColor: { rgb: '1E293B' } },
        font: { name: 'Calibri', sz: 11, bold: true, color: { rgb: 'FFFFFF' } },
        alignment: { horizontal: 'center', vertical: 'center', wrapText: true },
        border: {
            top: { style: 'thin', color: { rgb: 'CBD5E1' } },
            bottom: { style: 'medium', color: { rgb: '0F172A' } },
            left: { style: 'thin', color: { rgb: 'CBD5E1' } },
            right: { style: 'thin', color: { rgb: 'CBD5E1' } },
        },
    };

    const cellStyleCenter = {
        font: { name: 'Calibri', sz: 10 },
        alignment: { horizontal: 'center', vertical: 'center' },
        border: {
            top: { style: 'thin', color: { rgb: 'E2E8F0' } },
            bottom: { style: 'thin', color: { rgb: 'E2E8F0' } },
            left: { style: 'thin', color: { rgb: 'E2E8F0' } },
            right: { style: 'thin', color: { rgb: 'E2E8F0' } },
        },
    };

    const cellStyleLeft = {
        font: { name: 'Calibri', sz: 10 },
        alignment: { horizontal: 'left', vertical: 'center' },
        border: {
            top: { style: 'thin', color: { rgb: 'E2E8F0' } },
            bottom: { style: 'thin', color: { rgb: 'E2E8F0' } },
            left: { style: 'thin', color: { rgb: 'E2E8F0' } },
            right: { style: 'thin', color: { rgb: 'E2E8F0' } },
        },
    };

    // 1. Master DB Sheet
    let ws_data = [];
    let headers = ['Sl No'];
    customColOrder.forEach((colId) => {
        if (hiddenColumns.includes(colId)) return;
        headers.push(colLabels[colId] || colId.replace(/_/g, ' ').toUpperCase());
    });
    ws_data.push(headers);

    tableData.forEach((row, idx) => {
        let rowData = [idx + 1];
        customColOrder.forEach((colId) => {
            if (hiddenColumns.includes(colId)) return;
            if (colId === 'vat') {
                let v = String(row.vat || '')
                    .trim()
                    .toLowerCase();
                rowData.push(v === 'yes' || v === 'true' || v === '15' ? 'Yes' : 'No');
            } else {
                rowData.push(row[colId] || '');
            }
        });
        ws_data.push(rowData);
    });

    let ws_master = XLSX.utils.aoa_to_sheet(ws_data);
    applySheetDesign(ws_master, headerStyle, cellStyleLeft, cellStyleCenter);
    XLSX.utils.book_append_sheet(wb, ws_master, 'Master DB');

    // Fetch all logs from backend
    const logRes = await safeFetch('/timesheet/api/all-logs', {
        headers: { Authorization: 'Bearer ' + token },
    });

    if (logRes.success) {
        // 2. Driver Logs Sheet
        let dData = [['Plate No', 'Driver Name', 'Mobile No', 'Start Date', 'End Date', 'Status', 'Reason']];
        (logRes.drivers || []).forEach((d) =>
            dData.push([
                d.plate_no || '',
                d.driver_name || '',
                d.driver_mobile || '',
                d.start_date || '-',
                d.end_date || '-',
                d.status || '',
                d.reason || '',
            ]),
        );
        let ws_driver = XLSX.utils.aoa_to_sheet(dData);
        applySheetDesign(ws_driver, headerStyle, cellStyleLeft, cellStyleCenter);
        XLSX.utils.book_append_sheet(wb, ws_driver, 'Driver Logs');

        // 3. Site Logs Sheet
        let sData = [
            [
                'Plate No',
                'Site Name',
                'Rate',
                'Field CO',
                'Site CO',
                'Start Date',
                'End Date',
                'Status',
                'Old Vehicle No',
                'New Vehicle No',
                'Asset Code',
                'Work Order No',
                'Reason',
            ],
        ];
        (logRes.sites || []).forEach((s) =>
            sData.push([
                s.plate_no || '',
                s.site_name || '',
                s.rate || '',
                s.field_co || '',
                s.site_co || '',
                s.start_date || '-',
                s.end_date || '-',
                s.status || '',
                s.old_vehicle_no || '',
                s.new_vehicle_no || '',
                s.asset_code || '',
                s.work_order_no || '',
                s.reason || '',
            ]),
        );
        let ws_site = XLSX.utils.aoa_to_sheet(sData);
        applySheetDesign(ws_site, headerStyle, cellStyleLeft, cellStyleCenter);
        XLSX.utils.book_append_sheet(wb, ws_site, 'Site Logs');

        // 4. Rate Logs Sheet (NEW)
        let rData = [['Plate No', 'Site Name', 'Rate', 'Start Date', 'End Date', 'Status', 'Reason / Note']];
        (logRes.rates || []).forEach((r) =>
            rData.push([
                r.plate_no || '',
                r.site_name || '',
                r.rate || '',
                r.start_date || '-',
                r.end_date || '-',
                r.status || '',
                r.reason || '',
            ]),
        );
        let ws_rate = XLSX.utils.aoa_to_sheet(rData);
        applySheetDesign(ws_rate, headerStyle, cellStyleLeft, cellStyleCenter);
        XLSX.utils.book_append_sheet(wb, ws_rate, 'Rate Logs');

        // 5. Owner Logs Sheet (NEW)
        let oData = [
            [
                'Plate No',
                'Owner Name',
                'Owner Mobile',
                'VAT (Yes/No)',
                'VAT NO',
                'Company Display Name',
                'Start Date',
                'End Date',
                'Status',
                'Reason / Note',
            ],
        ];
        (logRes.owners || []).forEach((o) =>
            oData.push([
                o.plate_no || '',
                o.owner_name || '',
                o.owner_mobile || '',
                o.vat || 'No',
                o.vat_no || '',
                o.company_display_name || '',
                o.start_date || '-',
                o.end_date || '-',
                o.status || '',
                o.reason || '',
            ]),
        );
        let ws_owner = XLSX.utils.aoa_to_sheet(oData);
        applySheetDesign(ws_owner, headerStyle, cellStyleLeft, cellStyleCenter);
        XLSX.utils.book_append_sheet(wb, ws_owner, 'Owner Logs');
    }

    // Generate and download Excel
    var wbout = XLSX.write(wb, { bookType: 'xlsx', type: 'binary' });
    let blob = new Blob([s2ab(wbout)], { type: 'application/octet-stream' });
    let url = window.URL.createObjectURL(blob);
    let a = document.createElement('a');
    document.body.appendChild(a);
    a.href = url;
    a.download = `Master_Vehicles_DB_Logs.xlsx`;
    a.click();
    document.body.removeChild(a);
}

// Helper Function: Apply First Row Freeze, AutoFilter & UI Styling
function applySheetDesign(ws, headerStyle, cellStyleLeft, cellStyleCenter) {
    if (!ws || !ws['!ref']) return;

    // 1. AutoFilter for the first row
    ws['!autofilter'] = { ref: ws['!ref'] };

    // 2. Freeze the first row (Header)
    ws['!views'] = [
        {
            state: 'frozen',
            xSplit: 0,
            ySplit: 1,
            topLeftCell: 'A2',
            activePane: 'bottomLeft',
        },
    ];
    ws['!freeze'] = {
        xSplit: '0',
        ySplit: '1',
        topLeftCell: 'A2',
        activePane: 'bottomLeft',
        state: 'frozen',
    };

    // 3. Styling Cells & Auto Column Widths
    const range = XLSX.utils.decode_range(ws['!ref']);
    let colWidths = [];

    for (let C = range.s.c; C <= range.e.c; ++C) {
        let maxWidth = 12;
        for (let R = range.s.r; R <= range.e.r; ++R) {
            const cell_address = XLSX.utils.encode_cell({ c: C, r: R });
            const cell = ws[cell_address];
            if (!cell) continue;

            let valStr = String(cell.v || '');
            if (valStr.length > maxWidth) maxWidth = Math.min(valStr.length + 3, 35);

            if (R === 0) {
                cell.s = headerStyle;
            } else {
                const colHeaderStr = String(ws[XLSX.utils.encode_cell({ c: C, r: 0 })]?.v || '').toUpperCase();
                const isDateCol =
                    colHeaderStr.includes('START') ||
                    colHeaderStr.includes('END') ||
                    colHeaderStr.includes('LAST DAY') ||
                    colHeaderStr.includes('DATE');
                const isCenterCol = [
                    'SL NO',
                    'START DATE',
                    'END DATE',
                    'STATUS',
                    'VAT',
                    'RATE',
                    'LAST DAY',
                    'OLD',
                    'NEW',
                ].some((h) => colHeaderStr.includes(h));

                if (isDateCol && cell.v && cell.v !== '-') {
                    const dMatch = String(cell.v).match(/^(\d{4})-(\d{2})-(\d{2})$/);
                    if (dMatch) {
                        cell.t = 'd';
                        cell.v = new Date(cell.v);
                        cell.z = 'yyyy-mm-dd';
                    }
                }

                cell.s = C === 0 || isCenterCol ? cellStyleCenter : cellStyleLeft;
            }
        }
        colWidths.push({ wch: Math.max(maxWidth, 12) });
    }

    ws['!cols'] = colWidths;
}

// 🟢 Intelligent In-place Table Value Updater (No layout blink / cursor loss)
function updateTableCellsInPlace(freshData) {
    tableData = freshData;
    const activeEl = document.activeElement;
    const trs = Array.from(document.getElementById('dbBody').querySelectorAll('tr'));

    // Create a plate-to-row map for exact DOM matching
    const rowMap = new Map();
    trs.forEach((tr) => {
        const plateInput = tr.querySelector('input.primary-col');
        if (plateInput) {
            const p = (plateInput.value || '').trim().toUpperCase();
            if (p) rowMap.set(p, tr);
        }
    });

    tableData.forEach((row) => {
        const p = (row.plate_no || '').trim().toUpperCase();
        const tr = rowMap.get(p);
        if (!tr) return;

        // 1. Text Inputs, Number Inputs, Selects, and Textareas with data-col
        const cellInputs = tr.querySelectorAll('input[data-col], select[data-col], textarea[data-col]');
        cellInputs.forEach((el) => {
            if (el === activeEl) return;
            const col = el.getAttribute('data-col');
            if (col) {
                let freshVal =
                    row[col] === null || row[col] === undefined || row[col] === 'null' ? '' : String(row[col]);
                if (col === 'payment_gap') {
                    const cleanNum = freshVal.replace(/[^0-9]/g, '');
                    freshVal = cleanNum !== '' ? `${cleanNum} Days` : '';
                }
                if (el.value !== freshVal) {
                    el.value = freshVal;
                }
            }
        });

        // 2. Log-driven text inputs (Site Name, Driver Name, Owner Name)
        const logWrappers = tr.querySelectorAll('.cell-log-wrapper input[readonly]');
        if (logWrappers.length >= 1 && logWrappers[0] && logWrappers[0].value !== (row.site_name || '')) {
            logWrappers[0].value = row.site_name || '';
        }
        if (logWrappers.length >= 2 && logWrappers[1] && logWrappers[1].value !== (row.driver_name || '')) {
            logWrappers[1].value = row.driver_name || '';
        }
        if (logWrappers.length >= 3 && logWrappers[2] && logWrappers[2].value !== (row.owner_name || '')) {
            logWrappers[2].value = row.owner_name || '';
        }

        // 3. Fast-update inputs (Site Rate, Dates, Old/New vehicle)
        const rateInput = tr.querySelector("input[type='number']");
        if (rateInput && rateInput !== activeEl) {
            let freshRate =
                row.site_rate === null || row.site_rate === undefined || row.site_rate === 'null'
                    ? ''
                    : String(row.site_rate);
            if (rateInput.value !== freshRate) {
                rateInput.value = freshRate;
            }
        }

        // 4. Update Status Indicators for End Dates
        const siteEndInputs = tr.querySelectorAll("input[type='date'], input[type='text']");
        siteEndInputs.forEach((inputEl) => {
            if (inputEl === activeEl) return;
            const changeAttr = inputEl.getAttribute('onchange') || '';
            if (changeAttr.includes("'site', 'start'") && inputEl.value !== (row.site_start_date || '')) {
                inputEl.value = row.site_start_date || '';
            } else if (changeAttr.includes("'site', 'end'") && inputEl.value !== (row.site_end_date || '')) {
                inputEl.value = row.site_end_date || '';
            } else if (changeAttr.includes("'driver', 'end'") && inputEl.value !== (row.driver_end_date || '')) {
                inputEl.value = row.driver_end_date || '';
            } else if (changeAttr.includes("'site', 'old_veh'") && inputEl.value !== (row.site_old_veh || '')) {
                inputEl.value = row.site_old_veh || '';
            } else if (changeAttr.includes("'site', 'new_veh'") && inputEl.value !== (row.site_new_veh || '')) {
                inputEl.value = row.site_new_veh || '';
            }
        });
    });

    if (!activeEl || !activeEl.closest || !activeEl.closest('#dbBody')) {
        updateGlobalDatalists();
    }
}

// 🟢 Smart Live Sync Loop (Server load minimal, 4.5 sec interval)
async function startLiveSyncWorker() {
    if (window.liveSyncTimer) clearInterval(window.liveSyncTimer);
    window.liveSyncTimer = setInterval(async () => {
        if (isRedirectingToLogin) return;
        // 1. യൂസർ ഇൻപുട്ട് ടൈപ്പ് ചെയ്യുകയാണെങ്കിലോ മോഡൽ ഓപ്പൺ ആണെങ്കിലോ ഫുൾ റീ-റെൻഡറിംഗ് ഒഴിവാക്കുന്നു
        const anyModalOpen = Array.from(document.querySelectorAll('.modal-overlay')).some(
            (m) => window.getComputedStyle(m).display !== 'none',
        );
        if (anyModalOpen || isSyncing) return;

        try {
            isSyncing = true;
            const verRes = await safeFetch('/timesheet/api/db/sync-version', {
                headers: { Authorization: 'Bearer ' + token },
            });

            if (verRes.success && verRes.version && verRes.version !== lastSyncVersion) {
                if (!lastSyncVersion) {
                    lastSyncVersion = verRes.version;
                    isSyncing = false;
                    return;
                }

                // മാറ്റം വന്നിട്ടുണ്ടെങ്കിൽ മാത്രം ഡാറ്റ എടുക്കുന്നു
                const [dataJson, logData] = await Promise.all([
                    safeFetch('/timesheet/api/db/data', {
                        headers: { Authorization: 'Bearer ' + token },
                    }),
                    safeFetch('/timesheet/api/all-logs', {
                        headers: { Authorization: 'Bearer ' + token },
                    }),
                ]);

                if (dataJson.success) {
                    lastSyncVersion = verRes.version;
                    let drivers = logData.success ? logData.drivers : [];
                    let sites = logData.success ? logData.sites : [];
                    let owners = logData.success ? logData.owners || [] : [];
                    let rates = logData.success ? logData.rates || [] : [];

                    let freshTableData = dataJson.data.map((row) => {
                        let plateKey = (row.plate_no || '').trim().toUpperCase();
                        let plateDrivers = drivers.filter((d) => (d.plate_no || '').trim().toUpperCase() === plateKey);
                        let dLog = plateDrivers[0] || null;
                        row.current_driver_status = dLog ? dLog.status : 'N/A';
                        row.latest_driver_log_id = dLog ? dLog.id : null;
                        row.driver_start_date = dLog && dLog.start_date !== '-' ? dLog.start_date : '';
                        row.driver_end_date = dLog && dLog.end_date !== '-' ? dLog.end_date : '';

                        let runningDrivers = plateDrivers.filter((d) => d.status === 'Running');
                        if (runningDrivers.length > 0) {
                            let names = [];
                            let mobiles = [];
                            let seenNames = new Set();
                            let seenMobiles = new Set();
                            runningDrivers.forEach((d) => {
                                let nameVal = String(d.driver_name || '').trim();
                                if (nameVal && nameVal !== '-' && !seenNames.has(nameVal.toLowerCase())) {
                                    seenNames.add(nameVal.toLowerCase());
                                    names.push(nameVal);
                                }
                                let mobVal = String(d.driver_mobile || '').trim();
                                if (mobVal && mobVal !== '-' && !seenMobiles.has(mobVal)) {
                                    seenMobiles.add(mobVal);
                                    mobiles.push(mobVal);
                                }
                            });
                            if (names.length > 0) row.driver_name = names.join(' & ');
                            if (mobiles.length > 0) row.driver_mobile = mobiles.join(' & ');
                        }

                        let sLog = sites.find((s) => s.plate_no === row.plate_no);
                        row.current_site_status = sLog ? sLog.status : 'N/A';
                        row.latest_site_log_id = sLog ? sLog.id : null;
                        row.site_start_date = sLog && sLog.start_date !== '-' ? sLog.start_date : '';
                        row.site_end_date = sLog && sLog.end_date !== '-' ? sLog.end_date : '';
                        if (sLog && sLog.site_name) row.site_name = sLog.site_name;
                        if (sLog && sLog.project_name !== undefined) row.project_name = sLog.project_name || '';
                        if (sLog && sLog.client_name !== undefined) row.client_name = sLog.client_name || '';
                        if (sLog && sLog.payment_gap !== undefined) row.payment_gap = sLog.payment_gap ?? '';

                        let curSiteName = sLog && sLog.site_name ? sLog.site_name.trim().toUpperCase() : '';
                        let rLog = rates.find((r) => {
                            let pMatch =
                                (r.plate_no || '').trim().toUpperCase() === (row.plate_no || '').trim().toUpperCase();
                            let sMatch =
                                !r.site_name ||
                                r.site_name.trim() === '' ||
                                r.site_name.trim().toUpperCase() === curSiteName;
                            return pMatch && sMatch && r.status === 'Running';
                        });
                        if (!rLog) {
                            rLog = rates.find(
                                (r) =>
                                    (r.plate_no || '').trim().toUpperCase() ===
                                        (row.plate_no || '').trim().toUpperCase() && r.status === 'Running',
                            );
                        }

                        function formatCleanRate(val) {
                            if (val === null || val === undefined || val === '' || val === 'null') return '';
                            let num = parseFloat(val);
                            if (isNaN(num)) return val;
                            return num % 1 !== 0 ? num.toFixed(2) : num.toString();
                        }

                        row.site_rate =
                            rLog && rLog.rate
                                ? formatCleanRate(rLog.rate)
                                : formatCleanRate(sLog && sLog.rate ? sLog.rate : row.rate || '');
                        row.site_old_veh = sLog && sLog.old_vehicle_no ? sLog.old_vehicle_no : '';
                        row.site_new_veh = sLog && sLog.new_vehicle_no ? sLog.new_vehicle_no : '';
                        row.field_co = sLog && sLog.field_co ? sLog.field_co : row.field_co || '';
                        row.site_co = sLog && sLog.site_co ? sLog.site_co : row.site_co || '';

                        let oLog = owners.find((o) => o.plate_no === row.plate_no && o.status === 'Running');
                        if (oLog) {
                            row.owner_name = oLog.owner_name || row.owner_name || '';
                            row.owner_mobile = oLog.owner_mobile || row.owner_mobile || '';
                            row.vat = oLog.vat || row.vat || 'No';
                            row.vat_no = oLog.vat_no !== undefined ? oLog.vat_no || '' : row.vat_no || '';
                            row.ledger_folio =
                                oLog.ledger_folio !== undefined && oLog.ledger_folio !== null
                                    ? oLog.ledger_folio
                                    : row.ledger_folio || '';
                            row.company_display_name_ =
                                oLog.company_display_name !== undefined
                                    ? oLog.company_display_name || ''
                                    : row.company_display_name_ || '';
                            row.company_display_name = row.company_display_name_;
                            row.company_arabic_name =
                        oLog.company_arabic_name !== undefined
                            ? oLog.company_arabic_name || ''
                            : row.company_arabic_name || '';
                        }
                        return row;
                    });

                    // Row count-ൽ വ്യത്യാസമുണ്ടെങ്കിൽ (വാഹനം ആഡ് ചെയ്താലോ ഡിലീറ്റ് ചെയ്താലോ) ഫുൾ റെൻഡർ ചെയ്യണം
                    if (freshTableData.length !== tableData.length) {
                        const activeInTable =
                            document.activeElement &&
                            document.activeElement.closest &&
                            document.activeElement.closest('#dbBody');
                        if (activeInTable) {
                            lastKnownSyncVersion = null;
                        } else {
                            const scrollContainer =
                                document.querySelector('.table-wrapper, .table-container') ||
                                document.getElementById('dbBody')?.closest('div');
                            const prevTop = scrollContainer ? scrollContainer.scrollTop : 0;
                            const prevLeft = scrollContainer ? scrollContainer.scrollLeft : 0;
                            tableData = freshTableData;
                            renderTable();
                            if (scrollContainer) {
                                scrollContainer.scrollTop = prevTop;
                                scrollContainer.scrollLeft = prevLeft;
                            }
                        }
                    } else {
                        // വാല്യൂസ് മാത്രം മാറിയിട്ടുണ്ടെങ്കിൽ UI ഫ്ലിക്കർ ആവാതെ, ഫിൽറ്റർ/റോ സ്ഥാനങ്ങൾ മാറാതെ സൈലന്റ് ആയി അപ്ഡേറ്റ് ചെയ്യുന്നു
                        updateTableCellsInPlace(freshTableData);
                    }
                }
            }
        } catch (e) {
            console.warn('Background sync paused:', e.message);
        } finally {
            isSyncing = false;
        }
    }, 1500);
}

// 🟢 Prevent mouse wheel scroll from changing focused <input type="number"> values
document.addEventListener(
    'wheel',
    function () {
        const active = document.activeElement;
        if (active && active.tagName === 'INPUT' && active.type === 'number') {
            active.blur();
        }
    },
    { passive: true },
);

(async function bootApp() {
    const isSessionValid = await verifySessionOnEntry(true);
    if (isSessionValid) {
        await initDB();
        startLiveSyncWorker();
    }
})();

async function editPlateNo() {
    const oldPlate = activeRowPlate;
    document.getElementById('rowContextMenu').style.display = 'none';

    const newPlate = await customPrompt('Edit Plate No', `Enter new Plate No for ${oldPlate}:`);

    if (!newPlate || newPlate.trim() === '' || newPlate.trim().toUpperCase() === oldPlate.toUpperCase()) {
        return;
    }

    const changeReason = await customPrompt(
        'Reason for Change',
        'Enter reason (e.g., Istimara renewal, Plate replacement):',
    );

    const todayStr = new Date().toLocaleDateString('en-CA');
    const changeDate = (await customPrompt('Effective Change Date (YYYY-MM-DD)', `Effective date:`)) || todayStr;

    showStatus('Updating...', 'saving');

    try {
        const res = await safeFetch('/timesheet/api/db/update-plate-no', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: 'Bearer ' + token,
            },
            body: JSON.stringify({
                old_plate_no: oldPlate,
                new_plate_no: newPlate,
                change_date: changeDate,
                reason: changeReason || '',
            }),
        });

        if (res.success) {
            const finalNewPlate = res.new_plate_no;
            let rowData = tableData.find((x) => x.plate_no === oldPlate);
            if (rowData) {
                rowData.plate_no = finalNewPlate;
            }

            const plateInput = document.querySelector(`input.primary-col[value="${oldPlate}"]`);
            if (plateInput) {
                plateInput.value = finalNewPlate;
                plateInput.setAttribute('value', finalNewPlate);
                plateInput.setAttribute('oncontextmenu', `openRowMenu(event, '${finalNewPlate}')`);

                const tr = plateInput.closest('tr');
                const elementsWithDataPlate = tr.querySelectorAll('[data-plate]');
                elementsWithDataPlate.forEach((el) => {
                    el.setAttribute('data-plate', finalNewPlate);
                });

                const logButtons = tr.querySelectorAll('.cell-log-btn');
                logButtons.forEach((btn) => {
                    const currentOnclick = btn.getAttribute('onclick');
                    if (currentOnclick) {
                        const newOnclick = currentOnclick.replace(`'${oldPlate}'`, `'${finalNewPlate}'`);
                        btn.setAttribute('onclick', newOnclick);
                    }
                });

                const inputsWithOnchange = tr.querySelectorAll('[onchange*="fastUpdateLog"]');
                inputsWithOnchange.forEach((input) => {
                    const currentOnchange = input.getAttribute('onchange');
                    if (currentOnchange) {
                        const newOnchange = currentOnchange.replace(`'${oldPlate}'`, `'${finalNewPlate}'`);
                        input.setAttribute('onchange', newOnchange);
                    }
                });
            }

            showStatus('✓ Saved', 'saved');
            customAlert(
                'Success',
                `Plate No successfully updated from ${oldPlate} to ${finalNewPlate} across all history logs.`,
            );
        } else {
            customAlert('Error', res.message);
            showStatus('Error', 'error');
        }
    } catch (e) {
        customAlert('Error', 'Failed to update Plate No.');
        showStatus('Error', 'error');
    }
}

function toggleDarkMode() {
    const isDark = document.body.classList.toggle('dark-mode');
    localStorage.setItem('timesheetTheme', isDark ? 'dark' : 'light');
    document.getElementById('userDropdownMenu').style.display = 'none';
}

document.addEventListener('DOMContentLoaded', () => {
    const savedTheme = localStorage.getItem('timesheetTheme');
    if (savedTheme === 'dark') {
        document.body.classList.add('dark-mode');
    }
});
