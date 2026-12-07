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

router = APIRouter(prefix="/lumin-magesh/invoice-tracker", tags=["Lumin Magesh - Invoice Tracker"])

def get_db_connection():
    return psycopg2.connect(
        host=os.getenv("DB_HOST", "localhost"),
        database=os.getenv("DB_NAME", "erp_database"),
        user=os.getenv("DB_USER", "postgres"),
        password=os.getenv("DB_PASS", ""),
        port=os.getenv("DB_PORT", "5432")
    )

# --- Pydantic Models ---
class InitialPaymentCreate(BaseModel):
    payment_date: date
    received_amount: float

class InvoiceCreate(BaseModel):
    invoice_date: date
    invoice_month: str = ""
    invoice_no: str
    client_name: str
    project_name: str = ""
    invoice_amount: float
    payment_gap: int
    due_date: date
    initial_payments: Optional[List[InitialPaymentCreate]] = []

class ClientCreate(BaseModel):
    client_name: str
    project_name: str = ""

class PaymentCreate(BaseModel):
    invoice_id: int
    payment_date: date
    received_amount: float

class PaymentEditItem(BaseModel):
    id: Optional[int] = None
    payment_date: date
    received_amount: float

class InvoiceUpdate(BaseModel):
    invoice_date: date
    invoice_month: str = ""
    invoice_no: str
    client_name: str
    project_name: str = ""
    invoice_amount: float
    payment_gap: int
    due_date: date
    payments: Optional[List[PaymentEditItem]] = None

# --- Endpoints ---
@router.get("/invoices", dependencies=[Depends(verify_lumin_token)])
def get_invoices():
    conn = get_db_connection()
    cur = conn.cursor(cursor_factory=RealDictCursor)
    try:
        cur.execute("""
            SELECT id, invoice_date, COALESCE(invoice_month, '') AS invoice_month,
                   invoice_no, client_name, COALESCE(project_name, '') AS project_name,
                   invoice_amount, payment_gap, due_date
            FROM lumin_magesh_invoices
            ORDER BY invoice_date DESC, id DESC
        """)
        invoices = cur.fetchall()

        cur.execute("""
            SELECT id, invoice_id, payment_date, received_amount
            FROM lumin_magesh_payments
            ORDER BY payment_date ASC, id ASC
        """)
        payments = cur.fetchall()

        payment_map = {}
        for p in payments:
            inv_id = p["invoice_id"]
            if inv_id not in payment_map:
                payment_map[inv_id] = []
            payment_map[inv_id].append({
                "id": p["id"],
                "payment_date": str(p["payment_date"]),
                "received_amount": float(p["received_amount"])
            })

        today = date.today()
        result = []
        for inv in invoices:
            inv_payments = payment_map.get(inv["id"], [])
            total_received = sum(p["received_amount"] for p in inv_payments)
            inv_amount = float(inv["invoice_amount"])
            remaining = round(inv_amount - total_received, 2)
            due_dt = inv["due_date"]

            days_remaining = (due_dt - today).days if (remaining > 0 and due_dt) else None
            overdue_days = (today - due_dt).days if (remaining > 0 and due_dt and today > due_dt) else 0
            if remaining <= 0:
                status = "Fully Paid"
            elif overdue_days > 0:
                status = f"Overdue ({overdue_days}d)"
            elif total_received > 0:
                status = "Partially Paid"
            else:
                status = "Pending"

            result.append({
                "id": inv["id"],
                "invoice_date": str(inv["invoice_date"]),
                "invoice_month": inv["invoice_month"],
                "invoice_no": inv["invoice_no"],
                "client_name": inv["client_name"],
                "project_name": inv["project_name"],
                "invoice_amount": inv_amount,
                "payment_gap": inv["payment_gap"],
                "due_date": str(due_dt) if due_dt else "",
                "payments": inv_payments,
                "total_received": round(total_received, 2),
                "remaining_amount": remaining,
                "days_remaining": days_remaining,
                "overdue_days": overdue_days,
                "overdue_status": status
            })
        return result
    finally:
        cur.close()
        conn.close()

@router.post("/invoices", dependencies=[Depends(verify_lumin_token)])
def add_invoice(data: InvoiceCreate):
    conn = get_db_connection()
    cur = conn.cursor()
    try:
        c_name = data.client_name.strip()
        p_name = data.project_name.strip()
        inv_month = data.invoice_month.strip()

        cur.execute("""
            INSERT INTO lumin_magesh_invoices 
            (invoice_date, invoice_month, invoice_no, client_name, project_name, invoice_amount, payment_gap, due_date)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
            RETURNING id
        """, (
            data.invoice_date,
            inv_month,
            data.invoice_no.strip(),
            c_name,
            p_name,
            data.invoice_amount,
            data.payment_gap,
            data.due_date
        ))
        new_id = cur.fetchone()[0]

        if c_name:
            cur.execute("""
                INSERT INTO lumin_magesh_clients (client_name, project_name)
                VALUES (%s, %s)
                ON CONFLICT (client_name, project_name) DO NOTHING
            """, (c_name, p_name))

        if data.initial_payments:
            for p in data.initial_payments:
                if p.received_amount <= 0:
                    raise HTTPException(status_code=400, detail="Received amount must be greater than 0")
                cur.execute("""
                    INSERT INTO lumin_magesh_payments (invoice_id, payment_date, received_amount)
                    VALUES (%s, %s, %s)
                """, (new_id, p.payment_date, p.received_amount))

        conn.commit()
        return {"status": "success", "id": new_id}
    except psycopg2.IntegrityError:
        conn.rollback()
        raise HTTPException(status_code=400, detail="Invoice Number already exists!")
    finally:
        cur.close()
        conn.close()

@router.post("/payments", dependencies=[Depends(verify_lumin_token)])
def add_payment(data: PaymentCreate):
    conn = get_db_connection()
    cur = conn.cursor()
    try:
        cur.execute("""
            INSERT INTO lumin_magesh_payments (invoice_id, payment_date, received_amount)
            VALUES (%s, %s, %s)
            RETURNING id
        """, (data.invoice_id, data.payment_date, data.received_amount))
        pay_id = cur.fetchone()[0]
        conn.commit()
        return {"status": "success", "id": pay_id}
    finally:
        cur.close()
        conn.close()

@router.put("/invoices/{invoice_id}", dependencies=[Depends(verify_lumin_token)])
def update_invoice(invoice_id: int, data: InvoiceUpdate):
    conn = get_db_connection()
    cur = conn.cursor()
    try:
        c_name = data.client_name.strip()
        p_name = data.project_name.strip()
        inv_month = data.invoice_month.strip()

        cur.execute("""
            UPDATE lumin_magesh_invoices
            SET invoice_date = %s,
                invoice_month = %s,
                invoice_no = %s,
                client_name = %s,
                project_name = %s,
                invoice_amount = %s,
                payment_gap = %s,
                due_date = %s
            WHERE id = %s
        """, (
            data.invoice_date,
            inv_month,
            data.invoice_no.strip(),
            c_name,
            p_name,
            data.invoice_amount,
            data.payment_gap,
            data.due_date,
            invoice_id
        ))
        if cur.rowcount > 0 and c_name:
            cur.execute("""
                INSERT INTO lumin_magesh_clients (client_name, project_name)
                VALUES (%s, %s)
                ON CONFLICT (client_name, project_name) DO NOTHING
            """, (c_name, p_name))
        if cur.rowcount == 0:
            conn.rollback()
            raise HTTPException(status_code=404, detail="Invoice not found")

        if data.payments is not None:
            cur.execute("SELECT id FROM lumin_magesh_payments WHERE invoice_id = %s", (invoice_id,))
            existing_ids = {row[0] for row in cur.fetchall()}
            keep_ids = set()

            for p in data.payments:
                if p.received_amount <= 0:
                    conn.rollback()
                    raise HTTPException(status_code=400, detail="Received amount must be greater than 0")
                if p.id and p.id in existing_ids:
                    cur.execute("""
                        UPDATE lumin_magesh_payments
                        SET payment_date = %s, received_amount = %s
                        WHERE id = %s AND invoice_id = %s
                    """, (p.payment_date, p.received_amount, p.id, invoice_id))
                    keep_ids.add(p.id)
                else:
                    cur.execute("""
                        INSERT INTO lumin_magesh_payments (invoice_id, payment_date, received_amount)
                        VALUES (%s, %s, %s)
                    """, (invoice_id, p.payment_date, p.received_amount))

            to_delete = list(existing_ids - keep_ids)
            if to_delete:
                cur.execute(
                    "DELETE FROM lumin_magesh_payments WHERE invoice_id = %s AND id = ANY(%s)",
                    (invoice_id, to_delete)
                )

        conn.commit()
        return {"status": "success"}
    except psycopg2.IntegrityError:
        conn.rollback()
        raise HTTPException(status_code=400, detail="Invoice Number already exists!")
    finally:
        cur.close()
        conn.close()

@router.delete("/invoices/{invoice_id}", dependencies=[Depends(verify_lumin_token)])
def delete_invoice(invoice_id: int):
    conn = get_db_connection()
    cur = conn.cursor()
    try:
        cur.execute("DELETE FROM lumin_magesh_payments WHERE invoice_id = %s", (invoice_id,))
        cur.execute("DELETE FROM lumin_magesh_invoices WHERE id = %s", (invoice_id,))
        if cur.rowcount == 0:
            conn.rollback()
            raise HTTPException(status_code=404, detail="Invoice not found")
        conn.commit()
        return {"status": "success"}
    finally:
        cur.close()
        conn.close()

@router.get("/export-excel", dependencies=[Depends(verify_lumin_token)])
def export_excel():
    invoices = get_invoices()
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "Invoice Tracker"

    headers = [
        "SN No", "Invoice Date", "Supply Month", "Invoice No", "Client Name", "Project Name",
        "Invoice Amount", "Payment Gap (Days)", "Payment Due Date",
        "Received Dates", "Received Amounts", "Total Received",
        "Remaining Amount", "Overdue Days", "Payment Status"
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
    ws.auto_filter.ref = f"A1:O{len(invoices) + 1}"
    ws.sheet_view.zoomScale = 80

    for idx, inv in enumerate(invoices, 1):
        inv_dt_obj = date.fromisoformat(inv["invoice_date"]) if inv["invoice_date"] else ""
        due_dt_obj = date.fromisoformat(inv["due_date"]) if inv["due_date"] else ""
        if len(inv["payments"]) == 1:
            rec_dates = date.fromisoformat(inv["payments"][0]["payment_date"])
        else:
            rec_dates = "\n".join([p["payment_date"] for p in inv["payments"]]) if inv["payments"] else "-"
        rec_amounts = "\n".join([f"{p['received_amount']:.2f}" for p in inv["payments"]]) if inv["payments"] else "0.00"

        if inv["remaining_amount"] <= 0:
            due_col_text = "Paid"
        elif inv["overdue_days"] > 0:
            due_col_text = f"{inv['overdue_days']} Days Overdue"
        elif inv.get("days_remaining") == 0:
            due_col_text = "Due Today"
        elif inv.get("days_remaining") is not None and inv["days_remaining"] > 0:
            due_col_text = f"{inv['days_remaining']} Days Left"
        else:
            due_col_text = "0 Days"

        row_data = [
            idx,
            inv_dt_obj,
            inv["invoice_month"],
            inv["invoice_no"],
            inv["client_name"],
            inv["project_name"],
            inv["invoice_amount"],
            inv["payment_gap"],
            due_dt_obj,
            rec_dates,
            rec_amounts,
            inv["total_received"],
            inv["remaining_amount"],
            due_col_text,
            inv["overdue_status"]
        ]
        ws.append(row_data)
        row_idx = idx + 1
        if inv_dt_obj:
            ws.cell(row=row_idx, column=2).number_format = "dd-mmm-yyyy"
        if due_dt_obj:
            ws.cell(row=row_idx, column=9).number_format = "dd-mmm-yyyy"
        if len(inv["payments"]) == 1:
            ws.cell(row=row_idx, column=10).number_format = "dd-mmm-yyyy"
        ws.cell(row=row_idx, column=10).alignment = Alignment(wrap_text=True, vertical="top")
        ws.cell(row=row_idx, column=11).alignment = Alignment(wrap_text=True, vertical="top")

    for col in ws.columns:
        max_len = 0
        col_letter = col[0].column_letter
        for cell in col:
            val_lines = str(cell.value or "").split("\n")
            longest = max(len(line) for line in val_lines)
            if longest > max_len:
                max_len = longest
        ws.column_dimensions[col_letter].width = max_len + 5

    output = BytesIO()
    wb.save(output)
    output.seek(0)

    filename = f"Lumin_Magesh_Invoices_{date.today()}.xlsx"
    return StreamingResponse(
        output,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f"attachment; filename={filename}"}
    )

@router.get("/clients", dependencies=[Depends(verify_lumin_token)])
def get_clients():
    conn = get_db_connection()
    cur = conn.cursor(cursor_factory=RealDictCursor)
    try:
        cur.execute("""
            SELECT DISTINCT TRIM(client_name) AS client_name,
                            TRIM(COALESCE(project_name, '')) AS project_name
            FROM (
                SELECT client_name, project_name FROM lumin_magesh_clients
                UNION
                SELECT client_name, project_name FROM lumin_magesh_invoices
            ) combined
            WHERE TRIM(COALESCE(client_name, '')) <> ''
            ORDER BY client_name ASC, project_name ASC
        """)
        rows = cur.fetchall()

        grouped = {}
        for r in rows:
            c = r["client_name"]
            p = r["project_name"]
            if c not in grouped:
                grouped[c] = []
            if p and p not in grouped[c]:
                grouped[c].append(p)

        return [
            {"client_name": c, "projects": projs}
            for c, projs in grouped.items()
        ]
    finally:
        cur.close()
        conn.close()

@router.post("/clients", dependencies=[Depends(verify_lumin_token)])
def add_client(data: ClientCreate):
    c_name = data.client_name.strip()
    p_name = data.project_name.strip()
    if not c_name:
        raise HTTPException(status_code=400, detail="Client Name is required")

    conn = get_db_connection()
    cur = conn.cursor()
    try:
        cur.execute("""
            INSERT INTO lumin_magesh_clients (client_name, project_name)
            VALUES (%s, %s)
            ON CONFLICT (client_name, project_name) DO NOTHING
        """, (c_name, p_name))
        conn.commit()
        return {"status": "success"}
    finally:
        cur.close()
        conn.close()

@router.get("/client-statement", dependencies=[Depends(verify_lumin_token)])
def get_client_statement(client: str):
    target_client = client.strip()
    if not target_client:
        raise HTTPException(status_code=400, detail="Client name is required")

    conn = get_db_connection()
    cur = conn.cursor(cursor_factory=RealDictCursor)
    try:
        cur.execute("""
            SELECT id, invoice_date, COALESCE(invoice_month, '') AS invoice_month,
                   invoice_no, client_name, COALESCE(project_name, '') AS project_name,
                   invoice_amount, payment_gap, due_date
            FROM lumin_magesh_invoices
            WHERE LOWER(TRIM(client_name)) = LOWER(%s)
            ORDER BY invoice_date ASC, id ASC
        """, (target_client,))
        invoices = cur.fetchall()

        inv_ids = [inv["id"] for inv in invoices]
        payment_map = {}
        if inv_ids:
            cur.execute("""
                SELECT id, invoice_id, payment_date, received_amount
                FROM lumin_magesh_payments
                WHERE invoice_id = ANY(%s)
                ORDER BY payment_date ASC, id ASC
            """, (inv_ids,))
            for p in cur.fetchall():
                payment_map.setdefault(p["invoice_id"], []).append({
                    "id": p["id"],
                    "payment_date": str(p["payment_date"]),
                    "received_amount": float(p["received_amount"])
                })

        today = date.today()
        total_invoiced = 0.0
        total_received_all = 0.0
        projects_set = []
        items = []

        for inv in invoices:
            inv_payments = payment_map.get(inv["id"], [])
            tot_rec = sum(p["received_amount"] for p in inv_payments)
            inv_amt = float(inv["invoice_amount"])
            rem = round(inv_amt - tot_rec, 2)
            due_dt = inv["due_date"]

            if rem <= 0:
                status = "Fully Paid"
            elif due_dt and today > due_dt:
                status = f"Overdue ({(today - due_dt).days}d)"
            elif tot_rec > 0:
                status = "Partially Paid"
            else:
                status = "Pending"

            proj = inv["project_name"].strip()
            if proj and proj not in projects_set:
                projects_set.append(proj)

            total_invoiced += inv_amt
            total_received_all += tot_rec

            items.append({
                "id": inv["id"],
                "invoice_date": str(inv["invoice_date"]),
                "invoice_month": inv["invoice_month"],
                "invoice_no": inv["invoice_no"],
                "project_name": proj,
                "invoice_amount": inv_amt,
                "payment_gap": inv["payment_gap"],
                "due_date": str(due_dt) if due_dt else "",
                "payments": inv_payments,
                "total_received": round(tot_rec, 2),
                "remaining_amount": rem,
                "payment_status": status
            })

        return {
            "client_name": invoices[0]["client_name"] if invoices else target_client,
            "projects": projects_set,
            "total_invoiced": round(total_invoiced, 2),
            "total_received": round(total_received_all, 2),
            "balance_due": round(total_invoiced - total_received_all, 2),
            "invoices": items
        }
    finally:
        cur.close()
        conn.close()