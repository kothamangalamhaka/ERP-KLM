import os
import re
import gc
import time
import uuid
import json
import shutil
import subprocess
import threading
from copy import copy
from typing import Dict, List, Set

from datetime import datetime
import pandas as pd
import openpyxl
from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
from openpyxl.utils import get_column_letter
from openpyxl.utils.cell import range_boundaries
from fastapi import APIRouter, HTTPException, Request, UploadFile, File, Form
from fastapi.responses import FileResponse, JSONResponse

router = APIRouter(prefix="/tools/excel-merge", tags=["Excel Merge"])

BASE_TMP_DIR = "/tmp/erp_excel_merge_jobs"
os.makedirs(BASE_TMP_DIR, exist_ok=True)

ALLOWED_EXTENSIONS = {".xlsx", ".xlsm", ".xls"}
SESSION_RE = re.compile(r"^[a-f0-9\-]{8,64}$")

JOBS: Dict[str, dict] = {}
JOBS_LOCK = threading.Lock()


def validate_id(val: str) -> str:
    if not val or not SESSION_RE.match(val):
        raise HTTPException(status_code=400, detail="Invalid session or job ID.")
    return val


def cleanup_old_sessions(max_age_seconds: int = 3600):
    now = time.time()
    try:
        for entry in os.listdir(BASE_TMP_DIR):
            full_path = os.path.join(BASE_TMP_DIR, entry)
            if os.path.isdir(full_path):
                if now - os.path.getmtime(full_path) > max_age_seconds:
                    shutil.rmtree(full_path, ignore_errors=True)
    except Exception:
        pass


def sanitize_sheet_title(name: str) -> str:
    cleaned = re.sub(r'[\\/?*\[\]:]', "_", str(name or "")).strip()
    cleaned = cleaned.strip("'")
    return cleaned or "Sheet"


def build_tab_name(orig_tab: str, file_stem: str, is_multi_tab: bool, used_lower: Set[str]) -> str:
    tab_clean = sanitize_sheet_title(orig_tab)
    file_clean = sanitize_sheet_title(file_stem)

    if not is_multi_tab:
        base = file_clean[:31]
    else:
        sep = " - "
        remaining = 31 - len(tab_clean) - len(sep)
        if remaining >= 1:
            base = f"{tab_clean}{sep}{file_clean[:remaining]}"
        else:
            base = tab_clean[:31]

    candidate = (base[:31]).strip() or "Sheet"
    counter = 2
    while candidate.lower() in used_lower:
        suffix = f"_{counter}"
        candidate = f"{base[:31 - len(suffix)]}{suffix}"
        counter += 1

    used_lower.add(candidate.lower())
    return candidate


def auto_reformat_to_xlsx(src_path: str, work_dir: str, idx: int) -> str:
    reformatted_dir = os.path.join(work_dir, "reformatted")
    os.makedirs(reformatted_dir, exist_ok=True)
    out_xlsx = os.path.join(reformatted_dir, f"conv_{idx:05d}.xlsx")

    soffice = shutil.which("libreoffice") or shutil.which("soffice")
    if soffice:
        try:
            subprocess.run(
                [soffice, "--headless", "--convert-to", "xlsx", "--outdir", reformatted_dir, src_path],
                check=True,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                timeout=60,
            )
            base_name = os.path.splitext(os.path.basename(src_path))[0] + ".xlsx"
            converted_path = os.path.join(reformatted_dir, base_name)
            if os.path.exists(converted_path):
                return converted_path
        except Exception:
            pass

    try:
        sheets_dict = pd.read_excel(src_path, sheet_name=None, dtype=object)
    except Exception:
        tables = pd.read_html(src_path)
        sheets_dict = {f"Sheet{i+1}": df for i, df in enumerate(tables)}

    with pd.ExcelWriter(out_xlsx, engine="openpyxl") as writer:
        for s_name, df in sheets_dict.items():
            safe_name = sanitize_sheet_title(s_name)[:31]
            df.to_excel(writer, sheet_name=safe_name, index=False)

    return out_xlsx


def copy_worksheet_full(src_ws, dst_ws):
    for row_idx, row in enumerate(src_ws.iter_rows(), 1):
        for col_idx, src_cell in enumerate(row, 1):
            val = src_cell.value
            dst_cell = dst_ws.cell(row=row_idx, column=col_idx, value=val)
            if src_cell.has_style:
                dst_cell.font = copy(src_cell.font)
                dst_cell.fill = copy(src_cell.fill)
                dst_cell.border = copy(src_cell.border)
                dst_cell.alignment = copy(src_cell.alignment)
                dst_cell.number_format = src_cell.number_format
                dst_cell.protection = copy(src_cell.protection)
            if src_cell.hyperlink:
                dst_cell.hyperlink = copy(src_cell.hyperlink)
            if src_cell.comment:
                dst_cell.comment = copy(src_cell.comment)

    for col_letter, dim in src_ws.column_dimensions.items():
        dst_dim = dst_ws.column_dimensions[col_letter]
        if dim.width is not None:
            dst_dim.width = dim.width
        dst_dim.hidden = dim.hidden
        dst_dim.outlineLevel = dim.outlineLevel

    for row_num, dim in src_ws.row_dimensions.items():
        dst_dim = dst_ws.row_dimensions[row_num]
        if dim.height is not None:
            dst_dim.height = dim.height
        dst_dim.hidden = dim.hidden
        dst_dim.outlineLevel = dim.outlineLevel

    for merged_range in src_ws.merged_cells.ranges:
        dst_ws.merge_cells(str(merged_range))

    if src_ws.freeze_panes:
        dst_ws.freeze_panes = src_ws.freeze_panes

    if src_ws.auto_filter and src_ws.auto_filter.ref:
        dst_ws.auto_filter.ref = src_ws.auto_filter.ref

    try:
        dst_ws.views.sheetView[0].showGridLines = src_ws.views.sheetView[0].showGridLines
        if src_ws.views.sheetView[0].zoomScale:
            dst_ws.views.sheetView[0].zoomScale = src_ws.views.sheetView[0].zoomScale
    except Exception:
        pass

    try:
        dst_ws.page_setup.orientation = src_ws.page_setup.orientation
        dst_ws.page_setup.paperSize = src_ws.page_setup.paperSize
    except Exception:
        pass


def detect_table_header(ws):
    if ws.max_row < 2 or ws.max_column < 2:
        return None
    if ws.tables:
        first_tbl = next(iter(ws.tables.values()))
        min_c, min_r, max_c, max_r = range_boundaries(first_tbl.ref)
        return (min_r, min_c, max_c, max_r)

    max_scan = min(ws.max_row - 1, 25)
    for r in range(1, max_scan + 1):
        row_cells = [ws.cell(row=r, column=c) for c in range(1, ws.max_column + 1)]
        non_empty = [
            (c_idx + 1, cell)
            for c_idx, cell in enumerate(row_cells)
            if cell.value is not None and str(cell.value).strip() != ""
        ]
        min_cols_needed = 2 if ws.max_column == 2 else 3
        if len(non_empty) < min_cols_needed:
            continue

        has_style = any(
            (cell.font and cell.font.bold) or (cell.fill and cell.fill.fill_type)
            for _, cell in non_empty
        )
        str_count = sum(1 for _, cell in non_empty if isinstance(cell.value, str))
        if has_style or str_count >= min_cols_needed:
            below_non_empty = sum(
                1
                for c in range(1, ws.max_column + 1)
                if ws.cell(row=r + 1, column=c).value is not None
                and str(ws.cell(row=r + 1, column=c).value).strip() != ""
            )
            if below_non_empty >= 2:
                return (r, non_empty[0][0], non_empty[-1][0], ws.max_row)
    return None


def populate_summary_sheet(ws, summary_rows: List[dict], total_files: int, reformatted_count: int):
    ws.title = "Summary"
    header_fill = PatternFill(start_color="00B0F0", end_color="00B0F0", fill_type="solid")
    header_font = Font(name="Calibri", size=11, bold=True, color="FFFFFF")
    title_font = Font(name="Calibri", size=14, bold=True, color="0F172A")
    meta_font = Font(name="Calibri", size=10, bold=True, color="334155")
    link_font = Font(name="Calibri", size=11, color="0284C7", underline="single")
    data_font = Font(name="Calibri", size=11, color="0F172A")
    thin_border = Border(
        left=Side(style="thin", color="CBD5E1"),
        right=Side(style="thin", color="CBD5E1"),
        top=Side(style="thin", color="CBD5E1"),
        bottom=Side(style="thin", color="CBD5E1"),
    )

    ws["A1"] = "Merged Excel Workbook — Summary Index"
    ws["A1"].font = title_font
    ws["A2"] = (
        f"Files: {total_files}  |  Total Tabs: {len(summary_rows)}  |  "
        f"Auto-Reformatted: {reformatted_count}  |  "
        f"Generated: {datetime.now().strftime('%d-%b-%Y %I:%M %p')}"
    )
    ws["A2"].font = meta_font

    headers = [
        "SN",
        "Original File Name",
        "Original Tab Name",
        "Merged Tab Name",
        "Rows",
        "Columns",
        "Table Formatting",
        "Status",
        "Go To Sheet",
    ]
    header_row = 4
    for col_idx, h in enumerate(headers, 1):
        c = ws.cell(row=header_row, column=col_idx, value=h)
        c.fill = header_fill
        c.font = header_font
        c.alignment = Alignment(horizontal="center", vertical="center")
        c.border = thin_border
    ws.row_dimensions[header_row].height = 24

    for idx, item in enumerate(summary_rows, 1):
        r = header_row + idx
        vals = [
            idx,
            item["orig_file"],
            item["orig_tab"],
            item["merged_tab"],
            item["rows"],
            item["cols"],
            item["table_info"],
            item["status"],
            "Open Sheet",
        ]
        for col_idx, v in enumerate(vals, 1):
            c = ws.cell(row=r, column=col_idx, value=v)
            c.font = data_font
            c.border = thin_border
            if col_idx in (1, 5, 6, 8):
                c.alignment = Alignment(horizontal="center", vertical="center")
            elif col_idx == 9:
                escaped_tab = item["merged_tab"].replace("'", "''")
                c.hyperlink = f"#'{escaped_tab}'!A1"
                c.font = link_font
                c.alignment = Alignment(horizontal="center", vertical="center")
            else:
                c.alignment = Alignment(horizontal="left", vertical="center")

    col_widths = [8, 34, 24, 34, 10, 10, 24, 18, 14]
    for col_idx, w in enumerate(col_widths, 1):
        ws.column_dimensions[get_column_letter(col_idx)].width = w

    ws.freeze_panes = f"A{header_row + 1}"
    ws.auto_filter.ref = f"A{header_row}:I{header_row + len(summary_rows)}"
    ws.views.sheetView[0].zoomScale = 80


def run_merge_job(
    job_id: str,
    session_dir: str,
    manifest: List[dict],
    include_summary: bool = True,
    auto_freeze: bool = True,
    auto_filter: bool = True,
):
    out_path = os.path.join(session_dir, "Merged_Workbooks.xlsx")
    used_lower: Set[str] = set()
    if include_summary:
        used_lower.add("summary")

    warnings: List[str] = []
    summary_rows: List[dict] = []
    reformatted_count = 0
    tabs_added = 0

    try:
        out_wb = openpyxl.Workbook()
        default_ws = out_wb.active

        total = len(manifest)
        for idx, item in enumerate(manifest):
            orig_name = item["orig_name"]
            saved_path = item["saved_path"]
            file_stem = os.path.splitext(orig_name)[0]
            ext = os.path.splitext(orig_name)[1].lower()

            with JOBS_LOCK:
                JOBS[job_id]["processed"] = idx
                JOBS[job_id]["current_file"] = orig_name
                JOBS[job_id]["tabs_added"] = tabs_added

            src_wb = None
            target_path = saved_path
            was_reformatted = False

            try:
                if ext == ".xls":
                    target_path = auto_reformat_to_xlsx(saved_path, session_dir, idx)
                    reformatted_count += 1
                    was_reformatted = True
                    warnings.append(f"Auto-reformatted .xls -> .xlsx: {orig_name}")

                try:
                    src_wb = openpyxl.load_workbook(target_path, data_only=False)
                except Exception:
                    target_path = auto_reformat_to_xlsx(saved_path, session_dir, idx)
                    reformatted_count += 1
                    was_reformatted = True
                    warnings.append(f"Auto-reformatted file structure: {orig_name}")
                    src_wb = openpyxl.load_workbook(target_path, data_only=False)

                sheet_names = src_wb.sheetnames
                is_multi_tab = len(sheet_names) > 1

                for s_name in sheet_names:
                    src_ws = src_wb[s_name]
                    new_title = build_tab_name(s_name, file_stem, is_multi_tab, used_lower)
                    dst_ws = out_wb.create_sheet(title=new_title)
                    copy_worksheet_full(src_ws, dst_ws)

                    table_actions = []
                    if auto_freeze or auto_filter:
                        tbl_bounds = detect_table_header(src_ws)
                        if tbl_bounds:
                            hdr_row, min_c, max_c, max_r = tbl_bounds
                            if auto_freeze and not dst_ws.freeze_panes:
                                dst_ws.freeze_panes = f"A{hdr_row + 1}"
                                table_actions.append("Frozen")
                            if auto_filter and not (dst_ws.auto_filter and dst_ws.auto_filter.ref):
                                dst_ws.auto_filter.ref = (
                                    f"{get_column_letter(min_c)}{hdr_row}:"
                                    f"{get_column_letter(max_c)}{max_r}"
                                )
                                table_actions.append("Filtered")

                    summary_rows.append({
                        "orig_file": orig_name,
                        "orig_tab": s_name,
                        "merged_tab": new_title,
                        "rows": src_ws.max_row or 0,
                        "cols": src_ws.max_column or 0,
                        "table_info": " + ".join(table_actions) if table_actions else "As Original",
                        "status": "Auto-Reformatted" if was_reformatted else "Merged",
                    })
                    tabs_added += 1

            except Exception as file_err:
                warnings.append(f"Skipped {orig_name}: {str(file_err)}")
            finally:
                if src_wb is not None:
                    try:
                        src_wb.close()
                    except Exception:
                        pass
                if (idx + 1) % 25 == 0:
                    gc.collect()
                time.sleep(0.001)

        if tabs_added == 0:
            raise ValueError("No valid Excel sheets could be merged.")

        if include_summary:
            populate_summary_sheet(default_ws, summary_rows, total, reformatted_count)
        elif default_ws in out_wb.worksheets and len(out_wb.worksheets) > 1:
            out_wb.remove(default_ws)

        with JOBS_LOCK:
            JOBS[job_id]["processed"] = total
            JOBS[job_id]["current_file"] = "Saving final workbook..."
            JOBS[job_id]["tabs_added"] = tabs_added

        out_wb.save(out_path)
        out_wb.close()
        gc.collect()

        with JOBS_LOCK:
            JOBS[job_id]["status"] = "done"
            JOBS[job_id]["processed"] = total
            JOBS[job_id]["tabs_added"] = tabs_added
            JOBS[job_id]["reformatted_count"] = reformatted_count
            JOBS[job_id]["warnings"] = warnings[:100]
            JOBS[job_id]["output_path"] = out_path

    except Exception as e:
        with JOBS_LOCK:
            JOBS[job_id]["status"] = "error"
            JOBS[job_id]["error"] = str(e)
            JOBS[job_id]["warnings"] = warnings[:100]


@router.post("/init")
async def init_session():
    cleanup_old_sessions()
    session_id = str(uuid.uuid4())
    session_dir = os.path.join(BASE_TMP_DIR, session_id)
    os.makedirs(os.path.join(session_dir, "uploads"), exist_ok=True)
    return {"session_id": session_id}


@router.post("/upload-batch")
async def upload_batch(
    session_id: str = Form(...),
    start_index: int = Form(...),
    files: List[UploadFile] = File(...),
):
    sid = validate_id(session_id)
    session_dir = os.path.join(BASE_TMP_DIR, sid)
    uploads_dir = os.path.join(session_dir, "uploads")
    if not os.path.isdir(uploads_dir):
        raise HTTPException(status_code=404, detail="Upload session expired or not found.")

    batch_items: List[dict] = []
    saved_count = 0
    for offset, u_file in enumerate(files):
        raw_name = os.path.basename(u_file.filename or f"file_{start_index + offset}.xlsx")
        ext = os.path.splitext(raw_name)[1].lower()
        if ext not in ALLOWED_EXTENSIONS:
            continue

        order_idx = start_index + offset
        disk_name = f"{order_idx:06d}{ext}"
        disk_path = os.path.join(uploads_dir, disk_name)

        content = await u_file.read()
        with open(disk_path, "wb") as out_f:
            out_f.write(content)

        batch_items.append({
            "order": order_idx,
            "orig_name": raw_name,
            "saved_path": disk_path,
        })
        saved_count += 1

    batch_meta_path = os.path.join(uploads_dir, f"batch_{start_index:06d}.json")
    with open(batch_meta_path, "w", encoding="utf-8") as f:
        json.dump(batch_items, f)

    return {"saved": saved_count}


@router.post("/start")
async def start_merge(
    session_id: str,
    include_summary: bool = True,
    auto_freeze: bool = True,
    auto_filter: bool = True,
):
    sid = validate_id(session_id)
    session_dir = os.path.join(BASE_TMP_DIR, sid)
    uploads_dir = os.path.join(session_dir, "uploads")

    if not os.path.isdir(uploads_dir):
        raise HTTPException(status_code=400, detail="No uploaded files found for this session.")

    manifest: List[dict] = []
    for fname in sorted(os.listdir(uploads_dir)):
        if fname.startswith("batch_") and fname.endswith(".json"):
            with open(os.path.join(uploads_dir, fname), "r", encoding="utf-8") as f:
                manifest.extend(json.load(f))

    manifest.sort(key=lambda x: x["order"])

    if not manifest:
        raise HTTPException(status_code=400, detail="File list is empty.")

    job_id = str(uuid.uuid4())
    with JOBS_LOCK:
        JOBS[job_id] = {
            "status": "processing",
            "session_id": sid,
            "total": len(manifest),
            "processed": 0,
            "tabs_added": 0,
            "reformatted_count": 0,
            "current_file": "Initializing...",
            "warnings": [],
            "error": None,
            "output_path": None,
        }

    t = threading.Thread(
        target=run_merge_job,
        args=(job_id, session_dir, manifest, include_summary, auto_freeze, auto_filter),
        daemon=True,
    )
    t.start()

    return {"job_id": job_id, "total": len(manifest)}


@router.get("/status/{job_id}")
async def get_status(job_id: str):
    jid = validate_id(job_id)
    with JOBS_LOCK:
        job = JOBS.get(jid)
        if not job:
            raise HTTPException(status_code=404, detail="Job not found.")
        return JSONResponse({
            "status": job["status"],
            "total": job["total"],
            "processed": job["processed"],
            "tabs_added": job["tabs_added"],
            "reformatted_count": job["reformatted_count"],
            "current_file": job["current_file"],
            "warnings": job["warnings"],
            "error": job["error"],
        })


@router.get("/download/{job_id}")
async def download_merged(job_id: str):
    jid = validate_id(job_id)
    with JOBS_LOCK:
        job = JOBS.get(jid)
        if not job or job["status"] != "done" or not job["output_path"]:
            raise HTTPException(status_code=404, detail="Merged file is not ready.")
        out_path = job["output_path"]

    if not os.path.exists(out_path):
        raise HTTPException(status_code=404, detail="Merged file expired.")

    return FileResponse(
        path=out_path,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        filename="Merged_Excel_Tabs.xlsx",
    )