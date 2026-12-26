# Pharmacy Website Generator (pharmacy-web-gen)

Private local macOS generator and shared cloud platform for retail pharmacy disclosure sites. Designed for fast onboarding with low initial infrastructure cost, subject to provider quotas and legal verification.

**Compliance status:** The UP government press release dated 24 November 2026 confirms the core disclosure requirement. The signed circular and any later amendments are outstanding. The retail template is not a hospital pricing-disclosure product. See [LEGAL_REQUIREMENTS.md](LEGAL_REQUIREMENTS.md).

## Implemented interfaces

- **Local generator:** loopback-only management, CSV/XLSX validation, preview, versioned SQLite inventory, static site export and HTTPS QR-code support.
- **Founder workspace:** AAL2/MFA-gated registry, draft pharmacy creation and profile correction, private draft stock preparation, invited account linking, manual domain status approval, suspension, controlled pharmacist photograph publication/removal.
- **Cloud owner dashboard:** password login/setup/recovery, native CSV selection or single-sheet XLSX browser conversion, transactional diff preview, confirmation, active stock and archive restore.
- **Public website:** mobile-responsive read-only licence/pharmacist details, managed photo, latest stock timestamp and searchable inventory.

Cloud owners currently publish full replacements. Email invitations are issued by the authorized Supabase admin console; the Worker deliberately has no service/admin key. Cloud domain verification must be confirmed in Cloudflare before enabling a mapping. Hospital-specific pricing, full incremental/manual cloud editing, and live provider validation are not complete.

## Start here

- [Deployment guide](DEPLOYMENT.md)
- [Security and design remediation](AUDIT_REMEDIATION.md)
- [Progress](PROGRESS.md) and [roadmap](TASKS.md)
- [Architecture](ARCHITECTURE.md), [threat model](THREAT_MODEL.md), [recovery](RECOVERY.md), [legal evidence](LEGAL_REQUIREMENTS.md)

## Verification

CI runs Python tests, lint and security scanning; Worker tests; migrated PostgreSQL cross-tenant/MFA/publish/restore tests and an isolated backup drill; Chromium mobile and upload regression tests. See the current pull request and Actions for exact results. These checks do not replace live Supabase/Cloudflare staging or legal verification.

No production deployment or main-branch merge has been performed as part of remediation.
