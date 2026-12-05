// The same reproduction for EVERY product in the real legacy folders. Runs only when
// NUXT_LEGACY_EXPORTS_DIR and NUXT_LEGACY_COMPANY_DIR are set (environment or .env) and never in CI
// (the legacy data is not in the repository). Product numbers are read from the data, not listed here.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { baseDatabaseUrl, importIntoFreshDb, reproduceAll, type ImportedDb, type ProductReproduction } from './helpers'

const exportsDir = process.env.NUXT_LEGACY_EXPORTS_DIR?.trim()
const companyDir = process.env.NUXT_LEGACY_COMPANY_DIR?.trim()
const enabled = Boolean(exportsDir && companyDir && baseDatabaseUrl() && !process.env.CI)

describe.skipIf(!enabled)('SAP reproduction on the real legacy folders (all products)', () => {
  let imported: ImportedDb
  let results: ProductReproduction[]

  beforeAll(async () => {
    imported = await importIntoFreshDb('legacy', exportsDir!, companyDir!)
    results = await reproduceAll(imported.db)
  }, 300_000)
  afterAll(async () => imported?.close())

  it('imports with every consistency check passing', () => {
    expect(imported.result.checks.filter(c => c.startsWith('FAILED'))).toEqual([])
  })

  it('reproduces every SAP costed line and product total on SAP\'s costing date', () => {
    expect(results.length).toBeGreaterThan(0)
    for (const r of results) {
      expect(r.lineMismatches, r.product).toEqual([])
      expect(r.recostedTotal, r.product).toBe(r.sapTotal)
    }
  })

  it('reproduces every old BOM TOTAL MATERIAL COST (and line) on the old costing date', () => {
    for (const r of results) {
      expect(r.recostedOldTotal, r.product).toBe(r.oldBomTotal)
      expect(r.oldLineMismatches, r.product).toEqual([])
    }
  })
})
