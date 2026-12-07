# Developing

For developers. Users run the Docker deployment (docs/runbook.md); the Windows installer is designed in
[installer/README.md](installer/README.md).

## Versions

Node.js **24** (20 or later works; CI tests 20 and 24), npm 10+, Docker Desktop (PostgreSQL 16 runs in it),
Git. Windows PowerShell commands below.

## Get the code and run it from source

```powershell
git clone https://github.com/Haziqzulkifli5115/Price-change-explainer-extended.git
cd Price-change-explainer-extended
Copy-Item .env.example .env        # fill in your own values; never commit .env
npm ci
docker compose up -d db            # only the database (port 5434 on this computer)
```

Point `NUXT_LEGACY_EXPORTS_DIR` and `NUXT_LEGACY_COMPANY_DIR` in `.env` at the legacy `exports` and
`company_files` folders, **or** at the sample: `sample_data\sap_exports` and `sample_data\company_excel`.

```powershell
npm run import                     # read-only import of the legacy files (re-runnable)
npm run create-admin               # first administrator (asks for name, email, password)
$env:NUXT_DEMO_MODE = "true"; npm run seed:demo   # optional demo accounts, printed password
npm run dev                        # http://localhost:3000
```

Production build locally: `npm run build` then `npm start`. Full deployment: `docker compose up --build -d`.

## Tests

```powershell
npm run lint
npm run typecheck
npm test
```

`npm test` needs the database container running (integration tests create their own temporary databases)
and **never calls the real AI** (a scripted fake model is used), so it costs nothing. The all-products SAP
reproduction test runs only when the legacy folders are set in `.env`. CI (`.github/workflows/ci.yml`) runs
lint, typecheck, tests and build on Node 20 and 24 with a PostgreSQL service on every push.

## Other scripts

| Command | What it does |
| --- | --- |
| `npm run cost -- 200001` | FY2025 vs current comparison table in the terminal |
| `npm run ai:smoke -- 200001` | one real AI explanation, with tokens, cost and latency |
| `npm run eval` / `npm run eval -- --model=gpt-5.6-luna` | AI evaluation on the unseen products (tests/eval) |
| `npm run make-sample` | rebuilds `sample_data/` from the legacy folders (products 200001, 200004, 200009) |
| `npm run load-test` | 20 users at once against a running build (scripts/ops/load-test.mjs) |
| `npm run backup`, `npm run backup:test` | database backup / tested restore (scripts/ops/) |
| `npm run ai:graph` | exports the LangGraph diagram to docs/ai-graph.mmd |

## Where things live

| To change | Edit |
| --- | --- |
| AI prompt | `prompts/explain_v1.md` (make a new version file, do not edit a released one) |
| AI workflow, verifier, limits, model prices | `server/ai/explain-graph.ts`, `server/ai/verify.ts`, `server/ai/settings.ts`, `server/ai/model-prices.ts` |
| Cleaning / parsing of the legacy files | `server/import/*` (rules in `docs/data-notes.md`) |
| Remark quality rules (blank / vague / doubtful) | `server/import/remark-rules.ts` |
| The costing rule | `server/costing/cost-bom.ts`, comparison split `server/costing/compare.ts` |
| Evidence pack sent to the AI | `server/procurement/evidence.ts` |
| Submission rules (flags, limit, validation) | `shared/submission.ts`, `server/pricing/*` |
| Approval and SAP export | `server/api/review/*`, `server/pricing/*` |
| Permissions | `server/utils/auth.ts` (`requireRole`), each route under `server/api/` |
| Security headers, rate limits | `server/security/headers.ts`, `server/middleware/04.api-rate-limit.ts`, `server/auth/rate-limit.ts` |
| Pages | `app/pages/*` |
| Database schema | `server/db/schema.ts`, then `npm run db:generate` for a new migration |

## Working rules

Work on a branch and merge through a pull request; commit small; never commit `.env`, keys, installer files or
the company's files. Before pushing, both must print nothing:

```powershell
git ls-files | Select-String -Pattern '(^|/)\.env$'
git grep -n -I -E "sk-[A-Za-z0-9_-]{20,}"
```

A pull request says what changed and how you checked it. If you change an endpoint, port or permission,
update ARCHITECTURE.md in the same pull request.
