// What a supplier supplies and the price that is in force: pure functions, no database.
// server/submissions/service.ts loads the rows and calls these.
import type { LatestPrice } from '../../shared/pricing'

/** A SAP purchasing condition (price_conditions), as needed here. */
export interface SapConditionInput {
  id: number
  vendor: string
  material: string
  validFrom: string
  validTo: string
  currency: string
  priceUnit: number
  fullPrice: string
}

/** A submission, as needed here. Only APPROVED ones count as a price in force. */
export interface SubmissionPriceInput {
  id: string
  supplierLifnr: string
  item: string
  effectiveDate: string
  currency: string
  price: string
  priceUnit: number
  status: string
  /** When it was approved; decides between two approved prices with the same effective date. */
  reviewedAt?: Date | string | null
}

/**
 * The items a vendor supplies: every item with a SAP price condition for that vendor (from the
 * import), sorted. A supplier can only submit prices for these.
 */
export function supplierItems(vendor: string, conditions: SapConditionInput[]): string[] {
  return [...new Set(conditions.filter(c => c.vendor === vendor).map(c => c.material))].sort()
}

/**
 * The price in force for `item` from `vendor` on the calendar date `asOf` (Malaysia time): the most
 * recent of
 *  (a) the SAP condition valid on that date (valid_from <= asOf <= valid_to), and
 *  (b) APPROVED submissions effective on or before that date.
 * "Most recent" = the latest start date. Ties on the same start date:
 *  - an approved submission beats the SAP condition (it was approved after SAP's price was set);
 *  - between two approved submissions, the one APPROVED LAST wins (reviewedAt; when that is
 *    missing, the one listed later).
 * So an approved price becomes the price in force from 00:00 Malaysia time on its effective date,
 * and not a day earlier. Returns null when there is neither.
 */
export function latestPrice(
  item: string,
  vendor: string,
  asOf: string,
  conditions: SapConditionInput[],
  submissions: SubmissionPriceInput[],
): LatestPrice | null {
  let best: LatestPrice | null = null
  for (const c of conditions) {
    if (c.vendor !== vendor || c.material !== item || c.validFrom > asOf || c.validTo < asOf) continue
    if (!best || c.validFrom > best.validSince) {
      best = { price: c.fullPrice, currency: c.currency, priceUnit: c.priceUnit, validSince: c.validFrom, source: 'sap_condition', ref: String(c.id) }
    }
  }
  let bestApprovedAt: number | null = null
  for (const s of submissions) {
    if (s.status !== 'approved' || s.supplierLifnr !== vendor || s.item !== item || s.effectiveDate > asOf) continue
    const approvedAt = s.reviewedAt ? new Date(s.reviewedAt).getTime() : null
    const wins = !best
      || s.effectiveDate > best.validSince
      || (s.effectiveDate === best.validSince && (best.source === 'sap_condition' || approvedLater(approvedAt, bestApprovedAt)))
    if (wins) {
      best = { price: s.price, currency: s.currency, priceUnit: s.priceUnit, validSince: s.effectiveDate, source: 'submission', ref: s.id }
      bestApprovedAt = approvedAt
    }
  }
  return best
}

/** Same effective date: the later approval wins; without times, the later-listed one. */
function approvedLater(candidate: number | null, current: number | null): boolean {
  if (candidate === null || current === null) return true
  return candidate >= current
}

/**
 * Approved submissions that are NOT the price in force for their own date because another approved
 * submission for the same supplier, item and effective date was approved later. Map: loser id ->
 * winner id. Such a price is never exported to SAP and never checked against it.
 */
export function supersededSubmissions(approved: SubmissionPriceInput[]): Map<string, string> {
  const winners = new Map<string, SubmissionPriceInput>()
  for (const s of approved) {
    if (s.status !== 'approved') continue
    const key = `${s.supplierLifnr}|${s.item}|${s.effectiveDate}`
    const w = winners.get(key)
    const t = s.reviewedAt ? new Date(s.reviewedAt).getTime() : null
    const wt = w?.reviewedAt ? new Date(w.reviewedAt).getTime() : null
    if (!w || approvedLater(t, wt)) winners.set(key, s)
  }
  const out = new Map<string, string>()
  for (const s of approved) {
    if (s.status !== 'approved') continue
    const w = winners.get(`${s.supplierLifnr}|${s.item}|${s.effectiveDate}`)!
    if (w.id !== s.id) out.set(s.id, w.id)
  }
  return out
}

/**
 * SAP's price unit for this item and vendor: the unit of the condition valid on `asOf`, else of
 * the most recent condition. null when SAP has none.
 */
export function sapPriceUnit(item: string, vendor: string, asOf: string, conditions: SapConditionInput[]): number | null {
  const mine = conditions.filter(c => c.vendor === vendor && c.material === item)
  const valid = mine.find(c => c.validFrom <= asOf && c.validTo >= asOf)
  if (valid) return valid.priceUnit
  const latest = mine.sort((a, b) => b.validFrom.localeCompare(a.validFrom))[0]
  return latest?.priceUnit ?? null
}
