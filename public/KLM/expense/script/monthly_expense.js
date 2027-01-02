let journalEntries = [];
let currentRenderedRows = [];

// Filter & Sort System Variables
let activeTableFilters = {};
let currentFilterCol = '';
let currentSort = { col: '', dir: '' };

// Virtual Scrolling Config
const VIRTUAL_ROW_HEIGHT = 38;
const VIRTUAL_OVERSCAN = 12;
const FULL_RENDER_LIMIT = 500;
let _vsRafId = null;

// Excel-style Column Resizing Config
const COL_WIDTHS_STORAGE_KEY = 'klm_expense_col_widths_v1';
const DEFAULT_COL_WIDTHS = {
    date: 108,
    particulars: 340,
    category: 170,
    source: 155,
    debit: 120,
    credit: 120,
    actions: 76,
};
const MIN_COL_WIDTHS = {
    date: 82,
    particulars: 120,
    category: 82,
    source: 82,
    debit: 82,
    credit: 82,
    actions: 68,
};
const MAX_AUTOFIT_WIDTH = 600;
let _colWidths = { ...DEFAULT_COL_WIDTHS };
let _suppressFilterClick = false;
let _resizeGuideEl = null;

// Categories & Prefixes
const DEFAULT_CATEGORIES = [
    { value: 'Expense', label: 'General Expense', prefix: '' },
    { value: 'Purchase', label: 'Purchase', prefix: '' },
    { value: 'Fixed Assets', label: 'Fixed Assets', prefix: '' },
    { value: 'Office Rent', label: 'Office Rent', prefix: 'Room Rent :: ' },
    { value: 'Office Electricity', label: 'Office Electricity', prefix: '' },
    { value: 'Office Account', label: 'Office Account', prefix: '' },
    { value: 'Settlement - Staff', label: 'Settlement - Pay to Staff', prefix: '' },
    { value: 'Settlement - Credit', label: 'Settlement - Pay Vendor', prefix: '' },
];
const CAT_CACHE_KEY = 'klm_expense_custom_categories_v1';
let customCategories = [];
let _lastSelectedCategory = 'Expense';
let _suggestActiveIdx = -1;
let _currentSuggestions = [];
let _catSuggestActiveIdx = -1;
let _currentCatSuggestions = [];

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

// 🟢 Category Helpers
function getAllCategories() {
    const map = new Map();
    DEFAULT_CATEGORIES.forEach((c) => {
        map.set(c.value.toLowerCase(), { ...c });
    });
    customCategories.forEach((c) => {
        const name = String(c.name || c.value || '').trim();
        if (!name) return;
        const key = name.toLowerCase();
        if (map.has(key)) {
            const existing = map.get(key);
            if (c.prefix !== undefined && c.prefix !== null && c.prefix !== '') {
                existing.prefix = String(c.prefix);
            }
        } else {
            map.set(key, {
                value: name,
                label: name,
                prefix: String(c.prefix || ''),
            });
        }
    });
    return Array.from(map.values());
}

function getCategoryPrefix(catValue) {
    const key = String(catValue || '')
        .trim()
        .toLowerCase();
    const match = getAllCategories().find((c) => c.value.toLowerCase() === key);
    return match ? String(match.prefix || '') : '';
}

function getCategoryLabel(catValue) {
    const key = String(catValue || '')
        .trim()
        .toLowerCase();
    const match = getAllCategories().find((c) => c.value.toLowerCase() === key);
    return match ? match.label : String(catValue || '');
}

function populateCategoryDropdown(selectedVal = '') {
    const hidden = document.getElementById('popCategory');
    const search = document.getElementById('popCategorySearch');
    if (!hidden) return;
    if (!selectedVal || selectedVal === '__ADD_NEW__') {
        hidden.value = '';
        if (search) search.value = '';
        return;
    }
    hidden.value = selectedVal;
    if (search) search.value = getCategoryLabel(selectedVal);
    _lastSelectedCategory = selectedVal;
}

function hideCategorySuggestions() {
    const list = document.getElementById('categorySuggestList');
    if (list) list.classList.remove('open');
    _catSuggestActiveIdx = -1;
}

function selectCategoryOption(catVal) {
    const hidden = document.getElementById('popCategory');
    const search = document.getElementById('popCategorySearch');
    if (catVal === '__ADD_NEW__') {
        const typed = search ? search.value.trim() : '';
        hideCategorySuggestions();
        openCategoryModal();
        if (
            typed &&
            !getAllCategories().some(
                (c) => c.label.toLowerCase() === typed.toLowerCase() || c.value.toLowerCase() === typed.toLowerCase(),
            )
        ) {
            document.getElementById('newCatName').value = typed;
        }
        return;
    }
    if (hidden) hidden.value = catVal;
    if (search) search.value = getCategoryLabel(catVal);
    _lastSelectedCategory = catVal;
    hideCategorySuggestions();
    applyPrefixIfAppropriate(catVal, false);
}

function renderCategorySuggestions(showAll = false) {
    const search = document.getElementById('popCategorySearch');
    const list = document.getElementById('categorySuggestList');
    if (!search || !list) return;

    const q = showAll ? '' : search.value.trim().toLowerCase();
    const allCats = getAllCategories();
    const matched = allCats.filter((c) => !q || c.label.toLowerCase().includes(q) || c.value.toLowerCase().includes(q));
    _currentCatSuggestions = [...matched.map((c) => c.value), '__ADD_NEW__'];
    _catSuggestActiveIdx = -1;

    let html = matched
        .map(
            (c, idx) =>
                `<div class="suggest-item" data-idx="${idx}" title="${_escHtml(c.value)}">${_escHtml(c.label)}</div>`,
        )
        .join('');
    const rawTyped = search.value.trim();
    const hasExact =
        !rawTyped ||
        allCats.some(
            (c) => c.label.toLowerCase() === rawTyped.toLowerCase() || c.value.toLowerCase() === rawTyped.toLowerCase(),
        );
    const addLabel = !hasExact ? `+ Add "${_escHtml(rawTyped)}"` : '+ Add New Category...';
    html += `<div class="suggest-item suggest-add-new" data-idx="${matched.length}">${addLabel}</div>`;
    list.innerHTML = html;
    list.classList.add('open');

    list.querySelectorAll('.suggest-item').forEach((el) => {
        el.addEventListener('mousedown', (e) => {
            e.preventDefault();
            const i = Number(el.dataset.idx);
            const chosen = _currentCatSuggestions[i];
            if (chosen !== undefined) selectCategoryOption(chosen);
        });
    });
}

// 🟢 Right-click Category Manager Modal (Rename & Bulk Prefix)
function getManagerCategoriesList() {
    const map = new Map();
    getAllCategories().forEach((c) => {
        map.set(c.value.toLowerCase(), {
            name: c.value,
            prefix: c.prefix || '',
            count: 0,
        });
    });
    journalEntries.forEach((e) => {
        const name = String(e.category || '').trim();
        if (!name) return;
        const key = name.toLowerCase();
        if (!map.has(key)) {
            map.set(key, { name, prefix: '', count: 0 });
        }
        map.get(key).count += 1;
    });
    return Array.from(map.values()).sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
}

function openCategoryManagerModal() {
    const body = document.getElementById('catManagerBody');
    if (!body) return;
    const rows = getManagerCategoriesList();
    body.innerHTML = rows
        .map(
            (r) => `
            <tr data-old-name="${_escHtml(r.name)}" data-old-prefix="${_escHtml(r.prefix)}">
                <td><input type="text" class="catmgr-input catmgr-name" value="${_escHtml(r.name)}" maxlength="100" /></td>
                <td><input type="text" class="catmgr-input catmgr-prefix" value="${_escHtml(r.prefix)}" maxlength="160" placeholder="e.g. Room Rent :: " /></td>
                <td style="text-align:center"><span class="catmgr-count">${r.count}</span></td>
            </tr>`,
        )
        .join('');
    document.getElementById('catManagerModal').classList.add('active');
}

function closeCategoryManagerModal() {
    document.getElementById('catManagerModal')?.classList.remove('active');
}

async function saveAllManagedCategories() {
    const trs = Array.from(document.querySelectorAll('#catManagerBody tr'));
    const changes = [];

    for (const tr of trs) {
        const oldName = tr.dataset.oldName || '';
        const oldPrefix = tr.dataset.oldPrefix || '';
        const newName = tr.querySelector('.catmgr-name').value.trim();
        const prefix = tr.querySelector('.catmgr-prefix').value;

        if (!newName) {
            showToast('Category name cannot be empty', '#ef4444');
            tr.querySelector('.catmgr-name').focus();
            return;
        }
        if (newName !== oldName || prefix !== oldPrefix) {
            changes.push({ oldName, newName, prefix });
        }
    }

    if (!changes.length) {
        closeCategoryManagerModal();
        return;
    }

    const token = sessionStorage.getItem('expense_token');
    const doneBtn = document.getElementById('catMgrDoneBtn');
    if (doneBtn) {
        doneBtn.disabled = true;
        doneBtn.textContent = 'Saving...';
    }

    let totalRenamed = 0;
    let totalPrefixed = 0;
    let savedCount = 0;

    try {
        for (const ch of changes) {
            const res = await fetch('/expenses/categories/rename-apply', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${token}`,
                },
                body: JSON.stringify(ch),
            });
            const data = await res.json().catch(() => ({}));
            if (res.status === 401) {
                showToast('Session Expired. Please login again.', '#ef4444');
                setTimeout(() => executeLogout(), 1200);
                return;
            }
            if (!res.ok || !data.success) {
                throw new Error(data.message || `Failed to update "${ch.oldName}"`);
            }
            savedCount += 1;
            totalRenamed += data.renamedCount || 0;
            totalPrefixed += data.prefixedCount || 0;
        }
        await Promise.all([loadCategoriesFromServer(), loadDataFromServer()]);
        closeCategoryManagerModal();
        showToast(
            `Saved ${savedCount} categor${savedCount === 1 ? 'y' : 'ies'} (renamed ${totalRenamed}, prefixed ${totalPrefixed} row(s))!`,
            '#10b981',
        );
    } catch (err) {
        showToast(err.message || 'Update failed', '#ef4444');
    } finally {
        if (doneBtn) {
            doneBtn.disabled = false;
            doneBtn.textContent = 'Done';
        }
    }
}

function applyPrefixIfAppropriate(catVal, forceApply = false) {
    const input = document.getElementById('popParticulars');
    if (!input) return;
    const editId = document.getElementById('editId').value;
    if (editId && !forceApply) return;

    const newPrefix = getCategoryPrefix(catVal);
    const current = input.value;
    const allPrefixes = getAllCategories()
        .map((c) => c.prefix)
        .filter(Boolean);
    const isOnlyOldPrefix = !current.trim() || allPrefixes.some((p) => current === p || current.trim() === p.trim());

    if (forceApply || isOnlyOldPrefix) {
        input.value = newPrefix;
        input.focus();
        try {
            input.setSelectionRange(newPrefix.length, newPrefix.length);
        } catch (_) {}
    }
}

async function loadCategoriesFromServer() {
    try {
        const cached = localStorage.getItem(CAT_CACHE_KEY);
        if (cached) {
            const parsed = JSON.parse(cached);
            if (Array.isArray(parsed)) customCategories = parsed;
        }
    } catch (_) {}
    populateCategoryDropdown();

    const token = sessionStorage.getItem('expense_token');
    if (!token) return;
    try {
        const res = await fetch('/expenses/categories', {
            headers: { Authorization: `Bearer ${token}` },
        });
        if (!res.ok) return;
        const data = await res.json();
        if (data.success && Array.isArray(data.categories)) {
            customCategories = data.categories;
            localStorage.setItem(CAT_CACHE_KEY, JSON.stringify(customCategories));
            populateCategoryDropdown(document.getElementById('popCategory')?.value || _lastSelectedCategory);
        }
    } catch (_) {}
}

function openCategoryModal() {
    document.getElementById('newCatName').value = '';
    document.getElementById('newCatPrefix').value = '';
    updateCatPrefixPreview();
    document.getElementById('categoryModal').classList.add('active');
    setTimeout(() => document.getElementById('newCatName').focus(), 60);
}

function closeCategoryModal() {
    document.getElementById('categoryModal').classList.remove('active');
    const sel = document.getElementById('popCategory');
    if (sel && sel.value === '__ADD_NEW__') {
        sel.value = _lastSelectedCategory || 'Expense';
    }
}

function updateCatPrefixPreview() {
    const p = document.getElementById('newCatPrefix')?.value || '';
    const el = document.getElementById('catPrefixPreviewText');
    if (!el) return;
    el.textContent = p ? `${p}<your note>` : 'Note will appear as typed';
}

async function saveNewCategory() {
    const name = document.getElementById('newCatName').value.trim();
    const rawPrefix = document.getElementById('newCatPrefix').value;
    if (!name) {
        showToast('Enter category name', '#ef4444');
        document.getElementById('newCatName').focus();
        return;
    }
    const token = sessionStorage.getItem('expense_token');
    const btn = document.getElementById('saveCatBtn');
    btn.disabled = true;
    btn.textContent = 'Saving...';

    const normalizedPrefix = rawPrefix ? (/\s$/.test(rawPrefix) ? rawPrefix : `${rawPrefix} `) : '';

    try {
        const res = await fetch('/expenses/categories', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({ name, prefix: normalizedPrefix }),
        });
        const data = await res.json().catch(() => ({}));
        if (res.status === 401) {
            showToast('Session Expired. Please login again.', '#ef4444');
            setTimeout(() => executeLogout(), 1200);
            return;
        }
        if (!res.ok || !data.success) {
            throw new Error(data.message || 'Failed to save category');
        }
        const saved = data.category || { name, prefix: normalizedPrefix };
        const existingIdx = customCategories.findIndex(
            (c) => String(c.name || '').toLowerCase() === saved.name.toLowerCase(),
        );
        if (existingIdx >= 0) customCategories[existingIdx] = saved;
        else customCategories.push(saved);
        localStorage.setItem(CAT_CACHE_KEY, JSON.stringify(customCategories));

        populateCategoryDropdown(saved.name);
        document.getElementById('categoryModal').classList.remove('active');
        applyPrefixIfAppropriate(saved.name, true);
        showToast(`Category "${saved.name}" saved!`, '#10b981');
    } catch (err) {
        showToast(err.message || 'Failed to save category', '#ef4444');
    } finally {
        btn.disabled = false;
        btn.textContent = 'Save Category';
    }
}

// 🟢 Particulars Autocomplete Suggestions
function getUniqueParticularsSuggestions(query) {
    const counts = new Map();
    for (let i = 0; i < journalEntries.length; i++) {
        const p = String(journalEntries[i].particulars || '').trim();
        if (!p) continue;
        counts.set(p, (counts.get(p) || 0) + 1);
    }
    const q = String(query || '')
        .trim()
        .toLowerCase();
    return Array.from(counts.entries())
        .filter(([text]) => !q || text.toLowerCase().includes(q))
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .slice(0, 12)
        .map(([text]) => text);
}

function hideParticularsSuggestions() {
    const list = document.getElementById('particularsSuggestList');
    if (list) list.classList.remove('open');
    _suggestActiveIdx = -1;
}

function renderParticularsSuggestions() {
    const input = document.getElementById('popParticulars');
    const list = document.getElementById('particularsSuggestList');
    if (!input || !list) return;

    const val = input.value;
    _currentSuggestions = getUniqueParticularsSuggestions(val).filter(
        (item) => item.toLowerCase() !== val.trim().toLowerCase(),
    );
    _suggestActiveIdx = -1;

    if (!_currentSuggestions.length) {
        hideParticularsSuggestions();
        return;
    }

    list.innerHTML = _currentSuggestions
        .map(
            (text, idx) =>
                `<div class="suggest-item" data-idx="${idx}" title="${_escHtml(text)}">${_escHtml(text)}</div>`,
        )
        .join('');
    list.classList.add('open');

    list.querySelectorAll('.suggest-item').forEach((el) => {
        el.addEventListener('mousedown', (e) => {
            e.preventDefault();
            const i = Number(el.dataset.idx);
            if (_currentSuggestions[i] !== undefined) {
                input.value = _currentSuggestions[i];
                hideParticularsSuggestions();
                input.focus();
            }
        });
    });
}

// 🟢 Login & Event Initialization
document.addEventListener('DOMContentLoaded', () => {
    populateCategoryDropdown('');

    // Ctrl+H / Cmd+H shortcut for Find & Replace
    document.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'h') {
            const appMain = document.getElementById('appMain');
            if (appMain && appMain.style.display !== 'none') {
                e.preventDefault();
                openFindReplaceModal();
            }
        }
    });

    const popCatSearch = document.getElementById('popCategorySearch');
    if (popCatSearch) {
        popCatSearch.addEventListener('focus', () => {
            popCatSearch.value = '';
            renderCategorySuggestions(true);
        });
        popCatSearch.addEventListener('input', () => renderCategorySuggestions(false));
        popCatSearch.addEventListener('blur', () => {
            setTimeout(() => {
                hideCategorySuggestions();
                const hidden = document.getElementById('popCategory');
                const typed = popCatSearch.value.trim();
                if (typed) {
                    const exact = getAllCategories().find(
                        (c) =>
                            c.label.toLowerCase() === typed.toLowerCase() ||
                            c.value.toLowerCase() === typed.toLowerCase(),
                    );
                    if (exact) {
                        selectCategoryOption(exact.value);
                        return;
                    }
                }
                if (hidden && hidden.value) {
                    popCatSearch.value = getCategoryLabel(hidden.value);
                } else {
                    popCatSearch.value = '';
                }
            }, 130);
        });
        popCatSearch.addEventListener('keydown', (e) => {
            const list = document.getElementById('categorySuggestList');
            if (!list || !list.classList.contains('open')) return;
            const items = list.querySelectorAll('.suggest-item');
            if (!items.length) return;
            if (e.key === 'ArrowDown') {
                e.preventDefault();
                _catSuggestActiveIdx = (_catSuggestActiveIdx + 1) % items.length;
                items.forEach((it, idx) => it.classList.toggle('active', idx === _catSuggestActiveIdx));
                items[_catSuggestActiveIdx].scrollIntoView({ block: 'nearest' });
            } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                _catSuggestActiveIdx = (_catSuggestActiveIdx - 1 + items.length) % items.length;
                items.forEach((it, idx) => it.classList.toggle('active', idx === _catSuggestActiveIdx));
                items[_catSuggestActiveIdx].scrollIntoView({ block: 'nearest' });
            } else if (e.key === 'Enter' && _catSuggestActiveIdx >= 0) {
                e.preventDefault();
                selectCategoryOption(_currentCatSuggestions[_catSuggestActiveIdx]);
            } else if (e.key === 'Escape') {
                hideCategorySuggestions();
            }
        });
    }

    const dashTitle = document.getElementById('dashboardTitle');
    if (dashTitle) {
        dashTitle.addEventListener('contextmenu', (e) => {
            e.preventDefault();
            openCategoryManagerModal();
        });
    }

    const newCatPrefix = document.getElementById('newCatPrefix');
    if (newCatPrefix) newCatPrefix.addEventListener('input', updateCatPrefixPreview);

    const newCatName = document.getElementById('newCatName');
    if (newCatName) {
        newCatName.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') document.getElementById('newCatPrefix').focus();
        });
    }
    if (newCatPrefix) {
        newCatPrefix.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') saveNewCategory();
        });
    }

    // Prevent mouse wheel from changing number input value
    const popAmt = document.getElementById('popAmount');
    if (popAmt) {
        popAmt.addEventListener(
            'wheel',
            (e) => {
                if (document.activeElement === popAmt) {
                    e.preventDefault();
                    popAmt.blur();
                }
            },
            { passive: false },
        );
    }

    // Particulars autocomplete bindings
    const popPart = document.getElementById('popParticulars');
    if (popPart) {
        popPart.addEventListener('input', renderParticularsSuggestions);
        popPart.addEventListener('focus', renderParticularsSuggestions);
        popPart.addEventListener('blur', () => setTimeout(hideParticularsSuggestions, 120));
        popPart.addEventListener('keydown', (e) => {
            const list = document.getElementById('particularsSuggestList');
            if (!list || !list.classList.contains('open')) return;
            const items = list.querySelectorAll('.suggest-item');
            if (!items.length) return;
            if (e.key === 'ArrowDown') {
                e.preventDefault();
                _suggestActiveIdx = (_suggestActiveIdx + 1) % items.length;
                items.forEach((it, idx) => it.classList.toggle('active', idx === _suggestActiveIdx));
                items[_suggestActiveIdx].scrollIntoView({ block: 'nearest' });
            } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                _suggestActiveIdx = (_suggestActiveIdx - 1 + items.length) % items.length;
                items.forEach((it, idx) => it.classList.toggle('active', idx === _suggestActiveIdx));
                items[_suggestActiveIdx].scrollIntoView({ block: 'nearest' });
            } else if (e.key === 'Enter' && _suggestActiveIdx >= 0) {
                e.preventDefault();
                popPart.value = _currentSuggestions[_suggestActiveIdx];
                hideParticularsSuggestions();
            } else if (e.key === 'Escape') {
                hideParticularsSuggestions();
            }
        });
    }

    // Virtual scrolling listeners
    const tableWrap = document.getElementById('tableWrap');
    if (tableWrap) {
        tableWrap.addEventListener(
            'scroll',
            () => {
                if (currentRenderedRows.length <= FULL_RENDER_LIMIT) return;
                if (_vsRafId) return;
                _vsRafId = requestAnimationFrame(() => {
                    _vsRafId = null;
                    renderVirtualSlice();
                });
            },
            { passive: true },
        );
    }
    window.addEventListener('resize', () => {
        if (currentRenderedRows.length > FULL_RENDER_LIMIT) renderVirtualSlice();
    });

    // Initialize Excel-style column resizing
    initColumnResizers();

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
    document.getElementById('appMain').style.display = 'flex';
    await Promise.all([loadCategoriesFromServer(), loadDataFromServer()]);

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
    hideParticularsSuggestions();
    if (editData) {
        document.getElementById('modalTitle').innerText = 'Edit Transaction';
        document.getElementById('editId').value = editData.id;
        document.getElementById('popDate').value = editData.date;
        document.getElementById('popAmount').value = editData.amount;
        populateCategoryDropdown(editData.category);
        document.getElementById('popSource').value = editData.source;
        document.getElementById('popParticulars').value = editData.particulars;
    } else {
        const now = new Date();
        const localYmd = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
        document.getElementById('modalTitle').innerText = 'New Transaction';
        document.getElementById('editId').value = '';
        document.getElementById('popDate').value = localYmd;
        document.getElementById('popAmount').value = '';
        populateCategoryDropdown('');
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
    if (id === 'entryModal') hideParticularsSuggestions();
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

    if (!entry.type) {
        document.getElementById('popCategorySearch')?.focus();
        return showToast('Select a Category!', '#ef4444');
    }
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

const _DATE_MONTH_NAMES = [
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

function _parseYmd(ymd) {
    const m = String(ymd || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!m) return null;
    return { year: m[1], month: m[2], day: m[3] };
}

function _formatDateGB(ymd) {
    const p = _parseYmd(ymd);
    if (p) return `${p.day}/${p.month}/${p.year}`;
    const d = new Date(ymd);
    return isNaN(d) ? String(ymd || '') : d.toLocaleDateString('en-GB');
}

// 🟢 Formatter for filtering
function getFormattedValue(entry, col) {
    if (col === 'date') return _formatDateGB(entry.date);
    if (col === 'debit') {
        return !isCreditEntry(entry) ? entry.amount.toLocaleString('en-IN', { minimumFractionDigits: 2 }) : '-';
    }
    if (col === 'credit') {
        return isCreditEntry(entry) ? entry.amount.toLocaleString('en-IN', { minimumFractionDigits: 2 }) : '-';
    }
    return String(entry[col] || '');
}

function buildRowHtml(e) {
    const safeCat = _escHtml(e.category);
    const safeSrc = _escHtml(e.source);
    const safePart = _escHtml(e.particulars);
    const safeId = _escHtml(e.id);
    const isCr = isCreditEntry(e);
    const fmtDate = _escHtml(new Date(e.date).toLocaleDateString('en-GB'));
    const fmtAmt = e.amount.toLocaleString('en-IN', {
        minimumFractionDigits: 2,
    });
    const debitCell = !isCr ? fmtAmt : '-';
    const creditCell = isCr ? fmtAmt : '-';

    return `
        <tr class="data-row">
            <td title="${fmtDate}">${fmtDate}</td>
            <td class="col-particulars" style="font-weight:500;" title="${safePart}">${safePart}</td>
            <td title="${safeCat}">${safeCat}</td>
            <td title="${safeSrc}">${safeSrc}</td>
            <td style="text-align: right; font-weight: 600; color: ${!isCr ? '#dc2626' : '#94a3b8'};" title="${debitCell}">${debitCell}</td>
            <td style="text-align: right; font-weight: 600; color: ${isCr ? '#16a34a' : '#94a3b8'};" title="${creditCell}">${creditCell}</td>
            <td style="text-align: center;" class="action-col no-export">
                <button type="button" class="edit-btn" title="Edit" onclick="openEntryModalById('${safeId}')"><i class="fas fa-pencil-alt"></i></button>
                <button type="button" class="del-btn" title="Delete" onclick="openDeleteConfirm('${safeId}')"><i class="fas fa-trash"></i></button>
            </td>
        </tr>`;
}

// 🟢 Virtual Scrolling Renderer (renders directly for <= FULL_RENDER_LIMIT so wrapped rows scroll smoothly)
function renderVirtualSlice() {
    const tbody = document.getElementById('gridBody');
    const wrap = document.getElementById('tableWrap');
    if (!tbody || !wrap) return;

    const total = currentRenderedRows.length;
    if (total === 0) {
        tbody.innerHTML = `<tr class="empty-row"><td colspan="7">No matching transactions found.</td></tr>`;
        return;
    }

    if (total <= FULL_RENDER_LIMIT) {
        tbody.innerHTML = currentRenderedRows.map(buildRowHtml).join('');
        return;
    }

    const scrollTop = wrap.scrollTop || 0;
    const viewportH = wrap.clientHeight || 500;
    const startIdx = Math.max(0, Math.floor(scrollTop / VIRTUAL_ROW_HEIGHT) - VIRTUAL_OVERSCAN);
    const endIdx = Math.min(total, Math.ceil((scrollTop + viewportH) / VIRTUAL_ROW_HEIGHT) + VIRTUAL_OVERSCAN);

    const topPad = startIdx * VIRTUAL_ROW_HEIGHT;
    const bottomPad = Math.max(0, (total - endIdx) * VIRTUAL_ROW_HEIGHT);

    let html = '';
    if (topPad > 0) {
        html += `<tr class="vs-spacer"><td colspan="7" style="height:${topPad}px;"></td></tr>`;
    }
    for (let i = startIdx; i < endIdx; i++) {
        html += buildRowHtml(currentRenderedRows[i]);
    }
    if (bottomPad > 0) {
        html += `<tr class="vs-spacer"><td colspan="7" style="height:${bottomPad}px;"></td></tr>`;
    }
    tbody.innerHTML = html;
}

function renderAllRowsForCapture() {
    const tbody = document.getElementById('gridBody');
    if (!tbody) return;
    if (!currentRenderedRows.length) {
        tbody.innerHTML = `<tr class="empty-row"><td colspan="7">No matching transactions found.</td></tr>`;
        return;
    }
    tbody.innerHTML = currentRenderedRows.map(buildRowHtml).join('');
}

function sortRows(rows, col, dir) {
    if (!col || !dir) return rows;
    const mult = dir === 'desc' ? -1 : 1;
    return rows.slice().sort((a, b) => {
        if (col === 'date') {
            return String(a.date || '').localeCompare(String(b.date || '')) * mult || (a.id - b.id) * mult;
        }
        if (col === 'debit') {
            const va = !isCreditEntry(a) ? a.amount : -1;
            const vb = !isCreditEntry(b) ? b.amount : -1;
            return (va - vb) * mult;
        }
        if (col === 'credit') {
            const va = isCreditEntry(a) ? a.amount : -1;
            const vb = isCreditEntry(b) ? b.amount : -1;
            return (va - vb) * mult;
        }
        const sa = String(a[col] || '');
        const sb = String(b[col] || '');
        return sa.localeCompare(sb, undefined, { numeric: true, sensitivity: 'base' }) * mult;
    });
}

// 🟢 Unified Filter, Sort & Virtual Render Logic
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

    // 3. Default latest-first, or apply active column sort
    let dataToRender = filtered.slice().reverse();
    if (currentSort.col && currentSort.dir) {
        dataToRender = sortRows(dataToRender, currentSort.col, currentSort.dir);
    }

    currentRenderedRows = dataToRender;
    const pill = document.getElementById('rowCountPill');
    if (pill) pill.textContent = `${dataToRender.length.toLocaleString('en-IN')} rows`;

    const wrap = document.getElementById('tableWrap');
    if (wrap) wrap.scrollTop = 0;
    renderVirtualSlice();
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
        assetTotal = 0,
        otherTotal = 0;

    data.forEach((e) => {
        const amt = Number(e.amount) || 0;
        const cat = String(e.category || '');

        // 1. Calculate Expenses & Asset Breakdown (includes custom categories)
        if (cat === 'Office Rent') rentTotal += amt;
        else if (cat === 'Office Electricity') electTotal += amt;
        else if (cat === 'Expense' || cat === 'Purchase') generalTotal += amt;
        else if (cat === 'Fixed Assets') assetTotal += amt;
        else if (!isCreditEntry(e) && !cat.includes('Settlement')) otherTotal += amt;

        // 2. Logic for Balances and Dues (synced with isCreditEntry for custom categories)
        if (isCreditEntry(e)) {
            officeBal += amt;
            if (e.source === 'Ajils Account') ajilsInvestment += amt;
            if (e.source === 'Office Staff') staffDue += amt;
        } else if (cat.includes('Settlement')) {
            if (e.source === 'Office Account') officeBal -= amt;
            if (e.source === 'Ajils Account') ajilsInvestment += amt;
            if (cat === 'Settlement - Staff') staffDue -= amt;
            if (cat === 'Settlement - Credit') creditDue -= amt;
        } else {
            if (e.source === 'Office Account') officeBal -= amt;
            if (e.source === 'Office Staff') staffDue += amt;
            if (e.source === 'Credit') creditDue += amt;
            if (e.source === 'Ajils Account') ajilsInvestment += amt;
        }
    });

    const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
    officeBal = round2(officeBal);
    staffDue = round2(staffDue);
    creditDue = round2(creditDue);
    ajilsInvestment = round2(ajilsInvestment);
    rentTotal = round2(rentTotal);
    electTotal = round2(electTotal);
    generalTotal = round2(generalTotal);
    assetTotal = round2(assetTotal);
    otherTotal = round2(otherTotal);

    const totalExp = round2(rentTotal + electTotal + generalTotal + assetTotal + otherTotal);
    const fmt2 = (n) => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

    // 🟢 4 Compact Cards
    document.getElementById('reportGrid').innerHTML = `
        <div class="dash-card border-blue">
            <h4>🏢 Office A/c Balance</h4><p>₹ ${fmt2(officeBal)}</p>
        </div>
        <div class="dash-card border-orange">
            <h4>👨‍💼 Staff Due</h4><p>₹ ${fmt2(staffDue)}</p>
        </div>
        <div class="dash-card border-purple">
            <h4>🛒 Credit Purchases</h4><p>₹ ${fmt2(creditDue)}</p>
        </div>
        <div class="dash-card border-green">
            <h4>💼 MD - Ajils K S</h4><p>₹ ${fmt2(ajilsInvestment)}</p>
        </div>`;

    // 🟢 Single Line Total Expense Strip
    document.getElementById('totalStrip').innerHTML = `
        <div class="total-strip">
            <div class="strip-main">
                <i class="fas fa-chart-line"></i> <b>TOTAL EXPENSE:</b> <span>₹ ${fmt2(totalExp)}</span>
            </div>
            <div class="strip-breakdown">
                <span>Office Rent: ₹ ${rentTotal.toLocaleString('en-IN')}</span>
                <span>Office Electricity: ₹ ${electTotal.toLocaleString('en-IN')}</span>
                <span>General Expenses: ₹ ${generalTotal.toLocaleString('en-IN')}</span>
                <span>Fixed Assets: ₹ ${assetTotal.toLocaleString('en-IN')}</span>
                ${otherTotal > 0 ? `<span>Salary / Others: ₹ ${otherTotal.toLocaleString('en-IN')}</span>` : ''}
            </div>
        </div>`;
}

// 🟢 Excel-Style Column Resizing (Smooth Drag, Vertical Guide, Double-Click Auto-Fit & Persistence)
function loadColumnWidths() {
    try {
        const raw = localStorage.getItem(COL_WIDTHS_STORAGE_KEY);
        if (!raw) return { ...DEFAULT_COL_WIDTHS };
        const parsed = JSON.parse(raw);
        const result = { ...DEFAULT_COL_WIDTHS };
        Object.keys(DEFAULT_COL_WIDTHS).forEach((col) => {
            const val = Number(parsed?.[col]);
            if (Number.isFinite(val) && val >= (MIN_COL_WIDTHS[col] || 68)) {
                result[col] = Math.round(val);
            }
        });
        return result;
    } catch (_) {
        return { ...DEFAULT_COL_WIDTHS };
    }
}

function saveColumnWidths() {
    try {
        localStorage.setItem(COL_WIDTHS_STORAGE_KEY, JSON.stringify(_colWidths));
    } catch (_) {}
}

function applyColumnWidths() {
    const table = document.getElementById('ledgerTable');
    if (!table) return;
    let total = 0;
    Object.keys(DEFAULT_COL_WIDTHS).forEach((col) => {
        const w = Math.max(MIN_COL_WIDTHS[col] || 68, Math.round(_colWidths[col] || DEFAULT_COL_WIDTHS[col]));
        _colWidths[col] = w;
        const colEl = table.querySelector(`colgroup col[data-col="${col}"]`);
        if (colEl) colEl.style.width = `${w}px`;
        total += w;
    });
    table.style.width = `${total}px`;
}

function ensureResizeGuide() {
    if (!_resizeGuideEl) {
        _resizeGuideEl = document.createElement('div');
        _resizeGuideEl.className = 'col-resize-guide';
        document.body.appendChild(_resizeGuideEl);
    }
    return _resizeGuideEl;
}

function positionResizeGuide(clientX) {
    const wrap = document.getElementById('tableWrap');
    const guide = ensureResizeGuide();
    if (!wrap) return;
    const rect = wrap.getBoundingClientRect();
    guide.style.top = `${rect.top}px`;
    guide.style.height = `${rect.height}px`;
    guide.style.left = `${clientX}px`;
    guide.style.display = 'block';
}

function hideResizeGuide() {
    if (_resizeGuideEl) _resizeGuideEl.style.display = 'none';
}

function autoFitColumn(col) {
    const table = document.getElementById('ledgerTable');
    if (!table || col === 'actions') return;
    const th = table.querySelector(`thead th[data-col="${col}"]`);
    if (!th) return;

    const measurer = document.createElement('canvas').getContext('2d');
    const computedHeader = window.getComputedStyle(th);
    measurer.font = `${computedHeader.fontWeight} ${computedHeader.fontSize} ${computedHeader.fontFamily}`;
    let maxW = measurer.measureText(th.textContent.replace('▼', '').trim()).width + 44;

    const bodyCell = table.querySelector('tbody tr.data-row td');
    const bodyStyle = bodyCell ? window.getComputedStyle(bodyCell) : null;
    const bodyFont = bodyStyle
        ? `${col === 'particulars' ? '500' : bodyStyle.fontWeight} ${bodyStyle.fontSize} ${bodyStyle.fontFamily}`
        : '500 12.5px Inter, sans-serif';
    measurer.font = bodyFont;

    const sampleLimit = Math.min(currentRenderedRows.length, 300);
    for (let i = 0; i < sampleLimit; i++) {
        const text = getFormattedValue(currentRenderedRows[i], col);
        const w = measurer.measureText(String(text || '')).width + 28;
        if (w > maxW) maxW = w;
    }

    const minW = MIN_COL_WIDTHS[col] || 68;
    _colWidths[col] = Math.round(Math.max(minW, Math.min(MAX_AUTOFIT_WIDTH, maxW)));
    applyColumnWidths();
    saveColumnWidths();
}

function initColumnResizers() {
    const table = document.getElementById('ledgerTable');
    if (!table) return;

    _colWidths = loadColumnWidths();
    applyColumnWidths();

    const headers = table.querySelectorAll('thead th[data-col]');
    headers.forEach((th) => {
        const col = th.dataset.col;
        if (!col || th.querySelector('.col-resizer')) return;

        const handle = document.createElement('span');
        handle.className = 'col-resizer no-export';
        handle.dataset.col = col;
        handle.title = col === 'actions' ? 'Drag to resize column' : 'Drag to resize • Double-click to auto-fit';
        th.appendChild(handle);

        handle.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
        });

        handle.addEventListener('dblclick', (e) => {
            e.preventDefault();
            e.stopPropagation();
            autoFitColumn(col);
        });

        handle.addEventListener('pointerdown', (e) => {
            if (e.button !== 0 && e.pointerType === 'mouse') return;
            e.preventDefault();
            e.stopPropagation();

            const startX = e.clientX;
            const startWidth = th.getBoundingClientRect().width;
            const minW = MIN_COL_WIDTHS[col] || 68;
            let moved = false;

            try {
                handle.setPointerCapture(e.pointerId);
            } catch (_) {}

            document.body.classList.add('is-col-resizing');
            th.classList.add('resizing');
            handle.classList.add('active');
            positionResizeGuide(th.getBoundingClientRect().right);

            const onPointerMove = (moveEvent) => {
                const dx = moveEvent.clientX - startX;
                if (Math.abs(dx) > 1) moved = true;
                const nextWidth = Math.max(minW, Math.round(startWidth + dx));
                _colWidths[col] = nextWidth;
                applyColumnWidths();
                positionResizeGuide(th.getBoundingClientRect().right);
            };

            const onPointerUp = (upEvent) => {
                try {
                    handle.releasePointerCapture(upEvent.pointerId);
                } catch (_) {}
                handle.removeEventListener('pointermove', onPointerMove);
                handle.removeEventListener('pointerup', onPointerUp);
                handle.removeEventListener('pointercancel', onPointerUp);

                document.body.classList.remove('is-col-resizing');
                th.classList.remove('resizing');
                handle.classList.remove('active');
                hideResizeGuide();

                if (moved) {
                    _suppressFilterClick = true;
                    setTimeout(() => {
                        _suppressFilterClick = false;
                    }, 0);
                    saveColumnWidths();
                }
            };

            handle.addEventListener('pointermove', onPointerMove);
            handle.addEventListener('pointerup', onPointerUp);
            handle.addEventListener('pointercancel', onPointerUp);
        });
    });
}

// 🟢 Excel Style Filter Logic (Responsive, Resizable, Sortable & Hierarchical Date Tree)
function updateSortButtonStates(col) {
    const ascBtn = document.getElementById('sortAscBtn');
    const descBtn = document.getElementById('sortDescBtn');
    if (ascBtn) {
        ascBtn.innerHTML =
            col === 'date'
                ? '<i class="fas fa-sort-numeric-down"></i> Oldest'
                : '<i class="fas fa-sort-alpha-down"></i> A–Z';
        ascBtn.classList.toggle('active', currentSort.col === col && currentSort.dir === 'asc');
    }
    if (descBtn) {
        descBtn.innerHTML =
            col === 'date'
                ? '<i class="fas fa-sort-numeric-up"></i> Newest'
                : '<i class="fas fa-sort-alpha-up"></i> Z–A';
        descBtn.classList.toggle('active', currentSort.col === col && currentSort.dir === 'desc');
    }
}

function buildDateTreeHtml(rows, selectedValues) {
    // Group unique valid dates: Year (desc) -> Month (desc) -> Day (asc)
    const tree = new Map();
    const seenDates = new Set();

    rows.forEach((row) => {
        const p = _parseYmd(row.date);
        if (!p) return;
        const gbVal = `${p.day}/${p.month}/${p.year}`;
        if (seenDates.has(gbVal)) return;
        seenDates.add(gbVal);

        if (!tree.has(p.year)) tree.set(p.year, new Map());
        const mMap = tree.get(p.year);
        if (!mMap.has(p.month)) mMap.set(p.month, []);
        mMap.get(p.month).push({ day: p.day, val: gbVal });
    });

    const years = Array.from(tree.keys()).sort((a, b) => Number(b) - Number(a));
    if (!years.length) return '';

    const selectedSet = new Set(selectedValues || []);
    return years
        .map((year) => {
            const mMap = tree.get(year);
            const months = Array.from(mMap.keys()).sort((a, b) => Number(b) - Number(a));
            let yearHasSelected = false;
            let yearTotal = 0;

            const monthsHtml = months
                .map((month) => {
                    const days = mMap.get(month).sort((a, b) => Number(a.day) - Number(b.day));
                    yearTotal += days.length;
                    const monthName = _DATE_MONTH_NAMES[Number(month) - 1] || month;
                    const monthHasSelected = days.some((d) => selectedSet.has(d.val));
                    const monthAllSelected = days.length > 0 && days.every((d) => selectedSet.has(d.val));
                    if (monthHasSelected) yearHasSelected = true;

                    const expandMonth = monthHasSelected && !monthAllSelected;
                    const daysHtml = days
                        .map((d) => {
                            const isChecked = selectedSet.has(d.val);
                            const safeVal = _escHtml(d.val);
                            const searchBlob = _escHtml(
                                `${year} ${monthName} ${monthName.slice(0, 3)} ${month} ${d.day} ${d.val}`.toLowerCase(),
                            );
                            return `
                                <label class="filter-item filter-opt-item dt-day-item" data-search="${searchBlob}">
                                    <input type="checkbox" class="filter-cb" value="${safeVal}" ${isChecked ? 'checked' : ''} onchange="syncDateTreeStates()">
                                    <span title="${safeVal}">${_escHtml(d.day)}</span>
                                </label>`;
                        })
                        .join('');

                    return `
                        <div class="dt-node dt-month-node" data-year="${_escHtml(year)}" data-month="${_escHtml(month)}" data-label="${_escHtml(monthName.toLowerCase())}">
                            <div class="dt-row">
                                <button type="button" class="dt-toggle" onclick="toggleDateTreeNode(this)" aria-label="Toggle ${monthName}">${expandMonth ? '−' : '+'}</button>
                                <label class="dt-label">
                                    <input type="checkbox" class="date-month-cb" onchange="onDateMonthToggle(this)">
                                    <span class="dt-month-text">${_escHtml(monthName)}</span>
                                    <span class="dt-count">(${days.length})</span>
                                </label>
                            </div>
                            <div class="dt-children${expandMonth ? ' open' : ''}">${daysHtml}</div>
                        </div>`;
                })
                .join('');

            const yearAllSelected =
                months.length > 0 && months.every((m) => mMap.get(m).every((d) => selectedSet.has(d.val)));
            const expandYear = yearHasSelected && !yearAllSelected;

            return `
                <div class="dt-node dt-year-node" data-year="${_escHtml(year)}">
                    <div class="dt-row">
                        <button type="button" class="dt-toggle" onclick="toggleDateTreeNode(this)" aria-label="Toggle ${year}">${expandYear ? '−' : '+'}</button>
                        <label class="dt-label">
                            <input type="checkbox" class="date-year-cb" onchange="onDateYearToggle(this)">
                            <span class="dt-year-text">${_escHtml(year)}</span>
                            <span class="dt-count">(${yearTotal})</span>
                        </label>
                    </div>
                    <div class="dt-children${expandYear ? ' open' : ''}">${monthsHtml}</div>
                </div>`;
        })
        .join('');
}

function toggleDateTreeNode(btn) {
    const node = btn.closest('.dt-node');
    const children = node ? node.querySelector(':scope > .dt-children') : null;
    if (!children) return;
    const isOpen = children.classList.toggle('open');
    btn.textContent = isOpen ? '−' : '+';
}

function onDateMonthToggle(cb) {
    const monthNode = cb.closest('.dt-month-node');
    if (!monthNode) return;
    monthNode.querySelectorAll('.filter-opt-item').forEach((item) => {
        if (item.style.display === 'none') return;
        const dayCb = item.querySelector('.filter-cb');
        if (dayCb) dayCb.checked = cb.checked;
    });
    syncDateTreeStates();
}

function onDateYearToggle(cb) {
    const yearNode = cb.closest('.dt-year-node');
    if (!yearNode) return;
    yearNode.querySelectorAll('.filter-opt-item').forEach((item) => {
        if (item.style.display === 'none') return;
        const dayCb = item.querySelector('.filter-cb');
        if (dayCb) dayCb.checked = cb.checked;
    });
    syncDateTreeStates();
}

function syncDateTreeStates() {
    document.querySelectorAll('#filterOptions .dt-month-node').forEach((monthNode) => {
        const monthCb = monthNode.querySelector('.date-month-cb');
        if (!monthCb) return;
        const visibleDays = Array.from(monthNode.querySelectorAll('.filter-opt-item'))
            .filter((item) => item.style.display !== 'none')
            .map((item) => item.querySelector('.filter-cb'))
            .filter(Boolean);
        const checked = visibleDays.filter((c) => c.checked).length;
        monthCb.checked = visibleDays.length > 0 && checked === visibleDays.length;
        monthCb.indeterminate = checked > 0 && checked < visibleDays.length;
    });

    document.querySelectorAll('#filterOptions .dt-year-node').forEach((yearNode) => {
        const yearCb = yearNode.querySelector('.date-year-cb');
        if (!yearCb) return;
        const visibleDays = Array.from(yearNode.querySelectorAll('.filter-opt-item'))
            .filter((item) => item.style.display !== 'none')
            .map((item) => item.querySelector('.filter-cb'))
            .filter(Boolean);
        const checked = visibleDays.filter((c) => c.checked).length;
        yearCb.checked = visibleDays.length > 0 && checked === visibleDays.length;
        yearCb.indeterminate = checked > 0 && checked < visibleDays.length;
    });

    syncFilterSelectAllState();
}

function openFilterMenu(e, col) {
    if (_suppressFilterClick) {
        _suppressFilterClick = false;
        e.stopPropagation();
        return;
    }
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

    const uniqueValues = [...new Set(visibleOptionsData.map((row) => getFormattedValue(row, col)))].sort((a, b) =>
        a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }),
    );

    const selectAllHtml = uniqueValues.length
        ? `<label class="filter-item filter-select-all">
                <input type="checkbox" id="filterSelectAll" onchange="toggleFilterSelectAll(this.checked)">
                <span>(Select All)</span>
           </label>`
        : '';

    if (col === 'date') {
        optionsContainer.innerHTML = selectAllHtml + buildDateTreeHtml(visibleOptionsData, activeTableFilters[col]);
        syncDateTreeStates();
    } else {
        optionsContainer.innerHTML =
            selectAllHtml +
            uniqueValues
                .map((val) => {
                    const isChecked = activeTableFilters[col] && activeTableFilters[col].includes(val);
                    const safeVal = _escHtml(val);
                    return `
                <label class="filter-item filter-opt-item">
                    <input type="checkbox" class="filter-cb" value="${safeVal}" ${isChecked ? 'checked' : ''} onchange="syncFilterSelectAllState()">
                    <span>${safeVal}</span>
                </label>`;
                })
                .join('');
        syncFilterSelectAllState();
    }

    updateSortButtonStates(col);

    menu.classList.add('open');
    const menuW = menu.offsetWidth || 245;
    const menuH = menu.offsetHeight || 330;
    const thRect = e.currentTarget.getBoundingClientRect();

    let leftPos = thRect.left;
    let topPos = thRect.bottom + 4;
    if (leftPos + menuW > window.innerWidth - 10) leftPos = Math.max(8, window.innerWidth - menuW - 10);
    if (topPos + menuH > window.innerHeight - 10) topPos = Math.max(8, window.innerHeight - menuH - 10);

    menu.style.top = topPos + 'px';
    menu.style.left = leftPos + 'px';
}

function applyColumnSort(dir) {
    if (!currentFilterCol) return;
    currentSort = { col: currentFilterCol, dir };
    updateSortButtonStates(currentFilterCol);

    document.querySelectorAll('thead th .filter-icon').forEach((icon) => {
        const thCol = icon.closest('th')?.dataset?.col;
        const hasFilter = activeTableFilters[thCol] && activeTableFilters[thCol].length > 0;
        icon.style.color = hasFilter || thCol === currentFilterCol ? '#38bdf8' : '#94a3b8';
    });

    document.getElementById('filterMenu').classList.remove('open');
    renderTable();
}

function toggleFilterSelectAll(checked) {
    document.querySelectorAll('#filterOptions .filter-opt-item').forEach((item) => {
        if (item.style.display === 'none') return;
        const cb = item.querySelector('.filter-cb');
        if (cb) cb.checked = checked;
    });
    if (currentFilterCol === 'date') {
        syncDateTreeStates();
    } else {
        syncFilterSelectAllState();
    }
}

function syncFilterSelectAllState() {
    const master = document.getElementById('filterSelectAll');
    if (!master) return;
    const visibleCbs = Array.from(document.querySelectorAll('#filterOptions .filter-opt-item'))
        .filter((item) => item.style.display !== 'none')
        .map((item) => item.querySelector('.filter-cb'))
        .filter(Boolean);
    const checkedCount = visibleCbs.filter((cb) => cb.checked).length;
    master.checked = visibleCbs.length > 0 && checkedCount === visibleCbs.length;
    master.indeterminate = checkedCount > 0 && checkedCount < visibleCbs.length;
}

function filterCheckboxes() {
    const search = document.getElementById('filterSearch').value.trim().toLowerCase();
    if (currentFilterCol === 'date') {
        document.querySelectorAll('#filterOptions .filter-opt-item').forEach((item) => {
            const hay = (item.dataset.search || item.innerText).toLowerCase();
            item.style.display = !search || hay.includes(search) ? 'flex' : 'none';
        });
        document.querySelectorAll('#filterOptions .dt-month-node').forEach((mNode) => {
            const hasVisible = Array.from(mNode.querySelectorAll('.filter-opt-item')).some(
                (it) => it.style.display !== 'none',
            );
            mNode.style.display = hasVisible ? 'block' : 'none';
            if (search && hasVisible) {
                const ch = mNode.querySelector(':scope > .dt-children');
                const btn = mNode.querySelector(':scope > .dt-row > .dt-toggle');
                if (ch) ch.classList.add('open');
                if (btn) btn.textContent = '−';
            }
        });
        document.querySelectorAll('#filterOptions .dt-year-node').forEach((yNode) => {
            const hasVisible = Array.from(yNode.querySelectorAll('.dt-month-node')).some(
                (m) => m.style.display !== 'none',
            );
            yNode.style.display = hasVisible ? 'block' : 'none';
            if (search && hasVisible) {
                const ch = yNode.querySelector(':scope > .dt-children');
                const btn = yNode.querySelector(':scope > .dt-row > .dt-toggle');
                if (ch) ch.classList.add('open');
                if (btn) btn.textContent = '−';
            }
        });
        syncDateTreeStates();
        return;
    }
    document.querySelectorAll('#filterOptions .filter-opt-item').forEach((item) => {
        const text = item.innerText.toLowerCase();
        item.style.display = text.includes(search) ? 'flex' : 'none';
    });
    syncFilterSelectAllState();
}

function applyTableFilters() {
    const selected = Array.from(document.querySelectorAll('#filterOptions input.filter-cb:checked')).map(
        (cb) => cb.value,
    );
    activeTableFilters[currentFilterCol] = selected;

    const th = document.querySelector(`th[data-col="${currentFilterCol}"] .filter-icon`);
    if (th) th.style.color = selected.length > 0 || currentSort.col === currentFilterCol ? '#38bdf8' : '#94a3b8';

    document.getElementById('filterMenu').classList.remove('open');
    renderTable();
}

function clearTableFilters() {
    activeTableFilters[currentFilterCol] = [];
    if (currentSort.col === currentFilterCol) currentSort = { col: '', dir: '' };
    const th = document.querySelector(`th[data-col="${currentFilterCol}"] .filter-icon`);
    if (th) th.style.color = '#94a3b8';
    document.getElementById('filterMenu').classList.remove('open');
    renderTable();
}

window.addEventListener('click', () => {
    const fm = document.getElementById('filterMenu');
    if (fm) fm.classList.remove('open');
});
const _fmEl = document.getElementById('filterMenu');
if (_fmEl) _fmEl.addEventListener('click', (e) => e.stopPropagation());

// 🟢 Shared High-Quality Capture Helper (renders all rows temporarily)
async function captureLedgerCanvas(scale = 2) {
    const ledger = document.getElementById('ledgerContent');
    const appMain = document.getElementById('appMain');
    const hiddenEls = Array.from(document.querySelectorAll('.no-export'));
    hiddenEls.forEach((el) => (el.style.display = 'none'));

    appMain.classList.add('capture-mode');
    ledger.classList.add('capture-mode');
    renderAllRowsForCapture();

    // Allow layout to settle before html2canvas captures
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

    try {
        return await html2canvas(ledger, {
            scale,
            useCORS: true,
            backgroundColor: '#ffffff',
            logging: false,
        });
    } finally {
        appMain.classList.remove('capture-mode');
        ledger.classList.remove('capture-mode');
        hiddenEls.forEach((el) => (el.style.display = ''));
        renderVirtualSlice();
    }
}

// 🟢 Download Methods (Image, Copy High-Quality Image, & Excel)
async function downloadImage() {
    try {
        const canvas = await captureLedgerCanvas(2);
        const link = document.createElement('a');
        link.download = 'KLM_Report.png';
        link.href = canvas.toDataURL('image/png', 1.0);
        link.click();
        showToast('Image downloaded!', '#10b981');
    } catch (err) {
        showToast('Image export failed.', '#ef4444');
    }
}

async function copyImageToClipboard() {
    const btn = document.getElementById('copyImgBtn');
    const origHtml = btn ? btn.innerHTML : '';
    if (btn) {
        btn.disabled = true;
        btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i>';
    }
    try {
        if (!navigator.clipboard || typeof window.ClipboardItem === 'undefined') {
            throw new Error('Clipboard image copy requires HTTPS or supported browser.');
        }
        const canvas = await captureLedgerCanvas(3);
        const blob = await new Promise((resolve, reject) => {
            canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Failed to create PNG image'))), 'image/png', 1.0);
        });
        await navigator.clipboard.write([new window.ClipboardItem({ 'image/png': blob })]);
        showToast('High-quality image copied to clipboard!', '#10b981');
    } catch (err) {
        showToast(err.message || 'Clipboard copy failed. Use Image button to download.', '#ef4444');
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = origHtml;
        }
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

// 🟢 Find & Replace Logic (Ctrl+H)
function _frEscapeRegExp(str) {
    return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function openFindReplaceModal() {
    const modal = document.getElementById('findReplaceModal');
    if (!modal) return;
    modal.classList.add('active');
    updateFindReplacePreview();
    setTimeout(() => {
        const findInput = document.getElementById('frFindInput');
        if (findInput) {
            findInput.focus();
            findInput.select();
        }
    }, 60);
}

function closeFindReplaceModal() {
    document.getElementById('findReplaceModal')?.classList.remove('active');
}

function _computeFindReplaceMatches() {
    const field = document.getElementById('frField')?.value || 'particulars';
    const findText = document.getElementById('frFindInput')?.value || '';
    const replaceText = document.getElementById('frReplaceInput')?.value ?? '';
    const matchCase = Boolean(document.getElementById('frMatchCase')?.checked);
    const onlyFiltered = Boolean(document.getElementById('frOnlyFiltered')?.checked);

    if (!findText) return { field, findText, replaceText, matchCase, onlyFiltered, matches: [] };

    const sourceRows = onlyFiltered ? currentRenderedRows : journalEntries;
    const re = matchCase ? null : new RegExp(_frEscapeRegExp(findText), 'gi');
    const maxLen = field === 'particulars' ? 255 : 100;
    const matches = [];

    for (let i = 0; i < sourceRows.length; i++) {
        const row = sourceRows[i];
        const orig = String(row[field] ?? '');
        const hasMatch = matchCase ? orig.includes(findText) : orig.toLowerCase().includes(findText.toLowerCase());
        if (!hasMatch) continue;
        const nextVal = (
            matchCase ? orig.split(findText).join(replaceText) : orig.replace(re, () => replaceText)
        ).trim();
        if (nextVal === orig) continue;
        if (!nextVal || nextVal.length > maxLen) continue;
        matches.push({ id: row.id, before: orig, after: nextVal });
    }
    return { field, findText, replaceText, matchCase, onlyFiltered, matches };
}

function updateFindReplacePreview() {
    const countEl = document.getElementById('frPreviewCount');
    const listEl = document.getElementById('frPreviewList');
    const applyBtn = document.getElementById('frApplyBtn');
    if (!countEl || !listEl || !applyBtn) return;

    const { findText, matches } = _computeFindReplaceMatches();
    if (!findText) {
        countEl.textContent = 'Type text to find matching rows.';
        countEl.classList.remove('has-matches');
        listEl.innerHTML = '';
        applyBtn.textContent = 'Replace All';
        applyBtn.disabled = true;
        return;
    }

    if (matches.length === 0) {
        countEl.textContent = 'No matching rows found.';
        countEl.classList.remove('has-matches');
        listEl.innerHTML = '';
        applyBtn.textContent = 'Replace All';
        applyBtn.disabled = true;
        return;
    }

    const previewRows = matches.slice(0, 8);
    countEl.textContent = `${matches.length} matching row${matches.length === 1 ? '' : 's'} found${matches.length > previewRows.length ? ` (showing first ${previewRows.length})` : ''}`;
    countEl.classList.add('has-matches');
    listEl.innerHTML = previewRows
        .map(
            (m) =>
                `<div class="fr-preview-item"><span class="fr-old">${_escHtml(m.before)}</span><span class="fr-arrow">→</span><span class="fr-new">${_escHtml(m.after)}</span></div>`,
        )
        .join('');
    applyBtn.textContent = `Replace All (${matches.length})`;
    applyBtn.disabled = false;
}

async function executeFindReplace() {
    const { field, findText, replaceText, matchCase, onlyFiltered, matches } = _computeFindReplaceMatches();
    if (!findText || matches.length === 0) return;

    const btn = document.getElementById('frApplyBtn');
    const token = sessionStorage.getItem('expense_token');
    if (btn) {
        btn.disabled = true;
        btn.textContent = 'Replacing...';
    }

    try {
        const payload = {
            field,
            findText,
            replaceText,
            matchCase,
        };
        if (onlyFiltered) {
            payload.ids = matches.map((m) => m.id);
        }

        const res = await fetch('/expenses/find-replace', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify(payload),
        });
        const data = await res.json().catch(() => ({}));
        if (res.status === 401) {
            showToast('Session Expired. Please login again.', '#ef4444');
            setTimeout(() => executeLogout(), 1200);
            return;
        }
        if (!res.ok || !data.success) {
            throw new Error(data.message || 'Find & Replace failed');
        }

        await loadDataFromServer();
        closeFindReplaceModal();
        const extra = data.skippedCount ? ` (${data.skippedCount} skipped)` : '';
        showToast(`Replaced in ${data.updatedCount} row${data.updatedCount === 1 ? '' : 's'}${extra}!`, '#10b981');
    } catch (err) {
        showToast(err.message || 'Find & Replace failed', '#ef4444');
    } finally {
        updateFindReplacePreview();
    }
}
