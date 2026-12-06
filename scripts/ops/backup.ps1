# Backup of the application database (PR-5). Run from the project folder while the system is running:
#   powershell -ExecutionPolicy Bypass -File scripts\ops\backup.ps1
# Writes backups\pcx-<date-time>.dump (PostgreSQL custom format, compressed). backups/ is in .gitignore.
# The dump holds supplier submissions and the audit log: store it like any business record (PR-17).
$ErrorActionPreference = 'Stop'
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
New-Item -ItemType Directory -Force -Path backups | Out-Null
$file = "backups\pcx-$stamp.dump"

# pg_dump runs INSIDE the db container (no PostgreSQL tools needed on this computer); the file is
# then copied out with `docker compose cp` (PowerShell redirection would corrupt a binary file).
# (No quotes inside the sh command: Windows PowerShell 5.1 mangles embedded quotes in native arguments.)
docker compose exec -T db sh -c 'pg_dump -U $POSTGRES_USER -d $POSTGRES_DB -Fc -f /tmp/pcx-backup.dump'
if ($LASTEXITCODE -ne 0) { throw "pg_dump failed (is the system running? docker compose ps)" }
docker compose cp db:/tmp/pcx-backup.dump $file
if ($LASTEXITCODE -ne 0) { throw "copying the dump out of the container failed" }
docker compose exec -T db rm -f /tmp/pcx-backup.dump | Out-Null

$size = (Get-Item $file).Length
$hash = (Get-FileHash $file -Algorithm SHA256).Hash.ToLower()
Write-Host "Backup written: $file ($size bytes)"
Write-Host "SHA-256: $hash"
