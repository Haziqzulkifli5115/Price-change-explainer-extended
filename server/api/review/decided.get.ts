// Decided submissions (approved / rejected), newest decision first. Filters: status, supplier,
// item, from / to (Malaysian dates of the decision).
import { defineEventHandler } from 'h3'
import { requireRole } from '../../utils/auth'
import { parseQuery } from '../../utils/query'
import { useDb } from '../../utils/db'
import { listDecided } from '../../review/service'
import { decidedFilterSchema } from '../../../shared/review'
import { malaysiaToday } from '../../../shared/time'

export default defineEventHandler(async (event) => {
  requireRole(event, ['item_manager'])
  const filter = parseQuery(event, decidedFilterSchema)
  return listDecided(useDb(), filter, malaysiaToday())
})
