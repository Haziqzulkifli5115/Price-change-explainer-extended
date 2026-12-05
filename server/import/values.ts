// Small, pure helpers for turning legacy cell/field text into exact values.
// Money is returned as decimal.js Decimal (never a JS float).
import Decimal from 'decimal.js'

export const CURRENCIES = ['MYR', 'USD', 'EUR', 'CNY'] as const
export type Currency = (typeof CURRENCIES)[number]

export function isCurrency(v: unknown): v is Currency {
  return typeof v === 'string' && (CURRENCIES as readonly string[]).includes(v)
}

// ---------------------------------------------------------------------------
// SAP list numbers: "1.000" = 1000 (dot = thousands), "61,6005" = 61.6005 (comma = decimal),
// "3,45-" = -3.45 (SAP writes the minus sign at the end).
// ---------------------------------------------------------------------------
const SAP_NUMBER = /^(\d{1,3}(\.\d{3})+|\d+)(,\d+)?-?$/

export function parseSapNumber(raw: string): Decimal {
  const s = raw.trim()
  if (!SAP_NUMBER.test(s)) throw new Error(`not an SAP number: "${raw}"`)
  const negative = s.endsWith('-')
  const plain = s.replace(/-$/, '').replace(/\./g, '').replace(',', '.')
  const value = new Decimal(plain)
  return negative ? value.negated() : value
}

// SAP material numbers are 18 digits with leading zeros; we keep the 6-digit code.
export function toMatnr6(raw: string): string {
  const s = raw.trim()
  if (!/^\d{1,18}$/.test(s)) throw new Error(`not a material number: "${raw}"`)
  const stripped = s.replace(/^0+/, '')
  if (stripped.length > 6) throw new Error(`material number longer than 6 digits: "${raw}"`)
  return stripped.padStart(6, '0')
}

// SAP vendor numbers stay 10-digit text ("0000100001").
export function toLifnr10(raw: string): string {
  const s = raw.trim()
  if (!/^\d{1,10}$/.test(s)) throw new Error(`not a vendor number: "${raw}"`)
  return s.padStart(10, '0')
}

// ---------------------------------------------------------------------------
// Dates. All results are 'YYYY-MM-DD' strings.
// ---------------------------------------------------------------------------
const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
}

function isoDate(y: number, m: number, d: number): string | null {
  const dt = new Date(Date.UTC(y, m - 1, d))
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
}

/** SAP "dd.mm.yyyy". */
export function parseSapDate(raw: string): string {
  const m = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(raw.trim())
  const iso = m ? isoDate(+m[3]!, +m[2]!, +m[1]!) : null
  if (!iso) throw new Error(`not an SAP date: "${raw}"`)
  return iso
}

/** TCURR stores dates "inverted": real date = 99999999 - GDATU (e.g. 79738998 -> 2026-10-01). */
export function gdatuToDate(raw: string): string {
  const s = raw.trim()
  if (!/^\d{8}$/.test(s)) throw new Error(`not a GDATU value: "${raw}"`)
  const ymd = String(99999999 - Number(s)).padStart(8, '0')
  const iso = isoDate(+ymd.slice(0, 4), +ymd.slice(4, 6), +ymd.slice(6, 8))
  if (!iso) throw new Error(`GDATU does not give a valid date: "${raw}"`)
  return iso
}

/** SE16 "yyyymmdd". */
export function parseYyyymmdd(raw: string): string {
  const s = raw.trim()
  const iso = /^\d{8}$/.test(s) ? isoDate(+s.slice(0, 4), +s.slice(4, 6), +s.slice(6, 8)) : null
  if (!iso) throw new Error(`not a yyyymmdd date: "${raw}"`)
  return iso
}

/**
 * Excel date cells, in the three forms found in the company files (all day-first):
 *  - a real Excel date (exceljs gives a JS Date at UTC midnight)
 *  - text "01/10/2025" (dd/mm/yyyy)
 *  - text "01-Jan-27" (dd-Mon-yy, years 00-99 mean 2000-2099)
 * Returns null when the value is not a date.
 */
export function parseExcelDate(value: unknown): string | null {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null
    return isoDate(value.getUTCFullYear(), value.getUTCMonth() + 1, value.getUTCDate())
  }
  if (typeof value !== 'string') return null
  const s = value.trim()
  let m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s)
  if (m) return isoDate(+m[3]!, +m[2]!, +m[1]!)
  m = /^(\d{1,2})-([A-Za-z]{3})-(\d{2})$/.exec(s)
  if (m) {
    const month = MONTHS[m[2]!.toLowerCase()]
    return month ? isoDate(2000 + +m[3]!, month, +m[1]!) : null
  }
  return null
}

// ---------------------------------------------------------------------------
// Excel prices: a number, or text with a currency prefix ("MYR 1.15").
// ---------------------------------------------------------------------------
export interface ParsedPrice {
  value: Decimal
  prefixCurrency: Currency | null
}

const PREFIXED_PRICE = /^(?:(MYR|USD|EUR|CNY)\s+)?(-?\d+(?:\.\d+)?)$/

export function parseExcelPrice(value: unknown): ParsedPrice | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    // String(n) gives the shortest text that round-trips (0.5602 -> "0.5602"), so no float noise.
    return { value: new Decimal(String(value)), prefixCurrency: null }
  }
  if (typeof value === 'string') {
    const m = PREFIXED_PRICE.exec(value.trim())
    if (m) return { value: new Decimal(m[2]!), prefixCurrency: (m[1] as Currency | undefined) ?? null }
  }
  return null
}

/** Price unit: 1, 100 or 1000. "pc" (per piece) means 1. */
export function parsePriceUnit(value: unknown): 1 | 100 | 1000 | null {
  if (typeof value === 'string' && value.trim().toLowerCase() === 'pc') return 1
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value.trim()) : Number.NaN
  return n === 1 || n === 100 || n === 1000 ? n : null
}

/** Round half-up to 2 decimals, as SAP displays prices in the conditions export. */
export function round2(d: Decimal): Decimal {
  return d.toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
}

/** Decimal -> string for a NUMERIC(18,6) column. */
export function toNumeric(d: Decimal, scale = 6): string {
  return d.toDecimalPlaces(scale, Decimal.ROUND_HALF_UP).toFixed()
}
