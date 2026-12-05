// GET /api/admin/users: every account with its status (active / disabled / locked). Admin only.
import { defineEventHandler } from 'h3'
import { listUsers } from '../../../auth/users'
import { requireRole } from '../../../utils/auth'
import { useDb } from '../../../utils/db'

export default defineEventHandler(async (event) => {
  requireRole(event, ['admin'])
  return listUsers(useDb())
})
