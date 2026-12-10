#!/usr/bin/env python3
"""
Standalone Web Dashboard Server with built-in 08:00:00 KST daily auto-refresh scheduler.
Uses Python 3.12 standard library only — zero external packages required.
"""

from __future__ import annotations

import json
import os
import signal
import sys
import threading
from datetime import datetime
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

from sync_data import BASE_DIR, compute_next_refresh_kst, load_config, sync_and_save

PUBLIC_DIR = BASE_DIR / "docs"
DATA_LOCK = threading.Lock()
STOP_EVENT = threading.Event()
LAST_ERROR: str | None = None


def run_sync(trigger: str = "scheduled") -> tuple[bool, dict[str, Any] | str]:
    global LAST_ERROR
    with DATA_LOCK:
        try:
            payload = sync_and_save()
            LAST_ERROR = None
            meta = payload["meta"]
            print(
                f"[{meta['synced_at_kst']} KST] ({trigger}) Synced "
                f"{meta['total_records']} records / {meta['unique_apartments']} unique apartments.",
                flush=True,
            )
            return True, payload
        except Exception as exc:
            LAST_ERROR = str(exc)
            print(f"[SYNC ERROR] ({trigger}) {exc}", file=sys.stderr, flush=True)
            return False, str(exc)


def scheduler_loop(cfg: dict[str, Any]) -> None:
    tz = ZoneInfo(cfg.get("timezone", "Asia/Seoul"))
    refresh_hour = int(cfg.get("refresh_hour", 8))
    refresh_minute = int(cfg.get("refresh_minute", 0))

    while not STOP_EVENT.is_set():
        now_kst = datetime.now(tz)
        next_run = compute_next_refresh_kst(now_kst, refresh_hour, refresh_minute)
        wait_seconds = max(1.0, (next_run - now_kst).total_seconds())
        print(
            f"[SCHEDULER] Next automatic refresh scheduled at "
            f"{next_run.strftime('%Y-%m-%d %H:%M:%S')} KST (in {int(wait_seconds)}s).",
            flush=True,
        )
        # Wait until 08:00:00 KST or shutdown
        if STOP_EVENT.wait(timeout=wait_seconds):
            break
        run_sync(trigger="daily-08:00-kst")


class DashboardHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, directory=str(PUBLIC_DIR), **kwargs)

    def _send_json(self, status: int, body: dict[str, Any]) -> None:
        raw = json.dumps(body, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self) -> None:
        path = self.path.split("?", 1)[0]
        if path == "/api/data":
            cfg = load_config()
            data_path = BASE_DIR / cfg["output_json_path"]
            if not data_path.exists():
                ok, result = run_sync(trigger="initial-api")
                if not ok:
                    self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": result})
                    return
                payload = result
            else:
                payload = json.loads(data_path.read_text(encoding="utf-8"))

            tz = ZoneInfo(cfg.get("timezone", "Asia/Seoul"))
            next_run = compute_next_refresh_kst(
                datetime.now(tz),
                int(cfg.get("refresh_hour", 8)),
                int(cfg.get("refresh_minute", 0)),
            )
            payload["meta"]["next_refresh_kst"] = next_run.strftime("%Y-%m-%d %H:%M:%S")
            payload["meta"]["next_refresh_iso"] = next_run.isoformat()
            payload["meta"]["live_server"] = True
            payload["meta"]["last_error"] = LAST_ERROR
            self._send_json(HTTPStatus.OK, payload)
            return

        if path == "/api/health":
            cfg = load_config()
            tz = ZoneInfo(cfg.get("timezone", "Asia/Seoul"))
            now_kst = datetime.now(tz)
            next_run = compute_next_refresh_kst(
                now_kst,
                int(cfg.get("refresh_hour", 8)),
                int(cfg.get("refresh_minute", 0)),
            )
            data_path = BASE_DIR / cfg["output_json_path"]
            synced_at = None
            total_records = 0
            if data_path.exists():
                meta = json.loads(data_path.read_text(encoding="utf-8")).get("meta", {})
                synced_at = meta.get("synced_at_kst")
                total_records = meta.get("total_records", 0)
            self._send_json(
                HTTPStatus.OK,
                {
                    "status": "ok",
                    "now_kst": now_kst.strftime("%Y-%m-%d %H:%M:%S"),
                    "synced_at_kst": synced_at,
                    "next_refresh_kst": next_run.strftime("%Y-%m-%d %H:%M:%S"),
                    "total_records": total_records,
                    "last_error": LAST_ERROR,
                },
            )
            return

        super().do_GET()

    def do_POST(self) -> None:
        path = self.path.split("?", 1)[0]
        if path == "/api/refresh":
            ok, result = run_sync(trigger="manual-refresh")
            if ok and isinstance(result, dict):
                result["meta"]["live_server"] = True
                self._send_json(HTTPStatus.OK, result)
            else:
                self._send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": str(result)})
            return
        self._send_json(HTTPStatus.NOT_FOUND, {"error": "Not found"})

    def log_message(self, format: str, *args: Any) -> None:
        # Keep logs concise
        sys.stdout.write(f"[HTTP] {self.address_string()} - {format % args}\n")
        sys.stdout.flush()


def main() -> None:
    cfg = load_config()
    host = os.environ.get("HOST", cfg.get("server_host", "0.0.0.0"))
    port = int(os.environ.get("PORT", cfg.get("server_port", 8080)))

    # Initial sync if data doesn't exist yet or SYNC_ON_START=1
    data_path = BASE_DIR / cfg["output_json_path"]
    if not data_path.exists() or os.environ.get("SYNC_ON_START", "1") == "1":
        run_sync(trigger="startup")

    sched_thread = threading.Thread(target=scheduler_loop, args=(cfg,), daemon=True)
    sched_thread.start()

    server = ThreadingHTTPServer((host, port), DashboardHandler)

    def handle_sig(signum: int, _frame: Any) -> None:
        STOP_EVENT.set()
        threading.Thread(target=server.shutdown, daemon=True).start()

    signal.signal(signal.SIGINT, handle_sig)
    signal.signal(signal.SIGTERM, handle_sig)

    print(f"[SERVER] EV Survey Dashboard listening on http://{host}:{port}", flush=True)
    try:
        server.serve_forever()
    finally:
        STOP_EVENT.set()
        server.server_close()


if __name__ == "__main__":
    main()
