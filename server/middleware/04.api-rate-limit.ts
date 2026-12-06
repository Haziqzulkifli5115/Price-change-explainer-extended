// API-wide rate limit (PR-11): at most 300 API requests per minute per signed-in user, or per IP address
// when not signed in. A normal page view makes a handful of calls, so only scripts or abuse reach it.
// Sign-in has its own stricter limit (server/auth/rate-limit.ts) and the AI its own hourly limit.
// Runs after 02.session.ts, so the user is known. In memory: single instance (see rate-limit.ts).
import { createError, defineEventHandler, getRequestIP, setResponseHeader } from 'h3'
import { SlidingWindowLimiter } from '../auth/rate-limit'
import { settings } from '../utils/settings'

// NUXT_API_RATE_LIMIT_PER_MIN changes the limit (for example raised for the load test, where 20
// virtual users share one account; see scripts/ops/load-test.mjs).
const limit = Number(process.env.NUXT_API_RATE_LIMIT_PER_MIN)
export const apiLimiter = new SlidingWindowLimiter(Number.isInteger(limit) && limit > 0 ? limit : 300, 60_000)
const EXEMPT = ['/api/health', '/api/_nuxt_icon']

export default defineEventHandler((event) => {
  if (!event.path.startsWith('/api/') || EXEMPT.some(p => event.path.startsWith(p))) return
  const userId = event.context.auth?.id as string | undefined
  const key = userId ? `user:${userId}` : `ip:${getRequestIP(event, { xForwardedFor: settings.trustProxy }) ?? 'unknown'}`
  if (!apiLimiter.hit(key)) {
    setResponseHeader(event, 'Retry-After', apiLimiter.retryAfterSeconds(key))
    throw createError({ statusCode: 429, statusMessage: 'Too Many Requests', message: 'Too many requests. Wait a minute and try again.' })
  }
})
