// Sign-in set-up at server start:
//  1. Refuses to start in production without a session secret of at least 32 characters
//     (NUXT_APP_SECRET; the session cookie is sealed and encrypted with a key derived from it).
//  2. Session cookie flags: httpOnly, sameSite strict, secure from NUXT_COOKIE_SECURE.
//  3. Copies the request settings (proxy trust, large-change limit) into server/utils/settings.ts.
//  4. Connects the session contract (server/utils/session.ts) to nuxt-auth-utils.
import { setSessionApi, type SessionUser } from '../utils/session'
import { parseLargeChangePct, settings } from '../utils/settings'
import { logger } from '../utils/logger'

export default defineNitroPlugin(() => {
  const config = useRuntimeConfig()

  if (!import.meta.prerender && process.env.NODE_ENV === 'production') {
    const secret = String(config.appSecret ?? '')
    if (secret.length < 32) {
      logger.error('NUXT_APP_SECRET must be set to at least 32 random characters (see .env.example); refusing to start')
      process.exit(1)
    }
  }
  if (process.env.NUXT_SESSION_PASSWORD) {
    logger.warn('NUXT_SESSION_PASSWORD is no longer used by nuxt-auth-utils: rename it to NUXT_APP_SECRET')
  }

  // Values from the environment arrive as booleans or strings ("false"); accept both.
  const secure = !['false', '0', 'no'].includes(String(config.cookieSecure).toLowerCase())
  settings.trustProxy = ['true', '1', 'yes'].includes(String(config.trustProxy).toLowerCase())
  const limit = parseLargeChangePct(config.largeChangePct)
  if (limit === null) logger.warn('NUXT_LARGE_CHANGE_PCT must be a number above 0 and at most 1000; using ' + settings.largeChangePct)
  else settings.largeChangePct = limit

  // Runtime config is read-only, so the cookie flags are passed on every write and clear (the only
  // times a cookie is sent). Name and lifetime come from runtimeConfig.session (nuxt.config.ts).
  const sessionConfig = {
    name: config.session.name,
    maxAge: config.session.maxAge,
    cookie: { path: '/', httpOnly: true, sameSite: 'strict' as const, secure },
  }

  setSessionApi({
    read: async (event) => {
      // No cookie: nobody is signed in. (Reading would otherwise create an empty session cookie.)
      if (!getCookie(event, sessionConfig.name)) return null
      const user = (await getUserSession(event)).user as SessionUser | undefined
      if (!user) await clearUserSession(event, sessionConfig) // expired or tampered cookie: remove it
      return user ?? null
    },
    write: async (event, user) => {
      // A fresh session for every sign-in (never reuse one that existed before).
      await replaceUserSession(event, { user }, sessionConfig)
    },
    clear: async (event) => {
      await clearUserSession(event, sessionConfig)
    },
  })
})
