// Comparing a submitted price with the price it replaces, and the flags an item manager sees.
// Pure functions (no database), shared by the server (the authority, which stores the result)
// and the submission form (the live preview). Money is decimal.js only, never JS numbers.
import Decimal from 'decimal.js'
import { classifyRemark, type RemarkQuality } from './remarks'

const D = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP })

export const CURRENCIES = ['MYR', 'USD', 'EUR', 'CNY'] as const
export type Currency = (typeof CURRENCIES)[number]
export const PRICE_UNITS = [1, 100, 1000] as const
export type PriceUnit = (typeof PRICE_UNITS)[number]
export const DEFAULT_LARGE_CHANGE_PCT = 30

export const FLAGS = ['large_change', 'currency_changed', 'price_unit_changed', 'vague_reason', 'doubtful_reason', 'no_previous_price'] as const
export type Flag = (typeof FLAGS)[number]

/** Plain-language label for each flag (pages and notifications). */
export const FLAG_LABELS: Record<Flag, string> = {
  large_change: 'Large change',
  currency_changed: 'Currency changed',
  price_unit_changed: 'Price unit differs from SAP',
  vague_reason: 'Vague reason',
  doubtful_reason: 'Doubtful reason',
  no_previous_price: 'No previous price',
}

/** An exchange rate to MYR: 1 unit of `currency` = `rate` MYR, from `validFrom`. */
export interface FxRate {
  currency: string
  rate: string
  validFrom: string
}

/** The price a new submission replaces (see server/pricing/latest-price.ts). */
export interface LatestPrice {
  price: string
  currency: string
  priceUnit: number
  validSince: string
  source: 'sap_condition' | 'submission'
  ref: string
}

export interface PriceInput {
  price: string
  currency: string
  priceUnit: number
}

export interface Evaluation {
  /** Percent change in MYR per 1 unit, 2 decimals ("12.30", "-4.00"); null without a previous price. */
  changePct: string | null
  flags: Flag[]
  reasonQuality: RemarkQuality
}

/** Latest rate to MYR on or before `date` (MYR = 1). Throws when none is known. */
export function rateToMyr(rates: FxRate[], currency: string, date: string): Decimal {
  if (currency === 'MYR') return new D(1)
  let best: FxRate | null = null
  for (const r of rates) {
    if (r.currency !== currency || r.validFrom > date) continue
    if (!best || r.validFrom > best.validFrom) best = r
  }
  if (!best) throw new Error(`no ${currency} exchange rate on or before ${date}`)
  return new D(best.rate)
}

/** Price in MYR for ONE unit (e.g. USD 6.22 per 100 at 4.28 = MYR 0.266216 per 1). */
export function myrPerUnit(p: PriceInput, rates: FxRate[], date: string): Decimal {
  return new D(p.price).mul(rateToMyr(rates, p.currency, date)).div(p.priceUnit)
}

/**
 * The change and the flags of a new price.
 * - Both prices are converted to MYR per 1 unit with the SAME rates (the latest on or before
 *   `fxDate`), so different currencies and price units compare fairly and an exchange-rate move
 *   alone does not count as a price change.
 * - large_change: |change| > limitPct (strictly more than).
 * - currency_changed: the currency differs from the previous price's.
 * - price_unit_changed: the unit differs from SAP's unit for this item and supplier.
 * - vague_reason / doubtful_reason: from the remark rules (shared/remark-rules.ts).
 * - no_previous_price: nothing to compare with.
 */
export function evaluateSubmission(
  input: PriceInput & { reason: string },
  latest: LatestPrice | null,
  fx: { rates: FxRate[], date: string },
  limitPct: number,
  sapPriceUnit: number | null = latest?.source === 'sap_condition' ? latest.priceUnit : null,
): Evaluation {
  const flags: Flag[] = []
  let changePct: string | null = null
  if (!latest) {
    flags.push('no_previous_price')
  }
  else {
    const before = myrPerUnit(latest, fx.rates, fx.date)
    const after = myrPerUnit(input, fx.rates, fx.date)
    const pct = after.sub(before).div(before).mul(100)
    changePct = pct.toFixed(2)
    if (pct.abs().gt(limitPct)) flags.push('large_change')
    if (input.currency !== latest.currency) flags.push('currency_changed')
  }
  if (sapPriceUnit !== null && input.priceUnit !== sapPriceUnit) flags.push('price_unit_changed')
  const reasonQuality = classifyRemark(input.reason)
  if (reasonQuality === 'vague') flags.push('vague_reason')
  if (reasonQuality === 'doubtful') flags.push('doubtful_reason')
  return { changePct, flags, reasonQuality }
}

/** Price text with 4 to 6 decimals: "0.6500", "0.593215". */
export function formatPrice(value: string | null | undefined): string {
  if (value === null || value === undefined || value === '') return '—'
  return new D(value).toFixed(6).replace(/(\.\d{4}\d*?)0+$/, '$1')
}

/** "+12.30%", "-4.00%", "0.00%". */
export function formatChange(pct: string | null | undefined): string {
  if (pct === null || pct === undefined) return '—'
  const d = new D(pct)
  return `${d.gt(0) ? '+' : ''}${d.toFixed(2)}%`
}
