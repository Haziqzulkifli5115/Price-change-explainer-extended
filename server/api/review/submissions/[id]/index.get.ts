// Everything the decision page shows: prices (supplier currency and MYR), the re-check, the supplier's
// earlier submissions and Excel remarks for the item, and the effect on each product's material cost.
import { defineEventHandler, getRouterParam } from 'h3'
import { requireRole } from '../../../../utils/auth'
import { useDb } from '../../../../utils/db'
import { settings } from '../../../../utils/settings'
import { getReviewDetail } from '../../../../review/service'
import { malaysiaToday } from '../../../../../shared/time'

export default defineEventHandler(async (event) => {
  requireRole(event, ['item_manager'])
  return getReviewDetail(useDb(), getRouterParam(event, 'id') ?? '', malaysiaToday(), settings.largeChangePct)
})
