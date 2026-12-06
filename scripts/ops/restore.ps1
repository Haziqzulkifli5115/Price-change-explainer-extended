# Restore the application database from a backup (PR-5). DESTROYS the current data and replaces it.
#   powershell -ExecutionPolicy Bypass -File scripts\ops\restore.ps1 -File backups\pcx-20261206-210000.dump
# Steps: stop the app, drop and recreate the database, pg_restore, start the app (migrations then
# run; they are already applied in the dump, so nothing changes).
param([Parameter(Mandatory = $true)][string]$File, [switch]$Yes)
$ErrorActionPreference = 'Stop'
if (-not (Test-Path $File)) { throw "Backup file not found: $File" }
if (-not $Yes) {
  $answer = Read-Host "This replaces ALL current data with $File. Type RESTORE to continue"
  if ($answer -ne 'RESTORE') { Write-Host 'Cancelled.'; exit 1 }
}

docker compose stop app
docker compose cp $File db:/tmp/pcx-restore.dump
docker compose exec -T db sh -c 'dropdb -U $POSTGRES_USER --if-exists --force $POSTGRES_DB && createdb -U $POSTGRES_USER $POSTGRES_DB && pg_restore -U $POSTGRES_USER -d $POSTGRES_DB --no-owner --exit-on-error /tmp/pcx-restore.dump'
if ($LASTEXITCODE -ne 0) { throw "pg_restore failed: the database may be empty; restore again from a good backup" }
docker compose exec -T db rm -f /tmp/pcx-restore.dump | Out-Null
docker compose start app
Write-Host "Restored from $File. Check: http://localhost:3000/api/health"
