// First administrator and demo accounts. Used by scripts/create-admin.ts and scripts/seed-demo.ts.
// There is no default account or password anywhere in the code.
import { randomBytes } from 'node:crypto'
import { asc, eq, sql } from 'drizzle-orm'
import { users, vendors } from '../db/schema'
import type { Db } from '../db/types'
import { createUserSchema, type Role } from '../../shared/auth'
import { writeAudit } from '../utils/audit'
import { activeAdminCount, auditView, createUser } from './users'
import { hashPassword } from './password'

const SYSTEM = { userId: null, role: 'system' }

export class BootstrapError extends Error {
  override name = 'BootstrapError'
}

/** Creates the first administrator. Refuses when an active administrator already exists. */
export async function createFirstAdmin(db: Db, input: { displayName: string, email: string, password: string }) {
  const parsed = createUserSchema.safeParse({ ...input, role: 'admin', supplierLifnr: null })
  if (!parsed.success) throw new BootstrapError(parsed.error.issues.map(i => i.message).join(' '))
  return db.transaction(async (tx) => {
    // One create-admin at a time, even if started twice at once.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('create-admin'))`)
    if (await activeAdminCount(tx) > 0) {
      throw new BootstrapError('An active administrator already exists. Use the admin page to add more administrators.')
    }
    const user = await createUser(tx, parsed.data)
    await writeAudit(null, { action: 'admin_bootstrapped', actor: SYSTEM, entityType: 'user', entityId: user.id, newValue: auditView(user), reason: 'npm run create-admin' }, tx)
    return user
  })
}

export interface DemoAccount { email: string, displayName: string, role: Role, supplierLifnr: string | null }

/**
 * Demo accounts for trying the system (sample data mode). Allowed ONLY when NUXT_DEMO_MODE=true.
 * Creates them, or resets their password and enables them if they exist. Returns the accounts and
 * the password (printed by the script).
 */
export async function seedDemoAccounts(db: Db, opts: { demoMode: boolean, password?: string }) {
  if (!opts.demoMode) throw new BootstrapError('Demo accounts are only created when NUXT_DEMO_MODE=true.')
  const password = opts.password || `demo-${randomBytes(9).toString('base64url')}`
  if (password.length < 12) throw new BootstrapError('NUXT_DEMO_PASSWORD must be at least 12 characters.')

  // Two real suppliers from the imported SAP vendor list.
  const suppliers = await db.select({ lifnr: vendors.lifnr, name: vendors.name }).from(vendors)
    .where(eq(vendors.knownInSap, true)).orderBy(asc(vendors.lifnr)).limit(2)
  if (suppliers.length < 2) throw new BootstrapError('Import the legacy data (or the sample) first: no SAP vendors found.')

  const accounts: DemoAccount[] = [
    { email: 'demo.supplier1@example.com', displayName: `Demo supplier (${suppliers[0]!.name})`, role: 'supplier', supplierLifnr: suppliers[0]!.lifnr },
    { email: 'demo.supplier2@example.com', displayName: `Demo supplier (${suppliers[1]!.name})`, role: 'supplier', supplierLifnr: suppliers[1]!.lifnr },
    { email: 'demo.itemmanager@example.com', displayName: 'Demo item manager', role: 'item_manager', supplierLifnr: null },
    { email: 'demo.procurement@example.com', displayName: 'Demo procurement', role: 'procurement', supplierLifnr: null },
  ]

  await db.transaction(async (tx) => {
    for (const a of accounts) {
      const [existing] = await tx.select().from(users).where(eq(users.email, a.email))
      if (existing) {
        await tx.update(users).set({
          displayName: a.displayName,
          role: a.role,
          supplierLifnr: a.supplierLifnr,
          passwordHash: await hashPassword(password),
          isActive: true,
          lockedUntil: null,
          failedLoginCount: 0,
          sessionVersion: sql`${users.sessionVersion} + 1`,
          updatedAt: new Date(),
        }).where(eq(users.id, existing.id))
      }
      else {
        await createUser(tx, { ...a, password })
      }
    }
    await writeAudit(null, { action: 'demo_accounts_seeded', actor: SYSTEM, entityType: 'user', newValue: { accounts: accounts.map(a => ({ email: a.email, role: a.role, supplierLifnr: a.supplierLifnr })) }, reason: 'npm run seed:demo (NUXT_DEMO_MODE=true)' }, tx)
  })
  return { accounts, password }
}
