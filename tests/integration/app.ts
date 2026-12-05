// The HTTP test harness: the real middleware and API route files on an h3 app (the same h3 Nuxt
// uses). The only stand-in is the cookie: nuxt-auth-utils needs the Nuxt runtime, so the session
// is kept in memory, keyed by an "x-test-sid" header (each sid = one browser).
import { readdirSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createApp, createRouter, getRequestHeader, toWebHandler, type EventHandler, type H3Error, type RouterMethod } from 'h3'
import { setSessionApi, type SessionUser } from '../../server/utils/session'
import csrf from '../../server/middleware/01.csrf'
import session from '../../server/middleware/02.session'
import bodyLimit from '../../server/middleware/03.body-limit'

export const ORIGIN = 'http://localhost'

// ---- in-memory session (stands in for the sealed cookie) -------------------------------------
export const sessions = new Map<string, SessionUser>()
setSessionApi({
  read: async e => sessions.get(getRequestHeader(e, 'x-test-sid') ?? '') ?? null,
  write: async (e, u) => {
    sessions.set(getRequestHeader(e, 'x-test-sid') ?? '', u)
  },
  clear: async (e) => {
    sessions.delete(getRequestHeader(e, 'x-test-sid') ?? '')
  },
})

/** Middleware + every route file under server/api whose path starts with one of `prefixes`. */
export async function buildApp(prefixes: string[]) {
  // Error responses shaped like Nitro's JSON errors ({ statusCode, statusMessage, message, data }).
  const app = createApp({
    onError: async (error, event) => {
      const e = error as H3Error
      event.node.res.statusCode = e.statusCode ?? 500
      event.node.res.setHeader('content-type', 'application/json')
      event.node.res.end(JSON.stringify({ statusCode: e.statusCode, statusMessage: e.statusMessage, message: e.message, data: e.data }))
    },
  })
  app.use(csrf)
  app.use(session)
  app.use(bodyLimit)
  const router = createRouter()
  const apiDir = join(process.cwd(), 'server', 'api')
  const walk = (d: string): string[] => readdirSync(d).flatMap(n => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : [join(d, n)]))
  for (const file of walk(apiDir)) {
    const rel = relative(apiDir, file).split(sep).join('/')
    if (!prefixes.some(p => rel.startsWith(p))) continue
    const m = /^(.*?)(?:\/index)?\.(get|post|put|patch|delete)\.ts$/.exec(rel)!
    const route = '/api/' + m[1]!.replace(/\[(\w+)\]/g, ':$1')
    const handler = (await import(pathToFileURL(file).href)).default as EventHandler
    router.use(route, handler, m[2] as RouterMethod)
  }
  app.use(router)
  return toWebHandler(app)
}

export interface CallOptions { sid?: string, body?: unknown, rawBody?: string, origin?: string | null }

export function makeCaller(handler: (req: Request) => Promise<Response>) {
  return async function call(method: string, path: string, opts: CallOptions = {}) {
    const headers: Record<string, string> = { 'content-type': 'application/json' }
    if (opts.sid) headers['x-test-sid'] = opts.sid
    if (opts.origin !== null) headers.origin = opts.origin ?? ORIGIN
    const body = opts.rawBody ?? (opts.body === undefined ? undefined : JSON.stringify(opts.body))
    const res = await handler(new Request(ORIGIN + path, { method, headers, body }))
    const text = await res.text()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let json: any = null
    try {
      json = JSON.parse(text)
    }
    catch { /* not JSON */ }
    return { status: res.status, json }
  }
}
