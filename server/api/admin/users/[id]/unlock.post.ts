// POST /api/admin/users/:id/unlock  { reason? }. Admin only. Clears a lockout after failed sign-ins.
import { defineEventHandler, getRouterParam } from 'h3'
import { reasonSchema } from '../../../../../shared/auth'
import { auditView, statusOf, unlockUser } from '../../../../auth/users'
import { requireRole } from '../../../../utils/auth'
import { writeAudit } from '../../../../utils/audit'
import { useDb } from '../../../../utils/db'
import { parseBody } from '../../../../utils/validate'

export default defineEventHandler(async (event) => {
  requireRole(event, ['admin'])
  const id = getRouterParam(event, 'id') ?? ''
  const { reason } = await parseBody(event, reasonSchema)
  const { after } = await useDb().transaction(async (tx) => {
    const change = await unlockUser(tx, id)
    await writeAudit(event, { action: 'user_unlocked', entityType: 'user', entityId: id, oldValue: auditView(change.before), newValue: auditView(change.after), reason: reason ?? null }, tx)
    return change
  })
  return { id: after.id, status: statusOf(after) }
})
