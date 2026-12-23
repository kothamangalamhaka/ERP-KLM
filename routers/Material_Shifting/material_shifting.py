import os
import io
import re
import json
import shutil
import base64
import urllib.request
import urllib.error
import hashlib
import hmac
import secrets
from datetime import datetime, date, timedelta
from decimal import Decimal, ROUND_HALF_UP


def _r2(val) -> float:
    return float(Decimal(str(val or 0)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))
from typing import Optional, List
import jwt
import psycopg2
from psycopg2.extras import RealDictCursor
from pydantic import BaseModel
from fastapi import APIRouter, HTTPException, Query, Header, Depends, UploadFile, File
from concurrent.futures import ThreadPoolExecutor
from pypdf import PdfReader
try:
    import pypdfium2 as pdfium
    import pytesseract
    from PIL import Image, ImageOps
    HAS_LOCAL_OCR = True
except Exception:
    HAS_LOCAL_OCR = False


def _ocr_pil_image(img) -> str:
    if not HAS_LOCAL_OCR:
        return ""
    try:
        w, h = img.size
        if max(w, h) < 1800:
            scale = 2
            img = img.resize((w * scale, h * scale), Image.Resampling.LANCZOS)
        try:
            return pytesseract.image_to_string(img, lang="eng+ara", config="--oem 1 --psm 6") or ""
        except Exception:
            return pytesseract.image_to_string(img, config="--oem 1 --psm 6") or ""
    except Exception:
        return ""


def _extract_doc_text_fast(file_bytes: bytes, filename: str) -> str:
    ext = os.path.splitext(filename or "")[1].lower()
    if ext in (".png", ".jpg", ".jpeg", ".webp", ".bmp", ".tif", ".tiff"):
        if not HAS_LOCAL_OCR:
            return ""
        try:
            img = ImageOps.exif_transpose(Image.open(io.BytesIO(file_bytes))).convert("RGB")
            return _ocr_pil_image(img)
        except Exception:
            return ""

    if ext != ".pdf":
        return ""

    text = ""
    try:
        reader = PdfReader(io.BytesIO(file_bytes))
        text = "\n".join((page.extract_text() or "") for page in reader.pages)
    except Exception:
        text = ""

    if len(text.strip()) >= 30 or not HAS_LOCAL_OCR:
        return text

    try:
        pdf = pdfium.PdfDocument(file_bytes)
        scale = 200 / 72.0
        images = []
        for i in range(len(pdf)):
            page = pdf[i]
            bitmap = page.render(scale=scale)
            images.append(bitmap.to_pil())
            page.close()
        pdf.close()

        if len(images) == 1:
            return _ocr_pil_image(images[0])
        with ThreadPoolExecutor(max_workers=min(4, len(images))) as pool:
            return "\n".join(pool.map(_ocr_pil_image, images))
    except Exception:
        return text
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
    address: Optional[str] = ""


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


class RfqDocPayload(BaseModel):
    id: Optional[str] = ""
    label: Optional[str] = "Original"
    file_name: Optional[str] = ""
    quote_date: Optional[str] = ""
    quote_expiry_date: Optional[str] = ""
    uploaded_at: Optional[str] = ""
    is_final: bool = False
    items: List[LineItemPayload] = []


class RfqFinalHistoryPayload(BaseModel):
    old_final: Optional[str] = ""
    new_final: Optional[str] = ""
    reason: Optional[str] = ""
    changed_at: Optional[str] = ""


class PoDocPayload(BaseModel):
    id: Optional[str] = ""
    po_no: Optional[str] = ""
    po_date: Optional[str] = None
    payment_gap: Optional[int] = None
    prepared_by: Optional[str] = ""
    prepared_email: Optional[str] = ""
    file_name: Optional[str] = ""
    items: List[LineItemPayload] = []
    total_rate: float = 0
    total_vat: float = 0
    total_amount: float = 0


class DeliveryDocPayload(BaseModel):
    id: Optional[str] = ""
    delivery_date: Optional[str] = None
    delivery_note_no: Optional[str] = ""
    delivery_location: Optional[str] = ""
    delivery_charge: float = 0
    transportation_cost: float = 0
    file_name: Optional[str] = ""
    items: List[LineItemPayload] = []
    total_rate: float = 0
    total_vat: float = 0
    total_amount: float = 0


class DeliveryNoteDocPayload(BaseModel):
    id: Optional[str] = ""
    delivery_date: Optional[str] = None
    delivery_note_no: Optional[str] = ""
    prepared_by: Optional[str] = ""
    received_by: Optional[str] = ""
    file_name: Optional[str] = ""
    items: List[LineItemPayload] = []
    total_rate: float = 0
    total_vat: float = 0
    total_amount: float = 0


class PurchaseBillPayload(BaseModel):
    id: Optional[str] = ""
    bill_date: Optional[str] = None
    bill_no: Optional[str] = ""
    supplier_name: Optional[str] = ""
    payment_made_by: Optional[str] = ""
    payment_through: Optional[str] = "By Cash"
    file_name: Optional[str] = ""
    items: List[LineItemPayload] = []
    recognized_amount: float = 0
    total_rate: float = 0
    total_vat: float = 0
    total_amount: float = 0


class PaymentRecordPayload(BaseModel):
    date: Optional[str] = ""
    amount: float = 0
    description: Optional[str] = "Payment Received"


class OtherDocPayload(BaseModel):
    id: Optional[str] = ""
    doc_name: Optional[str] = ""
    file_name: Optional[str] = ""
    uploaded_at: Optional[str] = ""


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
    rfq_docs: List[RfqDocPayload] = []
    pos_data: List[PoDocPayload] = []
    deliveries_data: List[DeliveryDocPayload] = []
    delivery_notes_data: List[DeliveryNoteDocPayload] = []
    purchase_bills: List[PurchaseBillPayload] = []
    other_docs: List[OtherDocPayload] = []
    fuel_cost: float = 0
    delivery_charge: float = 0
    transportation_charge: float = 0
    advance_received: float = 0
    regular_payment_received: float = 0
    payment_records: List[PaymentRecordPayload] = []
    rfq_final_history: List[RfqFinalHistoryPayload] = []


class ParseStoredDocRequest(BaseModel):
    filename: str
    doc_type: Optional[str] = ""


class ParseUploadedDocRequest(BaseModel):
    filename: str
    content_base64: str
    doc_type: Optional[str] = ""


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
            "SELECT id, client_code, name_en, name_ar, vat_no, crn, email, address, created_at FROM material_shifting_clients ORDER BY id DESC"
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
    name_en = payload.name_en.strip()

    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor(cursor_factory=RealDictCursor)
        code = _generate_next_client_code(cur)

        cur.execute(
            """
            INSERT INTO material_shifting_clients (client_code, name_en, name_ar, vat_no, crn, email, address, created_by)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
            RETURNING id, client_code, name_en, name_ar, vat_no, crn, email, address
            """,
            (
                code,
                name_en,
                (payload.name_ar or "").strip(),
                (payload.vat_no or "").strip(),
                (payload.crn or "").strip(),
                (payload.email or "").strip(),
                (payload.address or "").strip(),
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
    name_en = payload.name_en.strip()

    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor(cursor_factory=RealDictCursor)
        cur.execute(
            """
            UPDATE material_shifting_clients
            SET name_en = %s, name_ar = %s, vat_no = %s, crn = %s, email = %s, address = %s, updated_at = CURRENT_TIMESTAMP
            WHERE id = %s
            RETURNING id, client_code, name_en, name_ar, vat_no, crn, email, address
            """,
            (
                name_en,
                (payload.name_ar or "").strip(),
                (payload.vat_no or "").strip(),
                (payload.crn or "").strip(),
                (payload.email or "").strip(),
                (payload.address or "").strip(),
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
            "SELECT client_code, name_en, name_ar, vat_no, crn, email, address FROM material_shifting_clients ORDER BY id ASC"
        )
        clients = cur.fetchall()
        headers = ["Client ID", "Client Name (English)", "Client Name (Arabic)", "VAT No", "CRN", "Email Address", "Address"]
        rows = [
            [c["client_code"], c["name_en"], c["name_ar"], c["vat_no"], c["crn"], c["email"], c["address"]]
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
        base = _r2(qty * rate)
        vat_amt = _r2(base * (vat_pct / 100.0))
        amt = _r2(base + vat_amt)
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
        upload_root = os.path.realpath(os.path.join(PUBLIC_ROOT, "uploads", "Material_Shifting"))
        backfilled = False
        for r in rows:
            if isinstance(r.get("delivery_date"), date):
                r["delivery_date"] = r["delivery_date"].strftime("%Y-%m-%d")
            if isinstance(r.get("payment_date"), date):
                r["payment_date"] = r["payment_date"].strftime("%Y-%m-%d")
            rfq_docs = r.get("rfq_docs")
            if isinstance(rfq_docs, list) and rfq_docs:
                row_dirty = False
                for d in rfq_docs:
                    if not isinstance(d, dict):
                        continue
                    if "quote_expiry_date" not in d:
                        raw_fn = (d.get("file_name") or "").strip()
                        fname = os.path.basename(raw_fn)
                        exp_val = ""
                        if raw_fn:
                            target_path = _resolve_safe_ms_file(upload_root, raw_fn)
                            if target_path and os.path.isfile(target_path):
                                try:
                                    with open(target_path, "rb") as f:
                                        content = f.read()
                                    doc_text = _extract_doc_text_fast(content, fname)
                                    if not d.get("quote_date"):
                                        d["quote_date"] = _extract_quote_date_bytes(content, fname, pre_text=doc_text)
                                    exp_val = _extract_quote_expiry_date_bytes(
                                        content, fname, pre_text=doc_text, quote_date=d.get("quote_date") or ""
                                    )
                                except Exception:
                                    exp_val = ""
                        d["quote_expiry_date"] = exp_val
                        row_dirty = True
                if row_dirty:
                    cur.execute(
                        "UPDATE material_shifting_entries SET rfq_docs = %s::jsonb WHERE id = %s",
                        (json.dumps(rfq_docs), r["id"]),
                    )
                    backfilled = True
        if backfilled:
            conn.commit()
        return {"success": True, "entries": rows}
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()


def _compute_payment_status(del_amt: float, pay_rec: float, p_date: Optional[str] = None) -> str:
    if not p_date:
        return "Not Delivered"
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


def _sanitize_rfq_docs(rfq_docs: List[RfqDocPayload]):
    cleaned = []
    final_seen = False
    for idx, doc in enumerate(rfq_docs):
        items, t_rate, t_vat, t_amt = _compute_items_totals(doc.items)
        is_final = bool(doc.is_final) and not final_seen
        if is_final:
            final_seen = True
        cleaned.append({
            "id": (doc.id or f"rfq_{idx + 1}").strip(),
            "label": (doc.label or ("Original" if idx == 0 else f"Revised V{idx}")).strip(),
            "file_name": (doc.file_name or "").strip(),
            "quote_date": (doc.quote_date or "").strip(),
            "quote_expiry_date": (doc.quote_expiry_date or "").strip(),
            "uploaded_at": (doc.uploaded_at or "").strip(),
            "is_final": is_final,
            "items": items,
            "total_rate": t_rate,
            "total_vat": t_vat,
            "total_amount": t_amt,
        })
    return cleaned


def _sanitize_pos_data(pos_data: List[PoDocPayload]):
    cleaned = []
    all_items = []
    po_nos = []
    tot_rate = 0.0
    tot_vat = 0.0
    tot_amt = 0.0
    first_file = ""
    for idx, p in enumerate(pos_data):
        items, r, v, a = _compute_items_totals(p.items)
        pno = (p.po_no or "").strip()
        fname = (p.file_name or "").strip()
        if pno:
            po_nos.append(pno)
        if fname and not first_file:
            first_file = fname
        all_items.extend(items)
        tot_rate += r
        tot_vat += v
        tot_amt += a
        cleaned.append({
            "id": (p.id or f"po_{idx + 1}").strip(),
            "po_no": pno,
            "po_date": (p.po_date or "").strip() or None,
            "payment_gap": p.payment_gap,
            "prepared_by": (p.prepared_by or "").strip(),
            "prepared_email": (p.prepared_email or "").strip(),
            "file_name": fname,
            "items": items,
            "total_rate": r,
            "total_vat": v,
            "total_amount": a,
        })
    return cleaned, ", ".join(po_nos), first_file, all_items, round(tot_rate, 2), round(tot_vat, 2), round(tot_amt, 2)


def _sanitize_deliveries_data(deliveries_data: List[DeliveryDocPayload]):
    cleaned = []
    all_items = []
    note_nos = []
    locs = []
    dates = []
    tot_rate = 0.0
    tot_vat = 0.0
    tot_amt = 0.0
    tot_del_charge = 0.0
    tot_trans_cost = 0.0
    first_file = ""
    for idx, d in enumerate(deliveries_data):
        items, r, v, a = _compute_items_totals(d.items)
        dno = (d.delivery_note_no or "").strip()
        dloc = (d.delivery_location or "").strip()
        ddate = (d.delivery_date or "").strip() or None
        fname = (d.file_name or "").strip()
        d_chg = round(float(d.delivery_charge or 0), 2)
        t_cst = round(float(d.transportation_cost or 0), 2)
        if dno:
            note_nos.append(dno)
        if dloc and dloc not in locs:
            locs.append(dloc)
        if ddate:
            dates.append(ddate)
        if fname and not first_file:
            first_file = fname
        all_items.extend(items)
        tot_rate += r
        tot_vat += v
        tot_amt += a
        tot_del_charge += d_chg
        tot_trans_cost += t_cst
        cleaned.append({
            "id": (d.id or f"del_{idx + 1}").strip(),
            "delivery_date": ddate,
            "delivery_note_no": dno,
            "delivery_location": dloc,
            "delivery_charge": d_chg,
            "transportation_cost": t_cst,
            "file_name": fname,
            "items": items,
            "total_rate": r,
            "total_vat": v,
            "total_amount": a,
        })
    latest_date = max(dates) if dates else None
    return (
        cleaned,
        ", ".join(note_nos),
        latest_date,
        ", ".join(locs),
        first_file,
        all_items,
        round(tot_rate, 2),
        round(tot_vat, 2),
        round(tot_amt, 2),
        round(tot_del_charge, 2),
        round(tot_trans_cost, 2),
    )


def _sanitize_delivery_notes_data(delivery_notes_data: List[DeliveryNoteDocPayload]):
    cleaned = []
    for idx, dn in enumerate(delivery_notes_data):
        items, r, v, a = _compute_items_totals(dn.items)
        cleaned.append({
            "id": (dn.id or f"dn_{idx + 1}").strip(),
            "delivery_date": (dn.delivery_date or "").strip() or None,
            "delivery_note_no": (dn.delivery_note_no or "").strip(),
            "prepared_by": (dn.prepared_by or "").strip(),
            "received_by": (dn.received_by or "").strip(),
            "file_name": (dn.file_name or "").strip(),
            "items": items,
            "total_rate": r,
            "total_vat": v,
            "total_amount": a,
        })
    return cleaned


def _sanitize_purchase_bills(bills: List[PurchaseBillPayload]):
    cleaned = []
    tot_amt = 0.0
    allowed_methods = {"By Cash", "By Bank", "By Card", "By Credit"}
    for idx, b in enumerate(bills):
        items, r, v, a = _compute_items_totals(b.items)
        pm = (b.payment_through or "By Cash").strip()
        if pm not in allowed_methods:
            pm = "By Cash"
        rec_amt = _r2(float(b.recognized_amount or 0))
        eff_amt = a if a > 0 else rec_amt
        tot_amt += eff_amt
        cleaned.append({
            "id": (b.id or f"bill_{idx + 1}").strip(),
            "bill_date": (b.bill_date or "").strip() or None,
            "bill_no": (b.bill_no or "").strip(),
            "supplier_name": (b.supplier_name or "").strip(),
            "payment_made_by": (b.payment_made_by or "").strip(),
            "payment_through": pm,
            "file_name": (b.file_name or "").strip(),
            "items": items,
            "recognized_amount": rec_amt,
            "total_rate": r,
            "total_vat": v,
            "total_amount": _r2(eff_amt),
        })
    return cleaned, round(tot_amt, 2)


def _sanitize_other_docs(docs: List[OtherDocPayload]):
    cleaned = []
    for idx, d in enumerate(docs):
        fn = (d.file_name or "").strip()
        dn = (d.doc_name or "").strip()
        if not fn and not dn:
            continue
        cleaned.append({
            "id": (d.id or f"od_{idx + 1}").strip(),
            "doc_name": dn or f"Document {idx + 1}",
            "file_name": fn,
            "uploaded_at": (d.uploaded_at or "").strip(),
        })
    return cleaned


def _safe_rfq_folder_name(quote_no: Optional[str], entry_id: int) -> str:
    raw = (quote_no or "").strip()
    cleaned = re.sub(r"[^A-Za-z0-9_.-]+", "_", raw).strip("._")
    return cleaned if cleaned else f"Entry-{entry_id}"


def _resolve_safe_ms_file(upload_root: str, rel_or_name: Optional[str]) -> Optional[str]:
    if not rel_or_name:
        return None
    cleaned = str(rel_or_name).replace("\\", "/").lstrip("/")
    if not cleaned or ".." in cleaned.split("/"):
        return None
    target = os.path.realpath(os.path.join(upload_root, *cleaned.split("/")))
    if not target.startswith(upload_root + os.sep):
        return None
    return target


def _organize_entry_files(cur, entry_id: int, entry_row: Optional[dict] = None) -> Optional[dict]:
    if not entry_row:
        cur.execute("SELECT * FROM material_shifting_entries WHERE id = %s", (entry_id,))
        entry_row = cur.fetchone()
    if not entry_row:
        return entry_row

    upload_root = os.path.realpath(os.path.join(PUBLIC_ROOT, "uploads", "Material_Shifting"))
    os.makedirs(upload_root, exist_ok=True)
    rfq_folder = _safe_rfq_folder_name(entry_row.get("quote_no"), entry_id)

    def _move_rel(old_rel: Optional[str], subfolder: str) -> str:
        val = (old_rel or "").strip()
        if not val:
            return ""
        base = os.path.basename(val.replace("\\", "/"))
        if not base:
            return val
        dst_rel = f"{rfq_folder}/{subfolder}/{base}"
        dst_path = _resolve_safe_ms_file(upload_root, dst_rel)
        if not dst_path:
            return val
        if os.path.isfile(dst_path):
            return dst_rel
        src_path = _resolve_safe_ms_file(upload_root, val)
        if not src_path or not os.path.isfile(src_path):
            fallback = _resolve_safe_ms_file(upload_root, base)
            src_path = fallback if (fallback and os.path.isfile(fallback)) else None
        if src_path and os.path.isfile(src_path) and src_path != dst_path:
            os.makedirs(os.path.dirname(dst_path), exist_ok=True)
            shutil.move(src_path, dst_path)
            old_dir = os.path.dirname(src_path)
            while old_dir.startswith(upload_root + os.sep):
                try:
                    os.rmdir(old_dir)
                    old_dir = os.path.dirname(old_dir)
                except OSError:
                    break
            return dst_rel
        return val

    changed = False
    updates = {}

    col_map = {
        "quote_file": "RFQ",
        "po_file": "PO",
        "delivery_note_file": "Invoice",
    }
    for col, sub in col_map.items():
        old_val = entry_row.get(col)
        if old_val:
            new_val = _move_rel(old_val, sub)
            if new_val != old_val:
                updates[col] = new_val
                changed = True

    arr_map = {
        "rfq_docs": "RFQ",
        "pos_data": "PO",
        "deliveries_data": "Invoice",
        "delivery_notes_data": "Delivery_Note",
        "purchase_bills": "Purchase_Bill",
        "other_docs": "Other_Docs",
    }
    for arr_col, sub in arr_map.items():
        arr = entry_row.get(arr_col)
        if isinstance(arr, list) and arr:
            new_arr = []
            arr_changed = False
            for item in arr:
                if isinstance(item, dict) and item.get("file_name"):
                    new_fn = _move_rel(item["file_name"], sub)
                    if new_fn != item["file_name"]:
                        item = {**item, "file_name": new_fn}
                        arr_changed = True
                new_arr.append(item)
            if arr_changed:
                updates[arr_col] = new_arr
                changed = True

    if changed:
        set_parts = []
        params = []
        for k, v in updates.items():
            if k in arr_map:
                set_parts.append(f"{k} = %s::jsonb")
                params.append(json.dumps(v))
            else:
                set_parts.append(f"{k} = %s")
                params.append(v)
        params.append(entry_id)
        cur.execute(
            f"UPDATE material_shifting_entries SET {', '.join(set_parts)} WHERE id = %s RETURNING *",
            tuple(params),
        )
        entry_row = cur.fetchone()
    return entry_row


def _migrate_existing_uploads_on_startup():
    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor(cursor_factory=RealDictCursor)
        cur.execute("SELECT id FROM material_shifting_entries ORDER BY id ASC")
        rows = cur.fetchall()
        for r in rows:
            _organize_entry_files(cur, r["id"])
        conn.commit()
    except Exception as exc:
        print(f"[MaterialShifting] Startup folder migration skipped/error: {exc}")
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()


@router.on_event("startup")
def _on_ms_startup_organize():
    _migrate_existing_uploads_on_startup()


def _extract_entry_aggregates(payload: EntryPayload):
    rfq_docs = _sanitize_rfq_docs(payload.rfq_docs)
    rfq_final_history = [
        {
            "old_final": (h.old_final or "").strip(),
            "new_final": (h.new_final or "").strip(),
            "reason": (h.reason or "").strip(),
            "changed_at": (h.changed_at or "").strip(),
        }
        for h in payload.rfq_final_history
        if (h.reason or "").strip() or (h.new_final or "").strip()
    ]
    if rfq_docs:
        latest_rfq = next((d for d in rfq_docs if d.get("is_final")), rfq_docs[0])
        q_items = latest_rfq["items"]
        q_rate = latest_rfq["total_rate"]
        q_vat = latest_rfq["total_vat"]
        q_amt = latest_rfq["total_amount"]
        q_file = latest_rfq["file_name"]
    else:
        q_items, q_rate, q_vat, q_amt = _compute_items_totals(payload.quotation_items)
        q_file = ""

    if payload.pos_data:
        pos_data, po_no_str, po_file, p_items, p_rate, p_vat, p_amt = _sanitize_pos_data(payload.pos_data)
    else:
        pos_data = []
        po_no_str = (payload.po_no or "").strip()
        po_file = ""
        p_items, p_rate, p_vat, p_amt = _compute_items_totals(payload.po_items)

    if payload.deliveries_data:
        (
            deliveries_data,
            del_note_str,
            latest_del_date,
            del_loc_str,
            del_file,
            d_items,
            d_rate,
            d_vat,
            d_amt,
            del_chg_from_del,
            trans_cst_from_del,
        ) = _sanitize_deliveries_data(payload.deliveries_data)
    else:
        deliveries_data = []
        del_note_str = (payload.delivery_note_no or "").strip()
        latest_del_date = payload.delivery_date or None
        del_loc_str = (payload.delivery_location or "").strip()
        del_file = ""
        d_items, d_rate, d_vat, d_amt = _compute_items_totals(payload.delivery_items)
        del_chg_from_del = 0.0
        trans_cst_from_del = 0.0

    delivery_notes_data = _sanitize_delivery_notes_data(payload.delivery_notes_data)

    purchase_bills, purchase_total_amount = _sanitize_purchase_bills(payload.purchase_bills)
    other_docs = _sanitize_other_docs(payload.other_docs)

    o_exps, o_exp_rows_tot = _compute_other_expenses_totals(payload.other_expenses)
    fuel_cost = round(float(payload.fuel_cost or 0), 2)
    delivery_charge = round(del_chg_from_del if del_chg_from_del > 0 else float(payload.delivery_charge or 0), 2)
    transportation_charge = round(trans_cst_from_del if trans_cst_from_del > 0 else float(payload.transportation_charge or 0), 2)
    o_exp_tot = round(o_exp_rows_tot + fuel_cost + delivery_charge + transportation_charge, 2)

    payment_records = []
    for pr in payload.payment_records:
        amt = round(float(pr.amount or 0), 2)
        desc = (pr.description or "Payment Received").strip() or "Payment Received"
        p_dt = (pr.date or "").strip()
        if amt != 0 or p_dt:
            payment_records.append({"date": p_dt, "amount": amt, "description": desc})

    adv_rec = round(float(payload.advance_received or 0), 2)
    if payment_records:
        reg_rec = round(sum(r["amount"] for r in payment_records), 2)
    else:
        reg_rec = round(float(payload.regular_payment_received or 0), 2)
        if adv_rec == 0 and reg_rec == 0 and float(payload.amount_received or 0) > 0:
            reg_rec = round(float(payload.amount_received or 0), 2)
    amt_rec = round(adv_rec + reg_rec, 2)

    p_date = _compute_payment_date(latest_del_date, payload.payment_gap_days)
    auto_status = _compute_payment_status(d_amt, amt_rec, p_date)

    return {
        "rfq_docs": rfq_docs,
        "q_items": q_items,
        "q_rate": q_rate,
        "q_vat": q_vat,
        "q_amt": q_amt,
        "q_file": q_file,
        "pos_data": pos_data,
        "po_no_str": po_no_str,
        "po_file": po_file,
        "p_items": p_items,
        "p_rate": p_rate,
        "p_vat": p_vat,
        "p_amt": p_amt,
        "deliveries_data": deliveries_data,
        "delivery_notes_data": delivery_notes_data,
        "del_note_str": del_note_str,
        "latest_del_date": latest_del_date,
        "del_loc_str": del_loc_str,
        "del_file": del_file,
        "d_items": d_items,
        "d_rate": d_rate,
        "d_vat": d_vat,
        "d_amt": d_amt,
        "purchase_bills": purchase_bills,
        "purchase_total_amount": purchase_total_amount,
        "other_docs": other_docs,
        "o_exps": o_exps,
        "fuel_cost": fuel_cost,
        "delivery_charge": delivery_charge,
        "transportation_charge": transportation_charge,
        "o_exp_tot": o_exp_tot,
        "adv_rec": adv_rec,
        "reg_rec": reg_rec,
        "amt_rec": amt_rec,
        "payment_records": payment_records,
        "rfq_final_history": rfq_final_history,
        "p_date": p_date,
        "auto_status": auto_status,
    }


def _parse_num(val) -> float:
    if val is None:
        return 0.0
    if isinstance(val, (int, float)):
        return float(val)
    s = re.sub(r"[^0-9.\-]", "", str(val).replace(",", ""))
    try:
        return float(s) if s else 0.0
    except Exception:
        return 0.0


def _strip_arabic_text(s: str) -> str:
    cleaned = re.sub(r"[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]+", " ", str(s or ""))
    cleaned = re.sub(r"\s+", " ", cleaned).strip(" /-|:")
    return cleaned


def _parse_document_items_bytes(file_bytes: bytes, filename: str, cur=None, pre_text: Optional[str] = None) -> List[dict]:
    ext = os.path.splitext(filename or "")[1].lower()
    items = []

    if ext in (".xlsx", ".xls"):
        wb = openpyxl.load_workbook(io.BytesIO(file_bytes), data_only=True)
        ws = wb.active
        rows = list(ws.iter_rows(values_only=True))
        header_idx = None
        col_map = {}
        for idx, r in enumerate(rows[:30]):
            cells = [str(c or "").strip().lower() for c in r]
            joined = " ".join(cells)
            if any(k in joined for k in ("description", "item", "qty", "quantity", "rate", "price", "amount", "total")):
                header_idx = idx
                for c_i, h in enumerate(cells):
                    if not h:
                        continue
                    if "item_no" not in col_map and any(k in h for k in ("item no", "item code", "code", "part no", "sku")):
                        col_map["item_no"] = c_i
                    elif "item_name" not in col_map and any(k in h for k in ("description", "item name", "particular", "material", "product", "item")):
                        col_map["item_name"] = c_i
                    elif "quantity" not in col_map and any(k in h for k in ("qty", "quantity", "qnty")):
                        col_map["quantity"] = c_i
                    elif "rate" not in col_map and any(k in h for k in ("rate", "unit price", "price", "u.price", "cost")):
                        col_map["rate"] = c_i
                    elif "vat_percent" not in col_map and ("vat %" in h or "tax %" in h or h == "vat%"):
                        col_map["vat_percent"] = c_i
                    elif "vat_amount" not in col_map and ("vat" in h or "tax" in h):
                        col_map["vat_amount"] = c_i
                    elif "amount" not in col_map and any(k in h for k in ("total", "amount", "net")):
                        col_map["amount"] = c_i
                break

        if header_idx is not None and "item_name" in col_map:
            for r in rows[header_idx + 1:]:
                if not r:
                    continue
                raw_name = str(r[col_map["item_name"]] or "").strip() if col_map["item_name"] < len(r) else ""
                name = _strip_arabic_text(raw_name)
                if not name or name.lower() in ("total", "sub total", "subtotal", "grand total", "vat total"):
                    continue
                item_no = str(r[col_map["item_no"]] or "").strip() if "item_no" in col_map and col_map["item_no"] < len(r) else ""
                qty = _parse_num(r[col_map["quantity"]]) if "quantity" in col_map and col_map["quantity"] < len(r) else 1.0
                rate = _parse_num(r[col_map["rate"]]) if "rate" in col_map and col_map["rate"] < len(r) else 0.0
                raw_vp = r[col_map["vat_percent"]] if "vat_percent" in col_map and col_map["vat_percent"] < len(r) else None
                raw_vp_str = str(raw_vp or "").strip().lower().rstrip("%")
                if raw_vp_str in ("", "-", "–", "—", "nil", "n/a", "na", "none", "zero", "0", "0.0", "0.00"):
                    vat_pct = 0.0
                else:
                    vat_pct = _parse_num(raw_vp)
                if vat_pct <= 0 and "vat_amount" in col_map and qty * rate > 0:
                    v_amt = _parse_num(r[col_map["vat_amount"]]) if col_map["vat_amount"] < len(r) else 0.0
                    vat_pct = round((v_amt / (qty * rate)) * 100, 2) if v_amt > 0 else 0.0
                if rate == 0 and "amount" in col_map and qty > 0:
                    raw_amt = _parse_num(r[col_map["amount"]]) if col_map["amount"] < len(r) else 0.0
                    if raw_amt > 0:
                        rate = round(raw_amt / (qty * (1 + vat_pct / 100.0)), 2)
                base = round(qty * rate, 2)
                vat_amt = round(base * (vat_pct / 100.0), 2)
                amt = round(base + vat_amt, 2)
                items.append({
                    "item_no": item_no,
                    "item_name": name,
                    "quantity": qty or 1.0,
                    "rate": rate,
                    "vat_percent": vat_pct,
                    "vat_amount": vat_amt,
                    "amount": amt,
                })

    elif ext in (".pdf", ".png", ".jpg", ".jpeg", ".webp", ".bmp", ".tif", ".tiff"):
        full_text = pre_text if pre_text is not None else _extract_doc_text_fast(file_bytes, filename)
        num_pat = r"(?:\d{1,3}(?:,\d{3})*|\d+)(?:\.\d+)?"
        dec_pat = r"(?:\d{1,3}(?:,\d{3})*|\d+)\.\d{2}"
        unit_pat = r"(?:pcs|ctn|nos|unit|ea|kg|ton|m|set|lot|box|roll|bag|trip|load)"
        raw_lines = [re.sub(r"\s+", " ", l).strip() for l in full_text.splitlines() if l.strip()]
        buf = ""
        for raw_l in raw_lines:
            l = _strip_arabic_text(raw_l)
            if not l:
                continue
            low = l.lower()
            if re.fullmatch(unit_pat, low, re.I):
                continue
            if any(h in low for h in ("sub total", "subtotal", "grand total", "total amount", "net total", "amount in words")):
                buf = ""
                continue
            if any(h in low for h in ("item name", "description", "tax %")) and ("qty" in low or "rate" in low):
                buf = ""
                continue
            buf = (buf + " " + l).strip() if buf else l

            tax_tok = rf"(?:{dec_pat}%?|[-–—]|nil|n/a|na|none)"
            m5 = re.match(
                rf"^(?:\d{{1,3}}\s+)?(.+?)\s+({dec_pat})(?:\s+{unit_pat})?\s+({dec_pat})\s+({tax_tok})\s+({tax_tok})\s+({dec_pat})$",
                buf,
                re.IGNORECASE,
            )
            if m5:
                desc = m5.group(1).strip(" -|:")
                qty = _parse_num(m5.group(2))
                rate = _parse_num(m5.group(3))
                raw_vp = m5.group(4).strip().lower().rstrip("%")
                raw_ta = m5.group(5).strip().lower()
                vat_pct = 0.0 if raw_vp in ("", "-", "–", "—", "nil", "n/a", "na", "none", "zero", "0", "0.0", "0.00") else _parse_num(raw_vp)
                tax_amt = 0.0 if raw_ta in ("", "-", "–", "—", "nil", "n/a", "na", "none", "zero", "0", "0.0", "0.00") else _parse_num(raw_ta)
                amt_col = _parse_num(m5.group(6))
                base = round(qty * rate, 2)
                if len(desc) >= 2 and qty > 0 and vat_pct <= 100 and (abs(base - amt_col) <= 1.0 or abs(base + tax_amt - amt_col) <= 1.0):
                    vat_amt = round(base * (vat_pct / 100.0), 2)
                    items.append({
                        "item_no": "",
                        "item_name": desc,
                        "quantity": qty,
                        "rate": rate,
                        "vat_percent": vat_pct,
                        "vat_amount": vat_amt,
                        "amount": round(base + vat_amt, 2),
                    })
                    buf = ""
                    continue

            m3 = re.match(
                rf"^(?:\d{{1,3}}\s+)?(.+?)\s+({num_pat})(?:\s+{unit_pat})?\s+({dec_pat})\s+({dec_pat})$",
                buf,
                re.IGNORECASE,
            )
            if m3:
                desc = m3.group(1).strip(" -|:")
                qty = _parse_num(m3.group(2))
                rate = _parse_num(m3.group(3))
                tot = _parse_num(m3.group(4))
                base = round(qty * rate, 2)
                if len(desc) >= 2 and qty > 0 and tot > 0 and (abs(base - tot) <= 1.0 or abs(round(base * 1.15, 2) - tot) <= 1.0):
                    vat_pct = 15.0 if abs(tot - round(base * 1.15, 2)) <= 1.0 else 0.0
                    vat_amt = round(base * (vat_pct / 100.0), 2)
                    items.append({
                        "item_no": "",
                        "item_name": desc,
                        "quantity": qty,
                        "rate": rate,
                        "vat_percent": vat_pct,
                        "vat_amount": vat_amt,
                        "amount": round(base + vat_amt, 2),
                    })
                    buf = ""
                    continue

            if len(buf) > 450:
                buf = l

    if cur and items:
        for it in items:
            if not it["item_no"] and it["item_name"]:
                cur.execute(
                    "SELECT item_no, item_name FROM material_shifting_items WHERE LOWER(TRIM(item_name)) = LOWER(%s) LIMIT 1",
                    (it["item_name"],),
                )
                row = cur.fetchone()
                if row:
                    it["item_no"] = row["item_no"]
                    it["item_name"] = row["item_name"]
                else:
                    new_code = _generate_next_item_no(cur)
                    cur.execute(
                        "INSERT INTO material_shifting_items (item_no, item_name) VALUES (%s, %s) RETURNING item_no",
                        (new_code, it["item_name"]),
                    )
                    it["item_no"] = cur.fetchone()["item_no"]
        if cur.connection:
            cur.connection.commit()
    return items


_DATE_TOKEN_PAT = (
    r"(\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4}"
    r"|\d{1,2}-[A-Za-z]{3,9}-\d{4}"
    r"|[A-Za-z]{3,9}\s+\d{1,2},?\s+\d{4}"
    r"|\d{4}-\d{2}-\d{2}"
    r"|\d{1,2}[/\-]\d{1,2}[/\-]\d{2,4})"
)


def _parse_raw_date_str(raw_dt: str) -> str:
    clean = re.sub(r"[,\s]+", " ", (raw_dt or "")).strip()
    for fmt in (
        "%d %b %Y", "%d %B %Y", "%d-%b-%Y", "%d-%B-%Y",
        "%b %d %Y", "%B %d %Y", "%Y-%m-%d",
        "%d/%m/%Y", "%d-%m-%Y", "%d/%m/%y", "%d-%m-%y",
    ):
        try:
            return datetime.strptime(clean, fmt).strftime("%Y-%m-%d")
        except ValueError:
            continue
    return ""


def _extract_quote_no_bytes(file_bytes: bytes, filename: str, pre_text: Optional[str] = None) -> str:
    ext = os.path.splitext(filename or "")[1].lower()
    if ext in (".pdf", ".png", ".jpg", ".jpeg", ".webp", ".bmp", ".tif", ".tiff"):
        try:
            text = pre_text if pre_text is not None else _extract_doc_text_fast(file_bytes, filename)
            m_lbl = re.search(
                r"(?:Quot(?:e|ation)|RFQ|Ref(?:erence)?)\s*(?:No\.?|Number|#)?\s*[:\-#]?\s*(QT[-A-Za-z0-9/]{2,40})",
                text,
                re.IGNORECASE,
            )
            if m_lbl:
                val = m_lbl.group(1).strip(" .,:;|_").upper()
                val = re.split(r"_(?:Rev|Final)", val, maxsplit=1, flags=re.IGNORECASE)[0]
                if val.startswith("QT"):
                    return val
            m_qt = re.search(r"\b(QT-[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*|QT\d[A-Za-z0-9\-]*)\b", text, re.IGNORECASE)
            if m_qt:
                val = m_qt.group(1).strip(" .,:;|_").upper()
                if val.startswith("QT"):
                    return val
        except Exception:
            pass
    base = os.path.splitext(os.path.basename(filename or ""))[0]
    m_fn = re.search(r"(?:^|[^A-Za-z0-9])(QT-[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*|QT\d[A-Za-z0-9\-]*)", base, re.IGNORECASE)
    if m_fn:
        val = m_fn.group(1).strip(" .,:;|_").upper()
        val = re.split(r"_(?:Rev|Final)", val, maxsplit=1, flags=re.IGNORECASE)[0]
        if val.startswith("QT"):
            return val
    return ""


def _extract_invoice_meta_bytes(file_bytes: bytes, filename: str, pre_text: Optional[str] = None) -> dict:
    ext = os.path.splitext(filename or "")[1].lower()
    out = {"invoice_no": "", "invoice_date": "", "project_name": ""}
    if ext in (".pdf", ".png", ".jpg", ".jpeg", ".webp", ".bmp", ".tif", ".tiff"):
        try:
            text = pre_text if pre_text is not None else _extract_doc_text_fast(file_bytes, filename)
            m_no = re.search(
                r"(?:Tax\s*)?(?:Invoice|Inv\.?)\s*(?:No\.?|Number|#)\s*[:\-#]?\s*([A-Za-z0-9][A-Za-z0-9\-/_.]{2,40})",
                text,
                re.IGNORECASE,
            )
            if not m_no:
                m_no = re.search(r"\b(INV-[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*)\b", text, re.IGNORECASE)
            if m_no:
                out["invoice_no"] = m_no.group(1).strip(" .,:;|_")

            m_dt = re.search(
                rf"(?:(?:Tax\s*)?(?:Invoice|Inv\.?|Issue)\s*Date|Date\s*of\s*Issue)\s*[:\-]?\s*{_DATE_TOKEN_PAT}",
                text,
                re.IGNORECASE,
            )
            if not m_dt:
                m_dt = re.search(rf"(?:^|\n)\s*Date\s*[:\-]\s*{_DATE_TOKEN_PAT}", text, re.IGNORECASE)
            if m_dt:
                out["invoice_date"] = _parse_raw_date_str(m_dt.group(1))

            m_proj = re.search(
                r"(?:Project\s*(?:Name|Title)?|Site\s*(?:Name|Location)?|Delivery\s*Location|Work\s*Location|Location)\s*[:\-]\s*([^\n\r|]{2,120})",
                text,
                re.IGNORECASE,
            )
            if m_proj:
                proj_val = _strip_arabic_text(m_proj.group(1))
                proj_val = re.sub(r"\s+", " ", proj_val).strip(" .,:;|-")
                if proj_val:
                    out["project_name"] = proj_val
        except Exception:
            pass
    if not out["invoice_no"]:
        base = os.path.splitext(os.path.basename(filename or ""))[0]
        m_fn = re.search(r"(?:^|[^A-Za-z0-9])(INV-[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*)", base, re.IGNORECASE)
        if m_fn:
            out["invoice_no"] = m_fn.group(1).strip(" .,:;|_").upper()
    return out


def _extract_quote_date_bytes(file_bytes: bytes, filename: str, pre_text: Optional[str] = None) -> str:
    ext = os.path.splitext(filename or "")[1].lower()
    if ext not in (".pdf", ".png", ".jpg", ".jpeg", ".webp", ".bmp", ".tif", ".tiff"):
        return ""
    try:
        text = pre_text if pre_text is not None else _extract_doc_text_fast(file_bytes, filename)
        m = re.search(rf"Quot(?:e|ation)\s*Date\s*[:\-]?\s*{_DATE_TOKEN_PAT}", text, re.IGNORECASE)
        if not m:
            return ""
        return _parse_raw_date_str(m.group(1))
    except Exception:
        pass
    return ""


def _extract_quote_expiry_date_bytes(
    file_bytes: bytes, filename: str, pre_text: Optional[str] = None, quote_date: str = ""
) -> str:
    ext = os.path.splitext(filename or "")[1].lower()
    if ext not in (".pdf", ".png", ".jpg", ".jpeg", ".webp", ".bmp", ".tif", ".tiff"):
        return ""
    try:
        text = pre_text if pre_text is not None else _extract_doc_text_fast(file_bytes, filename)
        m = re.search(
            rf"(?:(?:Quot(?:e|ation)\s*)?(?:Expiry|Expiration)\s*(?:Date)?|(?:Valid(?:ity)?\s*(?:Until|Till|Up\s*to|Upto|Through|Date)|Expires\s*(?:On)?))\s*[:\-]?\s*{_DATE_TOKEN_PAT}",
            text,
            re.IGNORECASE,
        )
        if m:
            parsed = _parse_raw_date_str(m.group(1))
            if parsed:
                return parsed
        if quote_date:
            m_days = re.search(
                r"(?:Quot(?:e|ation)\s*)?Valid(?:ity)?\s*(?:Period)?\s*(?:for)?\s*[:\-]?\s*(\d{1,3})\s*days?",
                text,
                re.IGNORECASE,
            )
            if m_days:
                days = int(m_days.group(1))
                if 0 < days <= 3650:
                    return (datetime.strptime(quote_date, "%Y-%m-%d").date() + timedelta(days=days)).strftime("%Y-%m-%d")
    except Exception:
        pass
    return ""


def _extract_delivery_note_meta_bytes(file_bytes: bytes, filename: str, pre_text: Optional[str] = None) -> dict:
    ext = os.path.splitext(filename or "")[1].lower()
    out = {"delivery_note_no": "", "delivery_date": "", "prepared_by": "", "received_by": ""}
    if ext not in (".pdf", ".png", ".jpg", ".jpeg", ".webp", ".bmp", ".tif", ".tiff"):
        return out
    try:
        text = pre_text if pre_text is not None else _extract_doc_text_fast(file_bytes, filename)
        m_no = re.search(
            r"(?:Delivery[ \t]*Note[ \t]*(?:No\.?|Number|#)(?![A-Za-z0-9])|D\.?N\.?[ \t]*(?:No\.?|Number|#)(?![A-Za-z0-9])|Note[ \t]*No\.?(?![A-Za-z0-9])|Noteno(?![A-Za-z0-9]))[ \t]*[:\-#]?[ \t]*([A-Za-z0-9][A-Za-z0-9\-/_.]{1,40})",
            text,
            re.IGNORECASE,
        )
        if not m_no:
            m_no = re.search(
                r"(?:Delivery[ \t]*Note|D\.?N\.?)[ \t]*[:\-#][ \t]*([A-Za-z0-9][A-Za-z0-9\-/_.]{1,40})",
                text,
                re.IGNORECASE,
            )
        if not m_no:
            m_no = re.search(
                r"(?:^|\n)[ \t]*(?<!VAT[ \t])(?<!PO[ \t])(?<!Phone[ \t])(?<!Tel[ \t])(?<!Fax[ \t])(?<!Item[ \t])(?<!Sl[ \t])(?<!Sr[ \t])(?<!S\.)(?:[WwNn]o\.?)(?![A-Za-z0-9])[ \t]*[:\-#]?[ \t]*(\d{3,10}|[A-Za-z0-9][A-Za-z0-9\-/_.]{1,40})",
                text,
                re.IGNORECASE,
            )
        if m_no:
            out["delivery_note_no"] = m_no.group(1).strip()

        m_dt = re.search(rf"(?:Delivery\s*Date|D\.?N\.?\s*Date|[DpBb]?ate)\s*[:\-]?\s*{_DATE_TOKEN_PAT}", text, re.IGNORECASE)
        if m_dt:
            out["delivery_date"] = _parse_raw_date_str(m_dt.group(1))
        else:
            m_dt2 = re.search(r"(?:Delivery\s*Date|D\.?N\.?\s*Date|[DpBb]?ate)\s*[:\-]?\s*(\d{1,2})[/\-\s]+(\d{1,2})[/\-\s.]+(\d{2}\.?\d{2}|\d{2})", text, re.IGNORECASE)
            if m_dt2:
                dd, mm, yy = m_dt2.group(1), m_dt2.group(2), m_dt2.group(3).replace(".", "")
                out["delivery_date"] = _parse_raw_date_str(f"{dd}/{mm}/{yy}")

        def _clean_person(val: str) -> str:
            val = re.split(
                r"\b(?:Prepared\s*By|Received\s*By|Checked\s*By|Approved\s*By|Signature|Sign|Date)\b",
                val,
                flags=re.IGNORECASE,
            )[0]
            return re.sub(r"\s+", " ", val).strip(" :-|")

        m_p = re.search(r"Prepared\s*(?:By)?\s*[:\-]\s*([^\n\r|]{2,80})", text, re.IGNORECASE)
        if m_p:
            out["prepared_by"] = _clean_person(_strip_arabic_text(m_p.group(1)))

        m_r = re.search(r"Received\s*(?:By)?\s*[:\-]\s*([^\n\r|]{2,80})", text, re.IGNORECASE)
        if m_r:
            out["received_by"] = _clean_person(_strip_arabic_text(m_r.group(1)))
    except Exception:
        pass
    return out


def _parse_delivery_note_items_bytes(
    file_bytes: bytes, filename: str, cur=None, pre_text: Optional[str] = None
) -> List[dict]:
    items = _parse_document_items_bytes(file_bytes, filename, cur, pre_text=pre_text)
    if items:
        return items
    ext = os.path.splitext(filename or "")[1].lower()
    if ext not in (".pdf", ".png", ".jpg", ".jpeg", ".webp", ".bmp", ".tif", ".tiff"):
        return []
    full_text = pre_text if pre_text is not None else _extract_doc_text_fast(file_bytes, filename)
    num_pat = r"(?:\d{1,3}(?:,\d{3})*|\d+)(?:\.\d+)?"
    unit_pat = r"(?:pcs|ctn|nos|unit|ea|kg|ton|m|set|lot|box|roll|bag|trip|load)"
    raw_lines = [re.sub(r"\s+", " ", l).strip() for l in full_text.splitlines() if l.strip()]
    in_table = False
    skip_kw = (
        "vat", "crn", "tel", "phone", "fax", "email", "page ", "date",
        "prepared", "received", "signature", "address", "saudi arabia", "p.o. box", "note no", "delivery note"
    )
    for raw_l in raw_lines:
        l = _strip_arabic_text(raw_l)
        if not l:
            continue
        low = l.lower()
        if any(h in low for h in ("description", "s.no", "particular")) and any(q in low for q in ("qty", "quantity", "qnty", "delivered", "unit")):
            in_table = True
            continue
        if any(h in low for h in ("total quantity", "total qty", "grand total", "prepared by", "received by")):
            in_table = False
            continue
        if ":" in l or any(k in low for k in skip_kw):
            continue
        m_sn = re.match(rf"^(\d{{1,3}})\s+(.+?)\s+({num_pat})(?:\s+({unit_pat}))?$", l, re.IGNORECASE)
        m_unit = None if m_sn else re.match(rf"^(.+?)\s+({num_pat})\s+({unit_pat})$", l, re.IGNORECASE)
        m_plain = None
        if not m_sn and not m_unit and in_table:
            m_plain = re.match(rf"^(?:[^A-Za-z0-9\n]*\d{{1,3}}[.)]?\s+)?(.+?)\s+({num_pat})(?:\s+[A-Za-z0-9.]{{1,6}})?$", l, re.IGNORECASE)
        if m_sn:
            desc = m_sn.group(2).strip(" -|:")
            qty = _parse_num(m_sn.group(3))
        elif m_unit:
            desc = m_unit.group(1).strip(" -|:")
            qty = _parse_num(m_unit.group(2))
        elif m_plain:
            desc = m_plain.group(1).strip(" -|:")
            qty = _parse_num(m_plain.group(2))
        else:
            continue
        if len(desc) >= 2 and qty > 0:
            items.append({
                "item_no": "",
                "item_name": desc,
                "quantity": qty,
                "rate": 0.0,
                "vat_percent": 0.0,
                "vat_amount": 0.0,
                "amount": 0.0,
            })
    if cur and items:
        for it in items:
            if not it["item_no"] and it["item_name"]:
                cur.execute(
                    "SELECT item_no, item_name FROM material_shifting_items WHERE LOWER(TRIM(item_name)) = LOWER(%s) LIMIT 1",
                    (it["item_name"],),
                )
                row = cur.fetchone()
                if row:
                    it["item_no"] = row["item_no"]
                    it["item_name"] = row["item_name"]
                else:
                    new_code = _generate_next_item_no(cur)
                    cur.execute(
                        "INSERT INTO material_shifting_items (item_no, item_name) VALUES (%s, %s) RETURNING item_no",
                        (new_code, it["item_name"]),
                    )
                    it["item_no"] = cur.fetchone()["item_no"]
        if cur.connection:
            cur.connection.commit()
    return items


def _resolve_item_codes(cur, items: List[dict]):
    if not cur or not items:
        return
    for it in items:
        if not it.get("item_no") and it.get("item_name"):
            cur.execute(
                "SELECT item_no, item_name FROM material_shifting_items WHERE LOWER(TRIM(item_name)) = LOWER(%s) LIMIT 1",
                (it["item_name"],),
            )
            row = cur.fetchone()
            if row:
                it["item_no"] = row["item_no"]
                it["item_name"] = row["item_name"]
            else:
                new_code = _generate_next_item_no(cur)
                cur.execute(
                    "INSERT INTO material_shifting_items (item_no, item_name) VALUES (%s, %s) RETURNING item_no",
                    (new_code, it["item_name"]),
                )
                it["item_no"] = cur.fetchone()["item_no"]
    if cur.connection:
        cur.connection.commit()


def _extract_delivery_note_with_gemini(file_bytes: bytes, filename: str, cur=None) -> Optional[dict]:
    api_key = (os.getenv("GEMINI_API_KEY") or "").strip()
    if not api_key:
        return None
    ext = os.path.splitext(filename or "")[1].lower()
    mime_map = {
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".png": "image/png",
        ".webp": "image/webp",
        ".bmp": "image/bmp",
        ".tif": "image/tiff",
        ".tiff": "image/tiff",
        ".pdf": "application/pdf",
    }
    mime_type = mime_map.get(ext)
    if not mime_type:
        return None

    prompt = (
        "Read this Delivery Note document (printed or handwritten) and extract the fields strictly as JSON.\n"
        "Rules:\n"
        "- delivery_note_no: the Delivery Note / Note / No. value as string (empty string if unreadable).\n"
        "- delivery_date: convert date to YYYY-MM-DD (note: DD/MM/YYYY format is common, e.g. 5/12/2026 -> 2026-12-05; empty string if unreadable).\n"
        "- prepared_by: English name of Prepared By (empty string if unreadable).\n"
        "- received_by: English name of Received By (empty string if unreadable).\n"
        "- items: array of {item_name, quantity, rate}. Keep item_name in English only (no Arabic). Set rate to 0 if not shown.\n"
        "Return ONLY valid JSON with keys: delivery_note_no, delivery_date, prepared_by, received_by, items."
    )
    body = {
        "contents": [
            {
                "parts": [
                    {"text": prompt},
                    {
                        "inline_data": {
                            "mime_type": mime_type,
                            "data": base64.b64encode(file_bytes).decode("ascii"),
                        }
                    },
                ]
            }
        ],
        "generationConfig": {
            "responseMimeType": "application/json",
            "temperature": 0.1,
        },
    }
    try:
        text_out = ""
        payload_bytes = json.dumps(body).encode("utf-8")
        for model_name in (
            "gemini-2.5-flash",
            "gemini-2.5-flash-lite",
            "gemini-3-flash-preview",
            "gemini-flash-lite-latest",
        ):
            try:
                req = urllib.request.Request(
                    f"https://generativelanguage.googleapis.com/v1beta/models/{model_name}:generateContent",
                    data=payload_bytes,
                    headers={
                        "Content-Type": "application/json",
                        "x-goog-api-key": api_key,
                    },
                    method="POST",
                )
                with urllib.request.urlopen(req, timeout=25) as resp:
                    resp_json = json.loads(resp.read().decode("utf-8"))
                text_out = resp_json["candidates"][0]["content"]["parts"][0]["text"]
                if text_out:
                    break
            except Exception:
                continue
        if not text_out:
            return None
        parsed = json.loads(text_out)
        if not isinstance(parsed, dict):
            return None

        raw_dt = str(parsed.get("delivery_date") or "").strip()
        if raw_dt and not re.fullmatch(r"\d{4}-\d{2}-\d{2}", raw_dt):
            raw_dt = _parse_raw_date_str(raw_dt)

        items = []
        for it in (parsed.get("items") or []):
            if not isinstance(it, dict):
                continue
            name = _strip_arabic_text(str(it.get("item_name") or ""))
            qty = _parse_num(it.get("quantity"))
            rate = _parse_num(it.get("rate"))
            if name and qty > 0:
                amt = round(qty * rate, 2)
                items.append({
                    "item_no": "",
                    "item_name": name,
                    "quantity": qty,
                    "rate": rate,
                    "vat_percent": 0.0,
                    "vat_amount": 0.0,
                    "amount": amt,
                })
        _resolve_item_codes(cur, items)
        return {
            "delivery_note_no": str(parsed.get("delivery_note_no") or "").strip(),
            "delivery_date": raw_dt,
            "prepared_by": _strip_arabic_text(str(parsed.get("prepared_by") or "")),
            "received_by": _strip_arabic_text(str(parsed.get("received_by") or "")),
            "items": items,
        }
    except Exception:
        return None


def _extract_invoice_with_gemini(file_bytes: bytes, filename: str, cur=None) -> Optional[dict]:
    api_key = (os.getenv("GEMINI_API_KEY") or "").strip()
    if not api_key:
        return None
    ext = os.path.splitext(filename or "")[1].lower()
    mime_map = {
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".png": "image/png",
        ".webp": "image/webp",
        ".bmp": "image/bmp",
        ".tif": "image/tiff",
        ".tiff": "image/tiff",
        ".pdf": "application/pdf",
    }
    mime_type = mime_map.get(ext)
    if not mime_type:
        return None

    prompt = (
        "Read this Tax Invoice / Invoice document (printed or scanned) and extract the fields strictly as JSON.\n"
        "Rules:\n"
        "- invoice_no: the Invoice No / رقم الفاتورة value as string (empty string if not found).\n"
        "- invoice_date: the Invoice Date / تاريخ الفاتورة converted to YYYY-MM-DD (e.g. 05 Dec 2026 -> 2026-12-05; empty string if not found).\n"
        "- project_name: the Project Name / اسم المشروع in English only (empty string if not found).\n"
        "- items: array of {item_name, quantity, rate, vat_percent}.\n"
        "  * Keep item_name in English ONLY (strip Arabic text, do NOT include row numbers or table headers).\n"
        "  * rate must be the Unit Price excluding VAT.\n"
        "  * vat_percent must be the VAT percentage (e.g. 15 for 15% VAT, 0 if VAT amount is 0).\n"
        "Return ONLY valid JSON with keys: invoice_no, invoice_date, project_name, items."
    )
    body = {
        "contents": [
            {
                "parts": [
                    {"text": prompt},
                    {
                        "inline_data": {
                            "mime_type": mime_type,
                            "data": base64.b64encode(file_bytes).decode("ascii"),
                        }
                    },
                ]
            }
        ],
        "generationConfig": {
            "responseMimeType": "application/json",
            "temperature": 0.1,
        },
    }
    try:
        text_out = ""
        payload_bytes = json.dumps(body).encode("utf-8")
        for model_name in (
            "gemini-2.5-flash",
            "gemini-2.5-flash-lite",
            "gemini-3-flash-preview",
            "gemini-flash-lite-latest",
        ):
            try:
                req = urllib.request.Request(
                    f"https://generativelanguage.googleapis.com/v1beta/models/{model_name}:generateContent",
                    data=payload_bytes,
                    headers={
                        "Content-Type": "application/json",
                        "x-goog-api-key": api_key,
                    },
                    method="POST",
                )
                with urllib.request.urlopen(req, timeout=25) as resp:
                    resp_json = json.loads(resp.read().decode("utf-8"))
                text_out = resp_json["candidates"][0]["content"]["parts"][0]["text"]
                if text_out:
                    break
            except Exception:
                continue
        if not text_out:
            return None
        parsed = json.loads(text_out)
        if not isinstance(parsed, dict):
            return None

        raw_dt = str(parsed.get("invoice_date") or "").strip()
        if raw_dt and not re.fullmatch(r"\d{4}-\d{2}-\d{2}", raw_dt):
            raw_dt = _parse_raw_date_str(raw_dt)

        items = []
        for it in (parsed.get("items") or []):
            if not isinstance(it, dict):
                continue
            name = _strip_arabic_text(str(it.get("item_name") or ""))
            qty = _parse_num(it.get("quantity"))
            rate = _parse_num(it.get("rate"))
            raw_vp = it.get("vat_percent")
            raw_vp_str = str(raw_vp if raw_vp is not None else "").strip().lower().rstrip("%")
            vat_pct = 0.0 if raw_vp_str in ("", "-", "–", "—", "nil", "n/a", "na", "none", "zero", "0", "0.0", "0.00") else _parse_num(raw_vp)
            if name and qty > 0:
                base = round(qty * rate, 2)
                vat_amt = round(base * (vat_pct / 100.0), 2)
                amt = round(base + vat_amt, 2)
                items.append({
                    "item_no": "",
                    "item_name": name,
                    "quantity": qty,
                    "rate": rate,
                    "vat_percent": vat_pct,
                    "vat_amount": vat_amt,
                    "amount": amt,
                })
        _resolve_item_codes(cur, items)
        return {
            "invoice_no": str(parsed.get("invoice_no") or "").strip(),
            "invoice_date": raw_dt,
            "project_name": _strip_arabic_text(str(parsed.get("project_name") or "")),
            "items": items,
        }
    except Exception:
        return None


def _call_gemini_vision_json(file_bytes: bytes, filename: str, prompt: str) -> Optional[dict]:
    api_key = (os.getenv("GEMINI_API_KEY") or "").strip()
    if not api_key:
        return None
    ext = os.path.splitext(filename or "")[1].lower()
    mime_map = {
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".png": "image/png",
        ".webp": "image/webp",
        ".bmp": "image/bmp",
        ".tif": "image/tiff",
        ".tiff": "image/tiff",
        ".pdf": "application/pdf",
    }
    mime_type = mime_map.get(ext)
    if not mime_type:
        return None

    body = {
        "contents": [
            {
                "parts": [
                    {"text": prompt},
                    {
                        "inline_data": {
                            "mime_type": mime_type,
                            "data": base64.b64encode(file_bytes).decode("ascii"),
                        }
                    },
                ]
            }
        ],
        "generationConfig": {
            "responseMimeType": "application/json",
            "temperature": 0.1,
        },
    }
    try:
        text_out = ""
        payload_bytes = json.dumps(body).encode("utf-8")
        for model_name in (
            "gemini-2.5-flash",
            "gemini-2.5-flash-lite",
            "gemini-3-flash-preview",
            "gemini-flash-lite-latest",
        ):
            try:
                req = urllib.request.Request(
                    f"https://generativelanguage.googleapis.com/v1beta/models/{model_name}:generateContent",
                    data=payload_bytes,
                    headers={
                        "Content-Type": "application/json",
                        "x-goog-api-key": api_key,
                    },
                    method="POST",
                )
                with urllib.request.urlopen(req, timeout=25) as resp:
                    resp_json = json.loads(resp.read().decode("utf-8"))
                text_out = resp_json["candidates"][0]["content"]["parts"][0]["text"]
                if text_out:
                    break
            except Exception:
                continue
        if not text_out:
            return None
        parsed = json.loads(text_out)
        return parsed if isinstance(parsed, dict) else None
    except Exception:
        return None


def _build_ai_items_list(cur, raw_items, default_vat: float = 0.0) -> List[dict]:
    items = []
    for it in (raw_items or []):
        if not isinstance(it, dict):
            continue
        raw_name = str(it.get("item_name") or "").strip()
        name = _strip_arabic_text(raw_name)
        if not name or re.fullmatch(r"[\d\s.,/\-]+", name):
            name = raw_name
        qty = _parse_num(it.get("quantity"))
        rate = _parse_num(it.get("rate"))
        raw_vp = it.get("vat_percent")
        raw_vp_str = str(raw_vp if raw_vp is not None else "").strip().lower().rstrip("%")
        if raw_vp_str in ("", "-", "–", "—", "nil", "n/a", "na", "none", "zero", "0", "0.0", "0.00"):
            vat_pct = 0.0
        else:
            vat_pct = _parse_num(raw_vp)
        if name and qty > 0:
            base = round(qty * rate, 2)
            vat_amt = round(base * (vat_pct / 100.0), 2)
            amt = round(base + vat_amt, 2)
            items.append({
                "item_no": "",
                "item_name": name,
                "quantity": qty,
                "rate": rate,
                "vat_percent": vat_pct,
                "vat_amount": vat_amt,
                "amount": amt,
            })
    _resolve_item_codes(cur, items)
    return items


def _normalize_ai_date(raw_val) -> str:
    raw_dt = str(raw_val or "").strip()
    if raw_dt and not re.fullmatch(r"\d{4}-\d{2}-\d{2}", raw_dt):
        raw_dt = _parse_raw_date_str(raw_dt)
    return raw_dt


def _extract_po_with_gemini(file_bytes: bytes, filename: str, cur=None) -> Optional[dict]:
    prompt = (
        "Read this Purchase Order (PO) document and extract the fields strictly as JSON.\n"
        "Rules:\n"
        "- po_no: the Purchase Order / PO Number as string (empty string if not found).\n"
        "- po_date: the PO Date converted to YYYY-MM-DD (empty string if not found).\n"
        "- payment_gap: integer number of payment term days (e.g. 'Net 45', 'Payment due in 45 days', '30 days' -> 45 or 30; 0 if immediate/cash/advance; null if not found).\n"
        "- prepared_by: English name of the buyer / contact / Prepared By person (empty string if not found).\n"
        "- prepared_email: email address of the buyer / contact person (empty string if not found).\n"
        "- items: array of {item_name, quantity, rate, vat_percent}.\n"
        "  * Keep item_name in English ONLY (strip Arabic text, no row numbers or headers).\n"
        "  * rate must be the Unit Price excluding VAT.\n"
        "  * vat_percent must be the VAT percentage (e.g. 15 for 15% VAT, 0 if VAT is 0 or not applied).\n"
        "Return ONLY valid JSON with keys: po_no, po_date, payment_gap, prepared_by, prepared_email, items."
    )
    parsed = _call_gemini_vision_json(file_bytes, filename, prompt)
    if not parsed:
        return None
    items = _build_ai_items_list(cur, parsed.get("items"), default_vat=15.0)
    raw_gap = parsed.get("payment_gap")
    payment_gap = None
    if raw_gap is not None and str(raw_gap).strip() != "":
        try:
            payment_gap = max(0, int(round(_parse_num(raw_gap))))
        except Exception:
            payment_gap = None
    return {
        "po_no": str(parsed.get("po_no") or "").strip(),
        "po_date": _normalize_ai_date(parsed.get("po_date")),
        "payment_gap": payment_gap,
        "prepared_by": _strip_arabic_text(str(parsed.get("prepared_by") or "")),
        "prepared_email": str(parsed.get("prepared_email") or "").strip(),
        "items": items,
    }


def _extract_purchase_bill_with_gemini(file_bytes: bytes, filename: str, cur=None) -> Optional[dict]:
    prompt = (
        "Read this Supplier Purchase Bill / Vendor Tax Invoice / Receipt (printed, thermal, or photo) and extract the fields strictly as JSON.\n"
        "Rules:\n"
        "- bill_no: the Invoice / Bill / Receipt No as string (empty string if not found).\n"
        "- bill_date: the Bill / Invoice Date converted to YYYY-MM-DD (empty string if not found).\n"
        "- supplier_name: the Vendor / Supplier / Store / Company Name in English (if only in Arabic, translate or transliterate into English; empty string if not found).\n"
        "- total_amount: the Grand Total / Net Payable amount including VAT as a number (0 if not found).\n"
        "- items: array of {item_name, quantity, rate, vat_percent}.\n"
        "  * Extract EVERY line item row from the bill table. If item_name is in Arabic or another non-English language, TRANSLATE it into clear, concise English (do NOT leave item_name empty or return only numbers by stripping Arabic; no row numbers or headers).\n"
        "  * rate must be the Unit Price excluding VAT.\n"
        "  * vat_percent must be the VAT percentage (e.g. 15 for 15% VAT, 0 if no VAT).\n"
        "Return ONLY valid JSON with keys: bill_no, bill_date, supplier_name, total_amount, items."
    )
    parsed = _call_gemini_vision_json(file_bytes, filename, prompt)
    if not parsed:
        return None
    items = _build_ai_items_list(cur, parsed.get("items"), default_vat=15.0)
    rec_total = _r2(_parse_num(parsed.get("total_amount")))
    if rec_total <= 0 and items:
        rec_total = _r2(sum(_parse_num(it.get("amount")) for it in items))
    return {
        "bill_no": str(parsed.get("bill_no") or "").strip(),
        "bill_date": _normalize_ai_date(parsed.get("bill_date")),
        "supplier_name": _strip_arabic_text(str(parsed.get("supplier_name") or "")),
        "total_amount": rec_total,
        "items": items,
    }


def _extract_rfq_with_gemini(file_bytes: bytes, filename: str, cur=None) -> Optional[dict]:
    prompt = (
        "Read this Quotation / RFQ document and extract the fields strictly as JSON.\n"
        "Rules:\n"
        "- quote_no: the Quotation / RFQ No (usually starts with QT-, e.g. QT-WE1-016; empty string if not found).\n"
        "- quote_date: the Quotation Date converted to YYYY-MM-DD (empty string if not found).\n"
        "- quote_expiry_date: the Quotation Expiry / Valid Until Date converted to YYYY-MM-DD (empty string if not found).\n"
        "- items: array of {item_name, quantity, rate, vat_percent}.\n"
        "  * Keep item_name in English ONLY (strip Arabic text, no row numbers or headers).\n"
        "  * rate must be the Unit Price excluding VAT.\n"
        "  * vat_percent must be the VAT percentage (e.g. 15 for 15% VAT; return 0 if Tax% is '-', blank, nil, N/A, or 0).\n"
        "Return ONLY valid JSON with keys: quote_no, quote_date, quote_expiry_date, items."
    )
    parsed = _call_gemini_vision_json(file_bytes, filename, prompt)
    if not parsed:
        return None
    qno = str(parsed.get("quote_no") or "").strip().upper()
    if not qno:
        qno = _extract_quote_no_bytes(file_bytes, filename)
    items = _build_ai_items_list(cur, parsed.get("items"), default_vat=0.0)
    return {
        "quote_no": qno,
        "quote_date": _normalize_ai_date(parsed.get("quote_date")),
        "quote_expiry_date": _normalize_ai_date(parsed.get("quote_expiry_date")),
        "items": items,
    }


def _parse_doc_bytes_by_type(content: bytes, filename: str, doc_type_raw: str, cur) -> dict:
    doc_type = (doc_type_raw or "").strip().lower()
    if doc_type == "delivery_note":
        ai_res = _extract_delivery_note_with_gemini(content, filename, cur)
        if ai_res is not None:
            items = ai_res["items"]
            return {
                "success": True,
                **ai_res,
                "message": f"Extracted {len(items)} item(s) via AI Vision." if items else "No tabular items detected; you can add/edit rows manually.",
            }
        doc_text = _extract_doc_text_fast(content, filename)
        items = _parse_delivery_note_items_bytes(content, filename, cur, pre_text=doc_text)
        dn_meta = _extract_delivery_note_meta_bytes(content, filename, pre_text=doc_text)
        return {
            "success": True,
            "items": items,
            **dn_meta,
            "message": f"Extracted {len(items)} item(s)." if items else "No tabular items detected automatically; you can add/edit rows manually.",
        }

    if doc_type == "invoice":
        ai_res = _extract_invoice_with_gemini(content, filename, cur)
        if ai_res is not None:
            items = ai_res["items"]
            return {
                "success": True,
                **ai_res,
                "message": f"Extracted {len(items)} item(s) via AI Vision." if items else "No tabular items detected; you can add/edit rows manually.",
            }
        doc_text = _extract_doc_text_fast(content, filename)
        items = _parse_document_items_bytes(content, filename, cur, pre_text=doc_text)
        inv_meta = _extract_invoice_meta_bytes(content, filename, pre_text=doc_text)
        return {
            "success": True,
            "items": items,
            **inv_meta,
            "message": f"Extracted {len(items)} item(s)." if items else "No tabular items detected automatically; you can add/edit rows manually.",
        }

    if doc_type == "po":
        ai_res = _extract_po_with_gemini(content, filename, cur)
        if ai_res is not None:
            items = ai_res["items"]
            return {
                "success": True,
                **ai_res,
                "message": f"Extracted {len(items)} item(s) via AI Vision." if items else "No tabular items detected; you can add/edit rows manually.",
            }
        doc_text = _extract_doc_text_fast(content, filename)
        items = _parse_document_items_bytes(content, filename, cur, pre_text=doc_text)
        return {
            "success": True,
            "items": items,
            "message": f"Extracted {len(items)} item(s)." if items else "No tabular items detected automatically; you can add/edit rows manually.",
        }

    if doc_type == "purchase_bill":
        ai_res = _extract_purchase_bill_with_gemini(content, filename, cur)
        if ai_res is not None:
            items = ai_res["items"]
            return {
                "success": True,
                **ai_res,
                "message": f"Extracted {len(items)} item(s) via AI Vision." if items else "No tabular items detected; you can add/edit rows manually.",
            }
        doc_text = _extract_doc_text_fast(content, filename)
        items = _parse_document_items_bytes(content, filename, cur, pre_text=doc_text)
        return {
            "success": True,
            "items": items,
            "message": f"Extracted {len(items)} item(s)." if items else "No tabular items detected automatically; you can add/edit rows manually.",
        }

    if doc_type == "rfq":
        ai_res = _extract_rfq_with_gemini(content, filename, cur)
        if ai_res is not None:
            items = ai_res["items"]
            return {
                "success": True,
                **ai_res,
                "message": f"Extracted {len(items)} item(s) via AI Vision." if items else "No tabular items detected; you can add/edit rows manually.",
            }

    doc_text = _extract_doc_text_fast(content, filename)
    items = _parse_document_items_bytes(content, filename, cur, pre_text=doc_text)
    quote_no = _extract_quote_no_bytes(content, filename, pre_text=doc_text)
    quote_date = _extract_quote_date_bytes(content, filename, pre_text=doc_text)
    quote_expiry_date = _extract_quote_expiry_date_bytes(
        content, filename, pre_text=doc_text, quote_date=quote_date
    )
    inv_meta = _extract_invoice_meta_bytes(content, filename, pre_text=doc_text)
    return {
        "success": True,
        "items": items,
        "quote_no": quote_no,
        "quote_date": quote_date,
        "quote_expiry_date": quote_expiry_date,
        **inv_meta,
        "message": f"Extracted {len(items)} item(s)." if items else "No tabular items detected automatically; you can add/edit rows manually.",
    }


@router.post("/parse-doc")
def parse_uploaded_doc(
    payload: ParseUploadedDocRequest,
    user: dict = Depends(get_current_user),
):
    try:
        raw_b64 = payload.content_base64.split(",", 1)[-1]
        content = base64.b64decode(raw_b64)
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid base64 file content.")
    if len(content) > 25 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="File too large (max 25MB).")
    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor(cursor_factory=RealDictCursor)
        return _parse_doc_bytes_by_type(content, payload.filename or "", payload.doc_type or "", cur)
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()


@router.post("/parse-stored-doc")
def parse_stored_doc(
    payload: ParseStoredDocRequest,
    user: dict = Depends(get_current_user),
):
    upload_root = os.path.realpath(os.path.join(PUBLIC_ROOT, "uploads", "Material_Shifting"))
    target_path = _resolve_safe_ms_file(upload_root, payload.filename or "")
    if not target_path:
        raise HTTPException(status_code=400, detail="Filename is required.")
    if not os.path.isfile(target_path):
        fallback_path = _resolve_safe_ms_file(upload_root, os.path.basename(payload.filename or ""))
        if fallback_path and os.path.isfile(fallback_path):
            target_path = fallback_path
        else:
            raise HTTPException(status_code=404, detail="Stored file not found.")
    safe_name = os.path.basename(target_path)

    with open(target_path, "rb") as f:
        content = f.read()

    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor(cursor_factory=RealDictCursor)
        return _parse_doc_bytes_by_type(content, safe_name, payload.doc_type or "", cur)
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()


@router.post("/entries")
def create_entry(payload: EntryPayload, user: dict = Depends(get_current_user)):
    agg = _extract_entry_aggregates(payload)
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
                client_id, po_no, po_file, po_items, po_total_rate, po_total_vat, po_total_amount,
                quote_no, quote_file, quotation_items, quotation_total_rate, quotation_total_vat, quotation_total_amount,
                delivery_note_no, delivery_date, delivery_location, delivery_note_file,
                delivery_items, delivery_total_rate, delivery_total_vat, delivery_total_amount,
                other_expenses, other_exp_total_amount,
                payment_gap_days, payment_date, payment_status, amount_received,
                rfq_docs, pos_data, deliveries_data, delivery_notes_data, purchase_bills, purchase_total_amount, other_docs,
                fuel_cost, delivery_charge, transportation_charge,
                advance_received, regular_payment_received, payment_records, rfq_final_history,
                created_by
            )
            VALUES (
                %s, %s, %s, %s::jsonb, %s, %s, %s,
                %s, %s, %s::jsonb, %s, %s, %s,
                %s, %s, %s, %s,
                %s::jsonb, %s, %s, %s,
                %s::jsonb, %s,
                %s, %s, %s, %s,
                %s::jsonb, %s::jsonb, %s::jsonb, %s::jsonb, %s::jsonb, %s, %s::jsonb,
                %s, %s, %s,
                %s, %s, %s::jsonb, %s::jsonb,
                %s
            )
            RETURNING *
            """,
            (
                payload.client_id,
                agg["po_no_str"],
                agg["po_file"] or None,
                json.dumps(agg["p_items"]),
                agg["p_rate"],
                agg["p_vat"],
                agg["p_amt"],
                (payload.quote_no or "").strip(),
                agg["q_file"] or None,
                json.dumps(agg["q_items"]),
                agg["q_rate"],
                agg["q_vat"],
                agg["q_amt"],
                agg["del_note_str"],
                agg["latest_del_date"],
                agg["del_loc_str"],
                agg["del_file"] or None,
                json.dumps(agg["d_items"]),
                agg["d_rate"],
                agg["d_vat"],
                agg["d_amt"],
                json.dumps(agg["o_exps"]),
                agg["o_exp_tot"],
                int(payload.payment_gap_days or 0),
                agg["p_date"],
                agg["auto_status"],
                agg["amt_rec"],
                json.dumps(agg["rfq_docs"]),
                json.dumps(agg["pos_data"]),
                json.dumps(agg["deliveries_data"]),
                json.dumps(agg["delivery_notes_data"]),
                json.dumps(agg["purchase_bills"]),
                agg["purchase_total_amount"],
                json.dumps(agg["other_docs"]),
                agg["fuel_cost"],
                agg["delivery_charge"],
                agg["transportation_charge"],
                agg["adv_rec"],
                agg["reg_rec"],
                json.dumps(agg["payment_records"]),
                json.dumps(agg["rfq_final_history"]),
                user["id"],
            ),
        )
        entry = cur.fetchone()
        entry = _organize_entry_files(cur, entry["id"], entry)
        conn.commit()
        return {"success": True, "entry": entry}
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()


@router.put("/entries/{entry_id}")
def update_entry(entry_id: int, payload: EntryPayload, user: dict = Depends(get_current_user)):
    agg = _extract_entry_aggregates(payload)
    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor(cursor_factory=RealDictCursor)
        cur.execute(
            "SELECT po_file, quote_file, delivery_note_file, rfq_docs, pos_data, deliveries_data, delivery_notes_data, purchase_bills, other_docs FROM material_shifting_entries WHERE id = %s",
            (entry_id,),
        )
        prev_row = cur.fetchone()
        if not prev_row:
            raise HTTPException(status_code=404, detail="Entry not found.")
        cur.execute(
            """
            UPDATE material_shifting_entries
            SET client_id = %s,
                po_no = %s, po_file = %s, po_items = %s::jsonb, po_total_rate = %s, po_total_vat = %s, po_total_amount = %s,
                quote_no = %s, quote_file = %s, quotation_items = %s::jsonb, quotation_total_rate = %s, quotation_total_vat = %s, quotation_total_amount = %s,
                delivery_note_no = %s, delivery_date = %s, delivery_location = %s, delivery_note_file = %s,
                delivery_items = %s::jsonb, delivery_total_rate = %s, delivery_total_vat = %s, delivery_total_amount = %s,
                other_expenses = %s::jsonb, other_exp_total_amount = %s,
                payment_gap_days = %s, payment_date = %s, payment_status = %s, amount_received = %s,
                rfq_docs = %s::jsonb, pos_data = %s::jsonb, deliveries_data = %s::jsonb, delivery_notes_data = %s::jsonb, purchase_bills = %s::jsonb, purchase_total_amount = %s, other_docs = %s::jsonb,
                fuel_cost = %s, delivery_charge = %s, transportation_charge = %s,
                advance_received = %s, regular_payment_received = %s, payment_records = %s::jsonb, rfq_final_history = %s::jsonb,
                updated_at = CURRENT_TIMESTAMP
            WHERE id = %s
            RETURNING *
            """,
            (
                payload.client_id,
                agg["po_no_str"],
                agg["po_file"] or None,
                json.dumps(agg["p_items"]),
                agg["p_rate"],
                agg["p_vat"],
                agg["p_amt"],
                (payload.quote_no or "").strip(),
                agg["q_file"] or None,
                json.dumps(agg["q_items"]),
                agg["q_rate"],
                agg["q_vat"],
                agg["q_amt"],
                agg["del_note_str"],
                agg["latest_del_date"],
                agg["del_loc_str"],
                agg["del_file"] or None,
                json.dumps(agg["d_items"]),
                agg["d_rate"],
                agg["d_vat"],
                agg["d_amt"],
                json.dumps(agg["o_exps"]),
                agg["o_exp_tot"],
                int(payload.payment_gap_days or 0),
                agg["p_date"],
                agg["auto_status"],
                agg["amt_rec"],
                json.dumps(agg["rfq_docs"]),
                json.dumps(agg["pos_data"]),
                json.dumps(agg["deliveries_data"]),
                json.dumps(agg["delivery_notes_data"]),
                json.dumps(agg["purchase_bills"]),
                agg["purchase_total_amount"],
                json.dumps(agg["other_docs"]),
                agg["fuel_cost"],
                agg["delivery_charge"],
                agg["transportation_charge"],
                agg["adv_rec"],
                agg["reg_rec"],
                json.dumps(agg["payment_records"]),
                json.dumps(agg["rfq_final_history"]),
                entry_id,
            ),
        )
        entry = cur.fetchone()
        if not entry:
            raise HTTPException(status_code=404, detail="Entry not found.")
        entry = _organize_entry_files(cur, entry["id"], entry)
        conn.commit()

        old_files = set()
        for col in ("po_file", "quote_file", "delivery_note_file"):
            if prev_row.get(col):
                old_files.add(prev_row[col])
        for arr_col in ("rfq_docs", "pos_data", "deliveries_data", "delivery_notes_data", "purchase_bills", "other_docs"):
            for item in (prev_row.get(arr_col) or []):
                if isinstance(item, dict) and item.get("file_name"):
                    old_files.add(item["file_name"])

        new_files = set()
        for col in ("po_file", "quote_file", "delivery_note_file"):
            if entry.get(col):
                new_files.add(entry[col])
        for arr_col in ("rfq_docs", "pos_data", "deliveries_data", "delivery_notes_data", "purchase_bills", "other_docs"):
            for item in (entry.get(arr_col) or []):
                if isinstance(item, dict) and item.get("file_name"):
                    new_files.add(item["file_name"])

        upload_root = os.path.realpath(os.path.join(PUBLIC_ROOT, "uploads", "Material_Shifting"))
        new_basenames = {os.path.basename(str(f)) for f in new_files if f}
        for fname in old_files - new_files:
            base = os.path.basename(str(fname))
            if base in new_basenames:
                continue
            for candidate in (str(fname), base):
                target = _resolve_safe_ms_file(upload_root, candidate)
                if target and os.path.isfile(target):
                    try:
                        os.unlink(target)
                        old_dir = os.path.dirname(target)
                        while old_dir.startswith(upload_root + os.sep):
                            try:
                                os.rmdir(old_dir)
                                old_dir = os.path.dirname(old_dir)
                            except OSError:
                                break
                    except Exception:
                        pass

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
        cur.execute(
            """
            DELETE FROM material_shifting_entries
            WHERE id = %s
            RETURNING id, po_file, quote_file, delivery_note_file, rfq_docs, pos_data, deliveries_data, delivery_notes_data, purchase_bills, other_docs
            """,
            (entry_id,),
        )
        deleted = cur.fetchone()
        if not deleted:
            raise HTTPException(status_code=404, detail="Entry not found.")
        conn.commit()

        upload_root = os.path.realpath(os.path.join(PUBLIC_ROOT, "uploads", "Material_Shifting"))
        files_to_remove = set()
        for col in ("po_file", "quote_file", "delivery_note_file"):
            if deleted.get(col):
                files_to_remove.add(deleted[col])
        for arr_col in ("rfq_docs", "pos_data", "deliveries_data", "delivery_notes_data", "purchase_bills", "other_docs"):
            for item in (deleted.get(arr_col) or []):
                if isinstance(item, dict) and item.get("file_name"):
                    files_to_remove.add(item["file_name"])
        for fname in files_to_remove:
            base = os.path.basename(str(fname))
            for candidate in (str(fname), base):
                target = _resolve_safe_ms_file(upload_root, candidate)
                if target and os.path.isfile(target):
                    try:
                        os.unlink(target)
                        old_dir = os.path.dirname(target)
                        while old_dir.startswith(upload_root + os.sep):
                            try:
                                os.rmdir(old_dir)
                                old_dir = os.path.dirname(old_dir)
                            except OSError:
                                break
                    except Exception:
                        pass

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
            "Client ID", "Client Name", "RFQ No", "Quotation Date", "Quotation Expiry Date", "RFQ Docs", "RFQ Amount",
            "PO No", "PO Date", "Prepared By", "Email ID", "PO Docs", "PO Amount",
            "Delivery Note No", "Delivery Date", "Prepared By", "Received By", "Delivery Note Docs",
            "Invoice No", "Invoice Date", "Project Name", "Invoice Docs", "Invoice Amount",
            "Gap (Days)", "Payment Date", "Remaining Gap", "Payment Status",
            "Advance Received", "Payment Received", "Total Received", "Remaining Balance",
            "Purchase Cost", "Transportation", "Fuel", "Other Exp", "Total Cost", "Profit / Loss"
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
            adv_rec = round(float(e.get("advance_received") or 0), 2)
            reg_rec = round(float(e.get("regular_payment_received") or 0), 2)
            pay_rec = round(float(e.get("amount_received") or (adv_rec + reg_rec)), 2)
            rem_bal = round(del_amt - pay_rec, 2)
            pur_cost = round(float(e.get("purchase_total_amount") or 0), 2)
            trans_cost = round(float(e.get("transportation_charge") or 0), 2)
            fuel_cost = round(float(e.get("fuel_cost") or 0), 2)
            oth_exp_total = round(float(e.get("other_exp_total_amount") or 0), 2)
            oth_exp = max(0.0, round(oth_exp_total - trans_cost - fuel_cost, 2))
            tot_cost = round(pur_cost + trans_cost + fuel_cost + oth_exp, 2)
            pnl = round(pay_rec - tot_cost, 2) if pay_rec > 0 else None
            auto_status = _compute_payment_status(del_amt, pay_rec, p_date)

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

            rfq_docs = e.get("rfq_docs") or []
            active_rfq = next((d for d in rfq_docs if d.get("is_final")), rfq_docs[0]) if rfq_docs else None
            rfq_q_date = (active_rfq.get("quote_date") or "") if active_rfq else ""
            rfq_q_expiry = (active_rfq.get("quote_expiry_date") or "") if active_rfq else ""
            pos_data = e.get("pos_data") or []
            del_data = e.get("deliveries_data") or []
            dn_data = e.get("delivery_notes_data") or []
            po_dates_str = ", ".join([str(p.get("po_date") or "") for p in pos_data if p.get("po_date")])
            po_prep_str = ", ".join([str(p.get("prepared_by") or "") for p in pos_data if p.get("prepared_by")])
            po_email_str = ", ".join([str(p.get("prepared_email") or "") for p in pos_data if p.get("prepared_email")])
            dn_nos_str = ", ".join([str(d.get("delivery_note_no") or "") for d in dn_data if d.get("delivery_note_no")])
            dn_dates_str = ", ".join([str(d.get("delivery_date") or "") for d in dn_data if d.get("delivery_date")])
            dn_prep_str = ", ".join([str(d.get("prepared_by") or "") for d in dn_data if d.get("prepared_by")])
            dn_rec_str = ", ".join([str(d.get("received_by") or "") for d in dn_data if d.get("received_by")])
            dn_file_cnt = sum(1 for d in dn_data if isinstance(d, dict) and d.get("file_name"))

            rows.append([
                e["client_code"],
                e["client_name_en"],
                e.get("quote_no") or "",
                rfq_q_date,
                rfq_q_expiry,
                f"{len(rfq_docs)} Doc(s)" if rfq_docs else ("Uploaded" if e.get("quote_file") else "Pending"),
                float(e.get("quotation_total_amount") or 0),
                e.get("po_no") or "",
                po_dates_str,
                po_prep_str,
                po_email_str,
                f"{len(pos_data)} Doc(s)" if pos_data else ("Uploaded" if e.get("po_file") else "Pending"),
                float(e.get("po_total_amount") or 0),
                dn_nos_str,
                dn_dates_str,
                dn_prep_str,
                dn_rec_str,
                f"{dn_file_cnt}/{len(dn_data)}" if dn_data and dn_file_cnt > 0 else "Pending",
                e.get("delivery_note_no") or "",
                d_date,
                e.get("delivery_location") or "",
                f"{len(del_data)} Doc(s)" if del_data else ("Uploaded" if e.get("delivery_note_file") else "Pending"),
                del_amt,
                int(e.get("payment_gap_days") or 0),
                p_date,
                rem_gap_label,
                auto_status,
                adv_rec,
                reg_rec,
                pay_rec,
                rem_bal,
                pur_cost,
                trans_cost,
                fuel_cost,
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

        numeric_cols = {7, 13, 23, 24, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37}
        for r_idx, row in enumerate(rows, start=2):
            ws.append([_safe_excel_cell(v) for v in row])
            fill_hex, font_hex, pnl_val = row_styles[r_idx - 2]
            row_fill = PatternFill(start_color=fill_hex, end_color=fill_hex, fill_type="solid") if fill_hex else None
            row_font = Font(name="Calibri", size=10, color=font_hex)
            for c_idx in range(1, len(headers) + 1):
                cell = ws.cell(row=r_idx, column=c_idx)
                cell.font = row_font
                cell.border = thin_border
                if c_idx == 37 and pnl_val is not None:
                    if pnl_val > 0:
                        cell.fill = PatternFill(start_color="47D359", end_color="47D359", fill_type="solid")
                        cell.font = Font(name="Calibri", size=10, bold=True, color="000000")
                    elif pnl_val < 0:
                        cell.fill = PatternFill(start_color="FF0000", end_color="FF0000", fill_type="solid")
                        cell.font = Font(name="Calibri", size=10, bold=True, color="FFFFFF")
                elif row_fill:
                    cell.fill = row_fill
                if c_idx in numeric_cols:
                    cell.number_format = "0" if c_idx == 24 else "#,##0.00"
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


def _fetch_invoice_items_list(cur) -> list:
    cur.execute(
        """
        SELECT
            e.id,
            e.quote_no,
            COALESCE(c.name_en, '') AS client_name,
            e.delivery_date,
            e.delivery_note_no,
            e.delivery_note_file,
            e.deliveries_data,
            e.delivery_items
        FROM material_shifting_entries e
        LEFT JOIN material_shifting_clients c ON c.id = e.client_id
        ORDER BY e.id DESC
        """
    )
    entries = cur.fetchall()
    items_out = []
    for e in entries:
        quote_no = (e.get("quote_no") or "").strip()
        client_name = (e.get("client_name") or "").strip()
        entry_date = e.get("delivery_date")
        if isinstance(entry_date, date):
            entry_date_str = entry_date.strftime("%Y-%m-%d")
        else:
            entry_date_str = str(entry_date or "").strip()
        entry_inv_no = (e.get("delivery_note_no") or "").strip()

        deliveries_data = e.get("deliveries_data") or []
        if isinstance(deliveries_data, str):
            try:
                deliveries_data = json.loads(deliveries_data)
            except Exception:
                deliveries_data = []

        if deliveries_data:
            for inv in deliveries_data:
                if not isinstance(inv, dict):
                    continue
                inv_date = str(inv.get("delivery_date") or entry_date_str or "").strip()
                inv_no = str(inv.get("delivery_note_no") or entry_inv_no or "").strip()
                for it in inv.get("items") or []:
                    if not isinstance(it, dict):
                        continue
                    qty = float(it.get("quantity") or 0)
                    rate = float(it.get("rate") or 0)
                    vat_pct = float(it.get("vat_percent") if it.get("vat_percent") is not None else 15)
                    base = round(qty * rate, 2)
                    vat_amt = float(it.get("vat_amount")) if it.get("vat_amount") is not None else round(base * (vat_pct / 100.0), 2)
                    total = float(it.get("amount")) if it.get("amount") is not None else round(base + vat_amt, 2)
                    items_out.append({
                        "quote_no": quote_no,
                        "client_name": client_name,
                        "invoice_date": inv_date,
                        "invoice_no": inv_no,
                        "item_name": (it.get("item_name") or "").strip(),
                        "quantity": round(qty, 2),
                        "rate": round(rate, 2),
                        "vat": round(vat_amt, 2),
                        "total": round(total, 2),
                    })
        elif entry_inv_no or (e.get("delivery_note_file") or "").strip():
            delivery_items = e.get("delivery_items") or []
            if isinstance(delivery_items, str):
                try:
                    delivery_items = json.loads(delivery_items)
                except Exception:
                    delivery_items = []
            for it in delivery_items:
                if not isinstance(it, dict):
                    continue
                qty = float(it.get("quantity") or 0)
                rate = float(it.get("rate") or 0)
                vat_pct = float(it.get("vat_percent") if it.get("vat_percent") is not None else 15)
                base = round(qty * rate, 2)
                vat_amt = float(it.get("vat_amount")) if it.get("vat_amount") is not None else round(base * (vat_pct / 100.0), 2)
                total = float(it.get("amount")) if it.get("amount") is not None else round(base + vat_amt, 2)
                items_out.append({
                    "quote_no": quote_no,
                    "client_name": client_name,
                    "invoice_date": entry_date_str,
                    "invoice_no": entry_inv_no,
                    "item_name": (it.get("item_name") or "").strip(),
                    "quantity": round(qty, 2),
                    "rate": round(rate, 2),
                    "vat": round(vat_amt, 2),
                    "total": round(total, 2),
                })

    items_out.sort(key=lambda x: x["invoice_date"] or "", reverse=True)
    return items_out


@router.get("/items")
def list_master_items(user: dict = Depends(get_current_user)):
    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor(cursor_factory=RealDictCursor)
        return {"success": True, "items": _fetch_invoice_items_list(cur)}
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
        items = _fetch_invoice_items_list(cur)
        headers = ["SN", "RFQ No", "Client Name", "Invoice Date", "Invoice No", "Item Name", "Quantity", "Rate", "VAT", "Total"]
        rows = [
            [
                idx,
                it["quote_no"],
                it["client_name"],
                it["invoice_date"],
                it["invoice_no"],
                it["item_name"],
                float(it["quantity"] or 0),
                float(it["rate"] or 0),
                float(it["vat"] or 0),
                float(it["total"] or 0),
            ]
            for idx, it in enumerate(items, start=1)
        ]
        xlsx_bytes = _build_styled_excel(headers, rows, "Item List", numeric_cols={7, 8, 9, 10})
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
        "SELECT id, client_code, name_en, name_ar, vat_no, crn, email, address FROM material_shifting_clients WHERE id = %s",
        (client_id,),
    )
    client = cur.fetchone()
    if not client:
        raise HTTPException(status_code=404, detail="Client not found.")

    cur.execute(
        """
        SELECT id, po_no, po_total_amount, quote_no, quotation_total_amount, rfq_docs, pos_data,
               delivery_note_no, delivery_date, delivery_location, delivery_total_amount, deliveries_data,
               other_expenses, other_exp_total_amount, fuel_cost, delivery_charge, transportation_charge,
               payment_date, amount_received, payment_records
        FROM material_shifting_entries
        WHERE client_id = %s
        ORDER BY id ASC
        """,
        (client_id,),
    )
    entries = cur.fetchall()
    rows = []
    tot_dr = 0.0
    tot_cr = 0.0

    def _fmt_dt(val):
        if isinstance(val, (date, datetime)):
            return val.strftime("%Y-%m-%d")
        s = str(val or "").strip()
        return s[:10] if len(s) >= 10 and s[4:5] == "-" and s[7:8] == "-" else ""

    for e in entries:
        rfq_val = (e.get("quote_no") or "").strip() or f"Entry-{e['id']}"
        d_no = (e.get("delivery_note_no") or "").strip() or rfq_val
        loc = (e.get("delivery_location") or "").strip()
        d_date = _fmt_dt(e.get("delivery_date"))
        p_date = _fmt_dt(e.get("payment_date"))

        rfq_docs = e.get("rfq_docs") or []
        final_rfq = next((d for d in rfq_docs if isinstance(d, dict) and d.get("is_final")), None)
        rfq_lbl = (final_rfq.get("label") or "").strip() if final_rfq else ""
        rfq_dt = _fmt_dt(final_rfq.get("quote_date")) if final_rfq else ""

        pos_data = e.get("pos_data") or []
        first_po_dt = ""
        po_nos = []
        for p in pos_data:
            pno = (p.get("po_no") or "").strip()
            pdt = _fmt_dt(p.get("po_date"))
            if pdt and not first_po_dt:
                first_po_dt = pdt
            if pno:
                po_nos.append(pno)
        po_summary = ", ".join(po_nos) if po_nos else ((e.get("po_no") or "").strip() or "-")
        base_dt = rfq_dt or first_po_dt or d_date or p_date

        # 1. Final QT -> Dr (Set as Final koduthal maathram)
        if final_rfq:
            q_amt = round(float(final_rfq.get("total_amount") or 0), 2)
            if q_amt <= 0:
                q_amt = round(float(e.get("quotation_total_amount") or 0), 2)
            qt_dt = rfq_dt or first_po_dt or d_date
            if q_amt > 0 and ((not qt_dt) or (start_date <= qt_dt <= end_date)):
                lbl_txt = f" ({rfq_lbl})" if rfq_lbl else ""
                rows.append({
                    "date": qt_dt or "-",
                    "description": f"Final QT: {rfq_val}{lbl_txt}",
                    "dr": q_amt,
                    "cr": 0.0,
                })
                tot_dr += q_amt

        # 2. Purchase Order -> Cr
        if pos_data:
            for p in pos_data:
                pno = (p.get("po_no") or "").strip() or "-"
                pdt = _fmt_dt(p.get("po_date")) or base_dt
                pamt = round(float(p.get("total_amount") or 0), 2)
                if pamt <= 0 and len(pos_data) == 1:
                    pamt = round(float(e.get("po_total_amount") or 0), 2)
                if pamt > 0 and ((not pdt) or (start_date <= pdt <= end_date)):
                    rows.append({
                        "date": pdt or "-",
                        "description": f"Purchase Order: {pno} (RFQ: {rfq_val})",
                        "dr": 0.0,
                        "cr": pamt,
                    })
                    tot_cr += pamt
        else:
            pamt = round(float(e.get("po_total_amount") or 0), 2)
            pno = (e.get("po_no") or "").strip() or "-"
            pdt = first_po_dt or base_dt
            if pamt > 0 and ((not pdt) or (start_date <= pdt <= end_date)):
                rows.append({
                    "date": pdt or "-",
                    "description": f"Purchase Order: {pno} (RFQ: {rfq_val})",
                    "dr": 0.0,
                    "cr": pamt,
                })
                tot_cr += pamt

        # 3. Delivery Note Amount -> Dr
        deliveries_data = e.get("deliveries_data") or []
        dlv_added = False
        if deliveries_data:
            for dlv in deliveries_data:
                dlv_amt = round(float(dlv.get("total_amount") or 0), 2)
                dlv_dt = _fmt_dt(dlv.get("delivery_date")) or d_date
                dlv_no = (dlv.get("delivery_note_no") or "").strip() or d_no
                dlv_loc = (dlv.get("delivery_location") or "").strip() or loc
                if dlv_amt > 0 and ((not dlv_dt) or (start_date <= dlv_dt <= end_date)):
                    line1 = f"Delivery Note: {dlv_no}" + (f" - {dlv_loc}" if dlv_loc else "")
                    desc_dlv = f"{line1}\nRFQ: {rfq_val} | PO: {po_summary} | Payment Date: {p_date or '-'}"
                    rows.append({"date": dlv_dt or "-", "description": desc_dlv, "dr": dlv_amt, "cr": 0.0})
                    tot_dr += dlv_amt
                    dlv_added = True

        if not dlv_added:
            del_amt = round(float(e.get("delivery_total_amount") or 0), 2)
            if del_amt > 0 and ((not d_date) or (start_date <= d_date <= end_date)):
                line1 = f"Delivery Note: {d_no}" + (f" - {loc}" if loc else "")
                desc_dlv = f"{line1}\nRFQ: {rfq_val} | PO: {po_summary} | Payment Date: {p_date or '-'}"
                rows.append({"date": d_date or "-", "description": desc_dlv, "dr": del_amt, "cr": 0.0})
                tot_dr += del_amt

        # 4. Other Expenses -> Dr (Split Narration)
        oth_tot = round(float(e.get("other_exp_total_amount") or 0), 2)
        exp_dt = d_date or first_po_dt or rfq_dt
        if oth_tot > 0 and ((not exp_dt) or (start_date <= exp_dt <= end_date)):
            splits = []
            fuel_c = round(float(e.get("fuel_cost") or 0), 2)
            del_c = round(float(e.get("delivery_charge") or 0), 2)
            trans_c = round(float(e.get("transportation_charge") or 0), 2)
            if fuel_c > 0:
                splits.append(f"• Fuel Cost: {fuel_c:.2f}")
            if del_c > 0:
                splits.append(f"• Delivery Charge: {del_c:.2f}")
            if trans_c > 0:
                splits.append(f"• Transportation Charge: {trans_c:.2f}")
            for ox in (e.get("other_expenses") or []):
                ox_desc = (ox.get("description") or "Other").strip()
                if ox_desc.lower() in ("fuel cost", "delivery charge", "transportation charge"):
                    continue
                ox_tot = round(float(ox.get("total") or 0), 2)
                if ox_tot > 0:
                    splits.append(f"• {ox_desc}: {ox_tot:.2f}")
            narration = "\n".join(splits) if splits else ""
            oth_desc = f"Other Expenses - {rfq_val}" + (f"\n{narration}" if narration else "")
            rows.append({"date": exp_dt or "-", "description": oth_desc, "dr": oth_tot, "cr": 0.0})
            tot_dr += oth_tot

        # 5. Payment Received -> Cr
        pay_records = e.get("payment_records") or []
        pay_rec = round(float(e.get("amount_received") or 0), 2)
        if pay_records:
            for pr in pay_records:
                pr_amt = round(float(pr.get("amount") or 0), 2)
                pr_dt = _fmt_dt(pr.get("date")) or p_date or d_date or first_po_dt or rfq_dt
                pr_desc = (pr.get("description") or "Payment Received").strip()
                if pr_amt > 0 and pr_dt and start_date <= pr_dt <= end_date:
                    rows.append({
                        "date": pr_dt,
                        "description": f"{pr_desc} - {rfq_val} (Payment Date: {p_date or '-'})",
                        "dr": 0.0,
                        "cr": pr_amt,
                    })
                    tot_cr += pr_amt
        elif pay_rec > 0:
            cr_dt = p_date or d_date or first_po_dt or rfq_dt
            if cr_dt and start_date <= cr_dt <= end_date:
                rows.append({"date": cr_dt, "description": f"Payment Received - {rfq_val}", "dr": 0.0, "cr": pay_rec})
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
