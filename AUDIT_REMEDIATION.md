# Security, Reliability & Design Remediation Report

## Scope

This report records the read-only audit requested on 2026-12-26 and the remediation branch created from the main branch.

## Implemented on audit-remediation

- Added 0004_security_hardening.sql.
- Normalized and case-insensitively constrained custom hostnames.
- Added an explicit public-profile field allowlist.
- Added inventory tenant/version consistency enforcement.
- Added CSRF protection to cloud dashboard forms.
- Added Host-prefixed session cookies and no-store caching for dashboard responses.
- Added bounded upstream fetches with timeouts.
- Added explicit publish confirmations, source hashes, and idempotency keys.
- Replaced naïve comma splitting with quoted-field-aware CSV parsing.
- Added UTF-8, file-size, row-count, duplicate, formula, HTML, and quantity validation in the Worker.
- Added cached public assets and an improved public pharmacy page with accessible search.
- Added expanded public-disclosure validation and responsive dashboard styling.
- Added SQLite WAL, busy-timeout, and synchronous-mode configuration.
- Hardened malformed Content-Length and invalid inventory-mode handling.
- Expanded secret scanning to tracked source/configuration files.
- Added GitHub Actions checks for Python tests, Ruff, Worker syntax, and secret scanning.

## Remaining verification before production

- Apply migrations to an isolated Supabase staging project.
- Run cross-tenant RLS attack tests.
- Verify CSRF, cookie, and dashboard behavior in a real browser.
- Run Worker syntax and CI checks successfully.
- Test quoted CSV, malformed UTF-8, oversized uploads, duplicate submissions, and concurrent publication.
- Perform backup restoration into a clean staging database.
- Verify the official UP notification and privacy requirements.
- Test mobile accessibility and real pharmacy onboarding.
- Obtain explicit founder approval before production deployment.

## Production rule

This branch must not be deployed to production until the remaining staging, legal, security, and recovery checks pass.
