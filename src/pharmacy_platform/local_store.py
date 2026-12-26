"""Local SQLite state store for the private generator & founder dashboard preview."""

from __future__ import annotations

import json
import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from pharmacy_platform.spreadsheet import InventoryRow
from pharmacy_platform.validators import validate_pharmacy_slug, validate_public_profile


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


class LocalGeneratorStore:
    """Manages local pharmacy drafts, versioned inventory snapshots, and audit logs."""

    def __init__(self, db_path: Path) -> None:
        self.db_path = db_path
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._init_schema()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self.db_path, timeout=10.0)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON;")
        conn.execute("PRAGMA busy_timeout = 5000;")
        conn.execute("PRAGMA journal_mode = WAL;")
        conn.execute("PRAGMA synchronous = NORMAL;")
        return conn

    def _init_schema(self) -> None:
        with self._connect() as conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS pharmacies (
                    slug TEXT PRIMARY KEY,
                    status TEXT NOT NULL DEFAULT 'draft',
                    public_profile_json TEXT NOT NULL,
                    active_version_id INTEGER NULL,
                    active_updated_at TEXT NULL,
                    created_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS inventory_versions (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    pharmacy_slug TEXT NOT NULL REFERENCES pharmacies(slug) ON DELETE CASCADE,
                    mode TEXT NOT NULL,
                    row_count INTEGER NOT NULL,
                    published_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS inventory_items (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    version_id INTEGER NOT NULL REFERENCES inventory_versions(id) ON DELETE CASCADE,
                    sku_key TEXT NOT NULL,
                    medicine_name TEXT NOT NULL,
                    strength TEXT NOT NULL,
                    manufacturer TEXT NOT NULL,
                    quantity INTEGER NOT NULL CHECK (quantity >= 0)
                );
                CREATE TABLE IF NOT EXISTS audit_logs (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    pharmacy_slug TEXT NULL,
                    action TEXT NOT NULL,
                    metadata_json TEXT NOT NULL,
                    created_at TEXT NOT NULL
                );
                """
            )

    def create_pharmacy(self, slug: str, profile: dict[str, Any]) -> None:
        slug_norm = slug.strip().lower()
        s_res = validate_pharmacy_slug(slug_norm)
        if not s_res.valid:
            raise ValueError("; ".join(s_res.errors))
        p_res = validate_public_profile(profile)
        if not p_res.valid:
            raise ValueError("; ".join(p_res.errors))

        now = _utc_now()
        clean_profile = {k: str(v).strip() for k, v in profile.items() if isinstance(v, str) and v.strip()}
        with self._connect() as conn:
            conn.execute(
                "INSERT INTO pharmacies (slug, status, public_profile_json, created_at) VALUES (?, 'draft', ?, ?)",
                (slug_norm, json.dumps(clean_profile), now),
            )
            conn.execute(
                "INSERT INTO audit_logs (pharmacy_slug, action, metadata_json, created_at) VALUES (?, 'pharmacy.create', '{}', ?)",
                (slug_norm, now),
            )

    def list_pharmacies(self) -> list[dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT slug, status, public_profile_json, active_version_id, active_updated_at, created_at "
                "FROM pharmacies ORDER BY created_at DESC"
            ).fetchall()
        out = []
        for r in rows:
            out.append(
                {
                    "slug": r["slug"],
                    "status": r["status"],
                    "profile": json.loads(r["public_profile_json"]),
                    "active_version_id": r["active_version_id"],
                    "active_updated_at": r["active_updated_at"],
                    "created_at": r["created_at"],
                }
            )
        return out

    def get_pharmacy(self, slug: str) -> dict[str, Any] | None:
        with self._connect() as conn:
            r = conn.execute(
                "SELECT slug, status, public_profile_json, active_version_id, active_updated_at, created_at "
                "FROM pharmacies WHERE slug = ?",
                (slug.strip().lower(),),
            ).fetchone()
        if not r:
            return None
        return {
            "slug": r["slug"],
            "status": r["status"],
            "profile": json.loads(r["public_profile_json"]),
            "active_version_id": r["active_version_id"],
            "active_updated_at": r["active_updated_at"],
            "created_at": r["created_at"],
        }

    def get_active_inventory(self, slug: str) -> list[InventoryRow]:
        with self._connect() as conn:
            ph = conn.execute(
                "SELECT active_version_id FROM pharmacies WHERE slug = ?",
                (slug.strip().lower(),),
            ).fetchone()
            if not ph or ph["active_version_id"] is None:
                return []
            items = conn.execute(
                "SELECT sku_key, medicine_name, strength, manufacturer, quantity "
                "FROM inventory_items WHERE version_id = ?",
                (ph["active_version_id"],),
            ).fetchall()
        return [
            InventoryRow(
                sku_key=i["sku_key"],
                medicine_name=i["medicine_name"],
                strength=i["strength"],
                manufacturer=i["manufacturer"],
                quantity=i["quantity"],
            )
            for i in items
        ]

    def publish_inventory_atomic(
        self,
        slug: str,
        rows: list[InventoryRow],
        *,
        mode: str,
    ) -> int:
        """Atomically publish a new inventory version without touching old versions."""
        if mode not in ("full_replacement", "incremental", "rollback"):
            raise ValueError(f"Unsupported mode: {mode!r}")
        now = _utc_now()
        slug_norm = slug.strip().lower()
        with self._connect() as conn:
            ph = conn.execute(
                "SELECT slug FROM pharmacies WHERE slug = ?",
                (slug_norm,),
            ).fetchone()
            if not ph:
                raise KeyError(f"Pharmacy not found: {slug_norm}")

            cur = conn.execute(
                "INSERT INTO inventory_versions (pharmacy_slug, mode, row_count, published_at) VALUES (?, ?, ?, ?)",
                (slug_norm, mode, len(rows), now),
            )
            version_id = int(cur.lastrowid)
            conn.executemany(
                "INSERT INTO inventory_items (version_id, sku_key, medicine_name, strength, manufacturer, quantity) "
                "VALUES (?, ?, ?, ?, ?, ?)",
                [
                    (version_id, r.sku_key, r.medicine_name, r.strength, r.manufacturer, r.quantity)
                    for r in rows
                ],
            )
            conn.execute(
                "UPDATE pharmacies SET active_version_id = ?, active_updated_at = ?, status = 'active' WHERE slug = ?",
                (version_id, now, slug_norm),
            )
            conn.execute(
                "INSERT INTO audit_logs (pharmacy_slug, action, metadata_json, created_at) VALUES (?, ?, ?, ?)",
                (slug_norm, f"inventory.{mode}", json.dumps({"version_id": version_id, "row_count": len(rows)}), now),
            )
            return version_id

    def rollback_to_version(self, slug: str, version_id: int) -> None:
        now = _utc_now()
        slug_norm = slug.strip().lower()
        with self._connect() as conn:
            ver = conn.execute(
                "SELECT id, row_count FROM inventory_versions WHERE id = ? AND pharmacy_slug = ?",
                (version_id, slug_norm),
            ).fetchone()
            if not ver:
                raise KeyError(f"Version {version_id} not found for {slug_norm}")
            conn.execute(
                "UPDATE pharmacies SET active_version_id = ?, active_updated_at = ? WHERE slug = ?",
                (version_id, now, slug_norm),
            )
            conn.execute(
                "INSERT INTO audit_logs (pharmacy_slug, action, metadata_json, created_at) VALUES (?, 'inventory.rollback', ?, ?)",
                (slug_norm, json.dumps({"version_id": version_id, "row_count": ver["row_count"]}), now),
            )

    def list_versions(self, slug: str) -> list[dict[str, Any]]:
        with self._connect() as conn:
            ph = conn.execute(
                "SELECT active_version_id FROM pharmacies WHERE slug = ?",
                (slug.strip().lower(),),
            ).fetchone()
            if not ph:
                return []
            active_id = ph["active_version_id"]
            rows = conn.execute(
                "SELECT id, mode, row_count, published_at FROM inventory_versions "
                "WHERE pharmacy_slug = ? ORDER BY id DESC LIMIT 25",
                (slug.strip().lower(),),
            ).fetchall()
        return [
            {
                "id": r["id"],
                "mode": r["mode"],
                "row_count": r["row_count"],
                "published_at": r["published_at"],
                "is_active": r["id"] == active_id,
            }
            for r in rows
        ]

    def set_pharmacy_status(self, slug: str, status: str) -> None:
        if status not in ("draft", "active", "suspended"):
            raise ValueError(f"Unsupported pharmacy status: {status!r}")
        now = _utc_now()
        slug_norm = slug.strip().lower()
        with self._connect() as conn:
            cur = conn.execute(
                "UPDATE pharmacies SET status = ? WHERE slug = ?",
                (status, slug_norm),
            )
            if cur.rowcount == 0:
                raise KeyError(f"Pharmacy not found: {slug_norm}")
            conn.execute(
                "INSERT INTO audit_logs (pharmacy_slug, action, metadata_json, created_at) VALUES (?, ?, ?, ?)",
                (slug_norm, f"pharmacy.{status}", "{}", now),
            )

    def delete_pharmacy(self, slug: str, confirm_slug: str) -> None:
        """Permanently delete a pharmacy record and its inventory; requires exact slug confirmation."""
        slug_norm = slug.strip().lower()
        if confirm_slug.strip().lower() != slug_norm:
            raise ValueError("Confirmation slug does not match; deletion aborted.")
        now = _utc_now()
        with self._connect() as conn:
            cur = conn.execute("DELETE FROM pharmacies WHERE slug = ?", (slug_norm,))
            if cur.rowcount == 0:
                raise KeyError(f"Pharmacy not found: {slug_norm}")
            conn.execute(
                "INSERT INTO audit_logs (pharmacy_slug, action, metadata_json, created_at) VALUES (?, 'pharmacy.delete', '{}', ?)",
                (slug_norm, now),
            )

    def recent_audit(self, limit: int = 50) -> list[dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT pharmacy_slug, action, metadata_json, created_at FROM audit_logs ORDER BY id DESC LIMIT ?",
                (limit,),
            ).fetchall()
        return [
            {
                "pharmacy_slug": r["pharmacy_slug"],
                "action": r["action"],
                "metadata": json.loads(r["metadata_json"]),
                "created_at": r["created_at"],
            }
            for r in rows
        ]
