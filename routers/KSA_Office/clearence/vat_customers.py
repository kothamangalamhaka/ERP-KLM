import os
import random
from datetime import datetime
from typing import Optional
import jwt
import psycopg2
from psycopg2.extras import RealDictCursor
from pydantic import BaseModel
from fastapi import APIRouter, HTTPException, Header, Depends

router = APIRouter(
    prefix="/py/vat-clearance",
    tags=["Supplier VAT Balance Clearance"],
)

JWT_SECRET = os.getenv("JWT_SECRET")
JWT_ALGO = "HS256"


def get_db_connection():
    return psycopg2.connect(
        dbname=os.getenv("DB_NAME"),
        user=os.getenv("DB_USER"),
        password=os.getenv("DB_PASS"),
        host=os.getenv("DB_HOST", "127.0.0.1"),
        port=os.getenv("DB_PORT", "5432"),
        cursor_factory=RealDictCursor,
    )


def verify_jwt(authorization: Optional[str] = Header(None)):
    if not JWT_SECRET or JWT_SECRET == "fallback_secret":
        raise HTTPException(status_code=500, detail="JWT_SECRET not configured")
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Missing or invalid token")
    token = authorization.split(" ", 1)[1].strip()
    try:
        return jwt.decode(token, JWT_SECRET, algorithms=[JWT_ALGO])
    except Exception:
        raise HTTPException(status_code=401, detail="Invalid or expired session")


def get_company_prefix(company_key: str) -> str:
    yr = datetime.now().year
    yr2 = str(yr)[-2:]
    if company_key == "haka":
        return "HAK-SBC"
    if company_key == "aljoda":
        return f"AJ-{yr}"
    if company_key == "masar":
        return "MW-VCC"
    if company_key == "we1":
        return f"WE1-{yr2}"
    return "DOC"


DEFAULT_COMPANIES = [
    {
        "company_key": "haka",
        "theme": "theme-haka",
        "emblem": "HK",
        "company_name_en": "Haka Contracting Est",
        "company_name_ar": "مؤسسة هاكا للمقاولات",
        "vat_number": "310000000000003",
        "cr_number": "1010000001",
        "pill_bg": "#fef3c7",
        "pill_color": "#92400e",
    },
    {
        "company_key": "aljoda",
        "theme": "theme-aljoda",
        "emblem": "AJ",
        "company_name_en": "AL-JODA SARAA EQUIPMENT RENTAL Est",
        "company_name_ar": "مؤسسة الجودة سراء لتأجير المعدات",
        "vat_number": "310000000000004",
        "cr_number": "1010000002",
        "pill_bg": "#e0f2fe",
        "pill_color": "#002886",
    },
    {
        "company_key": "masar",
        "theme": "theme-masar",
        "emblem": "MW",
        "company_name_en": "Etijah Al Masar General Contracting Est",
        "company_name_ar": "مؤسسة اتجاه المسار للمقاولات العامة",
        "vat_number": "310000000000005",
        "cr_number": "1010000003",
        "pill_bg": "#ffedd5",
        "pill_color": "#9a3412",
    },
    {
        "company_key": "we1",
        "theme": "theme-we1",
        "emblem": "W1",
        "company_name_en": "We1 Track Company",
        "company_name_ar": "شركة وي ون تراك",
        "vat_number": "310000000000006",
        "cr_number": "1010000004",
        "pill_bg": "#fff7ed",
        "pill_color": "#7c2d12",
    },
]


def match_einvoice_company(company_key: str, er_rows: list) -> Optional[dict]:
    for er in er_rows:
        en_up = (er.get("company_name_en") or "").upper()
        sc_up = (er.get("short_code") or "").upper()
        if company_key == "haka" and ("HAKA" in en_up or "HAK" in sc_up):
            return er
        if company_key == "aljoda" and ("JODA" in en_up or "AJ" in sc_up):
            return er
        if company_key == "masar" and ("MASAR" in en_up or "MW" in sc_up):
            return er
        if company_key == "we1" and ("WE1" in en_up or "WE 1" in en_up or "WE1" in sc_up):
            return er
    return None


def ensure_tables(conn):
    cur = conn.cursor()
    cur.execute(
        """
        CREATE TABLE IF NOT EXISTS vat_clearance_sequences (
            company_key TEXT PRIMARY KEY,
            prefix TEXT NOT NULL,
            theme TEXT NOT NULL,
            emblem TEXT NOT NULL,
            company_name_en TEXT NOT NULL,
            company_name_ar TEXT,
            vat_number TEXT,
            cr_number TEXT,
            logo_url TEXT,
            address_line_en TEXT,
            address_line_ar TEXT,
            phone TEXT,
            email TEXT,
            pill_bg TEXT DEFAULT '#f1f5f9',
            pill_color TEXT DEFAULT '#0f172a',
            next_seq INTEGER NOT NULL
        );
        """
    )
    for col in ("logo_url", "seal_url", "address_line_en", "address_line_ar", "phone", "email"):
        cur.execute(f"ALTER TABLE vat_clearance_sequences ADD COLUMN IF NOT EXISTS {col} TEXT;")

    cur.execute(
        """
        CREATE TABLE IF NOT EXISTS vat_clearance_certificates (
            id SERIAL PRIMARY KEY,
            doc_no TEXT NOT NULL,
            company_key TEXT NOT NULL,
            company_name TEXT,
            supplier_name TEXT NOT NULL,
            supplier_vat TEXT,
            amount TEXT NOT NULL,
            issue_date TEXT,
            supplies_date TEXT,
            payments_date TEXT,
            signatory TEXT,
            status TEXT DEFAULT 'New',
            parent_id INTEGER,
            created_at TIMESTAMPTZ DEFAULT NOW(),
            updated_at TIMESTAMPTZ DEFAULT NOW()
        );
        """
    )

    einvoice_rows = []
    try:
        cur.execute(
            """
            SELECT company_name_en, company_name_ar, short_code, vat_number, cr_number,
                   address_line_en, address_line_ar, phone, email, logo_url, seal_url
            FROM e_invoice_companies
            ORDER BY id ASC
            """
        )
        einvoice_rows = cur.fetchall()
    except Exception:
        conn.rollback()

    for c in DEFAULT_COMPANIES:
        key = c["company_key"]
        prefix = get_company_prefix(key)
        er = match_einvoice_company(key, einvoice_rows)

        name_en = (er.get("company_name_en") if er else None) or c["company_name_en"]
        name_ar = (er.get("company_name_ar") if er else None) or c["company_name_ar"]
        vat_no = (er.get("vat_number") if er else None) or c["vat_number"]
        cr_no = (er.get("cr_number") if er else None) or c["cr_number"]
        logo_url = er.get("logo_url") if er else None
        seal_url = er.get("seal_url") if er else None
        addr_en = er.get("address_line_en") if er else None
        addr_ar = er.get("address_line_ar") if er else None
        phone = er.get("phone") if er else None
        email = er.get("email") if er else None

        cur.execute("SELECT company_key FROM vat_clearance_sequences WHERE company_key = %s", (key,))
        exists = cur.fetchone()
        if not exists:
            start_seq = random.randint(305, 389)
            cur.execute(
                """
                INSERT INTO vat_clearance_sequences (
                    company_key, prefix, theme, emblem, company_name_en, company_name_ar,
                    vat_number, cr_number, logo_url, address_line_en, address_line_ar,
                    phone, email, pill_bg, pill_color, next_seq
                ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                """,
                (
                    key, prefix, c["theme"], c["emblem"], name_en, name_ar,
                    vat_no, cr_no, logo_url, addr_en, addr_ar, phone, email,
                    c["pill_bg"], c["pill_color"], start_seq,
                ),
            )
        else:
            # Keep prefix synced; preserve user-saved settings and only fill empty fields from e_invoice_companies
            cur.execute(
                """
                UPDATE vat_clearance_sequences
                SET prefix = %s,
                    company_name_en = COALESCE(NULLIF(company_name_en, ''), %s),
                    company_name_ar = COALESCE(NULLIF(company_name_ar, ''), %s),
                    vat_number = COALESCE(NULLIF(vat_number, ''), %s),
                    cr_number = COALESCE(NULLIF(cr_number, ''), %s),
                    logo_url = COALESCE(NULLIF(%s, ''), logo_url),
                    seal_url = COALESCE(NULLIF(seal_url, ''), %s),
                    address_line_en = COALESCE(NULLIF(address_line_en, ''), %s),
                    address_line_ar = COALESCE(NULLIF(address_line_ar, ''), %s),
                    phone = COALESCE(NULLIF(phone, ''), %s),
                    email = COALESCE(NULLIF(email, ''), %s)
                WHERE company_key = %s
                """,
                (
                    prefix,
                    er.get("company_name_en") if er else None,
                    er.get("company_name_ar") if er else None,
                    er.get("vat_number") if er else None,
                    er.get("cr_number") if er else None,
                    logo_url, seal_url, addr_en, addr_ar, phone, email,
                    key,
                ),
            )

    conn.commit()
    cur.close()


class SaveCertificatePayload(BaseModel):
    mode: str = "new"  # "new" | "revised" | "replace"
    edit_id: Optional[int] = None
    company_key: str
    supplier_name: str
    supplier_name_ar: Optional[str] = ""
    supplier_vat: Optional[str] = ""
    supplier_crn: Optional[str] = ""
    amount: str
    issue_date: Optional[str] = ""
    supplies_date: Optional[str] = ""
    payments_date: Optional[str] = ""
    signatory: Optional[str] = ""


class UpdateCompanyPayload(BaseModel):
    company_name_ar: Optional[str] = None
    vat_number: Optional[str] = None
    cr_number: Optional[str] = None
    address_line_en: Optional[str] = None
    address_line_ar: Optional[str] = None
    next_seq: Optional[int] = None


@router.get("/companies")
def get_companies(user=Depends(verify_jwt)):
    conn = get_db_connection()
    try:
        ensure_tables(conn)
        cur = conn.cursor()
        cur.execute("SELECT * FROM vat_clearance_sequences ORDER BY company_key ASC")
        rows = cur.fetchall()
        cur.close()
        return {"success": True, "companies": rows}
    finally:
        conn.close()


@router.put("/companies/{company_key}")
def update_company(company_key: str, payload: UpdateCompanyPayload, user=Depends(verify_jwt)):
    conn = get_db_connection()
    try:
        ensure_tables(conn)
        cur = conn.cursor()
        cur.execute(
            """
            UPDATE vat_clearance_sequences
            SET company_name_ar = COALESCE(%s, company_name_ar),
                vat_number = COALESCE(%s, vat_number),
                cr_number = COALESCE(%s, cr_number),
                address_line_en = COALESCE(%s, address_line_en),
                address_line_ar = COALESCE(%s, address_line_ar),
                next_seq = COALESCE(%s, next_seq)
            WHERE company_key = %s
            RETURNING *
            """,
            (
                payload.company_name_ar, payload.vat_number, payload.cr_number,
                payload.address_line_en, payload.address_line_ar,
                payload.next_seq, company_key,
            ),
        )
        updated = cur.fetchone()
        conn.commit()
        cur.close()
        if not updated:
            raise HTTPException(status_code=404, detail="Company not found")
        return {"success": True, "company": updated}
    finally:
        conn.close()


@router.get("/records")
def get_records(user=Depends(verify_jwt)):
    conn = get_db_connection()
    try:
        ensure_tables(conn)
        cur = conn.cursor()
        cur.execute(
            """
            SELECT * FROM vat_clearance_certificates
            ORDER BY updated_at DESC, id DESC
            """
        )
        rows = cur.fetchall()
        cur.close()
        return {"success": True, "records": rows}
    finally:
        conn.close()


@router.post("/save")
def save_certificate(payload: SaveCertificatePayload, user=Depends(verify_jwt)):
    if not payload.supplier_name.strip() or not payload.amount.strip():
        raise HTTPException(status_code=400, detail="Supplier name and amount are required")

    conn = get_db_connection()
    try:
        ensure_tables(conn)
        cur = conn.cursor()
        cur.execute("SELECT * FROM vat_clearance_sequences WHERE company_key = %s FOR UPDATE", (payload.company_key,))
        comp = cur.fetchone()
        if not comp:
            raise HTTPException(status_code=404, detail="Company not found")

        mode = (payload.mode or "new").lower()
        doc_no = ""
        saved_row = None

        if mode in ("revised", "replace") and payload.edit_id:
            cur.execute("SELECT * FROM vat_clearance_certificates WHERE id = %s FOR UPDATE", (payload.edit_id,))
            orig = cur.fetchone()
            if not orig:
                raise HTTPException(status_code=404, detail="Original record not found")

            base_no = orig["doc_no"].replace(" (Old)", "").split(" - Revised")[0].strip()

            if mode == "revised":
                cur.execute(
                    """
                    UPDATE vat_clearance_certificates
                    SET doc_no = %s, status = 'Old', updated_at = NOW()
                    WHERE id = %s
                    """,
                    (f"{base_no} (Old)", orig["id"]),
                )
                doc_no = f"{base_no} - Revised"
                cur.execute(
                    """
                    INSERT INTO vat_clearance_certificates (
                        doc_no, company_key, company_name, supplier_name, supplier_name_ar, supplier_vat, supplier_crn,
                        amount, issue_date, supplies_date, payments_date, signatory, status, parent_id
                    ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, 'Revised', %s)
                    RETURNING *
                    """,
                    (
                        doc_no, comp["company_key"], comp["company_name_en"],
                        payload.supplier_name.strip(), (payload.supplier_name_ar or "").strip(),
                        (payload.supplier_vat or "").strip(), (payload.supplier_crn or "").strip(),
                        payload.amount.strip(), payload.issue_date, payload.supplies_date,
                        payload.payments_date, (payload.signatory or "").strip(), orig["id"],
                    ),
                )
                saved_row = cur.fetchone()
            else:
                doc_no = orig["doc_no"]
                cur.execute(
                    """
                    UPDATE vat_clearance_certificates
                    SET company_key = %s, company_name = %s, supplier_name = %s, supplier_name_ar = %s, supplier_vat = %s, supplier_crn = %s,
                        amount = %s, issue_date = %s, supplies_date = %s, payments_date = %s,
                        signatory = %s, status = 'Replaced', updated_at = NOW()
                    WHERE id = %s
                    RETURNING *
                    """,
                    (
                        comp["company_key"], comp["company_name_en"],
                        payload.supplier_name.strip(), (payload.supplier_name_ar or "").strip(),
                        (payload.supplier_vat or "").strip(), (payload.supplier_crn or "").strip(),
                        payload.amount.strip(), payload.issue_date, payload.supplies_date,
                        payload.payments_date, (payload.signatory or "").strip(), orig["id"],
                    ),
                )
                saved_row = cur.fetchone()
        else:
            seq = comp["next_seq"]
            doc_no = f"{comp['prefix']}-{seq}"
            cur.execute(
                "UPDATE vat_clearance_sequences SET next_seq = next_seq + 1 WHERE company_key = %s",
                (comp["company_key"],),
            )
            cur.execute(
                """
                INSERT INTO vat_clearance_certificates (
                    doc_no, company_key, company_name, supplier_name, supplier_name_ar, supplier_vat, supplier_crn,
                    amount, issue_date, supplies_date, payments_date, signatory, status
                ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, 'New')
                RETURNING *
                """,
                (
                    doc_no, comp["company_key"], comp["company_name_en"],
                    payload.supplier_name.strip(), (payload.supplier_name_ar or "").strip(),
                    (payload.supplier_vat or "").strip(), (payload.supplier_crn or "").strip(),
                    payload.amount.strip(), payload.issue_date, payload.supplies_date,
                    payload.payments_date, (payload.signatory or "").strip(),
                ),
            )
            saved_row = cur.fetchone()

        conn.commit()
        cur.close()
        return {"success": True, "record": saved_row, "doc_no": doc_no}
    except HTTPException:
        conn.rollback()
        raise
    except Exception as e:
        conn.rollback()
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        conn.close()


@router.delete("/records/{record_id}")
def delete_record(record_id: int, user=Depends(verify_jwt)):
    conn = get_db_connection()
    try:
        ensure_tables(conn)
        cur = conn.cursor()
        cur.execute("DELETE FROM vat_clearance_certificates WHERE id = %s RETURNING id", (record_id,))
        deleted = cur.fetchone()
        conn.commit()
        cur.close()
        if not deleted:
            raise HTTPException(status_code=404, detail="Record not found")
        return {"success": True}
    finally:
        conn.close()


class SignatoryPayload(BaseModel):
    name: str
    signature_data: str


class SealPayload(BaseModel):
    seal_url: str


@router.get("/signatories")
def list_signatories(user=Depends(verify_jwt)):
    conn = get_db_connection()
    try:
        cur = conn.cursor()
        cur.execute("SELECT id, name, signature_data FROM vat_clearance_signatories ORDER BY id ASC")
        rows = cur.fetchall()
        cur.close()
        return {"success": True, "signatories": rows}
    finally:
        conn.close()


@router.post("/signatories")
def add_signatory(payload: SignatoryPayload, user=Depends(verify_jwt)):
    if not payload.name.strip() or not payload.signature_data.strip():
        raise HTTPException(status_code=400, detail="Name and signature image are required")
    conn = get_db_connection()
    try:
        cur = conn.cursor()
        cur.execute(
            "INSERT INTO vat_clearance_signatories (name, signature_data) VALUES (%s, %s) RETURNING id, name, signature_data",
            (payload.name.strip(), payload.signature_data.strip()),
        )
        row = cur.fetchone()
        conn.commit()
        cur.close()
        return {"success": True, "signatory": row}
    finally:
        conn.close()


@router.delete("/signatories/{sig_id}")
def delete_signatory(sig_id: int, user=Depends(verify_jwt)):
    conn = get_db_connection()
    try:
        cur = conn.cursor()
        cur.execute("DELETE FROM vat_clearance_signatories WHERE id = %s", (sig_id,))
        conn.commit()
        cur.close()
        return {"success": True}
    finally:
        conn.close()


@router.put("/companies/{company_key}/seal")
def update_company_seal(company_key: str, payload: SealPayload, user=Depends(verify_jwt)):
    conn = get_db_connection()
    try:
        cur = conn.cursor()
        cur.execute(
            "UPDATE vat_clearance_sequences SET seal_url = %s WHERE company_key = %s RETURNING company_key, seal_url",
            (payload.seal_url.strip(), company_key),
        )
        row = cur.fetchone()
        conn.commit()
        cur.close()
        if not row:
            raise HTTPException(status_code=404, detail="Company not found")
        return {"success": True, "company": row}
    finally:
        conn.close()
