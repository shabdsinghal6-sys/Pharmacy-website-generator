# Deployment Guide — Phase 7 (Cloudflare Workers + Supabase + Option C Custom Domains)

## Prerequisites (Founder Action)
1. Create a free-tier **Supabase** project (staging first).
2. Create a free-tier **Cloudflare** account.
3. Install CLIs when ready: `npm install -g wrangler` (and Supabase CLI if desired).
4. Verify current free-tier quotas, Supabase 7-day idle pause behavior, and Cloudflare for SaaS custom hostname pricing before onboarding paying pharmacies.

## 1. Database Setup (Supabase Staging)
Run [0001_initial_schema.sql](supabase/migrations/0001_initial_schema.sql) in Supabase SQL Editor. Confirm:
- RLS is enabled and forced on all tables.
- Anonymous calls to base tables are denied; only `get_public_pharmacy(p_slug)` is executable by `anon`.

## 2. Configure Worker Secrets (Never Commit Keys)
```bash
cd platform
wrangler secret put SUPABASE_URL
wrangler secret put SUPABASE_ANON_KEY
```

## 3. Deploy Staging & Verify
```bash
wrangler deploy
curl -sf https://<worker-url>/healthz
```

## 4. Custom Domain Onboarding (Option C)
1. Add the pharmacy's domain as a **Custom Hostname** in Cloudflare for SaaS.
2. Have the pharmacy add the single `CNAME` record pointing to your fallback host.
3. Wait for HTTPS certificate validation, verify the live `https://` URL, then generate the printable QR code.
