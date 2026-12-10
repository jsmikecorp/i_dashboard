#!/usr/bin/env python3
"""
Sync script for EV Charger Site Survey Dashboard.
Fetches survey rows from Google Sheets (`단지` tab), joins author department (`소속`)
from the attached employee Excel workbook (`영업본부 (2)` primary, `전화번호` fallback),
and atomically writes `public/data/dashboard-data.json`.

Supports three data-fetch modes (auto-selected in order):
  1. `gsheets` CLI (default when authenticated in Antigravity/local environment)
  2. Google Sheets API v4 via `GOOGLE_SERVICE_ACCOUNT_JSON` (file path or raw JSON)
  3. Direct CSV export URL via `GOOGLE_SHEET_CSV_URL`
"""

from __future__ import annotations

import base64
import csv
import io
import json
import os
import re
import shutil
import subprocess
import tempfile
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
import zipfile
from collections import Counter
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

BASE_DIR = Path(__file__).resolve().parent
CONFIG_PATH = BASE_DIR / "config.json"


def load_config() -> dict[str, Any]:
    with CONFIG_PATH.open("r", encoding="utf-8") as f:
        return json.load(f)


def col_letters_to_index(ref: str) -> int:
    letters = "".join(ch for ch in ref if ch.isalpha()).upper()
    idx = 0
    for ch in letters:
        idx = idx * 26 + (ord(ch) - ord("A") + 1)
    return idx - 1


def read_xlsx_sheets(xlsx_path: Path) -> dict[str, list[list[str]]]:
    """Read all sheets from an .xlsx file using Python standard library only."""
    ns_main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
    ns_rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
    ns = {"s": ns_main}

    with zipfile.ZipFile(xlsx_path, "r") as z:
        shared_strings: list[str] = []
        if "xl/sharedStrings.xml" in z.namelist():
            root = ET.fromstring(z.read("xl/sharedStrings.xml"))
            for si in root.findall("s:si", ns):
                text = "".join(t.text or "" for t in si.findall(".//s:t", ns))
                shared_strings.append(text)

        rels_map: dict[str, str] = {}
        rels_root = ET.fromstring(z.read("xl/_rels/workbook.xml.rels"))
        for rel in rels_root:
            r_id = rel.attrib.get("Id")
            target = rel.attrib.get("Target", "")
            if r_id:
                rels_map[r_id] = target.lstrip("/")
                if not rels_map[r_id].startswith("xl/"):
                    rels_map[r_id] = f"xl/{rels_map[r_id]}"

        wb_root = ET.fromstring(z.read("xl/workbook.xml"))
        result: dict[str, list[list[str]]] = {}
        for sheet in wb_root.findall(".//s:sheet", ns):
            name = sheet.attrib.get("name", "")
            r_id = sheet.attrib.get(f"{{{ns_rel}}}id")
            target = rels_map.get(r_id or "")
            if not target or target not in z.namelist():
                continue

            ws_root = ET.fromstring(z.read(target))
            rows: list[list[str]] = []
            for row_el in ws_root.findall(".//s:row", ns):
                row_vals: list[str] = []
                for c_el in row_el.findall("s:c", ns):
                    ref = c_el.attrib.get("r", "")
                    col_idx = col_letters_to_index(ref) if ref else len(row_vals)
                    while len(row_vals) <= col_idx:
                        row_vals.append("")
                    cell_type = c_el.attrib.get("t", "")
                    val = ""
                    if cell_type == "s":
                        v_el = c_el.find("s:v", ns)
                        if v_el is not None and v_el.text is not None:
                            val = shared_strings[int(v_el.text)]
                    elif cell_type == "inlineStr":
                        val = "".join(t.text or "" for t in c_el.findall(".//s:t", ns))
                    else:
                        v_el = c_el.find("s:v", ns)
                        if v_el is not None and v_el.text is not None:
                            val = v_el.text
                    row_vals[col_idx] = val.strip()
                if any(row_vals):
                    rows.append(row_vals)
            result[name] = rows
    return result


def load_employee_departments(
    xlsx_path: Path, json_path: Path | None = None
) -> tuple[dict[str, tuple[str, str]], dict[str, Any]]:
    """
    Build author -> (department, source_sheet) map without storing PII (phone/email).
    Uses local Excel workbook if present, otherwise falls back to non-PII
    `data/employee-departments.json` (used in GitHub Actions / Docker).
    """
    primary_map: dict[str, str] = {}
    fallback_map: dict[str, str] = {}
    dept_headcount: Counter[str] = Counter()
    source_file = xlsx_path.name
    primary_sheet_name = "영업본부 (2)"

    if not xlsx_path.exists():
        fallback_xlsx = Path("/home/antigravity/코드용_임직원연락처_20260106.xlsx")
        if fallback_xlsx.exists():
            xlsx_path = fallback_xlsx

    if xlsx_path.exists():
        sheets = read_xlsx_sheets(xlsx_path)
        source_file = xlsx_path.name
        primary_sheet_name = "영업본부 (2)" if "영업본부 (2)" in sheets else next(iter(sheets.keys()))
        primary_rows = sheets.get(primary_sheet_name, [])
        if primary_rows:
            header = primary_rows[0]
            dept_idx = header.index("소속") if "소속" in header else 0
            name_idx = header.index("이름") if "이름" in header else 1
            for row in primary_rows[1:]:
                dept = row[dept_idx].strip() if len(row) > dept_idx else ""
                name = row[name_idx].strip() if len(row) > name_idx else ""
                if name and dept:
                    primary_map[name] = dept
                    dept_headcount[dept] += 1

        if "전화번호" in sheets:
            fb_rows = sheets["전화번호"]
            if fb_rows:
                header = fb_rows[0]
                name_idx = header.index("성명") if "성명" in header else 0
                dept_idx = header.index("부서") if "부서" in header else 1
                for row in fb_rows[1:]:
                    name = row[name_idx].strip() if len(row) > name_idx else ""
                    dept = row[dept_idx].strip() if len(row) > dept_idx else ""
                    if name and dept and name not in fallback_map:
                        fallback_map[name] = dept
    elif json_path and json_path.exists():
        data = json.loads(json_path.read_text(encoding="utf-8"))
        source_file = data.get("source_file", json_path.name)
        primary_sheet_name = data.get("primary_sheet", "영업본부 (2)")
        primary_map = data.get("primary_map", {})
        fallback_map = data.get("fallback_map", {})
        for dept in primary_map.values():
            dept_headcount[dept] += 1
    else:
        raise FileNotFoundError(f"Employee mapping not found: {xlsx_path} or {json_path}")

    combined: dict[str, tuple[str, str]] = {}
    for name, dept in fallback_map.items():
        combined[name] = (dept, "전화번호")
    for name, dept in primary_map.items():
        combined[name] = (dept, primary_sheet_name)

    sales_roster = [
        {"name": name, "department": dept}
        for name, dept in sorted(primary_map.items(), key=lambda x: (x[1], x[0]))
    ]

    directory_summary = {
        "source_file": source_file,
        "primary_sheet": primary_sheet_name,
        "sales_total_employees": len(primary_map),
        "sales_departments": [
            {"department": dept, "headcount": count}
            for dept, count in sorted(dept_headcount.items(), key=lambda x: (-x[1], x[0]))
        ],
        "sales_roster": sales_roster,
    }
    return combined, directory_summary


def fetch_rows_via_gsheets_cli(spreadsheet_id: str, sheet_range: str) -> list[list[str]]:
    gsheets_bin = shutil.which("gsheets")
    if not gsheets_bin:
        raise RuntimeError("gsheets CLI not found on PATH")
    proc = subprocess.run(
        [gsheets_bin, "readonly", "read", spreadsheet_id, sheet_range, "--json"],
        capture_output=True,
        text=True,
        check=False,
        timeout=60,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"gsheets CLI failed: {proc.stderr.strip() or proc.stdout.strip()}")
    return json.loads(proc.stdout)


def _b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _sign_rs256_openssl(message: bytes, private_key_pem: str) -> bytes:
    with tempfile.NamedTemporaryFile("w", suffix=".pem", delete=True) as kf:
        kf.write(private_key_pem)
        kf.flush()
        proc = subprocess.run(
            ["openssl", "dgst", "-sha256", "-sign", kf.name],
            input=message,
            capture_output=True,
            check=True,
        )
        return proc.stdout


def fetch_rows_via_service_account(spreadsheet_id: str, sheet_range: str, sa_raw: str) -> list[list[str]]:
    """Fetch rows from Google Sheets API v4 using a Google Service Account JSON (stdlib + openssl)."""
    sa_path = Path(sa_raw)
    if sa_path.exists():
        sa_info = json.loads(sa_path.read_text(encoding="utf-8"))
    else:
        sa_info = json.loads(sa_raw)

    now = int(datetime.now().timestamp())
    header = _b64url(json.dumps({"alg": "RS256", "typ": "JWT"}).encode("utf-8"))
    claim = _b64url(
        json.dumps(
            {
                "iss": sa_info["client_email"],
                "scope": "https://www.googleapis.com/auth/spreadsheets.readonly",
                "aud": sa_info.get("token_uri", "https://oauth2.googleapis.com/token"),
                "iat": now,
                "exp": now + 3600,
            }
        ).encode("utf-8")
    )
    signing_input = f"{header}.{claim}".encode("ascii")
    signature = _b64url(_sign_rs256_openssl(signing_input, sa_info["private_key"]))
    assertion = f"{header}.{claim}.{signature}"

    token_req = urllib.request.Request(
        sa_info.get("token_uri", "https://oauth2.googleapis.com/token"),
        data=urllib.parse.urlencode(
            {
                "grant_type": "urn:ietf:params:oauth:grant-type:jwt-bearer",
                "assertion": assertion,
            }
        ).encode("utf-8"),
        headers={"Content-Type": "application/x-www-form-urlencoded"},
        method="POST",
    )
    with urllib.request.urlopen(token_req, timeout=30) as resp:
        token_data = json.loads(resp.read().decode("utf-8"))
    access_token = token_data["access_token"]

    encoded_range = urllib.parse.quote(sheet_range, safe="!:")
    api_url = f"https://sheets.googleapis.com/v4/spreadsheets/{spreadsheet_id}/values/{encoded_range}"
    data_req = urllib.request.Request(
        api_url,
        headers={"Authorization": f"Bearer {access_token}"},
    )
    with urllib.request.urlopen(data_req, timeout=30) as resp:
        payload = json.loads(resp.read().decode("utf-8"))
    return payload.get("values", [])


def fetch_rows_via_csv_url(csv_url: str) -> list[list[str]]:
    req = urllib.request.Request(csv_url, headers={"User-Agent": "EV-Survey-Dashboard/1.0"})
    with urllib.request.urlopen(req, timeout=30) as resp:
        raw = resp.read().decode("utf-8-sig")
    return list(csv.reader(io.StringIO(raw)))


def fetch_sheet_rows(cfg: dict[str, Any]) -> tuple[list[list[str]], str]:
    spreadsheet_id = os.environ.get("SPREADSHEET_ID", cfg["spreadsheet_id"])
    sheet_range = os.environ.get("SHEET_RANGE", cfg["sheet_range"])

    csv_file = os.environ.get("GOOGLE_SHEET_CSV_FILE")
    if csv_file:
        text = Path(csv_file).read_text(encoding="utf-8-sig")
        return list(csv.reader(io.StringIO(text))), "csv_file"

    sa_env = os.environ.get("GOOGLE_SERVICE_ACCOUNT_JSON") or os.environ.get("GOOGLE_APPLICATION_CREDENTIALS")
    csv_env = os.environ.get("GOOGLE_SHEET_CSV_URL")

    if sa_env:
        return fetch_rows_via_service_account(spreadsheet_id, sheet_range, sa_env), "service_account_api"

    if shutil.which("gsheets"):
        try:
            return fetch_rows_via_gsheets_cli(spreadsheet_id, sheet_range), "gsheets_cli"
        except Exception:
            if csv_env:
                return fetch_rows_via_csv_url(csv_env), "csv_url"
            raise

    if csv_env:
        return fetch_rows_via_csv_url(csv_env), "csv_url"

    raise RuntimeError(
        "No Google Sheets source configured. Connect `gsheets` CLI, or set "
        "GOOGLE_SERVICE_ACCOUNT_JSON / GOOGLE_SHEET_CSV_URL."
    )


def normalize_timestamp(raw: str) -> tuple[str, str, str]:
    """Return (normalized_datetime, date_yyyy_mm_dd, time_hh_mm_ss)."""
    text = (raw or "").strip()
    if not text:
        return "", "", ""
    m = re.match(r"^(\d{4})[-./](\d{1,2})[-./](\d{1,2})(?:\s+(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?", text)
    if not m:
        return text, text[:10], ""
    y, mo, d = int(m.group(1)), int(m.group(2)), int(m.group(3))
    date_str = f"{y:04d}-{mo:02d}-{d:02d}"
    if m.group(4) is not None:
        hh, mm, ss = int(m.group(4)), int(m.group(5)), int(m.group(6) or 0)
        time_str = f"{hh:02d}:{mm:02d}:{ss:02d}"
        return f"{date_str} {time_str}", date_str, time_str
    return date_str, date_str, ""


def extract_region(address: str) -> str:
    addr = (address or "").strip()
    if not addr:
        return "기타"
    first = addr.split()[0]
    mapping = {
        "서울특별시": "서울",
        "부산광역시": "부산",
        "대구광역시": "대구",
        "인천광역시": "인천",
        "광주광역시": "광주",
        "대전광역시": "대전",
        "울산광역시": "울산",
        "세종특별자치시": "세종",
        "경기도": "경기",
        "강원도": "강원",
        "강원특별자치도": "강원",
        "충청북도": "충북",
        "충청남도": "충남",
        "전라북도": "전북",
        "전북특별자치도": "전북",
        "전라남도": "전남",
        "경상북도": "경북",
        "경상남도": "경남",
        "제주특별자치도": "제주",
    }
    for full, short in mapping.items():
        if first.startswith(full) or first.startswith(short):
            return short
    return first[:2] if len(first) >= 2 else "기타"


def parse_int(raw: str) -> int | None:
    digits = re.sub(r"[^0-9]", "", raw or "")
    return int(digits) if digits else None


def compute_next_refresh_kst(now_kst: datetime, hour: int = 8, minute: int = 0) -> datetime:
    candidate = now_kst.replace(hour=hour, minute=minute, second=0, microsecond=0)
    if now_kst >= candidate:
        candidate = candidate + timedelta(days=1)
    return candidate


def build_payload(cfg: dict[str, Any]) -> dict[str, Any]:
    tz = ZoneInfo(cfg.get("timezone", "Asia/Seoul"))
    now_kst = datetime.now(tz)
    refresh_hour = int(cfg.get("refresh_hour", 8))
    refresh_minute = int(cfg.get("refresh_minute", 0))
    next_refresh = compute_next_refresh_kst(now_kst, refresh_hour, refresh_minute)

    xlsx_path = BASE_DIR / cfg["employee_xlsx_path"]
    json_path = BASE_DIR / cfg.get("employee_json_path", "data/employee-departments.json")
    emp_map, directory_summary = load_employee_departments(xlsx_path, json_path)

    rows, fetch_mode = fetch_sheet_rows(cfg)
    if not rows:
        raise RuntimeError("Spreadsheet returned 0 rows")

    headers = [h.strip() for h in rows[0]]
    col_idx = {h: i for i, h in enumerate(headers)}

    def cell(row: list[str], col_name: str) -> str:
        idx = col_idx.get(col_name)
        if idx is None or idx >= len(row):
            return ""
        return (row[idx] or "").strip()

    records: list[dict[str, Any]] = []
    apt_counter: Counter[str] = Counter()

    for sheet_row_num, row in enumerate(rows[1:], start=2):
        if not any((c or "").strip() for c in row):
            continue
        raw_saved = cell(row, "저장일시")
        author = cell(row, "작성자")
        apt_name = cell(row, "아파트명")
        if not author and not apt_name:
            continue

        saved_at, survey_date, survey_time = normalize_timestamp(raw_saved)
        updated_at, _, _ = normalize_timestamp(cell(row, "최종수정일시"))
        apt_code = cell(row, "아파트코드")
        address = cell(row, "주소")
        note = cell(row, "비고")
        drive_link = cell(row, "Drive폴더링크")

        dept_info = emp_map.get(author)
        department = dept_info[0] if dept_info else "미지정"
        department_source = dept_info[1] if dept_info else "미지정"

        apt_key = apt_code if apt_code else apt_name
        apt_counter[apt_key] += 1

        is_test = ("테스트" in note) or ("테스트" in apt_name)

        records.append(
            {
                "id": sheet_row_num,
                "survey_date": survey_date,
                "survey_time": survey_time,
                "saved_at": saved_at,
                "updated_at": updated_at,
                "author": author,
                "department": department,
                "department_source": department_source,
                "apartment_name": apt_name,
                "apartment_code": apt_code,
                "apartment_key": apt_key,
                "address": address,
                "region": extract_region(address),
                "households": parse_int(cell(row, "세대수")),
                "drive_link": drive_link,
                "note": note,
                "replacement_plan": cell(row, "충전기교체및증설계획"),
                "cctv_vendor": cell(row, "CCTV카메라_업체명"),
                "parking_vendor": cell(row, "주차관제_업체명"),
                "is_test": is_test,
            }
        )

    # Mark duplicate counts and latest record per apartment
    latest_by_apt: dict[str, tuple[str, int]] = {}
    for rec in records:
        key = rec["apartment_key"]
        sort_key = (rec["saved_at"], rec["id"])
        if key not in latest_by_apt or sort_key > latest_by_apt[key]:
            latest_by_apt[key] = sort_key

    for rec in records:
        key = rec["apartment_key"]
        rec["duplicate_count"] = apt_counter[key]
        rec["is_latest_for_apartment"] = (rec["saved_at"], rec["id"]) == latest_by_apt[key]

    # Default sort: newest saved_at first
    records.sort(key=lambda r: (r["saved_at"], r["id"]), reverse=True)

    return {
        "meta": {
            "title": "전기차충전기 현장조사 대시보드",
            "spreadsheet_title": cfg.get("spreadsheet_title", "20261130_전기차충전기_현장조사_DB"),
            "spreadsheet_id": cfg["spreadsheet_id"],
            "spreadsheet_url": cfg["spreadsheet_url"],
            "sheet_name": cfg["sheet_name"],
            "fetch_mode": fetch_mode,
            "synced_at_kst": now_kst.strftime("%Y-%m-%d %H:%M:%S"),
            "synced_at_iso": now_kst.isoformat(),
            "next_refresh_kst": next_refresh.strftime("%Y-%m-%d %H:%M:%S"),
            "next_refresh_iso": next_refresh.isoformat(),
            "schedule_label": f"매일 오전 {refresh_hour:02d}:{refresh_minute:02d} 정각 (KST)",
            "timezone": cfg.get("timezone", "Asia/Seoul"),
            "total_records": len(records),
            "unique_apartments": len(apt_counter),
        },
        "directory": directory_summary,
        "records": records,
    }


def sync_and_save() -> dict[str, Any]:
    cfg = load_config()
    payload = build_payload(cfg)

    out_path = BASE_DIR / cfg["output_json_path"]
    out_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = out_path.with_suffix(".json.tmp")
    tmp_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp_path.replace(out_path)

    log_path = BASE_DIR / cfg.get("sync_log_path", "data/sync.log")
    log_path.parent.mkdir(parents=True, exist_ok=True)
    meta = payload["meta"]
    with log_path.open("a", encoding="utf-8") as lf:
        lf.write(
            f"[{meta['synced_at_kst']} KST] mode={meta['fetch_mode']} "
            f"records={meta['total_records']} unique_apts={meta['unique_apartments']} "
            f"next={meta['next_refresh_kst']} KST\n"
        )
    return payload


if __name__ == "__main__":
    result = sync_and_save()
    meta = result["meta"]
    print(
        f"Synced {meta['total_records']} records ({meta['unique_apartments']} unique apartments) "
        f"at {meta['synced_at_kst']} KST via {meta['fetch_mode']}. "
        f"Next scheduled refresh: {meta['next_refresh_kst']} KST."
    )
