import os
from datetime import date
from io import BytesIO
from typing import Optional
import psycopg2
from psycopg2.extras import RealDictCursor
from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import StreamingResponse
import openpyxl
from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
from dotenv import load_dotenv

from .auth import verify_lumin_token
from .invoice_tracker import get_invoices
from .vendor_payment_tracker import get_vendor_bills
from .freelancer_tracker import get_freelancer_entries

load_dotenv()

router = APIRouter(
    prefix="/lumin-magesh/financial-analisis",
    tags=["Lumin Magesh - Financial Analisis"],
)


def get_db_connection():
    return psycopg2.connect(
        host=os.getenv("DB_HOST", "localhost"),
        database=os.getenv("DB_NAME", "erp_database"),
        user=os.getenv("DB_USER", "postgres"),
        password=os.getenv("DB_PASS", ""),
        port=os.getenv("DB_PORT", "5432"),
    )


@router.get("/health")
def health_check(_: dict = Depends(verify_lumin_token)):
    return {"status": "ok", "module": "financial_analisis"}


def _build_month_filter(expr: str, start_m: Optional[str], end_m: Optional[str]):
    clauses = []
    params = []
    if start_m:
        clauses.append(f"{expr} >= %s")
        params.append(start_m)
    if end_m:
        clauses.append(f"{expr} <= %s")
        params.append(end_m)
    if not clauses:
        return "", []
    return " WHERE " + " AND ".join(clauses), params


def _compute_summary(cur, eff_start: Optional[str], eff_end: Optional[str]):
    inv_where, inv_params = _build_month_filter(
        "COALESCE(NULLIF(TRIM(invoice_month), ''), TO_CHAR(invoice_date, 'YYYY-MM'))",
        eff_start,
        eff_end,
    )
    cur.execute(
        f"SELECT COALESCE(SUM(invoice_amount), 0) AS total FROM lumin_magesh_invoices{inv_where}",
        inv_params,
    )
    invoice_total = float(cur.fetchone()["total"] or 0)

    ven_where, ven_params = _build_month_filter(
        "COALESCE(NULLIF(TRIM(bill_month), ''), TO_CHAR(invoice_date, 'YYYY-MM'))",
        eff_start,
        eff_end,
    )
    cur.execute(
        f"SELECT COALESCE(SUM(invoice_amount), 0) AS total FROM lumin_magesh_vendor_bills{ven_where}",
        ven_params,
    )
    vendor_total = float(cur.fetchone()["total"] or 0)

    free_where, free_params = _build_month_filter(
        "COALESCE(NULLIF(TRIM(timesheet_month), ''), TO_CHAR(submission_date, 'YYYY-MM'))",
        eff_start,
        eff_end,
    )
    cur.execute(
        f"SELECT COALESCE(SUM(total_amount), 0) AS total FROM lumin_magesh_freelancer_entries{free_where}",
        free_params,
    )
    freelancer_total = float(cur.fetchone()["total"] or 0)

    total_dr = round(invoice_total, 2)
    total_cr = round(vendor_total + freelancer_total, 2)
    diff = round(total_dr - total_cr, 2)

    if diff > 0:
        balance_type = "gain"
        balance_label = "Gross Gain C/F"
        balance_dr = 0.0
        balance_cr = diff
    elif diff < 0:
        balance_type = "loss"
        balance_label = "Gross Loss C/F"
        balance_dr = abs(diff)
        balance_cr = 0.0
    else:
        balance_type = "balanced"
        balance_label = "Balanced (Nil)"
        balance_dr = 0.0
        balance_cr = 0.0

    balanced_total = round(max(total_dr, total_cr), 2)

    pay_where, pay_params = _build_month_filter(
        "TO_CHAR(payment_date, 'YYYY-MM')", eff_start, eff_end
    )
    cur.execute(
        f"SELECT COALESCE(SUM(received_amount), 0) AS total FROM lumin_magesh_payments{pay_where}",
        pay_params,
    )
    received_total = float(cur.fetchone()["total"] or 0)

    cur.execute(
        f"SELECT COALESCE(SUM(amount_paid), 0) AS total FROM lumin_magesh_vendor_payments{pay_where}",
        pay_params,
    )
    vendor_paid_total = float(cur.fetchone()["total"] or 0)

    cur.execute(
        f"SELECT COALESCE(SUM(amount_paid), 0) AS total FROM lumin_magesh_freelancer_payments{pay_where}",
        pay_params,
    )
    freelancer_paid_total = float(cur.fetchone()["total"] or 0)

    cash_dr = round(received_total, 2)
    cash_cr = round(vendor_paid_total + freelancer_paid_total, 2)
    cash_diff = round(cash_dr - cash_cr, 2)

    if cash_diff > 0:
        cash_balance_type = "bank"
        cash_balance_label = "Cash Available at Bank"
        cash_balance_dr = 0.0
        cash_balance_cr = cash_diff
    elif cash_diff < 0:
        cash_balance_type = "reserve"
        cash_balance_label = "Payment made through Reserve"
        cash_balance_dr = abs(cash_diff)
        cash_balance_cr = 0.0
    else:
        cash_balance_type = "balanced"
        cash_balance_label = "Balanced (Nil)"
        cash_balance_dr = 0.0
        cash_balance_cr = 0.0

    cash_balanced_total = round(max(cash_dr, cash_cr), 2)

    # Section 3: Cash/Reserve B/F + Remaining Receivables & Payables
    bf_label = cash_balance_label if cash_balance_type != "balanced" else "Cash / Reserve B/F"
    bf_dr = cash_balance_cr if cash_balance_type == "bank" else 0.0
    bf_cr = cash_balance_dr if cash_balance_type == "reserve" else 0.0

    rem_receivables = round(invoice_total - received_total, 2)
    rem_vendor_payable = round(vendor_total - vendor_paid_total, 2)
    rem_freelancer_payable = round(freelancer_total - freelancer_paid_total, 2)

    rem_dr = round(bf_dr + rem_receivables, 2)
    rem_cr = round(bf_cr + rem_vendor_payable + rem_freelancer_payable, 2)
    rem_diff = round(rem_dr - rem_cr, 2)

    if rem_diff > 0:
        rem_balance_type = "gain"
        rem_balance_label = "Net Gain"
        rem_balance_dr = 0.0
        rem_balance_cr = rem_diff
    elif rem_diff < 0:
        rem_balance_type = "loss"
        rem_balance_label = "Net Loss"
        rem_balance_dr = abs(rem_diff)
        rem_balance_cr = 0.0
    else:
        rem_balance_type = "balanced"
        rem_balance_label = "Balanced (Nil)"
        rem_balance_dr = 0.0
        rem_balance_cr = 0.0

    rem_balanced_total = round(max(rem_dr, rem_cr), 2)

    return {
        "invoice_total": total_dr,
        "vendor_total": round(vendor_total, 2),
        "freelancer_total": round(freelancer_total, 2),
        "total_dr": total_dr,
        "total_cr": total_cr,
        "balance_type": balance_type,
        "balance_label": balance_label,
        "balance_dr": balance_dr,
        "balance_cr": balance_cr,
        "balanced_total": balanced_total,
        "received_total": cash_dr,
        "vendor_paid_total": round(vendor_paid_total, 2),
        "freelancer_paid_total": round(freelancer_paid_total, 2),
        "cash_balance_type": cash_balance_type,
        "cash_balance_label": cash_balance_label,
        "cash_balance_dr": cash_balance_dr,
        "cash_balance_cr": cash_balance_cr,
        "cash_balanced_total": cash_balanced_total,
        "bf_label": bf_label,
        "bf_dr": bf_dr,
        "bf_cr": bf_cr,
        "rem_receivables": rem_receivables,
        "rem_vendor_payable": rem_vendor_payable,
        "rem_freelancer_payable": rem_freelancer_payable,
        "rem_balance_type": rem_balance_type,
        "rem_balance_label": rem_balance_label,
        "rem_balance_dr": rem_balance_dr,
        "rem_balance_cr": rem_balance_cr,
        "rem_balanced_total": rem_balanced_total,
    }


def _resolve_period(mode: str, month: Optional[str], start_month: Optional[str], end_month: Optional[str]):
    eff_start = None
    eff_end = None
    label = "All Months"
    if mode == "single" and month:
        eff_start = month.strip()
        eff_end = month.strip()
        label = f"Month: {eff_start}"
    elif mode == "range":
        eff_start = start_month.strip() if start_month else None
        eff_end = end_month.strip() if end_month else None
        if eff_start and eff_end and eff_start > eff_end:
            eff_start, eff_end = eff_end, eff_start
        if eff_start or eff_end:
            label = f"Period: {eff_start or '...'} to {eff_end or '...'}"
    return eff_start, eff_end, label


@router.get("/summary")
def get_financial_summary(
    mode: str = Query("all"),
    month: Optional[str] = Query(None),
    start_month: Optional[str] = Query(None),
    end_month: Optional[str] = Query(None),
    _: dict = Depends(verify_lumin_token),
):
    eff_start, eff_end, _ = _resolve_period(mode, month, start_month, end_month)
    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor(cursor_factory=RealDictCursor)
        return _compute_summary(cur, eff_start, eff_end)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Database error: {str(e)}")
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()


def _write_statement_sheet(ws, title: str, data: dict):
    header_fill = PatternFill(start_color="00B0F0", end_color="00B0F0", fill_type="solid")
    header_font = Font(bold=True, color="FFFFFF")
    bold_font = Font(bold=True)
    gain_fill = PatternFill(start_color="D1FAE5", end_color="D1FAE5", fill_type="solid")
    gain_font = Font(bold=True, color="065F46")
    loss_fill = PatternFill(start_color="FEE2E2", end_color="FEE2E2", fill_type="solid")
    loss_font = Font(bold=True, color="991B1B")
    total_fill = PatternFill(start_color="E2E8F0", end_color="E2E8F0", fill_type="solid")
    thin = Side(style="thin", color="CBD5E1")
    border = Border(left=thin, right=thin, top=thin, bottom=thin)

    ws.append([title])
    ws["A1"].font = Font(bold=True, size=13)
    ws.append([])

    rows = [
        ("SN", "Particulars", "Dr Amount", "Cr Amount", "header"),
        (1, "Invoice Amount (Invoice Tracker Total)", data["invoice_total"], None, None),
        (2, "Payable amount to vendor/supplier (Vendor Payment Tracker Total)", None, data["vendor_total"], None),
        (3, "Payable amount to Freelancer (Freelancer Tracker Total)", None, data["freelancer_total"], None),
        (4, data["balance_label"], data["balance_dr"] or None, data["balance_cr"] or None, data["balance_type"]),
        ("", "Total", data["balanced_total"], data["balanced_total"], "total"),
        (None, None, None, None, "blank"),
        ("SN", "Particulars", "Dr Amount", "Cr Amount", "header"),
        (1, "Actual Received Invoice Receivables (Invoice Tracker Total Received)", data["received_total"], None, None),
        (2, "Paid Amount to vendor/supplier (Vendor Payment Tracker Amount Paid)", None, data["vendor_paid_total"], None),
        (3, "Paid Amount to Freelancer (Freelancer Tracker Amount Paid)", None, data["freelancer_paid_total"], None),
        (4, data["cash_balance_label"], data["cash_balance_dr"] or None, data["cash_balance_cr"] or None, data["cash_balance_type"]),
        ("", "Total", data["cash_balanced_total"], data["cash_balanced_total"], "total"),
        (None, None, None, None, "blank"),
        ("SN", "Particulars", "Dr Amount", "Cr Amount", "header"),
        (1, f"{data['bf_label']} (B/F)", data["bf_dr"] or None, data["bf_cr"] or None, None),
        (2, "Remaining Invoice Receivables", data["rem_receivables"], None, None),
        (3, "Remaining Payable to vendor/supplier", None, data["rem_vendor_payable"], None),
        (4, "Remaining Payable to Freelancer", None, data["rem_freelancer_payable"], None),
        (5, data["rem_balance_label"], data["rem_balance_dr"] or None, data["rem_balance_cr"] or None, data["rem_balance_type"]),
        ("", "Total", data["rem_balanced_total"], data["rem_balanced_total"], "total"),
    ]

    for sr, part, dr, cr, style_tag in rows:
        if style_tag == "blank":
            ws.append([])
            continue
        if style_tag == "header":
            ws.append([sr, part, dr, cr])
            r_idx = ws.max_row
            for c in range(1, 5):
                cell = ws.cell(row=r_idx, column=c)
                cell.fill = header_fill
                cell.font = header_font
                cell.alignment = Alignment(horizontal="center" if c == 1 else ("right" if c >= 3 else "left"), vertical="center")
                cell.border = border
            continue
        ws.append([sr, part, dr if dr is not None else "-", cr if cr is not None else "-"])
        r_idx = ws.max_row
        for c in range(1, 5):
            cell = ws.cell(row=r_idx, column=c)
            cell.border = border
            if c == 1:
                cell.alignment = Alignment(horizontal="center")
            elif c >= 3:
                cell.alignment = Alignment(horizontal="right")
                if isinstance(cell.value, (int, float)):
                    cell.number_format = "#,##0.00"
            if style_tag in ("gain", "bank"):
                cell.fill = gain_fill
                cell.font = gain_font
            elif style_tag in ("loss", "reserve"):
                cell.fill = loss_fill
                cell.font = loss_font
            elif style_tag == "total":
                cell.fill = total_fill
                cell.font = bold_font

    ws.column_dimensions["A"].width = 8
    ws.column_dimensions["B"].width = 58
    ws.column_dimensions["C"].width = 18
    ws.column_dimensions["D"].width = 18


def _autofit_sheet(ws):
    for col in ws.columns:
        max_len = 0
        col_letter = col[0].column_letter
        for cell in col:
            val = str(cell.value or "")
            for line in val.split("\n"):
                if len(line) > max_len:
                    max_len = len(line)
        ws.column_dimensions[col_letter].width = min(max_len + 4, 42)


@router.get("/export-excel")
def export_financial_excel(
    mode: str = Query("all"),
    month: Optional[str] = Query(None),
    start_month: Optional[str] = Query(None),
    end_month: Optional[str] = Query(None),
    _: dict = Depends(verify_lumin_token),
):
    eff_start, eff_end, period_label = _resolve_period(mode, month, start_month, end_month)
    has_period = bool(eff_start or eff_end)

    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor(cursor_factory=RealDictCursor)
        all_summary = _compute_summary(cur, None, None)
        period_summary = _compute_summary(cur, eff_start, eff_end) if has_period else all_summary
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()

    invoices = get_invoices()
    vendor_bills = get_vendor_bills()
    freelancer_entries = get_freelancer_entries()

    wb = openpyxl.Workbook()
    header_fill = PatternFill(start_color="00B0F0", end_color="00B0F0", fill_type="solid")
    header_font = Font(bold=True, color="FFFFFF")

    # 1. Selected Period Statement Tab (if Single Month or Period chosen) + All Months Statement Tab
    if has_period:
        ws_period = wb.active
        ws_period.title = "Period Statement"
        _write_statement_sheet(ws_period, f"Financial Analisis Statement ({period_label})", period_summary)

        ws_all = wb.create_sheet(title="All Months Statement")
        _write_statement_sheet(ws_all, "Financial Analisis Statement (All Months)", all_summary)
    else:
        ws_all = wb.active
        ws_all.title = "All Months Statement"
        _write_statement_sheet(ws_all, "Financial Analisis Statement (All Months)", all_summary)

    # 4. Invoice Tracker Tab
    ws_inv = wb.create_sheet(title="Invoice Tracker")
    inv_headers = [
        "SN No", "Invoice Date", "Supply Month", "Invoice No", "Client Name", "Project Name",
        "Invoice Amount", "Payment Gap (Days)", "Payment Due Date",
        "Received Dates", "Received Amounts", "Total Received",
        "Remaining Amount", "Overdue Days", "Payment Status"
    ]
    ws_inv.append(inv_headers)
    for c in range(1, len(inv_headers) + 1):
        cell = ws_inv.cell(row=1, column=c)
        cell.fill = header_fill
        cell.font = header_font
        cell.alignment = Alignment(horizontal="center", vertical="center")
    ws_inv.freeze_panes = "A2"
    ws_inv.auto_filter.ref = f"A1:O{len(invoices) + 1}"
    for idx, inv in enumerate(invoices, 1):
        inv_dt = date.fromisoformat(inv["invoice_date"]) if inv["invoice_date"] else ""
        due_dt = date.fromisoformat(inv["due_date"]) if inv["due_date"] else ""
        rec_dates = "\n".join([p["payment_date"] for p in inv["payments"]]) if inv["payments"] else "-"
        rec_amts = "\n".join([f"{p['received_amount']:.2f}" for p in inv["payments"]]) if inv["payments"] else "0.00"
        ws_inv.append([
            idx, inv_dt, inv.get("invoice_month", ""), inv["invoice_no"], inv["client_name"],
            inv["project_name"], inv["invoice_amount"], inv["payment_gap"], due_dt,
            rec_dates, rec_amts, inv["total_received"], inv["remaining_amount"],
            inv["overdue_days"], inv["overdue_status"]
        ])
    _autofit_sheet(ws_inv)

    # 5. Vendor Payment Tracker Tab
    ws_ven = wb.create_sheet(title="Vendor Payment Tracker")
    ven_headers = [
        "SN No", "Vendor / Supplier Name", "Category", "PO / Ref No.",
        "Vendor Invoice No.", "Bill Month", "Invoice Date", "Invoice Amount (SAR)", "Credit Days Gap",
        "Due Date", "Payment Date", "Amount Paid (SAR)", "Balance Due (SAR)",
        "Overdue Days", "Payment Status", "Remarks"
    ]
    ws_ven.append(ven_headers)
    for c in range(1, len(ven_headers) + 1):
        cell = ws_ven.cell(row=1, column=c)
        cell.fill = header_fill
        cell.font = header_font
        cell.alignment = Alignment(horizontal="center", vertical="center")
    ws_ven.freeze_panes = "A2"
    ws_ven.auto_filter.ref = f"A1:P{len(vendor_bills) + 1}"
    for idx, b in enumerate(vendor_bills, 1):
        inv_dt = date.fromisoformat(b["invoice_date"]) if b["invoice_date"] else ""
        due_dt = date.fromisoformat(b["due_date"]) if b["due_date"] else ""
        pay_dates = "\n".join([p["payment_date"] for p in b["payments"]]) if b["payments"] else "-"
        pay_amts = "\n".join([f"{p['amount_paid']:.2f}" for p in b["payments"]]) if b["payments"] else "0.00"
        ws_ven.append([
            idx, b["vendor_name"], b["category_goods"], b["po_ref_no"],
            b["vendor_invoice_no"], b.get("bill_month", ""), inv_dt, b["invoice_amount"], b["credit_days_gap"],
            due_dt, pay_dates, pay_amts, b["balance_due"],
            b["overdue_days"], b["payment_status"], b["remarks"]
        ])
    _autofit_sheet(ws_ven)

    # 6. Freelancer Tracker Tab
    ws_free = wb.create_sheet(title="Freelancer Tracker")
    free_headers = [
        "SN No", "Freelancer Name", "Service / Role", "Project Name",
        "Timesheet Month", "Submission Date", "Worked Units", "Rate / Unit",
        "Total Amount", "Payment Gap (Days)", "Due Date", "Payment Dates",
        "Amount Paid", "Balance Due", "Overdue Days", "Payment Status", "Bank / Method", "Remarks"
    ]
    ws_free.append(free_headers)
    for c in range(1, len(free_headers) + 1):
        cell = ws_free.cell(row=1, column=c)
        cell.fill = header_fill
        cell.font = header_font
        cell.alignment = Alignment(horizontal="center", vertical="center")
    ws_free.freeze_panes = "A2"
    ws_free.auto_filter.ref = f"A1:R{len(freelancer_entries) + 1}"
    for idx, e in enumerate(freelancer_entries, 1):
        sub_dt = date.fromisoformat(e["submission_date"]) if e["submission_date"] else ""
        due_dt = date.fromisoformat(e["due_date"]) if e["due_date"] else ""
        pay_dates = "\n".join([p["payment_date"] for p in e["payments"]]) if e["payments"] else "-"
        pay_amts = "\n".join([f"{p['amount_paid']:.2f}" for p in e["payments"]]) if e["payments"] else "0.00"
        ws_free.append([
            idx, e["freelancer_name"], e["service_role"], e["project_name"],
            e.get("timesheet_month", ""), sub_dt, e["worked_units"], e["rate_per_unit"],
            e["total_amount"], e["payment_gap"], due_dt, pay_dates,
            pay_amts, e["balance_due"], e["overdue_days"], e["payment_status"],
            e["bank_method"], e["remarks"]
        ])
    _autofit_sheet(ws_free)

    output = BytesIO()
    wb.save(output)
    output.seek(0)
    return StreamingResponse(
        output,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": "attachment; filename=Financial_Analisis_Report.xlsx"},
    )