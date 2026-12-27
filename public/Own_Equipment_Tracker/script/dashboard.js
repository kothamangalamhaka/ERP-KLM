let rawEquipments = [],
    rawMonthlyLogs = [],
    companyMappingData = {}, // 🟢 Company Map ഡാറ്റ സൂക്ഷിക്കുന്നു
    reportRevenueMap = {},
    equipmentNotesMap = {};
let activeColumnFilters = {
    plate_no: null,
    purchase_date: null,
    remaining_purchase_cost: null,
};
let currentFilterColumn = null;
let currentSort = { column: null, direction: null };
let showTotalsColumns = false;

function toggleTotalsColumns() {
    showTotalsColumns = !showTotalsColumns;
    const btn = document.getElementById('btnToggleTotals');
    if (btn) {
        btn.textContent = showTotalsColumns ? '📊 Totals: ON' : '📊 Totals: OFF';
        btn.style.background = showTotalsColumns ? '#0f766e' : '#334155';
    }
    renderTable();
}
const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const fullMonthNames = [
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

document.addEventListener('DOMContentLoaded', () => {
    if (!window.ownEquipmentSession.requirePage()) return;
    initYearMonthDropdowns();
    loadDashboardData();
    startActiveUserTracking();

    // 🟢 Number inputs-il mouse wheel scroll cheythu value maarunnath prevent cheyyunnu
    document.addEventListener('wheel', (e) => {
        if (document.activeElement.type === 'number') {
            document.activeElement.blur();
        }
    });

    window.addEventListener('click', () => closePlateFilterMenu());

    const modalInputs = document.querySelectorAll("#dataModal input[type='number']");
    modalInputs.forEach((input, index) => {
        input.addEventListener('keydown', (e) => {
            if (['ArrowUp', 'ArrowDown', 'ArrowRight', 'ArrowLeft'].includes(e.key)) {
                e.preventDefault();

                let nextInput;
                if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
                    nextInput = modalInputs[index + 1];
                } else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
                    nextInput = modalInputs[index - 1];
                }

                if (nextInput) {
                    nextInput.focus();
                    nextInput.select();
                }
            }
        });
    });
});
function fmt(val, isDec = false) {
    const num = Number(val);
    if (num === 0 || isNaN(num)) return '';
    if (num % 1 === 0) return String(num);
    return num.toFixed(2);
}
function initYearMonthDropdowns() {
    const yearSelect = document.getElementById('filterYear'),
        inputYear = document.getElementById('inputYear'),
        cy = new Date().getFullYear();
    yearSelect.innerHTML = inputYear.innerHTML = '';
    for (let y = cy - 2; y <= cy + 2; y++) {
        let opt = `<option value="${y}" ${y === cy ? 'selected' : ''}>${y}</option>`;
        yearSelect.innerHTML += opt;
        inputYear.innerHTML += opt;
    }
    let liHTML = `<li><label><input type="checkbox" id="chkAllMonths" checked onchange="toggleAllMonths(this)"> <b>All Months</b></label></li>`;
    fullMonthNames.forEach((m, idx) => {
        liHTML += `<li><label><input type="checkbox" class="month-chk" value="${idx + 1}" checked onchange="uncheckAll(this)"> ${m}</label></li>`;
    });
    document.getElementById('monthCheckboxes').innerHTML = liHTML;
}
function updateMonthSelectorLabel() {
    const lbl = document.getElementById('monthSelectorLabel');
    if (!lbl) return;
    const checked = Array.from(document.querySelectorAll('.month-chk:checked')).map((c) => parseInt(c.value));
    if (checked.length === 12 || checked.length === 0) {
        lbl.innerText = 'All Months ▼';
    } else if (checked.length === 1) {
        lbl.innerText = `${fullMonthNames[checked[0] - 1]} ▼`;
    } else if (checked.length <= 3) {
        lbl.innerText = `${checked.map((m) => fullMonthNames[m - 1]).join(', ')} ▼`;
    } else {
        lbl.innerText = `${checked.length} Months Selected ▼`;
    }
}

function toggleAllMonths(src) {
    document.querySelectorAll('.month-chk').forEach((chk) => (chk.checked = src.checked));
    updateMonthSelectorLabel();
}
function uncheckAll(src) {
    if (!src.checked) {
        document.getElementById('chkAllMonths').checked = false;
    } else {
        const allChecked = Array.from(document.querySelectorAll('.month-chk')).every((c) => c.checked);
        document.getElementById('chkAllMonths').checked = allChecked;
    }
    updateMonthSelectorLabel();
}

function navigateYear(direction) {
    const yearSelect = document.getElementById('filterYear');
    const targetYear = parseInt(yearSelect.value, 10) + direction;
    const hasOption = Array.from(yearSelect.options).some((opt) => parseInt(opt.value, 10) === targetYear);
    if (hasOption) {
        yearSelect.value = String(targetYear);
        loadDashboardData();
    }
}

async function navigateMonth(direction) {
    const yearSelect = document.getElementById('filterYear');
    let currentYear = parseInt(yearSelect.value);
    const checked = Array.from(document.querySelectorAll('.month-chk:checked')).map((c) => parseInt(c.value));

    let targetMonth = 1;
    if (checked.length === 1) {
        targetMonth = checked[0] + direction;
    } else {
        targetMonth = direction > 0 ? 1 : 12;
    }

    let yearChanged = false;
    if (targetMonth > 12) {
        targetMonth = 1;
        currentYear += 1;
        yearChanged = true;
    } else if (targetMonth < 1) {
        targetMonth = 12;
        currentYear -= 1;
        yearChanged = true;
    }

    if (yearChanged) {
        let yearOption = Array.from(yearSelect.options).find((opt) => parseInt(opt.value) === currentYear);
        if (!yearOption) {
            yearSelect.innerHTML += `<option value="${currentYear}">${currentYear}</option>`;
        }
        yearSelect.value = currentYear;
    }

    document.getElementById('chkAllMonths').checked = false;
    document.querySelectorAll('.month-chk').forEach((chk) => {
        chk.checked = parseInt(chk.value) === targetMonth;
    });

    updateMonthSelectorLabel();

    if (yearChanged) {
        await loadDashboardData();
    } else {
        renderTable();
    }
}
async function loadDashboardData() {
    const y = document.getElementById('filterYear').value;
    try {
        const [resData, resComp] = await Promise.all([
            fetch(`/api/own-equipment/tracker/data?year=${y}`).then((r) => r.json()),
            fetch(`/api/own-equipment/company-helper/monthly-companies?year=${y}`)
                .then((r) => r.json())
                .catch(() => ({ companies: {} })),
        ]);

        rawEquipments = resData.equipments || [];
        rawMonthlyLogs = resData.logs || [];
        reportRevenueMap = resData.reportRevenueMap || {};
        equipmentNotesMap = resData.notesMap || {};
        companyMappingData = resComp.companies || {};

        populateEquipmentDropdown();
        renderTable();
    } catch (err) {
        console.error(err);
    }
}
function filterByPlateNo() {
    renderTable();
}

function resetAllFilters() {
    const searchEl = document.getElementById('searchPlateNo');
    if (searchEl) searchEl.value = '';

    activeColumnFilters = {
        plate_no: null,
        purchase_date: null,
        remaining_purchase_cost: null,
    };
    currentSort = { column: null, direction: null };

    const chkAll = document.getElementById('chkAllMonths');
    if (chkAll) chkAll.checked = true;
    document.querySelectorAll('.month-chk').forEach((chk) => (chk.checked = true));
    updateMonthSelectorLabel();

    if (typeof closePlateFilterMenu === 'function') {
        closePlateFilterMenu();
    }

    renderTable();
    showToast('All filters reset!', 'success');
}

async function reloadTableData() {
    const btn = document.getElementById('btnReloadTable');
    if (btn) {
        btn.disabled = true;
        btn.textContent = '⏳ Loading...';
    }
    try {
        await loadDashboardData();
        showToast('Table data reloaded!', 'success');
    } catch (err) {
        showToast('Failed to reload table data.', 'error');
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.textContent = '🔄 Reload';
        }
    }
}

function renderTable() {
    updateMonthSelectorLabel();
    const y = document.getElementById('filterYear').value;
    const searchTerm = (document.getElementById('searchPlateNo') ? document.getElementById('searchPlateNo').value : '')
        .trim()
        .toLowerCase();
    const header = document.getElementById('tableHeader'),
        body = document.getElementById('tableBody');
    let vM = Array.from(document.querySelectorAll('.month-chk:checked')).map((b) => parseInt(b.value));
    if (vM.length === 0) vM = Array.from({ length: 12 }, (_, i) => i + 1);

    const plateInd = activeColumnFilters.plate_no !== null ? ' 🔽' : '';
    const dateInd = activeColumnFilters.purchase_date !== null ? ' 🔽' : '';
    const remInd = activeColumnFilters.remaining_purchase_cost !== null ? ' 🔽' : '';
    const fInd = (k) => (activeColumnFilters[k] !== undefined && activeColumnFilters[k] !== null ? ' 🔽' : '');

    let r1 = `<tr><th rowspan="4" class="master-head">SN</th><th rowspan="4" class="master-head" id="thPlateNo" style="cursor:context-menu;" title="Right-click to filter">Plate No${plateInd}</th><th rowspan="4" class="master-head" id="thPurchaseDate" style="cursor:context-menu;" title="Right-click to filter">Date of <br> Purchase${dateInd}</th><th rowspan="4" class="master-head">Purchase <br> Cost Paid</th><th rowspan="4" class="master-head" id="thRemainingCost" style="cursor:context-menu;" title="Right-click to filter">Remaining <br> Purchase <br> Cost${remInd}</th>`;
    let r2 = `<tr>`,
        r3 = `<tr>`,
        r4 = `<tr>`;

    vM.forEach((m) => {
        r1 += `<th colspan="24" class="month-head">${fullMonthNames[m - 1]} ${y}</th>`;
        r2 += `<th rowspan="3" class="sub-head col-filter-th" data-col="maint_${m}" style="cursor:context-menu;" title="Right-click to filter">Equipment <br> Maintanance <br> Cost${fInd(`maint_${m}`)}</th>
           <th colspan="16" class="sub-head bg-opc">Operating Expenses</th>
           <th rowspan="3" class="sub-head bg-total-cost col-filter-th" data-col="tcost_${m}" style="cursor:context-menu;" title="Right-click to filter">Total Cost${fInd(`tcost_${m}`)}</th>
           <th rowspan="3" class="sub-head bg-opc col-filter-th" data-col="qccost_${m}" style="cursor:context-menu;" title="Right-click to filter">QC Cost${fInd(`qccost_${m}`)}</th>
           <th rowspan="3" class="sub-head bg-net col-filter-th" data-col="qcdiff_${m}" style="cursor:context-menu;" title="Right-click to filter">Difference${fInd(`qcdiff_${m}`)}</th>
           <th rowspan="3" class="sub-head bg-revenue col-filter-th" data-col="rev_${m}" style="cursor:context-menu;" title="Right-click to filter">OPerational <br> Revenue${fInd(`rev_${m}`)}</th>
           <th rowspan="3" class="sub-head bg-gl col-filter-th" data-col="gl_${m}" style="cursor:context-menu;" title="Right-click to filter"> This Month <br> Gain / Loss${fInd(`gl_${m}`)}</th>
           <th rowspan="3" class="sub-head col-filter-th" data-col="prv_${m}" style="cursor:context-menu;" title="Right-click to filter">Prv Month <br> Balance${fInd(`prv_${m}`)}</th>
           <th rowspan="3" class="sub-head bg-net col-filter-th" data-col="net_${m}" style="cursor:context-menu;" title="Right-click to filter">Net OP <br> Gain/Loss${fInd(`net_${m}`)}</th>`;
        r3 += `<th colspan="5" class="sub-head bg-opc">Driver Side Expenses</th>
           <th rowspan="2" class="sub-head bg-opc col-filter-th" data-col="santook_${m}" style="cursor:context-menu; min-width: 50px; width: max-content;" title="Right-click to filter">Santook <br> Rent${fInd(`santook_${m}`)}</th>
           <th rowspan="2" class="sub-head bg-opc col-filter-th" data-col="company_${m}" style="cursor:context-menu; min-width: 50px; width: max-content;" title="Right-click to filter">Company${fInd(`company_${m}`)}</th>
           <th rowspan="2" class="sub-head bg-opc col-filter-th" data-col="site_${m}" style="cursor:context-menu; min-width: 50px; width: max-content;" title="Right-click to filter">Site Name${fInd(`site_${m}`)}</th>
           <th colspan="4" class="sub-head bg-opc">Commission Paid</th>
           <th colspan="4" class="sub-head bg-opc">Other Expense</th>`;
        r4 += `<th class="sub-head bg-opc col-filter-th" data-col="basic_${m}" style="cursor:context-menu;" title="Right-click to filter">Basic${fInd(`basic_${m}`)}</th>
           <th class="sub-head bg-opc col-filter-th" data-col="ot_${m}" style="cursor:context-menu;" title="Right-click to filter">OT${fInd(`ot_${m}`)}</th>
           <th class="sub-head bg-opc col-filter-th" data-col="allowance_${m}" style="cursor:context-menu;" title="Right-click to filter">Allowance${fInd(`allowance_${m}`)}</th>
           <th class="sub-head bg-opc col-filter-th" data-col="penalty_${m}" style="color:red; cursor:context-menu;" title="Right-click to filter">Penalty${fInd(`penalty_${m}`)}</th>
           <th class="sub-head bg-opc col-filter-th" data-col="netSal_${m}" style="font-weight:bold; cursor:context-menu;" title="Right-click to filter">Net Salary${fInd(`netSal_${m}`)}</th>
           <th class="sub-head bg-opc col-filter-th" data-col="kafilpct_${m}" style="width:50px; cursor:context-menu;" title="Right-click to filter">%${fInd(`kafilpct_${m}`)}</th>
           <th class="sub-head bg-opc col-filter-th" data-col="kafil_${m}" style="cursor:context-menu;" title="Right-click to filter">Kafil${fInd(`kafil_${m}`)}</th>
           <th class="sub-head bg-opc col-filter-th" data-col="owner_${m}" style="cursor:context-menu;" title="Right-click to filter">Owner${fInd(`owner_${m}`)}</th>
           <th class="sub-head bg-opc col-filter-th" data-col="inv_${m}" style="cursor:context-menu;" title="Right-click to filter">Investor${fInd(`inv_${m}`)}</th>
           <th class="sub-head bg-opc col-filter-th" data-col="ins_${m}" style="cursor:context-menu;" title="Right-click to filter">Insurance${fInd(`ins_${m}`)}</th>
           <th class="sub-head bg-opc col-filter-th" data-col="debit_${m}" style="cursor:context-menu;" title="Right-click to filter">Debit${fInd(`debit_${m}`)}</th>
           <th class="sub-head bg-opc col-filter-th" data-col="pwas_${m}" style="cursor:context-menu;" title="Right-click to filter">PWAS${fInd(`pwas_${m}`)}</th>
           <th class="sub-head bg-opc col-filter-th" data-col="other_${m}" style="cursor:context-menu;" title="Right-click to filter">Other${fInd(`other_${m}`)}</th>`;
    });
    if (showTotalsColumns) {
        const gapTh = `<th rowspan="4" class="sub-head" style="min-width:45px; width:45px; background:#f8fafc !important; border-top:none !important; border-bottom:none !important; padding:0;"></th>`;
        r1 += `${gapTh}
               <th rowspan="4" class="sub-head bg-revenue" style="min-width:95px;">Sheet<br>Revenue</th>
               <th rowspan="4" class="sub-head bg-total-cost" style="min-width:95px;">Sheet<br>Cost</th>
               <th rowspan="4" class="sub-head bg-gl" style="min-width:95px;">Gain or<br>Loss</th>
               ${gapTh}
               <th rowspan="4" class="sub-head bg-total-cost" style="min-width:110px;">Sheet Cost<br>Without Kafil</th>
               <th rowspan="4" class="sub-head bg-opc" style="min-width:95px;">Quick Dice<br>Debit</th>
               <th rowspan="4" class="sub-head bg-net" style="min-width:95px;">Difference</th>
               ${gapTh}
               <th rowspan="4" class="sub-head bg-opc" style="min-width:95px;">Kafil<br>Commission</th>`;
    }
    header.innerHTML = r1 + `</tr>` + r2 + `</tr>` + r3 + `</tr>` + r4 + `</tr>`;

    body.innerHTML = '';

    // Sorting: Plate No A-Z / Z-A അല്ലെങ്കിൽ Purchase Date (oldest to newest)
    const sortedEquipments = [...rawEquipments].sort((a, b) => {
        if (currentSort.column === 'plate_no') {
            const pA = (a.plate_no || '').toString().trim();
            const pB = (b.plate_no || '').toString().trim();
            return currentSort.direction === 'asc'
                ? pA.localeCompare(pB, undefined, { numeric: true })
                : pB.localeCompare(pA, undefined, { numeric: true });
        }
        const dateA = a.purchase_date ? new Date(a.purchase_date).getTime() : Infinity;
        const dateB = b.purchase_date ? new Date(b.purchase_date).getTime() : Infinity;
        return dateA - dateB;
    });

    const filteredEquipments = sortedEquipments.filter((eq) => {
        const pNo = (eq.plate_no || '').toString().trim();
        if (searchTerm && !pNo.toLowerCase().includes(searchTerm)) return false;

        // 1. Plate No Filter
        if (activeColumnFilters.plate_no !== null && activeColumnFilters.plate_no !== undefined) {
            if (pNo === '' && !activeColumnFilters.plate_no.includes('__BLANK__')) return false;
            if (pNo !== '' && !activeColumnFilters.plate_no.includes(pNo)) return false;
        }

        // 2. Date of Purchase Filter
        if (activeColumnFilters.purchase_date !== null && activeColumnFilters.purchase_date !== undefined) {
            const formattedDate = formatPurchaseDate(eq.purchase_date);
            if (formattedDate === '' && !activeColumnFilters.purchase_date.includes('__BLANK__')) return false;
            if (formattedDate !== '' && !activeColumnFilters.purchase_date.includes(formattedDate)) return false;
        }

        // 3. Remaining Purchase Cost Filter
        if (
            activeColumnFilters.remaining_purchase_cost !== null &&
            activeColumnFilters.remaining_purchase_cost !== undefined
        ) {
            const remVal =
                eq.remaining_purchase_cost !== null && eq.remaining_purchase_cost !== undefined
                    ? String(eq.remaining_purchase_cost)
                    : '';
            if (remVal === '' && !activeColumnFilters.remaining_purchase_cost.includes('__BLANK__')) return false;
            if (remVal !== '' && !activeColumnFilters.remaining_purchase_cost.includes(remVal)) return false;
        }

        // Dynamic Monthly Columns Filter Check
        for (const [colKey, selectedVals] of Object.entries(activeColumnFilters)) {
            if (selectedVals === null || ['plate_no', 'purchase_date', 'remaining_purchase_cost'].includes(colKey))
                continue;
            const val = getEquipmentColumnValue(eq, colKey);
            const strVal = val === '' || val === null || val === undefined ? '__BLANK__' : String(val);
            if (!selectedVals.includes(strVal)) return false;
        }

        return true;
    });

    filteredEquipments.forEach((eq, idx) => {
        const eqNotes = equipmentNotesMap[eq.id] || [];
        const noteClass = eqNotes.length > 0 ? 'has-note-triangle' : '';
        const noteTitle =
            eqNotes.length > 0
                ? `${eqNotes.length} Note(s) — Right-click to view/add`
                : 'Right-click to view or add notes';
        let tr = `<tr>
      <td><b>${idx + 1}</b></td>
      <td class="${noteClass}" oncontextmenu="openPlateNotesModal(event, ${eq.id}, '${(eq.plate_no || '').replace(/'/g, "\\'")}')" style="cursor:context-menu;" title="${noteTitle}"><b>${eq.plate_no}</b></td>
      <td>${formatPurchaseDate(eq.purchase_date)}</td>
      <td>${fmt(eq.purchase_cost)}</td>
      <td style="color: #b91c1c; font-weight: bold;">${fmt(eq.remaining_purchase_cost)}</td>`;
        let carryGL = 0;
        let totRev = 0,
            totCost = 0,
            totQcCost = 0,
            totKafil = 0;
        for (let m = 1; m <= 12; m++) {
            const l = rawMonthlyLogs.find((x) => x.equipment_id === eq.id && x.month === m) || {};
            const maint = Number(l.maintenance_cost || 0),
                basic = Number(l.basic_salary || 0),
                ot = Number(l.overtime || 0),
                allowance = Number(l.allowance || 0),
                penalty = Number(l.penalty || 0),
                santook = Number(l.santook_rent || 0),
                rev = Number(l.op_revenue || 0),
                ins = Number(l.insurance || 0),
                debit = Number(l.debit || 0),
                pwas = Number(l.pwas || 0),
                other_exp = Number(l.other_expense || 0),
                qcCost = Number(l.qc_cost || 0);
            const netSal = basic + ot + allowance - penalty;

            // 🟢 1. Company Name & Site Name കണ്ടെത്തുന്നു
            const eqPlateClean = (eq.plate_no || '').trim().toUpperCase();
            const compObj = (companyMappingData[eqPlateClean] && companyMappingData[eqPlateClean][m]) || {};
            const compName = typeof compObj === 'object' ? compObj.company || 'Not Work' : compObj || 'Not Work';
            const siteName = typeof compObj === 'object' ? compObj.site || '' : '';

            // 🟢 2. Kafil % Intelligence:
            let kafilPctVal = 0;
            if (l.kafil_pct !== null && l.kafil_pct !== undefined) {
                kafilPctVal = Number(l.kafil_pct);
            } else if (Number(l.kafil_comm || 0) > 0) {
                kafilPctVal = 0; // നേരിട്ട് നൽകിയ എമൗണ്ട് ആയതിനാൽ 3% കാണിക്കില്ല
            } else {
                const isSingleNonWe1 = compName !== 'Not Work' && compName !== 'We1' && !compName.includes('&');
                kafilPctVal = isSingleNonWe1 ? 3 : 0;
            }

            let kafil = 0;
            if (kafilPctVal > 0 && rev > 0) {
                kafil = rev * (kafilPctVal / 100);
            } else {
                kafil = Number(l.kafil_comm || 0);
            }

            const owner = Number(l.owner_comm || 0),
                inv = Number(l.investor_comm || 0);
            const opc = netSal + santook + kafil + owner + inv + ins + debit + pwas + other_exp;
            const tCost = maint + opc;
            const qcDiff = qcCost !== 0 ? tCost - qcCost - kafil : 0;
            let gl = 0;
            if (tCost > 0 || rev > 0) gl = rev - tCost;
            let net = 0;
            if (gl !== 0 || carryGL !== 0) net = gl + carryGL;

            const compColor = compName === 'Not Work' ? '#94a3b8' : '#0f172a';
            if (vM.includes(m)) {
                totRev += rev;
                totCost += tCost;
                totQcCost += qcCost;
                totKafil += kafil;
                tr += `
          <td class="editable-cell" data-eq="${eq.id}" data-month="${m}" data-field="maintenance_cost">${fmt(maint)}</td>
          <td class="bg-opc editable-cell" data-eq="${eq.id}" data-month="${m}" data-field="basic_salary">${fmt(basic)}</td>
          <td class="bg-opc editable-cell" data-eq="${eq.id}" data-month="${m}" data-field="overtime">${fmt(ot)}</td>
          <td class="bg-opc editable-cell" data-eq="${eq.id}" data-month="${m}" data-field="allowance">${fmt(allowance)}</td>
          <td class="bg-opc editable-cell" style="color:red;" data-eq="${eq.id}" data-month="${m}" data-field="penalty">${fmt(penalty)}</td>
          <td class="bg-opc">${fmt(netSal)}</td>
          <td class="bg-opc editable-cell" data-eq="${eq.id}" data-month="${m}" data-field="santook_rent">${fmt(santook)}</td>
          <td class="bg-opc" style="font-weight: 600; color: ${compColor}; text-align: center; white-space: nowrap; min-width: 50px;">${compName}</td>
          <td class="bg-opc" style="font-weight: 600; color: #1e293b; text-align: center; white-space: nowrap; min-width: 50px;">${siteName}</td>
          <td class="bg-opc editable-cell" data-eq="${eq.id}" data-month="${m}" data-field="kafil_pct" id="cell_kafil_pct_${eq.id}_${m}">${kafilPctVal > 0 ? kafilPctVal : ''}</td>
          <td class="bg-opc editable-cell" data-eq="${eq.id}" data-month="${m}" data-field="kafil_comm" id="cell_kafil_${eq.id}_${m}">${fmt(kafil, 1)}</td>
          <td class="bg-opc editable-cell" data-eq="${eq.id}" data-month="${m}" data-field="owner_comm">${fmt(owner, 1)}</td>
          <td class="bg-opc editable-cell" data-eq="${eq.id}" data-month="${m}" data-field="investor_comm">${fmt(inv, 1)}</td>
          <td class="bg-opc" data-eq="${eq.id}" data-month="${m}" data-field="insurance" title="Auto-calculated from Insurance Policies">${fmt(ins)}</td>
          <td class="bg-opc editable-cell" data-eq="${eq.id}" data-month="${m}" data-field="debit">${fmt(debit)}</td>
          <td class="bg-opc editable-cell" data-eq="${eq.id}" data-month="${m}" data-field="pwas">${fmt(pwas)}</td>
          <td class="bg-opc editable-cell" data-eq="${eq.id}" data-month="${m}" data-field="other_expense">${fmt(other_exp)}</td>
          <td class="bg-total-cost">${fmt(tCost, 1)}</td>
          <td class="bg-opc editable-cell" data-eq="${eq.id}" data-month="${m}" data-field="qc_cost">${fmt(qcCost)}</td>
          <td class="bg-net" style="${Math.abs(qcDiff) >= 0.01 ? 'background-color: #fee2e2 !important; color: #991b1b;' : `color:${qcDiff < 0 ? 'red' : 'black'};`}">${fmt(qcDiff, 1)}</td>
          <td class="bg-revenue editable-cell" data-eq="${eq.id}" data-month="${m}" data-field="op_revenue"${
              reportRevenueMap[eq.id]?.[m] !== undefined && rev > 0 && Math.abs(rev - reportRevenueMap[eq.id][m]) > 0.01
                  ? ` style="background-color: #fee2e2 !important; color: #991b1b;" title="Mismatch! User: ${fmt(rev, 1)} | Report Net Inv Amt: ${fmt(reportRevenueMap[eq.id][m], 1)}"`
                  : ''
          }><b>${fmt(rev, 1)}</b></td>
          <td class="bg-gl" style="color:${gl < 0 ? 'red' : 'green'};">${fmt(gl, 1)}</td>
          <td>${fmt(carryGL, 1)}</td>
          <td class="bg-net" style="color:${net < 0 ? 'red' : 'black'};">${fmt(net, 1)}</td>`;
            }
            carryGL = net;
        }
        if (showTotalsColumns) {
            const totGl = totRev > 0 || totCost > 0 ? totRev - totCost : 0;
            const totCostNoKafil = totCost - totKafil;
            const totDiff =
                totQcCost !== 0 && Math.abs(totCostNoKafil - totQcCost) >= 0.01
                    ? totCostNoKafil - totQcCost
                    : 0;
            const gapTd = `<td style="min-width:45px; width:45px; background:#f8fafc; border-top:none !important; border-bottom:none !important; padding:0;"></td>`;
            tr += `
              ${gapTd}
              <td class="bg-revenue" style="font-weight:bold;">${fmt(totRev, 1)}</td>
              <td class="bg-total-cost" style="font-weight:bold;">${fmt(totCost, 1)}</td>
              <td class="bg-gl" style="font-weight:bold; color:${totGl < 0 ? 'red' : 'green'};">${totRev > 0 || totCost > 0 ? fmt(totGl, 1) : ''}</td>
              ${gapTd}
              <td class="bg-total-cost" style="font-weight:bold;">${fmt(totCostNoKafil, 1)}</td>
              <td class="bg-opc" style="font-weight:bold;">${fmt(totQcCost, 1)}</td>
              <td class="bg-net" style="font-weight:bold; ${totDiff !== 0 ? 'background-color: #fee2e2 !important; color: #991b1b;' : ''}">${totDiff !== 0 ? fmt(totDiff, 1) : ''}</td>
              ${gapTd}
              <td class="bg-opc" style="font-weight:bold;">${fmt(totKafil, 1)}</td>`;
        }
        body.innerHTML += tr + `</tr>`;
    });

    if (isEditMode) {
        applyInlineEditStateToRenderedCells();
    }

    const attachHeaderContextMenu = (elId, columnKey) => {
        const thEl = document.getElementById(elId);
        if (thEl) {
            thEl.oncontextmenu = (e) => {
                e.preventDefault();
                e.stopPropagation();
                openColumnFilterMenu(columnKey, e.clientX, e.clientY);
            };
        }
    };

    attachHeaderContextMenu('thPlateNo', 'plate_no');
    attachHeaderContextMenu('thPurchaseDate', 'purchase_date');
    attachHeaderContextMenu('thRemainingCost', 'remaining_purchase_cost');

    // Attach context menu to all monthly columns
    document.querySelectorAll('.col-filter-th').forEach((th) => {
        const colKey = th.getAttribute('data-col');
        if (colKey) {
            th.oncontextmenu = (e) => {
                e.preventDefault();
                e.stopPropagation();
                openColumnFilterMenu(colKey, e.clientX, e.clientY);
            };
        }
    });
}

function getEquipmentColumnValue(eq, colKey) {
    if (colKey === 'plate_no') return (eq.plate_no || '').toString().trim();
    if (colKey === 'purchase_date') return formatPurchaseDate(eq.purchase_date);
    if (colKey === 'remaining_purchase_cost')
        return eq.remaining_purchase_cost !== null && eq.remaining_purchase_cost !== undefined
            ? String(eq.remaining_purchase_cost)
            : '';

    const parts = colKey.split('_');
    const field = parts[0];
    const targetMonth = parseInt(parts[1]);

    let carryGL = 0;
    for (let m = 1; m <= 12; m++) {
        const l = rawMonthlyLogs.find((x) => x.equipment_id === eq.id && x.month === m) || {};
        const maint = Number(l.maintenance_cost || 0),
            basic = Number(l.basic_salary || 0),
            ot = Number(l.overtime || 0),
            allowance = Number(l.allowance || 0),
            penalty = Number(l.penalty || 0),
            santook = Number(l.santook_rent || 0),
            rev = Number(l.op_revenue || 0),
            ins = Number(l.insurance || 0),
            debit = Number(l.debit || 0),
            pwas = Number(l.pwas || 0),
            other_exp = Number(l.other_expense || 0);

        const netSal = basic + ot + allowance - penalty;
        const eqPlateClean = (eq.plate_no || '').trim().toUpperCase();
        const compObj = (companyMappingData[eqPlateClean] && companyMappingData[eqPlateClean][m]) || {};
        const currentComp = typeof compObj === 'object' ? compObj.company || 'Not Work' : compObj || 'Not Work';
        const currentSite = typeof compObj === 'object' ? compObj.site || '' : '';

        let pctVal = 0;
        if (l.kafil_pct !== null && l.kafil_pct !== undefined) {
            pctVal = Number(l.kafil_pct);
        } else if (Number(l.kafil_comm || 0) > 0) {
            pctVal = 0;
        } else {
            const isSingleNonWe1 = currentComp !== 'Not Work' && currentComp !== 'We1' && !currentComp.includes('&');
            pctVal = isSingleNonWe1 ? 3 : 0;
        }

        const kafil = pctVal > 0 && rev > 0 ? rev * (pctVal / 100) : Number(l.kafil_comm || 0);
        const owner = Number(l.owner_comm || 0);
        const inv = Number(l.investor_comm || 0);
        const opc = netSal + santook + kafil + owner + inv + ins + debit + pwas + other_exp;
        const tCost = maint + opc;

        let gl = tCost > 0 || rev > 0 ? rev - tCost : 0;
        let net = gl !== 0 || carryGL !== 0 ? gl + carryGL : 0;
        let prv = carryGL;

        if (m === targetMonth) {
            const eqPlateClean = (eq.plate_no || '').trim().toUpperCase();
            const compObj = (companyMappingData[eqPlateClean] && companyMappingData[eqPlateClean][m]) || {};
            const currentComp = typeof compObj === 'object' ? compObj.company || 'Not Work' : compObj || 'Not Work';
            const currentSite = typeof compObj === 'object' ? compObj.site || '' : '';

            let pctVal = 0;
            if (l.kafil_pct !== null && l.kafil_pct !== undefined) {
                pctVal = Number(l.kafil_pct);
            } else if (Number(l.kafil_comm || 0) > 0) {
                pctVal = 0;
            } else {
                const isSingleNonWe1 =
                    currentComp !== 'Not Work' && currentComp !== 'We1' && !currentComp.includes('&');
                pctVal = isSingleNonWe1 ? 3 : 0;
            }

            const vMap = {
                company: currentComp,
                site: currentSite,
                maint: maint,
                basic: basic,
                ot: ot,
                allowance: allowance,
                penalty: penalty,
                netSal: netSal,
                santook: santook,
                kafilpct: pctVal,
                kafil: Number(kafil.toFixed(2)),
                owner: Number(owner.toFixed(2)),
                inv: Number(inv.toFixed(2)),
                ins: ins,
                debit: debit,
                pwas: pwas,
                other: other_exp,
                tcost: Number(tCost.toFixed(2)),
                qccost: Number(l.qc_cost || 0),
                qcdiff: Number(l.qc_cost || 0) !== 0 ? Number((tCost - Number(l.qc_cost || 0) - kafil).toFixed(2)) : 0,
                rev: rev,
                gl: Number(gl.toFixed(2)),
                prv: Number(prv.toFixed(2)),
                net: Number(net.toFixed(2)),
            };
            const numVal = vMap[field];
            return numVal === 0 || numVal === undefined ? '' : String(numVal);
        }
        carryGL = net;
    }
    return '';
}

function sortPlateNo(dir) {
    currentSort = { column: 'plate_no', direction: dir };
    closePlateFilterMenu();
    renderTable();
}

function openColumnFilterMenu(columnKey, x, y) {
    currentFilterColumn = columnKey;
    const menu = document.getElementById('plateNoFilterMenu');
    if (!menu) return;

    // Plate No ആണെങ്കിൽ മാത്രം A-Z, Z-A സെക്ഷനും Copy ബട്ടണും കാണിക്കുക
    const sortSec = document.getElementById('plateSortSection');
    if (sortSec) {
        sortSec.style.display = columnKey === 'plate_no' ? 'flex' : 'none';
    }

    const copyBtn = document.getElementById('btnCopyPlateList');
    if (copyBtn) {
        copyBtn.style.display = columnKey === 'plate_no' ? 'inline-block' : 'none';
    }

    const baseTitleMap = {
        plate_no: 'Plate No',
        purchase_date: 'Date of Purchase',
        remaining_purchase_cost: 'Remaining Purchase Cost',
        company: 'Company',
        site: 'Site Name',
        kafilpct: 'Kafil %',
        maint: 'Maint Cost',
        basic: 'Basic Salary',
        ot: 'Over Time',
        allowance: 'Allowance',
        penalty: 'Penalty',
        netSal: 'Net Salary',
        santook: 'Santook Rent',
        kafil: 'Kafil Comm',
        owner: 'Owner Comm',
        inv: 'Investor Comm',
        ins: 'Insurance',
        debit: 'Debit Note',
        pwas: 'PWAS',
        other: 'Other Exp',
        tcost: 'Total Cost',
        qccost: 'QC Cost',
        qcdiff: 'Difference',
        rev: 'OP Revenue',
        gl: 'Gain / Loss',
        prv: 'Prv Month',
        net: 'Net OP G/L',
    };

    let title = baseTitleMap[columnKey];
    if (!title && columnKey.includes('_')) {
        const [f, m] = columnKey.split('_');
        const mName = monthNames[parseInt(m) - 1] || '';
        title = `${baseTitleMap[f] || f} (${mName})`;
    }

    const headerTitle = menu.querySelector('.excel-filter-header span');
    if (headerTitle) headerTitle.innerText = `Filter: ${title || columnKey}`;

    const searchInput = document.getElementById('plateFilterSearch');
    if (searchInput) searchInput.value = '';

    populateColumnFilterItems(columnKey);

    menu.style.display = 'block';
    const menuWidth = 240;
    const menuHeight = 320;
    const posX = x + menuWidth > window.innerWidth ? window.innerWidth - menuWidth - 10 : x;
    const posY = y + menuHeight > window.innerHeight ? window.innerHeight - menuHeight - 10 : y;

    menu.style.left = `${posX}px`;
    menu.style.top = `${posY}px`;
}

function closePlateFilterMenu() {
    const menu = document.getElementById('plateNoFilterMenu');
    if (menu) menu.style.display = 'none';
}

function populateColumnFilterItems(columnKey) {
    const list = document.getElementById('plateFilterList');
    if (!list) return;

    const searchTerm = (document.getElementById('searchPlateNo')?.value || '').trim().toLowerCase();

    const contextEquipments = rawEquipments.filter((eq) => {
        const pNo = (eq.plate_no || '').toString().trim();
        if (searchTerm && !pNo.toLowerCase().includes(searchTerm)) return false;

        for (const [fCol, selectedVals] of Object.entries(activeColumnFilters)) {
            if (selectedVals === null || selectedVals === undefined || fCol === columnKey) continue;
            const v = getEquipmentColumnValue(eq, fCol);
            const strV = v === '' || v === null || v === undefined ? '__BLANK__' : String(v);
            if (!selectedVals.includes(strV)) return false;
        }
        return true;
    });

    const valueSet = new Set();
    let hasBlank = false;

    contextEquipments.forEach((eq) => {
        let val = getEquipmentColumnValue(eq, columnKey);

        if (val === '' || val === null || val === undefined) {
            hasBlank = true;
        } else {
            valueSet.add(val);
        }
    });

    let sortedValues = [];
    if (columnKey === 'plate_no' || columnKey === 'purchase_date') {
        sortedValues = Array.from(valueSet).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    } else {
        sortedValues = Array.from(valueSet).sort((a, b) => Number(a) - Number(b));
    }

    const selectedList = activeColumnFilters[columnKey] !== undefined ? activeColumnFilters[columnKey] : null;

    let html = `
    <li>
      <input type="checkbox" id="plateFilterSelectAll" onchange="toggleSelectAllPlates(this)" checked />
      <label for="plateFilterSelectAll"><b>(Select All)</b></label>
    </li>
  `;

    if (hasBlank) {
        const isChecked = selectedList === null || selectedList.includes('__BLANK__');
        html += `
      <li class="plate-filter-item" data-text="(blanks)">
        <input type="checkbox" class="plate-chk" value="__BLANK__" id="filter_blank" ${isChecked ? 'checked' : ''} onchange="onSinglePlateCheckChange()" />
        <label for="filter_blank">(Blanks)</label>
      </li>
    `;
    }

    sortedValues.forEach((itemVal, i) => {
        const isChecked = selectedList === null || selectedList.includes(itemVal);
        html += `
      <li class="plate-filter-item" data-text="${String(itemVal).toLowerCase()}">
        <input type="checkbox" class="plate-chk" value="${itemVal}" id="filter_item_${i}" ${isChecked ? 'checked' : ''} onchange="onSinglePlateCheckChange()" />
        <label for="filter_item_${i}">${itemVal}</label>
      </li>
    `;
    });

    list.innerHTML = html;
    syncSelectAllPlateState();
}

function searchPlateFilterItems() {
    const q = document.getElementById('plateFilterSearch').value.trim().toLowerCase();
    document.querySelectorAll('.plate-filter-item').forEach((li) => {
        const txt = li.getAttribute('data-text') || '';
        li.style.display = txt.includes(q) ? 'flex' : 'none';
    });
}

function toggleSelectAllPlates(master) {
    const visibleItems = Array.from(document.querySelectorAll('.plate-filter-item')).filter(
        (li) => li.style.display !== 'none',
    );
    visibleItems.forEach((li) => {
        const chk = li.querySelector('.plate-chk');
        if (chk) chk.checked = master.checked;
    });
}

function onSinglePlateCheckChange() {
    syncSelectAllPlateState();
}

function syncSelectAllPlateState() {
    const chks = Array.from(document.querySelectorAll('.plate-chk'));
    const master = document.getElementById('plateFilterSelectAll');
    if (!master) return;
    master.checked = chks.length > 0 && chks.every((c) => c.checked);
}

function applyPlateFilter() {
    if (!currentFilterColumn) return;
    const chks = Array.from(document.querySelectorAll('.plate-chk'));
    const checkedVals = chks.filter((c) => c.checked).map((c) => c.value);

    if (checkedVals.length === chks.length) {
        activeColumnFilters[currentFilterColumn] = null;
    } else {
        activeColumnFilters[currentFilterColumn] = checkedVals;
    }

    closePlateFilterMenu();
    renderTable();
}

function clearPlateFilter() {
    if (!currentFilterColumn) return;
    activeColumnFilters[currentFilterColumn] = null;
    closePlateFilterMenu();
    renderTable();
}

function copyVisiblePlates() {
    // നിലവിൽ ടേബിൾ ബോഡിയിൽ കാണുന്ന rows-ൽ നിന്നുള്ള Plate No (രണ്ടാമത്തെ കോളം) എടുക്കുന്നു
    const rows = document.querySelectorAll('#tableBody tr');
    const plates = [];

    rows.forEach((tr) => {
        const el = tr.querySelector('td:nth-child(2) b') || tr.querySelector('td:nth-child(2)');
        if (el) {
            const val = el.innerText.trim();
            if (val) plates.push(val);
        }
    });

    if (plates.length === 0) {
        showToast('No plate numbers to copy!', 'error');
        return;
    }

    const textToCopy = plates.join('\n');
    navigator.clipboard
        .writeText(textToCopy)
        .then(() => {
            showToast(`Copied ${plates.length} Plate No(s)!`, 'success');
            closePlateFilterMenu();
        })
        .catch((err) => {
            console.error('Copy error:', err);
            showToast('Failed to copy plates.', 'error');
        });
}

function applyInlineEditStateToRenderedCells() {
    const cells = document.querySelectorAll('.editable-cell');
    const y = Number(document.getElementById('filterYear').value);

    cells.forEach((cell) => {
        cell.setAttribute('contenteditable', 'true');
        cell.style.backgroundColor = '#fffbcc';
        cell.style.outline = '1px solid #f39c12';

        const eqId = cell.getAttribute('data-eq');
        const month = cell.getAttribute('data-month');
        const field = cell.getAttribute('data-field');
        const key = `${eqId}_${month}_${field}`;

        // 🟢 FIX 1: innerText-ന് പകരം textContent ഉപയോഗിക്കുന്നു (Stops Layout Thrashing & Freezing)
        if (!cell.hasAttribute('data-initialValue')) {
            cell.setAttribute('data-initialValue', cell.textContent.trim());
        }

        if (unsavedInlineChanges[key] !== undefined) {
            cell.textContent = unsavedInlineChanges[key].value === 0 ? '' : unsavedInlineChanges[key].value;
            cell.classList.add('dirty-cell');
        }

        cell.oninput = () => {
            const currentText = cell.textContent.trim();
            const initialText = cell.getAttribute('data-initialValue') || '';

            if (currentText !== initialText) {
                cell.classList.add('dirty-cell');
                const parsedVal = currentText === '' || isNaN(parseFloat(currentText)) ? 0 : parseFloat(currentText);
                unsavedInlineChanges[key] = {
                    equipment_id: Number(eqId),
                    year: y,
                    month: Number(month),
                    field: field,
                    value: parsedVal,
                };

                // OP Revenue അല്ലെങ്കിൽ Kafil % മാറ്റുമ്പോൾ Kafil Commission തനിയെ recalculate ചെയ്യുക
                // 1. User Kafil Commission amount direct feed cheythal -> % auto blank & 0 aavunnu
                if (field === 'kafil_comm') {
                    const pctCell = document.getElementById(`cell_kafil_pct_${eqId}_${month}`);
                    if (pctCell) {
                        pctCell.textContent = ''; // UI-il percentage blank aakkunnu
                    }
                    const pctKey = `${eqId}_${month}_kafil_pct`;
                    unsavedInlineChanges[pctKey] = {
                        equipment_id: Number(eqId),
                        year: y,
                        month: Number(month),
                        field: 'kafil_pct',
                        value: 0, // DB-il percentage 0 aayi save aavunnu
                    };
                }

                // 2. User Percentage (%) blank aakkiyal -> commission athupole nilanilkkanam
                else if (field === 'kafil_pct') {
                    const pctVal = parseFloat(currentText) || 0;
                    if (pctVal === 0) {
                        // Percentage remove cheythu, so override 0 save aavunnu
                        unsavedInlineChanges[key] = {
                            equipment_id: Number(eqId),
                            year: y,
                            month: Number(month),
                            field: 'kafil_pct',
                            value: 0,
                        };
                    } else {
                        // Puthiya percentage koduthaal revenue vechu calculate cheyyunnu
                        const revCell = document.querySelector(
                            `.editable-cell[data-eq="${eqId}"][data-month="${month}"][data-field="op_revenue"]`,
                        );
                        const commCell = document.getElementById(`cell_kafil_${eqId}_${month}`);
                        const cRev = revCell ? parseFloat(revCell.textContent.trim()) || 0 : 0;
                        const calculatedComm = cRev > 0 ? Number(((cRev * pctVal) / 100).toFixed(2)) : 0;

                        if (commCell) commCell.textContent = calculatedComm > 0 ? calculatedComm.toFixed(2) : '';
                        const commKey = `${eqId}_${month}_kafil_comm`;
                        unsavedInlineChanges[commKey] = {
                            equipment_id: Number(eqId),
                            year: y,
                            month: Number(month),
                            field: 'kafil_comm',
                            value: calculatedComm,
                        };
                    }
                }

                // 3. OP Revenue maarumbol (percentage 0 allathe undenkil mathram commission maarrunnu)
                else if (field === 'op_revenue') {
                    const pctCell = document.getElementById(`cell_kafil_pct_${eqId}_${month}`);
                    const commCell = document.getElementById(`cell_kafil_${eqId}_${month}`);
                    const cPct = pctCell ? parseFloat(pctCell.textContent.trim()) || 0 : 0;
                    const cRev = parseFloat(currentText) || 0;

                    if (cPct > 0) {
                        const calculatedComm = cRev > 0 ? Number(((cRev * cPct) / 100).toFixed(2)) : 0;
                        if (commCell) commCell.textContent = calculatedComm > 0 ? calculatedComm.toFixed(2) : '';
                        const commKey = `${eqId}_${month}_kafil_comm`;
                        unsavedInlineChanges[commKey] = {
                            equipment_id: Number(eqId),
                            year: y,
                            month: Number(month),
                            field: 'kafil_comm',
                            value: calculatedComm,
                        };
                    }
                }
            } else {
                cell.classList.remove('dirty-cell');
                delete unsavedInlineChanges[key];
            }
        };
    });
}

let isEditMode = false;
let unsavedInlineChanges = {};

function toggleEditMode() {
    const btn = document.getElementById('btnEditInline');

    if (!isEditMode) {
        isEditMode = true;
        unsavedInlineChanges = {};
        btn.innerHTML = '💾 Save Data';
        btn.style.background = '#27ae60';
        applyInlineEditStateToRenderedCells();
    } else {
        saveInlineData();
    }
}

async function saveInlineData() {
    const updates = Object.values(unsavedInlineChanges);

    if (updates.length === 0) {
        isEditMode = false;
        const btn = document.getElementById('btnEditInline');
        if (btn) {
            btn.innerHTML = '✏️ Edit All Data';
            btn.style.background = '#8e44ad';
        }

        document.querySelectorAll('.editable-cell').forEach((cell) => {
            cell.removeAttribute('contenteditable');
            cell.removeAttribute('data-initialValue'); // 🟢 ആട്രിബ്യൂട്ട് ക്ലിയർ ചെയ്യുന്നു
            cell.classList.remove('dirty-cell');
            cell.style.backgroundColor = '';
            cell.style.outline = '';
            cell.oninput = null;
        });
        showToast('No changes detected to save.', 'success');
        return;
    }

    try {
        const res = await fetch('/py/own-equipment/cell-level-save', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ updates }),
        });

        const result = await res.json();
        if (res.ok && result.success) {
            isEditMode = false;
            unsavedInlineChanges = {};
            const btn = document.getElementById('btnEditInline');
            if (btn) {
                btn.innerHTML = '✏️ Edit All Data';
                btn.style.background = '#8e44ad';
            }

            document.querySelectorAll('.editable-cell').forEach((cell) => {
                cell.removeAttribute('contenteditable');
                cell.removeAttribute('data-initialValue'); // 🟢 ആട്രിബ്യൂട്ട് ക്ലിയർ ചെയ്യുന്നു
                cell.classList.remove('dirty-cell');
                cell.style.backgroundColor = '';
                cell.style.outline = '';
                cell.oninput = null;
            });

            await loadDashboardData();
            showToast('All changes successfully updated..!', 'success');
        } else {
            showToast('Save failed: ' + (result.detail || result.message || 'Unknown error'), 'error');
        }
    } catch (err) {
        console.error('Inline Save Error:', err);
        showToast('Error communicating with Server.', 'error');
    }
}
function populateEquipmentDropdown() {
    const select = document.getElementById('inputEquipmentId');
    const currentVal = select.value;
    select.innerHTML = rawEquipments.map((e) => `<option value="${e.id}">${e.plate_no}</option>`).join('');
    if (currentVal) select.value = currentVal;
}
function resetEquipmentForm() {
    document.getElementById('eqPlateNo').value = '';
    document.getElementById('eqPurchaseDate').value = '';
    document.getElementById('eqPurchaseCost').value = '0';
    document.getElementById('eqRemainingCost').value = '0';
}

function openEquipmentModal() {
    resetEquipmentForm();
    document.getElementById('equipmentModal').style.display = 'flex';
    document.getElementById('eqPlateNo').focus();
}

function openDataModal() {
    document.getElementById('dataModal').style.display = 'flex';
    populateModalFields();
}

function closeModal(id) {
    document.getElementById(id).style.display = 'none';
}

async function saveEquipment(isNext = false) {
    const plateNo = document.getElementById('eqPlateNo').value.trim();
    if (!plateNo) {
        showToast('Please enter Plate No!', 'error');
        return;
    }

    const d = {
        plate_no: plateNo,
        purchase_date: document.getElementById('eqPurchaseDate').value,
        purchase_cost: document.getElementById('eqPurchaseCost').value,
        remaining_purchase_cost: document.getElementById('eqRemainingCost').value || 0,
    };

    try {
        const res = await fetch('/api/own-equipment/tracker/add-equipment', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(d),
        });

        if (res.ok) {
            await loadDashboardData();
            showToast('Equipment added successfully!', 'success');

            if (isNext) {
                resetEquipmentForm();
                document.getElementById('eqPlateNo').focus();
            } else {
                closeModal('equipmentModal');
            }
        } else {
            showToast('Failed to add equipment.', 'error');
        }
    } catch (err) {
        console.error(err);
        showToast('Server error while adding equipment.', 'error');
    }
}

// 🟢 OPEN EDIT COST MODAL
function openEditCostModal() {
    const select = document.getElementById('editCostEqId');
    select.innerHTML = rawEquipments.map((e) => `<option value="${e.id}">${e.plate_no}</option>`).join('');
    populateEditCostFields();
    document.getElementById('editCostModal').style.display = 'flex';
}

// 🟢 POPULATE SELECTED EQUIPMENT VALUES
function populateEditCostFields() {
    const eqId = Number(document.getElementById('editCostEqId').value);
    const eq = rawEquipments.find((x) => x.id === eqId);
    if (eq) {
        document.getElementById('editCostDate').value = eq.purchase_date ? String(eq.purchase_date).slice(0, 10) : '';
        document.getElementById('editCostPaid').value = eq.purchase_cost || 0;
        document.getElementById('editCostRemaining').value = eq.remaining_purchase_cost || 0;
    }
}

// 🟢 TOAST NOTIFICATION HELPER FUNCTION
function showToast(message, type = 'success') {
    const container = document.getElementById('toast-container');
    if (!container) return;

    const toast = document.createElement('div');
    toast.className = `toast ${type}`;
    toast.innerHTML = `<span>${type === 'success' ? '✅ ' : '❌ '} ${message}</span>`;

    container.appendChild(toast);

    // Trigger animation
    setTimeout(() => toast.classList.add('show'), 10);

    // Remove toast after 3 seconds
    setTimeout(() => {
        toast.classList.remove('show');
        setTimeout(() => toast.remove(), 300);
    }, 3000);
}

// 🟢 SAVE EDITED PURCHASE COST TO DATABASE (WITH TOAST)
async function saveEditedCost(isNext = false) {
    const select = document.getElementById('editCostEqId');
    const eqId = Number(select.value);
    const pDate = document.getElementById('editCostDate').value || null;
    const paid = parseFloat(document.getElementById('editCostPaid').value) || 0;
    const remaining = parseFloat(document.getElementById('editCostRemaining').value) || 0;

    try {
        const res = await fetch('/api/own-equipment/tracker/edit-equipment', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                id: eqId,
                purchase_date: pDate,
                purchase_cost: paid,
                remaining_purchase_cost: remaining,
            }),
        });
        const data = await res.json();
        if (res.ok && data.success) {
            await loadDashboardData();
            showToast('Purchase Cost updated successfully!', 'success');

            if (isNext) {
                if (select.selectedIndex < select.options.length - 1) {
                    select.selectedIndex += 1;
                    populateEditCostFields();
                } else {
                    showToast('This was the last equipment in the list.', 'success');
                    closeModal('editCostModal');
                }
            } else {
                closeModal('editCostModal');
            }
        } else {
            showToast('Failed to update: ' + (data.message || 'Unknown error'), 'error');
        }
    } catch (err) {
        console.error('Edit Cost Error:', err);
        showToast('Error updating equipment cost.', 'error');
    }
}

// സേവ് ചെയ്യാൻ മാത്രമുള്ള ഒരു കോമൺ ഫംഗ്ഷൻ
async function postLogData() {
    const eqId = Number(document.getElementById('inputEquipmentId').value);
    const y = Number(document.getElementById('inputYear').value);
    const m = Number(document.getElementById('inputMonth').value);
    const kafilAmountVal = document.getElementById('inputKafil').value.trim();
    const rev = Number(document.getElementById('inputRevenue').value) || 0;

    // Existing log & company mapping nokki % calculate cheyyunnu
    const existingLog = rawMonthlyLogs.find((x) => x.equipment_id === eqId && x.year === y && x.month === m) || {};
    const eqPlateClean = (rawEquipments.find((e) => e.id === eqId)?.plate_no || '').trim().toUpperCase();
    const compObj = (companyMappingData[eqPlateClean] && companyMappingData[eqPlateClean][m]) || {};
    const compName = typeof compObj === 'object' ? compObj.company || 'Not Work' : compObj || 'Not Work';

    let finalKafilComm = 0;
    let finalKafilPct = null;

    if (kafilAmountVal !== '' && Number(kafilAmountVal) > 0) {
        finalKafilComm = Number(kafilAmountVal);
        finalKafilPct = 0;
    } else {
        let kafilPctVal = 0;
        if (
            existingLog.kafil_pct !== null &&
            existingLog.kafil_pct !== undefined &&
            Number(existingLog.kafil_pct) > 0
        ) {
            kafilPctVal = Number(existingLog.kafil_pct);
        } else {
            const isSingleNonWe1 = compName !== 'Not Work' && compName !== 'We1' && !compName.includes('&');
            kafilPctVal = isSingleNonWe1 ? 3 : 0;
        }

        finalKafilPct = kafilPctVal;
        if (kafilPctVal > 0 && rev > 0) {
            finalKafilComm = Number(((rev * kafilPctVal) / 100).toFixed(2));
        } else {
            finalKafilComm = 0;
        }
    }

    const d = {
        equipment_id: eqId,
        year: y,
        month: m,
        maintenance_cost: document.getElementById('inputMaint').value,
        basic_salary: document.getElementById('inputBasicSalary').value,
        overtime: document.getElementById('inputOT').value,
        allowance: document.getElementById('inputAllowance') ? document.getElementById('inputAllowance').value : 0,
        penalty: document.getElementById('inputPenalty').value,
        santook_rent: document.getElementById('inputSantook').value,
        kafil_comm: finalKafilComm,
        kafil_pct: finalKafilPct,
        owner_comm: document.getElementById('inputOwner').value,
        investor_comm: document.getElementById('inputInvestor').value,
        debit: document.getElementById('inputDebit').value,
        pwas: document.getElementById('inputPwas').value,
        other_expense: document.getElementById('inputOtherExpense').value,
        op_revenue: rev,
    };
    const res = await fetch('/api/own-equipment/tracker/save-log', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(d),
    });
    return res.ok;
}

// 1. Save & Close Button Logic
async function saveMonthlyData() {
    const success = await postLogData();
    if (success) {
        closeModal('dataModal');
        loadDashboardData();
        showToast('Monthly data saved successfully!', 'success');
    } else {
        showToast('Failed to save data.', 'error');
    }
}

// 2. Save & Next Button Logic (പുതിയ വണ്ടിയിലേക്ക് തനിയെ പോകും)
async function saveAndAddNew() {
    const success = await postLogData();
    if (success) {
        const eqSelect = document.getElementById('inputEquipmentId');
        const currIndex = eqSelect.selectedIndex;
        let nextVal = eqSelect.value;

        if (currIndex < eqSelect.options.length - 1) {
            nextVal = eqSelect.options[currIndex + 1].value;
            showToast('Data saved. Moving to next equipment.', 'success');
        } else {
            showToast('Saved! This was the last equipment in the list.', 'success');
        }

        await loadDashboardData();

        eqSelect.value = nextVal;
        populateModalFields();
    } else {
        showToast('Failed to save data.', 'error');
    }
}

function formatPurchaseDate(d) {
    if (!d) return '';
    const x = new Date(d);
    if (isNaN(x.getTime())) return '';
    const day = String(x.getDate()).padStart(2, '0');
    return `${day}-${monthNames[x.getMonth()]}-${x.getFullYear().toString().slice(-2)}`;
}
function exportToExcel() {
    const curY = Number(document.getElementById('filterYear').value) || new Date().getFullYear();
    const sYearInp = document.getElementById('dashExpStartYear');
    const eYearInp = document.getElementById('dashExpEndYear');
    const sMonthSel = document.getElementById('dashExpStartMonth');
    const eMonthSel = document.getElementById('dashExpEndMonth');
    if (sYearInp) sYearInp.value = curY;
    if (eYearInp) eYearInp.value = curY;
    if (sMonthSel) sMonthSel.value = '1';
    if (eMonthSel) eMonthSel.value = '12';

    const curUiRadio = document.querySelector('input[name="dashExportOption"][value="current_ui"]');
    if (curUiRadio) curUiRadio.checked = true;
    const nonKafilChk = document.getElementById('chkIncludeNonKafil');
    if (nonKafilChk) nonKafilChk.checked = false;
    toggleDashExportPeriod(false);

    document.getElementById('exportModal').style.display = 'flex';
}

function toggleDashExportPeriod(show) {
    const box = document.getElementById('dashPeriodBox');
    if (box) box.style.display = show ? 'block' : 'none';
}

function confirmDashboardExport() {
    const type = document.querySelector('input[name="dashExportOption"]:checked')?.value || 'current_ui';
    const y = document.getElementById('filterYear').value;
    const includeNonKafil = document.getElementById('chkIncludeNonKafil')?.checked ? '1' : '0';

    if (type === 'batch') {
        closeModal('exportModal');
        window.location.href = window.ownEquipmentSession.eqAuthExportUrl(
            `/api/own-equipment/tracker/export-excel?type=batch&include_non_kafil=${includeNonKafil}`,
        );
        return;
    }

    if (type === 'period') {
        const sy = Number(document.getElementById('dashExpStartYear').value);
        const sm = Number(document.getElementById('dashExpStartMonth').value);
        const ey = Number(document.getElementById('dashExpEndYear').value);
        const em = Number(document.getElementById('dashExpEndMonth').value);

        if (!sy || !sm || !ey || !em || sy * 100 + sm > ey * 100 + em) {
            showToast('Please select a valid Start and End period!', 'error');
            return;
        }
        closeModal('exportModal');
        window.location.href = window.ownEquipmentSession.eqAuthExportUrl(
            `/api/own-equipment/tracker/export-excel?type=period&start_year=${sy}&start_month=${sm}&end_year=${ey}&end_month=${em}&include_non_kafil=${includeNonKafil}`,
        );
        return;
    }

    let vM = Array.from(document.querySelectorAll('.month-chk:checked')).map((b) => parseInt(b.value));
    if (vM.length === 0) vM = Array.from({ length: 12 }, (_, i) => i + 1);

    if (type === 'current_ui') {
        const visiblePlates = Array.from(document.querySelectorAll('#tableBody tr'))
            .map((tr) =>
                (tr.querySelector('td:nth-child(2) b') || tr.querySelector('td:nth-child(2)'))?.innerText.trim(),
            )
            .filter(Boolean);
        const params = new URLSearchParams({
            type: 'single',
            year: y,
            months: vM.join(','),
            include_non_kafil: includeNonKafil,
        });
        if (visiblePlates.length > 0 && visiblePlates.length < rawEquipments.length) {
            params.set('plates', visiblePlates.join(','));
        }
        closeModal('exportModal');
        window.location.href = window.ownEquipmentSession.eqAuthExportUrl(
            `/api/own-equipment/tracker/export-excel?${params.toString()}`,
        );
        return;
    }

    closeModal('exportModal');
    window.location.href = window.ownEquipmentSession.eqAuthExportUrl(
        `/api/own-equipment/tracker/export-excel?type=single&year=${y}&months=${vM.join(',')}&include_non_kafil=${includeNonKafil}`,
    );
}

window.onclick = (e) => {
    if (!e.target.matches('.anchor') && !e.target.closest('.dropdown-check-list'))
        document.querySelectorAll('.dropdown-check-list.visible').forEach((el) => el.classList.remove('visible'));
};
function logout() {
    localStorage.removeItem('eq_token');
    localStorage.removeItem('eq_user');
    window.ownEquipmentSession.logout();
}

function populateModalFields() {
    const eqId = document.getElementById('inputEquipmentId').value;
    const y = document.getElementById('inputYear').value;
    const m = document.getElementById('inputMonth').value;

    const log = rawMonthlyLogs.find((x) => x.equipment_id == eqId && x.year == y && x.month == m);

    document.getElementById('inputMaint').value = log && Number(log.maintenance_cost) !== 0 ? log.maintenance_cost : '';
    document.getElementById('inputBasicSalary').value = log && Number(log.basic_salary) !== 0 ? log.basic_salary : '';
    document.getElementById('inputOT').value = log && Number(log.overtime) !== 0 ? log.overtime : '';
    document.getElementById('inputAllowance').value = log && Number(log.allowance) !== 0 ? log.allowance : '';
    document.getElementById('inputPenalty').value = log && Number(log.penalty) !== 0 ? log.penalty : '';
    document.getElementById('inputSantook').value = log && Number(log.santook_rent) !== 0 ? log.santook_rent : '';
    const isManualKafil = log && Number(log.kafil_pct) === 0 && Number(log.kafil_comm) !== 0;
    document.getElementById('inputKafil').value = isManualKafil ? log.kafil_comm : '';
    document.getElementById('inputOwner').value = log && Number(log.owner_comm) !== 0 ? log.owner_comm : '';
    document.getElementById('inputInvestor').value = log && Number(log.investor_comm) !== 0 ? log.investor_comm : '';
    document.getElementById('inputDebit').value = log && Number(log.debit) !== 0 ? log.debit : '';
    document.getElementById('inputPwas').value = log && Number(log.pwas) !== 0 ? log.pwas : '';
    document.getElementById('inputOtherExpense').value =
        log && Number(log.other_expense) !== 0 ? log.other_expense : '';
    document.getElementById('inputRevenue').value = log && Number(log.op_revenue) !== 0 ? log.op_revenue : '';
}

// === Real-time Active Users Tracking Logic ===

let currentActiveUsers = [];

function startActiveUserTracking() {
    const userStr = localStorage.getItem('eq_user');
    let username = 'Unknown User';

    // Extracting username securely
    if (userStr) {
        try {
            const userObj = JSON.parse(userStr);
            username = userObj.name || userObj.username || userStr;
        } catch (e) {
            username = userStr;
        }
    }

    // Ping server every 5 seconds
    setInterval(async () => {
        try {
            const res = await fetch('/api/own-equipment/tracker/active-users', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ user: username }),
            });
            const data = await res.json();
            currentActiveUsers = data.active;
            updateActiveUserBadge();
        } catch (err) {
            console.error('Active user tracking error:', err);
        }
    }, 5000);
}

function updateActiveUserBadge() {
    const badge = document.getElementById('activeUserBadge');
    if (currentActiveUsers.length === 0) {
        badge.style.display = 'none';
    } else if (currentActiveUsers.length === 1) {
        badge.style.display = 'flex';
        badge.innerText = `🟢 Active: ${currentActiveUsers[0]}`;
    } else {
        badge.style.display = 'flex';
        badge.innerText = `🟢  ${currentActiveUsers.length}`;
    }
}

function showActiveUsersModal() {
    if (currentActiveUsers.length <= 1) return; // Open modal only if more than 1 user is active
    const list = document.getElementById('activeUsersList');
    list.innerHTML = currentActiveUsers
        .map(
            (u) =>
                `<li style="padding: 10px; border-bottom: 1px solid rgba(148, 163, 184, 0.22); color: #f8fafc; font-weight: 600;"><span style="color: #22c55e; margin-right: 6px;">●</span> ${u}</li>`,
        )
        .join('');
    document.getElementById('activeUsersModal').style.display = 'flex';
}

// ==========================================
// 💰 REVENUE & QC COST MODAL LOGIC (PLATE GRID + 4x3 MONTH GRID)
// ==========================================

function getSortedEquipmentsForGrid() {
    return [...rawEquipments].sort((a, b) =>
        (a.plate_no || '')
            .toString()
            .trim()
            .localeCompare((b.plate_no || '').toString().trim(), undefined, {
                numeric: true,
                sensitivity: 'base',
            }),
    );
}

function attachMonthGridListeners(inputs) {
    inputs.forEach((input, index) => {
        input.addEventListener('blur', () => applyMathToInput(input));

        input.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                applyMathToInput(input);
                if (inputs[index + 1]) inputs[index + 1].focus();
            } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                applyMathToInput(input);
                if (inputs[index + 4]) inputs[index + 4].focus();
            } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                applyMathToInput(input);
                if (inputs[index - 4]) inputs[index - 4].focus();
            } else if (e.key === 'ArrowRight' && !/[+\-*/]/.test(input.value)) {
                if (inputs[index + 1]) {
                    e.preventDefault();
                    applyMathToInput(input);
                    inputs[index + 1].focus();
                }
            } else if (e.key === 'ArrowLeft' && !/[+\-*/]/.test(input.value)) {
                if (inputs[index - 1]) {
                    e.preventDefault();
                    applyMathToInput(input);
                    inputs[index - 1].focus();
                }
            } else if (e.key === 'Tab') {
                applyMathToInput(input);
            }
        });

        input.addEventListener('paste', (e) => {
            e.preventDefault();
            const pasteData = (e.clipboardData || window.clipboardData).getData('text');
            const rows = pasteData.split(/\r?\n|\t/);
            let currentIndex = index;

            rows.forEach((row) => {
                if (currentIndex < inputs.length) {
                    let cleanVal = row.replace(/[^0-9.-]+/g, '');
                    if (cleanVal !== '' || row.trim() !== '') {
                        inputs[currentIndex].value = cleanVal;
                    }
                    currentIndex++;
                }
            });
        });
    });
}

function openRevenueModal() {
    const sortedEq = getSortedEquipmentsForGrid();
    const grid = document.getElementById('revenuePlateGrid');
    grid.innerHTML = sortedEq
        .map(
            (e) =>
                `<button type="button" class="ins-plate-chip" data-eq-id="${e.id}" onclick="selectRevenuePlate(${e.id}, '${(e.plate_no || '').replace(/'/g, "\\'")}')">${e.plate_no || ''}</button>`,
        )
        .join('');

    document.getElementById('revenueModal').style.display = 'flex';
    if (sortedEq.length > 0) {
        selectRevenuePlate(sortedEq[0].id, sortedEq[0].plate_no || '');
    } else {
        document.getElementById('revenueEqId').value = '';
        document.getElementById('revSelectedPlateBadge').textContent = '';
        document.getElementById('revenueTableBody').innerHTML = '';
    }
}

function selectRevenuePlate(eqId, plateNo) {
    document.getElementById('revenueEqId').value = eqId;
    document.getElementById('revSelectedPlateBadge').textContent = `Selected: ${plateNo}`;
    document.querySelectorAll('#revenuePlateGrid .ins-plate-chip').forEach((btn) => {
        btn.classList.toggle('active', Number(btn.dataset.eqId) === Number(eqId));
    });
    populateRevenueTable();
}

function isMonthBeforePurchase(eqId, year, month) {
    const eq = rawEquipments.find((e) => Number(e.id) === Number(eqId));
    if (!eq || !eq.purchase_date) return false;
    const dStr = String(eq.purchase_date).slice(0, 10);
    const parts = dStr.split('-').map(Number);
    let pYear, pMonth;
    if (parts.length === 3 && !parts.some(isNaN)) {
        pYear = parts[0];
        pMonth = parts[1];
    } else {
        const d = new Date(eq.purchase_date);
        if (isNaN(d.getTime())) return false;
        pYear = d.getFullYear();
        pMonth = d.getMonth() + 1;
    }
    return year * 100 + month < pYear * 100 + pMonth;
}

function populateRevenueTable() {
    const eqId = Number(document.getElementById('revenueEqId').value);
    const y = Number(document.getElementById('filterYear').value);
    const container = document.getElementById('revenueTableBody');

    let html = '';
    for (let m = 1; m <= 12; m++) {
        const log = rawMonthlyLogs.find((x) => x.equipment_id === eqId && x.year === y && x.month === m);
        const rev = log && Number(log.op_revenue) !== 0 ? log.op_revenue : '';
        const isPrePurchase = isMonthBeforePurchase(eqId, y, m);

        html += `
      <div style="background: ${isPrePurchase ? 'rgba(30, 41, 59, 0.32)' : 'rgba(15, 23, 42, 0.55)'}; border: 1px solid ${isPrePurchase ? 'rgba(148, 163, 184, 0.14)' : 'rgba(148, 163, 184, 0.25)'}; border-radius: 10px; padding: 10px; ${isPrePurchase ? 'opacity: 0.42; filter: grayscale(0.8);' : ''}">
        <label style="display: block; font-size: 12px; font-weight: 700; color: ${isPrePurchase ? '#94a3b8' : '#86efac'}; margin-bottom: 6px; text-align: center;">
          ${fullMonthNames[m - 1]} ${y}
        </label>
        <input type="text" inputmode="decimal" id="rev_input_${m}" class="rev-input-cell" data-month="${m}" data-initial="${rev}" value="${rev}" ${isPrePurchase ? 'disabled tabindex="-1"' : ''}
               style="width: 100%; border: 1px solid rgba(148, 163, 184, 0.3); border-radius: 6px; text-align: center; font-weight: bold; font-size: 14px; background: rgba(2, 6, 23, 0.45); color: ${isPrePurchase ? '#94a3b8' : '#f8fafc'}; padding: 8px; outline: none; ${isPrePurchase ? 'cursor: not-allowed;' : ''}" 
               placeholder="${isPrePurchase ? '-' : '0'}" />
      </div>
    `;
    }
    container.innerHTML = html;
    attachMonthGridListeners(document.querySelectorAll('.rev-input-cell'));
}

async function postRevenueData() {
    const eqId = Number(document.getElementById('revenueEqId').value);
    const y = Number(document.getElementById('filterYear').value);
    const inputs = document.querySelectorAll('.rev-input-cell');
    let updates = [];

    inputs.forEach((input) => {
        const currentVal = input.value.trim();
        const initialVal = (input.dataset.initial || '').trim();

        if (currentVal !== initialVal) {
            const monthNum = Number(input.getAttribute('data-month'));
            const parsedRev = evalMathExpr(currentVal);
            const newRev = currentVal === '' ? 0 : parsedRev !== null ? parsedRev : 0;

            updates.push({
                equipment_id: eqId,
                year: y,
                month: monthNum,
                field: 'op_revenue',
                value: newRev,
            });

            const log =
                rawMonthlyLogs.find((x) => x.equipment_id === eqId && x.year === y && x.month === monthNum) || {};
            const eqPlateClean = (rawEquipments.find((e) => e.id === eqId)?.plate_no || '').trim().toUpperCase();
            const compObjRev = (companyMappingData[eqPlateClean] && companyMappingData[eqPlateClean][monthNum]) || {};
            const compName =
                typeof compObjRev === 'object' ? compObjRev.company || 'Not Work' : compObjRev || 'Not Work';

            let kafilPctVal = 0;
            if (log.kafil_pct !== null && log.kafil_pct !== undefined) {
                kafilPctVal = Number(log.kafil_pct);
            } else if (Number(log.kafil_comm || 0) > 0) {
                kafilPctVal = 0;
            } else {
                const isSingleNonWe1 = compName !== 'Not Work' && compName !== 'We1' && !compName.includes('&');
                kafilPctVal = isSingleNonWe1 ? 3 : 0;
            }

            if (kafilPctVal > 0) {
                const calculatedComm = newRev > 0 ? Number(((newRev * kafilPctVal) / 100).toFixed(2)) : 0;
                updates.push({
                    equipment_id: eqId,
                    year: y,
                    month: monthNum,
                    field: 'kafil_comm',
                    value: calculatedComm,
                });
            }
        }
    });

    if (updates.length === 0) return true;

    try {
        const res = await fetch('/py/own-equipment/cell-level-save', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ updates }),
        });
        const result = await res.json();
        return res.ok && result.success;
    } catch (err) {
        console.error('Revenue Save Error:', err);
        return false;
    }
}

async function saveRevenueData() {
    if (await postRevenueData()) {
        closeModal('revenueModal');
        await loadDashboardData();
        showToast('Revenue updated successfully!', 'success');
    } else {
        showToast('Failed to save revenue.', 'error');
    }
}

async function saveAndNextRevenue() {
    if (await postRevenueData()) {
        const sortedEq = getSortedEquipmentsForGrid();
        const currId = Number(document.getElementById('revenueEqId').value);
        const currIdx = sortedEq.findIndex((e) => Number(e.id) === currId);

        await loadDashboardData();

        if (currIdx !== -1 && currIdx < sortedEq.length - 1) {
            const nextEq = sortedEq[currIdx + 1];
            selectRevenuePlate(nextEq.id, nextEq.plate_no || '');
            showToast('Saved! Moving to next equipment.', 'success');
            copyRevenuePlateNo();
        } else {
            populateRevenueTable();
            showToast('Saved! This is the last equipment.', 'success');
        }
    } else {
        showToast('Failed to save revenue.', 'error');
    }
}

function copyRevenuePlateNo() {
    const eqId = Number(document.getElementById('revenueEqId').value);
    const eq = rawEquipments.find((e) => Number(e.id) === eqId);
    if (!eq || !eq.plate_no) return;

    navigator.clipboard
        .writeText(eq.plate_no)
        .then(() => {
            showToast(`Copied: ${eq.plate_no}`, 'success');
        })
        .catch(() => {
            showToast('Failed to copy Plate No', 'error');
        });
}

function openQcCostModal() {
    const sortedEq = getSortedEquipmentsForGrid();
    const grid = document.getElementById('qcCostPlateGrid');
    grid.innerHTML = sortedEq
        .map(
            (e) =>
                `<button type="button" class="ins-plate-chip" data-eq-id="${e.id}" onclick="selectQcCostPlate(${e.id}, '${(e.plate_no || '').replace(/'/g, "\\'")}')">${e.plate_no || ''}</button>`,
        )
        .join('');

    document.getElementById('qcCostModal').style.display = 'flex';
    if (sortedEq.length > 0) {
        selectQcCostPlate(sortedEq[0].id, sortedEq[0].plate_no || '');
    } else {
        document.getElementById('qcCostEqId').value = '';
        document.getElementById('qcSelectedPlateBadge').textContent = '';
        document.getElementById('qcCostTableBody').innerHTML = '';
    }
}

function selectQcCostPlate(eqId, plateNo) {
    document.getElementById('qcCostEqId').value = eqId;
    document.getElementById('qcSelectedPlateBadge').textContent = `Selected: ${plateNo}`;
    document.querySelectorAll('#qcCostPlateGrid .ins-plate-chip').forEach((btn) => {
        btn.classList.toggle('active', Number(btn.dataset.eqId) === Number(eqId));
    });
    populateQcCostTable();
}

function populateQcCostTable() {
    const eqId = Number(document.getElementById('qcCostEqId').value);
    const y = Number(document.getElementById('filterYear').value);
    const container = document.getElementById('qcCostTableBody');

    let html = '';
    for (let m = 1; m <= 12; m++) {
        const log = rawMonthlyLogs.find((x) => x.equipment_id === eqId && x.year === y && x.month === m);
        const qcVal = log && Number(log.qc_cost) !== 0 ? log.qc_cost : '';
        const isPrePurchase = isMonthBeforePurchase(eqId, y, m);

        html += `
      <div style="background: ${isPrePurchase ? 'rgba(30, 41, 59, 0.32)' : 'rgba(15, 23, 42, 0.55)'}; border: 1px solid ${isPrePurchase ? 'rgba(148, 163, 184, 0.14)' : 'rgba(148, 163, 184, 0.25)'}; border-radius: 10px; padding: 10px; ${isPrePurchase ? 'opacity: 0.42; filter: grayscale(0.8);' : ''}">
        <label style="display: block; font-size: 12px; font-weight: 700; color: ${isPrePurchase ? '#94a3b8' : '#fbbf24'}; margin-bottom: 6px; text-align: center;">
          ${fullMonthNames[m - 1]} ${y}
        </label>
        <input type="text" inputmode="decimal" id="qccost_input_${m}" class="qccost-input-cell" data-month="${m}" data-initial="${qcVal}" value="${qcVal}" ${isPrePurchase ? 'disabled tabindex="-1"' : ''}
               style="width: 100%; border: 1px solid rgba(148, 163, 184, 0.3); border-radius: 6px; text-align: center; font-weight: bold; font-size: 14px; background: rgba(2, 6, 23, 0.45); color: ${isPrePurchase ? '#94a3b8' : '#f8fafc'}; padding: 8px; outline: none; ${isPrePurchase ? 'cursor: not-allowed;' : ''}" 
               placeholder="${isPrePurchase ? '-' : '0'}" />
      </div>
    `;
    }
    container.innerHTML = html;
    attachMonthGridListeners(document.querySelectorAll('.qccost-input-cell'));
}

async function postQcCostData() {
    const eqId = Number(document.getElementById('qcCostEqId').value);
    const y = Number(document.getElementById('filterYear').value);
    const inputs = document.querySelectorAll('.qccost-input-cell');
    let updates = [];

    inputs.forEach((input) => {
        const currentVal = input.value.trim();
        const initialVal = (input.dataset.initial || '').trim();

        if (currentVal !== initialVal) {
            const monthNum = Number(input.getAttribute('data-month'));
            const parsedVal = evalMathExpr(currentVal);
            const newVal = currentVal === '' ? 0 : parsedVal !== null ? parsedVal : 0;

            updates.push({
                equipment_id: eqId,
                year: y,
                month: monthNum,
                field: 'qc_cost',
                value: newVal,
            });
        }
    });

    if (updates.length === 0) return true;

    try {
        const res = await fetch('/py/own-equipment/cell-level-save', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ updates }),
        });
        const result = await res.json();
        return res.ok && result.success;
    } catch (err) {
        console.error('QC Cost Save Error:', err);
        return false;
    }
}

async function saveQcCostData() {
    if (await postQcCostData()) {
        closeModal('qcCostModal');
        await loadDashboardData();
        showToast('QC Cost updated successfully!', 'success');
    } else {
        showToast('Failed to save QC Cost.', 'error');
    }
}

async function saveAndNextQcCost() {
    if (await postQcCostData()) {
        const sortedEq = getSortedEquipmentsForGrid();
        const currId = Number(document.getElementById('qcCostEqId').value);
        const currIdx = sortedEq.findIndex((e) => Number(e.id) === currId);

        await loadDashboardData();

        if (currIdx !== -1 && currIdx < sortedEq.length - 1) {
            const nextEq = sortedEq[currIdx + 1];
            selectQcCostPlate(nextEq.id, nextEq.plate_no || '');
            showToast('Saved! Moving to next equipment.', 'success');
            copyQcCostPlateNo();
        } else {
            populateQcCostTable();
            showToast('Saved! This is the last equipment.', 'success');
        }
    } else {
        showToast('Failed to save QC Cost.', 'error');
    }
}

function copyQcCostPlateNo() {
    const eqId = Number(document.getElementById('qcCostEqId').value);
    const eq = rawEquipments.find((e) => Number(e.id) === eqId);
    if (!eq || !eq.plate_no) return;

    navigator.clipboard
        .writeText(eq.plate_no)
        .then(() => {
            showToast(`Copied: ${eq.plate_no}`, 'success');
        })
        .catch(() => {
            showToast('Failed to copy Plate No', 'error');
        });
}

// ==========================================
// 🚀 GENERIC GRID PASTE & NAVIGATION LOGIC
// ==========================================

function copyModalPlateNo(selectId) {
    const el = document.getElementById(selectId);
    if (!el) return;
    let plateText = '';
    if (el.tagName === 'SELECT') {
        if (el.selectedIndex === -1) return;
        plateText = el.options[el.selectedIndex].text;
    } else {
        const eq = rawEquipments.find((e) => Number(e.id) === Number(el.value));
        if (!eq || !eq.plate_no) return;
        plateText = eq.plate_no;
    }
    navigator.clipboard
        .writeText(plateText)
        .then(() => showToast(`Copied: ${plateText}`, 'success'))
        .catch(() => showToast('Failed to copy', 'error'));
}

function evalMathExpr(rawVal) {
    if (rawVal === null || rawVal === undefined) return null;
    let expr = String(rawVal).trim().replace(/,/g, '').replace(/^=+/, '').trim();
    if (!expr) return null;
    if (!/^[0-9+\-*/().\s]+$/.test(expr)) return null;
    try {
        const result = Function(`"use strict"; return (${expr});`)();
        if (typeof result === 'number' && Number.isFinite(result)) {
            return Math.round(result * 100) / 100;
        }
    } catch (e) {}
    return null;
}

function applyMathToInput(input, className) {
    const raw = input.value.trim();
    if (!raw) return;
    if (/[+\-*/()]/.test(raw.replace(/^-/, ''))) {
        const res = evalMathExpr(raw);
        if (res !== null) {
            input.value = res === 0 ? '' : String(res);
            if (className === 'sal-input') {
                const row = parseInt(input.getAttribute('data-row'));
                if (!isNaN(row)) calculateNetSalary(row);
            }
        }
    }
}

function attachGridListeners(className) {
    const inputs = document.querySelectorAll('.' + className);
    inputs.forEach((input) => {
        // Evaluate +, -, *, / on blur
        input.addEventListener('blur', () => applyMathToInput(input, className));

        // Arrow Key Navigation & Live Math Evaluation
        input.addEventListener('keydown', (e) => {
            const row = parseInt(input.getAttribute('data-row'));
            const col = parseInt(input.getAttribute('data-col'));
            let nextInput;

            if (e.key === 'ArrowDown' || e.key === 'Enter') {
                applyMathToInput(input, className);
                nextInput = document.querySelector(`.${className}[data-row="${row + 1}"][data-col="${col}"]`);
                if (e.key === 'Enter' && !nextInput) {
                    e.preventDefault();
                    return;
                }
            } else if (e.key === 'ArrowUp') {
                applyMathToInput(input, className);
                nextInput = document.querySelector(`.${className}[data-row="${row - 1}"][data-col="${col}"]`);
            } else if (e.key === 'ArrowRight') {
                if (!/[+\-*/]/.test(input.value)) {
                    nextInput = document.querySelector(`.${className}[data-row="${row}"][data-col="${col + 1}"]`);
                }
            } else if (e.key === 'ArrowLeft') {
                if (!/[+\-*/]/.test(input.value)) {
                    nextInput = document.querySelector(`.${className}[data-row="${row}"][data-col="${col - 1}"]`);
                }
            } else if (e.key === 'Tab') {
                applyMathToInput(input, className);
            }

            if (nextInput) {
                e.preventDefault();
                nextInput.focus();
                nextInput.select();
            }
        });

        // Multi-column Paste from Excel
        input.addEventListener('paste', (e) => {
            e.preventDefault();
            const pasteData = (e.clipboardData || window.clipboardData).getData('text');
            const rows = pasteData.split(/\r?\n/);
            const startRow = parseInt(input.getAttribute('data-row'));
            const startCol = parseInt(input.getAttribute('data-col'));

            rows.forEach((rowData, rIdx) => {
                if (!rowData.trim()) return;
                const cells = rowData.split('\t');
                cells.forEach((cellData, cIdx) => {
                    const targetRow = startRow + rIdx;
                    const targetCol = startCol + cIdx;
                    const targetInput = document.querySelector(
                        `.${className}[data-row="${targetRow}"][data-col="${targetCol}"]`,
                    );
                    if (targetInput) {
                        let cleanVal = cellData.replace(/[^0-9.-]+/g, '');
                        if (cleanVal !== '') {
                            targetInput.value = cleanVal;
                            // Explicitly trigger the Net Salary calculation on paste
                            if (className === 'sal-input') {
                                calculateNetSalary(targetRow);
                            }
                        }
                    }
                });
            });
        });
    });
}

function getBaseLog(eqId, y, m) {
    return rawMonthlyLogs.find((x) => x.equipment_id === eqId && x.year === y && x.month === m) || {};
}

// ==========================================
// 🧾 EXPENSE MODAL
// ==========================================
function toggleExpensePlateGrid(event) {
    if (event) event.stopPropagation();
    const panel = document.getElementById('expensePlateDropdownPanel');
    if (!panel) return;
    panel.style.display = panel.style.display === 'block' ? 'none' : 'block';
}

function selectExpensePlate(eqId, plateNo) {
    document.getElementById('expenseEqId').value = eqId;
    const lbl = document.getElementById('expensePlateDropdownLabel');
    if (lbl) lbl.textContent = plateNo;
    document.querySelectorAll('#expensePlateGrid .ins-plate-chip').forEach((btn) => {
        btn.classList.toggle('active', Number(btn.dataset.eqId) === Number(eqId));
    });
    const panel = document.getElementById('expensePlateDropdownPanel');
    if (panel) panel.style.display = 'none';
    populateExpenseTable();
}

document.addEventListener('click', (e) => {
    const wrap = document.getElementById('expensePlateDropdownWrap');
    const panel = document.getElementById('expensePlateDropdownPanel');
    if (panel && panel.style.display === 'block' && wrap && !wrap.contains(e.target)) {
        panel.style.display = 'none';
    }
});

function openExpenseModal() {
    const sortedEq = getSortedEquipmentsForGrid();
    const grid = document.getElementById('expensePlateGrid');
    grid.innerHTML = sortedEq
        .map(
            (e) =>
                `<button type="button" class="ins-plate-chip" data-eq-id="${e.id}" onclick="selectExpensePlate(${e.id}, '${(e.plate_no || '').replace(/'/g, "\\'")}')">${e.plate_no || ''}</button>`,
        )
        .join('');

    const panel = document.getElementById('expensePlateDropdownPanel');
    if (panel) panel.style.display = 'none';

    document.getElementById('expenseModal').style.display = 'flex';
    if (sortedEq.length > 0) {
        selectExpensePlate(sortedEq[0].id, sortedEq[0].plate_no || '');
    } else {
        document.getElementById('expenseEqId').value = '';
        document.getElementById('expensePlateDropdownLabel').textContent = 'No Equipments';
        document.getElementById('expenseTableBody').innerHTML = '';
    }
}

function populateExpenseTable() {
    const eqId = Number(document.getElementById('expenseEqId').value);
    const y = Number(document.getElementById('filterYear').value);
    let html = '';

    // 🟢 0 അല്ലെങ്കിൽ 0.0 ആണെങ്കിൽ Blank ആക്കുന്ന ഹെൽപ്പർ
    const cleanZero = (val) => (!val || Number(val) === 0 ? '' : val);

    for (let m = 1; m <= 12; m++) {
        const log = getBaseLog(eqId, y, m);
        const maintVal = cleanZero(log.maintenance_cost);
        const santookVal = cleanZero(log.santook_rent);
        const debitVal = cleanZero(log.debit);
        const pwasVal = cleanZero(log.pwas);
        const otherVal = cleanZero(log.other_expense);

        html += `<tr>
      <td style="font-weight: bold; background: #fafafa; text-align: center; white-space: nowrap;">${fullMonthNames[m - 1].slice(0, 3)}-${y}</td>
      <td style="padding:0;"><input type="text" inputmode="decimal" class="exp-input" data-month="${m}" data-field="maintenance_cost" data-initial="${maintVal}" data-row="${m}" data-col="1" id="exp_maint_${m}" value="${maintVal}" placeholder="-" style="width:100%; border:none; text-align:center; padding:10px 0;"></td>
      <td style="padding:0;"><input type="text" inputmode="decimal" class="exp-input" data-month="${m}" data-field="santook_rent" data-initial="${santookVal}" data-row="${m}" data-col="2" id="exp_santook_${m}" value="${santookVal}" placeholder="-" style="width:100%; border:none; text-align:center; padding:10px 0;"></td>
      <td style="padding:0;"><input type="text" inputmode="decimal" class="exp-input" data-month="${m}" data-field="debit" data-initial="${debitVal}" data-row="${m}" data-col="3" id="exp_debit_${m}" value="${debitVal}" placeholder="-" style="width:100%; border:none; text-align:center; padding:10px 0;"></td>
      <td style="padding:0;"><input type="text" inputmode="decimal" class="exp-input" data-month="${m}" data-field="pwas" data-initial="${pwasVal}" data-row="${m}" data-col="4" id="exp_pwas_${m}" value="${pwasVal}" placeholder="-" style="width:100%; border:none; text-align:center; padding:10px 0;"></td>
      <td style="padding:0;"><input type="text" inputmode="decimal" class="exp-input" data-month="${m}" data-field="other_expense" data-initial="${otherVal}" data-row="${m}" data-col="5" id="exp_other_${m}" value="${otherVal}" placeholder="-" style="width:100%; border:none; text-align:center; padding:10px 0;"></td>
    </tr>`;
    }
    document.getElementById('expenseTableBody').innerHTML = html;
    attachGridListeners('exp-input');
}

async function postExpenseData() {
    const eqId = Number(document.getElementById('expenseEqId').value);
    const y = Number(document.getElementById('filterYear').value);
    const inputs = document.querySelectorAll('.exp-input');
    let updates = [];

    inputs.forEach((input) => {
        const currentVal = input.value.trim();
        const initialVal = (input.dataset.initial || '').trim();

        if (currentVal !== initialVal) {
            const parsedVal = evalMathExpr(currentVal);
            updates.push({
                equipment_id: eqId,
                year: y,
                month: Number(input.getAttribute('data-month')),
                field: input.getAttribute('data-field'),
                value: currentVal === '' ? 0 : parsedVal !== null ? parsedVal : 0,
            });
        }
    });

    if (updates.length === 0) return { success: true };

    try {
        const res = await fetch('/py/own-equipment/cell-level-save', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ updates }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data.success === false) {
            return { success: false, message: data.message || `Server error (${res.status})` };
        }
        return data;
    } catch (e) {
        return { success: false, message: 'Network error while saving expenses.' };
    }
}
async function saveExpenseData() {
    const res = await postExpenseData();
    if (res && res.success) {
        closeModal('expenseModal');
        await loadDashboardData();
        showToast('Expenses saved!', 'success');
    } else {
        showToast((res && res.message) || 'Failed to save expenses!', 'error');
    }
}
async function saveAndNextExpense() {
    const res = await postExpenseData();
    if (res && res.success) {
        const sortedEq = getSortedEquipmentsForGrid();
        const currId = Number(document.getElementById('expenseEqId').value);
        const currIdx = sortedEq.findIndex((e) => Number(e.id) === currId);

        await loadDashboardData();

        if (currIdx !== -1 && currIdx < sortedEq.length - 1) {
            const nextEq = sortedEq[currIdx + 1];
            selectExpensePlate(nextEq.id, nextEq.plate_no || '');
            copyModalPlateNo('expenseEqId');
            showToast('Saved & Moved Next!', 'success');
        } else {
            populateExpenseTable();
            showToast('Saved! This is the last equipment.', 'success');
        }
    } else {
        showToast((res && res.message) || 'Failed to save expenses!', 'error');
    }
}

// ==========================================
// 💵 SALARY MODAL (Auto Calculate Net)
// ==========================================
function openSalaryModal() {
    const select = document.getElementById('salaryEqId');
    select.innerHTML = rawEquipments.map((e) => `<option value="${e.id}">${e.plate_no}</option>`).join('');
    populateSalaryTable();
    document.getElementById('salaryModal').style.display = 'flex';
}

function calculateNetSalary(m) {
    const basic = evalMathExpr(document.getElementById(`sal_basic_${m}`).value) || 0;
    const ot = evalMathExpr(document.getElementById(`sal_ot_${m}`).value) || 0;
    const allowance = evalMathExpr(document.getElementById(`sal_allowance_${m}`).value) || 0;
    const penalty = evalMathExpr(document.getElementById(`sal_penalty_${m}`).value) || 0;
    document.getElementById(`sal_net_${m}`).innerText = (basic + ot + allowance - penalty).toFixed(2);
}

function populateSalaryTable() {
    const eqId = Number(document.getElementById('salaryEqId').value);
    const y = Number(document.getElementById('filterYear').value);
    let html = '';

    for (let m = 1; m <= 12; m++) {
        const log = getBaseLog(eqId, y, m);
        // Explicitly convert to Numbers to avoid string concatenation issues
        const basic = Number(log.basic_salary) || 0;
        const ot = Number(log.overtime) || 0;
        const allowance = Number(log.allowance) || 0;
        const penalty = Number(log.penalty) || 0;
        const net = basic + ot + allowance - penalty;
        const bVal = basic || '';
        const otVal = ot || '';
        const alVal = allowance || '';
        const penVal = penalty || '';

        html += `<tr>
      <td style="font-weight: bold; background: #fafafa; text-align: center; white-space: nowrap;">${fullMonthNames[m - 1].slice(0, 3)}-${y}</td>
      <td style="padding:0;"><input type="text" inputmode="decimal" class="sal-input" data-month="${m}" data-field="basic_salary" data-initial="${bVal}" data-row="${m}" data-col="1" id="sal_basic_${m}" value="${bVal}" oninput="calculateNetSalary(${m})" style="width:100%; border:none; text-align:center; padding:10px 0;"></td>
      <td style="padding:0;"><input type="text" inputmode="decimal" class="sal-input" data-month="${m}" data-field="overtime" data-initial="${otVal}" data-row="${m}" data-col="2" id="sal_ot_${m}" value="${otVal}" oninput="calculateNetSalary(${m})" style="width:100%; border:none; text-align:center; padding:10px 0;"></td>
      <td style="padding:0;"><input type="text" inputmode="decimal" class="sal-input" data-month="${m}" data-field="allowance" data-initial="${alVal}" data-row="${m}" data-col="3" id="sal_allowance_${m}" value="${alVal}" oninput="calculateNetSalary(${m})" style="width:100%; border:none; text-align:center; padding:10px 0;"></td>
      <td style="padding:0;"><input type="text" inputmode="decimal" class="sal-input" data-month="${m}" data-field="penalty" data-initial="${penVal}" data-row="${m}" data-col="4" id="sal_penalty_${m}" value="${penVal}" oninput="calculateNetSalary(${m})" style="width:100%; border:none; text-align:center; padding:10px 0; color:red;"></td>
      <td style="background: #f8f9fa; text-align: center; font-weight: bold;"><span id="sal_net_${m}">${net.toFixed(2)}</span></td>
    </tr>`;
    }
    document.getElementById('salaryTableBody').innerHTML = html;
    attachGridListeners('sal-input');
}

async function postSalaryData() {
    const eqId = Number(document.getElementById('salaryEqId').value);
    const y = Number(document.getElementById('filterYear').value);
    const inputs = document.querySelectorAll('.sal-input');
    let updates = [];

    inputs.forEach((input) => {
        const currentVal = input.value.trim();
        const initialVal = (input.dataset.initial || '').trim();

        if (currentVal !== initialVal) {
            const parsedSal = evalMathExpr(currentVal);
            updates.push({
                equipment_id: eqId,
                year: y,
                month: Number(input.getAttribute('data-month')),
                field: input.getAttribute('data-field'),
                value: currentVal === '' ? 0 : parsedSal !== null ? parsedSal : 0,
            });
        }
    });

    if (updates.length === 0) return { success: true };

    try {
        const res = await fetch('/py/own-equipment/cell-level-save', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ updates }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data.success === false) {
            return { success: false, message: data.message || `Server error (${res.status})` };
        }
        return data;
    } catch (e) {
        return { success: false, message: 'Network error while saving salary.' };
    }
}
async function saveSalaryData() {
    const res = await postSalaryData();
    if (res && res.success) {
        closeModal('salaryModal');
        await loadDashboardData();
        showToast('Salary saved!', 'success');
    } else {
        showToast((res && res.message) || 'Failed to save salary!', 'error');
    }
}
async function saveAndNextSalary() {
    const res = await postSalaryData();
    if (res && res.success) {
        const s = document.getElementById('salaryEqId');
        if (s.selectedIndex < s.options.length - 1) {
            s.selectedIndex++;
            copyModalPlateNo('salaryEqId');
        }
        await loadDashboardData();
        populateSalaryTable();
        showToast('Saved & Moved Next!', 'success');
    } else {
        showToast((res && res.message) || 'Failed to save salary!', 'error');
    }
}

// ==========================================
// 🤝 COMMISSION MODAL
// ==========================================
function openCommissionModal() {
    const select = document.getElementById('commissionEqId');
    select.innerHTML = rawEquipments.map((e) => `<option value="${e.id}">${e.plate_no}</option>`).join('');
    populateCommissionTable();
    document.getElementById('commissionModal').style.display = 'flex';
}

function populateCommissionTable() {
    const eqId = Number(document.getElementById('commissionEqId').value);
    const y = Number(document.getElementById('filterYear').value);
    let html = '';

    for (let m = 1; m <= 12; m++) {
        const log = getBaseLog(eqId, y, m);
        const kafilVal = log.kafil_comm || '';
        const ownerVal = log.owner_comm || '';
        const invVal = log.investor_comm || '';
        html += `<tr>
      <td style="font-weight: bold; background: #fafafa; text-align: center; white-space: nowrap;">${fullMonthNames[m - 1].slice(0, 3)}-${y}</td>
      <td style="padding:0;"><input type="text" inputmode="decimal" class="comm-input" data-month="${m}" data-field="kafil_comm" data-initial="${kafilVal}" data-row="${m}" data-col="1" id="comm_kafil_${m}" value="${kafilVal}" style="width:100%; border:none; text-align:center; padding:10px 0;"></td>
      <td style="padding:0;"><input type="text" inputmode="decimal" class="comm-input" data-month="${m}" data-field="owner_comm" data-initial="${ownerVal}" data-row="${m}" data-col="2" id="comm_owner_${m}" value="${ownerVal}" style="width:100%; border:none; text-align:center; padding:10px 0;"></td>
      <td style="padding:0;"><input type="text" inputmode="decimal" class="comm-input" data-month="${m}" data-field="investor_comm" data-initial="${invVal}" data-row="${m}" data-col="3" id="comm_investor_${m}" value="${invVal}" style="width:100%; border:none; text-align:center; padding:10px 0;"></td>
    </tr>`;
    }
    document.getElementById('commissionTableBody').innerHTML = html;
    attachGridListeners('comm-input');
}

async function postCommissionData() {
    const eqId = Number(document.getElementById('commissionEqId').value);
    const y = Number(document.getElementById('filterYear').value);
    const inputs = document.querySelectorAll('.comm-input');
    let updates = [];

    inputs.forEach((input) => {
        const currentVal = input.value.trim();
        const initialVal = (input.dataset.initial || '').trim();

        if (currentVal !== initialVal) {
            const monthNum = Number(input.getAttribute('data-month'));
            const fieldName = input.getAttribute('data-field');
            const parsedComm = evalMathExpr(currentVal);
            const valNum = currentVal === '' ? 0 : parsedComm !== null ? parsedComm : 0;

            updates.push({
                equipment_id: eqId,
                year: y,
                month: monthNum,
                field: fieldName,
                value: valNum,
            });

            // User kafil_comm amount feed cheythaal kafil_pct auto 0 aakkunnu
            if (fieldName === 'kafil_comm') {
                updates.push({
                    equipment_id: eqId,
                    year: y,
                    month: monthNum,
                    field: 'kafil_pct',
                    value: 0,
                });
            }
        }
    });

    if (updates.length === 0) return { success: true };

    try {
        const res = await fetch('/py/own-equipment/cell-level-save', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ updates }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data.success === false) {
            return { success: false, message: data.message || `Server error (${res.status})` };
        }
        return data;
    } catch (e) {
        return { success: false, message: 'Network error while saving commission.' };
    }
}
async function saveCommissionData() {
    const res = await postCommissionData();
    if (res && res.success) {
        closeModal('commissionModal');
        await loadDashboardData();
        showToast('Commission saved!', 'success');
    } else {
        showToast((res && res.message) || 'Failed to save commission!', 'error');
    }
}
async function saveAndNextCommission() {
    const res = await postCommissionData();
    if (res && res.success) {
        const s = document.getElementById('commissionEqId');
        if (s.selectedIndex < s.options.length - 1) {
            s.selectedIndex++;
            copyModalPlateNo('commissionEqId');
        }
        await loadDashboardData();
        populateCommissionTable();
        showToast('Saved & Moved Next!', 'success');
    } else {
        showToast((res && res.message) || 'Failed to save commission!', 'error');
    }
}

// ==========================================
// 🛡️ INSURANCE POLICY MODAL
// ==========================================
function openInsuranceModal() {
    const sortedEq = [...rawEquipments].sort((a, b) =>
        (a.plate_no || '')
            .toString()
            .trim()
            .localeCompare((b.plate_no || '').toString().trim(), undefined, {
                numeric: true,
                sensitivity: 'base',
            }),
    );

    const grid = document.getElementById('insurancePlateGrid');
    grid.innerHTML = sortedEq
        .map(
            (e) =>
                `<button type="button" class="ins-plate-chip" data-eq-id="${e.id}" onclick="selectInsurancePlate(${e.id}, '${(e.plate_no || '').replace(/'/g, "\\'")}')">${e.plate_no || ''}</button>`,
        )
        .join('');

    cancelEditInsurancePolicy();
    document.getElementById('insuranceModal').style.display = 'flex';

    if (sortedEq.length > 0) {
        selectInsurancePlate(sortedEq[0].id, sortedEq[0].plate_no || '');
    } else {
        document.getElementById('insuranceEqId').value = '';
        document.getElementById('insSelectedPlateBadge').textContent = '';
        document.getElementById('insPurchaseDateInfo').textContent = '';
        document.getElementById('insurancePolicyListBody').innerHTML = '';
    }
}

function selectInsurancePlate(eqId, plateNo) {
    cancelEditInsurancePolicy();
    document.getElementById('insuranceEqId').value = eqId;
    document.getElementById('insSelectedPlateBadge').textContent = `Selected: ${plateNo}`;
    const eq = rawEquipments.find((item) => Number(item.id) === Number(eqId));
    const pDateText = eq && eq.purchase_date ? formatPurchaseDate(eq.purchase_date) : '-';
    document.getElementById('insPurchaseDateInfo').textContent = `Date of Purchase: ${pDateText}`;
    document.querySelectorAll('#insurancePlateGrid .ins-plate-chip').forEach((btn) => {
        btn.classList.toggle('active', Number(btn.dataset.eqId) === Number(eqId));
    });
    loadInsurancePolicies();
}

let insStartAutoFilled = false;
let insEndAutoFilled = false;
let currentInsurancePolicies = [];

function shiftIsoDate(isoStr, deltaDays) {
    const parts = isoStr.split('-').map(Number);
    if (parts.length !== 3 || parts.some(isNaN)) return '';
    const dt = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2] + deltaDays));
    const y = dt.getUTCFullYear();
    const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
    const d = String(dt.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

function onInsuranceDateChange(changedField) {
    const startEl = document.getElementById('insStartDate');
    const endEl = document.getElementById('insEndDate');

    if (changedField === 'start') {
        insStartAutoFilled = false;
        if (startEl.value && (!endEl.value || insEndAutoFilled)) {
            endEl.value = shiftIsoDate(startEl.value, 364); // 365 days inclusive
            insEndAutoFilled = true;
        }
    } else if (changedField === 'end') {
        insEndAutoFilled = false;
        if (endEl.value && (!startEl.value || insStartAutoFilled)) {
            startEl.value = shiftIsoDate(endEl.value, -364); // 365 days inclusive
            insStartAutoFilled = true;
        }
    }
    updateInsurancePreview();
}

function updateInsurancePreview() {
    const st = document.getElementById('insStartDate').value;
    const en = document.getElementById('insEndDate').value;
    const amt = parseFloat(document.getElementById('insAmount').value || '0');
    const insMonth = document.getElementById('insMonth').value;
    const el = document.getElementById('insCalcPreview');
    if (!st || !en) {
        el.textContent = '';
        return;
    }
    const d1 = new Date(st + 'T00:00:00');
    const d2 = new Date(en + 'T00:00:00');
    const diffDays = Math.round((d2 - d1) / 86400000) + 1;
    if (diffDays <= 0) {
        el.textContent = '⚠️ End Date must be on or after Start Date.';
        return;
    }
    if (amt > 0 && insMonth) {
        const [yr, mn] = insMonth.split('-');
        const mLabel = monthNames[parseInt(mn, 10) - 1] || mn;
        el.textContent = `Period: ${diffDays} days | Full amount (${amt.toFixed(2)}) will be posted to ${mLabel} ${yr} in Dashboard (AKS uses date-wise split).`;
    } else if (amt > 0) {
        el.textContent = `Period: ${diffDays} days | Select Insurance Month to post full amount.`;
    } else {
        el.textContent = `Period: ${diffDays} days`;
    }
}

async function loadInsurancePolicies() {
    const eqId = Number(document.getElementById('insuranceEqId').value);
    const tbody = document.getElementById('insurancePolicyListBody');
    if (!eqId) {
        tbody.innerHTML = '';
        return;
    }
    tbody.innerHTML = `<tr><td colspan="6" style="text-align:center; padding:10px; opacity:0.7;">Loading...</td></tr>`;
    try {
        const res = await fetch(`/py/own-equipment/insurance-policies/${eqId}`);
        const data = await res.json();
        currentInsurancePolicies = data.success && Array.isArray(data.policies) ? data.policies : [];
        if (!currentInsurancePolicies.length) {
            tbody.innerHTML = `<tr><td colspan="6" style="text-align:center; padding:10px; opacity:0.7;">No insurance policies added yet.</td></tr>`;
            return;
        }
        const fmtInsDate = (iso) => {
            if (!iso) return '';
            const pts = String(iso).slice(0, 10).split('-');
            if (pts.length !== 3) return iso;
            const mIdx = parseInt(pts[1], 10) - 1;
            return `${pts[2]} ${monthNames[mIdx] || pts[1]} ${pts[0]}`;
        };
        const fmtTargetMonth = (ym) => {
            if (!ym || !String(ym).includes('-')) return 'Split (Old)';
            const [y, m] = String(ym).split('-');
            return `${monthNames[parseInt(m, 10) - 1] || m} ${y}`;
        };

        tbody.innerHTML = currentInsurancePolicies
            .map(
                (p) => `<tr>
          <td style="text-align:center; padding:6px;">${fmtInsDate(p.start_date)}</td>
          <td style="text-align:center; padding:6px;">${fmtInsDate(p.end_date)}</td>
          <td style="text-align:center; padding:6px;">${p.days}</td>
          <td style="text-align:center; padding:6px; font-weight:600;">${Number(p.amount).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td>
          <td style="text-align:center; padding:6px; color:#38bdf8; font-weight:600;">${fmtTargetMonth(p.target_month)}</td>
          <td style="text-align:center; padding:6px;">
            <div style="display:flex; justify-content:center; gap:6px;">
              <button class="btn" style="background:#2980b9; color:white; padding:3px 8px; font-size:11px;" onclick="editInsurancePolicy(${p.id})">Edit</button>
              <button class="btn" style="background:#e74c3c; color:white; padding:3px 8px; font-size:11px;" onclick="deleteInsurancePolicy(${p.id})">Delete</button>
            </div>
          </td>
        </tr>`,
            )
            .join('');
    } catch (e) {
        tbody.innerHTML = `<tr><td colspan="6" style="text-align:center; padding:10px; color:#f87171;">Failed to load policies.</td></tr>`;
    }
}

function editInsurancePolicy(policyId) {
    const policy = currentInsurancePolicies.find((p) => Number(p.id) === Number(policyId));
    if (!policy) return;

    insStartAutoFilled = false;
    insEndAutoFilled = false;
    document.getElementById('insEditingPolicyId').value = policy.id;
    document.getElementById('insStartDate').value = String(policy.start_date || '').slice(0, 10);
    document.getElementById('insEndDate').value = String(policy.end_date || '').slice(0, 10);
    document.getElementById('insAmount').value = policy.amount;
    document.getElementById('insMonth').value = policy.target_month || '';
    updateInsurancePreview();

    const saveBtn = document.getElementById('insSaveBtn');
    saveBtn.textContent = 'Update & Redistribute Policy';
    saveBtn.style.background = '#2980b9';
    document.getElementById('insCancelEditBtn').style.display = 'inline-block';
}

function cancelEditInsurancePolicy() {
    const editEl = document.getElementById('insEditingPolicyId');
    if (editEl) editEl.value = '';
    insStartAutoFilled = false;
    insEndAutoFilled = false;
    document.getElementById('insStartDate').value = '';
    document.getElementById('insEndDate').value = '';
    document.getElementById('insAmount').value = '';
    document.getElementById('insMonth').value = '';
    document.getElementById('insCalcPreview').textContent = '';

    const saveBtn = document.getElementById('insSaveBtn');
    if (saveBtn) {
        saveBtn.textContent = '+ Add & Distribute Policy';
        saveBtn.style.background = '#27ae60';
    }
    const cancelBtn = document.getElementById('insCancelEditBtn');
    if (cancelBtn) cancelBtn.style.display = 'none';
}

async function saveInsurancePolicy() {
    const eqId = Number(document.getElementById('insuranceEqId').value);
    const editingId = document.getElementById('insEditingPolicyId').value;
    const startDate = document.getElementById('insStartDate').value;
    const endDate = document.getElementById('insEndDate').value;
    const amount = parseFloat(document.getElementById('insAmount').value || '0');
    const targetMonth = document.getElementById('insMonth').value;

    if (!eqId || !startDate || !endDate || amount <= 0 || !targetMonth) {
        showToast('Please fill Plate No, Start Date, End Date, Amount & Insurance Month!', 'error');
        return;
    }
    if (new Date(endDate) < new Date(startDate)) {
        showToast('End Date must be on or after Start Date!', 'error');
        return;
    }

    const isEdit = Boolean(editingId);
    const url = isEdit ? `/py/own-equipment/insurance-policies/${editingId}` : '/py/own-equipment/insurance-policies';
    const method = isEdit ? 'PUT' : 'POST';

    try {
        const res = await fetch(url, {
            method,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                equipment_id: eqId,
                start_date: startDate,
                end_date: endDate,
                amount: amount,
                target_month: targetMonth,
            }),
        });
        const data = await res.json();
        if (!res.ok || !data.success) {
            showToast(data.detail || 'Failed to save policy!', 'error');
            return;
        }
        cancelEditInsurancePolicy();
        await loadInsurancePolicies();
        await loadDashboardData();
        showToast(
            isEdit ? 'Insurance policy updated & redistributed!' : 'Insurance policy saved & distributed!',
            'success',
        );
    } catch (e) {
        showToast('Error saving insurance policy!', 'error');
    }
}

async function deleteInsurancePolicy(policyId) {
    if (!confirm('Delete this insurance policy and recalculate monthly insurance?')) return;
    try {
        const res = await fetch(`/py/own-equipment/insurance-policies/${policyId}`, {
            method: 'DELETE',
        });
        const data = await res.json();
        if (!res.ok || !data.success) {
            showToast(data.detail || 'Delete failed!', 'error');
            return;
        }
        if (Number(document.getElementById('insEditingPolicyId').value) === Number(policyId)) {
            cancelEditInsurancePolicy();
        }
        await loadInsurancePolicies();
        await loadDashboardData();
        showToast('Policy deleted & monthly values updated!', 'success');
    } catch (e) {
        showToast('Error deleting policy!', 'error');
    }
}

// ==========================================
// 📝 EQUIPMENT NOTES MODAL (RIGHT-CLICK ON PLATE NO)
// ==========================================
function getCurrentEqUsername() {
    const userStr = localStorage.getItem('eq_user');
    if (!userStr) return 'Unknown User';
    try {
        const u = JSON.parse(userStr);
        return u.name || u.username || userStr;
    } catch (e) {
        return userStr;
    }
}

let isNoteEditMode = false;
let contextMenuNoteId = null;

function openPlateNotesModal(event, eqId, plateNo) {
    if (event) {
        event.preventDefault();
        event.stopPropagation();
    }
    closeNoteContextMenu();
    document.getElementById('plateNoteEqId').value = eqId;
    document.getElementById('plateNotesModalTitle').innerText = `📝 Notes — ${plateNo}`;
    document.getElementById('plateNoteInput').value = '';
    togglePlateNoteEditor(false);
    document.getElementById('plateNotesModal').style.display = 'flex';
}

function togglePlateNoteEditor(forceState) {
    isNoteEditMode = typeof forceState === 'boolean' ? forceState : !isNoteEditMode;
    const wrap = document.getElementById('plateNoteEditorWrap');
    const btn = document.getElementById('btnToggleNoteEdit');
    const saveBtn = document.getElementById('btnSavePlateNote');
    if (wrap) wrap.style.display = isNoteEditMode ? 'block' : 'none';
    if (!isNoteEditMode) {
        const edEl = document.getElementById('editingNoteId');
        if (edEl) edEl.value = '';
        const inp = document.getElementById('plateNoteInput');
        if (inp) inp.value = '';
        if (saveBtn) saveBtn.innerText = '💾 Add Note';
    }
    if (btn) {
        btn.style.background = isNoteEditMode ? 'rgba(251, 191, 36, 0.2)' : 'rgba(56, 189, 248, 0.16)';
        btn.style.borderColor = isNoteEditMode ? 'rgba(251, 191, 36, 0.5)' : 'rgba(56, 189, 248, 0.45)';
        btn.style.color = isNoteEditMode ? '#fbbf24' : '#38bdf8';
    }
    const eqId = Number(document.getElementById('plateNoteEqId').value);
    if (eqId) renderPlateNotesList(eqId);
    if (isNoteEditMode) {
        const inp = document.getElementById('plateNoteInput');
        if (inp) inp.focus();
    }
}

function openNoteContextMenu(event, noteId) {
    event.preventDefault();
    event.stopPropagation();
    contextMenuNoteId = noteId;
    const menu = document.getElementById('plateNoteContextMenu');
    if (!menu) return;
    menu.style.display = 'block';
    const menuW = 150;
    const menuH = 90;
    const posX = event.clientX + menuW > window.innerWidth ? window.innerWidth - menuW - 8 : event.clientX;
    const posY = event.clientY + menuH > window.innerHeight ? window.innerHeight - menuH - 8 : event.clientY;
    menu.style.left = `${posX}px`;
    menu.style.top = `${posY}px`;
}

function closeNoteContextMenu() {
    const menu = document.getElementById('plateNoteContextMenu');
    if (menu) menu.style.display = 'none';
}

document.addEventListener('click', closeNoteContextMenu);

function editNoteFromContextMenu() {
    const eqId = Number(document.getElementById('plateNoteEqId').value);
    const note = (equipmentNotesMap[eqId] || []).find((n) => Number(n.id) === Number(contextMenuNoteId));
    closeNoteContextMenu();
    if (!note) return;
    document.getElementById('editingNoteId').value = note.id;
    document.getElementById('plateNoteInput').value = note.note_text || '';
    const saveBtn = document.getElementById('btnSavePlateNote');
    if (saveBtn) saveBtn.innerText = '💾 Update Note';
    togglePlateNoteEditor(true);
}

function deleteNoteFromContextMenu() {
    const noteId = contextMenuNoteId;
    closeNoteContextMenu();
    if (noteId) deletePlateNote(noteId);
}

function renderPlateNotesList(eqId) {
    const listEl = document.getElementById('plateNotesList');
    const notes = equipmentNotesMap[eqId] || [];
    if (notes.length === 0) {
        listEl.innerHTML = `<div style="text-align:center; padding:16px; color:#94a3b8; font-size:13px;">No notes added yet.</div>`;
        return;
    }
    listEl.innerHTML = notes
        .map((n) => {
            const dt = n.created_at ? new Date(n.created_at) : null;
            const dtStr =
                dt && !isNaN(dt.getTime())
                    ? dt.toLocaleString('en-GB', {
                          day: '2-digit',
                          month: 'short',
                          year: 'numeric',
                          hour: '2-digit',
                          minute: '2-digit',
                      })
                    : '';
            const delBtn = isNoteEditMode
                ? `<button type="button" onclick="deletePlateNote(${n.id})" style="background: none; border: none; color: #f87171; cursor: pointer; font-size: 12px; font-weight: 700;" title="Delete Note">✖</button>`
                : '';
            return `
        <div oncontextmenu="openNoteContextMenu(event, ${n.id})" title="Right-click to Edit or Delete" style="background: rgba(15, 23, 42, 0.55); border: 1px solid rgba(148, 163, 184, 0.25); border-radius: 8px; padding: 10px 12px; text-align: left; cursor: context-menu;">
          <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 6px; font-size: 11.5px; color: #38bdf8; font-weight: 600;">
            <span>👤 ${n.created_by || 'Unknown'} • 🕒 ${dtStr}</span>
            ${delBtn}
          </div>
          <div style="font-size: 13px; color: #f8fafc; white-space: pre-wrap; line-height: 1.45;">${String(
              n.note_text || '',
          )
              .replace(/</g, '&lt;')
              .replace(/>/g, '&gt;')}</div>
        </div>
      `;
        })
        .join('');
}

async function savePlateNote() {
    const eqId = Number(document.getElementById('plateNoteEqId').value);
    const editingId = document.getElementById('editingNoteId').value;
    const noteText = document.getElementById('plateNoteInput').value.trim();
    if (!noteText) {
        showToast('Please enter a note!', 'error');
        return;
    }
    try {
        if (editingId) {
            const res = await fetch(`/api/own-equipment/tracker/update-note/${editingId}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ note_text: noteText }),
            });
            const data = await res.json();
            if (res.ok && data.success) {
                equipmentNotesMap[eqId] = (equipmentNotesMap[eqId] || []).map((n) =>
                    Number(n.id) === Number(editingId) ? data.note : n,
                );
                togglePlateNoteEditor(false);
                renderTable();
                showToast('Note updated!', 'success');
            } else {
                showToast(data.message || 'Failed to update note.', 'error');
            }
        } else {
            const res = await fetch('/api/own-equipment/tracker/add-note', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    equipment_id: eqId,
                    note_text: noteText,
                    created_by: getCurrentEqUsername(),
                }),
            });
            const data = await res.json();
            if (res.ok && data.success) {
                if (!equipmentNotesMap[eqId]) equipmentNotesMap[eqId] = [];
                equipmentNotesMap[eqId].unshift(data.note);
                togglePlateNoteEditor(false);
                renderTable();
                showToast('Note added!', 'success');
            } else {
                showToast(data.message || 'Failed to add note.', 'error');
            }
        }
    } catch (err) {
        console.error('Save Note Error:', err);
        showToast('Error saving note.', 'error');
    }
}

let pendingDeleteNoteId = null;

function deletePlateNote(noteId) {
    pendingDeleteNoteId = noteId;
    document.getElementById('deleteNoteConfirmModal').style.display = 'flex';
}

async function confirmDeletePlateNote() {
    const noteId = pendingDeleteNoteId;
    pendingDeleteNoteId = null;
    closeModal('deleteNoteConfirmModal');
    if (!noteId) return;

    const eqId = Number(document.getElementById('plateNoteEqId').value);
    try {
        const res = await fetch(`/api/own-equipment/tracker/delete-note/${noteId}`, { method: 'DELETE' });
        const data = await res.json();
        if (res.ok && data.success) {
            equipmentNotesMap[eqId] = (equipmentNotesMap[eqId] || []).filter((n) => Number(n.id) !== Number(noteId));
            renderPlateNotesList(eqId);
            renderTable();
            showToast('Note deleted!', 'success');
        } else {
            showToast('Failed to delete note.', 'error');
        }
    } catch (err) {
        showToast('Error deleting note.', 'error');
    }
}
