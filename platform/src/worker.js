/**
 * Multi-tenant Cloudflare Worker serving public read-only pharmacy websites.
 * Supports Option C (pharmacy-owned custom domains via Cloudflare for SaaS)
 * plus optional fallback path routing (/p/<slug>) for staging/QA.
 *
 * Uses ONLY the public Supabase anon key calling the read-only RPC
 * `get_public_pharmacy(p_slug)`. Never holds a service_role key.
 */

const CSP =
  "default-src 'none'; style-src 'unsafe-inline'; script-src 'none'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

function secHeaders(contentType = "text/html; charset=utf-8") {
  return {
    "Content-Type": contentType,
    "Content-Security-Policy": CSP,
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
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

function resolveSlug(requestUrl, env) {
  const host = requestUrl.hostname.toLowerCase();
  const pathParts = requestUrl.pathname.split("/").filter(Boolean);

  // Fallback path routing for staging/QA: /p/<slug>
  if (pathParts[0] === "p" && pathParts[1]) {
    return pathParts[1].toLowerCase();
  }

  // Option C: custom hostname lookup (expects slug mapping or host-derived slug)
  if (env.FALLBACK_HOST && host === env.FALLBACK_HOST.toLowerCase()) {
    return null;
  }
  return host;
}

function renderPublicHtml(data) {
  const profile = data.public_profile || {};
  const name = esc(profile.pharmacy_name || data.slug);
  const updated = esc(data.active_updated_at || "Not yet published");
  const rows = (data.inventory || [])
    .map(
      (i) =>
        `<tr><td>${esc(i.medicine_name)}</td><td>${esc(i.strength)}</td><td>${esc(i.manufacturer)}</td><td>${esc(i.quantity)}</td></tr>`
    )
    .join("");

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${name}</title>
  <style>
    body{font-family:system-ui,sans-serif;max-width:960px;margin:0 auto;padding:1.25rem;background:#f6f8fb;color:#12202e}
    .card{background:#fff;border:1px solid #dce4ec;border-radius:12px;padding:1.25rem;margin-bottom:1rem}
    table{width:100%;border-collapse:collapse}
    th,td{text-align:left;padding:.5rem;border-bottom:1px solid #dce4ec}
    .badge{display:inline-block;padding:.2rem .6rem;border-radius:999px;background:#e6f4f0;color:#0f6e56;font-size:.8rem;font-weight:600}
  </style>
</head>
<body>
  <div class="card">
    <h1>${name}</h1>
    <p>${esc(profile.address || "")}</p>
    <span class="badge">Last Inventory Update: ${updated}</span>
  </div>
  <div class="card">
    <table>
      <thead><tr><th>Medicine</th><th>Strength</th><th>Manufacturer</th><th>Qty</th></tr></thead>
      <tbody>${rows || '<tr><td colspan="4">No inventory published yet.</td></tr>'}</tbody>
    </table>
  </div>
</body>
</html>`;
}

export default {
  async fetch(request, env) {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("Method Not Allowed", { status: 405, headers: secHeaders("text/plain; charset=utf-8") });
    }

    const url = new URL(request.url);
    if (url.pathname === "/healthz") {
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: secHeaders("application/json; charset=utf-8"),
      });
    }

    if (!env.SUPABASE_URL || !env.SUPABASE_ANON_KEY) {
      return new Response("Platform not configured", {
        status: 503,
        headers: secHeaders("text/plain; charset=utf-8"),
      });
    }

    const slug = resolveSlug(url, env);
    if (!slug) {
      return new Response("Pharmacy not specified", {
        status: 404,
        headers: secHeaders("text/plain; charset=utf-8"),
      });
    }

    const rpcUrl = `${env.SUPABASE_URL.replace(/\/$/, "")}/rest/v1/rpc/get_public_pharmacy`;
    let rpcResp;
    try {
      rpcResp = await fetch(rpcUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          apikey: env.SUPABASE_ANON_KEY,
          Authorization: `Bearer ${env.SUPABASE_ANON_KEY}`,
        },
        body: JSON.stringify({ p_slug: slug }),
      });
    } catch (_err) {
      return new Response("Upstream temporarily unavailable", {
        status: 503,
        headers: secHeaders("text/plain; charset=utf-8"),
      });
    }

    if (!rpcResp.ok) {
      return new Response("Upstream error", {
        status: 503,
        headers: secHeaders("text/plain; charset=utf-8"),
      });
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
      headers: secHeaders("text/html; charset=utf-8"),
    });
  },
};
