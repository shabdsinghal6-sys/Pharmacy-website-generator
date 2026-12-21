# Threat Model — Pharmacy Website Generator

Initial STRIDE-oriented threat baseline. Must be updated as implementation progresses and reviewed prior to Phase 9 pilot.

## Critical Trust Boundaries

1. **Public Internet → Public Pharmacy Site**: Anonymous read-only traffic.
2. **Pharmacy Owner Browser → Owner Dashboard API**: Authenticated tenant-scoped read/write; **untrusted spreadsheet uploads**.
3. **Founder Browser → Founder Dashboard API**: Privileged cross-tenant admin; **requires MFA + audit logging**.
4. **Founder MacBook (Local Generator) → Cloud Deployment/Admin API**: Holds privileged deploy token (must live in macOS Keychain, never plaintext files or git).
5. **AI Development Tooling → Local Repo**: Secondary local models treated as untrusted code generators; no secrets or production data sent to cloud models.

## Key Threats & Mandatory Controls

| Threat | Impact | Mitigation |
|---|---|---|
| Cross-tenant IDOR / data leakage | High | PostgreSQL RLS enabled & forced on all tenant tables; server verifies `pharmacy_id` from `user_roles` via `auth.uid()`, never trusting client-supplied `pharmacy_id`. |
| Spreadsheet macro / zip-bomb / DoS | High | Reject `.xlsm`/macro files; check zip central directory + uncompressed byte ratio before parsing `.xlsx`; enforce file size cap (e.g., 5 MB), row cap (e.g., 20,000 rows), parser timeout. |
| CSV formula injection (`=`, `+`, `-`, `@`, `\t`, `\r`) | Medium/High | Strip/neutralize dangerous leading characters on export and treat cells strictly as plain text on display; never evaluate formulas. |
| Stored XSS via medicine names / profile fields | High | Context-aware HTML escaping, strict CSP (`default-src 'self'; script-src 'self'; object-src 'none'`), no `innerHTML` with untrusted strings. |
| Partial / corrupted inventory publication | High | Draft-version staging + single-transaction atomic pointer swap (`publish_inventory_version`). |
| Accidental mass deletion | High | Diff preview before publish; explicit typed confirmation when full replacement removes >25% of rows; retained version history for instant rollback. |
| Concurrent update race condition | Medium | Optimistic lock checking `expected_active_version_id` inside transaction; idempotency key per publish request. |
| Unauthorized credential exposure | Critical | No `service_role` keys in browser bundles; Keychain storage locally; secret scanner in CI and AI orchestrator. |
| Brute-force / session hijacking | High | Managed auth rate limits, strong passwords, HttpOnly/Secure/SameSite cookies or properly scoped short-lived tokens, MFA for founder account, session revocation. |
| Sensitive file / PII exposure | High | Separate `pharmacy_private_details` table; do not store raw spreadsheets publicly; restrict pharmacist photo/licence disclosures until legal verification. |
| Unverified autonomous production deploy | High | Production deployments explicitly require founder approval and passing security gate tests. |

## Mandatory Security Gate (Before Production Deploy)

1. Cross-tenant isolation tests (Owner A cannot read/write/publish/rollback Pharmacy B).
2. Unauthenticated access tests against all owner/founder endpoints.
3. Malicious upload tests (`.xlsm`, zip bomb, oversized CSV, formula payloads, XSS strings, invalid encodings, negative quantities, duplicates).
4. Atomic rollback & concurrency tests.
5. Secret scan & dependency vulnerability audit.
6. HTTPS + security headers (`CSP`, `X-Content-Type-Options`, `Referrer-Policy`, `Frame-Options` / `frame-ancestors`).
