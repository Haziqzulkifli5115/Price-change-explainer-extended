// Approve a pending submission. 400: box not ticked, or a flagged price without a note. 409: someone
// else decided it first, or the re-check found differences the item manager has not confirmed yet
// (data.code = 'RECHECK_REQUIRED', data.differences, data.fingerprint to send back as confirmedRecheck).
import { defineEventHandler, getRouterParam } from 'h3'
import { requireRole } from '../../../../utils/auth'
import { parseBody } from '../../../../utils/validate'
import { useDb } from '../../../../utils/db'
import { settings } from '../../../../utils/settings'
import { approveSubmission, decidedView } from '../../../../review/service'
import { approveSchema } from '../../../../../shared/review'
import { malaysiaToday } from '../../../../../shared/time'

export default defineEventHandler(async (event) => {
  const me = requireRole(event, ['item_manager'])
  const input = await parseBody(event, approveSchema)
  const today = malaysiaToday()
  const id = getRouterParam(event, 'id') ?? ''
  await approveSubmission(useDb(), { userId: me.id }, id, input, { today, limitPct: settings.largeChangePct, event })
  return decidedView(useDb(), id, today)
})
