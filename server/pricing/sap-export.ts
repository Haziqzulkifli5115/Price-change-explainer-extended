// The file of approved prices for SAP (PR-9: this system cannot write to SAP, so the item manager
// enters each line in ME11/ME12 from this file). PURE: lines in, file text out.
//
// SAP's own style, like the legacy exports:
//  - ';' between cells, CRLF line ends, UTF-8 with a byte-order mark so Excel shows any text right;
//  - comma decimals ("0,5932"), dot thousands for the price unit ("1.000"), dates dd.mm.yyyy;
//  - vendor 10 digits and material 18 digits, zero-padded; plant 1000; condition type PB00;
//    valid to 31.12.9999 (open).
// CSV injection: a cell starting with = + - @ tab or CR gets a leading apostrophe, so a
// spreadsheet shows it as text instead of running it as a formula. Text written by people
// (the supplier's reason, the approver's name) is always quoted, with " doubled.
import Decimal from 'decimal.js'
import { formatDate, formatMalaysiaDateTime } from '../../shared/time'

export const SAP_PLANT = '1000'
export const SAP_CONDITION_TYPE = 'PB00'
export const SAP_OPEN_VALID_TO = '9999-12-31'
export const SAP_EXPORT_PRICE_DECIMALS = 4
/** UTF-8 byte-order mark: tells Excel the file is UTF-8. */
const BOM = String.fromCharCode(0xFEFF)

export const SAP_EXPORT_HEADER = [
  'Vendor', 'Material', 'Plant', 'Condition type', 'Net price', 'Currency', 'Per', 'UoM',
  'Valid from', 'Valid to', 'Reason (supplier)', 'Submission ID', 'Approved by', 'Approved at',
] as const

export interface SapExportLine {
  vendor: string
  item: string
  price: string
  currency: string
  priceUnit: number
  uom: string
  effectiveDate: string
  reason: string
  submissionId: string
  approvedBy: string
  approvedAt: Date | string
}

/** Zero-pads a numeric code ("100016" -> "000000000000100016"). Other codes are left as they are. */
export function padCode(code: string, length: number): string {
  return /^\d+$/.test(code) ? code.padStart(length, '0') : code
}

/** "0.593215" -> "0,5932" (half-up to 4 decimals, comma decimals). */
export function germanDecimal(value: string, decimals = SAP_EXPORT_PRICE_DECIMALS): string {
  return new Decimal(value).toDecimalPlaces(decimals, Decimal.ROUND_HALF_UP).toFixed(decimals).replace('.', ',')
}

/** SAP's price unit: 1, 100, "1.000" (dot = thousands). */
export function sapPer(unit: number): string {
  return String(unit).replace(/\B(?=(\d{3})+(?!\d))/g, '.')
}

const FORMULA_START = /^[=+\-@\t\r]/

/** One CSV cell: formula-like text neutralised, then quoted when it contains ; , " or a line break (or always, for free text). */
export function csvCell(value: string, alwaysQuote = false): string {
  let v = value
  if (FORMULA_START.test(v)) v = `'${v}`
  return alwaysQuote || /[;,"\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v
}

export function sapExportRow(l: SapExportLine): string[] {
  return [
    csvCell(padCode(l.vendor, 10)),
    csvCell(padCode(l.item, 18)),
    SAP_PLANT,
    SAP_CONDITION_TYPE,
    germanDecimal(l.price),
    csvCell(l.currency),
    sapPer(l.priceUnit),
    csvCell(l.uom),
    formatDate(l.effectiveDate),
    formatDate(SAP_OPEN_VALID_TO),
    csvCell(l.reason, true),
    csvCell(l.submissionId),
    csvCell(l.approvedBy, true),
    formatMalaysiaDateTime(l.approvedAt),
  ]
}

/** The whole file. Lines are sorted (vendor, material, valid from, submission id), so it is stable. */
export function buildSapCsv(lines: SapExportLine[]): string {
  const sorted = [...lines].sort((a, b) =>
    a.vendor.localeCompare(b.vendor) || a.item.localeCompare(b.item) || a.effectiveDate.localeCompare(b.effectiveDate) || a.submissionId.localeCompare(b.submissionId))
  const rows = [SAP_EXPORT_HEADER.map(h => csvCell(h)), ...sorted.map(sapExportRow)]
  return `${BOM}${rows.map(r => r.join(';')).join('\r\n')}\r\n`
}

/** "SAP_PB00_UPDATE_20261206_1430_1a2b3c4d.csv" (Malaysia time of creation, first 8 of the batch id). */
export function sapExportFileName(createdAt: Date, batchId: string): string {
  const stamp = formatMalaysiaDateTime(createdAt) // DD.MM.YYYY HH:MM
  const [d, m, y, hh, mm] = stamp.split(/[.\s:]/)
  return `SAP_PB00_UPDATE_${y}${m}${d}_${hh}${mm}_${batchId.slice(0, 8)}.csv`
}
