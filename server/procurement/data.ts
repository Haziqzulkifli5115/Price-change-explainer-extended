// The thin database loader of the procurement page. Everything else in server/procurement/ is pure.
//
// The imported legacy data (BOMs, SAP conditions, rates, price lists, import issues) only changes
// when an import finishes, so it is loaded ONCE per import run and kept in memory. Each request asks
// the database one tiny question, "what is the latest successful import run?"; when the answer
// changes (a new import finished, here or in another process), the cache is thrown away and
// reloaded. Submissions change all the time, so they are read fresh on every request.
import { and, asc, desc, eq, inArray } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import type { Db } from '../db/types'
import {
  bomLines, fxRates, importIssues, importRuns, materials, oldBomHeaders, oldBomLines, priceConditions,
  priceListRows, sapCostedLines, sapCostedTotals, submissions, users, vendors,
} from '../db/schema'
import type { BomLineInput, FxRateInput, PriceConditionInput } from '../costing/cost-bom'
import type { RemarkQuality } from '../../shared/remarks'

export interface ConditionRow extends PriceConditionInput {
  id: number
  price: string
  sourceFile: string
  sourceLine: number
}

export interface OldBomData {
  fiscalYear: number
  costingDate: string
  totalMaterialCost: string
  sourceFile: string
  lines: (BomLineInput & { unitCostAvg: string, extCost: string })[]
}

export interface PriceListRowData {
  id: number
  item: string
  supplierNameRaw: string
  vendorLifnr: string | null
  effectiveDate: string | null
  currency: string | null
  priceUnit: number | null
  price: string | null
  remarkRaw: string | null
  remarkQuality: RemarkQuality
  isPendingReply: boolean
  sourceFile: string
  sourceSheet: string
  sourceRow: number
}

export interface IssueData {
  type: string
  item: string | null
  vendor: string | null
  message: string
  sourceFile: string | null
  sourceRow: number | null
}

export interface LegacyData {
  runId: number
  runFinishedAt: string | null
  sapCostingDate: string
  materials: Map<string, { description: string, uom: string, type: string }>
  vendors: Map<string, { name: string, knownInSap: boolean }>
  bom: Map<string, BomLineInput[]>
  oldBoms: Map<string, OldBomData>
  sapTotals: Map<string, string>
  sapLines: Map<string, { position: string, component: string, unitCost: string, value: string }[]>
  conditions: ConditionRow[]
  fxRates: FxRateInput[]
  priceListRows: PriceListRowData[]
  issues: IssueData[]
  /** Results computed from this data once (e.g. the FY2025 and current costings), per product. */
  memo: Map<string, unknown>
}

/** A submission as the procurement page needs it: no user ids, no emails. */
export interface SubmissionData {
  id: string
  supplierLifnr: string
  item: string
  effectiveDate: string
  currency: string
  price: string
  priceUnit: number
  status: 'approved' | 'pending'
  reason: string
  reasonQuality: RemarkQuality
  submittedAt: string
  reviewedAt: string | null
  approvedByName: string | null
}

export class NoImportError extends Error {
  override name = 'NoImportError'
}

// One cache per database object (tests use several databases in one process).
const caches = new WeakMap<Db, { runId: number, data: Promise<LegacyData> }>()

/** The legacy data of the latest successful import, from memory when that import was already loaded. */
export async function loadLegacyData(db: Db): Promise<LegacyData> {
  const [run] = await db.select({ id: importRuns.id }).from(importRuns)
    .where(eq(importRuns.status, 'succeeded')).orderBy(desc(importRuns.id)).limit(1)
  if (!run) throw new NoImportError('No import has run yet: run `npm run import` first.')
  const cached = caches.get(db)
  if (cached && cached.runId === run.id) return cached.data
  const data = readLegacyData(db, run.id)
  caches.set(db, { runId: run.id, data })
  data.catch(() => caches.delete(db)) // a failed load is retried on the next request
  return data
}

/** Forget the cached data (tests; the run-id check makes this unnecessary in normal use). */
export function clearLegacyCache(db: Db): void {
  caches.delete(db)
}

async function readLegacyData(db: Db, runId: number): Promise<LegacyData> {
  const [run] = await db.select({ finishedAt: importRuns.finishedAt }).from(importRuns).where(eq(importRuns.id, runId))
  const [mat, ven, bom, oldH, oldL, sapT, sapL, cond, fx, plr, iss] = await Promise.all([
    db.select().from(materials),
    db.select({ lifnr: vendors.lifnr, name: vendors.name, knownInSap: vendors.knownInSap }).from(vendors),
    db.select({ product: bomLines.product, position: bomLines.position, component: bomLines.component, qty: bomLines.qty, uom: bomLines.uom })
      .from(bomLines).orderBy(asc(bomLines.product), asc(bomLines.position)),
    db.select().from(oldBomHeaders),
    db.select().from(oldBomLines).orderBy(asc(oldBomLines.product), asc(oldBomLines.position)),
    db.select().from(sapCostedTotals),
    db.select().from(sapCostedLines).orderBy(asc(sapCostedLines.product), asc(sapCostedLines.position)),
    db.select().from(priceConditions).orderBy(asc(priceConditions.id)),
    db.select().from(fxRates).where(and(eq(fxRates.toCurrency, 'MYR'), eq(fxRates.rateType, 'M'))),
    db.select().from(priceListRows).orderBy(asc(priceListRows.id)),
    db.select().from(importIssues).where(eq(importIssues.runId, runId)).orderBy(asc(importIssues.id)),
  ])

  const group = <T, V>(rows: T[], key: (r: T) => string, map: (r: T) => V) => {
    const m = new Map<string, V[]>()
    for (const r of rows) {
      const k = key(r)
      const list = m.get(k)
      if (list) list.push(map(r))
      else m.set(k, [map(r)])
    }
    return m
  }
  const oldLinesBy = group(oldL, r => r.product, r => ({ position: r.position, component: r.component, qty: r.qty, uom: r.uom, unitCostAvg: r.unitCostAvg, extCost: r.extCost }))
  const sapCostingDate = sapT.find(t => t.costingDate)?.costingDate
  if (!sapCostingDate) throw new NoImportError('The import has no SAP costing date.')

  return {
    runId,
    runFinishedAt: run?.finishedAt ? run.finishedAt.toISOString() : null,
    sapCostingDate,
    materials: new Map(mat.map(m => [m.matnr, { description: m.description, uom: m.uom, type: m.type }])),
    vendors: new Map(ven.map(v => [v.lifnr, { name: v.name, knownInSap: v.knownInSap }])),
    bom: group(bom, r => r.product, r => ({ position: r.position, component: r.component, qty: r.qty, uom: r.uom })),
    oldBoms: new Map(oldH.map(h => [h.product, {
      fiscalYear: h.fiscalYear,
      costingDate: h.costingDate,
      totalMaterialCost: h.totalMaterialCost,
      sourceFile: h.sourceFile,
      lines: oldLinesBy.get(h.product) ?? [],
    }])),
    sapTotals: new Map(sapT.map(t => [t.product, t.materialCost])),
    sapLines: group(sapL, r => r.product, r => ({ position: r.position, component: r.component, unitCost: r.unitCost, value: r.value })),
    conditions: cond.map(c => ({
      id: c.id,
      vendor: c.vendor,
      material: c.material,
      validFrom: c.validFrom,
      validTo: c.validTo,
      currency: c.currency,
      priceUnit: c.priceUnit,
      price: c.fullPrice,
      sourceFile: c.sourceFile,
      sourceLine: c.sourceLine,
    })),
    fxRates: fx.map(r => ({ fromCurrency: r.fromCurrency, validFrom: r.validFrom, rate: r.rate })),
    priceListRows: plr.map(r => ({
      id: r.id,
      item: r.item,
      supplierNameRaw: r.supplierNameRaw,
      vendorLifnr: r.vendorLifnr,
      effectiveDate: r.effectiveDate,
      currency: r.currency,
      priceUnit: r.priceUnit,
      price: r.price,
      remarkRaw: r.remarkRaw,
      remarkQuality: r.remarkQuality,
      isPendingReply: r.isPendingReply,
      sourceFile: r.sourceFile,
      sourceSheet: r.sourceSheet,
      sourceRow: r.sourceRow,
    })),
    issues: iss.map(i => ({ type: i.type, item: i.item, vendor: i.vendor, message: i.message, sourceFile: i.sourceFile, sourceRow: i.sourceRow })),
    memo: new Map(),
  }
}

const reviewer = alias(users, 'reviewer')

/** Approved submissions, plus pending ones when asked, for the given items. Read on every request. */
export async function loadSubmissions(db: Db, items: string[], includePending: boolean): Promise<SubmissionData[]> {
  if (items.length === 0) return []
  const statuses: ('approved' | 'pending')[] = includePending ? ['approved', 'pending'] : ['approved']
  const rows = await db.select({
    id: submissions.id,
    supplierLifnr: submissions.supplierLifnr,
    item: submissions.item,
    effectiveDate: submissions.effectiveDate,
    currency: submissions.currency,
    price: submissions.price,
    priceUnit: submissions.priceUnit,
    status: submissions.status,
    reason: submissions.reason,
    reasonQuality: submissions.reasonQuality,
    submittedAt: submissions.submittedAt,
    reviewedAt: submissions.reviewedAt,
    approvedByName: reviewer.displayName,
  }).from(submissions)
    .leftJoin(reviewer, eq(reviewer.id, submissions.reviewedBy))
    .where(and(inArray(submissions.item, items), inArray(submissions.status, statuses)))
    .orderBy(asc(submissions.submittedAt), asc(submissions.id))
  return rows.map(r => ({
    ...r,
    status: r.status as 'approved' | 'pending',
    submittedAt: r.submittedAt.toISOString(),
    reviewedAt: r.reviewedAt ? r.reviewedAt.toISOString() : null,
    approvedByName: r.status === 'approved' ? r.approvedByName : null,
  }))
}
