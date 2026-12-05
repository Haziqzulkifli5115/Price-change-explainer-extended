// POST /api/admin/users/:id/disable  { reason? }. Admin only.
// Disabling bumps session_version, so the user's open sessions stop working on their next request.
// Refused for your own account and for the last active administrator.
import { defineEventHandler, getRouterParam } from 'h3'
import { reasonSchema } from '../../../../../shared/auth'
import { auditView, disableUser } from '../../../../auth/users'
import { requireRole } from '../../../../utils/auth'
import { writeAudit } from '../../../../utils/audit'
import { useDb } from '../../../../utils/db'
import { parseBody } from '../../../../utils/validate'

export default defineEventHandler(async (event) => {
  const admin = requireRole(event, ['admin'])
  const id = getRouterParam(event, 'id') ?? ''
  const { reason } = await parseBody(event, reasonSchema)
  const { after } = await useDb().transaction(async (tx) => {
    const change = await disableUser(tx, admin.id, id)
    await writeAudit(event, { action: 'user_disabled', entityType: 'user', entityId: id, oldValue: auditView(change.before), newValue: auditView(change.after), reason: reason ?? null }, tx)
    return change
  })
  return { id: after.id, status: 'disabled' }
})
