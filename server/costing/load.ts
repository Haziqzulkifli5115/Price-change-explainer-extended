// Reads the costing inputs from the imported legacy mirror tables and runs the pure engines.
// The only file in server/costing/ that touches the database.
import { and, asc, eq, inArray, lte, gte } from 'drizzle-orm'
import type { Db } from '../db/types'
import { bomLines, fxRates, oldBomHeaders, oldBomLines, priceConditions, sapCostedLines, sapCostedTotals } from '../db/schema'
import { costBom, CostingError, type BomCosting, type BomLineInput, type PriceOverride } from './cost-bom'
import { compareCostings, type CostingComparison } from './compare'

/** The costing date of the imported SAP costed BOM (01.12.2026 in the legacy export). */
export async function currentCostingDate(db: Db): Promise<string> {
  const [row] = await db.select({ d: sapCostedTotals.costingDate }).from(sapCostedTotals).limit(1)
  if (!row?.d) throw new CostingError('no SAP costing date: run the import first')
  return row.d
}

/** Costs any list of BOM lines on a date from SAP conditions (full prices) and TCURR rates. */
export async function costLines(db: Db, lines: BomLineInput[], costingDate: string, overrides: PriceOverride[] = []): Promise<BomCosting> {
  const components = [...new Set(lines.map(l => l.component))]
  const conditions = components.length === 0
    ? []
    : await db.select({
        vendor: priceConditions.vendor,
        material: priceConditions.material,
        validFrom: priceConditions.validFrom,
        validTo: priceConditions.validTo,
        currency: priceConditions.currency,
        priceUnit: priceConditions.priceUnit,
        price: priceConditions.fullPrice,
      }).from(priceConditions).where(and(
        inArray(priceConditions.material, components),
        lte(priceConditions.validFrom, costingDate),
        gte(priceConditions.validTo, costingDate),
      ))
  const rates = await db.select({ fromCurrency: fxRates.fromCurrency, validFrom: fxRates.validFrom, rate: fxRates.rate })
    .from(fxRates).where(and(eq(fxRates.toCurrency, 'MYR'), eq(fxRates.rateType, 'M'), lte(fxRates.validFrom, costingDate)))
  return costBom({ lines, conditions, fxRates: rates, costingDate, overrides })
}

/** Today's BOM (SAP_EXPORT_BOM) costed on a date. */
export async function costCurrentBom(db: Db, product: string, costingDate: string, overrides: PriceOverride[] = []): Promise<BomCosting> {
  const lines = await db.select({ position: bomLines.position, component: bomLines.component, qty: bomLines.qty, uom: bomLines.uom })
    .from(bomLines).where(eq(bomLines.product, product)).orderBy(asc(bomLines.position))
  if (lines.length === 0) throw new CostingError(`product ${product} has no BOM lines`)
  return costLines(db, lines, costingDate, overrides)
}

export interface OldBom {
  product: string
  fiscalYear: number
  costingDate: string
  totalMaterialCost: string
  lines: (BomLineInput & { unitCostAvg: string, extCost: string })[]
}

/** The frozen FY costing sheet (OldBOM_FY2025_*.xlsx) as imported. */
export async function loadOldBom(db: Db, product: string): Promise<OldBom> {
  const [h] = await db.select().from(oldBomHeaders).where(eq(oldBomHeaders.product, product))
  if (!h) throw new CostingError(`product ${product} has no old BOM file`)
  const lines = await db.select({
    position: oldBomLines.position,
    component: oldBomLines.component,
    qty: oldBomLines.qty,
    uom: oldBomLines.uom,
    unitCostAvg: oldBomLines.unitCostAvg,
    extCost: oldBomLines.extCost,
  }).from(oldBomLines).where(eq(oldBomLines.product, product)).orderBy(asc(oldBomLines.position))
  return { product, fiscalYear: h.fiscalYear, costingDate: h.costingDate, totalMaterialCost: h.totalMaterialCost, lines }
}

export async function loadSapCosting(db: Db, product: string) {
  const [total] = await db.select().from(sapCostedTotals).where(eq(sapCostedTotals.product, product))
  const lines = await db.select().from(sapCostedLines).where(eq(sapCostedLines.product, product)).orderBy(asc(sapCostedLines.position))
  return { total: total ?? null, lines }
}

export interface ProductComparison {
  product: string
  old: BomCosting // old BOM lines re-costed on the old costing date
  current: BomCosting // today's BOM costed on the SAP costing date
  oldBom: OldBom
  comparison: CostingComparison
}

/**
 * FY2025 vs today. Both sides come from the same engine: the old BOM file's lines re-costed on
 * its costing date (31.12.2025, reproduces its TOTAL MATERIAL COST) and today's BOM on SAP's
 * costing date (01.12.2026, reproduces SAP's material cost). So both sides carry full supplier
 * detail for the comparison.
 */
export async function compareProduct(db: Db, product: string, currentDate?: string): Promise<ProductComparison> {
  const oldBom = await loadOldBom(db, product)
  const old = await costLines(db, oldBom.lines, oldBom.costingDate)
  const current = await costCurrentBom(db, product, currentDate ?? await currentCostingDate(db))
  return { product, old, current, oldBom, comparison: compareCostings(old, current) }
}
