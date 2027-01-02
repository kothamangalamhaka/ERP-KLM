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
from typing import Dict, List

import pandas as pd
import openpyxl
from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
from openpyxl.utils import get_column_letter
from openpyxl.utils.cell import range_boundaries
from fastapi import APIRouter, HTTPException, UploadFile, File, Form
from fastapi.responses import FileResponse, JSONResponse

router = APIRouter(prefix="/tools/excel-single-merge", tags=["Excel Single Tab Merge"])

BASE_TMP_DIR = "/tmp/erp_excel_single_merge_jobs"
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


def norm_header(val) -> str:
    return re.sub(r"[\s._\-]+", "", str(val or "")).upper()


def strip_cf_prefix(val) -> str:
    return re.sub(r"^\s*CF\.?\s*", "", str(val or ""), flags=re.IGNORECASE)


def sanitize_sheet_title(name: str) -> str:
    cleaned = re.sub(r'[\\/?*\[\]:]', "_", str(name or "")).strip().strip("'")
    return cleaned or "Sheet"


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


def detect_table_header(ws):
    if ws.max_row < 2 or ws.max_column < 1:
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
        min_cols = 1 if ws.max_column == 1 else (2 if ws.max_column == 2 else 3)
        if len(non_empty) < min_cols:
            continue

        has_style = any(
            (cell.font and cell.font.bold) or (cell.fill and cell.fill.fill_type)
            for _, cell in non_empty
        )
        str_count = sum(1 for _, cell in non_empty if isinstance(cell.value, str))
        if has_style or str_count >= min_cols:
            return (r, non_empty[0][0], non_empty[-1][0], ws.max_row)

    return (1, 1, ws.max_column, ws.max_row)


def make_unique_sheet_name(raw_name: str, existing_names: List[str]) -> str:
    cleaned = re.sub(r'[\\/*?:\[\]]', '_', str(raw_name or 'Sheet')).strip() or 'Sheet'
    base = cleaned[:31]
    existing_lower = {name.lower() for name in existing_names}
    if base.lower() not in existing_lower:
        return base
    idx = 2
    while True:
        suffix = f"_{idx}"
        candidate = f"{cleaned[:31 - len(suffix)]}{suffix}"
        if candidate.lower() not in existing_lower:
            return candidate
        idx += 1


def copy_sheet_to_workbook(src_ws, dst_wb, sheet_title: str) -> None:
    from openpyxl.cell.cell import MergedCell

    dst_ws = dst_wb.create_sheet(title=sheet_title)
    max_r = src_ws.max_row or 0
    max_c = src_ws.max_column or 0
    if max_r > 0 and max_c > 0:
        for row in src_ws.iter_rows(min_row=1, max_row=max_r, min_col=1, max_col=max_c):
            for cell in row:
                if isinstance(cell, MergedCell):
                    continue
                dst_cell = dst_ws.cell(row=cell.row, column=cell.column, value=cell.value)
                if cell.has_style:
                    try:
                        dst_cell.font = copy(cell.font)
                        dst_cell.fill = copy(cell.fill)
                        dst_cell.border = copy(cell.border)
                        dst_cell.alignment = copy(cell.alignment)
                        dst_cell.number_format = cell.number_format
                    except Exception:
                        if cell.number_format:
                            dst_cell.number_format = cell.number_format
    for merged_range in src_ws.merged_cells.ranges:
        try:
            dst_ws.merge_cells(str(merged_range))
        except Exception:
            pass
    for col_letter, dim in src_ws.column_dimensions.items():
        if dim.width is not None:
            dst_ws.column_dimensions[col_letter].width = dim.width
    for row_idx, dim in src_ws.row_dimensions.items():
        if dim.height is not None:
            dst_ws.row_dimensions[row_idx].height = dim.height
    if src_ws.freeze_panes:
        dst_ws.freeze_panes = src_ws.freeze_panes
    try:
        if src_ws.auto_filter and src_ws.auto_filter.ref:
            dst_ws.auto_filter.ref = src_ws.auto_filter.ref
    except Exception:
        pass
    try:
        dst_ws.views.sheetView[0].zoomScale = 80
    except Exception:
        pass


def run_single_merge_job(
    job_id: str,
    session_dir: str,
    manifest: List[dict],
    include_all_tabs: bool = False,
):
    out_path = os.path.join(session_dir, "Merged_Single_Tab.xlsx")
    warnings: List[str] = []
    reformatted_count = 0
    rows_merged = 0
    extra_tabs_copied = 0

    master_headers: List[str] = []
    master_header_map: Dict[str, int] = {}

    try:
        out_wb = openpyxl.Workbook()
        ws_out = out_wb.active
        ws_out.title = "Merged Data"

        header_fill = PatternFill(start_color="00B0F0", end_color="00B0F0", fill_type="solid")
        header_font = Font(name="Calibri", size=11, bold=True, color="FFFFFF")
        data_font = Font(name="Calibri", size=11, color="0F172A")
        thin_border = Border(
            left=Side(style="thin", color="CBD5E1"),
            right=Side(style="thin", color="CBD5E1"),
            top=Side(style="thin", color="CBD5E1"),
            bottom=Side(style="thin", color="CBD5E1"),
        )

        # Row 1 reserved for headers (SN, Company, ...dynamic headers)
        current_out_row = 2
        sn_counter = 1
        total = len(manifest)

        for idx, item in enumerate(manifest):
            orig_name = item["orig_name"]
            saved_path = item["saved_path"]
            company_name = os.path.splitext(orig_name)[0]
            ext = os.path.splitext(orig_name)[1].lower()

            with JOBS_LOCK:
                JOBS[job_id]["processed"] = idx
                JOBS[job_id]["current_file"] = orig_name
                JOBS[job_id]["rows_merged"] = rows_merged

            src_wb = None
            target_path = saved_path

            try:
                if ext == ".xls":
                    target_path = auto_reformat_to_xlsx(saved_path, session_dir, idx)
                    reformatted_count += 1
                    warnings.append(f"Auto-reformatted .xls -> .xlsx: {orig_name}")

                try:
                    src_wb = openpyxl.load_workbook(target_path, data_only=True)
                except Exception:
                    target_path = auto_reformat_to_xlsx(saved_path, session_dir, idx)
                    reformatted_count += 1
                    warnings.append(f"Auto-reformatted file structure: {orig_name}")
                    src_wb = openpyxl.load_workbook(target_path, data_only=True)

                if not src_wb.sheetnames:
                    continue

                first_sheet_name = src_wb.sheetnames[0]

                if include_all_tabs:
                    # First copy the file's main sheet named after the file (e.g., Haka, Aljoda)
                    try:
                        file_tab_title = make_unique_sheet_name(company_name, out_wb.sheetnames)
                        copy_sheet_to_workbook(src_wb[first_sheet_name], out_wb, file_tab_title)
                        extra_tabs_copied += 1
                    except Exception as tab_err:
                        warnings.append(f"Could not copy tab '{company_name}' from {orig_name}: {str(tab_err)}")

                    # Also preserve any additional tabs inside the same file right after it
                    for extra_name in src_wb.sheetnames[1:]:
                        try:
                            raw_extra_title = f"{company_name}_{extra_name}"
                            unique_title = make_unique_sheet_name(raw_extra_title, out_wb.sheetnames)
                            copy_sheet_to_workbook(src_wb[extra_name], out_wb, unique_title)
                            extra_tabs_copied += 1
                        except Exception as tab_err:
                            warnings.append(f"Could not copy extra tab '{extra_name}' from {orig_name}: {str(tab_err)}")

                for s_name in [first_sheet_name]:
                    src_ws = src_wb[s_name]
                    bounds = detect_table_header(src_ws)
                    if not bounds:
                        continue

                    hdr_row, min_c, max_c, max_r = bounds

                    # Collect headers in this sheet & detect if both CF.X and X exist in same sheet
                    sheet_cols = []
                    base_key_counts: Dict[str, int] = {}
                    for c in range(min_c, max_c + 1):
                        raw_h = src_ws.cell(row=hdr_row, column=c).value
                        h_label = (
                            str(raw_h).strip()
                            if raw_h is not None and str(raw_h).strip() != ""
                            else f"Column_{c}"
                        )
                        base_k = norm_header(strip_cf_prefix(h_label))
                        raw_k = norm_header(h_label)
                        base_key_counts[base_k] = base_key_counts.get(base_k, 0) + 1
                        sheet_cols.append((c, h_label, base_k, raw_k))

                    # Map this sheet's columns to master_headers
                    col_mapping: Dict[int, int] = {}
                    for c, h_label, base_k, raw_k in sheet_cols:
                        h_key = raw_k if base_key_counts.get(base_k, 0) > 1 else base_k
                        if h_key not in master_header_map:
                            master_header_map[h_key] = len(master_headers)
                            master_headers.append(h_label)
                        col_mapping[c] = master_header_map[h_key]

                    # Copy data rows below header
                    for r in range(hdr_row + 1, max_r + 1):
                        row_cells = [src_ws.cell(row=r, column=c) for c in range(min_c, max_c + 1)]
                        if not any(cell.value is not None and str(cell.value).strip() != "" for cell in row_cells):
                            continue

                        # Skip accidental repeated header rows
                        non_empty_vals = [
                            norm_header(strip_cf_prefix(cell.value))
                            for cell in row_cells
                            if cell.value is not None and str(cell.value).strip() != ""
                        ]
                        if non_empty_vals and all(v in master_header_map for v in non_empty_vals) and len(non_empty_vals) >= 2:
                            continue

                        # Col 1: SN, Col 2: Company
                        c_sn = ws_out.cell(row=current_out_row, column=1, value=sn_counter)
                        c_sn.font = data_font
                        c_sn.border = thin_border
                        c_sn.alignment = Alignment(horizontal="center", vertical="center")

                        c_comp = ws_out.cell(row=current_out_row, column=2, value=company_name)
                        c_comp.font = data_font
                        c_comp.border = thin_border
                        c_comp.alignment = Alignment(horizontal="left", vertical="center")

                        for src_c_idx, cell in zip(range(min_c, max_c + 1), row_cells):
                            out_col_idx = 3 + col_mapping[src_c_idx]
                            dst_cell = ws_out.cell(row=current_out_row, column=out_col_idx, value=cell.value)
                            dst_cell.font = data_font
                            dst_cell.border = thin_border
                            if cell.number_format:
                                dst_cell.number_format = cell.number_format

                        ws_out.row_dimensions[current_out_row].height = 20
                        current_out_row += 1
                        sn_counter += 1
                        rows_merged += 1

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

        if rows_merged == 0:
            raise ValueError("No data rows found in the uploaded Excel files.")

        # Write final single header row (SN, Company, ...master_headers)
        final_headers = ["SN", "Company"] + master_headers
        for col_idx, h_text in enumerate(final_headers, 1):
            hc = ws_out.cell(row=1, column=col_idx, value=h_text)
            hc.fill = header_fill
            hc.font = header_font
            hc.alignment = Alignment(horizontal="center", vertical="center", wrap_text=False)
            hc.border = thin_border
        ws_out.row_dimensions[1].height = 26

        # Auto column widths (capped at 36)
        for col in ws_out.columns:
            col_letter = get_column_letter(col[0].column)
            max_len = 0
            for cell in col[:250]:
                if cell.value is not None:
                    max_len = max(max_len, len(str(cell.value)))
            ws_out.column_dimensions[col_letter].width = min(max(max_len + 4, 10), 36)

        ws_out.column_dimensions["A"].width = 8
        ws_out.column_dimensions["B"].width = 28

        # Freeze header row, enable AutoFilter, set zoom 80%
        ws_out.freeze_panes = "A2"
        ws_out.auto_filter.ref = f"A1:{get_column_letter(len(final_headers))}{current_out_row - 1}"
        ws_out.views.sheetView[0].zoomScale = 80

        with JOBS_LOCK:
            JOBS[job_id]["processed"] = total
            JOBS[job_id]["current_file"] = "Saving single-tab workbook..."
            JOBS[job_id]["rows_merged"] = rows_merged

        out_wb.save(out_path)
        out_wb.close()
        gc.collect()

        with JOBS_LOCK:
            JOBS[job_id]["status"] = "done"
            JOBS[job_id]["processed"] = total
            JOBS[job_id]["rows_merged"] = rows_merged
            JOBS[job_id]["extra_tabs_copied"] = extra_tabs_copied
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
async def start_merge(session_id: str, include_all_tabs: str = "false"):
    sid = validate_id(session_id)
    keep_extra_tabs = str(include_all_tabs).strip().lower() in {"true", "1", "yes", "on"}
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
            "rows_merged": 0,
            "extra_tabs_copied": 0,
            "reformatted_count": 0,
            "current_file": "Initializing...",
            "warnings": [],
            "error": None,
            "output_path": None,
        }

    t = threading.Thread(
        target=run_single_merge_job,
        args=(job_id, session_dir, manifest, keep_extra_tabs),
        daemon=True,
    )
    t.start()

    return {"job_id": job_id, "total": len(manifest), "include_all_tabs": keep_extra_tabs}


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
            "rows_merged": job["rows_merged"],
            "extra_tabs_copied": job.get("extra_tabs_copied", 0),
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
        filename="Merged_Single_Tab.xlsx",
    )