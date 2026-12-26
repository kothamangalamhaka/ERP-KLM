import os
import io
import hmac
from datetime import datetime, timedelta, timezone
from typing import Optional
import jwt
import psycopg2
from psycopg2.extras import RealDictCursor
from fastapi import APIRouter, Depends, Header, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel
import openpyxl
from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
from openpyxl.utils import get_column_letter

router = APIRouter(prefix="/py/johns-report", tags=["Johns Report"])
JWT_ALGO = "HS256"

def _get_jwt_secret() -> str:
    secret = os.getenv("JWT_SECRET")
    if not secret or secret == "fallback_secret":
        raise HTTPException(status_code=500, detail="JWT_SECRET not configured")
    return secret

def verify_johns_report_token(authorization: Optional[str] = Header(None)):
    secret = _get_jwt_secret()
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="No token provided")
    raw_token = authorization.split(" ", 1)[1].strip()
    try:
        decoded = jwt.decode(raw_token, secret, algorithms=[JWT_ALGO])
    except jwt.ExpiredSignatureError:
        raise HTTPException(status_code=401, detail="Session expired")
    except Exception:
        raise HTTPException(status_code=401, detail="Invalid session")
    if decoded.get("scope") != "johns_report":
        raise HTTPException(status_code=403, detail="Access Denied: Invalid token scope.")
    return decoded

def get_db_connection():
    return psycopg2.connect(
        dbname=os.getenv("DB_NAME"),
        user=os.getenv("DB_USER"),
        password=os.getenv("DB_PASS"),
        host=os.getenv("DB_HOST", "localhost"),
        port=os.getenv("DB_PORT", "5432")
    )

class MonthItem(BaseModel):
    m: str
    y: int

class FetchBatchPayload(BaseModel):
    months: list[MonthItem]

class ExcelSheetPayload(BaseModel):
    sheet_name: str
    rows: list[list]
    custom_headers: dict = {}
    is_summary: bool = False
    is_master: bool = False
    is_net_supplier: bool = False
    ns_detailed: bool = False
    ns_months: list[str] = []

class ExportPayload(BaseModel):
    file_name: str
    sheets: list[ExcelSheetPayload]

class VerifyCodePayload(BaseModel):
    code: str

class CreateBackupPayload(BaseModel):
    backup_name: str
    period_range: str
    report_data: dict

class DeleteBackupPayload(BaseModel):
    pass_key: str

@router.post("/verify-code")
def verify_security_code(payload: VerifyCodePayload):
    valid_code = os.getenv("JOHN_REPORT_CODE")
    if not valid_code:
        return {"success": False, "message": "JOHN_REPORT_CODE is not configured!"}
    if hmac.compare_digest(payload.code, valid_code):
        secret = _get_jwt_secret()
        token = jwt.encode(
            {
                "scope": "johns_report",
                "exp": datetime.now(timezone.utc) + timedelta(hours=12),
            },
            secret,
            algorithm=JWT_ALGO,
        )
        return {"success": True, "token": token}
    return {"success": False, "message": "Invalid Security Code!"}

@router.post("/create-backup")
def create_report_backup(
    payload: CreateBackupPayload,
    current_session: dict = Depends(verify_johns_report_token),
):
    try:
        conn = get_db_connection()
        cur = conn.cursor()
        cur.execute(
            """
            INSERT INTO johns_report_backups (backup_name, period_range, report_data)
            VALUES (%s, %s, %s::jsonb)
            RETURNING id, created_at
            """,
            (payload.backup_name, payload.period_range, psycopg2.extras.Json(payload.report_data))
        )
        res = cur.fetchone()
        conn.commit()
        cur.close()
        conn.close()
        return {"success": True, "message": "Backup created successfully!", "id": res[0], "created_at": res[1]}
    except Exception as e:
        return {"success": False, "message": str(e)}

@router.get("/list-backups")
def get_backup_list(current_session: dict = Depends(verify_johns_report_token)):
    try:
        conn = get_db_connection()
        cur = conn.cursor(cursor_factory=RealDictCursor)
        cur.execute(
            """
            SELECT id, backup_name, period_range, TO_CHAR(created_at, 'YYYY-MM-DD HH24:MI:SS') as created_at
            FROM johns_report_backups
            ORDER BY id DESC
            """
        )
        backups = cur.fetchall()
        cur.close()
        conn.close()
        return {"success": True, "data": backups}
    except Exception as e:
        return {"success": False, "message": str(e)}

@router.get("/get-backup/{backup_id}")
def get_backup_detail(
    backup_id: int,
    current_session: dict = Depends(verify_johns_report_token),
):
    try:
        conn = get_db_connection()
        cur = conn.cursor(cursor_factory=RealDictCursor)
        cur.execute(
            "SELECT id, backup_name, period_range, report_data, TO_CHAR(created_at, 'YYYY-MM-DD HH24:MI:SS') as created_at FROM johns_report_backups WHERE id = %s",
            (backup_id,)
        )
        backup = cur.fetchone()
        cur.close()
        conn.close()
        if not backup:
            return {"success": False, "message": "Backup not found."}
        return {"success": True, "data": backup}
    except Exception as e:
        return {"success": False, "message": str(e)}

@router.post("/delete-backup/{backup_id}")
def delete_report_backup(
    backup_id: int,
    payload: DeleteBackupPayload,
    current_session: dict = Depends(verify_johns_report_token),
):
    try:
        valid_key = os.getenv("JOHN_REPORT_DELETE_KEY")
        if not valid_key:
            return {"success": False, "message": "JOHN_REPORT_DELETE_KEY is not configured!"}
        if payload.pass_key != valid_key:
            return {"success": False, "message": "Invalid Delete Pass Key!"}

        conn = get_db_connection()
        cur = conn.cursor()
        cur.execute("DELETE FROM johns_report_backups WHERE id = %s", (backup_id,))
        conn.commit()
        cur.close()
        conn.close()
        return {"success": True, "message": "Backup deleted successfully!"}
    except Exception as e:
        return {"success": False, "message": str(e)}

@router.post("/fetch-data")
def fetch_report_data(
    payload: FetchBatchPayload,
    current_session: dict = Depends(verify_johns_report_token),
):
    try:
        conn = get_db_connection()
        cur = conn.cursor(cursor_factory=RealDictCursor)

        full_months = [f"{item.m} {item.y}" for item in payload.months]

        cur.execute("SELECT plate_no, owner_name, site_name, vehicle_type, vat FROM timesheet_vehicles")
        vehicles = cur.fetchall()

        cur.execute("SELECT plate_no, site_name, work_start_date, work_end_date, rate, field_co, site_co, vehicle_type, status FROM vehicle_site_log")
        sites = cur.fetchall()

        cur.execute("SELECT plate_no, driver_name, work_start_date, work_end_date FROM vehicle_driver_log")
        drivers = cur.fetchall()

        cur.execute("SELECT plate_no, record_date, calc_time, bd, month, year FROM timesheet_daily_records WHERE (month, year::int) IN %s", (tuple((item.m, item.y) for item in payload.months),))
        timesheets = cur.fetchall()

        month_patterns = list(set(full_months + [f"{item.m[:3]} {item.y}" for item in payload.months] + [f"{item.m[:3]}-{item.y}" for item in payload.months]))
        cur.execute("SELECT * FROM invoice_records WHERE TRIM(month) = ANY(%s) OR UPPER(TRIM(month)) = ANY(%s)", (month_patterns, [m.upper() for m in month_patterns]))
        invoices = cur.fetchall()

        cur.execute("SELECT * FROM billing_records WHERE billing_month = ANY(%s)", (full_months,))
        billing = cur.fetchall()

        cur.execute("SELECT plate_no, owner_name, vat, work_start_date, work_end_date, status FROM vehicle_owner_log")
        owners = cur.fetchall()

        cur.execute("SELECT plate_no, site_name, rate, work_start_date, work_end_date, status FROM vehicle_rate_log")
        rates = cur.fetchall()

        cur.execute("SELECT old_plate_no, new_plate_no, TO_CHAR(change_date, 'YYYY-MM-DD') as change_date FROM vehicle_plate_log ORDER BY change_date ASC")
        plate_changes = cur.fetchall()

        cur.close()
        conn.close()

        return {
            "success": True,
            "vehicles": vehicles,
            "sites": sites,
            "drivers": drivers,
            "timesheets": timesheets,
            "invoices": invoices,
            "billing": billing,
            "owners": owners,
            "rates": rates,
            "plateChanges": plate_changes
        }
    except Exception as e:
        return {"success": False, "message": str(e)}

@router.post("/export-excel")
def export_johns_excel(
    payload: ExportPayload,
    current_session: dict = Depends(verify_johns_report_token),
):
    try:
        output = io.BytesIO()
        wb = openpyxl.Workbook()
        wb.remove(wb.active)

        thin_border = Border(
            left=Side(style='thin', color='CBD5E1'),
            right=Side(style='thin', color='CBD5E1'),
            top=Side(style='thin', color='CBD5E1'),
            bottom=Side(style='thin', color='CBD5E1')
        )
        hdr_font = Font(name="Calibri", size=10, bold=True, color="FFFFFF")
        cell_font = Font(name="Calibri", size=10)
        
        dark_fill = PatternFill(start_color="1E293B", end_color="1E293B", fill_type="solid")
        calc_fill = PatternFill(start_color="0F766E", end_color="0F766E", fill_type="solid")

        diff_fill = PatternFill(start_color="BE123C", end_color="BE123C", fill_type="solid")
        pos_fill = PatternFill(start_color="DCFCE7", end_color="DCFCE7", fill_type="solid")
        neg_fill = PatternFill(start_color="FEE2E2", end_color="FEE2E2", fill_type="solid")

        amt_fill = PatternFill(start_color="059669", end_color="059669", fill_type="solid")
        inv_fill = PatternFill(start_color="B91C1C", end_color="B91C1C", fill_type="solid")
        pl_fill = PatternFill(start_color="4338CA", end_color="4338CA", fill_type="solid")

        top_headers = [
            ("VEHICLE INFO", 1, 10, dark_fill),
            ("Logsheet Collected", 11, 12, dark_fill),
            ("Bill Summary", 13, 14, dark_fill),
            ("Supplier", 15, 16, dark_fill),
            ("For Driver", 17, 18, dark_fill),
            ("CALCULATIONS", 19, 21, calc_fill),
            ("DIFFERENCE", 22, 25, diff_fill),
            ("SUPPLIER PAYMENTS", 26, 31, amt_fill),
            ("INVOICE AMOUNT", 32, 39, inv_fill),
            ("P&L", 40, 40, pl_fill)
        ]

        sub_headers = [
            "SN", "Site", "Rate", "VAT", "Owner Name", "Driver Name",
            "Site Co", "Field Co", "Vehicle Type", "Plate No",
            "NR", "OT", "NR", "OT", "NR", "OT", "OT", "AMT",
            "Logsheet CF", "Bill Summary CF", "Supplier CF",
            "Log - Supplier", "Bill - Supplier", "Bill - Log", "Notes",
            "NR Rate", "OT Rate", "Rent", "VAT", "Total", "Net Total",
            "Subtotal", "Deduction / Addition", "Net Inv Amt", "Total", "Reason", "CRN No", "Invoice No", "Bill No",
            "Profit / Loss"
        ]

        master_top_headers = [
            ("BASIC INFO", 1, 6, dark_fill),
            ("CALCULATIONS", 7, 10, calc_fill),
            ("FINANCIAL CALCULATIONS", 11, 15, amt_fill),
            ("COORDINATORS", 16, 17, dark_fill),
            ("NET DIFFERENCE", 18, 20, calc_fill)
        ]

        master_sub_headers = [
            "Month", "Site Name", "Rate", "VAT", "Owner Name", "Plate No",
            "Logsheet CF", "Bill Summary CF", "Supplier CF", "Bill Summary - Supplier",
            "Supplier", "Invoices", "Gain / Loss", "Status", "Remark",
            "Field Co", "Site Co", "Net CF", "Rate", "AMT"
        ]

        for s_idx, sheet_data in enumerate(payload.sheets):
            ws = wb.create_sheet(title=sheet_data.sheet_name[:31])
            ws.views.sheetView[0].showGridLines = True
            ws.freeze_panes = 'A3'

            if sheet_data.is_summary:
                ws.merge_cells(start_row=1, start_column=1, end_row=1, end_column=11)
                for col in range(1, 12):
                    c = ws.cell(row=1, column=col)
                    c.fill = PatternFill(start_color="0F172A", end_color="0F172A", fill_type="solid")
                    c.border = thin_border
                    if col == 1:
                        c.value = "JOHN'S INTELLIGENCE REPORT - SUMMARISED VIEW"
                        c.font = Font(name="Calibri", size=12, bold=True, color="FFFFFF")
                        c.alignment = Alignment(horizontal="center", vertical="center")

                sum_headers = [
                    "Month", "Vehicles / Rows", "Supplier Total", "Invoice Total",
                    "Net Profit / Loss", "Log - Supplier", "Bill - Supplier", "Bill - Log",
                    "Not given to Supplier", "Issued Adv to Supplier", "Bill Summary Not Received"
                ]
                sum_fills = [
                    dark_fill, dark_fill, amt_fill, inv_fill, pl_fill,
                    diff_fill, diff_fill, diff_fill,
                    PatternFill(start_color="B45309", end_color="B45309", fill_type="solid"),
                    PatternFill(start_color="C2410C", end_color="C2410C", fill_type="solid"),
                    PatternFill(start_color="475569", end_color="475569", fill_type="solid"),
                ]
                for col_idx, (h_name, h_fill) in enumerate(zip(sum_headers, sum_fills), 1):
                    c = ws.cell(row=2, column=col_idx, value=h_name)
                    c.fill = h_fill
                    c.font = hdr_font
                    c.alignment = Alignment(horizontal="center", vertical="center")
                    c.border = thin_border

                ws.row_dimensions[1].height = 28
                ws.row_dimensions[2].height = 26

                total_row_idx = len(sheet_data.rows) + 2
                tot_fill = PatternFill(start_color="E2E8F0", end_color="E2E8F0", fill_type="solid")

                for r_idx, row_values in enumerate(sheet_data.rows, 3):
                    ws.row_dimensions[r_idx].height = 22
                    is_total_row = (r_idx == total_row_idx)
                    for c_idx, val in enumerate(row_values, 1):
                        c = ws.cell(row=r_idx, column=c_idx, value=val)
                        c.border = thin_border
                        c.font = Font(name="Calibri", size=10, bold=is_total_row)
                        if is_total_row:
                            c.fill = tot_fill

                        if c_idx == 1:
                            c.alignment = Alignment(horizontal="left", vertical="center")
                            c.font = Font(name="Calibri", size=10, bold=True)
                        elif c_idx in [2, 9, 10, 11]:
                            c.alignment = Alignment(horizontal="center", vertical="center")
                        else:
                            c.alignment = Alignment(horizontal="right", vertical="center")
                            if isinstance(val, (int, float)):
                                c.number_format = "#,##0.00"

                        if c_idx == 3:
                            c.font = Font(name="Calibri", size=10, bold=True, color="059669")
                        elif c_idx == 4:
                            c.font = Font(name="Calibri", size=10, bold=True, color="B91C1C")
                        elif c_idx == 5 and isinstance(val, (int, float)):
                            c.fill = pos_fill if val >= 0 else neg_fill
                            c.font = Font(name="Calibri", size=10, bold=True, color="15803D" if val >= 0 else "B91C1C")
                        elif c_idx in [6, 7, 8] and isinstance(val, (int, float)) and val != 0:
                            c.fill = pos_fill if val > 0 else neg_fill
                            c.font = Font(name="Calibri", size=10, bold=is_total_row, color="15803D" if val > 0 else "B91C1C")

                for col in ws.columns:
                    c_num = col[0].column
                    col_letter = get_column_letter(c_num)
                    max_len = max(len(str(cell.value or '')) for cell in col[1:])
                    ws.column_dimensions[col_letter].width = max(max_len + 4, 16)

                ws.sheet_view.zoomScale = 95
                continue

            if sheet_data.is_net_supplier:
                if not sheet_data.ns_detailed:
                    ns_top = [
                        ("SUPPLIER INFO", 1, 2, dark_fill),
                        ("NET SUPPLIER SUMMARY", 3, 5, amt_fill),
                    ]
                    ns_sub = ["SN", "Supplier Name", "Supplier Total", "Invoice Total", "Net C/F"]
                    ns_sub_fills = [dark_fill, dark_fill, amt_fill, inv_fill, calc_fill]
                    net_cf_cols = [5]
                    sup_cols = [3]
                    inv_cols = [4]
                else:
                    ns_top = [("SUPPLIER INFO", 1, 2, dark_fill)]
                    ns_sub = ["SN", "Supplier Name"]
                    ns_sub_fills = [dark_fill, dark_fill]
                    net_cf_cols = []
                    sup_cols = []
                    inv_cols = []
                    col_ptr = 3
                    for m_idx, m_lbl in enumerate(sheet_data.ns_months):
                        m_fill = calc_fill if m_idx % 2 == 0 else PatternFill(start_color="115E59", end_color="115E59", fill_type="solid")
                        ns_top.append((m_lbl, col_ptr, col_ptr + 2, m_fill))
                        ns_sub.extend(["Supplier", "Invoice", "Net C/F"])
                        ns_sub_fills.extend([amt_fill, inv_fill, dark_fill])
                        sup_cols.append(col_ptr)
                        inv_cols.append(col_ptr + 1)
                        net_cf_cols.append(col_ptr + 2)
                        col_ptr += 3
                    ns_top.append(("OVERALL TOTAL", col_ptr, col_ptr + 2, pl_fill))
                    ns_sub.extend(["Total Supplier", "Total Invoice", "Net C/F"])
                    ns_sub_fills.extend([amt_fill, inv_fill, pl_fill])
                    sup_cols.append(col_ptr)
                    inv_cols.append(col_ptr + 1)
                    net_cf_cols.append(col_ptr + 2)

                for title, sc, ec, fill in ns_top:
                    ws.merge_cells(start_row=1, start_column=sc, end_row=1, end_column=ec)
                    for col in range(sc, ec + 1):
                        cell = ws.cell(row=1, column=col)
                        cell.fill = fill
                        cell.border = thin_border
                        if col == sc:
                            cell.value = title
                            cell.font = hdr_font
                            cell.alignment = Alignment(horizontal="center", vertical="center")

                for col_idx, col_name in enumerate(ns_sub, 1):
                    cell = ws.cell(row=2, column=col_idx, value=col_name)
                    cell.fill = ns_sub_fills[col_idx - 1]
                    cell.font = hdr_font
                    cell.alignment = Alignment(horizontal="center", vertical="center")
                    cell.border = thin_border

                ws.row_dimensions[1].height = 24
                ws.row_dimensions[2].height = 28

                for r_idx, row_values in enumerate(sheet_data.rows, 3):
                    ws.row_dimensions[r_idx].height = 20
                    for c_idx, val in enumerate(row_values, 1):
                        cell = ws.cell(row=r_idx, column=c_idx, value=val)
                        cell.font = cell_font
                        cell.border = thin_border
                        if c_idx == 2:
                            cell.alignment = Alignment(horizontal="left", vertical="center")
                            cell.font = Font(name="Calibri", size=10, bold=True)
                        else:
                            cell.alignment = Alignment(horizontal="center", vertical="center")
                        if c_idx in sup_cols:
                            cell.font = Font(name="Calibri", size=10, bold=True, color="059669")
                        elif c_idx in inv_cols:
                            cell.font = Font(name="Calibri", size=10, bold=True, color="B91C1C")
                        elif c_idx in net_cf_cols and val not in [None, "", "-"]:
                            try:
                                num_v = float(val)
                                if num_v > 0:
                                    cell.fill = pos_fill
                                    cell.font = Font(name="Calibri", size=10, bold=True, color="15803D")
                                elif num_v < 0:
                                    cell.fill = neg_fill
                                    cell.font = Font(name="Calibri", size=10, bold=True, color="B91C1C")
                            except (ValueError, TypeError):
                                pass

                for col in ws.columns:
                    c_num = col[0].column
                    col_letter = get_column_letter(c_num)
                    if c_num == 1:
                        ws.column_dimensions[col_letter].width = 7
                    elif c_num == 2:
                        ws.column_dimensions[col_letter].width = 30
                    else:
                        max_len = max(len(str(cell.value or '')) for cell in col)
                        ws.column_dimensions[col_letter].width = max(max_len + 4, 13)

                last_row = max(len(sheet_data.rows) + 2, 2)
                last_col_letter = get_column_letter(len(ns_sub))
                ws.auto_filter.ref = f"A2:{last_col_letter}{last_row}"
                ws.sheet_view.zoomScale = 85
                continue

            if sheet_data.is_master:
                for title, sc, ec, fill in master_top_headers:
                    ws.merge_cells(start_row=1, start_column=sc, end_row=1, end_column=ec)
                    for col in range(sc, ec + 1):
                        cell = ws.cell(row=1, column=col)
                        cell.fill = fill
                        cell.border = thin_border
                        if col == sc:
                            cell.value = title
                            cell.font = hdr_font
                            cell.alignment = Alignment(horizontal="center", vertical="center")

                for col_idx, col_name in enumerate(master_sub_headers, 1):
                    cell = ws.cell(row=2, column=col_idx, value=col_name)
                    if 7 <= col_idx <= 9:
                        cell.fill = calc_fill
                    elif col_idx == 10:
                        cell.fill = diff_fill
                    elif col_idx == 11:
                        cell.fill = amt_fill
                    elif col_idx == 12:
                        cell.fill = inv_fill
                    elif col_idx == 13:
                        cell.fill = pl_fill
                    elif col_idx in [14, 15]:
                        cell.fill = dark_fill
                    elif 18 <= col_idx <= 20:
                        cell.fill = calc_fill
                    else:
                        cell.fill = dark_fill
                    cell.font = hdr_font
                    cell.alignment = Alignment(horizontal="center", vertical="center")
                    cell.border = thin_border

                ws.row_dimensions[1].height = 24
                ws.row_dimensions[2].height = 28

                for r_idx, row_values in enumerate(sheet_data.rows, 3):
                    ws.row_dimensions[r_idx].height = 20
                    for c_idx, val in enumerate(row_values, 1):
                        cell_val = val
                        if c_idx == 10:
                            try:
                                if val not in [None, "", "-"] and float(val) == 0:
                                    cell_val = ""
                            except (ValueError, TypeError):
                                pass

                        cell = ws.cell(row=r_idx, column=c_idx, value=cell_val)
                        cell.font = cell_font
                        cell.border = thin_border

                        if c_idx == 10 and cell_val not in [None, "", "-"]:
                            try:
                                num_val = float(cell_val)
                                if num_val > 0:
                                    cell.fill = pos_fill
                                elif num_val < 0:
                                    cell.fill = neg_fill
                            except (ValueError, TypeError):
                                pass
                        elif c_idx == 13:
                            try:
                                num_gl = float(cell_val)
                                cell.value = num_gl
                                cell.number_format = "0.00"
                                cell.fill = pos_fill if num_gl >= 0 else neg_fill
                            except (ValueError, TypeError):
                                cell.fill = PatternFill(start_color="FFFBEB", end_color="FFFBEB", fill_type="solid")
                        elif c_idx == 14:
                            st_val = str(cell_val or "").strip()
                            if st_val == "Gain":
                                cell.fill = pos_fill
                            elif st_val == "Loss":
                                cell.fill = neg_fill
                            elif st_val == "Pending":
                                cell.fill = PatternFill(start_color="FEF9C3", end_color="FEF9C3", fill_type="solid")

                        if c_idx in [2, 5]:
                            cell.alignment = Alignment(horizontal="left", vertical="center")
                        elif c_idx == 15:
                            cell.alignment = Alignment(horizontal="left", vertical="center", wrap_text=True)
                        else:
                            cell.alignment = Alignment(horizontal="center", vertical="center")

                for col in ws.columns:
                    c_num = col[0].column
                    col_letter = get_column_letter(c_num)
                    if c_num == 15:
                        ws.column_dimensions[col_letter].width = 30
                    else:
                        max_len = max(len(str(cell.value or '')) for cell in col)
                        ws.column_dimensions[col_letter].width = max(max_len + 3, 10)

                last_row = max(len(sheet_data.rows) + 2, 2)
                last_col_letter = get_column_letter(len(master_sub_headers))
                ws.auto_filter.ref = f"A2:{last_col_letter}{last_row}"
                ws.sheet_view.zoomScale = 80
                continue

            for title, sc, ec, fill in top_headers:
                ws.merge_cells(start_row=1, start_column=sc, end_row=1, end_column=ec)
                for col in range(sc, ec + 1):
                    cell = ws.cell(row=1, column=col)
                    cell.fill = fill
                    cell.border = thin_border
                    if col == sc:
                        cell.value = title
                        cell.font = hdr_font
                        cell.alignment = Alignment(horizontal="center", vertical="center")

            for col_idx, col_name in enumerate(sub_headers, 1):
                cell = ws.cell(row=2, column=col_idx, value=col_name)
                if col_idx in [19, 20, 21]:
                    cell.fill = calc_fill
                elif 22 <= col_idx <= 25:
                    cell.fill = diff_fill
                elif 26 <= col_idx <= 31:
                    cell.fill = amt_fill
                elif 32 <= col_idx <= 39:
                    cell.fill = inv_fill
                elif col_idx == 40:
                    cell.fill = pl_fill
                else:
                    cell.fill = dark_fill
                cell.font = hdr_font
                cell.alignment = Alignment(horizontal="center", vertical="center")
                cell.border = thin_border

            for col_idx, col_name in enumerate(sub_headers, 1):
                cell = ws.cell(row=2, column=col_idx)
                if col_idx == 22 and "diff_log_sup" in sheet_data.custom_headers:
                    cell.value = sheet_data.custom_headers["diff_log_sup"]
                    cell.font = Font(name="Calibri", size=8, bold=False, color="FFFFFF")
                    cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
                elif col_idx == 23 and "diff_bill_sup" in sheet_data.custom_headers:
                    cell.value = sheet_data.custom_headers["diff_bill_sup"]
                    cell.font = Font(name="Calibri", size=8, bold=False, color="FFFFFF")
                    cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
                elif col_idx == 24 and "diff_bill_log" in sheet_data.custom_headers:
                    cell.value = sheet_data.custom_headers["diff_bill_log"]
                    cell.font = Font(name="Calibri", size=8, bold=False, color="FFFFFF")
                    cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)

            ws.row_dimensions[1].height = 24
            ws.row_dimensions[2].height = 36

            for r_idx, row_values in enumerate(sheet_data.rows, 3):
                ws.row_dimensions[r_idx].height = 20
                for c_idx, val in enumerate(row_values, 1):
                    cell_val = val
                    if c_idx in [22, 23, 24]:
                        try:
                            if val not in [None, "", "-"] and float(val) == 0:
                                cell_val = ""
                        except (ValueError, TypeError):
                            pass

                    if c_idx in [32, 33, 34, 35] and cell_val not in [None, "", "-"]:
                        try:
                            cell_val = float(cell_val)
                        except (ValueError, TypeError):
                            pass

                    cell = ws.cell(row=r_idx, column=c_idx, value=cell_val)
                    cell.font = cell_font
                    cell.border = thin_border
                    if c_idx in [32, 34, 35] and isinstance(cell_val, (int, float)):
                        cell.number_format = "0.00"
                    elif c_idx == 33 and isinstance(cell_val, (int, float)):
                        cell.number_format = "0.00;0.00;\"-\""
                        cell.font = Font(name="Calibri", size=10, bold=True, color="16A34A" if cell_val < 0 else "DC2626")
                    elif c_idx == 40 and isinstance(cell_val, (int, float)):
                        cell.number_format = "0.00"
                    if c_idx in [22, 23, 24] and cell_val not in [None, "", "-"]:
                        try:
                            num_val = float(cell_val)
                            if num_val > 0:
                                cell.fill = pos_fill
                            elif num_val < 0:
                                cell.fill = neg_fill
                        except (ValueError, TypeError):
                            pass
                    if c_idx in [22, 23, 24] and "\n" in str(cell_val or ""):
                        cell.font = Font(name="Calibri", size=9, bold=True)
                        cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
                    elif c_idx in [2, 5, 6, 7, 8, 9]:
                        cell.alignment = Alignment(horizontal="left", vertical="center")
                    else:
                        cell.alignment = Alignment(horizontal="center", vertical="center")

            for col in ws.columns:
                c_num = col[0].column
                if c_num in [22, 23, 24]:
                    col_letter = get_column_letter(c_num)
                    ws.column_dimensions[col_letter].width = 17
                else:
                    max_len = max(len(str(cell.value or '')) for cell in col)
                    col_letter = get_column_letter(c_num)
                    ws.column_dimensions[col_letter].width = max(max_len + 3, 9)

            last_row = max(len(sheet_data.rows) + 2, 2)
            last_col_letter = get_column_letter(len(sub_headers))
            ws.auto_filter.ref = f"A2:{last_col_letter}{last_row}"
            ws.sheet_view.zoomScale = 80

        wb.save(output)
        output.seek(0)
        return Response(
            content=output.getvalue(),
            media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            headers={"Content-Disposition": f"attachment; filename={payload.file_name}"}
        )
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))