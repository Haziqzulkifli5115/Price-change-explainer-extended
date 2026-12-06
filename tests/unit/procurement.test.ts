// The procurement page's pure parts on small hand-made data: the third costing with submissions, the
// FX note, the evidence pack (coverage, exact sums, blank remarks, flags, data minimisation, stable
// hash) and the CSV (formula injection). The real sample data is checked in
// tests/integration/procurement.test.ts.
import { describe, expect, it } from 'vitest'
import { Dec, sum } from '../../server/costing/decimal'
import { costBom } from '../../server/costing/cost-bom'
import { compareCostings } from '../../server/costing/compare'
import { conditionInputs, currentCosting, fxNote, fy2025Costing, submissionsCosting } from '../../server/procurement/costings'
import { buildEvidencePack, canonicalJson, lineTotals, priceSteps } from '../../server/procurement/evidence'
import { buildComparisonCsv } from '../../server/procurement/csv'
import type { LegacyData, PriceListRowData, SubmissionData } from '../../server/procurement/data'
import { isSupplierFact, type SupplierFact } from '../../shared/evidence'
import { fixed, sharePct, signed } from '../../app/utils/money'

const V1 = '0000100001'
const V2 = '0000100002'
const V3 = '0000100003'
const open = '9999-12-31'

function cond(id: number, vendor: string, material: string, validFrom: string, validTo: string, currency: string, price: string, priceUnit = 1) {
  return { id, vendor, material, validFrom, validTo, currency, priceUnit, price, sourceFile: 'exports/SAP_EXPORT_PRICE_CONDITIONS.csv', sourceLine: 100 + id }
}
function row(id: number, item: string, vendor: string | null, effectiveDate: string, price: string, remarkRaw: string | null, remarkQuality: PriceListRowData['remarkQuality'], extra: Partial<PriceListRowData> = {}): PriceListRowData {
  return {
    id, item, supplierNameRaw: vendor ? `Vendor ${vendor.slice(-1)}` : 'Unknown Trading', vendorLifnr: vendor, effectiveDate, currency: 'MYR', priceUnit: 1, price,
    remarkRaw, remarkQuality, isPendingReply: false, sourceFile: `price_lists/PriceList_${item}_TEST.xlsx`, sourceSheet: 'Sheet1', sourceRow: 4 + id, ...extra,
  }
}

// Product 900001: item A (two suppliers, one MYR changing twice in 2026, one USD), item B (one supplier, blank remark), item C (unchanged).
function legacy(): LegacyData {
  return {
    runId: 1,
    runFinishedAt: null,
    sapCostingDate: '2026-12-01',
    materials: new Map([
      ['900001', { description: 'TEST PRODUCT', uom: 'EA', type: 'FERT' }],
      ['100A', { description: 'ITEM A', uom: 'EA', type: 'ROH' }],
      ['100B', { description: 'ITEM B', uom: 'EA', type: 'ROH' }],
      ['100C', { description: 'ITEM C', uom: 'EA', type: 'ROH' }],
    ]),
    vendors: new Map([[V1, { name: 'ALPHA SDN BHD', knownInSap: true }], [V2, { name: 'BETA INC', knownInSap: true }], [V3, { name: 'GAMMA SDN BHD', knownInSap: true }]]),
    bom: new Map([['900001', [
      { position: '0010', component: '100A', qty: '2.000', uom: 'EA' },
      { position: '0020', component: '100B', qty: '1.000', uom: 'EA' },
      { position: '0030', component: '100C', qty: '3.000', uom: 'EA' },
    ]]]),
    oldBoms: new Map([['900001', {
      fiscalYear: 2025, costingDate: '2025-12-31', totalMaterialCost: '0', sourceFile: 'Old Product Bom/OldBOM_FY2025_900001_TEST.xlsx',
      lines: [
        { position: '0010', component: '100A', qty: '2.000', uom: 'EA', unitCostAvg: '0', extCost: '0' },
        { position: '0020', component: '100B', qty: '1.000', uom: 'EA', unitCostAvg: '0', extCost: '0' },
        { position: '0030', component: '100C', qty: '3.000', uom: 'EA', unitCostAvg: '0', extCost: '0' },
      ],
    }]]),
    sapTotals: new Map(),
    sapLines: new Map(),
    conditions: [
      cond(1, V1, '100A', '2025-01-01', '2025-12-31', 'MYR', '1.0000'),
      cond(2, V1, '100A', '2026-01-01', '2026-06-30', 'MYR', '1.1000'),
      cond(3, V1, '100A', '2026-07-01', open, 'MYR', '1.2500'),
      cond(4, V2, '100A', '2025-01-01', open, 'USD', '0.2500'),
      cond(5, V3, '100B', '2025-01-01', '2025-12-31', 'MYR', '5.0000'),
      cond(6, V3, '100B', '2026-01-01', open, 'MYR', '4.5000'),
      cond(7, V3, '100C', '2025-01-01', open, 'MYR', '0.3000'),
    ],
    fxRates: [{ fromCurrency: 'USD', validFrom: '2025-10-01', rate: '4.20' }, { fromCurrency: 'USD', validFrom: '2026-10-01', rate: '4.28' }],
    priceListRows: [
      row(1, '100A', V1, '2026-01-01', '1.1000', 'Resin price up 10%', 'ok'),
      row(2, '100A', V1, '2026-07-01', '1.2500', 'Volume discount', 'ok'), // contradicts an increase
      row(3, '100B', V3, '2026-01-01', '4.5000', null, 'blank'),
      row(4, '100A', null, '2027-01-01', '1.0000', 'New supplier', 'ok'),
      row(5, '100A', V2, '2027-01-01', '', 'TBC', 'vague', { isPendingReply: true, price: null }),
    ],
    issues: [],
    memo: new Map(),
  }
}

const approvedSub: SubmissionData = {
  id: '11111111-1111-4111-8111-111111111111', supplierLifnr: V3, item: '100B', effectiveDate: '2027-01-01', currency: 'MYR', price: '4.8000', priceUnit: 1,
  status: 'approved', reason: 'Steel coil up 7% since November', reasonQuality: 'ok', submittedAt: '2026-12-05T02:00:00.000Z', reviewedAt: '2026-12-06T03:00:00.000Z', approvedByName: 'Ida Manager',
}
const pendingSub: SubmissionData = {
  ...approvedSub, id: '22222222-2222-4222-8222-222222222222', supplierLifnr: V1, item: '100A', price: '1.3000', reason: '=HYPERLINK("http://evil";"x")', status: 'pending', reviewedAt: null, approvedByName: null,
}

function fy2025ToCurrent(data = legacy()) {
  const old = fy2025Costing(data, '900001').costing!
  const cur = currentCosting(data, '900001').costing!
  return { data, old, cur, result: buildEvidencePack({ kind: 'fy2025_to_current', product: '900001', oldName: 'FY2025', newName: 'Current SAP', oldCosting: old, newCosting: cur, data, submissions: [] }) }
}

describe('the third costing: approved submissions from their effective date', () => {
  it('uses SAP prices before the effective date and the submission from that date on', () => {
    const data = legacy()
    const before = submissionsCosting(data, '900001', '2026-12-31', [approvedSub])
    const from = submissionsCosting(data, '900001', '2027-01-01', [approvedSub])
    expect(before.submissionsUsed).toEqual([])
    expect(from.submissionsUsed).toEqual([{ id: approvedSub.id, item: '100B', vendor: V3, status: 'approved' }])
    expect(from.costing!.materialCost.minus(before.costing!.materialCost).toFixed(4)).toBe('0.3000') // 4.80 - 4.50, qty 1
  })

  it('counts a pending price only when it is passed in (the what-if) and labels it pending', () => {
    const data = legacy()
    const without = submissionsCosting(data, '900001', '2027-01-01', [approvedSub])
    const withPending = submissionsCosting(data, '900001', '2027-01-01', [approvedSub, pendingSub])
    expect(without.submissionsUsed.map(s => s.status)).toEqual(['approved'])
    expect(withPending.submissionsUsed.map(s => s.status).sort()).toEqual(['approved', 'pending'])
  })

  it('says when the FX rate is stale on the chosen date', () => {
    const data = legacy()
    expect(submissionsCosting(data, '900001', '2026-12-06', []).fxNote).toBeNull()
    expect(submissionsCosting(data, '900001', '2027-01-01', []).fxNote).toBe('FX 01.10.2026 used, no newer rate available')
    expect(fxNote(null, '2027-01-01')).toBeNull()
  })

  it('a reproduction check that fails is reported, not hidden', () => {
    const r = fy2025Costing(legacy(), '900001') // the file total is 0 in this fixture
    expect(r.check!.passed).toBe(false)
    expect(r.check!.lineMismatches.length).toBe(3)
  })
})

describe('evidence pack', () => {
  it('covers every changed line, and the parts add up exactly', () => {
    const { result, old, cur } = fy2025ToCurrent()
    const cmp = compareCostings(old, cur)
    const changed = cmp.lines.filter(l => !l.contribution.isZero())
    expect(result.pack.lines.map(l => l.line)).toEqual(changed.map(l => l.position))
    expect(result.pack.unchanged_line_count).toBe(1)
    for (const l of result.pack.lines) {
      expect(l.fact_ids.length, l.line).toBeGreaterThan(0)
      expect(lineTotals(result.pack).get(l.line)!.eq(l.contribution), l.line).toBe(true)
    }
    expect(sum(result.pack.lines.map(l => new Dec(l.contribution))).eq(result.pack.comparison.total_change)).toBe(true)
    const t = result.pack.comparison.totals
    expect(sum([t.price_effect, t.fx_effect, t.mix_effect, t.quantity_effect, t.rounding_effect].map(x => new Dec(x))).eq(result.pack.comparison.total_change)).toBe(true)
  })

  it('gives one fact per price step, with the exact original words and the price-list row', () => {
    const { result } = fy2025ToCurrent()
    const alpha = result.pack.facts.filter((f): f is SupplierFact => isSupplierFact(f) && f.supplier_code === V1)
    expect(alpha.map(f => [f.old_price, f.new_price, f.effective_date, f.reason_text])).toEqual([
      ['1', '1.1', '2026-01-01', 'Resin price up 10%'],
      ['1.1', '1.25', '2026-07-01', 'Volume discount'],
    ])
    expect(alpha[0]!.source).toEqual({ type: 'price_list_row', file: 'price_lists/PriceList_100A_TEST.xlsx', sheet: 'Sheet1', row: 5 })
    expect(alpha[0]!.flags).toContain('two_changes_in_one_year')
    expect(alpha[1]!.flags).toContain('remark_contradicts_change')
    expect(alpha[0]!.flags).not.toContain('pending_reply') // the yellow row is BETA's, whose price did not change
  })

  it('gives the FX effect as a computed fact from TCURR', () => {
    const { result } = fy2025ToCurrent()
    const fx = result.pack.facts.find(f => f.kind === 'fx')!
    expect(fx).toMatchObject({ line: '0010', currency: 'USD', old_rate: '4.2', new_rate: '4.28', computed: true, source: { type: 'tcurr', old_valid_from: '2025-10-01', new_valid_from: '2026-10-01' } })
    // 2 x 0.25 x (4.28 - 4.20) / 2 suppliers = 0.02
    expect(fx.myr_effect).toBe('0.020000')
  })

  it('a blank remark gives reason_quality blank and makes the line unexplained', () => {
    const { result } = fy2025ToCurrent()
    const b = result.pack.facts.find((f): f is SupplierFact => isSupplierFact(f) && f.item === '100B')!
    expect(b.reason_quality).toBe('blank')
    expect(b.reason_text).toBeNull()
    expect(result.pack.lines.find(l => l.item === '100B')!.explained).toBe(false)
    expect(result.pack.lines.find(l => l.item === '100A')!.explained).toBe(true)
  })

  it('same input, same ids and same hash; any change, another hash', () => {
    const a = fy2025ToCurrent().result
    const b = fy2025ToCurrent().result
    expect(a.evidence_hash).toMatch(/^[0-9a-f]{64}$/)
    expect(b.evidence_hash).toBe(a.evidence_hash)
    expect(b.pack.facts.map(f => f.id)).toEqual(a.pack.facts.map(f => f.id))
    const data = legacy()
    data.priceListRows[0]!.remarkRaw = 'Resin price up 11%'
    expect(fy2025ToCurrent(data).result.evidence_hash).not.toBe(a.evidence_hash)
  })

  it('canonical JSON sorts keys at every level', () => {
    expect(canonicalJson({ b: 1, a: { d: [2, { z: 1, y: 2 }], c: null } })).toBe('{"a":{"c":null,"d":[2,{"y":2,"z":1}]},"b":1}')
  })

  it('cites the submission (no user id, no email) for current -> submissions', () => {
    const data = legacy()
    const cur = currentCosting(data, '900001').costing!
    const next = submissionsCosting(data, '900001', '2027-01-01', [approvedSub, pendingSub]).costing!
    const { pack } = buildEvidencePack({ kind: 'current_to_submissions', product: '900001', oldName: 'Current SAP', newName: 'With approved submissions', oldCosting: cur, newCosting: next, data, submissions: [approvedSub, pendingSub] })
    const facts = pack.facts.filter(isSupplierFact)
    const b = facts.find(f => f.item === '100B')!
    expect(b.source).toEqual({ type: 'submission', submission_id: approvedSub.id, supplier: 'GAMMA SDN BHD', submitted_date: '2026-12-05', effective_date: '2027-01-01', approved_by: 'Ida Manager', status: 'approved' })
    expect(b.reason_text).toBe('Steel coil up 7% since November')
    const a = facts.find(f => f.item === '100A')!
    expect(a.not_approved).toBe(true)
    expect(a.reason_text).toBe('=HYPERLINK("http://evil";"x")') // stored exactly, as data
    expect(pack.comparison.includes_not_approved).toBe(true)
    const json = JSON.stringify(pack)
    expect(json).not.toMatch(/@|email|user_id|userId|submitted_by|reviewed_by/i)
  })
})

describe('price steps', () => {
  it('follows the price in force through every change in the period', () => {
    const data = legacy()
    const steps = priceSteps('100A', V1, '2025-12-31', '2026-12-01', conditionInputs(data.conditions), [])
    expect(steps.map(s => [s.from.price, s.to.price, s.to.validSince])).toEqual([['1.0000', '1.1000', '2026-01-01'], ['1.1000', '1.2500', '2026-07-01']])
  })
})

describe('CSV download', () => {
  it('neutralises formulas in supplier text and keeps numbers as numbers', () => {
    const data = legacy()
    const cur = currentCosting(data, '900001').costing!
    const next = submissionsCosting(data, '900001', '2027-01-01', [approvedSub, pendingSub]).costing!
    const { pack } = buildEvidencePack({ kind: 'current_to_submissions', product: '900001', oldName: 'Current SAP', newName: 'With approved submissions', oldCosting: cur, newCosting: next, data, submissions: [approvedSub, pendingSub] })
    const csv = buildComparisonCsv(pack)
    expect(csv.charCodeAt(0)).toBe(0xFEFF)
    expect(csv).toContain('"\'=HYPERLINK(""http://evil"";""x"")"')
    expect(csv).not.toMatch(/,=HYPERLINK/)
    expect(csv).toContain('NOT APPROVED')
    expect(csv.split('\r\n')[0]).toContain('Reason (supplier, original words)')
  })
})

describe('display helpers', () => {
  it('round decimal text half-up without floats', () => {
    expect(signed('3.5791')).toBe('+3.58')
    expect(signed('-0.0633')).toBe('-0.06')
    expect(signed('0.004', 2)).toBe('0.00')
    expect(fixed('61.6005', 4)).toBe('61.6005')
    expect(fixed('2.345')).toBe('2.35')
    expect(sharePct('0.061700')).toBe('+6.2%')
    expect(sharePct('-0.125')).toBe('-12.5%')
  })
})

describe('line totals helper on a real costing', () => {
  it('matches compareCostings on a simple two-date costing', () => {
    const data = legacy()
    const a = costBom({ lines: data.bom.get('900001')!, conditions: data.conditions, fxRates: data.fxRates, costingDate: '2025-12-31' })
    const b = costBom({ lines: data.bom.get('900001')!, conditions: data.conditions, fxRates: data.fxRates, costingDate: '2026-12-01' })
    expect(compareCostings(a, b).totalChange.toFixed(4)).toBe(b.materialCost.minus(a.materialCost).toFixed(4))
  })
})
