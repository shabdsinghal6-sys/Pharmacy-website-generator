# Progress Log

## 2026-12-21
- **Phase 0 verified**: Apple M5 Pro, 24 GB RAM, 656 GiB free disk, macOS 27.2.1; Python 3.14.7, `uv`, Git 2.55.0, Homebrew 7.0.7, Node v26.7.0, Docker 29.7.2 (stopped), Ollama 0.40.25 (`127.0.0.1:11434` only).
- **Phase 1 benchmarked (`../hybrid-ai-dev`)**: `qwen3:8b` (`think=false`) achieved **3/4** pass rate (7.15s avg, 26.9 tok/s, 4.8 GB VRAM, tool-calling **pass**). `qwen3:4b` scored 0/4 (tool-calling **fail**, hits length limit). `think=true` exhausted the 600-token cap. Policy updated to route all local slots to `qwen3:8b` (`think=false`).
- **Phase 2–3 foundation**: Schema + `FORCE RLS` + atomic publish RPC (`0001_initial_schema.sql`), hardened CSV/XLSX parser & diff engine, validators, local security gate (`scripts/security_gate.py`).
- **Phase 4 & 6 core built**: XSS-safe CSP-hardened public website renderer (`renderer.py`, separate `app.js`/`styles.css`/`_headers`), loopback-only generator server with CSRF & SQLite atomic store (`generator_server.py`, `local_store.py`), HTTPS-only QR wrapper (`qr.py`).
- **Verification**: `pharmacy-web-gen` **16/16** tests + security gate passed; `hybrid-ai-dev` **14/14** tests.
- **Next**: Browser intake/upload UI polish + Phase 5 owner dashboard + staging Supabase/Cloudflare wiring once founder confirms domain strategy, cloud accounts, and official UP legal notification.
