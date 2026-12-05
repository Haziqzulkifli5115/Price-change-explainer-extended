// Keeping SAP in step without writing to it. PURE: no database, no clock (the caller passes `now`).
//
// After every import (npm run import), each approved submission that was EXPORTED but is not yet
// confirmed is looked up in the freshly imported SAP price conditions:
//  - same vendor, material and valid-from (= the effective date), and the price equal when rounded
//    to 2 decimals (SAP's condition export shows 2 decimals; data-notes.md 3.3), same currency and
//    price unit: CONFIRMED in SAP;
//  - a condition with that key but another price, currency or unit: sap_not_updated (wrong entry);
//  - no such condition 7 days or more after the export (Malaysian calendar days): sap_not_updated;
//  - no such condition yet, within 7 days: still waiting, nothing reported.
import Decimal from 'decimal.js'
import { formatDate, malaysiaToday } from '../../shared/time'
import { germanDecimal, sapPer } from './sap-export'

export const SAP_GRACE_DAYS = 7

export interface ExportedSubmission {
  id: string
  vendor: string
  item: string
  effectiveDate: string
  price: string
  currency: string
  priceUnit: number
  exportedAt: Date | string
}

export interface ImportedCondition {
  vendor: string
  material: string
  validFrom: string
  currency: string
  priceUnit: number
  /** The price as SAP's export shows it (2 decimals). */
  sapPrice2dp: string
}

export interface SapIssue {
  submissionId: string
  item: string
  vendor: string
  kind: 'different' | 'missing'
  message: string
}

export interface ReconcileResult {
  confirmed: string[]
  waiting: string[]
  issues: SapIssue[]
}

/** Whole Malaysian calendar days from `from` to `to`. */
export function malaysiaDaysBetween(from: Date | string, to: Date | string): number {
  const a = Date.parse(`${malaysiaToday(new Date(from))}T00:00:00Z`)
  const b = Date.parse(`${malaysiaToday(new Date(to))}T00:00:00Z`)
  return Math.round((b - a) / 86_400_000)
}

const round2 = (v: string) => new Decimal(v).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)

export function reconcileWithSap(exported: ExportedSubmission[], conditions: ImportedCondition[], now: Date, graceDays = SAP_GRACE_DAYS): ReconcileResult {
  const byKey = new Map(conditions.map(c => [`${c.vendor}|${c.material}|${c.validFrom}`, c]))
  const out: ReconcileResult = { confirmed: [], waiting: [], issues: [] }
  for (const s of exported) {
    const c = byKey.get(`${s.vendor}|${s.item}|${s.effectiveDate}`)
    const ours = `${s.currency} ${germanDecimal(s.price)} per ${sapPer(s.priceUnit)}`
    const base = { submissionId: s.id, item: s.item, vendor: s.vendor }
    if (c) {
      const same = round2(s.price).eq(round2(c.sapPrice2dp)) && c.currency === s.currency && c.priceUnit === s.priceUnit
      if (same) {
        out.confirmed.push(s.id)
        continue
      }
      out.issues.push({
        ...base,
        kind: 'different',
        message: `SAP has ${c.currency} ${germanDecimal(c.sapPrice2dp, 2)} per ${sapPer(c.priceUnit)} from ${formatDate(c.validFrom)}, but the approved price is ${ours} (submission ${s.id}). Correct the condition in ME12.`,
      })
      continue
    }
    const days = malaysiaDaysBetween(s.exportedAt, now)
    if (days >= graceDays) {
      out.issues.push({
        ...base,
        kind: 'missing',
        message: `The approved price ${ours} from ${formatDate(s.effectiveDate)} is still not in SAP ${days} days after it was exported (submission ${s.id}). Enter it in ME11/ME12 and import again.`,
      })
    }
    else {
      out.waiting.push(s.id)
    }
  }
  return out
}
