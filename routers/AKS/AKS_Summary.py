import os
import calendar
from datetime import datetime, date
from fastapi import APIRouter, Depends, HTTPException
from utils.erp_auth import verify_erp_token
import io
from fastapi.responses import Response
from pydantic import BaseModel
from typing import Optional, List, Any
import psycopg2
from psycopg2.extras import RealDictCursor
import openpyxl
from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
from openpyxl.utils import get_column_letter

router = APIRouter(
    prefix="/py/aks-summary",
    tags=["AKS Summary Tracker"],
    dependencies=[Depends(verify_erp_token)],
)

def get_db_connection():
    return psycopg2.connect(
        dbname=os.getenv("DB_NAME"),
        user=os.getenv("DB_USER"),
        password=os.getenv("DB_PASS"),
        host=os.getenv("DB_HOST", "127.0.0.1"),
        port=os.getenv("DB_PORT", "5432")
    )



class AKSSummaryCellUpdate(BaseModel):
    equipment_id: int
    field: str
    value: Any

class AKSSummarySavePayload(BaseModel):
    updates: List[AKSSummaryCellUpdate]

ALLOWED_FIELDS = {
    "asset_type",
    "model",
    "make",
    "owner_name"
}

def clean_site_name(raw_site: str) -> str:
    if not raw_site:
        return ""
    import re
    clean = str(raw_site).strip()
    unwanted = [
        r'\bL\s*&\s*T\s+Solar\b', r'\bL\s*&\s*T\b', r'\bHydro\b',
        r'\(?\s*re\s*running\s*\)?', r'\brerunning\b', r'\b22\b', r'\bZ\b', r'\bHaka\b',
        r'\bAl\s*Joda\b', r'\bAljoda\b', r'\bMasar\s*Wheels\b',
        r'\bMasar\b', r'\bWe\s*1\b', r'\bWe1\b', r'\bWe-1\b'
    ]
    for p in unwanted:
        clean = re.sub(p, ' ', clean, flags=re.IGNORECASE)
    clean = re.sub(r'[-–—_/\\,|()]+', ' ', clean)
    return re.sub(r'\s+', ' ', clean).strip()

@router.get("/data")
def get_aks_summary_data():
    try:
        conn = get_db_connection()
        cur = conn.cursor(cursor_factory=RealDictCursor)
        
        cur.execute("""
            SELECT 
                e.id,
                e.plate_no,
                e.purchase_date,
                COALESCE(e.purchase_cost, 0) AS purchase_cost,
                COALESCE(a.off_site_insurance, 0) AS off_site_insurance,
                COALESCE(a.on_site_insurance, 0) AS on_site_insurance,
                COALESCE(a.asset_type, '') AS asset_type,
                COALESCE(a.model, '') AS model,
                COALESCE(a.make, '') AS make,
                COALESCE(a.owner_name, '') AS owner_name
            FROM equipments e
            LEFT JOIN equipment_aks_details a ON e.id = a.equipment_id
            ORDER BY e.purchase_date ASC NULLS LAST, e.id ASC;
        """)
        equipments = cur.fetchall()

        cur.execute("""
            SELECT plate_no, site_name, work_start_date, work_end_date 
            FROM vehicle_site_log 
            ORDER BY work_start_date ASC NULLS LAST, id ASC;
        """)
        site_logs = cur.fetchall()

        cur.execute("""
            SELECT 
                equipment_id, year, month, 
                COALESCE(maintenance_cost, 0) AS maintenance_cost,
                COALESCE(insurance, 0) AS insurance
            FROM equipment_monthly_logs;
        """)
        maint_logs = cur.fetchall()

        own_eq_map = {}
        owner_logs_by_plate = {}
        try:
            cur.execute("""
                SELECT UPPER(TRIM(plate_no)) AS plate_key,
                       COALESCE(vehicle_type, '') AS vehicle_type,
                       COALESCE(vehicle_owner, '') AS vehicle_owner
                FROM we1_own_eq_master
                WHERE plate_no IS NOT NULL;
            """)
            for r in cur.fetchall():
                own_eq_map[r["plate_key"]] = r

            cur.execute("""
                SELECT UPPER(TRIM(plate_no)) AS plate_key,
                       COALESCE(owner_name, '') AS owner_name,
                       start_date,
                       end_date
                FROM we1_owner_log
                WHERE plate_no IS NOT NULL
                ORDER BY COALESCE(start_date, '1970-01-01'::date) ASC, id ASC;
            """)
            for r in cur.fetchall():
                pk = r["plate_key"]
                owner_logs_by_plate.setdefault(pk, []).append({
                    "owner_name": (r["owner_name"] or "").strip(),
                    "start_date": r["start_date"].isoformat() if r["start_date"] else None,
                    "end_date": r["end_date"].isoformat() if r["end_date"] else None,
                })
        except Exception:
            pass

        cur.close()
        conn.close()

        maint_map = {}
        ins_eq_map = {}
        all_logged_months = set()
        for ml in maint_logs:
            k = f"{ml['equipment_id']}_{ml['year']}_{ml['month']}"
            m_cost = float(ml["maintenance_cost"])
            ins_cost = float(ml.get("insurance") or 0)
            maint_map[k] = m_cost
            ins_eq_map[ml["equipment_id"]] = ins_eq_map.get(ml["equipment_id"], 0.0) + ins_cost
            if m_cost > 0 or ins_cost > 0:
                all_logged_months.add((ml["year"], ml["month"]))

        for s in site_logs:
            if s["work_start_date"]:
                all_logged_months.add((s["work_start_date"].year, s["work_start_date"].month))

        today = date.today()
        valid_p_dates = [eq["purchase_date"] for eq in equipments if eq["purchase_date"]]
        if valid_p_dates:
            earliest_p = min(valid_p_dates)
            min_y, min_m = earliest_p.year, earliest_p.month
        elif all_logged_months:
            min_y, min_m = min(all_logged_months)
        else:
            min_y, min_m = today.year, today.month

        timeline = []
        cur_y, cur_m = min_y, min_m
        while (cur_y < today.year) or (cur_y == today.year and cur_m <= today.month):
            m_abbr = calendar.month_abbr[cur_m]
            timeline.append({
                "year": cur_y,
                "month": cur_m,
                "label": f"{m_abbr} {cur_y}"
            })
            if cur_m == 12:
                cur_y += 1
                cur_m = 1
            else:
                cur_m += 1

        records = []
        for eq in equipments:
            eq_id = eq["id"]
            p_clean = (eq["plate_no"] or "").strip().upper()
            matched_sites = [s for s in site_logs if (s["plate_no"] or "").strip().upper() == p_clean]

            # First site assignment
            first_site_date = None
            first_site_name = ""
            if matched_sites:
                sorted_sites = sorted([s for s in matched_sites if s["work_start_date"]], key=lambda x: x["work_start_date"])
                if sorted_sites:
                    first_site_date = sorted_sites[0]["work_start_date"]
                    first_site_name = clean_site_name(sorted_sites[0]["site_name"]) or sorted_sites[0]["site_name"]

            # Calculate Off-Site MTC
            site_intervals = []
            for s in matched_sites:
                s_start = s["work_start_date"]
                s_end = s["work_end_date"]
                if s_start:
                    site_intervals.append({
                        "start": s_start,
                        "end": s_end
                    })

            during_purchase_mtc = 0.0
            total_off_site_mtc = 0.0
            p_date = eq["purchase_date"]
            on_site_maint_map = {}
            all_eq_years_months = set((ml["year"], ml["month"]) for ml in maint_logs if ml["equipment_id"] == eq_id)

            for yr, mn in all_eq_years_months:
                total_mtc = maint_map.get(f"{eq_id}_{yr}_{mn}", 0.0)
                if total_mtc <= 0:
                    continue

                _, num_days = calendar.monthrange(yr, mn)
                daily_cost = total_mtc / num_days

                for day in range(1, num_days + 1):
                    current_d = date(yr, mn, day)
                    is_on_site = False
                    for interval in site_intervals:
                        st = interval["start"]
                        en = interval["end"]
                        if en:
                            if st <= current_d <= en:
                                is_on_site = True
                                break
                        else:
                            if current_d >= st:
                                is_on_site = True
                                break

                    if not is_on_site:
                        is_during_purchase = (p_date is None or current_d >= p_date) and (
                            first_site_date is None or current_d < first_site_date
                        )
                        if is_during_purchase:
                            during_purchase_mtc += daily_cost
                        else:
                            total_off_site_mtc += daily_cost
                    else:
                        on_site_maint_map[f"{yr}_{mn}"] = on_site_maint_map.get(f"{yr}_{mn}", 0.0) + daily_cost

            total_insurance = ins_eq_map.get(eq_id, 0.0)
            net_off_site_mtc = during_purchase_mtc

            # Monthly MTC List (Single column per month)
            month_mtc_data = []
            for tm in timeline:
                yr, mn = tm["year"], tm["month"]
                mtc_val = on_site_maint_map.get(f"{yr}_{mn}", 0.0)
                month_mtc_data.append(round(mtc_val, 2))

            own_eq = own_eq_map.get(p_clean)
            mapped_asset_type = eq["asset_type"] or ""
            mapped_owner = eq["owner_name"] or ""
            if own_eq:
                vt = (own_eq.get("vehicle_type") or "").strip().lower()
                if not mapped_asset_type:
                    if "dyna" in vt:
                        mapped_asset_type = "Dyna"
                    elif any(k in vt for k in ("dump truck", "flatbed", "flat bed", "water tanker", "tanker", "head", "trailer", "tractor")):
                        mapped_asset_type = "Head"
                if not mapped_owner and (own_eq.get("vehicle_owner") or "").strip():
                    mapped_owner = own_eq["vehicle_owner"].strip()
            if not mapped_owner and owner_logs_by_plate.get(p_clean):
                last_owner = next((ol["owner_name"] for ol in reversed(owner_logs_by_plate[p_clean]) if ol.get("owner_name")), "")
                if last_owner:
                    mapped_owner = last_owner

            records.append({
                "id": eq["id"],
                "asset_type": mapped_asset_type,
                "model": eq["model"],
                "make": eq["make"],
                "owner_name": mapped_owner,
                "owner_logs": owner_logs_by_plate.get(p_clean, []),
                "plate_no": eq["plate_no"],
                "purchase_date": eq["purchase_date"],
                "purchase_cost": float(eq["purchase_cost"]),
                "mtc_during_purchase": round(net_off_site_mtc, 2),
                "total_insurance": round(total_insurance, 2),
                "reached_site_date": first_site_date,
                "first_site": first_site_name,
                "total_off_site_mtc": round(total_off_site_mtc, 2),
                "monthly_mtc": month_mtc_data
            })

        return {
            "success": True,
            "records": records,
            "timeline": timeline
        }
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@router.post("/save")
def save_aks_summary_data(payload: AKSSummarySavePayload):
    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor()
        for item in payload.updates:
            if item.field not in ALLOWED_FIELDS:
                continue

            val = str(item.value).strip() if item.value is not None else ""
            query = f"""
                INSERT INTO equipment_aks_details (equipment_id, {item.field}, updated_at)
                VALUES (%s, %s, CURRENT_TIMESTAMP)
                ON CONFLICT (equipment_id)
                DO UPDATE SET {item.field} = EXCLUDED.{item.field}, updated_at = CURRENT_TIMESTAMP;
            """
            cur.execute(query, (item.equipment_id, val))
        conn.commit()
        return {"success": True, "message": f"{len(payload.updates)} updates saved successfully"}
    except Exception as e:
        if conn:
            conn.rollback()
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()

@router.get("/export-excel")
def export_aks_summary_excel():
    try:
        data_res = get_aks_summary_data()
        records = data_res["records"]
        timeline = data_res.get("timeline", [])

        wb = openpyxl.Workbook()
        ws = wb.active
        ws.title = "AKS Summary"

        head_fill_main = PatternFill(start_color="D9E1F2", end_color="D9E1F2", fill_type="solid")
        head_fill_month = PatternFill(start_color="C6D9F1", end_color="C6D9F1", fill_type="solid")
        head_font = Font(name="Segoe UI", size=11, bold=True, color="000000")
        regular_font = Font(name="Segoe UI", size=10)
        center_align = Alignment(horizontal="center", vertical="center")
        left_align = Alignment(horizontal="left", vertical="center")
        thin_border = Border(
            left=Side(style='thin', color='C0C0C0'),
            right=Side(style='thin', color='C0C0C0'),
            top=Side(style='thin', color='C0C0C0'),
            bottom=Side(style='thin', color='C0C0C0')
        )

        base_headers = [
            "SN", "Asset Type", "Model", "Make", "Owner Name", "Plate No / Asset Code",
            "Date Of Purchase", "Purchase Cost", "MTC During Purchase",
            "Insurance Cost", "Reached at Site", "Which Site",
            "Off-Site MTC"
        ]

        ws.row_dimensions[1].height = 26
        for c_idx, h_text in enumerate(base_headers, 1):
            c = ws.cell(row=1, column=c_idx, value=h_text)
            c.fill = head_fill_main
            c.font = head_font
            c.alignment = center_align
            c.border = thin_border

        for t_idx, tm in enumerate(timeline):
            c = ws.cell(row=1, column=len(base_headers) + 1 + t_idx, value=tm["label"])
            c.fill = head_fill_month
            c.font = head_font
            c.alignment = center_align
            c.border = thin_border

        trailing_headers = [
            ("Total Cost on Purchase", "E2EFDA"),
            ("Total Off-Site Maintenance Cost", "FCE4D6"),
            ("On-Site Maintenance Cost", "D9E1F2"),
            ("Total Cost", "FFF2CC"),
        ]
        trailing_start_col = len(base_headers) + len(timeline) + 1
        for tr_idx, (tr_text, tr_color) in enumerate(trailing_headers):
            c = ws.cell(row=1, column=trailing_start_col + tr_idx, value=tr_text)
            c.fill = PatternFill(start_color=tr_color, end_color=tr_color, fill_type="solid")
            c.font = head_font
            c.alignment = center_align
            c.border = thin_border

        total_cols = len(base_headers) + len(timeline) + len(trailing_headers)
        curr_row = 2

        for idx, item in enumerate(records, 1):
            ws.row_dimensions[curr_row].height = 22
            p_date_val = item.get("purchase_date")
            p_date_obj = None
            if p_date_val:
                try:
                    p_date_obj = datetime.strptime(str(p_date_val)[:10], "%Y-%m-%d").date()
                except Exception:
                    p_date_obj = None

            r_date_val = item.get("reached_site_date")
            r_date_obj = None
            if r_date_val:
                try:
                    r_date_obj = datetime.strptime(str(r_date_val)[:10], "%Y-%m-%d").date()
                except Exception:
                    r_date_obj = None

            ws.cell(row=curr_row, column=1, value=idx).alignment = center_align
            ws.cell(row=curr_row, column=2, value=item.get("asset_type") or "").alignment = center_align
            ws.cell(row=curr_row, column=3, value=item.get("model") or "").alignment = center_align
            ws.cell(row=curr_row, column=4, value=item.get("make") or "").alignment = center_align
            ws.cell(row=curr_row, column=5, value=item.get("owner_name") or "").alignment = center_align
            ws.cell(row=curr_row, column=6, value=item.get("plate_no") or "").alignment = center_align

            c_pdate = ws.cell(row=curr_row, column=7, value=p_date_obj)
            c_pdate.alignment = center_align
            if p_date_obj:
                c_pdate.number_format = 'dd-mmm-yy'

            pcost_val = float(item.get("purchase_cost") or 0)
            c_pcost = ws.cell(row=curr_row, column=8, value=pcost_val if pcost_val > 0 else "")
            c_pcost.alignment = center_align
            if pcost_val > 0:
                c_pcost.number_format = '#,##0.00'

            pmtc_val = float(item.get("mtc_during_purchase") or 0)
            c_pmtc = ws.cell(row=curr_row, column=9, value=pmtc_val if pmtc_val > 0 else "")
            c_pmtc.alignment = center_align
            if pmtc_val > 0:
                c_pmtc.number_format = '#,##0.00'

            pins_val = float(item.get("total_insurance") or 0)
            c_pins = ws.cell(row=curr_row, column=10, value=pins_val if pins_val > 0 else "")
            c_pins.alignment = center_align
            if pins_val > 0:
                c_pins.number_format = '#,##0.00'

            c_rdate = ws.cell(row=curr_row, column=11, value=r_date_obj)
            c_rdate.alignment = center_align
            if r_date_obj:
                c_rdate.number_format = 'dd-mmm-yy'

            ws.cell(row=curr_row, column=12, value=item.get("first_site") or "").alignment = left_align

            offsite_val = float(item.get("total_off_site_mtc") or 0)
            c_offsite = ws.cell(row=curr_row, column=13, value=offsite_val if offsite_val > 0 else "")
            c_offsite.alignment = center_align
            if offsite_val > 0:
                c_offsite.number_format = '#,##0.00'

            m_mtc_list = item.get("monthly_mtc", [])
            on_site_sum = 0.0
            for m_idx, m_val in enumerate(m_mtc_list):
                val_num = float(m_val or 0)
                on_site_sum += val_num
                c_m = ws.cell(row=curr_row, column=14 + m_idx, value=val_num if val_num > 0 else "")
                c_m.alignment = center_align
                if val_num > 0:
                    c_m.number_format = '#,##0.00'

            purch_tot_val = float(item.get("purchase_cost") or 0) + float(item.get("mtc_during_purchase") or 0) + float(item.get("total_insurance") or 0)
            grand_tot_val = purch_tot_val + offsite_val + on_site_sum

            trailing_vals = [purch_tot_val, offsite_val, on_site_sum, grand_tot_val]
            for tr_idx, tr_val in enumerate(trailing_vals):
                c_tr = ws.cell(row=curr_row, column=trailing_start_col + tr_idx, value=tr_val if tr_val > 0 else "")
                c_tr.alignment = center_align
                if tr_val > 0:
                    c_tr.number_format = '#,##0.00'

            for c_num in range(1, total_cols + 1):
                cell = ws.cell(row=curr_row, column=c_num)
                cell.border = thin_border
                cell.font = Font(name="Segoe UI", size=10, bold=(c_num >= trailing_start_col))

            curr_row += 1

        last_col_letter = get_column_letter(total_cols)
        ws.auto_filter.ref = f"A1:{last_col_letter}{curr_row - 1}"
        ws.sheet_view.zoomScale = 85
        ws.freeze_panes = 'A2'

        for col in ws.columns:
            max_len = 0
            col_letter = get_column_letter(col[0].column)
            for cell in col:
                val = cell.value
                if val:
                    val_str = val.strftime('%d-%b-%y') if isinstance(val, (datetime, date)) else str(val)
                    max_len = max(max_len, len(val_str))
            ws.column_dimensions[col_letter].width = max(max_len + 4, 12)

        output = io.BytesIO()
        wb.save(output)
        output.seek(0)
        filename = f"Equipment_AKS_Summary_{date.today().strftime('%Y_%m_%d')}.xlsx"
        return Response(
            content=output.getvalue(),
            media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            headers={"Content-Disposition": f"attachment; filename={filename}"}
        )
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))