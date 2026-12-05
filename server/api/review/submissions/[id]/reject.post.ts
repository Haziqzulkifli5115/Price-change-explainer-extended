// Reject a pending submission with a reason (10 to 500 characters) that the supplier will see.
import { defineEventHandler, getRouterParam } from 'h3'
import { requireRole } from '../../../../utils/auth'
import { parseBody } from '../../../../utils/validate'
import { useDb } from '../../../../utils/db'
import { decidedView, rejectSubmission } from '../../../../review/service'
import { rejectSchema } from '../../../../../shared/review'
import { malaysiaToday } from '../../../../../shared/time'

export default defineEventHandler(async (event) => {
  const me = requireRole(event, ['item_manager'])
  const input = await parseBody(event, rejectSchema)
  const today = malaysiaToday()
  const id = getRouterParam(event, 'id') ?? ''
  await rejectSubmission(useDb(), { userId: me.id }, id, input, { today, event })
  return decidedView(useDb(), id, today)
})
