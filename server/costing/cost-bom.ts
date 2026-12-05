// Re-costs a product's BOM the way SAP does (docs/data-notes.md 3.1). PURE: no database, no
// clock, no I/O. Everything it needs is passed in, so the same function serves the SAP
// reproduction test, the FY2025 comparison and (later) what-if costing with submitted prices.
//
// The rule, for costing date D:
//  1. Every vendor's price condition valid on D (validFrom <= D <= validTo) counts.
//  2. Each one in MYR per base unit: price x rate / per, where rate is the exchange rate with the
//     latest valid-from on or before D (MYR = 1).
//  3. Unit cost = plain average of those MYR prices, rounded half-up to 5 decimals.
//  4. Value = qty x unit cost, rounded half-up to 4 decimals (see lineValue for the tie quirk).
//  5. Material cost = sum of the values.
import { Dec, dec, sum, type DecimalInput } from './decimal'

export interface BomLineInput {
  position: string
  component: string
  qty: DecimalInput
  uom?: string
}

export interface PriceConditionInput {
  vendor: string
  material: string
  validFrom: string // YYYY-MM-DD
  validTo: string // YYYY-MM-DD, 9999-12-31 = open
  currency: string
  priceUnit: number // the "Per": 1, 100 or 1000
  price: DecimalInput // full-precision price (4 decimals), not the 2-decimal SAP export
}

export interface FxRateInput {
  fromCurrency: string
  validFrom: string // YYYY-MM-DD
  rate: DecimalInput // MYR per 1 unit of fromCurrency
}

/**
 * A price to use instead of SAP's condition for one vendor and material, e.g. an approved
 * supplier submission. It replaces that vendor's condition valid on the costing date, or adds
 * the vendor when it has none.
 */
export interface PriceOverride {
  vendor: string
  material: string
  currency: string
  priceUnit: number
  price: DecimalInput
  reference?: string // where the price comes from, e.g. "submission 42"
}

export interface CostBomInput {
  lines: BomLineInput[]
  conditions: PriceConditionInput[]
  fxRates: FxRateInput[]
  costingDate: string // YYYY-MM-DD
  overrides?: PriceOverride[]
}

export interface RateUsed {
  currency: string
  rate: Dec
  validFrom: string | null // null for MYR (no rate needed)
}

export interface SupplierPriceUsed {
  vendor: string
  currency: string
  price: Dec
  priceUnit: number
  rate: Dec
  rateValidFrom: string | null
  myrPerUnit: Dec // price x rate / per, unrounded
  source: 'condition' | 'override'
  conditionValidFrom: string | null // null for an override
  reference: string | null
}

export interface CostedLine {
  position: string
  component: string
  qty: Dec
  uom: string | null
  suppliers: SupplierPriceUsed[]
  averageUnrounded: Dec
  unitCost: Dec // 5 decimals
  value: Dec // 4 decimals
}

export interface BomCosting {
  costingDate: string
  lines: CostedLine[]
  materialCost: Dec
  ratesUsed: RateUsed[] // one per currency that occurs, sorted by currency
}

export class CostingError extends Error {
  override name = 'CostingError'
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

/** Exchange rate on date D: the rate with the latest valid-from on or before D. */
export function rateOn(fxRates: FxRateInput[], currency: string, date: string): RateUsed {
  if (currency === 'MYR') return { currency, rate: new Dec(1), validFrom: null }
  let best: FxRateInput | null = null
  for (const r of fxRates) {
    if (r.fromCurrency !== currency || r.validFrom > date) continue
    if (!best || r.validFrom > best.validFrom) best = r
  }
  if (!best) throw new CostingError(`no ${currency} exchange rate valid on or before ${date}`)
  return { currency, rate: dec(best.rate), validFrom: best.validFrom }
}

/**
 * Line value = qty x unit cost, rounded half-up to 4 decimals.
 *
 * One quirk: SAP's stored values were produced with binary floating point, so an exact tie
 * (a product ending in ...5 at the 5th decimal, e.g. 1 x 0.93595) rounds the way the nearest
 * binary number lies: 0.93595 is stored as 0.9359499999..., so SAP shows 0.9359, while
 * 1 x 1.76645 is stored as 1.7664500000...01 and shows 1.7665. We calculate with Decimal and
 * use the binary product ONLY to decide which way such a tie goes. Away from a tie both agree,
 * because qty (3 decimals) x unit cost (5 decimals) has at most 8 decimals, far above
 * floating-point error. This reproduces all 428 SAP and FY2025 line values; plain half-up
 * gets 410 and "qty x unrounded average" gets 397.
 */
export function lineValue(qty: Dec, unitCost: Dec): Dec {
  const exact = qty.mul(unitCost)
  const scaled = exact.mul(10_000)
  const isTie = scaled.minus(scaled.floor()).eq(0.5)
  if (!isTie) return exact.toDecimalPlaces(4, Dec.ROUND_HALF_UP)
  const binary = new Dec((Number(qty.toString()) * Number(unitCost.toString())).toPrecision(60))
  return exact.toDecimalPlaces(4, binary.lt(exact) ? Dec.ROUND_FLOOR : Dec.ROUND_CEIL)
}

export function costBom(input: CostBomInput): BomCosting {
  const { lines, conditions, fxRates, costingDate } = input
  if (!ISO_DATE.test(costingDate)) throw new CostingError(`costing date must be YYYY-MM-DD, got "${costingDate}"`)
  const overrides = input.overrides ?? []
  const rates = new Map<string, RateUsed>()
  const rate = (currency: string) => {
    let r = rates.get(currency)
    if (!r) {
      r = rateOn(fxRates, currency, costingDate)
      rates.set(currency, r)
    }
    return r
  }

  const costed: CostedLine[] = lines.map((line) => {
    const qty = dec(line.qty)
    const byVendor = new Map<string, SupplierPriceUsed>()
    for (const c of conditions) {
      if (c.material !== line.component || c.validFrom > costingDate || c.validTo < costingDate) continue
      if (byVendor.has(c.vendor)) {
        throw new CostingError(`item ${line.component}: vendor ${c.vendor} has two conditions valid on ${costingDate}`)
      }
      byVendor.set(c.vendor, supplierPrice(c.vendor, c.currency, c.priceUnit, c.price, rate(c.currency), 'condition', c.validFrom, null))
    }
    for (const o of overrides) {
      if (o.material !== line.component) continue
      byVendor.set(o.vendor, supplierPrice(o.vendor, o.currency, o.priceUnit, o.price, rate(o.currency), 'override', null, o.reference ?? null))
    }
    const suppliers = [...byVendor.values()].sort((a, b) => a.vendor.localeCompare(b.vendor))
    if (suppliers.length === 0) throw new CostingError(`item ${line.component} (position ${line.position}): no price valid on ${costingDate}`)

    const averageUnrounded = sum(suppliers.map(s => s.myrPerUnit)).div(suppliers.length)
    const unitCost = averageUnrounded.toDecimalPlaces(5, Dec.ROUND_HALF_UP)
    return {
      position: line.position,
      component: line.component,
      qty,
      uom: line.uom ?? null,
      suppliers,
      averageUnrounded,
      unitCost,
      value: lineValue(qty, unitCost),
    }
  })

  return {
    costingDate,
    lines: costed,
    materialCost: sum(costed.map(l => l.value)),
    ratesUsed: [...rates.values()].sort((a, b) => a.currency.localeCompare(b.currency)),
  }
}

function supplierPrice(
  vendor: string, currency: string, priceUnit: number, price: DecimalInput, r: RateUsed,
  source: SupplierPriceUsed['source'], conditionValidFrom: string | null, reference: string | null,
): SupplierPriceUsed {
  if (!Number.isInteger(priceUnit) || priceUnit <= 0) throw new CostingError(`vendor ${vendor}: price unit must be a positive whole number, got ${priceUnit}`)
  const p = dec(price)
  return {
    vendor,
    currency,
    price: p,
    priceUnit,
    rate: r.rate,
    rateValidFrom: r.validFrom,
    myrPerUnit: p.mul(r.rate).div(priceUnit),
    source,
    conditionValidFrom,
    reference,
  }
}
