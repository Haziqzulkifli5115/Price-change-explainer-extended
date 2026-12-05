// User administration: the business rules behind the admin API, the create-admin script and the
// demo seed. Every function takes a database or transaction, so the caller writes the change and
// its audit row in the SAME transaction (both or neither). Errors are HTTP errors with a
// plain-language message.
import { and, asc, eq, sql } from 'drizzle-orm'
import { createError } from 'h3'
import { users, vendors, type User } from '../db/schema'
import type { DbOrTx } from '../db/types'
import { passwordProblem, type CreateUserInput, type Role } from '../../shared/auth'
import { hashPassword } from './password'

export type UserStatus = 'active' | 'disabled' | 'locked'

/** What the admin page and the audit log may see of a user: never the hash. */
export interface UserView {
  id: string
  email: string
  displayName: string
  role: Role
  supplierLifnr: string | null
  supplierName: string | null
  status: UserStatus
  isActive: boolean
  lockedUntil: string | null
  lastLoginAt: string | null
  createdAt: string
}

const fail = (statusCode: number, message: string) =>
  createError({ statusCode, statusMessage: statusCode === 404 ? 'Not Found' : statusCode === 409 ? 'Conflict' : 'Bad Request', message })

export function statusOf(u: Pick<User, 'isActive' | 'lockedUntil'>, now = new Date()): UserStatus {
  if (!u.isActive) return 'disabled'
  if (u.lockedUntil && u.lockedUntil > now) return 'locked'
  return 'active'
}

function view(u: User, supplierName: string | null, now = new Date()): UserView {
  return {
    id: u.id,
    email: u.email,
    displayName: u.displayName,
    role: u.role,
    supplierLifnr: u.supplierLifnr,
    supplierName,
    status: statusOf(u, now),
    isActive: u.isActive,
    lockedUntil: u.lockedUntil?.toISOString() ?? null,
    lastLoginAt: u.lastLoginAt?.toISOString() ?? null,
    createdAt: u.createdAt.toISOString(),
  }
}

/** The fields recorded in the audit log for a user (no hash, no session data). */
export function auditView(u: User) {
  return {
    email: u.email,
    displayName: u.displayName,
    role: u.role,
    supplierLifnr: u.supplierLifnr,
    isActive: u.isActive,
    lockedUntil: u.lockedUntil?.toISOString() ?? null,
  }
}

export async function listUsers(db: DbOrTx): Promise<UserView[]> {
  const rows = await db.select({ u: users, supplierName: vendors.name })
    .from(users).leftJoin(vendors, eq(vendors.lifnr, users.supplierLifnr))
    .orderBy(asc(users.role), asc(users.displayName))
  const now = new Date()
  return rows.map(r => view(r.u, r.supplierName, now))
}

/** Vendors a supplier account can be linked to: only those SAP knows. */
export async function listKnownVendors(db: DbOrTx) {
  return db.select({ lifnr: vendors.lifnr, name: vendors.name, country: vendors.country })
    .from(vendors).where(eq(vendors.knownInSap, true)).orderBy(asc(vendors.name))
}

async function assertKnownVendor(db: DbOrTx, lifnr: string) {
  const [v] = await db.select({ knownInSap: vendors.knownInSap }).from(vendors).where(eq(vendors.lifnr, lifnr))
  if (!v) throw fail(400, `Supplier ${lifnr} is not in the imported vendor list.`)
  if (!v.knownInSap) throw fail(400, `Supplier ${lifnr} is not known in SAP, so it cannot have an account.`)
}

/** Loads a user and locks its row until the transaction ends (no two admins change it at once). */
async function lockUser(db: DbOrTx, id: string): Promise<User> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw fail(404, 'User not found.')
  const [u] = await db.select().from(users).where(eq(users.id, id)).for('update')
  if (!u) throw fail(404, 'User not found.')
  return u
}

export async function createUser(db: DbOrTx, input: CreateUserInput): Promise<User> {
  // The schema already checked the shape; these are the rules that need the database.
  const [exists] = await db.select({ id: users.id }).from(users).where(eq(users.email, input.email))
  if (exists) throw fail(409, 'An account with this email already exists.')
  if (input.role === 'supplier') await assertKnownVendor(db, input.supplierLifnr!)
  const [created] = await db.insert(users).values({
    email: input.email,
    displayName: input.displayName,
    role: input.role,
    supplierLifnr: input.role === 'supplier' ? input.supplierLifnr! : null,
    passwordHash: await hashPassword(input.password),
  }).returning()
  return created!
}

export interface Change { before: User, after: User }

export async function disableUser(db: DbOrTx, actorId: string, targetId: string): Promise<Change> {
  const before = await lockUser(db, targetId)
  if (before.id === actorId) throw fail(409, 'You cannot disable your own account.')
  if (!before.isActive) throw fail(409, 'This account is already disabled.')
  if (before.role === 'admin') {
    // Lock every active admin row, so two admins disabling each other at the same moment cannot
    // leave the system with none.
    const admins = await db.select({ id: users.id }).from(users)
      .where(and(eq(users.role, 'admin'), eq(users.isActive, true))).for('update')
    if (admins.length <= 1) throw fail(409, 'This is the last active administrator and cannot be disabled.')
  }
  const [after] = await db.update(users)
    .set({ isActive: false, sessionVersion: sql`${users.sessionVersion} + 1`, updatedAt: new Date() })
    .where(eq(users.id, targetId)).returning()
  return { before, after: after! }
}

export async function enableUser(db: DbOrTx, targetId: string): Promise<Change> {
  const before = await lockUser(db, targetId)
  if (before.isActive) throw fail(409, 'This account is already active.')
  if (before.role === 'supplier' && before.supplierLifnr) await assertKnownVendor(db, before.supplierLifnr)
  const [after] = await db.update(users).set({ isActive: true, updatedAt: new Date() })
    .where(eq(users.id, targetId)).returning()
  return { before, after: after! }
}

export async function unlockUser(db: DbOrTx, targetId: string): Promise<Change> {
  const before = await lockUser(db, targetId)
  const [after] = await db.update(users).set({ lockedUntil: null, failedLoginCount: 0, updatedAt: new Date() })
    .where(eq(users.id, targetId)).returning()
  return { before, after: after! }
}

/** Sets a new password, signs the user out everywhere (session_version + 1) and clears any lock. */
export async function resetPassword(db: DbOrTx, targetId: string, password: string): Promise<Change> {
  const before = await lockUser(db, targetId)
  const problem = passwordProblem(password, before.email)
  if (problem) throw fail(400, problem)
  const [after] = await db.update(users).set({
    passwordHash: await hashPassword(password),
    sessionVersion: sql`${users.sessionVersion} + 1`,
    lockedUntil: null,
    failedLoginCount: 0,
    updatedAt: new Date(),
  }).where(eq(users.id, targetId)).returning()
  return { before, after: after! }
}

export async function activeAdminCount(db: DbOrTx): Promise<number> {
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(users)
    .where(and(eq(users.role, 'admin'), eq(users.isActive, true)))
  return r?.n ?? 0
}
