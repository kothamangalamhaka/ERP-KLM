from datetime import date
from typing import Optional
from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel
from psycopg2.extras import RealDictCursor

from routers.Material_Shifting.material_shifting import (
    get_current_user,
    get_db_connection,
)

router = APIRouter(
    prefix="/py/material-shifting/expenses",
    tags=["Material Shifting Expenses"],
)


class ExpensePayload(BaseModel):
    expense_date: date
    particulars: str
    amount: float
    staff_name: Optional[str] = ""
    remark: Optional[str] = ""


def _serialize_row(row: dict) -> dict:
    return {
        "id": row["id"],
        "expense_date": row["expense_date"].isoformat() if row.get("expense_date") else "",
        "particulars": row.get("particulars") or "",
        "amount": float(row.get("amount") or 0),
        "staff_name": row.get("staff_name") or "",
        "remark": row.get("remark") or "",
        "created_by": row.get("created_by") or "",
        "created_at": row["created_at"].isoformat() if row.get("created_at") else "",
        "updated_at": row["updated_at"].isoformat() if row.get("updated_at") else "",
    }


@router.get("")
def list_expenses(
    q: Optional[str] = Query(default=None),
    from_date: Optional[str] = Query(default=None),
    to_date: Optional[str] = Query(default=None),
    user: dict = Depends(get_current_user),
):
    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor(cursor_factory=RealDictCursor)

        where = []
        params = []

        if q and q.strip():
            like = f"%{q.strip()}%"
            where.append(
                "(particulars ILIKE %s OR staff_name ILIKE %s OR remark ILIKE %s)"
            )
            params.extend([like, like, like])

        if from_date and from_date.strip():
            where.append("expense_date >= %s")
            params.append(from_date.strip())

        if to_date and to_date.strip():
            where.append("expense_date <= %s")
            params.append(to_date.strip())

        where_sql = f"WHERE {' AND '.join(where)}" if where else ""
        cur.execute(
            f"""
            SELECT id, expense_date, particulars, amount, staff_name, remark,
                   created_by, created_at, updated_at
            FROM material_shifting_expenses
            {where_sql}
            ORDER BY expense_date DESC, id DESC
            """,
            params,
        )
        rows = [_serialize_row(r) for r in cur.fetchall()]
        total_amount = round(sum(r["amount"] for r in rows), 2)

        cur.execute(
            """
            SELECT DISTINCT TRIM(particulars) AS val
            FROM material_shifting_expenses
            WHERE TRIM(particulars) <> ''
            ORDER BY val ASC
            """
        )
        particular_suggestions = [r["val"] for r in cur.fetchall()]

        cur.execute(
            """
            SELECT DISTINCT TRIM(staff_name) AS val
            FROM material_shifting_expenses
            WHERE TRIM(staff_name) <> ''
            ORDER BY val ASC
            """
        )
        staff_suggestions = [r["val"] for r in cur.fetchall()]

        return {
            "expenses": rows,
            "total_amount": total_amount,
            "particular_suggestions": particular_suggestions,
            "staff_suggestions": staff_suggestions,
        }
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()


@router.post("")
def create_expense(
    payload: ExpensePayload,
    user: dict = Depends(get_current_user),
):
    particulars = (payload.particulars or "").strip()
    if not particulars:
        raise HTTPException(status_code=400, detail="Particulars is required.")

    staff_name = (payload.staff_name or "").strip()
    remark = (payload.remark or "").strip()
    amount = round(float(payload.amount or 0), 2)
    created_by = (user.get("full_name") or user.get("username") or "").strip()

    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor(cursor_factory=RealDictCursor)
        cur.execute(
            """
            INSERT INTO material_shifting_expenses
                (expense_date, particulars, amount, staff_name, remark, created_by)
            VALUES (%s, %s, %s, %s, %s, %s)
            RETURNING id, expense_date, particulars, amount, staff_name, remark,
                      created_by, created_at, updated_at
            """,
            (payload.expense_date, particulars, amount, staff_name, remark, created_by),
        )
        row = cur.fetchone()
        conn.commit()
        return {"expense": _serialize_row(row)}
    except Exception:
        if conn:
            conn.rollback()
        raise
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()


@router.put("/{expense_id}")
def update_expense(
    expense_id: int,
    payload: ExpensePayload,
    user: dict = Depends(get_current_user),
):
    particulars = (payload.particulars or "").strip()
    if not particulars:
        raise HTTPException(status_code=400, detail="Particulars is required.")

    staff_name = (payload.staff_name or "").strip()
    remark = (payload.remark or "").strip()
    amount = round(float(payload.amount or 0), 2)

    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor(cursor_factory=RealDictCursor)
        cur.execute(
            """
            UPDATE material_shifting_expenses
            SET expense_date = %s,
                particulars = %s,
                amount = %s,
                staff_name = %s,
                remark = %s,
                updated_at = CURRENT_TIMESTAMP
            WHERE id = %s
            RETURNING id, expense_date, particulars, amount, staff_name, remark,
                      created_by, created_at, updated_at
            """,
            (payload.expense_date, particulars, amount, staff_name, remark, expense_id),
        )
        row = cur.fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Expense record not found.")
        conn.commit()
        return {"expense": _serialize_row(row)}
    except HTTPException:
        raise
    except Exception:
        if conn:
            conn.rollback()
        raise
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()


@router.delete("/{expense_id}")
def delete_expense(
    expense_id: int,
    user: dict = Depends(get_current_user),
):
    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor(cursor_factory=RealDictCursor)
        cur.execute(
            "DELETE FROM material_shifting_expenses WHERE id = %s RETURNING id",
            (expense_id,),
        )
        deleted = cur.fetchone()
        if not deleted:
            raise HTTPException(status_code=404, detail="Expense record not found.")
        conn.commit()
        return {"deleted_id": deleted["id"]}
    except HTTPException:
        raise
    except Exception:
        if conn:
            conn.rollback()
        raise
    finally:
        if cur:
            cur.close()
        if conn:
            conn.close()