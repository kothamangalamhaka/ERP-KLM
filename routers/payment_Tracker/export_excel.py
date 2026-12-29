import io
import os
from collections import defaultdict
from datetime import datetime
from typing import Any, List, Optional

import jwt
import openpyxl
from fastapi import APIRouter, Depends, Header, HTTPException
from fastapi.responses import Response
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter
from pydantic import BaseModel

def verify_payment_tracker_token(authorization: Optional[str] = Header(None)):
    secret = os.getenv("PAYMENT_TRACKER_JWT_SECRET") or os.getenv("JWT_SECRET")
    if not secret or secret == "fallback_secret":
        raise HTTPException(status_code=500, detail="JWT secret not configured")
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Authentication required.")
    raw_token = authorization.split(" ", 1)[1].strip()
    try:
        decoded = jwt.decode(raw_token, secret, algorithms=["HS256"])
    except jwt.ExpiredSignatureError:
        raise HTTPException(status_code=401, detail="Session expired.")
    except Exception:
        raise HTTPException(status_code=401, detail="Invalid session.")
    if decoded.get("module") != "payment_tracker" or decoded.get("scope") or decoded.get("purpose"):
        raise HTTPException(status_code=403, detail="Invalid Payment Tracker token scope.")
    if str(decoded.get("role") or "").lower() not in {"viewer", "editor", "admin", "super_admin"}:
        raise HTTPException(status_code=403, detail="Insufficient permissions.")
    return decoded


router = APIRouter(
    prefix="/py/payment-tracker",
    tags=["Payment Tracker Export"],
    dependencies=[Depends(verify_payment_tracker_token)],
)


class ReceiptItem(BaseModel):
    received_date: Optional[str] = ""
    received_amount: Optional[float] = 0.0
    zoho_payment_record_no: Optional[str] = ""


class PlateItem(BaseModel):
    plate_no: Optional[str] = ""
    subtotal: Optional[float] = 0.0
    deductions: Optional[float] = 0.0
    deduction_note: Optional[str] = ""
    balance_amount: Optional[float] = 0.0


class PaymentTrackerExportRow(BaseModel):
    client_name: Optional[str] = ""
    payment_gap: Optional[Any] = None
    invoice_date: Optional[str] = ""
    supply_month: Optional[str] = ""
    invoice_number: Optional[str] = ""
    plate_nos: Optional[List[str]] = []
    plate_items: Optional[List[PlateItem]] = []
    site_name: Optional[str] = ""
    company: Optional[str] = ""
    subtotal: Optional[float] = 0.0
    deductions: Optional[float] = 0.0
    deduction_note: Optional[str] = ""
    balance_amount: Optional[float] = 0.0
    invoice_amount: Optional[float] = 0.0
    amount_received: Optional[float] = 0.0
    remaining_balance: Optional[float] = 0.0
    receipts: Optional[List[ReceiptItem]] = []
    status_label: Optional[str] = ""
    payment_date: Optional[str] = ""


class PaymentTrackerExportRequest(BaseModel):
    file_name: Optional[str] = None
    rows: List[PaymentTrackerExportRow]


def _num(v: Any) -> float:
    try:
        return round(float(v or 0), 2)
    except (TypeError, ValueError):
        return 0.0


@router.post("/export-excel")
async def export_payment_tracker_excel(payload: PaymentTrackerExportRequest):
    if not payload.rows:
        raise HTTPException(status_code=400, detail="No records to export.")

    try:
        wb = openpyxl.Workbook()

        # Styles
        title_font = Font(name="Calibri", size=14, bold=True, color="FFFFFF")
        section_font = Font(name="Calibri", size=11, bold=True, color="0F172A")
        header_font = Font(name="Calibri", size=11, bold=True, color="FFFFFF")
        data_font = Font(name="Calibri", size=10.5, color="0F172A")
        bold_font = Font(name="Calibri", size=10.5, bold=True, color="0F172A")
        muted_font = Font(name="Calibri", size=10, italic=True, color="475569")

        navy_fill = PatternFill(start_color="0F172A", end_color="0F172A", fill_type="solid")
        sub_navy_fill = PatternFill(start_color="1E293B", end_color="1E293B", fill_type="solid")
        section_fill = PatternFill(start_color="E2E8F0", end_color="E2E8F0", fill_type="solid")
        zebra_fill = PatternFill(start_color="F8FAFC", end_color="F8FAFC", fill_type="solid")
        total_fill = PatternFill(start_color="DBEAFE", end_color="DBEAFE", fill_type="solid")

        thin_side = Side(style="thin", color="CBD5E1")
        dark_side = Side(style="thin", color="0F172A")
        cell_border = Border(left=thin_side, right=thin_side, top=thin_side, bottom=thin_side)
        total_border = Border(left=thin_side, right=thin_side, top=dark_side, bottom=dark_side)

        center_align = Alignment(horizontal="center", vertical="center", wrap_text=True)
        left_align = Alignment(horizontal="left", vertical="center", wrap_text=True)
        right_align = Alignment(horizontal="right", vertical="center", wrap_text=True)
        money_fmt = "#,##0.00"

        # Aggregate summary metrics
        total_count = len(payload.rows)
        total_sub = 0.0
        total_ded = 0.0
        total_bal = 0.0
        total_inv = 0.0
        total_rec = 0.0
        total_rem = 0.0

        status_stats = defaultdict(lambda: {"count": 0, "inv": 0.0, "rec": 0.0, "rem": 0.0})
        client_stats = defaultdict(lambda: {"count": 0, "inv": 0.0, "rec": 0.0, "rem": 0.0, "overdue": 0})
        company_stats = defaultdict(lambda: {"count": 0, "inv": 0.0, "rec": 0.0, "rem": 0.0})

        for r in payload.rows:
            sub = _num(r.subtotal)
            ded = _num(r.deductions)
            bal = _num(r.balance_amount)
            inv = _num(r.invoice_amount)
            rec = _num(r.amount_received)
            rem = _num(r.remaining_balance)

            total_sub += sub
            total_ded += ded
            total_bal += bal
            total_inv += inv
            total_rec += rec
            total_rem += rem

            st = (r.status_label or "Pending").strip() or "Pending"
            status_stats[st]["count"] += 1
            status_stats[st]["inv"] += inv
            status_stats[st]["rec"] += rec
            status_stats[st]["rem"] += rem

            cl = (r.client_name or "Unknown").strip() or "Unknown"
            client_stats[cl]["count"] += 1
            client_stats[cl]["inv"] += inv
            client_stats[cl]["rec"] += rec
            client_stats[cl]["rem"] += rem
            if st.lower() == "overdue":
                client_stats[cl]["overdue"] += 1

            co = (r.company or "Unassigned").strip() or "Unassigned"
            company_stats[co]["count"] += 1
            company_stats[co]["inv"] += inv
            company_stats[co]["rec"] += rec
            company_stats[co]["rem"] += rem

        collection_pct = (total_rec / total_inv * 100.0) if total_inv > 0 else 0.0

        # ==========================================================
        # TAB 1: SUMMARY REPORT
        # ==========================================================
        ws_sum = wb.active
        ws_sum.title = "Summary Report"
        ws_sum.sheet_view.zoomScale = 80
        ws_sum.views.sheetView[0].showGridLines = True

        ws_sum.merge_cells("A1:F1")
        ws_sum["A1"] = "PAYMENT TRACKER — EXECUTIVE SUMMARY REPORT"
        ws_sum["A1"].font = title_font
        ws_sum["A1"].fill = navy_fill
        ws_sum["A1"].alignment = Alignment(horizontal="left", vertical="center", indent=1)
        ws_sum.row_dimensions[1].height = 30

        ws_sum.merge_cells("A2:F2")
        ws_sum["A2"] = f"Generated: {datetime.now().strftime('%d-%b-%Y %I:%M %p')}   |   Total Records: {total_count}"
        ws_sum["A2"].font = muted_font
        ws_sum["A2"].alignment = Alignment(horizontal="left", vertical="center", indent=1)
        ws_sum.row_dimensions[2].height = 20

        # Section A: Financial Overview
        row_idx = 4
        ws_sum.merge_cells(start_row=row_idx, start_column=1, end_row=row_idx, end_column=6)
        ws_sum.cell(row=row_idx, column=1, value="1. OVERALL FINANCIAL SUMMARY").font = section_font
        ws_sum.cell(row=row_idx, column=1).fill = section_fill
        ws_sum.row_dimensions[row_idx].height = 22
        row_idx += 1

        kpi_pairs = [
            ("Total Invoices", total_count, "0", "Collection Rate", f"{collection_pct:.1f}%", "@"),
            ("Total Subtotal", total_sub, money_fmt, "Total Deductions / Add", total_ded, money_fmt),
            ("Balance Amount", total_bal, money_fmt, "Invoice Amount (incl. VAT)", total_inv, money_fmt),
            ("Amount Received", total_rec, money_fmt, "Remaining Balance", total_rem, money_fmt),
        ]
        for l1, v1, fmt1, l2, v2, fmt2 in kpi_pairs:
            c1 = ws_sum.cell(row=row_idx, column=1, value=l1)
            c2 = ws_sum.cell(row=row_idx, column=2, value=v1)
            c3 = ws_sum.cell(row=row_idx, column=4, value=l2)
            c4 = ws_sum.cell(row=row_idx, column=5, value=v2)
            c1.font = bold_font
            c3.font = bold_font
            c2.font = bold_font
            c4.font = bold_font
            c1.alignment = left_align
            c3.alignment = left_align
            c2.alignment = right_align
            c4.alignment = right_align
            c2.number_format = fmt1
            c4.number_format = fmt2
            for col_i in (1, 2, 3, 4, 5, 6):
                cell = ws_sum.cell(row=row_idx, column=col_i)
                cell.border = cell_border
                if row_idx % 2 == 0:
                    cell.fill = zebra_fill
            ws_sum.row_dimensions[row_idx].height = 20
            row_idx += 1

        # Section B: Status Breakdown
        row_idx += 1
        ws_sum.merge_cells(start_row=row_idx, start_column=1, end_row=row_idx, end_column=6)
        ws_sum.cell(row=row_idx, column=1, value="2. STATUS BREAKDOWN").font = section_font
        ws_sum.cell(row=row_idx, column=1).fill = section_fill
        ws_sum.row_dimensions[row_idx].height = 22
        row_idx += 1

        st_headers = ["Status", "Invoices", "Invoice Amount", "Amount Received", "Remaining Balance", "Share %"]
        for c_i, h in enumerate(st_headers, 1):
            cell = ws_sum.cell(row=row_idx, column=c_i, value=h)
            cell.font = header_font
            cell.fill = sub_navy_fill
            cell.alignment = center_align
            cell.border = cell_border
        ws_sum.row_dimensions[row_idx].height = 22
        row_idx += 1

        for st_name in ["Paid", "Overdue", "Due Soon", "Pending"]:
            if st_name not in status_stats:
                continue
            s_obj = status_stats[st_name]
            share = (s_obj["inv"] / total_inv * 100.0) if total_inv > 0 else 0.0
            vals = [st_name, s_obj["count"], round(s_obj["inv"], 2), round(s_obj["rec"], 2), round(s_obj["rem"], 2), f"{share:.1f}%"]
            for c_i, val in enumerate(vals, 1):
                cell = ws_sum.cell(row=row_idx, column=c_i, value=val)
                cell.font = bold_font if c_i == 1 else data_font
                cell.border = cell_border
                if c_i in (2, 6):
                    cell.alignment = center_align
                elif c_i >= 3:
                    cell.alignment = right_align
                    cell.number_format = money_fmt
                else:
                    cell.alignment = left_align
            ws_sum.row_dimensions[row_idx].height = 19
            row_idx += 1

        # Section C: Company Breakdown
        row_idx += 1
        ws_sum.merge_cells(start_row=row_idx, start_column=1, end_row=row_idx, end_column=6)
        ws_sum.cell(row=row_idx, column=1, value="3. COMPANY-WISE SUMMARY").font = section_font
        ws_sum.cell(row=row_idx, column=1).fill = section_fill
        ws_sum.row_dimensions[row_idx].height = 22
        row_idx += 1

        co_headers = ["Company", "Invoices", "Invoice Amount", "Amount Received", "Remaining Balance", "Collection %"]
        for c_i, h in enumerate(co_headers, 1):
            cell = ws_sum.cell(row=row_idx, column=c_i, value=h)
            cell.font = header_font
            cell.fill = sub_navy_fill
            cell.alignment = center_align
            cell.border = cell_border
        ws_sum.row_dimensions[row_idx].height = 22
        row_idx += 1

        for co_name, c_obj in sorted(company_stats.items(), key=lambda x: x[1]["rem"], reverse=True):
            c_pct = (c_obj["rec"] / c_obj["inv"] * 100.0) if c_obj["inv"] > 0 else 0.0
            vals = [co_name, c_obj["count"], round(c_obj["inv"], 2), round(c_obj["rec"], 2), round(c_obj["rem"], 2), f"{c_pct:.1f}%"]
            for c_i, val in enumerate(vals, 1):
                cell = ws_sum.cell(row=row_idx, column=c_i, value=val)
                cell.font = bold_font if c_i == 1 else data_font
                cell.border = cell_border
                if c_i in (2, 6):
                    cell.alignment = center_align
                elif c_i >= 3:
                    cell.alignment = right_align
                    cell.number_format = money_fmt
                else:
                    cell.alignment = left_align
            ws_sum.row_dimensions[row_idx].height = 19
            row_idx += 1

        # Section D: Client-wise Summary
        row_idx += 1
        ws_sum.merge_cells(start_row=row_idx, start_column=1, end_row=row_idx, end_column=6)
        ws_sum.cell(row=row_idx, column=1, value="4. CLIENT-WISE SUMMARY (SORTED BY REMAINING BALANCE)").font = section_font
        ws_sum.cell(row=row_idx, column=1).fill = section_fill
        ws_sum.row_dimensions[row_idx].height = 22
        row_idx += 1

        cl_headers = ["Client Name", "Invoices", "Overdue", "Invoice Amount", "Amount Received", "Remaining Balance"]
        for c_i, h in enumerate(cl_headers, 1):
            cell = ws_sum.cell(row=row_idx, column=c_i, value=h)
            cell.font = header_font
            cell.fill = sub_navy_fill
            cell.alignment = center_align
            cell.border = cell_border
        ws_sum.row_dimensions[row_idx].height = 22
        row_idx += 1

        for cl_name, cl_obj in sorted(client_stats.items(), key=lambda x: x[1]["rem"], reverse=True):
            vals = [cl_name, cl_obj["count"], cl_obj["overdue"], round(cl_obj["inv"], 2), round(cl_obj["rec"], 2), round(cl_obj["rem"], 2)]
            for c_i, val in enumerate(vals, 1):
                cell = ws_sum.cell(row=row_idx, column=c_i, value=val)
                cell.font = bold_font if c_i == 1 else data_font
                cell.border = cell_border
                if c_i in (2, 3):
                    cell.alignment = center_align
                elif c_i >= 4:
                    cell.alignment = right_align
                    cell.number_format = money_fmt
                else:
                    cell.alignment = left_align
            ws_sum.row_dimensions[row_idx].height = 19
            row_idx += 1

        sum_widths = [34, 16, 18, 22, 22, 22]
        for idx_w, w in enumerate(sum_widths, 1):
            ws_sum.column_dimensions[get_column_letter(idx_w)].width = w

        # ==========================================================
        # TAB 2: PAYMENT TRACKER DATA (FREEZE HEADER + AUTOFILTER + 80% ZOOM)
        # ==========================================================
        ws_data = wb.create_sheet(title="Payment Tracker")
        ws_data.sheet_view.zoomScale = 80
        ws_data.freeze_panes = "A2"

        headers = [
            "SN",
            "Client Name",
            "Payment Gap",
            "Invoice Date",
            "Supply Month",
            "Invoice Number",
            "Plate No",
            "Site Name",
            "Company",
            "Subtotal",
            "Deductions",
            "Deduction Note",
            "Balance Amount",
            "Invoice Amount",
            "Amount Received",
            "Amount Received Date",
            "Remaining Balance",
            "Zoho Record No",
            "Over Due Status",
            "Payment Date",
        ]

        for col_i, h_text in enumerate(headers, 1):
            cell = ws_data.cell(row=1, column=col_i, value=h_text)
            cell.font = header_font
            cell.fill = navy_fill
            cell.alignment = center_align
            cell.border = cell_border
        ws_data.row_dimensions[1].height = 26

        numeric_cols = {10, 11, 13, 14, 15, 17}
        center_cols = {1, 3, 4, 5, 16, 19, 20}

        for idx, r in enumerate(payload.rows, 1):
            r_num = idx + 1
            plates_str = "\n".join(r.plate_nos or []) if r.plate_nos else "-"
            rec_dates = "\n".join([rc.received_date for rc in (r.receipts or []) if rc.received_date]) or "-"
            zoho_nos = "\n".join([rc.zoho_payment_record_no for rc in (r.receipts or []) if rc.zoho_payment_record_no]) or "-"
            gap_str = f"{r.payment_gap} Days" if r.payment_gap is not None else "-"

            has_multi_items = bool(r.plate_items and len(r.plate_items) > 1)
            sub_val = (
                "\n".join(f"{_num(it.subtotal):,.2f}" for it in r.plate_items)
                if has_multi_items
                else _num(r.subtotal)
            )
            ded_val = (
                "\n".join(f"{_num(it.deductions):,.2f}" for it in r.plate_items)
                if has_multi_items
                else _num(r.deductions)
            )
            ded_note_val = (
                "\n".join((it.deduction_note or "-") for it in r.plate_items)
                if has_multi_items
                else (r.deduction_note or "-")
            )
            bal_val = (
                "\n".join(f"{_num(it.balance_amount):,.2f}" for it in r.plate_items)
                if has_multi_items
                else _num(r.balance_amount)
            )

            row_vals = [
                idx,
                r.client_name or "-",
                gap_str,
                r.invoice_date or "-",
                r.supply_month or "-",
                r.invoice_number or "-",
                plates_str,
                r.site_name or "-",
                r.company or "-",
                sub_val,
                ded_val,
                ded_note_val,
                bal_val,
                _num(r.invoice_amount),
                _num(r.amount_received),
                rec_dates,
                _num(r.remaining_balance),
                zoho_nos,
                r.status_label or "-",
                r.payment_date or "-",
            ]

            line_count = max(
                1,
                plates_str.count("\n") + 1,
                rec_dates.count("\n") + 1,
                len(r.plate_items or []),
            )
            ws_data.row_dimensions[r_num].height = max(20, line_count * 15)

            for col_i, val in enumerate(row_vals, 1):
                cell = ws_data.cell(row=r_num, column=col_i, value=val)
                cell.font = bold_font if col_i in (2, 13, 14) else data_font
                cell.border = cell_border
                if idx % 2 == 0:
                    cell.fill = zebra_fill

                if col_i in numeric_cols:
                    cell.alignment = right_align
                    if isinstance(val, (int, float)):
                        cell.number_format = money_fmt
                elif col_i in center_cols:
                    cell.alignment = center_align
                else:
                    cell.alignment = left_align

                if col_i == 19:
                    st_low = str(val).lower()
                    if st_low == "overdue":
                        cell.font = Font(name="Calibri", size=10.5, bold=True, color="DC2626")
                    elif st_low == "paid":
                        cell.font = Font(name="Calibri", size=10.5, bold=True, color="16A34A")
                    elif st_low == "due soon":
                        cell.font = Font(name="Calibri", size=10.5, bold=True, color="D97706")

        last_data_row = len(payload.rows) + 1
        ws_data.auto_filter.ref = f"A1:{get_column_letter(len(headers))}{last_data_row}"

        # Totals Row
        tot_row = last_data_row + 1
        ws_data.row_dimensions[tot_row].height = 24
        for col_i in range(1, len(headers) + 1):
            cell = ws_data.cell(row=tot_row, column=col_i)
            cell.fill = total_fill
            cell.border = total_border
            cell.font = bold_font

        ws_data.cell(row=tot_row, column=2, value="GRAND TOTAL").alignment = left_align
        tot_map = {
            10: round(total_sub, 2),
            11: round(total_ded, 2),
            13: round(total_bal, 2),
            14: round(total_inv, 2),
            15: round(total_rec, 2),
            17: round(total_rem, 2),
        }
        for c_i, t_val in tot_map.items():
            c = ws_data.cell(row=tot_row, column=c_i, value=t_val)
            c.alignment = right_align
            c.number_format = money_fmt

        col_widths = [6, 28, 13, 14, 15, 18, 16, 22, 16, 15, 14, 24, 16, 16, 16, 18, 17, 18, 14, 14]
        for idx_w, w in enumerate(col_widths, 1):
            ws_data.column_dimensions[get_column_letter(idx_w)].width = w

        output = io.BytesIO()
        wb.save(output)
        output.seek(0)

        safe_name = (payload.file_name or f"Payment_Tracker_{datetime.now().strftime('%Y-%m-%d')}.xlsx").replace('"', "")
        if not safe_name.lower().endswith(".xlsx"):
            safe_name += ".xlsx"

        return Response(
            content=output.getvalue(),
            media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            headers={"Content-Disposition": f'attachment; filename="{safe_name}"'},
        )
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Excel export failed: {exc}")
