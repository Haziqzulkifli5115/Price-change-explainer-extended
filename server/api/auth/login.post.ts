// POST /api/auth/login  { email, password }   PUBLIC (no session needed)
// One generic message for every failure (unknown email, wrong password, locked, disabled), so the
// answer never reveals whether an account exists. The audit log records the real reason.
import { createError, defineEventHandler, getRequestIP, setResponseHeader } from 'h3'
import { loginSchema, ROLE_HOME } from '../../../shared/auth'
import { attemptLogin } from '../../auth/login'
import { loginLimiter } from '../../auth/rate-limit'
import { useDb } from '../../utils/db'
import { writeAudit } from '../../utils/audit'
import { sessionApi } from '../../utils/session'
import { settings } from '../../utils/settings'
import { parseBody } from '../../utils/validate'

export const GENERIC_LOGIN_ERROR = 'The email or password is incorrect, or the account is locked or disabled. Try again, or ask an administrator for help.'

export default defineEventHandler(async (event) => {
  const ip = getRequestIP(event, { xForwardedFor: settings.trustProxy }) ?? 'unknown'
  if (!loginLimiter.hit(ip)) {
    setResponseHeader(event, 'Retry-After', loginLimiter.retryAfterSeconds(ip))
    throw createError({ statusCode: 429, statusMessage: 'Too Many Requests', message: 'Too many sign-in attempts from this network. Wait a minute and try again.' })
  }

  const { email, password } = await parseBody(event, loginSchema)
  const result = await attemptLogin(useDb(), email, password, new Date())

  if (!result.ok) {
    const actor = { userId: result.user?.id ?? null, role: result.user?.role ?? null }
    await writeAudit(event, { action: 'login_failed', actor, entityType: 'user', entityId: result.user?.id ?? null, newValue: { email, ip }, reason: result.reason })
    if (result.lockedNow) {
      await writeAudit(event, { action: 'account_locked', actor, entityType: 'user', entityId: result.user!.id, newValue: { lockedUntil: result.lockedUntil, ip }, reason: '5 failed sign-ins in a row' })
    }
    throw createError({ statusCode: 401, statusMessage: 'Unauthorized', message: GENERIC_LOGIN_ERROR })
  }

  const { user } = result
  await sessionApi().write(event, { id: user.id, role: user.role, supplierLifnr: user.supplierLifnr, sessionVersion: user.sessionVersion })
  await writeAudit(event, { action: 'login_success', actor: { userId: user.id, role: user.role }, entityType: 'user', entityId: user.id, newValue: { ip } })
  return { displayName: user.displayName, role: user.role, home: ROLE_HOME[user.role] }
})
