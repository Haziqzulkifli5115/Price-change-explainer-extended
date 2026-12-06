// The procurement page's API on the imported sample_data (products 200001, 200004, 200009), through
// the real middleware and route files: the three costings and their reproduction checks, exact sums,
// the evidence pack (coverage, real source rows, exact remarks, no personal data, stable hash), an
// approved submission from its effective date, pending ones only with the toggle, role access, the CSV
// and the cache per import run.
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { and, eq } from 'drizzle-orm'
import { importRuns, priceListRows } from '../../server/db/schema'
import type { Db } from '../../server/db/types'
import { setDb } from '../../server/utils/db'
import { loginLimiter } from '../../server/auth/rate-limit'
import { createUser } from '../../server/auth/users'
import { loadLegacyData } from '../../server/procurement/data'
import { Dec, sum } from '../../server/costing/decimal'
import { isSupplierFact, type EvidencePack, type SupplierFact } from '../../shared/evidence'
import type { ProductComparisonResponse } from '../../shared/procurement-api'
import { addMonths, malaysiaToday } from '../../shared/time'
import { buildApp, makeCaller } from './app'
import { importIntoFreshDb, type ImportedDb } from './helpers'

const PW = 'a-long-test-password-1'
const ANGGUN = '0000100009' // supplies 100005 and 100006, both on the 200001 BOM
const SAMPLE = { 200001: ['58.0214', '61.6005'], 200004: ['52.4988', '56.139'], 200009: ['45.9105', '47.5909'] } as Record<string, [string, string]>
const today = malaysiaToday()
const effective = addMonths(today, 1)
const dayBefore = new Date(Date.parse(`${effective}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10)

let imported: ImportedDb
let db: Db
let call: ReturnType<typeof makeCaller>
let raw: (req: Request) => Promise<Response>
const ids: Record<string, string> = {}
const userIds: string[] = []

const get = (sid: string, path: string) => call('GET', path, { sid })
const comparison = async (code: string, q = ''): Promise<ProductComparisonResponse> => {
  const r = await get('proc', `/api/procurement/products/${code}/comparison${q}`)
  expect(r.status, JSON.stringify(r.json)).toBe(200)
  return r.json
}
const packs = (r: ProductComparisonResponse) => [r.comparisons.fy2025_to_current.evidence!, r.comparisons.current_to_submissions.evidence!]

beforeAll(async () => {
  imported = await importIntoFreshDb('procurement', 'sample_data/sap_exports', 'sample_data/company_excel')
  db = imported.db
  setDb(db)
  raw = await buildApp(['auth/', 'supplier/', 'review/', 'procurement/'])
  call = makeCaller(raw)
  for (const [key, role, lifnr, name] of [['sup', 'supplier', ANGGUN, 'Sam Supplier'], ['im', 'item_manager', null, 'Ida Manager'], ['proc', 'procurement', null, 'Pat Procurement'], ['admin', 'admin', null, 'Ada Admin']] as const) {
    const u = await createUser(db, { displayName: name, email: `${key}@example.com`, role, supplierLifnr: lifnr, password: PW })
    userIds.push(u.id)
    expect((await call('POST', '/api/auth/login', { sid: key, body: { email: `${key}@example.com`, password: PW } })).status).toBe(200)
  }
}, 180_000)
afterAll(async () => {
  setDb(undefined)
  await imported?.close()
})
beforeEach(() => loginLimiter.reset())

describe('access', () => {
  it('procurement, admin and item managers may read; a supplier gets 403; signed out 401', async () => {
    for (const sid of ['proc', 'admin', 'im']) {
      expect((await get(sid, '/api/procurement/products')).status).toBe(200)
      expect((await get(sid, '/api/procurement/products/200001/comparison')).status).toBe(200)
    }
    expect((await get('sup', '/api/procurement/products')).status).toBe(403)
    expect((await get('sup', '/api/procurement/products/200001/comparison')).status).toBe(403)
    expect((await get('sup', '/api/procurement/products/200001/comparison.csv')).status).toBe(403)
    expect((await call('GET', '/api/procurement/products')).status).toBe(401)
  })

  it('validates the product code and the query', async () => {
    expect((await get('proc', '/api/procurement/products/999999/comparison')).status).toBe(404)
    expect((await get('proc', '/api/procurement/products/abc/comparison')).status).toBe(400)
    expect((await get('proc', '/api/procurement/products/200001/comparison?date=2027-02-30')).status).toBe(400)
    expect((await get('proc', '/api/procurement/products/200001/comparison?date=2040-01-01')).status).toBe(400)
    expect((await get('proc', '/api/procurement/products/200001/comparison?includePending=yes')).status).toBe(400)
  })
})

describe('the three costings on the sample products', () => {
  it('lists the sample products with FY2025 and current cost, largest % change first', async () => {
    const r = await get('proc', '/api/procurement/products')
    expect(r.json.products.map((p: { code: string }) => p.code)).toEqual(['200004', '200001', '200009'])
    for (const p of r.json.products) {
      expect(new Dec(p.fy2025).eq(SAMPLE[p.code]![0])).toBe(true)
      expect(new Dec(p.current).eq(SAMPLE[p.code]![1])).toBe(true)
      expect(p.checksPassed).toBe(true)
    }
  })

  it.each(Object.keys(SAMPLE))('%s: FY2025 reproduces the old BOM file and current reproduces SAP', async (code) => {
    const r = await comparison(code)
    expect(r.costings.fy2025).toMatchObject({ costingDate: '2025-12-31', check: { passed: true, lineMismatches: [] } })
    expect(new Dec(r.costings.fy2025.materialCost!).eq(SAMPLE[code]![0])).toBe(true)
    expect(r.costings.fy2025.fx.every(x => x.validFrom === '2025-10-01')).toBe(true)
    expect(r.costings.current).toMatchObject({ costingDate: '2026-12-01', check: { passed: true, lineMismatches: [] } })
    expect(new Dec(r.costings.current.materialCost!).eq(SAMPLE[code]![1])).toBe(true)
    expect(r.costings.submissions.costingDate).toBe(today)
    expect(r.warnings.filter(w => w.kind === 'reproduction_failed' || w.kind === 'costing_error')).toEqual([])
  })

  it('says when no newer FX rate exists for the chosen date', async () => {
    const r = await comparison('200001', '?date=2027-01-01')
    expect(r.costings.submissions.fxNote).toBe('FX 01.10.2026 used, no newer rate available')
  })
})

describe('comparisons and evidence', () => {
  it.each(Object.keys(SAMPLE))('%s: the parts add up exactly, for every line and in total', async (code) => {
    for (const pack of packs(await comparison(code))) {
      const facts = (line: string) => pack.facts.filter(f => f.line === line)
      for (const l of pack.lines) {
        const parts = sum(facts(l.line).map(f => new Dec(f.myr_effect))).add(l.rounding_effect)
        expect(parts.eq(l.contribution), `${code} ${l.line}`).toBe(true)
        const effects = sum([l.price_effect, l.fx_effect, l.mix_effect, l.quantity_effect, l.rounding_effect].map(x => new Dec(x)))
        expect(effects.eq(l.contribution), `${code} ${l.line}`).toBe(true)
      }
      expect(sum(pack.lines.map(l => new Dec(l.contribution))).eq(pack.comparison.total_change)).toBe(true)
      const t = pack.comparison.totals
      expect(sum([t.price_effect, t.fx_effect, t.mix_effect, t.quantity_effect, t.rounding_effect].map(x => new Dec(x))).eq(pack.comparison.total_change)).toBe(true)
    }
  })

  it.each(Object.keys(SAMPLE))('%s: FY2025 -> current covers every changed line with facts and gives the headline change', async (code) => {
    const r = await comparison(code)
    const pack = r.comparisons.fy2025_to_current.evidence!
    expect(new Dec(pack.comparison.total_change).eq(new Dec(SAMPLE[code]![1]).minus(SAMPLE[code]![0]))).toBe(true)
    expect(pack.lines.length + pack.unchanged_line_count).toBe(r.comparisons.fy2025_to_current.unchangedLines.length + pack.lines.length)
    for (const l of pack.lines) {
      expect(l.fact_ids.length, l.line).toBeGreaterThan(0)
      expect(l.fact_ids.every(id => pack.facts.some(f => f.id === id && f.line === l.line))).toBe(true)
      const supplier = pack.facts.filter((f): f is SupplierFact => isSupplierFact(f) && f.line === l.line)
      expect(l.explained, l.line).toBe(supplier.length > 0 ? supplier.some(f => f.reason_quality === 'ok') : true)
    }
    expect(pack.facts.map(f => f.id)).toEqual(pack.facts.map((_, i) => `E${i + 1}`))
  })

  it('every price-list source points to a real row, and reason_text is its remark exactly', async () => {
    let checked = 0
    for (const code of Object.keys(SAMPLE)) {
      const pack = (await comparison(code)).comparisons.fy2025_to_current.evidence!
      for (const f of pack.facts.filter(isSupplierFact)) {
        expect(f.source?.type, `${code} ${f.id}`).toBe('price_list_row')
        if (f.source?.type !== 'price_list_row') continue
        const [r] = await db.select().from(priceListRows).where(and(eq(priceListRows.sourceFile, f.source.file), eq(priceListRows.sourceSheet, f.source.sheet), eq(priceListRows.sourceRow, f.source.row)))
        expect(r, `${code} ${f.id}`).toBeDefined()
        expect(r!.item).toBe(f.item)
        expect(r!.vendorLifnr).toBe(f.supplier_code)
        expect(r!.effectiveDate).toBe(f.effective_date)
        expect(r!.remarkRaw).toBe(f.reason_text)
        expect(r!.remarkQuality).toBe(f.reason_quality)
        checked++
      }
    }
    expect(checked).toBeGreaterThan(50)
  })

  it('a blank remark gives reason_quality blank, and a line with only such reasons is unexplained', async () => {
    const pack = (await comparison('200001')).comparisons.fy2025_to_current.evidence!
    const blank = pack.facts.filter((f): f is SupplierFact => isSupplierFact(f) && f.reason_quality === 'blank')
    expect(blank.length).toBeGreaterThan(0)
    expect(blank.every(f => f.reason_text === null || f.reason_text.trim() === '' || f.reason_text.trim() === '-')).toBe(true)
    const unexplained = pack.lines.filter(l => !l.explained)
    expect(unexplained.length).toBeGreaterThan(0)
    for (const l of unexplained) {
      expect(pack.facts.filter((f): f is SupplierFact => isSupplierFact(f) && f.line === l.line).every(f => f.reason_quality !== 'ok')).toBe(true)
    }
  })

  it('contains no email, no user id and no contact detail, and the same input gives the same hash', async () => {
    const a = await comparison('200004')
    const b = await comparison('200004')
    for (const [x, y] of [[a.comparisons.fy2025_to_current, b.comparisons.fy2025_to_current], [a.comparisons.current_to_submissions, b.comparisons.current_to_submissions]] as const) {
      expect(x.evidenceHash).toMatch(/^[0-9a-f]{64}$/)
      expect(y.evidenceHash).toBe(x.evidenceHash)
      const json = JSON.stringify(x.evidence)
      expect(json).not.toMatch(/@|email|phone|user_id|userId/i)
      for (const id of userIds) expect(json).not.toContain(id)
    }
  })

  it('downloads a comparison as CSV', async () => {
    const res = await raw(new Request('http://localhost/api/procurement/products/200001/comparison.csv?comparison=fy2025_to_current', { headers: { 'x-test-sid': 'proc', 'origin': 'http://localhost' } }))
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('text/csv')
    expect(res.headers.get('content-disposition')).toContain('cost_change_200001_fy2025_to_current_')
    const bytes = new Uint8Array(await res.arrayBuffer())
    expect([...bytes.slice(0, 3)]).toEqual([0xEF, 0xBB, 0xBF]) // UTF-8 byte-order mark
    const text = new TextDecoder().decode(bytes)
    expect(text).toContain('PriceList_100005_SILICONE_SEAL_RING.xlsx')
  })
})

describe('submissions in the third costing', () => {
  beforeAll(async () => {
    const submit = (item: string, price: string, reason: string) => call('POST', '/api/supplier/submissions', {
      sid: 'sup',
      body: { item, price, currency: 'MYR', priceUnit: 1, effectiveDate: effective, reason, idempotencyKey: randomUUID() },
    })
    const a = await submit('100005', '0.8000', 'Silicone compound price up 5% since October')
    expect(a.status, JSON.stringify(a.json)).toBe(201)
    ids.approved = a.json.id
    expect((await call('POST', `/api/review/submissions/${ids.approved}/approve`, { sid: 'im', body: { checkedReason: true, note: 'Checked against the compound price list.' } })).status).toBe(200)
    const p = await submit('100006', '1.0800', 'Nylon resin up 4% since September')
    expect(p.status, JSON.stringify(p.json)).toBe(201)
    ids.pending = p.json.id
  }, 60_000)

  it('an approved submission counts only from its effective date', async () => {
    const before = await comparison('200001', `?date=${dayBefore}`)
    expect(before.costings.submissions.submissionsUsed).toEqual([])
    expect(before.comparisons.current_to_submissions.evidence!.facts.filter(isSupplierFact)).toEqual([])

    const from = await comparison('200001', `?date=${effective}`)
    expect(from.costings.submissions.submissionsUsed).toEqual([{ id: ids.approved, item: '100005', supplierName: 'ANGGUN PACKAGING SDN BHD', status: 'approved' }])
    const pack: EvidencePack = from.comparisons.current_to_submissions.evidence!
    const fact = pack.facts.filter(isSupplierFact).find(f => f.item === '100005')!
    expect(fact).toMatchObject({ old_price: '0.7637', new_price: '0.8', effective_date: effective, reason_text: 'Silicone compound price up 5% since October', reason_quality: 'ok', not_approved: false })
    expect(fact.source).toMatchObject({ type: 'submission', submission_id: ids.approved, supplier: 'ANGGUN PACKAGING SDN BHD', approved_by: 'Ida Manager', status: 'approved' })
    // 1 x (0.8000 - 0.7637) / 2 suppliers = 0.01815
    expect(fact.myr_effect).toBe('0.018150')
    expect(new Dec(from.costings.submissions.materialCost!).gt(from.costings.current.materialCost!)).toBe(true)
    // The FY2025 comparison does not move.
    expect(from.comparisons.fy2025_to_current.evidenceHash).toBe(before.comparisons.fy2025_to_current.evidenceHash)
  })

  it('pending submissions appear only with the toggle, labelled not approved', async () => {
    const off = await comparison('200001', `?date=${effective}`)
    expect(off.costings.submissions.submissionsUsed.map(s => s.status)).toEqual(['approved'])
    expect(off.costings.submissions.notApprovedCount).toBe(0)
    expect(JSON.stringify(off)).not.toContain(ids.pending)

    const on = await comparison('200001', `?date=${effective}&includePending=true`)
    expect(on.includePending).toBe(true)
    expect(on.costings.submissions.submissionsUsed.find(s => s.id === ids.pending)).toMatchObject({ item: '100006', status: 'pending' })
    expect(on.costings.submissions.notApprovedCount).toBe(1)
    const pack = on.comparisons.current_to_submissions.evidence!
    expect(pack.comparison.includes_not_approved).toBe(true)
    expect(pack.facts.filter(isSupplierFact).find(f => f.item === '100006')).toMatchObject({ not_approved: true, source: { type: 'submission', status: 'pending', approved_by: null } })
    expect(on.warnings.some(w => w.kind === 'not_approved_included')).toBe(true)
  })
})

describe('cache per import run', () => {
  it('reuses the loaded data until a newer import finishes', async () => {
    const a = await loadLegacyData(db)
    expect(await loadLegacyData(db)).toBe(a)
    const [run] = await db.insert(importRuns).values({ status: 'succeeded', exportsDir: 'x', companyDir: 'y', finishedAt: new Date() }).returning({ id: importRuns.id })
    const b = await loadLegacyData(db)
    expect(b).not.toBe(a)
    expect(b.runId).toBe(run!.id)
  })
})
