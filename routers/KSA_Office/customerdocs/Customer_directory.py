import os
import re
import io
import json
import base64
import zipfile
from typing import Optional, List
from pypdf import PdfReader, PdfWriter
from PIL import Image
import openpyxl
from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
from openpyxl.utils import get_column_letter
import jwt
import psycopg2
from psycopg2.extras import RealDictCursor
from pydantic import BaseModel
import asyncio
import time
from datetime import datetime
from fastapi import APIRouter, HTTPException, Query, Header, Depends
from fastapi.responses import Response, StreamingResponse

router = APIRouter(
    prefix="/py/customer-directory",
    tags=["Customer Directory"],
)

SYNC_VERSION = str(int(time.time() * 1000))
SSE_CLIENTS: set = set()
MAIN_LOOP: Optional[asyncio.AbstractEventLoop] = None


def bump_sync_version():
    global SYNC_VERSION
    SYNC_VERSION = str(int(time.time() * 1000))
    if MAIN_LOOP and SSE_CLIENTS:
        for q in list(SSE_CLIENTS):
            try:
                MAIN_LOOP.call_soon_threadsafe(q.put_nowait, SYNC_VERSION)
            except Exception:
                pass

JWT_SECRET = os.getenv("JWT_SECRET")
if not JWT_SECRET or JWT_SECRET == "fallback_secret":
    raise RuntimeError("CRITICAL SECURITY ERROR: JWT_SECRET must be explicitly set in .env")
JWT_ALGO = "HS256"

PUBLIC_ROOT = "/home/fefei/ERP_System/public"
ISHTIMARA_DIR = os.path.join(PUBLIC_ROOT, "uploads", "Customer_Docs", "Ishtimaras")
DOCS_DIR = os.path.join(PUBLIC_ROOT, "uploads", "Customer_Docs", "Directory_Docs")
os.makedirs(ISHTIMARA_DIR, exist_ok=True)
os.makedirs(DOCS_DIR, exist_ok=True)

ALLOWED_EXTENSIONS = {".pdf", ".png", ".jpg", ".jpeg", ".webp"}
MAX_FILE_BYTES = 20 * 1024 * 1024  # 20 MB

SINGLE_SECTION_DOC_COLS = {
    "agth": "agth_doc",
    "rfq": "rfq_doc",
    "po": "po_doc",
    "vat_conf": "vat_conf_doc",
    "final_conf": "final_conf_doc",
}

OWNER_SINGLE_DOC_COLS = {
    "vat_doc": "vat_doc",
    "crn_doc": "crn_doc",
}


def get_db_connection():
    return psycopg2.connect(
        dbname=os.getenv("DB_NAME"),
        user=os.getenv("DB_USER"),
        password=os.getenv("DB_PASS"),
        host=os.getenv("DB_HOST", "127.0.0.1"),
        port=os.getenv("DB_PORT", "5432"),
    )


def verify_jwt_user(
    authorization: Optional[str] = Header(None),
    token: Optional[str] = Query(default=None),
):
    raw_token = None
    if authorization and authorization.startswith("Bearer "):
        raw_token = authorization.split(" ", 1)[1].strip()
    elif token:
        raw_token = token.strip()
    if not raw_token:
        raise HTTPException(status_code=401, detail="Authentication required.")

    try:
        payload = jwt.decode(raw_token, JWT_SECRET, algorithms=[JWT_ALGO])
    except jwt.ExpiredSignatureError:
        raise HTTPException(status_code=401, detail="Session expired. Please login again.")
    except Exception:
        raise HTTPException(status_code=401, detail="Invalid authentication token.")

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


def require_dir_editor(user: dict = Depends(verify_jwt_user)):
    if user.get("role") not in ("editor", "admin", "super_admin"):
        raise HTTPException(status_code=403, detail="Editor or Admin access required.")
    return user


def sanitize_filename_part(val: str) -> str:
    cleaned = re.sub(r"[^a-zA-Z0-9_\- ]", "_", str(val or "")).strip()
    cleaned = re.sub(r"\s+", "_", cleaned)
    return cleaned or "Unknown"


def normalize_plate_key(plate: str) -> str:
    return re.sub(r"[^A-Z0-9]", "", str(plate or "").strip().upper())


def safe_resolve_public_path(rel_url: Optional[str]) -> Optional[str]:
    if not rel_url or not str(rel_url).strip():
        return None
    clean_rel = str(rel_url).strip().lstrip("/")
    if not clean_rel.startswith("uploads/Customer_Docs/"):
        return None
    full_path = os.path.realpath(os.path.join(PUBLIC_ROOT, clean_rel))
    allowed_root = os.path.realpath(os.path.join(PUBLIC_ROOT, "uploads", "Customer_Docs"))
    if not full_path.startswith(allowed_root + os.sep):
        return None
    return full_path if os.path.isfile(full_path) else None


def decode_and_validate_file(file_b64: str, filename: str):
    if not file_b64 or not filename:
        raise HTTPException(status_code=400, detail="File data and filename are required.")
    ext = os.path.splitext(os.path.basename(filename))[1].lower()
    if ext not in ALLOWED_EXTENSIONS:
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported file type '{ext}'. Allowed: PDF, PNG, JPG, JPEG, WEBP.",
        )

    raw_b64 = file_b64.split(",", 1)[1] if "," in file_b64 else file_b64
    try:
        file_bytes = base64.b64decode(raw_b64, validate=True)
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid base64 file content.")

    if len(file_bytes) == 0:
        raise HTTPException(status_code=400, detail="Uploaded file is empty.")
    if len(file_bytes) > MAX_FILE_BYTES:
        raise HTTPException(status_code=400, detail="File exceeds 20 MB limit.")

    if ext == ".pdf" and not file_bytes.startswith(b"%PDF"):
        raise HTTPException(status_code=400, detail="Invalid PDF file header.")
    if ext == ".png" and not file_bytes.startswith(b"\x89PNG"):
        raise HTTPException(status_code=400, detail="Invalid PNG file header.")
    if ext in {".jpg", ".jpeg"} and not file_bytes.startswith(b"\xff\xd8\xff"):
        raise HTTPException(status_code=400, detail="Invalid JPEG file header.")

    return file_bytes, ext


def delete_file_safely(rel_url: Optional[str]):
    full_path = safe_resolve_public_path(rel_url)
    if full_path and os.path.isfile(full_path):
        try:
            os.remove(full_path)
        except OSError:
            pass


class IshtimaraUploadPayload(BaseModel):
    plate_no: str
    filename: str
    file_base64: str


class IshtimaraDeletePayload(BaseModel):
    plate_no: str


class OwnerDocUploadPayload(BaseModel):
    owner_key: str
    doc_type: str
    filename: str
    file_base64: str
    label: Optional[str] = ""


class OwnerDocDeletePayload(BaseModel):
    owner_key: str
    doc_type: str
    file_url: Optional[str] = None


class OwnerInfoUpdatePayload(BaseModel):
    owner_key: str
    vat_no: Optional[str] = ""
    crn: Optional[str] = ""


class SectionDocUploadPayload(BaseModel):
    section_key: str
    owner_key: str
    company_key: str
    site_key: str
    section_num: int = 1
    doc_type: str
    filename: str
    file_base64: str
    label: Optional[str] = ""


class SectionDocDeletePayload(BaseModel):
    section_key: str
    doc_type: str
    file_url: Optional[str] = None


@router.get("/bootstrap")
def get_bootstrap_data(user=Depends(verify_jwt_user)):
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
        mdb_records = cur.fetchall()

        cur.execute("""
            SELECT owner_key, vendor_num, vat_doc, crn_doc, COALESCE(other_docs, '[]'::jsonb) AS other_docs
            FROM customer_directory_owners
        """)
        owner_docs_rows = cur.fetchall()
        owner_docs_map = {}
        max_vendor_num = 0
        for r in owner_docs_rows:
            v_num = r.get("vendor_num")
            if v_num and v_num > max_vendor_num:
                max_vendor_num = v_num
            vat_doc = r["vat_doc"] if safe_resolve_public_path(r["vat_doc"]) else None
            crn_doc = r["crn_doc"] if safe_resolve_public_path(r["crn_doc"]) else None
            other_docs = [
                d for d in (r.get("other_docs") or [])
                if safe_resolve_public_path(d.get("file_url"))
            ]
            owner_docs_map[r["owner_key"]] = {
                "vendor_num": v_num,
                "vat_doc": vat_doc,
                "crn_doc": crn_doc,
                "other_docs": other_docs,
            }

        # Assign permanent sequential vendor_num (1, 2, 3...) to any owner missing one
        mdb_owner_keys = set()
        for rec in mdb_records:
            d = rec.get("record_data") or {}
            raw_owner = ""
            for k in ["OWNER NAME", "OWNER"]:
                if d.get(k) and str(d.get(k)).strip():
                    raw_owner = str(d.get(k)).strip()
                    break
            if not raw_owner:
                for dk, dv in d.items():
                    if dk.replace(" ", "").upper() in {"OWNERNAME", "OWNER"} and str(dv or "").strip():
                        raw_owner = str(dv).strip()
                        break
            owner_key = " ".join((raw_owner or "(No Owner)").split()).upper()
            mdb_owner_keys.add(owner_key)

        vendor_assigned = False
        for o_key in sorted(mdb_owner_keys):
            existing = owner_docs_map.get(o_key)
            if not existing or not existing.get("vendor_num"):
                max_vendor_num += 1
                cur.execute(
                    """
                    INSERT INTO customer_directory_owners (owner_key, vendor_num)
                    VALUES (%s, %s)
                    ON CONFLICT (owner_key) DO UPDATE SET
                        vendor_num = COALESCE(customer_directory_owners.vendor_num, EXCLUDED.vendor_num)
                    RETURNING vendor_num
                    """,
                    (o_key, max_vendor_num),
                )
                assigned_num = cur.fetchone()["vendor_num"]
                if o_key not in owner_docs_map:
                    owner_docs_map[o_key] = {
                        "vendor_num": assigned_num,
                        "vat_doc": None,
                        "crn_doc": None,
                        "other_docs": [],
                    }
                else:
                    owner_docs_map[o_key]["vendor_num"] = assigned_num
                vendor_assigned = True

        if vendor_assigned:
            conn.commit()

        cur.execute("""
            SELECT section_key, agth_doc, rfq_doc, po_doc, vat_conf_doc,
                   COALESCE(fathoora_docs, '[]'::jsonb) AS fathoora_docs,
                   final_conf_doc
            FROM customer_directory_sections
        """)
        section_docs_rows = cur.fetchall()
        section_docs_map = {}
        for r in section_docs_rows:
            fathoora_docs = [
                d for d in (r.get("fathoora_docs") or [])
                if safe_resolve_public_path(d.get("file_url"))
            ]
            section_docs_map[r["section_key"]] = {
                "agth_doc": r["agth_doc"] if safe_resolve_public_path(r["agth_doc"]) else None,
                "rfq_doc": r["rfq_doc"] if safe_resolve_public_path(r["rfq_doc"]) else None,
                "po_doc": r["po_doc"] if safe_resolve_public_path(r["po_doc"]) else None,
                "vat_conf_doc": r["vat_conf_doc"] if safe_resolve_public_path(r["vat_conf_doc"]) else None,
                "fathoora_docs": fathoora_docs,
                "final_conf_doc": r["final_conf_doc"] if safe_resolve_public_path(r["final_conf_doc"]) else None,
            }

        cur.execute("""
            SELECT plate_key, plate_display, file_url, original_filename, updated_at
            FROM customer_directory_ishtimaras
        """)
        ish_rows = cur.fetchall()
        ishtimara_map = {}
        for r in ish_rows:
            if safe_resolve_public_path(r.get("file_url")):
                ishtimara_map[r["plate_key"]] = {
                    "plate_key": r["plate_key"],
                    "plate_display": r["plate_display"],
                    "file_url": r["file_url"],
                    "original_filename": r["original_filename"],
                    "updated_at": r["updated_at"].isoformat() if r.get("updated_at") else None,
                }

        return {
            "success": True,
            "records": mdb_records,
            "owner_docs": owner_docs_map,
            "section_docs": section_docs_map,
            "ishtimaras": ishtimara_map,
            "max_vendor_num": max_vendor_num,
            "sync_version": SYNC_VERSION,
        }
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to load directory data: {str(e)}")
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()


@router.post("/notify-sync")
def notify_sync_internal():
    bump_sync_version()
    return {"success": True, "v": SYNC_VERSION}


class DirectorySyncRenameItem(BaseModel):
    type: str
    old_val: str = ""
    new_val: str = ""
    owner_val: str = ""
    company_val: str = ""
    site_val: str = ""


class DirectorySyncRenamePayload(BaseModel):
    changes: list[DirectorySyncRenameItem] = []


@router.post("/sync-rename")
def sync_rename_internal(payload: DirectorySyncRenamePayload):
    if not payload.changes:
        bump_sync_version()
        return {"success": True, "v": SYNC_VERSION}

    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor(cursor_factory=RealDictCursor)

        cur.execute("SELECT plate_number, site, record_data FROM erp_records WHERE deleted_at IS NULL")
        active_rows = cur.fetchall()

        active_plates = set()
        active_owners = set()
        active_triples = set()

        for r in active_rows:
            d = r.get("record_data") or {}
            p_raw = r.get("plate_number") or d.get("PLATE NUMBER") or d.get("Plate Number") or ""
            pk = normalize_plate_key(p_raw)
            if pk:
                active_plates.add(pk)

            raw_owner = ""
            raw_comp = ""
            raw_site = str(r.get("site") or "").strip()
            for dk, dv in d.items():
                norm_dk = dk.replace(" ", "").upper()
                val_s = str(dv or "").strip()
                if not val_s:
                    continue
                if norm_dk in {"OWNERNAME", "OWNER"} and not raw_owner:
                    raw_owner = val_s
                elif norm_dk == "COMPANY" and not raw_comp:
                    raw_comp = val_s
                elif norm_dk in {"SITE", "SITENAME"} and not raw_site:
                    raw_site = val_s

            o_key = " ".join((raw_owner or "(No Owner)").split()).upper()
            c_key = " ".join((raw_comp or "(No Company)").split()).upper()
            s_key = " ".join((raw_site or "(No Site)").split()).upper()
            active_owners.add(o_key)
            active_triples.add((o_key, c_key, s_key))

        for ch in payload.changes:
            if ch.type == "plate":
                old_pk = normalize_plate_key(ch.old_val)
                new_pk = normalize_plate_key(ch.new_val)
                if old_pk and new_pk and old_pk != new_pk and old_pk not in active_plates:
                    cur.execute("SELECT 1 FROM customer_directory_ishtimaras WHERE plate_key = %s", (new_pk,))
                    if not cur.fetchone():
                        cur.execute(
                            """
                            UPDATE customer_directory_ishtimaras
                            SET plate_key = %s, plate_display = %s, updated_at = NOW()
                            WHERE plate_key = %s
                            """,
                            (new_pk, ch.new_val.strip(), old_pk),
                        )

            elif ch.type == "owner":
                old_ok = " ".join(str(ch.old_val or "").split()).upper()
                new_ok = " ".join(str(ch.new_val or "").split()).upper()
                if (
                    old_ok
                    and new_ok
                    and old_ok != new_ok
                    and old_ok != "(NO OWNER)"
                    and new_ok != "(NO OWNER)"
                    and old_ok not in active_owners
                ):
                    cur.execute("SELECT * FROM customer_directory_owners WHERE owner_key = %s", (old_ok,))
                    old_owner_row = cur.fetchone()
                    if old_owner_row:
                        cur.execute("SELECT * FROM customer_directory_owners WHERE owner_key = %s", (new_ok,))
                        new_owner_row = cur.fetchone()
                        if not new_owner_row:
                            cur.execute(
                                "UPDATE customer_directory_owners SET owner_key = %s, updated_at = NOW() WHERE owner_key = %s",
                                (new_ok, old_ok),
                            )
                        else:
                            merged_other = list(new_owner_row.get("other_docs") or []) + list(old_owner_row.get("other_docs") or [])
                            cur.execute(
                                """
                                UPDATE customer_directory_owners
                                SET vat_doc = COALESCE(NULLIF(vat_doc, ''), %s),
                                    crn_doc = COALESCE(NULLIF(crn_doc, ''), %s),
                                    other_docs = %s::jsonb,
                                    vendor_num = COALESCE(vendor_num, %s),
                                    updated_at = NOW()
                                WHERE owner_key = %s
                                """,
                                (
                                    old_owner_row.get("vat_doc"),
                                    old_owner_row.get("crn_doc"),
                                    json.dumps(merged_other),
                                    old_owner_row.get("vendor_num"),
                                    new_ok,
                                ),
                            )
                            cur.execute("DELETE FROM customer_directory_owners WHERE owner_key = %s", (old_ok,))

                    cur.execute("SELECT * FROM customer_directory_sections WHERE owner_key = %s", (old_ok,))
                    for sec in cur.fetchall():
                        new_sec_key = f"{new_ok}||{sec['company_key']}||{sec['site_key']}||{sec['section_num']}"
                        cur.execute("SELECT 1 FROM customer_directory_sections WHERE section_key = %s", (new_sec_key,))
                        if not cur.fetchone():
                            cur.execute(
                                """
                                UPDATE customer_directory_sections
                                SET section_key = %s, owner_key = %s, updated_at = NOW()
                                WHERE section_key = %s
                                """,
                                (new_sec_key, new_ok, sec["section_key"]),
                            )

            elif ch.type in ("company", "site"):
                o_key = " ".join((ch.owner_val or "(No Owner)").split()).upper()
                old_sub = " ".join(str(ch.old_val or "").split()).upper()
                new_sub = " ".join(str(ch.new_val or "").split()).upper()
                if not old_sub or not new_sub or old_sub == new_sub:
                    continue

                if ch.type == "company":
                    s_key = " ".join((ch.site_val or "(No Site)").split()).upper()
                    if (o_key, old_sub, s_key) in active_triples:
                        continue
                    cur.execute(
                        "SELECT * FROM customer_directory_sections WHERE owner_key = %s AND company_key = %s AND site_key = %s",
                        (o_key, old_sub, s_key),
                    )
                    for sec in cur.fetchall():
                        new_sec_key = f"{o_key}||{new_sub}||{s_key}||{sec['section_num']}"
                        cur.execute("SELECT 1 FROM customer_directory_sections WHERE section_key = %s", (new_sec_key,))
                        if not cur.fetchone():
                            cur.execute(
                                "UPDATE customer_directory_sections SET section_key = %s, company_key = %s, updated_at = NOW() WHERE section_key = %s",
                                (new_sec_key, new_sub, sec["section_key"]),
                            )
                else:
                    c_key = " ".join((ch.company_val or "(No Company)").split()).upper()
                    if (o_key, c_key, old_sub) in active_triples:
                        continue
                    cur.execute(
                        "SELECT * FROM customer_directory_sections WHERE owner_key = %s AND company_key = %s AND site_key = %s",
                        (o_key, c_key, old_sub),
                    )
                    for sec in cur.fetchall():
                        new_sec_key = f"{o_key}||{c_key}||{new_sub}||{sec['section_num']}"
                        cur.execute("SELECT 1 FROM customer_directory_sections WHERE section_key = %s", (new_sec_key,))
                        if not cur.fetchone():
                            cur.execute(
                                "UPDATE customer_directory_sections SET section_key = %s, site_key = %s, updated_at = NOW() WHERE section_key = %s",
                                (new_sec_key, new_sub, sec["section_key"]),
                            )

        conn.commit()
        bump_sync_version()
        return {"success": True, "v": SYNC_VERSION}
    except Exception as e:
        if conn:
            conn.rollback()
        return {"success": False, "error": str(e)}
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()


@router.get("/version")
def get_directory_version(user=Depends(verify_jwt_user)):
    return {"success": True, "v": SYNC_VERSION}


@router.get("/events")
async def directory_live_events(user=Depends(verify_jwt_user)):
    global MAIN_LOOP
    MAIN_LOOP = asyncio.get_running_loop()
    queue: asyncio.Queue = asyncio.Queue()
    SSE_CLIENTS.add(queue)

    async def event_stream():
        try:
            yield f"data: {json.dumps({'v': SYNC_VERSION})}\n\n"
            while True:
                try:
                    new_v = await asyncio.wait_for(queue.get(), timeout=25.0)
                    yield f"data: {json.dumps({'v': new_v})}\n\n"
                except asyncio.TimeoutError:
                    yield ": keepalive\n\n"
        finally:
            SSE_CLIENTS.discard(queue)

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@router.post("/ishtimara/upload")
def upload_ishtimara(payload: IshtimaraUploadPayload, user=Depends(require_dir_editor)):
    plate_display = str(payload.plate_no or "").strip()
    plate_key = normalize_plate_key(plate_display)
    if not plate_key:
        raise HTTPException(status_code=400, detail="Valid Plate No is required.")

    file_bytes, ext = decode_and_validate_file(payload.file_base64, payload.filename)
    safe_plate = sanitize_filename_part(plate_display)
    target_filename = f"{safe_plate}{ext}"
    target_path = os.path.join(ISHTIMARA_DIR, target_filename)
    rel_url = f"/uploads/Customer_Docs/Ishtimaras/{target_filename}"

    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor(cursor_factory=RealDictCursor)

        cur.execute(
            "SELECT file_url FROM customer_directory_ishtimaras WHERE plate_key = %s",
            (plate_key,),
        )
        old_row = cur.fetchone()
        if old_row and old_row.get("file_url") and old_row["file_url"] != rel_url:
            delete_file_safely(old_row["file_url"])

        with open(target_path, "wb") as f:
            f.write(file_bytes)

        username = str(user.get("username") or "User")
        cur.execute(
            """
            INSERT INTO customer_directory_ishtimaras
                (plate_key, plate_display, file_url, original_filename, uploaded_by, updated_at)
            VALUES (%s, %s, %s, %s, %s, NOW())
            ON CONFLICT (plate_key) DO UPDATE SET
                plate_display = EXCLUDED.plate_display,
                file_url = EXCLUDED.file_url,
                original_filename = EXCLUDED.original_filename,
                uploaded_by = EXCLUDED.uploaded_by,
                updated_at = NOW()
            """,
            (plate_key, plate_display, rel_url, os.path.basename(payload.filename), username),
        )
        conn.commit()
        bump_sync_version()
        return {
            "success": True,
            "plate_key": plate_key,
            "file_url": rel_url,
            "original_filename": os.path.basename(payload.filename),
        }
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Ishtimara upload failed: {str(e)}")
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()


@router.post("/ishtimara/delete")
def delete_ishtimara(payload: IshtimaraDeletePayload, user=Depends(require_dir_editor)):
    plate_key = normalize_plate_key(payload.plate_no)
    if not plate_key:
        raise HTTPException(status_code=400, detail="Valid Plate No is required.")

    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor(cursor_factory=RealDictCursor)
        cur.execute(
            "SELECT file_url FROM customer_directory_ishtimaras WHERE plate_key = %s",
            (plate_key,),
        )
        row = cur.fetchone()
        if row and row.get("file_url"):
            delete_file_safely(row["file_url"])
        cur.execute("DELETE FROM customer_directory_ishtimaras WHERE plate_key = %s", (plate_key,))
        conn.commit()
        bump_sync_version()
        return {"success": True, "plate_key": plate_key}
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to delete Ishtimara: {str(e)}")
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()


@router.post("/owner-info/update")
def update_owner_vat_crn(payload: OwnerInfoUpdatePayload, user=Depends(require_dir_editor)):
    owner_key = " ".join(str(payload.owner_key or "").split()).upper()
    if not owner_key or owner_key == "(NO OWNER)":
        raise HTTPException(status_code=400, detail="Cannot update VAT No / CRN for blank owner.")

    vat_val = str(payload.vat_no or "").strip()
    crn_val = str(payload.crn or "").strip()

    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor(cursor_factory=RealDictCursor)
        cur.execute("SELECT id, record_data FROM erp_records WHERE deleted_at IS NULL")
        rows = cur.fetchall()

        updated_count = 0
        for rec in rows:
            d = dict(rec.get("record_data") or {})
            raw_owner = ""
            for k in ("OWNER NAME", "OWNER"):
                if d.get(k) and str(d.get(k)).strip():
                    raw_owner = str(d.get(k)).strip()
                    break
            if not raw_owner:
                for dk, dv in d.items():
                    if dk.replace(" ", "").upper() in {"OWNERNAME", "OWNER"} and str(dv or "").strip():
                        raw_owner = str(dv).strip()
                        break

            row_owner_key = " ".join((raw_owner or "(No Owner)").split()).upper()
            if row_owner_key != owner_key:
                continue

            vat_key = next((k for k in d.keys() if k.replace(" ", "").upper() == "VATNO"), "VAT No")
            crn_key = next((k for k in d.keys() if k.replace(" ", "").upper() in {"CRN", "CRNO"}), "CRN")
            d[vat_key] = vat_val
            d[crn_key] = crn_val

            cur.execute(
                "UPDATE erp_records SET record_data = %s::jsonb WHERE id = %s",
                (json.dumps(d), rec["id"]),
            )
            updated_count += 1

        if updated_count == 0:
            raise HTTPException(status_code=404, detail="No matching records found in Master Database.")

        conn.commit()
        bump_sync_version()
        return {"success": True, "updated_count": updated_count}
    except HTTPException:
        if conn:
            conn.rollback()
        raise
    except Exception as e:
        if conn:
            conn.rollback()
        raise HTTPException(status_code=500, detail=f"Failed to update Master Database: {str(e)}")
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()


@router.post("/owner-doc/upload")
def upload_owner_doc(payload: OwnerDocUploadPayload, user=Depends(require_dir_editor)):
    owner_key = str(payload.owner_key or "").strip().upper()
    if not owner_key:
        raise HTTPException(status_code=400, detail="Owner key is required.")
    if payload.doc_type not in {"vat_doc", "crn_doc", "other_doc"}:
        raise HTTPException(status_code=400, detail="Invalid owner document type.")

    file_bytes, ext = decode_and_validate_file(payload.file_base64, payload.filename)
    owner_folder = os.path.join(DOCS_DIR, "owners", sanitize_filename_part(owner_key))
    os.makedirs(owner_folder, exist_ok=True)
    ts = datetime.now().strftime("%Y%m%d%H%M%S")
    target_name = f"{payload.doc_type}_{ts}{ext}"
    target_path = os.path.join(owner_folder, target_name)
    rel_url = f"/uploads/Customer_Docs/Directory_Docs/owners/{sanitize_filename_part(owner_key)}/{target_name}"

    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor(cursor_factory=RealDictCursor)
        username = str(user.get("username") or "User")

        with open(target_path, "wb") as f:
            f.write(file_bytes)

        if payload.doc_type in OWNER_SINGLE_DOC_COLS:
            col = OWNER_SINGLE_DOC_COLS[payload.doc_type]
            cur.execute(
                f"SELECT {col} AS old_url FROM customer_directory_owners WHERE owner_key = %s",
                (owner_key,),
            )
            old_row = cur.fetchone()
            if old_row and old_row.get("old_url"):
                delete_file_safely(old_row["old_url"])

            cur.execute(
                f"""
                INSERT INTO customer_directory_owners (owner_key, {col}, updated_by, updated_at)
                VALUES (%s, %s, %s, NOW())
                ON CONFLICT (owner_key) DO UPDATE SET
                    {col} = EXCLUDED.{col},
                    updated_by = EXCLUDED.updated_by,
                    updated_at = NOW()
                """,
                (owner_key, rel_url, username),
            )
            conn.commit()
            bump_sync_version()
            return {"success": True, "file_url": rel_url}
        else:
            cur.execute(
                "SELECT COALESCE(other_docs, '[]'::jsonb) AS other_docs FROM customer_directory_owners WHERE owner_key = %s",
                (owner_key,),
            )
            row = cur.fetchone()
            existing = list(row["other_docs"]) if row and row.get("other_docs") else []
            existing.append({
                "label": (payload.label or os.path.basename(payload.filename)).strip(),
                "file_url": rel_url,
                "filename": os.path.basename(payload.filename),
                "uploaded_at": datetime.now().isoformat(),
            })
            cur.execute(
                """
                INSERT INTO customer_directory_owners (owner_key, other_docs, updated_by, updated_at)
                VALUES (%s, %s::jsonb, %s, NOW())
                ON CONFLICT (owner_key) DO UPDATE SET
                    other_docs = EXCLUDED.other_docs,
                    updated_by = EXCLUDED.updated_by,
                    updated_at = NOW()
                """,
                (owner_key, json.dumps(existing), username),
            )
            conn.commit()
            bump_sync_version()
            return {"success": True, "other_docs": existing}
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Owner doc upload failed: {str(e)}")
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()


@router.post("/owner-doc/delete")
def delete_owner_doc(payload: OwnerDocDeletePayload, user=Depends(require_dir_editor)):
    owner_key = str(payload.owner_key or "").strip().upper()
    if not owner_key:
        raise HTTPException(status_code=400, detail="Owner key is required.")

    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor(cursor_factory=RealDictCursor)
        username = str(user.get("username") or "User")

        if payload.doc_type in OWNER_SINGLE_DOC_COLS:
            col = OWNER_SINGLE_DOC_COLS[payload.doc_type]
            cur.execute(f"SELECT {col} AS old_url FROM customer_directory_owners WHERE owner_key = %s", (owner_key,))
            row = cur.fetchone()
            if row and row.get("old_url"):
                delete_file_safely(row["old_url"])
            cur.execute(
                f"UPDATE customer_directory_owners SET {col} = NULL, updated_by = %s, updated_at = NOW() WHERE owner_key = %s",
                (username, owner_key),
            )
            conn.commit()
            bump_sync_version()
            return {"success": True}
        elif payload.doc_type == "other_doc":
            cur.execute(
                "SELECT COALESCE(other_docs, '[]'::jsonb) AS other_docs FROM customer_directory_owners WHERE owner_key = %s",
                (owner_key,),
            )
            row = cur.fetchone()
            existing = list(row["other_docs"]) if row and row.get("other_docs") else []
            updated = [d for d in existing if d.get("file_url") != payload.file_url]
            if payload.file_url:
                delete_file_safely(payload.file_url)
            cur.execute(
                "UPDATE customer_directory_owners SET other_docs = %s::jsonb, updated_by = %s, updated_at = NOW() WHERE owner_key = %s",
                (json.dumps(updated), username, owner_key),
            )
            conn.commit()
            bump_sync_version()
            return {"success": True, "other_docs": updated}
        else:
            raise HTTPException(status_code=400, detail="Invalid doc_type.")
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Delete failed: {str(e)}")
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()


@router.post("/section-doc/upload")
def upload_section_doc(payload: SectionDocUploadPayload, user=Depends(require_dir_editor)):
    section_key = str(payload.section_key or "").strip().upper()
    if not section_key:
        raise HTTPException(status_code=400, detail="Section key is required.")
    if payload.doc_type not in SINGLE_SECTION_DOC_COLS and payload.doc_type != "fathoora":
        raise HTTPException(status_code=400, detail="Invalid section document type.")

    file_bytes, ext = decode_and_validate_file(payload.file_base64, payload.filename)
    sec_folder = os.path.join(DOCS_DIR, "sections", sanitize_filename_part(section_key)[:80])
    os.makedirs(sec_folder, exist_ok=True)
    ts = datetime.now().strftime("%Y%m%d%H%M%S")
    target_name = f"{payload.doc_type}_{ts}{ext}"
    target_path = os.path.join(sec_folder, target_name)
    rel_url = f"/uploads/Customer_Docs/Directory_Docs/sections/{sanitize_filename_part(section_key)[:80]}/{target_name}"

    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor(cursor_factory=RealDictCursor)
        username = str(user.get("username") or "User")

        with open(target_path, "wb") as f:
            f.write(file_bytes)

        if payload.doc_type in SINGLE_SECTION_DOC_COLS:
            col = SINGLE_SECTION_DOC_COLS[payload.doc_type]
            cur.execute(
                f"SELECT {col} AS old_url FROM customer_directory_sections WHERE section_key = %s",
                (section_key,),
            )
            old_row = cur.fetchone()
            if old_row and old_row.get("old_url"):
                delete_file_safely(old_row["old_url"])

            cur.execute(
                f"""
                INSERT INTO customer_directory_sections
                    (section_key, owner_key, company_key, site_key, section_num, {col}, updated_by, updated_at)
                VALUES (%s, %s, %s, %s, %s, %s, %s, NOW())
                ON CONFLICT (section_key) DO UPDATE SET
                    {col} = EXCLUDED.{col},
                    updated_by = EXCLUDED.updated_by,
                    updated_at = NOW()
                """,
                (
                    section_key,
                    payload.owner_key.strip().upper(),
                    payload.company_key.strip().upper(),
                    payload.site_key.strip().upper(),
                    payload.section_num,
                    rel_url,
                    username,
                ),
            )
            conn.commit()
            bump_sync_version()
            return {"success": True, "file_url": rel_url}
        else:
            cur.execute(
                "SELECT COALESCE(fathoora_docs, '[]'::jsonb) AS fathoora_docs FROM customer_directory_sections WHERE section_key = %s",
                (section_key,),
            )
            row = cur.fetchone()
            existing = list(row["fathoora_docs"]) if row and row.get("fathoora_docs") else []
            existing.append({
                "label": (payload.label or os.path.basename(payload.filename)).strip(),
                "file_url": rel_url,
                "filename": os.path.basename(payload.filename),
                "uploaded_at": datetime.now().isoformat(),
            })
            cur.execute(
                """
                INSERT INTO customer_directory_sections
                    (section_key, owner_key, company_key, site_key, section_num, fathoora_docs, updated_by, updated_at)
                VALUES (%s, %s, %s, %s, %s, %s::jsonb, %s, NOW())
                ON CONFLICT (section_key) DO UPDATE SET
                    fathoora_docs = EXCLUDED.fathoora_docs,
                    updated_by = EXCLUDED.updated_by,
                    updated_at = NOW()
                """,
                (
                    section_key,
                    payload.owner_key.strip().upper(),
                    payload.company_key.strip().upper(),
                    payload.site_key.strip().upper(),
                    payload.section_num,
                    json.dumps(existing),
                    username,
                ),
            )
            conn.commit()
            bump_sync_version()
            return {"success": True, "fathoora_docs": existing}
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Section doc upload failed: {str(e)}")
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()


@router.post("/section-doc/delete")
def delete_section_doc(payload: SectionDocDeletePayload, user=Depends(require_dir_editor)):
    section_key = str(payload.section_key or "").strip().upper()
    if not section_key:
        raise HTTPException(status_code=400, detail="Section key is required.")

    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor(cursor_factory=RealDictCursor)
        username = str(user.get("username") or "User")

        if payload.doc_type in SINGLE_SECTION_DOC_COLS:
            col = SINGLE_SECTION_DOC_COLS[payload.doc_type]
            cur.execute(f"SELECT {col} AS old_url FROM customer_directory_sections WHERE section_key = %s", (section_key,))
            row = cur.fetchone()
            if row and row.get("old_url"):
                delete_file_safely(row["old_url"])
            cur.execute(
                f"UPDATE customer_directory_sections SET {col} = NULL, updated_by = %s, updated_at = NOW() WHERE section_key = %s",
                (username, section_key),
            )
            conn.commit()
            bump_sync_version()
            return {"success": True}
        elif payload.doc_type == "fathoora":
            cur.execute(
                "SELECT COALESCE(fathoora_docs, '[]'::jsonb) AS fathoora_docs FROM customer_directory_sections WHERE section_key = %s",
                (section_key,),
            )
            row = cur.fetchone()
            existing = list(row["fathoora_docs"]) if row and row.get("fathoora_docs") else []
            updated = [d for d in existing if d.get("file_url") != payload.file_url]
            if payload.file_url:
                delete_file_safely(payload.file_url)
            cur.execute(
                "UPDATE customer_directory_sections SET fathoora_docs = %s::jsonb, updated_by = %s, updated_at = NOW() WHERE section_key = %s",
                (json.dumps(updated), username, section_key),
            )
            conn.commit()
            bump_sync_version()
            return {"success": True, "fathoora_docs": updated}
        else:
            raise HTTPException(status_code=400, detail="Invalid doc_type.")
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Delete failed: {str(e)}")
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()


def _pick_record_field(d: dict, candidates: list) -> str:
    if not isinstance(d, dict):
        return ""
    for k in candidates:
        v = d.get(k)
        if v is not None and str(v).strip() != "":
            return str(v).strip()
    norm_targets = {re.sub(r"[\s_]+", "", c).upper() for c in candidates}
    for dk, dv in d.items():
        if re.sub(r"[\s_]+", "", str(dk)).upper() in norm_targets:
            if dv is not None and str(dv).strip() != "":
                return str(dv).strip()
    return ""


def _sanitize_excel_sheet_name(name: str, used_lower: set) -> str:
    cleaned = re.sub(r'[\\/?*\[\]:]', "_", str(name or "")).strip().strip("'")
    base = (cleaned or "Site")[:31]
    candidate = base
    counter = 2
    while candidate.lower() in used_lower:
        suffix = f"_{counter}"
        candidate = f"{base[:31 - len(suffix)]}{suffix}"
        counter += 1
    used_lower.add(candidate.lower())
    return candidate


def _parse_excel_date(val_str: str):
    if not val_str:
        return None
    s = str(val_str).strip()
    if s.lower() == "running":
        return None
    month_map = {
        "JAN": 1, "FEB": 2, "MAR": 3, "APR": 4, "MAY": 5, "JUN": 6,
        "JUL": 7, "AUG": 8, "SEP": 9, "OCT": 10, "NOV": 11, "DEC": 12,
    }
    parts = re.split(r"[\/\- \.]", s)
    if len(parts) == 3:
        try:
            if len(parts[0]) == 4 and parts[0].isdigit():
                y, m, d = int(parts[0]), int(parts[1]), int(parts[2])
            else:
                d = int(parts[0])
                m_str = parts[1].upper()[:3]
                m = month_map.get(m_str) or int(parts[1])
                y = int("20" + parts[2] if len(parts[2]) == 2 else parts[2])
            if 1 <= d <= 31 and 1 <= m <= 12 and 1900 <= y <= 2100:
                return datetime(y, m, d).date()
        except Exception:
            return None
    return None


def _write_ishtimara_sheet(ws, rows: list, is_field_co_tab: bool = False):
    header_fill = PatternFill(start_color="00B0F0", end_color="00B0F0", fill_type="solid")
    header_font = Font(name="Calibri", size=11, bold=True, color="FFFFFF")
    data_font = Font(name="Calibri", size=11, color="0F172A")
    uploaded_fill = PatternFill(start_color="DCFCE7", end_color="DCFCE7", fill_type="solid")
    uploaded_font = Font(name="Calibri", size=11, bold=True, color="166534")
    pending_fill = PatternFill(start_color="FEE2E2", end_color="FEE2E2", fill_type="solid")
    pending_font = Font(name="Calibri", size=11, bold=True, color="991B1B")
    thin_border = Border(
        left=Side(style="thin", color="CBD5E1"),
        right=Side(style="thin", color="CBD5E1"),
        top=Side(style="thin", color="CBD5E1"),
        bottom=Side(style="thin", color="CBD5E1"),
    )

    if is_field_co_tab:
        headers = [
            "SN",
            "Plate No",
            "Status",
            "Current / Last Site",
            "Last Working Day",
            "Owner Name",
            "Owner Number",
            "VAT",
            "Vat Docs Status",
        ]
    else:
        headers = [
            "SN",
            "Plate No",
            "Status",
            "Current / Last Site",
            "Last Working Day",
            "Owner Name",
            "Owner Number",
            "Field Co",
            "VAT",
            "Vat Docs Status",
        ]

    for col_idx, h in enumerate(headers, 1):
        c = ws.cell(row=1, column=col_idx, value=h)
        c.fill = header_fill
        c.font = header_font
        c.alignment = Alignment(horizontal="center", vertical="center", wrap_text=False)
        c.border = thin_border
    ws.row_dimensions[1].height = 26

    vat_col_idx = len(headers) - 1
    vat_docs_col_idx = len(headers)

    for idx, item in enumerate(rows, 1):
        r = idx + 1
        lwd_raw = item["last_working_day"]
        lwd_date = _parse_excel_date(lwd_raw)
        lwd_val = lwd_date if lwd_date else lwd_raw

        if is_field_co_tab:
            vals = [
                idx,
                item["plate_no"],
                item["ish_status"],
                item["site"],
                lwd_val,
                item["owner_name"],
                item["owner_number"],
                item["vat_label"],
                item["vat_docs_status"],
            ]
        else:
            vals = [
                idx,
                item["plate_no"],
                item["ish_status"],
                item["site"],
                lwd_val,
                item["owner_name"],
                item["owner_number"],
                item["field_co"],
                item["vat_label"],
                item["vat_docs_status"],
            ]

        for col_idx, val in enumerate(vals, 1):
            c = ws.cell(row=r, column=col_idx, value=val)
            c.font = data_font
            c.border = thin_border
            if col_idx == 5 and lwd_date:
                c.number_format = "dd-mmm-yyyy"
            if col_idx in (1, 2, 3, 5, vat_col_idx, vat_docs_col_idx):
                c.alignment = Alignment(horizontal="center", vertical="center", wrap_text=False)
            else:
                c.alignment = Alignment(horizontal="left", vertical="center", wrap_text=False)

            if col_idx in (3, vat_docs_col_idx) and val in ("Uploaded", "Pending"):
                if val == "Uploaded":
                    c.fill = uploaded_fill
                    c.font = uploaded_font
                else:
                    c.fill = pending_fill
                    c.font = pending_font

        ws.row_dimensions[r].height = 21

    for col in ws.columns:
        col_letter = get_column_letter(col[0].column)
        max_len = 0
        for cell in col:
            if cell.value is not None:
                max_len = max(max_len, len(str(cell.value)))
        ws.column_dimensions[col_letter].width = min(max(max_len + 4, 10), 34)

    ws.column_dimensions["A"].width = 8
    ws.freeze_panes = "A2"
    last_col_letter = get_column_letter(len(headers))
    ws.auto_filter.ref = f"A1:{last_col_letter}{max(len(rows) + 1, 1)}"
    ws.views.sheetView[0].zoomScale = 80


@router.get("/ishtimara/export-excel")
def export_ishtimara_excel(
    status: str = Query(default="ALL"),
    q: str = Query(default=""),
    user=Depends(verify_jwt_user),
):
    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor(cursor_factory=RealDictCursor)

        cur.execute("""
            SELECT id, sn, plate_number, site, record_data
            FROM erp_records
            WHERE deleted_at IS NULL
            ORDER BY sn ASC, id ASC
        """)
        mdb_records = cur.fetchall()

        cur.execute("""
            SELECT plate_key, file_url
            FROM customer_directory_ishtimaras
        """)
        ish_rows = cur.fetchall()
        uploaded_keys = {
            r["plate_key"]
            for r in ish_rows
            if safe_resolve_public_path(r.get("file_url"))
        }

        cur.execute("""
            SELECT section_key, vat_conf_doc
            FROM customer_directory_sections
        """)
        vat_conf_uploaded_bases = set()
        for sr in cur.fetchall():
            if safe_resolve_public_path(sr.get("vat_conf_doc")):
                parts = str(sr.get("section_key") or "").split("||")
                if len(parts) >= 3:
                    vat_conf_uploaded_bases.add("||".join(parts[:3]))

        plate_best = {}
        for rec in mdb_records:
            d = rec.get("record_data") or {}
            plate = _pick_record_field(d, ["PLATE NUMBER", "PLATE NO"]) or str(rec.get("plate_number") or "").strip()
            if not plate:
                continue
            p_key = re.sub(r"[^A-Z0-9]", "", plate.upper())
            if not p_key:
                continue

            veh_status = _pick_record_field(d, ["STATUS"]).strip().lower()
            is_running = veh_status == "running"
            site = _pick_record_field(d, ["SITE", "SITE NAME", "SITE CODE"]) or str(rec.get("site") or "").strip() or "(No Site)"
            company = _pick_record_field(d, ["COMPANY"]) or "-"
            last_working = "Running" if is_running else _pick_record_field(d, ["LAST WORKING DAY"])
            owner_name = _pick_record_field(d, ["OWNER NAME", "OWNER"]) or "(No Owner)"
            owner_number = _pick_record_field(d, ["OWNER NUMBER", "OWNER NO", "OWNER CONTACT", "OWNER PHONE", "MOBILE", "PHONE"])
            field_co = _pick_record_field(d, ["FIELD CO", "FIELD COORDINATOR", "FIELD CO NAME", "FIELD_CO"])

            vat_raw = _pick_record_field(d, ["VAT BILL OR NOT", "VAT BILL STATUS"]).strip().upper()
            if vat_raw == "YES":
                vat_label = "Yes"
            elif vat_raw == "NO":
                vat_label = "No"
            elif vat_raw == "PARTIAL":
                vat_label = "Partial"
            else:
                vat_label = "Blank"

            owner_key = " ".join(owner_name.split()).upper()
            company_key = " ".join(company.split()).upper()
            site_key = " ".join(site.split()).upper()
            base_sec_key = f"{owner_key}||{company_key}||{site_key}"
            if vat_label == "No":
                vat_docs_status = ""
            else:
                vat_docs_status = "Uploaded" if base_sec_key in vat_conf_uploaded_bases else "Pending"

            candidate = {
                "plate_no": plate,
                "ish_status": "Uploaded" if p_key in uploaded_keys else "Pending",
                "site": site,
                "last_working_day": last_working,
                "owner_name": owner_name,
                "owner_number": owner_number,
                "field_co": field_co,
                "vat_label": vat_label,
                "vat_docs_status": vat_docs_status,
                "_is_running": is_running,
                "_order": rec.get("id") or 0,
            }

            existing = plate_best.get(p_key)
            if not existing:
                plate_best[p_key] = candidate
            elif candidate["_is_running"] and not existing["_is_running"]:
                plate_best[p_key] = candidate
            elif candidate["_is_running"] == existing["_is_running"] and candidate["_order"] >= existing["_order"]:
                plate_best[p_key] = candidate

        rows = list(plate_best.values())
        status_upper = status.strip().upper()
        q_lower = q.strip().lower()

        if status_upper == "UPLOADED":
            rows = [r for r in rows if r["ish_status"] == "Uploaded"]
        elif status_upper == "PENDING":
            rows = [r for r in rows if r["ish_status"] == "Pending"]

        if q_lower:
            rows = [
                r for r in rows
                if q_lower in r["plate_no"].lower()
                or q_lower in r["owner_name"].lower()
                or q_lower in r["site"].lower()
            ]

        rows.sort(key=lambda r: (1 if r["owner_name"] == "(No Owner)" else 0, r["owner_name"].lower(), r["plate_no"].lower()))

        wb = openpyxl.Workbook()
        ws_all = wb.active
        ws_all.title = "All Plates"
        _write_ishtimara_sheet(ws_all, rows)

        used_names = {"all plates"}
        field_co_groups: dict = {}
        for r in rows:
            if r["ish_status"] != "Pending":
                continue
            fc_name = r["field_co"].strip() if r["field_co"] else "(No Field Co)"
            field_co_groups.setdefault(fc_name, []).append(r)

        sorted_field_cos = sorted(
            field_co_groups.keys(),
            key=lambda fc: (1 if fc == "(No Field Co)" else 0, fc.lower()),
        )
        for fc_name in sorted_field_cos:
            tab_title = _sanitize_excel_sheet_name(fc_name, used_names)
            ws_fc = wb.create_sheet(title=tab_title)
            _write_ishtimara_sheet(ws_fc, field_co_groups[fc_name], is_field_co_tab=True)

        output = io.BytesIO()
        wb.save(output)
        output.seek(0)
        filename = f"Ishtimara_Status_{datetime.now().strftime('%Y-%m-%d')}.xlsx"

        return Response(
            content=output.getvalue(),
            media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            headers={"Content-Disposition": f'attachment; filename="{filename}"'},
        )
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to export Ishtimara Excel: {str(e)}")
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()


class IshtimaraBatchPayload(BaseModel):
    owner_name: Optional[str] = "Ishtimaras"
    plates: List[str]


def _resolve_plate_files(cur, plates: List[str]) -> list:
    plate_keys = []
    seen = set()
    for p in plates:
        pk = re.sub(r"[^A-Z0-9]", "", str(p or "").upper())
        if pk and pk not in seen:
            seen.add(pk)
            plate_keys.append((pk, str(p).strip()))

    if not plate_keys:
        return []

    cur.execute(
        """
        SELECT plate_key, plate_display, file_url
        FROM customer_directory_ishtimaras
        WHERE plate_key = ANY(%s)
        """,
        ([pk for pk, _ in plate_keys],),
    )
    db_map = {r["plate_key"]: r for r in cur.fetchall()}

    resolved = []
    for pk, orig_plate in plate_keys:
        row = db_map.get(pk)
        if not row:
            continue
        full_path = safe_resolve_public_path(row.get("file_url"))
        if full_path:
            resolved.append({
                "plate": row.get("plate_display") or orig_plate,
                "path": full_path,
            })
    return resolved


@router.post("/ishtimara/download-zip")
def download_ishtimara_zip(payload: IshtimaraBatchPayload, user=Depends(verify_jwt_user)):
    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor(cursor_factory=RealDictCursor)
        files = _resolve_plate_files(cur, payload.plates)
        if not files:
            raise HTTPException(status_code=404, detail="No uploaded Ishtimaras found for the selected plates.")

        buf = io.BytesIO()
        used_names = set()
        with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
            for item in files:
                ext = os.path.splitext(item["path"])[1].lower() or ".pdf"
                safe_plate = re.sub(r'[\\/:*?"<>|]+', "_", item["plate"]).strip() or "Plate"
                fname = f"{safe_plate}{ext}"
                counter = 2
                while fname.lower() in used_names:
                    fname = f"{safe_plate}_{counter}{ext}"
                    counter += 1
                used_names.add(fname.lower())
                zf.write(item["path"], arcname=fname)

        buf.seek(0)
        safe_owner = re.sub(r'[\\/:*?"<>|\s]+', "_", str(payload.owner_name or "Ishtimaras")).strip("_")[:50] or "Ishtimaras"
        return Response(
            content=buf.getvalue(),
            media_type="application/zip",
            headers={"Content-Disposition": f'attachment; filename="{safe_owner}_Ishtimaras.zip"'},
        )
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to build ZIP: {str(e)}")
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()


@router.post("/ishtimara/merge-pdf")
def merge_ishtimara_pdf(payload: IshtimaraBatchPayload, user=Depends(verify_jwt_user)):
    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor(cursor_factory=RealDictCursor)
        files = _resolve_plate_files(cur, payload.plates)
        if not files:
            raise HTTPException(status_code=404, detail="No uploaded Ishtimaras found for the selected plates.")

        writer = PdfWriter()
        pages_added = 0

        for item in files:
            fpath = item["path"]
            ext = os.path.splitext(fpath)[1].lower()
            try:
                if ext == ".pdf":
                    reader = PdfReader(fpath)
                    for page in reader.pages:
                        writer.add_page(page)
                        pages_added += 1
                elif ext in (".png", ".jpg", ".jpeg", ".webp", ".bmp"):
                    img = Image.open(fpath)
                    if img.mode in ("RGBA", "LA", "P"):
                        bg = Image.new("RGB", img.size, (255, 255, 255))
                        if img.mode == "P":
                            img = img.convert("RGBA")
                        bg.paste(img, mask=img.split()[-1] if img.mode in ("RGBA", "LA") else None)
                        img = bg
                    else:
                        img = img.convert("RGB")
                    img_pdf_buf = io.BytesIO()
                    img.save(img_pdf_buf, format="PDF")
                    img_pdf_buf.seek(0)
                    img_reader = PdfReader(img_pdf_buf)
                    for page in img_reader.pages:
                        writer.add_page(page)
                        pages_added += 1
            except Exception:
                continue

        if pages_added == 0:
            raise HTTPException(status_code=400, detail="Could not merge any Ishtimara files into PDF.")

        out_buf = io.BytesIO()
        writer.write(out_buf)
        out_buf.seek(0)
        safe_owner = re.sub(r'[\\/:*?"<>|\s]+', "_", str(payload.owner_name or "Ishtimaras")).strip("_")[:50] or "Ishtimaras"
        return Response(
            content=out_buf.getvalue(),
            media_type="application/pdf",
            headers={"Content-Disposition": f'attachment; filename="{safe_owner}_Ishtimaras.pdf"'},
        )
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Failed to merge PDF: {str(e)}")
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()


@router.get("/file")
def serve_directory_file(url: str, download: bool = False, user=Depends(verify_jwt_user)):
    full_path = safe_resolve_public_path(url)
    if not full_path:
        raise HTTPException(status_code=404, detail="File not found.")
    ext = os.path.splitext(full_path)[1].lower()
    media_map = {
        ".pdf": "application/pdf",
        ".png": "image/png",
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".webp": "image/webp",
    }
    media_type = media_map.get(ext, "application/octet-stream")
    with open(full_path, "rb") as f:
        data = f.read()
    disp = "attachment" if download else "inline"
    filename = os.path.basename(full_path)
    return Response(
        content=data,
        media_type=media_type,
        headers={"Content-Disposition": f'{disp}; filename="{filename}"'},
    )