# Backup and restore test (PR-5)

- Date: 2026-12-06 22:36 (Malaysia time)
- Backup file: `backups\pcx-20261206-223643.dump` (not committed; backups/ is ignored)
- Method: `scripts/ops/backup-restore-test.ps1` restores the backup into a separate database and compares.
- **Result: PASSED**

| Check | Before backup | After restore |
| --- | --- | --- |
| Rows: submissions, audit_log, users, price_conditions | 7,38,6,506 | 7,38,6,506 |
| Newest submission (id, supplier, item, price, currency, effective date, status) | f3c7baa4-3ab6-444f-9484-6379bfb9d54c 0000100001 100019 1.470000 MYR 2027-01-01 approved | f3c7baa4-3ab6-444f-9484-6379bfb9d54c 0000100001 100019 1.470000 MYR 2027-01-01 approved |

The full restore of the live database uses `scripts/ops/restore.ps1` (see docs/runbook.md).
