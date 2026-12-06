// Runs the real AI explanation workflow once from the terminal and prints the result.
//   npm run ai:smoke -- 200001                      FY2025 -> current SAP
//   npm run ai:smoke -- 200001 --submissions        current SAP -> approved submissions (today)
//   npm run ai:smoke -- 200001 --date=2027-01-01    costing date for the submissions comparison
//   npm run ai:smoke -- 200001 --fresh              ignore a stored answer, ask the AI again
// Settings from .env (NUXT_LLM_PROVIDER, NUXT_LLM_MODEL, NUXT_LLM_API_KEY, NUXT_AI_*), like the
// server. The call is logged in ai_calls and logs/ai-calls.jsonl (user role "cli") and counts for
// the daily cost cap. The key is never printed.
import { existsSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import pg from 'pg'
import { drizzle } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import * as schema from '../server/db/schema'
import { explainProduct } from '../server/ai/service'
import { aiSettingsFromEnv } from '../server/ai/settings'
import { priceFor } from '../server/ai/model-prices'
import { loadLegacyData } from '../server/procurement/data'
import { malaysiaToday } from '../shared/time'

async function main() {
  const args = process.argv.slice(2)
  const code = args.find(a => !a.startsWith('--'))
  if (!code || !/^\d{6}$/.test(code)) throw new Error('usage: npm run ai:smoke -- <6-digit product> [--submissions] [--date=YYYY-MM-DD] [--fresh]')
  if (existsSync('.env') && typeof process.loadEnvFile === 'function') process.loadEnvFile('.env')
  const url = process.env.NUXT_DATABASE_URL?.trim()
  if (!url) throw new Error('NUXT_DATABASE_URL is not set (see .env.example)')
  const settings = aiSettingsFromEnv(process.env, msg => console.warn(`warning: ${msg}`))
  const today = malaysiaToday()
  const date = args.find(a => a.startsWith('--date='))?.slice(7) ?? today
  const kind = args.includes('--submissions') ? 'current_to_submissions' : 'fy2025_to_current'

  const pool = new pg.Pool({ connectionString: url, max: 2 })
  try {
    const db = drizzle(pool, { schema })
    // Same as the server at start-up: apply any pending migrations (e.g. the ai_calls table).
    await migrate(db, { migrationsFolder: 'server/db/migrations' })
    await loadLegacyData(db)
    console.log(`Product ${code}, ${kind}, date ${date}; provider ${settings.provider}, model ${settings.model}${priceFor(settings.model).known ? '' : ' (price unknown: counted at the high default)'}\n`)
    const result = await explainProduct(db, {
      requestId: `cli-${randomUUID()}`,
      code,
      kind,
      date,
      includePending: false,
      today,
      userId: null,
      userRole: 'cli',
      refresh: args.includes('--fresh'),
    }, { settings, onProgress: stage => console.log(`  ... ${stage}`) })

    console.log(`\nOutcome: ${result.outcome} (${result.status})${result.message ? `: ${result.message}` : ''}`)
    if (result.explanation) {
      const e = result.explanation
      console.log(`\nSUMMARY\n  ${e.summary}`)
      console.log('\nTHEMES')
      for (const t of e.themes) console.log(`  ${t.theme} [${t.fact_ids.join(', ')}]\n    ${t.explanation}`)
      console.log('\nITEMS')
      for (const it of e.items) console.log(`  ${it.fact_id}: ${it.quote === null ? '(no quote)' : `"${it.quote}"`}\n    ${it.comment}`)
      console.log(`\nUNEXPLAINED  ${e.unexplained_fact_ids.join(', ') || '(none)'}`)
      console.log('\nWARNINGS')
      for (const w of e.warnings) console.log(`  ${w}`)
    }
    console.log(`\nEvidence ${result.evidenceHash}\nPrompt ${result.promptVersion}, model ${result.model}, AI calls ${result.attempts}${result.cached ? ' (stored answer reused)' : ''}`)
    console.log(`Tokens in ${result.usage.inputTokens}, out ${result.usage.outputTokens}; cost USD ${result.usage.costUsd}; latency ${result.usage.latencyMs} ms`)
    console.log(`Request id ${result.requestId} (ai_calls and ${settings.logFile ?? 'no log file'})`)
    process.exitCode = result.outcome === 'answer' ? 0 : 2
  }
  finally {
    await pool.end()
  }
}

main().catch((err) => {
  console.error(`ai:smoke failed: ${(err as Error).message}`)
  process.exit(1)
})
