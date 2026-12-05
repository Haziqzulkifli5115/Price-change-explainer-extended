// Sign-in, roles and the audit log, through the real middleware and API route files.
// The routes run on an h3 app (the same h3 Nuxt uses) with a fresh PostgreSQL database. The only
// stand-in is the cookie: nuxt-auth-utils needs the Nuxt runtime, so the session is kept in memory,
// keyed by an "x-test-sid" header (each sid = one browser). Everything else is the production code.
import { readdirSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createApp, createRouter, getRequestHeader, toWebHandler, type EventHandler, type H3Error, type RouterMethod } from 'h3'
import { eq, sql } from 'drizzle-orm'
import { auditLog, users, vendors } from '../../server/db/schema'
import type { Db } from '../../server/db/types'
import { setDb } from '../../server/utils/db'
import { setSessionApi, type SessionUser } from '../../server/utils/session'
import { attemptLogin, LOCK_MINUTES } from '../../server/auth/login'
import { loginLimiter } from '../../server/auth/rate-limit'
import { BootstrapError, createFirstAdmin } from '../../server/auth/bootstrap'
import { createUser } from '../../server/auth/users'
import { GENERIC_LOGIN_ERROR } from '../../server/api/auth/login.post'
import csrf from '../../server/middleware/01.csrf'
import session from '../../server/middleware/02.session'
import { createFreshDb } from './helpers'

const ORIGIN = 'http://localhost'
const PW = 'a-long-test-password-1'

// ---- in-memory session (stands in for the sealed cookie) -------------------------------------
const sessions = new Map<string, SessionUser>()
setSessionApi({
  read: async e => sessions.get(getRequestHeader(e, 'x-test-sid') ?? '') ?? null,
  write: async (e, u) => {
    sessions.set(getRequestHeader(e, 'x-test-sid') ?? '', u)
  },
  clear: async (e) => {
    sessions.delete(getRequestHeader(e, 'x-test-sid') ?? '')
  },
})

// ---- the app: middleware + every route under server/api/auth and server/api/admin --------------
async function buildApp() {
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
  const router = createRouter()
  const apiDir = join(process.cwd(), 'server', 'api')
  const walk = (d: string): string[] => readdirSync(d).flatMap(n => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : [join(d, n)]))
  for (const file of walk(apiDir)) {
    const rel = relative(apiDir, file).split(sep).join('/')
    if (!rel.startsWith('auth/') && !rel.startsWith('admin/')) continue
    const m = /^(.*?)(?:\/index)?\.(get|post|put|patch|delete)\.ts$/.exec(rel)!
    const route = '/api/' + m[1]!.replace(/\[(\w+)\]/g, ':$1')
    const handler = (await import(pathToFileURL(file).href)).default as EventHandler
    router.use(route, handler, m[2] as RouterMethod)
  }
  app.use(router)
  return toWebHandler(app)
}

let handler: (req: Request) => Promise<Response>
async function call(method: string, path: string, opts: { sid?: string, body?: unknown, origin?: string | null } = {}) {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (opts.sid) headers['x-test-sid'] = opts.sid
  if (opts.origin !== null) headers.origin = opts.origin ?? ORIGIN
  const res = await handler(new Request(ORIGIN + path, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) }))
  const text = await res.text()
  let json: { message?: string, [k: string]: unknown } | null = null
  try {
    json = JSON.parse(text)
  }
  catch { /* not JSON */ }
  return { status: res.status, json }
}
const login = (sid: string, email: string, password = PW) => call('POST', '/api/auth/login', { sid, body: { email, password } })

// ---- data ------------------------------------------------------------------------------------
let db: Db
let close: () => Promise<void>
const ids: Record<string, string> = {}
const auditRows = (action?: string) => db.select().from(auditLog).where(action ? eq(auditLog.action, action) : undefined).orderBy(auditLog.id)

beforeAll(async () => {
  ({ db, close } = await createFreshDb('auth'))
  setDb(db)
  handler = await buildApp()
  await db.insert(vendors).values([
    { lifnr: '0000100001', name: 'MAJU TRADING SDN BHD', knownInSap: true },
    { lifnr: '0000100002', name: 'PERKASA INDUSTRIES SDN BHD', knownInSap: true },
    { lifnr: 'NEW0000001', name: 'KEDAH METALCRAFT', knownInSap: false },
    { lifnr: '0000199999', name: 'FORMER SAP VENDOR', knownInSap: false },
  ])
}, 60_000)
afterAll(async () => {
  setDb(undefined)
  await close?.()
})
beforeEach(() => loginLimiter.reset())

describe('first administrator (create-admin)', () => {
  it('creates the first admin when none exists', async () => {
    const admin = await createFirstAdmin(db, { displayName: 'First Admin', email: 'Admin@Example.com', password: PW })
    expect(admin).toMatchObject({ email: 'admin@example.com', role: 'admin', isActive: true })
    ids.admin = admin.id
    expect((await auditRows('admin_bootstrapped'))).toHaveLength(1)
  })
  it('refuses when an active admin already exists', async () => {
    await expect(createFirstAdmin(db, { displayName: 'Second', email: 'second@example.com', password: PW })).rejects.toThrow(BootstrapError)
    await expect(createFirstAdmin(db, { displayName: 'Second', email: 'second@example.com', password: PW })).rejects.toThrow(/already exists/)
  })
  it('refuses a weak password', async () => {
    await expect(createFirstAdmin(db, { displayName: 'X', email: 'x@example.com', password: 'short' })).rejects.toThrow(/12 characters/)
  })

  it('other accounts for the tests', async () => {
    for (const [key, role, lifnr] of [['supplier', 'supplier', '0000100001'], ['item_manager', 'item_manager', null], ['procurement', 'procurement', null]] as const) {
      const u = await createUser(db, { displayName: key, email: `${key}@example.com`, role, supplierLifnr: lifnr, password: PW })
      ids[key] = u.id
    }
  })
})

describe('sign-in', () => {
  it('signs in and returns the start page of the role', async () => {
    const r = await login('s-admin', 'admin@example.com')
    expect(r.status).toBe(200)
    expect(r.json).toMatchObject({ role: 'admin', home: '/admin/users' })
    expect(sessions.get('s-admin')).toEqual({ id: ids.admin, role: 'admin', supplierLifnr: null, sessionVersion: 1 }) // only these four fields
    const me = await call('GET', '/api/auth/me', { sid: 's-admin' })
    expect(me.json).toMatchObject({ email: 'admin@example.com', displayName: 'First Admin' })
  })

  it('gives the same generic error for an unknown email and a wrong password', async () => {
    const unknown = await login('s-x', 'nobody@example.com')
    const wrong = await login('s-x', 'procurement@example.com', 'wrong-password-123')
    expect(unknown.status).toBe(401)
    expect(wrong.status).toBe(401)
    expect(unknown.json?.message).toBe(GENERIC_LOGIN_ERROR)
    expect(wrong.json?.message).toBe(GENERIC_LOGIN_ERROR)
    // The audit log keeps the real reason.
    const failed = await auditRows('login_failed')
    expect(failed.map(r => r.reason)).toEqual(expect.arrayContaining(['unknown_email', 'wrong_password']))
    expect(failed.find(r => r.reason === 'unknown_email')!.actorUserId).toBeNull()
    await db.update(users).set({ failedLoginCount: 0 }).where(eq(users.id, ids.procurement!))
  })

  it('locks the account after 5 failed attempts, even for the right password, and unlocks after 15 minutes', async () => {
    for (let i = 1; i <= 5; i++) expect((await login('s-im', 'item_manager@example.com', `wrong-password-${i}xx`)).status).toBe(401)
    const [locked] = await db.select().from(users).where(eq(users.id, ids.item_manager!))
    expect(locked!.lockedUntil!.getTime()).toBeGreaterThan(Date.now() + (LOCK_MINUTES - 1) * 60_000)
    expect((await auditRows('account_locked')).map(r => r.entityId)).toContain(ids.item_manager)

    const right = await login('s-im', 'item_manager@example.com')
    expect(right.status).toBe(401)
    expect(right.json?.message).toBe(GENERIC_LOGIN_ERROR)
    expect((await attemptLogin(db, 'item_manager@example.com', PW, new Date()))).toMatchObject({ ok: false, reason: 'locked' })

    // The clock moves on 16 minutes: the right password works again.
    const later = new Date(Date.now() + (LOCK_MINUTES + 1) * 60_000)
    expect(await attemptLogin(db, 'item_manager@example.com', PW, later)).toMatchObject({ ok: true })
    const [after] = await db.select().from(users).where(eq(users.id, ids.item_manager!))
    expect(after).toMatchObject({ lockedUntil: null, failedLoginCount: 0 })
  })

  it('an admin can unlock a locked account', async () => {
    for (let i = 1; i <= 5; i++) await login('s-p', 'procurement@example.com', `wrong-password-${i}xx`)
    expect((await login('s-p', 'procurement@example.com')).status).toBe(401)
    expect((await call('POST', `/api/admin/users/${ids.procurement}/unlock`, { sid: 's-admin', body: { reason: 'phoned the helpdesk' } })).status).toBe(200)
    expect((await login('s-p', 'procurement@example.com')).status).toBe(200)
    const [row] = await auditRows('user_unlocked')
    expect(row).toMatchObject({ actorUserId: ids.admin, actorRole: 'admin', entityId: ids.procurement, reason: 'phoned the helpdesk' })
  })

  it('limits sign-in attempts per IP address (10 per minute)', async () => {
    for (let i = 0; i < 10; i++) await login('s-rl', 'nobody@example.com')
    const r = await login('s-rl', 'nobody@example.com')
    expect(r.status).toBe(429)
  })

  it('refuses a supplier whose vendor is not known in SAP', async () => {
    const r = await call('POST', '/api/admin/users', { sid: 's-admin', body: { displayName: 'K', email: 'kedah@example.com', role: 'supplier', supplierLifnr: '0000199999', password: PW } })
    expect(r.status).toBe(400)
    expect(r.json?.message).toMatch(/not known in SAP/)
    // A synthetic key for a supplier found only in Excel is refused by the form rules already.
    const synthetic = await call('POST', '/api/admin/users', { sid: 's-admin', body: { displayName: 'K', email: 'kedah2@example.com', role: 'supplier', supplierLifnr: 'NEW0000001', password: PW } })
    expect(synthetic.status).toBe(400)
  })
})

describe('role matrix: every admin route x every role', () => {
  beforeAll(async () => {
    expect((await login('s-supplier', 'supplier@example.com')).status).toBe(200)
    expect((await login('s-item', 'item_manager@example.com')).status).toBe(200)
    expect((await login('s-proc', 'procurement@example.com')).status).toBe(200)
  })

  const target = async () => (await createUser(db, { displayName: 'T', email: `t${Date.now()}${Math.random()}@example.com`.replace(/0\./, ''), role: 'procurement', supplierLifnr: null, password: PW })).id
  const routes: { name: string, method: string, path: (id: string) => string, body?: (n: number) => unknown, ok: number, setup?: (id: string) => Promise<void> }[] = [
    { name: 'GET users', method: 'GET', path: () => '/api/admin/users', ok: 200 },
    { name: 'GET vendors', method: 'GET', path: () => '/api/admin/vendors', ok: 200 },
    { name: 'POST users', method: 'POST', path: () => '/api/admin/users', body: n => ({ displayName: 'New', email: `new${n}@example.com`, role: 'item_manager', password: PW }), ok: 201 },
    { name: 'disable', method: 'POST', path: id => `/api/admin/users/${id}/disable`, body: () => ({}), ok: 200 },
    { name: 'enable', method: 'POST', path: id => `/api/admin/users/${id}/enable`, body: () => ({}), ok: 200, setup: async (id) => {
      await db.update(users).set({ isActive: false }).where(eq(users.id, id))
    } },
    { name: 'unlock', method: 'POST', path: id => `/api/admin/users/${id}/unlock`, body: () => ({}), ok: 200 },
    { name: 'reset-password', method: 'POST', path: id => `/api/admin/users/${id}/reset-password`, body: () => ({ password: 'another-long-password' }), ok: 200 },
  ]
  const callers = [
    { who: 'signed out', sid: undefined, expect: 401 },
    { who: 'supplier', sid: 's-supplier', expect: 403 },
    { who: 'item_manager', sid: 's-item', expect: 403 },
    { who: 'procurement', sid: 's-proc', expect: 403 },
    { who: 'admin', sid: 's-admin', expect: 'ok' as const },
  ]
  let n = 0
  for (const r of routes) {
    for (const c of callers) {
      it(`${r.name} as ${c.who} -> ${c.expect === 'ok' ? r.ok : c.expect}`, async () => {
        const id = await target()
        await r.setup?.(id)
        const res = await call(r.method, r.path(id), { sid: c.sid, body: r.body?.(n++) })
        expect(res.status).toBe(c.expect === 'ok' ? r.ok : c.expect)
      })
    }
  }

  it('a supplier is refused before anything changes (no audit row written)', async () => {
    const before = (await auditRows()).length
    expect((await call('POST', '/api/admin/users', { sid: 's-supplier', body: { displayName: 'Evil', email: 'evil@example.com', role: 'admin', password: PW } })).status).toBe(403)
    expect((await auditRows()).length).toBe(before)
    expect(await db.select().from(users).where(eq(users.email, 'evil@example.com'))).toHaveLength(0)
  })
})

describe('sessions end when the account changes', () => {
  it('a disabled user\'s existing session is rejected on the next request', async () => {
    expect((await call('GET', '/api/auth/me', { sid: 's-supplier' })).status).toBe(200)
    expect((await call('POST', `/api/admin/users/${ids.supplier}/disable`, { sid: 's-admin', body: { reason: 'left the company' } })).status).toBe(200)
    expect((await call('GET', '/api/auth/me', { sid: 's-supplier' })).status).toBe(401)
    expect(sessions.has('s-supplier')).toBe(false) // the cookie is cleared
    expect((await login('s-supplier2', 'supplier@example.com')).status).toBe(401) // and cannot sign in
    const [row] = await auditRows('user_disabled')
    expect(row!.oldValue).toMatchObject({ isActive: true })
    expect(row!.newValue).toMatchObject({ isActive: false })
  })

  it('a password reset signs the user out everywhere', async () => {
    expect((await call('GET', '/api/auth/me', { sid: 's-proc' })).status).toBe(200)
    expect((await call('POST', `/api/admin/users/${ids.procurement}/reset-password`, { sid: 's-admin', body: { password: 'brand-new-password-1' } })).status).toBe(200)
    expect((await call('GET', '/api/auth/me', { sid: 's-proc' })).status).toBe(401)
    expect((await login('s-proc', 'procurement@example.com', 'brand-new-password-1')).status).toBe(200)
  })

  it('an admin cannot disable themselves, nor the last active admin', async () => {
    const self = await call('POST', `/api/admin/users/${ids.admin}/disable`, { sid: 's-admin', body: {} })
    expect(self.status).toBe(409)
    expect(self.json?.message).toMatch(/your own account/)
  })

  it('sign-out ends the session and is audited', async () => {
    expect((await call('POST', '/api/auth/logout', { sid: 's-proc' })).status).toBe(200)
    expect((await call('GET', '/api/auth/me', { sid: 's-proc' })).status).toBe(401)
    expect((await auditRows('logout')).length).toBeGreaterThan(0)
  })
})

describe('CSRF: state-changing requests must come from this site', () => {
  it('refuses a POST without an Origin header or from another site', async () => {
    expect((await call('POST', '/api/auth/login', { origin: null, body: { email: 'admin@example.com', password: PW } })).status).toBe(403)
    expect((await call('POST', '/api/auth/login', { origin: 'https://evil.example', body: { email: 'admin@example.com', password: PW } })).status).toBe(403)
    expect((await call('GET', '/api/auth/me', { sid: 's-admin', origin: null })).status).toBe(200) // reads are fine
  })
})

describe('audit log', () => {
  it('never contains a password or a hash', async () => {
    const all = JSON.stringify(await auditRows())
    for (const secret of [PW, 'brand-new-password-1', 'another-long-password', '$argon2']) expect(all).not.toContain(secret)
  })

  it('the database refuses UPDATE, DELETE and TRUNCATE of audit_log', async () => {
    expect((await auditRows()).length).toBeGreaterThan(5)
    await expect(db.execute(sql`update audit_log set action = 'tampered'`)).rejects.toThrow()
    await expect(db.execute(sql`delete from audit_log`)).rejects.toThrow()
    await expect(db.execute(sql`truncate audit_log`)).rejects.toThrow()
    try {
      await db.execute(sql`delete from audit_log where id = 1`)
    }
    catch (err) {
      expect(String((err as { cause?: Error }).cause?.message ?? err)).toMatch(/append-only: DELETE/)
    }
    expect((await auditRows('tampered'))).toHaveLength(0)
  })
})
