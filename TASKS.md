# Tasks & Roadmap

## Phase 0 — Environment Verification
- [x] Inspect hardware, OS, memory, storage
- [x] Verify installed tools (`python3`, `uv`, `git`, `brew`, `node`, `docker`, `ollama`)
- [x] Verify Ollama binding (`127.0.0.1:11434` only) and installed models (`qwen3:4b`, `qwen3:8b`, `qwen3.8:27b`)
- [x] Flag discrepancy: `qwen3:14b` and `:cloud` models not installed locally

## Phase 1 — Hybrid AI Development Infrastructure (`../hybrid-ai-dev`)
- [x] Build loopback-only, secret-scanning, policy-routed orchestrator + validator + zero-secret audit logger
- [x] Run unit & security tests (14/14 passing)
- [ ] Complete benchmark results for `qwen3:4b` and `qwen3:8b` (running)
- [ ] Optionally benchmark `qwen3.8:27b` with memory pressure monitoring
- [ ] Validate real token reduction on Phase 3+ low-risk tasks

## Phase 2 — Requirements & Architecture
- [x] Draft `ARCHITECTURE.md`, `THREAT_MODEL.md`, `LEGAL_REQUIREMENTS.md`, `DECISIONS.md`
- [ ] Founder review of open decisions (domain structure, official UP notification, hosting terms)

## Phase 3 — Core Project Foundation (Next)
- [ ] Initialize Git repository + `.gitignore` + `pyproject.toml` (`uv`)
- [ ] Create Supabase SQL migrations (tables, constraints, RLS, `publish_inventory_version` RPC)
- [ ] Build shared spreadsheet parser + security validation module (`.xlsx`/`.csv`) + attack tests
- [ ] Set up automated test runner + secret check script

## Phase 4–9 — Upcoming
- [ ] Phase 4: Local private generator + founder dashboard + QR code generation
- [ ] Phase 5: Pharmacy owner dashboard (auth, import, mapping, preview, edit, publish, rollback)
- [ ] Phase 6: Public pharmacy website template (responsive, escaped, CSP-hardened, searchable)
- [ ] Phase 7: Hosting automation (staging & production, HTTPS verification, rollback)
- [ ] Phase 8: Full security & reliability validation suite (incl. backup restore test)
- [ ] Phase 9: Legal verification + pilot deployment + founder approval
