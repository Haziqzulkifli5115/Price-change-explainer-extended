// Imports sample_data/ with the real import job and proves the re-costing engine reproduces SAP:
//  - on SAP's costing date (01.12.2026): every line of SAP_EXPORT_COSTED_BOM (unit cost and value)
//    and every product's material cost, exactly;
//  - on the old BOM's costing date (31.12.2025): the TOTAL MATERIAL COST of each
//    OldBOM_FY2025_*.xlsx sheet (and every line's unit cost and ext. cost), exactly.
// Needs a PostgreSQL database (see helpers.ts); CI provides one as a service container.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { importIntoFreshDb, reproduceAll, type ImportedDb, type ProductReproduction } from './helpers'

describe('SAP reproduction on sample_data', () => {
  let imported: ImportedDb
  let results: ProductReproduction[]

  beforeAll(async () => {
    imported = await importIntoFreshDb('sample', 'sample_data/sap_exports', 'sample_data/company_excel')
    results = await reproduceAll(imported.db)
  }, 120_000)
  afterAll(async () => imported?.close())

  it('imports the sample with every consistency check passing', () => {
    expect(imported.result.checks.filter(c => c.startsWith('FAILED'))).toEqual([])
    expect(imported.result.costingDate).toBe('2026-12-01')
  })

  it('contains exactly the three sample products', () => {
    expect(results.map(r => r.product)).toEqual(['200001', '200004', '200009'])
  })

  it('re-costing on 01.12.2026 reproduces sap_costed_lines exactly', () => {
    for (const r of results) expect(r.lineMismatches, r.product).toEqual([])
    expect(results.reduce((n, r) => n + r.lines, 0)).toBe(52)
  })

  it('re-costing on 01.12.2026 reproduces sap_costed_totals exactly', () => {
    for (const r of results) expect(r.recostedTotal, r.product).toBe(r.sapTotal)
    expect(Object.fromEntries(results.map(r => [r.product, r.sapTotal]))).toEqual({ 200001: '61.6005', 200004: '56.139', 200009: '47.5909' })
  })

  it('re-costing on 31.12.2025 reproduces the old BOM TOTAL MATERIAL COST exactly', () => {
    for (const r of results) {
      expect(r.recostedOldTotal, r.product).toBe(r.oldBomTotal)
      expect(r.oldLineMismatches, r.product).toEqual([])
    }
    expect(Object.fromEntries(results.map(r => [r.product, r.oldBomTotal]))).toEqual({ 200001: '58.0214', 200004: '52.4988', 200009: '45.9105' })
  })
})
