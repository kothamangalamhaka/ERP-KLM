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

router = APIRouter(prefix="/lumin-magesh/vendor-tracker", tags=["Lumin Magesh - Vendor Payment Tracker"])

def get_db_connection():
    return psycopg2.connect(
        host=os.getenv("DB_HOST", "localhost"),
        database=os.getenv("DB_NAME", "erp_database"),
        user=os.getenv("DB_USER", "postgres"),
        password=os.getenv("DB_PASS", ""),
        port=os.getenv("DB_PORT", "5432")
    )

class InitialVendorPayment(BaseModel):
    payment_date: date
    amount_paid: float

class VendorBillCreate(BaseModel):
    vendor_name: str
    category_goods: str = ""
    po_ref_no: str = ""
    vendor_invoice_no: str
    bill_month: str = ""
    invoice_date: date
    invoice_amount: float
    credit_days_gap: int
    due_date: date
    remarks: str = ""
    initial_payments: Optional[List[InitialVendorPayment]] = []

class VendorPaymentEditItem(BaseModel):
    id: Optional[int] = None
    payment_date: date
    amount_paid: float

class VendorBillUpdate(BaseModel):
    vendor_name: str
    category_goods: str = ""
    po_ref_no: str = ""
    vendor_invoice_no: str
    bill_month: str = ""
    invoice_date: date
    invoice_amount: float
    credit_days_gap: int
    due_date: date
    remarks: str = ""
    payments: Optional[List[VendorPaymentEditItem]] = None

class VendorPaymentCreate(BaseModel):
    bill_id: int
    payment_date: date
    amount_paid: float

class RemarksUpdate(BaseModel):
    remarks: str = ""

class VendorCreate(BaseModel):
    vendor_name: str
    category_goods: str = ""

@router.get("/bills", dependencies=[Depends(verify_lumin_token)])
def get_vendor_bills():
    conn = get_db_connection()
    cur = conn.cursor(cursor_factory=RealDictCursor)
    try:
        cur.execute("""
            SELECT id, vendor_name, COALESCE(category_goods, '') AS category_goods,
                   COALESCE(po_ref_no, '') AS po_ref_no, vendor_invoice_no,
                   COALESCE(bill_month, '') AS bill_month,
                   invoice_date, invoice_amount, credit_days_gap, due_date,
                   COALESCE(remarks, '') AS remarks
            FROM lumin_magesh_vendor_bills
            ORDER BY invoice_date DESC, id DESC
        """)
        bills = cur.fetchall()

        cur.execute("""
            SELECT id, bill_id, payment_date, amount_paid
            FROM lumin_magesh_vendor_payments
            ORDER BY payment_date ASC, id ASC
        """)
        payments = cur.fetchall()

        payment_map = {}
        for p in payments:
            b_id = p["bill_id"]
            payment_map.setdefault(b_id, []).append({
                "id": p["id"],
                "payment_date": str(p["payment_date"]),
                "amount_paid": float(p["amount_paid"])
            })

        today = date.today()
        result = []
        for b in bills:
            b_payments = payment_map.get(b["id"], [])
            total_paid = sum(p["amount_paid"] for p in b_payments)
            inv_amt = float(b["invoice_amount"])
            balance_due = round(inv_amt - total_paid, 2)
            due_dt = b["due_date"]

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
                "id": b["id"],
                "vendor_name": b["vendor_name"],
                "category_goods": b["category_goods"],
                "po_ref_no": b["po_ref_no"],
                "vendor_invoice_no": b["vendor_invoice_no"],
                "bill_month": b["bill_month"],
                "invoice_date": str(b["invoice_date"]),
                "invoice_amount": inv_amt,
                "credit_days_gap": b["credit_days_gap"],
                "due_date": str(due_dt) if due_dt else "",
                "payments": b_payments,
                "total_paid": round(total_paid, 2),
                "balance_due": balance_due,
                "days_remaining": days_remaining,
                "overdue_days": overdue_days,
                "payment_status": status,
                "remarks": b["remarks"]
            })
        return result
    finally:
        cur.close()
        conn.close()

@router.post("/bills", dependencies=[Depends(verify_lumin_token)])
def add_vendor_bill(data: VendorBillCreate):
    conn = get_db_connection()
    cur = conn.cursor()
    try:
        cur.execute("""
            INSERT INTO lumin_magesh_vendor_bills
            (vendor_name, category_goods, po_ref_no, vendor_invoice_no, bill_month, invoice_date, invoice_amount, credit_days_gap, due_date, remarks)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
            RETURNING id
        """, (
            data.vendor_name.strip(),
            data.category_goods.strip(),
            data.po_ref_no.strip(),
            data.vendor_invoice_no.strip(),
            data.bill_month.strip(),
            data.invoice_date,
            data.invoice_amount,
            data.credit_days_gap,
            data.due_date,
            data.remarks.strip()
        ))
        new_id = cur.fetchone()[0]
        v_name = data.vendor_name.strip()
        c_goods = data.category_goods.strip()
        if v_name:
            cur.execute("""
                INSERT INTO lumin_magesh_vendors (vendor_name, category_goods)
                VALUES (%s, %s)
                ON CONFLICT (vendor_name, category_goods) DO NOTHING
            """, (v_name, c_goods))

        if data.initial_payments:
            for p in data.initial_payments:
                if p.amount_paid <= 0:
                    raise HTTPException(status_code=400, detail="Amount Paid must be greater than 0")
                cur.execute("""
                    INSERT INTO lumin_magesh_vendor_payments (bill_id, payment_date, amount_paid)
                    VALUES (%s, %s, %s)
                """, (new_id, p.payment_date, p.amount_paid))

        conn.commit()
        return {"status": "success", "id": new_id}
    except psycopg2.IntegrityError:
        conn.rollback()
        raise HTTPException(status_code=400, detail="Vendor Invoice Number already exists!")
    finally:
        cur.close()
        conn.close()

@router.put("/bills/{bill_id}", dependencies=[Depends(verify_lumin_token)])
def update_vendor_bill(bill_id: int, data: VendorBillUpdate):
    conn = get_db_connection()
    cur = conn.cursor()
    try:
        cur.execute("""
            UPDATE lumin_magesh_vendor_bills
            SET vendor_name = %s,
                category_goods = %s,
                po_ref_no = %s,
                vendor_invoice_no = %s,
                bill_month = %s,
                invoice_date = %s,
                invoice_amount = %s,
                credit_days_gap = %s,
                due_date = %s,
                remarks = %s
            WHERE id = %s
        """, (
            data.vendor_name.strip(),
            data.category_goods.strip(),
            data.po_ref_no.strip(),
            data.vendor_invoice_no.strip(),
            data.bill_month.strip(),
            data.invoice_date,
            data.invoice_amount,
            data.credit_days_gap,
            data.due_date,
            data.remarks.strip(),
            bill_id
        ))
        if cur.rowcount == 0:
            conn.rollback()
            raise HTTPException(status_code=404, detail="Vendor bill not found")

        v_name = data.vendor_name.strip()
        c_goods = data.category_goods.strip()
        if v_name:
            cur.execute("""
                INSERT INTO lumin_magesh_vendors (vendor_name, category_goods)
                VALUES (%s, %s)
                ON CONFLICT (vendor_name, category_goods) DO NOTHING
            """, (v_name, c_goods))

        if data.payments is not None:
            cur.execute("SELECT id FROM lumin_magesh_vendor_payments WHERE bill_id = %s", (bill_id,))
            existing_ids = {row[0] for row in cur.fetchall()}
            keep_ids = set()

            for p in data.payments:
                if p.amount_paid <= 0:
                    conn.rollback()
                    raise HTTPException(status_code=400, detail="Amount Paid must be greater than 0")
                if p.id and p.id in existing_ids:
                    cur.execute("""
                        UPDATE lumin_magesh_vendor_payments
                        SET payment_date = %s, amount_paid = %s
                        WHERE id = %s AND bill_id = %s
                    """, (p.payment_date, p.amount_paid, p.id, bill_id))
                    keep_ids.add(p.id)
                else:
                    cur.execute("""
                        INSERT INTO lumin_magesh_vendor_payments (bill_id, payment_date, amount_paid)
                        VALUES (%s, %s, %s)
                    """, (bill_id, p.payment_date, p.amount_paid))

            to_delete = list(existing_ids - keep_ids)
            if to_delete:
                cur.execute(
                    "DELETE FROM lumin_magesh_vendor_payments WHERE bill_id = %s AND id = ANY(%s)",
                    (bill_id, to_delete)
                )

        conn.commit()
        return {"status": "success"}
    except psycopg2.IntegrityError:
        conn.rollback()
        raise HTTPException(status_code=400, detail="Vendor Invoice Number already exists!")
    finally:
        cur.close()
        conn.close()

@router.patch("/bills/{bill_id}/remarks", dependencies=[Depends(verify_lumin_token)])
def update_vendor_bill_remarks(bill_id: int, data: RemarksUpdate):
    conn = get_db_connection()
    cur = conn.cursor()
    try:
        cur.execute("""
            UPDATE lumin_magesh_vendor_bills
            SET remarks = %s
            WHERE id = %s
        """, (data.remarks.strip(), bill_id))
        if cur.rowcount == 0:
            conn.rollback()
            raise HTTPException(status_code=404, detail="Vendor bill not found")
        conn.commit()
        return {"status": "success", "remarks": data.remarks.strip()}
    finally:
        cur.close()
        conn.close()

@router.delete("/bills/{bill_id}", dependencies=[Depends(verify_lumin_token)])
def delete_vendor_bill(bill_id: int):
    conn = get_db_connection()
    cur = conn.cursor()
    try:
        cur.execute("DELETE FROM lumin_magesh_vendor_payments WHERE bill_id = %s", (bill_id,))
        cur.execute("DELETE FROM lumin_magesh_vendor_bills WHERE id = %s", (bill_id,))
        if cur.rowcount == 0:
            conn.rollback()
            raise HTTPException(status_code=404, detail="Vendor bill not found")
        conn.commit()
        return {"status": "success"}
    finally:
        cur.close()
        conn.close()

@router.post("/payments", dependencies=[Depends(verify_lumin_token)])
def add_vendor_payment(data: VendorPaymentCreate):
    if data.amount_paid <= 0:
        raise HTTPException(status_code=400, detail="Amount Paid must be greater than 0")
    conn = get_db_connection()
    cur = conn.cursor()
    try:
        cur.execute("""
            INSERT INTO lumin_magesh_vendor_payments (bill_id, payment_date, amount_paid)
            VALUES (%s, %s, %s)
            RETURNING id
        """, (data.bill_id, data.payment_date, data.amount_paid))
        pay_id = cur.fetchone()[0]
        conn.commit()
        return {"status": "success", "id": pay_id}
    finally:
        cur.close()
        conn.close()

@router.get("/export-excel", dependencies=[Depends(verify_lumin_token)])
def export_vendor_excel():
    bills = get_vendor_bills()
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "Vendor Payment Tracker"

    headers = [
        "S.No.", "Vendor / Supplier Name", "Category / Goods Received", "PO / Ref No.",
        "Vendor Invoice No.", "Bill Month", "Invoice Date", "Invoice Amount (SAR)", "Credit Days Gap",
        "Due Date", "Payment Date", "Amount Paid (SAR)", "Balance Due (SAR)",
        "Overdue Days", "Payment Status", "Remarks"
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
    ws.auto_filter.ref = f"A1:P{len(bills) + 1}"
    ws.sheet_view.zoomScale = 80

    for idx, b in enumerate(bills, 1):
        inv_dt_obj = date.fromisoformat(b["invoice_date"]) if b["invoice_date"] else ""
        due_dt_obj = date.fromisoformat(b["due_date"]) if b["due_date"] else ""
        if len(b["payments"]) == 1:
            pay_dates = date.fromisoformat(b["payments"][0]["payment_date"])
        else:
            pay_dates = "\n".join([p["payment_date"] for p in b["payments"]]) if b["payments"] else "-"
        pay_amounts = "\n".join([f"{p['amount_paid']:.2f}" for p in b["payments"]]) if b["payments"] else "0.00"

        if b["balance_due"] <= 0:
            due_col_text = "Paid"
        elif b["overdue_days"] > 0:
            due_col_text = f"{b['overdue_days']} Days Overdue"
        elif b.get("days_remaining") == 0:
            due_col_text = "Due Today"
        elif b.get("days_remaining") is not None and b["days_remaining"] > 0:
            due_col_text = f"{b['days_remaining']} Days Left"
        else:
            due_col_text = "0 Days"

        row_data = [
            idx,
            b["vendor_name"],
            b["category_goods"],
            b["po_ref_no"],
            b["vendor_invoice_no"],
            b["bill_month"],
            inv_dt_obj,
            b["invoice_amount"],
            b["credit_days_gap"],
            due_dt_obj,
            pay_dates,
            pay_amounts,
            b["balance_due"],
            due_col_text,
            b["payment_status"],
            b["remarks"]
        ]
        ws.append(row_data)
        row_idx = idx + 1
        if inv_dt_obj:
            ws.cell(row=row_idx, column=7).number_format = "dd-mmm-yyyy"
        if due_dt_obj:
            ws.cell(row=row_idx, column=10).number_format = "dd-mmm-yyyy"
        if len(b["payments"]) == 1:
            ws.cell(row=row_idx, column=11).number_format = "dd-mmm-yyyy"
        ws.cell(row=row_idx, column=11).alignment = Alignment(wrap_text=True, vertical="top")
        ws.cell(row=row_idx, column=12).alignment = Alignment(wrap_text=True, vertical="top")
        ws.cell(row=row_idx, column=16).alignment = Alignment(wrap_text=True, vertical="top")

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

    filename = f"Lumin_Magesh_Vendor_Payments_{date.today()}.xlsx"
    return StreamingResponse(
        output,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f"attachment; filename={filename}"}
    )

@router.get("/vendors", dependencies=[Depends(verify_lumin_token)])
def get_vendors():
    conn = get_db_connection()
    cur = conn.cursor(cursor_factory=RealDictCursor)
    try:
        cur.execute("""
            SELECT DISTINCT TRIM(vendor_name) AS vendor_name,
                            TRIM(COALESCE(category_goods, '')) AS category_goods
            FROM (
                SELECT vendor_name, category_goods FROM lumin_magesh_vendors
                UNION
                SELECT vendor_name, category_goods FROM lumin_magesh_vendor_bills
            ) combined
            WHERE TRIM(COALESCE(vendor_name, '')) <> ''
            ORDER BY vendor_name ASC, category_goods ASC
        """)
        rows = cur.fetchall()

        grouped = {}
        for r in rows:
            v = r["vendor_name"]
            c = r["category_goods"]
            if v not in grouped:
                grouped[v] = []
            if c and c not in grouped[v]:
                grouped[v].append(c)

        return [
            {"vendor_name": v, "categories": cats}
            for v, cats in grouped.items()
        ]
    finally:
        cur.close()
        conn.close()

@router.post("/vendors", dependencies=[Depends(verify_lumin_token)])
def add_vendor(data: VendorCreate):
    v_name = data.vendor_name.strip()
    c_goods = data.category_goods.strip()
    if not v_name:
        raise HTTPException(status_code=400, detail="Vendor Name is required")

    conn = get_db_connection()
    cur = conn.cursor()
    try:
        cur.execute("""
            INSERT INTO lumin_magesh_vendors (vendor_name, category_goods)
            VALUES (%s, %s)
            ON CONFLICT (vendor_name, category_goods) DO NOTHING
        """, (v_name, c_goods))
        conn.commit()
        return {"status": "success"}
    finally:
        cur.close()
        conn.close()

@router.get("/vendor-statement", dependencies=[Depends(verify_lumin_token)])
def get_vendor_statement(vendor: str):
    target_vendor = vendor.strip()
    if not target_vendor:
        raise HTTPException(status_code=400, detail="Vendor name is required")

    conn = get_db_connection()
    cur = conn.cursor(cursor_factory=RealDictCursor)
    try:
        cur.execute("""
            SELECT id, vendor_name, COALESCE(category_goods, '') AS category_goods,
                   COALESCE(po_ref_no, '') AS po_ref_no, vendor_invoice_no,
                   invoice_date, invoice_amount, credit_days_gap, due_date,
                   COALESCE(remarks, '') AS remarks
            FROM lumin_magesh_vendor_bills
            WHERE LOWER(TRIM(vendor_name)) = LOWER(%s)
            ORDER BY invoice_date ASC, id ASC
        """, (target_vendor,))
        bills = cur.fetchall()

        bill_ids = [b["id"] for b in bills]
        payment_map = {}
        if bill_ids:
            cur.execute("""
                SELECT id, bill_id, payment_date, amount_paid
                FROM lumin_magesh_vendor_payments
                WHERE bill_id = ANY(%s)
                ORDER BY payment_date ASC, id ASC
            """, (bill_ids,))
            for p in cur.fetchall():
                payment_map.setdefault(p["bill_id"], []).append({
                    "id": p["id"],
                    "payment_date": str(p["payment_date"]),
                    "amount_paid": float(p["amount_paid"])
                })

        today = date.today()
        total_billed = 0.0
        total_paid_all = 0.0
        categories_set = []
        items = []

        for b in bills:
            b_payments = payment_map.get(b["id"], [])
            tot_paid = sum(p["amount_paid"] for p in b_payments)
            inv_amt = float(b["invoice_amount"])
            bal = round(inv_amt - tot_paid, 2)
            due_dt = b["due_date"]

            if bal <= 0:
                status = "Fully Paid"
            elif due_dt and today > due_dt:
                status = f"Overdue ({(today - due_dt).days}d)"
            elif tot_paid > 0:
                status = "Partially Paid"
            else:
                status = "Pending"

            cat = b["category_goods"].strip()
            if cat and cat not in categories_set:
                categories_set.append(cat)

            total_billed += inv_amt
            total_paid_all += tot_paid

            items.append({
                "id": b["id"],
                "vendor_invoice_no": b["vendor_invoice_no"],
                "po_ref_no": b["po_ref_no"],
                "category_goods": cat,
                "invoice_date": str(b["invoice_date"]),
                "invoice_amount": inv_amt,
                "due_date": str(due_dt) if due_dt else "",
                "payments": b_payments,
                "total_paid": round(tot_paid, 2),
                "balance_due": bal,
                "payment_status": status
            })

        return {
            "vendor_name": bills[0]["vendor_name"] if bills else target_vendor,
            "categories": categories_set,
            "total_billed": round(total_billed, 2),
            "total_paid": round(total_paid_all, 2),
            "balance_due": round(total_billed - total_paid_all, 2),
            "bills": items
        }
    finally:
        cur.close()
        conn.close()