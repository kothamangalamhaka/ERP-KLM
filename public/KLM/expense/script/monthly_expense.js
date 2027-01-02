let journalEntries = [];

// Filter System Variables
let activeTableFilters = {};
let currentFilterCol = '';

function _escHtml(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function showToast(msg, bg = '#10b981') {
    const c = document.getElementById('toastContainer');
    const t = document.createElement('div');
    t.className = 'toast';
    t.style.background = bg;
    t.textContent = msg;
    c.appendChild(t);
    setTimeout(() => t.classList.add('show'), 10);
    setTimeout(() => {
        t.classList.remove('show');
        setTimeout(() => t.remove(), 300);
    }, 3000);
}

// 🟢 Login Logic
document.addEventListener('DOMContentLoaded', () => {
    if (sessionStorage.getItem('expense_token')) {
        loadApp();
    } else {
        document.getElementById('loginPasscode').focus();
    }
});

async function executeLogin() {
    const passcode = document.getElementById('loginPasscode').value;
    const errorMsg = document.getElementById('login-error-msg');

    if (!passcode) return showToast('Enter passcode', '#ef4444');

    try {
        const res = await fetch('/expenses/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ passcode }),
        });
        const data = await res.json();

        if (data.success) {
            sessionStorage.setItem('expense_token', data.token);
            loadApp();
        } else {
            // 🟢 കോഡ് തെറ്റിയാൽ മെസ്സേജ് കാണിച്ച് വന്ന പേജിലേക്ക് തിരികെ പോകും
            errorMsg.style.display = 'block';
            setTimeout(() => {
                if (document.referrer) {
                    window.location.href = document.referrer;
                } else {
                    window.history.back();
                }
            }, 1500);
        }
    } catch (err) {
        showToast('Server Connection Error.', '#ef4444');
        setTimeout(() => {
            window.history.back();
        }, 1500);
    }
}

const INACTIVITY_LIMIT_MS = 60 * 60 * 1000; // 1 hour inactivity
const ACTIVITY_EVENTS = ['mousemove', 'keydown', 'scroll', 'click', 'touchstart'];
let autoLogoutTimer;
let _lastActivityReset = 0;

function resetInactivityTimer() {
    clearTimeout(autoLogoutTimer);
    autoLogoutTimer = setTimeout(() => {
        showToast('Inactive for 1 hour. Auto logging out...', '#ef4444');
        setTimeout(() => {
            executeLogout();
        }, 2000);
    }, INACTIVITY_LIMIT_MS);
}

function _handleUserActivity() {
    const now = Date.now();
    if (now - _lastActivityReset < 5000) return; // Throttle resets (every 5s)
    _lastActivityReset = now;
    resetInactivityTimer();
}

function startInactivityWatcher() {
    ACTIVITY_EVENTS.forEach((evt) => {
        document.addEventListener(evt, _handleUserActivity, { passive: true });
    });
    _lastActivityReset = Date.now();
    resetInactivityTimer();
}

function stopInactivityWatcher() {
    ACTIVITY_EVENTS.forEach((evt) => {
        document.removeEventListener(evt, _handleUserActivity);
    });
    clearTimeout(autoLogoutTimer);
}

function executeLogout() {
    stopInactivityWatcher();
    activeTableFilters = {};
    sessionStorage.removeItem('expense_token');
    window.location.reload();
}

async function loadApp() {
    document.getElementById('loginScreen').style.display = 'none';
    document.getElementById('appMain').style.display = 'block';
    await loadDataFromServer();

    // 🟢 1 മണിക്കൂർ Inactivity ടൈമർ (യൂസർ വർക്ക് ചെയ്യുമ്പോൾ റീസെറ്റ് ആകും)
    stopInactivityWatcher();
    startInactivityWatcher();
}

// 🟢 API Logic
async function loadDataFromServer() {
    const token = sessionStorage.getItem('expense_token');
    if (!token) return executeLogout();

    try {
        const res = await fetch('/expenses', {
            headers: { Authorization: `Bearer ${token}` },
        });

        if (!res.ok) throw new Error('Unauthorized');

        const data = await res.json();
        journalEntries = data.map((item) => ({
            id: item.id,
            date: String(item.entry_date || '').slice(0, 10),
            particulars: item.particulars,
            category: item.entry_type,
            source: item.ledger_head,
            amount: parseFloat(item.amount) || 0,
        }));
        renderTable();
    } catch (e) {
        showToast('Session Expired. Please login.', '#ef4444');
        executeLogout();
    }
}

function openEntryModalById(id) {
    const entry = journalEntries.find((item) => String(item.id) === String(id));
    if (entry) openEntryModal(entry);
}

function openEntryModal(editData = null) {
    if (editData) {
        document.getElementById('modalTitle').innerText = 'Edit Transaction';
        document.getElementById('editId').value = editData.id;
        document.getElementById('popDate').value = editData.date;
        document.getElementById('popAmount').value = editData.amount;
        document.getElementById('popCategory').value = editData.category;
        document.getElementById('popSource').value = editData.source;
        document.getElementById('popParticulars').value = editData.particulars;
    } else {
        const now = new Date();
        const localYmd = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
        document.getElementById('modalTitle').innerText = 'New Transaction';
        document.getElementById('editId').value = '';
        document.getElementById('popDate').value = localYmd;
        document.getElementById('popAmount').value = '';
        document.getElementById('popParticulars').value = '';
    }
    document.getElementById('entryModal').classList.add('active');
}

function openDeleteConfirm(id) {
    document.getElementById('deleteTargetId').value = id;
    document.getElementById('deleteConfirmKey').value = '';
    document.getElementById('deleteModal').classList.add('active');
}

function closeModal(id) {
    document.getElementById(id).classList.remove('active');
}

// 🟢 DIRECT DATABASE SAVE
async function handleEntrySave() {
    const editId = document.getElementById('editId').value;
    const entry = {
        date: document.getElementById('popDate').value,
        amount: parseFloat(document.getElementById('popAmount').value) || 0,
        type: document.getElementById('popCategory').value,
        ledger: document.getElementById('popSource').value,
        particulars: document.getElementById('popParticulars').value.trim(),
    };

    if (!entry.particulars || entry.amount <= 0) return showToast('Check Details!', '#ef4444');

    const token = sessionStorage.getItem('expense_token');
    const btn = document.getElementById('saveBtnAction');
    btn.innerText = 'Saving...';
    btn.disabled = true;

    try {
        let url = editId ? `/expenses/update/${editId}` : '/expenses/add';
        let method = editId ? 'PUT' : 'POST';

        const res = await fetch(url, {
            method: method,
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify(entry),
        });

        const resData = await res.json().catch(() => ({}));
        if (res.status === 401) {
            showToast('Session Expired. Please login again.', '#ef4444');
            setTimeout(() => executeLogout(), 1200);
            return;
        }
        if (res.ok && resData.success !== false) {
            showToast(editId ? 'Updated Successfully!' : 'Saved Successfully!');
            closeModal('entryModal');
            await loadDataFromServer();
        } else {
            throw new Error(resData.message || 'Failed to save to database.');
        }
    } catch (err) {
        showToast(err.message || 'Failed to save to database.', '#ef4444');
    } finally {
        btn.innerText = 'Save to DB';
        btn.disabled = false;
    }
}

// 🟢 SECURE DATABASE DELETE
async function executeDelete() {
    const id = document.getElementById('deleteTargetId').value;
    const key = document.getElementById('deleteConfirmKey').value;

    if (!key) return showToast('Enter Security Key!', '#ef4444');

    const token = sessionStorage.getItem('expense_token');
    const btn = document.getElementById('deleteBtnAction');
    btn.innerText = 'Deleting...';
    btn.disabled = true;

    try {
        const res = await fetch(`/expenses/delete/${id}`, {
            method: 'DELETE',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({ key: key }), // 🟢 Send key to backend securely
        });

        const data = await res.json();

        if (res.ok && data.success) {
            showToast('Deleted from Database!', '#f97316');
            closeModal('deleteModal');
            await loadDataFromServer();
        } else {
            showToast(data.message || 'Failed to delete.', '#ef4444');
        }
    } catch (err) {
        showToast('Failed to delete.', '#ef4444');
    } finally {
        btn.innerText = 'Delete Now';
        btn.disabled = false;
    }
}

function isCreditEntry(entry) {
    const cat = String(entry.category || '');
    return cat === 'Opening Balance' || cat === 'Office Account';
}

// 🟢 Formatter for filtering
function getFormattedValue(entry, col) {
    if (col === 'date') return new Date(entry.date).toLocaleDateString('en-GB');
    if (col === 'debit') {
        return !isCreditEntry(entry) ? entry.amount.toLocaleString('en-IN', { minimumFractionDigits: 2 }) : '-';
    }
    if (col === 'credit') {
        return isCreditEntry(entry) ? entry.amount.toLocaleString('en-IN', { minimumFractionDigits: 2 }) : '-';
    }
    return String(entry[col] || '');
}

// 🟢 Unified Filter & Render Logic
function renderTable() {
    // 1. Filter by Date Range
    const from = document.getElementById('filterFrom').value;
    const to = document.getElementById('filterTo').value;
    let filtered = journalEntries.filter((e) => (!from || e.date >= from) && (!to || e.date <= to));

    // 2. Filter by Excel Columns
    filtered = filtered.filter((row) => {
        for (let col in activeTableFilters) {
            if (activeTableFilters[col].length > 0) {
                let val = getFormattedValue(row, col);
                if (!activeTableFilters[col].includes(val)) return false;
            }
        }
        return true;
    });

    // 3. Render Table (Single-pass DOM update + XSS safe)
    const tbody = document.getElementById('gridBody');
    const dataToRender = filtered.slice().reverse();

    const rowsHtml = dataToRender.map((e) => {
        let badgeClass = 'bg-orange';
        if (e.category === 'Office Account' || e.category === 'Opening Balance') badgeClass = 'bg-green';
        else if (e.category.includes('Settlement')) badgeClass = 'bg-blue';
        else if (e.category === 'Expense' || e.category === 'Office Rent' || e.category === 'Office Electricity')
            badgeClass = 'bg-red';
        else if (e.category === 'Fixed Assets') badgeClass = 'bg-purple';

        const safeCat = _escHtml(e.category);
        const safeSrc = _escHtml(e.source);
        const safePart = _escHtml(e.particulars);
        const safeId = _escHtml(e.id);
        const isCr = isCreditEntry(e);
        const fmtAmt = e.amount.toLocaleString('en-IN', {
            minimumFractionDigits: 2,
        });
        const debitCell = !isCr ? fmtAmt : '-';
        const creditCell = isCr ? fmtAmt : '-';

        return `
            <tr>
                <td>${_escHtml(new Date(e.date).toLocaleDateString('en-GB'))}</td>
                <td style="font-weight:500;">${safePart}</td>
                <td>${safeCat}</td>
                <td>${safeSrc}</td>
                <td style="text-align: right; font-weight: 600; color: ${!isCr ? '#dc2626' : '#94a3b8'};">${debitCell}</td>
                <td style="text-align: right; font-weight: 600; color: ${isCr ? '#16a34a' : '#94a3b8'};">${creditCell}</td>
                <td style="text-align: center;" class="action-col no-export">
                    <button class="edit-btn" onclick="openEntryModalById('${safeId}')"><i class="fas fa-pencil-alt"></i></button>
                    <button class="del-btn" onclick="openDeleteConfirm('${safeId}')"><i class="fas fa-trash"></i></button>
                </td>
            </tr>`;
    });
    tbody.innerHTML = rowsHtml.join('');
    calculateDashboard(dataToRender);
}

// 🟢 Compact Dashboard Calculation
function calculateDashboard(data) {
    let officeBal = 0,
        staffDue = 0,
        creditDue = 0,
        ajilsInvestment = 0;
    let rentTotal = 0,
        electTotal = 0,
        generalTotal = 0,
        assetTotal = 0;

    data.forEach((e) => {
        const amt = e.amount;

        // 1. Calculate Expenses & Asset Breakdown
        if (e.category === 'Office Rent') rentTotal += amt;
        else if (e.category === 'Office Electricity') electTotal += amt;
        else if (e.category === 'Expense' || e.category === 'Purchase') generalTotal += amt;
        else if (e.category === 'Fixed Assets') assetTotal += amt; // 🟢 Added Fixed Assets to total

        // 2. Logic for Balances and Dues
        if (e.category === 'Opening Balance' || e.category === 'Office Account') {
            officeBal += amt;
            if (e.source === 'Ajils Account') ajilsInvestment += amt;
            if (e.source === 'Office Staff') staffDue += amt;
        } else if (
            e.category === 'Expense' ||
            e.category === 'Purchase' ||
            e.category === 'Office Rent' ||
            e.category === 'Office Electricity' ||
            e.category === 'Fixed Assets' // 🟢 Deduct from office balance if fixed asset
        ) {
            if (e.source === 'Office Account') officeBal -= amt;
            if (e.source === 'Office Staff') staffDue += amt;
            if (e.source === 'Credit') creditDue += amt;
            if (e.source === 'Ajils Account') ajilsInvestment += amt;
        } else if (e.category.includes('Settlement')) {
            if (e.source === 'Office Account') officeBal -= amt;
            if (e.source === 'Ajils Account') ajilsInvestment += amt;
            if (e.category === 'Settlement - Staff') staffDue -= amt;
            if (e.category === 'Settlement - Credit') creditDue -= amt;
        }
    });

    let totalExp = rentTotal + electTotal + generalTotal + assetTotal; // 🟢 Total expenses including assets

    // 🟢 4 Compact Cards
    document.getElementById('reportGrid').innerHTML = `
        <div class="dash-card border-blue">
            <h4>🏢 Office A/c Balance</h4><p>₹ ${officeBal.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</p>
        </div>
        <div class="dash-card border-orange">
            <h4>👨‍💼 Staff Due</h4><p>₹ ${staffDue.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</p>
        </div>
        <div class="dash-card border-purple">
            <h4>🛒 Credit Purchases</h4><p>₹ ${creditDue.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</p>
        </div>
        <div class="dash-card border-green">
            <h4>💼 MD - Ajils K S</h4><p>₹ ${ajilsInvestment.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</p>
        </div>`;

    // 🟢 Single Line Total Expense Strip
    document.getElementById('totalStrip').innerHTML = `
        <div class="total-strip">
            <div class="strip-main">
                <i class="fas fa-chart-line"></i> <b>TOTAL EXPENSE:</b> <span>₹ ${totalExp.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span>
            </div>
            <div class="strip-breakdown">
                <span>Office Rent: ₹ ${rentTotal.toLocaleString('en-IN')}</span>
                <span>Office Electricity: ₹ ${electTotal.toLocaleString('en-IN')}</span>
                <span>General Expenses: ₹ ${generalTotal.toLocaleString('en-IN')}</span>
                <span>Fixed Assets: ₹ ${assetTotal.toLocaleString('en-IN')}</span> 
            </div>
        </div>`;
}

// 🟢 Excel Style Filter Logic
function openFilterMenu(e, col) {
    e.stopPropagation();
    currentFilterCol = col;
    const menu = document.getElementById('filterMenu');
    const optionsContainer = document.getElementById('filterOptions');
    document.getElementById('filterSearch').value = '';

    const from = document.getElementById('filterFrom').value;
    const to = document.getElementById('filterTo').value;
    let baseData = journalEntries.filter((entry) => (!from || entry.date >= from) && (!to || entry.date <= to));

    const visibleOptionsData = baseData.filter((row) => {
        for (let c in activeTableFilters) {
            if (c === col) continue;
            if (activeTableFilters[c].length > 0 && !activeTableFilters[c].includes(getFormattedValue(row, c)))
                return false;
        }
        return true;
    });

    const uniqueValues = [...new Set(visibleOptionsData.map((row) => getFormattedValue(row, col)))].sort();

    optionsContainer.innerHTML = uniqueValues
        .map((val) => {
            const isChecked = activeTableFilters[col] && activeTableFilters[col].includes(val);
            const safeVal = _escHtml(val);
            return `
            <label class="filter-item">
                <input type="checkbox" value="${safeVal}" ${isChecked ? 'checked' : ''}>
                <span>${safeVal}</span>
            </label>`;
        })
        .join('');

    menu.style.display = 'block';
    let leftPos = e.pageX;
    if (leftPos + 220 > window.innerWidth) leftPos = window.innerWidth - 240;
    menu.style.top = e.pageY + 15 + 'px';
    menu.style.left = leftPos + 'px';
}

function filterCheckboxes() {
    const search = document.getElementById('filterSearch').value.toLowerCase();
    document.querySelectorAll('.filter-item').forEach((item) => {
        const text = item.innerText.toLowerCase();
        item.style.display = text.includes(search) ? 'flex' : 'none';
    });
}

function applyTableFilters() {
    const selected = Array.from(document.querySelectorAll('#filterOptions input:checked')).map((cb) => cb.value);
    activeTableFilters[currentFilterCol] = selected;

    const th = document.querySelector(`th[data-col="${currentFilterCol}"] .filter-icon`);
    if (th) th.style.color = selected.length > 0 ? '#2563eb' : '#cbd5e1';

    document.getElementById('filterMenu').style.display = 'none';
    renderTable();
}

function clearTableFilters() {
    activeTableFilters[currentFilterCol] = [];
    const th = document.querySelector(`th[data-col="${currentFilterCol}"] .filter-icon`);
    if (th) th.style.color = '#cbd5e1';
    document.getElementById('filterMenu').style.display = 'none';
    renderTable();
}

window.onclick = () => (document.getElementById('filterMenu').style.display = 'none');
document.getElementById('filterMenu').onclick = (e) => e.stopPropagation();

// 🟢 Download Methods (Image & Excel)
async function downloadImage() {
    document.querySelectorAll('.no-export').forEach((el) => (el.style.display = 'none'));
    document.getElementById('toolbarArea').style.display = 'none';
    try {
        const canvas = await html2canvas(document.getElementById('ledgerContent'), {
            scale: 2,
        });
        const link = document.createElement('a');
        link.download = 'KLM_Report.png';
        link.href = canvas.toDataURL();
        link.click();
    } catch (err) {
        showToast('Image export failed.', '#ef4444');
    } finally {
        document.querySelectorAll('.no-export').forEach((el) => (el.style.display = ''));
        document.getElementById('toolbarArea').style.display = 'flex';
    }
}

// 🟢 Excel Export modified to use fetch to send authorization headers
async function exportToExcel() {
    const token = sessionStorage.getItem('expense_token');
    const from = document.getElementById('filterFrom').value;
    const to = document.getElementById('filterTo').value;

    let url = `/expenses/export-excel?`;
    let params = [];
    if (from) params.push(`from=${from}`);
    if (to) params.push(`to=${to}`);
    url += params.join('&');

    const btn = document.querySelector('.btn-excel');
    const originalText = btn.innerHTML;
    btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Exporting...';
    btn.disabled = true;

    try {
        const response = await fetch(url, {
            method: 'GET',
            headers: {
                Authorization: `Bearer ${token}`,
            },
        });

        if (!response.ok) {
            throw new Error('Failed to export');
        }

        const blob = await response.blob();
        const downloadUrl = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.style.display = 'none';
        a.href = downloadUrl;
        a.download = 'KLM_Expense_Report.xlsx';
        document.body.appendChild(a);
        a.click();
        window.URL.revokeObjectURL(downloadUrl);
        a.remove();

        showToast('Excel Downloaded Successfully!', '#10b981');
    } catch (error) {
        showToast('Export failed. Check your connection or login again.', '#ef4444');
    } finally {
        btn.innerHTML = originalText;
        btn.disabled = false;
    }
}
