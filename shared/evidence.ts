// The evidence pack's shape (built by server/procurement/evidence.ts). Types only, shared with the
// pages. snake_case on purpose: this JSON is what the AI explanation will be given, as data.
import { rowSourceLabel, type ComparisonKind, type FactFlag } from './procurement'
import { formatDate } from './time'
import type { RemarkQuality } from './remarks'

export type FactSource =
  | { type: 'price_list_row', file: string, sheet: string, row: number }
  | { type: 'submission', submission_id: string, supplier: string, submitted_date: string, effective_date: string, approved_by: string | null, status: 'approved' | 'pending' }
  | { type: 'sap_condition', file: string, line: number }
  | { type: 'tcurr', file: string, rate_type: 'M', old_valid_from: string | null, new_valid_from: string | null }
  | { type: 'bom', old: string, new: string }

export interface SupplierFact {
  id: string
  kind: 'supplier_price_change' | 'supplier_added' | 'supplier_removed'
  line: string // BOM position
  item: string
  item_description: string | null
  supplier_code: string
  supplier_name: string
  old_price: string | null
  new_price: string | null
  currency: string
  old_per: number | null
  per: number | null
  effective_date: string | null
  direction: 'up' | 'down' | 'none'
  myr_effect: string
  reason_text: string | null // EXACT original words; untrusted data
  reason_quality: RemarkQuality
  not_approved: boolean // true = a pending submission, counted only in the what-if
  source: FactSource | null
  flags: FactFlag[]
}

export interface ComputedFact {
  id: string
  kind: 'fx' | 'bom_quantity'
  line: string
  item: string
  item_description: string | null
  currency: string | null // fx only
  old_rate: string | null
  new_rate: string | null
  old_qty: string | null // bom_quantity only
  new_qty: string | null
  myr_effect: string
  computed: true // calculated from TCURR / the BOM, not a supplier's reason
  source: FactSource
}

export type Fact = SupplierFact | ComputedFact

export interface EvidenceLine {
  line: string
  item: string
  item_description: string | null
  old_qty: string
  new_qty: string
  old_unit_cost: string | null
  new_unit_cost: string | null
  delta: string
  contribution: string
  share: string | null
  direction: 'up' | 'down' | 'same'
  price_effect: string
  fx_effect: string
  mix_effect: string
  quantity_effect: string
  rounding_effect: string
  fact_ids: string[]
  explained: boolean
}

export interface CostingSummary {
  name: string
  costing_date: string
  material_cost: string
  fx: { currency: string, rate: string, valid_from: string | null }[]
}

export interface EvidencePack {
  version: number
  product: { code: string, description: string | null }
  comparison: {
    kind: ComparisonKind
    label: string
    old: CostingSummary
    new: CostingSummary
    total_change: string
    percent_change: string | null
    totals: { price_effect: string, fx_effect: string, mix_effect: string, quantity_effect: string, rounding_effect: string }
    includes_not_approved: boolean
  }
  lines: EvidenceLine[] // changed lines only, by position
  unchanged_line_count: number
  facts: Fact[]
}

export function isSupplierFact(f: Fact): f is SupplierFact {
  return f.kind === 'supplier_price_change' || f.kind === 'supplier_added' || f.kind === 'supplier_removed'
}

/**
 * Where a fact comes from, in words: "PriceList_100005_SILICONE_SEAL_RING.xlsx, sheet Sheet1, row 9",
 * "Submission #f3c7baa4, MAJU TRADING SDN BHD, submitted 05.12.2026, ...". `short` shortens the id.
 */
export function factSourceText(s: FactSource | null, short = false): string {
  if (!s) return 'no source found'
  switch (s.type) {
    case 'price_list_row': return rowSourceLabel(s.file, s.sheet, s.row)
    case 'submission': return `Submission #${short ? s.submission_id.slice(0, 8) : s.submission_id}, ${s.supplier}, submitted ${formatDate(s.submitted_date)}, effective ${formatDate(s.effective_date)}${s.status === 'pending' ? ', NOT APPROVED' : `, approved by ${s.approved_by ?? 'unknown'}`}`
    case 'sap_condition': return `${s.file.split('/').pop()}, line ${s.line} (no price-list row found)`
    case 'tcurr': return `${s.file.split('/').pop()} (rate type ${s.rate_type}), rates of ${formatDate(s.old_valid_from)} and ${formatDate(s.new_valid_from)}`
    case 'bom': return `${s.old} / ${s.new}`
  }
}
