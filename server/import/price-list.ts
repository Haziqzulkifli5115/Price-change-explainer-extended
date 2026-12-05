// Parser for the item price lists (company_files/price_lists/PriceList_<item>_*.xlsx).
//
// The 49 files use 4 layouts (data-notes.md 1.2). The layout is recognised by finding one of
// the known header rows in the first 12 rows. Rows are then read with the real Excel row
// number kept, so every price and remark can be traced back to file, sheet and row.
import type ExcelJS from 'exceljs'
import type Decimal from 'decimal.js'
import { cellText, cellValue, hasFill, isBlank, ownCellValue, type CellPrimitive } from './excel-cells'
import { isCurrency, parseExcelDate, parseExcelPrice, parsePriceUnit, type Currency } from './values'
import type { Issue } from './types'

export type Layout = 'A' | 'B' | 'C' | 'D'

type Field = 'date' | 'supplier' | 'origin' | 'currency' | 'priceUnit' | 'price' | 'oldPrice' | 'remark' | 'received'

/** Header text of each column, per layout. A layout has only the fields listed. */
export const LAYOUTS: Record<Layout, Partial<Record<Field, string>> & { extra?: string[] }> = {
  A: { date: 'Date', supplier: 'Supplier', currency: 'Cur', price: 'Price', remark: 'Why' },
  B: {
    date: 'Eff. Date', supplier: 'Supplier Name', origin: 'Origin', currency: 'CCY', priceUnit: 'UOM Qty',
    price: 'Unit Price', remark: 'Supplier remarks', received: 'Recv', extra: ['chg %'],
  },
  C: {
    supplier: 'Supplier', origin: 'Local/OS', date: 'Effective', currency: 'Cur', priceUnit: 'Per',
    oldPrice: 'Old Price', price: 'New Price', remark: 'Reason (supplier)', received: 'Date rec\'d', extra: ['%'],
  },
  D: {
    date: 'Date', supplier: 'Vendor', currency: 'Curr', oldPrice: 'Before', price: 'After', remark: 'Remarks',
    extra: ['No.', 'Chg'],
  },
}

// Layout C and D both contain fields that A contains, so check the most specific first.
const DETECT_ORDER: Layout[] = ['C', 'B', 'D', 'A']
const YELLOW = 'FFF2CC' // "yellow = no reply yet from supplier"

export interface DetectedLayout {
  layout: Layout
  headerRow: number
  columns: Partial<Record<Field, number>> // field -> 1-based column number
}

export function detectLayout(ws: ExcelJS.Worksheet): DetectedLayout | null {
  for (let r = 1; r <= Math.min(12, ws.rowCount); r++) {
    const row = ws.getRow(r)
    const texts = new Map<string, number>()
    row.eachCell({ includeEmpty: false }, (cell, col) => {
      const t = cellText(ownCellValue(cell))
      if (t) texts.set(t.trim(), col)
    })
    for (const layout of DETECT_ORDER) {
      const spec = LAYOUTS[layout]
      const { extra = [], ...fields } = spec
      const needed = [...Object.values(fields) as string[], ...extra]
      if (needed.every(h => texts.has(h))) {
        const columns: DetectedLayout['columns'] = {}
        for (const [field, header] of Object.entries(fields) as [Field, string][]) columns[field] = texts.get(header)
        return { layout, headerRow: r, columns }
      }
    }
  }
  return null
}

export interface PriceListRow {
  item: string
  supplierNameRaw: string
  originRaw: string | null
  isFixedSupplier: boolean
  effectiveDate: string | null
  currency: Currency | null
  priceUnit: 1 | 100 | 1000 | null // null when the layout has no price unit (filled from SAP later)
  price: Decimal | null
  oldPrice: Decimal | null
  remarkRaw: string | null
  isPendingReply: boolean
  receivedDate: string | null
  sourceFile: string
  sourceSheet: string
  sourceRow: number
  layout: Layout
}

export interface PriceListParse {
  item: string
  layout: Layout
  sheet: string
  headerRow: number
  rows: PriceListRow[]
  issues: Issue[]
}

/**
 * @param fileName relative name used in source references, e.g. "price_lists/PriceList_100001_X.xlsx"
 * @param item the 6-digit item code from the file name
 */
export function parsePriceList(workbook: ExcelJS.Workbook, fileName: string, item: string): PriceListParse {
  const ws = workbook.worksheets.find(w => w.state === 'visible') ?? workbook.worksheets[0]
  if (!ws) throw new Error(`${fileName}: no worksheet`)
  const detected = detectLayout(ws)
  if (!detected) throw new Error(`${fileName}: none of the known price-list header rows found in rows 1-12`)
  const { layout, headerRow, columns } = detected
  const issues: Issue[] = []
  const ref = (row: number) => ({ sourceFile: fileName, sourceSheet: ws.name, sourceRow: row, item })
  const unparseable = (row: number, what: string, v: CellPrimitive) =>
    issues.push({ type: 'unparseable_value', severity: 'warning', message: `${what} not readable: "${cellText(v)}"`, ...ref(row) })

  // The item code is also written above the header (in different places per layout).
  checkHeaderItemCode(ws, headerRow, item, fileName, issues)

  const rows: PriceListRow[] = []
  let lastSupplier: string | null = null
  let lastOrigin: string | null = null

  for (let r = headerRow + 1; r <= ws.rowCount; r++) {
    const row = ws.getRow(r)
    const get = (f: Field): CellPrimitive => (columns[f] ? cellValue(row.getCell(columns[f]!)) : null)

    // Blank row: no cell has its own value (merged Supplier cells in layout C don't count).
    let blank = true
    row.eachCell({ includeEmpty: false }, (cell) => { if (!isBlank(ownCellValue(cell))) blank = false })
    if (blank) continue
    // Year separator rows: "--- 2024 ---".
    const first = cellText(ownCellValue(row.getCell(1)))
    if (first && /^-{2,}\s*\d{4}\s*-{2,}$/.test(first.trim())) continue

    // Supplier and Origin: in layout C they are merged down over the supplier's rows. exceljs
    // already returns the merged value; carrying the last value down covers unmerged gaps too.
    let supplier = cellText(get('supplier'))?.trim() || null
    let origin = cellText(get('origin'))?.trim() || null
    if (layout === 'C') {
      supplier = supplier ?? lastSupplier
      origin = origin ?? lastOrigin
    }
    lastSupplier = supplier
    lastOrigin = origin
    if (!supplier) {
      unparseable(r, 'supplier name', null)
      continue
    }

    const dateValue = get('date')
    const effectiveDate = parseExcelDate(dateValue)
    if (!effectiveDate) unparseable(r, 'effective date', dateValue)

    const curValue = get('currency')
    const curText = cellText(curValue)?.trim() ?? null
    let currency: Currency | null = isCurrency(curText) ? curText : null
    if (!currency) unparseable(r, 'currency', curValue)

    const readPrice = (field: 'price' | 'oldPrice'): Decimal | null => {
      const v = get(field)
      if (isBlank(v)) return null
      const p = parseExcelPrice(v)
      if (!p) {
        unparseable(r, field === 'price' ? 'price' : 'old price', v)
        return null
      }
      if (p.prefixCurrency) {
        if (currency && p.prefixCurrency !== currency) {
          unparseable(r, `${field} currency prefix ${p.prefixCurrency} differs from column ${currency}:`, v)
        }
        currency = currency ?? p.prefixCurrency
      }
      return p.value
    }
    const price = readPrice('price')
    const oldPrice = readPrice('oldPrice')

    let priceUnit: PriceListRow['priceUnit'] = null
    if (columns.priceUnit) {
      const v = get('priceUnit')
      priceUnit = parsePriceUnit(v)
      if (priceUnit === null && !isBlank(v)) unparseable(r, 'price unit', v)
    }

    const receivedValue = get('received')
    const receivedDate = columns.received && !isBlank(receivedValue) ? parseExcelDate(receivedValue) : null
    if (columns.received && !isBlank(receivedValue) && !receivedDate) unparseable(r, 'received date', receivedValue)

    let isPendingReply = false
    row.eachCell({ includeEmpty: true }, (cell) => { if (hasFill(cell, YELLOW)) isPendingReply = true })

    rows.push({
      item,
      supplierNameRaw: supplier,
      originRaw: origin,
      isFixedSupplier: !!origin && /\(fixed\)/i.test(origin),
      effectiveDate,
      currency,
      priceUnit,
      price,
      oldPrice,
      // Exactly as typed: no trimming or spelling fixes.
      remarkRaw: cellText(get('remark')),
      isPendingReply,
      receivedDate,
      sourceFile: fileName,
      sourceSheet: ws.name,
      sourceRow: r,
      layout,
    })
  }
  return { item, layout, sheet: ws.name, headerRow, rows, issues }
}

function checkHeaderItemCode(ws: ExcelJS.Worksheet, headerRow: number, item: string, fileName: string, issues: Issue[]): void {
  const found: string[] = []
  for (let r = 1; r < headerRow; r++) {
    ws.getRow(r).eachCell({ includeEmpty: false }, (cell) => {
      const t = cellText(ownCellValue(cell))
      const m = t && /\b(1\d{5}|2\d{5})\b/.exec(t)
      if (m) found.push(m[1]!)
    })
  }
  if (found.length && !found.includes(item)) {
    issues.push({
      type: 'unparseable_value',
      severity: 'warning',
      item,
      message: `item code in the sheet header (${found.join(', ')}) differs from the file name (${item})`,
      sourceFile: fileName,
      sourceSheet: ws.name,
      sourceRow: 1,
    })
  }
}
