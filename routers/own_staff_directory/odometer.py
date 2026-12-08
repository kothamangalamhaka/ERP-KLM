import os
import re
import io
import json
import uuid
import base64
import urllib.request
import csv
import difflib
from datetime import datetime, date
from typing import Optional, List

import jwt
import psycopg2
from psycopg2.extras import RealDictCursor
from pydantic import BaseModel
from fastapi import APIRouter, HTTPException, Header, Depends, Query, UploadFile, File, Form
from fastapi.responses import Response
import openpyxl
from pypdf import PdfReader
from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
from openpyxl.utils import get_column_letter

router = APIRouter(
    prefix="/py/staff-odometer",
    tags=["Staff Odometer Tracker"],
)

JWT_SECRET = os.getenv("JWT_SECRET")
JWT_ALGO = "HS256"

BASE_DIR = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
UPLOAD_DIR = os.path.join(BASE_DIR, "public", "uploads", "Staff_Odometer")
FUEL_STATEMENT_UPLOAD_DIR = os.path.join(BASE_DIR, "public", "uploads", "odometer", "fuelstatement")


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


def sanitize_excel_cell(value):
    if value is None:
        return ""
    if isinstance(value, str) and value.startswith(("=", "+", "-", "@", "\t", "\r")):
        return "'" + value
    return value


def parse_ym(ym_str: str) -> str:
    if not re.match(r"^\d{4}-(0[1-9]|1[0-2])$", (ym_str or "").strip()):
        raise HTTPException(status_code=400, detail="Invalid month format. Expected YYYY-MM.")
    return ym_str.strip()


def parse_optional_date(val: Optional[str]) -> Optional[date]:
    s = (val or "").strip()
    if not s:
        return None
    try:
        return datetime.strptime(s, "%Y-%m-%d").date()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid date format. Expected YYYY-MM-DD.")


def parse_required_date(val: str) -> date:
    try:
        return datetime.strptime((val or "").strip(), "%Y-%m-%d").date()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid date format. Expected YYYY-MM-DD.")


def prev_ym(ym_str: str) -> str:
    y, m = map(int, ym_str.split("-"))
    if m == 1:
        return f"{y - 1}-12"
    return f"{y}-{m - 1:02d}"


def month_range(from_ym: str, to_ym: str) -> list:
    fy, fm = map(int, parse_ym(from_ym).split("-"))
    ty, tm = map(int, parse_ym(to_ym).split("-"))
    if (fy, fm) > (ty, tm):
        raise HTTPException(status_code=400, detail="From Month cannot be after To Month.")
    months = []
    y, m = fy, fm
    while (y, m) <= (ty, tm):
        months.append(f"{y}-{m:02d}")
        if len(months) > 24:
            raise HTTPException(status_code=400, detail="Period range cannot exceed 24 months.")
        m += 1
        if m > 12:
            m = 1
            y += 1
    return months


def format_period_date(d: Optional[date]) -> str:
    if not d:
        return ""
    return d.strftime("%Y-%b-%d")


def save_photo_base64(photo_base64: Optional[str]) -> Optional[str]:
    if not photo_base64:
        return None
    match = re.match(
        r"^data:image/(png|jpeg|jpg|webp);base64,(.+)$",
        photo_base64.strip(),
        re.IGNORECASE | re.DOTALL,
    )
    if not match:
        raise HTTPException(status_code=400, detail="Invalid image format. Only PNG, JPG, or WEBP allowed.")
    ext = match.group(1).lower()
    if ext == "jpeg":
        ext = "jpg"
    try:
        img_bytes = base64.b64decode(match.group(2), validate=True)
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid base64 image data.")
    if len(img_bytes) > 5 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="Image size exceeds 5 MB limit.")

    os.makedirs(UPLOAD_DIR, exist_ok=True)
    filename = f"odo_{uuid.uuid4().hex}.{ext}"
    filepath = os.path.join(UPLOAD_DIR, filename)
    with open(filepath, "wb") as f:
        f.write(img_bytes)
    return f"/uploads/Staff_Odometer/{filename}"


def remove_old_photo(photo_path: Optional[str]):
    if not photo_path or not photo_path.startswith("/uploads/Staff_Odometer/"):
        return
    full_path = os.path.join(UPLOAD_DIR, os.path.basename(photo_path))
    if os.path.isfile(full_path):
        try:
            os.remove(full_path)
        except Exception:
            pass


def recognize_odometer_with_gemini(img_bytes: bytes, mime_type: str) -> Optional[float]:
    api_key = (os.getenv("GEMINI_API_KEY") or "").strip()
    if not api_key:
        return None

    prompt = (
        "Read the vehicle odometer / HMR numeric reading shown in this dashboard photo.\n"
        "Return ONLY valid JSON: {\"reading\": <number or null>, \"confidence\": \"high|medium|low\"}.\n"
        "Extract the main total odometer/HMR digits (ignore trip A/B if main ODO is visible). "
        "If completely unreadable, return {\"reading\": null, \"confidence\": \"low\"}."
    )
    body = {
        "contents": [
            {
                "parts": [
                    {"text": prompt},
                    {
                        "inline_data": {
                            "mime_type": mime_type,
                            "data": base64.b64encode(img_bytes).decode("ascii"),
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
    payload_bytes = json.dumps(body).encode("utf-8")
    for model_name in (
        "gemini-2.5-flash",
        "gemini-2.5-flash-lite",
        "gemini-3-flash-preview",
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
            with urllib.request.urlopen(req, timeout=20) as resp:
                resp_json = json.loads(resp.read().decode("utf-8"))
            text_out = (
                resp_json.get("candidates", [{}])[0]
                .get("content", {})
                .get("parts", [{}])[0]
                .get("text", "")
            ).strip()
            if not text_out:
                continue
            parsed = json.loads(text_out)
            val = parsed.get("reading")
            if val is not None:
                return float(val)
        except Exception:
            continue
    return None


def upsert_closing_month_log(
    cur,
    odo_staff_id: int,
    vehicle_id: int,
    month_ym: str,
    closing_hmr: float,
    photo_path: Optional[str],
    ai_reading: Optional[float],
    ai_mismatch_ack: bool,
    created_by: str,
):
    cur.execute(
        """
        SELECT id, hmr_start, fuel_amount, photo_path
        FROM staff_odometer_monthly_logs
        WHERE vehicle_id = %s AND month_ym = %s
        """,
        (vehicle_id, month_ym),
    )
    existing = cur.fetchone()
    if existing:
        hmr_start = float(existing["hmr_start"] or 0)
        if closing_hmr < hmr_start:
            raise HTTPException(
                status_code=400,
                detail=f"Closing HMR ({closing_hmr}) cannot be less than {month_ym} HMR Start ({hmr_start}).",
            )
        dist = round(closing_hmr - hmr_start, 2)
        fuel = float(existing["fuel_amount"] or 0)
        mileage = round(dist / fuel, 2) if fuel > 0 else 0.0
        final_photo = photo_path or existing.get("photo_path")
        cur.execute(
            """
            UPDATE staff_odometer_monthly_logs
            SET hmr_end = %s,
                distance_covered = %s,
                mileage_earned = %s,
                ai_reading = COALESCE(%s, ai_reading),
                ai_mismatch_ack = %s,
                photo_path = %s,
                updated_at = NOW()
            WHERE id = %s
            """,
            (closing_hmr, dist, mileage, ai_reading, ai_mismatch_ack, final_photo, existing["id"]),
        )
    else:
        cur.execute(
            """
            SELECT hmr_end
            FROM staff_odometer_monthly_logs
            WHERE vehicle_id = %s AND month_ym < %s
            ORDER BY month_ym DESC
            LIMIT 1
            """,
            (vehicle_id, month_ym),
        )
        prev = cur.fetchone()
        if prev and prev["hmr_end"] is not None:
            hmr_start = float(prev["hmr_end"])
        else:
            cur.execute("SELECT start_hmr FROM staff_odometer_vehicles WHERE id = %s", (vehicle_id,))
            v_row = cur.fetchone()
            hmr_start = float(v_row["start_hmr"] or 0) if v_row else 0.0
        if closing_hmr < hmr_start:
            raise HTTPException(
                status_code=400,
                detail=f"Closing HMR ({closing_hmr}) cannot be less than HMR Start ({hmr_start}).",
            )
        dist = round(closing_hmr - hmr_start, 2)
        cur.execute(
            """
            INSERT INTO staff_odometer_monthly_logs (
                odo_staff_id, vehicle_id, month_ym, hmr_start, hmr_end,
                distance_covered, fuel_amount, mileage_earned,
                ai_reading, ai_mismatch_ack, photo_path, created_by
            )
            VALUES (%s, %s, %s, %s, %s, %s, 0, 0, %s, %s, %s, %s)
            """,
            (
                odo_staff_id,
                vehicle_id,
                month_ym,
                hmr_start,
                closing_hmr,
                dist,
                ai_reading,
                ai_mismatch_ack,
                photo_path,
                created_by,
            ),
        )


def seed_start_month_log(
    cur,
    odo_staff_id: int,
    vehicle_id: int,
    month_ym: str,
    start_hmr: float,
    photo_path: Optional[str],
    ai_reading: Optional[float],
    ai_mismatch_ack: bool,
    created_by: str,
):
    cur.execute(
        """
        INSERT INTO staff_odometer_monthly_logs (
            odo_staff_id, vehicle_id, month_ym, hmr_start, hmr_end,
            distance_covered, fuel_amount, mileage_earned,
            ai_reading, ai_mismatch_ack, photo_path, created_by
        )
        VALUES (%s, %s, %s, %s, %s, 0, 0, 0, %s, %s, %s, %s)
        ON CONFLICT (vehicle_id, month_ym) DO NOTHING
        """,
        (
            odo_staff_id,
            vehicle_id,
            month_ym,
            start_hmr,
            start_hmr,
            ai_reading,
            ai_mismatch_ack,
            photo_path,
            created_by,
        ),
    )


class RecognizePayload(BaseModel):
    photo_base64: str


class AddStaffPayload(BaseModel):
    employee_id: Optional[int] = None
    staff_name: Optional[str] = None
    mobile_no: Optional[str] = None
    vehicle_type: Optional[str] = None
    fuel_type: Optional[str] = None
    plate_no: Optional[str] = None
    chassis_no: Optional[str] = None
    serial_no: Optional[str] = None
    insurance_expiry: Optional[str] = None
    fahs_expiry: Optional[str] = None
    start_date: str
    start_hmr: float = 0.0


class ReplaceEquipmentPayload(BaseModel):
    staff_id: int
    old_end_date: str
    old_closing_hmr: float
    old_photo_base64: Optional[str] = None
    old_ai_reading: Optional[float] = None
    old_ai_mismatch_ack: Optional[bool] = False
    new_start_date: str
    new_start_hmr: float = 0.0
    new_photo_base64: Optional[str] = None
    new_ai_reading: Optional[float] = None
    new_ai_mismatch_ack: Optional[bool] = False
    vehicle_type: str
    fuel_type: Optional[str] = None
    plate_no: str
    chassis_no: Optional[str] = None
    serial_no: Optional[str] = None
    insurance_expiry: Optional[str] = None
    fahs_expiry: Optional[str] = None


class ReleaseEquipmentPayload(BaseModel):
    staff_id: int
    release_date: str
    closing_hmr: float
    photo_base64: Optional[str] = None
    ai_reading: Optional[float] = None
    ai_mismatch_ack: Optional[bool] = False


class NewEquipmentPayload(BaseModel):
    staff_id: int
    start_date: str
    start_hmr: float = 0.0
    photo_base64: Optional[str] = None
    ai_reading: Optional[float] = None
    ai_mismatch_ack: Optional[bool] = False
    vehicle_type: str
    fuel_type: Optional[str] = None
    plate_no: str
    chassis_no: Optional[str] = None
    serial_no: Optional[str] = None
    insurance_expiry: Optional[str] = None
    fahs_expiry: Optional[str] = None


class MonthlyReadingPayload(BaseModel):
    staff_id: int
    vehicle_id: int
    month_ym: str
    hmr_start: float
    hmr_end: float
    fuel_amount: float = 0.0
    remarks: Optional[str] = None
    photo_base64: Optional[str] = None
    ai_reading: Optional[float] = None
    ai_mismatch_ack: Optional[bool] = False
    clear_photo: Optional[bool] = False


class UpdateExpiryPayload(BaseModel):
    staff_id: int
    mobile_no: Optional[str] = None
    plate_no: Optional[str] = None
    chassis_no: Optional[str] = None
    serial_no: Optional[str] = None
    insurance_expiry: Optional[str] = None
    fahs_expiry: Optional[str] = None


class UpdateStaffPayload(BaseModel):
    staff_name: str
    mobile_no: Optional[str] = None
    vehicle_id: Optional[int] = None
    vehicle_type: Optional[str] = None
    fuel_type: Optional[str] = None
    plate_no: Optional[str] = None
    chassis_no: Optional[str] = None
    serial_no: Optional[str] = None
    start_date: Optional[str] = None
    start_hmr: Optional[float] = None
    insurance_expiry: Optional[str] = None
    fahs_expiry: Optional[str] = None


@router.post("/recognize")
def recognize_odometer(payload: RecognizePayload, user=Depends(verify_jwt)):
    match = re.match(
        r"^data:(image/(?:png|jpeg|jpg|webp));base64,(.+)$",
        (payload.photo_base64 or "").strip(),
        re.IGNORECASE | re.DOTALL,
    )
    if not match:
        raise HTTPException(status_code=400, detail="Invalid image format.")
    mime_type = match.group(1).lower()
    if mime_type == "image/jpg":
        mime_type = "image/jpeg"
    try:
        img_bytes = base64.b64decode(match.group(2), validate=True)
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid base64 image data.")

    reading = recognize_odometer_with_gemini(img_bytes, mime_type)
    return {
        "success": True,
        "ai_reading": reading,
        "message": "Reading recognized." if reading is not None else "Could not auto-read odometer; please enter manually.",
    }


def sync_odometer_from_employees(cur):
    cur.execute(
        """
        SELECT id, unique_id, name, mobile, vehicle_model, plate_no, chassis_no,
               serial_no, vehicle_purchase_date, vehicle_sold_date, vehicle_status, released_date
        FROM employees
        ORDER BY id ASC
        """
    )
    emp_rows = cur.fetchall()
    cur.execute("SELECT id, employee_id, staff_code FROM staff_odometer_staff")
    odo_by_emp = {}
    odo_by_code = {}
    for s in cur.fetchall():
        if s.get("employee_id"):
            odo_by_emp[s["employee_id"]] = s["id"]
        if s.get("staff_code"):
            odo_by_code[str(s["staff_code"]).strip().upper()] = s["id"]

    cur.execute(
        """
        SELECT employee_id, vehicle_model, plate_no, chassis_no, serial_no,
               purchase_date, sold_date, status
        FROM employee_vehicle_history
        WHERE plate_no IS NOT NULL AND TRIM(plate_no) <> ''
        ORDER BY COALESCE(purchase_date, '1970-01-01'::date) ASC, id ASC
        """
    )
    hist_by_emp = {}
    for h in cur.fetchall():
        hist_by_emp.setdefault(h["employee_id"], []).append(h)

    for e in emp_rows:
        emp_id = e["id"]
        code = (e.get("unique_id") or f"EMP-{emp_id}").strip()
        name = (e.get("name") or "").strip()
        mob = (e.get("mobile") or "").strip() or None
        plate = (e.get("plate_no") or "").strip()
        v_model = (e.get("vehicle_model") or "").strip()
        is_released = e.get("released_date") is not None or str(e.get("vehicle_status") or "").strip().lower() == "sold"
        emp_hist = hist_by_emp.get(emp_id, [])

        odo_sid = odo_by_emp.get(emp_id) or odo_by_code.get(code.upper())
        if not odo_sid:
            if not plate and not v_model and not emp_hist:
                continue
            cur.execute(
                """
                INSERT INTO staff_odometer_staff (employee_id, staff_code, staff_name, mobile_no)
                VALUES (%s, %s, %s, %s)
                RETURNING id
                """,
                (emp_id, code, name, mob),
            )
            odo_sid = cur.fetchone()["id"]
            odo_by_emp[emp_id] = odo_sid
        else:
            cur.execute(
                """
                UPDATE staff_odometer_staff
                SET employee_id = %s, staff_code = %s, staff_name = %s, mobile_no = %s
                WHERE id = %s
                """,
                (emp_id, code, name, mob, odo_sid),
            )

        if is_released:
            end_dt = e.get("released_date") or e.get("vehicle_sold_date") or date.today()
            cur.execute(
                """
                UPDATE staff_odometer_vehicles
                SET is_running = FALSE, end_date = COALESCE(end_date, %s)
                WHERE odo_staff_id = %s AND is_running = TRUE
                """,
                (end_dt, odo_sid),
            )
        elif plate:
            cur.execute(
                """
                SELECT id FROM staff_odometer_vehicles
                WHERE odo_staff_id = %s AND UPPER(TRIM(COALESCE(plate_no, ''))) = UPPER(TRIM(%s))
                ORDER BY id DESC LIMIT 1
                """,
                (odo_sid, plate),
            )
            match_v = cur.fetchone()
            if match_v:
                cur.execute(
                    """
                    UPDATE staff_odometer_vehicles
                    SET is_running = FALSE, end_date = COALESCE(end_date, %s)
                    WHERE odo_staff_id = %s AND is_running = TRUE AND id <> %s
                    """,
                    (date.today(), odo_sid, match_v["id"]),
                )
                cur.execute(
                    """
                    UPDATE staff_odometer_vehicles
                    SET vehicle_type = COALESCE(NULLIF(%s, ''), vehicle_type),
                        chassis_no = COALESCE(NULLIF(%s, ''), chassis_no),
                        serial_no = COALESCE(NULLIF(%s, ''), serial_no),
                        is_running = TRUE,
                        end_date = NULL
                    WHERE id = %s
                    """,
                    (v_model, (e.get("chassis_no") or "").strip(), (e.get("serial_no") or "").strip(), match_v["id"]),
                )
            else:
                cur.execute(
                    """
                    UPDATE staff_odometer_vehicles
                    SET is_running = FALSE, end_date = COALESCE(end_date, %s)
                    WHERE odo_staff_id = %s AND is_running = TRUE
                    """,
                    (date.today(), odo_sid),
                )
                cur.execute(
                    """
                    INSERT INTO staff_odometer_vehicles (
                        odo_staff_id, vehicle_type, fuel_type, plate_no, chassis_no, serial_no,
                        start_date, start_hmr, is_running
                    )
                    VALUES (%s, %s, 'Petrol', %s, %s, %s, %s, 0, TRUE)
                    """,
                    (
                        odo_sid,
                        v_model or "-",
                        plate,
                        (e.get("chassis_no") or "").strip() or None,
                        (e.get("serial_no") or "").strip() or None,
                        e.get("vehicle_purchase_date") or date.today(),
                    ),
                )

        for hv in emp_hist:
            h_plate = (hv.get("plate_no") or "").strip()
            if not h_plate:
                continue
            h_running = str(hv.get("status") or "").strip().lower() == "active" and not is_released
            cur.execute(
                """
                SELECT id FROM staff_odometer_vehicles
                WHERE odo_staff_id = %s AND UPPER(TRIM(COALESCE(plate_no, ''))) = UPPER(TRIM(%s))
                ORDER BY id DESC LIMIT 1
                """,
                (odo_sid, h_plate),
            )
            hv_row = cur.fetchone()
            if hv_row:
                cur.execute(
                    """
                    UPDATE staff_odometer_vehicles
                    SET start_date = COALESCE(%s, start_date),
                        end_date = CASE WHEN %s THEN NULL ELSE COALESCE(%s, end_date) END,
                        is_running = %s
                    WHERE id = %s
                    """,
                    (hv.get("purchase_date"), h_running, hv.get("sold_date"), h_running, hv_row["id"]),
                )
            else:
                cur.execute(
                    """
                    INSERT INTO staff_odometer_vehicles (
                        odo_staff_id, vehicle_type, fuel_type, plate_no, chassis_no, serial_no,
                        start_date, end_date, start_hmr, is_running
                    )
                    VALUES (%s, %s, 'Petrol', %s, %s, %s, %s, %s, 0, %s)
                    """,
                    (
                        odo_sid,
                        (hv.get("vehicle_model") or "").strip() or "-",
                        h_plate,
                        (hv.get("chassis_no") or "").strip() or None,
                        (hv.get("serial_no") or "").strip() or None,
                        hv.get("purchase_date") or date.today(),
                        None if h_running else hv.get("sold_date"),
                        h_running,
                    ),
                )


@router.get("/staff-options")
def get_staff_options(user=Depends(verify_jwt)):
    conn = get_db_connection()
    try:
        with conn.cursor() as cur:
            sync_odometer_from_employees(cur)
            conn.commit()
            cur.execute(
                """
                SELECT id, unique_id, name, mobile, vehicle_model, plate_no, chassis_no,
                       serial_no,
                       TO_CHAR(insurance_expiry, 'YYYY-MM-DD') AS insurance_expiry,
                       TO_CHAR(fahs_expiry, 'YYYY-MM-DD') AS fahs_expiry
                FROM employees
                WHERE released_date IS NULL
                ORDER BY name ASC
                """
            )
            emp_rows = cur.fetchall()

            cur.execute(
                """
                SELECT
                    s.id,
                    s.staff_code,
                    s.staff_name,
                    s.employee_id,
                    EXISTS (
                        SELECT 1 FROM staff_odometer_vehicles av
                        WHERE av.odo_staff_id = s.id AND av.is_running = TRUE
                    ) AS has_active_eq
                FROM staff_odometer_staff s
                ORDER BY s.staff_name ASC
                """
            )
            odo_staff = cur.fetchall()

            cur.execute(
                """
                SELECT id, odo_staff_id, vehicle_type, fuel_type, plate_no, chassis_no, serial_no,
                       start_hmr, is_running,
                       TO_CHAR(start_date, 'YYYY-MM-DD') AS start_date,
                       TO_CHAR(end_date, 'YYYY-MM-DD') AS end_date
                FROM staff_odometer_vehicles
                ORDER BY is_running DESC, start_date DESC, id DESC
                """
            )
            vehicles = cur.fetchall()

            return {
                "success": True,
                "employees": emp_rows,
                "odo_staff": odo_staff,
                "vehicles": vehicles,
            }
    finally:
        conn.close()


@router.post("/staff")
def add_staff(payload: AddStaffPayload, user=Depends(verify_jwt)):
    start_dt = parse_required_date(payload.start_date)
    if payload.start_hmr < 0:
        raise HTTPException(status_code=400, detail="Start HMR cannot be negative.")
    created_by = user.get("username") or "unknown"

    conn = get_db_connection()
    try:
        with conn.cursor() as cur:
            emp_id = payload.employee_id
            staff_name = (payload.staff_name or "").strip()
            mobile_no = (payload.mobile_no or "").strip() or None
            staff_code = None
            v_type = (payload.vehicle_type or "").strip() or None
            plate = (payload.plate_no or "").strip() or None
            chassis = (payload.chassis_no or "").strip() or None
            serial = (payload.serial_no or "").strip() or None
            ins_exp = parse_optional_date(payload.insurance_expiry)
            fahs_exp = parse_optional_date(payload.fahs_expiry)

            if emp_id:
                cur.execute(
                    """
                    SELECT id, unique_id, name, mobile, vehicle_model, plate_no, chassis_no,
                           serial_no, insurance_expiry, fahs_expiry
                    FROM employees WHERE id = %s
                    """,
                    (emp_id,),
                )
                emp = cur.fetchone()
                if not emp:
                    raise HTTPException(status_code=404, detail="Employee not found.")
                staff_code = emp["unique_id"]
                staff_name = emp["name"]
                mobile_no = mobile_no or emp.get("mobile")
                v_type = v_type or emp.get("vehicle_model")
                plate = plate or emp.get("plate_no")
                chassis = chassis or emp.get("chassis_no")
                serial = serial or emp.get("serial_no")
                ins_exp = ins_exp or emp.get("insurance_expiry")
                fahs_exp = fahs_exp or emp.get("fahs_expiry")
            else:
                if not staff_name:
                    raise HTTPException(status_code=400, detail="Staff name is required.")
                cur.execute(
                    """
                    SELECT COALESCE(MAX(CAST(substring(staff_code FROM '([0-9]+)$') AS INTEGER)), 0) AS max_num
                    FROM staff_odometer_staff
                    WHERE staff_code LIKE 'ODO-%'
                    """
                )
                next_num = (cur.fetchone()["max_num"] or 0) + 1
                staff_code = f"ODO-{next_num:03d}"

            cur.execute(
                """
                INSERT INTO staff_odometer_staff (employee_id, staff_code, staff_name, mobile_no)
                VALUES (%s, %s, %s, %s)
                RETURNING id
                """,
                (emp_id, staff_code, staff_name, mobile_no),
            )
            odo_staff_id = cur.fetchone()["id"]

            f_type = (payload.fuel_type or "").strip() or None
            cur.execute(
                """
                INSERT INTO staff_odometer_vehicles (
                    odo_staff_id, vehicle_type, fuel_type, plate_no, chassis_no, serial_no,
                    insurance_expiry, fahs_expiry, start_date, start_hmr, is_running
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, TRUE)
                RETURNING id
                """,
                (odo_staff_id, v_type, f_type, plate, chassis, serial, ins_exp, fahs_exp, start_dt, payload.start_hmr),
            )
            veh_id = cur.fetchone()["id"]
            if payload.start_hmr > 0:
                seed_start_month_log(
                    cur, odo_staff_id, veh_id, start_dt.strftime("%Y-%m"),
                    payload.start_hmr, None, None, False, created_by,
                )
            conn.commit()
            return {"success": True, "staff_id": odo_staff_id, "staff_code": staff_code}
    except HTTPException:
        conn.rollback()
        raise
    except Exception as e:
        conn.rollback()
        raise HTTPException(status_code=500, detail=f"Failed to add staff: {str(e)}")
    finally:
        conn.close()


@router.post("/replace-equipment")
def replace_equipment(payload: ReplaceEquipmentPayload, user=Depends(verify_jwt)):
    old_end_dt = parse_required_date(payload.old_end_date)
    new_start_dt = parse_required_date(payload.new_start_date)
    if payload.old_closing_hmr < 0 or payload.new_start_hmr < 0:
        raise HTTPException(status_code=400, detail="HMR readings cannot be negative.")

    old_photo = save_photo_base64(payload.old_photo_base64)
    new_photo = save_photo_base64(payload.new_photo_base64)
    created_by = user.get("username") or "unknown"

    conn = get_db_connection()
    try:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT id FROM staff_odometer_vehicles WHERE odo_staff_id = %s AND is_running = TRUE ORDER BY id DESC LIMIT 1",
                (payload.staff_id,),
            )
            old_veh = cur.fetchone()
            if not old_veh:
                raise HTTPException(status_code=400, detail="No active vehicle found for this staff to replace.")

            old_veh_id = old_veh["id"]
            upsert_closing_month_log(
                cur,
                payload.staff_id,
                old_veh_id,
                old_end_dt.strftime("%Y-%m"),
                payload.old_closing_hmr,
                old_photo,
                payload.old_ai_reading,
                bool(payload.old_ai_mismatch_ack),
                created_by,
            )

            cur.execute(
                """
                UPDATE staff_odometer_vehicles
                SET end_date = %s,
                    release_hmr = %s,
                    release_photo_path = %s,
                    is_running = FALSE
                WHERE id = %s
                """,
                (old_end_dt, payload.old_closing_hmr, old_photo, old_veh_id),
            )

            ins_exp = parse_optional_date(payload.insurance_expiry)
            fahs_exp = parse_optional_date(payload.fahs_expiry)
            cur.execute(
                """
                INSERT INTO staff_odometer_vehicles (
                    odo_staff_id, vehicle_type, fuel_type, plate_no, chassis_no, serial_no,
                    insurance_expiry, fahs_expiry, start_date, start_hmr, start_photo_path, is_running
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, TRUE)
                RETURNING id
                """,
                (
                    payload.staff_id,
                    payload.vehicle_type.strip(),
                    (payload.fuel_type or "").strip() or None,
                    payload.plate_no.strip(),
                    (payload.chassis_no or "").strip() or None,
                    (payload.serial_no or "").strip() or None,
                    ins_exp,
                    fahs_exp,
                    new_start_dt,
                    payload.new_start_hmr,
                    new_photo,
                ),
            )
            new_veh_id = cur.fetchone()["id"]
            seed_start_month_log(
                cur,
                payload.staff_id,
                new_veh_id,
                new_start_dt.strftime("%Y-%m"),
                payload.new_start_hmr,
                new_photo,
                payload.new_ai_reading,
                bool(payload.new_ai_mismatch_ack),
                created_by,
            )
            conn.commit()
            return {"success": True, "message": "Equipment replaced and both odometer readings saved."}
    except HTTPException:
        conn.rollback()
        remove_old_photo(old_photo)
        remove_old_photo(new_photo)
        raise
    except Exception as e:
        conn.rollback()
        remove_old_photo(old_photo)
        remove_old_photo(new_photo)
        raise HTTPException(status_code=500, detail=f"Failed to replace equipment: {str(e)}")
    finally:
        conn.close()


@router.post("/release-equipment")
def release_equipment(payload: ReleaseEquipmentPayload, user=Depends(verify_jwt)):
    rel_dt = parse_required_date(payload.release_date)
    if payload.closing_hmr < 0:
        raise HTTPException(status_code=400, detail="Closing HMR cannot be negative.")

    photo_path = save_photo_base64(payload.photo_base64)
    created_by = user.get("username") or "unknown"

    conn = get_db_connection()
    try:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT id FROM staff_odometer_vehicles WHERE odo_staff_id = %s AND is_running = TRUE ORDER BY id DESC LIMIT 1",
                (payload.staff_id,),
            )
            old_veh = cur.fetchone()
            if not old_veh:
                raise HTTPException(status_code=400, detail="No active vehicle found for this staff.")

            old_veh_id = old_veh["id"]
            upsert_closing_month_log(
                cur,
                payload.staff_id,
                old_veh_id,
                rel_dt.strftime("%Y-%m"),
                payload.closing_hmr,
                photo_path,
                payload.ai_reading,
                bool(payload.ai_mismatch_ack),
                created_by,
            )

            cur.execute(
                """
                UPDATE staff_odometer_vehicles
                SET end_date = %s,
                    release_hmr = %s,
                    release_photo_path = %s,
                    is_running = FALSE
                WHERE id = %s
                """,
                (rel_dt, payload.closing_hmr, photo_path, old_veh_id),
            )
            conn.commit()
            return {"success": True, "message": "Equipment released and closing reading saved."}
    except HTTPException:
        conn.rollback()
        remove_old_photo(photo_path)
        raise
    except Exception as e:
        conn.rollback()
        remove_old_photo(photo_path)
        raise HTTPException(status_code=500, detail=f"Failed to release equipment: {str(e)}")
    finally:
        conn.close()


@router.post("/new-equipment")
def assign_new_equipment(payload: NewEquipmentPayload, user=Depends(verify_jwt)):
    start_dt = parse_required_date(payload.start_date)
    if payload.start_hmr < 0:
        raise HTTPException(status_code=400, detail="Starting HMR cannot be negative.")

    photo_path = save_photo_base64(payload.photo_base64)
    created_by = user.get("username") or "unknown"

    conn = get_db_connection()
    try:
        with conn.cursor() as cur:
            cur.execute("SELECT id FROM staff_odometer_staff WHERE id = %s", (payload.staff_id,))
            if not cur.fetchone():
                raise HTTPException(status_code=404, detail="Staff record not found.")

            cur.execute(
                "SELECT id FROM staff_odometer_vehicles WHERE odo_staff_id = %s AND is_running = TRUE",
                (payload.staff_id,),
            )
            if cur.fetchone():
                raise HTTPException(
                    status_code=400,
                    detail="Staff already has an active vehicle. Use Replace EQ or Release EQ first.",
                )

            ins_exp = parse_optional_date(payload.insurance_expiry)
            fahs_exp = parse_optional_date(payload.fahs_expiry)
            cur.execute(
                """
                INSERT INTO staff_odometer_vehicles (
                    odo_staff_id, vehicle_type, fuel_type, plate_no, chassis_no, serial_no,
                    insurance_expiry, fahs_expiry, start_date, start_hmr, start_photo_path, is_running
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, TRUE)
                RETURNING id
                """,
                (
                    payload.staff_id,
                    payload.vehicle_type.strip(),
                    (payload.fuel_type or "").strip() or None,
                    payload.plate_no.strip(),
                    (payload.chassis_no or "").strip() or None,
                    (payload.serial_no or "").strip() or None,
                    ins_exp,
                    fahs_exp,
                    start_dt,
                    payload.start_hmr,
                    photo_path,
                ),
            )
            new_veh_id = cur.fetchone()["id"]
            seed_start_month_log(
                cur,
                payload.staff_id,
                new_veh_id,
                start_dt.strftime("%Y-%m"),
                payload.start_hmr,
                photo_path,
                payload.ai_reading,
                bool(payload.ai_mismatch_ack),
                created_by,
            )
            conn.commit()
            return {"success": True, "message": "New equipment assigned and starting reading saved."}
    except HTTPException:
        conn.rollback()
        remove_old_photo(photo_path)
        raise
    except Exception as e:
        conn.rollback()
        remove_old_photo(photo_path)
        raise HTTPException(status_code=500, detail=f"Failed to assign new equipment: {str(e)}")
    finally:
        conn.close()


@router.get("/previous-reading")
def get_previous_reading(
    vehicle_id: int = Query(...),
    month_ym: str = Query(...),
    user=Depends(verify_jwt),
):
    ym = parse_ym(month_ym)
    p_ym = prev_ym(ym)
    conn = get_db_connection()
    try:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT hmr_start, hmr_end, fuel_amount, remarks, photo_path, ai_reading
                FROM staff_odometer_monthly_logs
                WHERE vehicle_id = %s AND month_ym = %s
                """,
                (vehicle_id, ym),
            )
            current = cur.fetchone()

            cur.execute(
                """
                SELECT hmr_end
                FROM staff_odometer_monthly_logs
                WHERE vehicle_id = %s AND month_ym < %s
                ORDER BY month_ym DESC
                LIMIT 1
                """,
                (vehicle_id, ym),
            )
            prev_row = cur.fetchone()
            if prev_row and prev_row["hmr_end"] is not None:
                suggested_start = float(prev_row["hmr_end"])
            else:
                cur.execute("SELECT start_hmr FROM staff_odometer_vehicles WHERE id = %s", (vehicle_id,))
                v_row = cur.fetchone()
                suggested_start = float(v_row["start_hmr"] or 0) if v_row else 0.0

            return {
                "success": True,
                "prev_month": p_ym,
                "suggested_hmr_start": suggested_start,
                "existing": {
                    "hmr_start": float(current["hmr_start"]),
                    "hmr_end": float(current["hmr_end"]),
                    "fuel_amount": float(current["fuel_amount"] or 0),
                    "remarks": current["remarks"] or "",
                    "photo_path": current["photo_path"],
                    "ai_reading": float(current["ai_reading"]) if current.get("ai_reading") is not None else None,
                } if current else None,
            }
    finally:
        conn.close()


@router.post("/monthly-reading")
def save_monthly_reading(payload: MonthlyReadingPayload, user=Depends(verify_jwt)):
    ym = parse_ym(payload.month_ym)
    if payload.hmr_start < 0 or payload.hmr_end < 0:
        raise HTTPException(status_code=400, detail="HMR readings cannot be negative.")
    if payload.hmr_end < payload.hmr_start:
        raise HTTPException(status_code=400, detail="HMR End must be greater than or equal to HMR Start.")
    if payload.fuel_amount < 0:
        raise HTTPException(status_code=400, detail="Fuel cannot be negative.")

    distance_covered = round(payload.hmr_end - payload.hmr_start, 2)
    fuel_amt = round(float(payload.fuel_amount or 0), 2)
    mileage_earned = round(distance_covered / fuel_amt, 2) if fuel_amt > 0 else 0.0

    new_photo = save_photo_base64(payload.photo_base64)
    created_by = user.get("username") or "unknown"

    conn = get_db_connection()
    try:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT id, odo_staff_id FROM staff_odometer_vehicles WHERE id = %s AND odo_staff_id = %s",
                (payload.vehicle_id, payload.staff_id),
            )
            if not cur.fetchone():
                raise HTTPException(status_code=404, detail="Vehicle not found for selected staff.")

            cur.execute(
                """
                SELECT id, photo_path, fuel_amount, avg_fuel_rate, fuel_cost
                FROM staff_odometer_monthly_logs
                WHERE vehicle_id = %s AND month_ym = %s
                """,
                (payload.vehicle_id, ym),
            )
            existing = cur.fetchone()

            final_photo = existing["photo_path"] if existing else None
            if new_photo:
                final_photo = new_photo
            elif payload.clear_photo:
                final_photo = None

            if existing:
                eff_fuel = fuel_amt if fuel_amt > 0 else float(existing.get("fuel_amount") or 0)
                eff_mileage = round(distance_covered / eff_fuel, 2) if eff_fuel > 0 else 0.0
                cur.execute(
                    """
                    UPDATE staff_odometer_monthly_logs
                    SET hmr_start = %s,
                        hmr_end = %s,
                        distance_covered = %s,
                        fuel_amount = %s,
                        mileage_earned = %s,
                        ai_reading = %s,
                        ai_mismatch_ack = %s,
                        photo_path = %s,
                        remarks = %s,
                        updated_at = NOW()
                    WHERE id = %s
                    """,
                    (
                        payload.hmr_start,
                        payload.hmr_end,
                        distance_covered,
                        eff_fuel,
                        eff_mileage,
                        payload.ai_reading,
                        bool(payload.ai_mismatch_ack),
                        final_photo,
                        (payload.remarks or "").strip() or None,
                        existing["id"],
                    ),
                )
            else:
                cur.execute(
                    """
                    INSERT INTO staff_odometer_monthly_logs (
                        odo_staff_id, vehicle_id, month_ym, hmr_start, hmr_end,
                        distance_covered, fuel_amount, mileage_earned,
                        ai_reading, ai_mismatch_ack, photo_path, remarks, created_by
                    )
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                    """,
                    (
                        payload.staff_id,
                        payload.vehicle_id,
                        ym,
                        payload.hmr_start,
                        payload.hmr_end,
                        distance_covered,
                        fuel_amt,
                        mileage_earned,
                        payload.ai_reading,
                        bool(payload.ai_mismatch_ack),
                        final_photo,
                        (payload.remarks or "").strip() or None,
                        created_by,
                    ),
                )

            conn.commit()
            if existing and (new_photo or payload.clear_photo) and existing["photo_path"] and existing["photo_path"] != final_photo:
                remove_old_photo(existing["photo_path"])

            return {"success": True, "message": "Monthly reading saved."}
    except HTTPException:
        conn.rollback()
        raise
    except Exception as e:
        conn.rollback()
        remove_old_photo(new_photo)
        raise HTTPException(status_code=500, detail=f"Failed to save reading: {str(e)}")
    finally:
        conn.close()


@router.get("/matrix")
def get_matrix(
    from_ym: str = Query(...),
    to_ym: str = Query(...),
    search: Optional[str] = Query(None),
    user=Depends(verify_jwt),
):
    months = month_range(from_ym, to_ym)
    conn = get_db_connection()
    try:
        with conn.cursor() as cur:
            sync_odometer_from_employees(cur)
            conn.commit()
            staff_sql = """
                SELECT id, employee_id, staff_code, staff_name, mobile_no
                FROM staff_odometer_staff
            """
            params = []
            if search and search.strip():
                q = f"%{search.strip()}%"
                staff_sql += """
                    WHERE staff_code ILIKE %s OR staff_name ILIKE %s
                       OR EXISTS (
                           SELECT 1 FROM staff_odometer_vehicles v
                           WHERE v.odo_staff_id = staff_odometer_staff.id
                             AND (COALESCE(v.plate_no, '') ILIKE %s OR COALESCE(v.vehicle_type, '') ILIKE %s OR COALESCE(v.chassis_no, '') ILIKE %s)
                       )
                """
                params.extend([q, q, q, q, q])
            staff_sql += " ORDER BY staff_code ASC, staff_name ASC"
            cur.execute(staff_sql, params)
            staff_rows = cur.fetchall()

            import calendar
            p_start = datetime.strptime(months[0] + "-01", "%Y-%m-%d").date()
            y_end, m_end = map(int, months[-1].split("-"))
            p_end = date(y_end, m_end, calendar.monthrange(y_end, m_end)[1])

            cur.execute(
                """
                SELECT id, odo_staff_id, vehicle_type, fuel_type, plate_no, chassis_no, start_date, end_date, is_running
                FROM staff_odometer_vehicles
                ORDER BY start_date ASC, id ASC
                """
            )
            veh_rows = cur.fetchall()
            veh_map = {}
            for v in veh_rows:
                v_start = v.get("start_date")
                v_end = v.get("end_date")
                if v_start and v_start > p_end:
                    continue
                if not v.get("is_running") and v_end and v_end < p_start:
                    continue
                start_lbl = format_period_date(v_start)
                end_lbl = "Running" if v.get("is_running") else format_period_date(v_end)
                period_str = f"{start_lbl} - {end_lbl}" if start_lbl else end_lbl
                veh_map.setdefault(v["odo_staff_id"], []).append(
                    {
                        "vehicle_id": v["id"],
                        "vehicle_type": v.get("vehicle_type") or "-",
                        "fuel_type": v.get("fuel_type") or "-",
                        "plate_no": v.get("plate_no") or "-",
                        "chassis_no": v.get("chassis_no") or "-",
                        "period": period_str,
                        "is_running": bool(v.get("is_running")),
                    }
                )

            cur.execute(
                """
                SELECT l.odo_staff_id, l.vehicle_id, l.month_ym, l.hmr_start, l.hmr_end,
                       l.distance_covered, l.fuel_amount, l.avg_fuel_rate, l.fuel_cost, l.mileage_earned,
                       l.ai_reading, l.photo_path, l.remarks,
                       v.plate_no, v.start_date, v.id AS v_order
                FROM staff_odometer_monthly_logs l
                JOIN staff_odometer_vehicles v ON v.id = l.vehicle_id
                WHERE l.month_ym = ANY(%s)
                ORDER BY v.start_date ASC, v.id ASC
                """,
                (months,),
            )
            log_rows = cur.fetchall()
            log_map = {}
            for l in log_rows:
                key = (l["odo_staff_id"], l["month_ym"])
                log_map.setdefault(key, []).append(
                    {
                        "vehicle_id": l["vehicle_id"],
                        "plate_no": l.get("plate_no") or "",
                        "hmr_start": float(l["hmr_start"] or 0),
                        "hmr_end": float(l["hmr_end"] or 0),
                        "distance_covered": float(l["distance_covered"] or 0),
                        "fuel_amount": float(l["fuel_amount"] or 0),
                        "avg_fuel_rate": float(l.get("avg_fuel_rate") or 0),
                        "fuel_cost": float(l.get("fuel_cost") or 0),
                        "mileage_earned": float(l["mileage_earned"] or 0),
                        "ai_reading": float(l["ai_reading"]) if l.get("ai_reading") is not None else None,
                        "photo_path": l.get("photo_path"),
                        "remarks": l.get("remarks") or "",
                    }
                )

            result_rows = []
            for s in staff_rows:
                sid = s["id"]
                total_dist = 0.0
                total_fuel = 0.0
                total_fuel_cost = 0.0
                month_data = {}
                for ym in months:
                    entries = log_map.get((sid, ym), [])
                    for e in entries:
                        total_dist += e["distance_covered"]
                        total_fuel += e["fuel_amount"]
                        total_fuel_cost += e["fuel_cost"]
                    month_data[ym] = entries

                avg_mileage = round(total_dist / total_fuel, 2) if total_fuel > 0 else 0.0
                result_rows.append(
                    {
                        "staff_id": sid,
                        "staff_code": s["staff_code"],
                        "staff_name": s["staff_name"],
                        "mobile_no": s.get("mobile_no") or "",
                        "vehicles": veh_map.get(sid, []),
                        "months": month_data,
                        "total_distance": round(total_dist, 2),
                        "total_fuel": round(total_fuel, 2),
                        "total_fuel_cost": round(total_fuel_cost, 2),
                        "avg_mileage": avg_mileage,
                    }
                )

            return {"success": True, "months": months, "rows": result_rows}
    finally:
        conn.close()


@router.get("/export")
def export_matrix(
    from_ym: str = Query(...),
    to_ym: str = Query(...),
    search: Optional[str] = Query(None),
    user=Depends(verify_jwt),
):
    data = get_matrix(from_ym=from_ym, to_ym=to_ym, search=search, user=user)
    months = data["months"]
    rows = data["rows"]

    wb = openpyxl.Workbook()
    ws_sum = wb.active
    ws_sum.title = "Summary"

    header_fill = PatternFill(start_color="1E3A8A", end_color="1E3A8A", fill_type="solid")
    sub_fill = PatternFill(start_color="1D4ED8", end_color="1D4ED8", fill_type="solid")
    total_fill = PatternFill(start_color="EFF6FF", end_color="EFF6FF", fill_type="solid")
    header_font = Font(name="Calibri", size=10, bold=True, color="FFFFFF")
    bold_font = Font(name="Calibri", size=10, bold=True, color="0F172A")
    thin_border = Border(
        left=Side(style="thin", color="CBD5E1"),
        right=Side(style="thin", color="CBD5E1"),
        top=Side(style="thin", color="CBD5E1"),
        bottom=Side(style="thin", color="CBD5E1"),
    )

    grand_dist = round(sum(r["total_distance"] for r in rows), 2)
    grand_fuel = round(sum(r["total_fuel"] for r in rows), 2)
    grand_cost = round(sum(r.get("total_fuel_cost", 0) for r in rows), 2)
    grand_avg = round(grand_dist / grand_fuel, 2) if grand_fuel > 0 else 0.0
    active_vehs = sum(1 for r in rows if any(v.get("is_running") for v in (r.get("vehicles") or [])))

    ws_sum.cell(row=1, column=1, value=f"Staff Equipment Odometer - Summarised Report ({from_ym} to {to_ym})")
    ws_sum.merge_cells("A1:J1")
    ws_sum["A1"].font = Font(name="Calibri", size=13, bold=True, color="FFFFFF")
    ws_sum["A1"].fill = header_fill
    ws_sum["A1"].alignment = Alignment(horizontal="center", vertical="center")
    ws_sum.row_dimensions[1].height = 26

    ws_sum.cell(row=3, column=1, value="Total Staff").font = bold_font
    ws_sum.cell(row=3, column=2, value=len(rows))
    ws_sum.cell(row=3, column=3, value="Active Vehicles").font = bold_font
    ws_sum.cell(row=3, column=4, value=active_vehs)
    ws_sum.cell(row=3, column=5, value="Total Distance (KM)").font = bold_font
    ws_sum.cell(row=3, column=6, value=grand_dist).number_format = "#,##0.00"
    ws_sum.cell(row=3, column=7, value="Total Fuel (L)").font = bold_font
    ws_sum.cell(row=3, column=8, value=grand_fuel).number_format = "#,##0.00"
    ws_sum.cell(row=3, column=9, value="Total Fuel Cost").font = bold_font
    ws_sum.cell(row=3, column=10, value=grand_cost).number_format = "#,##0.00"
    for c_i in range(1, 11):
        cell = ws_sum.cell(row=3, column=c_i)
        cell.fill = total_fill
        cell.border = thin_border
        cell.alignment = Alignment(horizontal="center", vertical="center")
    ws_sum.row_dimensions[3].height = 22

    sum_headers = [
        "Staff Code",
        "Staff Name",
        "Latest Vehicle Type",
        "Latest Plate No",
        "Status",
        "Vehicles Used",
        "Total Distance Covered",
        "Total Fuel",
        "Total Fuel Cost",
        "Average Mileage c/f",
    ]
    for idx, h in enumerate(sum_headers, start=1):
        c = ws_sum.cell(row=5, column=idx, value=h)
        c.fill = header_fill
        c.font = header_font
        c.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
        c.border = thin_border
    ws_sum.row_dimensions[5].height = 24

    for r_i, item in enumerate(rows, start=6):
        vehs = item.get("vehicles") or []
        latest = vehs[-1] if vehs else {}
        is_running = any(v.get("is_running") for v in vehs)
        status_txt = "Running" if is_running else ("Released" if vehs else "No Vehicle")
        vals = [
            sanitize_excel_cell(item["staff_code"]),
            sanitize_excel_cell(item["staff_name"]),
            sanitize_excel_cell(latest.get("vehicle_type") or "-"),
            sanitize_excel_cell(latest.get("plate_no") or "-"),
            status_txt,
            len(vehs),
            item["total_distance"],
            item["total_fuel"],
            item.get("total_fuel_cost", 0),
            item["avg_mileage"],
        ]
        for c_i, val in enumerate(vals, start=1):
            c = ws_sum.cell(row=r_i, column=c_i, value=val)
            c.border = thin_border
            if c_i >= 7:
                c.number_format = "#,##0.00"
                c.alignment = Alignment(horizontal="right", vertical="center")
            elif c_i in (1, 5, 6):
                c.alignment = Alignment(horizontal="center", vertical="center")
            else:
                c.alignment = Alignment(vertical="center")

    gt_row = len(rows) + 6
    gt_vals = ["", "GRAND TOTAL", "", "", "", sum(len(r.get("vehicles") or []) for r in rows), grand_dist, grand_fuel, grand_cost, grand_avg]
    for c_i, val in enumerate(gt_vals, start=1):
        c = ws_sum.cell(row=gt_row, column=c_i, value=val)
        c.fill = total_fill
        c.font = bold_font
        c.border = thin_border
        if c_i >= 7:
            c.number_format = "#,##0.00"
            c.alignment = Alignment(horizontal="right", vertical="center")
        elif c_i == 6:
            c.alignment = Alignment(horizontal="center", vertical="center")

    sum_widths = [14, 24, 20, 16, 13, 14, 22, 16, 18, 20]
    for idx, w in enumerate(sum_widths, start=1):
        ws_sum.column_dimensions[get_column_letter(idx)].width = w
    ws_sum.freeze_panes = "A6"
    ws_sum.auto_filter.ref = f"A5:J{max(len(rows) + 5, 5)}"
    ws_sum.sheet_view.zoomScale = 80

    ws = wb.create_sheet(title="Odometer Matrix")

    fixed_headers = ["Staff Code", "Staff Name", "Vehicle Type", "Plate No", "Fuel Type", "Period"]
    for idx, title in enumerate(fixed_headers, start=1):
        ws.cell(row=1, column=idx, value=title)
        ws.merge_cells(start_row=1, start_column=idx, end_row=2, end_column=idx)

    col = len(fixed_headers) + 1
    for ym in months:
        m_label = datetime.strptime(ym, "%Y-%m").strftime("%b %Y")
        ws.cell(row=1, column=col, value=f"{m_label} - Distance")
        ws.merge_cells(start_row=1, start_column=col, end_row=1, end_column=col + 2)
        ws.cell(row=2, column=col, value="HMR Start")
        ws.cell(row=2, column=col + 1, value="HMR End")
        ws.cell(row=2, column=col + 2, value="Distance Covered")

        ws.cell(row=1, column=col + 3, value=f"{m_label}")
        ws.cell(row=2, column=col + 3, value="Fuel")

        ws.cell(row=1, column=col + 4, value=f"{m_label}")
        ws.cell(row=2, column=col + 4, value="Avg Fuel Rate")

        ws.cell(row=1, column=col + 5, value=f"{m_label}")
        ws.cell(row=2, column=col + 5, value="Fuel Cost")

        ws.cell(row=1, column=col + 6, value=f"{m_label}")
        ws.cell(row=2, column=col + 6, value="Mileage")
        col += 7

    summary_headers = ["Total Distance Covered", "Total Fuel", "Total Fuel Cost", "Average Mileage c/f"]
    for title in summary_headers:
        ws.cell(row=1, column=col, value=title)
        ws.merge_cells(start_row=1, start_column=col, end_row=2, end_column=col)
        col += 1

    total_cols = col - 1
    for r_i in (1, 2):
        ws.row_dimensions[r_i].height = 22
        for c_i in range(1, total_cols + 1):
            cell = ws.cell(row=r_i, column=c_i)
            cell.fill = header_fill if r_i == 1 else sub_fill
            cell.font = header_font
            cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
            cell.border = thin_border

    for r_idx, item in enumerate(rows, start=3):
        vehs = item["vehicles"] or []
        v_types = "\n".join(v["vehicle_type"] for v in vehs)
        plates = "\n".join(v["plate_no"] for v in vehs)
        fuels = "\n".join(v["fuel_type"] for v in vehs)
        periods = "\n".join(v["period"] for v in vehs)

        row_vals = [
            sanitize_excel_cell(item["staff_code"]),
            sanitize_excel_cell(item["staff_name"]),
            sanitize_excel_cell(v_types),
            sanitize_excel_cell(plates),
            sanitize_excel_cell(fuels),
            sanitize_excel_cell(periods),
        ]
        for ym in months:
            entries = item["months"].get(ym) or []
            if len(entries) == 1:
                m = entries[0]
                row_vals.extend([
                    m["hmr_start"],
                    m["hmr_end"],
                    m["distance_covered"],
                    m["fuel_amount"],
                    m.get("avg_fuel_rate", 0),
                    m.get("fuel_cost", 0),
                    m["mileage_earned"],
                ])
            elif len(entries) > 1:
                row_vals.extend([
                    "\n".join(f"{e['hmr_start']:.2f}" for e in entries),
                    "\n".join(f"{e['hmr_end']:.2f}" for e in entries),
                    "\n".join(f"{e['distance_covered']:.2f}" for e in entries),
                    "\n".join(f"{e['fuel_amount']:.2f}" for e in entries),
                    "\n".join(f"{e.get('avg_fuel_rate', 0):.2f}" for e in entries),
                    "\n".join(f"{e.get('fuel_cost', 0):.2f}" for e in entries),
                    "\n".join(f"{e['mileage_earned']:.2f}" for e in entries),
                ])
            else:
                row_vals.extend(["", "", "", "", "", "", ""])
        row_vals.extend([item["total_distance"], item["total_fuel"], item.get("total_fuel_cost", 0), item["avg_mileage"]])

        for c_idx, val in enumerate(row_vals, start=1):
            c = ws.cell(row=r_idx, column=c_idx, value=val)
            c.border = thin_border
            if c_idx <= 6:
                c.alignment = Alignment(vertical="center", wrap_text=True)
            else:
                c.alignment = Alignment(horizontal="right", vertical="center", wrap_text=isinstance(val, str))
                if isinstance(val, (int, float)):
                    c.number_format = "#,##0.00"

    for c_i in range(1, total_cols + 1):
        ws.column_dimensions[get_column_letter(c_i)].width = 16 if c_i > 6 else (22 if c_i in (2, 6) else 15)

    ws.freeze_panes = "G3"
    ws.auto_filter.ref = f"A2:{get_column_letter(total_cols)}{max(len(rows) + 2, 2)}"
    ws.sheet_view.zoomScale = 80

    output = io.BytesIO()
    wb.save(output)
    output.seek(0)
    filename = f"Staff_Odometer_Matrix_{from_ym}_to_{to_ym}.xlsx"
    return Response(
        content=output.getvalue(),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.get("/expiries")
def get_vehicle_expiries(user=Depends(verify_jwt)):
    conn = get_db_connection()
    try:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT
                    v.id AS vehicle_id,
                    s.id AS staff_id,
                    s.staff_code,
                    s.staff_name,
                    s.mobile_no,
                    v.vehicle_type,
                    v.plate_no,
                    v.chassis_no,
                    v.serial_no,
                    TO_CHAR(v.insurance_expiry, 'YYYY-MM-DD') AS insurance_expiry,
                    TO_CHAR(v.fahs_expiry, 'YYYY-MM-DD') AS fahs_expiry
                FROM staff_odometer_vehicles v
                JOIN staff_odometer_staff s ON s.id = v.odo_staff_id
                WHERE v.is_running = TRUE
                ORDER BY
                    LEAST(
                        COALESCE(v.insurance_expiry, DATE '9999-12-31'),
                        COALESCE(v.fahs_expiry, DATE '9999-12-31')
                    ) ASC,
                    s.staff_name ASC
                """
            )
            return {"success": True, "rows": cur.fetchall()}
    finally:
        conn.close()


@router.put("/expiries/{vehicle_id}")
def update_vehicle_expiry(vehicle_id: int, payload: UpdateExpiryPayload, user=Depends(verify_jwt)):
    ins_exp = parse_optional_date(payload.insurance_expiry)
    fahs_exp = parse_optional_date(payload.fahs_expiry)
    conn = get_db_connection()
    try:
        with conn.cursor() as cur:
            cur.execute(
                "UPDATE staff_odometer_staff SET mobile_no = %s WHERE id = %s",
                ((payload.mobile_no or "").strip() or None, payload.staff_id),
            )
            cur.execute(
                """
                UPDATE staff_odometer_vehicles
                SET plate_no = %s,
                    chassis_no = %s,
                    serial_no = %s,
                    insurance_expiry = %s,
                    fahs_expiry = %s
                WHERE id = %s AND odo_staff_id = %s
                RETURNING id
                """,
                (
                    (payload.plate_no or "").strip() or None,
                    (payload.chassis_no or "").strip() or None,
                    (payload.serial_no or "").strip() or None,
                    ins_exp,
                    fahs_exp,
                    vehicle_id,
                    payload.staff_id,
                ),
            )
            if not cur.fetchone():
                raise HTTPException(status_code=404, detail="Vehicle record not found.")
            conn.commit()
            return {"success": True, "message": "Expiry details updated."}
    except HTTPException:
        conn.rollback()
        raise
    except Exception as e:
        conn.rollback()
        raise HTTPException(status_code=500, detail=f"Failed to update expiry: {str(e)}")
    finally:
        conn.close()


@router.put("/staff/{staff_id}")
def update_staff_details(staff_id: int, payload: UpdateStaffPayload, user=Depends(verify_jwt)):
    name = (payload.staff_name or "").strip()
    if not name:
        raise HTTPException(status_code=400, detail="Staff name is required.")
    start_dt = parse_optional_date(payload.start_date)
    ins_exp = parse_optional_date(payload.insurance_expiry)
    fahs_exp = parse_optional_date(payload.fahs_expiry)

    conn = get_db_connection()
    try:
        with conn.cursor() as cur:
            cur.execute(
                """
                UPDATE staff_odometer_staff
                SET staff_name = %s, mobile_no = %s
                WHERE id = %s
                RETURNING id
                """,
                (name, (payload.mobile_no or "").strip() or None, staff_id),
            )
            if not cur.fetchone():
                raise HTTPException(status_code=404, detail="Staff record not found.")

            if payload.vehicle_id:
                cur.execute(
                    """
                    UPDATE staff_odometer_vehicles
                    SET vehicle_type = %s,
                        fuel_type = %s,
                        plate_no = %s,
                        chassis_no = %s,
                        serial_no = %s,
                        start_date = COALESCE(%s, start_date),
                        start_hmr = COALESCE(%s, start_hmr)
                    WHERE id = %s AND odo_staff_id = %s
                    """,
                    (
                        (payload.vehicle_type or "").strip() or None,
                        (payload.fuel_type or "").strip() or None,
                        (payload.plate_no or "").strip() or None,
                        (payload.chassis_no or "").strip() or None,
                        (payload.serial_no or "").strip() or None,
                        start_dt,
                        payload.start_hmr,
                        payload.vehicle_id,
                        staff_id,
                    ),
                )

            conn.commit()
            return {"success": True, "message": "Staff & vehicle details updated."}
    except HTTPException:
        conn.rollback()
        raise
    finally:
        conn.close()


@router.delete("/staff/{staff_id}")
def delete_staff_record(staff_id: int, user=Depends(verify_jwt)):
    conn = get_db_connection()
    try:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT start_photo_path, release_photo_path FROM staff_odometer_vehicles WHERE odo_staff_id = %s",
                (staff_id,),
            )
            v_photos = cur.fetchall()
            cur.execute(
                "SELECT photo_path FROM staff_odometer_monthly_logs WHERE odo_staff_id = %s",
                (staff_id,),
            )
            l_photos = cur.fetchall()

            cur.execute("DELETE FROM staff_odometer_staff WHERE id = %s RETURNING id", (staff_id,))
            if not cur.fetchone():
                raise HTTPException(status_code=404, detail="Staff record not found.")
            conn.commit()

            for vp in v_photos:
                remove_old_photo(vp.get("start_photo_path"))
                remove_old_photo(vp.get("release_photo_path"))
            for lp in l_photos:
                remove_old_photo(lp.get("photo_path"))
            return {"success": True, "message": "Staff record deleted."}
    except HTTPException:
        conn.rollback()
        raise
    finally:
        conn.close()


@router.get("/staff-card/{staff_id}")
def get_staff_card(
    staff_id: int,
    from_ym: str = Query(...),
    to_ym: str = Query(...),
    user=Depends(verify_jwt),
):
    months = month_range(from_ym, to_ym)
    conn = get_db_connection()
    try:
        with conn.cursor() as cur:
            cur.execute(
                "SELECT id, staff_code, staff_name, mobile_no FROM staff_odometer_staff WHERE id = %s",
                (staff_id,),
            )
            staff = cur.fetchone()
            if not staff:
                raise HTTPException(status_code=404, detail="Staff record not found.")

            cur.execute(
                """
                SELECT v.id, v.vehicle_type, v.plate_no, v.chassis_no, v.serial_no, v.is_running,
                       TO_CHAR(v.start_date, 'YYYY-MM-DD') AS start_date,
                       TO_CHAR(v.end_date, 'YYYY-MM-DD') AS end_date,
                       CASE WHEN v.is_running THEN TO_CHAR(e.insurance_expiry, 'YYYY-MM-DD') ELSE NULL END AS insurance_expiry,
                       CASE WHEN v.is_running THEN TO_CHAR(e.fahs_expiry, 'YYYY-MM-DD') ELSE NULL END AS fahs_expiry
                FROM staff_odometer_vehicles v
                JOIN staff_odometer_staff s ON s.id = v.odo_staff_id
                LEFT JOIN employees e ON e.id = s.employee_id
                WHERE v.odo_staff_id = %s
                ORDER BY v.start_date ASC, v.id ASC
                """,
                (staff_id,),
            )
            vehicles = cur.fetchall()
            for v in vehicles:
                s_lbl = v["start_date"] or ""
                e_lbl = "Running" if v["is_running"] else (v["end_date"] or "")
                v["period"] = f"{s_lbl} - {e_lbl}".strip(" -")

            cur.execute(
                """
                SELECT l.month_ym, v.plate_no, l.hmr_start, l.hmr_end,
                       l.distance_covered, l.fuel_amount, l.avg_fuel_rate, l.fuel_cost, l.mileage_earned
                FROM staff_odometer_monthly_logs l
                JOIN staff_odometer_vehicles v ON v.id = l.vehicle_id
                WHERE l.odo_staff_id = %s AND l.month_ym = ANY(%s)
                ORDER BY l.month_ym ASC, v.start_date ASC, v.id ASC
                """,
                (staff_id, months),
            )
            logs = cur.fetchall()
            total_dist = 0.0
            total_fuel = 0.0
            total_fuel_cost = 0.0
            for l in logs:
                l["hmr_start"] = float(l["hmr_start"] or 0)
                l["hmr_end"] = float(l["hmr_end"] or 0)
                l["distance_covered"] = float(l["distance_covered"] or 0)
                l["fuel_amount"] = float(l["fuel_amount"] or 0)
                l["avg_fuel_rate"] = float(l.get("avg_fuel_rate") or 0)
                l["fuel_cost"] = float(l.get("fuel_cost") or 0)
                l["mileage_earned"] = float(l["mileage_earned"] or 0)
                total_dist += l["distance_covered"]
                total_fuel += l["fuel_amount"]
                total_fuel_cost += l["fuel_cost"]

            avg_mileage = round(total_dist / total_fuel, 2) if total_fuel > 0 else 0.0
            return {
                "success": True,
                "staff": staff,
                "vehicles": vehicles,
                "logs": logs,
                "summary": {
                    "total_distance": round(total_dist, 2),
                    "total_fuel": round(total_fuel, 2),
                    "total_fuel_cost": round(total_fuel_cost, 2),
                    "avg_mileage": avg_mileage,
                    "from_ym": from_ym,
                    "to_ym": to_ym,
                },
            }
    finally:
        conn.close()


AR_TO_EN_PLATE = {
    "ا": "A", "أ": "A", "إ": "A", "آ": "A",
    "ب": "B",
    "ح": "J",
    "د": "D",
    "ر": "R",
    "س": "S",
    "ص": "X",
    "ط": "T",
    "ع": "E",
    "ق": "G",
    "ك": "K",
    "ل": "L",
    "م": "Z",
    "ن": "N",
    "ه": "H", "هـ": "H",
    "و": "U",
    "ى": "V", "ي": "V",
}


def translate_saudi_plate(raw: str) -> dict:
    s = (raw or "").strip()
    digits = "".join(re.findall(r"\d+", s))
    en_letters = "".join(re.findall(r"[A-Za-z]+", s)).upper()
    ar_chars = [ch for ch in s if ch in AR_TO_EN_PLATE]
    ar_en = "".join(AR_TO_EN_PLATE[ch] for ch in ar_chars)
    ar_en_rev = ar_en[::-1]
    if en_letters and digits:
        display = f"{digits} {en_letters}"
    elif ar_en and digits:
        display = f"{digits} {ar_en}"
    else:
        display = s
    return {
        "display": display,
        "digits": digits,
        "letters": en_letters or ar_en,
        "letters_rev": ar_en_rev if ar_en else en_letters,
    }


def match_vehicle_by_plate(raw_plate: str, vehicles: list) -> Optional[dict]:
    info = translate_saudi_plate(raw_plate)
    digits = info["digits"]
    letters = info["letters"]
    letters_rev = info["letters_rev"]
    norm_candidates = set()
    if digits and letters:
        norm_candidates.add(f"{digits}{letters}")
    if digits and letters_rev:
        norm_candidates.add(f"{digits}{letters_rev}")

    veh_index = []
    for v in vehicles:
        vp = (v.get("plate_no") or "").strip()
        v_digits = "".join(re.findall(r"\d+", vp))
        v_letters = "".join(re.findall(r"[A-Za-z]+", vp)).upper()
        v_norm = f"{v_digits}{v_letters}"
        veh_index.append((v, v_digits, v_letters, v_norm))

    for v, _, _, v_norm in veh_index:
        if v_norm and v_norm in norm_candidates:
            return v

    if digits and letters:
        sorted_l = "".join(sorted(letters))
        for v, v_digits, v_letters, _ in veh_index:
            if v_digits == digits and "".join(sorted(v_letters)) == sorted_l:
                return v

    if digits:
        digit_matches = [v for v, v_digits, _, _ in veh_index if v_digits == digits]
        if len(digit_matches) == 1:
            return digit_matches[0]
        if len(digit_matches) > 1:
            running = [v for v in digit_matches if v.get("is_running")]
            return running[0] if running else digit_matches[0]

    raw_norm = re.sub(r"[^A-Z0-9]", "", info["display"].upper())
    best_v = None
    best_ratio = 0.0
    for v, _, _, v_norm in veh_index:
        if not v_norm or not raw_norm:
            continue
        ratio = difflib.SequenceMatcher(None, raw_norm, v_norm).ratio()
        if ratio > best_ratio:
            best_ratio = ratio
            best_v = v
    if best_ratio >= 0.72:
        return best_v
    return None


def get_rate_for_date(rates: list, fuel_type: str, txn_dt: date) -> float:
    ft = "Diesel" if "diesel" in (fuel_type or "").lower() else "Petrol"
    applicable = [r for r in rates if r["fuel_type"].lower() == ft.lower() and r["effective_from"] <= txn_dt]
    if applicable:
        applicable.sort(key=lambda x: x["effective_from"], reverse=True)
        return float(applicable[0]["rate_per_liter"])
    any_ft = [r for r in rates if r["fuel_type"].lower() == ft.lower()]
    if any_ft:
        any_ft.sort(key=lambda x: x["effective_from"])
        return float(any_ft[0]["rate_per_liter"])
    return 1.79 if ft == "Diesel" else 2.18


def find_total_from_amounts(nums: list) -> Optional[float]:
    clean = [round(float(n), 2) for n in nums if n is not None]
    if not clean:
        return None
    if len(clean) >= 3:
        for i in range(len(clean)):
            for j in range(i + 1, len(clean)):
                for k in range(len(clean)):
                    if k != i and k != j:
                        if abs((clean[i] + clean[j]) - clean[k]) <= 0.05 and clean[k] > 0:
                            return round(clean[k], 2)
    return round(max(clean), 2)


def parse_aldrees_datetime(val) -> tuple[Optional[date], str]:
    if isinstance(val, datetime):
        return val.date(), val.strftime("%d/%m/%Y %I:%M:%S %p")
    if isinstance(val, date):
        return val, val.strftime("%d/%m/%Y")
    s = str(val or "").strip()
    m = re.search(r"(\d{2}/\d{2}/\d{4})(?:\s+(\d{1,2}:\d{2}(?::\d{2})?\s*(?:AM|PM)?))?", s, re.I)
    if m:
        d_str = m.group(1)
        t_str = (m.group(2) or "").strip()
        try:
            dt = datetime.strptime(d_str, "%d/%m/%Y").date()
            return dt, f"{d_str} {t_str}".strip()
        except ValueError:
            pass
    m2 = re.search(r"(\d{4}-\d{2}-\d{2})", s)
    if m2:
        try:
            dt = datetime.strptime(m2.group(1), "%Y-%m-%d").date()
            return dt, s
        except ValueError:
            pass
    return None, s


def parse_aldrees_excel(file_bytes: bytes, filename: str) -> list:
    rows_out = []
    if filename.lower().endswith(".csv"):
        text = file_bytes.decode("utf-8-sig", errors="replace")
        reader = csv.reader(io.StringIO(text))
        sheet_rows = list(reader)
        sheets = [sheet_rows]
    else:
        wb = openpyxl.load_workbook(io.BytesIO(file_bytes), data_only=True)
        sheets = [list(ws.iter_rows(values_only=True)) for ws in wb.worksheets]

    for sheet_rows in sheets:
        total_col_idx = None
        for r in sheet_rows[:15]:
            for idx, cell in enumerate(r):
                c_txt = str(cell or "").strip().lower()
                if "شامل الضريبة" in c_txt or ("total" in c_txt and "sub" not in c_txt):
                    total_col_idx = idx
                    break
            if total_col_idx is not None:
                break

        for r in sheet_rows:
            cells = list(r)
            if not any("consumption" in str(c or "").lower() for c in cells):
                continue
            txn_date = None
            txn_dt_str = ""
            raw_plate = ""
            nums = []
            explicit_total = None

            for idx, c in enumerate(cells):
                if c is None:
                    continue
                if txn_date is None:
                    dt_d, dt_s = parse_aldrees_datetime(c)
                    if dt_d is not None:
                        txn_date = dt_d
                        txn_dt_str = dt_s
                        continue
                c_str = str(c).strip()
                c_low = c_str.lower()
                if c_low in ("consumption", "online", "offline", ""):
                    continue
                if isinstance(c, (int, float)) and not isinstance(c, bool):
                    if idx == total_col_idx:
                        explicit_total = round(float(c), 2)
                    if isinstance(c, float) or ("." in c_str):
                        nums.append(float(c))
                    elif float(c) > 0 and idx != 0 and idx != len(cells) - 1:
                        nums.append(float(c))
                    continue
                if re.fullmatch(r"\d{1,6}(?:,\d{3})*\.\d{2}", c_str):
                    val = float(c_str.replace(",", ""))
                    if idx == total_col_idx:
                        explicit_total = round(val, 2)
                    nums.append(val)
                    continue
                if re.search(r"\d{3,4}", c_str) and not re.fullmatch(r"\d+", c_str):
                    raw_plate = c_str

            total_cost = explicit_total if explicit_total is not None else find_total_from_amounts(nums)
            if txn_date and raw_plate and total_cost and total_cost > 0:
                rows_out.append(
                    {
                        "txn_date": txn_date,
                        "txn_datetime_str": txn_dt_str,
                        "raw_plate_no": raw_plate,
                        "total_cost": round(total_cost, 2),
                    }
                )
    return rows_out


def parse_aldrees_pdf(file_bytes: bytes) -> list:
    reader = PdfReader(io.BytesIO(file_bytes))
    rows_out = []
    for page in reader.pages:
        text = page.extract_text() or ""
        for line in text.splitlines():
            if "consumption" not in line.lower():
                continue
            dt_d, dt_s = parse_aldrees_datetime(line)
            if dt_d is None:
                continue
            cleaned = line.replace(dt_s, " ")
            cleaned = re.sub(r"\b(?:CONSUMPTION|ONLINE|OFFLINE)\b", " ", cleaned, flags=re.I)
            nums = [float(x.replace(",", "")) for x in re.findall(r"\b\d{1,6}(?:,\d{3})*\.\d{2}\b", cleaned)]
            total_cost = find_total_from_amounts(nums)
            cleaned_no_nums = re.sub(r"\b\d{1,6}(?:,\d{3})*\.\d{2}\b", " ", cleaned)
            tokens = [t.strip() for t in cleaned_no_nums.split() if t.strip() and not re.fullmatch(r"\d{1,3}", t.strip())]
            raw_plate = ""
            for tok in tokens:
                if re.search(r"\d{3,4}", tok):
                    raw_plate = tok
                    break
            if not raw_plate and tokens:
                raw_plate = " ".join(tokens[:2])
            if raw_plate and total_cost and total_cost > 0:
                rows_out.append(
                    {
                        "txn_date": dt_d,
                        "txn_datetime_str": dt_s,
                        "raw_plate_no": raw_plate,
                        "total_cost": round(total_cost, 2),
                    }
                )
    return rows_out


class FuelRatePayload(BaseModel):
    fuel_type: str
    effective_from: str
    rate_per_liter: float
    notes: Optional[str] = None


class FuelTxnItem(BaseModel):
    vehicle_id: int
    txn_date: str
    txn_datetime_str: Optional[str] = None
    raw_plate_no: Optional[str] = None
    plate_no_en: Optional[str] = None
    total_cost: float
    fuel_rate: Optional[float] = None


class SaveFuelStatementPayload(BaseModel):
    replace_months: bool = True
    source_filename: Optional[str] = None
    items: List[FuelTxnItem]


@router.get("/fuel-rates")
def list_fuel_rates(user=Depends(verify_jwt)):
    conn = get_db_connection()
    try:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT id, fuel_type, TO_CHAR(effective_from, 'YYYY-MM-DD') AS effective_from,
                       rate_per_liter, notes
                FROM staff_odometer_fuel_rates
                ORDER BY fuel_type ASC, effective_from DESC
                """
            )
            rows = cur.fetchall()
            for r in rows:
                r["rate_per_liter"] = float(r["rate_per_liter"])
            return {"success": True, "rows": rows}
    finally:
        conn.close()


@router.post("/fuel-rates")
def upsert_fuel_rate(payload: FuelRatePayload, user=Depends(verify_jwt)):
    ft = "Diesel" if "diesel" in payload.fuel_type.lower() else "Petrol"
    eff = parse_optional_date(payload.effective_from)
    if not eff:
        raise HTTPException(status_code=400, detail="Valid effective_from date (YYYY-MM-DD) is required.")
    if payload.rate_per_liter <= 0:
        raise HTTPException(status_code=400, detail="Rate per liter must be greater than 0.")
    conn = get_db_connection()
    try:
        with conn.cursor() as cur:
            cur.execute(
                """
                INSERT INTO staff_odometer_fuel_rates (fuel_type, effective_from, rate_per_liter, notes)
                VALUES (%s, %s, %s, %s)
                ON CONFLICT (fuel_type, effective_from) DO UPDATE
                SET rate_per_liter = EXCLUDED.rate_per_liter,
                    notes = EXCLUDED.notes
                """,
                (ft, eff, round(payload.rate_per_liter, 3), (payload.notes or "").strip() or None),
            )
        conn.commit()
        return {"success": True}
    finally:
        conn.close()


@router.delete("/fuel-rates/{rate_id}")
def delete_fuel_rate(rate_id: int, user=Depends(verify_jwt)):
    conn = get_db_connection()
    try:
        with conn.cursor() as cur:
            cur.execute("DELETE FROM staff_odometer_fuel_rates WHERE id = %s", (rate_id,))
        conn.commit()
        return {"success": True}
    finally:
        conn.close()


class ParseFuelStatementPayload(BaseModel):
    filename: str
    file_base64: str


@router.post("/fuel-statements/parse")
def parse_fuel_statement(payload: ParseFuelStatementPayload, user=Depends(verify_jwt)):
    fname = (payload.filename or "").strip()
    low = fname.lower()
    if not low.endswith((".xlsx", ".xls", ".csv", ".pdf")):
        raise HTTPException(status_code=400, detail="Only Excel (.xlsx, .xls, .csv) or PDF (.pdf) files are supported.")
    b64_data = (payload.file_base64 or "").strip()
    if "," in b64_data and b64_data.startswith("data:"):
        b64_data = b64_data.split(",", 1)[1]
    try:
        content = base64.b64decode(b64_data, validate=True)
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid base64 file data.")
    if len(content) > 15 * 1024 * 1024:
        raise HTTPException(status_code=400, detail="File size exceeds 15 MB limit.")

    os.makedirs(FUEL_STATEMENT_UPLOAD_DIR, exist_ok=True)
    safe_name = re.sub(r"[^A-Za-z0-9._-]", "_", os.path.basename(fname)) or "statement"
    saved_filename = f"{datetime.now().strftime('%Y%m%d_%H%M%S')}_{uuid.uuid4().hex[:6]}_{safe_name}"
    saved_path = os.path.join(FUEL_STATEMENT_UPLOAD_DIR, saved_filename)
    with open(saved_path, "wb") as f:
        f.write(content)

    if low.endswith(".pdf"):
        parsed = parse_aldrees_pdf(content)
    else:
        parsed = parse_aldrees_excel(content, fname)

    if not parsed:
        raise HTTPException(
            status_code=400,
            detail="No CONSUMPTION fuel rows found in the uploaded file. Please check the Aldrees statement format.",
        )

    conn = get_db_connection()
    try:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT v.id AS vehicle_id, v.odo_staff_id, v.plate_no, v.vehicle_type, v.fuel_type, v.is_running,
                       s.staff_code, s.staff_name
                FROM staff_odometer_vehicles v
                JOIN staff_odometer_staff s ON s.id = v.odo_staff_id
                ORDER BY v.is_running DESC, v.id ASC
                """
            )
            vehicles = cur.fetchall()
            cur.execute("SELECT fuel_type, effective_from, rate_per_liter FROM staff_odometer_fuel_rates")
            rates = cur.fetchall()

        preview_rows = []
        months_found = set()
        for row in parsed:
            dt = row["txn_date"]
            ym = dt.strftime("%Y-%m")
            months_found.add(ym)
            plate_info = translate_saudi_plate(row["raw_plate_no"])
            matched = match_vehicle_by_plate(row["raw_plate_no"], vehicles)
            f_type = (matched.get("fuel_type") if matched else None) or "Petrol"
            rate = get_rate_for_date(rates, f_type, dt)
            total_cost = round(float(row["total_cost"]), 2)
            before_vat = round(total_cost / 1.15, 2)
            vat_amt = round(total_cost - before_vat, 2)
            liters = round(total_cost / rate, 2) if rate > 0 else 0.0

            preview_rows.append(
                {
                    "month_ym": ym,
                    "txn_date": dt.strftime("%Y-%m-%d"),
                    "txn_datetime_str": row["txn_datetime_str"],
                    "raw_plate_no": row["raw_plate_no"],
                    "plate_no_en": matched["plate_no"] if matched else plate_info["display"],
                    "vehicle_id": matched["vehicle_id"] if matched else None,
                    "staff_name": matched["staff_name"] if matched else None,
                    "staff_code": matched["staff_code"] if matched else None,
                    "fuel_type": f_type,
                    "fuel_rate": rate,
                    "fuel_liters": liters,
                    "before_vat_cost": before_vat,
                    "vat_amount": vat_amt,
                    "total_cost": total_cost,
                    "matched": bool(matched),
                }
            )

        return {
            "success": True,
            "filename": fname,
            "saved_filename": saved_filename,
            "months": sorted(months_found),
            "rows": preview_rows,
            "vehicles": [
                {
                    "vehicle_id": v["vehicle_id"],
                    "staff_code": v["staff_code"],
                    "staff_name": v["staff_name"],
                    "plate_no": v["plate_no"],
                    "fuel_type": v.get("fuel_type") or "Petrol",
                }
                for v in vehicles
            ],
        }
    finally:
        conn.close()


def sync_monthly_logs_from_transactions(cur, months_list: list, created_by: str):
    if not months_list:
        return
    cur.execute(
        """
        SELECT odo_staff_id, vehicle_id, month_ym,
               COALESCE(SUM(fuel_liters), 0) AS sum_liters,
               COALESCE(SUM(total_cost), 0) AS sum_cost
        FROM staff_odometer_fuel_transactions
        WHERE month_ym = ANY(%s)
        GROUP BY odo_staff_id, vehicle_id, month_ym
        """,
        (months_list,),
    )
    agg_rows = cur.fetchall()
    agg_map = {(r["odo_staff_id"], r["vehicle_id"], r["month_ym"]): r for r in agg_rows}

    cur.execute(
        """
        SELECT id, odo_staff_id, vehicle_id, month_ym, distance_covered
        FROM staff_odometer_monthly_logs
        WHERE month_ym = ANY(%s)
        """,
        (months_list,),
    )
    existing_logs = cur.fetchall()
    existing_keys = set()
    for l in existing_logs:
        key = (l["odo_staff_id"], l["vehicle_id"], l["month_ym"])
        existing_keys.add(key)
        agg = agg_map.get(key)
        if agg:
            liters = round(float(agg["sum_liters"]), 2)
            cost = round(float(agg["sum_cost"]), 2)
            avg_rate = round(cost / liters, 3) if liters > 0 else 0.0
            dist = float(l["distance_covered"] or 0)
            mileage = round(dist / liters, 2) if liters > 0 else 0.0
            cur.execute(
                """
                UPDATE staff_odometer_monthly_logs
                SET fuel_amount = %s,
                    fuel_cost = %s,
                    avg_fuel_rate = %s,
                    mileage_earned = %s,
                    updated_at = NOW()
                WHERE id = %s
                """,
                (liters, cost, avg_rate, mileage, l["id"]),
            )

    for key, agg in agg_map.items():
        if key in existing_keys:
            continue
        sid, vid, ym = key
        liters = round(float(agg["sum_liters"]), 2)
        cost = round(float(agg["sum_cost"]), 2)
        avg_rate = round(cost / liters, 3) if liters > 0 else 0.0
        cur.execute(
            """
            SELECT hmr_end FROM staff_odometer_monthly_logs
            WHERE vehicle_id = %s AND month_ym < %s
            ORDER BY month_ym DESC LIMIT 1
            """,
            (vid, ym),
        )
        prev = cur.fetchone()
        start_hmr = float(prev["hmr_end"]) if prev else 0.0
        cur.execute(
            """
            INSERT INTO staff_odometer_monthly_logs (
                odo_staff_id, vehicle_id, month_ym, hmr_start, hmr_end,
                distance_covered, fuel_amount, avg_fuel_rate, fuel_cost, mileage_earned, created_by
            )
            VALUES (%s, %s, %s, %s, %s, 0, %s, %s, %s, 0, %s)
            ON CONFLICT (vehicle_id, month_ym) DO NOTHING
            """,
            (sid, vid, ym, start_hmr, start_hmr, liters, avg_rate, cost, created_by),
        )


@router.post("/fuel-statements/save")
def save_fuel_statement(payload: SaveFuelStatementPayload, user=Depends(verify_jwt)):
    if not payload.items:
        raise HTTPException(status_code=400, detail="No fuel transactions to save.")
    created_by = user.get("username") or "unknown"
    conn = get_db_connection()
    try:
        with conn.cursor() as cur:
            cur.execute("SELECT id, odo_staff_id, plate_no, fuel_type FROM staff_odometer_vehicles")
            veh_map = {r["id"]: r for r in cur.fetchall()}
            cur.execute("SELECT fuel_type, effective_from, rate_per_liter FROM staff_odometer_fuel_rates")
            rates = cur.fetchall()

            affected_months = sorted({datetime.strptime(i.txn_date, "%Y-%m-%d").strftime("%Y-%m") for i in payload.items})
            if payload.replace_months and affected_months:
                cur.execute("DELETE FROM staff_odometer_fuel_transactions WHERE month_ym = ANY(%s)", (affected_months,))

            for item in payload.items:
                v = veh_map.get(item.vehicle_id)
                if not v:
                    raise HTTPException(status_code=400, detail=f"Invalid vehicle_id: {item.vehicle_id}")
                dt = datetime.strptime(item.txn_date, "%Y-%m-%d").date()
                ym = dt.strftime("%Y-%m")
                f_type = v.get("fuel_type") or "Petrol"
                rate = float(item.fuel_rate) if (item.fuel_rate and item.fuel_rate > 0) else get_rate_for_date(rates, f_type, dt)
                total_cost = round(float(item.total_cost), 2)
                before_vat = round(total_cost / 1.15, 2)
                vat_amt = round(total_cost - before_vat, 2)
                liters = round(total_cost / rate, 2) if rate > 0 else 0.0

                cur.execute(
                    """
                    INSERT INTO staff_odometer_fuel_transactions (
                        odo_staff_id, vehicle_id, month_ym, txn_date, txn_datetime_str,
                        raw_plate_no, plate_no_en, fuel_type, fuel_rate, fuel_liters,
                        before_vat_cost, vat_amount, total_cost, source_filename, created_by
                    )
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                    """,
                    (
                        v["odo_staff_id"],
                        v["id"],
                        ym,
                        dt,
                        item.txn_datetime_str,
                        item.raw_plate_no,
                        v["plate_no"] or item.plate_no_en,
                        f_type,
                        rate,
                        liters,
                        before_vat,
                        vat_amt,
                        total_cost,
                        payload.source_filename,
                        created_by,
                    ),
                )

            sync_monthly_logs_from_transactions(cur, affected_months, created_by)
        conn.commit()
        return {"success": True, "months": affected_months, "saved_count": len(payload.items)}
    finally:
        conn.close()


@router.get("/fuel-statements/months")
def list_fuel_statement_months(user=Depends(verify_jwt)):
    conn = get_db_connection()
    try:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT month_ym, COUNT(*) AS txn_count, COALESCE(SUM(total_cost), 0) AS total_cost
                FROM staff_odometer_fuel_transactions
                GROUP BY month_ym
                ORDER BY month_ym DESC
                """
            )
            rows = cur.fetchall()
            for r in rows:
                r["total_cost"] = round(float(r["total_cost"] or 0), 2)
            return {"success": True, "months": rows}
    finally:
        conn.close()


@router.get("/fuel-statements")
def get_fuel_statement(month_ym: str = Query(...), user=Depends(verify_jwt)):
    ym = parse_ym(month_ym)
    conn = get_db_connection()
    try:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT t.id, t.odo_staff_id, t.vehicle_id, t.month_ym,
                       TO_CHAR(t.txn_date, 'YYYY-MM-DD') AS txn_date,
                       t.txn_datetime_str, t.raw_plate_no,
                       COALESCE(v.plate_no, t.plate_no_en) AS plate_no,
                       s.staff_code, s.staff_name,
                       t.fuel_type, t.fuel_rate, t.fuel_liters,
                       t.before_vat_cost, t.vat_amount, t.total_cost
                FROM staff_odometer_fuel_transactions t
                JOIN staff_odometer_staff s ON s.id = t.odo_staff_id
                JOIN staff_odometer_vehicles v ON v.id = t.vehicle_id
                WHERE t.month_ym = %s
                ORDER BY s.staff_name ASC, v.plate_no ASC, t.txn_date ASC, t.id ASC
                """,
                (ym,),
            )
            rows = cur.fetchall()
            tot_liters = 0.0
            tot_before = 0.0
            tot_vat = 0.0
            tot_cost = 0.0
            veh_set = set()
            for r in rows:
                r["fuel_rate"] = float(r["fuel_rate"] or 0)
                r["fuel_liters"] = float(r["fuel_liters"] or 0)
                r["before_vat_cost"] = float(r["before_vat_cost"] or 0)
                r["vat_amount"] = float(r["vat_amount"] or 0)
                r["total_cost"] = float(r["total_cost"] or 0)
                tot_liters += r["fuel_liters"]
                tot_before += r["before_vat_cost"]
                tot_vat += r["vat_amount"]
                tot_cost += r["total_cost"]
                veh_set.add(r["vehicle_id"])

            return {
                "success": True,
                "month_ym": ym,
                "rows": rows,
                "summary": {
                    "txn_count": len(rows),
                    "vehicle_count": len(veh_set),
                    "total_liters": round(tot_liters, 2),
                    "total_before_vat": round(tot_before, 2),
                    "total_vat": round(tot_vat, 2),
                    "total_cost": round(tot_cost, 2),
                },
            }
    finally:
        conn.close()


@router.get("/fuel-statements/export")
def export_fuel_statement(month_ym: str = Query(...), user=Depends(verify_jwt)):
    data = get_fuel_statement(month_ym=month_ym, user=user)
    rows = data["rows"]
    m_label = datetime.strptime(data["month_ym"], "%Y-%m").strftime("%b %Y")

    wb = openpyxl.Workbook()
    ws_sum = wb.active
    ws_sum.title = "Summarised Report"

    header_fill = PatternFill(start_color="1E3A8A", end_color="1E3A8A", fill_type="solid")
    total_fill = PatternFill(start_color="EFF6FF", end_color="EFF6FF", fill_type="solid")
    header_font = Font(name="Calibri", size=10, bold=True, color="FFFFFF")
    bold_font = Font(name="Calibri", size=10, bold=True, color="0F172A")
    thin_border = Border(
        left=Side(style="thin", color="CBD5E1"),
        right=Side(style="thin", color="CBD5E1"),
        top=Side(style="thin", color="CBD5E1"),
        bottom=Side(style="thin", color="CBD5E1"),
    )

    grouped = {}
    for r in rows:
        k = (r["odo_staff_id"], r["vehicle_id"])
        g = grouped.setdefault(
            k,
            {
                "staff_code": r["staff_code"],
                "staff_name": r["staff_name"],
                "plate_no": r["plate_no"],
                "fuel_type": r["fuel_type"],
                "fill_count": 0,
                "liters": 0.0,
                "before_vat": 0.0,
                "vat": 0.0,
                "total_cost": 0.0,
            },
        )
        g["fill_count"] += 1
        g["liters"] += r["fuel_liters"]
        g["before_vat"] += r["before_vat_cost"]
        g["vat"] += r["vat_amount"]
        g["total_cost"] += r["total_cost"]

    sum_list = sorted(grouped.values(), key=lambda x: (x["staff_name"], x["plate_no"]))

    ws_sum.cell(row=1, column=1, value=f"Aldrees Fuel Statement - Summarised Report ({m_label})")
    ws_sum.merge_cells("A1:J1")
    ws_sum["A1"].font = Font(name="Calibri", size=13, bold=True, color="FFFFFF")
    ws_sum["A1"].fill = header_fill
    ws_sum["A1"].alignment = Alignment(horizontal="center", vertical="center")
    ws_sum.row_dimensions[1].height = 26

    sum_headers = [
        "Staff Code",
        "Staff Name",
        "Plate No",
        "Fuel Type",
        "Fills",
        "Total Liters",
        "Avg Fuel Rate",
        "Before VAT Cost",
        "VAT (15%)",
        "Total Cost (SAR)",
    ]
    for idx, h in enumerate(sum_headers, start=1):
        c = ws_sum.cell(row=3, column=idx, value=h)
        c.fill = header_fill
        c.font = header_font
        c.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
        c.border = thin_border
    ws_sum.row_dimensions[3].height = 24

    gt_fills = 0
    gt_liters = 0.0
    gt_before = 0.0
    gt_vat = 0.0
    gt_cost = 0.0

    for r_i, g in enumerate(sum_list, start=4):
        liters = round(g["liters"], 2)
        cost = round(g["total_cost"], 2)
        avg_r = round(cost / liters, 3) if liters > 0 else 0.0
        before = round(g["before_vat"], 2)
        vat = round(g["vat"], 2)
        gt_fills += g["fill_count"]
        gt_liters += liters
        gt_before += before
        gt_vat += vat
        gt_cost += cost
        vals = [
            sanitize_excel_cell(g["staff_code"]),
            sanitize_excel_cell(g["staff_name"]),
            sanitize_excel_cell(g["plate_no"]),
            sanitize_excel_cell(g["fuel_type"]),
            g["fill_count"],
            liters,
            avg_r,
            before,
            vat,
            cost,
        ]
        for c_i, val in enumerate(vals, start=1):
            c = ws_sum.cell(row=r_i, column=c_i, value=val)
            c.border = thin_border
            if c_i >= 6:
                c.number_format = "#,##0.00"
                c.alignment = Alignment(horizontal="right", vertical="center")
            elif c_i in (1, 4, 5):
                c.alignment = Alignment(horizontal="center", vertical="center")
            else:
                c.alignment = Alignment(vertical="center")

    gt_row = len(sum_list) + 4
    gt_avg = round(gt_cost / gt_liters, 3) if gt_liters > 0 else 0.0
    gt_vals = ["", "GRAND TOTAL", "", "", gt_fills, round(gt_liters, 2), gt_avg, round(gt_before, 2), round(gt_vat, 2), round(gt_cost, 2)]
    for c_i, val in enumerate(gt_vals, start=1):
        c = ws_sum.cell(row=gt_row, column=c_i, value=val)
        c.fill = total_fill
        c.font = bold_font
        c.border = thin_border
        if c_i >= 6:
            c.number_format = "#,##0.00"
            c.alignment = Alignment(horizontal="right", vertical="center")
        elif c_i == 5:
            c.alignment = Alignment(horizontal="center", vertical="center")

    for idx, w in enumerate([14, 24, 15, 12, 10, 15, 15, 17, 15, 18], start=1):
        ws_sum.column_dimensions[get_column_letter(idx)].width = w
    ws_sum.freeze_panes = "A4"
    ws_sum.auto_filter.ref = f"A3:J{max(len(sum_list) + 3, 3)}"
    ws_sum.sheet_view.zoomScale = 80

    ws_det = wb.create_sheet(title="Detailed Statement")
    det_headers = [
        "Staff Code",
        "Staff Name",
        "Plate No",
        "Date / Time",
        "Fuel Type",
        "Fuel (Liters)",
        "Rate",
        "Before VAT Cost",
        "VAT (15%)",
        "Total Cost (SAR)",
    ]
    for idx, h in enumerate(det_headers, start=1):
        c = ws_det.cell(row=1, column=idx, value=h)
        c.fill = header_fill
        c.font = header_font
        c.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
        c.border = thin_border
    ws_det.row_dimensions[1].height = 24

    for r_i, r in enumerate(rows, start=2):
        vals = [
            sanitize_excel_cell(r["staff_code"]),
            sanitize_excel_cell(r["staff_name"]),
            sanitize_excel_cell(r["plate_no"]),
            sanitize_excel_cell(r["txn_datetime_str"] or r["txn_date"]),
            sanitize_excel_cell(r["fuel_type"]),
            r["fuel_liters"],
            r["fuel_rate"],
            r["before_vat_cost"],
            r["vat_amount"],
            r["total_cost"],
        ]
        for c_i, val in enumerate(vals, start=1):
            c = ws_det.cell(row=r_i, column=c_i, value=val)
            c.border = thin_border
            if c_i >= 6:
                c.number_format = "#,##0.00"
                c.alignment = Alignment(horizontal="right", vertical="center")
            elif c_i in (1, 5):
                c.alignment = Alignment(horizontal="center", vertical="center")
            else:
                c.alignment = Alignment(vertical="center")

    for idx, w in enumerate([14, 24, 15, 24, 12, 15, 12, 17, 15, 18], start=1):
        ws_det.column_dimensions[get_column_letter(idx)].width = w
    ws_det.freeze_panes = "A2"
    ws_det.auto_filter.ref = f"A1:J{max(len(rows) + 1, 1)}"
    ws_det.sheet_view.zoomScale = 80

    buf = io.BytesIO()
    wb.save(buf)
    buf.seek(0)
    return Response(
        content=buf.getvalue(),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="Fuel_Statement_{data["month_ym"]}.xlsx"'},
    )


@router.delete("/fuel-statements/{month_ym}")
def delete_fuel_statement_month(month_ym: str, user=Depends(verify_jwt)):
    ym = parse_ym(month_ym)
    created_by = user.get("username") or "unknown"
    conn = get_db_connection()
    try:
        with conn.cursor() as cur:
            cur.execute("DELETE FROM staff_odometer_fuel_transactions WHERE month_ym = %s", (ym,))
            cur.execute(
                """
                UPDATE staff_odometer_monthly_logs
                SET fuel_amount = 0, avg_fuel_rate = 0, fuel_cost = 0, mileage_earned = 0, updated_at = NOW()
                WHERE month_ym = %s
                """,
                (ym,),
            )
            sync_monthly_logs_from_transactions(cur, [ym], created_by)
        conn.commit()
        return {"success": True}
    finally:
        conn.close()