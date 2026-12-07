// Summarises the AI run log (logs/ai-calls.jsonl) for submission/cost_estimate.md:
// calls per model and status, average tokens in/out per answered question, cost per question.
//   node scripts/ops/cost-report.mjs
import { readFileSync } from 'node:fs'

const PRICES = { 'gpt-6-luna': [0.10, 0.50], 'gpt-6-sol': [2.00, 10.00], 'gpt-5.6-luna': [0.20, 1.20] } // USD per 1M tokens, developers.openai.com/api/docs/pricing, read 2026-12-06
const rows = readFileSync('logs/ai-calls.jsonl', 'utf8').trim().split('\n').map(l => JSON.parse(l))
const by = new Map()
for (const r of rows) {
  const k = `${r.model} | ${r.status}`
  const v = by.get(k) ?? { n: 0, tin: 0, tout: 0, cost: 0, ms: 0 }
  v.n++; v.tin += r.input_tokens ?? 0; v.tout += r.output_tokens ?? 0; v.cost += Number(r.cost_usd ?? 0); v.ms += r.latency_ms ?? 0
  by.set(k, v)
}
console.log(`${rows.length} logged calls, ${rows[0]?.time} to ${rows.at(-1)?.time}\n`)
console.log('model | status | calls | avg tokens in | avg tokens out | avg cost USD | avg ms')
for (const [k, v] of by) console.log(`${k} | ${v.n} | ${(v.tin / v.n).toFixed(0)} | ${(v.tout / v.n).toFixed(0)} | ${(v.cost / v.n).toFixed(6)} | ${(v.ms / v.n).toFixed(0)}`)
const ok = rows.filter(r => r.status === 'ok')
if (ok.length) {
  const tin = ok.reduce((a, r) => a + r.input_tokens, 0) / ok.length
  const tout = ok.reduce((a, r) => a + r.output_tokens, 0) / ok.length
  const [pi, po] = PRICES[ok[0].model] ?? [NaN, NaN]
  const per = (tin * pi + tout * po) / 1e6
  console.log(`\nAnswered (ok) questions: ${ok.length}; average ${tin.toFixed(0)} in / ${tout.toFixed(0)} out tokens`)
  console.log(`Cost per question at list price: USD ${per.toFixed(6)}; logged average: USD ${(ok.reduce((a, r) => a + Number(r.cost_usd), 0) / ok.length).toFixed(6)}`)
  console.log(`Per month at 200 questions: USD ${(per * 200).toFixed(4)}`)
}
