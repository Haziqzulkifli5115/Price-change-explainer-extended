// The procurement page's query rules and labels, shared by the pages and the server.
import { z } from 'zod'
import { isIsoDate } from './time'

/** Who may open the procurement pages and API (procurement works there; the others may read). */
export const PROCUREMENT_READERS = ['procurement', 'admin', 'item_manager'] as const

export const PRODUCT_CODE = /^\d{6}$/

/** Dates the "with approved submissions" costing accepts (rates and conditions exist from 2024). */
export const COSTING_DATE_MIN = '2024-01-01'
export const COSTING_DATE_MAX = '2030-12-31'

const flag = z.enum(['true', 'false']).default('false').transform(v => v === 'true')

/** A costing date: a real date between COSTING_DATE_MIN and COSTING_DATE_MAX. */
export const costingDateSchema = z.string().trim()
  .refine(isIsoDate, 'The date must be a real date written YYYY-MM-DD.')
  .refine(d => d >= COSTING_DATE_MIN && d <= COSTING_DATE_MAX, `The date must be between ${COSTING_DATE_MIN} and ${COSTING_DATE_MAX}.`)

export const comparisonQuerySchema = z.object({
  date: costingDateSchema.optional(),
  includePending: flag,
})
export type ComparisonQuery = z.infer<typeof comparisonQuerySchema>

export const csvQuerySchema = comparisonQuerySchema.extend({
  comparison: z.enum(['fy2025_to_current', 'current_to_submissions']).default('fy2025_to_current'),
})

export const COMPARISON_KINDS = ['fy2025_to_current', 'current_to_submissions'] as const
export type ComparisonKind = (typeof COMPARISON_KINDS)[number]

export const COMPARISON_LABELS: Record<ComparisonKind, string> = {
  fy2025_to_current: 'FY2025 to current SAP',
  current_to_submissions: 'Current SAP to approved submissions',
}

export const REASON_QUALITY_LABELS = {
  ok: 'Reason given',
  blank: 'No reason recorded',
  vague: 'Vague',
  doubtful: 'Doubtful',
} as const

export const FACT_FLAGS = [
  'remark_contradicts_change',
  'excel_sap_mismatch',
  'pending_reply',
  'unknown_supplier',
  'conflicting_remarks',
  'two_changes_in_one_year',
] as const
export type FactFlag = (typeof FACT_FLAGS)[number]

export const FACT_FLAG_LABELS: Record<FactFlag, string> = {
  remark_contradicts_change: 'Remark contradicts the change',
  excel_sap_mismatch: 'Excel and SAP disagree',
  pending_reply: 'Waiting for the supplier to reply',
  unknown_supplier: 'Supplier not known in SAP',
  conflicting_remarks: 'Suppliers of this item moved in opposite directions',
  two_changes_in_one_year: 'Two or more changes in one year',
}

/** "PriceList_100005_SILICONE_SEAL_RING.xlsx, sheet Sheet1, row 9" (folder dropped). */
export function rowSourceLabel(file: string, sheet: string | null, row: number | null): string {
  const name = file.split('/').pop() ?? file
  return [name, sheet ? `sheet ${sheet}` : null, row !== null ? `row ${row}` : null].filter(Boolean).join(', ')
}
