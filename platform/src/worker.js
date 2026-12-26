/**
 * Multi-tenant Cloudflare Worker serving:
 *   1. Public read-only pharmacy websites (Option C custom domains + /p/<slug>)
 *   2. Cloud Owner Dashboard (/dashboard) backed by Supabase Auth + FORCE RLS
 *
 * Uses ONLY SUPABASE_URL and SUPABASE_ANON_KEY. Never holds a service_role key.
 */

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
  "default-src 'none'; style-src 'unsafe-inline'; script-src 'none'; img-src 'self' data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

const FORMULA_PREFIXES = ["=", "+", "-", "@", "\t", "\r"];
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

function renderPublicHtml(data) {
  const profile = data.public_profile && typeof data.public_profile === "object" ? data.public_profile : {};
  const name = esc(profile.pharmacy_name || data.slug);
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
  const safeJson = JSON.stringify(inventory)
    .replaceAll("<", "\\u003c").replaceAll(">", "\\u003e").replaceAll("&", "\\u0026")
    .replaceAll("\u2028", "\\u2028").replaceAll("\u2029", "\\u2029");
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${name} — Public Pharmacy Information</title><link rel="stylesheet" href="/public.css"></head>
<body><main class="container"><header class="hero"><p class="eyebrow">Verified public information</p><h1>${name}</h1>
<span class="badge">Last inventory update: ${updated}</span><div class="meta-grid">${meta || '<p class="muted">No public profile details have been published.</p>'}</div></header>
<section class="card" aria-label="Medicine stock"><div class="toolbar"><div><h2>Medicine stock</h2><p class="muted">Latest published inventory</p></div><span id="result-count" class="badge">0 item(s)</span></div>
<label for="search">Search medicine, strength, or manufacturer</label><input id="search" type="search" placeholder="Start typing to filter stock" autocomplete="off">
<div class="table-wrap"><table><caption class="sr-only">Available medicine stock</caption><thead><tr><th>Medicine</th><th>Strength</th><th>Manufacturer</th><th>Quantity</th></tr></thead><tbody id="inventory-body"></tbody></table></div></section>
<footer>Public read-only pharmacy listing.</footer></main><script id="inventory-data" type="application/json">${safeJson}</script><script src="/public.js" defer></script></body></html>`;
}

const PUBLIC_CSS = String.raw`:root{--bg:#f4f7fb;--card:#fff;--ink:#12202e;--muted:#526274;--accent:#0f6e56;--soft:#e6f4f0;--border:#d9e2ec}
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
    </form>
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
  for (let i = 0; i < csvText.length; i++) {
    const ch = csvText[i];
    if (quoted) {
      if (ch === '"' && csvText[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"' && field.length === 0) {
      quoted = true;
    } else if (ch === ",") {
      row.push(field.trim()); field = "";
    } else if (ch === "\n") {
      row.push(field.trim()); field = "";
      if (row.some((value) => value.length > 0)) rows.push(row);
      row = [];
    } else if (ch !== "\r") {
      field += ch;
    }
  }
  if (quoted) return { error: "CSV contains an unterminated quoted field." };
  row.push(field.trim());
  if (row.some((value) => value.length > 0)) rows.push(row);

  if (rows.length < 2) return { error: "CSV must include a header row and at least one medicine row." };
  if (rows.length > 5001) return { error: "CSV exceeds 5,000 row limit." };

  const headers = rows[0].map((h) => h.trim());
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
    const values = {
      medicine_name: cols[idx.medicine_name] || "",
      strength: cols[idx.strength] || "",
      manufacturer: cols[idx.manufacturer] || "",
    };
    for (const [label, value] of Object.entries(values)) {
      if (!value || value.length > 200 || formulaPrefixes.includes(value[0]) || HTML_TAG_RE.test(value)) {
        return { error: `Row ${i + 1}: invalid ${label}` };
      }
    }
    const qtyRaw = cols[idx.quantity] || "";
    if (!/^\d+$/.test(qtyRaw)) return { error: `Row ${i + 1}: quantity must be a non-negative integer` };
    const quantity = Number(qtyRaw);
    if (!Number.isSafeInteger(quantity) || quantity > 1000000) {
      return { error: `Row ${i + 1}: quantity out of range` };
    }
    const norm = (value) => value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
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

function renderDashboardHtml(pharmacy, items, versions, notice = "", isError = false, csrfToken = "") {
  const name = esc((pharmacy.public_profile || {}).pharmacy_name || pharmacy.slug);
  const invRows = items
    .map(
      (i) => `<tr><td>${esc(i.medicine_name)}</td><td>${esc(i.strength)}</td><td>${esc(i.manufacturer)}</td><td>${esc(i.quantity)}</td></tr>`
    )
    .join("");
  const verRows = versions
    .map(
      (v) => `<tr><td>v${esc(v.version_number)}</td><td>${esc(v.mode)}</td><td>${esc(v.status)}</td><td>${esc(v.row_count)}</td><td>${esc(v.published_at || "")}</td></tr>`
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
    .card{background:#fff;border:1px solid #dce4ec;border-radius:12px;padding:1.25rem;margin-bottom:1rem}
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
        Public page: <a href="/p/${esc(pharmacy.slug)}">/p/${esc(pharmacy.slug)}</a> ·
        Last updated: ${esc(pharmacy.active_updated_at || "Never")}
      </p>
    </div>
    <form method="POST" action="/dashboard/logout"><input type="hidden" name="csrf_token" value="${esc(csrfToken)}"><button class="sec" type="submit">Sign Out</button></form>
  </div>

  ${notice ? `<div class="card"><p class="${isError ? "err" : "ok"}" style="margin:0">${esc(notice)}</p></div>` : ""}

  <div class="card">
    <h2 style="margin-top:0;font-size:1.1rem">Upload &amp; Publish CSV Inventory</h2>
    <p style="color:#526274;font-size:.85rem">Columns: <code>medicine_name,strength,manufacturer,quantity</code> (full replacement, atomic swap).</p>
    <form method="POST" action="/dashboard/upload" enctype="multipart/form-data">
      <input type="hidden" name="csrf_token" value="${esc(csrfToken)}">
      <input type="hidden" name="idempotency_key" value="${crypto.randomUUID()}">
      <label for="csv_file">Inventory CSV</label>
      <input id="csv_file" type="file" name="csv_file" accept=".csv" required>
      <label style="display:flex;gap:.5rem;align-items:center;margin-top:.75rem">
        <input type="checkbox" name="confirm_publish" required>
        I reviewed this file and authorize publishing this full replacement.
      </label>
      <label style="display:flex;gap:.5rem;align-items:center;margin-top:.5rem">
        <input type="checkbox" name="confirm_mass_deletion" required>
        I understand medicines missing from the file may be removed.
      </label>
      <button type="submit">Validate &amp; Publish</button>
    </form>
  </div>

  <div class="card">
    <h2 style="margin-top:0;font-size:1.1rem">Active Inventory (${items.length})</h2>
    <table>
      <thead><tr><th>Medicine</th><th>Strength</th><th>Manufacturer</th><th>Qty</th></tr></thead>
      <tbody>${invRows || '<tr><td colspan="4">No inventory published yet.</td></tr>'}</tbody>
    </table>
  </div>

  <div class="card">
    <h2 style="margin-top:0;font-size:1.1rem">Recent Versions</h2>
    <table>
      <thead><tr><th>Version</th><th>Mode</th><th>Status</th><th>Rows</th><th>Published</th></tr></thead>
      <tbody>${verRows || '<tr><td colspan="5">No versions yet.</td></tr>'}</tbody>
    </table>
  </div>
</body>
</html>`;
}

async function fetchOwnerContext(env, token) {
  const base = env.SUPABASE_URL.replace(/\/$/, "");
  const headers = sbHeaders(env, token);

  const roleResp = await fetchWithTimeout(`${base}/rest/v1/user_roles?select=role,pharmacy_id,status&limit=1`, { headers });
  if (!roleResp || !roleResp.ok) return { error: `user_roles query failed (HTTP ${roleResp.status})` };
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
  if (!phResp || !phResp.ok) return { error: `pharmacies query failed (HTTP ${phResp.status})` };
  const pharmacies = await phResp.json();
  const pharmacy = pharmacies[0];
  if (!pharmacy) return { error: "Linked pharmacy not visible under RLS" };

  let items = [];
  if (pharmacy.active_inventory_version_id) {
    const itResp = await fetchWithTimeout(
      `${base}/rest/v1/inventory_items?version_id=eq.${encodeURIComponent(pharmacy.active_inventory_version_id)}&select=medicine_name,strength,manufacturer,quantity&order=medicine_name.asc`,
      { headers }
    );
    if (itResp && itResp.ok) items = await itResp.json();
  }

  const vResp = await fetchWithTimeout(
    `${base}/rest/v1/inventory_versions?pharmacy_id=eq.${encodeURIComponent(pharmacy.id)}&select=id,version_number,mode,status,row_count,published_at&order=version_number.desc&limit=10`,
    { headers }
  );
  const versions = vResp && vResp.ok ? await vResp.json() : [];

  return { pharmacy, items, versions };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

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

    if (!env.SUPABASE_URL || !env.SUPABASE_ANON_KEY) {
      return new Response("Platform not configured", {
        status: 503,
        headers: secHeaders("text/plain; charset=utf-8"),
      });
    }

    const base = env.SUPABASE_URL.replace(/\/$/, "");

    // ---- Cloud Owner Dashboard Routes ----
    if (url.pathname === "/dashboard/logout" && request.method === "POST") {
      const form = await request.formData();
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
      const form = await request.formData();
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
          "Set-Cookie": "__Host-sb_access_token=" + encodeURIComponent(token) + "; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=" + maxAge,
        }),
      });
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
      const form = await request.formData();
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
      if (String(form.get("confirm_publish") || "") !== "on" ||
          String(form.get("confirm_mass_deletion") || "") !== "on") {
        return new Response(renderDashboardHtml(ctx.pharmacy, ctx.items, ctx.versions, "Both publication and full-replacement confirmations are required.", true, csrf), {
          status: 400, headers: dashboardHeaders(),
        });
      }

      const idempotencyKey = String(form.get("idempotency_key") || "").trim();
      if (!/^[a-zA-Z0-9_-]{16,128}$/.test(idempotencyKey)) {
        return new Response(renderDashboardHtml(ctx.pharmacy, ctx.items, ctx.versions, "Invalid upload idempotency key.", true, csrf), {
          status: 400, headers: dashboardHeaders(),
        });
      }

      const existingKeys = new Set(ctx.items.map((item) =>
        String(item.medicine_name).toLowerCase() + "::" +
        String(item.strength).toLowerCase() + "::" +
        String(item.manufacturer).toLowerCase()
      ));
      const incomingKeys = new Set(parsed.rows.map((item) =>
        String(item.medicine_name).toLowerCase() + "::" +
        String(item.strength).toLowerCase() + "::" +
        String(item.manufacturer).toLowerCase()
      ));
      const removedCount = [...existingKeys].filter((key) => !incomingKeys.has(key)).length;
      if (existingKeys.size > 0 && removedCount / existingKeys.size > 0.25 &&
          String(form.get("confirm_mass_deletion") || "") !== "on") {
        return new Response(renderDashboardHtml(ctx.pharmacy, ctx.items, ctx.versions, "This upload would remove more than 25% of existing medicines.", true, csrf), {
          status: 409, headers: dashboardHeaders(),
        });
      }

      const headers = sbHeaders(env, token);
      const duplicateResp = await fetchWithTimeout(
        `${base}/rest/v1/inventory_versions?idempotency_key=eq.${encodeURIComponent(idempotencyKey)}&select=id,status&limit=1`,
        { headers }
      );
      if (duplicateResp && duplicateResp.ok) {
        const duplicateRows = await duplicateResp.json();
        if (duplicateRows[0]?.status === "published") {
          const fresh = await fetchOwnerContext(env, token);
          return new Response(renderDashboardHtml(fresh.pharmacy, fresh.items, fresh.versions, "This upload was already published.", false, csrf), {
            status: 200, headers: dashboardHeaders(),
          });
        }
        if (duplicateRows[0]) {
          return new Response(renderDashboardHtml(ctx.pharmacy, ctx.items, ctx.versions, "This upload is already being processed.", true, csrf), {
            status: 409, headers: dashboardHeaders(),
          });
        }
      }

      const sourceSha256 = await sha256Hex(fileBytes);
      const nextVer = (ctx.versions[0]?.version_number || 0) + 1;
      const vResp = await fetchWithTimeout(`${base}/rest/v1/inventory_versions`, {
        method: "POST", headers: { ...headers, Prefer: "return=representation" },
        body: JSON.stringify({
          pharmacy_id: ctx.pharmacy.id, version_number: nextVer, mode: "full_replacement",
          status: "draft", row_count: parsed.rows.length, source_file_sha256: sourceSha256,
          idempotency_key: idempotencyKey,
        }),
      });
      if (!vResp || !vResp.ok) {
        return new Response(renderDashboardHtml(ctx.pharmacy, ctx.items, ctx.versions, "Failed to create draft version.", true, csrf), {
          status: 500, headers: dashboardHeaders(),
        });
      }
      const [draft] = await vResp.json();

      const iResp = await fetchWithTimeout(`${base}/rest/v1/inventory_items`, {
        method: "POST", headers,
        body: JSON.stringify(parsed.rows.map((row) => ({ ...row, version_id: draft.id, pharmacy_id: ctx.pharmacy.id }))),
      });
      if (!iResp || !iResp.ok) {
        return new Response(renderDashboardHtml(ctx.pharmacy, ctx.items, ctx.versions, "Failed to stage inventory items. Live site unchanged.", true, csrf), {
          status: 500, headers: dashboardHeaders(),
        });
      }

      const pubResp = await fetchWithTimeout(`${base}/rest/v1/rpc/publish_inventory_version`, {
        method: "POST", headers,
        body: JSON.stringify({
          p_pharmacy_id: ctx.pharmacy.id, p_target_version_id: draft.id,
          p_expected_active_version_id: ctx.pharmacy.active_inventory_version_id,
          p_idempotency_key: idempotencyKey,
        }),
      });
      if (!pubResp || !pubResp.ok) {
        return new Response(renderDashboardHtml(ctx.pharmacy, ctx.items, ctx.versions, "Publish conflict or error. The live site was not changed.", true, csrf), {
          status: 409, headers: dashboardHeaders(),
        });
      }

      const fresh = await fetchOwnerContext(env, token);
      if (!fresh || fresh.error) {
        return new Response("Published, but dashboard refresh failed.", { status: 200, headers: dashboardHeaders("text/plain; charset=utf-8") });
      }
      return new Response(renderDashboardHtml(fresh.pharmacy, fresh.items, fresh.versions, "Inventory published successfully.", false, csrf), {
        status: 200, headers: dashboardHeaders(),
      });
    }

    // ---- Public Read-Only Pharmacy Routes ----
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("Method Not Allowed", { status: 405, headers: secHeaders("text/plain; charset=utf-8") });
    }

    const slug = resolveSlug(url, env);
    if (!slug) {
      return new Response("Pharmacy not specified", { status: 404, headers: secHeaders("text/plain; charset=utf-8") });
    }

    let rpcResp;
    try {
      rpcResp = await fetchWithTimeout(`${base}/rest/v1/rpc/get_public_pharmacy`, {
        method: "POST",
        headers: sbHeaders(env),
        body: JSON.stringify({ p_slug: slug }),
      });
    } catch (_err) {
      return new Response("Upstream temporarily unavailable", {
        status: 503,
        headers: secHeaders("text/plain; charset=utf-8"),
      });
    }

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

    return new Response(renderPublicHtml(data), {
      status: 200,
      headers: secHeaders("text/html; charset=utf-8", PUBLIC_CSP, {
        "Cache-Control": "public, max-age=60, stale-while-revalidate=30",
      }),
    });
  },
};
