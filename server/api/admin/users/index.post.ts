// POST /api/admin/users  { displayName, email, role, supplierLifnr?, password }. Admin only.
import { defineEventHandler, setResponseStatus } from 'h3'
import { createUserSchema } from '../../../../shared/auth'
import { auditView, createUser, listUsers } from '../../../auth/users'
import { requireRole } from '../../../utils/auth'
import { writeAudit } from '../../../utils/audit'
import { useDb } from '../../../utils/db'
import { parseBody } from '../../../utils/validate'

export default defineEventHandler(async (event) => {
  requireRole(event, ['admin'])
  const input = await parseBody(event, createUserSchema)
  const created = await useDb().transaction(async (tx) => {
    const user = await createUser(tx, input)
    await writeAudit(event, { action: 'user_created', entityType: 'user', entityId: user.id, oldValue: null, newValue: auditView(user) }, tx)
    return user
  })
  setResponseStatus(event, 201)
  return (await listUsers(useDb())).find(u => u.id === created.id)
})
