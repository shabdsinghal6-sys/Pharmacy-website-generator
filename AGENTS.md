# AGENTS.md — Pharmacy Website Generator

Resume guide for any AI agent working on `pharmacy-web-gen`.

## Separation from Hybrid AI Tooling

Reusable local AI orchestration lives separately at `../hybrid-ai-dev`. Use it only for low-risk tasks (boilerplate, unit tests, docstrings, low-risk refactors). Keep architecture, authentication, RLS policies, spreadsheet security, and deployment logic on the **primary online AI**.

## Non-Negotiable Rules

1. **No fake compliance claims**: Public fields are provisional until founder verifies official government notifications (`LEGAL_REQUIREMENTS.md`).
2. **Scope lock**: Do NOT add medicine ordering, prescription uploads, online payments, customer accounts, or delivery tracking.
3. **Security first**: Multi-tenant isolation via PostgreSQL RLS + server-side checks. Never rely on frontend-only auth. Never expose `service_role` keys or raw spreadsheets publicly.
4. **No real pharmacy data** during development — synthetic fixtures only until Phase 8 security tests pass.
5. **Founder approval required** before production deployments, paid services, or domain purchases.
6. **Least privilege**: Store local secrets in macOS Keychain; never commit `.env` or keys.

## Next Executable Task

1. Review `ARCHITECTURE.md` and `DECISIONS.md` open items with the founder (domain structure, Supabase/Cloudflare free-tier terms, official UP notification).
2. Begin **Phase 3 — Core project foundation**: initialize Git repo, Python generator skeleton (`uv` venv), SQL migrations for Supabase schema + RLS, and automated security/unit test harness.
