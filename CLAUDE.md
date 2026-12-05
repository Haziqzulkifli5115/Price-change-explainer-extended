# Project: price-change-explainer-extended (Capstone 1, Scenario 2)

## Paths
- LEGACY folder (read-only): "C:\Users\haziqzul\OneDrive\Documents\Generative AI Training\Capstone1"
- LEGACY exports: LEGACY\exports
- LEGACY company files: LEGACY\company_files
- This project: C:\dev\price-change-explainer-extended

## Context
- The brief is in LEGACY\README.md, LEGACY\GRADING_CRITERIA_STUDENT.md and LEGACY\SUBMISSION.md. Read them before any major decision. The PR-1 to PR-17 production-ready specification in the README is the checklist.
- Business problem: procurement must quickly explain why a product's price went up: which BOM items changed vs last year (up or down), how much each contributes, and the supplier's reason.

## Hard rules (breaking these caps marks at 40)
- NEVER connect to the legacy SQL Server database. The only input is the files in LEGACY\exports and LEGACY\company_files, read-only.
- NEVER modify anything in the LEGACY folder.
- The web app MUST be Nuxt (current version), Node.js 20 or later.
- No secrets in the repository. Only placeholders in .env.example. .env is in .gitignore.

## Stack decisions
- Nuxt with server routes in server/api as the back end. TypeScript everywhere.
- Database: PostgreSQL in Docker (docker compose). Drizzle ORM with the PostgreSQL dialect plus drizzle-kit migrations. Keep the code driver-agnostic so PGlite can be used for the Windows installer later.
- Money: NUMERIC columns plus a currency code. Never JS floats for money; use decimal.js for arithmetic.
- Auth: nuxt-auth-utils sealed cookie sessions, argon2 or bcryptjs hashes. Roles: supplier, item_manager, procurement, admin.
- Validation: zod schemas shared by the page and the server.
- AI: LangGraph.js + LangChain.js, called from the server only. The workflow is fixed: load data -> compare (code) -> build evidence pack (code) -> explain (LLM) -> verify citations (code) -> fallback table if verification fails or the AI times out. The LLM never does arithmetic. Prompts are versioned files in prompts/. The model is chosen by the NUXT_LLM_MODEL env var. Every AI call is logged (input, output, tokens, time).
- Tests: Vitest (unit/integration) and Playwright (one end-to-end test). `npm test` runs them without calling the real AI.
- CI: GitHub Actions running lint, typecheck, tests and build.
- Settings only from environment variables (NUXT_ prefix, private ones under runtimeConfig, never runtimeConfig.public).

## Working style
- Small steps. After each step: run lint, typecheck and tests, and tell me what changed and how to check it.
- Explain non-obvious code in plain English; I must be able to defend it in a live Q&A.
- Ask me before adding a large dependency.
