// The procurement product list: FY2025 and current material cost and the change, largest % first.
import { defineEventHandler } from 'h3'
import { requireRole } from '../../../utils/auth'
import { useDb } from '../../../utils/db'
import { listProducts } from '../../../procurement/service'
import { noImport } from '../../../procurement/http'
import { PROCUREMENT_READERS } from '../../../../shared/procurement'

export default defineEventHandler(async (event) => {
  requireRole(event, PROCUREMENT_READERS)
  return noImport(() => listProducts(useDb()))
})
