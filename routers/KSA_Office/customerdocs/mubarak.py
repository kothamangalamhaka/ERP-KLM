import os
import io
import re
import base64
import hashlib
import hmac
import secrets
from datetime import datetime, date, timedelta
from typing import Optional
import jwt
import psycopg2
from psycopg2.extras import RealDictCursor
from pydantic import BaseModel
from fastapi import APIRouter, HTTPException, Query, Header, Depends
from fastapi.responses import Response
import openpyxl
from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.datavalidation import DataValidation

router = APIRouter(
    prefix="/py/mubarak-vat-customers",
    tags=["Mubarak VAT Customers Verification"],
)

JWT_SECRET = os.getenv("JWT_SECRET")
if not JWT_SECRET or JWT_SECRET == "fallback_secret":
    raise RuntimeError("CRITICAL SECURITY ERROR: JWT_SECRET must be explicitly set in .env")
JWT_ALGO = "HS256"

PUBLIC_ROOT = "/home/fefei/ERP_System/public"

DOC_COL_MAP = {
    "agreement": ("agth_doc", "Agath"),
    "rfq": ("rfq_doc", "RFQ"),
    "po": ("po_doc", "PO"),
    "conf_letter": ("vat_conf_doc", "VAT Conf"),
    "last": ("final_conf_doc", "Final Conf"),
}


def _sanitize_name(val: str) -> str:
    cleaned = re.sub(r"[^a-zA-Z0-9_\- ]", "", str(val or "")).strip()
    return cleaned.replace(" ", "_") or "Unknown"


def _check_public_file_exists(rel_url: Optional[str]) -> Optional[str]:
    if not rel_url or not str(rel_url).strip():
        return None
    clean_rel = str(rel_url).strip().lstrip("/")
    full_path = os.path.join(PUBLIC_ROOT, clean_rel)
    return rel_url if os.path.exists(full_path) else None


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
    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor(cursor_factory=RealDictCursor)
        cur.execute(
            "SELECT id, username, full_name, role, is_verified FROM mubarak_vat_users WHERE id = %s",
            (payload.get("user_id"),),
        )
        user = cur.fetchone()
        if not user or not user["is_verified"]:
            raise HTTPException(status_code=403, detail="Account not verified by Admin.")
        return user
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()


def require_admin(user: dict = Depends(get_current_user)):
    if user.get("role") != "super_admin":
        raise HTTPException(status_code=403, detail="Super Admin access required.")
    return user


def require_mubarak_editor(user: dict = Depends(get_current_user)):
    if user.get("role") not in ("admin", "super_admin"):
        raise HTTPException(status_code=403, detail="Admin access required to edit.")
    return user


class SignupPayload(BaseModel):
    username: str
    full_name: Optional[str] = ""
    password: str


class LoginPayload(BaseModel):
    username: str
    password: str


class VerifyUserPayload(BaseModel):
    user_id: int
    is_verified: bool


class UpdateRolePayload(BaseModel):
    user_id: int
    role: str


class VerificationPayload(BaseModel):
    section_key: str
    payment_status: str = "Pending"
    final_status: str
    notes: Optional[str] = ""


class DocUploadPayload(BaseModel):
    section_key: str
    owner_key: str
    company_key: str
    site_key: str
    section_num: int = 1
    doc_type: str
    file_name: str
    file_base64: str


class DocDeletePayload(BaseModel):
    section_key: str
    doc_type: str


def _get_field(data: dict, aliases: list) -> str:
    if not isinstance(data, dict):
        return ""
    for a in aliases:
        if data.get(a) is not None and str(data.get(a)).strip() != "":
            return str(data.get(a)).strip()
    norm = {x.replace(" ", "").upper() for x in aliases}
    for k, v in data.items():
        if k.replace(" ", "").upper() in norm and v is not None and str(v).strip() != "":
            return str(v).strip()
    return ""


def _parse_mdb_date(raw: str) -> Optional[date]:
    s = str(raw or "").strip()
    if not s:
        return None
    for fmt in ("%d-%b-%Y", "%Y-%m-%d", "%d/%m/%Y", "%d-%m-%Y", "%d/%b/%Y"):
        try:
            return datetime.strptime(s, fmt).date()
        except ValueError:
            pass
    return None


def _split_site_sections(items: list) -> list:
    if len(items) <= 1:
        return [items]
    dated = []
    undated = []
    for it in items:
        s_dt = _parse_mdb_date(it["work_start"])
        e_dt = _parse_mdb_date(it["last_working"]) if it["last_working"] else date.max
        if s_dt is None:
            undated.append(it)
        else:
            dated.append({**it, "_s": s_dt, "_e": e_dt or date.max})
    if not dated:
        return [items]
    dated.sort(key=lambda x: (x["_s"], x["_e"]))
    sections = []
    cur_sec = [dated[0]]
    max_end = dated[0]["_e"]
    for it in dated[1:]:
        if max_end != date.max and it["_s"] > max_end:
            sections.append(cur_sec)
            cur_sec = [it]
            max_end = it["_e"]
        else:
            cur_sec.append(it)
            if it["_e"] > max_end:
                max_end = it["_e"]
    sections.append(cur_sec)
    if undated:
        sections[-1].extend(undated)
    return sections


def _fetch_filtered_records(start_date: str, end_date: str, search: str = ""):
    s_filter = datetime.strptime(start_date, "%Y-%m-%d").date()
    e_filter = datetime.strptime(end_date, "%Y-%m-%d").date()

    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor(cursor_factory=RealDictCursor)

        cur.execute("""
            SELECT id, sn, plate_number, site, record_data
            FROM erp_records
            WHERE deleted_at IS NULL
            ORDER BY sn ASC
        """)
        mdb_rows = cur.fetchall()

        cur.execute("SELECT owner_key, vendor_num FROM customer_directory_owners")
        owner_rows = cur.fetchall()
        vendor_num_map = {r["owner_key"]: r["vendor_num"] for r in owner_rows if r.get("vendor_num")}
        max_vnum = max(vendor_num_map.values(), default=0)

        cur.execute("""
            SELECT section_key, agth_doc, rfq_doc, po_doc, vat_conf_doc, final_conf_doc
            FROM customer_directory_sections
        """)
        sec_doc_map = {r["section_key"]: r for r in cur.fetchall()}

        cur.execute("""
            SELECT section_key, payment_status, final_status, notes,
                   to_char(updated_at, 'YYYY-MM-DD HH24:MI') AS updated_at
            FROM mubarak_vat_verification
            WHERE section_key IS NOT NULL
        """)
        ver_map = {r["section_key"]: r for r in cur.fetchall()}

        cur.execute("""
            SELECT section_key, changed_by, action_summary,
                   to_char(created_at, 'YYYY-MM-DD HH24:MI') AS created_at
            FROM mubarak_vat_audit_log
            WHERE section_key IS NOT NULL
            ORDER BY id DESC
        """)
        audit_map = {}
        for a in cur.fetchall():
            audit_map.setdefault(a["section_key"], []).append({
                "changed_by": a["changed_by"],
                "action_summary": a["action_summary"],
                "created_at": a["created_at"],
            })

        owners = {}
        for rec in mdb_rows:
            d = rec.get("record_data") or {}
            owner = _get_field(d, ["OWNER NAME", "OWNER"]) or "(No Owner)"
            owner_key = " ".join(owner.split()).upper()
            company = _get_field(d, ["COMPANY"]) or "-"
            site = _get_field(d, ["SITE", "SITE NAME"]) or rec.get("site") or "(No Site)"
            plate = _get_field(d, ["PLATE NUMBER", "PLATE NO"]) or rec.get("plate_number") or ""
            work_start = _get_field(d, ["WORK START"])
            last_working = _get_field(d, ["LAST WORKING DAY"])
            raw_vat = _get_field(d, ["VAT BILL OR NOT", "VAT BILL STATUS"]).upper()
            vat_cat = raw_vat if raw_vat in ("YES", "NO", "PARTIAL") else "BLANK"
            vat_no = _get_field(d, ["VAT No", "VAT NO"])
            cr_no = _get_field(d, ["CRN", "CR NO"])

            o_entry = owners.setdefault(owner_key, {
                "owner_key": owner_key,
                "owner": owner,
                "vat_no": vat_no,
                "cr_no": cr_no,
                "vat_set": set(),
                "sites": {},
            })
            if not o_entry["vat_no"] and vat_no:
                o_entry["vat_no"] = vat_no
            if not o_entry["cr_no"] and cr_no:
                o_entry["cr_no"] = cr_no
            o_entry["vat_set"].add(vat_cat)

            s_key = (company.upper(), site.upper())
            s_entry = o_entry["sites"].setdefault(s_key, {
                "company": company,
                "company_key": company.upper(),
                "site": site,
                "site_key": site.upper(),
                "items": [],
            })
            s_entry["items"].append({
                "plate": plate.strip(),
                "work_start": work_start,
                "last_working": last_working,
            })

        pad_len = max(2, len(str(max(max_vnum, len(owners), 1))))
        valid_payments = ("Paid", "Pending", "Partially Paid", "Not Paid")
        q = (search or "").strip().lower()
        results = []

        for owner_key in sorted(owners.keys(), key=lambda k: owners[k]["owner"].lower()):
            o = owners[owner_key]
            vset = o["vat_set"]
            if len(vset) == 1:
                overall_vat = next(iter(vset))
            elif "PARTIAL" in vset or ("YES" in vset and "NO" in vset):
                overall_vat = "PARTIAL"
            elif "YES" in vset:
                overall_vat = "YES"
            elif "NO" in vset:
                overall_vat = "NO"
            else:
                overall_vat = "BLANK"

            is_vat_label = {"YES": "Yes", "NO": "No", "PARTIAL": "Partial"}.get(overall_vat, "")
            ctype = "non_vat" if overall_vat == "NO" else "vat"
            vnum = vendor_num_map.get(owner_key)
            vcode = f"VDN{str(vnum).zfill(pad_len)}" if vnum else ""

            sorted_sites = sorted(o["sites"].values(), key=lambda x: (x["company"].lower(), x["site"].lower()))
            for site_obj in sorted_sites:
                sec_list = _split_site_sections(site_obj["items"])
                for sec_idx, sec_items in enumerate(sec_list, start=1):
                    sec_key = f"{owner_key}||{site_obj['company_key']}||{site_obj['site_key']}||{sec_idx}"
                    start_dt = _parse_mdb_date(sec_items[0]["work_start"])
                    has_running = any(not it["last_working"] for it in sec_items)
                    end_dt = None
                    if not has_running:
                        end_dates = [_parse_mdb_date(it["last_working"]) for it in sec_items if _parse_mdb_date(it["last_working"])]
                        end_dt = max(end_dates) if end_dates else None

                    if start_dt and start_dt > e_filter:
                        continue
                    if end_dt and end_dt < s_filter:
                        continue

                    s_docs = sec_doc_map.get(sec_key) or {}
                    v_info = ver_map.get(sec_key) or {}
                    pay_stat = v_info.get("payment_status") if v_info.get("payment_status") in valid_payments else "Pending"
                    final_ver = "Verified" if v_info.get("final_status") == "Verified" else "Not Verified"
                    plates = list(dict.fromkeys([it["plate"] for it in sec_items if it["plate"]]))
                    site_disp = f"{sec_idx}. {site_obj['site']}" if sec_idx > 1 else site_obj["site"]

                    item = {
                        "sn": len(results) + 1,
                        "section_key": sec_key,
                        "owner_key": owner_key,
                        "company_key": site_obj["company_key"],
                        "site_key": site_obj["site_key"],
                        "section_num": sec_idx,
                        "customer_type": ctype,
                        "is_vat": is_vat_label,
                        "record_id": len(results) + 1,
                        "customer_code": vcode,
                        "customer_name": o["owner"],
                        "vat_no": "" if overall_vat == "NO" else o["vat_no"],
                        "cr_no": "" if overall_vat == "NO" else o["cr_no"],
                        "site": site_disp,
                        "company": site_obj["company"],
                        "start_period": start_dt.strftime("%Y-%m-%d") if start_dt else "",
                        "end_period": "Running" if has_running or not end_dt else end_dt.strftime("%Y-%m-%d"),
                        "status": "Active" if has_running else "Released",
                        "agreement_doc": _check_public_file_exists(s_docs.get("agth_doc")),
                        "rfq_doc": _check_public_file_exists(s_docs.get("rfq_doc")),
                        "po_doc": _check_public_file_exists(s_docs.get("po_doc")),
                        "conf_letter_doc": _check_public_file_exists(s_docs.get("vat_conf_doc")),
                        "last_doc": _check_public_file_exists(s_docs.get("final_conf_doc")),
                        "payment_status": pay_stat,
                        "final_status": final_ver,
                        "notes": (v_info.get("notes") or "").strip(),
                        "plate_nos": plates,
                        "updated_at": v_info.get("updated_at") or "",
                        "audit_trail": audit_map.get(sec_key, []),
                    }

                    if q:
                        haystack = " ".join([
                            item["customer_code"], item["customer_name"], item["is_vat"],
                            item["vat_no"], item["cr_no"], item["site"], item["company"],
                            item["status"], item["payment_status"], item["final_status"],
                            item["notes"], " ".join(plates),
                        ]).lower()
                        if q not in haystack:
                            continue
                    results.append(item)

        for i, item in enumerate(results, start=1):
            item["sn"] = i
        return results
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()


@router.post("/auth/signup")
def signup_user(payload: SignupPayload):
    uname = (payload.username or "").strip().lower()
    fname = (payload.full_name or "").strip() or uname
    pwd = payload.password or ""
    if len(uname) < 2:
        raise HTTPException(status_code=400, detail="Username must be at least 2 characters.")
    if len(pwd) < 4:
        raise HTTPException(status_code=400, detail="Password must be at least 4 characters.")

    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor(cursor_factory=RealDictCursor)
        cur.execute("SELECT id FROM mubarak_vat_users WHERE LOWER(username) = %s", (uname,))
        if cur.fetchone():
            raise HTTPException(status_code=400, detail="Username already exists.")

        pwd_hash = _hash_password(pwd)
        cur.execute(
            """
            INSERT INTO mubarak_vat_users (username, full_name, password_hash, role, is_verified)
            VALUES (%s, %s, %s, 'user', FALSE)
            RETURNING id, username, full_name, role, is_verified
            """,
            (uname, fname, pwd_hash),
        )
        created = cur.fetchone()
        conn.commit()
        return {
            "status": "success",
            "message": "Signup successful. Waiting for Admin verification.",
            "user": created,
        }
    except HTTPException:
        if conn:
            conn.rollback()
        raise
    except Exception as e:
        if conn:
            conn.rollback()
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()


@router.post("/auth/login")
def login_user(payload: LoginPayload):
    uname = (payload.username or "").strip().lower()
    pwd = payload.password or ""
    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor(cursor_factory=RealDictCursor)
        cur.execute(
            "SELECT id, username, full_name, password_hash, role, is_verified FROM mubarak_vat_users WHERE LOWER(username) = %s",
            (uname,),
        )
        user = cur.fetchone()
        if not user or not _verify_password(pwd, user["password_hash"]):
            raise HTTPException(status_code=401, detail="Invalid username or password.")
        if not user["is_verified"]:
            raise HTTPException(status_code=403, detail="Account pending Admin verification.")

        token = jwt.encode(
            {
                "user_id": user["id"],
                "username": user["username"],
                "role": user["role"],
                "module": "mubarak_vat",
                "exp": datetime.utcnow() + timedelta(hours=24),
            },
            JWT_SECRET,
            algorithm=JWT_ALGO,
        )
        return {
            "status": "success",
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
    return {"status": "success", "user": user}


@router.get("/admin/users")
def list_users(admin: dict = Depends(require_admin)):
    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor(cursor_factory=RealDictCursor)
        cur.execute(
            """
            SELECT
                id, username, full_name, role, is_verified,
                to_char(created_at, 'YYYY-MM-DD HH24:MI') AS created_at
            FROM mubarak_vat_users
            ORDER BY id ASC
            """
        )
        return {"status": "success", "users": cur.fetchall()}
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()


@router.post("/admin/verify-user")
def verify_user(payload: VerifyUserPayload, admin: dict = Depends(require_admin)):
    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor(cursor_factory=RealDictCursor)
        cur.execute("SELECT id, role FROM mubarak_vat_users WHERE id = %s", (payload.user_id,))
        target = cur.fetchone()
        if not target:
            raise HTTPException(status_code=404, detail="User not found.")
        if target["role"] == "super_admin" and not payload.is_verified:
            raise HTTPException(status_code=400, detail="Cannot revoke Super Admin.")

        cur.execute(
            "UPDATE mubarak_vat_users SET is_verified = %s WHERE id = %s RETURNING id, username, role, is_verified",
            (payload.is_verified, payload.user_id),
        )
        updated = cur.fetchone()
        conn.commit()
        return {"status": "success", "user": updated}
    except HTTPException:
        if conn:
            conn.rollback()
        raise
    except Exception as e:
        if conn:
            conn.rollback()
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()


@router.post("/admin/update-role")
def update_user_role(payload: UpdateRolePayload, admin: dict = Depends(require_admin)):
    if admin.get("role") != "super_admin":
        raise HTTPException(status_code=403, detail="Only Super Admin can change roles.")
    if payload.role not in ("user", "editor", "admin", "super_admin"):
        raise HTTPException(status_code=400, detail="Invalid role.")

    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor(cursor_factory=RealDictCursor)
        cur.execute("SELECT id, role FROM mubarak_vat_users WHERE id = %s", (payload.user_id,))
        target = cur.fetchone()
        if not target:
            raise HTTPException(status_code=404, detail="User not found.")
        if target["id"] == admin["id"] and payload.role != "super_admin":
            raise HTTPException(status_code=400, detail="Cannot demote your own Super Admin role.")

        cur.execute(
            "UPDATE mubarak_vat_users SET role = %s WHERE id = %s RETURNING id, username, role, is_verified",
            (payload.role, payload.user_id),
        )
        updated = cur.fetchone()
        conn.commit()
        return {"status": "success", "user": updated}
    except HTTPException:
        if conn:
            conn.rollback()
        raise
    except Exception as e:
        if conn:
            conn.rollback()
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()


@router.get("/records")
def get_mubarak_vat_records(
    start_date: str = Query(default="2025-06-01"),
    end_date: Optional[str] = Query(default=None),
    search: str = Query(default=""),
    user: dict = Depends(get_current_user),
):
    resolved_end = end_date or date.today().strftime("%Y-%m-%d")
    try:
        datetime.strptime(start_date, "%Y-%m-%d")
        datetime.strptime(resolved_end, "%Y-%m-%d")
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid date format. Use YYYY-MM-DD.")

    if start_date > resolved_end:
        raise HTTPException(status_code=400, detail="Start period cannot be after End period.")

    try:
        records = _fetch_filtered_records(start_date, resolved_end, search)
        return {
            "status": "success",
            "start_date": start_date,
            "end_date": resolved_end,
            "count": len(records),
            "records": records,
        }
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/save-verification")
def save_verification(payload: VerificationPayload, user: dict = Depends(require_mubarak_editor)):
    sec_key = (payload.section_key or "").strip().upper()
    if not sec_key:
        raise HTTPException(status_code=400, detail="section_key is required.")

    payment_clean = (payload.payment_status or "Pending").strip()
    if payment_clean not in ("Paid", "Pending", "Partially Paid", "Not Paid"):
        raise HTTPException(status_code=400, detail="Invalid Payment Status.")

    status_clean = (payload.final_status or "").strip()
    if status_clean not in ("Verified", "Not Verified"):
        raise HTTPException(status_code=400, detail="Final Verification must be 'Verified' or 'Not Verified'.")

    notes_clean = (payload.notes or "").strip()
    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor(cursor_factory=RealDictCursor)

        cur.execute(
            "SELECT payment_status, final_status, notes FROM mubarak_vat_verification WHERE section_key = %s",
            (sec_key,),
        )
        prev = cur.fetchone()
        prev_payment = (prev.get("payment_status") or "Pending") if prev else "Pending"
        prev_status = ("Verified" if prev["final_status"] == "Verified" else "Not Verified") if prev else "Not Verified"
        prev_notes = (prev["notes"] or "").strip() if prev else ""

        changes = []
        if prev_payment != payment_clean:
            changes.append(f"Payment: {prev_payment} -> {payment_clean}")
        if prev_status != status_clean:
            changes.append(f"Verification: {prev_status} -> {status_clean}")
        if prev_notes != notes_clean:
            changes.append(f"Notes: '{prev_notes}' -> '{notes_clean}'")

        cur.execute(
            """
            INSERT INTO mubarak_vat_verification (customer_type, record_id, section_key, payment_status, final_status, notes, updated_at)
            VALUES ('dir', 0, %s, %s, %s, %s, CURRENT_TIMESTAMP)
            ON CONFLICT (section_key) WHERE section_key IS NOT NULL
            DO UPDATE SET
                payment_status = EXCLUDED.payment_status,
                final_status = EXCLUDED.final_status,
                notes = EXCLUDED.notes,
                updated_at = CURRENT_TIMESTAMP
            RETURNING section_key, payment_status, final_status, notes, to_char(updated_at, 'YYYY-MM-DD HH24:MI') AS updated_at
            """,
            (sec_key, payment_clean, status_clean, notes_clean),
        )
        saved = cur.fetchone()

        if changes:
            summary = " | ".join(changes)
            cur.execute(
                """
                INSERT INTO mubarak_vat_audit_log (customer_type, record_id, section_key, changed_by, action_summary, created_at)
                VALUES ('dir', 0, %s, %s, %s, CURRENT_TIMESTAMP)
                """,
                (sec_key, user["username"], summary),
            )

        cur.execute(
            """
            SELECT changed_by, action_summary, to_char(created_at, 'YYYY-MM-DD HH24:MI') AS created_at
            FROM mubarak_vat_audit_log
            WHERE section_key = %s
            ORDER BY id DESC
            """,
            (sec_key,),
        )
        audit_trail = cur.fetchall()
        conn.commit()
        return {"status": "success", "data": saved, "audit_trail": audit_trail}
    except Exception as e:
        if conn:
            conn.rollback()
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()


@router.post("/upload-doc")
def upload_mubarak_doc(payload: DocUploadPayload, user: dict = Depends(require_mubarak_editor)):
    from routers.KSA_Office.customerdocs.Customer_directory import bump_sync_version

    sec_key = (payload.section_key or "").strip().upper()
    if not sec_key:
        raise HTTPException(status_code=400, detail="section_key is required.")
    dtype = (payload.doc_type or "").lower()
    doc_info = DOC_COL_MAP.get(dtype)
    if not doc_info:
        raise HTTPException(status_code=400, detail="Invalid document type.")
    col_name, doc_label = doc_info

    ext = os.path.splitext(payload.file_name)[1].lower()
    if ext not in (".png", ".jpg", ".jpeg", ".pdf", ".webp"):
        raise HTTPException(status_code=400, detail="Only PNG, JPG, WEBP, PDF allowed.")

    sec_slug = _sanitize_name(sec_key)[:80]
    sec_dir = os.path.join(PUBLIC_ROOT, "uploads", "Customer_Docs", "Directory_Docs", "sections", sec_slug)
    os.makedirs(sec_dir, exist_ok=True)
    ts = datetime.now().strftime("%Y%m%d%H%M%S")
    saved_filename = f"{dtype}_{ts}{ext}"
    dest_path = os.path.join(sec_dir, saved_filename)
    rel_url = f"/uploads/Customer_Docs/Directory_Docs/sections/{sec_slug}/{saved_filename}"

    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor(cursor_factory=RealDictCursor)
        cur.execute(f"SELECT {col_name} AS existing_url FROM customer_directory_sections WHERE section_key = %s", (sec_key,))
        old_rec = cur.fetchone()
        old_url = old_rec.get("existing_url") if old_rec else None
        is_replace = bool(old_url)
        if old_url:
            old_path = os.path.realpath(os.path.join(PUBLIC_ROOT, str(old_url).lstrip("/")))
            allowed_root = os.path.realpath(os.path.join(PUBLIC_ROOT, "uploads", "Customer_Docs"))
            if old_path.startswith(allowed_root + os.sep) and os.path.isfile(old_path):
                try:
                    os.remove(old_path)
                except Exception:
                    pass

        raw_b64 = payload.file_base64.split(",", 1)[1] if "," in payload.file_base64 else payload.file_base64
        file_bytes = base64.b64decode(raw_b64)
        with open(dest_path, "wb") as f:
            f.write(file_bytes)

        cur.execute(
            f"""
            INSERT INTO customer_directory_sections
                (section_key, owner_key, company_key, site_key, section_num, {col_name}, updated_by, updated_at)
            VALUES (%s, %s, %s, %s, %s, %s, %s, NOW())
            ON CONFLICT (section_key) DO UPDATE SET
                {col_name} = EXCLUDED.{col_name},
                updated_by = EXCLUDED.updated_by,
                updated_at = NOW()
            """,
            (sec_key, payload.owner_key.strip().upper(), payload.company_key.strip().upper(), payload.site_key.strip().upper(), payload.section_num, rel_url, user["username"]),
        )

        action_text = f"Doc Replaced: {doc_label}" if is_replace else f"Doc Uploaded: {doc_label}"
        cur.execute(
            "INSERT INTO mubarak_vat_audit_log (customer_type, record_id, section_key, changed_by, action_summary, created_at) VALUES ('dir', 0, %s, %s, %s, CURRENT_TIMESTAMP)",
            (sec_key, user["username"], action_text),
        )
        cur.execute(
            "SELECT changed_by, action_summary, to_char(created_at, 'YYYY-MM-DD HH24:MI') AS created_at FROM mubarak_vat_audit_log WHERE section_key = %s ORDER BY id DESC",
            (sec_key,),
        )
        audit_trail = cur.fetchall()
        conn.commit()
        bump_sync_version()
        resp_col = {"agreement": "agreement_doc", "rfq": "rfq_doc", "po": "po_doc", "conf_letter": "conf_letter_doc", "last": "last_doc"}[dtype]
        return {"status": "success", "file_url": rel_url, "col_name": resp_col, "audit_trail": audit_trail}
    except HTTPException:
        if conn:
            conn.rollback()
        raise
    except Exception as e:
        if conn:
            conn.rollback()
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()


@router.post("/delete-doc")
def delete_mubarak_doc(payload: DocDeletePayload, user: dict = Depends(require_mubarak_editor)):
    from routers.KSA_Office.customerdocs.Customer_directory import bump_sync_version

    sec_key = (payload.section_key or "").strip().upper()
    if not sec_key:
        raise HTTPException(status_code=400, detail="section_key is required.")
    dtype = (payload.doc_type or "").lower()
    doc_info = DOC_COL_MAP.get(dtype)
    if not doc_info:
        raise HTTPException(status_code=400, detail="Invalid document type.")
    col_name, doc_label = doc_info

    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor(cursor_factory=RealDictCursor)
        cur.execute(f"SELECT {col_name} AS existing_url FROM customer_directory_sections WHERE section_key = %s", (sec_key,))
        rec = cur.fetchone()
        if rec and rec.get("existing_url"):
            old_path = os.path.realpath(os.path.join(PUBLIC_ROOT, str(rec["existing_url"]).lstrip("/")))
            allowed_root = os.path.realpath(os.path.join(PUBLIC_ROOT, "uploads", "Customer_Docs"))
            if old_path.startswith(allowed_root + os.sep) and os.path.isfile(old_path):
                try:
                    os.remove(old_path)
                except Exception:
                    pass

        cur.execute(
            f"UPDATE customer_directory_sections SET {col_name} = NULL, updated_by = %s, updated_at = NOW() WHERE section_key = %s",
            (user["username"], sec_key),
        )
        cur.execute(
            "INSERT INTO mubarak_vat_audit_log (customer_type, record_id, section_key, changed_by, action_summary, created_at) VALUES ('dir', 0, %s, %s, %s, CURRENT_TIMESTAMP)",
            (sec_key, user["username"], f"Doc Deleted: {doc_label}"),
        )
        cur.execute(
            "SELECT changed_by, action_summary, to_char(created_at, 'YYYY-MM-DD HH24:MI') AS created_at FROM mubarak_vat_audit_log WHERE section_key = %s ORDER BY id DESC",
            (sec_key,),
        )
        audit_trail = cur.fetchall()
        conn.commit()
        bump_sync_version()
        resp_col = {"agreement": "agreement_doc", "rfq": "rfq_doc", "po": "po_doc", "conf_letter": "conf_letter_doc", "last": "last_doc"}[dtype]
        return {"status": "success", "col_name": resp_col, "audit_trail": audit_trail}
    except HTTPException:
        if conn:
            conn.rollback()
        raise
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
def export_mubarak_vat_excel(
    start_date: str = Query(default="2025-06-01"),
    end_date: Optional[str] = Query(default=None),
    search: str = Query(default=""),
    view: str = Query(default="compact"),
    user: dict = Depends(get_current_user),
):
    resolved_end = end_date or date.today().strftime("%Y-%m-%d")
    try:
        datetime.strptime(start_date, "%Y-%m-%d")
        datetime.strptime(resolved_end, "%Y-%m-%d")
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid date format. Use YYYY-MM-DD.")

    try:
        records = _fetch_filtered_records(start_date, resolved_end, search)

        wb = openpyxl.Workbook()
        summary_ws = wb.active
        summary_ws.title = "Summary"
        summary_ws.views.sheetView[0].showGridLines = True

        navy_fill = PatternFill("solid", fgColor="0F172A")
        accent_fill = PatternFill("solid", fgColor="1E3A8A")
        sub_fill = PatternFill("solid", fgColor="E2E8F0")
        verified_fill = PatternFill("solid", fgColor="FEF9C3")
        zebra_fill = PatternFill("solid", fgColor="F8FAFC")
        white_fill = PatternFill("solid", fgColor="FFFFFF")

        thin_side = Side(style="thin", color="CBD5E1")
        cell_border = Border(left=thin_side, right=thin_side, top=thin_side, bottom=thin_side)

        is_detailed = (view or "").lower() == "detailed"

        def _populate_data_sheet(target_ws, sheet_records, title_text, include_company=True):
            target_ws.views.sheetView[0].showGridLines = True

            s_headers = [
                "SN", "Vendor Code", "Vendor Name", "VAT", "VAT No", "CR No", "Site Name",
            ]
            s_widths = [7, 15, 32, 8, 20, 18, 22]
            if include_company:
                s_headers.append("Company")
                s_widths.append(18)
            s_headers.extend(["Start Period", "End Period", "Status"])
            s_widths.extend([14, 14, 13])

            if is_detailed:
                s_headers.extend(["Agath", "RFQ", "PO", "VAT Conf", "Final Conf"])
                s_widths.extend([12, 12, 12, 12, 12])
            s_headers.extend(["Payment Status", "Final Verification", "Notes", "Plate No", "Audit Trail"])
            s_widths.extend([19, 21, 34, 24, 44])

            # Title Row
            target_ws.merge_cells(start_row=1, start_column=1, end_row=1, end_column=len(s_headers))
            t_cell = target_ws.cell(row=1, column=1, value=title_text)
            t_cell.font = Font(name="Calibri", size=13, bold=True, color="FFFFFF")
            t_cell.fill = navy_fill
            t_cell.alignment = Alignment(horizontal="left", vertical="center", indent=1)
            target_ws.row_dimensions[1].height = 28

            # Subtitle / Count Row
            v_cnt = sum(1 for r in sheet_records if r["final_status"] == "Verified")
            nv_cnt = len(sheet_records) - v_cnt
            target_ws.merge_cells(start_row=2, start_column=1, end_row=2, end_column=len(s_headers))
            s_cell = target_ws.cell(
                row=2,
                column=1,
                value=f"Total Records: {len(sheet_records)}   |   Verified: {v_cnt}   |   Not Verified: {nv_cnt}",
            )
            s_cell.font = Font(name="Calibri", size=10, bold=True, color="0F172A")
            s_cell.fill = sub_fill
            s_cell.alignment = Alignment(horizontal="left", vertical="center", indent=1)
            target_ws.row_dimensions[2].height = 22

            # Header Row
            target_ws.row_dimensions[3].height = 24
            for col_idx, h in enumerate(s_headers, start=1):
                c = target_ws.cell(row=3, column=col_idx, value=h)
                c.font = Font(name="Calibri", size=10, bold=True, color="FFFFFF")
                c.fill = navy_fill
                c.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
                c.border = cell_border

            # Data Rows (unmerged — vendor columns repeated per row)
            vendor_sn = 0
            prev_vkey = None
            center_cols = {
                i for i, h in enumerate(s_headers, start=1)
                if h not in ("Vendor Name", "Notes", "Plate No", "Audit Trail")
            }
            date_cols = {
                i for i, h in enumerate(s_headers, start=1)
                if h in ("Start Period", "End Period")
            }

            for idx_rec, item in enumerate(sheet_records):
                r_idx = idx_rec + 4
                vkey = (item["customer_type"], (item["customer_name"] or "").strip().lower())
                if vkey != prev_vkey:
                    vendor_sn += 1
                    prev_vkey = vkey

                is_verified = item["final_status"] == "Verified"
                row_fill = verified_fill if is_verified else (zebra_fill if r_idx % 2 == 1 else white_fill)

                plate_text = "\n".join(item.get("plate_nos") or [])
                audit_text = "\n".join(
                    f"{a['created_at']} | {a['changed_by']} | {a['action_summary']}"
                    for a in item.get("audit_trail", [])
                )
                start_dt_val = (
                    datetime.strptime(item["start_period"], "%Y-%m-%d").date()
                    if item["start_period"]
                    else ""
                )
                end_dt_val = (
                    datetime.strptime(item["end_period"], "%Y-%m-%d").date()
                    if item["end_period"] and item["end_period"] != "Running"
                    else "Running"
                )

                vals = [
                    vendor_sn,
                    item["customer_code"],
                    item["customer_name"],
                    item["is_vat"],
                    item["vat_no"],
                    item["cr_no"],
                    item["site"],
                ]
                if include_company:
                    vals.append(item["company"])
                vals.extend([start_dt_val, end_dt_val, item["status"]])

                if is_detailed:
                    is_vat = item["customer_type"] == "vat"
                    vals.extend([
                        "Uploaded" if item.get("agreement_doc") else "Pending",
                        ("Uploaded" if item.get("rfq_doc") else "Pending") if is_vat else "",
                        ("Uploaded" if item.get("po_doc") else "Pending") if is_vat else "",
                        ("Uploaded" if item.get("conf_letter_doc") else "Pending") if is_vat else "",
                        "Uploaded" if item.get("last_doc") else "Pending",
                    ])
                vals.extend([item["payment_status"], item["final_status"], item["notes"], plate_text, audit_text])

                line_count = max(
                    len(item.get("plate_nos") or []),
                    len(item.get("audit_trail") or []),
                    1,
                )
                target_ws.row_dimensions[r_idx].height = max(24, min(140, line_count * 15 + 6))

                for col_idx, val in enumerate(vals, start=1):
                    c = target_ws.cell(row=r_idx, column=col_idx, value=val)
                    c.font = Font(name="Calibri", size=10, color="0F172A")
                    c.fill = row_fill
                    c.border = cell_border
                    if col_idx in date_cols and isinstance(val, date):
                        c.number_format = "yyyy-mm-dd"
                    c.alignment = (
                        Alignment(horizontal="center", vertical="center")
                        if col_idx in center_cols
                        else Alignment(horizontal="left", vertical="center", wrap_text=True)
                    )

            for idx, width in enumerate(s_widths, start=1):
                target_ws.column_dimensions[get_column_letter(idx)].width = width

            last_row = max(3, len(sheet_records) + 3)
            if len(sheet_records) > 0:
                pay_ltr = get_column_letter(s_headers.index("Payment Status") + 1)
                ver_ltr = get_column_letter(s_headers.index("Final Verification") + 1)
                dv_pay = DataValidation(
                    type="list",
                    formula1='"Paid,Pending,Partially Paid,Not Paid"',
                    allow_blank=True,
                )
                dv_ver = DataValidation(
                    type="list",
                    formula1='"Not Verified,Verified"',
                    allow_blank=True,
                )
                target_ws.add_data_validation(dv_pay)
                target_ws.add_data_validation(dv_ver)
                dv_pay.add(f"{pay_ltr}4:{pay_ltr}{last_row}")
                dv_ver.add(f"{ver_ltr}4:{ver_ltr}{last_row}")
            target_ws.auto_filter.ref = f"A3:{get_column_letter(len(s_headers))}{last_row}"
            target_ws.freeze_panes = "A4"

        # Group records by Company
        company_groups = {}
        for item in records:
            comp_label = (item.get("company") or "").strip() or "Unassigned"
            company_groups.setdefault(comp_label, []).append(item)

        sorted_companies = sorted(
            company_groups.keys(),
            key=lambda x: (1 if x == "Unassigned" else 0, x.lower()),
        )

        # 2. Master Data Sheet
        master_ws = wb.create_sheet(title="Master Data")
        _populate_data_sheet(
            master_ws,
            records,
            f"Master Data — Customers Verification ({start_date} to {resolved_end})",
        )

        # 3. Individual Company Sheets
        used_sheet_names = {"summary", "master data"}
        company_tab_map = []
        for comp_name in sorted_companies:
            cleaned_tab = re.sub(r'[\\/*?:\[\]]', "_", comp_name).strip().strip("'") or "Unassigned"
            base_tab = cleaned_tab[:31]
            tab_name = base_tab
            suffix_num = 2
            while tab_name.lower() in used_sheet_names:
                suf = f"_{suffix_num}"
                tab_name = f"{base_tab[:31 - len(suf)]}{suf}"
                suffix_num += 1
            used_sheet_names.add(tab_name.lower())

            comp_ws = wb.create_sheet(title=tab_name)
            _populate_data_sheet(
                comp_ws,
                company_groups[comp_name],
                f"{comp_name} — Customers Verification ({start_date} to {resolved_end})",
                include_company=False,
            )
            company_tab_map.append((comp_name, tab_name, company_groups[comp_name]))

        # 1. Populate Summary & Documentation Sheet
        summary_ws.merge_cells("A1:K1")
        s_title = summary_ws.cell(
            row=1,
            column=1,
            value="Customers Verification — Summary & Documentation",
        )
        s_title.font = Font(name="Calibri", size=14, bold=True, color="FFFFFF")
        s_title.fill = navy_fill
        s_title.alignment = Alignment(horizontal="left", vertical="center", indent=1)
        summary_ws.row_dimensions[1].height = 30

        meta_rows = [
            ("Report Period", f"{start_date} to {resolved_end}"),
            ("View Mode", "Detailed View" if is_detailed else "Compact View"),
            ("Generated On", datetime.now().strftime("%Y-%m-%d %H:%M")),
            ("Search Filter", search.strip() if search.strip() else "None (All Records)"),
            ("Total Companies", len(sorted_companies)),
        ]
        for idx_m, (m_key, m_val) in enumerate(meta_rows, start=3):
            summary_ws.row_dimensions[idx_m].height = 20
            c1 = summary_ws.cell(row=idx_m, column=1, value=m_key)
            c1.font = Font(name="Calibri", size=10, bold=True, color="0F172A")
            c1.fill = sub_fill
            c1.border = cell_border
            summary_ws.merge_cells(start_row=idx_m, start_column=2, end_row=idx_m, end_column=4)
            for bc in range(2, 5):
                summary_ws.cell(row=idx_m, column=bc).border = cell_border
                summary_ws.cell(row=idx_m, column=bc).fill = white_fill
            c2 = summary_ws.cell(row=idx_m, column=2, value=m_val)
            c2.font = Font(name="Calibri", size=10, color="0F172A")
            c2.alignment = Alignment(horizontal="left", vertical="center")

        # Overall KPIs Section
        kpi_start = 9
        summary_ws.merge_cells(start_row=kpi_start, start_column=1, end_row=kpi_start, end_column=4)
        k_hdr = summary_ws.cell(row=kpi_start, column=1, value="Overall Verification & Payment Summary")
        k_hdr.font = Font(name="Calibri", size=11, bold=True, color="FFFFFF")
        k_hdr.fill = accent_fill
        k_hdr.alignment = Alignment(horizontal="left", vertical="center", indent=1)
        summary_ws.row_dimensions[kpi_start].height = 24

        unique_vendors_all = len({(r["customer_type"], (r["customer_name"] or "").strip().lower()) for r in records})
        vat_cnt = sum(1 for r in records if r["customer_type"] == "vat")
        nvat_cnt = len(records) - vat_cnt
        ver_cnt = sum(1 for r in records if r["final_status"] == "Verified")
        nver_cnt = len(records) - ver_cnt
        act_cnt = sum(1 for r in records if str(r["status"]).lower() != "released")
        rel_cnt = len(records) - act_cnt

        kpi_items = [
            ("Total Records", len(records)),
            ("Unique Vendors", unique_vendors_all),
            ("VAT Customers", vat_cnt),
            ("Non-VAT Customers", nvat_cnt),
            ("Active Sites", act_cnt),
            ("Released Sites", rel_cnt),
            ("Verified", ver_cnt),
            ("Not Verified", nver_cnt),
            ("Payment — Paid", sum(1 for r in records if r["payment_status"] == "Paid")),
            ("Payment — Pending", sum(1 for r in records if r["payment_status"] == "Pending")),
            ("Payment — Partially Paid", sum(1 for r in records if r["payment_status"] == "Partially Paid")),
            ("Payment — Not Paid", sum(1 for r in records if r["payment_status"] == "Not Paid")),
        ]
        for idx_k, (k_lbl, k_val) in enumerate(kpi_items, start=kpi_start + 1):
            summary_ws.row_dimensions[idx_k].height = 20
            r_fill = zebra_fill if idx_k % 2 == 1 else white_fill
            summary_ws.merge_cells(start_row=idx_k, start_column=1, end_row=idx_k, end_column=2)
            for cc in (1, 2):
                summary_ws.cell(row=idx_k, column=cc).border = cell_border
                summary_ws.cell(row=idx_k, column=cc).fill = r_fill
            c_l = summary_ws.cell(row=idx_k, column=1, value=k_lbl)
            c_l.font = Font(name="Calibri", size=10, bold=True, color="0F172A")
            summary_ws.merge_cells(start_row=idx_k, start_column=3, end_row=idx_k, end_column=4)
            for cc in (3, 4):
                summary_ws.cell(row=idx_k, column=cc).border = cell_border
                summary_ws.cell(row=idx_k, column=cc).fill = r_fill
            c_v = summary_ws.cell(row=idx_k, column=3, value=k_val)
            c_v.font = Font(name="Calibri", size=10, bold=True, color="0F172A")
            c_v.alignment = Alignment(horizontal="center", vertical="center")

        # Legend / Documentation Box (Columns F-K alongside KPIs)
        summary_ws.merge_cells("F9:K9")
        doc_hdr = summary_ws.cell(row=9, column=6, value="Workbook Documentation & Color Legend")
        doc_hdr.font = Font(name="Calibri", size=11, bold=True, color="FFFFFF")
        doc_hdr.fill = accent_fill
        doc_hdr.alignment = Alignment(horizontal="left", vertical="center", indent=1)

        doc_notes = [
            ("Summary Tab", "Executive overview, company-wise counts, and tab guide."),
            ("Master Data Tab", "All VAT and Non-VAT customer site records combined (unmerged rows)."),
            ("Company Tabs", "Separate sheet per company with identical columns and filters."),
            ("VAT Column", "'Yes' = VAT Customer, 'No' = Non-VAT Customer (blank for N/A docs)."),
            ("Plate No Column", "All Ishtimaras linked to each site listed line-by-line."),
            ("Yellow Row Highlight", "Indicates Final Verification is marked as 'Verified'."),
        ]
        for idx_d, (d_key, d_desc) in enumerate(doc_notes, start=10):
            summary_ws.merge_cells(start_row=idx_d, start_column=7, end_row=idx_d, end_column=11)
            c_dk = summary_ws.cell(row=idx_d, column=6, value=d_key)
            c_dk.font = Font(name="Calibri", size=10, bold=True, color="0F172A")
            c_dk.fill = verified_fill if d_key == "Yellow Row Highlight" else sub_fill
            c_dk.border = cell_border
            for cc in range(7, 12):
                summary_ws.cell(row=idx_d, column=cc).border = cell_border
                summary_ws.cell(row=idx_d, column=cc).fill = white_fill
            c_dd = summary_ws.cell(row=idx_d, column=7, value=d_desc)
            c_dd.font = Font(name="Calibri", size=10, color="0F172A")
            c_dd.alignment = Alignment(horizontal="left", vertical="center", wrap_text=True)

        # Company-Wise Breakdown Table
        comp_start = kpi_start + len(kpi_items) + 2
        summary_ws.merge_cells(start_row=comp_start, start_column=1, end_row=comp_start, end_column=11)
        ct_hdr = summary_ws.cell(row=comp_start, column=1, value="Company-Wise Breakdown")
        ct_hdr.font = Font(name="Calibri", size=11, bold=True, color="FFFFFF")
        ct_hdr.fill = navy_fill
        ct_hdr.alignment = Alignment(horizontal="left", vertical="center", indent=1)
        summary_ws.row_dimensions[comp_start].height = 24

        comp_headers = [
            "Company",
            "Sheet Tab",
            "Total Records",
            "Unique Vendors",
            "VAT",
            "Non-VAT",
            "Verified",
            "Not Verified",
            "Paid",
            "Pending",
            "Partially Paid / Not Paid",
        ]
        hdr_row = comp_start + 1
        summary_ws.row_dimensions[hdr_row].height = 24
        for ci, ch in enumerate(comp_headers, start=1):
            c = summary_ws.cell(row=hdr_row, column=ci, value=ch)
            c.font = Font(name="Calibri", size=10, bold=True, color="FFFFFF")
            c.fill = accent_fill
            c.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
            c.border = cell_border

        data_start_row = hdr_row + 1
        for idx_c, (comp_name, tab_name, c_recs) in enumerate(company_tab_map):
            r_num = data_start_row + idx_c
            summary_ws.row_dimensions[r_num].height = 21
            r_fill = zebra_fill if r_num % 2 == 1 else white_fill
            u_vends = len({(x["customer_type"], (x["customer_name"] or "").strip().lower()) for x in c_recs})
            c_vat = sum(1 for x in c_recs if x["customer_type"] == "vat")
            c_nvat = len(c_recs) - c_vat
            c_ver = sum(1 for x in c_recs if x["final_status"] == "Verified")
            c_nver = len(c_recs) - c_ver
            c_paid = sum(1 for x in c_recs if x["payment_status"] == "Paid")
            c_pend = sum(1 for x in c_recs if x["payment_status"] == "Pending")
            c_other_pay = sum(1 for x in c_recs if x["payment_status"] in ("Partially Paid", "Not Paid"))

            row_vals = [comp_name, tab_name, len(c_recs), u_vends, c_vat, c_nvat, c_ver, c_nver, c_paid, c_pend, c_other_pay]
            for ci, val in enumerate(row_vals, start=1):
                c = summary_ws.cell(row=r_num, column=ci, value=val)
                c.font = Font(name="Calibri", size=10, bold=(ci == 1), color="0F172A")
                c.fill = r_fill
                c.border = cell_border
                c.alignment = (
                    Alignment(horizontal="left", vertical="center")
                    if ci in (1, 2)
                    else Alignment(horizontal="center", vertical="center")
                )

        if company_tab_map:
            tot_row = data_start_row + len(company_tab_map)
            summary_ws.row_dimensions[tot_row].height = 22
            c_tot = summary_ws.cell(row=tot_row, column=1, value="TOTAL")
            c_tot.font = Font(name="Calibri", size=10, bold=True, color="0F172A")
            c_tot.fill = sub_fill
            c_tot.border = cell_border
            c_blank = summary_ws.cell(row=tot_row, column=2, value="")
            c_blank.fill = sub_fill
            c_blank.border = cell_border
            for ci in range(3, 12):
                col_ltr = get_column_letter(ci)
                c = summary_ws.cell(
                    row=tot_row,
                    column=ci,
                    value=f"=SUM({col_ltr}{data_start_row}:{col_ltr}{tot_row - 1})",
                )
                c.font = Font(name="Calibri", size=10, bold=True, color="0F172A")
                c.fill = sub_fill
                c.border = cell_border
                c.alignment = Alignment(horizontal="center", vertical="center")

        summary_widths = [24, 24, 14, 15, 10, 11, 12, 13, 10, 11, 22]
        for idx_w, w in enumerate(summary_widths, start=1):
            summary_ws.column_dimensions[get_column_letter(idx_w)].width = w

        buf = io.BytesIO()
        wb.save(buf)
        buf.seek(0)
        fname = f"Mubarak_Customers_{start_date}_to_{resolved_end}.xlsx"
        return Response(
            content=buf.getvalue(),
            media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            headers={"Content-Disposition": f'attachment; filename="{fname}"'},
        )
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))