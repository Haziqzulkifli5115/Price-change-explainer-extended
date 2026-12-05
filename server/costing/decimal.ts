// The one Decimal flavour used by the costing engine: 40 significant digits, half-up rounding
// (SAP's commercial rounding). Averages like x / 3 are carried to 40 digits before the final
// 5-decimal rounding, so they never influence a result.
import Decimal from 'decimal.js'

export const Dec = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP })
export type Dec = InstanceType<typeof Dec>

/** Money and rates come in as decimal text (database NUMERIC) or Decimal, never JS numbers. */
export type DecimalInput = string | Decimal

export function dec(v: DecimalInput): Dec {
  return new Dec(v)
}

export const ZERO = new Dec(0)

export function sum(values: Dec[]): Dec {
  return values.reduce((a, b) => a.add(b), ZERO)
}
