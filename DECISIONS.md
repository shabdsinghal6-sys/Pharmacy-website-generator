# Architecture Decision Records (DECISIONS.md)

## ADR-001: Separate Hybrid AI Infra from Product Repo
- **Decision**: Keep reusable AI orchestration in `../hybrid-ai-dev` and product code in `./pharmacy-web-gen`.
- **Rationale**: Prevents coupling product requirements to model routing tooling and allows reuse on future projects.

## ADR-002: Shared Multi-Tenant Backend + RLS (Instead of Per-Pharmacy Backends)
- **Decision**: One Cloudflare edge runtime + one Supabase PostgreSQL project with strict RLS and per-pharmacy slugs/subdomains.
- **Rejected alternative**: Separate Supabase project / backend deployment per pharmacy (hits free-tier project limits immediately, harder to secure/patch, slower onboarding).

## ADR-003: Atomic Versioned Inventory Pointer Swap
- **Decision**: Stage every upload in a draft `inventory_versions` row and swap `pharmacies.active_inventory_version_id` in one DB transaction with optimistic locking + idempotency key.
- **Rationale**: Guarantees zero partial public updates, instant rollback, and clean concurrency handling.

## ADR-004: Zero-Cost Baseline Stack (Pending Terms Verification)
- **Baseline**: Local Python generator (`uv` venv) + HTML/CSS/JS public site + Cloudflare Workers Static Assets + Supabase PostgreSQL/Auth + macOS Keychain + local QR generator.
- **Open risk**: Verify Supabase free-tier inactivity pausing (7-day pause on idle free projects), bandwidth/MAU caps, and commercial resale terms before onboarding paying customers.

## Open Decisions Requiring Founder Input

1. **URL structure**: Own custom domain (`<slug>.yourbrand.in`) vs free provider subdomain during pilot.
2. **Official UP notification**: Share or verify official government PDF/link before locking public disclosure fields.
3. **Cloudflare & Supabase accounts**: Ready to create/connect free-tier staging accounts when reaching Phase 7?
