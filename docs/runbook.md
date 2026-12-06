# Runbook (PR-16)

For the operator of the Docker deployment. Every command runs in the project folder, in PowerShell.

## 1. Install

Requirements: Docker Desktop (Linux containers), Git, about 2 GB free memory. Node.js 24 is only needed for
the `npm run ...` helper scripts (development, evaluation, load test); the production app runs in Docker.

```powershell
git clone https://github.com/Haziqzulkifli5115/Price-change-explainer-extended.git
cd Price-change-explainer-extended
Copy-Item .env.example .env
```

## 2. Configure (`.env`, never committed)

| Setting | What to put | Notes |
| --- | --- | --- |
| `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB` | your own values | the password must be long and random |
| `NUXT_APP_SECRET` | 32+ random characters | `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`; the app refuses to start without it |
| `NUXT_COOKIE_SECURE` | `true` behind HTTPS, `false` only for plain `http://localhost` | |
| `NUXT_TRUST_PROXY` | `true` only behind a reverse proxy that sets `X-Forwarded-*` | |
| `LLM_PROVIDER`, `LLM_MODEL`, `LLM_API_KEY` | `openai`, `gpt-6-luna`, your key | `fake` = no AI (facts only) |
| `NUXT_AI_DAILY_COST_CAP_USD` | e.g. `2.00` | after the cap everyone gets the facts-only answer |
| `NUXT_LEGACY_EXPORTS_DIR`, `NUXT_LEGACY_COMPANY_DIR` | the legacy `exports` and `company_files` folders | mounted read only |
| `NUXT_DEMO_MODE` | `false` | `true` only for a demonstration with sample data |

HTTPS is simulated here: in production put a reverse proxy (for example Caddy or nginx) in front of port 3000,
terminate TLS there, set `NUXT_COOKIE_SECURE=true` and `NUXT_TRUST_PROXY=true`, and remove the database's
published port from `docker-compose.yml`.

## 3. Start, first import, first administrator, stop

```powershell
docker compose up --build -d
docker compose run --rm app node .output/scripts/import.mjs
docker compose run --rm app node .output/server/scripts/create-admin.mjs
```

Open http://localhost:3000 and sign in as the administrator. Health check: http://localhost:3000/api/health
(`{"status":"ok","database":"ok"}`; HTTP 503 when the database is down).

Stop: `docker compose down` (data stays in the `pgdata` volume). `docker compose down -v` **deletes all data**.

## 4. Create users

As administrator: **Users → Create user**. Choose the role (supplier, item manager, procurement, administrator);
a supplier must be linked to its SAP vendor. Give the first password to the person through a separate channel;
they should change it (ask an administrator to reset it if forgotten). Disable leavers on the same page: their
sessions stop at once. Locked accounts (5 failed sign-ins) unlock after 15 minutes or with **Unlock**.

## 5. New SAP data (monthly, and after entering approved prices in SAP)

1. In SAP, run the EXPORT screen so the legacy `exports` folder is refreshed.
2. `docker compose run --rm app node .output/scripts/import.mjs`
3. Check **Review → Import issues** for unknown suppliers or items and for prices not yet confirmed in SAP.

## 6. Backup and restore (PR-5)

Daily backup (schedule it with Windows Task Scheduler):

```powershell
powershell -ExecutionPolicy Bypass -File scripts\ops\backup.ps1
```

It writes `backups\pcx-<date-time>.dump`. Copy it off the server; keep 30 daily copies. The dump holds
supplier submissions and the audit log: store it securely.

Restore (replaces all current data; asks you to type RESTORE):

```powershell
powershell -ExecutionPolicy Bypass -File scripts\ops\restore.ps1 -File backups\pcx-YYYYMMDD-HHMMSS.dump
```

Test that backups work, without touching live data (restores into a temporary database and compares):

```powershell
powershell -ExecutionPolicy Bypass -File scripts\ops\backup-restore-test.ps1
```

The last result is in [submission/backup-restore-test.md](../submission/backup-restore-test.md).

## 7. Rotate secrets

| Secret | How |
| --- | --- |
| `LLM_API_KEY` | create a new key at the provider, put it in `.env`, `docker compose up -d`, then revoke the old key |
| `NUXT_APP_SECRET` | new random value in `.env`, `docker compose up -d`; every user is signed out (sessions are sealed with it) |
| `POSTGRES_PASSWORD` | `docker compose exec db psql -U $env:POSTGRES_USER -c "ALTER USER <user> PASSWORD '<new>'"`, update `.env`, `docker compose up -d` |
| A user's password | Users → Reset password |

## 8. Read the logs

```powershell
docker compose logs -f app
```

One JSON line per request: `requestId`, method, path (never the query string), status, `durationMs`. A user can
quote the `X-Request-Id` response header to find their request. AI calls: the `ai_calls` table and
`logs/ai-calls.jsonl` (status, model, tokens, cost, latency, the verifier's problems). Who did what: **Admin → Audit log**.

## 9. When something is down

| Problem | What users see | What to do |
| --- | --- | --- |
| AI service down, slow, key rejected or out of credit | the comparison and the raw supplier reasons, with "AI unavailable, showing the facts only" and the reason | check `docker compose logs app` / `logs/ai-calls.jsonl` for the status; fix the key or credit; nothing else stops working |
| Daily AI budget reached | facts-only answers until midnight Malaysia time | raise `NUXT_AI_DAILY_COST_CAP_USD` if justified, `docker compose up -d` |
| Database down | `/api/health` gives 503; pages show an error | `docker compose ps`, `docker compose logs db`, `docker compose up -d db`; if the volume is damaged, restore the last backup (section 6) |
| App will not start | | `docker compose logs app`: usually a missing `NUXT_APP_SECRET` or `POSTGRES_*` in `.env` |
| Port 3000 in use | | set `APP_HOST_PORT=3001` in `.env` |
