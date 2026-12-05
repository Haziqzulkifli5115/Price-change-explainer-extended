// Checks an email + password and applies the account lockout. Pure business logic: the HTTP
// handler (server/api/auth/login.post.ts) turns the result into one generic message, the audit
// rows and the session cookie. `now` is a parameter so tests can move the clock.
import { eq, sql } from 'drizzle-orm'
import { users, vendors } from '../db/schema'
import type { Db } from '../db/types'
import type { Role } from '../../shared/auth'
import { verifyAgainstDummy, verifyPassword } from './password'

export const MAX_FAILED_LOGINS = 5
export const LOCK_MINUTES = 15

export type LoginFailure = 'unknown_email' | 'wrong_password' | 'locked' | 'disabled' | 'vendor_not_in_sap'

export interface LoginUser {
  id: string
  email: string
  displayName: string
  role: Role
  supplierLifnr: string | null
  sessionVersion: number
}

export type LoginResult =
  | { ok: true, user: LoginUser }
  | { ok: false, reason: LoginFailure, user: LoginUser | null, lockedNow: boolean, lockedUntil: Date | null }

export async function attemptLogin(db: Db, email: string, password: string, now: Date): Promise<LoginResult> {
  const [row] = await db
    .select({
      id: users.id,
      email: users.email,
      displayName: users.displayName,
      role: users.role,
      supplierLifnr: users.supplierLifnr,
      sessionVersion: users.sessionVersion,
      passwordHash: users.passwordHash,
      isActive: users.isActive,
      lockedUntil: users.lockedUntil,
      vendorKnown: vendors.knownInSap,
    })
    .from(users)
    .leftJoin(vendors, eq(vendors.lifnr, users.supplierLifnr))
    .where(eq(users.email, email.trim().toLowerCase()))

  const fail = (reason: LoginFailure, user: LoginUser | null, lockedNow = false, lockedUntil: Date | null = null): LoginResult =>
    ({ ok: false, reason, user, lockedNow, lockedUntil })

  // Unknown email: still spend the time of one password check, so timing reveals nothing.
  if (!row) {
    await verifyAgainstDummy(password)
    return fail('unknown_email', null)
  }

  const { passwordHash, isActive, lockedUntil, vendorKnown, ...user } = row

  // Locked: refuse without checking the password (and without counting another failure).
  if (lockedUntil && lockedUntil > now) {
    await verifyAgainstDummy(password)
    return fail('locked', user, false, lockedUntil)
  }

  if (!(await verifyPassword(passwordHash, password))) {
    // Count the failure in ONE statement (safe when two attempts arrive at once). The 5th failure in a
    // row locks the account for 15 minutes and starts the count again.
    const lockUntil = new Date(now.getTime() + LOCK_MINUTES * 60_000)
    const [after] = await db.update(users).set({
      failedLoginCount: sql`case when ${users.failedLoginCount} + 1 >= ${MAX_FAILED_LOGINS} then 0 else ${users.failedLoginCount} + 1 end`,
      lockedUntil: sql`case when ${users.failedLoginCount} + 1 >= ${MAX_FAILED_LOGINS} then ${lockUntil.toISOString()}::timestamptz else ${users.lockedUntil} end`,
      updatedAt: now,
    }).where(eq(users.id, user.id)).returning({ lockedUntil: users.lockedUntil })
    const lockedNow = !!after?.lockedUntil && after.lockedUntil > now
    return fail('wrong_password', user, lockedNow, lockedNow ? after!.lockedUntil : null)
  }

  // Right password, but the account may not be usable. Same generic message to the person.
  if (!isActive) return fail('disabled', user)
  if (user.role === 'supplier' && vendorKnown !== true) return fail('vendor_not_in_sap', user)

  await db.update(users)
    .set({ failedLoginCount: 0, lockedUntil: null, lastLoginAt: now, updatedAt: now })
    .where(eq(users.id, user.id))
  return { ok: true, user }
}
