// The export batches with confirmed / waiting / mismatch counts, and how many prices are ready.
import { defineEventHandler } from 'h3'
import { requireRole } from '../../../utils/auth'
import { useDb } from '../../../utils/db'
import { listExportBatches } from '../../../review/exports'

export default defineEventHandler(async (event) => {
  requireRole(event, ['item_manager', 'admin'])
  return listExportBatches(useDb())
})
