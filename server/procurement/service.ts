// The procurement page's server side: loads the data (data.ts), runs the pure costings, comparisons
// and evidence pack, and shapes the JSON the page gets. No AI here: every number comes from code.
import { compareCostings } from '../costing/compare'
import { Dec } from '../costing/decimal'
import type { Db } from '../db/types'
import { formatDate } from '../../shared/time'
import { COMPARISON_LABELS, rowSourceLabel, type ComparisonKind } from '../../shared/procurement'
import { isSupplierFact, type SupplierFact } from '../../shared/evidence'
import type { ComparisonView, CostingView, DataWarning, ProductComparisonResponse, ProductListRow, ProductsResponse } from '../../shared/procurement-api'
import { currentCosting, fy2025Costing, submissionsCosting, type CostingResult } from './costings'
import { loadLegacyData, loadSubmissions, type LegacyData, type SubmissionData } from './data'
import { buildEvidencePack } from './evidence'

export const COSTING_LABELS = {
  fy2025: 'FY2025',
  current: 'Current SAP',
  submissions: 'With approved submissions',
} as const

/** FY2025 and current costings do not depend on submissions: computed once per import run. */
function baseline(data: LegacyData, product: string): { fy2025: CostingResult, current: CostingResult } {
  const key = `baseline:${product}`
  let b = data.memo.get(key) as { fy2025: CostingResult, current: CostingResult } | undefined
  if (!b) {
    b = { fy2025: fy2025Costing(data, product), current: currentCosting(data, product) }
    data.memo.set(key, b)
  }
  return b
}

/** Products that have a BOM, with FY2025 and current material cost, largest % change first. */
export function productList(data: LegacyData): ProductListRow[] {
  const rows = [...data.bom.keys()].sort().map((code) => {
    const { fy2025, current } = baseline(data, code)
    const a = fy2025.costing?.materialCost ?? null
    const b = current.costing?.materialCost ?? null
    const change = a && b ? b.minus(a) : null
    return {
      code,
      description: data.materials.get(code)?.description ?? null,
      fy2025: a?.toFixed(4) ?? null,
      current: b?.toFixed(4) ?? null,
      change: change?.toFixed(4) ?? null,
      changePct: change && a && !a.isZero() ? change.div(a).mul(100).toDecimalPlaces(2, Dec.ROUND_HALF_UP).toFixed(2) : null,
      checksPassed: Boolean(fy2025.check?.passed && current.check?.passed),
    }
  })
  const pct = (r: ProductListRow) => (r.changePct === null ? -Infinity : Number(r.changePct))
  return rows.sort((x, y) => pct(y) - pct(x) || x.code.localeCompare(y.code))
}

export async function listProducts(db: Db): Promise<ProductsResponse> {
  const data = await loadLegacyData(db)
  return { importRunId: data.runId, products: productList(data) }
}

export function productExists(data: LegacyData, code: string): boolean {
  return data.bom.has(code)
}

function costingView(r: CostingResult, data: LegacyData): CostingView {
  return {
    key: r.key,
    label: COSTING_LABELS[r.key],
    costingDate: r.costingDate,
    materialCost: r.costing?.materialCost.toFixed(4) ?? null,
    error: r.error,
    fx: r.costing?.ratesUsed.filter(x => x.currency !== 'MYR').map(x => ({ currency: x.currency, rate: x.rate.toFixed(), validFrom: x.validFrom })) ?? [],
    fxNote: r.fxNote,
    check: r.check,
    submissionsUsed: r.submissionsUsed.map(s => ({ id: s.id, item: s.item, supplierName: data.vendors.get(s.vendor)?.name ?? s.vendor, status: s.status })),
    notApprovedCount: r.submissionsUsed.filter(s => s.status === 'pending').length,
  }
}

function comparisonView(kind: ComparisonKind, product: string, data: LegacyData, oldR: CostingResult, newR: CostingResult, subs: SubmissionData[]): ComparisonView {
  if (!oldR.costing || !newR.costing) {
    return { kind, label: COMPARISON_LABELS[kind], error: oldR.error ?? newR.error ?? 'costing not available', evidence: null, evidenceHash: null, unchangedLines: [] }
  }
  const comparison = compareCostings(oldR.costing, newR.costing)
  const { pack, evidence_hash } = buildEvidencePack({
    kind,
    product,
    oldName: COSTING_LABELS[oldR.key],
    newName: COSTING_LABELS[newR.key],
    oldCosting: oldR.costing,
    newCosting: newR.costing,
    comparison,
    data,
    submissions: kind === 'current_to_submissions' ? subs : [],
  })
  const changed = new Set(pack.lines.map(l => l.line))
  return {
    kind,
    label: COMPARISON_LABELS[kind],
    error: null,
    evidence: pack,
    evidenceHash: evidence_hash,
    unchangedLines: comparison.lines.filter(l => !changed.has(l.position)).map(l => ({
      line: l.position,
      item: l.component,
      itemDescription: data.materials.get(l.component)?.description ?? null,
      qty: l.newQty.toFixed(),
      unitCost: (l.newUnitCost ?? l.oldUnitCost)!.toFixed(5),
      value: l.newValue.toFixed(4),
    })),
  }
}

export interface ComparisonOptions {
  date: string
  includePending: boolean
  today: string
}

/** Everything the product page shows. `subs` = approved (+ pending) submissions for its items. */
export function buildProductComparison(data: LegacyData, product: string, subs: SubmissionData[], opts: ComparisonOptions): ProductComparisonResponse {
  const { fy2025, current } = baseline(data, product)
  const withSubs = submissionsCosting(data, product, opts.date, subs)
  const comparisons = {
    fy2025_to_current: comparisonView('fy2025_to_current', product, data, fy2025, current, subs),
    current_to_submissions: comparisonView('current_to_submissions', product, data, current, withSubs, subs),
  }
  return {
    importRunId: data.runId,
    product: { code: product, description: data.materials.get(product)?.description ?? null },
    date: opts.date,
    today: opts.today,
    includePending: opts.includePending,
    costings: { fy2025: costingView(fy2025, data), current: costingView(current, data), submissions: costingView(withSubs, data) },
    comparisons,
    warnings: dataWarnings(data, product, [fy2025, current, withSubs], comparisons),
  }
}

export async function productComparison(db: Db, product: string, opts: ComparisonOptions): Promise<ProductComparisonResponse | null> {
  const data = await loadLegacyData(db)
  if (!productExists(data, product)) return null
  const items = [...new Set((data.bom.get(product) ?? []).map(l => l.component))]
  const subs = await loadSubmissions(db, items, opts.includePending)
  return buildProductComparison(data, product, subs, opts)
}

/**
 * The "Data warnings" panel: failed reproduction checks, costing errors, and what the import and
 * the evidence pack flagged for this product's items. Nothing is hidden.
 */
export function dataWarnings(data: LegacyData, product: string, costings: CostingResult[], comparisons: Record<ComparisonKind, ComparisonView>): DataWarning[] {
  const out: DataWarning[] = []
  const push = (w: Omit<DataWarning, 'costing' | 'comparison'> & Partial<Pick<DataWarning, 'costing' | 'comparison'>>) => out.push({ costing: null, comparison: null, ...w })
  const items = new Set((data.bom.get(product) ?? []).map(l => l.component))
  const label = (r: CostingResult) => COSTING_LABELS[r.key]

  for (const r of costings) {
    if (r.error) push({ kind: 'costing_error', severity: 'error', message: `${label(r)} costing could not be calculated: ${r.error}`, item: null, source: null, costing: r.key })
    if (r.check && !r.check.passed) {
      const detail = r.check.lineMismatches.length ? ` Lines: ${r.check.lineMismatches.join('; ')}` : ''
      push({ kind: 'reproduction_failed', severity: 'error', message: `${label(r)} costing does not reproduce ${r.check.against}: expected ${r.check.expected}, calculated ${r.check.actual ?? 'nothing'}.${detail}`, item: null, source: null, costing: r.key })
    }
    if (r.fxNote) push({ kind: 'fx_not_current', severity: 'info', message: `${label(r)} on ${formatDate(r.costingDate)}: ${r.fxNote}.`, item: null, source: null, costing: r.key })
    const pending = r.submissionsUsed.filter(s => s.status === 'pending').length
    if (pending) push({ kind: 'not_approved_included', severity: 'warning', message: `${label(r)} includes ${pending} pending ${pending === 1 ? 'price' : 'prices'} that are NOT approved (what-if only).`, item: null, source: null, costing: r.key })
  }

  const seenUnknown = new Set<string>()
  for (const r of data.priceListRows) {
    if (!items.has(r.item)) continue
    const where = rowSourceLabel(r.sourceFile, r.sourceSheet, r.sourceRow)
    if (!r.vendorLifnr) {
      const k = `${r.item}|${r.supplierNameRaw}`
      if (seenUnknown.has(k)) continue
      seenUnknown.add(k)
      push({ kind: 'unknown_supplier', severity: 'warning', message: `Item ${r.item}: quote from "${r.supplierNameRaw}", a supplier SAP does not know${r.effectiveDate ? ` (effective ${formatDate(r.effectiveDate)})` : ''}.`, item: r.item, source: where })
    }
    else if (r.isPendingReply) {
      push({ kind: 'pending_reply', severity: 'info', message: `Item ${r.item}: no reply yet from ${data.vendors.get(r.vendorLifnr)?.name ?? r.supplierNameRaw}${r.effectiveDate ? ` for the quote effective ${formatDate(r.effectiveDate)}` : ''}.`, item: r.item, source: where })
    }
  }
  for (const i of data.issues) {
    if (!i.item || !items.has(i.item)) continue
    if (i.type !== 'excel_sap_price_mismatch' && i.type !== 'excel_change_not_in_sap') continue
    const row = data.priceListRows.find(r => r.sourceFile === i.sourceFile && r.sourceRow === i.sourceRow)
    push({ kind: 'excel_sap_mismatch', severity: 'warning', message: `Item ${i.item}: ${i.message}`, item: i.item, source: i.sourceFile ? rowSourceLabel(i.sourceFile, row?.sourceSheet ?? null, i.sourceRow) : null })
  }

  const seenFact = new Set<string>()
  const conflicts = new Map<string, Map<string, Dec>>() // item -> supplier -> net MYR price effect
  const multi = new Map<string, { f: SupplierFact, dates: Set<string> }>() // item|supplier -> change dates
  for (const c of Object.values(comparisons)) {
    if (!c.evidence) continue
    for (const l of c.evidence.lines) {
      if (!l.explained) push({ kind: 'unexplained_line', severity: 'warning', message: `${c.label}: item ${l.item}${l.item_description ? ` ${l.item_description}` : ''} changed by ${signed(l.contribution)} MYR with no usable supplier reason.`, item: l.item, source: null, comparison: c.kind })
    }
    for (const f of c.evidence.facts) {
      if (!isSupplierFact(f)) continue
      const key = `${f.item}|${f.supplier_code}|${f.effective_date}|${f.new_price}`
      if (seenFact.has(key)) continue
      seenFact.add(key)
      if (f.flags.includes('remark_contradicts_change')) push(factWarning('remark_contradicts_change', 'warning', f, `remark ${quote(f.reason_text)} does not fit the price going ${f.direction}`))
      if (f.flags.includes('conflicting_remarks')) {
        const m = conflicts.get(f.item) ?? new Map<string, Dec>()
        m.set(f.supplier_name, (m.get(f.supplier_name) ?? new Dec(0)).add(f.myr_effect))
        conflicts.set(f.item, m)
      }
      if (f.flags.includes('two_changes_in_one_year') && f.effective_date) {
        const k = `${f.item}|${f.supplier_code}`
        const e = multi.get(k) ?? { f, dates: new Set<string>() }
        e.dates.add(f.effective_date)
        multi.set(k, e)
      }
    }
  }
  for (const [item, m] of conflicts) {
    const who = [...m].map(([name, e]) => `${name} ${e.isNegative() ? 'down' : 'up'}`).join(', ')
    push({ kind: 'conflicting_remarks', severity: 'info', message: `Item ${item}: suppliers moved in opposite directions in the same period (${who}).`, item, source: null })
  }
  for (const { f, dates } of multi.values()) {
    const list = [...dates].sort().map(d => formatDate(d)).join(', ')
    push({ kind: 'two_changes_in_one_year', severity: 'info', message: `Item ${f.item}, ${f.supplier_name}: ${dates.size} price changes (${list}).`, item: f.item, source: null })
  }
  const rank = { error: 0, warning: 1, info: 2 }
  return out.sort((a, b) => rank[a.severity] - rank[b.severity])
}

function factWarning(kind: DataWarning['kind'], severity: DataWarning['severity'], f: SupplierFact, what: string): Omit<DataWarning, 'costing' | 'comparison'> {
  return {
    kind,
    severity,
    message: `Item ${f.item}, ${f.supplier_name}, ${f.effective_date ? formatDate(f.effective_date) : ''}: ${what}.`,
    item: f.item,
    source: f.source?.type === 'price_list_row' ? rowSourceLabel(f.source.file, f.source.sheet, f.source.row) : null,
  }
}

const quote = (s: string | null) => (s === null ? '(none)' : `"${s}"`)
const signed = (v: string) => (new Dec(v).isPositive() && !new Dec(v).isZero() ? `+${v}` : v)

