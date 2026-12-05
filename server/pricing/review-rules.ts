// The item manager's decision rules. PURE: no database, no clock. server/review/service.ts loads
// the rows, calls these, and turns a refusal into an HTTP error.
//
// Approve:
//  - the item manager must tick "I have checked the supplier's reason" (the schema checks it);
//  - a note is REQUIRED when the submission is flagged (large change, currency changed, vague or
//    doubtful reason), at submission or at the re-check;
//  - the price in force and the flags are RECOMPUTED at approval. When they differ from the snapshot
//    taken at submission (e.g. another price was approved in between), the differences are shown
//    and the item manager must confirm exactly those differences.
// Reject: a reason of 10 to 500 characters (the schema checks it), shown to the supplier.
import { createHash } from 'node:crypto'
import { evaluateSubmission, FLAG_LABELS, formatChange, formatPrice, type Evaluation, type Flag, type FxRate, type LatestPrice } from '../../shared/pricing'
import { CHECKED_REASON_MESSAGE, noteRequired, NOTE_REQUIRED_MESSAGE, type ApproveInput } from '../../shared/review'
import { REASON_MIN } from '../../shared/submission'
import { formatDate } from '../../shared/time'
import type { Difference } from '../../shared/review-types'

/** The parts of a stored submission the rules need. */
export interface SubmissionSnapshot {
  item: string
  price: string
  currency: string
  priceUnit: number
  reason: string
  previousPrice: string | null
  previousCurrency: string | null
  previousPriceUnit: number | null
  previousSource: string | null
  previousRef: string | null
  changePct: string | null
  flagReasons: string[]
}

export type { Difference }

export interface Recheck {
  /** The price in force on the effective date, recomputed now. */
  previous: LatestPrice | null
  evaluation: Evaluation
  differences: Difference[]
  /** Fingerprint of the differences: the page sends it back to confirm exactly these. */
  fingerprint: string
}

const describePrice = (p: { price: string | null, currency: string | null, priceUnit: number | null, source?: string | null, ref?: string | null } | null) =>
  p?.price
    ? `${p.currency} ${formatPrice(p.price)} per ${p.priceUnit} (${p.source === 'submission' ? 'approved submission' : 'SAP condition'} ${p.ref ?? ''})`.replace(' )', ')')
    : 'none'

/**
 * Recompute the price in force on the effective date and the change and flags against it, and list
 * what differs from the snapshot taken at submission. `previousNow` is latestPrice(...) as of the
 * submission's effective date with the approved submissions as they are NOW.
 */
export function recheckSubmission(
  s: SubmissionSnapshot,
  previousNow: LatestPrice | null,
  fx: { rates: FxRate[], date: string },
  limitPct: number,
  sapPriceUnit: number | null,
): Recheck {
  const evaluation = evaluateSubmission(s, previousNow, fx, limitPct, sapPriceUnit)
  const differences: Difference[] = []
  const samePrevious = (previousNow?.ref ?? null) === s.previousRef
    && (previousNow?.source ?? null) === s.previousSource
    && (previousNow?.price ?? null) === s.previousPrice
  if (!samePrevious) {
    differences.push({
      what: 'previous_price',
      label: 'Price it replaces',
      atSubmission: describePrice({ price: s.previousPrice, currency: s.previousCurrency, priceUnit: s.previousPriceUnit, source: s.previousSource, ref: s.previousRef }),
      now: describePrice(previousNow),
    })
  }
  if ((evaluation.changePct ?? null) !== (s.changePct ?? null)) {
    differences.push({ what: 'change', label: 'Change (MYR per 1 unit)', atSubmission: formatChange(s.changePct), now: formatChange(evaluation.changePct) })
  }
  const before = [...s.flagReasons].sort()
  const after = [...evaluation.flags].sort()
  if (before.join(',') !== after.join(',')) {
    const label = (fs: string[]) => (fs.length ? fs.map(f => FLAG_LABELS[f as Flag] ?? f).join(', ') : 'none')
    differences.push({ what: 'flags', label: 'Flags', atSubmission: label(before), now: label(after) })
  }
  const fingerprint = differences.length
    ? createHash('sha256').update(JSON.stringify(differences)).digest('hex').slice(0, 32)
    : ''
  return { previous: previousNow, evaluation, differences, fingerprint }
}

export type ApprovalCheck =
  | { ok: true, note: string | null }
  | { ok: false, status: 400, message: string, field: 'checkedReason' | 'note' }
  | { ok: false, status: 409, message: string, code: 'RECHECK_REQUIRED', recheck: Recheck }

/** May this submission be approved with this input? */
export function checkApproval(s: SubmissionSnapshot, input: ApproveInput, recheck: Recheck): ApprovalCheck {
  if (input.checkedReason !== true) return { ok: false, status: 400, message: CHECKED_REASON_MESSAGE, field: 'checkedReason' }
  const flags = [...new Set([...s.flagReasons, ...recheck.evaluation.flags])]
  const note = input.note?.trim() ?? ''
  if (noteRequired(flags) && note.length < REASON_MIN) return { ok: false, status: 400, message: NOTE_REQUIRED_MESSAGE, field: 'note' }
  if (recheck.differences.length && input.confirmedRecheck !== recheck.fingerprint) {
    return {
      ok: false,
      status: 409,
      code: 'RECHECK_REQUIRED',
      message: 'The price in force or the flags changed since this price was submitted. Check the differences and confirm them to approve.',
      recheck,
    }
  }
  return { ok: true, note: note || null }
}

/** The text of the supplier's notification for a decision. Business facts only, never a secret. */
export function decisionNotice(
  d: { decision: 'approved' | 'rejected', item: string, description: string | null, currency: string, price: string, priceUnit: number, effectiveDate: string, reason: string | null },
) {
  const what = `item ${d.item}${d.description ? ` (${d.description})` : ''}`
  const price = `${d.currency} ${formatPrice(d.price)} per ${d.priceUnit} from ${formatDate(d.effectiveDate)}`
  if (d.decision === 'approved') {
    return {
      subject: `Your price for item ${d.item} was approved`,
      body: [
        `Your new price for ${what} was approved: ${price}.`,
        `It takes effect on ${formatDate(d.effectiveDate)} (00:00 Malaysia time).`,
        'The purchasing team will enter it in SAP.',
      ].join('\n'),
    }
  }
  return {
    subject: `Your price for item ${d.item} was rejected`,
    body: [
      `Your new price for ${what} was rejected: ${price}.`,
      `Reason: ${d.reason}`,
      'You can submit a corrected price from "Submit a price".',
    ].join('\n'),
  }
}
