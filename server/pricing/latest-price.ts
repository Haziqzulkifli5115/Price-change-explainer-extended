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
 * "Most recent" = the latest start date; on the same date an approved submission wins (it was
 * approved after SAP's price was set). Returns null when there is neither.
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
  for (const s of submissions) {
    if (s.status !== 'approved' || s.supplierLifnr !== vendor || s.item !== item || s.effectiveDate > asOf) continue
    // Newer date wins; on the same date a submission beats SAP; between two approved submissions
    // on the same date the later-listed (callers sort by approval time) wins.
    if (!best || s.effectiveDate >= best.validSince) {
      best = { price: s.price, currency: s.currency, priceUnit: s.priceUnit, validSince: s.effectiveDate, source: 'submission', ref: s.id }
    }
  }
  return best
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
