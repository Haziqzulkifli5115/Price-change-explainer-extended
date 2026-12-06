// Response shapes of /api/procurement/*. Money and rates are decimal text, never JS numbers.
import type { ComparisonKind } from './procurement'
import type { EvidencePack } from './evidence'

export interface ProductListRow {
  code: string
  description: string | null
  fy2025: string | null // FY2025 material cost (re-costed; equals the old BOM file when the check passes)
  current: string | null // current SAP material cost
  change: string | null
  changePct: string | null
  checksPassed: boolean
}

export interface ProductsResponse {
  importRunId: number
  products: ProductListRow[] // largest % change first
}

export interface ReproductionCheckView {
  against: string
  expected: string
  actual: string | null
  passed: boolean
  lineMismatches: string[]
}

export interface CostingView {
  key: 'fy2025' | 'current' | 'submissions'
  label: string
  costingDate: string
  materialCost: string | null
  error: string | null
  fx: { currency: string, rate: string, validFrom: string | null }[]
  fxNote: string | null
  check: ReproductionCheckView | null
  submissionsUsed: { id: string, item: string, supplierName: string, status: 'approved' | 'pending' }[]
  notApprovedCount: number
}

export interface UnchangedLine {
  line: string
  item: string
  itemDescription: string | null
  qty: string
  unitCost: string
  value: string
}

export interface ComparisonView {
  kind: ComparisonKind
  label: string
  error: string | null // set when one of the two costings could not be calculated
  evidence: EvidencePack | null
  evidenceHash: string | null
  unchangedLines: UnchangedLine[]
}

export type WarningKind =
  | 'reproduction_failed'
  | 'costing_error'
  | 'unknown_supplier'
  | 'pending_reply'
  | 'excel_sap_mismatch'
  | 'remark_contradicts_change'
  | 'conflicting_remarks'
  | 'two_changes_in_one_year'
  | 'unexplained_line'
  | 'fx_not_current'
  | 'not_approved_included'

export interface DataWarning {
  kind: WarningKind
  severity: 'error' | 'warning' | 'info'
  message: string
  item: string | null
  source: string | null // "PriceList_100040_POLYBAG_LDPE.xlsx, sheet PRICE LIST, row 14"
  /** The costing this warning is about (null = not about one costing). */
  costing: CostingView['key'] | null
  /** The comparison this warning is about (null = the item or product, whichever comparison). */
  comparison: ComparisonKind | null
}

export interface ProductComparisonResponse {
  importRunId: number
  product: { code: string, description: string | null }
  date: string
  today: string
  includePending: boolean
  costings: { fy2025: CostingView, current: CostingView, submissions: CostingView }
  comparisons: Record<ComparisonKind, ComparisonView>
  warnings: DataWarning[]
}
