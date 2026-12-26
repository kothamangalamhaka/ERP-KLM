import calendar
import datetime
import io
import os
import re

import openpyxl
import psycopg2
from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import Response
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter
from utils.erp_auth import verify_erp_token

router = APIRouter(
    prefix="/py/monthly-summary",
    tags=["Monthly Summary Export"],
    dependencies=[Depends(verify_erp_token)],
)


@router.get("/export-excel")
async def export_monthly_summary_excel(from_y: int, from_m: int, to_y: int, to_m: int):
    try:
        conn = psycopg2.connect(
            dbname=os.getenv("DB_NAME"),
            user=os.getenv("DB_USER"),
            password=os.getenv("DB_PASS"),
            host=os.getenv("DB_HOST", "127.0.0.1"),
            port=os.getenv("DB_PORT", "5432"),
        )
        cur = conn.cursor()

        cur.execute(
            "SELECT id, plate_no, purchase_date FROM equipments ORDER BY id ASC"
        )
        equipments = cur.fetchall()

        # 🟢 SQL query to fetch data between From and To Date Range
        query = """
            SELECT * FROM equipment_monthly_logs 
            WHERE (year > %s OR (year = %s AND month >= %s))
              AND (year < %s OR (year = %s AND month <= %s))
            ORDER BY year ASC, month ASC
        """
        cur.execute(query, (from_y, from_y, from_m, to_y, to_y, to_m))

        logs = cur.fetchall()
        columns = [desc[0] for desc in cur.description]
        logs_dicts = [dict(zip(columns, row)) for row in logs]

        # 🟢 Fetch company & site mapping from vehicle_site_log (same as Dashboard)
        try:
            cur.execute("""
                SELECT plate_no, site_name, work_start_date, work_end_date
                FROM vehicle_site_log
                ORDER BY COALESCE(work_start_date, '1970-01-01') ASC, id ASC
            """)
            site_log_rows = cur.fetchall()
        except psycopg2.Error:
            site_log_rows = []

        def norm_comp(raw_site):
            if not raw_site:
                return None
            s = raw_site.strip().lower()
            if "haka" in s:
                return "Haka"
            if "aljoda" in s or "al joda" in s or "joda" in s:
                return "Al Joda"
            if "masar" in s or "wheel" in s:
                return "Masar Wheels"
            if "we1" in s or "we 1" in s or "we-1" in s:
                return "We1"
            return None

        unwanted_site_re = re.compile(
            r"\b(L\s*&\s*T\s+Solar|L\s*&\s*T|Hydro|rerunning|22|Z|Haka|Al\s*Joda|Aljoda|Masar\s*Wheels|Masar|We\s*1|We1|We-1)\b",
            re.IGNORECASE,
        )

        def clean_site(raw_site):
            if not raw_site:
                return ""
            c = unwanted_site_re.sub(" ", str(raw_site).strip())
            c = re.sub(r"[-–—_/\\,|]+", " ", c)
            return re.sub(r"\s+", " ", c).strip()

        company_map = {}
        site_map = {}
        for yr in range(from_y, to_y + 1):
            sm = from_m if yr == from_y else 1
            em = to_m if yr == to_y else 12
            for mn in range(sm, em + 1):
                m_start = datetime.date(yr, mn, 1)
                m_end = datetime.date(yr, mn, calendar.monthrange(yr, mn)[1])
                temp_map = {}
                for row_s in site_log_rows:
                    p_no = (row_s[0] or "").strip().upper()
                    if not p_no:
                        continue
                    s_date, e_date = row_s[2], row_s[3]
                    if s_date and s_date > m_end:
                        continue
                    if e_date and e_date < m_start:
                        continue
                    c_name = norm_comp(row_s[1])
                    s_name = clean_site(row_s[1])
                    if not c_name and not s_name:
                        continue
                    if p_no not in temp_map:
                        temp_map[p_no] = {"comps": [], "sites": []}
                    if c_name and c_name not in temp_map[p_no]["comps"]:
                        temp_map[p_no]["comps"].append(c_name)
                    if s_name and s_name not in temp_map[p_no]["sites"]:
                        temp_map[p_no]["sites"].append(s_name)
                for p_no, vals in temp_map.items():
                    company_map.setdefault(p_no, {}).setdefault(yr, {})[mn] = (
                        " & ".join(vals["comps"]) if vals["comps"] else "Not Work"
                    )
                    site_map.setdefault(p_no, {}).setdefault(yr, {})[mn] = " & ".join(
                        vals["sites"]
                    )

        cur.close()
        conn.close()

        output = io.BytesIO()
        wb = openpyxl.Workbook()
        wb.remove(wb.active)

        month_names = [
            "",
            "January",
            "February",
            "March",
            "April",
            "May",
            "June",
            "July",
            "August",
            "September",
            "October",
            "November",
            "December",
        ]

        bold_font = Font(name="Calibri", size=11, bold=True)
        center_align = Alignment(horizontal="center", vertical="center", wrap_text=True)
        thin_border = Border(
            left=Side(style="thin"),
            right=Side(style="thin"),
            top=Side(style="thin"),
            bottom=Side(style="thin"),
        )

        fill_op_exp = PatternFill(
            start_color="F8CBAD", end_color="F8CBAD", fill_type="solid"
        )
        fill_op_rev = PatternFill(
            start_color="C6E0B4", end_color="C6E0B4", fill_type="solid"
        )
        fill_net_op = PatternFill(
            start_color="BDD7EE", end_color="BDD7EE", fill_type="solid"
        )
        fill_pl = PatternFill(
            start_color="E8D0E8", end_color="E8D0E8", fill_type="solid"
        )
        fill_hdr_blue = PatternFill(
            start_color="8DB4E2", end_color="8DB4E2", fill_type="solid"
        )
        decimal_check_cols = {4, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 17}

        # 🟢 Generate Sheets for the Date Range
        for y in range(from_y, to_y + 1):
            start_month = from_m if y == from_y else 1
            end_month = to_m if y == to_y else 12

            for m in range(start_month, end_month + 1):
                month_logs = [
                    l for l in logs_dicts if l["year"] == y and l["month"] == m
                ]
                # Skip empty months in batch exports, except when explicitly exporting a single month
                if not month_logs and not (from_y == to_y and from_m == to_m):
                    continue

                ws = wb.create_sheet(title=f"{month_names[m]} {y}")

                # Title
                ws.merge_cells("A1:Q1")
                title_cell = ws.cell(
                    row=1,
                    column=1,
                    value=f"Monthly Income & Expenditure Statement :: {month_names[m]} {y}",
                )
                title_cell.font = Font(size=14, bold=True)
                title_cell.alignment = center_align
                ws.row_dimensions[1].height = 25

                # Header Row 2 (Height increased + #8DB4E2 fill for blank header cells + Q2:Q3 merged)
                ws.row_dimensions[2].height = 24
                ws.merge_cells("A2:C2")
                ws.cell(row=2, column=1, value="EQ").alignment = center_align
                ws.merge_cells("D2:K2")
                ws.cell(row=2, column=4, value="Expenditures").alignment = center_align
                ws.merge_cells("L2:M2")
                ws.cell(row=2, column=12, value="Income").alignment = center_align
                ws.merge_cells("N2:P2")
                ws.cell(row=2, column=14, value="Commissions").alignment = center_align
                ws.merge_cells("Q2:Q3")
                ws.cell(
                    row=2, column=17, value="Profit or Loss"
                ).alignment = center_align

                for col in range(1, 18):
                    c2 = ws.cell(row=2, column=col)
                    c2.font = bold_font
                    c2.border = thin_border
                    c2.fill = fill_pl if col == 17 else fill_hdr_blue

                # Header Row 3
                headers = [
                    "SN",
                    "Plate no",
                    "Site Name",
                    "EQ Maintenance Cost",
                    "Net Salary",
                    "Santook Rent",
                    "Insurance",
                    "Debt",
                    "PWAS",
                    "Other",
                    "Total Operational Expenses",
                    "Operational revenue",
                    "Net OP Revenue",
                    "Kafil",
                    "Owner",
                    "Investor",
                ]

                ws.row_dimensions[3].height = 40
                for col_idx, text in enumerate(headers, 1):
                    cell = ws.cell(row=3, column=col_idx, value=text)
                    cell.font = bold_font
                    cell.border = thin_border
                    cell.alignment = center_align

                    if col_idx == 11:
                        cell.fill = fill_op_exp
                    elif col_idx == 12:
                        cell.fill = fill_op_rev
                    elif col_idx == 13:
                        cell.fill = fill_net_op
                    else:
                        cell.fill = fill_hdr_blue

                # Q3 border & fill for merged Q2:Q3
                c_q3 = ws.cell(row=3, column=17)
                c_q3.border = thin_border
                c_q3.fill = fill_pl

                # Filter equipments by purchase_date <= (y, m)
                filtered_equipments = []
                for eq in equipments:
                    p_date = eq[2]
                    if p_date is not None and (
                        p_date.year > y or (p_date.year == y and p_date.month > m)
                    ):
                        continue
                    filtered_equipments.append(eq)

                # Data Rows (collect first to detect any decimals per column)
                r_idx = 4
                maint_tot = sal_tot = rent_tot = ins_tot = debt_tot = pwas_tot = (
                    other_tot
                ) = 0.0
                tot_exp_tot = rev_tot = net_rev_tot = kafil_tot = owner_tot = (
                    inv_tot
                ) = pl_tot = 0.0
                rows_buffer = []
                cols_with_decimals = set()

                v = lambda x: "" if x == 0 else round(x, 2)

                for i, eq in enumerate(filtered_equipments, 1):
                    log = next(
                        (item for item in month_logs if item["equipment_id"] == eq[0]),
                        {},
                    )

                    maint = float(log.get("maintenance_cost", 0) or 0)
                    basic = float(log.get("basic_salary", 0) or 0)
                    ot = float(log.get("overtime", 0) or 0)
                    allowance = float(log.get("allowance", 0) or 0)
                    penalty = float(log.get("penalty", 0) or 0)
                    net_sal = (basic + ot + allowance) - penalty
                    rent = float(log.get("santook_rent", 0) or 0)
                    ins = float(log.get("insurance", 0) or 0)
                    debt = float(log.get("debit", 0) or 0)
                    pwas = float(log.get("pwas", 0) or 0)
                    other = float(log.get("other_expense", 0) or 0)

                    op_rev = float(log.get("op_revenue", 0) or 0)

                    tot_op_exp = maint + net_sal + rent + ins + debt + pwas + other
                    net_op_rev = op_rev - tot_op_exp

                    eq_plate_clean = (eq[1] or "").strip().upper()
                    comp_name = (
                        company_map.get(eq_plate_clean, {})
                        .get(y, {})
                        .get(m, "Not Work")
                    )

                    raw_kafil_pct = log.get("kafil_pct")
                    raw_kafil_comm = float(log.get("kafil_comm", 0) or 0)

                    if raw_kafil_pct is not None:
                        kafil_pct_val = float(raw_kafil_pct)
                    elif raw_kafil_comm > 0:
                        kafil_pct_val = 0.0
                    else:
                        is_single_non_we1 = (
                            comp_name != "Not Work"
                            and comp_name != "We1"
                            and "&" not in comp_name
                        )
                        kafil_pct_val = 3.0 if is_single_non_we1 else 0.0

                    if kafil_pct_val > 0 and op_rev > 0:
                        kafil = round((op_rev * kafil_pct_val) / 100.0, 1)
                    else:
                        kafil = raw_kafil_comm

                    owner = float(log.get("owner_comm", 0) or 0)
                    inv = float(log.get("investor_comm", 0) or 0)

                    tot_comm = kafil + owner + inv
                    pl = net_op_rev - tot_comm

                    maint_tot += maint
                    sal_tot += net_sal
                    rent_tot += rent
                    ins_tot += ins
                    debt_tot += debt
                    pwas_tot += pwas
                    other_tot += other
                    tot_exp_tot += tot_op_exp
                    rev_tot += op_rev
                    net_rev_tot += net_op_rev
                    kafil_tot += kafil
                    owner_tot += owner
                    inv_tot += inv
                    pl_tot += pl

                    site_name = site_map.get(eq_plate_clean, {}).get(y, {}).get(m, "")
                    row_data = [
                        i,
                        eq[1],
                        site_name,
                        v(maint),
                        v(net_sal),
                        v(rent),
                        v(ins),
                        v(debt),
                        v(pwas),
                        v(other),
                        v(tot_op_exp),
                        v(op_rev),
                        v(net_op_rev),
                        v(kafil),
                        v(owner),
                        v(inv),
                        v(pl),
                    ]
                    for c_idx in decimal_check_cols:
                        val = row_data[c_idx - 1]
                        if (
                            isinstance(val, (int, float))
                            and abs(val - round(val)) > 1e-9
                        ):
                            cols_with_decimals.add(c_idx)
                    rows_buffer.append((row_data, pl))

                tot_vals = [
                    v(maint_tot),
                    v(sal_tot),
                    v(rent_tot),
                    v(ins_tot),
                    v(debt_tot),
                    v(pwas_tot),
                    v(other_tot),
                    v(tot_exp_tot),
                    v(rev_tot),
                    v(net_rev_tot),
                    v(kafil_tot),
                    v(owner_tot),
                    v(inv_tot),
                    v(pl_tot),
                ]
                for c_offset, t_val in enumerate(tot_vals, 4):
                    if (
                        c_offset in decimal_check_cols
                        and isinstance(t_val, (int, float))
                        and abs(t_val - round(t_val)) > 1e-9
                    ):
                        cols_with_decimals.add(c_offset)

                for row_data, pl in rows_buffer:
                    ws.row_dimensions[r_idx].height = 25
                    for c_idx, val in enumerate(row_data, 1):
                        cell = ws.cell(row=r_idx, column=c_idx, value=val)
                        cell.border = thin_border
                        cell.alignment = center_align
                        if c_idx in cols_with_decimals and isinstance(
                            val, (int, float)
                        ):
                            cell.number_format = "0.00"
                        if c_idx == 11:
                            cell.fill = fill_op_exp
                        elif c_idx == 12:
                            cell.fill = fill_op_rev
                        elif c_idx == 13:
                            cell.fill = fill_net_op
                        elif c_idx == 17:
                            cell.fill = fill_pl
                            if pl < 0:
                                cell.font = Font(color="FF0000")
                    r_idx += 1

                # 🟢 Enable Auto Filter on Data Rows (Row 3, Columns A to Q) before Total
                ws.auto_filter.ref = f"A3:Q{r_idx - 1}"

                # 🟢 Add TOTAL Row (Matching Web Statement)
                ws.merge_cells(f"A{r_idx}:C{r_idx}")
                tot_lbl = ws.cell(row=r_idx, column=1, value="TOTAL")
                tot_lbl.font = bold_font
                tot_lbl.alignment = center_align
                ws.cell(row=r_idx, column=1).border = thin_border
                ws.cell(row=r_idx, column=2).border = thin_border
                ws.cell(row=r_idx, column=3).border = thin_border

                for c_offset, t_val in enumerate(tot_vals, 4):
                    c = ws.cell(row=r_idx, column=c_offset, value=t_val)
                    c.font = bold_font
                    c.border = thin_border
                    c.alignment = center_align
                    if c_offset in cols_with_decimals and isinstance(
                        t_val, (int, float)
                    ):
                        c.number_format = "0.00"
                    if c_offset == 11:
                        c.fill = fill_op_exp
                    elif c_offset == 12:
                        c.fill = fill_op_rev
                    elif c_offset == 13:
                        c.fill = fill_net_op
                    elif c_offset == 17:
                        c.fill = fill_pl
                        if pl_tot < 0:
                            c.font = Font(color="FF0000", bold=True)
                ws.row_dimensions[r_idx].height = 25
                r_idx += 1

                # Formatting Columns width
                equal_width_cols = [2, 5, 7, 8, 9, 10, 14, 15, 16]
                for col in range(1, 18):
                    if col in equal_width_cols:
                        ws.column_dimensions[get_column_letter(col)].width = 15
                    elif col in (3, 17):  # 🟢 Site Name & Profit or Loss Column Width
                        ws.column_dimensions[get_column_letter(col)].width = 18
                    else:
                        ws.column_dimensions[get_column_letter(col)].width = 14

                # 🟢 NEW: Freeze Row 3 and Columns A, B & C (SN, Plate No & Site Name)
                ws.freeze_panes = "D4"

        if len(wb.sheetnames) == 0:
            wb.create_sheet("No Data")

        wb.save(output)
        output.seek(0)

        if from_y == to_y and from_m == to_m:
            filename = f"Monthly_Statement_{month_names[from_m]}_{from_y}.xlsx"
        else:
            filename = f"Statement_Batch_{month_names[from_m]}_{from_y}_To_{month_names[to_m]}_{to_y}.xlsx"

        return Response(
            content=output.getvalue(),
            media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            headers={"Content-Disposition": f"attachment; filename={filename}"},
        )
    except Exception as e:  # noqa: BLE001
        raise HTTPException(status_code=500, detail=str(e))
