// Cross-checks between the SAP exports and the Excel price lists. Pure functions.
//
// Rule: "SAP wins" (data-notes.md section 5, decision of 2026-12-05). The costing source is
// always the SAP condition. Excel is used only to recover the full 4-decimal price that the
// SAP export rounds to 2 decimals (data-notes 3.3), and only when it rounds to the SAP value.
// Every disagreement is reported as an issue, never silently fixed.
import type Decimal from 'decimal.js'
import type { PriceConditionRow } from './sap-list'
import type { PriceListRow } from './price-list'
import type { Issue } from './types'
import { round2 } from './values'
import { priceDirection, remarkContradiction } from './remark'

/** A price-list row after supplier mapping. */
export interface MappedPriceRow extends PriceListRow {
  vendorLifnr: string | null
  priceUnitSource: 'excel' | 'sap' | 'none'
}

export interface ResolvedCondition extends PriceConditionRow {
  fullPrice: Decimal
  fullPriceSource: 'excel' | 'sap'
}

const key = (material: string, vendor: string, date: string) => `${material}|${vendor}|${date}`

/** Fill the price unit of layouts A/D (no Per column) from SAP: the item's price unit there. */
export function sapPriceUnitsByItem(conditions: PriceConditionRow[]): Map<string, number> {
  const units = new Map<string, Set<number>>()
  for (const c of conditions) units.set(c.material, (units.get(c.material) ?? new Set()).add(c.priceUnit))
  const out = new Map<string, number>()
  for (const [item, set] of units) if (set.size === 1) out.set(item, [...set][0]!)
  return out
}

/**
 * For each SAP condition, find the Excel row with the same item, vendor and effective date.
 * If its price rounds (half-up, 2 decimals) to the SAP price, use the Excel digits; otherwise
 * keep the SAP value and report an excel_sap_price_mismatch.
 */
export function resolveFullPrices(
  conditions: PriceConditionRow[],
  priceRows: MappedPriceRow[],
  conditionsFile: string,
): { resolved: ResolvedCondition[], issues: Issue[], withoutExcelRow: number } {
  const excelByKey = new Map<string, MappedPriceRow>()
  for (const r of priceRows) {
    if (r.vendorLifnr && r.effectiveDate && r.price) excelByKey.set(key(r.item, r.vendorLifnr, r.effectiveDate), r)
  }
  const issues: Issue[] = []
  let withoutExcelRow = 0
  const resolved = conditions.map((c): ResolvedCondition => {
    const excel = excelByKey.get(key(c.material, c.vendor, c.validFrom))
    if (!excel) {
      withoutExcelRow++
      return { ...c, fullPrice: c.netPrice, fullPriceSource: 'sap' }
    }
    if (round2(excel.price!).equals(c.netPrice)) {
      return { ...c, fullPrice: excel.price!, fullPriceSource: 'excel' }
    }
    issues.push({
      type: 'excel_sap_price_mismatch',
      severity: 'warning',
      item: c.material,
      vendor: c.vendor,
      message: `Excel price ${excel.price!.toFixed()} ${excel.currency ?? ''} (effective ${c.validFrom}) does not match SAP ${c.netPrice.toFixed(2)} ${c.currency} (${conditionsFile} line ${c.line}). SAP price used.`,
      sourceFile: excel.sourceFile,
      sourceSheet: excel.sourceSheet,
      sourceRow: excel.sourceRow,
    })
    return { ...c, fullPrice: c.netPrice, fullPriceSource: 'sap' }
  })
  return { resolved, issues, withoutExcelRow }
}

/**
 * Excel rows up to the costing date that have no SAP condition starting on that date, and
 * whose price differs from the SAP price running on that date: a change typed in Excel that
 * was never entered in SAP. Rows that just repeat the running price ("unchanged") are fine.
 * Later rows (the 2027 quotes) are not checked: they are not due yet.
 */
export function findExcelChangesNotInSap(
  conditions: PriceConditionRow[],
  priceRows: MappedPriceRow[],
  costingDate: string,
): Issue[] {
  const starts = new Set(conditions.map(c => key(c.material, c.vendor, c.validFrom)))
  const issues: Issue[] = []
  for (const r of priceRows) {
    if (!r.vendorLifnr || !r.effectiveDate || !r.price || r.effectiveDate > costingDate) continue
    if (starts.has(key(r.item, r.vendorLifnr, r.effectiveDate))) continue
    const running = conditions.find(c =>
      c.material === r.item && c.vendor === r.vendorLifnr && c.validFrom <= r.effectiveDate! && r.effectiveDate! <= c.validTo)
    if (running && round2(r.price).equals(running.netPrice)) continue
    issues.push({
      type: 'excel_change_not_in_sap',
      severity: 'warning',
      item: r.item,
      vendor: r.vendorLifnr,
      message: running
        ? `Excel price ${r.price.toFixed()} ${r.currency ?? ''} effective ${r.effectiveDate} is not in SAP; SAP still has ${running.netPrice.toFixed(2)} ${running.currency} (valid ${running.validFrom} to ${running.validTo}). SAP price used. Remark: "${r.remarkRaw ?? ''}"`
        : `Excel price ${r.price.toFixed()} ${r.currency ?? ''} effective ${r.effectiveDate} has no SAP condition for this vendor and item on that date.`,
      sourceFile: r.sourceFile,
      sourceSheet: r.sourceSheet,
      sourceRow: r.sourceRow,
    })
  }
  return issues
}

/**
 * Remarks that contradict the price movement ("Volume discount" on an increase, "unchanged"
 * when the price moved). The previous price is the row's Old/Before price when the layout
 * has one, otherwise the same supplier's previous row (by date) in the same file.
 */
export function findRemarkContradictions(priceRows: MappedPriceRow[]): Issue[] {
  const issues: Issue[] = []
  const groups = new Map<string, MappedPriceRow[]>()
  for (const r of priceRows) {
    const supplier = r.vendorLifnr ?? r.supplierNameRaw.toUpperCase()
    const k = `${r.sourceFile}|${supplier}`
    groups.set(k, [...(groups.get(k) ?? []), r])
  }
  for (const rows of groups.values()) {
    const sorted = rows.filter(r => r.effectiveDate).sort((a, b) => a.effectiveDate!.localeCompare(b.effectiveDate!))
    let previous: Decimal | null = null
    for (const r of sorted) {
      const before = r.oldPrice ?? previous
      if (r.price && before) {
        const direction = priceDirection(before, r.price)
        const why = remarkContradiction(r.remarkRaw, direction)
        if (why) {
          issues.push({
            type: 'remark_contradicts_change',
            severity: 'info',
            item: r.item,
            vendor: r.vendorLifnr ?? r.supplierNameRaw,
            message: `${why}: "${r.remarkRaw}" (${before.toFixed()} -> ${r.price.toFixed()} ${r.currency ?? ''}, effective ${r.effectiveDate})`,
            sourceFile: r.sourceFile,
            sourceSheet: r.sourceSheet,
            sourceRow: r.sourceRow,
          })
        }
      }
      if (r.price) previous = r.price
    }
  }
  return issues
}
