// "Download as CSV" for one comparison of one product (same query as the comparison, plus ?comparison=).
import { defineEventHandler, setResponseHeader } from 'h3'
import { requireRole } from '../../../../utils/auth'
import { useDb } from '../../../../utils/db'
import { parseQuery } from '../../../../utils/query'
import { productComparison } from '../../../../procurement/service'
import { buildComparisonCsv, comparisonCsvFileName } from '../../../../procurement/csv'
import { comparisonUnavailable, noImport, productCode, productNotFound } from '../../../../procurement/http'
import { csvQuerySchema, PROCUREMENT_READERS } from '../../../../../shared/procurement'
import { malaysiaToday } from '../../../../../shared/time'

export default defineEventHandler(async (event) => {
  requireRole(event, PROCUREMENT_READERS)
  const code = productCode(event)
  const q = parseQuery(event, csvQuerySchema)
  const today = malaysiaToday()
  const date = q.date ?? today
  const result = await noImport(() => productComparison(useDb(), code, { date, includePending: q.includePending, today }))
  if (!result) return productNotFound(code)
  const view = result.comparisons[q.comparison]
  if (!view.evidence) return comparisonUnavailable(view.error)
  setResponseHeader(event, 'content-type', 'text/csv; charset=utf-8')
  setResponseHeader(event, 'content-disposition', `attachment; filename="${comparisonCsvFileName(code, q.comparison, date)}"`)
  setResponseHeader(event, 'cache-control', 'no-store')
  return buildComparisonCsv(view.evidence)
})
