/**
 * Multi-tenant Cloudflare Worker serving:
 *   1. Public read-only pharmacy websites (Option C custom domains + /p/<slug>)
 *   2. Cloud Owner Dashboard (/dashboard) backed by Supabase Auth + FORCE RLS
 *
 * Uses ONLY SUPABASE_URL and SUPABASE_ANON_KEY. Never holds a service_role key.
 */

import { DASHBOARD_IMPORT_JS } from "./xlsx-client.js";
import { PHOTO_JS } from "./photo-client.js";
import { PASSWORD_SETUP_JS } from "./password-setup.js";

const PUBLIC_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; script-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const PUBLIC_JS = String.raw`(function () {
  "use strict";
  const dataEl = document.getElementById("inventory-data");
  const tbody = document.getElementById("inventory-body");
  const countEl = document.getElementById("result-count");
  const searchEl = document.getElementById("search");
  if (!dataEl || !tbody || !countEl || !searchEl) return;
  let items = [];
  try { items = JSON.parse(dataEl.textContent || "[]"); } catch (_err) { items = []; }
  function render() {
    const query = searchEl.value.trim().toLowerCase();
    const filtered = query ? items.filter((item) =>
      String(item.medicine_name || "").toLowerCase().includes(query) ||
      String(item.strength || "").toLowerCase().includes(query) ||
      String(item.manufacturer || "").toLowerCase().includes(query)
    ) : items;
    tbody.textContent = "";
    countEl.textContent = filtered.length + " item(s)";
    if (!filtered.length) {
      const tr = document.createElement("tr");
      const td = document.createElement("td");
      td.colSpan = 4;
      td.textContent = items.length ? "No matching medicines found." : "No inventory published yet.";
      tr.appendChild(td);
      tbody.appendChild(tr);
      return;
    }
    for (const item of filtered) {
      const tr = document.createElement("tr");
      for (const [key, cls] of [["medicine_name", ""], ["strength", ""], ["manufacturer", ""], ["quantity", "qty"]]) {
        const td = document.createElement("td");
        if (cls) td.className = cls;
        td.textContent = String(item[key] ?? "");
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    }
  }
  searchEl.addEventListener("input", render);
  render();
})();`;
const DASH_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; script-src 'self'; connect-src 'self'; img-src 'self' data: blob:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

const MAX_FORM_BYTES = 2 * 1024 * 1024 + 65536;
const HTML_TAG_RE = /<\s*\/?\s*(?:script|iframe|object|embed|svg|img|style|link|meta|a)\b/i;

function secHeaders(contentType = "text/html; charset=utf-8", csp = PUBLIC_CSP, extra = {}) {
  return {
    "Content-Type": contentType,
    "Content-Security-Policy": csp,
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
    ...extra,
  };
}

function esc(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function getCookie(request, name) {
  const raw = request.headers.get("Cookie") || "";
  for (const part of raw.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    if (part.slice(0, idx).trim() === name) {
      try { return decodeURIComponent(part.slice(idx + 1).trim()); } catch (_err) { return null; }
    }
  }
  return null;
}

const CSRF_COOKIE = "__Host-pharmacy_csrf";
function csrfValue(request) { return getCookie(request, CSRF_COOKIE); }
function newCsrfValue(request) { return csrfValue(request) || crypto.randomUUID(); }
function csrfCookie(value) {
  return CSRF_COOKIE + "=" + encodeURIComponent(value) + "; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=3600";
}
function csrfValid(request, supplied) {
  const expected = csrfValue(request);
  return Boolean(expected && supplied && supplied === expected);
}
function dashboardHeaders(contentType = "text/html; charset=utf-8", extra = {}) {
  return secHeaders(contentType, DASH_CSP, { "Cache-Control": "no-store, private", ...extra });
}

function resolveSlug(requestUrl, env) {
  const host = requestUrl.hostname.toLowerCase();
  const pathParts = requestUrl.pathname.split("/").filter(Boolean);
  if (pathParts[0] === "p" && pathParts[1]) {
    return pathParts[1].toLowerCase();
  }
  if (env.FALLBACK_HOST && host === env.FALLBACK_HOST.toLowerCase()) {
    return null;
  }
  return host;
}

function sbHeaders(env, bearerToken = null) {
  const h = {
    "Content-Type": "application/json",
    apikey: env.SUPABASE_ANON_KEY,
    Authorization: `Bearer ${bearerToken || env.SUPABASE_ANON_KEY}`,
  };
  return h;
}

async function fetchWithTimeout(resource, init = {}, timeoutMs = 10000) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(resource, { ...init, signal: controller.signal });
  } catch (_err) {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

function renderPublicHtml(data, photoPath = "") {
  const profile = data.public_profile && typeof data.public_profile === "object" ? data.public_profile : {};
  const name = esc(profile.pharmacy_name || data.slug);
  const photo = profile.pharmacist_photo_url === "managed" && photoPath ? `<img class="pharmacist-photo" src="${esc(photoPath)}" alt="Registered pharmacist photograph" width="112" height="112">` : "";
  const updated = esc(data.active_updated_at || "Not yet published");
  const fields = [
    ["Address", "address"], ["Drug Licence", "drug_licence_number"],
    ["Licence Valid From", "licence_valid_from"], ["Licence Valid Until", "licence_valid_until"],
    ["Licence Holder", "licence_holder_name"], ["Registered Pharmacist", "pharmacist_name"],
    ["Qualification", "pharmacist_qualification"], ["UP Pharmacy Council No.", "pharmacist_reg_number"],
    ["Duty Hours", "pharmacist_duty_hours"],
  ];
  const meta = fields.filter(([, key]) => profile[key])
    .map(([label, key]) => `<div class="meta-item"><span class="meta-label">${esc(label)}</span><span class="meta-value">${esc(profile[key])}</span></div>`)
    .join("");
  const inventory = Array.isArray(data.inventory) ? data.inventory : [];
  const tableRows = inventory.map(i => `<tr><td>${esc(i.medicine_name)}</td><td>${esc(i.strength)}</td><td>${esc(i.manufacturer)}</td><td class="qty">${esc(i.quantity)}</td></tr>`).join("");
  const safeJson = JSON.stringify(inventory)
    .replaceAll("<", "\\u003c").replaceAll(">", "\\u003e").replaceAll("&", "\\u0026")
    .replaceAll("\u2028", "\\u2028").replaceAll("\u2029", "\\u2029");
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${name} — Public Pharmacy Information</title><link rel="stylesheet" href="/public.css"></head>
<body><main class="container"><header class="hero"><p class="eyebrow">Public pharmacy information</p><div class="profile-heading"><h1>${name}</h1>${photo}</div>
<span class="badge">Last inventory update: ${updated}</span><div class="meta-grid">${meta || '<p class="muted">No public profile details have been published.</p>'}</div></header>
<section class="card" aria-label="Medicine stock"><div class="toolbar"><div><h2>Medicine stock</h2><p class="muted">Latest published inventory</p></div><span id="result-count" class="badge" aria-live="polite">${inventory.length} item(s)</span></div>
<label for="search">Search medicine, strength, or manufacturer</label><input id="search" type="search" placeholder="Start typing to filter stock" autocomplete="off">
<div class="table-wrap"><table><caption class="sr-only">Available medicine stock</caption><thead><tr><th>Medicine</th><th>Strength</th><th>Manufacturer</th><th>Quantity</th></tr></thead><tbody id="inventory-body">${tableRows || '<tr><td colspan="4">No inventory published yet.</td></tr>'}</tbody></table></div></section>
<footer>Public read-only pharmacy listing.</footer></main><script id="inventory-data" type="application/json">${safeJson}</script><script src="/public.js" defer></script></body></html>`;
}

const PUBLIC_CSS = String.raw`.profile-heading{display:flex;justify-content:space-between;align-items:center;gap:1rem}.pharmacist-photo{width:112px;height:112px;object-fit:cover;border-radius:16px;border:1px solid #d9e2ec;flex-shrink:0}@media(max-width:440px){.pharmacist-photo{width:84px;height:84px}}:root{--bg:#f4f7fb;--card:#fff;--ink:#12202e;--muted:#526274;--accent:#0f6e56;--soft:#e6f4f0;--border:#d9e2ec}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.5 system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}.container{max-width:1000px;margin:auto;padding:clamp(1rem,3vw,2rem)}.hero,.card{background:var(--card);border:1px solid var(--border);border-radius:16px;padding:clamp(1rem,3vw,1.5rem);box-shadow:0 8px 30px rgba(18,32,46,.05);margin-bottom:1rem}.eyebrow,.muted{color:var(--muted);font-size:.9rem}.eyebrow{text-transform:uppercase;letter-spacing:.08em;font-weight:700;margin:0}.hero h1{font-size:clamp(1.7rem,5vw,2.5rem);margin:.25rem 0 .75rem}.badge{display:inline-block;background:var(--soft);color:var(--accent);border-radius:999px;padding:.3rem .7rem;font-size:.8rem;font-weight:700}.meta-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:.8rem;margin-top:1.2rem}.meta-item{border-top:1px solid var(--border);padding-top:.6rem}.meta-label{display:block;color:var(--muted);font-size:.75rem;text-transform:uppercase;letter-spacing:.05em}.meta-value{display:block;font-weight:600;word-break:break-word}.toolbar{display:flex;align-items:end;justify-content:space-between;gap:1rem;flex-wrap:wrap}.toolbar h2{margin:0}label{display:block;font-weight:600;font-size:.85rem;margin-top:1rem}label+input{width:100%;padding:.7rem .8rem;border:1px solid var(--border);border-radius:10px;font:inherit;margin:.35rem 0 1rem}.table-wrap{overflow-x:auto}table{width:100%;border-collapse:collapse;min-width:560px}th,td{text-align:left;padding:.7rem .55rem;border-bottom:1px solid var(--border)}th{color:var(--muted);font-size:.75rem;text-transform:uppercase;letter-spacing:.04em}.qty{font-variant-numeric:tabular-nums;font-weight:700}.sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}footer{text-align:center;color:var(--muted);font-size:.8rem;padding:1rem}@media print{body{background:#fff}.toolbar,label,label+input,footer{display:none}.hero,.card{box-shadow:none;border:0;padding:.5rem 0}}`;


function renderLoginHtml(errorMsg = "", csrfToken = "") {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Pharmacy Owner Sign In</title>
  <style>
    body{font-family:system-ui,sans-serif;max-width:420px;margin:4rem auto;padding:0 1rem;background:#f6f8fb;color:#12202e}
    .card{background:#fff;border:1px solid #dce4ec;border-radius:12px;padding:1.5rem}
    label{display:block;font-size:.85rem;margin:.75rem 0 .25rem;color:#3d4f63}
    input,button{width:100%;box-sizing:border-box;padding:.6rem .75rem;border-radius:8px;font:inherit}
    input{border:1px solid #c6d2df}
    button{margin-top:1rem;background:#0f6e56;color:#fff;border:none;font-weight:600;cursor:pointer}
    .err{color:#b42318;font-size:.86rem;margin-top:.75rem}
  </style>
</head>
<body>
  <div class="card">
    <h1 style="margin:0 0 .25rem;font-size:1.35rem">Owner Dashboard</h1>
    <p style="margin:0;color:#526274;font-size:.88rem">Sign in with your invited pharmacy owner email.</p>
    <form method="POST" action="/dashboard/login">
      <input type="hidden" name="csrf_token" value="${esc(csrfToken)}">
      <label for="email">Email</label>
      <input id="email" name="email" type="email" required autocomplete="username">
      <label for="password">Password</label>
      <input id="password" name="password" type="password" required autocomplete="current-password">
      <button type="submit">Sign In</button>
    </form><p><a href="/dashboard/recover">Forgot your password?</a></p>
    ${errorMsg ? `<p class="err">${esc(errorMsg)}</p>` : ""}
  </div>
</body>
</html>`;
}

function parseCsvSafe(csvText) {
  if (csvText.length > 2 * 1024 * 1024) return { error: "CSV exceeds 2 MB limit." };
  if (csvText.includes("\u0000")) return { error: "CSV contains a binary null byte." };

  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  let closedQuote = false;
  const finishField = () => { row.push(field.trim()); field = ""; closedQuote = false; };
  const finishRow = () => {
    finishField();
    if (row.some(value => value.length)) rows.push(row);
    row = [];
  };
  for (let i = 0; i < csvText.length; i++) {
    const ch = csvText[i];
    if (quoted) {
      if (ch === '"' && csvText[i+1] === '"') { field += '"'; i++; }
      else if (ch === '"') { quoted = false; closedQuote = true; }
      else field += ch;
    } else if (ch === ",") {
      finishField();
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && csvText[i+1] === "\n") i++;
      finishRow();
      if (rows.length > 5001) return { error: "CSV exceeds 5,000 row limit." };
    } else if (closedQuote) {
      return { error: "Unexpected text after a quoted field." };
    } else if (ch === '"') {
      if (field.length) return { error: "Unexpected quote in an unquoted field." };
      quoted = true;
    } else {
      field += ch;
    }
  }
  if (quoted) return { error: "CSV contains an unterminated quoted field." };
  finishRow();

  if (rows.length < 2) return { error: "CSV must include a header row and at least one medicine row." };
  if (rows.length > 5001) return { error: "CSV exceeds 5,000 row limit." };

  const headers = rows[0].map((h) => h.trim());
  if (new Set(headers).size !== headers.length) return {error:"Duplicate column names."};
  const required = ["medicine_name", "strength", "manufacturer", "quantity"];
  for (const key of required) {
    if (!headers.includes(key)) return { error: `Missing required column: ${key}` };
  }

  const idx = Object.fromEntries(required.map((key) => [key, headers.indexOf(key)]));
  const output = [];
  const seen = new Set();
  const formulaPrefixes = ["=", "+", "-", "@", "\t", "\r"];

  for (let i = 1; i < rows.length; i++) {
    const cols = rows[i];
    if (cols.length !== headers.length) return {error:`Row ${i+1}: column count does not match header.`};
    const values = {
      medicine_name: cols[idx.medicine_name] || "",
      strength: cols[idx.strength] || "",
      manufacturer: cols[idx.manufacturer] || "",
    };
    for (const [label, value] of Object.entries(values)) {
      if (!value || value.length > 200 || formulaPrefixes.includes(value[0]) || HTML_TAG_RE.test(value) || /[<>\x00-\x1f\x7f]/.test(value)) {
        return { error: `Row ${i + 1}: invalid ${label}` };
      }
    }
    const qtyRaw = cols[idx.quantity] || "";
    if (!/^\d+$/.test(qtyRaw)) return { error: `Row ${i + 1}: quantity must be a non-negative integer` };
    const quantity = Number(qtyRaw);
    if (!Number.isSafeInteger(quantity) || quantity > 1000000) {
      return { error: `Row ${i + 1}: quantity out of range` };
    }
    const norm = (value) => value.toLowerCase().replace(/\s+/g, " ");
    const sku_key = `${norm(values.medicine_name)}::${norm(values.strength)}::${norm(values.manufacturer)}`;
    if (seen.has(sku_key)) return { error: `Row ${i + 1}: duplicate medicine (${sku_key})` };
    seen.add(sku_key);
    output.push({ sku_key, ...values, quantity });
  }
  return { rows: output };
}

function sha256Hex(bytes) {
  return crypto.subtle.digest("SHA-256", bytes).then((hash) =>
    Array.from(new Uint8Array(hash)).map((b) => b.toString(16).padStart(2, "0")).join("")
  );
}

function renderDashboardHtml(pharmacy, items, versions, notice = "", isError = false, csrfToken = "", preview = null) {
  const name = esc((pharmacy.public_profile || {}).pharmacy_name || pharmacy.slug);
  const invRows = items
    .map(
      (i) => `<tr><td>${esc(i.medicine_name)}</td><td>${esc(i.strength)}</td><td>${esc(i.manufacturer)}</td><td>${esc(i.quantity)}</td></tr>`
    )
    .join("");
  const verRows = versions
    .map(
      (v) => `<tr><td>v${esc(v.version_number)}</td><td>${esc(v.mode)}</td><td>${esc(v.status)}</td><td>${esc(v.row_count)}</td><td>${esc(v.published_at || "")}</td><td>${v.status === "archived" ? `<form method="POST" action="/dashboard/restore"><input type="hidden" name="csrf_token" value="${esc(csrfToken)}"><input type="hidden" name="version_id" value="${esc(v.id)}"><input type="hidden" name="expected_version_id" value="${esc(pharmacy.active_inventory_version_id || "")}"><label><input type="checkbox" name="confirm" required> Replace current stock</label><button type="submit">Restore</button></form>` : ""}</td></tr>`
    )
    .join("");

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light">
  <title>Owner Dashboard — ${name}</title>
  <style>
    body{font-family:system-ui,sans-serif;max-width:960px;margin:0 auto;padding:1.25rem;background:#f6f8fb;color:#12202e}
    *{box-sizing:border-box} .card{background:#fff;border:1px solid #dce4ec;border-radius:16px;padding:1.5rem;margin-bottom:1rem;box-shadow:0 8px 30px #12202e08}.top{border-top:4px solid #0f6e56}.metrics{display:grid;grid-template-columns:repeat(auto-fit,minmax(105px,1fr));gap:.75rem;margin:1rem 0}.metric{padding:1rem;background:#eef6f3;border-radius:12px}.metric strong{display:block;font-size:1.6rem}.metric span{font-size:.8rem;color:#526274}.table-wrap{overflow:auto}a{color:#0f6e56}button{min-height:44px}button:focus-visible,a:focus-visible,input:focus-visible{outline:3px solid #70b8a2;outline-offset:3px}
    table{width:100%;border-collapse:collapse;font-size:.9rem}
    th,td{text-align:left;padding:.5rem;border-bottom:1px solid #dce4ec}
    button{background:#0f6e56;color:#fff;border:none;padding:.5rem .85rem;border-radius:8px;font-weight:600;cursor:pointer}
    button.sec{background:#e9eff5;color:#12202e}
    .ok{color:#0f6e56;font-weight:600}.err{color:#b42318;font-weight:600}
    .top{display:flex;justify-content:space-between;align-items:center;gap:1rem;flex-wrap:wrap}
    input[type=file]{display:block;width:100%;padding:.7rem;border:1px dashed #aebdca;border-radius:10px;background:#fbfcfe}
    button:focus-visible,input:focus-visible{outline:3px solid #9ed9ca;outline-offset:2px}
    @media (max-width:640px){body{margin:0;padding:.75rem}.card{padding:1rem}.table-wrap{overflow-x:auto}table{min-width:620px}}
  </style>
</head>
<body>
  <div class="card top">
    <div>
      <h1 style="margin:0;font-size:1.4rem">${name}</h1>
      <p style="margin:.25rem 0 0;color:#526274;font-size:.86rem">
        ${pharmacy.status === "draft" ? "Private draft — stock is not public yet." : `<a href="/p/${esc(pharmacy.slug)}">Public page</a>`} ·
        Last updated: ${esc(pharmacy.active_updated_at || "Never")}
      </p>
    </div>
    <form method="POST" action="/dashboard/logout"><input type="hidden" name="csrf_token" value="${esc(csrfToken)}"><button class="sec" type="submit">Sign Out</button></form>
  </div>

  ${notice ? `<div class="card"><p class="${isError ? "err" : "ok"}" style="margin:0">${esc(notice)}</p></div>` : ""}

  ${preview ? `<section class="card"><h2>Review stock changes</h2><p>Nothing has been published yet. Review the changes below.</p><div class="metrics">${[["New total",preview.row_count],["Added",preview.added],["Changed",preview.changed],["Removed",preview.removed]].map(([name,value])=>`<div class="metric"><strong>${esc(value)}</strong><span>${name}</span></div>`).join("")}</div><form method="POST" action="/dashboard/publish"><input type="hidden" name="csrf_token" value="${esc(csrfToken)}"><input type="hidden" name="draft_id" value="${esc(preview.draft_id)}"><label style="display:block;margin:1rem 0"><input type="checkbox" name="confirm_publish" required> I approve this inventory replacement.</label>${preview.removed > 0 ? '<label style="display:block;margin:1rem 0"><input type="checkbox" name="confirm_mass_deletion" required> I approve removing the medicines missing from this file.</label>' : ''}<button type="submit">Publish inventory</button></form></section>` : ""}
  <div class="card">
    <h2 style="margin-top:0;font-size:1.1rem">Upload inventory</h2>
    <p style="color:#526274;font-size:.85rem">Columns: <code>medicine_name,strength,manufacturer,quantity</code> (full replacement, atomic swap).</p>
    <form id="inventory-upload" method="POST" action="/dashboard/upload" enctype="multipart/form-data">
      <input type="hidden" name="csrf_token" value="${esc(csrfToken)}">
      <input type="hidden" name="idempotency_key" value="${crypto.randomUUID()}">
      <label for="csv_file">Inventory file (CSV or Excel)</label>
      <input id="csv_file" type="file" name="csv_file" accept=".csv" required>
      <p>Choose a CSV or single-sheet .xlsx (up to 2 MB). Use plain values, not formulas.</p><p id="import-status" role="status" aria-live="polite"></p>
      <button type="submit">Preview changes</button>
    </form>
  </div>

  <div class="card">
    <h2 style="margin-top:0;font-size:1.1rem">Active Inventory (${items.length})</h2>
    <div class="table-wrap"><table>
      <thead><tr><th>Medicine</th><th>Strength</th><th>Manufacturer</th><th>Qty</th></tr></thead>
      <tbody>${invRows || '<tr><td colspan="4">No inventory published yet.</td></tr>'}</tbody>
    </table></div>
  </div>

  <div class="card">
    <h2 style="margin-top:0;font-size:1.1rem">Recent Versions</h2>
    <div class="table-wrap"><table>
      <thead><tr><th>Version</th><th>Mode</th><th>Status</th><th>Rows</th><th>Published</th><th>Restore</th></tr></thead>
      <tbody>${verRows || '<tr><td colspan="6">No versions yet.</td></tr>'}</tbody>
    </table></div>
  </div>
<script src="/dashboard/import.js" defer></script>
</body>
</html>`;
}

function validJpeg(bytes){
  if(bytes.length<16||bytes.length>262144||bytes[0]!==255||bytes[1]!==216||bytes.at(-2)!==255||bytes.at(-1)!==217)return false;
  let at=2,dimensions=false,scan=false;
  while(at<bytes.length-2){
    if(bytes[at++]!==255)return false;
    while(bytes[at]===255)at++;
    const marker=bytes[at++];
    if(marker===0xda){scan=true;break;}
    if(marker===0xd9||marker===0||at+2>bytes.length)return false;
    const len=bytes[at]*256+bytes[at+1];
    if(len<2||at+len>bytes.length)return false;
    // Reject EXIF, XMP, comments and nonessential APP segments.
    if(marker===0xfe||(marker>=0xe1&&marker<=0xef))return false;
    if(marker===0xe0 && (len!==16||String.fromCharCode(...bytes.subarray(at+2,at+7))!=="JFIF\u0000"))return false;
    if([0xc0,0xc1,0xc2].includes(marker)){
      if(len<8)return false;
      const h=bytes[at+3]*256+bytes[at+4],w=bytes[at+5]*256+bytes[at+6];
      if(!h||!w||h>600||w>600)return false;
      dimensions=true;
    }
    at+=len;
  }
  return dimensions&&scan;
}
function validUuid(id){return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);}
function sessionCookie(token, expires) {
  return "__Host-sb_access_token="+encodeURIComponent(token)+"; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age="+Math.floor(Math.max(1,Math.min(Number(expires)||3600,3600)));
}
async function fetchAccount(env,token) {
  const resp=await fetchWithTimeout(env.SUPABASE_URL.replace(/\/$/,"")+"/auth/v1/user",{headers:sbHeaders(env,token)});
  return resp?.ok ? await resp.json() : null;
}
function founderPage(title,content,csrf) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><style>*{box-sizing:border-box}body{font:16px system-ui;background:#eef5f2;color:#12202e;margin:0;padding:clamp(1rem,4vw,3rem)}main{max-width:1050px;margin:auto}header,section{background:white;padding:1.5rem;border-radius:18px;margin-bottom:1rem;box-shadow:0 8px 30px #12202e0a}header{display:flex;justify-content:space-between;align-items:center;gap:1rem;flex-wrap:wrap;border-top:5px solid #0f6e56}h1,h2{margin:.2rem 0}.scroll{overflow:auto}table{border-collapse:collapse;width:100%;min-width:680px}th,td{text-align:left;padding:1rem .5rem;border-bottom:1px solid #dce4ec}button,select,input{font:inherit;padding:.6rem;border-radius:8px}button{background:#0f6e56;color:white;border:0}form{display:flex;gap:.5rem;align-items:center;flex-wrap:wrap}.panel{margin-top:1.5rem;padding:1.3rem 0;border-top:1px solid #dce4ec}.panel p{color:#526274}.intake{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,220px),1fr));align-items:end;gap:1rem}.intake label{display:flex;flex-direction:column;gap:.35rem;font-size:.85rem;font-weight:600}.intake input,.intake select{width:100%;min-width:0;border:1px solid #baccc6}.intake label:has(input[type=checkbox]){display:flex;flex-direction:row;align-items:center}.intake input[type=checkbox]{width:auto}button{min-height:44px;cursor:pointer}button:focus-visible,input:focus-visible,select:focus-visible{outline:3px solid #70b8a2;outline-offset:2px}</style></head><body><main><header><h1>${esc(title)}</h1><form method="POST" action="/dashboard/logout"><input type="hidden" name="csrf_token" value="${esc(csrf)}"><button>Sign out</button></form></header><section>${content}</section></main></body></html>`;
}
function mfaPage(csrf, enrolled, error="") {
  return founderPage("Verify founder access",`<p>${esc(error || (enrolled ? "Enter the six-digit code from your authenticator app." : "A verified TOTP authenticator must be enrolled during authorized account setup."))}</p>${enrolled ? `<form method="POST" action="/dashboard/mfa"><input type="hidden" name="csrf_token" value="${esc(csrf)}"><label for="code">Authenticator code</label><input id="code" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" required><button>Verify</button></form>` : ""}`,csrf);
}
const PROFILE_FIELDS=[["pharmacy_name","Pharmacy name"],["address","Address"],["drug_licence_number","Drug licence number"],["licence_holder_name","Licence holder"],["pharmacist_name","Registered pharmacist"],["pharmacist_reg_number","Registration number"],["pharmacist_qualification","Qualification"],["pharmacist_duty_hours","Duty hours"],["licence_valid_from","Licence valid from"],["licence_valid_until","Licence valid until"]];
function founderListing(pharmacies,csrf){
  const hidden=`<input type="hidden" name="csrf_token" value="${esc(csrf)}">`;
  const select=`<label>Pharmacy <select name="pharmacy_id" required><option value="">Choose pharmacy</option>${pharmacies.map(p=>`<option value="${esc(p.id)}">${esc(p.public_profile?.pharmacy_name||p.slug)}</option>`).join("")}</select></label>`;
  const create=`<div class="panel"><h2>Register pharmacy</h2><form method="POST" action="/dashboard/founder/create" class="intake">${hidden}<label>URL slug<input name="slug" required pattern="[a-z0-9][a-z0-9-]{1,61}[a-z0-9]" placeholder="sunrise-medical"></label>${PROFILE_FIELDS.map(([key,label])=>`<label>${label}<input name="${key}" maxlength="300" ${["pharmacy_name","address"].includes(key)?"required":""} ${key.startsWith("licence_valid_")?'type="date"':""}></label>`).join("")}<button type="submit">Create draft pharmacy</button></form></div>`;
  const management=`<div class="panel"><h2>Correct public profile</h2><p>Enter only fields to change. Review the public details before activating a draft.</p><form method="POST" action="/dashboard/founder/profile" class="intake">${hidden}${select}${PROFILE_FIELDS.map(([key,label])=>`<label>${label}<input name="${key}" maxlength="300"></label>`).join("")}<button>Save profile changes</button></form></div><div class="panel"><h2>Link invited owner</h2><p>Invite the owner through Supabase Authentication first, then enter their account UUID. Existing roles are never overwritten.</p><form method="POST" action="/dashboard/founder/link-owner" class="intake">${hidden}${select}<label>Invited user UUID<input name="user_id" required></label><button>Link owner</button></form></div>
<div class="panel"><h2>Custom domain</h2><p>Set verified only after Cloudflare confirms domain ownership and valid HTTPS. Pending hostnames are not publicly routed.</p><form method="POST" action="/dashboard/founder/domain" class="intake">${hidden}${select}<label>Hostname<input name="hostname" placeholder="pharmacy.example.com" required></label><label>Domain status<select name="verified"><option value="false">Pending / disable</option><option value="true">Verified in Cloudflare</option></select></label><label><input type="checkbox" name="confirm" required> I confirm this mapping and its status.</label><button>Save mapping</button></form></div>
<div class="panel"><h2>Pharmacist photograph</h2><p>Only publish the authorized pharmacist photograph. The image is converted to a small JPEG without original metadata.</p><form id="photo-form" method="POST" action="/dashboard/founder/photo" enctype="multipart/form-data" class="intake">${hidden}${select}<label>Photo<input id="photo_file" name="photo_file" type="file" accept="image/jpeg,image/png,image/webp" required></label><label><input type="checkbox" name="confirm" required> I confirm publication is authorized and documented.</label><p id="photo-status" role="status"></p><button type="submit">Publish photograph</button></form><form method="POST" action="/dashboard/founder/remove-photo">${hidden}${select}<label><input type="checkbox" name="confirm" required> Remove the public photograph.</label><button>Remove photograph</button></form></div><script src="/dashboard/photo.js" defer></script>`;
  const rows=pharmacies.map(p=>`<tr><td><strong>${esc(p.public_profile?.pharmacy_name || p.slug)}</strong><br>${esc(p.slug)}</td><td>${esc(p.status)}</td><td>${esc(p.active_updated_at || "Never")}</td><td><form method="POST" action="/dashboard/founder/status"><input type="hidden" name="csrf_token" value="${esc(csrf)}"><input type="hidden" name="pharmacy_id" value="${esc(p.id)}"><select name="status" aria-label="New status">${["draft","active","suspended"].map(v=>`<option ${v===p.status?"selected":""}>${v}</option>`).join("")}</select><label><input type="checkbox" name="confirm_status" required> Confirm</label><button>Update</button></form></td></tr>`).join("");
  return founderPage("Pharmacy management",`<h2>Pharmacies</h2><p>Showing up to 100 records. Status changes are audited.</p><div class="scroll"><table><thead><tr><th>Pharmacy</th><th>Status</th><th>Stock updated</th><th>Change status</th></tr></thead><tbody>${rows || '<tr><td colspan="4">No pharmacies yet.</td></tr>'}</tbody></table></div>${create}${management}`,csrf);
}
async function fetchOwnerContext(env, token) {
  const base = env.SUPABASE_URL.replace(/\/$/, "");
  const headers = sbHeaders(env, token);

  const account = await fetchAccount(env,token);
  if (!account?.id) return {error:"Session expired."};
  const roleResp = await fetchWithTimeout(`${base}/rest/v1/user_roles?user_id=eq.${encodeURIComponent(account.id)}&select=role,pharmacy_id,status&limit=1`, { headers });
  if (!roleResp?.ok) return { error: "Account service temporarily unavailable." };
  const roles = await roleResp.json();
  const role = roles[0];
  if (!role) return { error: "No user_roles row visible for this account" };
  if (role.role !== "pharmacy_owner" || role.status !== "active" || !role.pharmacy_id) {
    return { error: `Account role=${role.role}, status=${role.status}, pharmacy_id=${role.pharmacy_id}` };
  }

  const phResp = await fetchWithTimeout(
    `${base}/rest/v1/pharmacies?id=eq.${encodeURIComponent(role.pharmacy_id)}&select=id,slug,status,public_profile,active_inventory_version_id,active_updated_at&limit=1`,
    { headers }
  );
  if (!phResp?.ok) return { error: "Pharmacy service temporarily unavailable." };
  const pharmacies = await phResp.json();
  const pharmacy = pharmacies[0];
  if (!pharmacy || !["draft","active"].includes(pharmacy.status)) return { error: "No usable pharmacy assigned." };

  let items = [];
  if (pharmacy.active_inventory_version_id) {
    for (let offset=0;offset<5000;offset+=500) {
      const itResp=await fetchWithTimeout(`${base}/rest/v1/inventory_items?version_id=eq.${encodeURIComponent(pharmacy.active_inventory_version_id)}&select=medicine_name,strength,manufacturer,quantity&order=medicine_name.asc,id.asc&limit=500&offset=${offset}`,{headers});
      if(!itResp?.ok)return {error:"Inventory temporarily unavailable."};
      const page=await itResp.json();items.push(...page);
      if(page.length<500)break;
    }
  }

  const vResp = await fetchWithTimeout(
    `${base}/rest/v1/inventory_versions?pharmacy_id=eq.${encodeURIComponent(pharmacy.id)}&select=id,version_number,mode,status,row_count,published_at&order=version_number.desc&limit=10`,
    { headers }
  );
  if (!vResp?.ok) return { error: "Version history temporarily unavailable." };
  const versions = await vResp.json();

  return { pharmacy, items, versions };
}

export { parseCsvSafe, renderPublicHtml, validJpeg, renderDashboardHtml, founderListing };

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/dashboard") && (!env.FALLBACK_HOST || url.hostname.toLowerCase() !== env.FALLBACK_HOST.toLowerCase())) return new Response("Not found",{status:404,headers:dashboardHeaders("text/plain")});

    if (url.pathname === "/dashboard/setup.js" && request.method==="GET") return new Response(PASSWORD_SETUP_JS,{headers:dashboardHeaders("application/javascript; charset=utf-8")});
    if (url.pathname === "/dashboard/photo.js" && request.method === "GET") return new Response(PHOTO_JS,{headers:dashboardHeaders("application/javascript; charset=utf-8")});
    if (url.pathname === "/dashboard/import.js" && request.method === "GET") return new Response(DASHBOARD_IMPORT_JS,{headers:dashboardHeaders("application/javascript; charset=utf-8")});
    if (url.pathname === "/healthz") {
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: secHeaders("application/json; charset=utf-8", PUBLIC_CSP, { "Cache-Control": "no-store" }),
      });
    }

    if (url.pathname === "/public.js") {
      return new Response(PUBLIC_JS, {
        status: 200,
        headers: secHeaders("application/javascript; charset=utf-8", PUBLIC_CSP, {
          "Cache-Control": "public, max-age=3600, immutable",
        }),
      });
    }

    if (url.pathname === "/public.css") {
      return new Response(PUBLIC_CSS, {
        status: 200,
        headers: secHeaders("text/css; charset=utf-8", PUBLIC_CSP, {
          "Cache-Control": "public, max-age=3600, immutable",
        }),
      });
    }

    // Per-location Cloudflare rate limiting; no credentials or IPs logged.
    const authRoute=["/dashboard/login","/dashboard/mfa","/dashboard/recover","/dashboard/setup"].includes(url.pathname)&&request.method==="POST";
    const mutation=url.pathname.startsWith("/dashboard")&&request.method==="POST";
    const limiter=authRoute?env.AUTH_RATE:mutation?env.MUTATION_RATE:env.PUBLIC_RATE;
    if(!limiter && env.REQUIRE_RATE_LIMITS==="true")return new Response("Rate protection unavailable",{status:503,headers:secHeaders("text/plain",PUBLIC_CSP,{"Cache-Control":"no-store"})});
    if(limiter){
      const ip=request.headers.get("CF-Connecting-IP")||"unknown";
      try{
        const {success}=await limiter.limit({key:ip});
        if(!success)return new Response("Too many requests. Try again in a minute.",{status:429,headers:secHeaders("text/plain",PUBLIC_CSP,{"Retry-After":"60","Cache-Control":"no-store"})});
      }catch{return new Response("Rate protection temporarily unavailable",{status:503,headers:secHeaders("text/plain",PUBLIC_CSP,{"Cache-Control":"no-store"})});}
    }
    if (!env.SUPABASE_URL || !env.SUPABASE_ANON_KEY) {
      return new Response("Platform not configured", {
        status: 503,
        headers: secHeaders("text/plain; charset=utf-8"),
      });
    }

    const base = env.SUPABASE_URL.replace(/\/$/, "");
    if (url.pathname==="/readyz" && request.method==="GET"){
      const check=await fetchWithTimeout(`${base}/rest/v1/rpc/get_public_pharmacy`,{method:"POST",headers:sbHeaders(env),body:JSON.stringify({p_slug:""})},3000);
      return new Response(JSON.stringify({ok:Boolean(check?.ok)}),{status:check?.ok?200:503,headers:secHeaders("application/json",PUBLIC_CSP,{"Cache-Control":"no-store"})});
    }
    if (url.pathname.startsWith("/dashboard") && request.method === "POST") {
      if (request.headers.get("Origin") !== url.origin) return new Response("Invalid origin", {status:403,headers:dashboardHeaders("text/plain")});
      const reader = request.body?.getReader();
      let size = 0; const chunks = [];
      const limit = url.pathname === "/dashboard/upload" ? MAX_FORM_BYTES : url.pathname === "/dashboard/founder/photo" ? 327680 : 16384;
      if (!reader) return new Response("Missing form", {status:400,headers:dashboardHeaders("text/plain")});
      try {
        while (true) {
          const {done,value} = await reader.read();
          if (done) break;
          size += value.length;
          if (size > limit) { await reader.cancel(); return new Response("Request too large", {status:413,headers:dashboardHeaders("text/plain")}); }
          chunks.push(value);
        }
        request = new Request(request.url,{method:request.method,headers:request.headers,body:new Blob(chunks)});
      } catch { return new Response("Invalid request", {status:400,headers:dashboardHeaders("text/plain")}); }
    }
    // ---- Cloud Owner Dashboard Routes ----
    if (["/dashboard/setup","/dashboard/recover"].includes(url.pathname) && request.method==="GET"){
      const csrf=newCsrfValue(request),setup=url.pathname.endsWith("/setup");
      const content=setup?`<p id="setup-status" role="status">Choose a new password.</p><form id="password-setup" method="POST" action="/dashboard/setup" class="intake"><input type="hidden" name="csrf_token" value="${esc(csrf)}"><label>New password<input name="password" type="password" minlength="12" maxlength="128" autocomplete="new-password" required></label><label>Confirm password<input name="confirm_password" type="password" minlength="12" maxlength="128" autocomplete="new-password" required></label><button>Set password</button></form><script src="/dashboard/setup.js" defer></script>`:`<p>Enter the email used for your pharmacy account.</p><form method="POST" action="/dashboard/recover" class="intake"><input type="hidden" name="csrf_token" value="${esc(csrf)}"><label>Email<input name="email" type="email" required autocomplete="email"></label><button>Request reset link</button></form>`;
      return new Response(founderPage(setup?"Set password":"Reset password",content+'<p><a href="/dashboard">Return to sign in</a></p>',csrf),{headers:dashboardHeaders("text/html; charset=utf-8",{"Set-Cookie":csrfCookie(csrf)})});
    }
    if (url.pathname==="/dashboard/recover" && request.method==="POST"){
      const form=await request.formData().catch(()=>null);
      if(!form||!csrfValid(request,String(form.get("csrf_token")||"")))return new Response("Unauthorized",{status:403,headers:dashboardHeaders("text/plain")});
      const email=String(form.get("email")||"").trim();
      if(email.length<=254&&/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))await fetchWithTimeout(`${base}/auth/v1/recover?redirect_to=${encodeURIComponent(url.origin+"/dashboard/setup")}`,{method:"POST",headers:sbHeaders(env),body:JSON.stringify({email})});
      return new Response(founderPage("Check your email",'<p>If this address has an eligible account, a reset link will be sent. Check your inbox or contact the founder.</p><a href="/dashboard">Return to sign in</a>',newCsrfValue(request)),{headers:dashboardHeaders()});
    }
    if (url.pathname==="/dashboard/setup" && request.method==="POST"){
      const form=await request.formData().catch(()=>null);
      if(!form||!csrfValid(request,String(form.get("csrf_token")||"")))return new Response("Unauthorized",{status:403,headers:dashboardHeaders("text/plain")});
      const token=String(form.get("access_token")||""),password=String(form.get("password")||"");
      if(token.length>8192||!token||password.length<12||password.length>128||password!==form.get("confirm_password"))return new Response("Invalid setup",{status:400,headers:dashboardHeaders("text/plain")});
      const account=await fetchAccount(env,token);
      if(!account?.id)return new Response("Expired setup link",{status:401,headers:dashboardHeaders("text/plain")});
      const role=await fetchWithTimeout(`${base}/rest/v1/user_roles?user_id=eq.${encodeURIComponent(account.id)}&select=status`,{headers:sbHeaders(env,token)});
      if(!role?.ok||!(await role.json()).some(r=>r.status==="active"))return new Response("Account not assigned",{status:403,headers:dashboardHeaders("text/plain")});
      const updated=await fetchWithTimeout(`${base}/auth/v1/user`,{method:"PUT",headers:sbHeaders(env,token),body:JSON.stringify({password})});
      return new Response(updated?.ok?"Password updated":"Password setup failed",{status:updated?.ok?200:400,headers:dashboardHeaders("text/plain")});
    }
    if (url.pathname === "/dashboard/logout" && request.method === "POST") {
      const form = await request.formData().catch(() => null);
      if (!form) return new Response("Malformed form", {status:400,headers:dashboardHeaders("text/plain")});
      if (!csrfValid(request, String(form.get("csrf_token") || ""))) {
        return new Response("Invalid CSRF token", { status: 403, headers: dashboardHeaders("text/plain; charset=utf-8") });
      }
      return new Response(null, {
        status: 302,
        headers: dashboardHeaders("text/plain; charset=utf-8", {
          Location: "/dashboard",
          "Set-Cookie": "__Host-sb_access_token=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0",
        }),
      });
    }

    if (url.pathname === "/dashboard/login" && request.method === "POST") {
      const form = await request.formData().catch(() => null);
      if (!form) return new Response("Malformed form", {status:400,headers:dashboardHeaders("text/plain")});
      if (!csrfValid(request, String(form.get("csrf_token") || ""))) {
        return new Response(renderLoginHtml("Invalid CSRF token.", newCsrfValue(request)), {
          status: 403,
          headers: dashboardHeaders(),
        });
      }
      const email = String(form.get("email") || "").trim();
      const password = String(form.get("password") || "");
      const authResp = await fetchWithTimeout(`${base}/auth/v1/token?grant_type=password`, {
        method: "POST",
        headers: { "Content-Type": "application/json", apikey: env.SUPABASE_ANON_KEY },
        body: JSON.stringify({ email, password }),
      });
      if (!authResp || !authResp.ok) {
        return new Response(renderLoginHtml("Invalid email or password.", newCsrfValue(request)), {
          status: 401,
          headers: dashboardHeaders(),
        });
      }
      const authData = await authResp.json();
      const token = authData.access_token;
      if (!token) {
        return new Response(renderLoginHtml("Authentication provider returned no session.", newCsrfValue(request)), {
          status: 502,
          headers: dashboardHeaders(),
        });
      }
      const maxAge = Math.min(Number(authData.expires_in || 3600), 3600);
      return new Response(null, {
        status: 302,
        headers: dashboardHeaders("text/plain; charset=utf-8", {
          Location: "/dashboard",
          "Set-Cookie": sessionCookie(token, maxAge),
        }),
      });
    }

    if (url.pathname === "/dashboard/mfa" && request.method === "POST") {
      const token=getCookie(request,"__Host-sb_access_token"), form=await request.formData().catch(()=>null);
      if (!token || !form || !csrfValid(request,String(form.get("csrf_token")||""))) return new Response("Unauthorized",{status:403,headers:dashboardHeaders("text/plain")});
      const code=String(form.get("code")||"");
      const account=await fetchAccount(env,token);
      const factor=account?.factors?.find(f=>f.factor_type==="totp" && f.status==="verified");
      if (!factor || !/^\d{6}$/.test(code)) return new Response("Invalid authenticator code or factor",{status:400,headers:dashboardHeaders("text/plain")});
      const endpoint=`${base}/auth/v1/factors/${encodeURIComponent(factor.id)}`;
      const challenge=await fetchWithTimeout(endpoint+"/challenge",{method:"POST",headers:sbHeaders(env,token),body:"{}"});
      if (!challenge?.ok) return new Response("Challenge failed",{status:401,headers:dashboardHeaders("text/plain")});
      const challengeData=await challenge.json();
      const verify=await fetchWithTimeout(endpoint+"/verify",{method:"POST",headers:sbHeaders(env,token),body:JSON.stringify({challenge_id:challengeData.id,code})});
      if (!verify?.ok) return new Response(mfaPage(newCsrfValue(request),true,"Incorrect or expired code."),{status:401,headers:dashboardHeaders()});
      const session=await verify.json();
      if (!session.access_token) return new Response("MFA session unavailable",{status:502,headers:dashboardHeaders("text/plain")});
      return new Response(null,{status:303,headers:dashboardHeaders("text/plain",{Location:"/dashboard","Set-Cookie":sessionCookie(session.access_token,session.expires_in)})});
    }
    if (["/dashboard/founder/create","/dashboard/founder/profile","/dashboard/founder/link-owner","/dashboard/founder/domain","/dashboard/founder/photo","/dashboard/founder/remove-photo"].includes(url.pathname) && request.method==="POST"){
      const token=getCookie(request,"__Host-sb_access_token"),form=await request.formData().catch(()=>null);
      if(!token||!form||!csrfValid(request,String(form.get("csrf_token")||"")))return new Response("Unauthorized",{status:403,headers:dashboardHeaders("text/plain")});
      const allowed=await fetchWithTimeout(`${base}/rest/v1/rpc/is_active_founder`,{method:"POST",headers:sbHeaders(env,token),body:"{}"});
      if(!allowed?.ok||await allowed.json()!==true)return new Response("Founder MFA required",{status:403,headers:dashboardHeaders("text/plain")});
      let rpc,payload;
      const id=String(form.get("pharmacy_id")||""),confirmed=form.get("confirm")==="on";
      if(url.pathname.endsWith("/create")){
        rpc="founder_create_pharmacy";payload={p_slug:String(form.get("slug")||"").trim().toLowerCase(),p_profile:Object.fromEntries(PROFILE_FIELDS.map(([key])=>[key,String(form.get(key)||"").trim()]))};
      }else{
        if(!validUuid(id))return new Response("Invalid pharmacy",{status:400,headers:dashboardHeaders("text/plain")});
        if(url.pathname.endsWith("/profile")){
          rpc="founder_update_profile";payload={p_pharmacy_id:id,p_profile:Object.fromEntries(PROFILE_FIELDS.map(([key])=>[key,String(form.get(key)||"").trim()]).filter(([,value])=>value))};
        }else if(url.pathname.endsWith("/link-owner")){
          const userId=String(form.get("user_id")||"");
          if(!validUuid(userId))return new Response("Invalid account UUID",{status:400,headers:dashboardHeaders("text/plain")});
          rpc="founder_link_owner";payload={p_pharmacy_id:id,p_user_id:userId};
        }else if(url.pathname.endsWith("/domain")){
          const hostname=String(form.get("hostname")||"").trim().toLowerCase(),verified=form.get("verified");
          if(!confirmed||hostname===env.FALLBACK_HOST.toLowerCase()||!["true","false"].includes(verified))return new Response("Invalid or unconfirmed domain",{status:400,headers:dashboardHeaders("text/plain")});
          rpc="founder_set_domain";payload={p_pharmacy_id:id,p_hostname:hostname,p_verified:verified==="true"};
        }else if(url.pathname.endsWith("/remove-photo")){
          if(!confirmed)return new Response("Confirmation required",{status:400,headers:dashboardHeaders("text/plain")});
          rpc="founder_remove_photo";payload={p_pharmacy_id:id};
        }else{
          const file=form.get("photo_file");
          if(!confirmed||!file||typeof file.arrayBuffer!=="function"||file.size>262144||file.type!=="image/jpeg")return new Response("Prepared JPEG and confirmation required",{status:400,headers:dashboardHeaders("text/plain")});
          const bytes=new Uint8Array(await file.arrayBuffer());
          if(!validJpeg(bytes))return new Response("Invalid JPEG",{status:400,headers:dashboardHeaders("text/plain")});
          let binary="";for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192));
          rpc="founder_set_photo";payload={p_pharmacy_id:id,p_jpeg_base64:btoa(binary),p_confirm_publication:true};
        }
      }
      const result=await fetchWithTimeout(`${base}/rest/v1/rpc/${rpc}`,{method:"POST",headers:sbHeaders(env,token),body:JSON.stringify(payload)});
      return result?.ok?new Response(null,{status:303,headers:dashboardHeaders("text/plain",{Location:"/dashboard"})}):new Response("Operation rejected. Check the supplied values and current account permissions.",{status:409,headers:dashboardHeaders("text/plain")});
    }
    if (url.pathname === "/dashboard/founder/status" && request.method === "POST") {
      const token=getCookie(request,"__Host-sb_access_token"),form=await request.formData().catch(()=>null);
      if (!token || !form || !csrfValid(request,String(form.get("csrf_token")||""))) return new Response("Unauthorized",{status:403,headers:dashboardHeaders("text/plain")});
      const status=String(form.get("status")||""),id=String(form.get("pharmacy_id")||"");
      if (!["active","suspended","draft"].includes(status) || !/^[0-9a-f-]{36}$/i.test(id) || form.get("confirm_status")!=="on") return new Response("Confirmation required",{status:400,headers:dashboardHeaders("text/plain")});
      const result=await fetchWithTimeout(`${base}/rest/v1/rpc/founder_set_pharmacy_status`,{method:"POST",headers:sbHeaders(env,token),body:JSON.stringify({p_pharmacy_id:id,p_status:status})});
      return result?.ok ? new Response(null,{status:303,headers:dashboardHeaders("text/plain",{Location:"/dashboard"})}) : new Response("Status change rejected",{status:403,headers:dashboardHeaders("text/plain")});
    }
    if (url.pathname === "/dashboard" && request.method === "GET") {
      const token = getCookie(request, "__Host-sb_access_token");
      const csrf = newCsrfValue(request);
      if (!token) {
        return new Response(renderLoginHtml("", csrf), {
          status: 200,
          headers: dashboardHeaders("text/html; charset=utf-8", { "Set-Cookie": csrfCookie(csrf) }),
        });
      }
      const account=await fetchAccount(env,token);
      if (account?.id) {
        const roleResponse=await fetchWithTimeout(`${base}/rest/v1/user_roles?user_id=eq.${encodeURIComponent(account.id)}&select=role,status`,{headers:sbHeaders(env,token)});
        const role=roleResponse?.ok ? (await roleResponse.json())[0] : null;
        if (role?.role==="founder" && role.status==="active") {
          const allowed=await fetchWithTimeout(`${base}/rest/v1/rpc/is_active_founder`,{method:"POST",headers:sbHeaders(env,token),body:"{}"});
          const headers=dashboardHeaders("text/html; charset=utf-8",{"Set-Cookie":csrfCookie(csrf)});
          if (!allowed?.ok || await allowed.json()!==true) return new Response(mfaPage(csrf,Boolean(account.factors?.some(f=>f.factor_type==="totp" && f.status==="verified"))),{status:403,headers});
          const list=await fetchWithTimeout(`${base}/rest/v1/pharmacies?select=id,slug,status,public_profile,active_updated_at&order=slug.asc&limit=100`,{headers:sbHeaders(env,token)});
          if (!list?.ok) return new Response("Founder data unavailable",{status:503,headers});
          return new Response(founderListing(await list.json(),csrf),{headers});
        }
      }
      const ctx = await fetchOwnerContext(env, token);
      if (!ctx || ctx.error) {
        return new Response(renderLoginHtml((ctx && ctx.error) || "Session expired or no active pharmacy assigned.", csrf), {
          status: 401,
          headers: dashboardHeaders("text/html; charset=utf-8", { "Set-Cookie": csrfCookie(csrf) }),
        });
      }
      return new Response(renderDashboardHtml(ctx.pharmacy, ctx.items, ctx.versions, "", false, csrf), {
        status: 200,
        headers: dashboardHeaders("text/html; charset=utf-8", { "Set-Cookie": csrfCookie(csrf) }),
      });
    }

    if (url.pathname === "/dashboard/upload" && request.method === "POST") {
      const token = getCookie(request, "__Host-sb_access_token");
      const csrf = newCsrfValue(request);
      if (!token) {
        return new Response(renderLoginHtml("Please sign in first.", csrf), {
          status: 401,
          headers: dashboardHeaders("text/html; charset=utf-8", { "Set-Cookie": csrfCookie(csrf) }),
        });
      }
      const ctx = await fetchOwnerContext(env, token);
      if (!ctx || ctx.error) {
        return new Response(renderLoginHtml((ctx && ctx.error) || "Session expired.", csrf), {
          status: 401,
          headers: dashboardHeaders("text/html; charset=utf-8", { "Set-Cookie": csrfCookie(csrf) }),
        });
      }
      const form = await request.formData().catch(() => null);
      if (!form) return new Response("Malformed form", {status:400,headers:dashboardHeaders("text/plain")});
      if (!csrfValid(request, String(form.get("csrf_token") || ""))) {
        return new Response("Invalid CSRF token", { status: 403, headers: dashboardHeaders("text/plain; charset=utf-8") });
      }
      const file = form.get("csv_file");
      if (!file || typeof file.arrayBuffer !== "function") {
        return new Response(renderDashboardHtml(ctx.pharmacy, ctx.items, ctx.versions, "No CSV file uploaded.", true, csrf), {
          status: 400, headers: dashboardHeaders(),
        });
      }
      if (typeof file.size === "number" && file.size > 2 * 1024 * 1024) {
        return new Response(renderDashboardHtml(ctx.pharmacy, ctx.items, ctx.versions, "CSV exceeds 2 MB limit.", true, csrf), {
          status: 422, headers: dashboardHeaders(),
        });
      }

      let fileBytes;
      let csvText;
      try {
        fileBytes = await file.arrayBuffer();
        csvText = new TextDecoder("utf-8", { fatal: true }).decode(fileBytes);
      } catch (_err) {
        return new Response(renderDashboardHtml(ctx.pharmacy, ctx.items, ctx.versions, "CSV must be valid UTF-8 text.", true, csrf), {
          status: 422, headers: dashboardHeaders(),
        });
      }
      const parsed = parseCsvSafe(csvText);
      if (parsed.error) {
        return new Response(renderDashboardHtml(ctx.pharmacy, ctx.items, ctx.versions, parsed.error, true, csrf), {
          status: 422, headers: dashboardHeaders(),
        });
      }
      const idempotencyKey = String(form.get("idempotency_key") || "");
      if (!/^[a-zA-Z0-9_-]{16,128}$/.test(idempotencyKey)) return new Response("Invalid upload key", {status:400,headers:dashboardHeaders("text/plain")});
      const stage = await fetchWithTimeout(`${base}/rest/v1/rpc/stage_owner_inventory`, {
        method:"POST", headers:sbHeaders(env,token), body:JSON.stringify({
          p_rows:parsed.rows,p_source_sha256:await sha256Hex(fileBytes),p_idempotency_key:idempotencyKey
        })
      });
      if (!stage?.ok) return new Response(renderDashboardHtml(ctx.pharmacy,ctx.items,ctx.versions,"Unable to stage inventory. Check the file or retry.",true,csrf),{status:409,headers:dashboardHeaders()});
      const preview = await stage.json();
      return new Response(renderDashboardHtml(ctx.pharmacy,ctx.items,ctx.versions,"Preview ready.",false,csrf,preview),{status:200,headers:dashboardHeaders()});
    }

    if (url.pathname === "/dashboard/restore" && request.method === "POST") {
      const token=getCookie(request,"__Host-sb_access_token"), form=await request.formData().catch(()=>null);
      if(!token||!form||!csrfValid(request,String(form.get("csrf_token")||"")))return new Response("Unauthorized",{status:403,headers:dashboardHeaders("text/plain")});
      const id=String(form.get("version_id")||""),expected=String(form.get("expected_version_id")||"");
      if(!validUuid(id)||(expected&&!validUuid(expected))||form.get("confirm")!=="on")return new Response("Confirmation required",{status:400,headers:dashboardHeaders("text/plain")});
      const result=await fetchWithTimeout(`${base}/rest/v1/rpc/owner_restore_inventory`,{method:"POST",headers:sbHeaders(env,token),body:JSON.stringify({p_version_id:id,p_expected_version_id:expected||null})});
      return result?.ok?new Response(null,{status:303,headers:dashboardHeaders("text/plain",{Location:"/dashboard"})}):new Response("Restore rejected. Refresh the dashboard and review the current stock.",{status:409,headers:dashboardHeaders("text/plain")});
    }
    if (url.pathname === "/dashboard/publish" && request.method === "POST") {
      const token = getCookie(request,"__Host-sb_access_token");
      const csrf = newCsrfValue(request);
      const form = await request.formData().catch(() => null);
      if (!token || !form || !csrfValid(request,String(form.get("csrf_token") || ""))) return new Response("Unauthorized", {status:403,headers:dashboardHeaders("text/plain")});
      const id = String(form.get("draft_id") || "");
      if (!/^[0-9a-f-]{36}$/i.test(id) || form.get("confirm_publish") !== "on") return new Response("Confirmation required",{status:400,headers:dashboardHeaders("text/plain")});
      const publish = await fetchWithTimeout(`${base}/rest/v1/rpc/confirm_owner_inventory`,{
        method:"POST",headers:sbHeaders(env,token),body:JSON.stringify({p_draft_id:id,p_confirm_deletions:form.get("confirm_mass_deletion")==="on"})
      });
      if (!publish?.ok) return new Response("Publication could not be confirmed. Return to the dashboard and check the active stock before retrying.",{status:409,headers:dashboardHeaders("text/plain")});
      return new Response(null,{status:303,headers:dashboardHeaders("text/plain",{Location:"/dashboard"})});
    }

    // ---- Public Read-Only Pharmacy Routes ----
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("Method Not Allowed", { status: 405, headers: secHeaders("text/plain; charset=utf-8") });
    }

    const fallback=Boolean(env.FALLBACK_HOST&&url.hostname.toLowerCase()===env.FALLBACK_HOST.toLowerCase());
    const match=/^\/p\/([a-z0-9][a-z0-9-]{0,62})(\/photo)?\/?$/.exec(url.pathname);
    const photoRequest=fallback?Boolean(match?.[2]):url.pathname==="/photo";
    const lookup=fallback?match?.[1]:url.hostname.toLowerCase();
    if(!lookup||(!fallback&&url.pathname!=="/"&&url.pathname!=="/photo"))return new Response("Pharmacy not found",{status:404,headers:secHeaders("text/plain")});
    if(photoRequest){
      const resp=await fetchWithTimeout(`${base}/rest/v1/rpc/get_public_photo`,{method:"POST",headers:sbHeaders(env),body:JSON.stringify({p_lookup:lookup,p_is_hostname:!fallback})});
      if(!resp?.ok)return new Response("Photo unavailable",{status:503,headers:secHeaders("text/plain")});
      const encoded=await resp.json();
      if(!encoded)return new Response("Photo not found",{status:404,headers:secHeaders("text/plain")});
      const bytes=Uint8Array.from(atob(encoded),c=>c.charCodeAt(0));
      return new Response(request.method==="HEAD"?null:bytes,{headers:secHeaders("image/jpeg",PUBLIC_CSP,{"Cache-Control":"no-store"})});
    }
    const rpcResp=await fetchWithTimeout(`${base}/rest/v1/rpc/${fallback?"get_public_pharmacy":"get_public_pharmacy_by_host"}`,{method:"POST",headers:sbHeaders(env),body:JSON.stringify(fallback?{p_slug:lookup}:{p_hostname:lookup})});

    if (!rpcResp || !rpcResp.ok) {
      return new Response("Upstream error", { status: 503, headers: secHeaders("text/plain; charset=utf-8") });
    }

    const data = await rpcResp.json();
    if (!data) {
      return new Response("Pharmacy not found or suspended", {
        status: 404,
        headers: secHeaders("text/plain; charset=utf-8"),
      });
    }

    return new Response(renderPublicHtml(data, fallback ? `/p/${lookup}/photo` : "/photo"), {
      status: 200,
      headers: secHeaders("text/html; charset=utf-8", PUBLIC_CSP, {
        "Cache-Control": "no-cache",
      }),
    });
  },
};
