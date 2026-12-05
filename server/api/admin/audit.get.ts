// The audit log, read-only, newest first, 50 per page. Administrators only.
import { defineEventHandler } from 'h3'
import { requireRole } from '../../utils/auth'
import { parseQuery } from '../../utils/query'
import { useDb } from '../../utils/db'
import { listAudit } from '../../admin/audit'
import { auditFilterSchema } from '../../../shared/review'

export default defineEventHandler(async (event) => {
  requireRole(event, ['admin'])
  return listAudit(useDb(), parseQuery(event, auditFilterSchema))
})
