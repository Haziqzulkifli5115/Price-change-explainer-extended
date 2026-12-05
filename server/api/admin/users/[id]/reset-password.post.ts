// POST /api/admin/users/:id/reset-password  { password }. Admin only.
// Sets a new password, signs the user out everywhere and clears a lockout. The audit row says that
// the password was reset, never the password or its hash.
import { defineEventHandler, getRouterParam } from 'h3'
import { resetPasswordSchema } from '../../../../../shared/auth'
import { auditView, resetPassword, statusOf } from '../../../../auth/users'
import { requireRole } from '../../../../utils/auth'
import { writeAudit } from '../../../../utils/audit'
import { useDb } from '../../../../utils/db'
import { parseBody } from '../../../../utils/validate'

export default defineEventHandler(async (event) => {
  requireRole(event, ['admin'])
  const id = getRouterParam(event, 'id') ?? ''
  const { password } = await parseBody(event, resetPasswordSchema)
  const { after } = await useDb().transaction(async (tx) => {
    const change = await resetPassword(tx, id, password)
    await writeAudit(event, {
      action: 'password_reset',
      entityType: 'user',
      entityId: id,
      oldValue: auditView(change.before),
      newValue: { ...auditView(change.after), signedOutEverywhere: true },
    }, tx)
    return change
  })
  return { id: after.id, status: statusOf(after) }
})
