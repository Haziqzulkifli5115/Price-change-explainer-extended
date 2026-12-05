// POST /api/admin/users/:id/enable  { reason? }. Admin only.
import { defineEventHandler, getRouterParam } from 'h3'
import { reasonSchema } from '../../../../../shared/auth'
import { auditView, enableUser, statusOf } from '../../../../auth/users'
import { requireRole } from '../../../../utils/auth'
import { writeAudit } from '../../../../utils/audit'
import { useDb } from '../../../../utils/db'
import { parseBody } from '../../../../utils/validate'

export default defineEventHandler(async (event) => {
  requireRole(event, ['admin'])
  const id = getRouterParam(event, 'id') ?? ''
  const { reason } = await parseBody(event, reasonSchema)
  const { after } = await useDb().transaction(async (tx) => {
    const change = await enableUser(tx, id)
    await writeAudit(event, { action: 'user_enabled', entityType: 'user', entityId: id, oldValue: auditView(change.before), newValue: auditView(change.after), reason: reason ?? null }, tx)
    return change
  })
  return { id: after.id, status: statusOf(after) }
})
