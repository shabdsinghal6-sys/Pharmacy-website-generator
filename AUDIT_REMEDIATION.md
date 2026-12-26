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

## Follow-up implementation

- Owner selects one-sheet .xlsx directly in the browser; strict bounded conversion submits a normal CSV to the same server and database validation. No executable spreadsheet code. Direct server-side XLSX upload is not implemented.
- Archived owner restore requires explicit confirmation and a current-version match.
- Founder can create draft pharmacy records, link existing invited Auth users, register/disable domains and manually mark verified following actual Cloudflare ownership/TLS verification, and publish/remove normalized pharmacist photos. Photos are stored as bounded JPEG bytes in the protected database (one per pharmacy); public reads are active-status gated and no-store. Browser re-encoding strips original metadata. All founder RPCs require AAL2.
- Account setup/recovery pages process short-lived Supabase invite/recovery fragments; authorized admin console still sends invitations and bootstraps founder TOTP. No service key in Worker.
- Paginated owner stock, distinct verified hostname lookup, fail-closed rate bindings, public database readiness probe.
- Added browser and backup/restore CI tests; current Action results are the source of truth.

## Remaining before production

- Live Supabase and Cloudflare accounts/configuration, including SMTP, initial founder MFA enrollment, invitation/recovery, verified DNS/TLS, provider rate limits/alerts and live backup restore.
- Signed October UP circular and subsequent amendments, privacy/legal review, exact hospital price scope. Official government press release now documented. Hospital-specific prices, full incremental/manual cloud stock editing and automated email invitation/domain verification remain outside current implementation.
- No production deployment or main-branch merge performed.
