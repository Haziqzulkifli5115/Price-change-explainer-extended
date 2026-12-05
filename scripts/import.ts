// Command-line entry for the legacy import.
//   Local:   npm run import
//   Docker:  docker compose run --rm app node .output/scripts/import.mjs
//
// Settings (environment variables, or .env when present):
//   NUXT_DATABASE_URL, NUXT_LEGACY_EXPORTS_DIR, NUXT_LEGACY_COMPANY_DIR
//   NUXT_IMPORT_REPORT_PATH (default docs/import-report.md; "none" to skip)
//   NUXT_MIGRATIONS_DIR     (default server/db/migrations)
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import pg from 'pg'
import { drizzle } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import * as schema from '../server/db/schema'
import { runImport } from '../server/import/run-import'
import { logger } from '../server/utils/logger'

async function main(): Promise<number> {
  if (existsSync('.env') && typeof process.loadEnvFile === 'function') process.loadEnvFile('.env')

  const env = (name: string) => {
    const v = process.env[name]?.trim()
    if (!v) throw new Error(`${name} is not set (see .env.example)`)
    return v
  }
  const databaseUrl = env('NUXT_DATABASE_URL')
  const exportsDir = resolve(env('NUXT_LEGACY_EXPORTS_DIR'))
  const companyDir = resolve(env('NUXT_LEGACY_COMPANY_DIR'))
  const reportSetting = process.env.NUXT_IMPORT_REPORT_PATH?.trim() || 'docs/import-report.md'
  const reportPath = reportSetting === 'none' ? null : resolve(reportSetting)

  const pool = new pg.Pool({ connectionString: databaseUrl, max: 2 })
  try {
    const db = drizzle(pool, { schema })
    // Make sure the tables exist even if the web server has never started.
    await migrate(db, { migrationsFolder: resolve(process.env.NUXT_MIGRATIONS_DIR?.trim() || 'server/db/migrations') })

    logger.info('import started', { exportsDir, companyDir })
    const result = await runImport({ db, exportsDir, companyDir, reportPath, log: (msg, f) => logger.info(msg, f) })

    console.log(`\nImport run #${result.runId} succeeded (SAP costing date ${result.costingDate})\n`)
    console.log('Rows per table:')
    console.table(result.rowCounts)
    console.log('Issues per type:')
    console.table(result.issueCounts)
    for (const c of result.checks) console.log(`  ${c}`)
    console.log(result.reportWritten ? `\nReport: ${result.reportWritten}` : '\nReport not written.')
    return result.checks.some(c => c.startsWith('FAILED')) ? 2 : 0
  }
  finally {
    await pool.end()
  }
}

main().then(
  code => process.exit(code),
  (err) => {
    logger.error('import failed; previous data left unchanged', { err: err instanceof Error ? err.message : String(err) })
    process.exit(1)
  },
)
