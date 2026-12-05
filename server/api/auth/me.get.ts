// GET /api/auth/me: the signed-in user (for the top bar and the role redirects).
import { defineEventHandler } from 'h3'
import { ROLE_HOME } from '../../../shared/auth'
import { requireUser } from '../../utils/auth'

export default defineEventHandler((event) => {
  const u = requireUser(event)
  return { id: u.id, email: u.email, displayName: u.displayName, role: u.role, supplierLifnr: u.supplierLifnr, home: ROLE_HOME[u.role] }
})
