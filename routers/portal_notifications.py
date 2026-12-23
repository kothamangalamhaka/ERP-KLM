import os
import re
import threading
import time
from datetime import datetime, date
from typing import Optional

_NOTIF_CACHE = {}
_NOTIF_CACHE_LOCK = threading.Lock()
_NOTIF_CACHE_TTL = 30.0

import psycopg2
from psycopg2.extras import RealDictCursor
from fastapi import APIRouter, Query

router = APIRouter(
    prefix="/py/portal",
    tags=["Portal Notifications"],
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


_MONTH_MAP = {
    "JAN": 1, "FEB": 2, "MAR": 3, "APR": 4, "MAY": 5, "JUN": 6,
    "JUL": 7, "AUG": 8, "SEP": 9, "OCT": 10, "NOV": 11, "DEC": 12,
}


def _parse_single_date(s: str) -> Optional[date]:
    s = s.strip()
    if not s or s.lower() in {"-", "na", "n/a", "none", "null"}:
        return None
    m = re.match(r"^(\d{4})[-/](\d{1,2})[-/](\d{1,2})", s)
    if m:
        try:
            return date(int(m.group(1)), int(m.group(2)), int(m.group(3)))
        except ValueError:
            return None
    m = re.match(r"^(\d{1,2})[\s./-]+([A-Za-z]{3,9}|\d{1,2})[\s./-]+(\d{2,4})$", s)
    if m:
        day = int(m.group(1))
        mp = m.group(2)
        yr = int(m.group(3))
        if yr < 100:
            yr += 2000
        month = int(mp) if mp.isdigit() else _MONTH_MAP.get(mp[:3].upper())
        if month:
            try:
                return date(yr, month, day)
            except ValueError:
                return None
    return None


def parse_flex_date(val) -> Optional[date]:
    if not val:
        return None
    if isinstance(val, datetime):
        return val.date()
    if isinstance(val, date):
        return val
    dates = [_parse_single_date(line) for line in str(val).splitlines()]
    valid = [d for d in dates if d is not None]
    return min(valid) if valid else None


def mask_tail(val: str) -> str:
    s = re.sub(r"\s+", "", str(val or ""))
    if len(s) <= 4:
        return s
    return f"***{s[-4:]}"


def get_field_ci(d: dict, candidates: list) -> str:
    if not isinstance(d, dict):
        return ""
    for k in candidates:
        if k in d and str(d[k] or "").strip():
            return str(d[k]).strip()
    upper_map = {str(k).strip().upper(): v for k, v in d.items()}
    for k in candidates:
        v = upper_map.get(k.upper())
        if v is not None and str(v).strip():
            return str(v).strip()
    return ""


def fmt_expiry_badge(days_left: int) -> tuple[str, str]:
    if days_left < 0:
        return f"Expired {abs(days_left)}d ago", "critical"
    if days_left == 0:
        return "Expires Today", "critical"
    return f"{days_left}d left", "warning"


@router.get("/notifications")
def get_portal_notifications(days: int = Query(30, ge=1, le=90)):
    now = time.monotonic()
    with _NOTIF_CACHE_LOCK:
        cached = _NOTIF_CACHE.get(days)
        if cached and (now - cached[0]) < _NOTIF_CACHE_TTL:
            return cached[1]

    today = date.today()
    notifications = []
    urgent_expiries = []

    conn = get_db_connection()
    try:
        with conn.cursor() as cur:
            try:
                cur.execute(
                    """
                    SELECT
                        m.id, m.plate_no, m.vehicle_type, m.driver_name, m.vehicle_owner,
                        m.driver_mobile, m.site_name, m.chassis_no, m.serial_no,
                        m.eq_insurance_exp, m.fahs_mvpi_exp, m.op_card_exp, m.isthimaara_exp
                    FROM we1_own_eq_master m
                    ORDER BY m.id ASC
                    """
                )
                own_rows = cur.fetchall()

                cur.execute(
                    """
                    SELECT
                        UPPER(TRIM(plate_no)) AS plate_key,
                        driver_name,
                        work_end_date,
                        iqama_no,
                        iqama_expiry,
                        licence_expiry
                    FROM we1_driver_log
                    WHERE plate_no IS NOT NULL AND TRIM(plate_no) <> ''
                    ORDER BY COALESCE(join_date, '1970-01-01'::date) DESC, id DESC
                    """
                )
                active_drivers_map = {}
                latest_driver_map = {}
                for dl_row in cur.fetchall():
                    pk = dl_row["plate_key"]
                    if pk not in latest_driver_map:
                        latest_driver_map[pk] = dl_row
                    if dl_row["work_end_date"] is None:
                        active_drivers_map.setdefault(pk, []).append(dl_row)

                own_tab_map = {
                    "Insurance": "eq_insurance_exp",
                    "FAHS": "fahs_mvpi_exp",
                    "Op Card": "op_card_exp",
                    "Isthimaara": "isthimaara_exp",
                    "Iqama": "iqama_expiry",
                    "Licence": "licence_expiry",
                }

                own_exp_groups = {}
                own_missing_driver_items = []
                own_missing_specs_items = []

                for r in own_rows:
                    plate = (r.get("plate_no") or "").strip()
                    if not plate:
                        continue
                    pk = plate.upper()
                    active_list = active_drivers_map.get(pk, [])
                    drivers_to_check = (
                        active_list
                        if active_list
                        else ([latest_driver_map[pk]] if pk in latest_driver_map else [{}])
                    )

                    vehicle_exp_checks = [
                        ("Insurance", r.get("eq_insurance_exp")),
                        ("FAHS", r.get("fahs_mvpi_exp")),
                        ("Op Card", r.get("op_card_exp")),
                        ("Isthimaara", r.get("isthimaara_exp")),
                    ]
                    for doc_lbl, raw_dt in vehicle_exp_checks:
                        dt = parse_flex_date(raw_dt)
                        if dt is None:
                            continue
                        dl = (dt - today).days
                        if dl <= days:
                            b_txt, b_type = fmt_expiry_badge(dl)
                            own_exp_groups.setdefault(doc_lbl, []).append(
                                {
                                    "label": plate,
                                    "sub": f"{r.get('driver_name') or '-'} | {dt.strftime('%d-%b-%Y')}",
                                    "badge": b_txt,
                                    "badge_type": b_type,
                                }
                            )
                            if doc_lbl in ("Insurance", "FAHS"):
                                tab_key = own_tab_map.get(doc_lbl, "")
                                own_url = (
                                    f"/We1-own-EQ/OWN_EXP.html?tab={tab_key}"
                                    if tab_key
                                    else "/We1-own-EQ/OWN_EXP.html"
                                )
                                urgent_expiries.append(
                                    {
                                        "module": "We1 Own EQ",
                                        "doc_type": doc_lbl,
                                        "title": f"{plate} ({doc_lbl})",
                                        "days_left": dl,
                                        "badge": b_txt,
                                        "severity": b_type,
                                        "url": own_url,
                                    }
                                )

                    for drv in drivers_to_check:
                        drv_name = (drv.get("driver_name") or r.get("driver_name") or "-").strip()
                        for doc_lbl, raw_dt in [
                            ("Iqama", drv.get("iqama_expiry")),
                            ("Licence", drv.get("licence_expiry")),
                        ]:
                            dt = parse_flex_date(raw_dt)
                            if dt is None:
                                continue
                            dl = (dt - today).days
                            if dl <= days:
                                b_txt, b_type = fmt_expiry_badge(dl)
                                own_exp_groups.setdefault(doc_lbl, []).append(
                                    {
                                        "label": plate,
                                        "sub": f"{drv_name} | {dt.strftime('%d-%b-%Y')}",
                                        "badge": b_txt,
                                        "badge_type": b_type,
                                    }
                                )
                                tab_key = own_tab_map.get(doc_lbl, "")
                                own_url = (
                                    f"/We1-own-EQ/OWN_EXP.html?tab={tab_key}"
                                    if tab_key
                                    else "/We1-own-EQ/OWN_EXP.html"
                                )
                                urgent_expiries.append(
                                    {
                                        "module": "We1 Own EQ",
                                        "doc_type": doc_lbl,
                                        "title": f"{plate} ({doc_lbl})",
                                        "days_left": dl,
                                        "badge": b_txt,
                                        "severity": b_type,
                                        "url": own_url,
                                    }
                                )

                    primary_drv = drivers_to_check[0] if drivers_to_check else {}
                    miss_d = []
                    if not str(r.get("site_name") or "").strip():
                        miss_d.append("Site")
                    if not str(r.get("driver_name") or "").strip():
                        miss_d.append("Driver")
                    if not str(r.get("vehicle_owner") or "").strip():
                        miss_d.append("Owner")
                    if not str(r.get("driver_mobile") or "").strip():
                        miss_d.append("Mobile")
                    if not str(primary_drv.get("iqama_no") or "").strip():
                        miss_d.append("Iqama No")
                    if not primary_drv.get("iqama_expiry"):
                        miss_d.append("Iqama Expiry")
                    if miss_d:
                        own_missing_driver_items.append(
                            {
                                "label": plate,
                                "sub": f"Missing: {', '.join(miss_d)}",
                                "badge": f"{len(miss_d)} missing",
                                "badge_type": "warning",
                            }
                        )

                    miss_s = []
                    if not r.get("eq_insurance_exp"):
                        miss_s.append("Insurance")
                    if not r.get("fahs_mvpi_exp"):
                        miss_s.append("FAHS")
                    if not str(r.get("chassis_no") or "").strip():
                        miss_s.append("Chassis No")
                    if not str(r.get("serial_no") or "").strip():
                        miss_s.append("Serial No")
                    if miss_s:
                        own_missing_specs_items.append(
                            {
                                "label": plate,
                                "sub": f"Missing: {', '.join(miss_s)}",
                                "badge": f"{len(miss_s)} missing",
                                "badge_type": "warning",
                            }
                        )

                own_tab_map = {
                    "Insurance": "eq_insurance_exp",
                    "FAHS": "fahs_mvpi_exp",
                    "Op Card": "op_card_exp",
                    "Isthimaara": "isthimaara_exp",
                    "Iqama": "iqama_expiry",
                    "Licence": "licence_expiry",
                }
                for doc_lbl, grp_items in own_exp_groups.items():
                    if grp_items:
                        has_crit = any(i["badge_type"] == "critical" for i in grp_items)
                        slug = re.sub(r"[^a-z0-9]+", "_", doc_lbl.lower()).strip("_")
                        tab_key = own_tab_map.get(doc_lbl, "")
                        own_url = (
                            f"/We1-own-EQ/OWN_EXP.html?tab={tab_key}"
                            if tab_key
                            else "/We1-own-EQ/OWN_EXP.html"
                        )
                        notifications.append(
                            {
                                "id": f"we1_own_exp_{slug}",
                                "title": f"Own EQ: {doc_lbl} Expiry ({len(grp_items)})",
                                "summary": f"Expired or expiring soon ({doc_lbl}) in We1 Own EQ",
                                "severity": "critical" if has_crit else "warning",
                                "count": len(grp_items),
                                "url": own_url,
                                "items": grp_items,
                            }
                        )
                if own_missing_driver_items:
                    notifications.append(
                        {
                            "id": "we1_missing_driver",
                            "title": f"We1 Own EQ: Missing Site / Driver / Owner ({len(own_missing_driver_items)})",
                            "summary": "Vehicles with blank Site, Driver, Owner, Mobile, Iqama, or Expiry",
                            "severity": "warning",
                            "count": len(own_missing_driver_items),
                            "url": "/We1-own-EQ/index.html",
                            "items": own_missing_driver_items,
                        }
                    )
                if own_missing_specs_items:
                    notifications.append(
                        {
                            "id": "we1_missing_specs",
                            "title": f"We1 Own EQ: Missing Insurance / FAHS / Chassis / Serial ({len(own_missing_specs_items)})",
                            "summary": "Vehicles missing equipment specs or expiry dates",
                            "severity": "warning",
                            "count": len(own_missing_specs_items),
                            "url": "/We1-own-EQ/index.html",
                            "items": own_missing_specs_items,
                        }
                    )
            except Exception:
                pass

            try:
                cur.execute(
                    """
                    SELECT e.unique_id, e.name, e.plate_no, e.vehicle_status,
                           e.iqama_expiry, e.passport_expiry, e.licence_expiry, e.health_insurance_expiry,
                           CASE WHEN e.vehicle_status = 'Sold' THEN NULL
                                ELSE COALESCE(vh.fahs_expiry, e.fahs_expiry) END AS fahs_expiry,
                           CASE WHEN e.vehicle_status = 'Sold' THEN NULL
                                ELSE COALESCE(vh.insurance_expiry, e.insurance_expiry) END AS insurance_expiry
                    FROM employees e
                    LEFT JOIN LATERAL (
                        SELECT fahs_expiry, insurance_expiry
                        FROM employee_vehicle_history
                        WHERE employee_id = e.id AND status = 'Active'
                        ORDER BY id DESC LIMIT 1
                    ) vh ON TRUE
                    WHERE e.released_date IS NULL
                    ORDER BY e.name ASC
                    """
                )
                emp_rows = cur.fetchall()
                emp_exp_groups = {}

                emp_doc_defs = [
                    ("IQAMA", "iqama_expiry", True),
                    ("Passport", "passport_expiry", False),
                    ("Licence", "licence_expiry", True),
                    ("Health Insurance", "health_insurance_expiry", False),
                    ("Vehicle FAHS", "fahs_expiry", True),
                    ("Vehicle Insurance", "insurance_expiry", True),
                ]

                for r in emp_rows:
                    emp_lbl = f"{r.get('name') or '-'} ({r.get('unique_id') or '-'})"
                    plate = (r.get("plate_no") or "").strip()
                    for doc_lbl, field_key, is_urgent_type in emp_doc_defs:
                        dt = parse_flex_date(r.get(field_key))
                        if dt is None:
                            continue
                        dl = (dt - today).days
                        if dl <= days:
                            b_txt, b_type = fmt_expiry_badge(dl)
                            item_title = f"{plate} — {r.get('name') or '-'}" if ("Vehicle" in doc_lbl and plate) else emp_lbl
                            emp_exp_groups.setdefault(doc_lbl, []).append(
                                {
                                    "label": item_title,
                                    "sub": f"Expiry: {dt.strftime('%d-%b-%Y')}",
                                    "badge": b_txt,
                                    "badge_type": b_type,
                                }
                            )
                            if is_urgent_type:
                                short_doc = doc_lbl.replace("Vehicle ", "").replace("IQAMA", "Iqama")
                                urgent_expiries.append(
                                    {
                                        "module": "Employee Tracker",
                                        "doc_type": short_doc,
                                        "title": f"{plate or r.get('name') or '-'} ({short_doc})",
                                        "days_left": dl,
                                        "badge": b_txt,
                                        "severity": b_type,
                                        "url": "/Office_staff_directory/Employee_Tracker/Dashboard/EMP_EXP.html",
                                    }
                                )

                for doc_lbl, grp_items in emp_exp_groups.items():
                    if grp_items:
                        has_crit = any(i["badge_type"] == "critical" for i in grp_items)
                        slug = re.sub(r"[^a-z0-9]+", "_", doc_lbl.lower()).strip("_")
                        notifications.append(
                            {
                                "id": f"emp_exp_{slug}",
                                "title": f"Employee Tracker: {doc_lbl} Expiry ({len(grp_items)})",
                                "summary": f"Expired or expiring soon ({doc_lbl}) in EMP_EXP",
                                "severity": "critical" if has_crit else "warning",
                                "count": len(grp_items),
                                "url": "/Office_staff_directory/Employee_Tracker/Dashboard/EMP_EXP.html",
                                "items": grp_items,
                            }
                        )
            except Exception:
                pass

            try:
                cur.execute(
                    """
                    SELECT DISTINCT UPPER(TRIM(COALESCE(NULLIF(plate_number, ''), record_data->>'PLATE NO', ''))) AS plate_key,
                           COALESCE(record_data->>'OWNER NAME', record_data->>'OWNER', '(No Owner)') AS owner_name
                    FROM erp_records
                    WHERE deleted_at IS NULL
                    """
                )
                erp_plates = cur.fetchall()
                cur.execute("SELECT plate_key, file_url FROM customer_directory_ishtimaras")
                ish_set = {str(r["plate_key"] or "").strip().upper() for r in cur.fetchall() if r.get("file_url")}

                cust_pending_items = []
                for ep in erp_plates:
                    pk = (ep.get("plate_key") or "").strip()
                    if pk and pk not in ish_set:
                        cust_pending_items.append(
                            {
                                "label": pk,
                                "sub": f"Owner: {ep.get('owner_name') or '-'} | Ishtimara Pending",
                                "badge": "Pending",
                                "badge_type": "warning",
                            }
                        )
                if cust_pending_items:
                    notifications.append(
                        {
                            "id": "cust_docs_pending",
                            "title": f"Customer Docs: Pending Ishtimara ({len(cust_pending_items)})",
                            "summary": "Active plates still missing Ishtimara document upload",
                            "severity": "warning",
                            "count": len(cust_pending_items),
                            "url": "/Office/Customers_Docs/index.html",
                            "items": cust_pending_items[:80],
                        }
                    )
            except Exception:
                pass

            try:
                cur.execute(
                    """
                    SELECT id, sn, plate_number, site, record_data
                    FROM erp_records
                    WHERE deleted_at IS NULL
                    ORDER BY sn ASC
                    """
                )
                mdb_rows = cur.fetchall()

                mobile_to_owners = {}
                owner_to_mobiles = {}
                no_owner_items = []
                no_data_items = []
                we1_mobile_issue_items = []
                mdb_exp_groups = {
                    "Iqama": [],
                    "Licence": [],
                    "Insurance": [],
                    "FAHS": [],
                }

                excluded_mobiles = {"0", "00", "NA", "N/A", "NONE", "-"}
                active_statuses = {"RUNNING", "MOBILIZING", "MOBILISING"}

                for row in mdb_rows:
                    d = row.get("record_data") or {}
                    status_val = get_field_ci(d, ["STATUS"]).upper()
                    if status_val not in active_statuses:
                        continue
                    plate = (row.get("plate_number") or get_field_ci(d, ["PLATE NO", "PLATE NUMBER"]) or f"SN-{row.get('sn')}").strip()
                    site = (row.get("site") or get_field_ci(d, ["SITE"]) or "").strip()
                    owner = get_field_ci(d, ["OWNER NAME", "OWNER"])
                    owner_mob = get_field_ci(d, ["OWNER NUMBER", "MOBILE (OWNER)", "OWNER MOBILE", "OWNER MOBILE NO"])
                    driver = get_field_ci(d, ["DRIVER NAME", "DRIVER"])

                    if not owner:
                        no_owner_items.append(
                            {
                                "label": plate,
                                "sub": f"Site: {site or '-'} | Driver: {driver or '-'}",
                                "badge": "No Owner",
                                "badge_type": "warning",
                            }
                        )
                    else:
                        o_key = " ".join(owner.upper().split())
                        m_key = re.sub(r"\D+", "", owner_mob)
                        is_we1_mob = m_key.endswith("553610195")
                        if o_key.startswith("WE1") and not is_we1_mob:
                            we1_mobile_issue_items.append(
                                {
                                    "label": f"{plate} — {owner}",
                                    "sub": f"Has {mask_tail(m_key)} (Expected 553610195)" if m_key else "Owner mobile is blank (Expected 553610195)",
                                    "badge": "Wrong Mobile" if m_key else "No Mobile",
                                    "badge_type": "warning",
                                }
                            )
                        if m_key and m_key not in excluded_mobiles and o_key != "DRIVER IS THE OWNER":
                            if not is_we1_mob:
                                mobile_to_owners.setdefault(m_key, set()).add(o_key)
                            owner_to_mobiles.setdefault(o_key, set()).add(m_key)

                    if not site and not owner and not driver:
                        no_data_items.append(
                            {
                                "label": plate,
                                "sub": f"SN: {row.get('sn')}",
                                "badge": "No Data",
                                "badge_type": "info",
                            }
                        )

                    exp_defs = [
                        ("Iqama", ["IQAMA EXPIRE DATE", "IQAMA EXPIRE"]),
                        ("Licence", ["LICENSE EXPIRE DATE", "LICENSE EXPIRE", "LICENCE EXPIRE DATE", "LICENCE EXPIRE"]),
                        ("Insurance", ["EQ INSURANSE EXPIRE DATE", "EQ INSURANCE EXPIRE DATE", "EQ INSURAN", "EQ INSURANCE"]),
                        ("FAHS", ["FAHS MVPI EXPIRE", "FAHS MVPI", "FAHS MVPI EXPIRE DATE"]),
                    ]
                    for doc_lbl, keys in exp_defs:
                        raw_dt = get_field_ci(d, keys)
                        dt = parse_flex_date(raw_dt)
                        if dt is None:
                            continue
                        dl = (dt - today).days
                        if dl <= days:
                            b_txt, b_type = fmt_expiry_badge(dl)
                            mdb_exp_groups[doc_lbl].append(
                                {
                                    "label": plate,
                                    "sub": f"{owner or driver or '-'} | {dt.strftime('%d-%b-%Y')}",
                                    "badge": b_txt,
                                    "badge_type": b_type,
                                }
                            )
                            sub_map = {
                                "Iqama": "iqama-expiry",
                                "Licence": "licence-expiry",
                                "Insurance": "insurance-expiry",
                                "FAHS": "fahs-expiry",
                            }
                            sub_id = sub_map.get(doc_lbl, "")
                            exp_url = (
                                f"/Master_Data_Base/MDB_issues.html?panel=expiryPanel&sub={sub_id}"
                                if sub_id
                                else "/Master_Data_Base/MDB_issues.html?panel=expiryPanel"
                            )
                            urgent_expiries.append(
                                {
                                    "module": "Master DB",
                                    "doc_type": doc_lbl,
                                    "title": f"{plate} ({doc_lbl})",
                                    "days_left": dl,
                                    "badge": b_txt,
                                    "severity": b_type,
                                    "url": exp_url,
                                }
                            )

                same_mob_diff_owner = [
                    {
                        "label": f"Mobile {mask_tail(m)}",
                        "sub": f"Owners: {', '.join(sorted(owners)[:3])}",
                        "badge": f"{len(owners)} owners",
                        "badge_type": "warning",
                    }
                    for m, owners in mobile_to_owners.items()
                    if len(owners) > 1
                ]
                same_owner_diff_mob = [
                    {
                        "label": o,
                        "sub": f"Mobiles: {', '.join(mask_tail(m) for m in sorted(mobs)[:3])}",
                        "badge": f"{len(mobs)} numbers",
                        "badge_type": "warning",
                    }
                    for o, mobs in owner_to_mobiles.items()
                    if len(mobs) > 1
                ]

                if same_mob_diff_owner:
                    notifications.append(
                        {
                            "id": "mdb_same_mob_diff_owner",
                            "title": f"MDB: Same Mobile, Different Owner ({len(same_mob_diff_owner)})",
                            "summary": "Owner mobile number shared across multiple owner names",
                            "severity": "warning",
                            "count": len(same_mob_diff_owner),
                            "url": "/Master_Data_Base/MDB_issues.html?panel=ownerPanel",
                            "items": same_mob_diff_owner,
                        }
                    )
                if same_owner_diff_mob:
                    notifications.append(
                        {
                            "id": "mdb_same_owner_diff_mob",
                            "title": f"MDB: Same Owner, Different Mobile ({len(same_owner_diff_mob)})",
                            "summary": "Owner name has multiple different mobile numbers",
                            "severity": "warning",
                            "count": len(same_owner_diff_mob),
                            "url": "/Master_Data_Base/MDB_issues.html?panel=ownerPanel",
                            "items": same_owner_diff_mob,
                        }
                    )
                if we1_mobile_issue_items:
                    notifications.append(
                        {
                            "id": "mdb_we1_mobile_mismatch",
                            "title": f"MDB: WE1 Owner Mobile Issue ({len(we1_mobile_issue_items)})",
                            "summary": "WE1 owners missing 553610195 or using a different mobile number",
                            "severity": "warning",
                            "count": len(we1_mobile_issue_items),
                            "url": "/Master_Data_Base/MDB_issues.html?panel=ownerPanel",
                            "items": we1_mobile_issue_items[:80],
                        }
                    )
                if no_owner_items:
                    notifications.append(
                        {
                            "id": "mdb_no_owner",
                            "title": f"MDB: No Owner Data ({len(no_owner_items)})",
                            "summary": "Master DB records missing Owner Name",
                            "severity": "warning",
                            "count": len(no_owner_items),
                            "url": "/Master_Data_Base/MDB_issues.html?panel=noOwnerPanel",
                            "items": no_owner_items[:80],
                        }
                    )
                exp_sub_map = {
                    "Iqama": "iqama-expiry",
                    "Licence": "licence-expiry",
                    "Insurance": "insurance-expiry",
                    "FAHS": "fahs-expiry",
                }
                for doc_lbl, items_list in mdb_exp_groups.items():
                    if items_list:
                        has_crit = any(i["badge_type"] == "critical" for i in items_list)
                        sub_id = exp_sub_map.get(doc_lbl, "")
                        exp_url = (
                            f"/Master_Data_Base/MDB_issues.html?panel=expiryPanel&sub={sub_id}"
                            if sub_id
                            else "/Master_Data_Base/MDB_issues.html?panel=expiryPanel"
                        )
                        notifications.append(
                            {
                                "id": f"mdb_exp_{doc_lbl.lower()}",
                                "title": f"MDB {doc_lbl} Expiry ({len(items_list)})",
                                "summary": f"Master DB {doc_lbl} expired or expiring within {days} days",
                                "severity": "critical" if has_crit else "warning",
                                "count": len(items_list),
                                "url": exp_url,
                                "items": items_list[:80],
                            }
                        )
                if no_data_items:
                    notifications.append(
                        {
                            "id": "mdb_no_data",
                            "title": f"MDB: No Data ({len(no_data_items)})",
                            "summary": "Master DB records missing Site, Owner, and Driver",
                            "severity": "info",
                            "count": len(no_data_items),
                            "url": "/Master_Data_Base/MDB_issues.html?panel=noDataPanel",
                            "items": no_data_items[:80],
                        }
                    )
            except Exception:
                pass

            try:
                cur.execute(
                    """
                    SELECT sn, name, iqama_exp, licence_exp
                    FROM manpowerdb
                    WHERE iqama_exp IS NOT NULL OR licence_exp IS NOT NULL
                    """
                )
                mp_rows = cur.fetchall()
                mp_exp_groups = {}
                for r in mp_rows:
                    emp_name = (r.get("name") or f"SN-{r.get('sn')}").strip()
                    for doc_lbl, raw_dt in [("Iqama", r.get("iqama_exp")), ("Licence", r.get("licence_exp"))]:
                        dt = parse_flex_date(raw_dt)
                        if dt is None:
                            continue
                        dl = (dt - today).days
                        if dl <= days:
                            b_txt, b_type = fmt_expiry_badge(dl)
                            mp_exp_groups.setdefault(doc_lbl, []).append(
                                {
                                    "label": emp_name,
                                    "sub": f"Expiry: {dt.strftime('%d-%b-%Y')}",
                                    "badge": b_txt,
                                    "badge_type": b_type,
                                }
                            )
                            urgent_expiries.append(
                                {
                                    "module": "Manpower DB",
                                    "doc_type": doc_lbl,
                                    "title": f"{emp_name} ({doc_lbl})",
                                    "days_left": dl,
                                    "badge": b_txt,
                                    "severity": b_type,
                                    "url": "/Office/Manpower_DB/index.html",
                                }
                            )
                for doc_lbl, grp_items in mp_exp_groups.items():
                    if grp_items:
                        has_crit = any(i["badge_type"] == "critical" for i in grp_items)
                        notifications.append(
                            {
                                "id": f"manpower_exp_{doc_lbl.lower()}",
                                "title": f"Manpower DB: {doc_lbl} Expiry ({len(grp_items)})",
                                "summary": f"Manpower {doc_lbl} expired or expiring soon",
                                "severity": "critical" if has_crit else "warning",
                                "count": len(grp_items),
                                "url": "/Office/Manpower_DB/index.html",
                                "items": grp_items[:80],
                            }
                        )
            except Exception:
                pass

            try:
                cur.execute(
                    """
                    SELECT id, plate_no, auto_plate_id, month_year, particulars,
                           amount, vat_status, qc_entry, status, ref_no, owner_name
                    FROM debit_notes
                    WHERE LOWER(TRIM(COALESCE(status, ''))) = 'paid'
                    ORDER BY id DESC
                    """
                )
                dn_rows = cur.fetchall()
                dn_qc_items = []
                for r in dn_rows:
                    try:
                        num_amt = float(r.get("amount") or 0)
                    except (ValueError, TypeError):
                        num_amt = 0.0
                    is_excl = str(r.get("vat_status") or "").strip().lower() == "excluded"
                    vat_val = round(num_amt * 0.15, 2) if is_excl else 0.0
                    num_total = round(num_amt + vat_val, 2)
                    try:
                        num_qc = float(r.get("qc_entry") or 0)
                    except (ValueError, TypeError):
                        num_qc = 0.0
                    diff = round(num_total - num_qc, 2)
                    if num_total > 0 and (num_total - num_qc) > 0.001:
                        plate_label = (
                            (r.get("plate_no") or "").strip()
                            or (r.get("auto_plate_id") or "").strip()
                            or f"ID #{r.get('id')}"
                        )
                        part_str = (r.get("particulars") or "").strip()
                        ref_str = (r.get("ref_no") or "").strip()
                        month_str = (r.get("month_year") or "").strip()
                        lbl = f"{plate_label} — {part_str}" if part_str else plate_label
                        sub_parts = [f"Total: {num_total:.2f}", f"QC: {num_qc:.2f}"]
                        if ref_str:
                            sub_parts.append(f"Ref: {ref_str}")
                        if month_str:
                            sub_parts.append(month_str)
                        dn_qc_items.append(
                            {
                                "label": lbl,
                                "sub": " | ".join(sub_parts),
                                "badge": f"Diff: {diff:.2f}",
                                "badge_type": "critical",
                            }
                        )
                if dn_qc_items:
                    notifications.append(
                        {
                            "id": "debit_note_qc_mismatch",
                            "module": "Debit Note Tracker",
                            "title": f"Debit Note Tracker: QC Entry Mismatch ({len(dn_qc_items)})",
                            "summary": "Paid Debit Notes where QC Entry is less than Total Amount",
                            "severity": "critical",
                            "count": len(dn_qc_items),
                            "url": "/Debit_Notes/index.html",
                            "items": dn_qc_items[:80],
                        }
                    )
            except Exception:
                pass

        urgent_expiries.sort(key=lambda x: x["days_left"])
        result = {
            "success": True,
            "notification_count": len(notifications),
            "total_items": sum(n["count"] for n in notifications),
            "urgent_expiries": urgent_expiries[:60],
            "notifications": notifications,
        }
        with _NOTIF_CACHE_LOCK:
            _NOTIF_CACHE[days] = (time.monotonic(), result)
        return result
    finally:
        conn.close()