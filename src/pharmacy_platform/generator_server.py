"""Private loopback-only web server for local pharmacy website generation & preview."""

from __future__ import annotations

import base64
import html
import json
import secrets
import sqlite3
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

from pharmacy_platform.local_store import LocalGeneratorStore
from pharmacy_platform.renderer import export_site_bundle, render_pharmacy_site
from pharmacy_platform.spreadsheet import (
    SpreadsheetSecurityError,
    compute_inventory_diff,
    parse_and_validate_inventory,
)

LOOPBACK_HOSTS = frozenset({"127.0.0.1", "localhost"})


def _dashboard_html(csrf_token: str, pharmacies: list[dict[str, Any]], audit: list[dict[str, Any]]) -> str:
    rows_html = []
    for p in pharmacies:
        slug = html.escape(p["slug"], quote=True)
        name = html.escape(str(p["profile"].get("pharmacy_name", "")), quote=True)
        status = html.escape(p["status"], quote=True)
        updated = html.escape(str(p["active_updated_at"] or "Never"), quote=True)
        rows_html.append(
            f"<tr><td><code>{slug}</code></td><td>{name}</td><td>{status}</td>"
            f"<td>{updated}</td><td><a href=\"/preview/{slug}/\" target=\"_blank\" rel=\"noopener\">Preview</a></td></tr>"
        )
    audit_html = [
        f"<li><code>{html.escape(a['created_at'])}</code> — "
        f"<strong>{html.escape(a['action'])}</strong> "
        f"({html.escape(str(a['pharmacy_slug'] or 'global'))})</li>"
        for a in audit[:10]
    ]
    return f"""<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Private Pharmacy Website Generator (Local Only)</title>
</head>
<body data-csrf="{html.escape(csrf_token, quote=True)}" style="font-family:system-ui,sans-serif;max-width:960px;margin:2rem auto;padding:0 1rem;">
  <h1>Private Pharmacy Website Generator</h1>
  <p>Bound strictly to <code>127.0.0.1</code>. Provisional disclosures only; not legal compliance advice.</p>
  <h2>Registered Pharmacies ({len(pharmacies)})</h2>
  <table border="1" cellpadding="6" cellspacing="0" style="width:100%;border-collapse:collapse;">
    <thead><tr><th>Slug</th><th>Name</th><th>Status</th><th>Last Update</th><th>Action</th></tr></thead>
    <tbody>{"".join(rows_html) or '<tr><td colspan="5">No pharmacies registered yet.</td></tr>'}</tbody>
  </table>
  <h2>Recent Audit Log</h2>
  <ul>{"".join(audit_html) or "<li>No events yet.</li>"}</ul>
</body>
</html>
"""


def create_generator_server(
    *,
    host: str = "127.0.0.1",
    port: int = 8765,
    db_path: Path,
    dist_root: Path,
) -> tuple[ThreadingHTTPServer, str]:
    """Create a loopback-only HTTP server enforcing CSRF and strict security headers."""
    if host not in LOOPBACK_HOSTS:
        raise ValueError(f"Private generator must bind only to loopback, refusing host={host!r}")

    store = LocalGeneratorStore(db_path)
    csrf_token = secrets.token_urlsafe(24)

    class Handler(BaseHTTPRequestHandler):
        def _send(self, code: int, body: bytes, content_type: str) -> None:
            self.send_response(code)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("X-Frame-Options", "DENY")
            self.send_header("Referrer-Policy", "no-referrer")
            self.send_header(
                "Content-Security-Policy",
                "default-src 'none'; style-src 'self' 'unsafe-inline'; script-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'",
            )
            self.end_headers()
            self.wfile.write(body)

        def _send_json(self, code: int, payload: dict[str, Any]) -> None:
            self._send(code, json.dumps(payload).encode("utf-8"), "application/json; charset=utf-8")

        def _read_json(self) -> dict[str, Any] | None:
            token = self.headers.get("X-CSRF-Token", "")
            if not secrets.compare_digest(token, csrf_token):
                self._send_json(403, {"error": "Invalid or missing CSRF token"})
                return None
            length = int(self.headers.get("Content-Length") or "0")
            if length <= 0 or length > 8 * 1024 * 1024:
                self._send_json(400, {"error": "Invalid request payload size"})
                return None
            try:
                data = json.loads(self.rfile.read(length).decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError):
                self._send_json(400, {"error": "Malformed JSON payload"})
                return None
            if not isinstance(data, dict):
                self._send_json(400, {"error": "Expected JSON object"})
                return None
            return data

        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
            return  # Keep server output clean; state changes are logged in audit_logs

        def do_GET(self) -> None:  # noqa: N802
            path = urlparse(self.path).path
            if path == "/":
                page = _dashboard_html(csrf_token, store.list_pharmacies(), store.recent_audit())
                self._send(200, page.encode("utf-8"), "text/html; charset=utf-8")
                return
            if path == "/api/audit":
                self._send_json(200, {"events": store.recent_audit()})
                return
            if path == "/api/pharmacies":
                self._send_json(200, {"pharmacies": store.list_pharmacies()})
                return
            if path.startswith("/preview/"):
                parts = path.strip("/").split("/")
                if len(parts) < 2:
                    self._send_json(404, {"error": "Not found"})
                    return
                slug = parts[1]
                asset = parts[2] if len(parts) >= 3 else "index.html"
                ph = store.get_pharmacy(slug)
                if not ph:
                    self._send_json(404, {"error": "Pharmacy not found"})
                    return
                site = render_pharmacy_site(
                    slug=ph["slug"],
                    profile=ph["profile"],
                    inventory=store.get_active_inventory(ph["slug"]),
                    updated_at=ph["active_updated_at"],
                )
                if asset in ("", "index.html"):
                    self._send(200, site.index_html.encode("utf-8"), "text/html; charset=utf-8")
                elif asset == "styles.css":
                    self._send(200, site.styles_css.encode("utf-8"), "text/css; charset=utf-8")
                elif asset == "app.js":
                    self._send(200, site.app_js.encode("utf-8"), "application/javascript; charset=utf-8")
                else:
                    self._send_json(404, {"error": "Asset not found"})
                return
            self._send_json(404, {"error": "Not found"})

        def do_POST(self) -> None:  # noqa: N802
            path = urlparse(self.path).path
            if path == "/api/pharmacies":
                payload = self._read_json()
                if payload is None:
                    return
                try:
                    store.create_pharmacy(str(payload.get("slug", "")), payload.get("profile") or {})
                except (ValueError, sqlite3.IntegrityError) as exc:
                    self._send_json(400, {"error": str(exc)})
                    return
                self._send_json(201, {"ok": True, "slug": str(payload["slug"]).strip().lower()})
                return

            parts = path.strip("/").split("/")
            if len(parts) == 4 and parts[0] == "api" and parts[1] == "pharmacies" and parts[3] == "inventory":
                slug = parts[2]
                payload = self._read_json()
                if payload is None:
                    return
                if not store.get_pharmacy(slug):
                    self._send_json(404, {"error": "Pharmacy not found"})
                    return
                mode = str(payload.get("mode", "incremental"))
                confirm_mass = bool(payload.get("confirm_mass_deletion", False))
                try:
                    raw_bytes = base64.b64decode(str(payload.get("content_b64", "")), validate=True)
                    parsed = parse_and_validate_inventory(
                        filename=str(payload.get("filename", "")),
                        data=raw_bytes,
                        column_mapping=payload.get("column_mapping"),
                    )
                except (ValueError, SpreadsheetSecurityError) as exc:
                    self._send_json(400, {"error": str(exc)})
                    return
                if not parsed.is_valid:
                    self._send_json(
                        422,
                        {
                            "error": "Validation failed",
                            "issues": [i.__dict__ for i in parsed.issues],
                            "duplicates": parsed.duplicates,
                        },
                    )
                    return
                existing = store.get_active_inventory(slug)
                diff = compute_inventory_diff(existing, parsed.rows, mode=mode)
                if diff.mass_deletion_warning and not confirm_mass:
                    self._send_json(
                        409,
                        {
                            "error": "Mass deletion confirmation required",
                            "removed_count": len(diff.removed),
                            "added_count": len(diff.added),
                            "modified_count": len(diff.modified),
                        },
                    )
                    return
                if mode == "incremental":
                    merged = {r.sku_key: r for r in existing}
                    for r in parsed.rows:
                        merged[r.sku_key] = r
                    final_rows = list(merged.values())
                else:
                    final_rows = parsed.rows
                version_id = store.publish_inventory_atomic(slug, final_rows, mode=mode)
                self._send_json(
                    200,
                    {
                        "ok": True,
                        "version_id": version_id,
                        "added": len(diff.added),
                        "modified": len(diff.modified),
                        "removed": len(diff.removed),
                    },
                )
                return

            if len(parts) == 4 and parts[0] == "api" and parts[1] == "pharmacies" and parts[3] == "export":
                slug = parts[2]
                payload = self._read_json()
                if payload is None:
                    return
                ph = store.get_pharmacy(slug)
                if not ph:
                    self._send_json(404, {"error": "Pharmacy not found"})
                    return
                site = render_pharmacy_site(
                    slug=ph["slug"],
                    profile=ph["profile"],
                    inventory=store.get_active_inventory(ph["slug"]),
                    updated_at=ph["active_updated_at"],
                )
                out_dir = export_site_bundle(site, dist_root)
                self._send_json(200, {"ok": True, "export_dir": str(out_dir)})
                return

            self._send_json(404, {"error": "Not found"})

    return ThreadingHTTPServer((host, port), Handler), csrf_token


def main() -> int:
    root = Path(__file__).resolve().parent.parent.parent
    server, _csrf = create_generator_server(
        host="127.0.0.1",
        port=8765,
        db_path=root / "private_data" / "generator.db",
        dist_root=root / "dist",
    )
    print("Private Pharmacy Generator running at http://127.0.0.1:8765 (Ctrl+C to stop)")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
