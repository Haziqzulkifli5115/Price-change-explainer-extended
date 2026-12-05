// Parser for SAP ";"-separated list exports (BOM, costed BOM, price conditions).
//
// The files are printed reports: a title block, a header row, an underline row of dashes,
// data rows, "*" subtotal rows and a "**" grand total, with the whole title + header block
// repeated after every page break. Rows are therefore recognised by their content, not by
// their line number: a data row starts with a 10-digit vendor or 18-digit material number.
import type Decimal from 'decimal.js'
import { parseSapDate, parseSapNumber, toLifnr10, toMatnr6 } from './values'

export interface SapListRow {
  line: number // 1-based line number in the file
  fields: Record<string, string> // header -> trimmed value
}

export interface SapList {
  header: string[]
  rows: SapListRow[]
  summaries: { line: number, fields: string[] }[] // "*" and "**" lines
  costingDate: string | null
  runDate: string | null
}

const DATA_ROW = /^(\d{10}|\d{18})$/

export function parseSapList(text: string, requiredColumns: string[]): SapList {
  // Drop a UTF-8 byte-order mark if the file starts with one.
  const lines = (text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text).split(/\r?\n/)
  let header: string[] | null = null
  const rows: SapListRow[] = []
  const summaries: SapList['summaries'] = []
  let costingDate: string | null = null
  let runDate: string | null = null

  lines.forEach((raw, i) => {
    const lineNo = i + 1
    const fields = raw.split(';').map(f => f.trim())
    const first = fields[0] ?? ''

    if (DATA_ROW.test(first)) {
      if (!header) throw new Error(`line ${lineNo}: data row before the header row`)
      if (fields.length !== header.length) {
        throw new Error(`line ${lineNo}: expected ${header.length} fields, found ${fields.length}`)
      }
      rows.push({ line: lineNo, fields: Object.fromEntries(header.map((h, j) => [h, fields[j]!])) })
      return
    }
    if (first.startsWith('*')) {
      summaries.push({ line: lineNo, fields })
      return
    }
    if (requiredColumns.every(c => fields.includes(c))) {
      // First header row defines the columns; repeated page headers must be identical.
      if (!header) header = fields
      else if (fields.join(';') !== header.join(';')) throw new Error(`line ${lineNo}: page header differs from the first one`)
      return
    }
    // Title block, underline ("-------"), blank lines: report metadata only.
    const cd = /Costing date:\s*(\d{2}\.\d{2}\.\d{4})/.exec(raw)
    if (cd && !costingDate) costingDate = parseSapDate(cd[1]!)
    const rd = /Run date:\s*(\d{2}\.\d{2}\.\d{4})/.exec(raw)
    if (rd && !runDate) runDate = parseSapDate(rd[1]!)
  })

  if (!header) throw new Error(`header row not found (expected columns: ${requiredColumns.join(', ')})`)
  return { header, rows, summaries, costingDate, runDate }
}

// ---------------------------------------------------------------------------
// Typed readers for the three exports.
// ---------------------------------------------------------------------------

export interface BomLine {
  product: string
  position: string
  component: string
  qty: Decimal
  uom: string
  validFrom: string
  line: number
}

export function parseBomExport(text: string): { lines: BomLine[], declaredTotal: number | null } {
  const list = parseSapList(text, ['Product', 'Item', 'Component', 'Qty', 'UoM'])
  const lines = list.rows.map(({ line, fields: f }) => ({
    product: toMatnr6(f.Product!),
    position: f.Item!,
    component: toMatnr6(f.Component!),
    qty: parseSapNumber(f.Qty!),
    uom: f.UoM!,
    validFrom: parseSapDate(f['Valid from']!),
    line,
  }))
  return { lines, declaredTotal: grandTotal(list) }
}

export interface CostedLine {
  product: string
  position: string
  component: string
  qty: Decimal
  unitCost: Decimal
  value: Decimal
  currency: string
  line: number
}
export interface CostedTotal { product: string, materialCost: Decimal, currency: string, line: number }

export function parseCostedBomExport(text: string): {
  lines: CostedLine[]
  totals: CostedTotal[]
  costingDate: string | null
  declaredTotal: number | null
} {
  const list = parseSapList(text, ['Product', 'Item', 'Component', 'Unit cost', 'Value'])
  const lines = list.rows.map(({ line, fields: f }) => ({
    product: toMatnr6(f.Product!),
    position: f.Item!,
    component: toMatnr6(f.Component!),
    qty: parseSapNumber(f.Qty!),
    unitCost: parseSapNumber(f['Unit cost']!),
    value: parseSapNumber(f.Value!),
    currency: f.Crcy!,
    line,
  }))
  // "*;;;;Material cost 000000000000200001:;;;;61,6005;MYR"
  const totals: CostedTotal[] = []
  for (const s of list.summaries) {
    const label = s.fields.find(f => /^Material cost/.test(f))
    const m = label && /(\d{18}|\d{6})/.exec(label)
    if (!m) continue
    const valueIndex = list.header.indexOf('Value')
    const crcyIndex = list.header.indexOf('Crcy')
    totals.push({
      product: toMatnr6(m[1]!),
      materialCost: parseSapNumber(s.fields[valueIndex]!),
      currency: s.fields[crcyIndex] ?? 'MYR',
      line: s.line,
    })
  }
  return { lines, totals, costingDate: list.costingDate, declaredTotal: grandTotal(list) }
}

export interface PriceConditionRow {
  vendor: string
  material: string
  netPrice: Decimal
  currency: string
  priceUnit: number
  uom: string
  validFrom: string
  validTo: string
  line: number
}

export function parsePriceConditionsExport(text: string): PriceConditionRow[] {
  const list = parseSapList(text, ['Vendor', 'Material', 'Net price', 'Crcy', 'Per', 'Valid from', 'Valid to'])
  return list.rows.map(({ line, fields: f }) => ({
    vendor: toLifnr10(f.Vendor!),
    material: toMatnr6(f.Material!),
    netPrice: parseSapNumber(f['Net price']!),
    currency: f.Crcy!,
    priceUnit: parseSapNumber(f.Per!).toNumber(),
    uom: f.UoM!,
    validFrom: parseSapDate(f['Valid from']!),
    validTo: parseSapDate(f['Valid to']!),
    line,
  }))
}

// "**;;;;Total lines;214;;;;" -> 214 (used to check nothing was skipped).
function grandTotal(list: SapList): number | null {
  const s = list.summaries.find(x => x.fields[0] === '**')
  if (!s) return null
  const i = s.fields.findIndex(f => /^Total lines$/i.test(f))
  const n = i >= 0 ? Number(s.fields[i + 1]) : Number.NaN
  return Number.isInteger(n) ? n : null
}
