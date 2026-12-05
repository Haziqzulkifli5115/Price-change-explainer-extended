// Parser for the frozen FY2025 product costing sheets
// (company_files/Old Product Bom/OldBOM_FY2025_<product>_*.xlsx), sheet 'Costing FY2025'.
//
// Layout (data-notes.md 1.3): header on row 7; components grouped under category title rows
// ("PLASTIC PARTS"...) with a "Sub-total ..." row after each group; one component spans
// several rows, one per supplier, with the component columns merged vertically; footer
// rows hold the totals. Values are frozen numbers (no formulas).
import type ExcelJS from 'exceljs'
import type Decimal from 'decimal.js'
import { cellText, cellValue, isBlank, ownCellValue, type CellPrimitive } from './excel-cells'
import { isCurrency, parseExcelDate, parseExcelPrice, parsePriceUnit } from './values'
import type { Issue } from './types'

const HEADERS = {
  position: 'Item',
  component: 'Part No',
  qty: 'Qty',
  uom: 'UoM',
  supplier: 'Supplier',
  currency: 'Cur',
  price: 'Price',
  priceUnit: 'Per',
  myrPerUnit: 'MYR / unit',
  unitCostAvg: 'Unit Cost (avg)',
  extCost: 'Ext. Cost',
} as const
type Col = keyof typeof HEADERS

export interface OldBomHeader {
  product: string
  fiscalYear: number
  costingDate: string
  totalMaterialCost: Decimal
  labour: Decimal
  overhead: Decimal
  totalProductCost: Decimal
  sourceFile: string
}
export interface OldBomLine {
  product: string
  position: string
  component: string
  qty: Decimal
  uom: string
  unitCostAvg: Decimal
  extCost: Decimal
  sourceFile: string
  sourceSheet: string
  sourceRow: number
}
export interface OldBomSupplierPrice {
  product: string
  component: string
  supplierNameRaw: string
  currency: string
  price: Decimal
  priceUnit: number
  myrPerUnit: Decimal
  sourceFile: string
  sourceRow: number
}
export interface OldBomParse {
  header: OldBomHeader
  lines: OldBomLine[]
  suppliers: OldBomSupplierPrice[]
  issues: Issue[]
}

function num(v: CellPrimitive): Decimal | null {
  return parseExcelPrice(v)?.value ?? null
}

export function parseOldBom(workbook: ExcelJS.Workbook, fileName: string, product: string, fiscalYear: number): OldBomParse {
  const ws = workbook.worksheets.find(w => /^Costing/i.test(w.name)) ?? workbook.worksheets[0]
  if (!ws) throw new Error(`${fileName}: no worksheet`)
  const fail = (msg: string): never => { throw new Error(`${fileName} (${ws.name}): ${msg}`) }
  const issues: Issue[] = []

  // Header row: expected on row 7; searched in rows 1-15 so a shifted sheet still works.
  let headerRow = 0
  const col: Partial<Record<Col, number>> = {}
  for (let r = 1; r <= 15 && !headerRow; r++) {
    const texts = new Map<string, number>()
    ws.getRow(r).eachCell({ includeEmpty: false }, (c, n) => {
      const t = cellText(ownCellValue(c))
      if (t) texts.set(t.trim(), n)
    })
    if (Object.values(HEADERS).every(h => texts.has(h))) {
      headerRow = r
      for (const [k, h] of Object.entries(HEADERS) as [Col, string][]) col[k] = texts.get(h)
    }
  }
  if (!headerRow) fail('header row with "Part No", "Supplier", "Unit Cost (avg)" not found')
  if (headerRow !== 7) {
    issues.push({ type: 'unparseable_value', severity: 'info', message: `header found on row ${headerRow}, expected row 7`, sourceFile: fileName, sourceSheet: ws.name, sourceRow: headerRow })
  }

  // Top block: product code (C2) and costing date (cell after "Costing date:").
  let sheetProduct: string | null = null
  let costingDate: string | null = null
  for (let r = 1; r < headerRow; r++) {
    const row = ws.getRow(r)
    row.eachCell({ includeEmpty: false }, (c, n) => {
      const t = cellText(ownCellValue(c))?.trim()
      if (t === 'Product') sheetProduct = cellText(cellValue(row.getCell(n + 2)))?.trim() ?? null
      if (t === 'Costing date:') costingDate = parseExcelDate(cellValue(row.getCell(n + 1)))
    })
  }
  if (sheetProduct && sheetProduct !== product) {
    issues.push({ type: 'unparseable_value', severity: 'warning', item: product, message: `product in the sheet (${sheetProduct}) differs from the file name (${product})`, sourceFile: fileName, sourceSheet: ws.name, sourceRow: 2 })
  }
  if (!costingDate) fail('costing date not found')

  const lines: OldBomLine[] = []
  const suppliers: OldBomSupplierPrice[] = []
  const footer: Record<string, Decimal | null> = {}
  let current: OldBomLine | null = null

  for (let r = headerRow + 1; r <= ws.rowCount; r++) {
    const row = ws.getRow(r)
    const own = (k: Col) => ownCellValue(row.getCell(col[k]!))
    const label = cellText(ownCellValue(row.getCell(1)))?.trim() ?? ''

    // Footer totals (label in column A, amount in the Ext. Cost column).
    const amount = num(ownCellValue(row.getCell(col.extCost!)))
    if (/^TOTAL MATERIAL COST$/i.test(label)) { footer.material = amount; continue }
    if (/^Assembly labour/i.test(label)) { footer.labour = amount; continue }
    if (/^Factory overhead/i.test(label)) { footer.overhead = amount; continue }
    if (/^TOTAL PRODUCT COST$/i.test(label)) { footer.product = amount; continue }
    if (/^Sub-total/i.test(label)) continue

    // A component starts where the Part No cell holds its own value (top of its merged block).
    const part = cellText(own('component'))?.trim()
    if (part) {
      if (!/^\d{6}$/.test(part)) {
        issues.push({ type: 'unparseable_value', severity: 'warning', item: product, message: `part number not readable: "${part}"`, sourceFile: fileName, sourceSheet: ws.name, sourceRow: r })
        current = null
        continue
      }
      const qty = num(own('qty'))
      const unitCostAvg = num(own('unitCostAvg'))
      const extCost = num(own('extCost'))
      if (!qty || !unitCostAvg || !extCost) fail(`row ${r}: component ${part} is missing qty, unit cost or ext. cost`)
      current = {
        product,
        position: cellText(own('position'))?.trim() ?? '',
        component: part,
        qty: qty!,
        uom: cellText(own('uom'))?.trim() ?? '',
        unitCostAvg: unitCostAvg!,
        extCost: extCost!,
        sourceFile: fileName,
        sourceSheet: ws.name,
        sourceRow: r,
      }
      lines.push(current)
    }

    // Supplier price columns are filled on every supplier row (never merged).
    const supplier = cellText(own('supplier'))?.trim()
    if (supplier) {
      if (!current) fail(`row ${r}: supplier "${supplier}" without a component above it`)
      const currency = cellText(own('currency'))?.trim() ?? ''
      const price = num(own('price'))
      const priceUnit = parsePriceUnit(own('priceUnit'))
      const myrPerUnit = num(own('myrPerUnit'))
      if (!isCurrency(currency) || !price || !priceUnit || !myrPerUnit) {
        issues.push({ type: 'unparseable_value', severity: 'warning', item: current!.component, vendor: supplier, message: 'supplier price row has a missing or unreadable currency, price, per or MYR/unit', sourceFile: fileName, sourceSheet: ws.name, sourceRow: r })
        continue
      }
      suppliers.push({
        product,
        component: current!.component,
        supplierNameRaw: supplier,
        currency,
        price,
        priceUnit,
        myrPerUnit,
        sourceFile: fileName,
        sourceRow: r,
      })
      continue
    }

    // Anything else is a category title ("PLASTIC PARTS"), a blank row or the closing note.
    if (!part && !isBlank(ownCellValue(row.getCell(1)))) current = null
  }

  if (!footer.material || !footer.labour || !footer.overhead || !footer.product) fail('footer totals not found')
  return {
    header: {
      product,
      fiscalYear,
      costingDate: costingDate!,
      totalMaterialCost: footer.material!,
      labour: footer.labour!,
      overhead: footer.overhead!,
      totalProductCost: footer.product!,
      sourceFile: fileName,
    },
    lines,
    suppliers,
    issues,
  }
}
