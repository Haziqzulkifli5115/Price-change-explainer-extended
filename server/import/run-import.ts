// The legacy import job: reads the SAP exports and the company Excel files (read-only),
// cross-checks them, and replaces the legacy mirror tables in ONE database transaction.
// If anything fails, the transaction rolls back and the previous data stays as it was;
// the import_runs row records the failure.
//
// Steps:
//   1. find the files and read them (size/extension checks, SHA-256 of each)
//   2. parse them with the pure parsers in this folder
//   3. map supplier names to SAP vendors, fill missing price units from SAP, label remarks
//   4. cross-check Excel against SAP ("SAP wins"); every disagreement becomes an issue
//   5. write everything in one transaction, then write docs/import-report.md
//   6. in the same transaction: check exported approved prices against the new SAP conditions
//      (server/review/sap-sync.ts); matches are confirmed, the rest become sap_not_updated issues
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import ExcelJS from 'exceljs'
import Decimal from 'decimal.js'
import { eq } from 'drizzle-orm'
import type { Db } from '../db/types'
import * as s from '../db/schema'
import { discoverFiles, EXPORT_FILES, readLegacyFile, type LegacyFile } from './files'
import { parseBomExport, parseCostedBomExport, parsePriceConditionsExport } from './sap-list'
import { parseLfa1, parseMara, parseTcurr } from './se16'
import { parsePriceList } from './price-list'
import { parseOldBom, type OldBomParse } from './old-bom'
import { buildSupplierMatcher } from './supplier-map'
import { classifyRemark } from './remark'
import {
  findExcelChangesNotInSap,
  findRemarkContradictions,
  resolveFullPrices,
  sapPriceUnitsByItem,
  type MappedPriceRow,
} from './reconcile'
import { buildReport, issueCounts } from './report'
import type { Issue } from './types'
import { toNumeric } from './values'
import { reconcileSapAfterImport, type SapSyncResult } from '../review/sap-sync'

export interface RunImportOptions {
  db: Db
  exportsDir: string
  companyDir: string
  /** Where to write the Markdown report; null to skip. */
  reportPath?: string | null
  log?: (msg: string, fields?: Record<string, unknown>) => void
  /** The clock for the SAP reconcile step (tests). */
  now?: Date
}

export interface ImportResult {
  runId: number
  costingDate: string | null
  rowCounts: Record<string, number>
  issueCounts: Record<string, number>
  checks: string[]
  reportWritten: string | null
  sapSync: SapSyncResult
}

const CSV_TXT = ['.csv', '.txt']
const XLSX = ['.xlsx']

async function loadWorkbook(file: LegacyFile): Promise<ExcelJS.Workbook> {
  const wb = new ExcelJS.Workbook()
  // Loaded from the bytes already read; exceljs reads values only and evaluates nothing.
  await wb.xlsx.load(file.bytes as unknown as ArrayBuffer)
  return wb
}

/** Steps 1-4: read and check everything, without touching the database. */
export async function readLegacyData(exportsDir: string, companyDir: string) {
  const found = await discoverFiles(exportsDir, companyDir)
  const files: LegacyFile[] = []
  const read = async (path: string, ref: string, ext: string[]) => {
    const f = await readLegacyFile(path, ref, ext)
    files.push(f)
    return f
  }
  const text = async (k: keyof typeof EXPORT_FILES) =>
    (await read(found.exports[k], `exports/${EXPORT_FILES[k]}`, CSV_TXT)).bytes.toString('utf8')

  const issues: Issue[] = []
  const checks: string[] = []

  // --- SAP exports ---
  const vendorsSap = parseLfa1(await text('lfa1'))
  const materials = parseMara(await text('mara'))
  const fx = parseTcurr(await text('tcurr'))
  const bom = parseBomExport(await text('bom'))
  const costed = parseCostedBomExport(await text('costedBom'))
  const conditions = parsePriceConditionsExport(await text('conditions'))
  const conditionsFile = `exports/${EXPORT_FILES.conditions}`

  const costingDate = costed.costingDate
  if (!costingDate) throw new Error('costed BOM export: "Costing date" not found in the report header')
  const known = new Set(materials.map(m => m.matnr))
  const unknownItem = (item: string, where: string, file: string, row: number | null, sheet: string | null = null) =>
    issues.push({ type: 'unknown_item', severity: 'error', item, message: `item ${item} (${where}) is not in SAP material master MARA`, sourceFile: file, sourceSheet: sheet, sourceRow: row })

  checks.push(check(bom.declaredTotal === bom.lines.length, `BOM export: ${bom.lines.length} lines read, report footer says ${bom.declaredTotal}`))
  checks.push(check(costed.declaredTotal === costed.lines.length, `Costed BOM export: ${costed.lines.length} lines read, report footer says ${costed.declaredTotal}`))
  const sums = new Map<string, Decimal>()
  for (const l of costed.lines) sums.set(l.product, (sums.get(l.product) ?? new Decimal(0)).plus(l.value))
  const totalsOk = costed.totals.filter(t => sums.get(t.product)?.equals(t.materialCost)).length
  checks.push(check(totalsOk === costed.totals.length, `Costed BOM: ${totalsOk} of ${costed.totals.length} product totals equal the sum of their lines`))
  const bomKeys = new Set(bom.lines.map(l => `${l.product}|${l.position}|${l.component}|${l.qty}`))
  const sameKeys = costed.lines.filter(l => bomKeys.has(`${l.product}|${l.position}|${l.component}|${l.qty}`)).length
  checks.push(check(sameKeys === bom.lines.length && costed.lines.length === bom.lines.length, `BOM and costed BOM: ${sameKeys} of ${bom.lines.length} lines have the same product, position, component and qty`))
  for (const l of bom.lines) {
    if (!known.has(l.component)) unknownItem(l.component, `BOM of ${l.product}`, `exports/${EXPORT_FILES.bom}`, l.line)
    if (!known.has(l.product)) unknownItem(l.product, 'BOM product', `exports/${EXPORT_FILES.bom}`, l.line)
  }
  for (const c of conditions) if (!known.has(c.material)) unknownItem(c.material, `condition of vendor ${c.vendor}`, conditionsFile, c.line)

  // --- Excel price lists ---
  const matchSupplier = buildSupplierMatcher(vendorsSap)
  const sapUnits = sapPriceUnitsByItem(conditions)
  const priceRows: MappedPriceRow[] = []
  const layouts: Record<string, number> = {}
  for (const pl of found.priceLists) {
    const parsed = parsePriceList(await loadWorkbook(await read(pl.path, pl.ref, XLSX)), pl.ref, pl.item)
    layouts[parsed.layout] = (layouts[parsed.layout] ?? 0) + 1
    issues.push(...parsed.issues)
    if (!known.has(pl.item)) unknownItem(pl.item, 'price list file', pl.ref, null)
    for (const row of parsed.rows) {
      const vendorLifnr = matchSupplier(row.supplierNameRaw)
      const ref = { item: row.item, sourceFile: row.sourceFile, sourceSheet: row.sourceSheet, sourceRow: row.sourceRow }
      if (!vendorLifnr) {
        issues.push({ type: 'unknown_supplier', severity: 'warning', vendor: row.supplierNameRaw, message: `supplier "${row.supplierNameRaw}" is not in SAP vendor master LFA1; row kept and flagged (remark: "${row.remarkRaw ?? ''}")`, ...ref })
      }
      let priceUnit = row.priceUnit
      let priceUnitSource: MappedPriceRow['priceUnitSource'] = priceUnit ? 'excel' : 'none'
      const sapUnit = sapUnits.get(row.item)
      if (!priceUnit && sapUnit) {
        priceUnit = sapUnit as 1 | 100 | 1000
        priceUnitSource = 'sap'
      }
      else if (priceUnit && sapUnit && priceUnit !== sapUnit) {
        issues.push({ type: 'unparseable_value', severity: 'warning', vendor: row.supplierNameRaw, message: `price unit ${priceUnit} in Excel differs from SAP price unit ${sapUnit} for this item`, ...ref })
      }
      if (row.isPendingReply) {
        issues.push({ type: 'pending_reply', severity: 'info', vendor: vendorLifnr ?? row.supplierNameRaw, message: `no reply yet from supplier (yellow row) for the quote effective ${row.effectiveDate ?? '?'}; remark: "${row.remarkRaw ?? ''}"`, ...ref })
      }
      priceRows.push({ ...row, vendorLifnr, priceUnit, priceUnitSource })
    }
  }
  checks.push(`Price lists: ${found.priceLists.length} files, layouts ${Object.entries(layouts).sort().map(([k, v]) => `${k}=${v}`).join(', ')}`)

  // --- Old product BOMs ---
  const oldBoms: OldBomParse[] = []
  for (const ob of found.oldBoms) {
    const parsed = parseOldBom(await loadWorkbook(await read(ob.path, ob.ref, XLSX)), ob.ref, ob.product, ob.fiscalYear)
    issues.push(...parsed.issues)
    for (const l of parsed.lines) if (!known.has(l.component)) unknownItem(l.component, `old BOM of ${ob.product}`, ob.ref, l.sourceRow, l.sourceSheet)
    for (const sp of parsed.suppliers) {
      if (!matchSupplier(sp.supplierNameRaw)) {
        issues.push({ type: 'unknown_supplier', severity: 'warning', item: sp.component, vendor: sp.supplierNameRaw, message: `supplier "${sp.supplierNameRaw}" in the old BOM is not in SAP vendor master LFA1`, sourceFile: ob.ref, sourceSheet: parsed.lines[0]?.sourceSheet ?? null, sourceRow: sp.sourceRow })
      }
    }
    const extSum = parsed.lines.reduce((a, l) => a.plus(l.extCost), new Decimal(0))
    if (!extSum.equals(parsed.header.totalMaterialCost)) {
      issues.push({ type: 'unparseable_value', severity: 'warning', item: ob.product, message: `old BOM line costs add up to ${extSum.toFixed()} but TOTAL MATERIAL COST says ${parsed.header.totalMaterialCost.toFixed()}`, sourceFile: ob.ref })
    }
    oldBoms.push(parsed)
  }

  // --- Cross-checks: SAP wins ---
  const resolvedPrices = resolveFullPrices(conditions, priceRows, conditionsFile)
  issues.push(...resolvedPrices.issues)
  issues.push(...findExcelChangesNotInSap(conditions, priceRows, costingDate))
  issues.push(...findRemarkContradictions(priceRows))
  const fromExcel = resolvedPrices.resolved.filter(c => c.fullPriceSource === 'excel').length
  checks.push(`Price conditions: ${fromExcel} of ${conditions.length} full prices taken from Excel, ${conditions.length - fromExcel} kept from SAP (${resolvedPrices.withoutExcelRow} without a matching Excel row)`)

  // Suppliers seen only in Excel get a synthetic vendor key so they can be listed and reviewed.
  const unknownNames = [...new Set(priceRows.filter(r => !r.vendorLifnr).map(r => r.supplierNameRaw))].sort()
  const vendors = [
    ...vendorsSap.map(v => ({ lifnr: v.lifnr, name: v.name, country: v.country, city: v.city, defaultCurrency: v.currency, knownInSap: true })),
    ...unknownNames.map((name, i) => ({ lifnr: `NEW${String(i + 1).padStart(7, '0')}`, name, country: null, city: null, defaultCurrency: null, knownInSap: false })),
  ]

  return { files, ignored: found.ignored, costingDate, vendors, materials, fx, bom, costed, resolved: resolvedPrices.resolved, conditionsFile, priceRows, oldBoms, issues, checks }
}

function sapSyncCheck(r: SapSyncResult): string {
  if (r.checked === 0) return 'SAP update check: no exported approved prices waiting for confirmation'
  return `SAP update check: ${r.checked} exported approved prices checked; ${r.confirmed.length} confirmed in SAP, ${r.waiting.length} still waiting (under 7 days), ${r.issues.length} not updated (see sap_not_updated)`
}

function check(ok: boolean, text: string): string {
  return `${ok ? 'OK' : 'FAILED'}: ${text}`
}

function* chunks<T>(rows: T[], size = 500): Generator<T[]> {
  for (let i = 0; i < rows.length; i += size) yield rows.slice(i, i + size)
}

const n = (d: Decimal | null) => (d === null ? null : toNumeric(d))

/** The whole job: read, check, replace the mirror tables in one transaction, write the report. */
export async function runImport(opts: RunImportOptions): Promise<ImportResult> {
  const log = opts.log ?? (() => {})
  const [run] = await opts.db.insert(s.importRuns).values({ status: 'running', exportsDir: opts.exportsDir, companyDir: opts.companyDir }).returning({ id: s.importRuns.id, startedAt: s.importRuns.startedAt })
  const runId = run!.id

  try {
    const data = await readLegacyData(opts.exportsDir, opts.companyDir)
    log('legacy files read', { files: data.files.length, issues: data.issues.length })
    const matchSapVendor = buildSupplierMatcher(data.vendors.filter(v => v.knownInSap))

    const rows = {
      vendors: data.vendors,
      materials: data.materials.map(m => ({ matnr: m.matnr, type: m.type, group: m.group, description: m.description, uom: m.uom })),
      bomLines: data.bom.lines.map(l => ({ product: l.product, position: l.position, component: l.component, qty: toNumeric(l.qty, 3), uom: l.uom, validFrom: l.validFrom, sourceLine: l.line })),
      sapCostedLines: data.costed.lines.map(l => ({ product: l.product, position: l.position, component: l.component, qty: toNumeric(l.qty, 3), unitCost: toNumeric(l.unitCost), value: toNumeric(l.value), currency: l.currency, sourceLine: l.line })),
      sapCostedTotals: data.costed.totals.map(t => ({ product: t.product, materialCost: toNumeric(t.materialCost), currency: t.currency, costingDate: data.costingDate, sourceLine: t.line })),
      priceConditions: data.resolved.map(c => ({
        vendor: c.vendor, material: c.material, validFrom: c.validFrom, validTo: c.validTo, currency: c.currency, priceUnit: c.priceUnit, uom: c.uom,
        sapPrice2dp: toNumeric(c.netPrice), fullPrice: toNumeric(c.fullPrice), fullPriceSource: c.fullPriceSource, sourceFile: data.conditionsFile, sourceLine: c.line,
      })),
      fxRates: data.fx.map(r => ({ fromCurrency: r.from, toCurrency: r.to, validFrom: r.validFrom, rate: toNumeric(r.rate), rateType: r.rateType, sourceLine: r.line })),
      priceListRows: data.priceRows.map(r => ({
        item: r.item, supplierNameRaw: r.supplierNameRaw, vendorLifnr: r.vendorLifnr, originRaw: r.originRaw, isFixedSupplier: r.isFixedSupplier,
        effectiveDate: r.effectiveDate, currency: r.currency, priceUnit: r.priceUnit, priceUnitSource: r.priceUnitSource, price: n(r.price), oldPrice: n(r.oldPrice),
        remarkRaw: r.remarkRaw, remarkQuality: classifyRemark(r.remarkRaw), isPendingReply: r.isPendingReply, receivedDate: r.receivedDate,
        sourceFile: r.sourceFile, sourceSheet: r.sourceSheet, sourceRow: r.sourceRow, layout: r.layout,
      })),
      oldBomHeaders: data.oldBoms.map(({ header: h }) => ({
        product: h.product, fiscalYear: h.fiscalYear, costingDate: h.costingDate, totalMaterialCost: toNumeric(h.totalMaterialCost),
        labour: toNumeric(h.labour), overhead: toNumeric(h.overhead), totalProductCost: toNumeric(h.totalProductCost), sourceFile: h.sourceFile,
      })),
      oldBomLines: data.oldBoms.flatMap(b => b.lines.map(l => ({
        product: l.product, position: l.position, component: l.component, qty: toNumeric(l.qty, 3), uom: l.uom,
        unitCostAvg: toNumeric(l.unitCostAvg), extCost: toNumeric(l.extCost), sourceFile: l.sourceFile, sourceSheet: l.sourceSheet, sourceRow: l.sourceRow,
      }))),
      oldBomSupplierPrices: data.oldBoms.flatMap(b => b.suppliers.map(sp => ({
        product: sp.product, component: sp.component, supplierNameRaw: sp.supplierNameRaw, vendorLifnr: matchSapVendor(sp.supplierNameRaw),
        currency: sp.currency, price: toNumeric(sp.price), priceUnit: sp.priceUnit, myrPerUnit: toNumeric(sp.myrPerUnit), sourceFile: sp.sourceFile, sourceRow: sp.sourceRow,
      }))),
    }
    const rowCounts = Object.fromEntries(Object.entries(rows).map(([k, v]) => [k, v.length]))
    const issues: Issue[] = [...data.issues]
    let sapSync: SapSyncResult = { checked: 0, confirmed: [], waiting: [], issues: [] }

    await opts.db.transaction(async (tx) => {
      // Replace the mirror: delete everything, then insert the fresh copy.
      for (const t of [s.vendors, s.materials, s.bomLines, s.sapCostedLines, s.sapCostedTotals, s.priceConditions, s.fxRates, s.priceListRows, s.oldBomHeaders, s.oldBomLines, s.oldBomSupplierPrices]) {
        await tx.delete(t)
      }
      for (const c of chunks(rows.vendors)) await tx.insert(s.vendors).values(c)
      for (const c of chunks(rows.materials)) await tx.insert(s.materials).values(c)
      for (const c of chunks(rows.bomLines)) await tx.insert(s.bomLines).values(c)
      for (const c of chunks(rows.sapCostedLines)) await tx.insert(s.sapCostedLines).values(c)
      for (const c of chunks(rows.sapCostedTotals)) await tx.insert(s.sapCostedTotals).values(c)
      for (const c of chunks(rows.priceConditions)) await tx.insert(s.priceConditions).values(c)
      for (const c of chunks(rows.fxRates)) await tx.insert(s.fxRates).values(c)
      for (const c of chunks(rows.priceListRows)) await tx.insert(s.priceListRows).values(c)
      for (const c of chunks(rows.oldBomHeaders)) await tx.insert(s.oldBomHeaders).values(c)
      for (const c of chunks(rows.oldBomLines)) await tx.insert(s.oldBomLines).values(c)
      for (const c of chunks(rows.oldBomSupplierPrices)) await tx.insert(s.oldBomSupplierPrices).values(c)
      // Keeping SAP in step: approved prices we exported, looked up in the SAP data just imported.
      const sync = await reconcileSapAfterImport(tx, runId, rows.priceConditions.map(c => ({
        vendor: c.vendor, material: c.material, validFrom: c.validFrom, currency: c.currency, priceUnit: c.priceUnit, sapPrice2dp: c.sapPrice2dp,
      })), opts.now ?? new Date())
      sapSync = sync.result
      issues.push(...sync.issues)
      for (const c of chunks(issues)) {
        await tx.insert(s.importIssues).values(c.map(i => ({ runId, ...i, item: i.item ?? null, vendor: i.vendor ?? null, sourceFile: i.sourceFile ?? null, sourceSheet: i.sourceSheet ?? null, sourceRow: i.sourceRow ?? null, submissionId: i.submissionId ?? null })))
      }
      await tx.update(s.importRuns).set({
        status: 'succeeded',
        finishedAt: new Date(),
        costingDate: data.costingDate,
        fileHashes: Object.fromEntries(data.files.map(f => [f.ref, f.sha256])),
        rowCounts,
        issueCounts: issueCounts(issues),
      }).where(eq(s.importRuns.id, runId))
    })
    const counts = issueCounts(issues)
    const checks = [...data.checks, sapSyncCheck(sapSync)]

    let reportWritten: string | null = null
    if (opts.reportPath) {
      const md = buildReport({ runId, startedAt: run!.startedAt, costingDate: data.costingDate, files: data.files, ignoredFiles: data.ignored, rowCounts, issues, checks })
      try {
        await mkdir(dirname(opts.reportPath), { recursive: true })
        await writeFile(opts.reportPath, md, 'utf8')
        reportWritten = opts.reportPath
      }
      catch (err) {
        // The data is already committed; a report that cannot be written is not a failed import.
        log('report not written', { path: opts.reportPath, err: err instanceof Error ? err.message : String(err) })
      }
    }
    return { runId, costingDate: data.costingDate, rowCounts, issueCounts: counts, checks, reportWritten, sapSync }
  }
  catch (err) {
    const message = shortError(err)
    await opts.db.update(s.importRuns).set({ status: 'failed', finishedAt: new Date(), error: message }).where(eq(s.importRuns.id, runId))
    throw new Error(message, { cause: err })
  }
}

/**
 * A short, log-safe error text. Drizzle wraps database errors in "Failed query: <whole SQL
 * with all values>"; the useful part is the database's own message in `cause`.
 */
export function shortError(err: unknown): string {
  const e = err instanceof Error ? err : new Error(String(err))
  const cause = e.cause instanceof Error ? e.cause.message : null
  const text = cause && e.message.startsWith('Failed query') ? `database error: ${cause}` : e.message
  return text.length > 500 ? `${text.slice(0, 500)}...` : text
}
