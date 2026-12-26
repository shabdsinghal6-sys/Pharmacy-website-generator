# Staging environment

Provisioned 2026-12-26 in separate resources; no production resource changed.

- Supabase: `pharmacy-staging`, Mumbai (`ap-south-1`), Free plan.
- [Cloudflare staging demo](https://pharmacy-web-staging.shabdsinghal8.workers.dev/p/staging-demo) (synthetic profile, not a pharmacy).
- [Dashboard sign-in](https://pharmacy-web-staging.shabdsinghal8.workers.dev/dashboard).
- [Database readiness](https://pharmacy-web-staging.shabdsinghal8.workers.dev/readyz).
- Deployed Worker source commit `691c93d` on audit-remediation; the config is `platform/wrangler.staging.toml`. Use it explicitly for future Wrangler deployments, and configure only staging secrets. Never store keys in Git or reuse production secrets.

## Verified

- Migrations 0001–0009 applied to the hosted database; rollback-only security regression script passed before and after 0009. Live database advisor exposed default API grants not seen in disposable CI; 0009 removes direct table mutations, TRUNCATE, unnecessary helper RPC privileges and adds missing foreign-key indexes.
- Remaining advisor warnings are expected for intentionally exposed RPCs: three public disclosure functions and authenticated owner/founder operations with internal authorization guards. The photo table intentionally denies direct access (RLS enabled, no direct policies or grants). Performance suggestions about policy consolidation/unused indexes require workload evaluation.
- Worker rate bindings installed (separate namespaces); live readiness returned `{"ok":true}`, demo profile rendered, dashboard sign-in loaded. Live browser identified CSP blocking CSS; fixed to permit same-origin stylesheet and verified computed styling in deployed desktop browser. Actual Worker CSP regression added to Chromium.
- Demo record is labeled fictional; no customer data was copied.

## Pending

- Set exact Supabase Site URL and recovery/invite allowlist; restrict signup; configure SMTP if needed, invite test users and exercise actual owner/founder authentication and TOTP enrollment.
- Test upload, stock publication, search, rollback, suspension and rate limit under real sessions; complete provider DNS/custom hostname ownership and certificate validation, live backup restore and monitoring.
- Obtain signed legal circular and confirm retail requirements. Do not merge or deploy production solely because CI succeeds.
