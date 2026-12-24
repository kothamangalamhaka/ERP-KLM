import hashlib
import hmac
import io
import os
from datetime import date, datetime, timedelta, timezone
from typing import List, Optional
import jwt
import openpyxl
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter
import psycopg2
from psycopg2.extras import RealDictCursor
from pydantic import BaseModel
from fastapi import APIRouter, Depends, Header, HTTPException
from fastapi.responses import Response

router = APIRouter(
    prefix="/py/manpower-db",
    tags=["Manpower Database"],
)

JWT_SECRET = os.getenv("JWT_SECRET")
if not JWT_SECRET or JWT_SECRET == "fallback_secret":
    raise RuntimeError("CRITICAL SECURITY ERROR: JWT_SECRET must be explicitly set in .env")
JWT_ALGO = "HS256"

DATE_FIELDS = (
    "work_start_date",
    "work_end_date",
    "iqama_exp",
    "licence_exp",
    "insurance_exp",
    "passport_expiry",
)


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
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Missing or invalid token")
    token = authorization.split(" ", 1)[1].strip()
    try:
        return jwt.decode(token, JWT_SECRET, algorithms=[JWT_ALGO])
    except Exception:
        raise HTTPException(status_code=401, detail="Invalid or expired session")


def clean_date(val: Optional[str]) -> Optional[date]:
    if not val:
        return None
    s = str(val).strip()[:10]
    try:
        return datetime.strptime(s, "%Y-%m-%d").date()
    except ValueError:
        return None


def get_username(user: dict) -> str:
    return str(user.get("username") or user.get("sub") or "user").strip()


def serialize_row(row: dict) -> dict:
    out = dict(row)
    for f in DATE_FIELDS:
        v = out.get(f)
        if isinstance(v, (date, datetime)):
            out[f] = v.strftime("%Y-%m-%d")
        elif v is None:
            out[f] = ""
    if out.get("locked_at") is not None:
        out["locked_at"] = out["locked_at"].isoformat()
    return out


class ManpowerRow(BaseModel):
    sn: Optional[int] = None
    work_start_date: Optional[str] = None
    category: Optional[str] = ""
    site: Optional[str] = ""
    company: Optional[str] = ""
    if_sub: Optional[str] = ""
    work_end_date: Optional[str] = None
    remarks: Optional[str] = ""
    client: Optional[str] = ""
    name: str
    mobile_no: Optional[str] = ""
    iqama: Optional[str] = ""
    iqama_exp: Optional[str] = None
    licence_exp: Optional[str] = None
    insurance_exp: Optional[str] = None
    passport_no: Optional[str] = ""
    passport_expiry: Optional[str] = None
    sponsor: Optional[str] = ""
    project_name: Optional[str] = ""
    field_co: Optional[str] = ""
    site_co: Optional[str] = ""


class BulkInsertPayload(BaseModel):
    rows: List[ManpowerRow]


@router.get("/records")
def get_records(user=Depends(verify_jwt)):
    conn = get_db_connection()
    try:
        cur = conn.cursor()
        cur.execute(
            """
            SELECT *,
                   CASE
                     WHEN locked_by IS NOT NULL AND locked_at > NOW() - INTERVAL '15 minutes'
                     THEN locked_by
                     ELSE NULL
                   END AS active_locked_by
            FROM manpowerdb
            ORDER BY sn ASC, id ASC
            """
        )
        rows = []
        for r in cur.fetchall():
            d = serialize_row(r)
            d["locked_by"] = d.pop("active_locked_by", None)
            rows.append(d)
        cur.execute("SELECT COALESCE(MAX(sn), 0) AS max_sn FROM manpowerdb")
        max_sn = cur.fetchone()["max_sn"]
        cur.close()
        return {"success": True, "records": rows, "next_sn": max_sn + 1, "current_user": get_username(user)}
    finally:
        conn.close()


@router.post("/bulk-add")
def bulk_add(payload: BulkInsertPayload, user=Depends(verify_jwt)):
    if not payload.rows:
        raise HTTPException(status_code=400, detail="No rows provided")
    conn = get_db_connection()
    try:
        cur = conn.cursor()
        cur.execute("SELECT COALESCE(MAX(sn), 0) AS max_sn FROM manpowerdb")
        next_sn = cur.fetchone()["max_sn"] + 1
        inserted = 0

        for r in payload.rows:
            if not (r.name or "").strip():
                continue
            sn_val = r.sn if (r.sn and r.sn > 0) else next_sn
            if sn_val >= next_sn:
                next_sn = sn_val + 1
            cur.execute(
                """
                INSERT INTO manpowerdb (
                    sn, work_start_date, category, site, company, if_sub,
                    work_end_date, remarks, client, name, mobile_no, iqama,
                    iqama_exp, licence_exp, insurance_exp, passport_no,
                    passport_expiry, sponsor, project_name, field_co, site_co
                ) VALUES (
                    %s, %s, %s, %s, %s, %s,
                    %s, %s, %s, %s, %s, %s,
                    %s, %s, %s, %s,
                    %s, %s, %s, %s, %s
                )
                """,
                (
                    sn_val,
                    clean_date(r.work_start_date),
                    (r.category or "").strip(),
                    (r.site or "").strip(),
                    (r.company or "").strip(),
                    (r.if_sub or "").strip(),
                    clean_date(r.work_end_date),
                    (r.remarks or "").strip(),
                    (r.client or "").strip(),
                    r.name.strip(),
                    (r.mobile_no or "").strip(),
                    (r.iqama or "").strip(),
                    clean_date(r.iqama_exp),
                    clean_date(r.licence_exp),
                    clean_date(r.insurance_exp),
                    (r.passport_no or "").strip(),
                    clean_date(r.passport_expiry),
                    (r.sponsor or "").strip(),
                    (r.project_name or "").strip(),
                    (r.field_co or "").strip(),
                    (r.site_co or "").strip(),
                ),
            )
            inserted += 1

        conn.commit()
        cur.close()
        return {"success": True, "inserted": inserted}
    except Exception as e:
        conn.rollback()
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        conn.close()


@router.post("/records/{record_id}/lock")
def lock_record(record_id: int, user=Depends(verify_jwt)):
    uname = get_username(user)
    conn = get_db_connection()
    try:
        cur = conn.cursor()
        cur.execute(
            """
            SELECT id,
                   CASE
                     WHEN locked_by IS NOT NULL AND locked_at > NOW() - INTERVAL '15 minutes'
                     THEN locked_by
                     ELSE NULL
                   END AS active_locked_by
            FROM manpowerdb WHERE id = %s FOR UPDATE
            """,
            (record_id,),
        )
        row = cur.fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Record not found")
        holder = row["active_locked_by"]
        if holder and holder != uname:
            conn.rollback()
            raise HTTPException(status_code=423, detail=f"Row is currently being edited by {holder}")
        cur.execute(
            "UPDATE manpowerdb SET locked_by = %s, locked_at = NOW() WHERE id = %s",
            (uname, record_id),
        )
        conn.commit()
        cur.close()
        return {"success": True, "locked_by": uname}
    finally:
        conn.close()


@router.post("/records/{record_id}/unlock")
def unlock_record(record_id: int, user=Depends(verify_jwt)):
    uname = get_username(user)
    conn = get_db_connection()
    try:
        cur = conn.cursor()
        cur.execute(
            "UPDATE manpowerdb SET locked_by = NULL, locked_at = NULL WHERE id = %s AND locked_by = %s",
            (record_id, uname),
        )
        conn.commit()
        cur.close()
        return {"success": True}
    finally:
        conn.close()


@router.put("/records/{record_id}")
def update_record(record_id: int, r: ManpowerRow, user=Depends(verify_jwt)):
    if not (r.name or "").strip():
        raise HTTPException(status_code=400, detail="Name is required")
    uname = get_username(user)
    conn = get_db_connection()
    try:
        cur = conn.cursor()
        cur.execute(
            """
            SELECT CASE
                     WHEN locked_by IS NOT NULL AND locked_at > NOW() - INTERVAL '15 minutes'
                     THEN locked_by
                     ELSE NULL
                   END AS active_locked_by
            FROM manpowerdb WHERE id = %s FOR UPDATE
            """,
            (record_id,),
        )
        chk = cur.fetchone()
        if not chk:
            raise HTTPException(status_code=404, detail="Record not found")
        if chk["active_locked_by"] and chk["active_locked_by"] != uname:
            raise HTTPException(status_code=423, detail=f"Row is locked by {chk['active_locked_by']}")

        cur.execute(
            """
            UPDATE manpowerdb SET
                sn = COALESCE(%s, sn),
                work_start_date = %s,
                category = %s,
                site = %s,
                company = %s,
                if_sub = %s,
                work_end_date = %s,
                remarks = %s,
                client = %s,
                name = %s,
                mobile_no = %s,
                iqama = %s,
                iqama_exp = %s,
                licence_exp = %s,
                insurance_exp = %s,
                passport_no = %s,
                passport_expiry = %s,
                sponsor = %s,
                project_name = %s,
                field_co = %s,
                site_co = %s,
                locked_by = NULL,
                locked_at = NULL,
                updated_at = NOW()
            WHERE id = %s
            RETURNING *
            """,
            (
                r.sn,
                clean_date(r.work_start_date),
                (r.category or "").strip(),
                (r.site or "").strip(),
                (r.company or "").strip(),
                (r.if_sub or "").strip(),
                clean_date(r.work_end_date),
                (r.remarks or "").strip(),
                (r.client or "").strip(),
                r.name.strip(),
                (r.mobile_no or "").strip(),
                (r.iqama or "").strip(),
                clean_date(r.iqama_exp),
                clean_date(r.licence_exp),
                clean_date(r.insurance_exp),
                (r.passport_no or "").strip(),
                clean_date(r.passport_expiry),
                (r.sponsor or "").strip(),
                (r.project_name or "").strip(),
                (r.field_co or "").strip(),
                (r.site_co or "").strip(),
                record_id,
            ),
        )
        row = cur.fetchone()
        conn.commit()
        cur.close()
        if not row:
            raise HTTPException(status_code=404, detail="Record not found")
        return {"success": True, "record": serialize_row(row)}
    finally:
        conn.close()


@router.delete("/records/{record_id}")
def delete_record(record_id: int, user=Depends(verify_jwt)):
    uname = get_username(user)
    conn = get_db_connection()
    try:
        cur = conn.cursor()
        cur.execute(
            """
            SELECT CASE
                     WHEN locked_by IS NOT NULL AND locked_at > NOW() - INTERVAL '15 minutes'
                     THEN locked_by
                     ELSE NULL
                   END AS active_locked_by
            FROM manpowerdb WHERE id = %s FOR UPDATE
            """,
            (record_id,),
        )
        chk = cur.fetchone()
        if not chk:
            raise HTTPException(status_code=404, detail="Record not found")
        if chk["active_locked_by"] and chk["active_locked_by"] != uname:
            raise HTTPException(status_code=423, detail=f"Row is locked by {chk['active_locked_by']}")

        cur.execute("DELETE FROM manpowerdb WHERE id = %s RETURNING id", (record_id,))
        cur.fetchone()
        conn.commit()
        cur.close()
        return {"success": True}
    finally:
        conn.close()


@router.get("/export-excel")
def export_excel(user=Depends(verify_jwt)):
    conn = get_db_connection()
    try:
        cur = conn.cursor()
        cur.execute("SELECT * FROM manpowerdb ORDER BY sn ASC, id ASC")
        rows = cur.fetchall()
        cur.close()
    finally:
        conn.close()

    wb = openpyxl.Workbook()
    header_fill = PatternFill("solid", fgColor="1D4ED8")
    header_font = Font(name="Calibri", size=11, bold=True, color="FFFFFF")
    sub_fill = PatternFill("solid", fgColor="DBEAFE")
    sub_font = Font(name="Calibri", size=11, bold=True, color="1E3A8A")
    thin = Side(border_style="thin", color="CBD5E1")
    border = Border(left=thin, right=thin, top=thin, bottom=thin)

    # Sheet 1: Short Summary
    ws_sum = wb.active
    ws_sum.title = "Summary"
    ws_sum.sheet_view.zoomScale = 80

    total_count = len(rows)
    active_count = sum(1 for r in rows if not r.get("work_end_date"))
    ended_count = total_count - active_count

    ws_sum["A1"] = "Manpower Database — Short Summary"
    ws_sum["A1"].font = Font(name="Calibri", size=14, bold=True, color="1E3A8A")

    kpi_headers = [("Metric", "Count"), ("Total Manpower", total_count), ("Active (No End Date)", active_count), ("Work Ended", ended_count)]
    for idx, (k, v) in enumerate(kpi_headers, start=3):
        c1 = ws_sum.cell(row=idx, column=1, value=k)
        c2 = ws_sum.cell(row=idx, column=2, value=v)
        c1.border = border
        c2.border = border
        if idx == 3:
            c1.fill = header_fill
            c2.fill = header_fill
            c1.font = header_font
            c2.font = header_font
        else:
            c1.font = Font(name="Calibri", size=11, bold=True)
            c2.alignment = Alignment(horizontal="right")

    def write_breakdown(title: str, field: str, start_col: int):
        counts = {}
        for r in rows:
            key = (r.get(field) or "Unspecified").strip() or "Unspecified"
            counts[key] = counts.get(key, 0) + 1
        ws_sum.cell(row=2, column=start_col, value=title).font = sub_font
        h1 = ws_sum.cell(row=3, column=start_col, value=title)
        h2 = ws_sum.cell(row=3, column=start_col + 1, value="Count")
        for h in (h1, h2):
            h.fill = header_fill
            h.font = header_font
            h.border = border
        r_idx = 4
        for k, v in sorted(counts.items(), key=lambda x: (-x[1], x[0])):
            c1 = ws_sum.cell(row=r_idx, column=start_col, value=k)
            c2 = ws_sum.cell(row=r_idx, column=start_col + 1, value=v)
            c1.border = border
            c2.border = border
            c2.alignment = Alignment(horizontal="right")
            r_idx += 1

    write_breakdown("Company", "company", 4)
    write_breakdown("Category", "category", 7)
    write_breakdown("Site", "site", 10)

    for col_idx in range(1, 12):
        col_letter = get_column_letter(col_idx)
        ws_sum.column_dimensions[col_letter].width = 24 if col_idx in (1, 4, 7, 10) else 14

    # Sheet 2: Full Manpower Table
    ws = wb.create_sheet(title="Manpower Database")
    ws.sheet_view.zoomScale = 80
    ws.freeze_panes = "A2"

    columns = [
        ("SN", "sn", False),
        ("Work Start Date", "work_start_date", True),
        ("Category", "category", False),
        ("Site", "site", False),
        ("Company", "company", False),
        ("If Sub", "if_sub", False),
        ("Work End Date", "work_end_date", True),
        ("Remarks", "remarks", False),
        ("Client", "client", False),
        ("Name", "name", False),
        ("Mobile No", "mobile_no", False),
        ("IQAMA", "iqama", False),
        ("Iqama Exp", "iqama_exp", True),
        ("Licence Exp", "licence_exp", True),
        ("Insurance Exp.", "insurance_exp", True),
        ("Passport No", "passport_no", False),
        ("Expiry", "passport_expiry", True),
        ("Sponsor", "sponsor", False),
        ("Project Name", "project_name", False),
        ("Field Co", "field_co", False),
        ("Site Co", "site_co", False),
    ]

    for c_idx, (title, _, _) in enumerate(columns, start=1):
        cell = ws.cell(row=1, column=c_idx, value=title)
        cell.fill = header_fill
        cell.font = header_font
        cell.alignment = Alignment(horizontal="center", vertical="center")
        cell.border = border
    ws.row_dimensions[1].height = 24

    for r_idx, row in enumerate(rows, start=2):
        for c_idx, (_, key, is_dt) in enumerate(columns, start=1):
            val = row.get(key)
            if is_dt:
                dt_val = val if isinstance(val, date) else clean_date(val)
                cell = ws.cell(row=r_idx, column=c_idx, value=dt_val)
                if dt_val is not None:
                    cell.number_format = "yyyy-mm-dd"
                cell.alignment = Alignment(horizontal="center")
            else:
                cell = ws.cell(row=r_idx, column=c_idx, value=val if val not in (None, "") else "")
            cell.border = border

    last_row = max(2, len(rows) + 1)
    ws.auto_filter.ref = f"A1:{get_column_letter(len(columns))}{last_row}"

    for c_idx, (title, _, is_dt) in enumerate(columns, start=1):
        col_letter = get_column_letter(c_idx)
        max_len = len(title)
        for r in range(2, last_row + 1):
            v = ws.cell(row=r, column=c_idx).value
            if v is not None:
                max_len = max(max_len, len(str(v)))
        ws.column_dimensions[col_letter].width = max(14 if is_dt else 12, min(max_len + 4, 34))

    buf = io.BytesIO()
    wb.save(buf)
    buf.seek(0)
    return Response(
        content=buf.getvalue(),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": 'attachment; filename="Manpower_Database.xlsx"'},
    )


def hash_password(password: str) -> str:
    salt = os.urandom(16).hex()
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), bytes.fromhex(salt), 100000).hex()
    return f"{salt}${dk}"


def verify_password(password: str, stored: str) -> bool:
    try:
        salt, dk_hex = stored.split("$", 1)
        check = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), bytes.fromhex(salt), 100000).hex()
        return hmac.compare_digest(check, dk_hex)
    except Exception:
        return False


def require_super_admin(user=Depends(verify_jwt)):
    role = str(user.get("role") or "").strip().lower().replace("_", "").replace("-", "").replace(" ", "")
    if role not in ("admin", "superadmin"):
        raise HTTPException(status_code=403, detail="Super Admin access required")
    return user


class AuthPayload(BaseModel):
    username: str
    password: str


class AdminUserActionPayload(BaseModel):
    id: int
    status: Optional[str] = None


@router.post("/auth/signup")
def manpower_signup(payload: AuthPayload):
    uname = payload.username.strip()
    if not uname or len(payload.password) < 4:
        raise HTTPException(status_code=400, detail="Valid username and password (min 4 chars) required")
    conn = get_db_connection()
    try:
        cur = conn.cursor()
        cur.execute("SELECT id FROM manpower_db_users WHERE LOWER(username) = LOWER(%s)", (uname,))
        if cur.fetchone():
            raise HTTPException(status_code=400, detail="Username already exists")
        cur.execute(
            "INSERT INTO manpower_db_users (username, password_hash, role, status) VALUES (%s, %s, 'user', 'pending')",
            (uname, hash_password(payload.password)),
        )
        conn.commit()
        cur.close()
        return {"success": True, "message": "Registered! Waiting for Super Admin approval."}
    finally:
        conn.close()


@router.post("/auth/login")
def manpower_login(payload: AuthPayload):
    uname = payload.username.strip()
    conn = get_db_connection()
    try:
        cur = conn.cursor()
        cur.execute(
            "SELECT id, username, password_hash, role, status FROM manpower_db_users WHERE LOWER(username) = LOWER(%s)",
            (uname,),
        )
        u = cur.fetchone()
        cur.close()
        if not u or not verify_password(payload.password, u["password_hash"]):
            raise HTTPException(status_code=401, detail="Invalid username or password")
        if str(u["status"]).lower() != "approved":
            raise HTTPException(status_code=403, detail="Account is pending or rejected by Super Admin")

        exp = datetime.now(timezone.utc) + timedelta(hours=12)
        token = jwt.encode(
            {"module": "manpower_db", "id": u["id"], "username": u["username"], "role": u["role"], "exp": exp},
            JWT_SECRET,
            algorithm=JWT_ALGO,
        )
        return {
            "success": True,
            "token": token,
            "user": {"id": u["id"], "username": u["username"], "role": u["role"], "status": u["status"]},
        }
    finally:
        conn.close()


@router.get("/admin/all-users")
def admin_all_users(user=Depends(require_super_admin)):
    conn = get_db_connection()
    try:
        cur = conn.cursor()
        cur.execute("SELECT id, username, role, status FROM manpower_db_users ORDER BY id ASC")
        rows = cur.fetchall()
        cur.close()
        return rows
    finally:
        conn.close()


@router.post("/admin/update-status")
def admin_update_status(payload: AdminUserActionPayload, user=Depends(require_super_admin)):
    if payload.status not in ("approved", "rejected", "pending"):
        raise HTTPException(status_code=400, detail="Invalid status")
    conn = get_db_connection()
    try:
        cur = conn.cursor()
        cur.execute("UPDATE manpower_db_users SET status = %s WHERE id = %s", (payload.status, payload.id))
        conn.commit()
        cur.close()
        return {"success": True}
    finally:
        conn.close()


@router.post("/admin/make-super-admin")
def admin_make_super(payload: AdminUserActionPayload, user=Depends(require_super_admin)):
    conn = get_db_connection()
    try:
        cur = conn.cursor()
        cur.execute("UPDATE manpower_db_users SET role = 'super_admin' WHERE id = %s", (payload.id,))
        conn.commit()
        cur.close()
        return {"success": True}
    finally:
        conn.close()


@router.post("/admin/demote-user")
def admin_demote_user(payload: AdminUserActionPayload, user=Depends(require_super_admin)):
    conn = get_db_connection()
    try:
        cur = conn.cursor()
        cur.execute("UPDATE manpower_db_users SET role = 'user' WHERE id = %s", (payload.id,))
        conn.commit()
        cur.close()
        return {"success": True}
    finally:
        conn.close()


@router.delete("/admin/delete-user/{user_id}")
def admin_delete_user(user_id: int, user=Depends(require_super_admin)):
    conn = get_db_connection()
    try:
        cur = conn.cursor()
        cur.execute("DELETE FROM manpower_db_users WHERE id = %s", (user_id,))
        conn.commit()
        cur.close()
        return {"success": True}
    finally:
        conn.close()