import hmac
import os
from datetime import date
from typing import Optional

import psycopg2
from psycopg2.extras import RealDictCursor
from fastapi import APIRouter, Depends, Header, HTTPException
from pydantic import BaseModel, Field

router = APIRouter(prefix="/py/klm/assets", tags=["KLM Branch Assets"])


def _check_code(provided: str):
    expected = (os.getenv("KLM_ASSETS_CODE") or "").strip()
    if not expected:
        raise HTTPException(status_code=500, detail="KLM_ASSETS_CODE is not configured in .env")
    code = (provided or "").strip()
    if not code or not hmac.compare_digest(code, expected):
        raise HTTPException(status_code=401, detail="Invalid security code.")


def verify_access_code(
    authorization: Optional[str] = Header(default=None),
    x_klm_assets_code: Optional[str] = Header(default=None),
):
    provided = ""
    if authorization and authorization.lower().startswith("bearer "):
        provided = authorization[7:].strip()
    elif x_klm_assets_code:
        provided = x_klm_assets_code.strip()
    _check_code(provided)


class VerifyCodePayload(BaseModel):
    code: str


@router.post("/verify-code")
def verify_code(payload: VerifyCodePayload):
    _check_code(payload.code)
    return {"success": True}


def get_db_conn():
    return psycopg2.connect(
        dbname=os.getenv("DB_NAME"),
        user=os.getenv("DB_USER"),
        password=os.getenv("DB_PASS"),
        host=os.getenv("DB_HOST", "127.0.0.1"),
        port=os.getenv("DB_PORT", "5432"),
    )


class AssetPayload(BaseModel):
    asset_tag: str = Field(..., min_length=1, max_length=64)
    asset_name: str = Field(..., min_length=1, max_length=255)
    category: str = "IT / Electronics"
    status: str = "Active"
    brand_model: Optional[str] = ""
    serial_no: Optional[str] = ""
    assigned_to: Optional[str] = "General"
    invoice_no: Optional[str] = ""
    purchase_date: Optional[date] = None
    warranty_expiry: Optional[date] = None
    purchase_value: Optional[float] = 0.0
    condition: Optional[str] = "Good"
    notes: Optional[str] = ""


class CategoryPayload(BaseModel):
    name: str = Field(..., min_length=1, max_length=100)


def _serialize(row: dict) -> dict:
    return {
        "id": row["id"],
        "assetTag": row["asset_tag"],
        "assetName": row["asset_name"],
        "category": row["category"],
        "status": row["status"],
        "brandModel": row["brand_model"] or "",
        "serialNo": row["serial_no"] or "",
        "assignedTo": row["assigned_to"] or "General",
        "invoiceNo": row["invoice_no"] or "",
        "purchaseDate": row["purchase_date"].isoformat() if row["purchase_date"] else "",
        "warrantyExpiry": row["warranty_expiry"].isoformat() if row["warranty_expiry"] else "",
        "purchaseValue": float(row["purchase_value"] or 0),
        "condition": row["condition"] or "Good",
        "notes": row["notes"] or "",
        "updatedAt": row["updated_at"].isoformat() if row["updated_at"] else "",
    }


@router.get("/options", dependencies=[Depends(verify_access_code)])
def get_options():
    conn = None
    try:
        conn = get_db_conn()
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT DISTINCT TRIM(name) AS name
                FROM employee_data
                WHERE COALESCE(TRIM(name), '') <> ''
                ORDER BY name ASC
                """
            )
            staff = [r[0] for r in cur.fetchall()]

            cur.execute(
                """
                SELECT name FROM (
                    SELECT DISTINCT TRIM(name) AS name FROM klm_asset_categories
                    WHERE COALESCE(TRIM(name), '') <> ''
                    UNION
                    SELECT DISTINCT TRIM(category) AS name FROM klm_branch_assets
                    WHERE COALESCE(TRIM(category), '') <> ''
                ) t
                ORDER BY name ASC
                """
            )
            categories = [r[0] for r in cur.fetchall()]

        return {"success": True, "staff": staff, "categories": categories}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        if conn:
            conn.close()


@router.post("/categories", dependencies=[Depends(verify_access_code)])
def create_category(payload: CategoryPayload):
    name = payload.name.strip()
    if not name:
        raise HTTPException(status_code=400, detail="Category name is required.")
    conn = None
    try:
        conn = get_db_conn()
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO klm_asset_categories (name)
                VALUES (%s)
                ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name
                RETURNING name
                """,
                (name,),
            )
            saved_name = cur.fetchone()[0]
        conn.commit()
        return {"success": True, "name": saved_name}
    except Exception as e:
        if conn:
            conn.rollback()
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        if conn:
            conn.close()


@router.get("", dependencies=[Depends(verify_access_code)])
def list_assets():
    conn = None
    try:
        conn = get_db_conn()
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                """
                SELECT id, asset_tag, asset_name, category, status, brand_model, serial_no,
                       assigned_to, invoice_no, purchase_date, warranty_expiry, purchase_value,
                       condition, notes, updated_at
                FROM klm_branch_assets
                ORDER BY id DESC
                """
            )
            rows = cur.fetchall()
        return {"success": True, "assets": [_serialize(r) for r in rows]}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        if conn:
            conn.close()


@router.post("", dependencies=[Depends(verify_access_code)])
def create_asset(payload: AssetPayload):
    conn = None
    try:
        conn = get_db_conn()
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                """
                INSERT INTO klm_branch_assets (
                    asset_tag, asset_name, category, status, brand_model, serial_no,
                    assigned_to, invoice_no, purchase_date, warranty_expiry, purchase_value,
                    condition, notes
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                RETURNING id, asset_tag, asset_name, category, status, brand_model, serial_no,
                          assigned_to, invoice_no, purchase_date, warranty_expiry, purchase_value,
                          condition, notes, updated_at
                """,
                (
                    payload.asset_tag.strip(),
                    payload.asset_name.strip(),
                    payload.category.strip(),
                    payload.status.strip(),
                    (payload.brand_model or "").strip(),
                    (payload.serial_no or "").strip(),
                    (payload.assigned_to or "General").strip() or "General",
                    (payload.invoice_no or "").strip(),
                    payload.purchase_date,
                    payload.warranty_expiry,
                    payload.purchase_value if payload.purchase_value is not None else 0.0,
                    (payload.condition or "Good").strip(),
                    (payload.notes or "").strip(),
                ),
            )
            row = cur.fetchone()
        conn.commit()
        return {"success": True, "asset": _serialize(row)}
    except psycopg2.errors.UniqueViolation:
        if conn:
            conn.rollback()
        raise HTTPException(status_code=409, detail=f'Asset Tag "{payload.asset_tag.strip()}" already exists.')
    except Exception as e:
        if conn:
            conn.rollback()
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        if conn:
            conn.close()


@router.put("/{asset_id}", dependencies=[Depends(verify_access_code)])
def update_asset(asset_id: int, payload: AssetPayload):
    conn = None
    try:
        conn = get_db_conn()
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(
                """
                UPDATE klm_branch_assets
                SET asset_tag = %s,
                    asset_name = %s,
                    category = %s,
                    status = %s,
                    brand_model = %s,
                    serial_no = %s,
                    assigned_to = %s,
                    invoice_no = %s,
                    purchase_date = %s,
                    warranty_expiry = %s,
                    purchase_value = %s,
                    condition = %s,
                    notes = %s,
                    updated_at = CURRENT_TIMESTAMP
                WHERE id = %s
                RETURNING id, asset_tag, asset_name, category, status, brand_model, serial_no,
                          assigned_to, invoice_no, purchase_date, warranty_expiry, purchase_value,
                          condition, notes, updated_at
                """,
                (
                    payload.asset_tag.strip(),
                    payload.asset_name.strip(),
                    payload.category.strip(),
                    payload.status.strip(),
                    (payload.brand_model or "").strip(),
                    (payload.serial_no or "").strip(),
                    (payload.assigned_to or "General").strip() or "General",
                    (payload.invoice_no or "").strip(),
                    payload.purchase_date,
                    payload.warranty_expiry,
                    payload.purchase_value if payload.purchase_value is not None else 0.0,
                    (payload.condition or "Good").strip(),
                    (payload.notes or "").strip(),
                    asset_id,
                ),
            )
            row = cur.fetchone()
            if not row:
                conn.rollback()
                raise HTTPException(status_code=404, detail="Asset not found.")
        conn.commit()
        return {"success": True, "asset": _serialize(row)}
    except HTTPException:
        raise
    except psycopg2.errors.UniqueViolation:
        if conn:
            conn.rollback()
        raise HTTPException(status_code=409, detail=f'Asset Tag "{payload.asset_tag.strip()}" already exists.')
    except Exception as e:
        if conn:
            conn.rollback()
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        if conn:
            conn.close()


@router.delete("/{asset_id}", dependencies=[Depends(verify_access_code)])
def delete_asset(asset_id: int):
    conn = None
    try:
        conn = get_db_conn()
        with conn.cursor() as cur:
            cur.execute("DELETE FROM klm_branch_assets WHERE id = %s RETURNING id", (asset_id,))
            deleted = cur.fetchone()
            if not deleted:
                conn.rollback()
                raise HTTPException(status_code=404, detail="Asset not found.")
        conn.commit()
        return {"success": True, "deleted_id": asset_id}
    except HTTPException:
        raise
    except Exception as e:
        if conn:
            conn.rollback()
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        if conn:
            conn.close()