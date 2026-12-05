// Access control (PR-7). Every API route except the public list calls requireUser or requireRole
// (tests/unit/route-guard.test.ts checks this for every file in server/api).
import { createError, type H3Event } from 'h3'
import { eq } from 'drizzle-orm'
import { users, vendors } from '../db/schema'
import type { Role } from '../../shared/auth'
import { useDb } from './db'
import { sessionApi, type AuthUser } from './session'

/** 401 when nobody is signed in. Returns the user reloaded from the database. */
export function requireUser(event: H3Event): AuthUser {
  const user = event.context.auth
  if (!user) throw createError({ statusCode: 401, statusMessage: 'Unauthorized', message: 'Please sign in.' })
  return user
}

/** 401 when nobody is signed in, 403 when the user's role is not in the list. */
export function requireRole(event: H3Event, roles: readonly Role[]): AuthUser {
  const user = requireUser(event)
  if (!roles.includes(user.role)) {
    throw createError({ statusCode: 403, statusMessage: 'Forbidden', message: 'Your account does not have access to this.' })
  }
  return user
}

/**
 * Runs on every request (server/middleware/02.session.ts). If the request carries a session, the
 * user is reloaded from the database and the session is kept only if ALL of these still hold:
 *  - the account exists and is active,
 *  - its session_version equals the one in the cookie (bumped on disable / password / role change),
 *  - its role is still the one in the cookie,
 *  - a supplier is still linked to a vendor known in SAP.
 * Otherwise the cookie is cleared and the request continues as signed out (so APIs answer 401).
 */
export async function loadAuth(event: H3Event): Promise<void> {
  const session = await sessionApi().read(event)
  if (!session) return
  const [row] = await useDb()
    .select({
      id: users.id,
      email: users.email,
      displayName: users.displayName,
      role: users.role,
      supplierLifnr: users.supplierLifnr,
      sessionVersion: users.sessionVersion,
      isActive: users.isActive,
      vendorKnown: vendors.knownInSap,
    })
    .from(users)
    .leftJoin(vendors, eq(vendors.lifnr, users.supplierLifnr))
    .where(eq(users.id, session.id))
  const valid = row
    && row.isActive
    && row.sessionVersion === session.sessionVersion
    && row.role === session.role
    && (row.role !== 'supplier' || row.vendorKnown === true)
  if (!valid) {
    await sessionApi().clear(event)
    return
  }
  event.context.auth = {
    id: row.id,
    email: row.email,
    displayName: row.displayName,
    role: row.role,
    supplierLifnr: row.supplierLifnr,
    sessionVersion: row.sessionVersion,
  }
}
