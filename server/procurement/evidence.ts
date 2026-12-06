// The evidence pack: for one product and one comparison, the FACTS that explain its cost change.
// PURE: no database, no clock. This is the only thing the AI explanation will ever be given, so:
//
//  - Every number is calculated here by code (from compareCostings). The AI never calculates.
//  - Every fact has a stable id (E1, E2, ...), so the AI can cite it and code can check the citation.
//    Same input, same ids, same evidence_hash (sha256 of the canonical JSON).
//  - Supplier remarks are copied EXACTLY as typed (reason_text), as a plain string field. They are
//    untrusted data: never edited, never joined into instructions.
//  - Data minimisation: no user ids, no emails, no contact details. A person appears only as the
//    display name of the item manager who approved a submission ("approved_by").
//
// FACTS
// -----
// For every line whose cost changed:
//  - supplier_price_change: one per PRICE STEP of a supplier whose price moved. A supplier that
//    changed twice in the period (January and September) gives two facts, each with the remark of
//    the row where that price starts. MYR effect of a step = new qty x (new p/per - old p/per) x old
//    rate / n suppliers; the steps of a supplier add up exactly to its price effect in compare.ts.
//  - supplier_added / supplier_removed: a vendor that joined or left the line (its share of the
//    supplier-mix effect; the last one takes the remainder so they add up to the mix effect).
//  - fx: one per currency on the line: old and new TCURR rate and the MYR effect. A computed fact.
//  - bom_quantity: the BOM quantity changed (a computed fact).
// What is left of a line's contribution is SAP's rounding (unit cost 5 decimals, value 4): it is
// shown as rounding_effect on the line, not as a fact. So for every line:
//     sum(myr_effect of its facts) + rounding_effect = contribution, exactly.
//
// A line is "explained" when at least one of its supplier facts has an ok reason; a line moved only
// by computed facts (FX, quantity) is explained by them. Otherwise the code marks it unexplained.
import { createHash } from 'node:crypto'
import type { BomCosting } from '../costing/cost-bom'
import { compareCostings, EFFECT_DECIMALS, type CostingComparison, type LineComparison, type SupplierEffect } from '../costing/compare'
import { Dec, ZERO, sum } from '../costing/decimal'
import { latestPrice, type SapConditionInput } from '../pricing/latest-price'
import { classifyRemark, remarkContradiction, type RemarkQuality } from '../../shared/remarks'
import { COMPARISON_LABELS, type ComparisonKind, type FactFlag } from '../../shared/procurement'
import type { LatestPrice } from '../../shared/pricing'
import { isSupplierFact, type ComputedFact, type CostingSummary, type EvidenceLine, type EvidencePack, type Fact, type FactSource, type SupplierFact } from '../../shared/evidence'
import { conditionInputs, submissionInputs } from './costings'
import type { ConditionRow, LegacyData, PriceListRowData, SubmissionData } from './data'
export type { EvidencePack, Fact } from '../../shared/evidence'

export const EVIDENCE_VERSION = 1

export interface EvidenceResult {
  pack: EvidencePack
  evidence_hash: string
}

export interface EvidenceInput {
  kind: ComparisonKind
  product: string
  oldName: string
  newName: string
  oldCosting: BomCosting
  newCosting: BomCosting
  comparison?: CostingComparison // computed when not given
  data: Pick<LegacyData, 'materials' | 'vendors' | 'conditions' | 'priceListRows' | 'issues'>
  /** The submissions the new costing was built with (empty for FY2025 -> current). */
  submissions: SubmissionData[]
}

const s6 = (d: Dec) => d.toFixed(EFFECT_DECIMALS)
const plain = (d: Dec) => d.toFixed()
const r6 = (d: Dec) => d.toDecimalPlaces(EFFECT_DECIMALS, Dec.ROUND_HALF_UP)
const perUnit = (p: { price: string | Dec, priceUnit: number }) => new Dec(p.price).div(p.priceUnit)

// ---- canonical JSON and hash ------------------------------------------------------------------

/** JSON with object keys sorted at every level, so equal content gives equal text. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  const obj = value as Record<string, unknown>
  return `{${Object.keys(obj).filter(k => obj[k] !== undefined).sort().map(k => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`
}

export function evidenceHash(pack: EvidencePack): string {
  return createHash('sha256').update(canonicalJson(pack)).digest('hex')
}

// ---- price steps ----------------------------------------------------------------------------

interface PriceStep {
  from: LatestPrice
  to: LatestPrice
}

/**
 * The steps by which a vendor's price for an item went from its price in the old costing to its
 * price in the new one: the price in force (latestPrice) is evaluated at every date in between where
 * a SAP condition or a submission starts, and each change is a step.
 */
export function priceSteps(
  item: string, vendor: string, fromDate: string, toDate: string,
  conditions: SapConditionInput[], subs: SubmissionData[],
): PriceStep[] {
  const inputs = submissionInputs(subs.filter(s => s.item === item && s.supplierLifnr === vendor))
  const start = latestPrice(item, vendor, fromDate, conditions, [])
  if (!start) return []
  if (toDate < fromDate) {
    // Looking back in time (a date before SAP's costing date): one step, old -> price on that date.
    const end = latestPrice(item, vendor, toDate, conditions, inputs)
    return end && (end.currency !== start.currency || !perUnit(end).eq(perUnit(start))) ? [{ from: start, to: end }] : []
  }
  const dates = new Set<string>()
  for (const c of conditions) if (c.vendor === vendor && c.material === item && c.validFrom > fromDate && c.validFrom <= toDate) dates.add(c.validFrom)
  // A submission effective on or before the old date still replaces the old SAP price from that date on.
  for (const s of inputs) if (s.effectiveDate <= toDate) dates.add(s.effectiveDate > fromDate ? s.effectiveDate : fromDate)
  dates.add(toDate)
  const steps: PriceStep[] = []
  let prev = start
  for (const d of [...dates].sort()) {
    const cur = latestPrice(item, vendor, d, conditions, inputs)
    if (!cur) continue
    if (cur.currency !== prev.currency || !perUnit(cur).eq(perUnit(prev))) steps.push({ from: prev, to: cur })
    prev = cur
  }
  return steps
}

// ---- sources and flags ------------------------------------------------------------------------

interface Ctx {
  input: EvidenceInput
  conditionsById: Map<string, ConditionRow>
  subsById: Map<string, SubmissionData>
  rowsByItemVendorDate: Map<string, PriceListRowData>
  rowsByFileRow: Map<string, PriceListRowData>
  fromDate: string
  toDate: string
}

function sourceOf(ctx: Ctx, item: string, vendor: string, p: LatestPrice): { source: FactSource | null, reason: string | null, quality: RemarkQuality, notApproved: boolean } {
  if (p.source === 'submission') {
    const s = ctx.subsById.get(p.ref)
    if (!s) return { source: null, reason: null, quality: 'blank', notApproved: false }
    return {
      source: {
        type: 'submission',
        submission_id: s.id,
        supplier: ctx.input.data.vendors.get(s.supplierLifnr)?.name ?? s.supplierLifnr,
        submitted_date: s.submittedAt.slice(0, 10),
        effective_date: s.effectiveDate,
        approved_by: s.approvedByName,
        status: s.status,
      },
      reason: s.reason,
      quality: s.reasonQuality,
      notApproved: s.status === 'pending',
    }
  }
  // A SAP price: the reason is the remark on the price-list row where that price starts.
  const row = ctx.rowsByItemVendorDate.get(`${item}|${vendor}|${p.validSince}`)
  if (row) return { source: { type: 'price_list_row', file: row.sourceFile, sheet: row.sourceSheet, row: row.sourceRow }, reason: row.remarkRaw, quality: row.remarkQuality, notApproved: false }
  const c = ctx.conditionsById.get(p.ref)
  return { source: c ? { type: 'sap_condition', file: c.sourceFile, line: c.sourceLine } : null, reason: null, quality: classifyRemark(null), notApproved: false }
}

/** Excel/SAP disagreements reported by the import for this vendor and item within the period. */
function hasExcelSapMismatch(ctx: Ctx, item: string, vendor: string): boolean {
  return ctx.input.data.issues.some((i) => {
    if (i.item !== item || i.vendor !== vendor) return false
    if (i.type !== 'excel_sap_price_mismatch' && i.type !== 'excel_change_not_in_sap') return false
    const row = ctx.rowsByFileRow.get(`${i.sourceFile}|${i.sourceRow}`)
    return !row?.effectiveDate || (row.effectiveDate > ctx.fromDate && row.effectiveDate <= ctx.toDate)
  })
}

function hasPendingReply(ctx: Ctx, item: string, vendor: string): boolean {
  return ctx.input.data.priceListRows.some(r => r.isPendingReply && r.item === item && r.vendorLifnr === vendor && (!r.effectiveDate || r.effectiveDate > ctx.fromDate))
}

// ---- build ------------------------------------------------------------------------------------

type Draft = Omit<SupplierFact, 'id'> | Omit<ComputedFact, 'id'>

export function buildEvidencePack(input: EvidenceInput): EvidenceResult {
  const comparison = input.comparison ?? compareCostings(input.oldCosting, input.newCosting)
  const { data } = input
  const conditions = conditionInputs(data.conditions)
  const rowsByItemVendorDate = new Map<string, PriceListRowData>()
  const rowsByFileRow = new Map<string, PriceListRowData>()
  for (const r of data.priceListRows) {
    rowsByFileRow.set(`${r.sourceFile}|${r.sourceRow}`, r)
    if (r.vendorLifnr && r.effectiveDate && !r.isPendingReply) {
      const k = `${r.item}|${r.vendorLifnr}|${r.effectiveDate}`
      if (!rowsByItemVendorDate.has(k)) rowsByItemVendorDate.set(k, r) // first row (lowest id) wins
    }
  }
  const ctx: Ctx = {
    input,
    conditionsById: new Map(data.conditions.map(c => [String(c.id), c])),
    subsById: new Map(input.submissions.map(s => [s.id, s])),
    rowsByItemVendorDate,
    rowsByFileRow,
    fromDate: comparison.oldCostingDate,
    toDate: comparison.newCostingDate,
  }

  const changed = comparison.lines.filter(l => !l.contribution.isZero() || !l.delta.isZero())
  const drafts: { line: LineComparison, facts: Draft[] }[] = changed.map(l => ({ line: l, facts: lineFacts(ctx, l, conditions) }))

  let n = 0
  const facts: Fact[] = []
  const lines: EvidenceLine[] = drafts.map(({ line: l, facts: fs }) => {
    const ids: string[] = []
    for (const f of fs) {
      const id = `E${++n}`
      ids.push(id)
      facts.push({ id, ...f } as Fact)
    }
    const supplierFacts = fs.filter((f): f is Omit<SupplierFact, 'id'> => f.kind !== 'fx' && f.kind !== 'bom_quantity')
    const explained = supplierFacts.length > 0 ? supplierFacts.some(f => f.reason_quality === 'ok') : fs.length > 0
    return {
      line: l.position,
      item: l.component,
      item_description: data.materials.get(l.component)?.description ?? null,
      old_qty: plain(l.oldQty),
      new_qty: plain(l.newQty),
      old_unit_cost: l.oldUnitCost ? l.oldUnitCost.toFixed(5) : null,
      new_unit_cost: l.newUnitCost ? l.newUnitCost.toFixed(5) : null,
      delta: l.delta.toFixed(5),
      contribution: l.contribution.toFixed(4),
      share: l.share ? s6(l.share) : null,
      direction: l.direction,
      price_effect: s6(l.priceEffect),
      fx_effect: s6(l.fxEffect),
      mix_effect: s6(l.mixEffect),
      quantity_effect: s6(l.quantityEffect),
      rounding_effect: s6(l.roundingEffect),
      fact_ids: ids,
      explained,
    }
  })

  const summary = (name: string, c: BomCosting): CostingSummary => ({
    name,
    costing_date: c.costingDate,
    material_cost: c.materialCost.toFixed(4),
    fx: c.ratesUsed.filter(r => r.currency !== 'MYR').map(r => ({ currency: r.currency, rate: plain(r.rate), valid_from: r.validFrom })),
  })

  const pack: EvidencePack = {
    version: EVIDENCE_VERSION,
    product: { code: input.product, description: data.materials.get(input.product)?.description ?? null },
    comparison: {
      kind: input.kind,
      label: COMPARISON_LABELS[input.kind],
      old: summary(input.oldName, input.oldCosting),
      new: summary(input.newName, input.newCosting),
      total_change: comparison.totalChange.toFixed(4),
      percent_change: comparison.percentChange ? comparison.percentChange.toFixed(2) : null,
      totals: {
        price_effect: s6(comparison.totals.priceEffect),
        fx_effect: s6(comparison.totals.fxEffect),
        mix_effect: s6(comparison.totals.mixEffect),
        quantity_effect: s6(comparison.totals.quantityEffect),
        rounding_effect: s6(comparison.totals.roundingEffect),
      },
      includes_not_approved: facts.some(f => isSupplierFact(f) && f.not_approved),
    },
    lines,
    unchanged_line_count: comparison.lines.length - changed.length,
    facts,
  }
  return { pack, evidence_hash: evidenceHash(pack) }
}

function lineFacts(ctx: Ctx, l: LineComparison, conditions: SapConditionInput[]): Draft[] {
  const { data } = ctx.input
  const description = data.materials.get(l.component)?.description ?? null
  const vendorName = (v: string) => data.vendors.get(v)?.name ?? v
  const unknown = (v: string) => !data.vendors.get(v)?.knownInSap
  const out: Omit<SupplierFact, 'id'>[] = []

  // Supplier price steps.
  for (const s of l.suppliers.filter(x => x.status === 'changed')) {
    out.push(...stepFacts(ctx, l, s, conditions, description, vendorName(s.vendor), unknown(s.vendor)))
  }

  // Suppliers added or removed: their share of the mix effect.
  const mixers = l.suppliers.filter(x => x.status === 'added' || x.status === 'removed')
  if (mixers.length > 0 && l.oldUnitCost && l.newUnitCost) {
    const nO = l.suppliers.filter(x => x.old).length
    const nN = l.suppliers.filter(x => x.new).length
    let allocated = ZERO
    mixers.forEach((s, i) => {
      const last = i === mixers.length - 1
      const raw = s.status === 'added' ? l.newQty.mul(s.new!.myrPerUnit).div(nN) : l.newQty.mul(s.old!.myrPerUnit).div(nO).neg()
      const effect = last ? l.mixEffect.minus(allocated) : r6(raw)
      allocated = allocated.add(effect)
      out.push(mixFact(ctx, l, s, description, vendorName(s.vendor), unknown(s.vendor), effect, conditions))
    })
  }

  // Different suppliers of the same item whose prices moved in opposite directions overall.
  const net = l.suppliers.filter(x => x.status === 'changed' && !x.priceEffect.isZero()).map(x => x.priceEffect.isPositive())
  if (net.includes(true) && net.includes(false)) {
    for (const f of out) if (f.kind === 'supplier_price_change') f.flags.push('conflicting_remarks')
  }
  for (const f of out) f.flags = [...new Set(f.flags)].sort() as FactFlag[]

  const computed: Omit<ComputedFact, 'id'>[] = []
  for (const fx of l.fxEffects) {
    if (fx.effect.isZero()) continue
    const oldRate = l.suppliers.find(s => s.old?.currency === fx.currency)?.old?.rateValidFrom ?? null
    const newRate = l.suppliers.find(s => s.new?.currency === fx.currency)?.new?.rateValidFrom ?? null
    computed.push({
      kind: 'fx',
      line: l.position,
      item: l.component,
      item_description: description,
      currency: fx.currency,
      old_rate: plain(fx.oldRate),
      new_rate: plain(fx.newRate),
      old_qty: null,
      new_qty: null,
      myr_effect: s6(fx.effect),
      computed: true,
      source: { type: 'tcurr', file: 'exports/SE16_TCURR.txt', rate_type: 'M', old_valid_from: oldRate, new_valid_from: newRate },
    })
  }
  if (!l.quantityEffect.isZero()) {
    computed.push({
      kind: 'bom_quantity',
      line: l.position,
      item: l.component,
      item_description: description,
      currency: null,
      old_rate: null,
      new_rate: null,
      old_qty: plain(l.oldQty),
      new_qty: plain(l.newQty),
      myr_effect: s6(l.quantityEffect),
      computed: true,
      source: { type: 'bom', old: l.oldUnitCost ? 'old BOM' : '(not in the old BOM)', new: l.newUnitCost ? 'current BOM (SAP_EXPORT_BOM)' : '(not in the current BOM)' },
    })
  }
  return [...out, ...computed]
}

function stepFacts(
  ctx: Ctx, l: LineComparison, s: SupplierEffect, conditions: SapConditionInput[],
  description: string | null, supplierName: string, unknownSupplier: boolean,
): Omit<SupplierFact, 'id'>[] {
  const old = s.old!
  const nw = s.new!
  const nN = l.suppliers.filter(x => x.new).length
  let steps = priceSteps(l.component, s.vendor, ctx.fromDate, ctx.toDate, conditions, ctx.input.submissions)
  // The steps must lead from the old price to the new one in one currency; otherwise one step old -> new.
  const consistent = steps.length > 0
    && steps.every(st => st.from.currency === old.currency && st.to.currency === old.currency)
    && perUnit(steps[0]!.from).eq(perUnit(old)) && perUnit(steps.at(-1)!.to).eq(perUnit(nw))
  if (!consistent) {
    const end = latestPrice(l.component, s.vendor, ctx.toDate, conditions, submissionInputs(ctx.input.submissions.filter(x => x.item === l.component && x.supplierLifnr === s.vendor)))
    const from: LatestPrice = { price: plain(old.price), currency: old.currency, priceUnit: old.priceUnit, validSince: ctx.fromDate, source: 'sap_condition', ref: '' }
    steps = [{ from, to: end ?? { price: plain(nw.price), currency: nw.currency, priceUnit: nw.priceUnit, validSince: ctx.toDate, source: 'sap_condition', ref: '' } }]
  }
  const years = steps.map(st => st.to.validSince.slice(0, 4))
  const twoInOneYear = years.some((y, i) => years.indexOf(y) !== i)
  const excel = hasExcelSapMismatch(ctx, l.component, s.vendor)
  const pending = hasPendingReply(ctx, l.component, s.vendor)

  let allocated = ZERO
  return steps.map((st, i) => {
    const last = i === steps.length - 1
    const raw = l.newQty.mul(perUnit(st.to).minus(perUnit(st.from))).mul(old.rate).div(nN)
    // Rounded per step; the last step takes the remainder, so the steps add up to the price effect.
    const effect = last ? s.priceEffect.minus(allocated) : r6(raw)
    allocated = allocated.add(effect)
    const src = sourceOf(ctx, l.component, s.vendor, st.to)
    const cmp = perUnit(st.to).comparedTo(perUnit(st.from))
    const direction = cmp > 0 ? 'up' : cmp < 0 ? 'down' : 'none'
    const flags: FactFlag[] = []
    if (direction !== 'none' && remarkContradiction(src.reason, direction)) flags.push('remark_contradicts_change')
    if (excel) flags.push('excel_sap_mismatch')
    if (pending) flags.push('pending_reply')
    if (unknownSupplier) flags.push('unknown_supplier')
    if (twoInOneYear) flags.push('two_changes_in_one_year')
    return {
      kind: 'supplier_price_change' as const,
      line: l.position,
      item: l.component,
      item_description: description,
      supplier_code: s.vendor,
      supplier_name: supplierName,
      old_price: plain(new Dec(st.from.price)),
      new_price: plain(new Dec(st.to.price)),
      currency: st.to.currency,
      old_per: st.from.priceUnit,
      per: st.to.priceUnit,
      effective_date: st.to.validSince,
      direction,
      myr_effect: s6(effect),
      reason_text: src.reason,
      reason_quality: src.quality,
      not_approved: src.notApproved,
      source: src.source,
      flags,
    }
  })
}

function mixFact(
  ctx: Ctx, l: LineComparison, s: SupplierEffect, description: string | null, supplierName: string,
  unknownSupplier: boolean, effect: Dec, conditions: SapConditionInput[],
): Omit<SupplierFact, 'id'> {
  const added = s.status === 'added'
  const p = added ? s.new! : s.old!
  const subs = ctx.input.submissions.filter(x => x.item === l.component && x.supplierLifnr === s.vendor)
  const start = added ? latestPrice(l.component, s.vendor, ctx.toDate, conditions, submissionInputs(subs)) : null
  const src = start ? sourceOf(ctx, l.component, s.vendor, start) : { source: null, reason: null, quality: 'blank' as const, notApproved: false }
  const flags: FactFlag[] = []
  if (hasExcelSapMismatch(ctx, l.component, s.vendor)) flags.push('excel_sap_mismatch')
  if (hasPendingReply(ctx, l.component, s.vendor)) flags.push('pending_reply')
  if (unknownSupplier) flags.push('unknown_supplier')
  return {
    kind: added ? 'supplier_added' : 'supplier_removed',
    line: l.position,
    item: l.component,
    item_description: description,
    supplier_code: s.vendor,
    supplier_name: supplierName,
    old_price: added ? null : plain(p.price),
    new_price: added ? plain(p.price) : null,
    currency: p.currency,
    old_per: added ? null : p.priceUnit,
    per: added ? p.priceUnit : null,
    effective_date: start?.validSince ?? null,
    direction: effect.isZero() ? 'none' : effect.isPositive() ? 'up' : 'down',
    myr_effect: s6(effect),
    reason_text: src.reason,
    reason_quality: src.quality,
    not_approved: src.notApproved,
    source: src.source,
    flags: flags.sort(),
  }
}

/** Every fact's MYR effect plus the line's rounding effect, per line (used by the tests and the page). */
export function lineTotals(pack: EvidencePack): Map<string, Dec> {
  const byLine = new Map<string, Dec>()
  for (const l of pack.lines) {
    byLine.set(l.line, sum(pack.facts.filter(f => f.line === l.line).map(f => new Dec(f.myr_effect))).add(l.rounding_effect))
  }
  return byLine
}

