# Price change explainer (extended)

A supplier price system for a manufacturer, built in Nuxt (Capstone 1, Scenario 2). Suppliers submit
new prices with a reason, item managers approve them and hand them to SAP, and procurement sees why a
product's material cost changed: which BOM items moved, how much each contributed, and what each
supplier said. Every number comes from code, and an AI explanation puts the facts into plain words.

- Stack: Nuxt 4 (Node.js 20+), PostgreSQL 16 with Drizzle, zod, Nuxt UI, decimal.js, LangGraph.js
  with LangChain (OpenAI), Vitest.
- Legacy data: read-only copies of the SAP exports and company Excel files, imported by
  `npm run import` ([docs/import.md](docs/import.md)). The legacy database is never used.

## Run it

```powershell
copy .env.example .env    # then fill in your own values; .env is never committed
docker compose up --build -d
docker compose run --rm app node .output/scripts/import.mjs
docker compose run --rm app node .output/server/scripts/create-admin.mjs
```

The app is then on http://localhost:3000. For development: `npm install`, `npm run dev`.
Checks: `npm run lint`, `npm run typecheck`, `npm test` (no real AI calls), `npm run build`.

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

## Licence

MIT, see [LICENSE](LICENSE).
