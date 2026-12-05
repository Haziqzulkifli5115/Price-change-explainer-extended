// Demo accounts (2 suppliers mapped to real SAP vendors, 1 item manager, 1 procurement) for trying the
// system with the sample data. ONLY when NUXT_DEMO_MODE=true; never in a normal installation.
//   npm run seed:demo
// The password is NUXT_DEMO_PASSWORD if set, otherwise a new random one; it is PRINTED below.
// See docs/demo-accounts.md.
import { BootstrapError, seedDemoAccounts } from '../server/auth/bootstrap'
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
