let isEditMode = false;
let empDataMap = {};
let autoLogoutTimer;
let expensesData = [];
let lockedMonths = null; // null = lock status unknown, treated as locked

function isDateLocked(date) {
    return !lockedMonths || lockedMonths.has(String(date).slice(0, 7));
}

// Custom Alert & Confirm Logic (Replaces native browser popups)
function showCustomAlert(message, isConfirm = false, onConfirm = null) {
    document.getElementById('customAlertMessage').innerText = message;
    document.getElementById('customAlertModal').style.display = 'flex';

    if (isConfirm) {
        document.getElementById('alertBtnContainer').style.display = 'none';
        document.getElementById('confirmBtnContainer').style.display = 'flex';
        document.getElementById('customAlertTitle').innerText = 'Confirm Action';

        document.getElementById('customConfirmBtn').onclick = () => {
            closeCustomAlert();
            if (onConfirm) onConfirm();
        };
    } else {
        document.getElementById('alertBtnContainer').style.display = 'flex';
        document.getElementById('confirmBtnContainer').style.display = 'none';
        document.getElementById('customAlertTitle').innerText = 'Message';
    }
}

function closeCustomAlert() {
    document.getElementById('customAlertModal').style.display = 'none';
}

function showCardToast(message, isError = false) {
    let container = document.getElementById('cardToastContainer');
    if (!container) {
        container = document.createElement('div');
        container.id = 'cardToastContainer';
        container.style.cssText =
            'position:fixed;bottom:20px;right:20px;z-index:11000;display:flex;flex-direction:column;gap:8px;pointer-events:none;';
        document.body.appendChild(container);
    }
    const t = document.createElement('div');
    t.textContent = message;
    t.style.cssText = `padding:10px 16px;border-radius:8px;color:#fff;font-size:13px;font-weight:600;background:${
        isError ? '#dc2626' : '#15803d'
    };box-shadow:0 8px 20px rgba(0,0,0,0.22);transform:translateX(120%);transition:transform 0.25s ease,opacity 0.25s ease;opacity:0;`;
    container.appendChild(t);
    requestAnimationFrame(() => {
        t.style.transform = 'translateX(0)';
        t.style.opacity = '1';
    });
    setTimeout(() => {
        t.style.transform = 'translateX(120%)';
        t.style.opacity = '0';
        setTimeout(() => t.remove(), 260);
    }, 2600);
}

// Override default window.alert globally across the script
window.alert = function (message) {
    showCustomAlert(message);
};

document.addEventListener('DOMContentLoaded', async () => {
    setDefaultDates();

    const expiry = sessionStorage.getItem('emp_auth_expiry');
    if (expiry && Date.now() < parseInt(expiry)) {
        document.getElementById('pinModal').style.display = 'none';
        loadDropdown();

        const timeLeft = parseInt(expiry) - Date.now();
        autoLogoutTimer = setTimeout(executeLogout, timeLeft);
    } else {
        sessionStorage.removeItem('emp_auth_expiry');
        document.getElementById('pinModal').style.display = 'flex';
        document.getElementById('pinInput').focus();
    }
});

function goBack() {
    if (document.referrer) window.location.href = document.referrer;
    else window.history.back();
}

function executeLogout() {
    sessionStorage.removeItem('emp_auth_expiry');
    sessionStorage.removeItem('emp_token');
    alert('Session Expired. Please login again.');
    window.location.reload();
}

async function loadDropdown() {
    const token = sessionStorage.getItem('emp_token');

    if (!token) {
        executeLogout();
        return;
    }

    try {
        const res = await fetch('/api/employees', {
            headers: { Authorization: `Bearer ${token}` },
        });

        if (!res.ok) throw new Error('Unauthorized');

        const employees = await res.json();
        const select = document.getElementById('empSelect');
        select.innerHTML = '<option value="">Select Employee</option>';

        employees.forEach((emp) => {
            empDataMap[emp.id] = emp;
            const option = document.createElement('option');
            option.value = emp.id;
            option.text = emp.name;
            select.appendChild(option);
        });
    } catch (e) {
        console.error('Dropdown load error or token expired', e);
        executeLogout();
    }
}

async function verifyPin() {
    const pin = document.getElementById('pinInput').value;
    if (!pin) return;

    try {
        const res = await fetch('/api/employees/verify-pin', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ pin }),
        });
        const data = await res.json();

        if (data.success) {
            sessionStorage.setItem('emp_token', data.token);
            sessionStorage.setItem('emp_auth_expiry', Date.now() + 1800000);
            document.getElementById('pinModal').style.display = 'none';
            loadDropdown();
            autoLogoutTimer = setTimeout(executeLogout, 1800000);
        } else {
            alert('Incorrect Security Code! Redirecting...');
            goBack();
        }
    } catch (err) {
        alert('Server error verifying PIN.');
        goBack();
    }
}

let isMonthlyDateMode = true;
let fetchGeneration = 0;
let empFetchAbortController = null;

function setDefaultDates() {
    const today = new Date();
    const mSel = document.getElementById('cardMonthSel');
    const yInp = document.getElementById('cardYearInp');
    if (mSel) mSel.value = String(today.getMonth());
    if (yInp) yInp.value = today.getFullYear();
    syncMonthToDates(false);
}

function syncMonthToDates(autoFetch = false) {
    const mSel = document.getElementById('cardMonthSel');
    const yInp = document.getElementById('cardYearInp');
    if (!mSel || !yInp) return;

    const month = parseInt(mSel.value, 10);
    const year = parseInt(yInp.value, 10) || new Date().getFullYear();
    const firstDay = new Date(year, month, 1);
    const lastDay = new Date(year, month + 1, 0);

    const fmt = (d) =>
        `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    document.getElementById('dateFrom').value = fmt(firstDay);
    document.getElementById('dateTo').value = fmt(lastDay);

    if (autoFetch && document.getElementById('empSelect').value) {
        fetchData();
    }
}

let isSwitchingEmployee = false;
const activeSavePromises = new Set();

function trackSave(promise) {
    activeSavePromises.add(promise);
    promise.finally(() => activeSavePromises.delete(promise));
    return promise;
}

async function shiftEmployee(delta) {
    if (isSwitchingEmployee) return;
    const select = document.getElementById('empSelect');
    if (!select || select.options.length <= 1) return;

    const curIdx = select.selectedIndex;
    let nextIdx;
    if (curIdx <= 0) {
        nextIdx = delta > 0 ? 1 : select.options.length - 1;
    } else {
        nextIdx = curIdx + delta;
        if (nextIdx < 1) nextIdx = 1;
        if (nextIdx >= select.options.length) nextIdx = select.options.length - 1;
    }
    if (nextIdx === curIdx || !select.options[nextIdx]) return;

    const keepEditMode = isEditMode;
    isSwitchingEmployee = true;
    const navBtns = document.querySelectorAll('.emp-nav-btn, [onclick*="shiftEmployee"]');
    navBtns.forEach((b) => (b.disabled = true));

    try {
        // 1. In edit mode, blur active cell and flush ALL saves for current employee first
        if (keepEditMode && select.value) {
            if (document.activeElement && document.activeElement.isContentEditable) {
                document.activeElement.blur();
            }
            const curEmpId = select.value;
            const rows = Array.from(document.querySelectorAll('#tableBody tr')).filter(
                (r) => r.dataset.empId === curEmpId,
            );
            const results = await Promise.all([
                ...Array.from(activeSavePromises),
                ...rows.map((row) => calculateAndSaveRow(row, false)),
            ]);
            if (results.some((ok) => ok === false)) {
                showCardToast('Save failed! Employee switch blocked to prevent data loss.', true);
                return;
            }
        } else if (activeSavePromises.size > 0) {
            await Promise.all(Array.from(activeSavePromises));
        }

        // 2. Switch employee ONLY after current employee's data is safely saved
        select.selectedIndex = nextIdx;
        await fetchData();

        // 3. Preserve Edit Mode cleanly on the newly loaded employee card
        if (keepEditMode && document.getElementById('editBtn').style.display !== 'none') {
            isEditMode = true;
            const btn = document.getElementById('editBtn');
            const printArea = document.getElementById('printArea');
            if (btn) {
                btn.innerText = 'Lock / View Mode';
                btn.classList.add('locked');
            }
            if (printArea) printArea.classList.add('edit-mode-active');
            document.querySelectorAll('.editable').forEach((cell) => {
                cell.setAttribute('contenteditable', 'true');
                cell.classList.add('active');
            });
            const expSec = document.getElementById('expenseSection');
            if (expSec) expSec.style.display = 'block';
            renderExpenses();
        }
    } finally {
        isSwitchingEmployee = false;
        navBtns.forEach((b) => (b.disabled = false));
    }
}

function shiftCardMonth(delta) {
    const mSel = document.getElementById('cardMonthSel');
    const yInp = document.getElementById('cardYearInp');
    if (!mSel || !yInp) return;

    let m = parseInt(mSel.value, 10) + delta;
    let y = parseInt(yInp.value, 10) || new Date().getFullYear();
    if (m < 0) {
        m = 11;
        y -= 1;
    } else if (m > 11) {
        m = 0;
        y += 1;
    }
    mSel.value = String(m);
    yInp.value = y;
    syncMonthToDates(true);
}

function toggleDateFilterMode() {
    isMonthlyDateMode = !isMonthlyDateMode;
    const btn = document.getElementById('dateModeToggleBtn');
    const monthGroup = document.getElementById('monthPickerGroup');
    const customGroup = document.getElementById('customDateGroup');

    if (isMonthlyDateMode) {
        btn.innerText = '📅 Monthly';
        monthGroup.style.display = 'inline-flex';
        customGroup.style.display = 'none';
        syncMonthToDates(Boolean(document.getElementById('empSelect').value));
    } else {
        btn.innerText = '📆 Dates';
        monthGroup.style.display = 'none';
        customGroup.style.display = 'inline-flex';
    }
}

function executeToggleEditMode() {
    isEditMode = !isEditMode;
    const btn = document.getElementById('editBtn');
    const editables = document.querySelectorAll('.editable');
    const printArea = document.getElementById('printArea');

    if (isEditMode) {
        btn.innerText = 'Lock / View Mode';
        btn.classList.add('locked');
        printArea.classList.add('edit-mode-active');

        editables.forEach((cell) => {
            cell.setAttribute('contenteditable', 'true');
            cell.classList.add('active');
        });

        document.getElementById('expenseSection').style.display = 'block';
        renderExpenses();
    } else {
        btn.innerText = 'Enable Edit Mode';
        btn.classList.remove('locked');
        printArea.classList.remove('edit-mode-active');

        editables.forEach((cell) => {
            cell.setAttribute('contenteditable', 'false');
            cell.classList.remove('active');
        });

        document.querySelectorAll('#tableBody tr').forEach((row) => calculateAndSaveRow(row, false));

        renderExpenses();
    }
}

function getNonFridayDaysInMonth(year, monthIndex) {
    const daysInMonth = new Date(year, monthIndex + 1, 0).getDate();
    let count = 0;
    for (let day = 1; day <= daysInMonth; day++) {
        if (new Date(year, monthIndex, day).getDay() !== 5) {
            count++;
        }
    }
    return count;
}

function getDatesInRange(startDate, endDate) {
    const dates = [];
    const date = new Date(startDate);
    while (date <= endDate) {
        dates.push(new Date(date));
        date.setDate(date.getDate() + 1);
    }
    return dates;
}

function calcHours(start, end) {
    let s = parseFloat(start),
        e = parseFloat(end);
    if (isNaN(s) || isNaN(e)) return 0;
    if (e < s) e += 24;
    return e - s;
}

function formatVal(val) {
    if (val === 0 || val === '0' || val === '' || val === null || val === undefined) return '';
    let num = parseFloat(val);
    if (isNaN(num)) return val;
    return num === 0 ? '' : Number.isInteger(num) ? num.toString() : num.toFixed(2);
}

async function fetchData() {
    const empId = document.getElementById('empSelect').value;
    if (!empId) return alert('Please select Employee');

    const emp = empDataMap[empId];
    const dateFrom = document.getElementById('dateFrom').value;
    const dateTo = document.getElementById('dateTo').value;
    const token = sessionStorage.getItem('emp_token');

    if (!dateFrom || !dateTo) return alert('Please select both dates.');
    if (!token) return executeLogout();

    if (empFetchAbortController) {
        empFetchAbortController.abort();
    }
    empFetchAbortController = new AbortController();
    const currentGen = ++fetchGeneration;

    document.getElementById('displayName').innerText = emp.name;
    document.getElementById('displayMobile').innerText = `Mob: ${emp.mobile || '-'}`;

    let effectiveBaseSalary = parseFloat(emp.base_salary) || 0;
    try {
        const histRes = await fetch(`/api/employees/${empId}/salary-history`, {
            headers: { Authorization: `Bearer ${token}` },
        });
        if (histRes.ok) {
            const historyList = await histRes.json();
            const matched = historyList.find((h) => {
                const sDate = h.start_date.split('T')[0];
                const eDate = h.end_date ? h.end_date.split('T')[0] : '9999-12-31';
                return sDate <= dateTo && eDate >= dateFrom;
            });
            if (matched) {
                effectiveBaseSalary = parseFloat(matched.base_salary);
            }
        }
    } catch (err) {
        console.error('Error fetching salary history for card', err);
    }

    emp.current_effective_salary = effectiveBaseSalary;
    document.getElementById('dispBaseSal').innerText = effectiveBaseSalary.toFixed(2);
    document.getElementById('dispShiftHrs').innerText = emp.shift_hours || 10;

    const fmt = { day: '2-digit', month: 'short', year: 'numeric' };
    document.getElementById('displayPeriod').innerText =
        `${new Date(dateFrom).toLocaleDateString('en-GB', fmt)} - ${new Date(dateTo).toLocaleDateString('en-GB', fmt)}`;

    try {
        const [res, expRes, lockRes] = await Promise.all([
            fetch(`/api/employees/logs?empId=${empId}&from=${dateFrom}&to=${dateTo}`, {
                headers: { Authorization: `Bearer ${token}` },
                signal: empFetchAbortController.signal,
            }),
            fetch(`/api/employees/expenses?empId=${empId}&from=${dateFrom}&to=${dateTo}`, {
                headers: { Authorization: `Bearer ${token}` },
                signal: empFetchAbortController.signal,
            }),
            fetch('/api/employees/locked-months', {
                headers: { Authorization: `Bearer ${token}` },
                signal: empFetchAbortController.signal,
            }),
        ]);
        if (currentGen !== fetchGeneration) return;
        if (!res.ok) throw new Error('Fetch failed');
        const logs = await res.json();
        lockedMonths = lockRes.ok ? new Set(await lockRes.json()) : null;
        if (currentGen !== fetchGeneration) return;

        // Hide the Edit button when every date in the period is locked
        const allLocked = getDatesInRange(new Date(dateFrom), new Date(dateTo)).every((d) =>
            isDateLocked(d.toLocaleDateString('en-CA')),
        );
        const editBtn = document.getElementById('editBtn');
        editBtn.style.display = allLocked ? 'none' : '';
        if (allLocked && isEditMode) {
            isEditMode = false;
            editBtn.innerText = '✏️ Edit';
            editBtn.classList.remove('locked');
            document.getElementById('printArea').classList.remove('edit-mode-active');
        }

        if (expRes.ok) {
            expensesData = await expRes.json();
        } else {
            expensesData = [];
        }
        if (currentGen !== fetchGeneration) return;

        const logMap = {};
        logs.forEach((l) => {
            logMap[l.log_date] = l;
        });

        const tbody = document.getElementById('tableBody');
        tbody.innerHTML = '';

        const dates = getDatesInRange(new Date(dateFrom), new Date(dateTo));
        const daysOfWeek = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

        dates.forEach((d) => {
            const dateStrDB = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
            const logDateUI = d.toLocaleDateString('en-GB', {
                day: '2-digit',
                month: 'short',
                year: 'numeric',
            });
            const dayNameFull = daysOfWeek[d.getDay()];
            const dayNameShort = dayNameFull.substring(0, 3);
            const log = logMap[dateStrDB] || {};

            const isFriday = dayNameFull === 'Friday';
            const nonFriCount = getNonFridayDaysInMonth(d.getFullYear(), d.getMonth());
            const is31stDay = d.getDate() === 31 && nonFriCount > 26;
            const isAllOvertime = isFriday || is31stDay;

            const rowCls = isFriday ? 'class="friday-row"' : '';
            const isLocked = isDateLocked(dateStrDB);
            const editableState = isLocked
                ? 'contenteditable="false"'
                : isEditMode
                  ? 'contenteditable="true" class="editable active"'
                  : 'contenteditable="false" class="editable"';

            tbody.innerHTML += `<tr ${rowCls} data-emp-id="${empId}" data-date="${dateStrDB}" data-day="${dayNameFull}" data-all-ot="${isAllOvertime}" data-locked="${isLocked}">
                        <td style="white-space: nowrap;">${logDateUI}</td>
                        <td>${dayNameShort}</td>
                        <td ${editableState} data-field="shift_start">${formatVal(log.shift_start)}</td>
                        <td ${editableState} data-field="shift_end">${formatVal(log.shift_end)}</td>
                        <td ${editableState} data-field="absent">${log.absent || ''}</td>
                        <td ${editableState} data-field="break_start">${formatVal(log.break_start)}</td>
                        <td ${editableState} data-field="break_end">${formatVal(log.break_end)}</td>
                        <td ${editableState} data-field="remarks">${log.remarks || ''}</td>
                        <td data-calc="break_hr">${formatVal(log.break_hr)}</td>
                        <td data-calc="shift_hr">${formatVal(log.shift_hr)}</td>
                        <td data-calc="worked_hr">${formatVal(log.worked_hr)}</td>
                        <td class="normal-col" data-calc="normal_hr">${formatVal(log.normal_hr)}</td>
                        <td class="ot-col" data-calc="ot_hr">${formatVal(log.ot_hr)}</td>
                    </tr>`;
        });

        const hasLocked = dates.some((d) => isDateLocked(d.toLocaleDateString('en-CA')));
        if (hasLocked) showCardToast('🔒 Locked month: read only', true);

        attachEditListeners();
        document.querySelectorAll('#tableBody tr').forEach((row) => calculateAndSaveRow(row, true));

        renderExpenses();
    } catch (error) {
        if (error && error.name === 'AbortError') return;
        alert('Fetch error. Please verify PIN again.');
        sessionStorage.removeItem('emp_token');
    }
}

// 🟢 ALL EXPENSE RELATED FUNCTIONS 🟢
function renderExpenses() {
    const tbody = document.getElementById('expenseBody');
    tbody.innerHTML = '';
    let totalExp = 0;

    const editableAttr = isEditMode ? 'contenteditable="true" class="editable-exp active"' : 'contenteditable="false"';

    expensesData.forEach((exp) => {
        totalExp += parseFloat(exp.amount);
        const dStr = new Date(exp.exp_date).toLocaleDateString('en-GB', {
            day: '2-digit',
            month: 'short',
            year: 'numeric',
        });
        const locked = isDateLocked(exp.exp_date);
        const attr = locked ? 'contenteditable="false"' : editableAttr;
        tbody.innerHTML += `
            <tr data-exp-id="${exp.id}">
                <td>${dStr}</td>
                <td ${attr} data-field="description" style="white-space: pre-wrap; font-weight: normal;">${exp.description}</td>
                <td ${attr} data-field="amount" style="text-align: right; font-weight: bold;">${parseFloat(exp.amount).toFixed(2)}</td>
                <td class="edit-only table-cell no-export" style="text-align: center;">
                    <button style="background: #dc3545; color: white; border: none; padding: 3px 8px; border-radius: 4px; cursor: pointer; font-weight:bold;" onclick="deleteExpense(${exp.id})" ${locked ? 'hidden' : ''}>✖</button>
                </td>
            </tr>
        `;
    });

    document.getElementById('totExpenseAmt').innerText = totalExp.toFixed(2);

    const expSection = document.getElementById('expenseSection');
    if (expensesData.length === 0 && !isEditMode) {
        expSection.style.display = 'none';
    } else {
        expSection.style.display = 'block';
    }

    if (isEditMode) attachExpenseEditListeners();
    updateSummary();
}

function attachExpenseEditListeners() {
    document.querySelectorAll('.editable-exp').forEach((cell) => {
        cell.addEventListener('blur', async function () {
            const tr = this.closest('tr');
            const id = tr.dataset.expId;
            const desc = tr.querySelector('[data-field="description"]').innerText.trim();
            const amt = tr.querySelector('[data-field="amount"]').innerText.trim();

            let exp = expensesData.find((e) => e.id == id);
            if (exp && (exp.description !== desc || exp.amount != amt)) {
                exp.description = desc;
                exp.amount = amt || 0;

                document.getElementById('totExpenseAmt').innerText = expensesData
                    .reduce((sum, item) => sum + parseFloat(item.amount), 0)
                    .toFixed(2);
                updateSummary();
                await updateExpenseAPI(id, desc, amt);
            }
        });
    });
}

async function updateExpenseAPI(id, desc, amt) {
    const token = sessionStorage.getItem('emp_token');
    document.getElementById('saveIndicator').style.display = 'block';
    try {
        const res = await fetch(`/api/employees/expenses/${id}`, {
            method: 'PUT',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({ description: desc, amount: amt }),
        });
        const data = await res.json().catch(() => ({}));
        document.getElementById('saveIndicator').style.display = 'none';
        if (!res.ok || data.success === false) {
            alert(data.message || 'Error updating expense');
        }
    } catch (e) {
        document.getElementById('saveIndicator').style.display = 'none';
        alert('Error updating expense');
    }
}

async function saveNewExpense() {
    const empId = document.getElementById('empSelect').value;
    const date = document.getElementById('newExpDate').value;
    const desc = document.getElementById('newExpDesc').value.trim();
    const amt = document.getElementById('newExpAmt').value;

    if (!empId || !date || !desc || !amt) return alert('Please fill all expense fields!');

    const token = sessionStorage.getItem('emp_token');
    document.getElementById('saveIndicator').style.display = 'block';

    try {
        const res = await fetch('/api/employees/expenses/save', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({
                emp_id: empId,
                exp_date: date,
                description: desc,
                amount: amt,
            }),
        });
        const data = await res.json();

        document.getElementById('saveIndicator').style.display = 'none';
        if (data.success) {
            expensesData.push(data.expense);
            document.getElementById('newExpDate').value = '';
            document.getElementById('newExpDesc').value = '';
            document.getElementById('newExpAmt').value = '';
            renderExpenses();
        } else {
            alert(data.message || 'Failed to add expense');
        }
    } catch (e) {
        document.getElementById('saveIndicator').style.display = 'none';
        alert('Server Error');
    }
}

function deleteExpense(id) {
    showCustomAlert('Are you sure you want to delete this record?', true, async () => {
        const token = sessionStorage.getItem('emp_token');
        document.getElementById('saveIndicator').style.display = 'block';

        try {
            const res = await fetch(`/api/employees/expenses/${id}`, {
                method: 'DELETE',
                headers: { Authorization: `Bearer ${token}` },
            });

            document.getElementById('saveIndicator').style.display = 'none';
            if (res.ok) {
                expensesData = expensesData.filter((e) => e.id !== id);
                renderExpenses();
            } else {
                const data = await res.json().catch(() => ({}));
                alert(data.message || 'Error deleting expense');
            }
        } catch (e) {
            document.getElementById('saveIndicator').style.display = 'none';
            alert('Server Error');
        }
    });
}
// =========================================== //

function attachEditListeners() {
    document.querySelectorAll('.editable').forEach((cell) => {
        cell.addEventListener('blur', function () {
            if (isEditMode) calculateAndSaveRow(this.closest('tr'), false);
        });

        cell.addEventListener('keydown', function (e) {
            if (!isEditMode) return;

            if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
                e.preventDefault();
                let currentCell = this;
                let currentRow = currentCell.closest('tr');
                let cellIndex = Array.from(currentRow.children).indexOf(currentCell);
                let targetCell = null;

                if (e.key === 'ArrowRight') {
                    targetCell = currentCell.nextElementSibling;
                    while (targetCell && !targetCell.classList.contains('editable')) {
                        targetCell = targetCell.nextElementSibling;
                    }
                } else if (e.key === 'ArrowLeft') {
                    targetCell = currentCell.previousElementSibling;
                    while (targetCell && !targetCell.classList.contains('editable')) {
                        targetCell = targetCell.previousElementSibling;
                    }
                } else if (e.key === 'ArrowDown') {
                    let nextRow = currentRow.nextElementSibling;
                    if (nextRow) targetCell = nextRow.children[cellIndex];
                } else if (e.key === 'ArrowUp') {
                    let prevRow = currentRow.previousElementSibling;
                    if (prevRow) targetCell = prevRow.children[cellIndex];
                }

                if (targetCell && targetCell.classList.contains('editable')) {
                    targetCell.focus();
                }
            } else if (e.key === 'Enter') {
                e.preventDefault();
                calculateAndSaveRow(this.closest('tr'), false);

                let currentRow = this.closest('tr');
                let cellIndex = Array.from(currentRow.children).indexOf(this);
                let nextRow = currentRow.nextElementSibling;
                if (nextRow && nextRow.children[cellIndex].classList.contains('editable')) {
                    nextRow.children[cellIndex].focus();
                }
            }
        });
    });
}

async function calculateAndSaveRow(row, isInitialLoad = false) {
    // ടേബിൾ റോയിൽ കൃത്യമായി അറ്റാച്ച് ചെയ്ത empId ഇല്ലെങ്കിൽ യാതൊരു കാരണവശാലും സേവ് ചെയ്യരുത്
    const empId = row.dataset.empId;
    if (!empId) {
        console.warn('Save aborted: No employee ID bound to this row.');
        return;
    }

    // Locked month: keep the stored values, never recalculate or save
    if (row.dataset.locked === 'true') {
        updateSummary();
        return;
    }

    const dateStr = row.dataset.date;
    const dayName = row.dataset.day;
    const isAllOvertime = row.dataset.allOt === 'true';
    const empShiftHrPerDay = parseFloat(empDataMap[empId].shift_hours) || 10;

    const getVal = (field) => row.querySelector(`[data-field="${field}"]`).innerText.trim();
    const setCalc = (field, val) => {
        row.querySelector(`[data-calc="${field}"]`).innerText = formatVal(val);
    };

    const sStart = getVal('shift_start');
    const sEnd = getVal('shift_end');
    const bStart = getVal('break_start');
    const bEnd = getVal('break_end');
    const absentRaw = getVal('absent').toLowerCase().trim();

    let isAbsent = false,
        isIdle = false,
        isNumericOverride = false,
        overrideValue = 0;

    if (['ab', 'absent'].includes(absentRaw)) isAbsent = true;
    else if (['id', 'ideal'].includes(absentRaw)) isIdle = true;
    else if (absentRaw !== '' && !isNaN(parseFloat(absentRaw))) {
        isNumericOverride = true;
        overrideValue = parseFloat(absentRaw);
    }

    let breakHr = 0,
        workedHr = 0,
        normalHr = 0,
        otHr = 0,
        displayWorked = '';
    let shiftHr = isAllOvertime ? 0 : empShiftHrPerDay;

    if (isAbsent) {
        row.querySelector('[data-field="absent"]').innerText = 'AB';
        displayWorked = 'AB';
        normalHr = 0;
        otHr = 0;
    } else if (isIdle) {
        row.querySelector('[data-field="absent"]').innerText = 'ID';
        displayWorked = 'ID';
        normalHr = shiftHr;
        otHr = 0;
    } else if (isNumericOverride) {
        displayWorked = overrideValue;
        if (isAllOvertime) {
            normalHr = 0;
            otHr = overrideValue;
        } else {
            normalHr = Math.min(overrideValue, empShiftHrPerDay);
            otHr = overrideValue > empShiftHrPerDay ? overrideValue - empShiftHrPerDay : 0;
        }
    } else if (sStart && sEnd) {
        let totalPresence = calcHours(sStart, sEnd);
        if (bStart && bEnd) breakHr = calcHours(bStart, bEnd);

        workedHr = Math.max(0, totalPresence - breakHr);
        displayWorked = workedHr;

        if (isAllOvertime) {
            normalHr = 0;
            otHr = workedHr;
        } else {
            normalHr = Math.min(workedHr, empShiftHrPerDay);
            otHr = workedHr > empShiftHrPerDay ? workedHr - empShiftHrPerDay : 0;
        }
    } else {
        row.querySelector('[data-field="absent"]').innerText = getVal('absent');
    }

    setCalc('shift_hr', shiftHr);
    setCalc('break_hr', breakHr);
    setCalc('worked_hr', displayWorked);
    setCalc('normal_hr', normalHr);
    setCalc('ot_hr', otHr);

    updateSummary();

    if (isInitialLoad) return;

    const payload = {
        emp_id: empId,
        log_date: dateStr,
        day_name: dayName,
        shift_start: sStart ? parseFloat(sStart) : null,
        shift_end: sEnd ? parseFloat(sEnd) : null,
        absent: row.querySelector('[data-field="absent"]').innerText,
        break_start: bStart ? parseFloat(bStart) : null,
        break_end: bEnd ? parseFloat(bEnd) : null,
        remarks: getVal('remarks'),
        break_hr: breakHr,
        shift_hr: shiftHr,
        worked_hr: String(displayWorked),
        normal_hr: normalHr,
        ot_hr: otHr,
    };

    const token = sessionStorage.getItem('emp_token');
    if (!token) return;

    document.getElementById('saveIndicator').style.display = 'block';
    const saveReq = (async () => {
        try {
            const res = await fetch('/api/employees/logs/save', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${token}`,
                },
                body: JSON.stringify(payload),
            });

            if (res.status === 423) alert('This month is locked. Change not saved.');
            if (!res.ok) throw new Error('Save Failed');

            setTimeout(() => (document.getElementById('saveIndicator').style.display = 'none'), 500);
            return true;
        } catch (e) {
            document.getElementById('saveIndicator').innerText = 'Save Failed!';
            document.getElementById('saveIndicator').style.background = '#dc3545';
            setTimeout(() => {
                document.getElementById('saveIndicator').style.display = 'none';
                document.getElementById('saveIndicator').style.background = '#28a745';
                document.getElementById('saveIndicator').innerText = 'Saving Data...';
            }, 2000);
            return false;
        }
    })();
    return trackSave(saveReq);
}

function updateSummary() {
    let totNormal = 0,
        totOT = 0,
        daysWrk = 0;
    let totalExpectedNormalHrs = 0;

    document.querySelectorAll('#tableBody tr').forEach((row) => {
        const nHr = parseFloat(row.querySelector('[data-calc="normal_hr"]')?.innerText) || 0;
        const oHr = parseFloat(row.querySelector('[data-calc="ot_hr"]')?.innerText) || 0;
        const sHr = parseFloat(row.querySelector('[data-calc="shift_hr"]')?.innerText) || 0;
        const abVal = row.querySelector('[data-field="absent"]')?.innerText.trim().toUpperCase();

        if (nHr > 0 || oHr > 0 || abVal === 'ID' || (!isNaN(parseFloat(abVal)) && parseFloat(abVal) > 0)) {
            daysWrk++;
        }
        totNormal += nHr;
        totOT += oHr;
        totalExpectedNormalHrs += sHr;
    });

    const empId = document.getElementById('empSelect').value;
    const emp = empDataMap[empId];
    if (!emp) return;

    const dateFromVal = document.getElementById('dateFrom').value;
    const refDate = dateFromVal ? new Date(dateFromVal + 'T00:00:00') : new Date();
    const nonFriDaysInMonth = getNonFridayDaysInMonth(refDate.getFullYear(), refDate.getMonth());
    const effectiveMonthDays = Math.min(nonFriDaysInMonth, 26);

    const baseSal =
        emp.current_effective_salary !== undefined ? emp.current_effective_salary : parseFloat(emp.base_salary) || 0;
    const empShiftHrPerDay = parseFloat(emp.shift_hours) || 10;
    const maxNormalCap = empShiftHrPerDay * effectiveMonthDays;

    let actualNormalForDeduction = totNormal;
    if (totNormal > maxNormalCap) {
        totOT += totNormal - maxNormalCap;
        totNormal = maxNormalCap;
    }

    const rateHr = effectiveMonthDays > 0 ? baseSal / (empShiftHrPerDay * effectiveMonthDays) : 0;

    let baseEarned = actualNormalForDeduction * rateHr;
    let otEarned = totOT * rateHr;

    let expTot = expensesData.reduce((sum, item) => sum + parseFloat(item.amount), 0);
    let totAmt = baseEarned + otEarned + expTot;

    document.getElementById('daysWorked').innerText = daysWrk;
    document.getElementById('rateHr').innerText = rateHr.toFixed(2);

    // Hours (മണിക്കൂറുകൾ പൂർണ്ണ സംഖ്യയാണെങ്കിൽ .00 വേണ്ട)
    document.getElementById('totalNormal').innerText = Number.isInteger(totNormal) ? totNormal : totNormal.toFixed(2);
    document.getElementById('totalOT').innerText = Number.isInteger(totOT) ? totOT : totOT.toFixed(2);

    // Amounts (തുകകൾക്ക് നിർബന്ധമായും 2 ഡെസിമൽ വേണം)
    document.getElementById('dispBaseSal').innerText = baseSal.toFixed(2);
    document.getElementById('baseEarned').innerText = baseEarned.toFixed(2);
    document.getElementById('otEarned').innerText = otEarned.toFixed(2);
    document.getElementById('miscEarned').innerText = expTot.toFixed(2);
    document.getElementById('totalAmt').innerText = totAmt.toFixed(2);
}

function exportToPNG() {
    if (isEditMode) executeToggleEditMode();

    setTimeout(() => {
        html2canvas(document.getElementById('printArea'), {
            scale: 5,
            useCORS: true,
            backgroundColor: '#ffffff',
        }).then((canvas) => {
            let link = document.createElement('a');
            link.download = `Log_Report_${document.getElementById('displayName').innerText}.png`;
            link.href = canvas.toDataURL('image/png', 1.0);
            link.click();
        });
    }, 100);
}

async function copyCardHQImage() {
    const empId = document.getElementById('empSelect').value;
    if (!empId) return alert('Please select an employee first.');

    if (isEditMode) executeToggleEditMode();
    const printArea = document.getElementById('printArea');

    try {
        const canvas = await html2canvas(printArea, {
            scale: 3,
            useCORS: true,
            backgroundColor: '#ffffff',
        });
        canvas.toBlob(async (blob) => {
            if (!blob) return alert('Failed to generate image.');
            try {
                await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
                showCardToast('✅ High-quality card image copied!');
            } catch (clipErr) {
                // Fallback: download HQ PNG if browser blocks clipboard on HTTP
                const link = document.createElement('a');
                link.download = `${(empDataMap[empId]?.name || 'Staff').replace(/\s+/g, '_')}_HQ_Card.png`;
                link.href = canvas.toDataURL('image/png');
                link.click();
                showCardToast('Clipboard blocked; downloaded HQ image instead.');
            }
        }, 'image/png');
    } catch (err) {
        showCardToast('Error copying image: ' + err.message, true);
    }
}

async function exportAllActiveStaffPDF() {
    if (!window.jspdf || !window.jspdf.jsPDF) {
        return alert('jsPDF library not loaded!');
    }
    const activeEmps = Object.values(empDataMap).filter((e) => (e.status || 'Active').toLowerCase() === 'active');
    if (activeEmps.length === 0) {
        return alert('No active staff found.');
    }

    const btn = document.getElementById('btnAllStaffPdf');
    const origText = btn ? btn.innerText : '';
    if (btn) {
        btn.disabled = true;
        btn.innerText = '⏳ Generating...';
    }

    const prevEmpId = document.getElementById('empSelect').value;
    if (isEditMode) executeToggleEditMode();

    try {
        const { jsPDF } = window.jspdf;
        const pdf = new jsPDF('p', 'mm', 'a4');
        const pageW = pdf.internal.pageSize.getWidth();
        const pageH = pdf.internal.pageSize.getHeight();
        const printArea = document.getElementById('printArea');

        for (let i = 0; i < activeEmps.length; i++) {
            const emp = activeEmps[i];
            if (btn) btn.innerText = `⏳ ${i + 1}/${activeEmps.length}`;
            document.getElementById('empSelect').value = emp.id;
            await fetchData();
            await new Promise((r) => setTimeout(r, 120));

            const canvas = await html2canvas(printArea, {
                scale: 2,
                useCORS: true,
                backgroundColor: '#ffffff',
            });
            const imgData = canvas.toDataURL('image/jpeg', 0.95);
            const margin = 6;
            const maxW = pageW - margin * 2;
            const maxH = pageH - margin * 2;
            let imgW = maxW;
            let imgH = (canvas.height * imgW) / canvas.width;
            if (imgH > maxH) {
                imgH = maxH;
                imgW = (canvas.width * imgH) / canvas.height;
            }
            const x = (pageW - imgW) / 2;
            if (i > 0) pdf.addPage();
            pdf.addImage(imgData, 'JPEG', x, margin, imgW, imgH);
        }

        const fromVal = document.getElementById('dateFrom').value || 'Month';
        pdf.save(`Active_Staff_Timesheet_Cards_${fromVal}.pdf`);
        showCardToast(`✅ PDF generated for ${activeEmps.length} active staff!`);
    } catch (err) {
        showCardToast('PDF Export Error: ' + err.message, true);
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.innerText = origText;
        }
        if (prevEmpId) {
            document.getElementById('empSelect').value = prevEmpId;
            await fetchData();
        }
    }
}

document.getElementById('empSelect').addEventListener('change', () => {
    if (document.activeElement && typeof document.activeElement.blur === 'function') {
        document.activeElement.blur();
    }
    if (isEditMode) {
        isEditMode = false;
        const btn = document.getElementById('editBtn');
        if (btn) {
            btn.innerText = 'Enable Edit Mode';
            btn.classList.remove('locked');
        }
        const printArea = document.getElementById('printArea');
        if (printArea) printArea.classList.remove('edit-mode-active');
    }

    // Cancel any in-flight request from previous employee & clear old state immediately
    if (empFetchAbortController) {
        empFetchAbortController.abort();
    }
    fetchGeneration++;

    expensesData = [];
    document.getElementById('expenseBody').innerHTML = '';
    document.getElementById('expenseSection').style.display = 'none';
    document.getElementById('totExpenseAmt').innerText = '0.00';
    document.getElementById('daysWorked').innerText = '0';
    document.getElementById('totalNormal').innerText = '0';
    document.getElementById('totalOT').innerText = '0';
    document.getElementById('baseEarned').innerText = '0.00';
    document.getElementById('otEarned').innerText = '0.00';
    document.getElementById('miscEarned').innerText = '0.00';
    document.getElementById('totalAmt').innerText = '0.00';

    const selectedEmpId = document.getElementById('empSelect').value;
    if (selectedEmpId) {
        document.getElementById('tableBody').innerHTML = `
      <tr>
        <td colspan="13" style="padding: 20px; color: #666; text-align: center;">
          Loading employee records...
        </td>
      </tr>`;
        fetchData();
    } else {
        document.getElementById('tableBody').innerHTML = '';
        document.getElementById('displayName').innerText = 'Select Employee & Fetch';
        document.getElementById('displayMobile').innerText = 'Mob: -';
        document.getElementById('displayPeriod').innerText = '-';
    }
});