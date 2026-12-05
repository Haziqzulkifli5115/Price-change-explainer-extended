// My items: what this supplier supplies (items with a SAP price condition for it), with the
// price in force today (Malaysia time) and where it comes from.
import { defineEventHandler } from 'h3'
import { requireSupplier } from '../../utils/supplier'
import { useDb } from '../../utils/db'
import { settings } from '../../utils/settings'
import { listSupplierItems } from '../../submissions/service'
import { malaysiaToday } from '../../../shared/time'

export default defineEventHandler(async (event) => {
  const me = requireSupplier(event)
  const today = malaysiaToday()
  const { items, fxRates } = await listSupplierItems(useDb(), me.lifnr, today)
  return { today, limitPct: settings.largeChangePct, fxRates, items }
})
