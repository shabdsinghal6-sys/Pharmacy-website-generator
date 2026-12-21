"""Tests for XSS-safe site renderer, local store, QR guard, and local generator server."""

from __future__ import annotations

import base64
import json
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from pathlib import Path

from pharmacy_platform.generator_server import create_generator_server
from pharmacy_platform.local_store import LocalGeneratorStore
from pharmacy_platform.qr import validate_qr_target_url
from pharmacy_platform.renderer import export_site_bundle, render_pharmacy_site
from pharmacy_platform.spreadsheet import InventoryRow


class TestRendererAndServer(unittest.TestCase):
    def test_renderer_escapes_html_and_script_breakout(self) -> None:
        site = render_pharmacy_site(
            slug="safe-pharmacy",
            profile={
                "pharmacy_name": "Sunrise & Co",
                "address": "MG Road, Lucknow",
                "pharmacist_name": "Dr. A. Verma",
            },
            inventory=[InventoryRow("x::1::y", "</script><img src=x>", "10mg", "Lab&Co", 5)],
            updated_at="2026-12-21T15:00:00+00:00",
            visible_fields=("pharmacy_name", "address"),
        )
        self.assertIn("Sunrise &amp; Co", site.index_html)
        self.assertNotIn("Dr. A. Verma", site.index_html)  # Hidden when not in visible_fields
        self.assertNotIn("</script><img", site.index_html)
        self.assertIn("\\u003c/script\\u003e", site.index_html)
        self.assertIn("script-src 'self'", site.headers_file)

        with tempfile.TemporaryDirectory() as tmp:
            out = export_site_bundle(site, Path(tmp))
            self.assertTrue((out / "index.html").is_file())
            self.assertTrue((out / "_headers").is_file())

    def test_qr_target_requires_https_by_default(self) -> None:
        self.assertEqual(
            validate_qr_target_url("https://sunrise.example.in"),
            "https://sunrise.example.in",
        )
        with self.assertRaises(ValueError):
            validate_qr_target_url("http://sunrise.example.in")
        self.assertEqual(
            validate_qr_target_url("http://127.0.0.1:8765/preview/a/", allow_http_local=True),
            "http://127.0.0.1:8765/preview/a/",
        )

    def test_local_store_atomic_publish_and_rollback(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            store = LocalGeneratorStore(Path(tmp) / "gen.db")
            store.create_pharmacy("demo-rx", {"pharmacy_name": "Demo Rx", "address": "Street 1"})
            v1 = store.publish_inventory_atomic(
                "demo-rx",
                [InventoryRow("p::500::a", "Paracetamol", "500mg", "A", 10)],
                mode="full_replacement",
            )
            store.publish_inventory_atomic(
                "demo-rx",
                [InventoryRow("p::500::a", "Paracetamol", "500mg", "A", 2)],
                mode="full_replacement",
            )
            self.assertEqual(store.get_active_inventory("demo-rx")[0].quantity, 2)
            store.rollback_to_version("demo-rx", v1)
            self.assertEqual(store.get_active_inventory("demo-rx")[0].quantity, 10)

    def test_generator_server_loopback_csrf_and_end_to_end(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(ValueError):
                create_generator_server(
                    host="0.0.0.0",
                    port=0,
                    db_path=Path(tmp) / "g.db",
                    dist_root=Path(tmp) / "dist",
                )
            server, csrf = create_generator_server(
                host="127.0.0.1",
                port=0,
                db_path=Path(tmp) / "g.db",
                dist_root=Path(tmp) / "dist",
            )
            port = server.server_address[1]
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                base = f"http://127.0.0.1:{port}"
                # Missing CSRF rejected
                req = urllib.request.Request(
                    f"{base}/api/pharmacies",
                    data=json.dumps({"slug": "abc-rx", "profile": {"pharmacy_name": "ABC", "address": "X"}}).encode(),
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                with self.assertRaises(urllib.error.HTTPError) as ctx:
                    urllib.request.urlopen(req, timeout=5)
                self.assertEqual(ctx.exception.code, 403)

                # Create pharmacy with CSRF
                req2 = urllib.request.Request(
                    f"{base}/api/pharmacies",
                    data=json.dumps({"slug": "abc-rx", "profile": {"pharmacy_name": "ABC Rx", "address": "Road 1"}}).encode(),
                    headers={"Content-Type": "application/json", "X-CSRF-Token": csrf},
                    method="POST",
                )
                with urllib.request.urlopen(req2, timeout=5) as resp:
                    self.assertEqual(resp.status, 201)

                # Upload CSV inventory
                csv_b64 = base64.b64encode(
                    b"medicine_name,strength,manufacturer,quantity\nCetirizine,10mg,Beta,30\n"
                ).decode("ascii")
                req3 = urllib.request.Request(
                    f"{base}/api/pharmacies/abc-rx/inventory",
                    data=json.dumps({"filename": "s.csv", "content_b64": csv_b64, "mode": "full_replacement"}).encode(),
                    headers={"Content-Type": "application/json", "X-CSRF-Token": csrf},
                    method="POST",
                )
                with urllib.request.urlopen(req3, timeout=5) as resp:
                    self.assertEqual(resp.status, 200)

                # Preview rendered HTML
                with urllib.request.urlopen(f"{base}/preview/abc-rx/", timeout=5) as resp:
                    body = resp.read().decode("utf-8")
                    self.assertIn("ABC Rx", body)
                    self.assertIn("Cetirizine", body)
                    self.assertIn("Content-Security-Policy", resp.headers)

                # Export bundle
                req4 = urllib.request.Request(
                    f"{base}/api/pharmacies/abc-rx/export",
                    data=b"{}",
                    headers={"Content-Type": "application/json", "X-CSRF-Token": csrf},
                    method="POST",
                )
                with urllib.request.urlopen(req4, timeout=5) as resp:
                    self.assertEqual(resp.status, 200)
                self.assertTrue((Path(tmp) / "dist" / "abc-rx" / "index.html").is_file())
            finally:
                server.shutdown()
                server.server_close()


if __name__ == "__main__":
    unittest.main()
