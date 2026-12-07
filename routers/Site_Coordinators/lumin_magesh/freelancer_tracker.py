import os
from datetime import date
from typing import List, Optional
from fastapi import APIRouter, HTTPException, Depends
from fastapi.responses import StreamingResponse
from pydantic import BaseModel
import psycopg2
from psycopg2.extras import RealDictCursor
import openpyxl
from openpyxl.styles import Font, PatternFill, Alignment
from io import BytesIO
from dotenv import load_dotenv

from .auth import verify_lumin_token

load_dotenv()

router = APIRouter(prefix="/lumin-magesh/freelancer-tracker", tags=["Lumin Magesh - Freelancer Tracker"])

def get_db_connection():
    return psycopg2.connect(
        host=os.getenv("DB_HOST", "localhost"),
        database=os.getenv("DB_NAME", "erp_database"),
        user=os.getenv("DB_USER", "postgres"),
        password=os.getenv("DB_PASS", ""),
        port=os.getenv("DB_PORT", "5432")
    )

class InitialFreelancerPayment(BaseModel):
    payment_date: date
    amount_paid: float

class FreelancerEntryCreate(BaseModel):
    freelancer_name: str
    service_role: str = ""
    project_name: str = ""
    timesheet_month: str = ""
    submission_date: date
    worked_units: float
    rate_per_unit: float
    total_amount: float
    payment_gap: int
    due_date: date
    bank_method: str = ""
    remarks: str = ""
    initial_payments: Optional[List[InitialFreelancerPayment]] = []

class FreelancerPaymentEditItem(BaseModel):
    id: Optional[int] = None
    payment_date: date
    amount_paid: float

class FreelancerEntryUpdate(BaseModel):
    freelancer_name: str
    service_role: str = ""
    project_name: str = ""
    timesheet_month: str = ""
    submission_date: date
    worked_units: float
    rate_per_unit: float
    total_amount: float
    payment_gap: int
    due_date: date
    bank_method: str = ""
    remarks: str = ""
    payments: Optional[List[FreelancerPaymentEditItem]] = None

class FreelancerPaymentCreate(BaseModel):
    entry_id: int
    payment_date: date
    amount_paid: float

class RemarksUpdate(BaseModel):
    remarks: str = ""

class FreelancerCreate(BaseModel):
    freelancer_name: str
    service_role: str = ""

@router.get("/entries", dependencies=[Depends(verify_lumin_token)])
def get_freelancer_entries():
    conn = get_db_connection()
    cur = conn.cursor(cursor_factory=RealDictCursor)
    try:
        cur.execute("""
            SELECT id, freelancer_name, COALESCE(service_role, '') AS service_role,
                   COALESCE(project_name, '') AS project_name,
                   COALESCE(timesheet_month, '') AS timesheet_month,
                   submission_date, worked_units, rate_per_unit, total_amount,
                   payment_gap, due_date, COALESCE(bank_method, '') AS bank_method,
                   COALESCE(remarks, '') AS remarks
            FROM lumin_magesh_freelancer_entries
            ORDER BY submission_date DESC, id DESC
        """)
        entries = cur.fetchall()

        cur.execute("""
            SELECT id, entry_id, payment_date, amount_paid
            FROM lumin_magesh_freelancer_payments
            ORDER BY payment_date ASC, id ASC
        """)
        payments = cur.fetchall()

        payment_map = {}
        for p in payments:
            payment_map.setdefault(p["entry_id"], []).append({
                "id": p["id"],
                "payment_date": str(p["payment_date"]),
                "amount_paid": float(p["amount_paid"])
            })

        today = date.today()
        result = []
        for e in entries:
            e_payments = payment_map.get(e["id"], [])
            total_paid = sum(p["amount_paid"] for p in e_payments)
            tot_amt = float(e["total_amount"])
            balance_due = round(tot_amt - total_paid, 2)
            due_dt = e["due_date"]
            days_remaining = (due_dt - today).days if (balance_due > 0 and due_dt) else None
            overdue_days = (today - due_dt).days if (balance_due > 0 and due_dt and today > due_dt) else 0

            if balance_due <= 0:
                status = "Fully Paid"
            elif overdue_days > 0:
                status = f"Overdue ({overdue_days}d)"
            elif total_paid > 0:
                status = "Partially Paid"
            else:
                status = "Pending"

            result.append({
                "id": e["id"],
                "freelancer_name": e["freelancer_name"],
                "service_role": e["service_role"],
                "project_name": e["project_name"],
                "timesheet_month": e["timesheet_month"],
                "submission_date": str(e["submission_date"]),
                "worked_units": float(e["worked_units"]),
                "rate_per_unit": float(e["rate_per_unit"]),
                "total_amount": tot_amt,
                "payment_gap": e["payment_gap"],
                "due_date": str(due_dt) if due_dt else "",
                "payments": e_payments,
                "total_paid": round(total_paid, 2),
                "balance_due": balance_due,
                "days_remaining": days_remaining,
                "overdue_days": overdue_days,
                "payment_status": status,
                "bank_method": e["bank_method"],
                "remarks": e["remarks"]
            })
        return result
    finally:
        cur.close()
        conn.close()

@router.post("/entries", dependencies=[Depends(verify_lumin_token)])
def add_freelancer_entry(data: FreelancerEntryCreate):
    conn = get_db_connection()
    cur = conn.cursor()
    try:
        f_name = data.freelancer_name.strip()
        s_role = data.service_role.strip()
        cur.execute("""
            INSERT INTO lumin_magesh_freelancer_entries
            (freelancer_name, service_role, project_name, timesheet_month, submission_date,
             worked_units, rate_per_unit, total_amount, payment_gap, due_date, bank_method, remarks)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
            RETURNING id
        """, (
            f_name, s_role, data.project_name.strip(), data.timesheet_month.strip(),
            data.submission_date, data.worked_units, data.rate_per_unit, data.total_amount,
            data.payment_gap, data.due_date, data.bank_method.strip(), data.remarks.strip()
        ))
        new_id = cur.fetchone()[0]

        if f_name:
            cur.execute("""
                INSERT INTO lumin_magesh_freelancers (freelancer_name, service_role)
                VALUES (%s, %s)
                ON CONFLICT (freelancer_name, service_role) DO NOTHING
            """, (f_name, s_role))

        if data.initial_payments:
            for p in data.initial_payments:
                if p.amount_paid <= 0:
                    raise HTTPException(status_code=400, detail="Amount Paid must be greater than 0")
                cur.execute("""
                    INSERT INTO lumin_magesh_freelancer_payments (entry_id, payment_date, amount_paid)
                    VALUES (%s, %s, %s)
                """, (new_id, p.payment_date, p.amount_paid))

        conn.commit()
        return {"status": "success", "id": new_id}
    finally:
        cur.close()
        conn.close()

@router.put("/entries/{entry_id}", dependencies=[Depends(verify_lumin_token)])
def update_freelancer_entry(entry_id: int, data: FreelancerEntryUpdate):
    conn = get_db_connection()
    cur = conn.cursor()
    try:
        f_name = data.freelancer_name.strip()
        s_role = data.service_role.strip()
        cur.execute("""
            UPDATE lumin_magesh_freelancer_entries
            SET freelancer_name = %s,
                service_role = %s,
                project_name = %s,
                timesheet_month = %s,
                submission_date = %s,
                worked_units = %s,
                rate_per_unit = %s,
                total_amount = %s,
                payment_gap = %s,
                due_date = %s,
                bank_method = %s,
                remarks = %s
            WHERE id = %s
        """, (
            f_name, s_role, data.project_name.strip(), data.timesheet_month.strip(),
            data.submission_date, data.worked_units, data.rate_per_unit, data.total_amount,
            data.payment_gap, data.due_date, data.bank_method.strip(), data.remarks.strip(),
            entry_id
        ))
        if cur.rowcount == 0:
            conn.rollback()
            raise HTTPException(status_code=404, detail="Entry not found")

        if f_name:
            cur.execute("""
                INSERT INTO lumin_magesh_freelancers (freelancer_name, service_role)
                VALUES (%s, %s)
                ON CONFLICT (freelancer_name, service_role) DO NOTHING
            """, (f_name, s_role))

        if data.payments is not None:
            cur.execute("SELECT id FROM lumin_magesh_freelancer_payments WHERE entry_id = %s", (entry_id,))
            existing_ids = {row[0] for row in cur.fetchall()}
            keep_ids = set()

            for p in data.payments:
                if p.amount_paid <= 0:
                    conn.rollback()
                    raise HTTPException(status_code=400, detail="Amount Paid must be greater than 0")
                if p.id and p.id in existing_ids:
                    cur.execute("""
                        UPDATE lumin_magesh_freelancer_payments
                        SET payment_date = %s, amount_paid = %s
                        WHERE id = %s AND entry_id = %s
                    """, (p.payment_date, p.amount_paid, p.id, entry_id))
                    keep_ids.add(p.id)
                else:
                    cur.execute("""
                        INSERT INTO lumin_magesh_freelancer_payments (entry_id, payment_date, amount_paid)
                        VALUES (%s, %s, %s)
                    """, (entry_id, p.payment_date, p.amount_paid))

            to_delete = list(existing_ids - keep_ids)
            if to_delete:
                cur.execute(
                    "DELETE FROM lumin_magesh_freelancer_payments WHERE entry_id = %s AND id = ANY(%s)",
                    (entry_id, to_delete)
                )

        conn.commit()
        return {"status": "success"}
    finally:
        cur.close()
        conn.close()

@router.patch("/entries/{entry_id}/remarks", dependencies=[Depends(verify_lumin_token)])
def update_freelancer_remarks(entry_id: int, data: RemarksUpdate):
    conn = get_db_connection()
    cur = conn.cursor()
    try:
        cur.execute("""
            UPDATE lumin_magesh_freelancer_entries
            SET remarks = %s
            WHERE id = %s
        """, (data.remarks.strip(), entry_id))
        if cur.rowcount == 0:
            conn.rollback()
            raise HTTPException(status_code=404, detail="Entry not found")
        conn.commit()
        return {"status": "success", "remarks": data.remarks.strip()}
    finally:
        cur.close()
        conn.close()

@router.delete("/entries/{entry_id}", dependencies=[Depends(verify_lumin_token)])
def delete_freelancer_entry(entry_id: int):
    conn = get_db_connection()
    cur = conn.cursor()
    try:
        cur.execute("DELETE FROM lumin_magesh_freelancer_payments WHERE entry_id = %s", (entry_id,))
        cur.execute("DELETE FROM lumin_magesh_freelancer_entries WHERE id = %s", (entry_id,))
        if cur.rowcount == 0:
            conn.rollback()
            raise HTTPException(status_code=404, detail="Entry not found")
        conn.commit()
        return {"status": "success"}
    finally:
        cur.close()
        conn.close()

@router.post("/payments", dependencies=[Depends(verify_lumin_token)])
def add_freelancer_payment(data: FreelancerPaymentCreate):
    if data.amount_paid <= 0:
        raise HTTPException(status_code=400, detail="Amount Paid must be greater than 0")
    conn = get_db_connection()
    cur = conn.cursor()
    try:
        cur.execute("""
            INSERT INTO lumin_magesh_freelancer_payments (entry_id, payment_date, amount_paid)
            VALUES (%s, %s, %s)
            RETURNING id
        """, (data.entry_id, data.payment_date, data.amount_paid))
        pay_id = cur.fetchone()[0]
        conn.commit()
        return {"status": "success", "id": pay_id}
    finally:
        cur.close()
        conn.close()

@router.get("/freelancers", dependencies=[Depends(verify_lumin_token)])
def get_freelancers():
    conn = get_db_connection()
    cur = conn.cursor(cursor_factory=RealDictCursor)
    try:
        cur.execute("""
            SELECT DISTINCT TRIM(freelancer_name) AS freelancer_name,
                            TRIM(COALESCE(service_role, '')) AS service_role
            FROM (
                SELECT freelancer_name, service_role FROM lumin_magesh_freelancers
                UNION
                SELECT freelancer_name, service_role FROM lumin_magesh_freelancer_entries
            ) combined
            WHERE TRIM(COALESCE(freelancer_name, '')) <> ''
            ORDER BY freelancer_name ASC, service_role ASC
        """)
        rows = cur.fetchall()
        grouped = {}
        for r in rows:
            f = r["freelancer_name"]
            s = r["service_role"]
            if f not in grouped:
                grouped[f] = []
            if s and s not in grouped[f]:
                grouped[f].append(s)
        return [{"freelancer_name": f, "roles": roles} for f, roles in grouped.items()]
    finally:
        cur.close()
        conn.close()

@router.post("/freelancers", dependencies=[Depends(verify_lumin_token)])
def add_freelancer(data: FreelancerCreate):
    f_name = data.freelancer_name.strip()
    s_role = data.service_role.strip()
    if not f_name:
        raise HTTPException(status_code=400, detail="Freelancer Name is required")
    conn = get_db_connection()
    cur = conn.cursor()
    try:
        cur.execute("""
            INSERT INTO lumin_magesh_freelancers (freelancer_name, service_role)
            VALUES (%s, %s)
            ON CONFLICT (freelancer_name, service_role) DO NOTHING
        """, (f_name, s_role))
        conn.commit()
        return {"status": "success"}
    finally:
        cur.close()
        conn.close()

@router.get("/freelancer-statement", dependencies=[Depends(verify_lumin_token)])
def get_freelancer_statement(freelancer: str):
    target = freelancer.strip()
    if not target:
        raise HTTPException(status_code=400, detail="Freelancer name is required")
    conn = get_db_connection()
    cur = conn.cursor(cursor_factory=RealDictCursor)
    try:
        cur.execute("""
            SELECT id, freelancer_name, COALESCE(service_role, '') AS service_role,
                   COALESCE(project_name, '') AS project_name,
                   COALESCE(timesheet_month, '') AS timesheet_month,
                   submission_date, worked_units, rate_per_unit, total_amount,
                   payment_gap, due_date, COALESCE(bank_method, '') AS bank_method
            FROM lumin_magesh_freelancer_entries
            WHERE LOWER(TRIM(freelancer_name)) = LOWER(%s)
            ORDER BY submission_date ASC, id ASC
        """, (target,))
        entries = cur.fetchall()
        entry_ids = [e["id"] for e in entries]
        payment_map = {}
        if entry_ids:
            cur.execute("""
                SELECT id, entry_id, payment_date, amount_paid
                FROM lumin_magesh_freelancer_payments
                WHERE entry_id = ANY(%s)
                ORDER BY payment_date ASC, id ASC
            """, (entry_ids,))
            for p in cur.fetchall():
                payment_map.setdefault(p["entry_id"], []).append({
                    "id": p["id"],
                    "payment_date": str(p["payment_date"]),
                    "amount_paid": float(p["amount_paid"])
                })

        total_billed = 0.0
        total_paid_all = 0.0
        roles_set = []
        items = []
        for e in entries:
            e_payments = payment_map.get(e["id"], [])
            tot_paid = sum(p["amount_paid"] for p in e_payments)
            tot_amt = float(e["total_amount"])
            role = e["service_role"].strip()
            if role and role not in roles_set:
                roles_set.append(role)
            total_billed += tot_amt
            total_paid_all += tot_paid
            items.append({
                "id": e["id"],
                "service_role": role,
                "project_name": e["project_name"],
                "timesheet_month": e["timesheet_month"],
                "submission_date": str(e["submission_date"]),
                "worked_units": float(e["worked_units"]),
                "rate_per_unit": float(e["rate_per_unit"]),
                "total_amount": tot_amt,
                "due_date": str(e["due_date"]) if e["due_date"] else "",
                "payments": e_payments
            })

        return {
            "freelancer_name": entries[0]["freelancer_name"] if entries else target,
            "roles": roles_set,
            "total_billed": round(total_billed, 2),
            "total_paid": round(total_paid_all, 2),
            "balance_due": round(total_billed - total_paid_all, 2),
            "entries": items
        }
    finally:
        cur.close()
        conn.close()

@router.get("/export-excel", dependencies=[Depends(verify_lumin_token)])
def export_freelancer_excel():
    entries = get_freelancer_entries()
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "Freelancer Tracker"

    headers = [
        "S.No.", "Freelancer Name", "Service / Role", "Project",
        "Timesheet Month / Period", "Timesheet Submission Date",
        "Worked Hours / Days", "Rate / Unit (SAR)", "Total Amount (SAR)",
        "Payment Gap", "Payment Due Date", "Payment Date",
        "Amount Paid (SAR)", "Balance Due (SAR)", "Overdue Days",
        "Payment Status", "Bank / Payment Method", "Remarks"
    ]
    ws.append(headers)

    header_fill = PatternFill(start_color="00B0F0", end_color="00B0F0", fill_type="solid")
    header_font = Font(bold=True, color="FFFFFF")

    for col_num, _ in enumerate(headers, 1):
        cell = ws.cell(row=1, column=col_num)
        cell.fill = header_fill
        cell.font = header_font
        cell.alignment = Alignment(horizontal="center", vertical="center")

    ws.freeze_panes = "A2"
    ws.auto_filter.ref = f"A1:R{len(entries) + 1}"
    ws.sheet_view.zoomScale = 80

    for idx, e in enumerate(entries, 1):
        sub_dt_obj = date.fromisoformat(e["submission_date"]) if e["submission_date"] else ""
        due_dt_obj = date.fromisoformat(e["due_date"]) if e["due_date"] else ""
        if len(e["payments"]) == 1:
            pay_dates = date.fromisoformat(e["payments"][0]["payment_date"])
        else:
            pay_dates = "\n".join([p["payment_date"] for p in e["payments"]]) if e["payments"] else "-"
        pay_amounts = "\n".join([f"{p['amount_paid']:.2f}" for p in e["payments"]]) if e["payments"] else "0.00"

        if e["balance_due"] <= 0:
            due_col_text = "Paid"
        elif e["overdue_days"] > 0:
            due_col_text = f"{e['overdue_days']} Days Overdue"
        elif e.get("days_remaining") == 0:
            due_col_text = "Due Today"
        elif e.get("days_remaining") is not None and e["days_remaining"] > 0:
            due_col_text = f"{e['days_remaining']} Days Left"
        else:
            due_col_text = "0 Days"

        row_data = [
            idx,
            e["freelancer_name"],
            e["service_role"],
            e["project_name"],
            e["timesheet_month"],
            sub_dt_obj,
            e["worked_units"],
            e["rate_per_unit"],
            e["total_amount"],
            e["payment_gap"],
            due_dt_obj,
            pay_dates,
            pay_amounts,
            e["balance_due"],
            due_col_text,
            e["payment_status"],
            e["bank_method"],
            e["remarks"]
        ]
        ws.append(row_data)
        row_idx = idx + 1
        if sub_dt_obj:
            ws.cell(row=row_idx, column=6).number_format = "dd-mmm-yyyy"
        if due_dt_obj:
            ws.cell(row=row_idx, column=11).number_format = "dd-mmm-yyyy"
        if len(e["payments"]) == 1:
            ws.cell(row=row_idx, column=12).number_format = "dd-mmm-yyyy"
        ws.cell(row=row_idx, column=12).alignment = Alignment(wrap_text=True, vertical="top")
        ws.cell(row=row_idx, column=13).alignment = Alignment(wrap_text=True, vertical="top")
        ws.cell(row=row_idx, column=18).alignment = Alignment(wrap_text=True, vertical="top")

    for col in ws.columns:
        max_len = 0
        col_letter = col[0].column_letter
        for cell in col:
            val_lines = str(cell.value or "").split("\n")
            longest = max(len(line) for line in val_lines)
            if longest > max_len:
                max_len = longest
        ws.column_dimensions[col_letter].width = min(max_len + 5, 45)

    output = BytesIO()
    wb.save(output)
    output.seek(0)

    filename = f"Lumin_Magesh_Freelancers_{date.today()}.xlsx"
    return StreamingResponse(
        output,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f"attachment; filename={filename}"}
    )