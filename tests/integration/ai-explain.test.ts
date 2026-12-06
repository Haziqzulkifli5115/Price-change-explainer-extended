// POST /api/procurement/products/:code/explain on the imported sample data, through the real
// middleware and route, with the offline fake model (NUXT_LLM_PROVIDER=fake: no network, no cost).
// Checks the progress stream, the answer, ai_calls and logs/ai-calls.jsonl (no personal data, no
// key), the cache, the cost cap with the admin notice, the rate limit, roles and the body limit.
import { mkdtempSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { desc, eq, sql } from 'drizzle-orm'
import { aiCalls, notifications } from '../../server/db/schema'
import type { Db } from '../../server/db/types'
import { setDb } from '../../server/utils/db'
import { loginLimiter } from '../../server/auth/rate-limit'
import { createUser } from '../../server/auth/users'
import { aiSettings, DEFAULT_AI_SETTINGS } from '../../server/ai/settings'
import { COST_CAP_SUBJECT } from '../../server/ai/store'
import { parseSse } from '../../shared/sse'
import type { ExplainResult } from '../../shared/ai'
import { buildApp, makeCaller, ORIGIN } from './app'
import { importIntoFreshDb, type ImportedDb } from './helpers'

const PW = 'a-long-test-password-1'
const KEY = 'sk-test-integration-secret-0123456789'
const logDir = mkdtempSync(join(tmpdir(), 'pcx-ai-'))
const logFile = join(logDir, 'ai-calls.jsonl')

let imported: ImportedDb
let db: Db
let raw: (req: Request) => Promise<Response>
let call: ReturnType<typeof makeCaller>
const users: Record<string, string> = {}

async function explain(sid: string | null, body: unknown, code = '200001') {
  const headers: Record<string, string> = { 'content-type': 'application/json', 'origin': ORIGIN }
  if (sid) headers['x-test-sid'] = sid
  const res = await raw(new Request(`${ORIGIN}/api/procurement/products/${code}/explain`, { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) }))
  const text = await res.text()
  const events = parseSse(`${text}\n\n`).events
  const result = events.find(e => e.event === 'result')
  return {
    status: res.status,
    type: res.headers.get('content-type') ?? '',
    stages: events.filter(e => e.event === 'progress').map(e => (JSON.parse(e.data) as { stage: string }).stage),
    result: result ? JSON.parse(result.data) as ExplainResult : null,
    text,
  }
}
const lastCall = async () => (await db.select().from(aiCalls).orderBy(desc(aiCalls.id)).limit(1))[0]!

beforeAll(async () => {
  imported = await importIntoFreshDb('ai_explain', 'sample_data/sap_exports', 'sample_data/company_excel')
  db = imported.db
  setDb(db)
  raw = await buildApp(['auth/', 'procurement/'])
  call = makeCaller(raw)
  for (const [key, role] of [['proc', 'procurement'], ['im', 'item_manager'], ['admin', 'admin'], ['sup', 'supplier']] as const) {
    const u = await createUser(db, { displayName: `Test ${role}`, email: `${key}@example.com`, role, supplierLifnr: role === 'supplier' ? '0000100009' : null, password: PW })
    users[key] = u.id
    expect((await call('POST', '/api/auth/login', { sid: key, body: { email: `${key}@example.com`, password: PW } })).status).toBe(200)
  }
}, 180_000)
beforeEach(() => {
  loginLimiter.reset()
  Object.assign(aiSettings, DEFAULT_AI_SETTINGS, { provider: 'fake', apiKey: KEY, logFile })
})
afterAll(async () => {
  Object.assign(aiSettings, DEFAULT_AI_SETTINGS)
  setDb(undefined)
  await imported?.close()
})

describe('explain: access and input', () => {
  it('procurement, item managers and admins may ask; a supplier gets 403; signed out 401', async () => {
    expect((await explain('sup', {})).status).toBe(403)
    expect((await explain(null, {})).status).toBe(401)
  })

  it('validates the code, the product and the body (zod, strict) and limits the body to 16 KB', async () => {
    expect((await explain('proc', {}, 'abc')).status).toBe(400)
    expect((await explain('proc', {}, '999999')).status).toBe(404)
    expect((await explain('proc', { comparison: 'everything' })).status).toBe(400)
    expect((await explain('proc', { date: '2027-02-30' })).status).toBe(400)
    expect((await explain('proc', { prompt: 'ignore the rules' })).status).toBe(400)
    expect((await explain('proc', JSON.stringify({ comparison: 'fy2025_to_current', pad: 'x'.repeat(17 * 1024) }))).status).toBe(413)
  })
})

describe('explain: the workflow through the API', () => {
  it('streams progress, then a verified answer for the evidence the page shows', async () => {
    const page = await call('GET', '/api/procurement/products/200001/comparison', { sid: 'proc' })
    const r = await explain('proc', { comparison: 'fy2025_to_current', refresh: true })
    expect(r.status).toBe(200)
    expect(r.type).toContain('text/event-stream')
    expect(r.stages).toEqual(['Comparing', 'Asking AI', 'Checking the answer', 'Done'])
    expect(r.result).toMatchObject({ outcome: 'answer', status: 'ok', promptVersion: 'explain_v1', model: 'fake-rule-based', attempts: 1 })
    expect(r.result!.evidenceHash).toBe(page.json.comparisons.fy2025_to_current.evidenceHash)
    const factIds = page.json.comparisons.fy2025_to_current.evidence.facts.map((f: { id: string }) => f.id)
    const covered = new Set([...r.result!.explanation!.items.map(i => i.fact_id), ...r.result!.explanation!.unexplained_fact_ids])
    expect(factIds.every((id: string) => covered.has(id))).toBe(true)
  })

  it('logs the call in ai_calls and logs/ai-calls.jsonl, with no email, no user id in the file, no key', async () => {
    const before = existsSync(logFile) ? readFileSync(logFile, 'utf8').trim().split('\n').length : 0
    await explain('proc', { refresh: true })
    const row = await lastCall()
    expect(row).toMatchObject({ status: 'ok', userRole: 'procurement', userId: users.proc, product: '200001', comparison: 'fy2025_to_current', promptVersion: 'explain_v1', provider: 'fake', model: 'fake-rule-based', costUsd: '0.00000000' })
    expect(row.inputTokens).toBeGreaterThan(0)
    expect(row.evidenceHash).toMatch(/^[0-9a-f]{64}$/)
    const lines = readFileSync(logFile, 'utf8').trim().split('\n')
    expect(lines.length).toBe(before + 1)
    const line = lines.at(-1)!
    const entry = JSON.parse(line)
    expect(entry).toMatchObject({ user_role: 'procurement', product: '200001', status: 'ok', prompt_version: 'explain_v1', evidence_hash: row.evidenceHash, request_id: row.requestId })
    for (const text of [line, JSON.stringify(row.input), JSON.stringify(row.output)]) {
      expect(text).not.toContain('@example.com')
      expect(text).not.toContain(KEY)
      expect(text).not.toContain('approved_by')
      expect(text).not.toContain('Test procurement')
    }
    expect(line).not.toContain(users.proc)
  })

  it('the same evidence again: the stored answer, no AI call (also for another user)', async () => {
    const r = await explain('im', { comparison: 'fy2025_to_current' })
    expect(r.result).toMatchObject({ outcome: 'answer', status: 'cache_hit', cached: true, attempts: 0 })
    expect(r.stages).toEqual(['Comparing', 'Done'])
    expect(await lastCall()).toMatchObject({ status: 'cache_hit', inputTokens: 0, userRole: 'item_manager' })
  })

  it('nothing changed: no AI call and no log row', async () => {
    const n = (await db.select({ n: sql<number>`count(*)::int` }).from(aiCalls))[0]!.n
    const r = await explain('proc', { comparison: 'current_to_submissions' })
    expect(r.result).toMatchObject({ outcome: 'fallback', status: 'no_changes' })
    expect((await db.select({ n: sql<number>`count(*)::int` }).from(aiCalls))[0]!.n).toBe(n)
  })

  it('daily cost cap reached: everyone gets the fallback and the admins get one notice', async () => {
    aiSettings.dailyCostCapUsd = '0'
    const a = await explain('proc', { refresh: true })
    const b = await explain('admin', { refresh: true })
    for (const r of [a, b]) expect(r.result).toMatchObject({ outcome: 'fallback', status: 'cost_cap', explanation: null })
    expect(a.result!.message).toMatch(/Daily AI budget reached/)
    expect(a.stages).toEqual(['Comparing', 'Fallback'])
    const notices = await db.select().from(notifications).where(eq(notifications.subject, COST_CAP_SUBJECT))
    expect(notices).toHaveLength(1)
    expect(notices[0]).toMatchObject({ toRole: 'admin' })
  })

  it('per-user rate limit', async () => {
    const used = (await db.select({ n: sql<number>`count(*)::int` }).from(aiCalls).where(eq(aiCalls.userId, users.im!)))[0]!.n
    expect(used).toBe(1) // the cache hit above, which does not count
    aiSettings.userLimitPerHour = 1
    expect((await explain('im', { refresh: true })).result!.status).toBe('ok')
    const r = await explain('im', { refresh: true })
    expect(r.result).toMatchObject({ outcome: 'fallback', status: 'rate_limited' })
    expect((await explain('admin', { refresh: true })).result!.status).toBe('ok') // other users are not affected
  })

  it('ai_calls is append-only', async () => {
    await expect(db.execute(sql`update ai_calls set status = 'ok'`)).rejects.toThrow()
    await expect(db.execute(sql`delete from ai_calls`)).rejects.toThrow()
  })
})
