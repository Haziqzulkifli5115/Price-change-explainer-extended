// POST /api/auth/logout: ends the session (clears the cookie) and records it.
import { defineEventHandler } from 'h3'
import { requireUser } from '../../utils/auth'
import { writeAudit } from '../../utils/audit'
import { sessionApi } from '../../utils/session'

export default defineEventHandler(async (event) => {
  const user = requireUser(event)
  await writeAudit(event, { action: 'logout', entityType: 'user', entityId: user.id })
  await sessionApi().clear(event)
  return { ok: true }
})
