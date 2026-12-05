// The supplier side through the real middleware and route files, on a fresh database:
// my items, submitting, history, withdrawing, and what other roles and suppliers may NOT do.
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { and, eq, sql } from 'drizzle-orm'
import { auditLog, fxRates, materials, notifications, priceConditions, priceListRows, submissions, vendors } from '../../server/db/schema'
import type { Db } from '../../server/db/types'
import { setDb } from '../../server/utils/db'
import { settings } from '../../server/utils/settings'
import { loginLimiter } from '../../server/auth/rate-limit'
import { createUser } from '../../server/auth/users'
import { seedDemoAccounts } from '../../server/auth/bootstrap'
import { seedDemoSubmissions } from '../../server/submissions/demo'
import { DUPLICATE_PENDING_MESSAGE } from '../../server/submissions/service'
import { addMonths, malaysiaToday } from '../../shared/time'
import { buildApp, makeCaller } from './app'
import { createFreshDb } from './helpers'

const PW = 'a-long-test-password-1'
const A = '0000100001'
const B = '0000100002'
let call: ReturnType<typeof makeCaller>
let db: Db
let close: () => Promise<void>
const ids: Record<string, string> = {}

const today = malaysiaToday()
const nextMonth = addMonths(today, 1)
const submission = (over: Record<string, unknown> = {}) => ({
  item: '100016',
  price: '0.776925', // +35% on MYR 0.5755
  currency: 'MYR',
  priceUnit: 1,
  effectiveDate: nextMonth,
  reason: 'Copper price up 35% since June',
  idempotencyKey: randomUUID(),
  ...over,
})
const submit = (sid: string, body: unknown) => call('POST', '/api/supplier/submissions', { sid, body })

beforeAll(async () => {
  ({ db, close } = await createFreshDb('supplier'))
  setDb(db)
  call = makeCaller(await buildApp(['auth/', 'supplier/']))
  settings.largeChangePct = 30

  await db.insert(vendors).values([
    { lifnr: A, name: 'MAJU TRADING SDN BHD', knownInSap: true },
    { lifnr: B, name: 'PERKASA INDUSTRIES SDN BHD', knownInSap: true },
  ])
  await db.insert(materials).values([
    { matnr: '100016', type: 'ROH', group: 'M', description: 'Copper terminal', uom: 'PC' },
    { matnr: '100032', type: 'ROH', group: 'M', description: 'Cable tie', uom: 'PC' },
    { matnr: '100006', type: 'ROH', group: 'M', description: 'Screw', uom: 'PC' },
  ])
  const c = (vendor: string, material: string, validFrom: string, validTo: string, currency: string, priceUnit: number, fullPrice: string, line: number) =>
    ({ vendor, material, validFrom, validTo, currency, priceUnit, uom: 'PC', sapPrice2dp: fullPrice, fullPrice, fullPriceSource: 'sap' as const, sourceFile: 'test', sourceLine: line })
  await db.insert(priceConditions).values([
    c(A, '100016', '2025-01-01', '2025-12-31', 'MYR', 1, '0.539600', 1),
    c(A, '100016', '2026-01-01', '9999-12-31', 'MYR', 1, '0.575500', 2),
    c(A, '100032', '2026-01-01', '9999-12-31', 'MYR', 100, '32.330000', 3),
    c(B, '100006', '2026-01-01', '9999-12-31', 'MYR', 1, '1.140000', 4), // only B supplies 100006
  ])
  await db.insert(fxRates).values([
    { fromCurrency: 'USD', toCurrency: 'MYR', validFrom: '2026-10-01', rate: '4.280000', rateType: 'M', sourceLine: 1 },
  ])
  for (const [key, role, lifnr] of [['a', 'supplier', A], ['b', 'supplier', B], ['im', 'item_manager', null], ['proc', 'procurement', null], ['admin', 'admin', null]] as const) {
    ids[key] = (await createUser(db, { displayName: key, email: `${key}@example.com`, role, supplierLifnr: lifnr, password: PW })).id
  }
  for (const key of ['a', 'b', 'im', 'proc', 'admin']) {
    const r = await call('POST', '/api/auth/login', { sid: key, body: { email: `${key}@example.com`, password: PW } })
    expect(r.status).toBe(200)
  }
}, 60_000)
afterAll(async () => {
  setDb(undefined)
  await close?.()
})
beforeEach(() => loginLimiter.reset())

describe('my items', () => {
  it('lists only my items with the price in force today, its source and SAP\'s unit', async () => {
    const r = await call('GET', '/api/supplier/items', { sid: 'a' })
    expect(r.status).toBe(200)
    expect(r.json.today).toBe(today)
    expect(r.json.limitPct).toBe(30)
    expect(r.json.items.map((i: { item: string }) => i.item)).toEqual(['100016', '100032'])
    expect(r.json.items[0]).toMatchObject({ description: 'Copper terminal', sapPriceUnit: 1, latest: { price: '0.575500', currency: 'MYR', priceUnit: 1, validSince: '2026-01-01', source: 'sap_condition' } })
    expect(r.json.items[1]).toMatchObject({ sapPriceUnit: 100, latest: { priceUnit: 100 } })
    expect(r.json.fxRates).toEqual([{ currency: 'USD', rate: '4.280000', validFrom: '2026-10-01' }])
  })
})

describe('submitting as supplier A', () => {
  it('submits a +35% price for my own item: flagged, with a snapshot of the price it replaces', async () => {
    const r = await submit('a', submission({ idempotencyKey: (ids.key1 = randomUUID()) }))
    expect(r.status).toBe(201)
    expect(r.json).toMatchObject({
      item: '100016', status: 'pending', price: '0.776925', changePct: '35.00', flagged: true, flags: ['large_change'],
      previous: { price: '0.575500', currency: 'MYR', priceUnit: 1, source: 'sap_condition' },
    })
    ids.sub1 = r.json.id
    const [row] = await db.select().from(submissions).where(eq(submissions.id, ids.sub1!))
    expect(row).toMatchObject({ supplierLifnr: A, submittedBy: ids.a, effectiveDate: nextMonth, reasonQuality: 'ok', previousSource: 'sap_condition' })
  })

  it('writes the audit row (new value and reason) and one notification for the item managers, without secrets', async () => {
    const [audit] = await db.select().from(auditLog).where(and(eq(auditLog.action, 'submission_created'), eq(auditLog.entityId, ids.sub1!)))
    expect(audit).toMatchObject({ actorUserId: ids.a, actorRole: 'supplier', entityType: 'submission', reason: 'Copper price up 35% since June' })
    expect(audit!.newValue).toMatchObject({ supplierLifnr: A, item: '100016', price: '0.776925', previousPrice: '0.575500', changePct: '35.00', flags: ['large_change'] })

    const notes = await db.select().from(notifications)
    expect(notes).toHaveLength(1)
    expect(notes[0]).toMatchObject({ toRole: 'item_manager', toUserId: null, readAt: null })
    expect(notes[0]!.subject).toBe('[Flagged] New price for item 100016 from MAJU TRADING SDN BHD')
    expect(notes[0]!.body).toContain('Change (MYR per 1 unit): +35.00%')
    expect(notes[0]!.body).toContain('Flags: Large change')
    expect(notes[0]!.body).not.toMatch(/password|hash|secret|token|cookie|session/i)
  })

  it('ignores a supplier number in the body: the session decides', async () => {
    const r = await submit('a', submission({ item: '100032', price: '33.00', priceUnit: 100, supplierLifnr: B, supplier_lifnr: B }))
    expect(r.status).toBe(201)
    const [row] = await db.select().from(submissions).where(eq(submissions.id, r.json.id))
    expect(row!.supplierLifnr).toBe(A)
  })

  it('refuses an item supplied only by B, even when calling the API directly', async () => {
    const r = await submit('a', submission({ item: '100006', price: '1.20' }))
    expect(r.status).toBe(400)
    expect(r.json.message).toBe('This item is not one of the items you supply. Choose one from your list.')
    expect(r.json.data.fieldErrors.item).toBeTruthy()
  })

  it('a repeated idempotency key returns the original submission and stores no duplicate', async () => {
    const r = await submit('a', submission({ idempotencyKey: ids.key1, price: '9.99' }))
    expect(r.status).toBe(200)
    expect(r.json.id).toBe(ids.sub1)
    expect(r.json.price).toBe('0.776925')
    const rows = await db.select().from(submissions).where(eq(submissions.idempotencyKey, ids.key1!))
    expect(rows).toHaveLength(1)
    expect(await db.select().from(notifications)).toHaveLength(2) // one per real submission, none for the replay
  })

  it('a second pending price for the same item and date gives 409 with a plain message', async () => {
    const r = await submit('a', submission({ price: '0.60' }))
    expect(r.status).toBe(409)
    expect(r.json.message).toBe(DUPLICATE_PENDING_MESSAGE)
  })

  it('refuses invalid input with 400 and field messages (server-side, same schema as the form)', async () => {
    const past = await submit('a', submission({ effectiveDate: addMonths(today, -1) }))
    expect(past.status).toBe(400)
    expect(past.json.data.fieldErrors.effectiveDate).toMatch(/cannot start in the past/)
    const blank = await submit('a', submission({ reason: 'n/a' }))
    expect(blank.status).toBe(400)
    expect(blank.json.message).toMatch(/Please give a reason/)
    const decimals = await submit('a', submission({ price: '0.1234567' }))
    expect(decimals.json.data.fieldErrors.price).toBe('Use at most 6 decimal places.')
  })

  it('limits the request body to 16 KB', async () => {
    const r = await call('POST', '/api/supplier/submissions', { sid: 'a', rawBody: JSON.stringify({ ...submission(), padding: 'x'.repeat(17 * 1024) }) })
    expect(r.status).toBe(413)
  })
})

describe('history and withdrawing', () => {
  it('my history is newest first and only mine', async () => {
    const b = await submit('b', submission({ item: '100006', price: '1.20', reason: 'Steel wire rod price up 5%' }))
    expect(b.status).toBe(201)
    ids.subB = b.json.id
    const mine = await call('GET', '/api/supplier/submissions', { sid: 'a' })
    expect(mine.status).toBe(200)
    expect(mine.json.map((s: { id: string }) => s.id)).not.toContain(ids.subB)
    expect(mine.json).toHaveLength(2)
    expect(mine.json[1].id).toBe(ids.sub1) // the first submission is last
    expect(mine.json[0]).toMatchObject({ status: 'pending', reviewReason: null, description: 'Cable tie' })
  })

  it('B\'s submission does not exist for A (404, not 403); unknown ids too', async () => {
    const r = await call('POST', `/api/supplier/submissions/${ids.subB}/withdraw`, { sid: 'a', body: {} })
    expect(r.status).toBe(404)
    expect(r.json.message).toBe('Submission not found.')
    expect((await call('POST', `/api/supplier/submissions/${randomUUID()}/withdraw`, { sid: 'a', body: {} })).status).toBe(404)
    expect((await call('POST', '/api/supplier/submissions/not-a-uuid/withdraw', { sid: 'a', body: {} })).status).toBe(404)
    const [row] = await db.select().from(submissions).where(eq(submissions.id, ids.subB!))
    expect(row!.status).toBe('pending')
  })

  it('withdraws my own pending submission, audited; only once', async () => {
    const r = await call('POST', `/api/supplier/submissions/${ids.sub1}/withdraw`, { sid: 'a', body: { reason: 'Typed the wrong price' } })
    expect(r.status).toBe(200)
    expect(r.json.status).toBe('withdrawn')
    const [audit] = await db.select().from(auditLog).where(and(eq(auditLog.action, 'submission_withdrawn'), eq(auditLog.entityId, ids.sub1!)))
    expect(audit).toMatchObject({ actorUserId: ids.a, oldValue: { status: 'pending' }, reason: 'Typed the wrong price' })
    expect(audit!.newValue).toMatchObject({ status: 'withdrawn' })

    const again = await call('POST', `/api/supplier/submissions/${ids.sub1}/withdraw`, { sid: 'a', body: {} })
    expect(again.status).toBe(409)
    expect(again.json.message).toMatch(/Only a pending price can be withdrawn; this one is withdrawn/)
  })

  it('after withdrawing, a new pending price for the same item and date is allowed', async () => {
    const r = await submit('a', submission({ price: '0.60', reason: 'Corrected: copper up 4% since June' }))
    expect(r.status).toBe(201)
    expect(r.json).toMatchObject({ changePct: '4.26', flags: [] })
  })
})

describe('the database keeps the history', () => {
  // The database's own message (drizzle wraps it in a "Failed query" error).
  const dbError = (q: Promise<unknown>) => q.then(() => 'no error', (err: { cause?: Error }) => String(err.cause?.message ?? err))

  it('refuses to change anything but the status fields, to delete, or to change a closed submission', async () => {
    expect(await dbError(db.execute(sql`update submissions set price = 1 where id = ${ids.subB}`))).toMatch(/only the status fields/)
    expect(await dbError(db.execute(sql`update submissions set supplier_lifnr = ${A} where id = ${ids.subB}`))).toMatch(/only the status fields/)
    expect(await dbError(db.execute(sql`delete from submissions where id = ${ids.subB}`))).toMatch(/never deleted/)
    expect(await dbError(db.execute(sql`truncate submissions`))).toMatch(/never deleted/)
    expect(await dbError(db.execute(sql`update submissions set status = 'pending' where id = ${ids.sub1}`))).toMatch(/a withdrawn submission cannot be changed/)
    // the status fields of a pending one can change (step 7: review)
    expect(await dbError(db.execute(sql`update submissions set review_reason = 'checking' where id = ${ids.subB}`))).toBe('no error')
  })

  it('a notification must have a recipient', async () => {
    await expect(db.insert(notifications).values({ subject: 's', body: 'b' })).rejects.toThrow()
  })
})

describe('only suppliers may use the supplier API', () => {
  it.each(['im', 'proc', 'admin'])('%s gets 403 on every supplier route', async (sid) => {
    expect((await call('GET', '/api/supplier/items', { sid })).status).toBe(403)
    expect((await call('GET', '/api/supplier/submissions', { sid })).status).toBe(403)
    expect((await submit(sid, submission())).status).toBe(403)
    expect((await call('POST', `/api/supplier/submissions/${ids.subB}/withdraw`, { sid, body: {} })).status).toBe(403)
  })

  it('signed out gets 401; a cross-site POST gets 403', async () => {
    expect((await call('GET', '/api/supplier/items')).status).toBe(401)
    expect((await submit('nobody', submission())).status).toBe(401)
    expect((await call('POST', '/api/supplier/submissions', { sid: 'a', body: submission(), origin: 'https://evil.example' })).status).toBe(403)
  })
})

describe('demo submissions (seed:demo --submissions)', () => {
  it('refuses without demo mode', async () => {
    await expect(seedDemoSubmissions(db, { demoMode: false, limitPct: 30 })).rejects.toThrow(/NUXT_DEMO_MODE=true/)
  })

  it('creates pending submissions from the demo suppliers\' real quotes, skips unusable ones, and does not duplicate', async () => {
    const q = (vendorLifnr: string, item: string, price: string | null, remarkRaw: string, row: number) => ({
      item, supplierNameRaw: 'x', vendorLifnr, isFixedSupplier: true, effectiveDate: '2027-01-01', currency: 'MYR', priceUnit: 1, priceUnitSource: 'excel' as const,
      price, remarkRaw, remarkQuality: 'ok' as const, isPendingReply: price === null, sourceFile: 'test', sourceSheet: 's', sourceRow: row, layout: 'A' as const,
    })
    await db.insert(priceListRows).values([
      q(A, '100016', '0.593200', 'Metal raw material cost increase', 1),
      q(A, '100032', '0.3191', 'Annual increment', 2), // vague remark; quoted per 1 while SAP prices it per 100
      q(B, '100006', '1.200000', '-', 3), // blank remark: skipped
    ])
    await seedDemoAccounts(db, { demoMode: true, password: PW })
    const now = new Date('2026-12-06T04:00:00Z')
    const first = await seedDemoSubmissions(db, { demoMode: true, limitPct: 30, now })
    const created = first.results.filter(r => r.outcome === 'created')
    expect(created.map(r => r.item).sort()).toEqual(['100016', '100032'])
    expect(created.find(r => r.item === '100032')!.flags).toEqual(expect.arrayContaining(['vague_reason', 'price_unit_changed']))
    expect(first.results.find(r => r.item === '100006')).toMatchObject({ outcome: 'skipped' })
    expect(first.coverage).toMatchObject({ vague_reason: true, currency_changed: false })

    const second = await seedDemoSubmissions(db, { demoMode: true, limitPct: 30, now })
    expect(second.results.filter(r => r.outcome === 'created')).toHaveLength(0)
    expect(second.results.filter(r => r.outcome === 'already there')).toHaveLength(2)
  })
})
