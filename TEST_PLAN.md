# Test Plan (`TEST_PLAN.md`)

## Automated Tests Run Locally (`python3 scripts/security_gate.py`)
- Valid CSV + custom column mapping
- Valid XLSX parsing (sharedStrings + inlineStr)
- Macro / legacy extension blocking (`.xlsm`, `.xls`, `vbaProject.bin`)
- Zip-bomb compression ratio blocking
- XML DTD/ENTITY (XXE) & external relationship blocking
- Formula cell blocking & CSV formula neutralization
- HTML/XSS & `</script>` breakout escaping
- Negative, float, bool, oversized quantity & duplicate key detection
- Full replacement vs incremental diff + 25% mass-deletion warning
- Slug, profile & image magic-byte validation
- Local SQLite atomic publish & rollback
- Loopback-only binding, CSRF rejection (`403`), end-to-end create/upload/preview/export
- HTTPS-only QR target validation
- Suspend/reactivate & permanent delete (typed-slug confirmation)

## Remaining Tests (Require Live Supabase/Cloudflare Staging in Phase 7–8)
- Cross-tenant RLS isolation (Owner A cannot access/publish/rollback Pharmacy B)
- Unauthenticated access rejection on owner/founder endpoints
- Concurrent optimistic lock conflict (`40001`) & idempotency replay
- Live HTTPS + security headers + custom domain DNS propagation
- Backup restoration drill into clean staging database
- Mobile/desktop browser usability & real-world onboarding timing (~20 min target)
