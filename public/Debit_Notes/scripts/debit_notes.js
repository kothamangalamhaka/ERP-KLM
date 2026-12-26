let securityCode = localStorage.getItem('debitNoteSecurityCode') || '';
let records = [];
const myClientId = Math.random().toString(36).substring(2, 15);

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

let dropdownOptions = {
    approved_by: [],
    site: [],
    company: [],
    customer: [],
    status: [],
};
let vehiclePlates = [];
let isEditMode = false;
let isStatusEditMode = false; // Dedicated status edit toggle
let activeRowIndex = null;
let activeHeaderCol = null;
let activeFilters = {};

let currentPickerRowIdx = null;
let currentPickerYear = new Date().getFullYear();
let activeUploadRowIdx = null;
let modalEditingRecordId = null;
const RENDER_CHUNK = 50;
let renderLimit = RENDER_CHUNK;

function formatDateDisplay(dStr) {
    if (!dStr) return '';
    const d = new Date(dStr);
    if (isNaN(d.getTime())) return dStr;
    const day = String(d.getDate()).padStart(2, '0');
    const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const m = monthNames[d.getMonth()];
    const y = d.getFullYear();
    return `${day}-${m}-${y}`;
}

let promptResolver = null;
function showCustomPrompt(title, desc = 'Enter value below:') {
    return new Promise((resolve) => {
        promptResolver = resolve;
        document.getElementById('customPromptTitle').innerText = title;
        document.getElementById('customPromptDesc').innerText = desc;
        const input = document.getElementById('customPromptInput');
        input.value = '';
        document.getElementById('customPromptModal').style.display = 'flex';
        setTimeout(() => input.focus(), 80);
    });
}

function resolveCustomPrompt(val) {
    document.getElementById('customPromptModal').style.display = 'none';
    if (promptResolver) {
        promptResolver(val ? val.trim() : null);
        promptResolver = null;
    }
}

let dnDialogResolver = null;
function showDnAlert(title, message, okText = 'OK') {
    return new Promise((resolve) => {
        dnDialogResolver = resolve;
        const modal = document.getElementById('dnDialogModal');
        document.getElementById('dnDialogTitle').innerText = title;
        document.getElementById('dnDialogMessage').innerText = message;
        document.getElementById('dnDialogCancelBtn').style.display = 'none';
        const okBtn = document.getElementById('dnDialogOkBtn');
        okBtn.innerText = okText;
        okBtn.style.background = '';
        okBtn.style.color = '';
        okBtn.style.border = '';
        modal.style.display = 'flex';
    });
}

function showDnConfirm(title, message, okText = 'Confirm', isDanger = false) {
    return new Promise((resolve) => {
        dnDialogResolver = resolve;
        const modal = document.getElementById('dnDialogModal');
        document.getElementById('dnDialogTitle').innerText = title;
        document.getElementById('dnDialogMessage').innerText = message;
        document.getElementById('dnDialogCancelBtn').style.display = 'inline-flex';
        const okBtn = document.getElementById('dnDialogOkBtn');
        okBtn.innerText = okText;
        if (isDanger) {
            okBtn.style.background = '#dc2626';
            okBtn.style.color = '#ffffff';
            okBtn.style.border = 'none';
        } else {
            okBtn.style.background = '';
            okBtn.style.color = '';
            okBtn.style.border = '';
        }
        modal.style.display = 'flex';
    });
}

function resolveDnDialog(result) {
    const modal = document.getElementById('dnDialogModal');
    if (modal) modal.style.display = 'none';
    if (dnDialogResolver) {
        dnDialogResolver(Boolean(result));
        dnDialogResolver = null;
    }
}

function openMonthYearPicker(e, rowIdx) {
    if (!isEditMode) return;
    e.stopPropagation();
    isModalPickerActive = false;
    currentPickerRowIdx = rowIdx;

    const existingVal = records[rowIdx].month_year || '';
    const parts = existingVal.trim().split(/[\s-]+/);
    if (parts.length >= 2) {
        let y = parseInt(parts[1], 10);
        if (!isNaN(y)) {
            currentPickerYear = y < 100 ? y + 2000 : y;
        }
    } else {
        currentPickerYear = new Date().getFullYear();
    }

    document.getElementById('mypYearDisplay').innerText = currentPickerYear;

    const picker = document.getElementById('monthYearPicker');
    picker.style.display = 'block';

    const rect = e.target.getBoundingClientRect();
    let top = rect.bottom + window.scrollY + 4;
    let left = rect.left + window.scrollX;

    if (left + 230 > window.innerWidth) {
        left = window.innerWidth - 240;
    }

    picker.style.top = `${top}px`;
    picker.style.left = `${left}px`;
}

function shiftPickerYear(delta) {
    currentPickerYear += delta;
    document.getElementById('mypYearDisplay').innerText = currentPickerYear;
}

let isModalPickerActive = false;

function openModalMonthYearPicker(e) {
    e.stopPropagation();
    isModalPickerActive = true;
    currentPickerRowIdx = null;

    const existingVal = document.getElementById('m_month_year').value || '';
    const parts = existingVal.trim().split(/[\s-]+/);
    if (parts.length >= 2) {
        let y = parseInt(parts[1], 10);
        if (!isNaN(y)) {
            currentPickerYear = y < 100 ? y + 2000 : y;
        }
    } else {
        currentPickerYear = new Date().getFullYear();
    }

    document.getElementById('mypYearDisplay').innerText = currentPickerYear;

    const picker = document.getElementById('monthYearPicker');
    picker.style.display = 'block';

    const rect = e.currentTarget.getBoundingClientRect();
    let top = rect.bottom + window.scrollY + 4;
    let left = rect.left + window.scrollX;

    if (left + 230 > window.innerWidth) {
        left = window.innerWidth - 240;
    }

    picker.style.top = `${top}px`;
    picker.style.left = `${left}px`;
}

async function selectPickerMonth(monthAbbr) {
    const shortYear = String(currentPickerYear).slice(-2);
    const formattedMonthYear = `${monthAbbr} ${shortYear}`;

    if (isModalPickerActive) {
        document.getElementById('m_month_year').value = formattedMonthYear;
        document.getElementById('monthYearPicker').style.display = 'none';
        isModalPickerActive = false;
        await modalResolveDriverOwner();
        return;
    }

    if (currentPickerRowIdx === null) return;

    records[currentPickerRowIdx].month_year = formattedMonthYear;
    document.getElementById('monthYearPicker').style.display = 'none';

    await autoLookupDriverOwner(currentPickerRowIdx);
    saveRowToBackend(currentPickerRowIdx);
    renderTable();
}

async function verifyAccessCode() {
    const code = document.getElementById('securityCodeInput').value.trim();
    if (!code) return;
    try {
        const res = await fetch('/debit-notes/api/verify-code', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ code }),
        });
        const data = await res.json();
        if (data.success) {
            securityCode = code;
            localStorage.setItem('debitNoteSecurityCode', code);
            document.getElementById('securityModal').style.display = 'none';
            initDebitNotes();
        } else {
            showStatus('Invalid Security Code', 'error');
        }
    } catch (err) {
        showStatus('Verification failed', 'error');
    }
}

let dnFaceStream = null;
let dnFaceTimer = null;

function closeDnFaceModal() {
    const modal = document.getElementById('dnFaceModal');
    if (modal) modal.style.display = 'none';
    if (dnFaceTimer) {
        clearTimeout(dnFaceTimer);
        dnFaceTimer = null;
    }
    if (dnFaceStream) {
        dnFaceStream.getTracks().forEach((t) => t.stop());
        dnFaceStream = null;
    }
}

async function startDnCameraScan(mode, accessCode = '') {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        showStatus('Camera blocked! Open via HTTPS.', 'error');
        return;
    }

    const modal = document.getElementById('dnFaceModal');
    const title = document.getElementById('dnFaceTitle');
    const status = document.getElementById('dnFaceStatus');
    const video = document.getElementById('dnFaceVideo');

    title.innerText = mode === 'register' ? 'Register Face Unlock' : 'Face Unlock';
    status.innerText = 'Opening Camera...';
    status.style.color = '#38bdf8';
    modal.style.display = 'flex';

    try {
        dnFaceStream = await navigator.mediaDevices.getUserMedia({
            video: {
                width: { ideal: 320 },
                height: { ideal: 240 },
                facingMode: 'user',
            },
            audio: false,
        });
        video.srcObject = dnFaceStream;
        await video.play();

        status.innerText = 'Look straight at the camera...';
        status.style.color = '#10b981';

        dnFaceTimer = setTimeout(async () => {
            try {
                status.innerText = 'Scanning & Verifying...';
                const canvas = document.getElementById('dnFaceCanvas');
                const ctx = canvas.getContext('2d');
                ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
                const imageData = canvas.toDataURL('image/jpeg');

                const encRes = await fetch('/py/face-encode', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ image: imageData }),
                }).then((r) => r.json());

                if (!encRes.success || !encRes.descriptor) {
                    closeDnFaceModal();
                    showStatus(encRes.message || 'Face not detected. Try again.', 'error');
                    return;
                }

                const apiUrl = mode === 'register' ? '/debit-notes/api/face/register' : '/debit-notes/api/face/verify';
                const bodyPayload =
                    mode === 'register'
                        ? {
                              code: accessCode,
                              faceDescriptor: encRes.descriptor,
                              deviceLabel: navigator.platform || 'Device',
                          }
                        : { faceDescriptor: encRes.descriptor };

                const verRes = await fetch(apiUrl, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(bodyPayload),
                }).then((r) => r.json());

                closeDnFaceModal();

                const unlockValue = verRes.token || verRes.code;
                if (verRes.success && unlockValue) {
                    securityCode = unlockValue;
                    localStorage.setItem('debitNoteSecurityCode', unlockValue);
                    localStorage.setItem('dnBioRegistered', '1');
                    updateCornerBioButton();
                    document.getElementById('securityModal').style.display = 'none';
                    showStatus(mode === 'register' ? '✓ Face Registered & Unlocked!' : '✓ Unlocked via Face!', 'saved');
                    initDebitNotes();
                } else {
                    if (verRes.notRegistered) {
                        localStorage.removeItem('dnBioRegistered');
                        updateCornerBioButton();
                    }
                    showStatus(verRes.message || 'Face verification failed', 'error');
                }
            } catch (e) {
                closeDnFaceModal();
                showStatus('Server connection error during face scan', 'error');
            }
        }, 800);
    } catch (err) {
        closeDnFaceModal();
        showStatus('Camera access denied or unavailable', 'error');
    }
}

function updateCornerBioButton() {
    const btn = document.getElementById('cornerBioBtn');
    if (!btn) return;
    const isRegistered = localStorage.getItem('dnBioRegistered') === '1';
    if (isRegistered) {
        btn.innerText = '📸';
        btn.title = 'Unlock with Face';
    } else {
        btn.innerText = '➕';
        btn.title = 'Setup Face Unlock';
    }
}

function handleCornerBioClick() {
    const isRegistered = localStorage.getItem('dnBioRegistered') === '1';
    if (isRegistered) {
        unlockWithWindowsHello();
    } else {
        registerWindowsHello();
    }
}

function registerWindowsHello() {
    const code = document.getElementById('securityCodeInput').value.trim();
    if (!code) {
        showStatus('Enter Access Code first, then click ➕', 'error');
        document.getElementById('securityCodeInput').focus();
        return;
    }
    startDnCameraScan('register', code);
}

function unlockWithWindowsHello() {
    startDnCameraScan('verify');
}

function initDebitDarkMode() {
    const saved = localStorage.getItem('debitNoteTheme') || 'light';
    const isDark = saved === 'dark';
    document.body.classList.toggle('dark-mode', isDark);
    const btn = document.getElementById('darkThemeBtn');
    if (btn) btn.innerText = isDark ? '☀️ Light' : '🌙 Dark';
}

function toggleDebitDarkMode() {
    const isDark = document.body.classList.toggle('dark-mode');
    localStorage.setItem('debitNoteTheme', isDark ? 'dark' : 'light');
    const btn = document.getElementById('darkThemeBtn');
    if (btn) btn.innerText = isDark ? '☀️ Light' : '🌙 Dark';
}

function toggleMobileQuickSearch(e) {
    if (e) e.stopPropagation();
    closeMobileRibbonMenu();
    const bar = document.getElementById('mobileQuickSearchBar');
    const inp = document.getElementById('mobileSearchInput');
    if (!bar) return;
    const isOpen = bar.classList.toggle('open');
    if (isOpen && inp) {
        setTimeout(() => inp.focus(), 50);
    }
}

function syncMobileSearchToMain() {
    const mType = document.getElementById('mobileSearchType');
    const mInp = document.getElementById('mobileSearchInput');
    const mainType = document.getElementById('searchType');
    const mainInp = document.getElementById('searchInput');

    if (mType && mainType) mainType.value = mType.value;
    if (mInp && mainInp) mainInp.value = mInp.value;
    applyGlobalSearch();
}

function clearAndCloseMobileSearch() {
    const bar = document.getElementById('mobileQuickSearchBar');
    const mInp = document.getElementById('mobileSearchInput');
    const mainInp = document.getElementById('searchInput');
    if (mInp) mInp.value = '';
    if (mainInp) mainInp.value = '';
    applyGlobalSearch();
    if (bar) bar.classList.remove('open');
}

function toggleMobileRibbonMenu(e) {
    if (e) e.stopPropagation();
    const searchBar = document.getElementById('mobileQuickSearchBar');
    if (searchBar) searchBar.classList.remove('open');
    const drawer = document.getElementById('navRightDrawer');
    const btn = document.getElementById('mobileMenuToggleBtn');
    if (!drawer) return;
    const isOpen = drawer.classList.toggle('mobile-open');
    if (btn) btn.innerText = isOpen ? '✕' : '☰';
}

function closeMobileRibbonMenu() {
    const drawer = document.getElementById('navRightDrawer');
    const btn = document.getElementById('mobileMenuToggleBtn');
    if (drawer && drawer.classList.contains('mobile-open')) {
        drawer.classList.remove('mobile-open');
        if (btn) btn.innerText = '☰';
    }
}

document.addEventListener('click', (e) => {
    const drawer = document.getElementById('navRightDrawer');
    const btn = document.getElementById('mobileMenuToggleBtn');
    if (!drawer || !drawer.classList.contains('mobile-open')) return;

    if (btn && btn.contains(e.target)) return;
    if (drawer.contains(e.target)) {
        if (e.target.closest('button')) {
            closeMobileRibbonMenu();
        }
        return;
    }
    closeMobileRibbonMenu();
});

function logoutDebitNotes() {
    localStorage.removeItem('dnAuthToken');
    localStorage.removeItem('dnAuthUser');
    localStorage.removeItem('debitNoteSecurityCode');
    if (typeof window.debitNoteEventSource === 'function') {
        window.debitNoteEventSource();
        window.debitNoteEventSource = null;
    }
    window.location.href = '/Debit_Notes/login.html';
}

let currentDnUser = null;

function canEditDn() {
    return currentDnUser && (currentDnUser.role === 'editor' || currentDnUser.role === 'super_admin');
}

window.addEventListener('DOMContentLoaded', async () => {
    initDebitDarkMode();
    const secModal = document.getElementById('securityModal');
    if (secModal) secModal.style.display = 'none';

    const token = localStorage.getItem('dnAuthToken') || '';
    if (!token) {
        window.location.href = `/Debit_Notes/login.html?next=${encodeURIComponent(window.location.pathname)}`;
        return;
    }

    try {
        const me = await fetch('/debit-notes/auth/me', {
            headers: { Authorization: 'Bearer ' + token },
        }).then((r) => r.json());
        if (!me.success) throw new Error('Unauthorized');
        currentDnUser = me.user;
        localStorage.setItem('dnAuthUser', JSON.stringify(me.user));

        // Role-based top buttons
        const addBtn = document.querySelector('button[onclick="openAddNewDataModal()"]');
        const refBtn = document.querySelector('button[onclick="openRefNoUploadModal()"]');
        if (addBtn) addBtn.style.display = canEditDn() ? 'inline-flex' : 'none';
        if (refBtn) refBtn.style.display = canEditDn() ? 'inline-flex' : 'none';

        const approvalBtn = document.getElementById('dnApprovalNavBtn');
        if (approvalBtn && ['admin', 'super_admin'].includes(me.user.role)) {
            approvalBtn.style.display = 'inline-flex';
        }
        const adminBtn = document.getElementById('dnAdminNavBtn');
        if (adminBtn && me.user.role === 'super_admin') {
            adminBtn.style.display = 'inline-flex';
        }

        initDebitNotes();
    } catch (err) {
        localStorage.removeItem('dnAuthToken');
        window.location.href = `/Debit_Notes/login.html?next=${encodeURIComponent(window.location.pathname)}`;
    }
});

function showStatus(msg, type = 'saved') {
    const s = document.getElementById('saveStatus');
    if (s) {
        s.innerText = msg;
        s.className = `save-indicator ${type}`;
        if (type === 'saved') {
            setTimeout(() => {
                s.className = 'save-indicator';
                s.innerText = '✓ Ready';
            }, 2500);
        }
    }

    const toast = document.getElementById('toast');
    if (toast) {
        toast.innerText = msg;
        toast.className = 'bottom-toast show';
        setTimeout(() => {
            toast.className = 'bottom-toast';
        }, 2500);
    }
}

async function initDebitNotes() {
    showStatus('Loading...', 'saving');
    try {
        const [dropRes, recRes] = await Promise.all([
            fetch('/debit-notes/api/dropdowns', {
                headers: { Authorization: 'Bearer ' + (localStorage.getItem('dnAuthToken') || '') },
            }).then((r) => r.json()),
            fetch('/debit-notes/api/records', {
                headers: { Authorization: 'Bearer ' + (localStorage.getItem('dnAuthToken') || '') },
            }).then((r) => r.json()),
        ]);

        if (!dropRes.success || !recRes.success) {
            if (dropRes.message === 'Security Code Verification Failed') {
                document.getElementById('securityModal').style.display = 'flex';
                return;
            }
            throw new Error(dropRes.message || recRes.message);
        }

        dropdownOptions = dropRes.dropdowns;
        if (dropdownOptions.status && dropdownOptions.status.length > 0) {
            dropdownOptions.status = dropdownOptions.status.filter((s) => s.toLowerCase() !== 'received');
            dropdownOptions.status.unshift('Received');
        }
        vehiclePlates = Array.isArray(dropRes.plates) ? dropRes.plates : [];

        const dl = document.getElementById('plateList');
        if (dl) {
            dl.innerHTML = vehiclePlates.map((p) => `<option value="${p}">${p}</option>`).join('');
        }

        records = recRes.data;
        sortRecordsLatestFirst();
        ensureEmptyRowBuffer();
        renderTable();
        setupRealtimeSync();
        showStatus('✓ Loaded', 'saved');
    } catch (e) {
        showStatus('Error: ' + e.message, 'error');
    }
}

function setupRealtimeSync() {
    if (window.debitNoteEventSource || !window.LiveHub) return;

    window.debitNoteEventSource = window.LiveHub.subscribe('debit_note', function (msg) {
        try {
            if (!msg || msg.sender === myClientId) return;

            if (msg.action === 'UPSERT') {
                const incomingRow = msg.data;
                const existingIdx = records.findIndex((r) => r.id && Number(r.id) === Number(incomingRow.id));

                if (existingIdx !== -1) {
                    records[existingIdx] = incomingRow;
                } else {
                    records.push(incomingRow);
                }
                sortRecordsLatestFirst();
                ensureEmptyRowBuffer();
                renderTable();
                showStatus('⚡ Live Synced', 'saved');
            } else if (msg.action === 'DELETE') {
                records = records.filter((r) => !r.id || Number(r.id) !== Number(msg.data.id));
                ensureEmptyRowBuffer();
                renderTable();
                showStatus('⚡ Live Synced', 'saved');
            }
        } catch (err) {
            console.error('Live Sync Error:', err);
        }
    });
}

function createBlankRowObj() {
    return {
        id: null,
        received_date: '',
        submitted_date: '',
        month_year: '',
        approved_by: '',
        particulars: '',
        plate_no: '',
        auto_plate_id: '',
        driver_name: '',
        site: '',
        company: '',
        customer: '',
        amount: '',
        vat_status: 'Included',
        vat_amount: 0.0,
        total_amount: 0.0,
        qc_entry: '',
        inv_no: '',
        credit_note_no: '',
        amount_applied: '',
        owner_name: '',
        status: 'Received',
        ref_no: '',
        work_order: '',
        remark: '',
        attachment_path: '',
    };
}

function ensureEmptyRowBuffer() {
    if (!isEditMode) {
        records = records.filter((r) => r.id !== null && r.id !== undefined);
        return;
    }

    if (!records || records.length === 0) {
        records = [createBlankRowObj()];
        return;
    }

    const lastRow = records[records.length - 1];
    const lastRowAmt = parseFloat(lastRow.amount) || 0;

    const isLastRowEmpty =
        !lastRow.id &&
        (!lastRow.plate_no || String(lastRow.plate_no).trim() === '') &&
        (!lastRow.particulars || String(lastRow.particulars).trim() === '') &&
        (!lastRow.received_date || String(lastRow.received_date).trim() === '') &&
        (!lastRow.submitted_date || String(lastRow.submitted_date).trim() === '') &&
        (!lastRow.month_year || String(lastRow.month_year).trim() === '') &&
        (!lastRow.approved_by || String(lastRow.approved_by).trim() === '') &&
        (!lastRow.site || String(lastRow.site).trim() === '') &&
        (!lastRow.company || String(lastRow.company).trim() === '') &&
        (!lastRow.customer || String(lastRow.customer).trim() === '') &&
        lastRowAmt === 0;

    if (!isLastRowEmpty) {
        records.push(createBlankRowObj());
    }
}

function handleLastRowLiveInput(idx) {
    if (isEditMode && idx === records.length - 1) {
        records.push(createBlankRowObj());
        renderTable();
    }
}

function sortRecordsLatestFirst() {
    const dated = records.filter((r) => r.id);
    const blanks = records.filter((r) => !r.id);

    dated.sort((a, b) => {
        const da = a.received_date || '';
        const db = b.received_date || '';
        if (da !== db) {
            if (!da) return 1; // received date ഇല്ലാത്തത് താഴെ
            if (!db) return -1;
            return db.localeCompare(da); // latest ആദ്യം
        }
        return Number(b.id) - Number(a.id); // same date ആണെങ്കിൽ പുതിയ id ആദ്യം
    });

    records = [...dated, ...blanks];
}

function renderTable() {
    const tbody = document.getElementById('tableBody');
    tbody.innerHTML = '';

    if (records.length === 0) {
        tbody.innerHTML = `<tr><td colspan="25" style="text-align: center; padding: 25px; color: #64748b;">No Debit Notes found. Click '➕ Add New Data' to add.</td></tr>`;
        return;
    }

    // Duplicate കണ്ടുപിടിക്കാനായി Plate No + Month + Amount എന്നിവയുടെ കീ മാപ്പ് ഉണ്ടാക്കുന്നു
    const duplicateCounts = {};
    records.forEach((r) => {
        const p = (r.plate_no || '').trim().toUpperCase();
        const m = (r.month_year || '').trim().toUpperCase();
        const a = parseFloat(r.amount) || 0;
        // ആവശ്യത്തിന് ഡാറ്റയുള്ള വരികൾ മാത്രം പരിഗണിക്കുന്നു
        if (p && m && a > 0) {
            const key = `${p}|${m}|${a.toFixed(2)}`;
            duplicateCounts[key] = (duplicateCounts[key] || 0) + 1;
        }
    });

    const hasActiveFilterOrSearch =
        Object.keys(activeFilters).length > 0 || Boolean((document.getElementById('searchInput')?.value || '').trim());
    const effectiveLimit = hasActiveFilterOrSearch ? records.length : Math.min(records.length, renderLimit);

    records.slice(0, effectiveLimit).forEach((row, idx) => {
        const tr = document.createElement('tr');
        tr.dataset.index = idx;

        const numAmt = parseFloat(row.amount) || 0;
        const rowPlate = (row.plate_no || '').trim().toUpperCase();
        const rowMonth = (row.month_year || '').trim().toUpperCase();
        const isDup =
            rowPlate && rowMonth && numAmt > 0 && duplicateCounts[`${rowPlate}|${rowMonth}|${numAmt.toFixed(2)}`] > 1;

        if (isDup) {
            tr.classList.add('row-duplicate');
            tr.title = '⚠️ Duplicate detected: Same Plate No, Month & Amount!';
        }
        const isExcluded = String(row.vat_status).toLowerCase() === 'excluded';
        const vatVal = isExcluded ? (numAmt * 0.15).toFixed(2) : '0.00';
        const totalVal = (numAmt + parseFloat(vatVal)).toFixed(2);

        const isRowApproved = String(row.approved_by || '').trim() !== '';
        const isEditable = isEditMode && !isRowApproved;
        const editAttr = isEditable ? 'contenteditable="true"' : '';
        const roAttr = isEditable ? '' : 'readonly tabindex="-1"';
        const disAttr = isEditable ? '' : 'disabled tabindex="-1"';
        const calIcon = isEditable ? `<span style="font-size: 10px; color: #64748b; padding-left: 2px;">📅</span>` : '';

        // Approved row is always full read-only; Status Edit il mathram 'Paid' lock aakum
        const isRowPaid =
            String(row.status || '')
                .trim()
                .toLowerCase() === 'paid';
        const isStatusEditable = !isRowApproved && (isEditMode || (isStatusEditMode && !isRowPaid));
        // Status 'Paid' aanenkilum (approved allengil) QC Entry edit cheyyan saadhikkum
        const isQcEditable = !isRowApproved && (isEditMode || isStatusEditMode);
        const qcEditAttr = isQcEditable ? 'contenteditable="true"' : '';

        // Status 'Paid' aayi nilkkumbozhe (Total - QC > 0) red fill & white text highlight varavu
        const numTotal = parseFloat(totalVal) || 0;
        const numQc = parseFloat(row.qc_entry) || 0;
        const isQcMismatch = isRowPaid && numTotal > 0 && numTotal - numQc > 0.001;
        const qcCustomStyle = isQcMismatch
            ? 'background-color: #dc2626 !important; color: #ffffff !important;'
            : 'color: #15803d;';

        let attachmentHtml = '';
        if (row.attachment_path) {
            attachmentHtml = `
        <div style="display:flex; align-items:center; justify-content:center;">
          <button
            type="button"
            class="btn-attachment has-file"
            data-url="${escapeHTML(row.attachment_path)}"
            data-plate="${escapeHTML(row.plate_no || row.auto_plate_id || '')}"
            data-month="${escapeHTML(row.month_year || '')}"
            onclick="openPdfViewerModal(this.dataset.url, this.dataset.plate, this.dataset.month)"
            oncontextmenu="openAttMenu(event, ${idx})"
            title="Click to View Doc | Right-click for options"
          >📄 View Doc</button>
        </div>
      `;
        } else {
            attachmentHtml = isEditable
                ? `<button type="button" class="btn-attachment" style="color:#b45309; border-color:#f59e0b; background:#fffbeb;" onclick="triggerRowFileUpload(${idx})" title="Click to Upload Document">⏳ Pending Upload</button>`
                : `<span style="color:#d97706; font-size:11px; font-weight:600;">⏳ Pending Upload</span>`;
        }

        const receivedDateHtml = isEditable
            ? `<input type="date" class="cell-input" value="${row.received_date || ''}" onchange="updateCellData(${idx}, 'received_date', this.value)">`
            : escapeHTML(formatDateDisplay(row.received_date));

        const submittedDateHtml = isEditable
            ? `<input type="date" class="cell-input" value="${row.submitted_date || ''}" onchange="updateCellData(${idx}, 'submitted_date', this.value)">`
            : escapeHTML(formatDateDisplay(row.submitted_date));

        const monthHtml = isEditable
            ? `<div class="month-picker-trigger" onclick="openMonthYearPicker(event, ${idx})">
          <input type="text" class="cell-input" placeholder="Select Month" value="${row.month_year || ''}" readonly style="cursor: pointer; font-weight: 600; color: #0284c7; text-align: center;" tabindex="-1">
          ${calIcon}
        </div>`
            : `<span style="font-weight: 600; color: #0284c7;">${escapeHTML(row.month_year || '')}</span>`;

        const autoIdLabel = !row.plate_no && row.auto_plate_id ? `#${escapeHTML(row.auto_plate_id)}` : '';
        const plateHtml = isEditable
            ? `<input 
          type="text" 
          list="plateList" 
          class="cell-input" 
          style="text-transform: uppercase; font-weight: 600; width: 100%; border: none; background: transparent; outline: none; padding: 4px 6px; text-align: center;" 
          value="${escapeHTML(row.plate_no || '')}" 
          oninput="handleLastRowLiveInput(${idx})" 
          onchange="onPlateChange(${idx}, this.value)" 
          placeholder="${autoIdLabel || 'Plate No'}"
          autocomplete="off"
        >`
            : row.plate_no
              ? `<span style="font-weight: 700;">${escapeHTML(row.plate_no)}</span>`
              : autoIdLabel
                ? `<span style="font-weight: 600; color: #94a3b8; font-size: 11px; letter-spacing: 0.5px;">${autoIdLabel}</span>`
                : '';

        const vatStatusHtml = isEditable
            ? `<select class="cell-select" onchange="onVatStatusChange(${idx}, this.value)">
          <option value="Included" ${row.vat_status === 'Included' ? 'selected' : ''}>Included (0%)</option>
          <option value="Excluded" ${row.vat_status === 'Excluded' ? 'selected' : ''}>Excluded (15%)</option>
        </select>`
            : `<span style="font-variant-numeric: tabular-nums; display: block; text-align: right; color: ${isExcluded ? '#0f172a' : '#94a3b8'};">${vatVal}</span>`;

        tr.innerHTML = `
      <td class="col-sn-cell" oncontextmenu="openSnMenu(event, ${idx})">${idx + 1}</td>
      
      <td>${receivedDateHtml}</td>
      
      <td>${submittedDateHtml}</td>
      
      <td class="col-month-cell">${monthHtml}</td>
      
      <td style="text-align: center;">${renderDropdownCell(idx, 'approved_by', row.approved_by, dropdownOptions.approved_by, isEditable)}</td>
      
      <td ${editAttr} oncontextmenu="copyCellTextOnContextMenu(event, 'Particulars')" oninput="handleLastRowLiveInput(${idx})" onblur="updateCellData(${idx}, 'particulars', this.innerText.trim())">${escapeHTML(row.particulars || '')}</td>
      
      <td style="text-align: center; padding-left: 5px; padding-right: 5px;" oncontextmenu="copyCellTextOnContextMenu(event, 'Plate No')">${plateHtml}</td>
      
      <td ${editAttr} oncontextmenu="copyCellTextOnContextMenu(event, 'Driver Name')" oninput="handleLastRowLiveInput(${idx})" onblur="updateCellData(${idx}, 'driver_name', this.innerText.trim())">${escapeHTML(row.driver_name || '')}</td>
      
      <td>${renderDropdownCell(idx, 'site', row.site, dropdownOptions.site, isEditable)}</td>
      
      <td>${renderDropdownCell(idx, 'company', row.company, dropdownOptions.company, isEditable)}</td>
      
      <td>${renderDropdownCell(idx, 'customer', row.customer, dropdownOptions.customer, isEditable)}</td>
      
      <td ${editAttr} style="font-weight: 600; text-align: right;" oninput="handleLastRowLiveInput(${idx})" onblur="onAmountChange(${idx}, this.innerText.trim())">${escapeHTML(row.amount || '')}</td>
      
      <td title="VAT Amount: SAR ${vatVal}">${vatStatusHtml}</td>
      
      <td style="font-weight: 700; text-align: right; color: #0284c7; padding-right: 10px;">
        ${totalVal}
      </td>

      <td ${qcEditAttr} style="font-weight: 700; text-align: right; padding-right: 10px; ${qcCustomStyle}" oninput="handleLastRowLiveInput(${idx})" onblur="updateCellData(${idx}, 'qc_entry', this.innerText.trim())">${escapeHTML(row.qc_entry || '')}</td>
      
      <td ${editAttr} oncontextmenu="copyCellTextOnContextMenu(event, 'Owner Name')" oninput="handleLastRowLiveInput(${idx})" onblur="updateCellData(${idx}, 'owner_name', this.innerText.trim())">${escapeHTML(row.owner_name || '')}</td>
      
      <td style="${!isEditMode && isStatusEditMode && isRowPaid ? 'background: #f1f5f9; cursor: not-allowed;' : ''}">
        ${renderDropdownCell(idx, 'status', row.status, dropdownOptions.status, isStatusEditable)}
      </td>
      
      <td ${editAttr} oninput="handleLastRowLiveInput(${idx})" onblur="updateCellData(${idx}, 'ref_no', this.innerText.trim())">${escapeHTML(row.ref_no || '')}</td>

      <td ${editAttr} oninput="handleLastRowLiveInput(${idx})" onblur="updateCellData(${idx}, 'work_order', this.innerText.trim())">${escapeHTML(row.work_order || '')}</td>

      <td style="text-align: center;">${attachmentHtml}</td>

      <td ${editAttr} oninput="handleLastRowLiveInput(${idx})" onblur="updateCellData(${idx}, 'inv_no', this.innerText.trim())">${escapeHTML(row.inv_no || '')}</td>

      <td ${editAttr} oninput="handleLastRowLiveInput(${idx})" onblur="updateCellData(${idx}, 'credit_note_no', this.innerText.trim())">${escapeHTML(row.credit_note_no || '')}</td>

      <td ${editAttr} style="text-align: right; padding-right: 10px;" oninput="handleLastRowLiveInput(${idx})" onblur="updateCellData(${idx}, 'amount_applied', this.innerText.trim())">${escapeHTML(row.amount_applied !== null && row.amount_applied !== undefined ? row.amount_applied : '')}</td>

      ${(() => {
          const hasApplied =
              row.amount_applied !== null &&
              row.amount_applied !== undefined &&
              String(row.amount_applied).trim() !== '';
          if (!hasApplied) {
              return `<td style="text-align: right; padding-right: 10px;"></td>`;
          }
          const appliedVal = parseFloat(row.amount_applied) || 0;
          const gl = numQc - appliedVal;
          const glStyle =
              gl > 0.001
                  ? 'background-color: #dcfce7 !important; color: #166534 !important; font-weight: 700;'
                  : gl < -0.001
                    ? 'background-color: #fee2e2 !important; color: #991b1b !important; font-weight: 700;'
                    : 'color: #475569; font-weight: 600;';
          return `<td style="text-align: right; padding-right: 10px; ${glStyle}">${gl.toFixed(2)}</td>`;
      })()}

      <td ${editAttr} oninput="handleLastRowLiveInput(${idx})" onblur="updateCellData(${idx}, 'remark', this.innerText.trim())">${escapeHTML(row.remark || '')}</td>
    `;
        tbody.appendChild(tr);
    });

    if (effectiveLimit < records.length) {
        const moreTr = document.createElement('tr');
        moreTr.dataset.loadMore = '1';
        moreTr.innerHTML = `<td colspan="25" style="text-align:center; padding:12px;">
            <button type="button" class="btn btn-outline" style="padding:6px 18px; font-weight:600;" onclick="loadMoreRows()">
                ⬇ Load More (${records.length - effectiveLimit} remaining)
            </button>
        </td>`;
        tbody.appendChild(moreTr);
    }

    applyFiltersAndSearch();
}

function loadMoreRows() {
    renderLimit += RENDER_CHUNK;
    renderTable();
}

window.addEventListener('DOMContentLoaded', () => {
    const wrap = document.querySelector('.table-responsive');
    if (!wrap) return;
    wrap.addEventListener('scroll', () => {
        if (renderLimit >= records.length) return;
        if (wrap.scrollTop + wrap.clientHeight >= wrap.scrollHeight - 160) {
            renderLimit += RENDER_CHUNK;
            renderTable();
        }
    });
});

function renderDropdownCell(rowIdx, category, currentVal, optionsList, isEditable) {
    if (!isEditable) {
        return escapeHTML(currentVal || '');
    }

    let optsHtml = (optionsList || [])
        .map(
            (opt) =>
                `<option value="${escapeHTML(opt)}" ${opt === currentVal ? 'selected' : ''}>${escapeHTML(opt)}</option>`,
        )
        .join('');
    return `
    <select class="cell-select" onchange="handleDropdownChange(${rowIdx}, '${category}', this.value)">
      <option value="">-- Select --</option>
      ${optsHtml}
      ${isEditMode ? `<option value="__ADD_NEW__" style="font-weight: bold; color: #2563eb;">➕ Add New</option>` : ''}
    </select>
  `;
}

async function handleDropdownChange(rowIdx, category, selectedVal) {
    if (selectedVal === '__ADD_NEW__') {
        const fieldLabel = category.replace('_', ' ').toUpperCase();
        const cleanVal = await showCustomPrompt(
            `Add New ${fieldLabel}`,
            `Enter new ${fieldLabel.toLowerCase()} to save permanently:`,
        );

        if (cleanVal) {
            showStatus('Saving...', 'saving');
            try {
                const res = await fetch('/debit-notes/api/add-dropdown', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        Authorization: 'Bearer ' + (localStorage.getItem('dnAuthToken') || ''),
                    },
                    body: JSON.stringify({ category, value: cleanVal }),
                }).then((r) => r.json());

                if (res.success) {
                    if (!dropdownOptions[category].includes(cleanVal)) {
                        dropdownOptions[category].push(cleanVal);
                        if (['site', 'customer', 'approved_by'].includes(category)) {
                            dropdownOptions[category].sort();
                        }
                    }
                    records[rowIdx][category] = cleanVal;
                    saveRowToBackend(rowIdx);
                    renderTable();
                    showStatus('✓ Added ' + cleanVal, 'saved');
                } else {
                    showStatus(res.message || 'Failed to add', 'error');
                    renderTable();
                }
            } catch (e) {
                showStatus('Network Error', 'error');
                renderTable();
            }
        } else {
            renderTable();
        }
    } else {
        records[rowIdx][category] = selectedVal;
        ensureEmptyRowBuffer();
        saveRowToBackend(rowIdx);
        renderTable();
    }
}

function triggerRowFileUpload(idx) {
    activeUploadRowIdx = idx;
    const fileInput = document.getElementById('rowFileInput');
    fileInput.value = '';
    fileInput.click();
}

function isValidAttachmentFile(file) {
    if (!file) return false;
    const allowedExt = /\.(pdf|png|jpe?g)$/i;
    const allowedMime = ['application/pdf', 'image/png', 'image/jpeg'];
    return allowedExt.test(file.name || '') && (!file.type || allowedMime.includes(file.type.toLowerCase()));
}

async function handleRowFileSelected(e) {
    const file = e.target.files[0];
    if (!file || activeUploadRowIdx === null) return;
    if (!isValidAttachmentFile(file)) {
        e.target.value = '';
        showDnAlert('Invalid File Type', 'Only PDF, PNG, JPG, or JPEG files are allowed.');
        return;
    }
    const row = records[activeUploadRowIdx];

    const formData = new FormData();
    formData.append('id', row.id || '');
    formData.append('plate_no', (row.plate_no || '').trim().toUpperCase());
    formData.append('auto_plate_id', (row.auto_plate_id || '').trim());
    formData.append('month_year', (row.month_year || '').trim().toUpperCase());
    formData.append('particulars', (row.particulars || '').trim());
    formData.append('file', file);

    showStatus('Uploading file: 0%', 'saving');

    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/debit-notes/api/upload-attachment');
    xhr.setRequestHeader('Authorization', 'Bearer ' + (localStorage.getItem('dnAuthToken') || ''));

    xhr.upload.onprogress = function (ev) {
        if (ev.lengthComputable) {
            const pct = Math.round((ev.loaded / ev.total) * 100);
            showStatus(`Uploading file: ${pct}%`, 'saving');
        }
    };

    xhr.onload = function () {
        if (xhr.status === 200) {
            const res = JSON.parse(xhr.responseText);
            if (res.success) {
                row.attachment_path = res.file_path;
                if (res.auto_plate_id) row.auto_plate_id = res.auto_plate_id;
                showStatus('✓ Uploaded (100%)', 'saved');
                saveRowToBackend(activeUploadRowIdx);
                renderTable();
            } else {
                showStatus('Upload failed: ' + res.message, 'error');
            }
        } else {
            showStatus('Upload HTTP error', 'error');
        }
    };

    xhr.onerror = function () {
        showStatus('Upload Network Error', 'error');
    };

    xhr.send(formData);
}

async function onPlateChange(idx, val) {
    records[idx].plate_no = val.trim().toUpperCase();
    await autoLookupDriverOwner(idx);
    ensureEmptyRowBuffer();
    saveRowToBackend(idx);
    renderTable();
}

function onAmountChange(idx, val) {
    records[idx].amount = val;
    ensureEmptyRowBuffer();
    saveRowToBackend(idx);
    renderTable();
}

function onVatStatusChange(idx, val) {
    records[idx].vat_status = val;
    ensureEmptyRowBuffer();
    saveRowToBackend(idx);
    renderTable();
}

function findDuplicateRefNoSNs(refVal, excludeIdx = -1, excludeId = null) {
    const clean = (refVal || '').trim().toLowerCase();
    if (!clean) return [];
    const sns = [];
    records.forEach((r, i) => {
        if (i === excludeIdx) return;
        if (excludeId !== null && r.id && Number(r.id) === Number(excludeId)) return;
        if ((r.ref_no || '').trim().toLowerCase() === clean) {
            sns.push(i + 1);
        }
    });
    return sns;
}

function showRefDupNotice(refVal, sns) {
    if (!sns.length) return;
    let el = document.getElementById('refDupNoticeToast');
    if (!el) {
        el = document.createElement('div');
        el.id = 'refDupNoticeToast';
        el.style.cssText =
            'position:fixed;bottom:18px;right:18px;z-index:9999;background:#fef3c7;color:#92400e;border:1px solid #f59e0b;border-radius:8px;padding:9px 14px;font-size:12.5px;font-weight:600;box-shadow:0 8px 20px rgba(0,0,0,0.18);max-width:380px;';
        document.body.appendChild(el);
    }
    el.textContent = `ℹ️ Ref No "${refVal.trim()}" already exists in SN: ${sns.join(', ')}`;
    el.style.display = 'block';
    clearTimeout(el._timer);
    el._timer = setTimeout(() => {
        el.style.display = 'none';
    }, 4500);
}

function checkModalRefNoDuplicate(val) {
    const hintEl = document.getElementById('mRefNoDupHint');
    if (!hintEl) return;
    const sns = findDuplicateRefNoSNs(val, -1, modalEditingRecordId);
    if (sns.length > 0) {
        hintEl.textContent = `ℹ️ Already exists in SN: ${sns.join(', ')}`;
        hintEl.style.display = 'block';
    } else {
        hintEl.style.display = 'none';
        hintEl.textContent = '';
    }
}

function updateCellData(idx, field, val) {
    if (!records[idx]) return;
    if (String(records[idx].approved_by || '').trim() !== '') {
        showDnAlert('Locked Record', `Approved by ${records[idx].approved_by}. This record is read-only.`);
        renderTable();
        return;
    }
    records[idx][field] = val;
    if (field === 'ref_no') {
        const dupSNs = findDuplicateRefNoSNs(val, idx, records[idx]?.id || null);
        if (dupSNs.length > 0) {
            showRefDupNotice(val, dupSNs);
        }
    }
    ensureEmptyRowBuffer();
    saveRowToBackend(idx);
    renderTable();
}

async function autoLookupDriverOwner(idx) {
    const r = records[idx];
    if (!r.plate_no) return;
    showStatus('Looking up logs...', 'saving');
    try {
        const res = await fetch('/debit-notes/api/resolve-driver-owner', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: 'Bearer ' + (localStorage.getItem('dnAuthToken') || ''),
            },
            body: JSON.stringify({ plate_no: r.plate_no, month_year: r.month_year }),
        }).then((res) => res.json());

        if (res.success) {
            r.driver_name = res.driver_name;
            r.owner_name = res.owner_name;
            renderTable();
        }
    } catch (err) {
        console.error(err);
    }
}

let saveQueue = [];
let isQueueProcessing = false;

async function processSaveQueue() {
    if (isQueueProcessing || saveQueue.length === 0) return;
    isQueueProcessing = true;

    while (saveQueue.length > 0) {
        const { idx, resolve, reject } = saveQueue.shift();
        const row = records[idx];

        if (!row) {
            if (resolve) resolve();
            continue;
        }

        const isSignedAction = String(row.status).trim().toLowerCase() === 'signed';
        if (isSignedAction) {
            showStatus(`⏳ Inspecting file & Stamping (Row ${idx + 1})...`, 'saving');
        } else {
            showStatus('Saving...', 'saving');
        }

        try {
            const res = await fetch('/debit-notes/api/save-row', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: 'Bearer ' + (localStorage.getItem('dnAuthToken') || ''),
                    'x-client-id': myClientId,
                },
                body: JSON.stringify(row),
            }).then((r) => r.json());

            if (res.success) {
                row.id = Number(res.id);
                if (res.auto_plate_id !== undefined) {
                    row.auto_plate_id = res.auto_plate_id;
                }
                if (res.attachment_path !== undefined) {
                    row.attachment_path = res.attachment_path;
                }
                row.vat_amount = res.vat_amount;
                row.total_amount = res.total_amount;

                if (res.seal_applied) {
                    showStatus(`✓ Seal & Sign Applied (Row ${idx + 1})`, 'saved');
                } else if (res.seal_reason === 'ALREADY_SEALED') {
                    showStatus(`ℹ️ Seal / Signature already exists in file (Row ${idx + 1})`, 'saved');
                } else {
                    showStatus('✓ Saved', 'saved');
                }

                ensureEmptyRowBuffer();
                renderTable();
                if (resolve) resolve(res);
            } else {
                showStatus(res.message || 'Error', 'error');
                if (reject) reject(new Error(res.message));
            }
        } catch (e) {
            showStatus('Error: ' + e.message, 'error');
            if (reject) reject(e);
        }
    }

    isQueueProcessing = false;
}

function saveRowToBackend(idx) {
    const row = records[idx];
    if (!row) return;

    const numAmt = parseFloat(row.amount) || 0;
    const hasContent =
        (row.plate_no && String(row.plate_no).trim() !== '') ||
        (row.particulars && String(row.particulars).trim() !== '') ||
        (row.received_date && String(row.received_date).trim() !== '') ||
        numAmt > 0;

    if (!row.id && !hasContent) {
        return;
    }

    return new Promise((resolve, reject) => {
        saveQueue.push({ idx, resolve, reject });
        processSaveQueue();
    });
}

function openAddNewDataModal() {
    modalEditingRecordId = null;
    const titleEl = document.querySelector('#addNewDataModal .modal-header-bar h3');
    if (titleEl) titleEl.innerText = '➕ Add New Debit Note';
    const submitBtn = document.getElementById('mSubmitBtn');
    if (submitBtn) submitBtn.innerText = 'Save Debit Note';
    document.getElementById('newRecordForm').reset();

    const populateSelect = (id, category, list) => {
        const sel = document.getElementById(id);
        const allowAddNew = ['approved_by', 'site', 'company', 'customer'].includes(category);
        sel.innerHTML =
            `<option value="">-- Select --</option>` +
            (list || []).map((v) => `<option value="${escapeHTML(v)}">${escapeHTML(v)}</option>`).join('') +
            (allowAddNew
                ? `<option value="__ADD_NEW__" style="font-weight: bold; color: #2563eb;">➕ Add New</option>`
                : '');
        sel.onchange = () => handleModalDropdownChange(id, category);
    };

    document.getElementById('m_approved_by').value = '';
    populateSelect('m_site', 'site', dropdownOptions.site);
    populateSelect('m_company', 'company', dropdownOptions.company);
    populateSelect('m_customer', 'customer', dropdownOptions.customer);
    populateSelect('m_status', 'status', dropdownOptions.status);
    document.getElementById('m_status').value = 'Received';
    document.getElementById('m_vat_status').value = '';
    syncModalVatStatusLock();

    const amtElReset = document.getElementById('m_amount');
    if (amtElReset) {
        amtElReset.readOnly = false;
        amtElReset.classList.remove('readonly-bg');
        amtElReset.title = '';
    }
    document.getElementById('m_total_amount').value = '0.00';
    document.getElementById('m_qc_entry').value = '';
    if (document.getElementById('m_inv_no')) document.getElementById('m_inv_no').value = '';
    if (document.getElementById('m_credit_note_no')) document.getElementById('m_credit_note_no').value = '';
    if (document.getElementById('m_amount_applied')) document.getElementById('m_amount_applied').value = '';
    modalCalculateGainLoss();
    document.getElementById('modalUploadProgressContainer').style.display = 'none';
    document.getElementById('addNewDataModal').style.display = 'flex';
}

async function handleModalDropdownChange(selectId, category) {
    const sel = document.getElementById(selectId);
    if (sel.value !== '__ADD_NEW__') {
        if (
            selectId === 'm_site' &&
            String(sel.value || '')
                .trim()
                .toLowerCase() === 'afif'
        ) {
            const vatSel = document.getElementById('m_vat_status');
            if (vatSel) {
                vatSel.value = 'Excluded';
                modalCalculateTotal();
                if (typeof modalCalculateGainLoss === 'function') {
                    modalCalculateGainLoss();
                }
            }
        }
        return;
    }

    const fieldLabel = category.replace('_', ' ').toUpperCase();
    const cleanVal = await showCustomPrompt(
        `Add New ${fieldLabel}`,
        `Enter new ${fieldLabel.toLowerCase()} to save permanently:`,
    );

    if (cleanVal) {
        showStatus('Saving...', 'saving');
        try {
            const res = await fetch('/debit-notes/api/add-dropdown', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: 'Bearer ' + (localStorage.getItem('dnAuthToken') || ''),
                },
                body: JSON.stringify({ category, value: cleanVal }),
            }).then((r) => r.json());

            if (res.success) {
                if (!dropdownOptions[category].includes(cleanVal)) {
                    dropdownOptions[category].push(cleanVal);
                    if (['site', 'customer', 'approved_by'].includes(category)) {
                        dropdownOptions[category].sort();
                    }
                }
                // Modal Dropdown റീഫ്രഷ് ചെയ്തു പുതിയ വാല്യൂ സെലക്ട് ചെയ്യുന്നു
                const populateSelect = (id, cat, list) => {
                    const s = document.getElementById(id);
                    s.innerHTML =
                        `<option value="">-- Select --</option>` +
                        (list || []).map((v) => `<option value="${escapeHTML(v)}">${escapeHTML(v)}</option>`).join('') +
                        `<option value="__ADD_NEW__" style="font-weight: bold; color: #2563eb;">➕ Add New</option>`;
                };
                populateSelect(selectId, category, dropdownOptions[category]);
                sel.value = cleanVal;
                renderTable();
                showStatus('✓ Added ' + cleanVal, 'saved');
            } else {
                showStatus(res.message || 'Failed to add', 'error');
                sel.value = '';
            }
        } catch (e) {
            showStatus('Network Error', 'error');
            sel.value = '';
        }
    } else {
        sel.value = '';
    }
}

function closeAddNewDataModal() {
    document.getElementById('addNewDataModal').style.display = 'none';
}

async function modalResolveDriverOwner() {
    const plate = document.getElementById('m_plate_no').value.trim().toUpperCase();
    const month = document.getElementById('m_month_year').value.trim();
    if (!plate) return;

    try {
        const res = await fetch('/debit-notes/api/resolve-driver-owner', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: 'Bearer ' + (localStorage.getItem('dnAuthToken') || ''),
            },
            body: JSON.stringify({ plate_no: plate, month_year: month }),
        }).then((r) => r.json());

        if (res.success) {
            document.getElementById('m_driver_name').value = res.driver_name || '';
            document.getElementById('m_owner_name').value = res.owner_name || '';
        }
    } catch (e) {
        console.error(e);
    }
}

// Mouse wheel scroll cheythaal number input value maaraathirikkan
document.addEventListener(
    'wheel',
    () => {
        const el = document.activeElement;
        if (el && el.tagName === 'INPUT' && el.type === 'number') {
            el.blur();
        }
    },
    { passive: true },
);

function syncModalVatStatusLock() {
    const amtEl = document.getElementById('m_amount');
    const amtVal = parseFloat(amtEl?.value) || 0;
    const vatSel = document.getElementById('m_vat_status');
    if (!vatSel) return;

    if (amtEl && amtEl.readOnly) {
        vatSel.disabled = true;
        return;
    }

    if (amtVal > 0) {
        vatSel.disabled = false;
    } else {
        vatSel.disabled = true;
        vatSel.value = '';
    }
}

function modalCalculateTotal() {
    syncModalVatStatusLock();
    const amt = parseFloat(document.getElementById('m_amount').value) || 0;
    const isExcluded = document.getElementById('m_vat_status').value === 'Excluded';
    const vat = isExcluded ? amt * 0.15 : 0;
    document.getElementById('m_total_amount').value = (amt + vat).toFixed(2);
}

function modalHandleVatStatusChange() {
    modalCalculateTotal();

    if (typeof modalCalculateGainLoss === 'function') {
        modalCalculateGainLoss();
    }
}

function modalCalculateGainLoss() {
    const glEl = document.getElementById('m_gain_loss');
    if (!glEl) return;
    const appliedRaw = (document.getElementById('m_amount_applied')?.value ?? '').trim();
    if (appliedRaw === '') {
        glEl.value = '';
        glEl.style.backgroundColor = '';
        glEl.style.color = '';
        return;
    }
    const qcVal = parseFloat(document.getElementById('m_qc_entry')?.value) || 0;
    const appliedVal = parseFloat(appliedRaw) || 0;
    const gl = qcVal - appliedVal;
    glEl.value = gl.toFixed(2);
    if (gl > 0.001) {
        glEl.style.backgroundColor = '#dcfce7';
        glEl.style.color = '#166534';
    } else if (gl < -0.001) {
        glEl.style.backgroundColor = '#fee2e2';
        glEl.style.color = '#991b1b';
    } else {
        glEl.style.backgroundColor = '';
        glEl.style.color = '#475569';
    }
}

async function submitNewRecordModal(e) {
    e.preventDefault();
    const amtVal = parseFloat(document.getElementById('m_amount').value) || 0;
    const vatStatusVal = document.getElementById('m_vat_status').value;
    if (amtVal > 0 && !vatStatusVal) {
        showDnAlert('VAT Status Required', 'Please choose VAT Status (Included or Excluded).');
        document.getElementById('m_vat_status').focus();
        return;
    }
    const btn = document.getElementById('mSubmitBtn');
    btn.disabled = true;
    btn.innerText = 'Saving...';

    const editingRow = modalEditingRecordId ? records.find((r) => Number(r.id) === Number(modalEditingRecordId)) : null;

    const newRec = {
        id: modalEditingRecordId || null,
        received_date: document.getElementById('m_received_date').value,
        submitted_date: document.getElementById('m_submitted_date').value,
        month_year: document.getElementById('m_month_year').value.trim(),
        approved_by: document.getElementById('m_approved_by').value,
        particulars: document.getElementById('m_particulars').value.trim(),
        plate_no: document.getElementById('m_plate_no').value.trim().toUpperCase(),
        auto_plate_id: editingRow ? editingRow.auto_plate_id || '' : '',
        driver_name: document.getElementById('m_driver_name').value,
        site: document.getElementById('m_site').value,
        company: document.getElementById('m_company').value,
        customer: document.getElementById('m_customer').value,
        amount: document.getElementById('m_amount').value,
        vat_status: document.getElementById('m_vat_status').value,
        qc_entry: document.getElementById('m_qc_entry').value,
        owner_name: document.getElementById('m_owner_name').value,
        status: document.getElementById('m_status').value,
        ref_no: document.getElementById('m_ref_no').value.trim(),
        work_order: document.getElementById('m_work_order').value.trim(),
        remark: document.getElementById('m_remark').value.trim(),
        inv_no: document.getElementById('m_inv_no')?.value.trim() || '',
        credit_note_no: document.getElementById('m_credit_note_no')?.value.trim() || '',
        amount_applied: document.getElementById('m_amount_applied')?.value.trim() || '',
        attachment_path: editingRow ? editingRow.attachment_path : '',
    };

    try {
        const res = await fetch('/debit-notes/api/save-row', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: 'Bearer ' + (localStorage.getItem('dnAuthToken') || ''),
                'x-client-id': myClientId,
            },
            body: JSON.stringify(newRec),
        }).then((r) => r.json());

        if (!res.success) throw new Error(res.message || 'Failed to save record');

        const newId = res.id;
        newRec.id = newId;
        modalEditingRecordId = newId;
        newRec.auto_plate_id = res.auto_plate_id || newRec.auto_plate_id || '';
        if (res.attachment_path !== undefined) {
            newRec.attachment_path = res.attachment_path;
        }
        newRec.vat_amount = res.vat_amount;
        newRec.total_amount = res.total_amount;

        const fileInput = document.getElementById('m_file');
        if (fileInput.files.length > 0) {
            const file = fileInput.files[0];
            if (!isValidAttachmentFile(file)) {
                fileInput.value = '';
                showDnAlert('Invalid File Type', 'Only PDF, PNG, JPG, or JPEG files are allowed.');
                return;
            }
            const formData = new FormData();
            formData.append('id', newId);
            formData.append('plate_no', (newRec.plate_no || '').trim().toUpperCase());
            formData.append('auto_plate_id', (newRec.auto_plate_id || '').trim());
            formData.append('month_year', (newRec.month_year || '').trim().toUpperCase());
            formData.append('particulars', (newRec.particulars || '').trim());
            formData.append('file', file);

            const progContainer = document.getElementById('modalUploadProgressContainer');
            const progBar = document.getElementById('modalUploadProgressBar');
            const progText = document.getElementById('modalUploadProgressText');
            progContainer.style.display = 'block';

            await new Promise((resolve, reject) => {
                const xhr = new XMLHttpRequest();
                xhr.open('POST', '/debit-notes/api/upload-attachment');
                xhr.setRequestHeader('Authorization', 'Bearer ' + (localStorage.getItem('dnAuthToken') || ''));

                xhr.upload.onprogress = function (ev) {
                    if (ev.lengthComputable) {
                        const pct = Math.round((ev.loaded / ev.total) * 100);
                        progBar.style.width = pct + '%';
                        progText.innerText = `Uploading: ${pct}%`;
                    }
                };

                xhr.onload = function () {
                    if (xhr.status === 200) {
                        const upRes = JSON.parse(xhr.responseText);
                        if (upRes.success) {
                            newRec.attachment_path = upRes.file_path;
                            resolve();
                        } else reject(new Error(upRes.message));
                    } else reject(new Error('File upload failed'));
                };

                xhr.onerror = () => reject(new Error('Network Error'));
                xhr.send(formData);
            });
        }

        const existingIdx = records.findIndex((r) => Number(r.id) === Number(newId));
        if (existingIdx !== -1) {
            records[existingIdx] = newRec;
        } else {
            records.push(newRec);
        }

        sortRecordsLatestFirst();
        ensureEmptyRowBuffer();
        renderTable();
        closeAddNewDataModal();
        showStatus('✓ Record Created Successfully', 'saved');
    } catch (err) {
        showStatus('Error: ' + err.message, 'error');
    } finally {
        btn.disabled = false;
        btn.innerText = 'Save Debit Note';
    }
}

let quickEditMode = null;
let quickEditRecordId = null;

function contextOpenQuickModal(mode) {
    const snMenu = document.getElementById('snContextMenu');
    if (snMenu) snMenu.style.display = 'none';

    if (activeRowIndex === null || !records[activeRowIndex]) return;
    const row = records[activeRowIndex];
    if (!row.id) {
        showStatus('Please save this row first before editing.', 'error');
        return;
    }

    quickEditMode = mode;
    quickEditRecordId = row.id;

    const numAmt = parseFloat(row.amount) || 0;
    const isExcluded = String(row.vat_status).toLowerCase() === 'excluded';
    const vatVal = isExcluded ? numAmt * 0.15 : 0;
    const totalVal = (numAmt + vatVal).toFixed(2);

    document.getElementById('qemTitle').innerText = mode === 'qc' ? '🧾 QC Entry' : '📄 Invoice Data';
    const subParts = [row.plate_no, row.month_year, row.ref_no].filter(Boolean);
    document.getElementById('qemSub').innerText = subParts.join('  •  ');

    document.getElementById('qem_total_amount').value = totalVal;
    document.getElementById('qem_qc_entry').value =
        row.qc_entry !== null && row.qc_entry !== undefined ? row.qc_entry : '';

    const statusWrap = document.getElementById('qem_status_wrap');
    const invoiceWrap = document.getElementById('qem_invoice_wrap');
    const statusSel = document.getElementById('qem_status');

    if (statusWrap) statusWrap.style.display = 'block';
    statusSel.innerHTML = (dropdownOptions.status || ['Received', 'Submitted', 'Paid'])
        .map((v) => `<option value="${escapeHTML(v)}">${escapeHTML(v)}</option>`)
        .join('');
    statusSel.value = row.status || 'Received';

    if (mode === 'qc') {
        invoiceWrap.style.display = 'none';
    } else {
        invoiceWrap.style.display = 'block';
        document.getElementById('qem_inv_no').value = row.inv_no || '';
        document.getElementById('qem_credit_note_no').value = row.credit_note_no || '';
        document.getElementById('qem_amount_applied').value =
            row.amount_applied !== null && row.amount_applied !== undefined && String(row.amount_applied).trim() !== ''
                ? row.amount_applied
                : '';
    }

    document.getElementById('quickRowEditModal').style.display = 'flex';
    setTimeout(() => document.getElementById('qem_qc_entry').focus(), 50);
}

function closeQuickRowEditModal() {
    document.getElementById('quickRowEditModal').style.display = 'none';
    quickEditMode = null;
    quickEditRecordId = null;
}

async function submitQuickRowEditModal(e) {
    e.preventDefault();
    if (quickEditRecordId === null) return;

    const btn = document.getElementById('qemSubmitBtn');
    btn.disabled = true;
    btn.innerText = 'Saving...';

    try {
        const idx = records.findIndex((r) => Number(r.id) === Number(quickEditRecordId));
        if (idx === -1) {
            throw new Error('This record is no longer available. Please refresh.');
        }
        const row = records[idx];
        row.qc_entry = document.getElementById('qem_qc_entry').value.trim();
        row.status = document.getElementById('qem_status').value;

        if (quickEditMode === 'invoice') {
            row.inv_no = document.getElementById('qem_inv_no').value.trim();
            row.credit_note_no = document.getElementById('qem_credit_note_no').value.trim();
            const rawApplied = document.getElementById('qem_amount_applied').value.trim();
            row.amount_applied = rawApplied === '' ? '' : rawApplied;
        }

        await saveRowToBackend(idx);
        closeQuickRowEditModal();
        renderTable();
    } catch (err) {
        showStatus(err.message || 'Failed to save changes', 'error');
    } finally {
        btn.disabled = false;
        btn.innerText = 'Save';
    }
}

function openSnMenu(e, idx) {
    e.preventDefault();
    if (!canEditDn()) return;
    activeRowIndex = idx;
    const menu = document.getElementById('snContextMenu');
    menu.style.display = 'flex';

    const menuHeight = menu.offsetHeight || 160;
    const menuWidth = menu.offsetWidth || 170;

    let posX = e.pageX;
    let posY = e.pageY;

    if (e.clientY + menuHeight > window.innerHeight) {
        posY = Math.max(10, e.pageY - menuHeight);
    }
    if (e.clientX + menuWidth > window.innerWidth) {
        posX = Math.max(10, e.pageX - menuWidth);
    }

    menu.style.left = posX + 'px';
    menu.style.top = posY + 'px';

    const isBuffer = idx === records.length - 1 && !records[idx].id;
    const isApproved = String(records[idx]?.approved_by || '').trim() !== '';
    const hideModify = isBuffer || isApproved;
    const editBtn = document.getElementById('cmEditRowBtn');
    if (editBtn) editBtn.style.display = hideModify ? 'none' : 'flex';
    const qcBtn = document.getElementById('cmQcEntryBtn');
    if (qcBtn) qcBtn.style.display = isBuffer ? 'none' : 'flex';
    const invBtn = document.getElementById('cmInvoiceDataBtn');
    if (invBtn) invBtn.style.display = isBuffer ? 'none' : 'flex';
    const cloneBtn = document.getElementById('cmCloneRowBtn');
    if (cloneBtn) cloneBtn.style.display = isBuffer ? 'none' : 'flex';
    document.getElementById('cmDeleteRowBtn').style.display = hideModify ? 'none' : 'flex';
}

let activeAttRowIndex = null;

function openAttMenu(e, idx) {
    e.preventDefault();
    e.stopPropagation();
    activeAttRowIndex = idx;

    const snMenu = document.getElementById('snContextMenu');
    if (snMenu) snMenu.style.display = 'none';

    const menu = document.getElementById('attContextMenu');
    if (!menu) return;

    const isApproved = String(records[idx]?.approved_by || '').trim() !== '';
    const allowAttModify = canEditDn() && !isApproved;
    const replaceBtn = document.getElementById('attCtxReplaceBtn');
    const deleteBtn = document.getElementById('attCtxDeleteBtn');
    if (replaceBtn) replaceBtn.style.display = allowAttModify ? 'flex' : 'none';
    if (deleteBtn) deleteBtn.style.display = allowAttModify ? 'flex' : 'none';

    menu.style.display = 'flex';

    const menuHeight = menu.offsetHeight || 110;
    const menuWidth = menu.offsetWidth || 150;
    let posX = e.pageX;
    let posY = e.pageY;

    if (e.clientY + menuHeight > window.innerHeight) {
        posY = Math.max(10, e.pageY - menuHeight);
    }
    if (e.clientX + menuWidth > window.innerWidth) {
        posX = Math.max(10, e.pageX - menuWidth);
    }

    menu.style.left = posX + 'px';
    menu.style.top = posY + 'px';
}

function attCtxDownload() {
    const menu = document.getElementById('attContextMenu');
    if (menu) menu.style.display = 'none';
    if (activeAttRowIndex === null || !records[activeAttRowIndex]) return;
    const r = records[activeAttRowIndex];
    if (!r.attachment_path) return;
    downloadAttachmentWithCustomName(null, r.attachment_path, r.plate_no || r.auto_plate_id || '', r.month_year || '');
}

function attCtxReplace() {
    const menu = document.getElementById('attContextMenu');
    if (menu) menu.style.display = 'none';
    if (activeAttRowIndex === null) return;
    triggerRowFileUpload(activeAttRowIndex);
}

let pendingAttDeleteIdx = null;

function attCtxDelete() {
    const menu = document.getElementById('attContextMenu');
    if (menu) menu.style.display = 'none';
    if (!canEditDn() || activeAttRowIndex === null || !records[activeAttRowIndex]) return;
    const row = records[activeAttRowIndex];
    if (!row.id || !row.attachment_path) return;

    if (String(row.attachment_path).includes('/REF_')) {
        showDnAlert(
            'Shared Ref No File',
            'This file is linked to multiple rows via Ref No Upload.\nPlease delete or edit it from "Ref No Upload → Active List".',
        );
        return;
    }

    pendingAttDeleteIdx = activeAttRowIndex;
    const modal = document.getElementById('attDeleteConfirmModal');
    if (modal) modal.style.display = 'flex';
}

function closeAttDeleteConfirm() {
    pendingAttDeleteIdx = null;
    const modal = document.getElementById('attDeleteConfirmModal');
    if (modal) modal.style.display = 'none';
}

async function confirmAttDelete() {
    const idx = pendingAttDeleteIdx;
    closeAttDeleteConfirm();
    if (idx === null || !records[idx]) return;
    const row = records[idx];
    if (!row.id || !row.attachment_path) return;

    showStatus('Deleting document...', 'saving');
    try {
        const res = await fetch('/debit-notes/api/delete-attachment', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: 'Bearer ' + (localStorage.getItem('dnAuthToken') || ''),
                'x-client-id': myClientId,
            },
            body: JSON.stringify({ id: row.id }),
        }).then((r) => r.json());

        if (!res.success) {
            showStatus(res.message || 'Delete failed', 'error');
            return;
        }

        row.attachment_path = null;
        renderTable();
        showStatus('Document deleted', 'saved');
    } catch (err) {
        showStatus(err.message || 'Delete error', 'error');
    }
}

document.addEventListener('click', (e) => {
    const menu = document.getElementById('snContextMenu');
    if (menu) menu.style.display = 'none';

    const attMenu = document.getElementById('attContextMenu');
    if (attMenu) attMenu.style.display = 'none';

    const monthPicker = document.getElementById('monthYearPicker');
    if (monthPicker && !e.target.closest('#monthYearPicker') && !e.target.closest('.month-picker-trigger')) {
        monthPicker.style.display = 'none';
    }
});

function contextAddRow() {
    records.splice(activeRowIndex + 1, 0, createBlankRowObj());
    renderTable();
}

function contextEditRow() {
    if (activeRowIndex === null || !records[activeRowIndex]) return;
    const source = records[activeRowIndex];
    if (String(source.approved_by || '').trim() !== '') {
        showDnAlert('Locked Record', `Approved by ${source.approved_by}. This record is read-only.`);
        return;
    }

    openAddNewDataModal();
    modalEditingRecordId = source.id ? Number(source.id) : null;

    const titleEl = document.querySelector('#addNewDataModal .modal-header-bar h3');
    if (titleEl) titleEl.innerText = '✏️ Edit Debit Note';
    const submitBtn = document.getElementById('mSubmitBtn');
    if (submitBtn) submitBtn.innerText = 'Update Debit Note';

    document.getElementById('m_received_date').value = source.received_date || '';
    document.getElementById('m_submitted_date').value = source.submitted_date || '';
    document.getElementById('m_month_year').value = source.month_year || '';
    document.getElementById('m_approved_by').value = source.approved_by || '';
    document.getElementById('m_particulars').value = source.particulars || '';
    document.getElementById('m_plate_no').value = source.plate_no || '';
    document.getElementById('m_driver_name').value = source.driver_name || '';
    document.getElementById('m_site').value = source.site || '';
    document.getElementById('m_company').value = source.company || '';
    document.getElementById('m_customer').value = source.customer || '';
    document.getElementById('m_amount').value = source.amount || '';
    document.getElementById('m_vat_status').value = source.vat_status || 'Included';
    document.getElementById('m_qc_entry').value = source.qc_entry || '';
    document.getElementById('m_owner_name').value = source.owner_name || '';
    document.getElementById('m_status').value = source.status || 'Received';

    if (document.getElementById('m_ref_no')) {
        document.getElementById('m_ref_no').value = source.ref_no || '';
        checkModalRefNoDuplicate(source.ref_no || '');
    }
    document.getElementById('m_work_order').value = source.work_order || '';
    document.getElementById('m_remark').value = source.remark || '';
    if (document.getElementById('m_inv_no')) document.getElementById('m_inv_no').value = source.inv_no || '';
    if (document.getElementById('m_credit_note_no'))
        document.getElementById('m_credit_note_no').value = source.credit_note_no || '';
    if (document.getElementById('m_amount_applied')) {
        document.getElementById('m_amount_applied').value =
            source.amount_applied !== null && source.amount_applied !== undefined ? source.amount_applied : '';
    }

    const isRowApproved = Boolean(source.approved_by && String(source.approved_by).trim() !== '');
    const amtElEdit = document.getElementById('m_amount');
    if (amtElEdit) {
        amtElEdit.readOnly = isRowApproved;
        amtElEdit.classList.toggle('readonly-bg', isRowApproved);
        amtElEdit.title = isRowApproved ? 'Approved row — Amount is locked' : '';
    }

    modalCalculateTotal();
    modalCalculateGainLoss();
}

function contextCloneRow() {
    if (activeRowIndex === null || !records[activeRowIndex]) return;
    const source = records[activeRowIndex];

    // ആദ്യം മോഡൽ തുറന്ന് ഡ്രോപ്‌ഡൗൺ ഓപ്ഷനുകൾ ലോഡ് ചെയ്യുക
    openAddNewDataModal();

    // തിരഞ്ഞെടുത്ത വരിയിലെ ഡാറ്റാ മോഡലിലേക്ക് ഫിൽ ചെയ്തു കൊടുക്കുക
    document.getElementById('m_received_date').value = source.received_date || '';
    document.getElementById('m_submitted_date').value = source.submitted_date || '';
    document.getElementById('m_month_year').value = source.month_year || '';
    document.getElementById('m_approved_by').value = '';
    document.getElementById('m_particulars').value = source.particulars || '';
    document.getElementById('m_plate_no').value = source.plate_no || '';
    document.getElementById('m_driver_name').value = source.driver_name || '';
    document.getElementById('m_site').value = source.site || '';
    document.getElementById('m_company').value = source.company || '';
    document.getElementById('m_customer').value = source.customer || '';
    document.getElementById('m_amount').value = source.amount || '';
    document.getElementById('m_vat_status').value = source.vat_status || 'Included';
    document.getElementById('m_qc_entry').value = source.qc_entry || '';
    document.getElementById('m_owner_name').value = source.owner_name || '';
    document.getElementById('m_status').value = source.status || 'Received';

    if (document.getElementById('m_ref_no')) {
        document.getElementById('m_ref_no').value = source.ref_no || '';
        checkModalRefNoDuplicate(source.ref_no || '');
    }
    document.getElementById('m_work_order').value = source.work_order || '';
    document.getElementById('m_remark').value = source.remark || '';
    if (document.getElementById('m_inv_no')) document.getElementById('m_inv_no').value = source.inv_no || '';
    if (document.getElementById('m_credit_note_no'))
        document.getElementById('m_credit_note_no').value = source.credit_note_no || '';
    if (document.getElementById('m_amount_applied')) {
        document.getElementById('m_amount_applied').value =
            source.amount_applied !== null && source.amount_applied !== undefined ? source.amount_applied : '';
    }

    // Total Amount & Gain/Loss കാൽക്കുലേറ്റ് ചെയ്യുക
    modalCalculateTotal();
    modalCalculateGainLoss();
}

async function contextDeleteRow() {
    const row = records[activeRowIndex];
    if (!row) return;
    if (String(row.approved_by || '').trim() !== '') {
        showDnAlert('Locked Record', `Approved by ${row.approved_by}. Cannot delete an approved record.`);
        return;
    }
    if (!row.id) {
        records.splice(activeRowIndex, 1);
        ensureEmptyRowBuffer();
        renderTable();
        return;
    }

    const label = [row.plate_no, row.month_year, row.ref_no].filter(Boolean).join(' | ') || `ID #${row.id}`;
    const ok = await showDnConfirm(
        '⚠️ Delete Debit Note',
        `Delete this Debit Note permanently?\n\n${label}`,
        '🗑️ Delete',
        true,
    );
    if (!ok) return;

    showStatus('Deleting...', 'saving');
    try {
        const res = await fetch('/debit-notes/api/delete-row', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: 'Bearer ' + (localStorage.getItem('dnAuthToken') || ''),
                'x-client-id': myClientId,
            },
            body: JSON.stringify({ id: row.id }),
        }).then((r) => r.json());

        if (res.success) {
            records.splice(activeRowIndex, 1);
            ensureEmptyRowBuffer();
            renderTable();
            showStatus('✓ Deleted', 'saved');
        } else {
            showStatus(res.message || 'Delete failed', 'error');
        }
    } catch (e) {
        showStatus('Delete failed: ' + e.message, 'error');
    }
}

const DATE_FILTER_COLS = ['received_date', 'submitted_date'];
const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function buildDateTreeHTML(values, col) {
    const isChecked = (v) => !activeFilters[col] || activeFilters[col].includes(v);

    const leaf = (value, label) => `
    <div class="filter-item tree-leaf">
      <input type="checkbox" value="${escapeHTML(value)}" ${isChecked(value) ? 'checked' : ''} class="col-filter-cb" onchange="onLeafChange()">
      <label>${escapeHTML(label)}</label>
    </div>`;

    const node = (label, inner, expanded) => `
    <div class="tree-node">
      <div class="tree-row">
        <span class="tree-toggle" onclick="toggleTreeNode(this)">${expanded ? '▼' : '▶'}</span>
        <input type="checkbox" class="tree-cb" onchange="onTreeParentChange(this)">
        <label>${label}</label>
      </div>
      <div class="tree-children" style="display:${expanded ? 'block' : 'none'}">${inner}</div>
    </div>`;

    const tree = {};
    const blanks = [];
    const others = [];

    values.forEach((v) => {
        if (v === '(Blanks)') return blanks.push(v);
        const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v);
        if (!m) return others.push(v);
        const y = m[1],
            mo = parseInt(m[2], 10) - 1;
        tree[y] = tree[y] || {};
        tree[y][mo] = tree[y][mo] || [];
        tree[y][mo].push(v);
    });

    let html = '';
    blanks.forEach((v) => (html += leaf(v, '(Blanks)')));
    others.forEach((v) => (html += leaf(v, v)));

    Object.keys(tree)
        .sort()
        .forEach((y) => {
            let monthsHtml = '';
            Object.keys(tree[y])
                .map(Number)
                .sort((a, b) => a - b)
                .forEach((mo) => {
                    const daysHtml = tree[y][mo]
                        .sort()
                        .map((v) => leaf(v, formatDateDisplay(v)))
                        .join('');
                    monthsHtml += node(MONTH_SHORT[mo], daysHtml, false);
                });
            html += node(y, monthsHtml, false);
        });

    return html;
}

function toggleTreeNode(el) {
    const node = el.closest('.tree-node');
    const children = node.querySelector(':scope > .tree-children');
    const open = children.style.display === 'none';
    children.style.display = open ? 'block' : 'none';
    el.innerText = open ? '▼' : '▶';
}

function onTreeParentChange(cb) {
    const node = cb.closest('.tree-node');
    node.querySelectorAll('.tree-leaf').forEach((item) => {
        if (item.style.display !== 'none') {
            item.querySelector('.col-filter-cb').checked = cb.checked;
        }
    });
    cb.indeterminate = false;
    syncSelectAllCheckbox();
}

function onLeafChange() {
    syncSelectAllCheckbox();
}

function updateTreeStates() {
    const nodes = Array.from(document.querySelectorAll('#filterList .tree-node')).reverse();
    nodes.forEach((node) => {
        const cb = node.querySelector(':scope > .tree-row > .tree-cb');
        const leaves = Array.from(node.querySelectorAll('.col-filter-cb'));
        const checkedCount = leaves.filter((l) => l.checked).length;
        cb.checked = leaves.length > 0 && checkedCount === leaves.length;
        cb.indeterminate = checkedCount > 0 && checkedCount < leaves.length;
    });
}

function openHeaderFilter(e, col) {
    e.preventDefault();
    activeHeaderCol = col;
    const popup = document.getElementById('filterPopup');
    popup.style.display = 'flex';
    popup.style.left = Math.min(e.pageX, window.innerWidth - 270) + 'px';
    popup.style.top = e.pageY + 'px';

    document.getElementById('filterSearchInput').value = '';
    document.getElementById('filterPopupTitle').innerText = 'Filter: ' + col.replace('_', ' ').toUpperCase();

    const unique = new Set();

    if (col === 'attachment') {
        unique.add('Has Attachment');
        unique.add('No Attachment');
    } else {
        records.forEach((r) => {
            let v = r[col];
            if (v === null || v === undefined || String(v).trim() === '') v = '(Blanks)';
            unique.add(String(v).trim());
        });
    }

    const sorted = Array.from(unique).sort();
    const listEl = document.getElementById('filterList');
    listEl.innerHTML = '';

    if (DATE_FILTER_COLS.includes(col)) {
        listEl.innerHTML = buildDateTreeHTML(sorted, col);
        syncSelectAllCheckbox();
        return;
    }

    let allChecked = true;
    sorted.forEach((v) => {
        const isChecked = !activeFilters[col] || activeFilters[col].includes(v);
        if (!isChecked) allChecked = false;
        listEl.innerHTML += `
      <div class="filter-item">
        <input type="checkbox" value="${escapeHTML(v)}" ${isChecked ? 'checked' : ''} class="col-filter-cb" onchange="syncSelectAllCheckbox()">
        <label>${escapeHTML(v)}</label>
      </div>
    `;
    });

    const selectAllCb = document.getElementById('filterSelectAllCb');
    if (selectAllCb) {
        selectAllCb.checked = allChecked && sorted.length > 0;
    }
}

function searchFilterList() {
    const q = document.getElementById('filterSearchInput').value.toLowerCase();

    document.querySelectorAll('#filterList .filter-item').forEach((item) => {
        const lbl = item.querySelector('label').innerText.toLowerCase();
        const raw = item.querySelector('.col-filter-cb').value.toLowerCase();
        item.style.display = lbl.includes(q) || raw.includes(q) ? 'flex' : 'none';
    });

    const nodes = Array.from(document.querySelectorAll('#filterList .tree-node')).reverse();
    nodes.forEach((node) => {
        const anyVisible = Array.from(node.querySelectorAll('.tree-leaf')).some((l) => l.style.display !== 'none');
        node.style.display = anyVisible ? '' : 'none';
        if (q && anyVisible) {
            node.querySelector(':scope > .tree-children').style.display = 'block';
            node.querySelector(':scope > .tree-row > .tree-toggle').innerText = '▼';
        }
    });

    syncSelectAllCheckbox();
}

function toggleSelectAllFilters(checkState) {
    // നിലവിൽ സെർച്ചിൽ ഫിൽറ്റർ ആയി കാണുന്ന (visible) ഐറ്റങ്ങളെ മാത്രം ബാധിക്കും
    document.querySelectorAll('#filterList .filter-item').forEach((item) => {
        if (item.style.display !== 'none') {
            const cb = item.querySelector('.col-filter-cb');
            if (cb) cb.checked = checkState;
        }
    });
    const selectAllCb = document.getElementById('filterSelectAllCb');
    if (selectAllCb) selectAllCb.checked = checkState;
    updateTreeStates();
}

function syncSelectAllCheckbox() {
    const visibleCbs = Array.from(document.querySelectorAll('#filterList .filter-item'))
        .filter((item) => item.style.display !== 'none')
        .map((item) => item.querySelector('.col-filter-cb'))
        .filter(Boolean);

    const selectAllCb = document.getElementById('filterSelectAllCb');
    if (selectAllCb && visibleCbs.length > 0) {
        const checkedCount = visibleCbs.filter((cb) => cb.checked).length;
        selectAllCb.checked = checkedCount === visibleCbs.length;
        selectAllCb.indeterminate = checkedCount > 0 && checkedCount < visibleCbs.length;
    }
    updateTreeStates();
}

function applyCurrentFilter() {
    const checked = Array.from(document.querySelectorAll('.col-filter-cb:checked')).map((cb) => cb.value);
    activeFilters[activeHeaderCol] = checked;
    document.getElementById('filterPopup').style.display = 'none';
    applyFiltersAndSearch();
}

function clearCurrentFilter() {
    delete activeFilters[activeHeaderCol];
    document.getElementById('filterPopup').style.display = 'none';
    applyFiltersAndSearch();
}

function sortCurrentColumn(direction) {
    records.sort((a, b) => {
        let va = a[activeHeaderCol] || '';
        let vb = b[activeHeaderCol] || '';
        return direction === 'asc'
            ? va.toString().localeCompare(vb.toString())
            : vb.toString().localeCompare(va.toString());
    });
    document.getElementById('filterPopup').style.display = 'none';
    renderTable();
}

function applyGlobalSearch() {
    renderTable();
}

function applyFiltersAndSearch() {
    const searchType = document.getElementById('searchType').value;
    const q = document.getElementById('searchInput').value.trim().toUpperCase();

    const trs = document.querySelectorAll('#tableBody tr');
    records.forEach((row, idx) => {
        if (!trs[idx]) return;
        let visible = true;

        for (let col in activeFilters) {
            if (col === 'attachment') {
                const hasFile = Boolean(row.attachment_path && String(row.attachment_path).trim() !== '');
                const statusVal = hasFile ? 'Has Attachment' : 'No Attachment';
                if (!activeFilters[col].includes(statusVal)) {
                    visible = false;
                    break;
                }
            } else {
                let v = row[col];
                if (v === null || v === undefined || String(v).trim() === '') v = '(Blanks)';
                if (!activeFilters[col].includes(String(v).trim())) {
                    visible = false;
                    break;
                }
            }
        }

        if (visible && q) {
            if (searchType === 'general') {
                const rowStr = Object.values(row).join(' ').toUpperCase();
                if (!rowStr.includes(q)) visible = false;
            } else if (searchType === 'plate_no') {
                const combinedPlate =
                    `${row.plate_no || ''} #${row.auto_plate_id || ''} ${row.auto_plate_id || ''}`.toUpperCase();
                if (!combinedPlate.includes(q)) visible = false;
            } else {
                const val = (row[searchType] || '').toUpperCase();
                if (!val.includes(q)) visible = false;
            }
        }

        trs[idx].style.display = visible ? '' : 'none';
    });
}

async function exportToExcel() {
    const headers = [
        'SN',
        'Received Date',
        'Submitted Date',
        'Month',
        'Approved By',
        'Particulars',
        'Plate No',
        'Driver Name',
        'Site',
        'Company',
        'Customer',
        'Amount',
        'VAT (15%)',
        'Total Amount',
        'QC Entry',
        'Owner Name',
        'Status',
        'Ref No',
        'Work Order',
        'Attachment Link',
        'Invoice No',
        'Credit Note No',
        'Amount Applied',
        'Gain / Loss',
        'Remark',
    ];

    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Debit Notes', {
        views: [
            {
                state: 'frozen',
                ySplit: 1,
                topLeftCell: 'A2',
                activeCell: 'A2',
                zoomScale: 80,
                zoomScaleNormal: 80,
            },
        ],
        pageSetup: {
            orientation: 'landscape',
            fitToPage: true,
            fitToWidth: 1,
            fitToHeight: 0,
        },
    });

    const headerRow = sheet.addRow(headers);
    headerRow.height = 26;
    headerRow.eachCell((cell) => {
        cell.fill = {
            type: 'pattern',
            pattern: 'solid',
            fgColor: { argb: 'FF1E3A8A' },
        };
        cell.font = {
            name: 'Calibri',
            size: 11,
            bold: true,
            color: { argb: 'FFFFFFFF' },
        };
        cell.alignment = {
            vertical: 'middle',
            horizontal: 'center',
            wrapText: true,
        };
        cell.border = {
            top: { style: 'thin', color: { argb: 'FFCBD5E1' } },
            left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
            bottom: { style: 'thin', color: { argb: 'FFCBD5E1' } },
            right: { style: 'thin', color: { argb: 'FFCBD5E1' } },
        };
    });

    records.forEach((r, idx) => {
        if (!r.id && !r.plate_no && !r.amount) return;
        const numAmt = parseFloat(r.amount) || 0;
        const isExcluded = String(r.vat_status).toLowerCase() === 'excluded';
        const vatVal = isExcluded ? numAmt * 0.15 : 0;
        const totVal = numAmt + vatVal;

        const row = sheet.addRow([
            idx + 1,
            formatDateDisplay(r.received_date),
            formatDateDisplay(r.submitted_date),
            r.month_year || '',
            r.approved_by || '',
            r.particulars || '',
            r.plate_no || '',
            r.driver_name || '',
            r.site || '',
            r.company || '',
            r.customer || '',
            numAmt,
            parseFloat(vatVal.toFixed(2)),
            totVal,
            parseFloat(r.qc_entry) || r.qc_entry || '',
            r.owner_name || '',
            r.status || '',
            r.ref_no || '',
            r.work_order || '',
            r.attachment_path ? 'https://fefei.tail129892.ts.net' + r.attachment_path : '',
            r.inv_no || '',
            r.credit_note_no || '',
            r.amount_applied !== null && r.amount_applied !== undefined && String(r.amount_applied).trim() !== ''
                ? parseFloat(r.amount_applied)
                : '',
            r.amount_applied !== null && r.amount_applied !== undefined && String(r.amount_applied).trim() !== ''
                ? Math.round(((parseFloat(r.qc_entry) || 0) - (parseFloat(r.amount_applied) || 0)) * 100) / 100
                : '',
            r.remark || '',
        ]);

        row.eachCell((cell) => {
            cell.alignment = { vertical: 'middle' };
            cell.border = {
                top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
                left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
                bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
                right: { style: 'thin', color: { argb: 'FFE2E8F0' } },
            };
        });
    });

    sheet.autoFilter = {
        from: { row: 1, column: 1 },
        to: { row: sheet.rowCount, column: headers.length },
    };

    sheet.columns.forEach((col, i) => {
        let maxLen = headers[i].length;
        col.eachCell({ includeEmpty: false }, (cell) => {
            const len = String(cell.value ?? '').length;
            if (len > maxLen) maxLen = len;
        });
        col.width = Math.min(Math.max(maxLen + 3, 10), 42);
    });

    const buffer = await workbook.xlsx.writeBuffer();
    const blob = new Blob([buffer], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'Debit_Notes_Report.xlsx';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
}

async function downloadAttachmentWithCustomName(e, fileUrl, plateNo, monthYear) {
    if (e && typeof e.preventDefault === 'function') e.preventDefault();
    if (!fileUrl) return;

    const cleanFileFromUrl = fileUrl.split('/').pop().split(/\#|\?/)[0];
    const cleanPlate = (plateNo || 'VEHICLE').replace(/[^a-zA-Z0-9]/g, '_').toUpperCase();
    const cleanMonth = (monthYear || 'MONTH').replace(/[^a-zA-Z0-9]/g, '_').toUpperCase();

    const ext = fileUrl.split('.').pop().split(/\#|\?/)[0] || 'pdf';
    const downloadFileName = cleanFileFromUrl || `${cleanPlate}_${cleanMonth}.${ext}`;

    showStatus('Downloading file...', 'saving');

    try {
        const response = await fetch(fileUrl);
        if (!response.ok) throw new Error('Network response was not ok');

        const blob = await response.blob();
        const blobUrl = window.URL.createObjectURL(blob);

        const link = document.createElement('a');
        link.href = blobUrl;
        link.download = downloadFileName;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);

        window.URL.revokeObjectURL(blobUrl);
        showStatus('✓ Downloaded', 'saved');
    } catch (err) {
        const link = document.createElement('a');
        link.href = fileUrl;
        link.download = downloadFileName;
        link.target = '_blank';
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        showStatus('✓ Downloaded', 'saved');
    }
}

let activeViewerUrl = '';
let activeViewerPlate = '';
let activeViewerMonth = '';

function openPdfViewerModal(fileUrl, plateNo, monthYear) {
    if (!fileUrl) return;
    activeViewerUrl = fileUrl;
    activeViewerPlate = plateNo || '';
    activeViewerMonth = monthYear || '';

    document.getElementById('pdfViewerTitle').innerText = `${plateNo || 'VEHICLE'} - ${monthYear || 'ATTACHMENT'}`;
    document.getElementById('pdfViewerFrame').src = fileUrl;
    document.getElementById('pdfViewerModal').style.display = 'flex';
}

function closePdfViewerModal() {
    document.getElementById('pdfViewerModal').style.display = 'none';
    document.getElementById('pdfViewerFrame').src = '';
    activeViewerUrl = '';
}

function viewerOpenNewTab() {
    if (!activeViewerUrl) return;
    window.open(activeViewerUrl, '_blank');
}

function viewerDownloadFile() {
    if (!activeViewerUrl) return;
    downloadAttachmentWithCustomName(new Event('click'), activeViewerUrl, activeViewerPlate, activeViewerMonth);
}

async function viewerCopyAsImage() {
    if (!activeViewerUrl) return;
    showStatus('Rendering & copying image...', 'saving');

    try {
        // PDF ആണെങ്കിൽ ക്യാൻവാസിലേക്ക് റെൻഡർ ചെയ്യാനായി pdfjs ഉപയോഗിക്കാം അല്ലെങ്കിൽ സാധാരണ ഇമേജ് ആണെങ്കിൽ നേരിട്ട് കോപ്പി ചെയ്യാം
        const isPdf = activeViewerUrl.toLowerCase().split(/[#?]/)[0].endsWith('.pdf');

        if (!isPdf) {
            const resp = await fetch(activeViewerUrl);
            const blob = await resp.blob();
            await navigator.clipboard.write([new ClipboardItem({ [blob.type]: blob })]);
            showStatus('✓ Image Copied to Clipboard', 'saved');
            return;
        }

        // PDF ആവുമ്പോൾ PDF.js ലൈബ്രറി ഉപയോഗിച്ച് ഒന്നാമത്തെ പേജ് canvas ലേക്ക് render ചെയ്യുന്നു
        if (!window.pdfjsLib) {
            await new Promise((resolve, reject) => {
                const script = document.createElement('script');
                script.src = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/2.16.105/pdf.min.js';
                script.onload = () => {
                    window.pdfjsLib.GlobalWorkerOptions.workerSrc =
                        'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/2.16.105/pdf.worker.min.js';
                    resolve();
                };
                script.onerror = reject;
                document.head.appendChild(script);
            });
        }

        const loadingTask = window.pdfjsLib.getDocument(activeViewerUrl);
        const pdf = await loadingTask.promise;
        const page = await pdf.getPage(1);

        const viewport = page.getViewport({ scale: 2.0 });
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d');
        canvas.height = viewport.height;
        canvas.width = viewport.width;

        await page.render({ canvasContext: ctx, viewport: viewport }).promise;

        canvas.toBlob(async (blob) => {
            if (!blob) {
                showStatus('Failed to create image blob', 'error');
                return;
            }
            try {
                await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
                showStatus('✓ PDF Page 1 Copied as Image', 'saved');
            } catch (err) {
                console.error(err);
                showStatus('Clipboard permission denied', 'error');
            }
        }, 'image/png');
    } catch (e) {
        console.error('Copy Image Error:', e);
        showStatus('Copy Failed: ' + e.message, 'error');
    }
}
function copyCellTextOnContextMenu(e, label) {
    e.preventDefault();
    let text = '';

    // സെല്ലിനകത്ത് input tag ഉണ്ടെങ്കിൽ അതിന്റെ value എടുക്കുന്നു, ഇല്ലെങ്കിൽ innerText
    const inputEl = e.currentTarget.querySelector('input');
    if (inputEl) {
        text = inputEl.value.trim();
    } else {
        text = e.currentTarget.innerText.trim();
    }

    if (!text) {
        showStatus(`${label} is empty`, 'saving');
        return;
    }

    navigator.clipboard
        .writeText(text)
        .then(() => {
            showStatus(`✓ Copied ${label}: ${text}`, 'saved');
        })
        .catch(() => {
            // Fallback for older browsers
            const ta = document.createElement('textarea');
            ta.value = text;
            document.body.appendChild(ta);
            ta.select();
            document.execCommand('copy');
            document.body.removeChild(ta);
            showStatus(`✓ Copied ${label}: ${text}`, 'saved');
        });
}

// ==========================================
// BULK ATTACH BY REFERENCE NO
// ==========================================
let allRefNoOptionsCache = [];

function populateRefNoSelectOptions(filterQuery = '') {
    const selectEl = document.getElementById('refModalSelect');
    const q = (filterQuery || '').trim().toLowerCase();
    const prevVal = selectEl.value;

    const filtered = q
        ? allRefNoOptionsCache.filter((item) => item.label.toLowerCase().includes(q))
        : allRefNoOptionsCache;

    selectEl.innerHTML =
        `<option value="">-- Choose Reference No (${filtered.length}) --</option>` +
        filtered
            .map(
                (item) =>
                    `<option value="${escapeHTML(item.label)}">${escapeHTML(item.label)} (${item.count} row${item.count > 1 ? 's' : ''})</option>`,
            )
            .join('');

    if (filtered.length === 1) {
        selectEl.value = filtered[0].label;
        renderRefNoMatchingRows(filtered[0].label);
    } else if (prevVal && filtered.some((item) => item.label === prevVal)) {
        selectEl.value = prevVal;
    } else {
        selectEl.value = '';
        renderRefNoMatchingRows('');
    }
}

function filterRefNoDropdown(query) {
    populateRefNoSelectOptions(query);
}

function openRefNoUploadModal() {
    const container = document.getElementById('refModalRowsContainer');
    const searchInp = document.getElementById('refModalSearchInput');
    if (searchInp) searchInp.value = '';
    document.getElementById('refModalFileInput').value = '';
    document.getElementById('refModalProgressContainer').style.display = 'none';

    const refMap = new Map();
    records.forEach((r) => {
        if (!r.id) return;
        const ref = (r.ref_no || '').trim();
        if (ref) {
            const key = ref.toLowerCase();
            if (!refMap.has(key)) {
                refMap.set(key, { label: ref, count: 0 });
            }
            refMap.get(key).count += 1;
        }
    });

    allRefNoOptionsCache = Array.from(refMap.values()).sort((a, b) =>
        a.label.localeCompare(b.label, undefined, { numeric: true }),
    );

    populateRefNoSelectOptions('');
    container.innerHTML = `<div style="padding: 20px; text-align: center; color: #64748b; font-size: 12px;">Search or choose a Reference No above to view matching entries.</div>`;
    isRefModalListMode = false;
    setRefModalViewMode(false);
    document.getElementById('refNoUploadModal').style.display = 'flex';
    if (searchInp) setTimeout(() => searchInp.focus(), 60);
}

function closeRefNoUploadModal() {
    document.getElementById('refNoUploadModal').style.display = 'none';
}

let isRefModalListMode = false;

function setRefModalViewMode(showList) {
    isRefModalListMode = showList;
    const uploadSec = document.getElementById('refModalUploadSection');
    const listSec = document.getElementById('refModalListContainer');
    const listBtn = document.getElementById('refModalListBtn');
    const uploadBtn = document.getElementById('refModalUploadBtn');

    if (uploadSec) uploadSec.style.display = showList ? 'none' : 'block';
    if (listSec) listSec.style.display = showList ? 'block' : 'none';
    if (uploadBtn) uploadBtn.style.display = showList ? 'none' : 'inline-flex';
    if (listBtn) listBtn.innerHTML = showList ? 'Back' : '📋 Active List';
}

function toggleRefNoUploadedList() {
    if (!isRefModalListMode) {
        renderRefNoUploadedList();
        setRefModalViewMode(true);
    } else {
        setRefModalViewMode(false);
    }
}

function renderRefNoUploadedList() {
    const listContainer = document.getElementById('refModalListContainer');
    if (!listContainer) return;

    const grouped = new Map();
    records.forEach((r, idx) => {
        if (!r.id) return;
        const ref = (r.ref_no || '').trim();
        const att = (r.attachment_path || '').trim();
        if (!ref || !att) return;
        // Prioritize shared REF_ uploads or any attached file linked to a Ref No
        const isBulkRefFile = att.includes('/REF_');
        if (!isBulkRefFile) return;

        const key = ref.toLowerCase();
        if (!grouped.has(key)) {
            grouped.set(key, {
                refNo: ref,
                filePath: att,
                sns: [],
            });
        }
        grouped.get(key).sns.push(idx + 1);
    });

    const items = Array.from(grouped.values()).sort((a, b) =>
        a.refNo.localeCompare(b.refNo, undefined, { numeric: true }),
    );

    if (items.length === 0) {
        listContainer.innerHTML = `<div style="padding: 24px; text-align: center; color: #64748b; font-size: 12.5px;">No Ref No bulk uploads found yet.</div>`;
        return;
    }

    let html = `
    <table style="width: 100%; border-collapse: collapse; font-size: 12px;">
      <thead>
        <tr style="background: #0f172a; color: #ffffff; position: sticky; top: 0;">
          <th style="padding: 8px; width: 45px; text-align: center;">SN</th>
          <th style="padding: 8px; text-align: left;">Ref No</th>
          <th style="padding: 8px; text-align: left;">Row SNs</th>
          <th style="padding: 8px; text-align: center;">File</th>
          <th style="padding: 8px; text-align: center;">Action</th>
        </tr>
      </thead>
      <tbody>
  `;

    items.forEach((it, idx) => {
        const escRef = escapeHTML(it.refNo);
        const escPath = escapeHTML(it.filePath);
        html += `
      <tr style="border-bottom: 1px solid #e2e8f0;">
        <td style="padding: 7px 8px; text-align: center; font-weight: 700;">${idx + 1}</td>
        <td style="padding: 7px 8px; font-weight: 700; color: #0284c7;">${escRef}</td>
        <td style="padding: 7px 8px;">${it.sns.join(', ')}</td>
        <td style="padding: 7px 8px; text-align: center;">
          <button type="button" class="btn btn-outline" style="padding: 3px 8px; font-size: 11px;" data-path="${escPath}" data-ref="${escRef}" onclick="openPdfViewerModal(this.dataset.path, 'Ref: ' + this.dataset.ref, '')">📎 View</button>
        </td>
        <td style="padding: 7px 8px; text-align: center; white-space: nowrap;">
          <button type="button" class="btn btn-primary" style="padding: 3px 10px; font-size: 11px;" data-ref="${escRef}" onclick="editRefNoFromList(this.dataset.ref)">✏️ Edit</button>
          ${canEditDn() ? `<button type="button" class="btn" style="padding: 3px 10px; font-size: 11px; margin-left: 4px; background: #dc2626; color: #fff; border: none;" data-ref="${escRef}" data-path="${escPath}" data-count="${Number(it.sns.length)}" onclick="deleteRefNoFromList(this.dataset.ref, this.dataset.path, Number(this.dataset.count))">🗑️ Delete</button>` : ''}
        </td>
      </tr>
    `;
    });

    html += `</tbody></table>`;
    listContainer.innerHTML = html;
}

function editRefNoFromList(refNo) {
    setRefModalViewMode(false);
    const searchInp = document.getElementById('refModalSearchInput');
    if (searchInp) searchInp.value = '';
    populateRefNoSelectOptions('');
    const selectEl = document.getElementById('refModalSelect');
    if (selectEl) {
        selectEl.value = refNo;
        renderRefNoMatchingRows(refNo);
    }
}

async function deleteRefNoFromList(refNo, filePath, rowCount) {
    if (!canEditDn()) return;
    const ok = await showDnConfirm(
        '⚠️ Delete Shared Ref File',
        `Delete the shared file for Ref No "${refNo}"?\nThis will unlink ${rowCount} row(s) and remove the file from the server.`,
        '🗑️ Delete All',
        true,
    );
    if (!ok) return;

    showStatus('Deleting shared file...', 'saving');
    try {
        const res = await fetch('/debit-notes/api/delete-by-ref', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: 'Bearer ' + (localStorage.getItem('dnAuthToken') || ''),
                'x-client-id': myClientId,
            },
            body: JSON.stringify({ ref_no: refNo, file_path: filePath }),
        }).then((r) => r.json());

        if (!res.success) {
            showStatus(res.message || 'Delete failed', 'error');
            return;
        }

        const cleanRef = refNo.trim().toLowerCase();
        records.forEach((r) => {
            if ((r.ref_no || '').trim().toLowerCase() === cleanRef && r.attachment_path === filePath) {
                r.attachment_path = null;
            }
        });

        renderTable();
        renderRefNoUploadedList();
        showStatus(`✓ Shared file deleted (${res.updated_count || rowCount} rows updated)`, 'saved');
    } catch (err) {
        showStatus('Delete error: ' + err.message, 'error');
    }
}

function renderRefNoMatchingRows(selectedRef) {
    const container = document.getElementById('refModalRowsContainer');
    const cleanRef = (selectedRef || '').trim().toLowerCase();

    if (!cleanRef) {
        container.innerHTML = `<div style="padding: 20px; text-align: center; color: #64748b; font-size: 12px;">Choose a Reference No above to view matching entries.</div>`;
        return;
    }

    const matched = records
        .map((r, globalIdx) => ({ r, sn: globalIdx + 1 }))
        .filter(({ r }) => r.id && (r.ref_no || '').trim().toLowerCase() === cleanRef);

    if (matched.length === 0) {
        container.innerHTML = `<div style="padding: 20px; text-align: center; color: #ef4444; font-size: 12px;">No saved rows found for this Reference No.</div>`;
        return;
    }

    let html = `
    <table style="width: 100%; border-collapse: collapse; font-size: 12px;">
      <thead>
        <tr style="background: #0f172a; color: #ffffff;">
          <th style="padding: 7px 10px; width: 40px; text-align: center;">
            <input type="checkbox" checked onchange="toggleAllRefModalChecks(this.checked)">
          </th>
          <th style="padding: 7px 8px; width: 45px;">SN</th>
          <th style="padding: 7px 8px;">Month</th>
          <th style="padding: 7px 8px;">Plate / ID</th>
          <th style="padding: 7px 8px;">Particulars</th>
          <th style="padding: 7px 8px; text-align: right;">Total</th>
          <th style="padding: 7px 8px; text-align: center;">Current File</th>
        </tr>
      </thead>
      <tbody>
  `;

    matched.forEach(({ r, sn }) => {
        const plateDisp = r.plate_no
            ? escapeHTML(r.plate_no)
            : r.auto_plate_id
              ? `#${escapeHTML(r.auto_plate_id)}`
              : '-';
        const totDisp = (parseFloat(r.total_amount) || parseFloat(r.amount) || 0).toFixed(2);
        const fileStatus = r.attachment_path
            ? `<span style="color: #15803d; font-weight: 600;">Attached</span>`
            : `<span style="color: #94a3b8;">None</span>`;

        html += `
      <tr style="border-bottom: 1px solid #e2e8f0;">
        <td style="padding: 6px 10px; text-align: center;">
          <input type="checkbox" class="ref-modal-row-cb" value="${r.id}" checked>
        </td>
        <td style="padding: 6px 8px; text-align: center; font-weight: 700;">${sn}</td>
        <td style="padding: 6px 8px; text-align: center;">${escapeHTML(r.month_year || '-')}</td>
        <td style="padding: 6px 8px; text-align: center; font-weight: 600;">${plateDisp}</td>
        <td style="padding: 6px 8px;">${escapeHTML(r.particulars || '-')}</td>
        <td style="padding: 6px 8px; text-align: right; font-weight: 600;">${totDisp}</td>
        <td style="padding: 6px 8px; text-align: center;">${fileStatus}</td>
      </tr>
    `;
    });

    html += `</tbody></table>`;
    container.innerHTML = html;
}

function toggleAllRefModalChecks(checkedState) {
    document.querySelectorAll('.ref-modal-row-cb').forEach((cb) => {
        cb.checked = checkedState;
    });
}

async function submitRefNoBulkUpload() {
    const refNo = (document.getElementById('refModalSelect').value || '').trim();
    const fileInput = document.getElementById('refModalFileInput');
    const checkedIds = Array.from(document.querySelectorAll('.ref-modal-row-cb:checked')).map((cb) => Number(cb.value));

    if (!refNo) {
        showStatus('Please select a Reference No', 'error');
        return;
    }
    if (checkedIds.length === 0) {
        showStatus('Please keep at least one row checked', 'error');
        return;
    }
    if (!fileInput.files.length) {
        showStatus('Please choose a file to upload', 'error');
        return;
    }
    if (!isValidAttachmentFile(fileInput.files[0])) {
        fileInput.value = '';
        showDnAlert('Invalid File Type', 'Only PDF, PNG, JPG, or JPEG files are allowed.');
        return;
    }

    const btn = document.getElementById('refModalUploadBtn');
    const progContainer = document.getElementById('refModalProgressContainer');
    const progBar = document.getElementById('refModalProgressBar');
    const progText = document.getElementById('refModalProgressText');

    btn.disabled = true;
    btn.innerText = 'Uploading...';
    progContainer.style.display = 'block';
    progBar.style.width = '0%';

    const formData = new FormData();
    formData.append('ref_no', refNo);
    formData.append('row_ids', JSON.stringify(checkedIds));
    formData.append('file', fileInput.files[0]);

    try {
        await new Promise((resolve, reject) => {
            const xhr = new XMLHttpRequest();
            xhr.open('POST', '/debit-notes/api/upload-by-ref');
            xhr.setRequestHeader('Authorization', 'Bearer ' + (localStorage.getItem('dnAuthToken') || ''));
            xhr.setRequestHeader('x-client-id', myClientId);

            xhr.upload.onprogress = function (ev) {
                if (ev.lengthComputable) {
                    const pct = Math.round((ev.loaded / ev.total) * 100);
                    progBar.style.width = pct + '%';
                    progText.innerText = `Uploading: ${pct}%`;
                }
            };

            xhr.onload = function () {
                if (xhr.status === 200) {
                    const res = JSON.parse(xhr.responseText);
                    if (res.success) {
                        checkedIds.forEach((id) => {
                            const target = records.find((r) => Number(r.id) === Number(id));
                            if (target) target.attachment_path = res.file_path;
                        });
                        resolve(res);
                    } else {
                        reject(new Error(res.message || 'Upload failed'));
                    }
                } else {
                    reject(new Error('HTTP Upload Error'));
                }
            };

            xhr.onerror = () => reject(new Error('Network Error'));
            xhr.send(formData);
        });

        renderTable();
        closeRefNoUploadModal();
        showStatus(`✓ Shared file linked to ${checkedIds.length} row(s)`, 'saved');
    } catch (err) {
        showStatus('Error: ' + err.message, 'error');
    } finally {
        btn.disabled = false;
        btn.innerText = '⬆️ Upload & Link Selected Rows';
    }
}
