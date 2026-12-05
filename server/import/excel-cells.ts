// Reading Excel cells safely with exceljs.
// Every cell is treated as plain data: formulas are never evaluated (only a cached result,
// if present, is read as data) and hyperlinks are never followed (only their text is kept).
import type ExcelJS from 'exceljs'

export type CellPrimitive = string | number | boolean | Date | null

/** The value of a cell as a primitive. For merged cells exceljs returns the master's value. */
export function cellValue(cell: ExcelJS.Cell): CellPrimitive {
  return toPrimitive(cell.value)
}

/** Like cellValue, but null for a merged cell that is not the top-left (master) cell. */
export function ownCellValue(cell: ExcelJS.Cell): CellPrimitive {
  if (cell.isMerged && cell.master.address !== cell.address) return null
  return toPrimitive(cell.value)
}

function toPrimitive(v: ExcelJS.CellValue): CellPrimitive {
  if (v === null || v === undefined) return null
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' || v instanceof Date) return v
  if (typeof v === 'object') {
    if ('richText' in v) return v.richText.map(r => r.text).join('')
    if ('hyperlink' in v) return toPrimitive((v as ExcelJS.CellHyperlinkValue).text)
    if ('formula' in v || 'sharedFormula' in v) {
      const result = (v as ExcelJS.CellFormulaValue).result
      return result === undefined || (typeof result === 'object' && !(result instanceof Date)) ? null : result
    }
    if ('error' in v) return null
  }
  return null
}

/** Text form of a cell value, exactly as stored (no trimming). Dates as ISO strings. */
export function cellText(v: CellPrimitive): string | null {
  if (v === null) return null
  if (v instanceof Date) return v.toISOString().slice(0, 10)
  return String(v)
}

export function isBlank(v: CellPrimitive): boolean {
  return v === null || (typeof v === 'string' && v.trim() === '')
}

/** True when the cell has a solid fill whose colour ends in the given RGB (e.g. 'FFF2CC'). */
export function hasFill(cell: ExcelJS.Cell, rgb: string): boolean {
  const fill = cell.fill as ExcelJS.FillPattern | undefined
  if (!fill || fill.type !== 'pattern' || !fill.pattern || fill.pattern === 'none') return false
  const argb = fill.fgColor?.argb
  return typeof argb === 'string' && argb.toUpperCase().endsWith(rgb.toUpperCase())
}
