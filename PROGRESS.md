# Progress Log

## 2026-12-21
- **Phase 0 verified**: Apple M5 Pro, 24 GB RAM, 656 GiB free disk, macOS 27.2.1; Python 3.14.7, `uv`, Git 2.55.0, Homebrew 7.0.7, Node v26.7.0, Docker 29.7.2 (stopped), Ollama 0.40.25 (`127.0.0.1:11434` only).
- **Phase 1 benchmarked (`../hybrid-ai-dev`)**: `qwen3:8b` (`think=false`) achieved **3/4** pass rate (7.15s avg, 26.9 tok/s, 4.8 GB VRAM, tool-calling **pass**). `qwen3:4b` scored 0/4 (tool-calling **fail**, hits length limit). `think=true` exhausted the 600-token cap. Policy updated to route all local slots to `qwen3:8b` (`think=false`).
- **Phase 2–3 foundation**: Schema + `FORCE RLS` + atomic publish RPC (`0001_initial_schema.sql`), hardened CSV/XLSX parser & diff engine, validators, local security gate (`scripts/security_gate.py`).
- **Phase 4 & 6 core built**: XSS-safe CSP-hardened public website renderer (`renderer.py`, separate `app.js`/`styles.css`/`_headers`), loopback-only generator server with CSRF & SQLite atomic store (`generator_server.py`, `local_store.py`), HTTPS-only QR wrapper (`qr.py`).
- **Verification**: `pharmacy-web-gen` **16/16** tests + security gate passed; `hybrid-ai-dev` **14/14** tests.
- **Next**: Browser intake/upload UI polish + Phase 5 owner dashboard + staging Supabase/Cloudflare wiring once founder confirms domain strategy, cloud accounts, and official UP legal notification.

## 2026-12-26 — Audit remediation and follow-up
- Remediation branch and draft PR #1 created; initial Python, Worker and disposable PostgreSQL CI passed.
- Added public allowlist, hostname isolation, CSRF/session protections, DB-enforced AAL2 founder permissions, transactional owner preview/publish, responsive local/cloud layouts.
- Follow-up: single-sheet XLSX conversion with bounded ZIP/XML validation, account setup/recovery, founder draft creation, owner linking, manually approved domains, managed photo publish/remove, archived owner restore, paginated stock, rate limits and readiness probe.
- Added isolated database onboarding/rollback/backup tests and Chromium mobile/import/photo regression suite. Consult current Actions results; no claim of live environment verification.
- Official UP government press release located; signed original October order not located. Hospital pricing disclosures remain outside current retail template.
- Remaining: provision and test live staging, configure SMTP, MFA enrollment and Cloudflare DNS/HTTPS/rate controls, live backup and monitoring, signed circular and founder approval. No production deployment.

- Added private draft stock preparation before activation and audited founder profile corrections (migration 0008).

- Provisioned separate `pharmacy-staging` Supabase project (Mumbai, free plan), applied migrations 0001–0008 and passed transactional security fixtures. Hosted Supabase's direct API-role grants differ from disposable PostgreSQL defaults; migration 0009 explicitly removes direct write/TRUNCATE privileges and unnecessary RPC access and adds foreign-key indexes. Staging Worker deployed with isolated rate namespaces 730101–730103; production resources were not changed.

- Staging readiness returned ok; browser confirmed the dummy public profile and dashboard sign-in. Fixed a live public CSP stylesheet failure and verified the corrected computed styles. Added reproducible staging config and documented remaining provider-auth and production gates in STAGING.md.
