# Cost estimate (Scenario 2)

- **Model:** gpt-6-luna (OpenAI), prompt `explain_v1`, runs on 2026-12-06/07; **37 calls** in
  [../logs/ai-calls.jsonl](../logs/ai-calls.jsonl) (15 answered questions, the rest errors, timeouts and the
  evaluation's second model). Summary: `node scripts/ops/cost-report.mjs`.
- **Price:** USD **0.10** per 1M input tokens and USD **0.50** per 1M output tokens,
  https://developers.openai.com/api/docs/pricing, read 2026-12-06 (gpt-5.6-luna: 0.20 / 1.20, read 2026-12-07).

## Tokens and cost per question (from the log)

| Basis | Tokens in | Tokens out | Cost per question |
| --- | ---: | ---: | ---: |
| Evaluation run, gpt-6-luna, 5 unseen products (`eval-results-gpt-6-luna.json`) | 16,413 | 3,058 | USD 0.0032 |
| All 15 answered questions in the log (includes answers that needed a retry) | 17,979 | 3,345 | USD 0.0035 (list) / 0.0043 (logged) |

Check: 16,413 × 0.10 / 1M + 3,058 × 0.50 / 1M = 0.00164 + 0.00153 = **USD 0.0032**. The logged average for all
answered questions (USD 0.0043) is higher because some needed a second call after the verifier refused the
first answer, and failed attempts are billed too; this is the realistic figure for budgeting.

Repeated questions cost nothing: the same evidence, prompt and model return the stored, verified answer.

## Per month

Volume: 12 products. Price questions arrive mainly after the year-end and mid-year price rounds; assume
procurement and item managers ask about each product 10–15 times a month at peak, plus re-checks after
approvals: **about 200 AI explanations a month**.

200 × USD 0.0043 = **USD 0.86 per month** (USD 0.64 at the single-call rate). The daily cost cap
(`NUXT_AI_DAILY_COST_CAP_USD=2.00`) bounds a bad day at USD 2.00 and a worst-case month at USD 62.

Hosting (one small VM with Docker, PostgreSQL in a container) is the larger cost: about USD 20–30 a month.
