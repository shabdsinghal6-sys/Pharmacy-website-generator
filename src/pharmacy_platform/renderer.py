"""XSS-safe static public pharmacy website renderer (Phase 6)."""

from __future__ import annotations

import html
import json
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from pharmacy_platform.spreadsheet import InventoryRow
from pharmacy_platform.validators import validate_pharmacy_slug, validate_public_profile

DEFAULT_VISIBLE_FIELDS: tuple[str, ...] = (
    "pharmacy_name",
    "address",
    "drug_licence_number",
    "licence_holder_name",
    "pharmacist_name",
    "pharmacist_reg_number",
    "pharmacist_qualification",
    "pharmacist_duty_hours",
)

FIELD_LABELS: dict[str, str] = {
    "address": "Address",
    "drug_licence_number": "Drug Licence Details",
    "licence_holder_name": "Licence Holder",
    "pharmacist_name": "Registered Pharmacist",
    "pharmacist_reg_number": "Pharmacist Registration No.",
    "pharmacist_qualification": "Pharmacist Qualification",
    "pharmacist_duty_hours": "Duty Hours",
}

PUBLIC_META_CSP = (
    "default-src 'none'; "
    "style-src 'self'; "
    "script-src 'self'; "
    "img-src 'self' data:; "
    "base-uri 'none'; "
    "form-action 'none'"
)

PUBLIC_CSP = PUBLIC_META_CSP + "; frame-ancestors 'none'"

CLOUDFLARE_HEADERS = f"""/*
  Content-Security-Policy: {PUBLIC_CSP}
  X-Content-Type-Options: nosniff
  X-Frame-Options: DENY
  Referrer-Policy: no-referrer
  Permissions-Policy: camera=(), microphone=(), geolocation=()
  Strict-Transport-Security: max-age=31536000; includeSubDomains
"""

PUBLIC_CSS = """:root {
  --bg: #f6f8fb;
  --card: #ffffff;
  --ink: #12202e;
  --muted: #526274;
  --accent: #0f6e56;
  --accent-soft: #e6f4f0;
  --border: #dce4ec;
}
* { box-sizing: border-box; }
body {
  margin: 0;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  background: linear-gradient(180deg, #e8f2ef 0, var(--bg) 380px);
  color: var(--ink);
  line-height: 1.5;
}
.container { max-width: 1080px; margin: 0 auto; padding: clamp(1rem, 4vw, 2.5rem); }
header.hero {
  background: var(--card);
  border: 1px solid var(--border);
  border-radius: 20px;
  border-top: 5px solid var(--accent);
  padding: clamp(1.25rem, 4vw, 2rem);
  box-shadow: 0 16px 44px #12202e0b;
  margin-bottom: 1rem;
}
header.hero h1 { margin: 0 0 0.35rem; font-size: clamp(1.75rem, 4vw, 2.7rem); letter-spacing: -.035em; }
.hero-top { display: flex; justify-content: space-between; gap: 1rem; flex-wrap: wrap; align-items: flex-start; }
.badge {
  display: inline-block;
  font-size: 0.78rem;
  background: var(--accent-soft);
  color: var(--accent);
  padding: 0.2rem 0.6rem;
  border-radius: 999px;
  font-weight: 600;
}
.meta-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 0.75rem;
  margin-top: 1rem;
}
.meta-item {
  border-top: 1px solid var(--border);
  padding-top: 0.5rem;
}
.meta-label { font-size: 0.76rem; color: var(--muted); text-transform: uppercase; letter-spacing: 0.04em; }
.meta-value { font-weight: 500; word-break: break-word; }
.photo-box img {
  width: 96px;
  height: 96px;
  object-fit: cover;
  border-radius: 10px;
  border: 1px solid var(--border);
}
.card {
  background: var(--card);
  border: 1px solid var(--border);
  border-radius: 20px;
  padding: clamp(1rem, 3vw, 1.75rem);
  box-shadow: 0 12px 34px #12202e09;
}
.toolbar {
  display: flex;
  flex-wrap: wrap;
  gap: 0.75rem;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 0.75rem;
}
#search {
  width: 100%;
  max-width: 100%;
  padding: 0.8rem 1rem;
  border: 1px solid var(--border);
  border-radius: 8px;
  font-size: 0.95rem;
}
.table-wrap { overflow-x: auto; }
table { min-width: 540px; width: 100%; border-collapse: collapse; font-size: 0.92rem; }
th, td { text-align: left; padding: 0.85rem 0.65rem; border-bottom: 1px solid var(--border); }
th { font-size: 0.8rem; color: var(--muted); text-transform: uppercase; letter-spacing: 0.03em; }
tbody tr:nth-child(even) { background: #f8faf9; }
#search:focus-visible { outline: 3px solid #70b8a2; outline-offset: 2px; }
.toolbar h2 { margin: 0; font-size:1.25rem; }
.search-label { display:block; font-size:.85rem; font-weight:600; margin-bottom:.35rem; }
.search-field { flex:1 1 100%; }
.sr-only { position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap; }
td.qty { font-variant-numeric: tabular-nums; font-weight: 600; }
.empty { color: var(--muted); padding: 1rem 0; text-align: center; }
footer {
  margin-top: 1.25rem;
  font-size: 0.8rem;
  color: var(--muted);
  text-align: center;
}
@media print {
  body { background: #fff; }
  .toolbar, footer { display: none; }
  .card, header.hero { border: none; padding: 0.5rem 0; }
}
"""

PUBLIC_JS = """(function () {
  "use strict";
  const dataEl = document.getElementById("inventory-data");
  const tbody = document.getElementById("inventory-body");
  const countEl = document.getElementById("result-count");
  const searchEl = document.getElementById("search");
  if (!dataEl || !tbody || !countEl || !searchEl) return;

  let items = [];
  try {
    items = JSON.parse(dataEl.textContent || "[]");
  } catch (_err) {
    items = [];
  }

  function render(query) {
    const q = (query || "").trim().toLowerCase();
    const filtered = q
      ? items.filter((it) =>
          String(it.medicine_name || "").toLowerCase().includes(q) ||
          String(it.strength || "").toLowerCase().includes(q) ||
          String(it.manufacturer || "").toLowerCase().includes(q)
        )
      : items;

    tbody.textContent = "";
    countEl.textContent = filtered.length + " item(s)";

    if (filtered.length === 0) {
      const tr = document.createElement("tr");
      const td = document.createElement("td");
      td.colSpan = 4;
      td.className = "empty";
      td.textContent = items.length === 0 ? "No inventory published yet." : "No matching medicines found.";
      tr.appendChild(td);
      tbody.appendChild(tr);
      return;
    }

    for (const it of filtered) {
      const tr = document.createElement("tr");
      for (const [key, cls] of [
        ["medicine_name", ""],
        ["strength", ""],
        ["manufacturer", ""],
        ["quantity", "qty"],
      ]) {
        const td = document.createElement("td");
        if (cls) td.className = cls;
        td.textContent = String(it[key] ?? "");
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    }
  }

  searchEl.addEventListener("input", function () {
    render(searchEl.value);
  });
  render("");
})();
"""


def _safe_json_for_script(obj: Any) -> str:
    """Serialize JSON safely for embedding inside a <script type='application/json'> block."""
    raw = json.dumps(obj, ensure_ascii=True, separators=(",", ":"))
    return (
        raw.replace("<", "\\u003c")
        .replace(">", "\\u003e")
        .replace("&", "\\u0026")
        .replace("\u2028", "\\u2028")
        .replace("\u2029", "\\u2029")
    )


@dataclass(frozen=True)
class RenderedSite:
    slug: str
    index_html: str
    styles_css: str
    app_js: str
    headers_file: str


def render_pharmacy_site(
    *,
    slug: str,
    profile: dict[str, Any],
    inventory: list[InventoryRow],
    updated_at: str | None,
    visible_fields: tuple[str, ...] = DEFAULT_VISIBLE_FIELDS,
    photo_filename: str | None = None,
) -> RenderedSite:
    """Render an escaped, CSP-hardened static pharmacy website bundle."""
    slug_check = validate_pharmacy_slug(slug)
    if not slug_check.valid:
        raise ValueError("; ".join(slug_check.errors))
    prof_check = validate_public_profile(profile)
    if not prof_check.valid:
        raise ValueError("; ".join(prof_check.errors))

    name = html.escape(str(profile.get("pharmacy_name", "")).strip(), quote=True)
    updated_label = html.escape(updated_at or "Not yet published", quote=True)

    meta_items: list[str] = []
    for key in visible_fields:
        if key == "pharmacy_name":
            continue
        label = FIELD_LABELS.get(key)
        value = str(profile.get(key) or "").strip()
        if label and value:
            meta_items.append(
                f'<div class="meta-item">'
                f'<div class="meta-label">{html.escape(label, quote=True)}</div>'
                f'<div class="meta-value">{html.escape(value, quote=True)}</div>'
                f"</div>"
            )

    photo_html = ""
    if photo_filename and "/" not in photo_filename and "\\" not in photo_filename and ".." not in photo_filename:
        safe_photo = html.escape(photo_filename, quote=True)
        photo_html = f'<div class="photo-box"><img src="{safe_photo}" alt="Registered pharmacist photo"></div>'

    inv_payload = [
        {
            "medicine_name": r.medicine_name,
            "strength": r.strength,
            "manufacturer": r.manufacturer,
            "quantity": r.quantity,
        }
        for r in sorted(inventory, key=lambda x: (x.medicine_name.lower(), x.strength.lower(), x.manufacturer.lower()))
    ]
    safe_json = _safe_json_for_script(inv_payload)
    stock_rows = "".join(
        "<tr>" + "".join(
            '<td class="qty">' + html.escape(str(item[key])) + "</td>"
            if key == "quantity" else "<td>" + html.escape(str(item[key])) + "</td>"
            for key in ("medicine_name", "strength", "manufacturer", "quantity")
        ) + "</tr>"
        for item in inv_payload
    ) or '<tr><td colspan="4">No inventory published yet.</td></tr>'

    index_html = f"""<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="{PUBLIC_META_CSP}">
  <title>{name} — Public Information &amp; Medicine Stock</title>
  <link rel="stylesheet" href="styles.css">
</head>
<body>
  <main class="container">
    <header class="hero">
      <div class="hero-top">
        <div>
          <h1>{name}</h1>
          <span class="badge">Last Inventory Update: {updated_label}</span>
        </div>
        {photo_html}
      </div>
      <div class="meta-grid">
        {"".join(meta_items)}
      </div>
    </header>

    <section class="card" aria-label="Medicine Stock">
      <div class="toolbar">
        <h2>Medicine stock</h2>
        <span id="result-count" class="badge" aria-live="polite">{len(inv_payload)} item(s)</span>
        <div class="search-field"><label class="search-label" for="search">Search medicine, strength, or manufacturer</label>
        <input id="search" type="search" placeholder="e.g. Paracetamol" autocomplete="off"></div>
      </div>
      <div class="table-wrap">
        <table>
          <caption class="sr-only">Published medicine stock</caption>
          <thead>
            <tr>
              <th>Medicine</th>
              <th>Strength</th>
              <th>Manufacturer</th>
              <th>Qty</th>
            </tr>
          </thead>
          <tbody id="inventory-body">{stock_rows}</tbody>
        </table>
      </div>
    </section>

    <footer>
      Public read-only pharmacy listing. Stock levels reflect the latest published update.
    </footer>
  </main>
  <script id="inventory-data" type="application/json">{safe_json}</script>
  <script src="app.js" defer></script>
</body>
</html>
"""
    return RenderedSite(
        slug=slug.strip().lower(),
        index_html=index_html,
        styles_css=PUBLIC_CSS,
        app_js=PUBLIC_JS,
        headers_file=CLOUDFLARE_HEADERS,
    )


def export_site_bundle(site: RenderedSite, dist_root: Path) -> Path:
    """Write a rendered static site bundle strictly inside dist_root/<slug>."""
    dist_resolved = dist_root.resolve()
    out_dir = (dist_resolved / site.slug).resolve()
    try:
        out_dir.relative_to(dist_resolved)
    except ValueError as exc:
        raise ValueError("Unsafe export path blocked") from exc

    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "index.html").write_text(site.index_html, encoding="utf-8")
    (out_dir / "styles.css").write_text(site.styles_css, encoding="utf-8")
    (out_dir / "app.js").write_text(site.app_js, encoding="utf-8")
    (out_dir / "_headers").write_text(site.headers_file, encoding="utf-8")
    return out_dir
