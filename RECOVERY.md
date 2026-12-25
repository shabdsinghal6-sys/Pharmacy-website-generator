# Backup & Recovery Guide (`RECOVERY.md`)

## 1. Local Generator (`private_data/generator.db`)
- **Backup**: Copy `private_data/generator.db` while the generator server is stopped (or run `sqlite3 private_data/generator.db ".backup backup.db"`).
- **Restore**: Replace `private_data/generator.db` with the verified backup file, then run `python3 scripts/security_gate.py`.

## 2. Cloud Inventory Rollback (Instant)
- Every published inventory update creates an immutable `inventory_versions` row.
- Call **Restore** in the Owner Dashboard (or `publish_inventory_version` RPC pointing at the archived `version_id`).
- Previous live data stays intact if any upload fails or is interrupted.

## 3. Cloud Database Backups (Supabase — Phase 7+)
- Enable scheduled backups / PITR per plan tier before commercial launch.
- Test restoration into a separate staging project before claiming backups are reliable.
