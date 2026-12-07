// The checklist page of one batch: its lines and each line's SAP state.
import { defineEventHandler, getRouterParam } from 'h3'
import { requireRole } from '../../../../utils/auth'
import { useDb } from '../../../../utils/db'
import { exportBatchDetail } from '../../../../review/exports'

export default defineEventHandler(async (event) => {
  requireRole(event, ['item_manager', 'admin'])
  return exportBatchDetail(useDb(), getRouterParam(event, 'id') ?? '')
})
