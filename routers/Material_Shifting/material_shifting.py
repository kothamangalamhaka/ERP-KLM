import os
import io
import re
import json
import hashlib
import hmac
import secrets
from datetime import datetime, date, timedelta
from typing import Optional, List
import jwt
import psycopg2
from psycopg2.extras import RealDictCursor
from pydantic import BaseModel
from fastapi import APIRouter, HTTPException, Query, Header, Depends
from fastapi.responses import Response
import openpyxl
from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
from openpyxl.utils import get_column_letter

router = APIRouter(
    prefix="/py/material-shifting",
    tags=["Material Shifting"],
)

JWT_SECRET = os.getenv("JWT_SECRET")
if not JWT_SECRET or JWT_SECRET == "fallback_secret":
    raise RuntimeError("CRITICAL SECURITY ERROR: JWT_SECRET must be explicitly set in .env")
JWT_ALGO = "HS256"

PUBLIC_ROOT = "/home/fefei/ERP_System/public"


def get_db_connection():
    return psycopg2.connect(
        dbname=os.getenv("DB_NAME"),
        user=os.getenv("DB_USER"),
        password=os.getenv("DB_PASS"),
        host=os.getenv("DB_HOST", "127.0.0.1"),
        port=os.getenv("DB_PORT", "5432"),
    )


def _hash_password(password: str) -> str:
    salt = secrets.token_hex(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("utf-8"), 100000)
    return f"{salt}${dk.hex()}"


def _verify_password(password: str, stored: str) -> bool:
    try:
        salt, expected_hex = stored.split("$", 1)
        dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("utf-8"), 100000)
        return hmac.compare_digest(dk.hex(), expected_hex)
    except Exception:
        return False


def _decode_token(raw_token: str) -> dict:
    try:
        return jwt.decode(raw_token, JWT_SECRET, algorithms=[JWT_ALGO])
    except jwt.ExpiredSignatureError:
        raise HTTPException(status_code=401, detail="Session expired. Please login again.")
    except Exception:
        raise HTTPException(status_code=401, detail="Invalid authentication token.")


def get_current_user(
    authorization: Optional[str] = Header(default=None),
    token: Optional[str] = Query(default=None),
):
    raw_token = None
    if authorization and authorization.startswith("Bearer "):
        raw_token = authorization.split(" ", 1)[1].strip()
    elif token:
        raw_token = token.strip()
    if not raw_token:
        raise HTTPException(status_code=401, detail="Authentication required.")

    payload = _decode_token(raw_token)
    if payload.get("module") != "material_shifting":
        raise HTTPException(status_code=403, detail="Invalid module token.")

    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor(cursor_factory=RealDictCursor)
        cur.execute(
            "SELECT id, username, full_name, role, is_verified FROM material_shifting_users WHERE id = %s",
            (payload.get("user_id"),),
        )
        user = cur.fetchone()
        if not user or not user["is_verified"]:
            raise HTTPException(status_code=403, detail="Account not verified by Super Admin.")
        return user
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()


def require_super_admin(user: dict = Depends(get_current_user)):
    if user.get("role") != "super_admin":
        raise HTTPException(status_code=403, detail="Super Admin access required.")
    return user


def _safe_excel_cell(val):
    if val is None:
        return ""
    if isinstance(val, (int, float)):
        return val
    s = str(val)
    if s and s[0] in ("=", "+", "-", "@"):
        return "'" + s
    return s


def _build_styled_excel(headers: List[str], rows: List[List], sheet_name: str, numeric_cols: Optional[set] = None) -> bytes:
    output = io.BytesIO()
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = sheet_name[:31]

    header_fill = PatternFill(start_color="0070C0", end_color="0070C0", fill_type="solid")
    header_font = Font(name="Calibri", size=11, bold=True, color="FFFFFF")
    body_font = Font(name="Calibri", size=10)
    thin_border = Border(
        left=Side(style="thin", color="D9E1F2"),
        right=Side(style="thin", color="D9E1F2"),
        top=Side(style="thin", color="D9E1F2"),
        bottom=Side(style="thin", color="D9E1F2"),
    )

    ws.append(headers)
    for col_idx in range(1, len(headers) + 1):
        cell = ws.cell(row=1, column=col_idx)
        cell.fill = header_fill
        cell.font = header_font
        cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
        cell.border = thin_border
    ws.row_dimensions[1].height = 24

    for r_idx, row in enumerate(rows, start=2):
        safe_row = [_safe_excel_cell(v) for v in row]
        ws.append(safe_row)
        for c_idx in range(1, len(headers) + 1):
            cell = ws.cell(row=r_idx, column=c_idx)
            cell.font = body_font
            cell.border = thin_border
            if numeric_cols and c_idx in numeric_cols:
                cell.number_format = "#,##0.00"
                cell.alignment = Alignment(horizontal="right", vertical="center")
            else:
                cell.alignment = Alignment(horizontal="left", vertical="center")

    for col_idx in range(1, len(headers) + 1):
        col_letter = get_column_letter(col_idx)
        max_len = len(str(headers[col_idx - 1]))
        for row in rows:
            val_len = len(str(row[col_idx - 1])) if col_idx - 1 < len(row) and row[col_idx - 1] is not None else 0
            if val_len > max_len:
                max_len = val_len
        ws.column_dimensions[col_letter].width = min(max(max_len + 4, 12), 42)

    ws.freeze_panes = "A2"
    ws.auto_filter.ref = f"A1:{get_column_letter(len(headers))}{max(len(rows) + 1, 1)}"
    ws.sheet_view.zoomScale = 80

    wb.save(output)
    return output.getvalue()


# ===========================
# Pydantic Schemas
# ===========================
class AuthSignup(BaseModel):
    username: str
    full_name: Optional[str] = ""
    password: str


class AuthLogin(BaseModel):
    username: str
    password: str


class AdminUserUpdate(BaseModel):
    is_verified: Optional[bool] = None
    role: Optional[str] = None


class ClientPayload(BaseModel):
    client_code: Optional[str] = None
    name_en: str
    name_ar: Optional[str] = ""
    vat_no: Optional[str] = ""
    crn: Optional[str] = ""
    email: Optional[str] = ""


class LineItemPayload(BaseModel):
    item_no: Optional[str] = ""
    item_name: Optional[str] = ""
    quantity: float = 0
    rate: float = 0
    vat_percent: float = 15
    vat_amount: float = 0
    amount: float = 0


class OtherExpensePayload(BaseModel):
    description: Optional[str] = ""
    amount: float = 0
    vat_amount: float = 0
    total: float = 0


class EntryPayload(BaseModel):
    client_id: int
    po_no: Optional[str] = ""
    po_items: List[LineItemPayload] = []
    quote_no: Optional[str] = ""
    quotation_items: List[LineItemPayload] = []
    delivery_note_no: Optional[str] = ""
    delivery_date: Optional[str] = None
    delivery_location: Optional[str] = ""
    delivery_items: List[LineItemPayload] = []
    other_expenses: List[OtherExpensePayload] = []
    payment_gap_days: int = 0
    amount_received: float = 0


# ===========================
# Auth & Admin Routes
# ===========================
@router.post("/auth/signup")
def signup(payload: AuthSignup):
    username = payload.username.strip().lower()
    if len(username) < 3 or len(payload.password) < 4:
        raise HTTPException(status_code=400, detail="Username (min 3 chars) and password (min 4 chars) required.")

    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor(cursor_factory=RealDictCursor)
        cur.execute("SELECT id FROM material_shifting_users WHERE username = %s", (username,))
        if cur.fetchone():
            raise HTTPException(status_code=409, detail="Username already exists.")

        pw_hash = _hash_password(payload.password)
        cur.execute(
            """
            INSERT INTO material_shifting_users (username, full_name, password_hash, role, is_verified)
            VALUES (%s, %s, %s, 'user', FALSE)
            RETURNING id, username, full_name, role, is_verified
            """,
            (username, (payload.full_name or "").strip(), pw_hash),
        )
        user = cur.fetchone()
        conn.commit()
        return {
            "success": True,
            "message": "Account created! Please wait for Super Admin approval.",
            "user": user,
        }
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()


@router.post("/auth/login")
def login(payload: AuthLogin):
    username = payload.username.strip().lower()
    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor(cursor_factory=RealDictCursor)
        cur.execute(
            "SELECT id, username, full_name, password_hash, role, is_verified FROM material_shifting_users WHERE username = %s",
            (username,),
        )
        user = cur.fetchone()
        if not user or not _verify_password(payload.password, user["password_hash"]):
            raise HTTPException(status_code=401, detail="Invalid username or password.")
        if not user["is_verified"]:
            raise HTTPException(status_code=403, detail="Account pending Super Admin approval.")

        token = jwt.encode(
            {
                "user_id": user["id"],
                "username": user["username"],
                "role": user["role"],
                "module": "material_shifting",
                "exp": datetime.utcnow() + timedelta(hours=12),
            },
            JWT_SECRET,
            algorithm=JWT_ALGO,
        )
        return {
            "success": True,
            "token": token,
            "user": {
                "id": user["id"],
                "username": user["username"],
                "full_name": user["full_name"],
                "role": user["role"],
            },
        }
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()


@router.get("/auth/me")
def get_me(user: dict = Depends(get_current_user)):
    return {"success": True, "user": user}


@router.get("/admin/users")
def admin_list_users(user: dict = Depends(require_super_admin)):
    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor(cursor_factory=RealDictCursor)
        cur.execute(
            "SELECT id, username, full_name, role, is_verified, created_at FROM material_shifting_users ORDER BY id ASC"
        )
        return {"success": True, "users": cur.fetchall()}
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()


@router.patch("/admin/users/{user_id}")
def admin_update_user(user_id: int, payload: AdminUserUpdate, admin: dict = Depends(require_super_admin)):
    if payload.role is not None and payload.role not in ("user", "admin", "super_admin"):
        raise HTTPException(status_code=400, detail="Invalid role.")

    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor(cursor_factory=RealDictCursor)
        cur.execute("SELECT id FROM material_shifting_users WHERE id = %s", (user_id,))
        if not cur.fetchone():
            raise HTTPException(status_code=404, detail="User not found.")

        updates = []
        params = []
        if payload.is_verified is not None:
            updates.append("is_verified = %s")
            params.append(payload.is_verified)
        if payload.role is not None:
            updates.append("role = %s")
            params.append(payload.role)

        if not updates:
            raise HTTPException(status_code=400, detail="No fields to update.")

        params.append(user_id)
        cur.execute(
            f"UPDATE material_shifting_users SET {', '.join(updates)} WHERE id = %s RETURNING id, username, full_name, role, is_verified",
            tuple(params),
        )
        updated = cur.fetchone()
        conn.commit()
        return {"success": True, "user": updated}
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()


@router.delete("/admin/users/{user_id}")
def admin_delete_user(user_id: int, admin: dict = Depends(require_super_admin)):
    if user_id == admin["id"]:
        raise HTTPException(status_code=400, detail="Cannot delete your own Super Admin account.")
    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor()
        cur.execute("DELETE FROM material_shifting_users WHERE id = %s", (user_id,))
        conn.commit()
        return {"success": True}
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()


# ===========================
# Clients CRUD & Export
# ===========================
def _generate_next_client_code(cur) -> str:
    cur.execute("SELECT COALESCE(MAX(id), 0) + 1 AS next_num FROM material_shifting_clients")
    next_num = cur.fetchone()["next_num"]
    while True:
        code = f"MS-CUS-{next_num}"
        cur.execute("SELECT 1 FROM material_shifting_clients WHERE client_code = %s", (code,))
        if not cur.fetchone():
            return code
        next_num += 1


@router.get("/clients/next-id")
def get_next_client_id(user: dict = Depends(get_current_user)):
    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor(cursor_factory=RealDictCursor)
        return {"success": True, "next_client_code": _generate_next_client_code(cur)}
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()


@router.get("/clients")
def list_clients(user: dict = Depends(get_current_user)):
    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor(cursor_factory=RealDictCursor)
        cur.execute(
            "SELECT id, client_code, name_en, name_ar, vat_no, crn, email, created_at FROM material_shifting_clients ORDER BY id DESC"
        )
        return {"success": True, "clients": cur.fetchall()}
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()


@router.post("/clients")
def create_client(payload: ClientPayload, user: dict = Depends(get_current_user)):
    if not payload.name_en or not payload.name_en.strip():
        raise HTTPException(status_code=400, detail="Client Name (English) is required.")

    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor(cursor_factory=RealDictCursor)
        code = _generate_next_client_code(cur)

        cur.execute(
            """
            INSERT INTO material_shifting_clients (client_code, name_en, name_ar, vat_no, crn, email, created_by)
            VALUES (%s, %s, %s, %s, %s, %s, %s)
            RETURNING id, client_code, name_en, name_ar, vat_no, crn, email
            """,
            (
                code,
                payload.name_en.strip(),
                (payload.name_ar or "").strip(),
                (payload.vat_no or "").strip(),
                (payload.crn or "").strip(),
                (payload.email or "").strip(),
                user["id"],
            ),
        )
        client = cur.fetchone()
        conn.commit()
        return {"success": True, "client": client}
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()


@router.put("/clients/{client_id}")
def update_client(client_id: int, payload: ClientPayload, user: dict = Depends(get_current_user)):
    if not payload.name_en or not payload.name_en.strip():
        raise HTTPException(status_code=400, detail="Client Name (English) is required.")

    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor(cursor_factory=RealDictCursor)
        cur.execute(
            """
            UPDATE material_shifting_clients
            SET name_en = %s, name_ar = %s, vat_no = %s, crn = %s, email = %s, updated_at = CURRENT_TIMESTAMP
            WHERE id = %s
            RETURNING id, client_code, name_en, name_ar, vat_no, crn, email
            """,
            (
                payload.name_en.strip(),
                (payload.name_ar or "").strip(),
                (payload.vat_no or "").strip(),
                (payload.crn or "").strip(),
                (payload.email or "").strip(),
                client_id,
            ),
        )
        client = cur.fetchone()
        if not client:
            raise HTTPException(status_code=404, detail="Client not found.")
        conn.commit()
        return {"success": True, "client": client}
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()


@router.get("/clients/export")
def export_clients(user: dict = Depends(get_current_user)):
    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor(cursor_factory=RealDictCursor)
        cur.execute(
            "SELECT client_code, name_en, name_ar, vat_no, crn, email FROM material_shifting_clients ORDER BY id ASC"
        )
        clients = cur.fetchall()
        headers = ["Client ID", "Client Name (English)", "Client Name (Arabic)", "VAT No", "CRN", "Email Address"]
        rows = [
            [c["client_code"], c["name_en"], c["name_ar"], c["vat_no"], c["crn"], c["email"]]
            for c in clients
        ]
        xlsx_bytes = _build_styled_excel(headers, rows, "Clients")
        return Response(
            content=xlsx_bytes,
            media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            headers={"Content-Disposition": 'attachment; filename="Material_Shifting_Clients.xlsx"'},
        )
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()


# ===========================
# Entries CRUD & Export
# ===========================
def _compute_items_totals(items: List[LineItemPayload]):
    cleaned = []
    tot_rate = 0.0
    tot_vat = 0.0
    tot_amt = 0.0
    for item in items:
        qty = float(item.quantity or 0)
        rate = float(item.rate or 0)
        vat_pct = float(item.vat_percent if item.vat_percent is not None else 15)
        base = round(qty * rate, 2)
        vat_amt = round(base * (vat_pct / 100.0), 2)
        amt = round(base + vat_amt, 2)
        cleaned.append({
            "item_no": (item.item_no or "").strip(),
            "item_name": (item.item_name or "").strip(),
            "quantity": qty,
            "rate": rate,
            "vat_percent": vat_pct,
            "vat_amount": vat_amt,
            "amount": amt,
        })
        tot_rate += base
        tot_vat += vat_amt
        tot_amt += amt
    return cleaned, round(tot_rate, 2), round(tot_vat, 2), round(tot_amt, 2)


def _compute_payment_date(delivery_date_str: Optional[str], gap_days: int) -> Optional[str]:
    if not delivery_date_str:
        return None
    try:
        d = datetime.strptime(delivery_date_str, "%Y-%m-%d").date()
        return (d + timedelta(days=int(gap_days or 0))).strftime("%Y-%m-%d")
    except Exception:
        return None


@router.get("/entries")
def list_entries(user: dict = Depends(get_current_user)):
    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor(cursor_factory=RealDictCursor)
        cur.execute(
            """
            SELECT e.*,
                   c.client_code, c.name_en AS client_name_en, c.name_ar AS client_name_ar,
                   c.vat_no AS client_vat_no, c.crn AS client_crn, c.email AS client_email
            FROM material_shifting_entries e
            JOIN material_shifting_clients c ON c.id = e.client_id
            ORDER BY e.id DESC
            """
        )
        rows = cur.fetchall()
        for r in rows:
            if isinstance(r.get("delivery_date"), date):
                r["delivery_date"] = r["delivery_date"].strftime("%Y-%m-%d")
            if isinstance(r.get("payment_date"), date):
                r["payment_date"] = r["payment_date"].strftime("%Y-%m-%d")
        return {"success": True, "entries": rows}
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()


def _compute_payment_status(del_amt: float, pay_rec: float) -> str:
    rem_bal = round(del_amt - pay_rec, 2)
    if pay_rec == 0:
        return "Not Received"
    if rem_bal == 0:
        return "Payment Received"
    if rem_bal < 0:
        return "Excess Received"
    return "Partial Received"


def _compute_other_expenses_totals(expenses: List[OtherExpensePayload]):
    cleaned = []
    tot_sum = 0.0
    for ex in expenses:
        amt = round(float(ex.amount or 0), 2)
        vat = round(float(ex.vat_amount or 0), 2)
        tot = round(amt + vat, 2)
        cleaned.append({
            "description": (ex.description or "").strip(),
            "amount": amt,
            "vat_amount": vat,
            "total": tot,
        })
        tot_sum += tot
    return cleaned, round(tot_sum, 2)


@router.post("/entries")
def create_entry(payload: EntryPayload, user: dict = Depends(get_current_user)):
    p_items, p_rate, p_vat, p_amt = _compute_items_totals(payload.po_items)
    q_items, q_rate, q_vat, q_amt = _compute_items_totals(payload.quotation_items)
    d_items, d_rate, d_vat, d_amt = _compute_items_totals(payload.delivery_items)
    o_exps, o_exp_tot = _compute_other_expenses_totals(payload.other_expenses)
    p_date = _compute_payment_date(payload.delivery_date, payload.payment_gap_days)
    amt_rec = round(float(payload.amount_received or 0), 2)
    auto_status = _compute_payment_status(d_amt, amt_rec)

    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor(cursor_factory=RealDictCursor)
        cur.execute("SELECT id FROM material_shifting_clients WHERE id = %s", (payload.client_id,))
        if not cur.fetchone():
            raise HTTPException(status_code=404, detail="Selected client not found.")

        cur.execute(
            """
            INSERT INTO material_shifting_entries (
                client_id, po_no, po_items, po_total_rate, po_total_vat, po_total_amount,
                quote_no, quotation_items, quotation_total_rate, quotation_total_vat, quotation_total_amount,
                delivery_note_no, delivery_date, delivery_location,
                delivery_items, delivery_total_rate, delivery_total_vat, delivery_total_amount,
                other_expenses, other_exp_total_amount,
                payment_gap_days, payment_date, payment_status, amount_received, created_by
            )
            VALUES (%s, %s, %s::jsonb, %s, %s, %s, %s, %s::jsonb, %s, %s, %s, %s, %s, %s, %s::jsonb, %s, %s, %s, %s::jsonb, %s, %s, %s, %s, %s, %s)
            RETURNING *
            """,
            (
                payload.client_id,
                (payload.po_no or "").strip(),
                json.dumps(p_items),
                p_rate,
                p_vat,
                p_amt,
                (payload.quote_no or "").strip(),
                json.dumps(q_items),
                q_rate,
                q_vat,
                q_amt,
                (payload.delivery_note_no or "").strip(),
                payload.delivery_date or None,
                (payload.delivery_location or "").strip(),
                json.dumps(d_items),
                d_rate,
                d_vat,
                d_amt,
                json.dumps(o_exps),
                o_exp_tot,
                int(payload.payment_gap_days or 0),
                p_date,
                auto_status,
                amt_rec,
                user["id"],
            ),
        )
        entry = cur.fetchone()
        conn.commit()
        return {"success": True, "entry": entry}
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()


@router.put("/entries/{entry_id}")
def update_entry(entry_id: int, payload: EntryPayload, user: dict = Depends(get_current_user)):
    p_items, p_rate, p_vat, p_amt = _compute_items_totals(payload.po_items)
    q_items, q_rate, q_vat, q_amt = _compute_items_totals(payload.quotation_items)
    d_items, d_rate, d_vat, d_amt = _compute_items_totals(payload.delivery_items)
    o_exps, o_exp_tot = _compute_other_expenses_totals(payload.other_expenses)
    p_date = _compute_payment_date(payload.delivery_date, payload.payment_gap_days)
    amt_rec = round(float(payload.amount_received or 0), 2)
    auto_status = _compute_payment_status(d_amt, amt_rec)

    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor(cursor_factory=RealDictCursor)
        cur.execute(
            """
            UPDATE material_shifting_entries
            SET client_id = %s, po_no = %s, po_items = %s::jsonb, po_total_rate = %s, po_total_vat = %s, po_total_amount = %s,
                quote_no = %s, quotation_items = %s::jsonb, quotation_total_rate = %s, quotation_total_vat = %s, quotation_total_amount = %s,
                delivery_note_no = %s, delivery_date = %s, delivery_location = %s,
                delivery_items = %s::jsonb, delivery_total_rate = %s, delivery_total_vat = %s, delivery_total_amount = %s,
                other_expenses = %s::jsonb, other_exp_total_amount = %s,
                payment_gap_days = %s, payment_date = %s, payment_status = %s, amount_received = %s,
                updated_at = CURRENT_TIMESTAMP
            WHERE id = %s
            RETURNING *
            """,
            (
                payload.client_id,
                (payload.po_no or "").strip(),
                json.dumps(p_items),
                p_rate,
                p_vat,
                p_amt,
                (payload.quote_no or "").strip(),
                json.dumps(q_items),
                q_rate,
                q_vat,
                q_amt,
                (payload.delivery_note_no or "").strip(),
                payload.delivery_date or None,
                (payload.delivery_location or "").strip(),
                json.dumps(d_items),
                d_rate,
                d_vat,
                d_amt,
                json.dumps(o_exps),
                o_exp_tot,
                int(payload.payment_gap_days or 0),
                p_date,
                auto_status,
                amt_rec,
                entry_id,
            ),
        )
        entry = cur.fetchone()
        if not entry:
            raise HTTPException(status_code=404, detail="Entry not found.")
        conn.commit()
        return {"success": True, "entry": entry}
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()


@router.delete("/entries/{entry_id}")
def delete_entry(
    entry_id: int,
    x_delete_code: Optional[str] = Header(default=None, alias="x-delete-code"),
    user: dict = Depends(get_current_user),
):
    expected_code = os.getenv("MS_DELETE_CODE")
    if not expected_code:
        raise HTTPException(status_code=500, detail="MS_DELETE_CODE is not configured in .env.")
    if not x_delete_code or not hmac.compare_digest(x_delete_code, expected_code):
        raise HTTPException(status_code=403, detail="Invalid delete security code.")

    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor(cursor_factory=RealDictCursor)
        cur.execute("DELETE FROM material_shifting_entries WHERE id = %s RETURNING id", (entry_id,))
        deleted = cur.fetchone()
        if not deleted:
            raise HTTPException(status_code=404, detail="Entry not found.")
        conn.commit()
        return {"success": True}
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()


@router.get("/entries/export")
def export_entries(user: dict = Depends(get_current_user)):
    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor(cursor_factory=RealDictCursor)
        cur.execute(
            """
            SELECT e.*, c.client_code, c.name_en AS client_name_en
            FROM material_shifting_entries e
            JOIN material_shifting_clients c ON c.id = e.client_id
            ORDER BY e.id ASC
            """
        )
        entries = cur.fetchall()
        headers = [
            "Client ID", "Client Name", "PO No", "PO File",
            "Quote No", "Quote File", "Quotation Amount",
            "Delivery Note No", "Delivery Date", "Delivery Location", "Delivery Note",
            "Delivery Amount", "Gap (Days)", "Payment Date",
            "Remaining Gap", "Payment Status", "Payment Received", "Remaining Balance",
            "Purchase Cost", "Other Exp", "Total Cost", "Profit / Loss"
        ]
        today_dt = date.today()
        rows = []
        row_styles = []
        for e in entries:
            d_date = e["delivery_date"].strftime("%Y-%m-%d") if isinstance(e.get("delivery_date"), date) else (e.get("delivery_date") or "")
            p_obj = e.get("payment_date") if isinstance(e.get("payment_date"), date) else None
            p_date = p_obj.strftime("%Y-%m-%d") if p_obj else (e.get("payment_date") or "")
            if not p_obj and p_date:
                try:
                    p_obj = datetime.strptime(p_date, "%Y-%m-%d").date()
                except Exception:
                    p_obj = None

            rem_gap_days = (p_obj - today_dt).days if p_obj else 0
            del_amt = round(float(e.get("delivery_total_amount") or 0), 2)
            pay_rec = round(float(e.get("amount_received") or 0), 2)
            rem_bal = round(del_amt - pay_rec, 2)
            pur_cost = round(float(e.get("po_total_amount") or 0), 2)
            oth_exp = round(float(e.get("other_exp_total_amount") or 0), 2)
            tot_cost = round(pur_cost + oth_exp, 2)
            pnl = round(pay_rec - tot_cost, 2)
            auto_status = _compute_payment_status(del_amt, pay_rec)

            if p_obj and rem_gap_days <= 0:
                rem_gap_label = "Settled" if rem_bal <= 0 else "Outstanding"
            else:
                rem_gap_label = max(rem_gap_days, 0)

            fill_hex = None
            font_hex = "000000"
            if p_obj and rem_gap_days <= 0:
                if rem_bal == 0:
                    fill_hex = "47D359"
                elif rem_bal < 0:
                    fill_hex = "01D5FF"
                elif pay_rec == 0:
                    fill_hex = "FF0000"
                    font_hex = "FFFFFF"
                elif 0 < rem_bal < del_amt:
                    fill_hex = "EDED2D"
            row_styles.append((fill_hex, font_hex, pnl))

            rows.append([
                e["client_code"],
                e["client_name_en"],
                e.get("po_no") or "",
                "Uploaded" if e.get("po_file") else "Pending",
                e.get("quote_no") or "",
                "Uploaded" if e.get("quote_file") else "Pending",
                float(e.get("quotation_total_amount") or 0),
                e.get("delivery_note_no") or "",
                d_date,
                e.get("delivery_location") or "",
                "Uploaded" if e.get("delivery_note_file") else "Pending",
                del_amt,
                int(e.get("payment_gap_days") or 0),
                p_date,
                rem_gap_label,
                auto_status,
                pay_rec,
                rem_bal,
                pur_cost,
                oth_exp,
                tot_cost,
                pnl,
            ])

        output = io.BytesIO()
        wb = openpyxl.Workbook()
        ws = wb.active
        ws.title = "Material Shifting"

        header_fill = PatternFill(start_color="0070C0", end_color="0070C0", fill_type="solid")
        header_font = Font(name="Calibri", size=11, bold=True, color="FFFFFF")
        thin_border = Border(
            left=Side(style="thin", color="D9E1F2"),
            right=Side(style="thin", color="D9E1F2"),
            top=Side(style="thin", color="D9E1F2"),
            bottom=Side(style="thin", color="D9E1F2"),
        )
        ws.append(headers)
        for col_idx in range(1, len(headers) + 1):
            cell = ws.cell(row=1, column=col_idx)
            cell.fill = header_fill
            cell.font = header_font
            cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
            cell.border = thin_border
        ws.row_dimensions[1].height = 24

        numeric_cols = {7, 12, 13, 17, 18, 19, 20, 21, 22}
        for r_idx, row in enumerate(rows, start=2):
            ws.append([_safe_excel_cell(v) for v in row])
            fill_hex, font_hex, pnl_val = row_styles[r_idx - 2]
            row_fill = PatternFill(start_color=fill_hex, end_color=fill_hex, fill_type="solid") if fill_hex else None
            row_font = Font(name="Calibri", size=10, color=font_hex)
            for c_idx in range(1, len(headers) + 1):
                cell = ws.cell(row=r_idx, column=c_idx)
                cell.font = row_font
                cell.border = thin_border
                if c_idx == 22:
                    if pnl_val > 0:
                        cell.fill = PatternFill(start_color="47D359", end_color="47D359", fill_type="solid")
                        cell.font = Font(name="Calibri", size=10, bold=True, color="000000")
                    elif pnl_val < 0:
                        cell.fill = PatternFill(start_color="FF0000", end_color="FF0000", fill_type="solid")
                        cell.font = Font(name="Calibri", size=10, bold=True, color="FFFFFF")
                elif row_fill:
                    cell.fill = row_fill
                if c_idx in numeric_cols:
                    cell.number_format = "0" if c_idx == 13 else "#,##0.00"
                    cell.alignment = Alignment(horizontal="right", vertical="center")
                else:
                    cell.alignment = Alignment(horizontal="left", vertical="center")

        for col_idx in range(1, len(headers) + 1):
            col_letter = get_column_letter(col_idx)
            max_len = max([len(str(headers[col_idx - 1]))] + [len(str(r[col_idx - 1] or "")) for r in rows])
            ws.column_dimensions[col_letter].width = min(max(max_len + 4, 12), 40)

        ws.freeze_panes = "A2"
        ws.auto_filter.ref = f"A1:{get_column_letter(len(headers))}{max(len(rows) + 1, 1)}"
        ws.sheet_view.zoomScale = 80
        wb.save(output)

        return Response(
            content=output.getvalue(),
            media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            headers={"Content-Disposition": 'attachment; filename="Material_Shifting_Report.xlsx"'},
        )
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()


# ===========================
# Master Item Catalog (We1-Ms-0001)
# ===========================
class ResolveItemsRequest(BaseModel):
    names: List[str]


def _generate_next_item_no(cur) -> str:
    cur.execute("SELECT COALESCE(MAX(id), 0) + 1 AS next_num FROM material_shifting_items")
    next_num = cur.fetchone()["next_num"]
    while True:
        code = f"We1-Ms-{next_num:04d}"
        cur.execute("SELECT 1 FROM material_shifting_items WHERE item_no = %s", (code,))
        if not cur.fetchone():
            return code
        next_num += 1


@router.get("/items/search")
def search_items(q: str = Query(default=""), user: dict = Depends(get_current_user)):
    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor(cursor_factory=RealDictCursor)
        term = f"%{q.strip()}%"
        cur.execute(
            """
            SELECT id, item_no, item_name
            FROM material_shifting_items
            WHERE item_name ILIKE %s OR item_no ILIKE %s
            ORDER BY id ASC
            LIMIT 30
            """,
            (term, term),
        )
        return {"success": True, "items": cur.fetchall()}
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()


@router.post("/items/resolve")
def resolve_or_create_items(payload: ResolveItemsRequest, user: dict = Depends(get_current_user)):
    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor(cursor_factory=RealDictCursor)
        resolved = {}
        for raw_name in payload.names:
            clean_name = (raw_name or "").strip()
            if not clean_name:
                continue
            cur.execute(
                "SELECT item_no, item_name FROM material_shifting_items WHERE LOWER(TRIM(item_name)) = LOWER(%s)",
                (clean_name,),
            )
            existing = cur.fetchone()
            if existing:
                resolved[clean_name] = existing
            else:
                new_code = _generate_next_item_no(cur)
                cur.execute(
                    """
                    INSERT INTO material_shifting_items (item_no, item_name, created_by)
                    VALUES (%s, %s, %s)
                    RETURNING item_no, item_name
                    """,
                    (new_code, clean_name, user["id"]),
                )
                resolved[clean_name] = cur.fetchone()
        conn.commit()
        return {"success": True, "resolved": resolved}
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()


@router.get("/items")
def list_master_items(user: dict = Depends(get_current_user)):
    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor(cursor_factory=RealDictCursor)
        cur.execute(
            """
            WITH delivered AS (
                SELECT
                    elem->>'item_no' AS item_no,
                    SUM(COALESCE((elem->>'quantity')::numeric, 0)) AS total_delivered
                FROM material_shifting_entries,
                     jsonb_array_elements(delivery_items) AS elem
                WHERE COALESCE(elem->>'item_no', '') <> ''
                GROUP BY elem->>'item_no'
            )
            SELECT m.id, m.item_no, m.item_name,
                   COALESCE(d.total_delivered, 0) AS delivered_quantity
            FROM material_shifting_items m
            LEFT JOIN delivered d ON d.item_no = m.item_no
            ORDER BY m.id ASC
            """
        )
        return {"success": True, "items": cur.fetchall()}
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()


@router.get("/items/export")
def export_master_items(user: dict = Depends(get_current_user)):
    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor(cursor_factory=RealDictCursor)
        cur.execute(
            """
            WITH delivered AS (
                SELECT
                    elem->>'item_no' AS item_no,
                    SUM(COALESCE((elem->>'quantity')::numeric, 0)) AS total_delivered
                FROM material_shifting_entries,
                     jsonb_array_elements(delivery_items) AS elem
                WHERE COALESCE(elem->>'item_no', '') <> ''
                GROUP BY elem->>'item_no'
            )
            SELECT m.item_no, m.item_name,
                   COALESCE(d.total_delivered, 0) AS delivered_quantity
            FROM material_shifting_items m
            LEFT JOIN delivered d ON d.item_no = m.item_no
            ORDER BY m.id ASC
            """
        )
        items = cur.fetchall()
        headers = ["SN", "Item No", "Item Name / Description", "Delivered Quantity (Total)"]
        rows = [
            [idx, it["item_no"], it["item_name"], float(it["delivered_quantity"] or 0)]
            for idx, it in enumerate(items, start=1)
        ]
        xlsx_bytes = _build_styled_excel(headers, rows, "Item List", numeric_cols={1, 4})
        return Response(
            content=xlsx_bytes,
            media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            headers={"Content-Disposition": 'attachment; filename="Material_Shifting_Items.xlsx"'},
        )
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()


def _build_client_statement_data(cur, client_id: int, start_date: str, end_date: str):
    cur.execute(
        "SELECT id, client_code, name_en, name_ar, vat_no, crn, email FROM material_shifting_clients WHERE id = %s",
        (client_id,),
    )
    client = cur.fetchone()
    if not client:
        raise HTTPException(status_code=404, detail="Client not found.")

    cur.execute(
        """
        SELECT id, po_no, quote_no, delivery_note_no, delivery_date, delivery_location,
               delivery_total_amount, payment_date, amount_received
        FROM material_shifting_entries
        WHERE client_id = %s
          AND (
              (delivery_date IS NOT NULL AND delivery_date BETWEEN %s AND %s)
              OR (payment_date IS NOT NULL AND payment_date BETWEEN %s AND %s)
          )
        ORDER BY COALESCE(delivery_date, payment_date) ASC, id ASC
        """,
        (client_id, start_date, end_date, start_date, end_date),
    )
    entries = cur.fetchall()
    rows = []
    tot_dr = 0.0
    tot_cr = 0.0

    for e in entries:
        d_no = (e.get("delivery_note_no") or "").strip() or f"Entry-{e['id']}"
        loc = (e.get("delivery_location") or "").strip()
        d_date = e["delivery_date"].strftime("%Y-%m-%d") if isinstance(e.get("delivery_date"), date) else (e.get("delivery_date") or "")
        p_date = e["payment_date"].strftime("%Y-%m-%d") if isinstance(e.get("payment_date"), date) else (e.get("payment_date") or d_date)
        del_amt = round(float(e.get("delivery_total_amount") or 0), 2)
        pay_rec = round(float(e.get("amount_received") or 0), 2)

        if d_date and start_date <= d_date <= end_date:
            line1 = f"{d_no} - {loc}" if loc else d_no
            rfq_val = (e.get("quote_no") or "").strip() or "-"
            po_val = (e.get("po_no") or "").strip() or "-"
            desc_dr = f"{line1}\nRFQ = {rfq_val}, PO No = {po_val}"
            rows.append({"date": d_date, "description": desc_dr, "dr": del_amt, "cr": 0.0})
            tot_dr += del_amt

        if pay_rec > 0 and p_date and start_date <= p_date <= end_date:
            desc_cr = f"Payment Received - {d_no}"
            rows.append({"date": p_date, "description": desc_cr, "dr": 0.0, "cr": pay_rec})
            tot_cr += pay_rec

    rows.sort(key=lambda r: r["date"] or "")
    tot_dr = round(tot_dr, 2)
    tot_cr = round(tot_cr, 2)
    return {
        "client": client,
        "start_date": start_date,
        "end_date": end_date,
        "rows": rows,
        "total_dr": tot_dr,
        "total_cr": tot_cr,
        "net_balance": round(tot_dr - tot_cr, 2),
    }


@router.get("/client-statement")
def get_client_statement(
    client_id: int = Query(...),
    start_date: str = Query(default="2020-01-01"),
    end_date: Optional[str] = Query(default=None),
    user: dict = Depends(get_current_user),
):
    end_dt = end_date or date.today().strftime("%Y-%m-%d")
    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor(cursor_factory=RealDictCursor)
        data = _build_client_statement_data(cur, client_id, start_date, end_dt)
        return {"success": True, **data}
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()


@router.get("/client-statement/export")
def export_client_statement(
    client_id: int = Query(...),
    start_date: str = Query(default="2020-01-01"),
    end_date: Optional[str] = Query(default=None),
    user: dict = Depends(get_current_user),
):
    end_dt = end_date or date.today().strftime("%Y-%m-%d")
    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor(cursor_factory=RealDictCursor)
        data = _build_client_statement_data(cur, client_id, start_date, end_dt)
        headers = ["#", "Date", "Description", "Dr", "Cr"]
        rows = [
            [idx, r["date"], r["description"], r["dr"] if r["dr"] > 0 else "", r["cr"] if r["cr"] > 0 else ""]
            for idx, r in enumerate(data["rows"], start=1)
        ]
        rows.append(["", "", "Grand Total:", data["total_dr"], data["total_cr"]])
        rows.append(["", "", "Balance Due:", "", data["net_balance"]])
        xlsx_bytes = _build_styled_excel(headers, rows, "Client Statement", numeric_cols={1, 4, 5})
        filename = f"Statement_{data['client']['client_code']}.xlsx"
        return Response(
            content=xlsx_bytes,
            media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            headers={"Content-Disposition": f'attachment; filename="{filename}"'},
        )
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()
