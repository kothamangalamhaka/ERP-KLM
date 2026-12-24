import os
import io
import calendar
from datetime import datetime, date
from typing import Optional
from fastapi import APIRouter, Depends, HTTPException
from utils.erp_auth import verify_erp_token
from fastapi.responses import Response
import psycopg2
from psycopg2.extras import RealDictCursor
import openpyxl
from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
from openpyxl.utils import get_column_letter

from routers.AKS.AKS import get_aks_data
from routers.AKS.Assets_own_EQ_parts import get_assets_data
from routers.AKS.AKS_Summary import get_aks_summary_data

router = APIRouter(
    prefix="/py/aks-combined",
    tags=["AKS Combined Export"],
    dependencies=[Depends(verify_erp_token)],
)

@router.get("/export")
def export_combined_aks_excel(
    scope: str = "all",
    start_year: Optional[int] = None,
    start_month: Optional[int] = None,
    end_year: Optional[int] = None,
    end_month: Optional[int] = None,
):
    try:
        cur_year = date.today().year
        if scope == "period":
            if (
                start_year is None
                or start_month is None
                or end_year is None
                or end_month is None
                or not 1 <= start_month <= 12
                or not 1 <= end_month <= 12
                or not 1900 <= start_year <= 2100
                or not 1900 <= end_year <= 2100
                or start_year * 100 + start_month > end_year * 100 + end_month
            ):
                raise HTTPException(status_code=400, detail="Invalid export period.")

        def select_timeline(timeline):
            if scope == "current":
                return [tm for tm in timeline if tm["year"] == cur_year]
            if scope == "period":
                start_key = start_year * 100 + start_month
                end_key = end_year * 100 + end_month
                return [
                    tm for tm in timeline
                    if start_key <= tm["year"] * 100 + tm["month"] <= end_key
                ]
            return timeline

        wb = openpyxl.Workbook()
        ws_eq = wb.active
        ws_eq.title = "EQ Assets"
        ws_assets = wb.create_sheet(title="Assets Tracker")
        ws_sum = wb.create_sheet(title="EQ Assets Exp - Summary")
        ws_summarised = wb.create_sheet(title="Summarised")

        head_fill_main = PatternFill(start_color="D9E1F2", end_color="D9E1F2", fill_type="solid")
        head_fill_month = PatternFill(start_color="C6D9F1", end_color="C6D9F1", fill_type="solid")
        head_fill_sub = PatternFill(start_color="E9EEF4", end_color="E9EEF4", fill_type="solid")
        otc_data_fill = PatternFill(start_color="FEFCE8", end_color="FEFCE8", fill_type="solid")
        toc_data_fill = PatternFill(start_color="F5F3FF", end_color="F5F3FF", fill_type="solid")
        rev_data_fill = PatternFill(start_color="E2EFDA", end_color="E2EFDA", fill_type="solid")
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

        # -------------------------------------------------------------
        # TAB 1: EQ Assets (From AKS.py)
        # -------------------------------------------------------------
        aks_res = get_aks_data()
        aks_records = aks_res.get("records", [])
        aks_timeline = aks_res.get("timeline", [])
        tab1_timeline = select_timeline(aks_timeline)

        ws_eq.row_dimensions[1].height = 25
        ws_eq.row_dimensions[2].height = 25
        single_headers_1 = [
            (1, "SN"), (2, "Asset Type"), (3, "Model"), (4, "Make"),
            (5, "Owner Name"), (6, "Plate No / Asset code"), (7, "Date Of Purchase"),
            (8, "Purchase Cost"), (11, "Off Site MTC")
        ]
        for c_idx, h_text in single_headers_1:
            ws_eq.merge_cells(start_row=1, start_column=c_idx, end_row=2, end_column=c_idx)
            c = ws_eq.cell(row=1, column=c_idx, value=h_text)
            c.fill = head_fill_main; c.font = head_font; c.alignment = center_align

        ws_eq.merge_cells(start_row=1, start_column=9, end_row=1, end_column=10)
        c_ins = ws_eq.cell(row=1, column=9, value="Insurance Cost")
        c_ins.fill = head_fill_main; c_ins.font = head_font; c_ins.alignment = center_align
        for sub_c, sub_t in [(9, "Off Site"), (10, "On Site")]:
            c_sub = ws_eq.cell(row=2, column=sub_c, value=sub_t)
            c_sub.fill = head_fill_sub; c_sub.font = head_font; c_sub.alignment = center_align

        col_cursor = 12
        for tm in tab1_timeline:
            ws_eq.merge_cells(start_row=1, start_column=col_cursor, end_row=1, end_column=col_cursor + 4)
            c_top = ws_eq.cell(row=1, column=col_cursor, value=tm["label"])
            c_top.fill = head_fill_month; c_top.font = head_font; c_top.alignment = center_align
            for sub_idx, sub_label in enumerate(["Site", "MTC", "OTC", "TOC", "TOR"]):
                c_sub = ws_eq.cell(row=2, column=col_cursor + sub_idx, value=sub_label)
                c_sub.fill = head_fill_sub; c_sub.font = head_font; c_sub.alignment = center_align
            col_cursor += 5

        ws_eq.merge_cells(start_row=1, start_column=col_cursor, end_row=1, end_column=col_cursor + 3)
        c_total = ws_eq.cell(row=1, column=col_cursor, value="Total")
        c_total.fill = head_fill_main; c_total.font = head_font; c_total.alignment = center_align
        for total_idx, label in enumerate(["T-MTC", "T-OTC", "T-COM", "T-TOR"]):
            c_sub = ws_eq.cell(row=2, column=col_cursor + total_idx, value=label)
            c_sub.fill = head_fill_sub; c_sub.font = head_font; c_sub.alignment = center_align

        total_cols_1 = col_cursor + 3
        for r in [1, 2]:
            for c in range(1, total_cols_1 + 1):
                ws_eq.cell(row=r, column=c).border = thin_border

        eq_rev_map = {}
        eq_salary_map = {}
        eq_other_exp_map = {}
        eq_kafil_map = {}
        eq_investor_map = {}
        eq_owner_comm_map = {}
        curr_row = 3
        for idx, item in enumerate(aks_records, 1):
            ws_eq.row_dimensions[curr_row].height = 24
            p_date = item.get("purchase_date")
            p_date_obj = None
            if p_date:
                try: p_date_obj = datetime.strptime(str(p_date)[:10], "%Y-%m-%d").date()
                except Exception: p_date_obj = None

            ws_eq.cell(row=curr_row, column=1, value=idx).alignment = center_align
            ws_eq.cell(row=curr_row, column=2, value=item.get("asset_type") or "").alignment = center_align
            ws_eq.cell(row=curr_row, column=3, value=item.get("model") or "").alignment = center_align
            ws_eq.cell(row=curr_row, column=4, value=item.get("make") or "").alignment = center_align
            eq_owner = (item.get("default_owner_name") or item.get("owner_name") or "").strip()
            ws_eq.cell(row=curr_row, column=5, value=eq_owner).alignment = center_align
            ws_eq.cell(row=curr_row, column=6, value=item.get("plate_no") or "").alignment = center_align
            c_date = ws_eq.cell(row=curr_row, column=7, value=p_date_obj)
            c_date.alignment = center_align
            if p_date_obj: c_date.number_format = 'dd-mmm-yy'

            c_pcost = ws_eq.cell(row=curr_row, column=8, value=float(item.get("purchase_cost") or 0))
            c_pcost.alignment = center_align; c_pcost.number_format = '#,##0.00'

            m_data_pre = item.get("months_data", [])
            period_off_ins = 0.0
            period_on_ins = 0.0
            for tm_p in tab1_timeline:
                o_idx = next((i for i, x in enumerate(aks_timeline) if x["year"] == tm_p["year"] and x["month"] == tm_p["month"]), -1)
                if o_idx != -1 and o_idx < len(m_data_pre):
                    period_off_ins += float(m_data_pre[o_idx].get("off_site_ins") or 0)
                    period_on_ins += float(m_data_pre[o_idx].get("on_site_ins") or 0)

            c_off_ins = ws_eq.cell(row=curr_row, column=9, value=round(period_off_ins, 2))
            c_off_ins.alignment = center_align; c_off_ins.number_format = '#,##0.00'

            c_on_ins = ws_eq.cell(row=curr_row, column=10, value=round(period_on_ins, 2))
            c_on_ins.alignment = center_align; c_on_ins.number_format = '#,##0.00'

            c_offmtc = ws_eq.cell(row=curr_row, column=11, value=float(item.get("off_site_mtc") or 0))
            c_offmtc.alignment = center_align; c_offmtc.font = regular_font; c_offmtc.number_format = '#,##0.00'

            m_data_list = item.get("months_data", [])
            row_totals = {"mtc": 0.0, "otc": 0.0, "toc": 0.0, "tor": 0.0, "salary": 0.0, "other_expense": 0.0, "kafil_comm": 0.0, "investor_comm": 0.0, "owner_comm": 0.0}
            for t_idx, tm in enumerate(tab1_timeline):
                orig_idx = next((i for i, x in enumerate(aks_timeline) if x["year"] == tm["year"] and x["month"] == tm["month"]), -1)
                m_info = m_data_list[orig_idx] if orig_idx != -1 and orig_idx < len(m_data_list) else {"site": "", "mtc": 0, "otc": 0, "toc": 0, "tor": 0, "salary": 0, "other_expense": 0}
                site_col = 12 + (t_idx * 5)
                ws_eq.cell(row=curr_row, column=site_col, value=m_info.get("site") or "").alignment = left_align

                mtc_val = float(m_info.get("mtc") or 0)
                row_totals["mtc"] += mtc_val
                c_m = ws_eq.cell(row=curr_row, column=site_col + 1, value=mtc_val if mtc_val > 0 else "")
                c_m.alignment = center_align
                if mtc_val > 0: c_m.number_format = '#,##0.00'

                otc_val = float(m_info.get("otc") or 0)
                row_totals["otc"] += otc_val
                c_o = ws_eq.cell(row=curr_row, column=site_col + 2, value=otc_val if otc_val > 0 else "")
                c_o.alignment = center_align; c_o.fill = otc_data_fill
                if otc_val > 0: c_o.number_format = '#,##0.00'

                toc_val = float(m_info.get("toc") or 0)
                row_totals["toc"] += toc_val
                c_toc = ws_eq.cell(row=curr_row, column=site_col + 3, value=toc_val if toc_val > 0 else "")
                c_toc.alignment = center_align; c_toc.fill = toc_data_fill
                if toc_val > 0: c_toc.number_format = '#,##0.00'

                tor_val = float(m_info.get("tor") or 0)
                row_totals["tor"] += tor_val
                row_totals["salary"] += float(m_info.get("salary") or 0)
                row_totals["other_expense"] += float(m_info.get("other_expense") or 0)
                row_totals["kafil_comm"] += float(m_info.get("kafil_comm") or 0)
                row_totals["investor_comm"] += float(m_info.get("investor_comm") or 0)
                row_totals["owner_comm"] += float(m_info.get("owner_comm") or 0)
                c_t = ws_eq.cell(row=curr_row, column=site_col + 4, value=tor_val if tor_val > 0 else "")
                c_t.alignment = center_align; c_t.fill = rev_data_fill
                if tor_val > 0: c_t.number_format = '#,##0.00'

            eq_rev_map[item.get("id")] = row_totals["tor"]
            eq_salary_map[item.get("id")] = row_totals["salary"]
            eq_other_exp_map[item.get("id")] = row_totals["other_expense"]
            eq_kafil_map[item.get("id")] = row_totals["kafil_comm"]
            eq_investor_map[item.get("id")] = row_totals["investor_comm"]
            eq_owner_comm_map[item.get("id")] = row_totals["owner_comm"]
            total_fills = [head_fill_sub, otc_data_fill, toc_data_fill, rev_data_fill]
            for total_idx, field in enumerate(["mtc", "otc", "toc", "tor"]):
                total_val = row_totals[field]
                c_total_value = ws_eq.cell(
                    row=curr_row,
                    column=col_cursor + total_idx,
                    value=total_val if total_val != 0 else "",
                )
                c_total_value.alignment = center_align
                c_total_value.font = head_font
                c_total_value.fill = total_fills[total_idx]
                if total_val != 0:
                    c_total_value.number_format = '#,##0.00'

            for c_num in range(1, total_cols_1 + 1):
                cell = ws_eq.cell(row=curr_row, column=c_num)
                cell.border = thin_border
                if cell.font == Font(): cell.font = regular_font
            curr_row += 1

        ws_eq.auto_filter.ref = f"A2:{get_column_letter(total_cols_1)}{curr_row - 1}"
        ws_eq.sheet_view.zoomScale = 85
        ws_eq.freeze_panes = 'A3'

        for col in ws_eq.columns:
            max_len = 0
            col_letter = get_column_letter(col[0].column)
            for cell in col:
                val = cell.value
                if val:
                    val_str = val.strftime('%d-%b-%y') if isinstance(val, (datetime, date)) else str(val)
                    max_len = max(max_len, len(val_str))
            ws_eq.column_dimensions[col_letter].width = max(max_len + 4, 14)

        # -------------------------------------------------------------
        # TAB 2: Assets Tracker (From Assets_own_EQ_parts.py)
        # -------------------------------------------------------------
        assets_res = get_assets_data()
        assets_list = assets_res.get("assets", [])
        assets_timeline = assets_res.get("timeline", [])
        tab2_timeline = select_timeline(assets_timeline)

        ws_assets.row_dimensions[1].height = 25
        ws_assets.row_dimensions[2].height = 25
        base_headers_2 = [
            "SN", "Asset Type", "Asset Code", "Date of Purchase", "Cost of Purchase", "Remaining Purchase Price"
        ]
        for c_idx, h_text in enumerate(base_headers_2, 1):
            ws_assets.merge_cells(start_row=1, start_column=c_idx, end_row=2, end_column=c_idx)
            c = ws_assets.cell(row=1, column=c_idx, value=h_text)
            c.fill = head_fill_main; c.font = head_font; c.alignment = center_align

        col_cursor = len(base_headers_2) + 1
        for tm in tab2_timeline:
            ws_assets.merge_cells(start_row=1, start_column=col_cursor, end_row=1, end_column=col_cursor + 4)
            c_top = ws_assets.cell(row=1, column=col_cursor, value=tm["label"])
            c_top.fill = head_fill_month; c_top.font = head_font; c_top.alignment = center_align
            for sub_idx, sub_label in enumerate(["Site", "Plate No", "Off Site Exp", "On site", "Revenue"]):
                c_sub = ws_assets.cell(row=2, column=col_cursor + sub_idx, value=sub_label)
                c_sub.fill = head_fill_sub; c_sub.font = head_font; c_sub.alignment = center_align
            col_cursor += 5

        total_cols_2 = col_cursor - 1
        for r in [1, 2]:
            for c in range(1, total_cols_2 + 1):
                ws_assets.cell(row=r, column=c).border = thin_border

        curr_row = 3
        for idx, item in enumerate(assets_list, 1):
            ws_assets.row_dimensions[curr_row].height = 24
            p_date = item.get("purchase_date")
            p_date_obj = None
            if p_date:
                try: p_date_obj = datetime.strptime(str(p_date)[:10], "%Y-%m-%d").date()
                except Exception: p_date_obj = None

            ws_assets.cell(row=curr_row, column=1, value=idx).alignment = center_align
            ws_assets.cell(row=curr_row, column=2, value=item.get("type_name") or "").alignment = center_align
            ws_assets.cell(row=curr_row, column=3, value=item.get("asset_code") or "").alignment = center_align
            c_date = ws_assets.cell(row=curr_row, column=4, value=p_date_obj)
            c_date.alignment = center_align
            if p_date_obj: c_date.number_format = 'dd-mmm-yy'

            cost_val2 = float(item.get("purchase_cost") or 0)
            c_cost = ws_assets.cell(row=curr_row, column=5, value=cost_val2 if cost_val2 > 0 else "")
            c_cost.alignment = center_align
            if cost_val2 > 0: c_cost.number_format = '#,##0.00'

            rem_val2 = float(item.get("remaining_purchase_price") or 0)
            c_rem = ws_assets.cell(row=curr_row, column=6, value=rem_val2 if rem_val2 > 0 else "")
            c_rem.alignment = center_align
            if rem_val2 > 0: c_rem.number_format = '#,##0.00'

            m_data_list = item.get("months_data", [])
            for t_idx, tm in enumerate(tab2_timeline):
                orig_idx = next((i for i, x in enumerate(assets_timeline) if x["year"] == tm["year"] and x["month"] == tm["month"]), -1)
                m_info = m_data_list[orig_idx] if orig_idx != -1 and orig_idx < len(m_data_list) else {
                    "site_name": "", "plate_no": "", "off_site_exp": 0, "on_site_exp": 0, "revenue": 0
                }
                s_col = 7 + (t_idx * 5)
                ws_assets.cell(row=curr_row, column=s_col, value=m_info.get("site_name") or "").alignment = left_align
                ws_assets.cell(row=curr_row, column=s_col + 1, value=m_info.get("plate_no") or "").alignment = center_align

                off_val = float(m_info.get("off_site_exp") or 0)
                c_off = ws_assets.cell(row=curr_row, column=s_col + 2, value=off_val if off_val > 0 else "")
                c_off.alignment = center_align
                if off_val > 0: c_off.number_format = '#,##0.00'

                on_val = float(m_info.get("on_site_exp") or 0)
                c_on = ws_assets.cell(row=curr_row, column=s_col + 3, value=on_val if on_val > 0 else "")
                c_on.alignment = center_align
                if on_val > 0: c_on.number_format = '#,##0.00'

                rev_val = float(m_info.get("revenue") or 0)
                c_rev = ws_assets.cell(row=curr_row, column=s_col + 4, value=rev_val if rev_val > 0 else "")
                c_rev.alignment = center_align; c_rev.fill = rev_data_fill
                if rev_val > 0: c_rev.number_format = '#,##0.00'

            for c_num in range(1, total_cols_2 + 1):
                cell = ws_assets.cell(row=curr_row, column=c_num)
                cell.border = thin_border
                if cell.font == Font(): cell.font = regular_font
            curr_row += 1

        ws_assets.auto_filter.ref = f"A2:{get_column_letter(total_cols_2)}{curr_row - 1}"
        ws_assets.sheet_view.zoomScale = 80
        ws_assets.freeze_panes = 'A3'

        for col in ws_assets.columns:
            max_len = 0
            col_letter = get_column_letter(col[0].column)
            for cell in col:
                val = cell.value
                if val:
                    val_str = val.strftime('%d-%b-%y') if isinstance(val, (datetime, date)) else str(val)
                    max_len = max(max_len, len(val_str))
            ws_assets.column_dimensions[col_letter].width = max(max_len + 4, 14)

        # -------------------------------------------------------------
        # TAB 3: EQ Assets Exp - Summary (From AKS_Summary.py)
        # -------------------------------------------------------------
        sum_res = get_aks_summary_data()
        sum_records = sum_res.get("records", [])
        sum_timeline = sum_res.get("timeline", [])
        tab3_timeline = select_timeline(sum_timeline)

        base_headers_3 = [
            "SN", "Asset Type", "Model", "Make", "Plate No / Asset Code",
            "Owner Name", "Date Of Purchase", "Purchase Cost", "MTC During Purchase",
            "Insurance Cost", "Total Cost", "Reached at Site", "Which Site",
            "Off-Site MTC"
        ]
        ws_sum.row_dimensions[1].height = 26
        for c_idx, h_text in enumerate(base_headers_3, 1):
            c = ws_sum.cell(row=1, column=c_idx, value=h_text)
            c.fill = head_fill_main; c.font = head_font; c.alignment = center_align; c.border = thin_border

        for t_idx, tm in enumerate(tab3_timeline):
            c = ws_sum.cell(row=1, column=len(base_headers_3) + 1 + t_idx, value=tm["label"])
            c.fill = head_fill_month; c.font = head_font; c.alignment = center_align; c.border = thin_border

        trailing_headers_3 = [
            ("Total Cost on Purchase", "E2EFDA"),
            ("Total Off-Site Maintenance Cost", "FCE4D6"),
            ("On-Site Maintenance Cost", "D9E1F2"),
            ("Total Cost", "FFF2CC"),
        ]
        trailing_start_3 = len(base_headers_3) + len(tab3_timeline) + 1
        for tr_idx, (tr_text, tr_color) in enumerate(trailing_headers_3):
            c = ws_sum.cell(row=1, column=trailing_start_3 + tr_idx, value=tr_text)
            c.fill = PatternFill(start_color=tr_color, end_color=tr_color, fill_type="solid")
            c.font = head_font; c.alignment = center_align; c.border = thin_border

        total_cols_3 = len(base_headers_3) + len(tab3_timeline) + len(trailing_headers_3)
        curr_row = 2
        for idx, item in enumerate(sum_records, 1):
            ws_sum.row_dimensions[curr_row].height = 22
            p_date_obj = None
            if item.get("purchase_date"):
                try: p_date_obj = datetime.strptime(str(item["purchase_date"])[:10], "%Y-%m-%d").date()
                except Exception: p_date_obj = None

            r_date_obj = None
            if item.get("reached_site_date"):
                try: r_date_obj = datetime.strptime(str(item["reached_site_date"])[:10], "%Y-%m-%d").date()
                except Exception: r_date_obj = None

            p_cost = float(item.get("purchase_cost") or 0)
            p_mtc = float(item.get("mtc_during_purchase") or 0)
            p_ins = float(item.get("total_insurance") or 0)
            tot_cost = p_cost + p_mtc + p_ins

            ws_sum.cell(row=curr_row, column=1, value=idx).alignment = center_align
            ws_sum.cell(row=curr_row, column=2, value=item.get("asset_type") or "").alignment = center_align
            ws_sum.cell(row=curr_row, column=3, value=item.get("model") or "").alignment = center_align
            ws_sum.cell(row=curr_row, column=4, value=item.get("make") or "").alignment = center_align
            ws_sum.cell(row=curr_row, column=5, value=item.get("plate_no") or "").alignment = center_align
            ws_sum.cell(row=curr_row, column=6, value=item.get("owner_name") or "").alignment = center_align

            c_pdate = ws_sum.cell(row=curr_row, column=7, value=p_date_obj)
            c_pdate.alignment = center_align
            if p_date_obj: c_pdate.number_format = 'dd-mmm-yy'

            c_pcost = ws_sum.cell(row=curr_row, column=8, value=p_cost if p_cost > 0 else "")
            c_pcost.alignment = center_align
            if p_cost > 0: c_pcost.number_format = '#,##0.00'

            c_pmtc = ws_sum.cell(row=curr_row, column=9, value=p_mtc if p_mtc > 0 else "")
            c_pmtc.alignment = center_align
            if p_mtc > 0: c_pmtc.number_format = '#,##0.00'

            c_pins = ws_sum.cell(row=curr_row, column=10, value=p_ins if p_ins > 0 else "")
            c_pins.alignment = center_align
            if p_ins > 0: c_pins.number_format = '#,##0.00'

            c_tot = ws_sum.cell(row=curr_row, column=11, value=tot_cost if tot_cost > 0 else "")
            c_tot.alignment = center_align; c_tot.fill = rev_data_fill
            if tot_cost > 0: c_tot.number_format = '#,##0.00'

            c_rdate = ws_sum.cell(row=curr_row, column=12, value=r_date_obj)
            c_rdate.alignment = center_align
            if r_date_obj: c_rdate.number_format = 'dd-mmm-yy'

            ws_sum.cell(row=curr_row, column=13, value=item.get("first_site") or "").alignment = left_align

            offsite_val = float(item.get("total_off_site_mtc") or 0)
            c_off3 = ws_sum.cell(row=curr_row, column=14, value=offsite_val if offsite_val > 0 else "")
            c_off3.alignment = center_align
            if offsite_val > 0: c_off3.number_format = '#,##0.00'

            m_mtc_list = item.get("monthly_mtc", [])
            on_site_sum = 0.0
            for t_idx, tm in enumerate(tab3_timeline):
                orig_idx = next((i for i, x in enumerate(sum_timeline) if x["year"] == tm["year"] and x["month"] == tm["month"]), -1)
                val_num = float(m_mtc_list[orig_idx] or 0) if orig_idx != -1 and orig_idx < len(m_mtc_list) else 0.0
                on_site_sum += val_num
                c_m = ws_sum.cell(row=curr_row, column=15 + t_idx, value=val_num if val_num > 0 else "")
                c_m.alignment = center_align
                if val_num > 0: c_m.number_format = '#,##0.00'

            grand_tot3 = tot_cost + offsite_val + on_site_sum
            for tr_idx, tr_val in enumerate([tot_cost, offsite_val, on_site_sum, grand_tot3]):
                c_tr = ws_sum.cell(row=curr_row, column=trailing_start_3 + tr_idx, value=tr_val if tr_val > 0 else "")
                c_tr.alignment = center_align
                if tr_val > 0: c_tr.number_format = '#,##0.00'

            for c_num in range(1, total_cols_3 + 1):
                cell = ws_sum.cell(row=curr_row, column=c_num)
                cell.border = thin_border
                cell.font = Font(name="Segoe UI", size=10, bold=(c_num >= trailing_start_3))
            curr_row += 1

        ws_sum.auto_filter.ref = f"A1:{get_column_letter(total_cols_3)}{curr_row - 1}"
        ws_sum.sheet_view.zoomScale = 85
        ws_sum.freeze_panes = 'A2'

        for col in ws_sum.columns:
            max_len = 0
            col_letter = get_column_letter(col[0].column)
            for cell in col:
                val = cell.value
                if val:
                    val_str = val.strftime('%d-%b-%y') if isinstance(val, (datetime, date)) else str(val)
                    max_len = max(max_len, len(val_str))
            ws_sum.column_dimensions[col_letter].width = max(max_len + 4, 14)

        # -------------------------------------------------------------
        # TAB 4: Summarised (Combined Summary + Assets Tracker)
        # -------------------------------------------------------------
        base_headers_4 = [
            "SN", "Asset Type", "Model", "Make", "Plate No / Asset Code",
            "Owner Name", "Date Of Purchase", "Purchase Cost", "MTC During Purchase",
            "Insurance Cost", "Total Cost", "Reached at Site", "Which Site",
            "Off-Site MTC"
        ]
        ws_summarised.row_dimensions[1].height = 26
        for c_idx, h_text in enumerate(base_headers_4, 1):
            c = ws_summarised.cell(row=1, column=c_idx, value=h_text)
            c.fill = head_fill_main; c.font = head_font; c.alignment = center_align; c.border = thin_border

        for t_idx, tm in enumerate(tab3_timeline):
            c = ws_summarised.cell(row=1, column=len(base_headers_4) + 1 + t_idx, value=tm["label"])
            c.fill = head_fill_month; c.font = head_font; c.alignment = center_align; c.border = thin_border

        trailing_headers_4 = [
            ("Total Cost on Purchase", "E2EFDA"),
            ("Total Off-Site Maintenance Cost", "FCE4D6"),
            ("On-Site Maintenance Cost", "D9E1F2"),
            ("Total Cost", "FFF2CC"),
            ("Total Revenue", "E2EFDA"),
            ("Salary", "E8DAEF"),
            ("Other Expense", "FCE4D6"),
            ("Kafil Commission", "F5F3FF"),
            ("Investor Commission", "E8F8F5"),
            ("Owner Commission", "FEF9E7"),
        ]
        trailing_start_4 = len(base_headers_4) + len(tab3_timeline) + 1
        for tr_idx, (tr_text, tr_color) in enumerate(trailing_headers_4):
            c = ws_summarised.cell(row=1, column=trailing_start_4 + tr_idx, value=tr_text)
            c.fill = PatternFill(start_color=tr_color, end_color=tr_color, fill_type="solid")
            c.font = head_font; c.alignment = center_align; c.border = thin_border

        total_cols_4 = len(base_headers_4) + len(tab3_timeline) + len(trailing_headers_4)
        curr_row_4 = 2
        running_sn = 1

        for item in sum_records:
            ws_summarised.row_dimensions[curr_row_4].height = 22
            p_date_obj = None
            if item.get("purchase_date"):
                try: p_date_obj = datetime.strptime(str(item["purchase_date"])[:10], "%Y-%m-%d").date()
                except Exception: p_date_obj = None

            r_date_obj = None
            if item.get("reached_site_date"):
                try: r_date_obj = datetime.strptime(str(item["reached_site_date"])[:10], "%Y-%m-%d").date()
                except Exception: r_date_obj = None

            p_cost = float(item.get("purchase_cost") or 0)
            p_mtc = float(item.get("mtc_during_purchase") or 0)
            p_ins = float(item.get("total_insurance") or 0)
            tot_cost = p_cost + p_mtc + p_ins

            ws_summarised.cell(row=curr_row_4, column=1, value=running_sn).alignment = center_align
            ws_summarised.cell(row=curr_row_4, column=2, value=item.get("asset_type") or "").alignment = center_align
            ws_summarised.cell(row=curr_row_4, column=3, value=item.get("model") or "").alignment = center_align
            ws_summarised.cell(row=curr_row_4, column=4, value=item.get("make") or "").alignment = center_align
            ws_summarised.cell(row=curr_row_4, column=5, value=item.get("plate_no") or "").alignment = center_align
            ws_summarised.cell(row=curr_row_4, column=6, value=item.get("owner_name") or "").alignment = center_align

            c_pdate = ws_summarised.cell(row=curr_row_4, column=7, value=p_date_obj)
            c_pdate.alignment = center_align
            if p_date_obj: c_pdate.number_format = 'dd-mmm-yy'

            c_pcost = ws_summarised.cell(row=curr_row_4, column=8, value=p_cost if p_cost > 0 else "")
            c_pcost.alignment = center_align
            if p_cost > 0: c_pcost.number_format = '#,##0.00'

            c_pmtc = ws_summarised.cell(row=curr_row_4, column=9, value=p_mtc if p_mtc > 0 else "")
            c_pmtc.alignment = center_align
            if p_mtc > 0: c_pmtc.number_format = '#,##0.00'

            c_pins = ws_summarised.cell(row=curr_row_4, column=10, value=p_ins if p_ins > 0 else "")
            c_pins.alignment = center_align
            if p_ins > 0: c_pins.number_format = '#,##0.00'

            c_tot = ws_summarised.cell(row=curr_row_4, column=11, value=tot_cost if tot_cost > 0 else "")
            c_tot.alignment = center_align; c_tot.fill = rev_data_fill
            if tot_cost > 0: c_tot.number_format = '#,##0.00'

            c_rdate = ws_summarised.cell(row=curr_row_4, column=12, value=r_date_obj)
            c_rdate.alignment = center_align
            if r_date_obj: c_rdate.number_format = 'dd-mmm-yy'

            ws_summarised.cell(row=curr_row_4, column=13, value=item.get("first_site") or "").alignment = left_align

            offsite_val4 = float(item.get("total_off_site_mtc") or 0)
            c_off4 = ws_summarised.cell(row=curr_row_4, column=14, value=offsite_val4 if offsite_val4 > 0 else "")
            c_off4.alignment = center_align
            if offsite_val4 > 0: c_off4.number_format = '#,##0.00'

            m_mtc_list = item.get("monthly_mtc", [])
            on_site_sum4 = 0.0
            for t_idx, tm in enumerate(tab3_timeline):
                orig_idx = next((i for i, x in enumerate(sum_timeline) if x["year"] == tm["year"] and x["month"] == tm["month"]), -1)
                val_num = float(m_mtc_list[orig_idx] or 0) if orig_idx != -1 and orig_idx < len(m_mtc_list) else 0.0
                on_site_sum4 += val_num
                c_m = ws_summarised.cell(row=curr_row_4, column=15 + t_idx, value=val_num if val_num > 0 else "")
                c_m.alignment = center_align
                if val_num > 0: c_m.number_format = '#,##0.00'

            grand_tot4 = tot_cost + offsite_val4 + on_site_sum4
            tot_rev4 = float(eq_rev_map.get(item.get("id"), 0.0) or 0.0)
            tot_sal4 = float(eq_salary_map.get(item.get("id"), 0.0) or 0.0)
            tot_other_exp4 = float(eq_other_exp_map.get(item.get("id"), 0.0) or 0.0)
            tot_kaf4 = float(eq_kafil_map.get(item.get("id"), 0.0) or 0.0)
            tot_inv4 = float(eq_investor_map.get(item.get("id"), 0.0) or 0.0)
            tot_own4 = float(eq_owner_comm_map.get(item.get("id"), 0.0) or 0.0)
            for tr_idx, tr_val in enumerate([tot_cost, offsite_val4, on_site_sum4, grand_tot4, tot_rev4, tot_sal4, tot_other_exp4, tot_kaf4, tot_inv4, tot_own4]):
                c_tr = ws_summarised.cell(row=curr_row_4, column=trailing_start_4 + tr_idx, value=tr_val if tr_val != 0 else "")
                c_tr.alignment = center_align
                if tr_val != 0: c_tr.number_format = '#,##0.00'

            for c_num in range(1, total_cols_4 + 1):
                cell = ws_summarised.cell(row=curr_row_4, column=c_num)
                cell.border = thin_border
                cell.font = Font(name="Segoe UI", size=10, bold=(c_num >= trailing_start_4))
            curr_row_4 += 1
            running_sn += 1

        for a_item in assets_list:
            ws_summarised.row_dimensions[curr_row_4].height = 22
            p_date_obj = None
            if a_item.get("purchase_date"):
                try: p_date_obj = datetime.strptime(str(a_item["purchase_date"])[:10], "%Y-%m-%d").date()
                except Exception: p_date_obj = None

            p_cost_base = float(a_item.get("purchase_cost") or 0)
            p_cost_rem = float(a_item.get("remaining_purchase_price") or 0)
            p_cost_tot = p_cost_base + p_cost_rem

            a_months_data = a_item.get("months_data", [])
            tot_off_site_assets = 0.0
            tot_on_site_assets = 0.0
            tot_rev_assets = 0.0
            asset_month_onsite = []

            for tm in tab3_timeline:
                a_orig_idx = next(
                    (i for i, x in enumerate(assets_timeline) if x["year"] == tm["year"] and x["month"] == tm["month"]),
                    -1,
                )
                m_info = a_months_data[a_orig_idx] if a_orig_idx != -1 and a_orig_idx < len(a_months_data) else {}
                off_v = float(m_info.get("off_site_exp") or 0)
                on_v = float(m_info.get("on_site_exp") or 0)
                rev_v = float(m_info.get("revenue") or 0)
                tot_off_site_assets += off_v
                tot_on_site_assets += on_v
                tot_rev_assets += rev_v
                asset_month_onsite.append(on_v)

            tot_cost_a = p_cost_tot + tot_off_site_assets + tot_on_site_assets

            ws_summarised.cell(row=curr_row_4, column=1, value=running_sn).alignment = center_align
            ws_summarised.cell(row=curr_row_4, column=2, value=a_item.get("type_name") or "").alignment = center_align
            ws_summarised.cell(row=curr_row_4, column=3, value="").alignment = center_align
            ws_summarised.cell(row=curr_row_4, column=4, value="").alignment = center_align
            ws_summarised.cell(row=curr_row_4, column=5, value=a_item.get("asset_code") or "").alignment = center_align
            ws_summarised.cell(row=curr_row_4, column=6, value=a_item.get("owner_name") or "").alignment = center_align

            c_pdate = ws_summarised.cell(row=curr_row_4, column=7, value=p_date_obj)
            c_pdate.alignment = center_align
            if p_date_obj: c_pdate.number_format = 'dd-mmm-yy'

            c_pcost = ws_summarised.cell(row=curr_row_4, column=8, value=p_cost_tot if p_cost_tot > 0 else "")
            c_pcost.alignment = center_align
            if p_cost_tot > 0: c_pcost.number_format = '#,##0.00'

            # Assets go directly to Off-Site MTC after purchase (no MTC During Purchase)
            ws_summarised.cell(row=curr_row_4, column=9, value="").alignment = center_align
            ws_summarised.cell(row=curr_row_4, column=10, value="").alignment = center_align

            c_tot = ws_summarised.cell(row=curr_row_4, column=11, value=p_cost_tot if p_cost_tot > 0 else "")
            c_tot.alignment = center_align; c_tot.fill = rev_data_fill
            if p_cost_tot > 0: c_tot.number_format = '#,##0.00'

            ws_summarised.cell(row=curr_row_4, column=12, value="").alignment = center_align
            ws_summarised.cell(row=curr_row_4, column=13, value="").alignment = left_align

            c_off_a = ws_summarised.cell(row=curr_row_4, column=14, value=tot_off_site_assets if tot_off_site_assets > 0 else "")
            c_off_a.alignment = center_align
            if tot_off_site_assets > 0: c_off_a.number_format = '#,##0.00'

            for t_idx, on_v in enumerate(asset_month_onsite):
                c_m_a = ws_summarised.cell(row=curr_row_4, column=15 + t_idx, value=on_v if on_v > 0 else "")
                c_m_a.alignment = center_align
                if on_v > 0: c_m_a.number_format = '#,##0.00'

            for tr_idx, tr_val in enumerate([p_cost_tot, tot_off_site_assets, tot_on_site_assets, tot_cost_a, tot_rev_assets, 0.0, 0.0, 0.0, 0.0, 0.0]):
                c_tr = ws_summarised.cell(row=curr_row_4, column=trailing_start_4 + tr_idx, value=tr_val if tr_val > 0 else "")
                c_tr.alignment = center_align
                if tr_val > 0: c_tr.number_format = '#,##0.00'

            for c_num in range(1, total_cols_4 + 1):
                cell = ws_summarised.cell(row=curr_row_4, column=c_num)
                cell.border = thin_border
                cell.font = Font(name="Segoe UI", size=10, bold=(c_num >= trailing_start_4))
            curr_row_4 += 1
            running_sn += 1

        ws_summarised.auto_filter.ref = f"A1:{get_column_letter(total_cols_4)}{curr_row_4 - 1}"
        ws_summarised.sheet_view.zoomScale = 85
        ws_summarised.freeze_panes = 'A2'

        for col in ws_summarised.columns:
            max_len = 0
            col_letter = get_column_letter(col[0].column)
            for cell in col:
                val = cell.value
                if val:
                    val_str = val.strftime('%d-%b-%y') if isinstance(val, (datetime, date)) else str(val)
                    max_len = max(max_len, len(val_str))
            ws_summarised.column_dimensions[col_letter].width = max(max_len + 4, 14)

        output = io.BytesIO()
        wb.save(output)
        output.seek(0)
        filename = f"AKS_Master_Export_{scope}_{date.today().strftime('%Y_%m_%d')}.xlsx"
        return Response(
            content=output.getvalue(),
            media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            headers={"Content-Disposition": f"attachment; filename={filename}"}
        )
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
