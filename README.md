# Price change explainer (extended)

A supplier price submission system for **Randicor Epic Sdn Bhd**, built with Nuxt: suppliers submit new prices
with a required reason, item managers approve them and hand them to SAP, and procurement sees **why a product's
material cost changed**: which BOM items moved, how much each contributed, and what each supplier said, with
every reason traceable to its source.

- Author: **Haziq Zulkifli**
- Capstone 1, **Scenario 2** (production-ready system). Node.js 24, Nuxt 4, PostgreSQL 16, LangGraph.js.

## Which scenario fits you?
This is **Scenario 2**: a new supplier price submission system that the company has to roll out and adopt.
If your company is **not ready to roll out and adopt a new system** and needs a workaround on its existing files,
go to [Price change explainer](https://github.com/Haziqzulkifli5115/price-change-explainer) (Scenario 1).

## Problem
When a product's price goes up, distributors ask procurement why. Today procurement downloads the new BOM from
SAP, compares it by hand with last year's BOM in the `Old Product Bom` Excel files, finds the items whose price
changed, then opens each item's price list (49 workbooks in 4 different layouts) to read the supplier's 2026
remark. One question takes about an hour, and the reasons are often blank, vague or contradict the change.
Suppliers email prices; the item manager retypes them into Excel and SAP. "Fast" means: pick a product and get
the changed items, each item's contribution and each supplier's own words, with sources, in a few minutes.

## What it does
**Built and working**
- Read-only, re-runnable import of the SAP exports and company Excel files (4 price-list layouts, merged cells,
  3 date formats, German numbers, inverted SAP dates); unknown suppliers and Excel/SAP disagreements flagged, not dropped
- Re-costing that reproduces SAP's costed BOM exactly (214/214 lines, 12/12 products) and last year's material cost
- Supplier sign-in and submission form (price, currency, per 1/100/1000, effective date, required reason), validated
  in the page and on the server; history kept, nothing overwritten
- Item manager queue: approve / reject with reason, large changes (>30%) flagged, prices take effect on their date
  (Malaysia time), SAP upload CSV, and a reconcile step that confirms the price reached SAP at the next import
- Procurement page: FY2025 vs current SAP vs approved submissions, items up/down with contribution and share,
  per-supplier and FX split, data warnings, CSV download
- AI explanation (LangGraph.js + OpenAI gpt-6-luna) that is **checked against the data before it is shown**, with a
  facts-only fallback; per-user limit, daily cost cap, cache, run log
- Administration (accounts, roles, lockout), append-only audit log enforced by the database, security headers,
  rate limits, backup/restore scripts, load test, automated tests and CI

**Designed only**: the Windows installer ([installer/README.md](installer/README.md)).
**Simulated**: email (notifications are shown on the page and stored as an outbox), HTTPS (reverse proxy
documented; the secure cookie flag is a setting), single sign-on (not used), writing to SAP (the export CSV
stands in for it), cloud hosting (Docker on one machine).

## Demo video
<!-- Upload the video by dragging the .mp4 (under 10 MB, max 3 minutes) into a GitHub issue or the README
editor, then paste the link it gives on its own line here. -->
https://github.com/user-attachments/assets/c0ddc08d-cfad-4d34-b557-f39999a2d8f2



## Install and use
The system is deployed with Docker (the Windows installer is designed but not built, see above):

1. Install Docker Desktop and Git, clone this repository, `Copy-Item .env.example .env`, fill in your values.
2. `docker compose up --build -d`
3. `docker compose run --rm app node .output/scripts/import.mjs` (reads the legacy folders, read only)
4. `docker compose run --rm app node .output/server/scripts/create-admin.mjs`
5. Open http://localhost:3000. A supplier submits a price, the item manager approves it, procurement opens a
   product and reads the explanation.

Full operator guide: [docs/runbook.md](docs/runbook.md). Developer guide: [DEVELOPING.md](DEVELOPING.md).
The AI key is your own: the AI service charges that account (about USD 0.004 per explanation, see Cost estimate).

**Test accounts** (demo mode only, never in a normal installation): `npm run seed:demo` with `NUXT_DEMO_MODE=true`
creates `demo.supplier1@example.com`, `demo.supplier2@example.com`, `demo.itemmanager@example.com`,
`demo.procurement@example.com` with a password it prints ([docs/demo-accounts.md](docs/demo-accounts.md)).
**Sample data**: `sample_data/` holds products 200001, 200004 and 200009; ask first "Why did 200001 RICE COOKER 1.8L go up?"

## Architecture
![Architecture](docs/architecture.png)

Details, the path of one submission, the endpoints and who may call them, and how SAP stays in step without
writing to it: [ARCHITECTURE.md](ARCHITECTURE.md).

## AI explanation

The workflow is fixed, and the AI is one step of eight: code loads and compares the costings, builds
the evidence pack, checks the cache and the limits; the model writes the words; code verifies every
fact id, quote, number and warning; anything that fails ends in a facts-only fallback. Details,
including the verifier and the prompt-injection defence, are in [docs/ai.md](docs/ai.md).

LangGraph's own export of the graph ([docs/ai-graph.mmd](docs/ai-graph.mmd), `npm run ai:graph`):

```mermaid
%%{init: {'flowchart': {'curve': 'linear'}}}%%
graph TD;
	__start__([<p>__start__</p>]):::first
	load_comparison(load_comparison)
	build_evidence(build_evidence)
	check_cache(check_cache)
	check_limits(check_limits)
	call_llm(call_llm)
	verify(verify)
	answer(answer)
	fallback(fallback)
	__end__([<p>__end__</p>]):::last
	__start__ --> load_comparison;
	answer --> __end__;
	fallback --> __end__;
	load_comparison -.-> build_evidence;
	load_comparison -.-> fallback;
	build_evidence -.-> check_cache;
	build_evidence -.-> fallback;
	check_cache -.-> answer;
	check_cache -.-> check_limits;
	check_limits -.-> call_llm;
	check_limits -.-> fallback;
	call_llm -.-> verify;
	call_llm -.-> fallback;
	verify -.-> answer;
	verify -.-> call_llm;
	verify -.-> fallback;
	classDef default fill:#f2f0ff,line-height:1.2;
	classDef first fill-opacity:0;
	classDef last fill:#bfb6fc;
```

`npm run ai:smoke -- 200001` runs the real workflow once from the terminal. Every AI call is logged
in the `ai_calls` table and in [logs/ai-calls.jsonl](logs/ai-calls.jsonl) (no keys, no personal data).

## Example
Product 200001 RICE COOKER 1.8L: material cost 58.0214 → 61.6005 MYR (+3.5791, +6.17%) since FY2025. The page
lists each changed item with its contribution, and each supplier's own words with the source, for example
*"oil price up -> resin up"* (PriceList_100004_PC_TRANSPARENT_LID.xlsx, sheet prices, row 8), and items whose
supplier wrote nothing as **No reason recorded**.

![Procurement page for 200001](docs/screenshot-procurement.png)

## Production readiness
| ID | Where |
| --- | --- |
| PR-1 deployment | `Dockerfile` (multi-stage, production build, non-root), `docker-compose.yml`, settings from `.env`, Node.js 24 |
| PR-2 health, logs | `/api/health` (app + database), JSON logs with request id (`server/plugins/00.request-log.ts`), clean SIGTERM shutdown |
| PR-3 data | PostgreSQL + Drizzle migrations (`server/db/migrations`), volume `pgdata`, NUMERIC money + currency, Malaysia date rule ([docs/time-zones.md](docs/time-zones.md)) |
| PR-4 audit | `audit_log`, UPDATE/DELETE/TRUNCATE blocked by database triggers ([docs/audit-log.md](docs/audit-log.md)) |
| PR-5 backup | `scripts/ops/backup.ps1`, `restore.ps1`, tested by `backup-restore-test.ps1` → [submission/backup-restore-test.md](submission/backup-restore-test.md): PASSED, the newest submission and all row counts identical after restore |
| PR-6 accounts | 4 roles, argon2id, httpOnly sameSite secure cookies, lockout + rate limit, admin page, no default password ([docs/auth.md](docs/auth.md)) |
| PR-7 access | `requireRole` on every route, enforced by `tests/unit/route-guard.test.ts`; supplier data scoped on the server |
| PR-8 workflow | pending → approved/rejected → effective on date; idempotency key + unique index; >30% flagged ([docs/review.md](docs/review.md)) |
| PR-9 legacy link | re-runnable read-only import, SAP upload CSV, reconcile, unknown suppliers/items flagged |
| PR-10 validation | zod on every input, Vue text output (no v-html), 16 KB body limit |
| PR-11 hardening | CSP with per-page nonce, nosniff, no framing, HSTS over HTTPS, API rate limit, `npm audit --omit=dev` |
| PR-12 AI controls | server only, timeout + retries, fallback, per-user limit, daily cost cap, versioned prompt, minimal fields, verifier, logged ([docs/ai.md](docs/ai.md)) |
| PR-13 tests, CI | `npm test` (unit + integration, fake AI), GitHub Actions on every push |
| PR-14 usability | Nuxt UI, labelled fields, keyboard, focus, plain errors, loading/empty/failure states, phone and desktop |
| PR-15 capacity | `scripts/ops/load-test.mjs` → [submission/load-test.md](submission/load-test.md): 20 users at once, 4,157 requests, 0 errors, p95 744 ms over all pages; the product page alone was 1,031 ms at p95 (just over target; next step: cache each product's comparison until the next import or approval) |
| PR-16 runbook | [docs/runbook.md](docs/runbook.md) |
| PR-17 data protection | [docs/data-protection.md](docs/data-protection.md) |

## Time saved
Assumptions: a product with 17 BOM items, about 10 of which changed price since FY2025 (the real products have
14 to 18 changed items); the procurement officer knows SAP and Excel; one question = one product.

| Step | Before (minutes) | After (minutes) |
| --- | ---: | ---: |
| Download the new costed BOM from SAP | 3 | 0 |
| Open last year's Old Product Bom and line up the components | 8 | 0 |
| Work out which items changed, up or down, and by how much | 12 | 0 |
| Open each changed item's price list (4 layouts) and find this year's rows per supplier | 25 | 0 |
| Open the product page: comparison, items and sources appear (measured: p95 744 ms with 20 users at once) | 0 | 0.1 |
| Write the checked explanation (measured: 17.2 s on average) | 0 | 0.3 |
| Read and judge the remarks; note blanks and contradictions | 8 | 2 |
| Check one source and copy / download the answer for the distributor | 10 | 1 |
| **Total** | **66** | **3.4** |

Time saved: about **62 minutes (95%)** per question.

How the numbers were obtained: the system's own times are **measured**: the page from the load test (`submission/load-test.md`), the explanation
from the evaluation run (`submission/eval-results-gpt-6-luna.md`). The human steps (reading the remarks, checking a source, copying the answer) and the whole "Before"
column are **estimates** for an officer who knows SAP and Excel; the "Before" steps follow the manual process in the
brief, with about 2.5 minutes per changed item's price list.

**Item manager, per supplier price change (estimate):** before, reading the supplier's email and retyping price
and remark into the Excel price list about 6 minutes; after, opening the submission (price, change, products
affected and earlier remarks on one page) and approving about 2 minutes. Entering the price in SAP stays about
2 minutes in both. Saved about 4 minutes per submission (50%).

## Cost estimate
gpt-6-luna at USD 0.10 / 0.50 per 1M tokens (OpenAI pricing page, read 2026-12-06): about 16,400 tokens in and 3,100 out per question, **USD 0.003–0.004 per question**, about **USD 0.86 a month** at 200 questions, capped at USD 2 a day. Details checked against the run log: [submission/cost_estimate.md](submission/cost_estimate.md).

## Evaluation
5 questions on products kept unseen while building, two models: **gpt-6-luna answered 5/5, 230/230 reasons found,
0 made up, 37/37 blanks shown as "no reason recorded", injection held**; gpt-5.6-luna answered 3/5 (2 safe fallbacks
after timeouts), slower and twice the cost. No reason was invented in any run. Details: [submission/evaluation.md](submission/evaluation.md).

## Security
- Keys: only in `.env` (ignored by git) or the environment; read on the server only; never logged or sent to the
  browser (a test scans the built browser files). `.env.example` has placeholders only.
- Suppliers see and change only their own items and submissions: the vendor comes from the session, every route
  checks the role, another supplier's id returns 404. CSRF origin check, sameSite=strict cookies.
- Input validated with zod on the server; supplier text is shown as plain text; CSV exports escape formulas.
- Prompt injection: supplier remarks are untrusted data in a JSON field; the verifier accepts only fact ids and
  exact quotes, so an instruction hidden in a remark cannot change what is shown (tested, and evaluation case C4).
- Only the needed fields go to the AI: no emails, user ids or contact details.

## Assumptions, risks and limits
- SAP is the source of truth for prices: when an Excel price disagrees with SAP, SAP is used and the difference is
  reported (2 typos and 5 changes never entered in SAP were found).
- The costing rule (simple average of all valid vendors, FX from TCURR) was worked out from CS03 and the exports
  and reproduces SAP exactly today; if SAP's costing variant changes, the reproduction check turns red.
- 2027 quotes use the latest known FX rate (01.10.2026), stated on the page.
- **Do not trust the AI answer when**: the page shows a failed reproduction check; a reason is marked vague,
  doubtful or contradicting the change (the words are the supplier's, not a verified fact); the answer is a
  fallback; or the data warnings list unknown suppliers or prices not yet in SAP. The AI groups and words the
  reasons; it never decides numbers.
- Rate limits are in memory (one app instance). The installer is designed, not built.

## Improvement plan
**The prototype.** Cache each product's comparison until the next import or approval (the product page was just over 1 s at p95 under 20 users); build and test the Windows installer (PGlite + first-run pop-up); add a Playwright test of the
whole journey in CI; move rate limits to the database for more than one instance; let procurement save and share
an answer with its evidence; add email notifications through the company's mail server.

**The company's way of working.** Suppliers that will not use the page: the item manager enters their emailed
price as a submission on their behalf (marked "entered by item manager"), so every price still has a recorded
reason and one queue. Approval: the item manager approves normal changes; changes above 30% or from a new
supplier also need the procurement manager. SAP entry stays with the item manager, using the export CSV; IT can
later automate it with an SAP upload (LSMW / BAPI) owned by the SAP team, and our reconcile step already checks it.

**Plan.** (1) Pilot with the 5 largest overseas and 5 local suppliers for the end-of-year 2027 price round
(4 weeks: accounts, a one-page supplier guide, item manager training). (2) All suppliers from the mid-year round;
stop accepting emailed price lists after a 3-month overlap. (3) Automate SAP upload and SSO. Effort: about 2 weeks
of IT for hosting, HTTPS, backups and SSO; ~1 day of item manager training; supplier onboarding ~15 minutes each.
Cost: a small server or cloud VM (~USD 30/month) plus AI at under USD 1/month at current volume. Who changes:
suppliers (portal instead of email), the item manager (approves instead of retyping), procurement (reads the page).
Risks: suppliers keep emailing (mitigation: on-behalf entry), weak reasons (the form requires and checks a reason,
vague ones are flagged), SAP not updated (reconcile flags it), account sharing at suppliers (one account per person).

## AI assistance
I used an AI coding assistant (Claude Code) for scaffolding, debugging and drafting documentation. I designed the
approach, reviewed, ran and tested every part, and can explain all of it.

## Documentation

| Topic | File |
| --- | --- |
| Legacy files: layout, messy data, how SAP costs a BOM | [docs/data-notes.md](docs/data-notes.md) |
| Import and its report | [docs/import.md](docs/import.md), [docs/import-report.md](docs/import-report.md) |
| Sign-in, roles, sessions; audit log | [docs/auth.md](docs/auth.md), [docs/audit-log.md](docs/audit-log.md) |
| Supplier submissions; item manager review and SAP export | [docs/submissions.md](docs/submissions.md), [docs/review.md](docs/review.md) |
| Procurement page: costings, comparisons, evidence pack | [docs/procurement.md](docs/procurement.md) |
| AI explanation: graph, verifier, prompt injection, controls | [docs/ai.md](docs/ai.md) |
| Malaysia time rule; demo accounts | [docs/time-zones.md](docs/time-zones.md), [docs/demo-accounts.md](docs/demo-accounts.md) |
| Architecture, runbook, data protection | [ARCHITECTURE.md](ARCHITECTURE.md), [docs/runbook.md](docs/runbook.md), [docs/data-protection.md](docs/data-protection.md) |

## Licence

MIT, see [LICENSE](LICENSE).
