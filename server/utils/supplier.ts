// The signed-in supplier. The supplier number ALWAYS comes from the account (reloaded from the
// database on every request), never from the request body or URL.
import { createError, type H3Event } from 'h3'
import type { SupplierActor } from '../submissions/service'
import { requireRole } from './auth'

export function requireSupplier(event: H3Event): SupplierActor {
  const user = requireRole(event, ['supplier'])
  if (!user.supplierLifnr) throw createError({ statusCode: 403, statusMessage: 'Forbidden', message: 'Your account is not linked to a supplier.' })
  return { userId: user.id, lifnr: user.supplierLifnr }
}
