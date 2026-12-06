# Architecture and data flow

![Architecture](docs/architecture.png)

Source of the diagram: [docs/architecture.dot](docs/architecture.dot) (`dot -Tpng docs/architecture.dot -o docs/architecture.png`).
Grey = the legacy system, unchanged. Blue = new. The legacy database is **never** connected to; the only
inputs are the exported files, read only.

## What comes from the legacy system (read only)

| File | Folder | Used for |
| --- | --- | --- |
| `SAP_EXPORT_BOM.csv` | exports | product → component lines and quantities |
| `SAP_EXPORT_COSTED_BOM.csv` | exports | SAP's current unit costs and material cost (the re-costing must reproduce it) |
| `SAP_EXPORT_PRICE_CONDITIONS.csv` | exports | every vendor's price history (PB00 info records), price unit, validity |
| `SE16_LFA1.txt`, `SE16_MARA.txt`, `SE16_TCURR.txt` | exports | vendors, materials, exchange rates (inverted SAP dates) |
| `price_lists/PriceList_*.xlsx` (49, 4 layouts) | company_files | full-precision prices and the supplier remarks (2026 reasons, 2027 quotes) |
| `Old Product Bom/OldBOM_FY2025_*.xlsx` (12) | company_files | last year's (FY2025) costing per product |

Everything else is new: the Nuxt app, its PostgreSQL database, the submission workflow and the AI explanation.

## The path of one submission (file that does each step)

| # | Step | File |
| --- | --- | --- |
| 1 | Supplier signs in (argon2id, lockout, rate limit) | `server/api/auth/login.post.ts`, `server/auth/login.ts` |
| 2 | Supplier opens the form; only its own items are listed | `app/pages/supplier/submit.vue`, `server/api/supplier/items.get.ts` |
| 3 | Page and server validate with the same zod schema | `shared/submission.ts`, `server/utils/validate.ts` |
| 4 | Server takes a snapshot of the latest price, computes change % in MYR, flags large / currency / vague changes, stores it as **pending**, writes the audit log and a notification | `server/api/supplier/submissions/index.post.ts`, `server/pricing/*`, `server/utils/audit.ts` |
| 5 | Item manager reviews (reason checked, products affected, earlier remarks) and approves or rejects with a reason | `app/pages/review/[id].vue`, `server/api/review/submissions/[id]/approve.post.ts`, `reject.post.ts` |
| 6 | The approved price becomes the latest price from its effective date (Malaysia time) | `server/pricing/latest-price.ts` |
| 7 | Item manager exports a batch of approved prices as a SAP-style CSV and enters them in ME11/ME12 | `server/api/review/exports/*`, `app/pages/review/exports/*` |
| 8 | The next SAP export + `npm run import` confirms each exported price reached SAP, or flags `sap_not_updated` | `server/import/run-import.ts`, `server/import/reconcile.ts` |
| 9 | Procurement opens a product: three costings, the comparison, the evidence pack and the checked AI answer | `app/pages/procurement/[code].vue`, `server/procurement/*`, `server/ai/*` |

### How the legacy system stays in step without writing to it

We cannot write to SAP. Approved prices leave the new system only as the **SAP price upload CSV**
(step 7), which the item manager keys into SAP (ME11/ME12). The loop is closed by the next SAP export:
the import reconciles every exported price against the new `SAP_EXPORT_PRICE_CONDITIONS.csv` and marks
it *Confirmed in SAP*, or raises a `sap_not_updated` issue after 7 days. Submission states:
Pending → Approved → Exported to SAP → Confirmed in SAP (or Rejected / Withdrawn).

## Endpoints and who may call them

Every route calls `requireUser`/`requireRole` (checked by `tests/unit/route-guard.test.ts`); a supplier's
vendor number always comes from the session, never from the request.

| Endpoint | Roles |
| --- | --- |
| `GET /api/health` | public |
| `POST /api/auth/login` | public (rate limited) |
| `POST /api/auth/logout`, `GET /api/auth/me`, `GET/POST /api/notifications*` | any signed-in user |
| `GET /api/supplier/items`, `GET/POST /api/supplier/submissions`, `POST .../:id/withdraw` | supplier (own data only; another supplier's id gives 404) |
| `GET /api/review/queue`, `/decided`, `/import-issues`, `GET/POST /api/review/submissions/:id/*` | item_manager |
| `GET/POST /api/review/exports*` | item_manager (downloads also admin) |
| `GET /api/procurement/products*`, `GET .../comparison(.csv)`, `POST .../explain` | procurement, item_manager, admin |
| `GET/POST /api/admin/users*`, `GET /api/admin/vendors`, `GET /api/admin/audit` | admin |

## Where the AI is called, what it gets, how the answer is checked

1. Code builds the comparison and the **evidence pack** (`server/procurement/evidence.ts`): one fact per supplier
   price change (item, supplier, old/new price, MYR effect, the remark's exact words, its quality, its source
   file/sheet/row or submission) and one per FX effect. No emails, user ids or contact details.
2. `server/ai/explain-graph.ts` (LangGraph.js): cache → per-user limit and daily cost cap → `call_llm`
   (`server/ai/llm.ts`, OpenAI via LangChain, structured JSON) → `verify` → answer, one retry, or fallback.
3. `server/ai/verify.ts`: every fact id exists; every quote is an exact substring of that fact's remark; blank
   reasons are listed as unexplained and never get a theme; every changed line is covered; no digits in the
   AI's text (numbers always come from code); no URLs or HTML.
4. The page renders numbers and sources from the evidence pack, and only the verified words from the AI.

## Protection points

- **Key:** `LLM_API_KEY` / `NUXT_LLM_API_KEY` is read on the server only (`server/plugins/03.ai.ts`), scrubbed
  from error text, never logged, never in `runtimeConfig.public`; `tests/unit/client-bundle.test.ts` scans
  the built browser files for it.
- **Prompt injection:** remarks are a JSON string field marked untrusted in the prompt; the verifier rejects
  any claim that is not a fact id or an exact quote, so an obeyed injection cannot reach the page
  (`tests/unit/ai-injection.test.ts`, evaluation case C4).
- **Access:** role checks on every route, server-side ownership checks for suppliers, CSRF origin check,
  sameSite=strict httpOnly cookies, security headers and CSP with a per-page nonce
  (`server/plugins/04.security-headers.ts`), API and sign-in rate limits.
- **Settings file:** all settings come from environment variables (`.env` for Docker / development); the
  installed Windows version reads `%APPDATA%\PriceChangeExplainer\settings.json` after the environment
  (see `installer/README.md`).

## Two layouts

| | Running from source / Docker (built) | Installed Windows system (designed, see installer/) |
| --- | --- | --- |
| Start | `docker compose up --build` (production build) or `npm run dev` | Start-menu shortcut → launcher starts `node .output/server/index.mjs` on 127.0.0.1 and opens the browser |
| Database | PostgreSQL 16 container, volume `pgdata` | embedded PGlite (PostgreSQL in-process) in `%APPDATA%\PriceChangeExplainer\data` |
| Settings | `.env` (environment variables) | environment variables, then `%APPDATA%\PriceChangeExplainer\settings.json` (first-run pop-up) |
| Legacy files | bind mounts, read only | the two folders chosen in the pop-up, or the bundled `sample_data` |
