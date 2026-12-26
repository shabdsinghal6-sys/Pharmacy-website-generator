# Tasks & Roadmap

## Phase 0 — Environment Verification
- [x] Inspect hardware, OS, memory, storage
- [x] Verify installed tools (`python3`, `uv`, `git`, `brew`, `node`, `docker`, `ollama`)
- [x] Verify Ollama binding (`127.0.0.1:11434` only) and installed models (`qwen3:4b`, `qwen3:8b`, `qwen3.8:27b`)
- [x] Flag discrepancy: `qwen3:14b` and `:cloud` models not installed locally

## Phase 1 — Hybrid AI Development Infrastructure (`../hybrid-ai-dev`)
- [x] Build loopback-only, secret-scanning, policy-routed orchestrator + validator + zero-secret audit logger
- [x] Run unit & security tests (14/14 passing)
- [x] Complete benchmark results for `qwen3:4b` and `qwen3:8b` (`qwen3:8b` `think=false` selected: 3/4 pass, 7.15s avg, 4.8 GB VRAM, tool-calling pass)
- [ ] Optionally benchmark `qwen3.8:27b` with memory pressure monitoring
- [ ] Validate real token reduction on Phase 3+ low-risk tasks

## Phase 2 — Requirements & Architecture
- [x] Draft `ARCHITECTURE.md`, `THREAT_MODEL.md`, `LEGAL_REQUIREMENTS.md`, `DECISIONS.md`
- [ ] Founder review of open decisions (domain structure, official UP notification, hosting terms)

## Phase 3 — Core Project Foundation (Next)
- [x] Initialize Git repository + `.gitignore` + `pyproject.toml` (`uv`)
- [x] Create Supabase SQL migrations (tables, constraints, RLS, `publish_inventory_version` RPC)
- [x] Build shared spreadsheet parser + security validation module (`.xlsx`/`.csv`) + attack tests
- [x] Add a local secret-scan & automated security-gate script (`scripts/security_gate.py`)
- [ ] Test the SQL migration (`0001_initial_schema.sql`) against a real Postgres/Supabase staging database (including RLS cross-tenant attack tests).

## Phase 4–9 — Upcoming
- [x] Phase 4 (local core): Private loopback-only generator server, CSRF protection, SQLite atomic store, audit log, HTTPS-only QR wrapper
- [ ] Phase 4 (UI polish): Full HTML intake forms for adding pharmacies/uploading inventory in browser + macOS Keychain deploy token wiring
- [ ] Phase 5: Pharmacy owner dashboard (auth, import, mapping, preview, edit, publish, rollback)
- [x] Phase 6 (core): Responsive, XSS-safe, CSP-hardened public pharmacy website renderer + `_headers` bundle export + client-side search
- [ ] Phase 7: Hosting automation (staging & production, HTTPS verification, rollback)
- [ ] Phase 8: Full security & reliability validation suite (incl. backup restore test)
- [ ] Phase 9: Legal verification + pilot deployment + founder approval

## Audit remediation — 26 December 2026
- [x] Cloud owner CSV staging, diff preview, confirmation and atomic publish
- [x] Single-sheet XLSX browser conversion and server CSV validation
- [x] Founder AAL2 gate, pharmacy creation, invited account linking, domain approval, photo publication/removal
- [x] Account setup and recovery UI, archived owner restore
- [x] Mobile responsive design updates and automated browser test suite
- [x] Rate binding configuration, readiness endpoint and disposable backup/restore drill in CI
- [x] Government press release located and evidence recorded
- [ ] Verify latest automated checks, actual Supabase/Cloudflare staging, DNS, SMTP, founder MFA bootstrap
- [ ] Verify provider limits, alerts, off-site encrypted live backups and live restore
- [ ] Obtain signed UP circular and any amendments; secure legal sign-off
- [ ] Hospital-specific pricing support and complete cloud incremental/manual edits if in product scope
- [ ] Founder production approval, merge and controlled deployment
