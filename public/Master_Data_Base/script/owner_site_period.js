const authToken = localStorage.getItem('erpToken');
let authUser = null;
try {
    authUser = JSON.parse(localStorage.getItem('erpUser') || 'null');
} catch {
    authUser = null;
}

if (!authToken || !authUser) {
    window.location.replace('index.html');
}

window.addEventListener('pageshow', (event) => {
    if (event.persisted || !localStorage.getItem('erpToken')) {
        window.location.replace('index.html');
    }
});

let allRecords = [];
let allCompanies = [];
let selectedCompany = '';
let selectedVat = 'YES';
let splitBySections = false;
let isVatSplitView = false;
let searchTerm = '';
const excelColFilters = new Map();
let excelColSort = null;
let activeExcelFilter = null;
let toastTimer = null;

const MONTH_MAP = {
    jan: 0,
    feb: 1,
    mar: 2,
    apr: 3,
    may: 4,
    jun: 5,
    jul: 6,
    aug: 7,
    sep: 8,
    oct: 9,
    nov: 10,
    dec: 11,
};

function parseDateMs(raw) {
    const s = String(raw || '').trim();
    if (!s) return null;

    // DD-MMM-YYYY (e.g., 09-Apr-2025)
    const mmmMatch = s.match(/^(\d{1,2})[-/\s]([A-Za-z]{3})[-/\s](\d{4})$/);
    if (mmmMatch) {
        const day = parseInt(mmmMatch[1], 10);
        const mon = MONTH_MAP[mmmMatch[2].toLowerCase()];
        const yr = parseInt(mmmMatch[3], 10);
        if (mon !== undefined) return new Date(yr, mon, day).getTime();
    }

    // YYYY-MM-DD
    const isoMatch = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
    if (isoMatch) {
        return new Date(parseInt(isoMatch[1], 10), parseInt(isoMatch[2], 10) - 1, parseInt(isoMatch[3], 10)).getTime();
    }

    // DD/MM/YYYY or DD-MM-YYYY
    const dmyMatch = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
    if (dmyMatch) {
        return new Date(parseInt(dmyMatch[3], 10), parseInt(dmyMatch[2], 10) - 1, parseInt(dmyMatch[1], 10)).getTime();
    }

    const parsed = Date.parse(s);
    return Number.isNaN(parsed) ? null : parsed;
}

function splitSiteItemsIntoSections(siteObj) {
    if (!splitBySections || siteObj.items.length <= 1) {
        return [{ ...siteObj, sectionLabel: '' }];
    }

    const dated = [];
    const undated = [];
    siteObj.items.forEach((item) => {
        const startMs = parseDateMs(item.workStart);
        const endMs = item.lastWorking ? parseDateMs(item.lastWorking) : Infinity;
        if (startMs === null) {
            undated.push(item);
        } else {
            dated.push({
                ...item,
                startMs,
                endMs: endMs === null ? Infinity : endMs,
            });
        }
    });

    if (dated.length === 0) {
        return [{ ...siteObj, sectionLabel: '' }];
    }

    dated.sort((a, b) => {
        if (a.startMs !== b.startMs) return a.startMs - b.startMs;
        return a.endMs - b.endMs;
    });

    const sections = [];
    let currentItems = [dated[0]];
    let currentMaxEnd = dated[0].endMs;

    for (let i = 1; i < dated.length; i++) {
        const item = dated[i];
        // If all previous equipment released before this item started, start a new section
        if (currentMaxEnd !== Infinity && item.startMs > currentMaxEnd) {
            sections.push(currentItems);
            currentItems = [item];
            currentMaxEnd = item.endMs;
        } else {
            currentItems.push(item);
            if (item.endMs > currentMaxEnd) {
                currentMaxEnd = item.endMs;
            }
        }
    }
    sections.push(currentItems);

    if (undated.length > 0) {
        sections[sections.length - 1].push(...undated);
    }

    if (sections.length === 1) {
        return [{ ...siteObj, items: sections[0], sectionLabel: '' }];
    }

    return sections.map((secItems, idx) => ({
        site: siteObj.site,
        siteIsBlank: siteObj.siteIsBlank,
        company: siteObj.company || '',
        items: secItems,
        sectionNum: idx + 1,
    }));
}

const FIELD_KEYS = {
    company: ['COMPANY'],
    vat: ['VAT BILL OR NOT', 'VAT BILL STATUS'],
    owner: ['OWNER NAME', 'OWNER'],
    site: ['SITE', 'SITE NAME'],
    plate: ['PLATE NUMBER', 'PLATE NO'],
    workStart: ['WORK START'],
    lastWorking: ['LAST WORKING DAY'],
};

function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function getField(data, aliases) {
    if (!data || typeof data !== 'object') return '';
    for (const alias of aliases) {
        if (data[alias] !== undefined && data[alias] !== null && String(data[alias]).trim() !== '') {
            return String(data[alias]).trim();
        }
    }
    const normalizedAliases = aliases.map((a) => a.replace(/\s+/g, '').toUpperCase());
    for (const key of Object.keys(data)) {
        const normKey = key.replace(/\s+/g, '').toUpperCase();
        if (
            normalizedAliases.includes(normKey) &&
            data[key] !== undefined &&
            data[key] !== null &&
            String(data[key]).trim() !== ''
        ) {
            return String(data[key]).trim();
        }
    }
    return '';
}

function normalizeVatCategory(rawVat) {
    const val = String(rawVat || '')
        .trim()
        .toUpperCase();
    if (!val) return 'BLANK';
    if (val === 'YES') return 'YES';
    if (val === 'NO') return 'NO';
    if (val === 'PARTIAL') return 'PARTIAL';
    return 'BLANK';
}

function showToast(message, isError = false) {
    const toast = document.getElementById('toast');
    if (!toast) return;
    toast.textContent = message;
    toast.className = isError ? 'toast show error' : 'toast show';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
        toast.classList.remove('show');
    }, 3000);
}

function clearSessionAndRedirect() {
    localStorage.removeItem('erpToken');
    localStorage.removeItem('erpUser');
    window.location.replace('index.html');
}

function applySavedTheme() {
    const savedTheme = localStorage.getItem('erpThemeMaster');
    const icon = document.getElementById('themeIcon');
    if (savedTheme === 'dark') {
        document.body.classList.add('dark-mode');
        if (icon) icon.textContent = 'light_mode';
    } else {
        document.body.classList.remove('dark-mode');
        if (icon) icon.textContent = 'dark_mode';
    }
}

function toggleTheme() {
    document.body.classList.toggle('dark-mode');
    const isDark = document.body.classList.contains('dark-mode');
    localStorage.setItem('erpThemeMaster', isDark ? 'dark' : 'light');
    const icon = document.getElementById('themeIcon');
    if (icon) icon.textContent = isDark ? 'light_mode' : 'dark_mode';
}

async function loadSummaryData() {
    const tbody = document.getElementById('periodTableBody');
    tbody.innerHTML = `<tr><td colspan="6" class="empty-state">Loading data...</td></tr>`;

    try {
        const [recordsRes, companiesRes] = await Promise.all([
            fetch('/api/mdb-issues', {
                headers: { Authorization: `Bearer ${authToken}` },
            }),
            fetch('/api/companies-list', {
                headers: { Authorization: `Bearer ${authToken}` },
            }),
        ]);

        if (
            recordsRes.status === 401 ||
            recordsRes.status === 403 ||
            companiesRes.status === 401 ||
            companiesRes.status === 403
        ) {
            clearSessionAndRedirect();
            return;
        }

        const recordsJson = await recordsRes.json();
        const companiesJson = companiesRes.ok ? await companiesRes.json() : { success: false };

        if (!recordsRes.ok || !recordsJson.success) {
            throw new Error(recordsJson.message || 'Failed to load Master Database records.');
        }

        allRecords = (recordsJson.records || []).map((rec) => {
            const data = rec.record_data || {};
            const company = getField(data, FIELD_KEYS.company);
            const vatRaw = getField(data, FIELD_KEYS.vat);
            const owner = getField(data, FIELD_KEYS.owner);
            const site = getField(data, FIELD_KEYS.site) || String(rec.site || '').trim();
            const plate = getField(data, FIELD_KEYS.plate) || String(rec.plate_number || '').trim();
            const workStart = getField(data, FIELD_KEYS.workStart);
            const lastWorking = getField(data, FIELD_KEYS.lastWorking);

            return {
                id: rec.id,
                sn: rec.sn,
                company,
                companyKey: company.toUpperCase(),
                vatCategory: normalizeVatCategory(vatRaw),
                owner,
                site,
                plate,
                workStart,
                lastWorking,
            };
        });

        const apiCompanies =
            companiesRes.ok && companiesJson.success && Array.isArray(companiesJson.companies)
                ? companiesJson.companies
                : [];
        const recordCompanies = allRecords.map((r) => r.company).filter((c) => c !== '');

        const seen = new Map();
        [...apiCompanies, ...recordCompanies].forEach((c) => {
            const trimmed = String(c || '').trim();
            if (!trimmed) return;
            const key = trimmed.toUpperCase();
            if (!seen.has(key)) seen.set(key, trimmed);
        });

        allCompanies = Array.from(seen.values());
        if (!selectedCompany) {
            selectedCompany = '__MASTER__';
        }

        renderCompanyButtons();
        renderTable();
    } catch (err) {
        tbody.innerHTML = `<tr><td colspan="6" class="empty-state">${escapeHtml(
            err.message || 'Unable to load data.',
        )}</td></tr>`;
        showToast(err.message || 'Error loading data', true);
    }
}

function renderCompanyButtons() {
    const bar = document.getElementById('companyBottomBar');
    if (!bar) return;

    const masterBtnHtml = `<button type="button" class="company-btn ${
        selectedCompany === '__MASTER__' ? 'active' : ''
    }" data-company="__MASTER__">Master</button>`;

    const companyBtnsHtml = allCompanies
        .map((company) => {
            const isActive = company.toUpperCase() === selectedCompany.toUpperCase();
            return `<button type="button" class="company-btn ${
                isActive ? 'active' : ''
            }" data-company="${escapeHtml(company)}">${escapeHtml(company)}</button>`;
        })
        .join('');

    bar.innerHTML = masterBtnHtml + companyBtnsHtml;

    bar.querySelectorAll('.company-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
            isVatSplitView = false;
            const btnVatSplitView = document.getElementById('btnVatSplitView');
            if (btnVatSplitView) btnVatSplitView.classList.remove('active');
            selectedCompany = btn.getAttribute('data-company') || '';
            renderCompanyButtons();
            renderTable();
        });
    });
}

function updateVatCounts(companyRecords) {
    const ownerSets = {
        YES: new Set(),
        NO: new Set(),
        PARTIAL: new Set(),
        BLANK: new Set(),
    };
    companyRecords.forEach((r) => {
        const ownerKey = (r.owner || '(No Owner)').trim().replace(/\s+/g, ' ').toUpperCase();
        if (ownerSets[r.vatCategory]) {
            ownerSets[r.vatCategory].add(ownerKey);
        }
    });

    document.getElementById('vatYesCount').textContent = ownerSets.YES.size;
    document.getElementById('vatNoCount').textContent = ownerSets.NO.size;
    document.getElementById('vatPartialCount').textContent = ownerSets.PARTIAL.size;
    document.getElementById('vatBlankCount').textContent = ownerSets.BLANK.size;
}

function computeVatNonVatData(records, applySearch = true) {
    const ownersWithVat = new Set();
    records.forEach((rec) => {
        if (rec.vatCategory === 'YES' || rec.vatCategory === 'PARTIAL') {
            const ownerKey = (rec.owner || '(No Owner)').replace(/\s+/g, ' ').trim().toUpperCase();
            ownersWithVat.add(ownerKey);
        }
    });

    const vatOwnersMap = new Map();
    const nonVatOwnersMap = new Map();

    records.forEach((rec) => {
        const ownerDisplay = (rec.owner || '(No Owner)').replace(/\s+/g, ' ').trim();
        const ownerKey = ownerDisplay.toUpperCase();
        const plateDisplay = (rec.plate || '(No Plate)').replace(/\s+/g, ' ').trim();
        const plateKey = plateDisplay.toUpperCase();

        let targetMap;
        if (rec.vatCategory === 'YES' || rec.vatCategory === 'PARTIAL') {
            targetMap = vatOwnersMap;
        } else if (rec.vatCategory === 'BLANK' && ownersWithVat.has(ownerKey)) {
            targetMap = vatOwnersMap;
        } else {
            targetMap = nonVatOwnersMap;
        }

        if (!targetMap.has(ownerKey)) {
            targetMap.set(ownerKey, {
                owner: ownerDisplay,
                ownerIsBlank: !rec.owner,
                platesMap: new Map(),
            });
        }

        const ownerEntry = targetMap.get(ownerKey);
        if (!ownerEntry.platesMap.has(plateKey)) {
            ownerEntry.platesMap.set(plateKey, plateDisplay);
        }
    });

    const q = applySearch ? searchTerm.trim().toLowerCase() : '';
    const buildDivisionRows = (map) => {
        let rows = Array.from(map.values())
            .map((entry) => ({
                owner: entry.owner,
                ownerIsBlank: entry.ownerIsBlank,
                plates: Array.from(entry.platesMap.values()).sort((a, b) => a.localeCompare(b)),
            }))
            .sort((a, b) => a.owner.localeCompare(b.owner));

        if (q) {
            rows = rows.filter(
                (r) => r.owner.toLowerCase().includes(q) || r.plates.some((p) => p.toLowerCase().includes(q)),
            );
        }
        return rows;
    };

    return {
        vatRows: buildDivisionRows(vatOwnersMap),
        nonVatRows: buildDivisionRows(nonVatOwnersMap),
    };
}

function sanitizeExcelCell(value) {
    if (value === null || value === undefined) return '';
    if (typeof value === 'number' || typeof value === 'boolean') return value;
    const str = String(value);
    if (/^[=+@\t\r]/.test(str) || /^-[A-Za-z0-9(=]/.test(str)) {
        return `'${str}`;
    }
    return str;
}

function closeExportMenu() {
    const menu = document.getElementById('exportMenu');
    const btn = document.getElementById('btnExportExcel');
    if (menu) menu.classList.remove('open');
    if (btn) btn.setAttribute('aria-expanded', 'false');
}

function setExportingState(isExporting) {
    const btn = document.getElementById('btnExportExcel');
    const label = document.getElementById('exportBtnLabel');
    if (btn) btn.disabled = isExporting;
    if (label) label.textContent = isExporting ? 'Exporting...' : 'Export Excel';
}

function getSafeFilePart(text) {
    return (
        String(text || 'All')
            .trim()
            .replace(/[^A-Za-z0-9_-]+/g, '_')
            .replace(/^_+|_+$/g, '') || 'All'
    );
}

function buildOwnerSiteRows(companyRecords, isMasterView, vatCategory, applySearch = true) {
    const vatRecords = companyRecords.filter((r) => r.vatCategory === vatCategory);

    const ownerMap = new Map();
    vatRecords.forEach((rec) => {
        const ownerDisplay = (rec.owner || '(No Owner)').replace(/\s+/g, ' ').trim();
        const ownerKey = ownerDisplay.toUpperCase();
        const siteDisplay = (rec.site || '(No Site)').replace(/\s+/g, ' ').trim();
        const siteKey = isMasterView ? `${siteDisplay.toUpperCase()}__${rec.companyKey}` : siteDisplay.toUpperCase();

        if (!ownerMap.has(ownerKey)) {
            ownerMap.set(ownerKey, {
                owner: ownerDisplay,
                ownerIsBlank: !rec.owner,
                sitesMap: new Map(),
            });
        }

        const ownerEntry = ownerMap.get(ownerKey);
        if (!ownerEntry.sitesMap.has(siteKey)) {
            ownerEntry.sitesMap.set(siteKey, {
                site: siteDisplay,
                siteIsBlank: !rec.site,
                company: rec.company || '',
                items: [],
            });
        }

        const plateDisplay = rec.plate || '(No Plate)';
        const startDisplay = rec.workStart || '-';
        const endDisplay = rec.lastWorking || 'Running';

        ownerEntry.sitesMap.get(siteKey).items.push({
            plate: plateDisplay,
            period: `${startDisplay} - ${endDisplay}`,
            workStart: rec.workStart,
            lastWorking: rec.lastWorking,
        });
    });

    let ownerRows = Array.from(ownerMap.values())
        .map((entry) => {
            const sortedSites = Array.from(entry.sitesMap.values()).sort(
                (a, b) => a.site.localeCompare(b.site) || (a.company || '').localeCompare(b.company || ''),
            );
            const displayBlocks = sortedSites.flatMap((s) => splitSiteItemsIntoSections(s));
            return {
                owner: entry.owner,
                ownerIsBlank: entry.ownerIsBlank,
                sites: displayBlocks,
            };
        })
        .sort((a, b) => a.owner.localeCompare(b.owner));

    const q = applySearch ? searchTerm.trim().toLowerCase() : '';
    const ownerSet = applySearch ? excelColFilters.get('owner') : null;
    const siteSet = applySearch ? excelColFilters.get('site') : null;
    const companySet = applySearch ? excelColFilters.get('company') : null;
    const plateSet = applySearch ? excelColFilters.get('plate') : null;
    const periodSet = applySearch ? excelColFilters.get('period') : null;

    if (q || ownerSet || siteSet || companySet || plateSet || periodSet) {
        ownerRows = ownerRows
            .filter((row) => !ownerSet || ownerSet.has(row.owner))
            .map((row) => {
                const filteredSites = row.sites
                    .filter(
                        (s) => (!siteSet || siteSet.has(s.site)) && (!companySet || companySet.has(s.company || '-')),
                    )
                    .map((s) => {
                        const filteredItems = s.items.filter((i) => {
                            const matchPlate = !plateSet || plateSet.has(i.plate);
                            const matchPeriod = !periodSet || periodSet.has(i.period);
                            const matchGlobal =
                                !q ||
                                row.owner.toLowerCase().includes(q) ||
                                s.site.toLowerCase().includes(q) ||
                                (s.company || '').toLowerCase().includes(q) ||
                                i.plate.toLowerCase().includes(q) ||
                                i.period.toLowerCase().includes(q);
                            return matchPlate && matchPeriod && matchGlobal;
                        });
                        return { ...s, items: filteredItems };
                    })
                    .filter((s) => s.items.length > 0);

                return { ...row, sites: filteredSites };
            })
            .filter((row) => row.sites.length > 0);
    }

    if (applySearch && excelColSort) {
        const dir = excelColSort.dir === 'desc' ? -1 : 1;
        const cmp = (a, b) =>
            String(a || '').localeCompare(String(b || ''), undefined, {
                numeric: true,
                sensitivity: 'base',
            }) * dir;

        if (excelColSort.col === 'owner') {
            ownerRows.sort((a, b) => cmp(a.owner, b.owner));
        } else if (excelColSort.col === 'site') {
            ownerRows.forEach((r) => r.sites.sort((a, b) => cmp(a.site, b.site)));
            ownerRows.sort((a, b) => cmp(a.sites[0]?.site, b.sites[0]?.site));
        } else if (excelColSort.col === 'company') {
            ownerRows.forEach((r) => r.sites.sort((a, b) => cmp(a.company || '-', b.company || '-')));
            ownerRows.sort((a, b) => cmp(a.sites[0]?.company || '-', b.sites[0]?.company || '-'));
        } else if (excelColSort.col === 'plate') {
            ownerRows.forEach((r) => r.sites.forEach((s) => s.items.sort((a, b) => cmp(a.plate, b.plate))));
            ownerRows.sort((a, b) => cmp(a.sites[0]?.items[0]?.plate, b.sites[0]?.items[0]?.plate));
        } else if (excelColSort.col === 'period') {
            ownerRows.forEach((r) => r.sites.forEach((s) => s.items.sort((a, b) => cmp(a.period, b.period))));
            ownerRows.sort((a, b) => cmp(a.sites[0]?.items[0]?.period, b.sites[0]?.items[0]?.period));
        }
    }

    return ownerRows;
}

function getColumnValuesForFilter(targetCol) {
    const isMasterView = selectedCompany === '__MASTER__';
    const selectedCompanyKey = selectedCompany.toUpperCase();
    const companyRecords = isMasterView ? allRecords : allRecords.filter((r) => r.companyKey === selectedCompanyKey);

    const savedFilter = excelColFilters.get(targetCol);
    if (savedFilter) excelColFilters.delete(targetCol);

    const eligibleRows = buildOwnerSiteRows(companyRecords, isMasterView, selectedVat, true);

    if (savedFilter) excelColFilters.set(targetCol, savedFilter);

    const valueSet = new Set();
    eligibleRows.forEach((row) => {
        if (targetCol === 'owner') {
            valueSet.add(row.owner);
        } else {
            row.sites.forEach((s) => {
                if (targetCol === 'site') {
                    valueSet.add(s.site);
                } else if (targetCol === 'company') {
                    valueSet.add(s.company || '-');
                } else {
                    s.items.forEach((i) => {
                        if (targetCol === 'plate') valueSet.add(i.plate);
                        if (targetCol === 'period') valueSet.add(i.period);
                    });
                }
            });
        }
    });

    return Array.from(valueSet).sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
}

function renderExcelFilterOptions(values, selectedSet, query = '') {
    const container = document.getElementById('excelFilterOptions');
    const selectAll = document.getElementById('excelFilterSelectAll');
    if (!container) return;

    const q = query.trim().toLowerCase();
    const visibleValues = q ? values.filter((v) => v.toLowerCase().includes(q)) : values;

    container.innerHTML = visibleValues
        .map((val) => {
            const checked = selectedSet.has(val) ? 'checked' : '';
            return `
        <label class="excel-option" title="${escapeHtml(val)}">
          <input type="checkbox" value="${escapeHtml(val)}" ${checked} />
          <span>${escapeHtml(val)}</span>
        </label>
      `;
        })
        .join('');

    container.querySelectorAll('input[type="checkbox"]').forEach((cb) => {
        cb.addEventListener('change', () => {
            if (cb.checked) {
                activeExcelFilter.pendingSelected.add(cb.value);
            } else {
                activeExcelFilter.pendingSelected.delete(cb.value);
            }
            if (selectAll) {
                selectAll.checked =
                    visibleValues.length > 0 && visibleValues.every((v) => activeExcelFilter.pendingSelected.has(v));
            }
        });
    });

    if (selectAll) {
        selectAll.checked = visibleValues.length > 0 && visibleValues.every((v) => selectedSet.has(v));
    }
}

function openExcelFilter(event, col, label) {
    event.stopPropagation();
    const popup = document.getElementById('excelFilterPopup');
    if (!popup) return;

    const values = getColumnValuesForFilter(col);
    const existing = excelColFilters.get(col);
    const pendingSelected = existing ? new Set(values.filter((v) => existing.has(v))) : new Set(values);

    activeExcelFilter = { col, values, pendingSelected };

    document.getElementById('excelFilterTitle').textContent = `Filter: ${label}`;
    const searchEl = document.getElementById('excelFilterSearch');
    if (searchEl) searchEl.value = '';

    const sortAscBtn = document.getElementById('excelSortAsc');
    const sortDescBtn = document.getElementById('excelSortDesc');
    if (sortAscBtn) {
        sortAscBtn.classList.toggle('active', excelColSort?.col === col && excelColSort?.dir === 'asc');
    }
    if (sortDescBtn) {
        sortDescBtn.classList.toggle('active', excelColSort?.col === col && excelColSort?.dir === 'desc');
    }

    renderExcelFilterOptions(values, pendingSelected, '');

    const rect = event.currentTarget.getBoundingClientRect();
    popup.classList.add('show');
    const popupWidth = popup.offsetWidth || 260;
    const left = Math.min(Math.max(8, rect.left - popupWidth + rect.width), window.innerWidth - popupWidth - 8);
    const top = Math.min(rect.bottom + 6, window.innerHeight - 360);
    popup.style.left = `${left}px`;
    popup.style.top = `${Math.max(8, top)}px`;

    if (searchEl) searchEl.focus();
}

function searchExcelFilterOptions(query) {
    if (!activeExcelFilter) return;
    renderExcelFilterOptions(activeExcelFilter.values, activeExcelFilter.pendingSelected, query);
}

function toggleExcelFilterOptions(checked) {
    if (!activeExcelFilter) return;
    const searchEl = document.getElementById('excelFilterSearch');
    const q = (searchEl?.value || '').trim().toLowerCase();
    const visibleValues = q
        ? activeExcelFilter.values.filter((v) => v.toLowerCase().includes(q))
        : activeExcelFilter.values;

    visibleValues.forEach((v) => {
        if (checked) {
            activeExcelFilter.pendingSelected.add(v);
        } else {
            activeExcelFilter.pendingSelected.delete(v);
        }
    });

    renderExcelFilterOptions(activeExcelFilter.values, activeExcelFilter.pendingSelected, q);
}

function sortActiveExcelColumn(dir) {
    if (!activeExcelFilter) return;
    excelColSort = { col: activeExcelFilter.col, dir };
    closeExcelFilterPopup();
    updateExcelFilterButtons();
    renderTable();
}

function clearActiveExcelFilter() {
    if (!activeExcelFilter) return;
    excelColFilters.delete(activeExcelFilter.col);
    if (excelColSort?.col === activeExcelFilter.col) {
        excelColSort = null;
    }
    closeExcelFilterPopup();
    updateExcelFilterButtons();
    renderTable();
}

function applyActiveExcelFilter() {
    if (!activeExcelFilter) return;
    const { col, values, pendingSelected } = activeExcelFilter;
    if (pendingSelected.size === values.length) {
        excelColFilters.delete(col);
    } else {
        excelColFilters.set(col, new Set(pendingSelected));
    }
    closeExcelFilterPopup();
    updateExcelFilterButtons();
    renderTable();
}

function closeExcelFilterPopup() {
    const popup = document.getElementById('excelFilterPopup');
    if (popup) popup.classList.remove('show');
    activeExcelFilter = null;
}

function updateExcelFilterButtons() {
    document.querySelectorAll('.excel-filter-button[data-filter-col]').forEach((btn) => {
        const col = btn.getAttribute('data-filter-col');
        const isActive = excelColFilters.has(col) || (excelColSort && excelColSort.col === col);
        btn.classList.toggle('active', Boolean(isActive));
    });
}

function addPeriodSheet(workbook, sheetName, titleText, ownerRows, isMasterView, headerColor) {
    const ws = workbook.addWorksheet(sheetName, {
        views: [{ state: 'frozen', ySplit: 2 }],
    });

    const totalItems = ownerRows.reduce((sum, r) => sum + r.sites.reduce((sSum, s) => sSum + s.items.length, 0), 0);

    ws.mergeCells('A1:F1');
    const titleCell = ws.getCell('A1');
    titleCell.value = sanitizeExcelCell(`${titleText} (${ownerRows.length} Owners, ${totalItems} Entries)`);
    titleCell.font = { name: 'Inter', size: 12, bold: true, color: { argb: 'FFFFFFFF' } };
    titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: headerColor } };
    titleCell.alignment = { horizontal: 'left', vertical: 'middle', indent: 1 };
    ws.getRow(1).height = 26;

    const headerRow = ws.addRow([
        'SN',
        'Owner Name',
        'Site Name',
        'Company',
        'Plate No',
        'Period (Work Start - Last Working Day)',
    ]);
    headerRow.height = 22;
    headerRow.eachCell((cell) => {
        cell.font = { name: 'Inter', size: 10.5, bold: true, color: { argb: 'FFFFFFFF' } };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F172A' } };
        cell.alignment = { horizontal: 'center', vertical: 'middle' };
        cell.border = {
            top: { style: 'thin', color: { argb: 'FF000000' } },
            left: { style: 'thin', color: { argb: 'FF000000' } },
            bottom: { style: 'thin', color: { argb: 'FF000000' } },
            right: { style: 'thin', color: { argb: 'FF000000' } },
        };
    });

    let maxOwnerLen = 20;
    let maxSiteLen = 22;
    let maxCompanyLen = 16;
    let maxPlateLen = 16;
    let maxPeriodLen = 30;

    if (ownerRows.length === 0) {
        const emptyRow = ws.addRow(['', 'No matching records found.', '', '', '', '']);
        ws.mergeCells(`B${emptyRow.number}:F${emptyRow.number}`);
    } else {
        ownerRows.forEach((row, idx) => {
            maxOwnerLen = Math.max(maxOwnerLen, row.owner.length + 4);
            const ownerStartRow = ws.lastRow.number + 1;
            let isFirstOwnerRow = true;

            row.sites.forEach((siteBlock) => {
                const siteLabel = `${siteBlock.sectionNum ? `${siteBlock.sectionNum}. ` : ''}${siteBlock.site}`;
                const companyLabel = siteBlock.company || '-';
                maxSiteLen = Math.max(maxSiteLen, siteLabel.length + 4);
                maxCompanyLen = Math.max(maxCompanyLen, companyLabel.length + 4);
                const siteStartRow = ws.lastRow.number + 1;
                let isFirstSiteRow = true;

                siteBlock.items.forEach((item) => {
                    maxPlateLen = Math.max(maxPlateLen, item.plate.length + 4);
                    maxPeriodLen = Math.max(maxPeriodLen, item.period.length + 4);

                    const r = ws.addRow([
                        isFirstOwnerRow ? idx + 1 : '',
                        isFirstOwnerRow ? sanitizeExcelCell(row.owner) : '',
                        isFirstSiteRow ? sanitizeExcelCell(siteLabel) : '',
                        isFirstSiteRow ? sanitizeExcelCell(companyLabel) : '',
                        sanitizeExcelCell(item.plate),
                        sanitizeExcelCell(item.period),
                    ]);
                    r.height = 20;
                    r.eachCell((cell, colNum) => {
                        cell.font = { name: 'Inter', size: 10, bold: colNum === 2 };
                        cell.alignment = {
                            horizontal: colNum === 1 ? 'center' : 'left',
                            vertical: 'middle',
                        };
                        cell.border = {
                            top: { style: 'thin', color: { argb: 'FF000000' } },
                            left: { style: 'thin', color: { argb: 'FF000000' } },
                            bottom: { style: 'thin', color: { argb: 'FF000000' } },
                            right: { style: 'thin', color: { argb: 'FF000000' } },
                        };
                    });

                    isFirstOwnerRow = false;
                    isFirstSiteRow = false;
                });

                const siteEndRow = ws.lastRow.number;
                if (siteEndRow > siteStartRow) {
                    ws.mergeCells(`C${siteStartRow}:C${siteEndRow}`);
                    ws.mergeCells(`D${siteStartRow}:D${siteEndRow}`);
                }
            });

            const ownerEndRow = ws.lastRow.number;
            if (ownerEndRow > ownerStartRow) {
                ws.mergeCells(`A${ownerStartRow}:A${ownerEndRow}`);
                ws.mergeCells(`B${ownerStartRow}:B${ownerEndRow}`);
            }
        });
    }

    ws.autoFilter = 'A2:F2';
    ws.columns = [
        { width: 8 },
        { width: Math.min(maxOwnerLen, 45) },
        { width: Math.min(maxSiteLen, 40) },
        { width: Math.min(maxCompanyLen, 26) },
        { width: Math.min(maxPlateLen, 26) },
        { width: Math.min(maxPeriodLen, 38) },
    ];
}

function addVatSplitSheet(workbook, sheetName, rows, headerColor) {
    const ws = workbook.addWorksheet(sheetName, {
        views: [{ state: 'frozen', ySplit: 2 }],
    });

    const totalVehicles = rows.reduce((sum, r) => sum + r.plates.length, 0);
    ws.mergeCells('A1:D1');
    const titleCell = ws.getCell('A1');
    titleCell.value = sanitizeExcelCell(
        `${sheetName} — Unique Owners & Vehicles (${rows.length} Owners, ${totalVehicles} Vehicles)`,
    );
    titleCell.font = { name: 'Inter', size: 12, bold: true, color: { argb: 'FFFFFFFF' } };
    titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: headerColor } };
    titleCell.alignment = { horizontal: 'left', vertical: 'middle', indent: 1 };
    ws.getRow(1).height = 26;

    const headerRow = ws.addRow(['SN', 'Owner Name', 'Plate No', 'Vehicle Count']);
    headerRow.height = 22;
    headerRow.eachCell((cell) => {
        cell.font = { name: 'Inter', size: 10.5, bold: true, color: { argb: 'FFFFFFFF' } };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F172A' } };
        cell.alignment = { horizontal: 'center', vertical: 'middle' };
        cell.border = {
            top: { style: 'thin', color: { argb: 'FF000000' } },
            left: { style: 'thin', color: { argb: 'FF000000' } },
            bottom: { style: 'thin', color: { argb: 'FF000000' } },
            right: { style: 'thin', color: { argb: 'FF000000' } },
        };
    });

    let maxOwnerLen = 18;
    let maxPlateLen = 14;

    rows.forEach((row, idx) => {
        const plates = row.plates.length > 0 ? row.plates : ['(No Plate)'];
        maxOwnerLen = Math.max(maxOwnerLen, row.owner.length + 4);
        const startRow = ws.lastRow.number + 1;

        plates.forEach((plate, pIdx) => {
            maxPlateLen = Math.max(maxPlateLen, plate.length + 4);
            const r = ws.addRow([
                pIdx === 0 ? idx + 1 : '',
                pIdx === 0 ? sanitizeExcelCell(row.owner) : '',
                sanitizeExcelCell(plate),
                pIdx === 0 ? plates.length : '',
            ]);
            r.height = 20;
            r.eachCell((cell, colNum) => {
                cell.font = { name: 'Inter', size: 10, bold: colNum === 2 };
                cell.alignment = {
                    horizontal: colNum === 2 || colNum === 3 ? 'left' : 'center',
                    vertical: 'middle',
                };
                cell.border = {
                    top: { style: 'thin', color: { argb: 'FF000000' } },
                    left: { style: 'thin', color: { argb: 'FF000000' } },
                    bottom: { style: 'thin', color: { argb: 'FF000000' } },
                    right: { style: 'thin', color: { argb: 'FF000000' } },
                };
            });
        });

        const endRow = ws.lastRow.number;
        if (endRow > startRow) {
            ws.mergeCells(`A${startRow}:A${endRow}`);
            ws.mergeCells(`B${startRow}:B${endRow}`);
            ws.mergeCells(`D${startRow}:D${endRow}`);
        }
    });

    ws.autoFilter = 'A2:D2';
    ws.columns = [
        { width: 8 },
        { width: Math.min(maxOwnerLen, 45) },
        { width: Math.min(maxPlateLen, 26) },
        { width: 15 },
    ];
}

async function exportCurrentViewExcel() {
    closeExportMenu();
    if (typeof ExcelJS === 'undefined' || typeof saveAs === 'undefined') {
        showToast('Excel library not loaded.', true);
        return;
    }
    if (!allRecords || allRecords.length === 0) {
        showToast('No records available to export.', true);
        return;
    }

    setExportingState(true);
    try {
        const workbook = new ExcelJS.Workbook();
        const dateStr = new Date().toLocaleDateString('en-CA');
        let filename = `Owner_Site_Period_${dateStr}.xlsx`;

        if (isVatSplitView) {
            const { vatRows, nonVatRows } = computeVatNonVatData(allRecords, true);
            addVatSplitSheet(workbook, 'VAT', vatRows, 'FF0F766E');
            addVatSplitSheet(workbook, 'Non-VAT', nonVatRows, 'FF334155');
            filename = `VAT_NonVAT_Owners_Plates_${dateStr}.xlsx`;
        } else {
            const isMasterView = selectedCompany === '__MASTER__';
            const selectedCompanyKey = selectedCompany.toUpperCase();
            const companyRecords = isMasterView
                ? allRecords
                : allRecords.filter((r) => r.companyKey === selectedCompanyKey);
            const companyLabel = isMasterView ? 'Master' : selectedCompany;
            const vatLabels = {
                YES: 'VAT = Yes',
                NO: 'VAT = No',
                PARTIAL: 'VAT = Partial',
                BLANK: 'VAT = Blank',
            };
            const ownerRows = buildOwnerSiteRows(companyRecords, isMasterView, selectedVat, true);
            const splitLabel = splitBySections ? ' | Split Sections ON' : '';
            addPeriodSheet(
                workbook,
                `VAT_${selectedVat}`,
                `${companyLabel} — ${vatLabels[selectedVat] || selectedVat}${splitLabel}`,
                ownerRows,
                isMasterView,
                'FF0F766E',
            );
            filename = `Owner_Site_Period_${getSafeFilePart(companyLabel)}_VAT_${selectedVat}_${dateStr}.xlsx`;
        }

        const buffer = await workbook.xlsx.writeBuffer();
        saveAs(
            new Blob([buffer], {
                type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            }),
            filename,
        );
        showToast('Excel exported successfully.');
    } catch (err) {
        showToast(err.message || 'Failed to export Excel.', true);
    } finally {
        setExportingState(false);
    }
}

function getSafeSheetName(rawName, usedNames) {
    let base = String(rawName || 'Sheet')
        .replace(/[\\/?*\[\]:]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    if (!base) base = 'Sheet';
    let candidate = base.slice(0, 31);
    let counter = 2;
    while (usedNames.has(candidate.toLowerCase())) {
        const suffix = ` (${counter})`;
        candidate = `${base.slice(0, 31 - suffix.length)}${suffix}`;
        counter++;
    }
    usedNames.add(candidate.toLowerCase());
    return candidate;
}

function addSummarySheet(workbook, usedNames) {
    const sheetName = getSafeSheetName('Summary', usedNames);
    const ws = workbook.addWorksheet(sheetName, {
        views: [{ state: 'frozen', ySplit: 2 }],
    });

    ws.mergeCells('A1:L1');
    const titleCell = ws.getCell('A1');
    titleCell.value = 'Owner Site Period — Summary (Master & Companies)';
    titleCell.font = { name: 'Inter', size: 12, bold: true, color: { argb: 'FFFFFFFF' } };
    titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F766E' } };
    titleCell.alignment = { horizontal: 'left', vertical: 'middle', indent: 1 };
    ws.getRow(1).height = 26;

    const headerRow = ws.addRow([
        'SN',
        'Company',
        'VAT Yes (Owners)',
        'VAT Yes (Entries)',
        'VAT Partial (Owners)',
        'VAT Partial (Entries)',
        'VAT No (Owners)',
        'VAT No (Entries)',
        'VAT Blank (Owners)',
        'VAT Blank (Entries)',
        'Total Unique Owners',
        'Total Entries',
    ]);
    headerRow.height = 24;
    headerRow.eachCell((cell) => {
        cell.font = { name: 'Inter', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F172A' } };
        cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
        cell.border = {
            top: { style: 'thin', color: { argb: 'FF000000' } },
            left: { style: 'thin', color: { argb: 'FF000000' } },
            bottom: { style: 'thin', color: { argb: 'FF000000' } },
            right: { style: 'thin', color: { argb: 'FF000000' } },
        };
    });

    const scopes = [
        { label: 'Master (All Companies)', records: allRecords, isMaster: true },
        ...allCompanies.map((c) => ({
            label: c,
            records: allRecords.filter((r) => r.companyKey === c.toUpperCase()),
            isMaster: false,
        })),
    ];

    let maxCompanyLen = 22;

    scopes.forEach((scope, idx) => {
        maxCompanyLen = Math.max(maxCompanyLen, scope.label.length + 4);
        const yesRows = buildOwnerSiteRows(scope.records, scope.isMaster, 'YES', false);
        const partialRows = buildOwnerSiteRows(scope.records, scope.isMaster, 'PARTIAL', false);
        const noRows = buildOwnerSiteRows(scope.records, scope.isMaster, 'NO', false);
        const blankRows = buildOwnerSiteRows(scope.records, scope.isMaster, 'BLANK', false);

        const countEntries = (rows) =>
            rows.reduce((sum, r) => sum + r.sites.reduce((sSum, s) => sSum + s.items.length, 0), 0);

        const uniqueAllOwners = new Set(
            scope.records.map((r) => (r.owner || '(No Owner)').replace(/\s+/g, ' ').trim().toUpperCase()),
        );

        const r = ws.addRow([
            idx === 0 ? '-' : idx,
            sanitizeExcelCell(scope.label),
            yesRows.length,
            countEntries(yesRows),
            partialRows.length,
            countEntries(partialRows),
            noRows.length,
            countEntries(noRows),
            blankRows.length,
            countEntries(blankRows),
            uniqueAllOwners.size,
            scope.records.length,
        ]);
        r.height = 21;
        r.eachCell((cell, colNum) => {
            cell.font = {
                name: 'Inter',
                size: 10,
                bold: idx === 0 || colNum === 2 || colNum >= 11,
            };
            if (idx === 0) {
                cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2E8F0' } };
            }
            cell.alignment = {
                horizontal: colNum === 2 ? 'left' : 'center',
                vertical: 'middle',
            };
            cell.border = {
                top: { style: 'thin', color: { argb: 'FF000000' } },
                left: { style: 'thin', color: { argb: 'FF000000' } },
                bottom: { style: 'thin', color: { argb: 'FF000000' } },
                right: { style: 'thin', color: { argb: 'FF000000' } },
            };
        });
    });

    ws.autoFilter = 'A2:L2';
    ws.columns = [
        { width: 7 },
        { width: Math.min(maxCompanyLen, 34) },
        { width: 16 },
        { width: 16 },
        { width: 18 },
        { width: 18 },
        { width: 15 },
        { width: 15 },
        { width: 17 },
        { width: 17 },
        { width: 18 },
        { width: 14 },
    ];
}

function addCombinedVatSheet(workbook, usedNames, rawSheetName, titleText, records, isMasterView, headerColor) {
    const sheetName = getSafeSheetName(rawSheetName, usedNames);
    const ws = workbook.addWorksheet(sheetName, {
        views: [{ state: 'frozen', ySplit: 2 }],
    });

    const vatOrder = [
        { key: 'YES', label: 'Yes', fill: 'FFDCFCE7', color: 'FF166534' },
        { key: 'PARTIAL', label: 'Partial', fill: 'FFF3E8FF', color: 'FF6B21A8' },
        { key: 'NO', label: 'No', fill: 'FFFEE2E2', color: 'FF991B1B' },
        { key: 'BLANK', label: 'Blank', fill: 'FFF1F5F9', color: 'FF475569' },
    ];

    const groupedSections = vatOrder.map((v) => ({
        ...v,
        rows: buildOwnerSiteRows(records, isMasterView, v.key, false),
    }));

    const totalOwners = groupedSections.reduce((sum, g) => sum + g.rows.length, 0);
    const totalItems = groupedSections.reduce(
        (sum, g) => sum + g.rows.reduce((rSum, r) => rSum + r.sites.reduce((sSum, s) => sSum + s.items.length, 0), 0),
        0,
    );

    ws.mergeCells('A1:G1');
    const titleCell = ws.getCell('A1');
    titleCell.value = sanitizeExcelCell(`${titleText} (${totalOwners} Owner Groups, ${totalItems} Entries)`);
    titleCell.font = { name: 'Inter', size: 12, bold: true, color: { argb: 'FFFFFFFF' } };
    titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: headerColor } };
    titleCell.alignment = { horizontal: 'left', vertical: 'middle', indent: 1 };
    ws.getRow(1).height = 26;

    const headerRow = ws.addRow([
        'SN',
        'Owner Name',
        'VAT',
        'Site Name',
        'Company',
        'Plate No',
        'Period (Work Start - Last Working Day)',
    ]);
    headerRow.height = 22;
    headerRow.eachCell((cell) => {
        cell.font = { name: 'Inter', size: 10.5, bold: true, color: { argb: 'FFFFFFFF' } };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F172A' } };
        cell.alignment = { horizontal: 'center', vertical: 'middle' };
        cell.border = {
            top: { style: 'thin', color: { argb: 'FF000000' } },
            left: { style: 'thin', color: { argb: 'FF000000' } },
            bottom: { style: 'thin', color: { argb: 'FF000000' } },
            right: { style: 'thin', color: { argb: 'FF000000' } },
        };
    });

    let maxOwnerLen = 20;
    let maxSiteLen = 22;
    let maxCompanyLen = 16;
    let maxPlateLen = 16;
    let maxPeriodLen = 30;
    let snCounter = 1;

    if (totalItems === 0) {
        const emptyRow = ws.addRow(['', 'No records found.', '', '', '', '', '']);
        ws.mergeCells(`B${emptyRow.number}:G${emptyRow.number}`);
    } else {
        groupedSections.forEach((sec) => {
            sec.rows.forEach((row) => {
                maxOwnerLen = Math.max(maxOwnerLen, row.owner.length + 4);
                const ownerStartRow = ws.lastRow.number + 1;
                let isFirstOwnerRow = true;

                row.sites.forEach((siteBlock) => {
                    const siteLabel = `${siteBlock.sectionNum ? `${siteBlock.sectionNum}. ` : ''}${siteBlock.site}`;
                    const companyLabel = siteBlock.company || '-';
                    maxSiteLen = Math.max(maxSiteLen, siteLabel.length + 4);
                    maxCompanyLen = Math.max(maxCompanyLen, companyLabel.length + 4);
                    const siteStartRow = ws.lastRow.number + 1;
                    let isFirstSiteRow = true;

                    siteBlock.items.forEach((item) => {
                        maxPlateLen = Math.max(maxPlateLen, item.plate.length + 4);
                        maxPeriodLen = Math.max(maxPeriodLen, item.period.length + 4);

                        const r = ws.addRow([
                            isFirstOwnerRow ? snCounter : '',
                            isFirstOwnerRow ? sanitizeExcelCell(row.owner) : '',
                            sec.label,
                            isFirstSiteRow ? sanitizeExcelCell(siteLabel) : '',
                            isFirstSiteRow ? sanitizeExcelCell(companyLabel) : '',
                            sanitizeExcelCell(item.plate),
                            sanitizeExcelCell(item.period),
                        ]);
                        r.height = 20;
                        r.eachCell((cell, colNum) => {
                            cell.font = {
                                name: 'Inter',
                                size: 10,
                                bold: colNum === 2 || colNum === 3,
                                color: colNum === 3 ? { argb: sec.color } : undefined,
                            };
                            if (colNum === 3) {
                                cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: sec.fill } };
                            }
                            cell.alignment = {
                                horizontal: colNum === 1 || colNum === 3 ? 'center' : 'left',
                                vertical: 'middle',
                            };
                            cell.border = {
                                top: { style: 'thin', color: { argb: 'FF000000' } },
                                left: { style: 'thin', color: { argb: 'FF000000' } },
                                bottom: { style: 'thin', color: { argb: 'FF000000' } },
                                right: { style: 'thin', color: { argb: 'FF000000' } },
                            };
                        });

                        isFirstOwnerRow = false;
                        isFirstSiteRow = false;
                    });

                    const siteEndRow = ws.lastRow.number;
                    if (siteEndRow > siteStartRow) {
                        ws.mergeCells(`D${siteStartRow}:D${siteEndRow}`);
                        ws.mergeCells(`E${siteStartRow}:E${siteEndRow}`);
                    }
                });

                const ownerEndRow = ws.lastRow.number;
                if (ownerEndRow > ownerStartRow) {
                    ws.mergeCells(`A${ownerStartRow}:A${ownerEndRow}`);
                    ws.mergeCells(`B${ownerStartRow}:B${ownerEndRow}`);
                    ws.mergeCells(`C${ownerStartRow}:C${ownerEndRow}`);
                }
                snCounter++;
            });
        });
    }

    ws.autoFilter = 'A2:G2';
    ws.columns = [
        { width: 8 },
        { width: Math.min(maxOwnerLen, 45) },
        { width: 12 },
        { width: Math.min(maxSiteLen, 40) },
        { width: Math.min(maxCompanyLen, 26) },
        { width: Math.min(maxPlateLen, 26) },
        { width: Math.min(maxPeriodLen, 38) },
    ];
}

async function exportAllExcel() {
    closeExportMenu();
    if (typeof ExcelJS === 'undefined' || typeof saveAs === 'undefined') {
        showToast('Excel library not loaded.', true);
        return;
    }
    if (!allRecords || allRecords.length === 0) {
        showToast('No records available to export.', true);
        return;
    }

    setExportingState(true);
    try {
        const workbook = new ExcelJS.Workbook();
        const usedNames = new Set();
        const splitLabel = splitBySections ? ' | Split Sections ON' : '';

        // Tab 1: Summary
        addSummarySheet(workbook, usedNames);

        // Tab 2: Master (Yes -> Partial -> No -> Blank)
        addCombinedVatSheet(
            workbook,
            usedNames,
            'Master',
            `Master (All Companies)${splitLabel}`,
            allRecords,
            true,
            'FF0F766E',
        );

        // Tab 3+: Individual Companies (Yes -> Partial -> No -> Blank)
        allCompanies.forEach((company) => {
            const compRecords = allRecords.filter((r) => r.companyKey === company.toUpperCase());
            addCombinedVatSheet(
                workbook,
                usedNames,
                company,
                `${company}${splitLabel}`,
                compRecords,
                false,
                'FF1E293B',
            );
        });

        const buffer = await workbook.xlsx.writeBuffer();
        const dateStr = new Date().toLocaleDateString('en-CA');
        saveAs(
            new Blob([buffer], {
                type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            }),
            `Owner_Site_Period_ALL_${dateStr}.xlsx`,
        );
        showToast('All sheets exported to Excel.');
    } catch (err) {
        showToast(err.message || 'Failed to export Excel.', true);
    } finally {
        setExportingState(false);
    }
}

async function exportVatNonVatExcel() {
    return exportCurrentViewExcel();
}

function renderVatSplitView(companyRecords) {
    const vatBody = document.getElementById('vatDivBody');
    const nonVatBody = document.getElementById('nonVatDivBody');
    const vatStats = document.getElementById('vatDivStats');
    const nonVatStats = document.getElementById('nonVatDivStats');

    const { vatRows, nonVatRows } = computeVatNonVatData(companyRecords, true);

    const renderDivisionHtml = (rows, emptyLabel) => {
        if (rows.length === 0) {
            return `<tr><td colspan="4" class="empty-state">${escapeHtml(emptyLabel)}</td></tr>`;
        }
        return rows
            .map((row, idx) => {
                const platesHtml = row.plates.map((p) => `<div class="cell-line">${escapeHtml(p)}</div>`).join('');
                return `
          <tr>
            <td class="col-sn">${idx + 1}</td>
            <td class="col-owner ${row.ownerIsBlank ? 'muted-label' : ''}">${escapeHtml(row.owner)}</td>
            <td class="col-plate"><div class="cell-lines">${platesHtml}</div></td>
            <td class="col-count">${row.plates.length}</td>
          </tr>
        `;
            })
            .join('');
    };

    const vatVehicles = vatRows.reduce((sum, r) => sum + r.plates.length, 0);
    const nonVatVehicles = nonVatRows.reduce((sum, r) => sum + r.plates.length, 0);

    vatStats.textContent = `${vatRows.length} Owners • ${vatVehicles} Vehicles`;
    nonVatStats.textContent = `${nonVatRows.length} Owners • ${nonVatVehicles} Vehicles`;

    vatBody.innerHTML = renderDivisionHtml(vatRows, 'No VAT records across all companies.');
    nonVatBody.innerHTML = renderDivisionHtml(nonVatRows, 'No Non-VAT records across all companies.');
}

function renderTable() {
    const tbody = document.getElementById('periodTableBody');
    const tableWrapper = document.getElementById('periodTableWrapper');
    const vatSplitGrid = document.getElementById('vatSplitGrid');

    const isMasterView = selectedCompany === '__MASTER__';
    const selectedCompanyKey = selectedCompany.toUpperCase();
    const companyRecords = isMasterView ? allRecords : allRecords.filter((r) => r.companyKey === selectedCompanyKey);

    updateVatCounts(companyRecords);

    if (isVatSplitView) {
        if (tableWrapper) tableWrapper.style.display = 'none';
        if (vatSplitGrid) vatSplitGrid.style.display = 'grid';
        renderVatSplitView(allRecords);
        return;
    }

    if (tableWrapper) tableWrapper.style.display = '';
    if (vatSplitGrid) vatSplitGrid.style.display = 'none';

    const ownerRows = buildOwnerSiteRows(companyRecords, isMasterView, selectedVat, true);

    const vatLabels = {
        YES: 'VAT = Yes',
        NO: 'VAT = No',
        PARTIAL: 'VAT = Partial',
        BLANK: 'VAT = Blank',
    };

    if (ownerRows.length === 0) {
        tbody.innerHTML = `<tr><td colspan="6" class="empty-state">No records found for ${escapeHtml(
            selectedCompany || 'selected company',
        )} (${escapeHtml(vatLabels[selectedVat])}).</td></tr>`;
        return;
    }

    tbody.innerHTML = ownerRows
        .map((row, idx) => {
            const sitesHtml = row.sites
                .map((s) => {
                    const blockHeight = s.items.length * 26;
                    const numPrefixHtml = s.sectionNum
                        ? `<span class="section-num">${escapeHtml(s.sectionNum)}.</span>`
                        : '';
                    const fullTitle = `${s.sectionNum ? `${s.sectionNum}. ` : ''}${s.site}`;
                    return `<div class="site-block ${
                        s.siteIsBlank ? 'muted-label' : ''
                    }" style="height: ${blockHeight}px;"><span class="site-name-text" title="${escapeHtml(
                        fullTitle,
                    )}">${numPrefixHtml}${escapeHtml(s.site)}</span></div>`;
                })
                .join('');

            const companiesHtml = row.sites
                .map((s) => {
                    const blockHeight = s.items.length * 26;
                    const companyText = s.company || '-';
                    return `<div class="site-block ${
                        !s.company ? 'muted-label' : ''
                    }" style="height: ${blockHeight}px;"><span class="site-name-text" title="${escapeHtml(
                        companyText,
                    )}">${escapeHtml(companyText)}</span></div>`;
                })
                .join('');

            const platesHtml = row.sites
                .map((s) => {
                    const lines = s.items
                        .map((item) => `<div class="cell-line">${escapeHtml(item.plate)}</div>`)
                        .join('');
                    return `<div class="site-block"><div class="cell-lines">${lines}</div></div>`;
                })
                .join('');

            const periodsHtml = row.sites
                .map((s) => {
                    const lines = s.items
                        .map((item) => `<div class="cell-line">${escapeHtml(item.period)}</div>`)
                        .join('');
                    return `<div class="site-block"><div class="cell-lines">${lines}</div></div>`;
                })
                .join('');

            return `
        <tr>
          <td class="col-sn">${idx + 1}</td>
          <td class="col-owner ${row.ownerIsBlank ? 'muted-label' : ''}">${escapeHtml(row.owner)}</td>
          <td class="col-site">${sitesHtml}</td>
          <td class="col-company">${companiesHtml}</td>
          <td class="col-plate">${platesHtml}</td>
          <td class="col-period">${periodsHtml}</td>
        </tr>
      `;
        })
        .join('');
}

function initPage() {
    applySavedTheme();
    document.getElementById('currentUserName').textContent = authUser?.username || 'User';

    const btnVatSplitView = document.getElementById('btnVatSplitView');

    document.querySelectorAll('.vat-ribbon .ribbon-button[data-vat]').forEach((btn) => {
        btn.addEventListener('click', () => {
            isVatSplitView = false;
            if (btnVatSplitView) btnVatSplitView.classList.remove('active');
            document
                .querySelectorAll('.vat-ribbon .ribbon-button[data-vat]')
                .forEach((b) => b.classList.remove('active'));
            btn.classList.add('active');
            selectedVat = btn.getAttribute('data-vat') || 'YES';
            renderTable();
        });
    });

    const btnSectionToggle = document.getElementById('btnSectionToggle');
    if (btnSectionToggle) {
        btnSectionToggle.addEventListener('click', () => {
            isVatSplitView = false;
            if (btnVatSplitView) btnVatSplitView.classList.remove('active');
            splitBySections = !splitBySections;
            btnSectionToggle.classList.toggle('active', splitBySections);
            btnSectionToggle.innerHTML = `<span class="material-icons" style="font-size: 16px">call_split</span> Split Sections: ${
                splitBySections ? 'ON' : 'OFF'
            }`;
            renderTable();
        });
    }

    if (btnVatSplitView) {
        btnVatSplitView.addEventListener('click', () => {
            isVatSplitView = !isVatSplitView;
            btnVatSplitView.classList.toggle('active', isVatSplitView);
            renderTable();
        });
    }

    const searchInput = document.getElementById('searchInput');
    const btnClearSearch = document.getElementById('btnClearSearch');

    searchInput.addEventListener('input', (e) => {
        searchTerm = e.target.value || '';
        if (btnClearSearch) {
            btnClearSearch.style.display = searchTerm ? 'inline-flex' : 'none';
        }
        renderTable();
    });

    if (btnClearSearch) {
        btnClearSearch.addEventListener('click', () => {
            searchInput.value = '';
            searchTerm = '';
            btnClearSearch.style.display = 'none';
            renderTable();
            searchInput.focus();
        });
    }

    document.addEventListener('click', (e) => {
        const popup = document.getElementById('excelFilterPopup');
        if (
            popup &&
            popup.classList.contains('show') &&
            !popup.contains(e.target) &&
            !e.target.closest('.excel-filter-button')
        ) {
            closeExcelFilterPopup();
        }
    });

    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            closeExcelFilterPopup();
        }
    });

    const btnExportExcel = document.getElementById('btnExportExcel');
    const exportMenu = document.getElementById('exportMenu');
    const exportDropdown = document.getElementById('exportDropdown');

    if (btnExportExcel && exportMenu) {
        btnExportExcel.addEventListener('click', (e) => {
            e.stopPropagation();
            const isOpen = exportMenu.classList.toggle('open');
            btnExportExcel.setAttribute('aria-expanded', String(isOpen));
        });
    }

    document.addEventListener('click', (e) => {
        if (exportDropdown && !exportDropdown.contains(e.target)) {
            closeExportMenu();
        }
    });

    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            closeExportMenu();
        }
    });

    loadSummaryData();
}

initPage();
