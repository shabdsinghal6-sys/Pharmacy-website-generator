# Staging and deployment guide

Do not run this procedure against production. First provision a separate Supabase project and Cloudflare Worker/domain. Confirm current pricing, email limits, Cloudflare hostname entitlement, rate binding availability, and spend limits. Supabase free projects may pause after inactivity and do not include automatic backups: [official backup docs](https://supabase.com/docs/guides/platform/backups).

## 1. Database

Use the Supabase SQL Editor or trusted CLI connection. Apply **all** files in supabase/migrations in numeric order, from 0001 through 0009. Back up first. Resolve duplicate hostnames explicitly before 0004. Never run supabase/tests/ci_bootstrap.sql or ci_security.sql on a live project; they are disposable PostgreSQL CI fixtures only.

Verify RLS, public field allowlist, owner isolation, owner preview/confirm/restore and MFA-gated founder functions. Public photos are bounded to one small JPEG per pharmacy, stored in the protected database, not external image URLs. Assess database growth and retention before scaling.

## 2. Auth setup

- Configure the trusted HTTPS dashboard hostname as Supabase Site URL; allow exactly https://YOUR-HOST/dashboard/setup for invitation and recovery redirects. The password setup UI expects Supabase's implicit-flow redirect fragment (type invite or recovery), not arbitrary query tokens.
- Disable public self-signup unless required by a verified onboarding design; invite owners from Supabase Authentication > Users. Link the resulting user UUID to exactly one pharmacy in founder workspace. The owner can prepare and publish stock privately while the pharmacy is draft; review the profile, photo, licence and stock before manually activating it. Do not overwrite an existing role.
- Bootstrap the founder user and founder role through authorized admin tooling; enroll and verify TOTP in a trusted setup flow before using founder UI. No service-role/secret key belongs in the Worker or browser.
- Confirm invite arrives, email redirect works, password setup succeeds only for an active assigned account, and recovery response does not reveal account existence. Test owner and founder MFA separately; provider-side controls remain authoritative.

## 3. Worker

Set FALLBACK_HOST to the exact trusted sign-in host in platform/wrangler.toml. Reserve distinct Cloudflare per-account rate binding namespace IDs. REQUIRE_RATE_LIMITS stays true for hosted staging/production; missing rate bindings cause requests to fail closed. The configured limits are per Cloudflare location, not globally strict. Add provider WAF and Supabase Auth abuse controls as appropriate.

Set SUPABASE_URL and SUPABASE_ANON_KEY via wrangler secret put (never commit values). Deploy the staging Worker only after review. Check /healthz for process liveness and /readyz for the bounded database readiness probe. The public route is /p/SLUG on the trusted host and / on a verified custom hostname. Dashboard routes are unavailable on customer domains.

## 4. Domain approval

Create Cloudflare Custom Hostname, complete DNS/ownership and certificate validation, verify that HTTPS returns the intended pharmacy. Only then set Verified in founder workspace. Registration is pending by default. Do not mark a domain verified solely from user-provided text. Test disabling the mapping and suspension immediately (public responses revalidate; managed photo response no-store).

## 5. Staging acceptance checklist

- Owner CSV and one-sheet XLSX import, rejected formula/macro/external-link/bad ZIP/oversized inputs, preview/removal confirmation, concurrent and stale draft conflict, rollback.
- Founder AAL1 denial and AAL2 success; owner link, photo authorized publication/removal; another tenant cannot mutate any of them.
- Public search at mobile/desktop widths, no-JS stock, photo, secure cookies, no dashboard on customer domains, correct domain routing, 429 and 503 behavior, provider email and session expiry.
- Restore a staging logical backup into a separate target, verify records/roles/version counts/photo, and record measured RPO/RTO and restore result.
- Configure uptime checks for /healthz and /readyz, alert destination, rate/error monitoring, storage thresholds and backup schedule. Document live evidence in the pull request.
- Obtain signed UP order and confirm the exact retail disclosure fields; hospital price disclosures are outside current template coverage.

## 6. Production

Only after all acceptance gates pass and founder approves, use an independent production configuration/project and controlled deployment. Do not merge or deploy the remediation branch merely because disposable CI passes.
