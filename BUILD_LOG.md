# Build Log — `pharmacy-web-gen`

Complete record of steps performed, how each component was built, verification results, and commits.

## Phase 2 — Architecture, Threat Model & Decisions (`1cb75b5`)
- Separated reusable AI tooling (`../hybrid-ai-dev`) from product code (`./pharmacy-web-gen`).
- Chose shared multi-tenant backend + PostgreSQL RLS over per-pharmacy infrastructure (`DECISIONS.md`).
- Documented STRIDE threat model (`THREAT_MODEL.md`), provisional legal checklist (`LEGAL_REQUIREMENTS.md` — unverified UP reel claims), roadmap (`TASKS.md`), and progress (`PROGRESS.md`).

## Phase 3 — Core Foundation & Security Hardening (`e3be25e`)
- `supabase/migrations/0001_initial_schema.sql`: Multi-tenant PostgreSQL schema with `ENABLE` + `FORCE ROW LEVEL SECURITY`, pinned `search_path` helpers, `get_public_pharmacy(p_slug)` read projection, and atomic `publish_inventory_version(...)` RPC (optimistic locking + idempotency + audit log).
- `src/pharmacy_platform/spreadsheet.py`: Hardened CSV/XLSX parser rejecting macros (`.xlsm`, `vbaProject.bin`), zip bombs, DTD/ENTITY XML, external relationships, formula cells, HTML/XSS tags, duplicate keys, and invalid/negative quantities; deterministic `full_replacement` vs `incremental` diff with 25% mass-deletion warning.
- `src/pharmacy_platform/validators.py`: Slug, profile, and image magic-byte validation.
- Tests: **12/12** passing (`tests/test_spreadsheet.py`, `tests/test_validators.py`).

## Phase 4 & 6 — Local Generator, Public Site Renderer & Security Gate (`680d87c`)
- `src/pharmacy_platform/renderer.py`: Responsive, XSS-safe static site generator (HTML + `</script>` breakout escaping, configurable `visible_fields`, separate `styles.css`/`app.js`, Cloudflare `_headers` with strict CSP).
- `src/pharmacy_platform/local_store.py`: Local SQLite store with atomic versioned publish, rollback, and audit logs.
- `src/pharmacy_platform/qr.py`: HTTPS-only QR wrapper (optional `qrcode[pil]`; refuses fake QR output).
- `src/pharmacy_platform/generator_server.py`: Loopback-only (`127.0.0.1`) HTTP server with CSRF tokens and security headers.
- `scripts/security_gate.py`: Static secret/unsafe-pattern scan + full test suite.
- Tests: **16/16** passing, security gate clean.

## Phase 4/5 UI & Live Browser Preview (`97f3505`, `e1abc49`)
- Added browser forms for pharmacy registration, owner dashboard (CSV template download, column mapping, dry-run diff preview, manual add/edit, version history & rollback).
- Added `scripts/seed_demo.py` seeding synthetic `sunrise-medical-demo` (8 sample medicines).
- Verified all 3 pages in built-in browser; fixed two CSP console warnings (`frame-ancestors` in `<meta>` and inline header `style`).

## Suspend / Reactivate & Custom Domain Decision (`6cd513f`, `c992ca7`)
- Added `set_pharmacy_status()`, `POST /api/pharmacies/<slug>/status`, and **Suspend / Reactivate** toggle blocking `/preview/<slug>/` with HTTP `403`.
- Recorded **ADR-005** selecting **Option C** (pharmacy-owned custom domains via Cloudflare for SaaS).

## Phase 7 — Cloudflare Worker Scaffold (`cdc8379`)
- `platform/src/worker.js`: Multi-tenant read-only edge worker using only `SUPABASE_ANON_KEY`, supporting custom hostnames + `/p/<slug>` fallback, strict CSP/HSTS/XSS escaping, and `/healthz`.
- `platform/wrangler.toml` & `DEPLOYMENT.md`: Secrets managed via `wrangler secret put` (never committed).
- Verified syntax with `node --check platform/src/worker.js`.

## Remaining Local Features & Operational Docs
- `src/pharmacy_platform/keychain.py`: macOS Keychain helper (`security` CLI) for local credential storage without plaintext files.
- `delete_pharmacy()` in `local_store.py` & `POST /api/pharmacies/<slug>/delete` + UI **Delete** button (requires exact typed slug; audit log preserved).
- Added `RECOVERY.md` and `TEST_PLAN.md` completing the operational documentation baseline.

## Phase 7 — Staging Cloudflare Worker Deployed
- Deployed `pharmacy-web-platform` to `https://pharmacy-web-platform.shabdsinghal8.workers.dev` (Version ID `c02bd690-5792-444e-b6b5-645958746f8f`).
- Initial immediate `curl` returned TLS handshake failure (normal briefly while Cloudflare provisions the new subdomain cert).
- Verified live HTTPS: `/healthz` returned `HTTP/2 200 {"ok":true}` with all security headers (`HSTS`, `CSP`, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`).
- Verified live Worker → Supabase RPC after `0001_initial_schema.sql` migration: `/p/nonexistent-check` returned `HTTP/2 404 Pharmacy not found or suspended` (clean RPC response, no `503` error).

## Option C Custom Domain Support (`0002_custom_domains.sql`)
- Added `pharmacy_domains` table with `ENABLE` + `FORCE ROW LEVEL SECURITY` (founder-only management) and upgraded `get_public_pharmacy(p_slug)` to resolve either a slug or a verified custom hostname.




