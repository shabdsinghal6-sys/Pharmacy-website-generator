# Pharmacy Website Generator (`pharmacy-web-gen`)

Private local generator (runs on macOS) + cloud multi-tenant platform (public pharmacy sites, pharmacy owner dashboard, founder dashboard) designed to launch a pharmacy website in ~20 minutes with minimal/₹0 initial infrastructure cost.

> **Legal Notice:** Public disclosure fields are provisional and based on unverified social-media claims regarding purported Uttar Pradesh medical shop requirements. This repository does **not** guarantee legal compliance. See [LEGAL_REQUIREMENTS.md](LEGAL_REQUIREMENTS.md).

## Four System Interfaces

1. **Private Website Generator** (local-only, `127.0.0.1`) — register pharmacy, validate inputs, upload permitted photos, generate preview, run security checks, create owner account, deploy, generate verified QR code.
2. **Founder Dashboard** (authenticated, MFA, audited) — pharmacy registry, site health, inventory update timestamps, failed uploads, suspension/recovery, deployment logs, alerts, backup status.
3. **Pharmacy Owner Dashboard** (cloud, independent of MacBook) — login/recovery, upload `.xlsx`/`.csv`, column mapping, diff preview, full vs incremental mode, manual edit, atomic publish, history, rollback.
4. **Public Pharmacy Website** (cloud, mobile-first, read-only) — approved disclosures, medicine search, latest inventory update timestamp, stable HTTPS URL.

## Key Documents

- [AGENTS.md](AGENTS.md) — resume instructions for AI agents
- [ARCHITECTURE.md](ARCHITECTURE.md) — multi-tenant architecture, DB schema, atomic inventory versioning, hosting comparison
- [THREAT_MODEL.md](THREAT_MODEL.md) — STRIDE threats, spreadsheet attack defenses, tenant isolation & RLS rules
- [LEGAL_REQUIREMENTS.md](LEGAL_REQUIREMENTS.md) — provisional disclosure checklist & pre-launch verification items
- [DECISIONS.md](DECISIONS.md) — ADRs, rejected alternatives, cost/limit notes
- [TASKS.md](TASKS.md) & [PROGRESS.md](PROGRESS.md) — current phase status and next executable tasks

## Status

- Phase 0 (Environment verification): Complete
- Phase 1 (Reusable hybrid AI infra in `../hybrid-ai-dev`): Built & benchmarking
- Phase 2 (Requirements, architecture, threat model): Drafted — awaiting founder review of open legal/domain/hosting decisions
- Phase 3+ (Implementation): Ready to begin once Phase 2 decisions are confirmed
