// The shapes the supplier API returns (server/submissions/service.ts builds them; the pages read them).
import type { Flag, FxRate, LatestPrice } from './pricing'
import type { Stage } from './review'

export type SubmissionStatus = 'pending' | 'approved' | 'rejected' | 'withdrawn'

export interface SupplierItem {
  item: string
  description: string | null
  uom: string | null
  /** The price in force today (Malaysia time), or null when there is none. */
  latest: LatestPrice | null
  /** SAP's price unit for this item and supplier (the form's default). */
  sapPriceUnit: number | null
}

export interface SupplierItemsResponse {
  /** Today in Malaysia time, from the server's clock ('YYYY-MM-DD'). */
  today: string
  limitPct: number
  /** Latest rate to MYR per currency (for the live preview). */
  fxRates: FxRate[]
  items: SupplierItem[]
}

export interface SubmissionView {
  id: string
  item: string
  description: string | null
  currency: string
  price: string
  priceUnit: number
  effectiveDate: string
  reason: string
  reasonQuality: string
  status: SubmissionStatus
  submittedAt: string
  previous: { price: string, currency: string, priceUnit: number, source: string, ref: string } | null
  changePct: string | null
  flagged: boolean
  flags: Flag[]
  reviewedAt: string | null
  /** Rejection reason (shown to the supplier). */
  reviewReason: string | null
  /** Pending -> Approved -> Exported to SAP -> Confirmed in SAP (or Rejected / Withdrawn). */
  stage: Stage
  /** "Takes effect 01.01.2027" / "In effect since 01.01.2027" for an approved price, else null. */
  effect: string | null
  exportedBatchId: string | null
  sapConfirmedAt: string | null
}
