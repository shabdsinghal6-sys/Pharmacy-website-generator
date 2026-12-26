# Security, Reliability & Design Remediation

## Implemented on audit-remediation

- Public profile allowlist, normalized hostname constraints, tenant/version consistency trigger.
- Trusted dashboard hostname, secure Host-prefixed cookies, no-store dashboard responses, CSRF and same-origin checks, request-size limits and bounded upstream requests.
- Strict CSV validation including malformed quoting, duplicate headers, row lengths, unsafe text, invalid quantities and duplicate medicines.
- Transactional cloud inventory staging, database-enforced row validation, actual added/changed/removed counts, separate confirmation, deletion approval, stale-preview rejection and atomic publication. Superseded previews are marked failed.
- Founder MFA is enforced by the database using the verified AAL2 claim; founder workspace lists pharmacies and allows audited status changes. A founder restoration RPC is available; founder account enrollment, invitations and domain management are not yet exposed in the cloud UI.
- Responsive public pages, search, accessible labels, stock table available even without JavaScript, redesigned owner and founder dashboards and local generator.
- Local SQLite WAL, busy timeout, malformed request handling, inventory-mode validation, optional disclosure fields.
- CI for Python tests, Ruff, security gate, Worker regression tests, and PostgreSQL migrations/tenant/MFA/publication tests against an isolated disposable database.

## Configuration before staging

Set FALLBACK_HOST in platform/wrangler.toml to the exact trusted dashboard hostname. The dashboard intentionally refuses requests on custom pharmacy domains or when this is unset. Ensure auth users are invited and role records assigned in authorized provisioning tooling. The founder must enroll and verify a TOTP authenticator through authorized Supabase account setup before the first cloud dashboard login. The worker only uses the anon key and user tokens.

Apply all migrations in order to a separate staging project after backup and conflict checks. Migration 0004 can fail on existing duplicate hostnames; resolve conflicts explicitly before applying. Migration 0005 revokes direct authenticated inventory INSERT and the legacy public publication RPC; use stage_owner_inventory and confirm_owner_inventory instead. Founder restore is restricted to the new AAL2-gated RPC.

## Remaining before production

- Live Supabase/Cloudflare integration: Auth MFA factor enrollment, stage/confirm, concurrent publication, rate limits, session expiry, browser/mobile accessibility and cross-tenant checks.
- Configure provider-side abuse/rate controls, monitoring and backup restoration drill.
- Cloud uploads currently support UTF-8 CSV; local generator supports CSV and XLSX. Native cloud XLSX, full founder onboarding/invitations, domain management, photo storage and graphical rollback/history controls remain incomplete.
- Verify the official UP notification and privacy requirements; do not advertise legal compliance without that verification.
- No production deployment or main-branch merge was authorized or performed.
