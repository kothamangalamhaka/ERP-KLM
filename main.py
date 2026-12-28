import base64
import html
import io
import json
import os
import re
from contextlib import suppress
from datetime import datetime
from typing import Optional

import jwt
import openpyxl
import pandas as pd
import psycopg2
from dotenv import load_dotenv
from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import Response
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter
from pydantic import BaseModel

from routers import (
    Staff_salary_export,
    klm_staff_payroll,
    monthly_list_summary,
    own_database_expiry,
    we1_own_eq_data_base,
)
from routers.AKS.AKS import router as aks_router
from routers.AKS.AKS_Combined_Export import router as aks_combined_router
from routers.AKS.AKS_Summary import router as aks_summary_router
from routers.AKS.Assets_own_EQ_parts import router as assets_own_eq_router
from routers.biometric_unlocking.face_unlocking import router as face_unlocking_router
from routers.clock_chat.chat_router import router as clock_chat_router
from routers.einvoice_export_py import router as einvoice_export_router
from routers.johns_report import router as johns_report_router
from routers.KSA_Office.clearence.vat_customers import router as vat_clearence_router
from routers.KSA_Office.customerdocs.Customer_directory import (
    router as customer_directory_router,
)
from routers.KSA_Office.customerdocs.mubarak import (
    router as mubarak_vat_customers_router,
)
from routers.KLM.Assets import router as klm_assets_router
from routers.landtasset_routes import router as landtasset_router
from routers.manpower_db.db import router as manpower_db_router
from routers.Material_Shifting.expense import (
    router as material_shifting_expense_router,
)
from routers.Material_Shifting.material_shifting import (
    router as material_shifting_router,
)
from routers.own_equipment_py import router as own_equipment_router
from routers.own_staff_directory.odometer import router as staff_odometer_router
from routers.payment_export_py import router as payment_export_router
from routers.payment_py import router as payment_router
from routers.payment_Tracker.export_excel import router as payment_tracker_export_router
from routers.pdf_tools import router as pdf_tools_router
from routers.portal_notifications import router as portal_notifications_router
from routers.Site_Coordinators.lumin_magesh import auth as lumin_auth
from routers.Site_Coordinators.lumin_magesh import (
    freelancer_tracker as lumin_freelancer_tracker,
)
from routers.Site_Coordinators.lumin_magesh import (
    invoice_tracker as lumin_invoice_tracker,
)
from routers.Site_Coordinators.lumin_magesh import (
    financial_analisis as lumin_financial_analisis,
)
from routers.Site_Coordinators.lumin_magesh import (
    vendor_payment_tracker as lumin_vendor_tracker,
)
from routers.Spareparts_business.export_dashboard import (
    router as sp_export_dashboard_router,
)
from routers.Spareparts_business.Export_list import router as sp_export_list_router
from routers.Spareparts_business.export_stock import router as sp_export_stock_router
from routers.tools.excel_merge import router as excel_merge_router
from routers.tools.excel_single_merge import router as excel_single_merge_router

load_dotenv()

JWT_SECRET = os.getenv("JWT_SECRET")
JWT_ALGO = "HS256"


def verify_erp_token(authorization: Optional[str] = Header(None)):
    if not JWT_SECRET or JWT_SECRET == "fallback_secret":
        raise HTTPException(status_code=500, detail="JWT_SECRET not configured")
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="No token provided")
    token = authorization.split(" ", 1)[1].strip()
    try:
        decoded = jwt.decode(token, JWT_SECRET, algorithms=[JWT_ALGO])
    except jwt.ExpiredSignatureError:
        raise HTTPException(status_code=401, detail="Session expired")
    except Exception:
        raise HTTPException(status_code=401, detail="Invalid session")

    if (
        decoded.get("scope")
        or decoded.get("purpose")
        or decoded.get("module")
        or (not decoded.get("id") and not decoded.get("role"))
    ):
        raise HTTPException(
            status_code=403, detail="Access Denied: Invalid token scope."
        )
    return decoded


def verify_erp_editor(user: dict = Depends(verify_erp_token)):
    role = str(user.get("role") or "").strip().lower()
    if role == "viewer":
        raise HTTPException(
            status_code=403, detail="Access Denied: Viewers cannot edit data."
        )
    return user


def verify_erp_super_admin(user: dict = Depends(verify_erp_token)):
    role = str(user.get("role") or "").strip().lower()
    if role not in ("super admin", "super_admin", "superadmin"):
        raise HTTPException(
            status_code=403, detail="Access Denied: Super Admin required."
        )
    return user


app = FastAPI(title="Haka ERP Python Engine")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)

# ==========================================
# 🚀 REGISTER MODULAR PYTHON ROUTERS
# ==========================================
# new code - main.py
app.include_router(own_equipment_router)
app.include_router(payment_router)
app.include_router(payment_export_router)
app.include_router(payment_tracker_export_router)
app.include_router(we1_own_eq_data_base.router)
app.include_router(Staff_salary_export.router, prefix="/py", tags=["Salary Export"])
app.include_router(
    klm_staff_payroll.router, prefix="/api/py-payroll", tags=["Payroll Export"]
)
app.include_router(monthly_list_summary.router)
app.include_router(pdf_tools_router)
app.include_router(excel_merge_router)
app.include_router(excel_single_merge_router)
app.include_router(einvoice_export_router)
app.include_router(johns_report_router)
app.include_router(aks_router)
app.include_router(aks_summary_router)
app.include_router(aks_combined_router)
app.include_router(landtasset_router)
app.include_router(assets_own_eq_router)
app.include_router(face_unlocking_router)
app.include_router(mubarak_vat_customers_router)
app.include_router(customer_directory_router)
app.include_router(sp_export_dashboard_router)
app.include_router(sp_export_list_router)
app.include_router(sp_export_stock_router)
app.include_router(own_database_expiry.router)
app.include_router(manpower_db_router)
app.include_router(material_shifting_router)
app.include_router(material_shifting_expense_router)
app.include_router(vat_clearence_router)
app.include_router(lumin_auth.router)
app.include_router(lumin_invoice_tracker.router)
app.include_router(lumin_vendor_tracker.router)
app.include_router(lumin_freelancer_tracker.router)
app.include_router(lumin_financial_analisis.router)
app.include_router(staff_odometer_router)
app.include_router(portal_notifications_router)
app.include_router(clock_chat_router)
app.include_router(klm_assets_router)


class ExportRequest(BaseModel):
    headers: list
    rows: list
    sheet_name: str = "Master Data"


def verify_export_excel_auth(
    authorization: Optional[str] = Header(None),
    x_klm_assets_code: Optional[str] = Header(None, alias="X-KLM-Assets-Code"),
):
    klm_code = (os.getenv("KLM_ASSETS_CODE") or "").strip()
    if klm_code and x_klm_assets_code and x_klm_assets_code.strip() == klm_code:
        return {"source": "klm_assets"}
    secret = os.getenv("JWT_SECRET")
    if authorization and authorization.startswith("Bearer ") and secret:
        raw_tok = authorization.split(" ", 1)[1].strip()
        if klm_code and raw_tok == klm_code:
            return {"source": "klm_assets"}
        try:
            return jwt.decode(raw_tok, secret, algorithms=["HS256"])
        except Exception:
            pass
    raise HTTPException(status_code=401, detail="Unauthorized export request")


@app.post("/py/export-excel", dependencies=[Depends(verify_export_excel_auth)])
async def generate_styled_excel(data: ExportRequest):
    try:
        output = io.BytesIO()
        wb = openpyxl.Workbook()
        ws = wb.active
        ws.title = data.sheet_name

        # 1. സ്റ്റൈലുകൾ & കളറുകൾ (Styles & Fills)
        header_fill = PatternFill(
            start_color="00B0F0", end_color="00B0F0", fill_type="solid"
        )
        header_font = Font(name="Calibri", size=11, bold=True, color="FFFFFF")
        data_font = Font(name="Calibri", size=11)

        # Replaced = Light Orange, Released = Light Red
        replaced_fill = PatternFill(
            start_color="FFE5CC", end_color="FFE5CC", fill_type="solid"
        )
        released_fill = PatternFill(
            start_color="FFCCCC", end_color="FFCCCC", fill_type="solid"
        )
        running_release_fill = PatternFill(
            start_color="86EFAC", end_color="86EFAC", fill_type="solid"
        )

        # 🟢 Expiry Colors
        expired_fill = PatternFill(
            start_color="800000", end_color="800000", fill_type="solid"
        )
        days15_fill = PatternFill(
            start_color="FF9999", end_color="FF9999", fill_type="solid"
        )
        days30_fill = PatternFill(
            start_color="FFFF71", end_color="FFFF71", fill_type="solid"
        )
        white_font = Font(name="Calibri", size=11, color="FFFFFF")
        black_font = Font(name="Calibri", size=11, color="000000")

        thin_border = Border(
            left=Side(style="thin", color="CBD5E1"),
            right=Side(style="thin", color="CBD5E1"),
            top=Side(style="thin", color="CBD5E1"),
            bottom=Side(style="thin", color="CBD5E1"),
        )

        # 2. ഹെഡ്ഡർ എഴുതുന്നു (Text Wrap ഒഴിവാക്കി)
        for col_idx, header in enumerate(data.headers, 1):
            cell = ws.cell(row=1, column=col_idx, value=str(header).upper())
            cell.fill = header_fill
            cell.font = header_font
            cell.alignment = Alignment(
                horizontal="center", vertical="center", wrap_text=False
            )
            cell.border = thin_border

        ws.row_dimensions[1].height = 28

        # 3. 'STATUS' കോളം ഇൻഡക്സ് കണ്ടെത്തുന്നു
        status_col_idx = -1
        for idx, h in enumerate(data.headers):
            if str(h).strip().upper() == "STATUS":
                status_col_idx = idx
                break

        # 4. ഡാറ്റാ റോകൾ എഴുതുന്നു (Color ഉൾപ്പെടെ, Text Wrap ഒഴിവാക്കി + Date Parsing for Excel Tree Filter)
        month_map = {
            "JAN": 1,
            "FEB": 2,
            "MAR": 3,
            "APR": 4,
            "MAY": 5,
            "JUN": 6,
            "JUL": 7,
            "AUG": 8,
            "SEP": 9,
            "OCT": 10,
            "NOV": 11,
            "DEC": 12,
        }

        for row_idx, row_data in enumerate(data.rows, 2):
            row_status = ""
            if status_col_idx != -1 and len(row_data) > status_col_idx:
                row_status = str(row_data[status_col_idx]).strip().lower()

            current_row_fill = None
            if row_status == "replaced":
                current_row_fill = replaced_fill
            elif row_status == "released":
                current_row_fill = released_fill

            for col_idx, value in enumerate(row_data, 1):
                header_name = str(data.headers[col_idx - 1]).upper()
                is_date_col = any(
                    k in header_name
                    for k in [
                        "DATE",
                        "EXPIRE",
                        "EXPIRY",
                        "WORK START",
                        "LAST WORKING DAY",
                        "REACHED",
                    ]
                )

                final_val = ""
                is_parsed_date = False
                parsed_date_obj = None

                if value is not None and str(value).strip() != "":
                    val_str = str(value).strip()
                    val_str = (
                        val_str.replace("&amp;", "&")
                        .replace("&lt;", "<")
                        .replace("&gt;", ">")
                    )
                    val_str = html.unescape(val_str)
                    final_val = val_str

                    # 🟢 SN, RATE, IQAMA NO എന്നീ കോളങ്ങൾ ആണെങ്കിൽ അക്കമാക്കി (Number) മാറ്റുന്നു
                    if (
                        header_name == "SN"
                        or "RATE" in header_name
                        or "IQAMA NO" in header_name
                    ):
                        with suppress(ValueError):
                            # ദശാംശം (Decimal) ഉണ്ടെങ്കിൽ float ആയും അല്ലാത്തവ int ആയും മാറ്റുന്നു
                            if "." in val_str:
                                final_val = float(val_str)
                            else:
                                final_val = int(val_str)

                    # 🟢 ഡേറ്റ് കോളം ആണെങ്കിൽ അതിനെ യഥാർത്ഥ Python Date Object ആക്കി മാറ്റുന്നു
                    if is_date_col:
                        parts = re.split(r"[\/\- \.]", val_str)
                        if len(parts) == 3:
                            with suppress(ValueError):
                                d = int(parts[0])
                                m_str = parts[1].upper()[:3]
                                m = month_map.get(m_str) or int(parts[1])
                                y = int(
                                    "20" + parts[2] if len(parts[2]) == 2 else parts[2]
                                )
                                if 1 <= d <= 31 and 1 <= m <= 12 and 1900 <= y <= 2100:
                                    parsed_date_obj = datetime(y, m, d).date()
                                    final_val = parsed_date_obj
                                    is_parsed_date = True

                cell = ws.cell(row=row_idx, column=col_idx, value=final_val)
                cell.font = data_font
                cell.border = thin_border

                # യഥാർത്ഥ Date ആണെങ്കിൽ എക്സലിന് DD-MMM-YYYY എന്ന ഫോർമാറ്റ് നൽകുന്നു
                if is_parsed_date:
                    cell.number_format = "dd-mmm-yyyy"

                # 🟢 Expiry Alert കളർ കണക്കാക്കുന്നു
                cell_fill = current_row_fill  # ഡീഫോൾട്ട് റോ കളർ ഉണ്ടെങ്കിൽ അത് നൽകുക
                cell_font = data_font

                if (
                    row_status == "running"
                    and is_parsed_date
                    and any(
                        k in header_name
                        for k in [
                            "IQAMA EXPIRE",
                            "LICENSE EXPIRE",
                            "LICENCE EXPIRE",
                            "EQ INSURAN",
                            "FAHS MVPI",
                        ]
                    )
                ):
                    today = datetime.now().date()
                    diff_days = (parsed_date_obj - today).days

                    if diff_days < 0:
                        cell_fill = expired_fill
                        cell_font = white_font
                    elif 0 <= diff_days <= 15:
                        cell_fill = days15_fill
                        cell_font = black_font
                    elif 15 < diff_days <= 30:
                        cell_fill = days30_fill
                        cell_font = black_font
                elif (
                    row_status == "running"
                    and (
                        "RELEASE DATE" in header_name or "RELEASED DATE" in header_name
                    )
                    and final_val != ""
                ):
                    cell_fill = running_release_fill
                    cell_font = black_font

                # സെല്ലിൽ കളറും ഫോണ്ടും നൽകുന്നു
                if cell_fill:
                    cell.fill = cell_fill
                cell.font = cell_font

                # അലൈൻമെന്റും wrap_text=False ഉം നൽകുന്നു
                if is_date_col or "SN" == header_name:
                    cell.alignment = Alignment(
                        horizontal="center", vertical="center", wrap_text=False
                    )
                elif "DAYS WORKED" in header_name or "NUMBER" in header_name:
                    cell.alignment = Alignment(
                        horizontal="right", vertical="center", wrap_text=False
                    )
                else:
                    cell.alignment = Alignment(
                        horizontal="left", vertical="center", wrap_text=False
                    )

            ws.row_dimensions[row_idx].height = 22

        # 5. ഓട്ടോ കോളം വീതി (Max Width 15 Limit)
        for col in ws.columns:
            max_len = 0
            col_letter = get_column_letter(col[0].column)
            for cell in col:
                with suppress(TypeError, ValueError, AttributeError):
                    if cell.value:
                        max_len = max(max_len, len(str(cell.value)))
            calculated_width = max(max_len + 3, 10)
            ws.column_dimensions[col_letter].width = min(calculated_width, 15)

        # 6. ഓട്ടോ ഫിൽട്ടർ, ഫസ്റ്റ് റോ ഫ്രീസ്, സൂം ലെവൽ (80%) എന്നിവ സെറ്റ് ചെയ്യുന്നു
        ws.auto_filter.ref = ws.dimensions
        ws.freeze_panes = "A2"
        ws.sheet_view.zoomScale = 80

        wb.save(output)
        output.seek(0)

        return Response(
            content=output.getvalue(),
            media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            headers={
                "Content-Disposition": "attachment; filename=Master_Database_Export.xlsx"
            },
        )
    except Exception as e:  # noqa: BLE001
        raise HTTPException(status_code=500, detail=str(e))


class CellEdit(BaseModel):
    dbId: int
    colName: str
    newValue: str


class BulkUpdateRequest(BaseModel):
    edits: list
    username: str


@app.post("/py/bulk-update-cells")
async def py_bulk_update_cells(
    payload: BulkUpdateRequest, user: dict = Depends(verify_erp_editor)
):
    conn = None
    cur = None
    try:
        conn = psycopg2.connect(
            dbname=os.getenv("DB_NAME"),
            user=os.getenv("DB_USER"),
            password=os.getenv("DB_PASS"),
            host=os.getenv("DB_HOST", "localhost"),
            port=os.getenv("DB_PORT", "5432"),
        )
        cur = conn.cursor()

        grouped_edits = {}
        for edit in payload.edits:
            db_id = edit.get("dbId") if isinstance(edit, dict) else edit.dbId
            col_name = edit.get("colName") if isinstance(edit, dict) else edit.colName
            new_val = edit.get("newValue") if isinstance(edit, dict) else edit.newValue

            if db_id not in grouped_edits:
                grouped_edits[db_id] = {}
            grouped_edits[db_id][col_name] = new_val

        for db_id, fields in grouped_edits.items():
            json_payload = json.dumps(fields)
            cur.execute(
                """
                UPDATE erp_records 
                SET record_data = COALESCE(record_data, '{}'::jsonb) || %s::jsonb,
                    plate_number = COALESCE((%s::jsonb->>'PLATE NUMBER'), (%s::jsonb->>'Plate Number'), plate_number),
                    site = COALESCE((%s::jsonb->>'SITE'), (%s::jsonb->>'Site'), site),
                    updated_at = CURRENT_TIMESTAMP
                WHERE id = %s AND deleted_at IS NULL
                """,
                (json_payload, json_payload, json_payload, json_payload, json_payload, db_id),
            )

        conn.commit()

        return {
            "success": True,
            "message": f"Successfully updated {len(payload.edits)} cells via Python!",
        }
    except Exception as e:  # noqa: BLE001
        if conn:
            conn.rollback()
        return {"success": False, "message": str(e)}
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()


class ImportRequest(BaseModel):
    fileBase64: str
    importMode: str
    username: str


@app.post("/py/import-excel")
async def py_import_excel(
    payload: ImportRequest, user: dict = Depends(verify_erp_super_admin)
):
    if payload.importMode not in ("rewrite", "append"):
        raise HTTPException(status_code=400, detail="Invalid importMode.")

    conn = None
    cur = None
    try:
        _header, encoded = (
            payload.fileBase64.split(",", 1)
            if "," in payload.fileBase64
            else ("", payload.fileBase64)
        )
        file_bytes = base64.b64decode(encoded)

        df = pd.read_excel(io.BytesIO(file_bytes))
        df = df.fillna("")
        df = df.astype(str)

        conn = psycopg2.connect(
            dbname=os.getenv("DB_NAME"),
            user=os.getenv("DB_USER"),
            password=os.getenv("DB_PASS"),
            host=os.getenv("DB_HOST", "127.0.0.1"),
            port=os.getenv("DB_PORT", "5432"),
        )
        cur = conn.cursor()

        rows_to_insert = []
        for index, row in df.iterrows():
            row_dict = row.to_dict()
            norm = {str(k).strip().upper(): v for k, v in row_dict.items()}
            plate_number = str(norm.get("PLATE NUMBER", norm.get("PLATE NO", ""))).strip()
            site = str(norm.get("SITE", "")).strip()
            sn_val = norm.get("SN", index + 1)
            try:
                sn = int(float(sn_val))
            except (ValueError, TypeError):
                sn = index + 1

            if plate_number or site:
                rows_to_insert.append((sn, plate_number, site, json.dumps(row_dict)))

        if payload.importMode == "rewrite" and not rows_to_insert:
            conn.rollback()
            return {
                "success": False,
                "message": "Rewrite aborted: no valid rows with PLATE NUMBER or SITE found in Excel.",
            }

        if payload.importMode == "rewrite":
            cur.execute(
                "UPDATE erp_records SET deleted_at = CURRENT_TIMESTAMP WHERE deleted_at IS NULL"
            )

        for sn, plate_number, site, row_json in rows_to_insert:
            cur.execute(
                """
                INSERT INTO erp_records (sn, plate_number, site, record_data)
                VALUES (%s, %s, %s, %s::jsonb)
                """,
                (sn, plate_number, site, row_json),
            )

        records_inserted = len(rows_to_insert)
        conn.commit()

        return {
            "success": True,
            "message": f"Successfully imported {records_inserted} records via Python Engine!",
        }
    except Exception as e:  # noqa: BLE001
        if conn:
            conn.rollback()
        return {"success": False, "message": f"Python Import Error: {e!s}"}
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()
