import { createError, defineEventHandler } from 'h3'
import { loadAuth } from '../utils/auth'

// Runs before every request: reloads the signed-in user from the database and drops sessions
// that are no longer valid (see utils/auth.ts loadAuth).
export default defineEventHandler(async (event) => {
  if (event.path.startsWith('/_nuxt/')) return // static build assets need no user
  // nuxt-auth-utils adds DELETE /api/_auth/session; sign-out must go through POST /api/auth/logout
  // so that it is audited.
  if (event.method === 'DELETE' && event.path.startsWith('/api/_auth/session')) {
    throw createError({ statusCode: 404, statusMessage: 'Not Found' })
  }
  await loadAuth(event)
})
