# Tested backup and restore (PR-5), WITHOUT touching the live data:
#  1. records the newest submission and the row counts of the important tables
#  2. takes a backup with backup.ps1
#  3. restores that backup into a separate, temporary database (pcx_restore_check)
#  4. checks the same submission and the same counts are there, then drops the temporary database
#  5. writes the result to submission\backup-restore-test.md
# Run while the system is running, after at least one price submission exists:
#   powershell -ExecutionPolicy Bypass -File scripts\ops\backup-restore-test.ps1
$ErrorActionPreference = 'Stop'

# The query goes in on stdin, so no quotes are needed inside the sh command (Windows PowerShell 5.1
# mangles embedded quotes in native arguments). $db is a name, or the literal $POSTGRES_DB for sh.
function Sql([string]$db, [string]$query) {
  $out = $query | docker compose exec -T db sh -c "psql -U `$POSTGRES_USER -d $db -At -v ON_ERROR_STOP=1"
  if ($LASTEXITCODE -ne 0) { throw "psql failed: $query" }
  return ($out | Out-String).Trim()
}
$live = '$POSTGRES_DB'
$check = 'pcx_restore_check'
$counts = "select (select count(*) from submissions)||','||(select count(*) from audit_log)||','||(select count(*) from users)||','||(select count(*) from price_conditions)"
$newest = "select id||' '||supplier_lifnr||' '||item||' '||price||' '||currency||' '||effective_date||' '||status from submissions order by submitted_at desc limit 1"

$beforeCounts = Sql $live $counts
$beforeNewest = Sql $live $newest
if (-not $beforeNewest) { throw "No submission yet: submit one price first, so the test can look for it after the restore." }

$backupOutput = & powershell -ExecutionPolicy Bypass -File scripts\ops\backup.ps1
$backupOutput | ForEach-Object { Write-Host $_ }
$file = ($backupOutput | Select-String 'Backup written: (\S+)').Matches[0].Groups[1].Value

docker compose cp $file db:/tmp/pcx-check.dump
docker compose exec -T db sh -c "dropdb -U `$POSTGRES_USER --if-exists $check && createdb -U `$POSTGRES_USER $check && pg_restore -U `$POSTGRES_USER -d $check --no-owner --exit-on-error /tmp/pcx-check.dump"
if ($LASTEXITCODE -ne 0) { throw "restore into $check failed" }

$afterCounts = Sql $check $counts
$afterNewest = Sql $check $newest
docker compose exec -T db sh -c "dropdb -U `$POSTGRES_USER $check; rm -f /tmp/pcx-check.dump" | Out-Null

$ok = ($afterCounts -eq $beforeCounts) -and ($afterNewest -eq $beforeNewest)
$result = if ($ok) { 'PASSED' } else { 'FAILED' }
$md = @"
# Backup and restore test (PR-5)

- Date: $(Get-Date -Format 'yyyy-MM-dd HH:mm') (Malaysia time)
- Backup file: ``$file`` (not committed; backups/ is ignored)
- Method: ``scripts/ops/backup-restore-test.ps1`` restores the backup into a separate database and compares.
- **Result: $result**

| Check | Before backup | After restore |
| --- | --- | --- |
| Rows: submissions, audit_log, users, price_conditions | $beforeCounts | $afterCounts |
| Newest submission (id, supplier, item, price, currency, effective date, status) | $beforeNewest | $afterNewest |

The full restore of the live database uses ``scripts/ops/restore.ps1`` (see docs/runbook.md).
"@
Set-Content -Path submission\backup-restore-test.md -Value $md -Encoding UTF8
Write-Host "Backup/restore test $result. Written to submission\backup-restore-test.md"
if (-not $ok) { exit 1 }
