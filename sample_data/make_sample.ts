// Builds sample_data/ from the legacy folders: a small, fictional cut-down copy that anyone can
// import (SUBMISSION.md 3.6). Run with:  npm run make-sample
//
// Reads (never writes) NUXT_LEGACY_EXPORTS_DIR and NUXT_LEGACY_COMPANY_DIR (from .env), and writes
//   sample_data/sap_exports/       the 6 SAP export files, filtered line by line
//   sample_data/company_excel/     price_lists/ and Old Product Bom/, Excel files copied unchanged
// (Folder names differ from the legacy "exports" / "company_files" because .gitignore ignores those.)
//
// Filtering keeps every line of the original layout (title block, page headers, underlines, CRLF)
// and drops only the data rows that are not about the sample. Counts the files declare are
// recalculated so the importer's consistency checks still pass:
//   SAP lists: "*" per-product / per-vendor lines and the "**" grand total;
//   SE16 dumps: "Number of entries selected".
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseSapList } from '../server/import/sap-list'
import { toLifnr10, toMatnr6 } from '../server/import/values'

/** The finished products in the sample. Only these, never the evaluation products. */
const SAMPLE_PRODUCTS = ['200001', '200004', '200009'] as const

const HERE = dirname(fileURLToPath(import.meta.url))
const OUT_EXPORTS = join(HERE, 'sap_exports')
const OUT_COMPANY = join(HERE, 'company_excel')

const products = new Set<string>(SAMPLE_PRODUCTS)

function readText(dir: string, name: string) {
  return readFileSync(join(dir, name), 'latin1') // the exports are plain ASCII; latin1 round-trips every byte
}
function writeText(name: string, text: string) {
  writeFileSync(join(OUT_EXPORTS, name), text, 'latin1')
}

/**
 * Filters an SAP list: keeps every non-data line, the data rows `keepRow` accepts, and the "*"
 * summary lines `summary` returns a (possibly rewritten) line for. The "**" grand total gets the
 * new row count.
 */
function filterSapList(
  text: string,
  required: string[],
  keepRow: (fields: Record<string, string>) => boolean,
  summary: (line: string, fields: string[], kept: Record<string, string>[]) => string | null,
): { text: string, kept: Record<string, string>[] } {
  const lines = text.split('\r\n')
  const list = parseSapList(text, required)
  const rowAt = new Map(list.rows.map(r => [r.line, r.fields]))
  const summaryAt = new Map(list.summaries.map(s => [s.line, s.fields]))
  const kept: Record<string, string>[] = []
  const out: string[] = []
  lines.forEach((line, i) => {
    const n = i + 1
    const row = rowAt.get(n)
    if (row) {
      if (keepRow(row)) {
        kept.push(row)
        out.push(line)
      }
      return
    }
    const s = summaryAt.get(n)
    if (!s) return void out.push(line)
    if (s[0] === '**') {
      // "**;;;Total lines;214;;;" -> the first whole-number field is the count.
      const idx = s.findIndex(f => /^\d+$/.test(f.trim()))
      if (idx < 0) throw new Error(`line ${n}: no count in the grand total line`)
      out.push(line.split(';').map((f, j) => (j === idx ? String(kept.length) : f)).join(';'))
      return
    }
    const rewritten = summary(line, s, kept)
    if (rewritten !== null) out.push(rewritten)
  })
  return { text: out.join('\r\n'), kept }
}

/** "*;;;Components for 000000000000200001:;15;;;" belongs to the product in its label. */
function summaryProduct(fields: string[]): string | null {
  const m = fields.map(f => /(\d{18})/.exec(f)).find(Boolean)
  return m ? toMatnr6(m[1]!) : null
}

function filterSe16(text: string, keyColumn: string, keep: (key: string) => boolean): string {
  const lines = text.split('\r\n')
  const header = lines[3]!.split('\t').map(h => h.trim())
  const k = header.indexOf(keyColumn)
  if (k < 0) throw new Error(`SE16 header has no ${keyColumn}`)
  const out = lines.slice(0, 4)
  let count = 0
  for (const line of lines.slice(4)) {
    if (!line.trim()) {
      out.push(line)
      continue
    }
    if (keep(line.split('\t')[k]!.trim())) {
      out.push(line)
      count++
    }
  }
  out[1] = out[1]!.replace(/(Number of entries selected:\s*)\d+/, `$1${count}`)
  return out.join('\r\n')
}

function main() {
  if (existsSync('.env') && typeof process.loadEnvFile === 'function') process.loadEnvFile('.env')
  const exportsDir = process.env.NUXT_LEGACY_EXPORTS_DIR?.trim()
  const companyDir = process.env.NUXT_LEGACY_COMPANY_DIR?.trim()
  if (!exportsDir || !companyDir) throw new Error('set NUXT_LEGACY_EXPORTS_DIR and NUXT_LEGACY_COMPANY_DIR (see .env.example)')
  const src = { exports: resolve(exportsDir), company: resolve(companyDir) }
  if ([OUT_EXPORTS, OUT_COMPANY].some(o => o.startsWith(src.exports) || o.startsWith(src.company))) {
    throw new Error('the sample must not be written inside the legacy folders')
  }

  rmSync(OUT_EXPORTS, { recursive: true, force: true })
  rmSync(OUT_COMPANY, { recursive: true, force: true })
  mkdirSync(OUT_EXPORTS, { recursive: true })
  mkdirSync(join(OUT_COMPANY, 'price_lists'), { recursive: true })
  mkdirSync(join(OUT_COMPANY, 'Old Product Bom'), { recursive: true })

  // 1. BOM: the sample products' lines; their components are the sample items.
  const items = new Set<string>()
  const bom = filterSapList(
    readText(src.exports, 'SAP_EXPORT_BOM.csv'),
    ['Product', 'Item', 'Component', 'Qty'],
    (f) => {
      if (!products.has(toMatnr6(f.Product!))) return false
      items.add(toMatnr6(f.Component!))
      return true
    },
    (line, fields) => (products.has(summaryProduct(fields) ?? '') ? line : null),
  )
  writeText('SAP_EXPORT_BOM.csv', bom.text)

  // 2. Costed BOM: same products; the "*" line per product is its material cost.
  writeText('SAP_EXPORT_COSTED_BOM.csv', filterSapList(
    readText(src.exports, 'SAP_EXPORT_COSTED_BOM.csv'),
    ['Product', 'Item', 'Component', 'Unit cost', 'Value'],
    f => products.has(toMatnr6(f.Product!)),
    (line, fields) => (products.has(summaryProduct(fields) ?? '') ? line : null),
  ).text)

  // 3. Price conditions: every condition (all dates) of the sample items; the vendors that occur
  //    are the sample vendors. "*;;;Vendor 0000100001:;11;..." gets that vendor's new row count.
  const vendors = new Set<string>()
  writeText('SAP_EXPORT_PRICE_CONDITIONS.csv', filterSapList(
    readText(src.exports, 'SAP_EXPORT_PRICE_CONDITIONS.csv'),
    ['Vendor', 'Material', 'Net price'],
    (f) => {
      if (!items.has(toMatnr6(f.Material!))) return false
      vendors.add(toLifnr10(f.Vendor!))
      return true
    },
    (line, fields, kept) => {
      const vendor = fields.map(f => /Vendor (\d{10})/.exec(f)?.[1]).find(Boolean)
      if (!vendor) return line
      const count = kept.filter(r => toLifnr10(r.Vendor!) === vendor).length
      if (count === 0) return null
      const idx = fields.findIndex(f => /^\d+$/.test(f.trim()))
      return line.split(';').map((f, j) => (j === idx ? String(count) : f)).join(';')
    },
  ).text)

  // 4. SE16 master data: sample vendors, sample items + products; all exchange rates.
  writeText('SE16_LFA1.txt', filterSe16(readText(src.exports, 'SE16_LFA1.txt'), 'LIFNR', k => vendors.has(toLifnr10(k))))
  writeText('SE16_MARA.txt', filterSe16(readText(src.exports, 'SE16_MARA.txt'), 'MATNR', k => items.has(toMatnr6(k)) || products.has(toMatnr6(k))))
  writeText('SE16_TCURR.txt', readText(src.exports, 'SE16_TCURR.txt'))

  // 5. Excel files, copied byte for byte.
  const copied = { priceLists: 0, oldBoms: 0 }
  for (const f of readdirSync(join(src.company, 'price_lists'))) {
    const m = /^PriceList_(\d{6})_.+\.xlsx$/i.exec(f)
    if (m && items.has(m[1]!)) {
      copyFileSync(join(src.company, 'price_lists', f), join(OUT_COMPANY, 'price_lists', f))
      copied.priceLists++
    }
  }
  for (const f of readdirSync(join(src.company, 'Old Product Bom'))) {
    const m = /^OldBOM_FY\d{4}_(\d{6})_.+\.xlsx$/i.exec(f)
    if (m && products.has(m[1]!)) {
      copyFileSync(join(src.company, 'Old Product Bom', f), join(OUT_COMPANY, 'Old Product Bom', f))
      copied.oldBoms++
    }
  }

  if (copied.priceLists !== items.size) throw new Error(`expected ${items.size} price lists, copied ${copied.priceLists}`)
  if (copied.oldBoms !== products.size) throw new Error(`expected ${products.size} old BOM files, copied ${copied.oldBoms}`)
  console.log(`Sample written to ${HERE}`)
  console.log(`  products ${[...products].join(', ')}; ${items.size} items; ${vendors.size} vendors; ${bom.kept.length} BOM lines`)
  console.log(`  ${copied.priceLists} price lists, ${copied.oldBoms} old BOM files`)
}

main()
