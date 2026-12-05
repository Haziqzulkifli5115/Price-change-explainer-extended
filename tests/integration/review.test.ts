// The item manager side through the real middleware and route files, on a fresh database: the
// queue, the decision page, approve / reject, the two-reviewer race, the price taking effect, the SAP
// export batch, the reconcile step after an import, notifications and the audit log.
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { and, eq, sql } from 'drizzle-orm'
import { auditLog, bomLines, fxRates, importIssues, importRuns, materials, notifications, priceConditions, priceListRows, submissions, vendors } from '../../server/db/schema'
import type { Db } from '../../server/db/types'
import { setDb } from '../../server/utils/db'
import { settings } from '../../server/utils/settings'
import { loginLimiter } from '../../server/auth/rate-limit'
import { createUser } from '../../server/auth/users'
import { loadPricingData } from '../../server/submissions/service'
import { latestPrice } from '../../server/pricing/latest-price'
import { reconcileSapAfterImport } from '../../server/review/sap-sync'
import { ALREADY_DECIDED_MESSAGE } from '../../server/review/service'
import { NOTHING_TO_EXPORT_MESSAGE } from '../../server/review/exports'
import { addMonths, malaysiaToday } from '../../shared/time'
import { buildApp, makeCaller } from './app'
import { createFreshDb } from './helpers'

const PW = 'a-long-test-password-1'
const A = '0000100001'
const B = '0000100002'
let call: ReturnType<typeof makeCaller>
let raw: (req: Request) => Promise<Response>
let db: Db
let close: () => Promise<void>
const ids: Record<string, string> = {}

const today = malaysiaToday()
const in1 = addMonths(today, 1)
const in2 = addMonths(today, 2)
const in3 = addMonths(today, 3)
const submit = (sid: string, over: Record<string, unknown>) => call('POST', '/api/supplier/submissions', {
  sid,
  body: { item: '100016', currency: 'MYR', priceUnit: 1, effectiveDate: in1, reason: 'Copper price up since June', idempotencyKey: randomUUID(), ...over },
})
const approve = (sid: string, id: string, body: Record<string, unknown>) => call('POST', `/api/review/submissions/${id}/approve`, { sid, body })
const reject = (sid: string, id: string, body: Record<string, unknown>) => call('POST', `/api/review/submissions/${id}/reject`, { sid, body })
const NOTE = 'Checked against the copper index: plausible.'

beforeAll(async () => {
  ({ db, close } = await createFreshDb('review'))
  setDb(db)
  raw = await buildApp(['auth/', 'supplier/', 'review/', 'notifications/', 'admin/audit'])
  call = makeCaller(raw)
  settings.largeChangePct = 30

  await db.insert(vendors).values([
    { lifnr: A, name: 'MAJU TRADING SDN BHD', knownInSap: true },
    { lifnr: B, name: 'PERKASA INDUSTRIES SDN BHD', knownInSap: true },
  ])
  await db.insert(materials).values([
    { matnr: '100016', type: 'ROH', group: 'M', description: 'Plug pin', uom: 'EA' },
    { matnr: '100032', type: 'ROH', group: 'M', description: 'Connector', uom: 'EA' },
    { matnr: '100006', type: 'ROH', group: 'M', description: 'Handle', uom: 'EA' },
    { matnr: '200001', type: 'FERT', group: 'FINISHED', description: 'RICE COOKER 1.8L', uom: 'EA' },
  ])
  const c = (vendor: string, material: string, validFrom: string, currency: string, priceUnit: number, fullPrice: string, line: number) =>
    ({ vendor, material, validFrom, validTo: '9999-12-31', currency, priceUnit, uom: 'EA', sapPrice2dp: fullPrice, fullPrice, fullPriceSource: 'sap' as const, sourceFile: 'test', sourceLine: line })
  await db.insert(priceConditions).values([
    c(A, '100016', '2026-01-01', 'MYR', 1, '0.575500', 1),
    c(B, '100016', '2026-01-01', 'MYR', 1, '0.600000', 2),
    c(A, '100032', '2026-01-01', 'MYR', 100, '32.330000', 3),
    c(B, '100006', '2026-01-01', 'MYR', 1, '1.140000', 4),
  ])
  await db.insert(fxRates).values([{ fromCurrency: 'USD', toCurrency: 'MYR', validFrom: '2026-10-01', rate: '4.280000', rateType: 'M', sourceLine: 1 }])
  await db.insert(bomLines).values([
    { product: '200001', position: '0010', component: '100016', qty: '2.000', uom: 'EA', sourceLine: 1 },
    { product: '200001', position: '0020', component: '100006', qty: '1.000', uom: 'EA', sourceLine: 2 },
  ])
  await db.insert(priceListRows).values([{
    item: '100016', supplierNameRaw: 'Maju Trading', vendorLifnr: A, isFixedSupplier: false, effectiveDate: '2026-01-01', currency: 'MYR', priceUnit: 1,
    priceUnitSource: 'excel', price: '0.575500', remarkRaw: 'Copper price increase', remarkQuality: 'ok', isPendingReply: false,
    sourceFile: 'company_files/price_lists/PriceList_100016_NICKEL_PLATED_PLUG_PIN.xlsx', sourceSheet: 'Price History', sourceRow: 7, layout: 'A',
  }])
  for (const [key, role, lifnr] of [['a', 'supplier', A], ['b', 'supplier', B], ['im', 'item_manager', null], ['im2', 'item_manager', null], ['proc', 'procurement', null], ['admin', 'admin', null]] as const) {
    ids[key] = (await createUser(db, { displayName: key === 'im' ? 'Ida Manager' : key, email: `${key}@example.com`, role, supplierLifnr: lifnr, password: PW })).id
  }
  for (const key of ['a', 'b', 'im', 'im2', 'proc', 'admin']) {
    expect((await call('POST', '/api/auth/login', { sid: key, body: { email: `${key}@example.com`, password: PW } })).status).toBe(200)
  }

  // Supplier A: an unflagged price (oldest), then a flagged +35% one; supplier B: a vague reason.
  ids.plain = (await submit('a', { price: '0.600000', reason: 'Copper price up 4.3% since June' })).json.id
  ids.large = (await submit('a', { item: '100032', price: '43.645500', priceUnit: 100, reason: 'Brass strip price up 35% since June' })).json.id
  ids.vague = (await submit('b', { item: '100006', price: '1.200000', reason: 'General cost increase' })).json.id
}, 60_000)
afterAll(async () => {
  setDb(undefined)
  await close?.()
})
beforeEach(() => loginLimiter.reset())

describe('only item managers decide', () => {
  it.each(['a', 'proc', 'admin'])('%s gets 403 on the queue, approve and reject', async (sid) => {
    expect((await call('GET', '/api/review/queue', { sid })).status).toBe(403)
    expect((await approve(sid, ids.plain!, { checkedReason: true })).status).toBe(403)
    expect((await reject(sid, ids.plain!, { reason: 'Not acceptable at all.' })).status).toBe(403)
    expect((await call('GET', `/api/review/submissions/${ids.plain}`, { sid })).status).toBe(403)
  })

  it('signed out gets 401', async () => {
    expect((await call('GET', '/api/review/queue')).status).toBe(401)
  })
})

describe('the queue and the decision page', () => {
  it('lists pending submissions, flagged first, then oldest first', async () => {
    const r = await call('GET', '/api/review/queue', { sid: 'im' })
    expect(r.status).toBe(200)
    expect(r.json.today).toBe(today)
    expect(r.json.rows.map((x: { id: string }) => x.id)).toEqual([ids.large, ids.vague, ids.plain])
    expect(r.json.rows[0]).toMatchObject({ supplierName: 'MAJU TRADING SDN BHD', item: '100032', changePct: '35.00', flags: ['large_change'], previous: { price: '32.330000', priceUnit: 100 } })
  })

  it('shows prices in MYR, the re-check, Excel remarks with their source, and each product\'s cost before and after', async () => {
    const r = await call('GET', `/api/review/submissions/${ids.plain}`, { sid: 'im' })
    expect(r.status).toBe(200)
    expect(r.json.submission).toMatchObject({ id: ids.plain, stage: 'pending', supplierName: 'MAJU TRADING SDN BHD', reason: 'Copper price up 4.3% since June' })
    expect(r.json.myr).toMatchObject({ previous: '0.575500', new: '0.600000' })
    expect(r.json.recheck).toMatchObject({ differences: [], changePct: '4.26', flags: [] })
    expect(r.json.noteRequired).toBe(false)
    expect(r.json.excelRows).toEqual([expect.objectContaining({ remark: 'Copper price increase', sheet: 'Price History', row: 7, file: expect.stringContaining('PriceList_100016') })])
    // 200001 uses 2 x 100016 (A 0.5755 and B 0.60 -> average 0.58775) + 1 x 100006 (1.14).
    // With A at 0.60 the average is 0.60: +2 x 0.01225 = +0.0245.
    expect(r.json.products).toEqual([expect.objectContaining({ product: '200001', before: '2.3155', after: '2.3400', change: '0.0245', changePct: '1.06', error: null })])
  })

  it('unknown or malformed ids give 404', async () => {
    expect((await call('GET', `/api/review/submissions/${randomUUID()}`, { sid: 'im' })).status).toBe(404)
    expect((await call('GET', '/api/review/submissions/nope', { sid: 'im' })).status).toBe(404)
  })
})

describe('rejecting', () => {
  it('without a reason (or a too-short one) gives 400', async () => {
    expect((await reject('im', ids.vague!, {})).status).toBe(400)
    const short = await reject('im', ids.vague!, { reason: 'no' })
    expect(short.status).toBe(400)
    expect(short.json.data.fieldErrors.reason).toMatch(/at least 10 characters/)
  })

  it('rejects with a reason: audited, the supplier is notified and sees the reason', async () => {
    const r = await reject('im', ids.vague!, { reason: 'Please say which costs went up and by how much.' })
    expect(r.status).toBe(200)
    expect(r.json).toMatchObject({ status: 'rejected', stage: 'rejected', reviewReason: 'Please say which costs went up and by how much.', reviewedByName: 'Ida Manager' })

    const [audit] = await db.select().from(auditLog).where(and(eq(auditLog.action, 'submission_rejected'), eq(auditLog.entityId, ids.vague!)))
    expect(audit).toMatchObject({ actorUserId: ids.im, actorRole: 'item_manager', reason: 'Please say which costs went up and by how much.' })
    expect(audit!.oldValue).toMatchObject({ status: 'pending', price: '1.200000' })
    expect(audit!.newValue).toMatchObject({ status: 'rejected' })

    const [note] = await db.select().from(notifications).where(eq(notifications.toUserId, ids.b!))
    expect(note!.subject).toBe('Your price for item 100006 was rejected')
    expect(note!.body).toContain('Reason: Please say which costs went up and by how much.')

    const mine = await call('GET', '/api/supplier/submissions', { sid: 'b' })
    expect(mine.json[0]).toMatchObject({ id: ids.vague, stage: 'rejected', reviewReason: 'Please say which costs went up and by how much.' })
  })
})

describe('approving', () => {
  it('a flagged price without a note gives 400; without the tick too', async () => {
    const noNote = await approve('im', ids.large!, { checkedReason: true })
    expect(noNote.status).toBe(400)
    expect(noNote.json.data.fieldErrors.note).toMatch(/flagged/)
    const noTick = await approve('im', ids.large!, { note: NOTE })
    expect(noTick.status).toBe(400)
    expect(noTick.json.data.fieldErrors.checkedReason).toBeTruthy()
  })

  it('approves with a note: "takes effect" on its date, audited (decision + price_changed), supplier notified', async () => {
    const r = await approve('im', ids.large!, { checkedReason: true, note: NOTE })
    expect(r.status).toBe(200)
    expect(r.json).toMatchObject({ status: 'approved', stage: 'approved', effect: `Takes effect ${in1.split('-').reverse().join('.')}`, decisionNote: NOTE, approvedChangePct: '35.00', approvedFlags: ['large_change'] })
    expect(r.json.approvedPrevious).toMatchObject({ price: '32.330000', source: 'sap_condition' })

    const audits = await db.select().from(auditLog).where(eq(auditLog.actorUserId, ids.im!))
    const approved = audits.find(a => a.action === 'submission_approved' && a.entityId === ids.large)!
    expect(approved).toMatchObject({ actorRole: 'item_manager', reason: NOTE })
    expect(approved.oldValue).toMatchObject({ status: 'pending', previousPrice: '32.330000' })
    expect(approved.newValue).toMatchObject({ status: 'approved', note: NOTE, approvedChangePct: '35.00' })
    const priceChanged = audits.find(a => a.action === 'price_changed' && a.entityId === `${A}/100032`)!
    expect(priceChanged.oldValue).toMatchObject({ price: '32.330000', source: 'sap_condition' })
    expect(priceChanged.newValue).toMatchObject({ price: '43.645500', effectiveDate: in1, submissionId: ids.large })
    expect(priceChanged.reason).toBe('Brass strip price up 35% since June')

    const notes = await db.select().from(notifications).where(eq(notifications.toUserId, ids.a!))
    expect(notes.map(n => n.subject)).toContain('Your price for item 100032 was approved')
  })

  it('the approved price is the price in force only from its effective date', async () => {
    const data = await loadPricingData(db, A)
    expect(latestPrice('100032', A, today, data.conditions, data.approved)).toMatchObject({ source: 'sap_condition', price: '32.330000' })
    expect(latestPrice('100032', A, in1, data.conditions, data.approved)).toMatchObject({ source: 'submission', ref: ids.large, price: '43.645500' })
    const items = await call('GET', '/api/supplier/items', { sid: 'a' })
    expect(items.json.items.find((i: { item: string }) => i.item === '100032').latest.source).toBe('sap_condition') // today: still SAP
  })

  it('two item managers deciding the same submission at once: one wins, the other gets 409', async () => {
    const [x, y] = await Promise.all([
      approve('im', ids.plain!, { checkedReason: true }),
      approve('im2', ids.plain!, { checkedReason: true }),
    ])
    expect([x.status, y.status].sort()).toEqual([200, 409])
    const loser = x.status === 409 ? x : y
    expect([ALREADY_DECIDED_MESSAGE, 'This price was already approved; it cannot be decided again.']).toContain(loser.json.message)
    const again = await reject('im2', ids.plain!, { reason: 'Changed my mind about this.' })
    expect(again.status).toBe(409)
    expect(await db.select().from(auditLog).where(and(eq(auditLog.action, 'submission_approved'), eq(auditLog.entityId, ids.plain!)))).toHaveLength(1)
  })

  it('a price approved meanwhile: the re-check shows the difference and needs confirmation', async () => {
    // A later price for 100032, submitted while the price above was still pending (snapshot = SAP).
    // It was submitted after the approval here, so make the snapshot stale by approving a newer one first.
    const later = (await submit('a', { item: '100032', price: '44.000000', priceUnit: 100, effectiveDate: in3, reason: 'Brass strip price up again in spring' })).json
    expect(later.previous).toMatchObject({ source: 'submission', ref: ids.large })
    const middle = (await submit('a', { item: '100032', price: '43.700000', priceUnit: 100, effectiveDate: in2, reason: 'Brass strip surcharge from the mill' })).json
    expect((await approve('im', middle.id, { checkedReason: true })).status).toBe(200)

    const first = await approve('im', later.id, { checkedReason: true })
    expect(first.status).toBe(409)
    expect(first.json.data.code).toBe('RECHECK_REQUIRED')
    expect(first.json.data.differences[0]).toMatchObject({ what: 'previous_price', now: expect.stringContaining(middle.id) })
    const detail = await call('GET', `/api/review/submissions/${later.id}`, { sid: 'im' })
    expect(detail.json.recheck.fingerprint).toBe(first.json.data.fingerprint)

    const ok = await approve('im', later.id, { checkedReason: true, confirmedRecheck: first.json.data.fingerprint })
    expect(ok.status).toBe(200)
    expect(ok.json.approvedPrevious).toMatchObject({ source: 'submission', ref: middle.id })
    ids.later = later.id
    ids.middle = middle.id
  })

  it('same supplier, item and date approved twice: the one approved last is the price in force', async () => {
    const t1 = (await submit('b', { item: '100016', price: '0.610000', effectiveDate: in2, reason: 'Nickel plating cost up since June' })).json
    expect((await approve('im', t1.id, { checkedReason: true })).status).toBe(200)
    const t2 = (await submit('b', { item: '100016', price: '0.620000', effectiveDate: in2, reason: 'Corrected quote: nickel up a bit more' })).json
    expect((await approve('im', t2.id, { checkedReason: true })).status).toBe(200)
    const data = await loadPricingData(db, B)
    expect(latestPrice('100016', B, in2, data.conditions, data.approved)!.ref).toBe(t2.id)
    const first = await call('GET', `/api/review/submissions/${t1.id}`, { sid: 'im' })
    expect(first.json.submission).toMatchObject({ replacedBy: t2.id, effect: 'Replaced by a later approval for the same date' })
    ids.t1 = t1.id
    ids.t2 = t2.id
  })

  it('the history lists decisions with filters', async () => {
    const all = await call('GET', '/api/review/decided', { sid: 'im' })
    expect(all.status).toBe(200)
    expect(all.json.length).toBe(7)
    const rejected = await call('GET', '/api/review/decided?status=rejected', { sid: 'im' })
    expect(rejected.json.map((r: { id: string }) => r.id)).toEqual([ids.vague])
    const byItem = await call('GET', `/api/review/decided?item=100032&supplier=${A}&from=${today}&to=${today}`, { sid: 'im' })
    expect(byItem.json).toHaveLength(3)
    expect((await call('GET', '/api/review/decided?from=31.12.2026', { sid: 'im' })).status).toBe(400)
  })
})

describe('SAP export batches', () => {
  it('only item managers create; procurement and suppliers get 403', async () => {
    expect((await call('POST', '/api/review/exports', { sid: 'proc', body: {} })).status).toBe(403)
    expect((await call('POST', '/api/review/exports', { sid: 'a', body: {} })).status).toBe(403)
    expect((await call('POST', '/api/review/exports', { sid: 'admin', body: {} })).status).toBe(403)
  })

  it('creates a batch of every approved price not yet exported, except the one replaced on the same date', async () => {
    const before = await call('GET', '/api/review/exports', { sid: 'im' })
    expect(before.json.readyToExport).toBe(5) // large, plain, middle, later, t2 (t1 was replaced)
    const r = await call('POST', '/api/review/exports', { sid: 'im', body: {} })
    expect(r.status).toBe(201)
    expect(r.json).toMatchObject({ rowCount: 5, fileName: expect.stringMatching(/^SAP_PB00_UPDATE_\d{8}_\d{4}_[0-9a-f]{8}\.csv$/) })
    ids.batch = r.json.id
    const [t1] = await db.select().from(submissions).where(eq(submissions.id, ids.t1!))
    expect(t1!.exportedBatchId).toBeNull()
    const again = await call('POST', '/api/review/exports', { sid: 'im', body: {} })
    expect(again.status).toBe(400)
    expect(again.json.message).toBe(NOTHING_TO_EXPORT_MESSAGE)
  })

  it('the file is in SAP\'s style, and a re-download (also by an admin) is byte-identical with the same hash', async () => {
    const get = (sid: string) => raw(new Request(`http://localhost/api/review/exports/${ids.batch}`, { headers: { 'x-test-sid': sid } }))
    const one = await get('im')
    expect(one.status).toBe(200)
    expect(one.headers.get('content-type')).toContain('text/csv')
    expect(one.headers.get('content-disposition')).toMatch(/attachment; filename="SAP_PB00_UPDATE_/)
    const text1 = await one.text()
    const two = await get('admin')
    const text2 = await two.text()
    expect(text2).toBe(text1)
    expect(two.headers.get('x-content-sha256')).toBe(one.headers.get('x-content-sha256'))
    const lines = text1.replace(String.fromCharCode(0xFEFF), '').split('\r\n')
    expect(lines[0]).toBe('Vendor;Material;Plant;Condition type;Net price;Currency;Per;UoM;Valid from;Valid to;Reason (supplier);Submission ID;Approved by;Approved at')
    const large = lines.find(l => l.includes(ids.large!))!
    expect(large).toMatch(new RegExp(`^0000100001;000000000000100032;1000;PB00;43,6455;MYR;100;EA;${in1.split('-').reverse().join('\\.')};31\\.12\\.9999;"Brass strip price up 35% since June";${ids.large};"Ida Manager";`))
    expect(lines).toHaveLength(7) // header + 5 + final empty
    expect((await get('proc')).status).toBe(403)
    const downloads = await db.select().from(auditLog).where(eq(auditLog.action, 'sap_export_downloaded'))
    expect(downloads).toHaveLength(2)
  })

  it('a supplier reason starting with "=HYPERLINK(" is neutralised in the file', async () => {
    const evil = (await submit('a', { item: '100016', price: '0.580000', effectiveDate: in3, reason: '=HYPERLINK("http://evil.example";"Click")' })).json
    expect((await approve('im', evil.id, { checkedReason: true })).status).toBe(200)
    const b = await call('POST', '/api/review/exports', { sid: 'im', body: {} })
    const file = await (await raw(new Request(`http://localhost/api/review/exports/${b.json.id}`, { headers: { 'x-test-sid': 'im' } }))).text()
    expect(file).toContain(';"\'=HYPERLINK(""http://evil.example"";""Click"")";')
    ids.evil = evil.id
    ids.batch2 = b.json.id
  })

  it('an export batch and an export mark cannot be changed afterwards', async () => {
    const dbError = (q: Promise<unknown>) => q.then(() => 'no error', (err: { cause?: Error }) => String(err.cause?.message ?? err))
    expect(await dbError(db.execute(sql`update sap_export_batches set row_count = 1`))).toMatch(/never changed or deleted/)
    expect(await dbError(db.execute(sql`delete from sap_export_batches`))).toMatch(/never changed or deleted/)
    expect(await dbError(db.execute(sql`update submissions set exported_batch_id = ${ids.batch2} where id = ${ids.large}`))).toMatch(/exported to SAP only once/)
    expect(await dbError(db.execute(sql`update submissions set status = 'pending' where id = ${ids.large}`))).toMatch(/approved submission cannot be changed/)
    expect(await dbError(db.execute(sql`update submissions set exported_batch_id = ${ids.batch2} where id = ${ids.vague}`))).toMatch(/only an approved submission/)
  })
})

describe('keeping SAP in step after an import', () => {
  it('a matching condition confirms; a different price and a 7-day-old missing one become sap_not_updated', async () => {
    const [run] = await db.insert(importRuns).values({ status: 'succeeded', exportsDir: 'x', companyDir: 'y', finishedAt: new Date() }).returning()
    const cond = (vendor: string, material: string, validFrom: string, priceUnit: number, sapPrice2dp: string) => ({ vendor, material, validFrom, currency: 'MYR', priceUnit, sapPrice2dp })
    // large: entered right (43.6455 shows as 43.65); plain: entered wrong; the others not yet entered.
    const conditions = [cond(A, '100032', in1, 100, '43.65'), cond(A, '100016', in1, 1, '0.66')]
    const early = await reconcileSapAfterImport(db, run!.id, conditions, new Date())
    expect(early.result.confirmed).toEqual([ids.large])
    expect(early.issues.map(i => i.submissionId)).toEqual([ids.plain])
    expect(early.result.waiting).toHaveLength(4)
    await db.insert(importIssues).values(early.issues.map(i => ({ runId: run!.id, type: i.type, severity: i.severity, item: i.item ?? null, vendor: i.vendor ?? null, message: i.message, submissionId: i.submissionId ?? null })))

    const [large] = await db.select().from(submissions).where(eq(submissions.id, ids.large!))
    expect(large).toMatchObject({ sapConfirmedRunId: run!.id })
    expect(large!.sapConfirmedAt).toBeInstanceOf(Date)
    expect((await call('GET', `/api/review/submissions/${ids.large}`, { sid: 'im' })).json.submission.stage).toBe('confirmed')

    const list = await call('GET', '/api/review/exports', { sid: 'im' })
    expect(list.json.batches.find((b: { id: string }) => b.id === ids.batch)).toMatchObject({ rowCount: 5, confirmed: 1, mismatch: 1, waiting: 3 })
    const detail = await call('GET', `/api/review/exports/${ids.batch}/details`, { sid: 'im' })
    expect(detail.json.lines.find((l: { submissionId: string }) => l.submissionId === ids.plain).issue).toMatch(/SAP has MYR 0,66 per 1/)

    const issues = await call('GET', '/api/review/import-issues?type=sap_not_updated', { sid: 'im' })
    expect(issues.status).toBe(200)
    expect(issues.json.run.id).toBe(run!.id)
    expect(issues.json.issues).toEqual([expect.objectContaining({ type: 'sap_not_updated', submissionId: ids.plain, item: '100016' })])

    // 8 days later, nothing more entered: the rest is reported too; the confirmed one is not checked again.
    const [run2] = await db.insert(importRuns).values({ status: 'succeeded', exportsDir: 'x', companyDir: 'y' }).returning()
    const late = await reconcileSapAfterImport(db, run2!.id, conditions, new Date(Date.now() + 8 * 86_400_000))
    expect(late.result.checked).toBe(5) // batch 1 minus the confirmed one, plus batch 2
    expect(late.issues.filter(i => i.message.includes('still not in SAP 8 days'))).toHaveLength(4)
    expect(await db.select().from(auditLog).where(eq(auditLog.action, 'sap_reconciled'))).toHaveLength(2)
  })

  it('import issues are for item managers only', async () => {
    expect((await call('GET', '/api/review/import-issues', { sid: 'proc' })).status).toBe(403)
    expect((await call('GET', '/api/review/import-issues?type=nonsense', { sid: 'im' })).status).toBe(400)
  })
})

describe('notifications (the bell)', () => {
  it('a supplier sees its decisions; an item manager sees new submissions; read state is per person', async () => {
    const sup = await call('GET', '/api/notifications', { sid: 'b' })
    expect(sup.status).toBe(200)
    expect(sup.json.items.map((n: { subject: string }) => n.subject)).toContain('Your price for item 100006 was rejected')
    expect(sup.json.unread).toBe(sup.json.items.length)

    const im = await call('GET', '/api/notifications', { sid: 'im' })
    expect(im.json.items.every((n: { subject: string }) => /New price for item/.test(n.subject))).toBe(true)
    const first = im.json.items[0].id
    expect((await call('POST', '/api/notifications/read', { sid: 'im', body: { ids: [first] } })).json.marked).toBe(1)
    expect((await call('GET', '/api/notifications', { sid: 'im' })).json.unread).toBe(im.json.unread - 1)
    expect((await call('GET', '/api/notifications', { sid: 'im2' })).json.unread).toBe(im.json.unread) // not read by im2

    // someone else's notification id is ignored
    expect((await call('POST', '/api/notifications/read', { sid: 'b', body: { ids: [first] } })).json.marked).toBe(0)
    expect((await call('POST', '/api/notifications/read', { sid: 'b', body: { all: true } })).json.marked).toBe(sup.json.items.length)
    expect((await call('GET', '/api/notifications', { sid: 'b' })).json.unread).toBe(0)
    expect((await call('POST', '/api/notifications/read', { sid: 'b', body: {} })).status).toBe(400)
    expect((await call('GET', '/api/notifications')).status).toBe(401)
  })
})

describe('the audit log view', () => {
  it('administrators can read and filter it; nobody else', async () => {
    const r = await call('GET', '/api/admin/audit?action=price_changed', { sid: 'admin' })
    expect(r.status).toBe(200)
    expect(r.json.rows.length).toBeGreaterThan(0)
    expect(r.json.rows.every((x: { action: string }) => x.action === 'price_changed')).toBe(true)
    expect(r.json.actions).toEqual(expect.arrayContaining(['submission_approved', 'submission_rejected', 'sap_export_created']))
    expect((await call('GET', '/api/admin/audit', { sid: 'im' })).status).toBe(403)
    expect((await call('GET', '/api/admin/audit?page=0', { sid: 'admin' })).status).toBe(400)
  })
})

describe('request size', () => {
  it('review bodies are limited to 16 KB', async () => {
    const r = await call('POST', `/api/review/submissions/${ids.t1}/reject`, { sid: 'im', rawBody: JSON.stringify({ reason: 'x'.repeat(17 * 1024) }) })
    expect(r.status).toBe(413)
  })
})
