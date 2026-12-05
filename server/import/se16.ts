// Parser for SE16 table dumps (tab-separated):
//   line 1  "Table:   LFA1"
//   line 2  "Number of entries selected:   19"
//   line 3  (blank)
//   line 4  header (field names)
//   line 5+ data rows
import Decimal from 'decimal.js'
import { gdatuToDate, parseYyyymmdd, toLifnr10, toMatnr6 } from './values'

export interface Se16Table {
  table: string
  declaredCount: number | null
  header: string[]
  rows: { line: number, fields: Record<string, string> }[]
}

export function parseSe16(text: string): Se16Table {
  // Drop a UTF-8 byte-order mark if the file starts with one.
  const lines = (text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text).split(/\r?\n/)
  const table = /^Table:\s*(\S+)/.exec(lines[0] ?? '')?.[1]
  if (!table) throw new Error('line 1: expected "Table: <name>"')
  const countMatch = /Number of entries selected:\s*(\d+)/.exec(lines[1] ?? '')
  const header = (lines[3] ?? '').split('\t').map(h => h.trim())
  if (header.length < 2 || header.some(h => !h)) throw new Error('line 4: header row not found')

  const rows: Se16Table['rows'] = []
  for (let i = 4; i < lines.length; i++) {
    const raw = lines[i]!
    if (!raw.trim()) continue
    const values = raw.split('\t').map(v => v.trim())
    if (values.length !== header.length) {
      throw new Error(`line ${i + 1}: expected ${header.length} fields, found ${values.length}`)
    }
    rows.push({ line: i + 1, fields: Object.fromEntries(header.map((h, j) => [h, values[j]!])) })
  }
  const declaredCount = countMatch ? Number(countMatch[1]) : null
  if (declaredCount !== null && declaredCount !== rows.length) {
    throw new Error(`${table}: header says ${declaredCount} entries, found ${rows.length}`)
  }
  return { table, declaredCount, header, rows }
}

function expectTable(t: Se16Table, name: string, columns: string[]): void {
  if (t.table !== name) throw new Error(`expected SE16 table ${name}, found ${t.table}`)
  const missing = columns.filter(c => !t.header.includes(c))
  if (missing.length) throw new Error(`${name}: missing columns ${missing.join(', ')}`)
}

export interface VendorRow { lifnr: string, name: string, country: string, city: string, currency: string, line: number }

export function parseLfa1(text: string): VendorRow[] {
  const t = parseSe16(text)
  expectTable(t, 'LFA1', ['LIFNR', 'NAME1', 'LAND1', 'ORT01', 'WAERS'])
  return t.rows.map(({ line, fields: f }) => ({
    lifnr: toLifnr10(f.LIFNR!),
    name: f.NAME1!,
    country: f.LAND1!,
    city: f.ORT01!,
    currency: f.WAERS!,
    line,
  }))
}

export interface MaterialRow { matnr: string, type: string, group: string, description: string, uom: string, createdOn: string, line: number }

export function parseMara(text: string): MaterialRow[] {
  const t = parseSe16(text)
  expectTable(t, 'MARA', ['MATNR', 'MTART', 'MATKL', 'MAKTX', 'MEINS'])
  return t.rows.map(({ line, fields: f }) => ({
    matnr: toMatnr6(f.MATNR!),
    type: f.MTART!,
    group: f.MATKL!,
    description: f.MAKTX!,
    uom: f.MEINS!,
    createdOn: parseYyyymmdd(f.ERSDA ?? ''),
    line,
  }))
}

export interface FxRateRow { rateType: string, from: string, to: string, validFrom: string, rate: Decimal, line: number }

export function parseTcurr(text: string): FxRateRow[] {
  const t = parseSe16(text)
  expectTable(t, 'TCURR', ['KURST', 'FCURR', 'TCURR', 'GDATU', 'UKURS', 'FFACT', 'TFACT'])
  return t.rows.map(({ line, fields: f }) => ({
    rateType: f.KURST!,
    from: f.FCURR!,
    to: f.TCURR!,
    validFrom: gdatuToDate(f.GDATU!),
    // Rate per 1 unit of the foreign currency, adjusted by the ratio factors.
    rate: new Decimal(f.UKURS!).times(new Decimal(f.TFACT!)).dividedBy(new Decimal(f.FFACT!)),
    line,
  }))
}
