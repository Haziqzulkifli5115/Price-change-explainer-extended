// Create an SAP export batch of every approved price not yet exported. 201 with the batch; 400
// when there is nothing to export.
import { defineEventHandler, setResponseStatus } from 'h3'
import { requireRole } from '../../../utils/auth'
import { useDb } from '../../../utils/db'
import { createExportBatch } from '../../../review/exports'

export default defineEventHandler(async (event) => {
  const me = requireRole(event, ['item_manager'])
  const b = await createExportBatch(useDb(), { userId: me.id }, event)
  setResponseStatus(event, 201)
  return { id: b.id, fileName: b.fileName, rowCount: b.rowCount, fileSha256: b.fileSha256, createdAt: b.createdAt.toISOString() }
})
