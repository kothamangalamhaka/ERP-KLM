import io
import os
from datetime import date, datetime, timedelta
from typing import Any

import openpyxl
import psycopg2
from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import Response
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter
from psycopg2 import sql
from psycopg2.extras import RealDictCursor, execute_batch
from pydantic import BaseModel, Field
from utils.erp_auth import verify_erp_token

router = APIRouter(
    prefix="/py/own-equipment",
    tags=["Own Equipment Tracker"],
    dependencies=[Depends(verify_erp_token)],
)


class InlineLogEdit(BaseModel):
    equipment_id: int = Field(..., gt=0)
    year: int = Field(..., ge=2000, le=2100)
    month: int = Field(..., ge=1, le=12)
    maintenance_cost: float = 0
    basic_salary: float = 0
    overtime: float = 0
    allowance: float = 0
    penalty: float = 0
    santook_rent: float = 0
    kafil_comm: float = 0
    owner_comm: float = 0
    investor_comm: float = 0
    debit: float = 0
    pwas: float = 0
    other_expense: float = 0
    op_revenue: float = 0


class BulkLogUpdateRequest(BaseModel):
    logs: list[InlineLogEdit]


class CellUpdateItem(BaseModel):
    equipment_id: int = Field(..., gt=0)
    year: int = Field(..., ge=2000, le=2100)
    month: int = Field(..., ge=1, le=12)
    field: str
    value: Any


class CellLevelUpdateRequest(BaseModel):
    updates: list[CellUpdateItem]


ALLOWED_COLUMNS = {
    "maintenance_cost",
    "basic_salary",
    "overtime",
    "allowance",
    "penalty",
    "santook_rent",
    "kafil_comm",
    "kafil_pct",
    "owner_comm",
    "investor_comm",
    "insurance",
    "debit",
    "pwas",
    "other_expense",
    "op_revenue",
    "qc_cost",
}


@router.post("/cell-level-save")
async def cell_level_save(payload: CellLevelUpdateRequest):
    try:
        conn = psycopg2.connect(
            dbname=os.getenv("DB_NAME"),
            user=os.getenv("DB_USER"),
            password=os.getenv("DB_PASS"),
            host=os.getenv("DB_HOST", "127.0.0.1"),
            port=os.getenv("DB_PORT", "5432"),
        )
        cur = conn.cursor()

        for item in payload.updates:
            if item.field not in ALLOWED_COLUMNS:
                continue

            col_ident = sql.Identifier(item.field)
            query = sql.SQL(
                """
                INSERT INTO equipment_monthly_logs (equipment_id, year, month, {col})
                VALUES (%s, %s, %s, %s)
                ON CONFLICT (equipment_id, year, month)
                DO UPDATE SET {col} = EXCLUDED.{col};
                """
            ).format(col=col_ident)
            cur.execute(query, (item.equipment_id, item.year, item.month, item.value))

        conn.commit()
        cur.close()
        conn.close()

        return {
            "success": True,
            "message": f"Successfully updated {len(payload.updates)} cell values!",
        }
    except Exception as e:  # noqa: BLE001
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/bulk-save-logs")
async def bulk_save_logs(payload: BulkLogUpdateRequest):
    try:
        conn = psycopg2.connect(
            dbname=os.getenv("DB_NAME"),
            user=os.getenv("DB_USER"),
            password=os.getenv("DB_PASS"),
            host=os.getenv("DB_HOST", "127.0.0.1"),
            port=os.getenv("DB_PORT", "5432"),
        )
        cur = conn.cursor()

        query = """
            INSERT INTO equipment_monthly_logs (
                equipment_id, year, month, maintenance_cost, basic_salary, overtime, 
                allowance, penalty, santook_rent, kafil_comm, owner_comm, investor_comm, 
                debit, pwas, other_expense, op_revenue
            )
            VALUES (
                %(equipment_id)s, %(year)s, %(month)s, %(maintenance_cost)s, %(basic_salary)s, %(overtime)s,
                %(allowance)s, %(penalty)s, %(santook_rent)s, %(kafil_comm)s, %(owner_comm)s, %(investor_comm)s,
                %(debit)s, %(pwas)s, %(other_expense)s, %(op_revenue)s
            )
            ON CONFLICT (equipment_id, year, month)
            DO UPDATE SET 
                maintenance_cost = EXCLUDED.maintenance_cost,
                basic_salary = EXCLUDED.basic_salary,
                overtime = EXCLUDED.overtime,
                allowance = EXCLUDED.allowance,
                penalty = EXCLUDED.penalty,
                santook_rent = EXCLUDED.santook_rent,
                kafil_comm = EXCLUDED.kafil_comm,
                owner_comm = EXCLUDED.owner_comm,
                investor_comm = EXCLUDED.investor_comm,
                debit = EXCLUDED.debit,
                pwas = EXCLUDED.pwas,
                other_expense = EXCLUDED.other_expense,
                op_revenue = EXCLUDED.op_revenue;
        """

        log_dicts = []
        for item in payload.logs:
            d = item.dict()
            if "allowance" not in d or d["allowance"] is None:
                d["allowance"] = 0
            log_dicts.append(d)
        execute_batch(cur, query, log_dicts, page_size=100)

        conn.commit()
        cur.close()
        conn.close()

        return {
            "success": True,
            "message": f"Successfully bulk updated {len(log_dicts)} logs via Python Engine!",
        }
    except Exception as e:  # noqa: BLE001
        raise HTTPException(status_code=500, detail=str(e))


# ==========================================
# 🛡️ INSURANCE POLICY PRORATION ENDPOINTS
# ==========================================
class InsurancePolicyRequest(BaseModel):
    equipment_id: int
    start_date: str
    end_date: str
    amount: float
    target_month: str | None = None


def _get_eq_db_conn():
    return psycopg2.connect(
        dbname=os.getenv("DB_NAME"),
        user=os.getenv("DB_USER"),
        password=os.getenv("DB_PASS"),
        host=os.getenv("DB_HOST", "127.0.0.1"),
        port=os.getenv("DB_PORT", "5432"),
    )


def _resolve_insurance_month(d_curr: date, p_date):
    data_start_ym = (2026, 1)
    ym = (d_curr.year, d_curr.month)

    if p_date and p_date >= date(2026, 1, 1):
        p_ym = (p_date.year, p_date.month)
        if ym < p_ym:
            prev_ym = (
                (p_date.year - 1, 12)
                if p_date.month == 1
                else (p_date.year, p_date.month - 1)
            )
            return max(prev_ym, data_start_ym)

    if ym < data_start_ym:
        return data_start_ym
    return ym


def _sync_equipment_insurance(cur, equipment_id: int):
    """Post full policy amount to target_month if set, else fallback to day-wise proration."""
    cur.execute("ALTER TABLE equipment_insurance_policies ADD COLUMN IF NOT EXISTS target_month VARCHAR(7);")
    cur.execute("SELECT purchase_date FROM equipments WHERE id = %s;", (equipment_id,))
    eq_row = cur.fetchone()
    p_date = eq_row[0] if eq_row else None

    cur.execute(
        """
        SELECT start_date, end_date, amount, target_month
        FROM equipment_insurance_policies
        WHERE equipment_id = %s
        ORDER BY start_date ASC, id ASC;
    """,
        (equipment_id,),
    )
    policies = cur.fetchall()

    monthly_totals = {}
    for st_d, en_d, amt, target_month in policies:
        amt_f = float(amt or 0)
        if not st_d or not en_d or en_d < st_d or amt_f <= 0:
            continue
        tm = str(target_month or "").strip()
        if len(tm) == 7 and tm[4] == "-" and tm[:4].isdigit() and tm[5:].isdigit():
            key = (int(tm[:4]), int(tm[5:]))
            monthly_totals[key] = round(monthly_totals.get(key, 0.0) + amt_f, 2)
            continue

        total_days = (en_d - st_d).days + 1
        daily_rate = amt_f / total_days

        # Count exact days falling in each target (year, month)
        month_day_counts = {}
        curr = st_d
        while curr <= en_d:
            key = _resolve_insurance_month(curr, p_date)
            month_day_counts[key] = month_day_counts.get(key, 0) + 1
            curr += timedelta(days=1)

        sorted_months = sorted(month_day_counts.keys())
        allocated = 0.0
        for idx, key in enumerate(sorted_months):
            if idx == len(sorted_months) - 1:
                m_amt = round(amt_f - allocated, 2)
            else:
                m_amt = round(daily_rate * month_day_counts[key], 2)
                allocated = round(allocated + m_amt, 2)
            monthly_totals[key] = round(monthly_totals.get(key, 0.0) + m_amt, 2)

    # Reset existing insurance for this equipment, then upsert recalculated monthly totals
    cur.execute(
        "UPDATE equipment_monthly_logs SET insurance = 0 WHERE equipment_id = %s;",
        (equipment_id,),
    )
    for (yr, mn), val in monthly_totals.items():
        cur.execute(
            """
            INSERT INTO equipment_monthly_logs (equipment_id, year, month, insurance)
            VALUES (%s, %s, %s, %s)
            ON CONFLICT (equipment_id, year, month)
            DO UPDATE SET insurance = EXCLUDED.insurance;
        """,
            (equipment_id, yr, mn, val),
        )


@router.get("/insurance-policies/{equipment_id}")
async def list_insurance_policies(equipment_id: int):
    try:
        conn = _get_eq_db_conn()
        cur = conn.cursor(cursor_factory=RealDictCursor)
        cur.execute("ALTER TABLE equipment_insurance_policies ADD COLUMN IF NOT EXISTS target_month VARCHAR(7);")
        conn.commit()
        cur.execute(
            """
            SELECT id, equipment_id, start_date, end_date, amount, target_month
            FROM equipment_insurance_policies
            WHERE equipment_id = %s
            ORDER BY start_date DESC, id DESC;
        """,
            (equipment_id,),
        )
        rows = cur.fetchall()
        cur.close()
        conn.close()
        policies = []
        for r in rows:
            st = r["start_date"]
            en = r["end_date"]
            days = (en - st).days + 1 if (st and en and en >= st) else 0
            policies.append(
                {
                    "id": r["id"],
                    "equipment_id": r["equipment_id"],
                    "start_date": st.isoformat() if st else "",
                    "end_date": en.isoformat() if en else "",
                    "amount": float(r["amount"] or 0),
                    "target_month": r.get("target_month") or "",
                    "days": days,
                }
            )
        return {"success": True, "policies": policies}
    except Exception as e:  # noqa: BLE001
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/insurance-policies")
async def add_insurance_policy(payload: InsurancePolicyRequest):
    try:
        st_d = datetime.strptime(payload.start_date[:10], "%Y-%m-%d").date()
        en_d = datetime.strptime(payload.end_date[:10], "%Y-%m-%d").date()
        if en_d < st_d:
            raise HTTPException(
                status_code=400, detail="End Date must be on or after Start Date."
            )
        if payload.amount <= 0:
            raise HTTPException(
                status_code=400, detail="Amount must be greater than 0."
            )

        conn = _get_eq_db_conn()
        cur = conn.cursor()
        cur.execute("ALTER TABLE equipment_insurance_policies ADD COLUMN IF NOT EXISTS target_month VARCHAR(7);")
        tm_val = (payload.target_month or "").strip() or None
        cur.execute(
            """
            INSERT INTO equipment_insurance_policies (equipment_id, start_date, end_date, amount, target_month)
            VALUES (%s, %s, %s, %s, %s)
            RETURNING id;
        """,
            (payload.equipment_id, st_d, en_d, round(float(payload.amount), 2), tm_val),
        )
        new_id = cur.fetchone()[0]
        _sync_equipment_insurance(cur, payload.equipment_id)
        conn.commit()
        cur.close()
        conn.close()
        return {
            "success": True,
            "id": new_id,
            "message": "Insurance policy saved & distributed monthly!",
        }
    except HTTPException:
        raise
    except Exception as e:  # noqa: BLE001
        raise HTTPException(status_code=500, detail=str(e))


@router.put("/insurance-policies/{policy_id}")
async def update_insurance_policy(policy_id: int, payload: InsurancePolicyRequest):
    try:
        st_d = datetime.strptime(payload.start_date[:10], "%Y-%m-%d").date()
        en_d = datetime.strptime(payload.end_date[:10], "%Y-%m-%d").date()
        if en_d < st_d:
            raise HTTPException(
                status_code=400, detail="End Date must be on or after Start Date."
            )
        if payload.amount <= 0:
            raise HTTPException(
                status_code=400, detail="Amount must be greater than 0."
            )

        conn = _get_eq_db_conn()
        cur = conn.cursor()
        cur.execute("ALTER TABLE equipment_insurance_policies ADD COLUMN IF NOT EXISTS target_month VARCHAR(7);")
        tm_val = (payload.target_month or "").strip() or None
        cur.execute(
            """
            UPDATE equipment_insurance_policies
            SET start_date = %s, end_date = %s, amount = %s, target_month = %s
            WHERE id = %s
            RETURNING equipment_id;
        """,
            (st_d, en_d, round(float(payload.amount), 2), tm_val, policy_id),
        )
        row = cur.fetchone()
        if not row:
            cur.close()
            conn.close()
            raise HTTPException(status_code=404, detail="Policy not found.")
        eq_id = row[0]
        _sync_equipment_insurance(cur, eq_id)
        conn.commit()
        cur.close()
        conn.close()
        return {
            "success": True,
            "id": policy_id,
            "message": "Insurance policy updated & redistributed monthly!",
        }
    except HTTPException:
        raise
    except Exception as e:  # noqa: BLE001
        raise HTTPException(status_code=500, detail=str(e))


@router.delete("/insurance-policies/{policy_id}")
async def delete_insurance_policy(policy_id: int):
    try:
        conn = _get_eq_db_conn()
        cur = conn.cursor()
        cur.execute(
            "DELETE FROM equipment_insurance_policies WHERE id = %s RETURNING equipment_id;",
            (policy_id,),
        )
        row = cur.fetchone()
        if not row:
            cur.close()
            conn.close()
            raise HTTPException(status_code=404, detail="Policy not found.")
        eq_id = row[0]
        _sync_equipment_insurance(cur, eq_id)
        conn.commit()
        cur.close()
        conn.close()
        return {
            "success": True,
            "message": "Insurance policy deleted & monthly values updated!",
        }
    except HTTPException:
        raise
    except Exception as e:  # noqa: BLE001
        raise HTTPException(status_code=500, detail=str(e))


class ExportMultiSheetRequest(BaseModel):
    file_name: str = "Equipment_Wise_Details.xlsx"
    equipments: list


@router.post("/export-multi-sheet-excel")
async def export_multi_sheet_excel(payload: ExportMultiSheetRequest):
    try:
        output = io.BytesIO()
        wb = openpyxl.Workbook()
        wb.remove(wb.active)  # Remove default empty sheet

        header_fill = PatternFill(
            start_color="D9E1F2", end_color="D9E1F2", fill_type="solid"
        )
        total_fill = PatternFill(
            start_color="EAEFF8", end_color="EAEFF8", fill_type="solid"
        )
        header_font = Font(name="Calibri", size=11, bold=True, color="000000")
        data_font = Font(name="Calibri", size=11)
        bold_font = Font(name="Calibri", size=11, bold=True)

        thin_border = Border(
            left=Side(style="thin", color="C0C0C0"),
            right=Side(style="thin", color="C0C0C0"),
            top=Side(style="thin", color="C0C0C0"),
            bottom=Side(style="thin", color="C0C0C0"),
        )

        headers = [
            "Year",
            "Month",
            "Maintenance Cost",
            "Driver (Basic + OT + Allowance)",
            "Penalty",
            "Santook Rent",
            "Insurance",
            "Kafil Commission",
            "Owner Commission",
            "Investor Commission",
            "Debit Note",
            "PWAS",
            "Other Expenses",
            "Operational Revenue",
            "Gain / Loss",
        ]

        for eq in payload.equipments:
            sheet_title = (
                str(eq.get("plate_no", "Sheet"))[:31]
                .replace("/", "-")
                .replace("\\", "-")
            )
            ws = wb.create_sheet(title=sheet_title)

            # Title Row
            title_text = f"Plate No: {eq.get('plate_no')} | Purchase Date: {eq.get('purchase_date', 'N/A')} | Purchase Cost: {eq.get('purchase_cost', 0)} SAR"
            rem_cost = float(eq.get("remaining_purchase_cost", 0) or 0)
            if rem_cost > 0:
                title_text += f" | Remaining Cost: {rem_cost} SAR"

            ws.merge_cells("A1:O1")
            title_cell = ws.cell(row=1, column=1, value=title_text)
            title_cell.font = Font(name="Calibri", size=12, bold=True, color="1E40AF")
            title_cell.alignment = Alignment(horizontal="left", vertical="center")
            ws.row_dimensions[1].height = 28

            # Header Row
            ws.row_dimensions[2].height = 24
            for c_idx, h_text in enumerate(headers, 1):
                cell = ws.cell(row=2, column=c_idx, value=h_text)
                cell.font = header_font
                cell.fill = header_fill
                cell.alignment = Alignment(
                    horizontal="center", vertical="center", wrap_text=True
                )
                cell.border = thin_border

            # Data Rows (All cells horizontally and vertically CENTER aligned)
            rows_data = eq.get("rows", [])
            row_num = 3
            for r in rows_data:
                ws.row_dimensions[row_num].height = 20
                for c_idx, val in enumerate(r, 1):
                    cell = ws.cell(row=row_num, column=c_idx, value=val)
                    cell.font = data_font
                    cell.border = thin_border
                    cell.alignment = Alignment(horizontal="center", vertical="center")

                    if c_idx in [1, 2]:
                        cell.font = bold_font
                    elif c_idx == 15:  # Gain/Loss color
                        cell.font = Font(
                            name="Calibri",
                            size=11,
                            bold=True,
                            color="FF0000" if float(val or 0) < 0 else "008000",
                        )
                row_num += 1

            # Total Row (Center aligned)
            totals_data = eq.get("totals", [])
            if totals_data:
                ws.row_dimensions[row_num].height = 22
                for c_idx, val in enumerate(totals_data, 1):
                    cell = ws.cell(row=row_num, column=c_idx, value=val)
                    cell.font = bold_font
                    cell.fill = total_fill
                    cell.border = thin_border
                    cell.alignment = Alignment(horizontal="center", vertical="center")

                    if c_idx == 15:
                        cell.font = Font(
                            name="Calibri",
                            size=11,
                            bold=True,
                            color="FF0000" if float(val or 0) < 0 else "008000",
                        )

            # 🟢 Enable AutoFilter on Row 2 (excluding Total row) & Freeze Row 2
            last_data_row = row_num - 1 if rows_data else 2
            ws.auto_filter.ref = f"A2:O{last_data_row}"
            ws.freeze_panes = "A3"

            # 🟢 AUTO COLUMN WIDTHS (Skip Row 1 Title to prevent Year column from getting too wide)
            for c_idx in range(1, len(headers) + 1):
                col_letter = get_column_letter(c_idx)
                if c_idx == 1:
                    ws.column_dimensions[
                        col_letter
                    ].width = 10  # Year column fixed small width
                elif c_idx == 2:
                    ws.column_dimensions[
                        col_letter
                    ].width = 11  # Month column fixed width
                else:
                    max_len = 0
                    for row_idx in range(2, ws.max_row + 1):
                        cell_val = ws.cell(row=row_idx, column=c_idx).value
                        if cell_val is not None:
                            max_len = max(max_len, len(str(cell_val)))
                    ws.column_dimensions[col_letter].width = max(max_len + 3, 14)

            ws.sheet_view.zoomScale = 85

        wb.save(output)
        output.seek(0)

        return Response(
            content=output.getvalue(),
            media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            headers={
                "Content-Disposition": f"attachment; filename={payload.file_name}"
            },
        )
    except Exception as e:  # noqa: BLE001
        raise HTTPException(status_code=500, detail=str(e))
