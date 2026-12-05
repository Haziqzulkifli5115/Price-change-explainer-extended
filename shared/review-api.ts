// The shapes the review API returns (server/review/service.ts builds them; the pages read them).
import type { Flag, FxRate, LatestPrice } from './pricing'
import type { Difference } from './review-types'
import type { SubmissionView } from './supplier-api'

export type { Difference } from './review-types'

export interface QueueRow {
  id: string
  supplierLifnr: string
  supplierName: string | null
  item: string
  description: string | null
  currency: string
  price: string
  priceUnit: number
  previous: { price: string, currency: string, priceUnit: number } | null
  changePct: string | null
  effectiveDate: string
  flags: Flag[]
  reasonQuality: string
  submittedAt: string
}

export interface QueueResponse {
  /** The server's clock (for the age column) and today in Malaysia. */
  now: string
  today: string
  rows: QueueRow[]
}

/** A submission as the item manager sees it: the supplier's view plus the internal decision data. */
export interface ReviewSubmission extends SubmissionView {
  supplierLifnr: string
  supplierName: string | null
  reviewedByName: string | null
  decisionNote: string | null
  approvedPrevious: { price: string, currency: string, priceUnit: number, source: string, ref: string, validSince: string | null } | null
  approvedChangePct: string | null
  approvedFlags: Flag[] | null
  replacedBy: string | null
}

export interface ExcelRemarkRow {
  effectiveDate: string | null
  price: string | null
  currency: string | null
  priceUnit: number | null
  remark: string | null
  quality: string
  pendingReply: boolean
  file: string
  sheet: string
  row: number
}

export interface ProductImpact {
  product: string
  description: string | null
  qty: string
  uom: string
  costingDate: string
  /** Material cost (MYR) without and with this price; null when it could not be costed. */
  before: string | null
  after: string | null
  change: string | null
  changePct: string | null
  error: string | null
}

export interface ReviewDetail {
  today: string
  limitPct: number
  submission: ReviewSubmission
  /** MYR per 1 unit at the latest rates (6 decimals). */
  myr: { previous: string | null, new: string, rates: FxRate[] }
  /** Recomputed now; null once decided. */
  recheck: {
    previous: LatestPrice | null
    changePct: string | null
    flags: Flag[]
    differences: Difference[]
    fingerprint: string
  } | null
  noteRequired: boolean
  earlier: SubmissionView[]
  excelRows: ExcelRemarkRow[]
  products: ProductImpact[]
}

export interface DecidedRow extends ReviewSubmission {
  description: string | null
}

export interface ExportBatchRow {
  id: string
  fileName: string
  createdAt: string
  createdByName: string | null
  rowCount: number
  fileSha256: string
  confirmed: number
  waiting: number
  mismatch: number
}

export interface ExportsResponse {
  /** Approved prices not yet in a batch (what "Create batch" would export). */
  readyToExport: number
  batches: ExportBatchRow[]
}

export interface ExportBatchLine {
  submissionId: string
  supplierLifnr: string
  supplierName: string | null
  item: string
  description: string | null
  price: string
  currency: string
  priceUnit: number
  effectiveDate: string
  stage: string
  issue: string | null
}

export interface ExportBatchDetail extends ExportBatchRow {
  lines: ExportBatchLine[]
  latestImportRun: { id: number, finishedAt: string | null } | null
}

export interface ImportIssueRow {
  id: number
  type: string
  severity: string
  item: string | null
  vendor: string | null
  message: string
  sourceFile: string | null
  sourceSheet: string | null
  sourceRow: number | null
  submissionId: string | null
}

export interface ImportIssuesResponse {
  run: { id: number, startedAt: string, finishedAt: string | null, costingDate: string | null } | null
  counts: Record<string, number>
  issues: ImportIssueRow[]
}

export interface NotificationRow {
  id: string
  subject: string
  body: string
  createdAt: string
  read: boolean
}

export interface NotificationsResponse {
  unread: number
  items: NotificationRow[]
}
