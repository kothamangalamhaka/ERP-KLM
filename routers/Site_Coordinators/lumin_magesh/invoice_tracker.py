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
    invoice_no: str
    client_name: str
    invoice_amount: float
    payment_gap: int
    due_date: date
    initial_payments: Optional[List[InitialPaymentCreate]] = []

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
    invoice_no: str
    client_name: str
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
            SELECT id, invoice_date, invoice_no, client_name, invoice_amount, payment_gap, due_date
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

            if remaining <= 0:
                status = "Fully Paid"
            elif due_dt and today > due_dt:
                overdue_days = (today - due_dt).days
                status = f"Overdue ({overdue_days}d)"
            elif total_received > 0:
                status = "Partially Paid"
            else:
                status = "Pending"

            result.append({
                "id": inv["id"],
                "invoice_date": str(inv["invoice_date"]),
                "invoice_no": inv["invoice_no"],
                "client_name": inv["client_name"],
                "invoice_amount": inv_amount,
                "payment_gap": inv["payment_gap"],
                "due_date": str(due_dt) if due_dt else "",
                "payments": inv_payments,
                "total_received": round(total_received, 2),
                "remaining_amount": remaining,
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
        cur.execute("""
            INSERT INTO lumin_magesh_invoices 
            (invoice_date, invoice_no, client_name, invoice_amount, payment_gap, due_date)
            VALUES (%s, %s, %s, %s, %s, %s)
            RETURNING id
        """, (
            data.invoice_date,
            data.invoice_no.strip(),
            data.client_name.strip(),
            data.invoice_amount,
            data.payment_gap,
            data.due_date
        ))
        new_id = cur.fetchone()[0]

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
        cur.execute("""
            UPDATE lumin_magesh_invoices
            SET invoice_date = %s,
                invoice_no = %s,
                client_name = %s,
                invoice_amount = %s,
                payment_gap = %s,
                due_date = %s
            WHERE id = %s
        """, (
            data.invoice_date,
            data.invoice_no.strip(),
            data.client_name.strip(),
            data.invoice_amount,
            data.payment_gap,
            data.due_date,
            invoice_id
        ))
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
        "SN No", "Invoice Date", "Invoice No", "Client Name",
        "Invoice Amount", "Payment Gap (Days)", "Payment Due Date",
        "Received Dates", "Received Amounts", "Total Received",
        "Remaining Amount", "Payment Status"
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
    ws.auto_filter.ref = f"A1:L{len(invoices) + 1}"
    ws.sheet_view.zoomScale = 80

    for idx, inv in enumerate(invoices, 1):
        rec_dates = "\n".join([p["payment_date"] for p in inv["payments"]]) if inv["payments"] else "-"
        rec_amounts = "\n".join([f"{p['received_amount']:.2f}" for p in inv["payments"]]) if inv["payments"] else "0.00"

        row_data = [
            idx,
            inv["invoice_date"],
            inv["invoice_no"],
            inv["client_name"],
            inv["invoice_amount"],
            inv["payment_gap"],
            inv["due_date"],
            rec_dates,
            rec_amounts,
            inv["total_received"],
            inv["remaining_amount"],
            inv["overdue_status"]
        ]
        ws.append(row_data)
        row_idx = idx + 1
        ws.cell(row=row_idx, column=8).alignment = Alignment(wrap_text=True, vertical="top")
        ws.cell(row=row_idx, column=9).alignment = Alignment(wrap_text=True, vertical="top")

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