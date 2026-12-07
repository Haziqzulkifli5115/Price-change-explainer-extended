// Download a batch file again: the same bytes as when it was created (same SHA-256, also sent in
// the X-Content-SHA256 header). Item managers and administrators.
import { defineEventHandler, getRouterParam, setResponseHeaders } from 'h3'
import { requireRole } from '../../../../utils/auth'
import { useDb } from '../../../../utils/db'
import { downloadExportBatch } from '../../../../review/exports'

export default defineEventHandler(async (event) => {
  const me = requireRole(event, ['item_manager', 'admin'])
  const file = await downloadExportBatch(useDb(), getRouterParam(event, 'id') ?? '', { userId: me.id, role: me.role }, event)
  setResponseHeaders(event, {
    'content-type': 'text/csv; charset=utf-8',
    'content-disposition': `attachment; filename="${file.fileName}"`,
    'x-content-sha256': file.sha256,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  })
  return file.content
})
