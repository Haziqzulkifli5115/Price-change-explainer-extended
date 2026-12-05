// Demo accounts (2 suppliers mapped to real SAP vendors, 1 item manager, 1 procurement) for trying the
// system with the sample data. ONLY when NUXT_DEMO_MODE=true; never in a normal installation.
//   npm run seed:demo                     accounts
//   npm run seed:demo -- --submissions    accounts, then PENDING submissions from the demo
//                                         suppliers' real 2027 price-list quotes
// The password is NUXT_DEMO_PASSWORD if set, otherwise a new random one; it is PRINTED below.
// See docs/demo-accounts.md.
import { BootstrapError, seedDemoAccounts } from '../server/auth/bootstrap'
import { seedDemoSubmissions } from '../server/submissions/demo'
import { parseLargeChangePct } from '../server/utils/settings'
import { DEFAULT_LARGE_CHANGE_PCT, FLAG_LABELS } from '../shared/pricing'
import { openDb } from './cli-db'

async function main(): Promise<number> {
  const { db, close } = await openDb()
  try {
    const demoMode = process.env.NUXT_DEMO_MODE?.trim().toLowerCase() === 'true'
    if (!demoMode && process.env.NODE_ENV === 'production') throw new BootstrapError('Refusing in production: set NUXT_DEMO_MODE=true only for a demonstration installation.')
    const { accounts, password } = await seedDemoAccounts(db, { demoMode, password: process.env.NUXT_DEMO_PASSWORD })
    console.log('\nDemo accounts (DEMO MODE ONLY):')
    console.table(accounts.map(a => ({ email: a.email, role: a.role, supplier: a.supplierLifnr ?? '' })))
    console.log(`Demo password for all of them: ${password}\n`)

    if (process.argv.includes('--submissions')) {
      const limitPct = parseLargeChangePct(process.env.NUXT_LARGE_CHANGE_PCT) ?? DEFAULT_LARGE_CHANGE_PCT
      const { today, results, coverage } = await seedDemoSubmissions(db, { demoMode, limitPct })
      console.log(`Demo submissions from the real 2027 quotes (today in Malaysia: ${today}):`)
      console.table(results.map(r => ({
        supplier: r.supplier,
        item: r.item,
        outcome: r.outcome,
        change: r.changePct ?? '',
        flags: (r.flags ?? []).map(f => FLAG_LABELS[f]).join(', '),
        detail: r.detail,
      })))
      const missing = [
        !coverage.large_change && `no quote changes by more than ${limitPct}%`,
        !coverage.vague_reason && 'no quote has a vague reason',
        !coverage.currency_changed && 'no quote is in a different currency',
      ].filter(Boolean)
      if (missing.length) console.log(`Not in these suppliers' real quotes (nothing was made up): ${missing.join('; ')}.`)
    }
    return 0
  }
  finally {
    await close()
  }
}

main().then(code => process.exit(code), (err) => {
  console.error(err instanceof BootstrapError ? `Not created: ${err.message}` : `Failed: ${err instanceof Error ? err.message : String(err)}`)
  process.exit(err instanceof BootstrapError ? 2 : 1)
})
