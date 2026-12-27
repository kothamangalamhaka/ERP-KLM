import os
import io
import json
import base64
import urllib.request
import calendar
from datetime import datetime, date, timedelta
from fastapi import APIRouter, Depends, HTTPException
from utils.erp_auth import verify_erp_token
from fastapi.responses import Response
from pydantic import BaseModel
from typing import Optional, List, Any
import psycopg2
from psycopg2.extras import RealDictCursor
import openpyxl
from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
from openpyxl.utils import get_column_letter

router = APIRouter(
    prefix="/py/aks",
    tags=["AKS Tracker"],
    dependencies=[Depends(verify_erp_token)],
)

def get_db_connection():
    return psycopg2.connect(
        dbname=os.getenv("DB_NAME"),
        user=os.getenv("DB_USER"),
        password=os.getenv("DB_PASS"),
        host=os.getenv("DB_HOST", "127.0.0.1"),
        port=os.getenv("DB_PORT", "5432")
    )



class AKSCellUpdate(BaseModel):
    equipment_id: int
    field: str
    value: Any

class AKSSavePayload(BaseModel):
    updates: List[AKSCellUpdate]

ALLOWED_FIELDS = {
    "off_site_insurance",
    "on_site_insurance",
    "off_site_mtc",
    "work_assign_site",
    "reached_site_date",
    "site_first_month_mtc",
    "site_second_month_mtc"
}

def normalize_company_name(raw_site: str) -> str:
    if not raw_site:
        return ""
    s = raw_site.strip().lower()
    if "haka" in s:
        return "Haka"
    if "aljoda" in s or "al joda" in s or "joda" in s:
        return "Al Joda"
    if "masar" in s or "wheel" in s:
        return "Masar Wheels"
    if "we1" in s or "we 1" in s or "we-1" in s:
        return "We1"
    return ""

def clean_site_name(raw_site: str) -> str:
    if not raw_site:
        return ""
    import re
    clean = str(raw_site).strip()
    unwanted = [
        r'\bL\s*&\s*T\s+Solar\b', r'\bL\s*&\s*T\b', r'\bHydro\b',
        r'\(?\s*re\s*running\s*\)?', r'\brerunning\b', r'\b22\b', r'\bZ\b', r'\bHaka\b',
        r'\bAl\s*Joda\b', r'\bAljoda\b', r'\bMasar\s*Wheels\b',
        r'\bMasar\b', r'\bWe\s*1\b', r'\bWe1\b', r'\bWe-1\b'
    ]
    for p in unwanted:
        clean = re.sub(p, ' ', clean, flags=re.IGNORECASE)
    clean = re.sub(r'[-–—_/\\,|()]+', ' ', clean)
    return re.sub(r'\s+', ' ', clean).strip()

@router.get("/data")
def get_aks_data():
    try:
        conn = get_db_connection()
        cur = conn.cursor(cursor_factory=RealDictCursor)
        
        cur.execute("""
            SELECT 
                e.id,
                e.plate_no,
                COALESCE(a.asset_type, '') AS asset_type,
                COALESCE(a.model, '') AS model,
                COALESCE(a.make, '') AS make,
                COALESCE(a.owner_name, '') AS owner_name,
                e.purchase_date,
                COALESCE(e.purchase_cost, 0) AS purchase_cost,
                COALESCE(a.off_site_insurance, 0) AS off_site_insurance,
                COALESCE(a.on_site_insurance, 0) AS on_site_insurance
            FROM equipments e
            LEFT JOIN equipment_aks_details a ON e.id = a.equipment_id
            ORDER BY e.purchase_date ASC NULLS LAST, e.id ASC;
        """)
        equipments = cur.fetchall()

        cur.execute("""
            SELECT plate_no, site_name, work_start_date, work_end_date 
            FROM vehicle_site_log 
            ORDER BY work_start_date ASC NULLS LAST, id ASC;
        """)
        site_logs = cur.fetchall()

        own_eq_map = {}
        owner_logs_by_plate = {}
        try:
            cur.execute("""
                SELECT UPPER(TRIM(plate_no)) AS plate_key,
                       COALESCE(vehicle_type, '') AS vehicle_type,
                       COALESCE(vehicle_owner, '') AS vehicle_owner
                FROM we1_own_eq_master
                WHERE plate_no IS NOT NULL;
            """)
            for r in cur.fetchall():
                own_eq_map[r["plate_key"]] = r

            cur.execute("""
                SELECT UPPER(TRIM(plate_no)) AS plate_key,
                       COALESCE(owner_name, '') AS owner_name,
                       start_date,
                       end_date
                FROM we1_owner_log
                WHERE plate_no IS NOT NULL
                ORDER BY COALESCE(start_date, '1970-01-01'::date) ASC, id ASC;
            """)
            for r in cur.fetchall():
                pk = r["plate_key"]
                owner_logs_by_plate.setdefault(pk, []).append({
                    "owner_name": (r["owner_name"] or "").strip(),
                    "start_date": r["start_date"].isoformat() if r["start_date"] else None,
                    "end_date": r["end_date"].isoformat() if r["end_date"] else None,
                })
        except Exception:
            pass

        cur.execute("""
            SELECT 
                equipment_id, year, month, 
                COALESCE(maintenance_cost, 0) AS maintenance_cost,
                COALESCE(basic_salary, 0) AS basic_salary,
                COALESCE(overtime, 0) AS overtime,
                COALESCE(allowance, 0) AS allowance,
                COALESCE(penalty, 0) AS penalty,
                COALESCE(santook_rent, 0) AS santook_rent,
                COALESCE(kafil_comm, 0) AS kafil_comm,
                kafil_pct,
                COALESCE(owner_comm, 0) AS owner_comm,
                COALESCE(investor_comm, 0) AS investor_comm,
                COALESCE(insurance, 0) AS insurance,
                COALESCE(debit, 0) AS debit,
                COALESCE(pwas, 0) AS pwas,
                COALESCE(other_expense, 0) AS other_expense,
                COALESCE(op_revenue, 0) AS op_revenue
            FROM equipment_monthly_logs;
        """)
        maint_logs = cur.fetchall()

        insurance_policies_by_eq = {}
        try:
            cur.execute("""
                SELECT equipment_id, start_date, end_date, COALESCE(amount, 0) AS amount
                FROM equipment_insurance_policies
                ORDER BY start_date ASC, id ASC;
            """)
            for pr in cur.fetchall():
                insurance_policies_by_eq.setdefault(pr["equipment_id"], []).append(pr)
        except Exception:
            pass

        cur.close()
        conn.close()

        maint_map = {}
        ins_map = {}
        otc_map = {}
        toc_map = {}
        rev_map = {}
        sal_map = {}
        other_exp_map = {}
        kafil_map = {}
        investor_map = {}
        owner_comm_map = {}
        all_logged_months = set()
        for ml in maint_logs:
            k = f"{ml['equipment_id']}_{ml['year']}_{ml['month']}"
            m_cost = float(ml["maintenance_cost"])
            maint_map[k] = m_cost
            ins_val_log = float(ml.get("insurance") or 0)
            ins_map[k] = ins_val_log
            if ins_val_log > 0:
                all_logged_months.add((ml["year"], ml["month"]))
            rev_map[k] = float(ml["op_revenue"])

            # Calculate Operational Expenses (OTC) - without commission
            rev = float(ml["op_revenue"])
            raw_pct = ml["kafil_pct"]
            raw_comm = float(ml["kafil_comm"])

            if raw_pct is not None:
                pct = float(raw_pct)
                kaf = round(rev * (pct / 100.0), 1) if (pct > 0 and rev > 0) else raw_comm
            elif raw_comm > 0:
                kaf = raw_comm
            else:
                # Default 3% if single non-We1 company active in that month
                eq_obj = next((e for e in equipments if e["id"] == ml["equipment_id"]), None)
                p_up = (eq_obj["plate_no"] or "").strip().upper() if eq_obj else ""
                m_start_d = date(ml["year"], ml["month"], 1)
                _, l_day = calendar.monthrange(ml["year"], ml["month"])
                m_end_d = date(ml["year"], ml["month"], l_day)
                active_comps = set()
                for s in site_logs:
                    if (s["plate_no"] or "").strip().upper() == p_up:
                        st, en = s["work_start_date"], s["work_end_date"]
                        if st and ((not en and st <= m_end_d) or (en and st <= m_end_d and en >= m_start_d)):
                            cn = normalize_company_name(s["site_name"])
                            if cn:
                                active_comps.add(cn)
                is_single_non_we1 = (len(active_comps) == 1 and "We1" not in active_comps)
                kaf = round(rev * 0.03, 1) if (is_single_non_we1 and rev > 0) else 0.0
            net_sal = float(ml["basic_salary"]) + float(ml["overtime"]) + float(ml["allowance"]) - float(ml["penalty"])
            other_exp_val = float(ml["debit"]) + float(ml["pwas"]) + float(ml["other_expense"])
            tot_otc = net_sal + float(ml["santook_rent"]) + other_exp_val
            # TOC = Commission paid (Kafil + Owner). Investor commission is omitted from this screen.
            tot_toc = kaf + float(ml["owner_comm"])
            sal_map[k] = net_sal
            other_exp_map[k] = other_exp_val
            kafil_map[k] = kaf
            investor_map[k] = float(ml["investor_comm"])
            owner_comm_map[k] = float(ml["owner_comm"])
            otc_map[k] = tot_otc
            toc_map[k] = tot_toc

            if m_cost > 0 or tot_otc > 0 or tot_toc > 0 or rev > 0 or net_sal != 0 or other_exp_val != 0:
                all_logged_months.add((ml["year"], ml["month"]))

        # Build dynamic month timeline starting from earliest site/expense log up to current month
        for s in site_logs:
            if s["work_start_date"]:
                all_logged_months.add((s["work_start_date"].year, s["work_start_date"].month))

        today = date.today()
        # Purchase date ഉള്ളതിൽ ഏറ്റവും പഴയ തീയതിയിൽ നിന്ന് മാത്രം ടൈംലൈൻ ആരംഭിക്കുന്നു
        valid_p_dates = [eq["purchase_date"] for eq in equipments if eq["purchase_date"]]
        if valid_p_dates:
            earliest_p = min(valid_p_dates)
            min_y, min_m = earliest_p.year, earliest_p.month
        elif all_logged_months:
            min_y, min_m = min(all_logged_months)
        else:
            min_y, min_m = today.year, today.month

        timeline = []
        cur_y, cur_m = min_y, min_m
        while (cur_y < today.year) or (cur_y == today.year and cur_m <= today.month):
            m_abbr = calendar.month_abbr[cur_m]
            timeline.append({
                "year": cur_y,
                "month": cur_m,
                "label": f"{m_abbr} {cur_y}"
            })
            if cur_m == 12:
                cur_y += 1
                cur_m = 1
            else:
                cur_m += 1

        records = []

        for eq in equipments:
            eq_id = eq["id"]
            p_clean = (eq["plate_no"] or "").strip().upper()
            matched_sites = [s for s in site_logs if (s["plate_no"] or "").strip().upper() == p_clean]

            site_intervals = []
            for s in matched_sites:
                s_start = s["work_start_date"]
                s_end = s["work_end_date"]
                if s_start:
                    site_intervals.append({
                        "start": s_start,
                        "end": s_end,
                        "raw": s
                    })

            def _is_day_on_site(d_check):
                for interval in site_intervals:
                    st = interval["start"]
                    en = interval["end"]
                    if en:
                        if st <= d_check <= en:
                            return True
                    else:
                        if d_check >= st:
                            return True
                return False

            calculated_off_site_mtc = 0.0
            on_site_maint_map = {}
            off_site_ins_map = {}
            on_site_ins_map = {}
            p_date = eq["purchase_date"]

            all_eq_years_months = set()
            for ml in maint_logs:
                if ml["equipment_id"] == eq_id:
                    all_eq_years_months.add((ml["year"], ml["month"]))

            for yr, mn in all_eq_years_months:
                total_mtc = maint_map.get(f"{eq_id}_{yr}_{mn}", 0.0)
                if total_mtc <= 0:
                    continue

                _, num_days = calendar.monthrange(yr, mn)
                daily_cost = total_mtc / num_days

                for day in range(1, num_days + 1):
                    current_d = date(yr, mn, day)
                    if not _is_day_on_site(current_d):
                        calculated_off_site_mtc += daily_cost
                    else:
                        on_site_maint_map[f"{yr}_{mn}"] = on_site_maint_map.get(f"{yr}_{mn}", 0.0) + daily_cost

            def _resolve_aks_ins_ym(d_curr):
                data_start_ym = (2026, 1)
                ym = (d_curr.year, d_curr.month)
                if p_date and p_date >= date(2026, 1, 1):
                    p_ym = (p_date.year, p_date.month)
                    if ym < p_ym:
                        prev_ym = (p_date.year - 1, 12) if p_date.month == 1 else (p_date.year, p_date.month - 1)
                        return max(prev_ym, data_start_ym)
                if ym < data_start_ym:
                    return data_start_ym
                return ym

            # Auto-calculate Off-Site vs On-Site Insurance day-by-day from policies
            eq_policies = insurance_policies_by_eq.get(eq_id, [])
            if eq_policies:
                for pol in eq_policies:
                    st_d = pol["start_date"]
                    en_d = pol["end_date"]
                    amt_f = float(pol["amount"] or 0)
                    if not st_d or not en_d or en_d < st_d or amt_f <= 0:
                        continue
                    total_days = (en_d - st_d).days + 1
                    daily_ins = amt_f / total_days
                    curr_d = st_d
                    while curr_d <= en_d:
                        t_yr, t_mn = _resolve_aks_ins_ym(curr_d)
                        mk = f"{t_yr}_{t_mn}"
                        if _is_day_on_site(curr_d):
                            on_site_ins_map[mk] = on_site_ins_map.get(mk, 0.0) + daily_ins
                        else:
                            off_site_ins_map[mk] = off_site_ins_map.get(mk, 0.0) + daily_ins
                        curr_d += timedelta(days=1)
            else:
                for yr, mn in all_eq_years_months:
                    m_ins = ins_map.get(f"{eq_id}_{yr}_{mn}", 0.0)
                    if m_ins <= 0:
                        continue
                    _, num_days = calendar.monthrange(yr, mn)
                    daily_ins = m_ins / num_days
                    mk = f"{yr}_{mn}"
                    for day in range(1, num_days + 1):
                        if _is_day_on_site(date(yr, mn, day)):
                            on_site_ins_map[mk] = on_site_ins_map.get(mk, 0.0) + daily_ins
                        else:
                            off_site_ins_map[mk] = off_site_ins_map.get(mk, 0.0) + daily_ins

            month_columns_data = []
            for tm in timeline:
                yr, mn = tm["year"], tm["month"]
                m_start = date(yr, mn, 1)
                _, last_day = calendar.monthrange(yr, mn)
                m_end = date(yr, mn, last_day)

                # Site assignment matching
                matched_site_names = []
                for s in matched_sites:
                    st = s["work_start_date"]
                    en = s["work_end_date"]
                    if st and ((not en and st <= m_end) or (en and st <= m_end and en >= m_start)):
                        c_name = normalize_company_name(s["site_name"])
                        s_clean = clean_site_name(s["site_name"])
                        c_site = f"{s_clean} - {c_name}" if (s_clean and c_name) else (s_clean or c_name or s["site_name"])
                        c_site = c_site.strip()
                        if c_site and not any(existing.strip().lower() == c_site.lower() for existing in matched_site_names):
                            matched_site_names.append(c_site)

                site_display = " / ".join(matched_site_names) if matched_site_names else ""
                mtc_val = on_site_maint_map.get(f"{yr}_{mn}", 0.0)
                otc_val = otc_map.get(f"{eq_id}_{yr}_{mn}", 0.0)
                toc_val = toc_map.get(f"{eq_id}_{yr}_{mn}", 0.0)
                tor_val = rev_map.get(f"{eq_id}_{yr}_{mn}", 0.0)
                sal_val = sal_map.get(f"{eq_id}_{yr}_{mn}", 0.0)
                other_exp_val = other_exp_map.get(f"{eq_id}_{yr}_{mn}", 0.0)
                kafil_val = kafil_map.get(f"{eq_id}_{yr}_{mn}", 0.0)
                investor_val = investor_map.get(f"{eq_id}_{yr}_{mn}", 0.0)
                owner_comm_val = owner_comm_map.get(f"{eq_id}_{yr}_{mn}", 0.0)

                month_columns_data.append({
                    "site": site_display,
                    "mtc": round(mtc_val, 2),
                    "otc": round(otc_val, 2),
                    "toc": round(toc_val, 2),
                    "tor": round(tor_val, 2),
                    "salary": round(sal_val, 2),
                    "other_expense": round(other_exp_val, 2),
                    "kafil_comm": round(kafil_val, 2),
                    "investor_comm": round(investor_val, 2),
                    "owner_comm": round(owner_comm_val, 2),
                    "off_site_ins": round(off_site_ins_map.get(f"{yr}_{mn}", 0.0), 2),
                    "on_site_ins": round(on_site_ins_map.get(f"{yr}_{mn}", 0.0), 2)
                })

            p_key = (eq.get("plate_no") or "").strip().upper()
            own_eq = own_eq_map.get(p_key)
            mapped_asset_type = eq.get("asset_type", "")
            default_owner = eq.get("owner_name", "")
            if own_eq:
                vt = (own_eq.get("vehicle_type") or "").strip().lower()
                if "dyna" in vt:
                    mapped_asset_type = "Dyna"
                elif any(k in vt for k in ("dump truck", "flatbed", "flat bed", "water tanker", "tanker", "head", "trailer", "tractor")):
                    mapped_asset_type = "Head"
                if (own_eq.get("vehicle_owner") or "").strip():
                    default_owner = own_eq["vehicle_owner"].strip()

            total_off_ins = round(sum(m["off_site_ins"] for m in month_columns_data), 2)
            total_on_ins = round(sum(m["on_site_ins"] for m in month_columns_data), 2)
            net_off_site_mtc = calculated_off_site_mtc
            records.append({
                **eq,
                "asset_type": mapped_asset_type,
                "default_owner_name": default_owner,
                "owner_logs": owner_logs_by_plate.get(p_key, []),
                "off_site_insurance": total_off_ins,
                "on_site_insurance": total_on_ins,
                "off_site_mtc": round(net_off_site_mtc, 2),
                "months_data": month_columns_data
            })

        return {
            "success": True, 
            "records": records, 
            "timeline": timeline
        }
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

def _extract_json_obj(text_out: str) -> dict:
    import re
    cleaned = text_out.strip()
    if cleaned.startswith("```"):
        cleaned = re.sub(r"^```(?:json)?\s*|\s*```$", "", cleaned, flags=re.IGNORECASE | re.DOTALL).strip()
    m = re.search(r"\{.*\}", cleaned, flags=re.DOTALL)
    if m:
        cleaned = m.group(0)
    return json.loads(cleaned)

def parse_single_istimara(img_bytes: bytes, mime_type: str, existing_makers: List[str]) -> dict:
    import time
    import urllib.error

    makers_hint = ", ".join(existing_makers[:60]) if existing_makers else "Mercedes, Volvo, MAN, Isuzu, Scania, Hino"
    prompt = (
        "Extract vehicle details from this Saudi Vehicle Registration (Istimara / رخصة سير) image.\n"
        "Return ONLY valid JSON with exact keys: "
        '{"plate_no": string or null, "model": string or null, "make": string or null}.\n'
        '- plate_no: English plate number from رقم اللوحة with digits first then 3 letters joined without spaces (example: "4495 XRA", "5645 JAA").\n'
        '- model: 4-digit manufacturing year from سنة الصنع converted strictly from Arabic-Indic digits (٠=0, ١=1, ٢=2, ٣=3, ٤=4, ٥=5, ٦=6, ٧=7, ٨=8, ٩=9; do NOT confuse ٠ dot with ١ vertical line, e.g. ٢٠٠٦ is "2006", ٢٠١٨ is "2018").\n'
        f"- make: Short English brand/maker name only from ماركة (e.g. مرسيدس -> Mercedes, فولفو -> Volvo, ايسوزو -> Isuzu, مان -> MAN, سكانيا -> Scania). Prefer exact spelling from: [{makers_hint}]."
    )
    b64_str = base64.b64encode(img_bytes).decode("ascii")
    errors = []

    retryable = False

    # 1. Try Groq Free Vision first (Fastest ~0.5-1s) if GROQ_API_KEY is set
    groq_key = (os.getenv("GROQ_API_KEY") or "").strip()
    if groq_key:
        try:
            g_body = json.dumps({
                "model": "qwen/qwen3.8-27b",
                "messages": [{
                    "role": "user",
                    "content": [
                        {"type": "text", "text": prompt},
                        {"type": "image_url", "image_url": {"url": f"data:{mime_type};base64,{b64_str}"}},
                    ],
                }],
                "temperature": 0.1,
            }).encode("utf-8")
            groq_url = "https" + "://api.groq.com/openai/v1/chat/completions"
            req = urllib.request.Request(
                groq_url,
                data=g_body,
                headers={"Content-Type": "application/json", "Authorization": f"Bearer {groq_key}", "User-Agent": "Mozilla/5.0"},
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=15) as resp:
                rj = json.loads(resp.read().decode("utf-8"))
            parsed = _extract_json_obj(rj["choices"][0]["message"]["content"])
            return {
                "success": True,
                "plate_no": (parsed.get("plate_no") or "").strip(),
                "model": (str(parsed.get("model") or "")).strip(),
                "make": (parsed.get("make") or "").strip(),
                "provider": "Groq",
            }
        except urllib.error.HTTPError as e:
            if e.code in (429, 500, 502, 503, 504):
                retryable = True
            errors.append(f"Groq HTTP {e.code}: {e.read().decode('utf-8', 'ignore')[:100]}")
        except Exception as e:
            retryable = True
            errors.append(f"Groq: {str(e)[:100]}")

    # 2. Try Gemini (High-accuracy Arabic Vision backup — no flash-lite)
    gemini_key = (os.getenv("GEMINI_API_KEY") or "").strip()
    if gemini_key:
        gem_body = json.dumps({
            "contents": [{"parts": [{"text": prompt}, {"inline_data": {"mime_type": mime_type or "image/jpeg", "data": b64_str}}]}],
            "generationConfig": {"responseMimeType": "application/json", "temperature": 0.1},
        }).encode("utf-8")
        for model_name in ("gemini-3-flash-preview",):
            try:
                gem_url = "https" + "://generativelanguage.googleapis.com/v1beta/models/" + model_name + ":generateContent"
                req = urllib.request.Request(
                    gem_url,
                    data=gem_body,
                    headers={"Content-Type": "application/json", "x-goog-api-key": gemini_key},
                    method="POST",
                )
                with urllib.request.urlopen(req, timeout=15) as resp:
                    rj = json.loads(resp.read().decode("utf-8"))
                txt = (rj.get("candidates", [{}])[0].get("content", {}).get("parts", [{}])[0].get("text", "")).strip()
                if not txt:
                    continue
                parsed = _extract_json_obj(txt)
                return {
                    "success": True,
                    "plate_no": (parsed.get("plate_no") or "").strip(),
                    "model": (str(parsed.get("model") or "")).strip(),
                    "make": (parsed.get("make") or "").strip(),
                    "provider": model_name,
                }
            except urllib.error.HTTPError as e:
                if e.code in (429, 500, 502, 503, 504):
                    retryable = True
                err_txt = e.read().decode("utf-8", "ignore")[:120]
                errors.append(f"{model_name} HTTP {e.code}: {err_txt}")
            except Exception as e:
                retryable = True
                errors.append(f"{model_name}: {str(e)[:100]}")

    # 3. Try OpenRouter Pinned Free Vision Models (Backup — never random openrouter/free)
    or_key = (os.getenv("OPENROUTER_API_KEY") or "").strip()
    if or_key:
        or_url = "https" + "://openrouter.ai/api/v1/chat/completions"
        for or_model in ("nvidia/nemotron-3.5-super-vl:free", "google/gemma-4-31b-it:free"):
            try:
                or_body = json.dumps({
                    "model": or_model,
                    "messages": [{
                        "role": "user",
                        "content": [
                            {"type": "text", "text": prompt},
                            {"type": "image_url", "image_url": {"url": f"data:{mime_type};base64,{b64_str}"}},
                        ],
                    }],
                    "temperature": 0.1,
                }).encode("utf-8")
                req = urllib.request.Request(
                    or_url,
                    data=or_body,
                    headers={"Content-Type": "application/json", "Authorization": f"Bearer {or_key}", "User-Agent": "Mozilla/5.0"},
                    method="POST",
                )
                with urllib.request.urlopen(req, timeout=18) as resp:
                    rj = json.loads(resp.read().decode("utf-8"))
                parsed = _extract_json_obj(rj["choices"][0]["message"]["content"])
                return {
                    "success": True,
                    "plate_no": (parsed.get("plate_no") or "").strip(),
                    "model": (str(parsed.get("model") or "")).strip(),
                    "make": (parsed.get("make") or "").strip(),
                    "provider": or_model.split("/")[-1].replace(":free", ""),
                }
            except urllib.error.HTTPError as e:
                if e.code in (429, 500, 502, 503, 504):
                    retryable = True
                errors.append(f"OR/{or_model} HTTP {e.code}: {e.read().decode('utf-8', 'ignore')[:100]}")
            except Exception as e:
                retryable = True
                errors.append(f"OR/{or_model}: {str(e)[:100]}")

    if not groq_key and not gemini_key and not or_key:
        errors.append("No API key configured")

    return {"success": False, "plate_no": "", "model": "", "make": "", "error": " | ".join(errors), "retryable": retryable}

class IstimaraImageItem(BaseModel):
    filename: str
    image_data: str

class IstimaraParsePayload(BaseModel):
    images: List[IstimaraImageItem]
    existing_makers: Optional[List[str]] = []

@router.post("/parse-istimara")
def parse_istimara(payload: IstimaraParsePayload):
    makers_list = [m.strip() for m in (payload.existing_makers or []) if m and m.strip()]
    results = []
    for item in payload.images:
        raw = (item.image_data or "").strip()
        mime_type = "image/jpeg"
        if "," in raw and raw.startswith("data:"):
            header, b64_part = raw.split(",", 1)
            if ";" in header:
                mime_type = header.split(":", 1)[1].split(";", 1)[0] or "image/jpeg"
        else:
            b64_part = raw
        try:
            img_bytes = base64.b64decode(b64_part, validate=True)
        except Exception:
            img_bytes = b""
        if not img_bytes:
            results.append({"filename": item.filename, "success": False, "plate_no": "", "model": "", "make": "", "error": "Empty image"})
            continue
        res = parse_single_istimara(img_bytes, mime_type, makers_list)
        results.append({"filename": item.filename, **res})
    return {"success": True, "results": results}

@router.post("/save")
def save_aks_data(payload: AKSSavePayload):
    conn = None
    cur = None
    try:
        conn = get_db_connection()
        cur = conn.cursor()
        for item in payload.updates:
            if item.field not in ALLOWED_FIELDS:
                continue
            
            val = item.value
            if item.field in ["off_site_insurance", "on_site_insurance", "off_site_mtc", "site_first_month_mtc", "site_second_month_mtc"]:
                val = float(val) if val not in [None, ""] else 0
            elif item.field == "reached_site_date":
                val = val if val not in [None, ""] else None
            elif item.field == "work_assign_site":
                val = str(val).strip() if val is not None else ""

            query = f"""
                INSERT INTO equipment_aks_details (equipment_id, {item.field}, updated_at)
                VALUES (%s, %s, CURRENT_TIMESTAMP)
                ON CONFLICT (equipment_id)
                DO UPDATE SET {item.field} = EXCLUDED.{item.field}, updated_at = CURRENT_TIMESTAMP;
            """
            cur.execute(query, (item.equipment_id, val))
        conn.commit()
        return {"success": True, "message": f"{len(payload.updates)} updates saved successfully"}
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
def export_aks_excel(
    mode: str = "single",
    start_year: Optional[int] = None,
    start_month: Optional[int] = None,
    end_year: Optional[int] = None,
    end_month: Optional[int] = None
):
    try:
        data_res = get_aks_data()
        records = data_res["records"]
        timeline = data_res.get("timeline", [])

        wb = openpyxl.Workbook()
        default_sheet = wb.active

        head_fill_main = PatternFill(start_color="D9E1F2", end_color="D9E1F2", fill_type="solid")
        head_fill_month = PatternFill(start_color="C6D9F1", end_color="C6D9F1", fill_type="solid")
        head_fill_sub = PatternFill(start_color="E9EEF4", end_color="E9EEF4", fill_type="solid")
        otc_data_fill = PatternFill(start_color="FEFCE8", end_color="FEFCE8", fill_type="solid")
        toc_data_fill = PatternFill(start_color="F5F3FF", end_color="F5F3FF", fill_type="solid")
        head_font = Font(name="Segoe UI", size=11, bold=True, color="000000")
        regular_font = Font(name="Segoe UI", size=10)
        center_align = Alignment(horizontal="center", vertical="center", wrap_text=True)
        left_align = Alignment(horizontal="left", vertical="center", wrap_text=True)
        thin_border = Border(
            left=Side(style='thin', color='C0C0C0'),
            right=Side(style='thin', color='C0C0C0'),
            top=Side(style='thin', color='C0C0C0'),
            bottom=Side(style='thin', color='C0C0C0')
        )

        base_headers = [
            "SN", "Asset Type", "Model", "Make", "Owner Name", "Plate No / Asset code",
            "Date Of Purchase", "Purchase Cost", "Off Site Insurance",
            "On Site Insurance", "Off Site MTC"
        ]

        def build_tracker_sheet(ws, sheet_timeline):
            ws.row_dimensions[1].height = 25
            ws.row_dimensions[2].height = 25

            single_headers = [
                (1, "SN"),
                (2, "Asset Type"),
                (3, "Model"),
                (4, "Make"),
                (5, "Owner Name"),
                (6, "Plate No / Asset code"),
                (7, "Date Of Purchase"),
                (8, "Purchase Cost"),
                (11, "Off Site MTC")
            ]
            for c_idx, h_text in single_headers:
                ws.merge_cells(start_row=1, start_column=c_idx, end_row=2, end_column=c_idx)
                c = ws.cell(row=1, column=c_idx, value=h_text)
                c.fill = head_fill_main
                c.font = head_font
                c.alignment = center_align

            ws.merge_cells(start_row=1, start_column=9, end_row=1, end_column=10)
            c_ins = ws.cell(row=1, column=9, value="Insurance Cost")
            c_ins.fill = head_fill_main
            c_ins.font = head_font
            c_ins.alignment = center_align

            for sub_c, sub_t in [(9, "Off Site"), (10, "On Site")]:
                c_sub = ws.cell(row=2, column=sub_c, value=sub_t)
                c_sub.fill = head_fill_sub
                c_sub.font = head_font
                c_sub.alignment = center_align

            # Timeline Headers (5 Columns per Month: Site, MTC, OTC, TOC, TOR)
            rev_data_fill = PatternFill(start_color="E2EFDA", end_color="E2EFDA", fill_type="solid")
            col_cursor = len(base_headers) + 1
            for tm in sheet_timeline:
                ws.merge_cells(start_row=1, start_column=col_cursor, end_row=1, end_column=col_cursor + 4)
                c_top = ws.cell(row=1, column=col_cursor, value=tm["label"])
                c_top.fill = head_fill_month
                c_top.font = head_font
                c_top.alignment = center_align

                for sub_idx, sub_label in enumerate(["Site", "MTC", "OTC", "TOC", "TOR"]):
                    c_sub = ws.cell(row=2, column=col_cursor + sub_idx, value=sub_label)
                    c_sub.fill = head_fill_sub
                    c_sub.font = head_font
                    c_sub.alignment = center_align
                col_cursor += 5

            ws.merge_cells(start_row=1, start_column=col_cursor, end_row=1, end_column=col_cursor + 3)
            c_total = ws.cell(row=1, column=col_cursor, value="Total")
            c_total.fill = head_fill_main
            c_total.font = head_font
            c_total.alignment = center_align
            total_labels = ["T-MTC", "T-OTC", "T-COM", "T-TOR"]
            for total_idx, label in enumerate(total_labels):
                c_sub = ws.cell(row=2, column=col_cursor + total_idx, value=label)
                c_sub.fill = head_fill_sub
                c_sub.font = head_font
                c_sub.alignment = center_align

            total_cols = col_cursor + 3
            for r in [1, 2]:
                for c in range(1, total_cols + 1):
                    ws.cell(row=r, column=c).border = thin_border

            curr_row = 3
            for idx, item in enumerate(records, 1):
                ws.row_dimensions[curr_row].height = 24
                p_date = item.get("purchase_date")
                p_date_obj = None
                if p_date:
                    try:
                        p_date_obj = datetime.strptime(str(p_date)[:10], "%Y-%m-%d").date()
                    except Exception:
                        p_date_obj = None

                ws.cell(row=curr_row, column=1, value=idx).alignment = center_align
                ws.cell(row=curr_row, column=2, value=item.get("asset_type") or "").alignment = center_align
                ws.cell(row=curr_row, column=3, value=item.get("model") or "").alignment = center_align
                ws.cell(row=curr_row, column=4, value=item.get("make") or "").alignment = center_align
                excel_owner = (item.get("default_owner_name") or item.get("owner_name") or "").strip()
                o_logs = item.get("owner_logs") or []
                if sheet_timeline and o_logs:
                    p_start = date(sheet_timeline[0]["year"], sheet_timeline[0]["month"], 1)
                    _, p_last = calendar.monthrange(sheet_timeline[-1]["year"], sheet_timeline[-1]["month"])
                    p_end = date(sheet_timeline[-1]["year"], sheet_timeline[-1]["month"], p_last)
                    matched_owners = []
                    seen_owners = set()
                    for ol in o_logs:
                        oname = (ol.get("owner_name") or "").strip()
                        if not oname:
                            continue
                        st = datetime.strptime(ol["start_date"], "%Y-%m-%d").date() if ol.get("start_date") else None
                        en = datetime.strptime(ol["end_date"], "%Y-%m-%d").date() if ol.get("end_date") else None
                        if (not st or st <= p_end) and (not en or en >= p_start):
                            if oname.lower() not in seen_owners:
                                seen_owners.add(oname.lower())
                                matched_owners.append(oname)
                    if len(matched_owners) == 1:
                        excel_owner = matched_owners[0]
                    elif len(matched_owners) >= 2:
                        excel_owner = "\n".join(f"{i + 1}. {o}" for i, o in enumerate(matched_owners))
                ws.cell(row=curr_row, column=5, value=excel_owner).alignment = center_align
                ws.cell(row=curr_row, column=6, value=item.get("plate_no") or "").alignment = center_align

                c_date = ws.cell(row=curr_row, column=7, value=p_date_obj)
                c_date.alignment = center_align
                if p_date_obj:
                    c_date.number_format = 'dd-mmm-yy'

                c_pcost = ws.cell(row=curr_row, column=8, value=float(item.get("purchase_cost") or 0))
                c_pcost.alignment = center_align
                c_pcost.number_format = '#,##0.00'

                m_data_pre = item.get("months_data", [])
                period_off_ins = 0.0
                period_on_ins = 0.0
                for tm_p in sheet_timeline:
                    o_idx = next((i for i, x in enumerate(timeline) if x["year"] == tm_p["year"] and x["month"] == tm_p["month"]), -1)
                    if o_idx != -1 and o_idx < len(m_data_pre):
                        period_off_ins += float(m_data_pre[o_idx].get("off_site_ins") or 0)
                        period_on_ins += float(m_data_pre[o_idx].get("on_site_ins") or 0)

                c_off_ins = ws.cell(row=curr_row, column=9, value=round(period_off_ins, 2))
                c_off_ins.alignment = center_align
                c_off_ins.number_format = '#,##0.00'

                c_on_ins = ws.cell(row=curr_row, column=10, value=round(period_on_ins, 2))
                c_on_ins.alignment = center_align
                c_on_ins.number_format = '#,##0.00'

                c_offmtc = ws.cell(row=curr_row, column=11, value=float(item.get("off_site_mtc") or 0))
                c_offmtc.alignment = center_align
                c_offmtc.font = regular_font
                c_offmtc.number_format = '#,##0.00'

                m_data_list = item.get("months_data", [])
                row_totals = {"mtc": 0.0, "otc": 0.0, "toc": 0.0, "tor": 0.0}
                for t_idx, tm in enumerate(sheet_timeline):
                    orig_t_idx = next((i for i, x in enumerate(timeline) if x["year"] == tm["year"] and x["month"] == tm["month"]), -1)
                    m_info = m_data_list[orig_t_idx] if orig_t_idx != -1 and orig_t_idx < len(m_data_list) else {"site": "", "mtc": 0, "otc": 0, "toc": 0, "tor": 0}

                    site_col = 12 + (t_idx * 5)
                    mtc_col = site_col + 1
                    otc_col = site_col + 2
                    toc_col = site_col + 3
                    tor_col = site_col + 4

                    c_site = ws.cell(row=curr_row, column=site_col, value=m_info.get("site") or "")
                    c_site.alignment = left_align

                    mtc_val = float(m_info.get("mtc") or 0)
                    row_totals["mtc"] += mtc_val
                    c_mtc = ws.cell(row=curr_row, column=mtc_col, value=mtc_val if mtc_val > 0 else "")
                    c_mtc.alignment = center_align
                    if mtc_val > 0:
                        c_mtc.number_format = '#,##0.00'

                    otc_val = float(m_info.get("otc") or 0)
                    row_totals["otc"] += otc_val
                    c_otc = ws.cell(row=curr_row, column=otc_col, value=otc_val if otc_val > 0 else "")
                    c_otc.alignment = center_align
                    c_otc.fill = otc_data_fill
                    if otc_val > 0:
                        c_otc.number_format = '#,##0.00'

                    toc_val = float(m_info.get("toc") or 0)
                    row_totals["toc"] += toc_val
                    c_toc = ws.cell(row=curr_row, column=toc_col, value=toc_val if toc_val > 0 else "")
                    c_toc.alignment = center_align
                    c_toc.fill = toc_data_fill
                    if toc_val > 0:
                        c_toc.number_format = '#,##0.00'

                    tor_val = float(m_info.get("tor") or 0)
                    row_totals["tor"] += tor_val
                    c_tor = ws.cell(row=curr_row, column=tor_col, value=tor_val if tor_val > 0 else "")
                    c_tor.alignment = center_align
                    c_tor.fill = rev_data_fill
                    if tor_val > 0:
                        c_tor.number_format = '#,##0.00'

                for total_idx, field in enumerate(["mtc", "otc", "toc", "tor"]):
                    total_val = row_totals[field]
                    total_cell = ws.cell(
                        row=curr_row,
                        column=col_cursor + total_idx,
                        value=total_val if total_val != 0 else "",
                    )
                    total_cell.alignment = center_align
                    total_cell.font = head_font
                    total_cell.fill = [head_fill_sub, otc_data_fill, toc_data_fill, rev_data_fill][total_idx]
                    if total_val != 0:
                        total_cell.number_format = '#,##0.00'

                for c_num in range(1, total_cols + 1):
                    cell = ws.cell(row=curr_row, column=c_num)
                    cell.border = thin_border
                    if cell.font == Font():
                        cell.font = regular_font
                curr_row += 1

            last_col_letter = get_column_letter(total_cols)
            ws.auto_filter.ref = f"A2:{last_col_letter}{curr_row - 1}"
            ws.sheet_view.zoomScale = 85
            ws.freeze_panes = 'A3'

            for col in ws.columns:
                max_len = 0
                col_letter = get_column_letter(col[0].column)
                for cell in col:
                    val = cell.value
                    if val:
                        val_str = val.strftime('%d-%b-%y') if isinstance(val, (datetime, date)) else str(val)
                        max_len = max(max_len, len(val_str))
                ws.column_dimensions[col_letter].width = max(max_len + 4, 12)

        if mode == "yearly":
            years_in_timeline = sorted(list(set(tm["year"] for tm in timeline)))
            if not years_in_timeline:
                years_in_timeline = [date.today().year]

            for y_idx, yr in enumerate(years_in_timeline):
                yr_timeline = [tm for tm in timeline if tm["year"] == yr]
                ws = default_sheet if y_idx == 0 else wb.create_sheet(title=str(yr))
                ws.title = str(yr)
                build_tracker_sheet(ws, yr_timeline)
        elif mode == "period":
            s_y = start_year or (timeline[0]["year"] if timeline else date.today().year)
            s_m = start_month or (timeline[0]["month"] if timeline else 1)
            e_y = end_year or (timeline[-1]["year"] if timeline else date.today().year)
            e_m = end_month or (timeline[-1]["month"] if timeline else 12)

            period_timeline = []
            for tm in timeline:
                t_val = tm["year"] * 100 + tm["month"]
                if (s_y * 100 + s_m) <= t_val <= (e_y * 100 + e_m):
                    period_timeline.append(tm)
            default_sheet.title = "Period Export"
            build_tracker_sheet(default_sheet, period_timeline)
        else:
            default_sheet.title = "AKS Tracker"
            build_tracker_sheet(default_sheet, timeline)

        output = io.BytesIO()
        wb.save(output)
        output.seek(0)

        filename = f"Equipment_AKS_Tracker_{date.today().strftime('%Y_%m_%d')}.xlsx"
        return Response(
            content=output.getvalue(),
            media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            headers={"Content-Disposition": f"attachment; filename={filename}"}
        )
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
