# Architecture — Pharmacy Website Generator

## 1. Core Architectural Decision: Shared Multi-Tenant Cloud Platform

Instead of provisioning separate backend databases/workers for every pharmacy:

- **One** cloud runtime (Cloudflare Workers / Static Assets or equivalent) serving:
  - Public read-only pharmacy pages (isolated by pharmacy slug/subdomain)
  - Pharmacy owner dashboard (isolated by `pharmacy_id` via server-verified JWT + RLS)
  - Founder dashboard (restricted to `founder` role + MFA + audit trail)
- **One** managed PostgreSQL database (Supabase PostgreSQL) with strict **Row-Level Security (RLS)** on every tenant table.
- **One** private local generator running on the founder's MacBook (`127.0.0.1` only), talking to the cloud platform via short-lived / Keychain-stored deployment credentials.

### Why Multi-Tenant Wins Over Per-Pharmacy Infrastructure

- **Cost**: Stays near ₹0 during pilot; per-pharmacy Supabase projects immediately exhaust free-tier project limits.
- **Security**: One hardened codebase and one RLS policy suite to audit and patch instead of N drifting clones.
- **Speed**: Onboarding a new pharmacy inserts a tenant record + uploads validated assets + publishes config (well under 20 minutes), without provisioning new DBs.
- **Availability**: Public websites and owner dashboards remain online 24/7 even when the founder's MacBook is switched off.

## 2. Logical Data Model (PostgreSQL + RLS)

```text
pharmacies
  - id (uuid, PK)
  - slug (text, unique, lowercase alphanumeric + hyphen)
  - status (enum: draft, active, suspended)
  - public_profile (jsonb — configurable approved disclosures only)
  - active_inventory_version_id (uuid, nullable, FK -> inventory_versions.id)
  - active_updated_at (timestamptz)
  - created_at, updated_at (timestamptz)

pharmacy_private_details (NEVER publicly readable)
  - pharmacy_id (uuid, PK, FK -> pharmacies.id)
  - owner_contact_phone, owner_contact_email, internal_notes
  - verification_docs_refs (jsonb)

user_roles
  - user_id (uuid, PK -> auth.users.id)
  - role (enum: founder, pharmacy_owner)
  - pharmacy_id (uuid, nullable, FK -> pharmacies.id)
  - status (enum: active, suspended)
  - CHECK: (role = 'founder' AND pharmacy_id IS NULL) OR (role = 'pharmacy_owner' AND pharmacy_id IS NOT NULL)

inventory_versions
  - id (uuid, PK)
  - pharmacy_id (uuid, FK -> pharmacies.id)
  - version_number (integer, unique per pharmacy)
  - mode (enum: full_replacement, incremental, manual_edit, rollback)
  - status (enum: draft, published, archived, failed)
  - row_count (integer)
  - source_file_sha256 (text, nullable)  -- original spreadsheet is NOT retained publicly
  - idempotency_key (text, unique per pharmacy)
  - published_by (uuid, FK -> auth.users.id)
  - published_at (timestamptz)

inventory_items
  - id (uuid, PK)
  - version_id (uuid, FK -> inventory_versions.id ON DELETE CASCADE)
  - pharmacy_id (uuid, FK -> pharmacies.id)
  - sku_key (text — deterministic normalized matching key)
  - medicine_name (text, NOT NULL)
  - strength (text, NOT NULL)
  - manufacturer (text, NOT NULL)
  - quantity (integer, NOT NULL, CHECK quantity >= 0)
  - is_public (boolean, default true)

audit_logs (append-only; founder read-only; no secrets/tokens)
  - id (uuid, PK)
  - actor_user_id (uuid)
  - actor_role (text)
  - pharmacy_id (uuid, nullable)
  - action (text)
  - metadata (jsonb)
  - created_at (timestamptz)

deployments
  - id (uuid, PK)
  - pharmacy_id (uuid, FK -> pharmacies.id)
  - version_tag (text)
  - target_url (text)
  - environment (enum: staging, production)
  - status (enum: pending, verified, failed, rolled_back)
  - deployed_by (uuid)
  - deployed_at (timestamptz)
```

### Atomic Inventory Publication & Rollback

1. Upload creates a **draft** `inventory_versions` row and validates/inserts rows strictly into `inventory_items` linked to that draft `version_id` (zero impact on the live site!).
2. Diff preview compares draft rows against `pharmacies.active_inventory_version_id`.
3. On owner confirmation (with `expected_active_version_id` + `idempotency_key`), a single PostgreSQL function (`publish_inventory_version`) executes inside one transaction:
   - Checks `auth.uid()` belongs to `pharmacy_id` with active role (or founder).
   - Verifies `pharmacies.active_inventory_version_id = expected_active_version_id` (prevents lost concurrent updates!).
   - Marks previous active version `archived`, new draft `published`, updates `pharmacies.active_inventory_version_id` and `active_updated_at`, and inserts an `audit_logs` row.
4. Rollback simply calls the same atomic swap pointing to a retained archived `version_id` (creating a new audit record).
5. Failed or interrupted uploads leave only an unpublished `draft` or `failed` version; the public website remains 100% intact.

### Public Read Isolation

Public websites **never** query base tables with broad permissions. They read only through a minimal read-only projection/view or edge endpoint returning:
- `public_profile` fields explicitly flagged public for `status = 'active'` pharmacies
- `inventory_items` strictly where `version_id = pharmacies.active_inventory_version_id` AND `is_public = true`
- `active_updated_at` timestamp
- Never returns `pharmacy_private_details`, `audit_logs`, `user_roles`, internal draft versions, or original spreadsheet files.

## 3. Hosting & URL Strategy (To Verify Before Production)

- **Staging / Pilot URL option**: `<slug>.<founder-domain>` (wildcard DNS + TLS on Cloudflare) or `https://<app-domain>/<slug>` during initial testing before committing a custom domain.
- **QR codes**: Generated locally **only after** live HTTPS verification of the final canonical URL returns HTTP 200 with expected content.
- **Operational risk to verify**: Check Supabase free-tier inactivity pause rules, storage/bandwidth/MAU limits, Cloudflare Workers request/CPU/static-asset quotas, and commercial-use terms before signing paying pharmacies.
