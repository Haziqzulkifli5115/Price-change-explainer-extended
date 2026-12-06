// The three costings of a product on the procurement page. PURE: the legacy data and the submissions
// are passed in (server/procurement/data.ts loads them), so the same numbers come out every time.
//
//  1. "FY2025"       the old BOM file's lines re-costed on its costing date (31.12.2025, FX of
//                    01.10.2025) with the SAP engine; checked against the file's TOTAL MATERIAL COST.
//  2. "Current SAP"  today's BOM costed on SAP's costing date (01.12.2026); checked against SAP's
//                    costed BOM (every line and the total).
//  3. "With approved submissions"  today's BOM on a chosen date, where each vendor's price is the
//                    price in force that day (latestPrice): an approved submission effective by then
//                    replaces the SAP price. FX = the latest TCURR rate on or before the date.
//                    What-if option: also count PENDING submissions; they are marked "not approved".
//
// A failed reproduction check is returned (passed: false), never hidden.
import { costBom, CostingError, type BomCosting, type PriceOverride } from '../costing/cost-bom'
import { Dec } from '../costing/decimal'
import { latestPrice, type SapConditionInput, type SubmissionPriceInput } from '../pricing/latest-price'
import { addMonths, formatDate } from '../../shared/time'
import type { ConditionRow, LegacyData, SubmissionData } from './data'

export type CostingKey = 'fy2025' | 'current' | 'submissions'

export interface ReproductionCheck {
  against: string // what the result is checked against, in words
  expected: string
  actual: string | null
  passed: boolean
  lineMismatches: string[]
}

export interface CostingResult {
  key: CostingKey
  costingDate: string
  costing: BomCosting | null // null when it could not be calculated (see error)
  error: string | null
  fxNote: string | null // e.g. "FX 01.10.2026 used, no newer rate available"
  check: ReproductionCheck | null // FY2025 and current only
  /** Submissions whose price is used in this costing (third costing only). */
  submissionsUsed: { id: string, item: string, vendor: string, status: 'approved' | 'pending' }[]
}

export interface ProductCostings {
  fy2025: CostingResult
  current: CostingResult
  submissions: CostingResult
}

/** A new quarterly rate is normally published 3 months after the last; past that, say it is missing. */
export const FX_STALE_AFTER_MONTHS = 3

const exact = (d: Dec | string) => new Dec(d).toFixed()

function attempt(key: CostingKey, costingDate: string, run: () => BomCosting): Pick<CostingResult, 'costing' | 'error'> & { key: CostingKey, costingDate: string } {
  try {
    return { key, costingDate, costing: run(), error: null }
  }
  catch (err) {
    if (err instanceof CostingError) return { key, costingDate, costing: null, error: err.message }
    throw err
  }
}

/** "FX 01.10.2026 used, no newer rate available" when the newest rate used is 3+ months old on that date. */
export function fxNote(costing: BomCosting | null, date: string): string | null {
  if (!costing) return null
  const dates = [...new Set(costing.ratesUsed.map(r => r.validFrom).filter((d): d is string => d !== null))].sort()
  const newest = dates.at(-1)
  if (!newest || addMonths(newest, FX_STALE_AFTER_MONTHS) > date) return null
  return `FX ${formatDate(newest)} used, no newer rate available`
}

/** FY2025: the old BOM file re-costed on its own costing date, checked against the file. */
export function fy2025Costing(data: LegacyData, product: string): CostingResult {
  const old = data.oldBoms.get(product)
  if (!old) {
    return { key: 'fy2025', costingDate: '', costing: null, error: `product ${product} has no FY2025 BOM file`, fxNote: null, check: null, submissionsUsed: [] }
  }
  const r = attempt('fy2025', old.costingDate, () => costBom({ lines: old.lines, conditions: data.conditions, fxRates: data.fxRates, costingDate: old.costingDate }))
  const byPos = new Map(r.costing?.lines.map(l => [l.position, l]) ?? [])
  const lineMismatches = r.costing
    ? old.lines.flatMap((s) => {
        const l = byPos.get(s.position)
        return l && l.unitCost.eq(s.unitCostAvg) && l.value.eq(s.extCost)
          ? []
          : [`${s.position} ${s.component}: file ${exact(s.unitCostAvg)} / ${exact(s.extCost)}, re-costed ${l ? `${l.unitCost.toFixed(5)} / ${l.value.toFixed(4)}` : 'missing'}`]
      })
    : []
  const actual = r.costing ? exact(r.costing.materialCost) : null
  return {
    ...r,
    fxNote: null,
    check: {
      against: `TOTAL MATERIAL COST in ${old.sourceFile.split('/').pop()}`,
      expected: exact(old.totalMaterialCost),
      actual,
      passed: actual !== null && new Dec(actual).eq(old.totalMaterialCost) && lineMismatches.length === 0,
      lineMismatches,
    },
    submissionsUsed: [],
  }
}

/** Current SAP: today's BOM on SAP's costing date, checked against SAP's costed BOM. */
export function currentCosting(data: LegacyData, product: string): CostingResult {
  const lines = data.bom.get(product) ?? []
  const date = data.sapCostingDate
  const r = lines.length === 0
    ? { key: 'current' as const, costingDate: date, costing: null, error: `product ${product} has no BOM lines` }
    : attempt('current', date, () => costBom({ lines, conditions: data.conditions, fxRates: data.fxRates, costingDate: date }))
  const sapTotal = data.sapTotals.get(product)
  const sapLines = data.sapLines.get(product) ?? []
  const byPos = new Map(r.costing?.lines.map(l => [l.position, l]) ?? [])
  const lineMismatches = r.costing
    ? sapLines.flatMap((s) => {
        const l = byPos.get(s.position)
        return l && l.component === s.component && l.unitCost.eq(s.unitCost) && l.value.eq(s.value)
          ? []
          : [`${s.position} ${s.component}: SAP ${exact(s.unitCost)} / ${exact(s.value)}, re-costed ${l ? `${l.unitCost.toFixed(5)} / ${l.value.toFixed(4)}` : 'missing'}`]
      })
    : []
  if (r.costing && r.costing.lines.length !== sapLines.length) lineMismatches.push(`re-costed ${r.costing.lines.length} lines, SAP has ${sapLines.length}`)
  const actual = r.costing ? exact(r.costing.materialCost) : null
  return {
    ...r,
    fxNote: fxNote(r.costing, date),
    check: {
      against: 'SAP costed BOM (SAP_EXPORT_COSTED_BOM.csv)',
      expected: sapTotal ? exact(sapTotal) : '(no SAP total)',
      actual,
      passed: actual !== null && sapTotal !== undefined && new Dec(actual).eq(sapTotal) && lineMismatches.length === 0,
      lineMismatches,
    },
    submissionsUsed: [],
  }
}

/**
 * Submissions as latestPrice inputs. A pending one (what-if only) is treated as approved "now",
 * i.e. after every real approval, so on the same date it wins over an approved price.
 */
export function submissionInputs(subs: SubmissionData[]): SubmissionPriceInput[] {
  return subs.map(s => ({
    id: s.id,
    supplierLifnr: s.supplierLifnr,
    item: s.item,
    effectiveDate: s.effectiveDate,
    currency: s.currency,
    price: s.price,
    priceUnit: s.priceUnit,
    status: 'approved',
    reviewedAt: s.status === 'approved' ? s.reviewedAt : '9999-12-31T00:00:00Z',
  }))
}

export function conditionInputs(conditions: ConditionRow[]): SapConditionInput[] {
  return conditions.map(c => ({ id: c.id, vendor: c.vendor, material: c.material, validFrom: c.validFrom, validTo: c.validTo, currency: c.currency, priceUnit: c.priceUnit, fullPrice: c.price }))
}

/**
 * The prices that replace SAP's on `date`: for every vendor and item with a submission, the price in
 * force that day (latestPrice). Only those that come from a submission become overrides.
 */
export function submissionOverrides(date: string, conditions: SapConditionInput[], subs: SubmissionData[]): PriceOverride[] {
  const inputs = submissionInputs(subs)
  const pairs = [...new Set(subs.map(s => `${s.supplierLifnr}|${s.item}`))].sort()
  const out: PriceOverride[] = []
  for (const pair of pairs) {
    const [vendor, material] = pair.split('|') as [string, string]
    const p = latestPrice(material, vendor, date, conditions, inputs)
    if (p?.source === 'submission') out.push({ vendor, material, currency: p.currency, priceUnit: p.priceUnit, price: p.price, reference: p.ref })
  }
  return out
}

/** With approved submissions (and, as a what-if, pending ones) on `date`. */
export function submissionsCosting(data: LegacyData, product: string, date: string, subs: SubmissionData[]): CostingResult {
  const lines = data.bom.get(product) ?? []
  const components = new Set(lines.map(l => l.component))
  const mine = subs.filter(s => components.has(s.item))
  const overrides = submissionOverrides(date, conditionInputs(data.conditions), mine)
  const r = lines.length === 0
    ? { key: 'submissions' as const, costingDate: date, costing: null, error: `product ${product} has no BOM lines` }
    : attempt('submissions', date, () => costBom({ lines, conditions: data.conditions, fxRates: data.fxRates, costingDate: date, overrides }))
  const byId = new Map(mine.map(s => [s.id, s]))
  return {
    ...r,
    fxNote: fxNote(r.costing, date),
    check: null,
    submissionsUsed: overrides.map((o) => {
      const s = byId.get(o.reference!)!
      return { id: s.id, item: s.item, vendor: s.supplierLifnr, status: s.status }
    }),
  }
}
