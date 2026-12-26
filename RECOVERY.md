# Backup & Recovery Guide

## Local generator

Stop the generator before copying its database, or use SQLite's online backup API/CLI .backup command. Do not copy just the main SQLite file while WAL writes are active. Store backups outside the project in a restricted encrypted location. Restore into a separate test directory first and run the security gate and sample preview.

## Inventory rollback

Use Restore on an archived version in the owner dashboard. It invokes owner_restore_inventory with the expected current version under a database row lock. Founder restore is available via founder_restore_inventory and requires AAL2. A stale active version or incomplete snapshot is rejected. Rollback creates an audit event, and the previously live version is archived.

## Cloud database

Supabase Free does not include automatic backups. Use the authorized Supabase CLI logical dump workflow documented at https://supabase.com/docs/guides/platform/backups; keep encrypted off-site copies, restrict access and never commit dumps, database passwords or auth exports. The database includes managed pharmacist JPEGs, which must be protected along with user records. Verify auth/auth-role migration and provider-managed schemas separately; database dumps are not a substitute for provider configuration exports.

For staging restore, create a **separate** disposable target; never overwrite a production database. Restore their approved schema/data, confirm all migrations, expected record and role counts, active version pointers, public allowlist, RLS/MFA, photo withdrawal and recovery login. Record timestamps, measured recovery time and observed data loss. CI runs a synthetic pg_dump/pg_restore drill and SQL security tests on the restored database; it does not prove live Supabase disaster recovery.

Before onboarding paying clients agree a backup interval, RPO/RTO targets, retention, encrypted storage and responsible operator. Test live recovery at that interval; do not advertise recovery guarantees without evidence.
