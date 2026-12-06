// One product: the three costings, both comparisons with their evidence packs, and the data warnings.
// ?date=YYYY-MM-DD (default: today in Malaysia) &includePending=true|false (default false).
import { defineEventHandler } from 'h3'
import { requireRole } from '../../../../utils/auth'
import { useDb } from '../../../../utils/db'
import { parseQuery } from '../../../../utils/query'
import { productComparison } from '../../../../procurement/service'
import { noImport, productCode, productNotFound } from '../../../../procurement/http'
import { comparisonQuerySchema, PROCUREMENT_READERS } from '../../../../../shared/procurement'
import { malaysiaToday } from '../../../../../shared/time'

export default defineEventHandler(async (event) => {
  requireRole(event, PROCUREMENT_READERS)
  const code = productCode(event)
  const q = parseQuery(event, comparisonQuerySchema)
  const today = malaysiaToday()
  const result = await noImport(() => productComparison(useDb(), code, { date: q.date ?? today, includePending: q.includePending, today }))
  return result ?? productNotFound(code)
})
