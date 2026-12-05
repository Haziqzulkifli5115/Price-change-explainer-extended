// GET /api/admin/vendors: suppliers known in SAP (for the supplier dropdown). Admin only.
import { defineEventHandler } from 'h3'
import { listKnownVendors } from '../../auth/users'
import { requireRole } from '../../utils/auth'
import { useDb } from '../../utils/db'

export default defineEventHandler(async (event) => {
  requireRole(event, ['admin'])
  return listKnownVendors(useDb())
})
