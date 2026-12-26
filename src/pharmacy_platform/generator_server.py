"""Private loopback-only web server for local pharmacy website generation, owner preview & founder view."""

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
    InventoryRow,
    SpreadsheetSecurityError,
    compute_inventory_diff,
    normalize_sku_key,
    parse_and_validate_inventory,
)

LOOPBACK_HOSTS = frozenset({"127.0.0.1", "localhost"})

TEMPLATE_CSV = (
    "medicine_name,strength,manufacturer,quantity\n"
    "Paracetamol,500mg,Example Pharma,100\n"
    "Cetirizine,10mg,Example Labs,50\n"
)

ADMIN_CSS = """*{box-sizing:border-box}
body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;background:linear-gradient(180deg,#e8f2ef,#f4f7fb 400px);color:#12202e;line-height:1.5}
.wrap{max-width:1200px;margin:0 auto;padding:clamp(1rem,3vw,2.5rem)}
.card{background:#fff;border:1px solid #d9e2ec;border-radius:18px;padding:clamp(1rem,3vw,1.6rem);margin-bottom:1rem;box-shadow:0 8px 28px #12202e09;overflow-x:auto}
.wrap>.card:first-child{border-top:5px solid #0f6e56}h1{margin:0 0 .25rem;font-size:clamp(1.5rem,4vw,2.25rem);letter-spacing:-.035em}
h2{margin:0 0 .75rem;font-size:1.1rem}
.muted{color:#526274;font-size:.88rem}
.badge{display:inline-block;padding:.15rem .55rem;border-radius:999px;background:#e6f4f0;color:#0f6e56;font-size:.76rem;font-weight:600}
.warn{background:#fff4e5;color:#9a4d00;border:1px solid #f5d0a9;padding:.6rem .75rem;border-radius:8px;margin:.6rem 0}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:.65rem}
label{display:flex;flex-direction:column;font-size:.8rem;color:#3d4f63;gap:.2rem}
input,select,button{font:inherit;padding:.65rem .75rem;border:1px solid #c6d2df;border-radius:9px;min-height:44px;max-width:100%}input:focus-visible,select:focus-visible,button:focus-visible,a:focus-visible{outline:3px solid #70b8a2;outline-offset:2px}
button{background:#0f6e56;color:#fff;border:none;cursor:pointer;font-weight:600}
button.secondary{background:#e9eff5;color:#12202e}
button:hover{opacity:.92}
table{width:100%;min-width:540px;border-collapse:collapse;font-size:.9rem}tbody tr:nth-child(even){background:#f7faf9}
th,td{text-align:left;padding:.8rem .6rem;border-bottom:1px solid #e5ebf1}
th{font-size:.75rem;text-transform:uppercase;color:#526274}
.actions{display:flex;gap:.45rem;flex-wrap:wrap;align-items:center}
a{color:#0f6e56;text-decoration:none;font-weight:600}
a:hover{text-decoration:underline}
.status{margin-top:.6rem;font-size:.86rem;font-weight:600}
.ok{color:#0f6e56}.err{color:#b42318}
"""

FOUNDER_JS = """(function(){
"use strict";
const csrf=document.body.dataset.csrf||"";
const form=document.getElementById("create-form");
const msg=document.getElementById("create-msg");
if(form){
  form.addEventListener("submit",async function(e){
    e.preventDefault();
    const fd=new FormData(form);
    const body={
      slug:fd.get("slug"),
      profile:{
        pharmacy_name:fd.get("pharmacy_name"),
        address:fd.get("address"),
        drug_licence_number:fd.get("drug_licence_number"),
        licence_holder_name:fd.get("licence_holder_name"),
        pharmacist_name:fd.get("pharmacist_name"),
        pharmacist_reg_number:fd.get("pharmacist_reg_number"),
        pharmacist_qualification:fd.get("pharmacist_qualification"),
        pharmacist_duty_hours:fd.get("pharmacist_duty_hours"),
        licence_valid_from:fd.get("licence_valid_from"),
        licence_valid_until:fd.get("licence_valid_until")
      }
    };
    const res=await fetch("/api/pharmacies",{method:"POST",headers:{"Content-Type":"application/json","X-CSRF-Token":csrf},body:JSON.stringify(body)});
    const data=await res.json();
    if(res.ok){location.reload();}else{msg.textContent=data.error||"Failed";msg.className="status err";}
  });
}
for(const btn of document.querySelectorAll("[data-export]")){
  btn.addEventListener("click",async function(){
    const slug=btn.getAttribute("data-export");
    const res=await fetch("/api/pharmacies/"+encodeURIComponent(slug)+"/export",{method:"POST",headers:{"Content-Type":"application/json","X-CSRF-Token":csrf},body:"{}"});
    const data=await res.json();
    alert(res.ok?("Exported to: "+data.export_dir):("Export failed: "+(data.error||res.status)));
  });
}
for(const btn of document.querySelectorAll("[data-status-slug]")){
  btn.addEventListener("click",async function(){
    const slug=btn.getAttribute("data-status-slug");
    const nextStatus=btn.getAttribute("data-next-status");
    const res=await fetch("/api/pharmacies/"+encodeURIComponent(slug)+"/status",{method:"POST",headers:{"Content-Type":"application/json","X-CSRF-Token":csrf},body:JSON.stringify({status:nextStatus})});
    if(res.ok){location.reload();}else{const d=await res.json();alert(d.error||"Status update failed");}
  });
}
for(const btn of document.querySelectorAll("[data-delete-slug]")){
  btn.addEventListener("click",async function(){
    const slug=btn.getAttribute("data-delete-slug");
    const typed=prompt("Permanent delete removes "+slug+" and all its inventory history. Type exact slug to confirm:");
    if(!typed) return;
    const res=await fetch("/api/pharmacies/"+encodeURIComponent(slug)+"/delete",{method:"POST",headers:{"Content-Type":"application/json","X-CSRF-Token":csrf},body:JSON.stringify({confirm_slug:typed})});
    if(res.ok){location.reload();}else{const d=await res.json();alert(d.error||"Delete failed");}
  });
}
})();
"""

OWNER_JS = """(function(){
"use strict";
const csrf=document.body.dataset.csrf||"";
const slug=document.body.dataset.slug||"";
const fileEl=document.getElementById("file-input");
const modeEl=document.getElementById("mode-select");
const mapName=document.getElementById("map-name");
const mapStr=document.getElementById("map-strength");
const mapMfg=document.getElementById("map-mfg");
const mapQty=document.getElementById("map-qty");
const previewBtn=document.getElementById("preview-btn");
const publishBtn=document.getElementById("publish-btn");
const confirmBox=document.getElementById("confirm-mass");
const confirmWrap=document.getElementById("confirm-wrap");
const msg=document.getElementById("upload-msg");
const previewBox=document.getElementById("diff-preview");

async function readFileB64(file){
  const buf=await file.arrayBuffer();
  const bytes=new Uint8Array(buf);
  let bin="";
  for(let i=0;i<bytes.length;i++) bin+=String.fromCharCode(bytes[i]);
  return btoa(bin);
}
function getMapping(){
  return {
    medicine_name:mapName.value.trim()||"medicine_name",
    strength:mapStr.value.trim()||"strength",
    manufacturer:mapMfg.value.trim()||"manufacturer",
    quantity:mapQty.value.trim()||"quantity"
  };
}
async function sendUpload(url, extra){
  const file=fileEl.files[0];
  if(!file){msg.textContent="Select a .csv or .xlsx file first.";msg.className="status err";return null;}
  const b64=await readFileB64(file);
  const payload=Object.assign({filename:file.name,content_b64:b64,mode:modeEl.value,column_mapping:getMapping()},extra||{});
  const res=await fetch(url,{method:"POST",headers:{"Content-Type":"application/json","X-CSRF-Token":csrf},body:JSON.stringify(payload)});
  return {ok:res.ok,status:res.status,data:await res.json()};
}
if(previewBtn){
  previewBtn.addEventListener("click",async function(){
    const out=await sendUpload("/api/pharmacies/"+encodeURIComponent(slug)+"/inventory/preview");
    if(!out) return;
    previewBox.textContent="";
    if(!out.ok){
      msg.textContent=out.data.error||"Preview failed";
      msg.className="status err";
      if(out.data.issues||out.data.duplicates){
        const ul=document.createElement("ul");
        for(const i of (out.data.issues||[])){const li=document.createElement("li");li.textContent="Row "+i.row_number+" ["+i.field+"]: "+i.message;ul.appendChild(li);}
        for(const d of (out.data.duplicates||[])){const li=document.createElement("li");li.textContent=d;ul.appendChild(li);}
        previewBox.appendChild(ul);
      }
      return;
    }
    const d=out.data;
    msg.textContent="Preview valid: +"+d.added+" added, ~"+d.modified+" modified, "+d.unchanged+" unchanged, -"+d.removed+" removed.";
    msg.className="status ok";
    confirmWrap.style.display=d.mass_deletion_warning?"block":"none";
    publishBtn.disabled=false;
  });
}
if(publishBtn){
  publishBtn.addEventListener("click",async function(){
    const out=await sendUpload("/api/pharmacies/"+encodeURIComponent(slug)+"/inventory",{confirm_mass_deletion:confirmBox.checked});
    if(!out) return;
    if(out.ok){location.reload();}else{msg.textContent=out.data.error||"Publish failed";msg.className="status err";}
  });
}
const itemForm=document.getElementById("item-form");
const itemMsg=document.getElementById("item-msg");
if(itemForm){
  itemForm.addEventListener("submit",async function(e){
    e.preventDefault();
    const fd=new FormData(itemForm);
    const body={medicine_name:fd.get("medicine_name"),strength:fd.get("strength"),manufacturer:fd.get("manufacturer"),quantity:Number(fd.get("quantity"))};
    const res=await fetch("/api/pharmacies/"+encodeURIComponent(slug)+"/item",{method:"POST",headers:{"Content-Type":"application/json","X-CSRF-Token":csrf},body:JSON.stringify(body)});
    const data=await res.json();
    if(res.ok){location.reload();}else{itemMsg.textContent=data.error||"Save failed";itemMsg.className="status err";}
  });
}
for(const btn of document.querySelectorAll("[data-rollback]")){
  btn.addEventListener("click",async function(){
    const vid=Number(btn.getAttribute("data-rollback"));
    const res=await fetch("/api/pharmacies/"+encodeURIComponent(slug)+"/rollback",{method:"POST",headers:{"Content-Type":"application/json","X-CSRF-Token":csrf},body:JSON.stringify({version_id:vid})});
    if(res.ok){location.reload();}else{const d=await res.json();alert(d.error||"Rollback failed");}
  });
}
for(const btn of document.querySelectorAll("[data-status-slug]")){
  btn.addEventListener("click",async function(){
    const slug=btn.getAttribute("data-status-slug");
    const nextStatus=btn.getAttribute("data-next-status");
    const res=await fetch("/api/pharmacies/"+encodeURIComponent(slug)+"/status",{method:"POST",headers:{"Content-Type":"application/json","X-CSRF-Token":csrf},body:JSON.stringify({status:nextStatus})});
    if(res.ok){location.reload();}else{const d=await res.json();alert(d.error||"Status update failed");}
  });
}
for(const btn of document.querySelectorAll("[data-delete-slug]")){
  btn.addEventListener("click",async function(){
    const slug=btn.getAttribute("data-delete-slug");
    const typed=prompt("Permanent delete removes "+slug+" and all its inventory history. Type exact slug to confirm:");
    if(!typed) return;
    const res=await fetch("/api/pharmacies/"+encodeURIComponent(slug)+"/delete",{method:"POST",headers:{"Content-Type":"application/json","X-CSRF-Token":csrf},body:JSON.stringify({confirm_slug:typed})});
    if(res.ok){location.reload();}else{const d=await res.json();alert(d.error||"Delete failed");}
  });
}
})();
"""


def _dashboard_html(csrf_token: str, pharmacies: list[dict[str, Any]], audit: list[dict[str, Any]]) -> str:
    rows_html = []
    for p in pharmacies:
        slug = html.escape(p["slug"], quote=True)
        name = html.escape(str(p["profile"].get("pharmacy_name", "")), quote=True)
        status = html.escape(p["status"], quote=True)
        updated = html.escape(str(p["active_updated_at"] or "Never"), quote=True)
        toggle_status = "active" if p["status"] == "suspended" else "suspended"
        toggle_label = "Reactivate" if p["status"] == "suspended" else "Suspend"
        rows_html.append(
            f"<tr><td><code>{slug}</code></td><td>{name}</td><td><span class=\"badge\">{status}</span></td>"
            f"<td>{updated}</td><td class=\"actions\">"
            f"<a href=\"/preview/{slug}/\" target=\"_blank\" rel=\"noopener\">Preview Site</a>"
            f"<a href=\"/owner/{slug}/\">Owner Dashboard</a>"
            f"<button type=\"button\" class=\"secondary\" data-export=\"{slug}\">Export</button>"
            f"<button type=\"button\" class=\"secondary\" data-status-slug=\"{slug}\" data-next-status=\"{toggle_status}\">{toggle_label}</button>"
            f"<button type=\"button\" class=\"secondary\" data-delete-slug=\"{slug}\">Delete</button>"
            f"</td></tr>"
        )
    audit_html = [
        f"<li><code>{html.escape(a['created_at'])}</code> — "
        f"<strong>{html.escape(a['action'])}</strong> "
        f"({html.escape(str(a['pharmacy_slug'] or 'global'))})</li>"
        for a in audit[:12]
    ]
    return f"""<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Private Pharmacy Generator — Founder View</title>
  <link rel="stylesheet" href="/assets/admin.css">
</head>
<body data-csrf="{html.escape(csrf_token, quote=True)}">
  <main class="wrap">
    <div class="card">
      <h1>Private Pharmacy Website Generator</h1>
      <p class="muted">Local-only founder control panel (<code>127.0.0.1</code>). Public disclosures are provisional until official UP notification verification.</p>
    </div>

    <div class="card">
      <h2>Register New Pharmacy</h2>
      <form id="create-form">
        <div class="grid">
          <label>URL Slug (lowercase) <input name="slug" required placeholder="e.g. sunrise-medical"></label>
          <label>Pharmacy Name <input name="pharmacy_name" required placeholder="Sunrise Medical Hall"></label>
          <label>Address <input name="address" required placeholder="MG Road, Lucknow"></label>
          <label>Drug Licence No. <input name="drug_licence_number" placeholder="UP-LKO-2026-0001"></label>
          <label>Licence Holder <input name="licence_holder_name" placeholder="Holder Name"></label>
          <label>Registered Pharmacist <input name="pharmacist_name" placeholder="Pharmacist Name"></label>
          <label>Pharmacist Reg No. <input name="pharmacist_reg_number" placeholder="UPPC-00000"></label>
          <label>Pharmacist Qualification <input name="pharmacist_qualification" placeholder="e.g. D.Pharm"></label>
          <label>Pharmacist Duty Hours <input name="pharmacist_duty_hours" placeholder="e.g. 9 AM – 5 PM"></label>
          <label>Licence Valid From <input name="licence_valid_from" type="date"></label>
          <label>Licence Valid Until <input name="licence_valid_until" type="date"></label>
        </div>
        <div class="actions" style="margin-top:.75rem">
          <button type="submit">Create Pharmacy</button>
          <a href="/api/template.csv" download="inventory_template.csv">Download Inventory CSV Template</a>
        </div>
        <div id="create-msg" class="status"></div>
      </form>
    </div>

    <div class="card">
      <h2>Registered Pharmacies ({len(pharmacies)})</h2>
      <table>
        <thead><tr><th>Slug</th><th>Name</th><th>Status</th><th>Last Update</th><th>Actions</th></tr></thead>
        <tbody>{"".join(rows_html) or '<tr><td colspan="5">No pharmacies registered yet.</td></tr>'}</tbody>
      </table>
    </div>

    <div class="card">
      <h2>Recent Audit Log</h2>
      <ul>{"".join(audit_html) or "<li>No events yet.</li>"}</ul>
    </div>
  </main>
  <script src="/assets/founder.js" defer></script>
</body>
</html>
"""


def _owner_html(
    csrf_token: str,
    ph: dict[str, Any],
    items: list[InventoryRow],
    versions: list[dict[str, Any]],
) -> str:
    slug = html.escape(ph["slug"], quote=True)
    name = html.escape(str(ph["profile"].get("pharmacy_name", "")), quote=True)
    inv_rows = "".join(
        f"<tr><td>{html.escape(r.medicine_name)}</td><td>{html.escape(r.strength)}</td>"
        f"<td>{html.escape(r.manufacturer)}</td><td>{r.quantity}</td></tr>"
        for r in sorted(items, key=lambda x: x.medicine_name.lower())
    )
    ver_row_list: list[str] = []
    for v in versions:
        vid = int(v["id"])
        if v["is_active"]:
            action_cell = '<span class="badge">Active</span>'
        else:
            action_cell = f'<button type="button" class="secondary" data-rollback="{vid}">Restore</button>'
        ver_row_list.append(
            f"<tr><td>#{vid}</td><td>{html.escape(v['mode'])}</td><td>{v['row_count']}</td>"
            f"<td>{html.escape(v['published_at'])}</td><td>{action_cell}</td></tr>"
        )
    ver_rows = "".join(ver_row_list)
    return f"""<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Owner Dashboard — {name}</title>
  <link rel="stylesheet" href="/assets/admin.css">
</head>
<body data-csrf="{html.escape(csrf_token, quote=True)}" data-slug="{slug}">
  <main class="wrap">
    <div class="card">
      <div class="actions" style="justify-content:space-between">
        <div>
          <h1>{name} — Owner Dashboard (Local Preview)</h1>
          <p class="muted">Last published: {html.escape(str(ph['active_updated_at'] or 'Never'))} | <a href="/preview/{slug}/" target="_blank" rel="noopener">Open Public Site</a> | <a href="/">Back to Founder View</a></p>
        </div>
        <a href="/api/template.csv" download="inventory_template.csv">Download CSV Template</a>
      </div>
    </div>

    <div class="card">
      <h2>Upload Inventory (.csv or .xlsx)</h2>
      <div class="grid">
        <label>Spreadsheet File <input id="file-input" type="file" accept=".csv,.xlsx"></label>
        <label>Update Mode
          <select id="mode-select">
            <option value="incremental">Incremental (keep unmatched)</option>
            <option value="full_replacement">Full replacement (remove unmatched)</option>
          </select>
        </label>
      </div>
      <p class="muted" style="margin:.6rem 0 .35rem">Column Mapping (match your file's header names):</p>
      <div class="grid">
        <label>Medicine Name Column <input id="map-name" value="medicine_name"></label>
        <label>Strength Column <input id="map-strength" value="strength"></label>
        <label>Manufacturer Column <input id="map-mfg" value="manufacturer"></label>
        <label>Quantity Column <input id="map-qty" value="quantity"></label>
      </div>
      <div id="confirm-wrap" class="warn" style="display:none">
        <label style="flex-direction:row;align-items:center;gap:.45rem;color:#9a4d00">
          <input id="confirm-mass" type="checkbox"> Confirm removing more than 25% of existing medicines.
        </label>
      </div>
      <div class="actions" style="margin-top:.75rem">
        <button type="button" id="preview-btn" class="secondary">Validate &amp; Preview Diff</button>
        <button type="button" id="publish-btn" disabled>Publish Inventory</button>
      </div>
      <div id="upload-msg" class="status"></div>
      <div id="diff-preview"></div>
    </div>

    <div class="card">
      <h2>Manual Medicine Add / Edit</h2>
      <form id="item-form">
        <div class="grid">
          <label>Medicine Name <input name="medicine_name" required></label>
          <label>Strength <input name="strength" required></label>
          <label>Manufacturer <input name="manufacturer" required></label>
          <label>Quantity <input name="quantity" type="number" min="0" max="1000000" required></label>
        </div>
        <div class="actions" style="margin-top:.65rem"><button type="submit">Save &amp; Publish Item</button></div>
        <div id="item-msg" class="status"></div>
      </form>
    </div>

    <div class="card">
      <h2>Current Active Inventory ({len(items)})</h2>
      <table>
        <thead><tr><th>Medicine</th><th>Strength</th><th>Manufacturer</th><th>Qty</th></tr></thead>
        <tbody>{inv_rows or '<tr><td colspan="4">No inventory published yet.</td></tr>'}</tbody>
      </table>
    </div>

    <div class="card">
      <h2>Version History &amp; Rollback</h2>
      <table>
        <thead><tr><th>Version</th><th>Mode</th><th>Rows</th><th>Published At</th><th>Action</th></tr></thead>
        <tbody>{ver_rows or '<tr><td colspan="5">No versions yet.</td></tr>'}</tbody>
      </table>
    </div>
  </main>
  <script src="/assets/owner.js" defer></script>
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
                "default-src 'none'; style-src 'self' 'unsafe-inline'; script-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'",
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
            try:
                length = int(self.headers.get("Content-Length") or "0")
            except ValueError:
                self._send_json(400, {"error": "Invalid Content-Length header"})
                return None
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

        def _parse_upload(self, payload: dict[str, Any]) -> tuple[Any | None, str | None]:
            try:
                raw_bytes = base64.b64decode(str(payload.get("content_b64", "")), validate=True)
                parsed = parse_and_validate_inventory(
                    filename=str(payload.get("filename", "")),
                    data=raw_bytes,
                    column_mapping=payload.get("column_mapping"),
                )
                return parsed, None
            except (ValueError, SpreadsheetSecurityError) as exc:
                return None, str(exc)

        def log_message(self, format: str, *args: Any) -> None:
            return

        def do_GET(self) -> None:
            path = urlparse(self.path).path
            if path == "/":
                page = _dashboard_html(csrf_token, store.list_pharmacies(), store.recent_audit())
                self._send(200, page.encode("utf-8"), "text/html; charset=utf-8")
                return
            if path == "/assets/admin.css":
                self._send(200, ADMIN_CSS.encode("utf-8"), "text/css; charset=utf-8")
                return
            if path == "/assets/founder.js":
                self._send(200, FOUNDER_JS.encode("utf-8"), "application/javascript; charset=utf-8")
                return
            if path == "/assets/owner.js":
                self._send(200, OWNER_JS.encode("utf-8"), "application/javascript; charset=utf-8")
                return
            if path == "/api/template.csv":
                self._send(200, TEMPLATE_CSV.encode("utf-8"), "text/csv; charset=utf-8")
                return
            if path == "/api/audit":
                self._send_json(200, {"events": store.recent_audit()})
                return
            if path == "/api/pharmacies":
                self._send_json(200, {"pharmacies": store.list_pharmacies()})
                return

            parts = path.strip("/").split("/")
            if len(parts) == 2 and parts[0] == "owner":
                ph = store.get_pharmacy(parts[1])
                if not ph:
                    self._send_json(404, {"error": "Pharmacy not found"})
                    return
                page = _owner_html(
                    csrf_token,
                    ph,
                    store.get_active_inventory(ph["slug"]),
                    store.list_versions(ph["slug"]),
                )
                self._send(200, page.encode("utf-8"), "text/html; charset=utf-8")
                return
            if len(parts) == 4 and parts[0] == "api" and parts[1] == "pharmacies" and parts[3] == "versions":
                self._send_json(200, {"versions": store.list_versions(parts[2])})
                return
            if path.startswith("/preview/"):
                if len(parts) < 2:
                    self._send_json(404, {"error": "Not found"})
                    return
                slug = parts[1]
                asset = parts[2] if len(parts) >= 3 else "index.html"
                ph = store.get_pharmacy(slug)
                if not ph:
                    self._send_json(404, {"error": "Pharmacy not found"})
                    return
                if ph["status"] == "suspended":
                    self._send(403, b"This pharmacy website is currently suspended.", "text/plain; charset=utf-8")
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

        def do_POST(self) -> None:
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
            if len(parts) == 5 and parts[0] == "api" and parts[1] == "pharmacies" and parts[3] == "inventory" and parts[4] == "preview":
                slug = parts[2]
                payload = self._read_json()
                if payload is None:
                    return
                if not store.get_pharmacy(slug):
                    self._send_json(404, {"error": "Pharmacy not found"})
                    return
                mode = str(payload.get("mode", "incremental"))
                if mode not in ("full_replacement", "incremental"):
                    self._send_json(400, {"error": "Unsupported inventory update mode"})
                    return
                parsed, err = self._parse_upload(payload)
                if err:
                    self._send_json(400, {"error": err})
                    return
                if not parsed.is_valid:
                    self._send_json(
                        422,
                        {"error": "Validation failed", "issues": [i.__dict__ for i in parsed.issues], "duplicates": parsed.duplicates},
                    )
                    return
                diff = compute_inventory_diff(store.get_active_inventory(slug), parsed.rows, mode=mode)
                self._send_json(
                    200,
                    {
                        "ok": True,
                        "added": len(diff.added),
                        "modified": len(diff.modified),
                        "unchanged": len(diff.unchanged),
                        "removed": len(diff.removed),
                        "mass_deletion_warning": diff.mass_deletion_warning,
                    },
                )
                return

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
                parsed, err = self._parse_upload(payload)
                if err:
                    self._send_json(400, {"error": err})
                    return
                if not parsed.is_valid:
                    self._send_json(
                        422,
                        {"error": "Validation failed", "issues": [i.__dict__ for i in parsed.issues], "duplicates": parsed.duplicates},
                    )
                    return
                existing = store.get_active_inventory(slug)
                diff = compute_inventory_diff(existing, parsed.rows, mode=mode)
                if diff.mass_deletion_warning and not confirm_mass:
                    self._send_json(
                        409,
                        {"error": "Mass deletion confirmation required", "removed_count": len(diff.removed)},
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
                    {"ok": True, "version_id": version_id, "added": len(diff.added), "modified": len(diff.modified), "removed": len(diff.removed)},
                )
                return

            if len(parts) == 4 and parts[0] == "api" and parts[1] == "pharmacies" and parts[3] == "item":
                slug = parts[2]
                payload = self._read_json()
                if payload is None:
                    return
                if not store.get_pharmacy(slug):
                    self._send_json(404, {"error": "Pharmacy not found"})
                    return
                name = str(payload.get("medicine_name", "")).strip()
                strength = str(payload.get("strength", "")).strip()
                mfg = str(payload.get("manufacturer", "")).strip()
                qty = payload.get("quantity")
                if not (name and strength and mfg) or isinstance(qty, bool) or not isinstance(qty, int) or not (0 <= qty <= 1_000_000):
                    self._send_json(400, {"error": "Invalid medicine fields or quantity"})
                    return
                existing = {r.sku_key: r for r in store.get_active_inventory(slug)}
                key = normalize_sku_key(name, strength, mfg)
                existing[key] = InventoryRow(key, name, strength, mfg, qty)
                vid = store.publish_inventory_atomic(slug, list(existing.values()), mode="incremental")
                self._send_json(200, {"ok": True, "version_id": vid})
                return

            if len(parts) == 4 and parts[0] == "api" and parts[1] == "pharmacies" and parts[3] == "rollback":
                slug = parts[2]
                payload = self._read_json()
                if payload is None:
                    return
                vid = payload.get("version_id")
                if isinstance(vid, bool) or not isinstance(vid, int):
                    self._send_json(400, {"error": "Invalid version_id"})
                    return
                try:
                    store.rollback_to_version(slug, vid)
                except KeyError as exc:
                    self._send_json(404, {"error": str(exc)})
                    return
                self._send_json(200, {"ok": True, "active_version_id": vid})
                return

            if len(parts) == 4 and parts[0] == "api" and parts[1] == "pharmacies" and parts[3] == "status":
                slug = parts[2]
                payload = self._read_json()
                if payload is None:
                    return
                new_status = str(payload.get("status", ""))
                try:
                    store.set_pharmacy_status(slug, new_status)
                except ValueError as exc:
                    self._send_json(400, {"error": str(exc)})
                    return
                except KeyError as exc:
                    self._send_json(404, {"error": str(exc)})
                    return
                self._send_json(200, {"ok": True, "slug": slug, "status": new_status})
                return

            if len(parts) == 4 and parts[0] == "api" and parts[1] == "pharmacies" and parts[3] == "delete":
                slug = parts[2]
                payload = self._read_json()
                if payload is None:
                    return
                try:
                    store.delete_pharmacy(slug, str(payload.get("confirm_slug", "")))
                except ValueError as exc:
                    self._send_json(400, {"error": str(exc)})
                    return
                except KeyError as exc:
                    self._send_json(404, {"error": str(exc)})
                    return
                self._send_json(200, {"ok": True, "deleted": slug})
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
                if ph["status"] == "suspended":
                    self._send(403, b"This pharmacy website is currently suspended.", "text/plain; charset=utf-8")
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
