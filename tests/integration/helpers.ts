// Shared set-up for the integration tests: a fresh, empty database per test file, migrated and
// filled by the real import job from a pair of legacy-style folders.
//
// Database: NUXT_TEST_DATABASE_URL, else NUXT_DATABASE_URL (from the environment or .env). Its
// user must be allowed to create databases (the Docker and CI Postgres superuser is). The test
// database is "<that database>_test_<name>" and is dropped and recreated on every run, so the
// development data is never touched.
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import pg from 'pg'
import { drizzle } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import * as schema from '../../server/db/schema'
import type { Db } from '../../server/db/types'
import { runImport, type ImportResult } from '../../server/import/run-import'
import { compareProduct, currentCostingDate, costCurrentBom, loadSapCosting } from '../../server/costing/load'
import { sapCostedTotals } from '../../server/db/schema'
import { Dec } from '../../server/costing/decimal'

if (existsSync('.env') && typeof process.loadEnvFile === 'function') process.loadEnvFile('.env')

export function baseDatabaseUrl(): string | null {
  return process.env.NUXT_TEST_DATABASE_URL?.trim() || process.env.NUXT_DATABASE_URL?.trim() || null
}

export interface ImportedDb {
  db: Db
  result: ImportResult
  close: () => Promise<void>
}

/** A new, empty, migrated database "<base>_test_<name>" (dropped and recreated each run). */
export async function createFreshDb(name: string): Promise<{ db: Db, close: () => Promise<void> }> {
  const base = baseDatabaseUrl()
  if (!base) throw new Error('no database: set NUXT_TEST_DATABASE_URL or NUXT_DATABASE_URL')
  const url = new URL(base)
  const dbName = `${url.pathname.slice(1) || 'postgres'}_test_${name}`.replace(/[^a-z0-9_]/gi, '_')

  const admin = new pg.Client({ connectionString: base })
  await admin.connect()
  try {
    await admin.query(`drop database if exists "${dbName}" with (force)`)
    await admin.query(`create database "${dbName}"`)
  }
  finally {
    await admin.end()
  }

  url.pathname = `/${dbName}`
  const pool = new pg.Pool({ connectionString: url.toString(), max: 4 })
  const db = drizzle(pool, { schema })
  await migrate(db, { migrationsFolder: resolve('server/db/migrations') })
  return { db, close: () => pool.end() }
}

export async function importIntoFreshDb(name: string, exportsDir: string, companyDir: string): Promise<ImportedDb> {
  const { db, close } = await createFreshDb(name)
  const result = await runImport({ db, exportsDir: resolve(exportsDir), companyDir: resolve(companyDir), reportPath: null })
  return { db, result, close }
}

export interface ProductReproduction {
  product: string
  lines: number
  lineMismatches: string[]
  sapTotal: string
  recostedTotal: string
  oldBomTotal: string
  recostedOldTotal: string
  oldLineMismatches: string[]
}

/**
 * Re-costs every product in the database on SAP's costing date and on its old BOM's costing date
 * and lists every difference from SAP's costed lines/totals and the old BOM sheet.
 */
export async function reproduceAll(db: Db): Promise<ProductReproduction[]> {
  const date = await currentCostingDate(db)
  const products = (await db.select({ p: sapCostedTotals.product }).from(sapCostedTotals)).map(r => r.p).sort()
  const out: ProductReproduction[] = []
  for (const product of products) {
    const sap = await loadSapCosting(db, product)
    const costed = await costCurrentBom(db, product, date)
    const byPos = new Map(costed.lines.map(l => [l.position, l]))
    const lineMismatches = sap.lines.flatMap((s) => {
      const l = byPos.get(s.position)
      if (!l) return [`${s.position}: not re-costed`]
      if (l.component !== s.component || !l.unitCost.eq(s.unitCost) || !l.value.eq(s.value)) {
        return [`${s.position} ${s.component}: SAP ${s.unitCost}/${s.value}, re-costed ${l.unitCost.toFixed(5)}/${l.value.toFixed(4)}`]
      }
      return []
    })
    if (costed.lines.length !== sap.lines.length) lineMismatches.push(`re-costed ${costed.lines.length} lines, SAP has ${sap.lines.length}`)

    const { old, oldBom } = await compareProduct(db, product, date)
    const oldByPos = new Map(old.lines.map(l => [l.position, l]))
    const oldLineMismatches = oldBom.lines.flatMap((s) => {
      const l = oldByPos.get(s.position)!
      return l.unitCost.eq(s.unitCostAvg) && l.value.eq(s.extCost) ? [] : [`${s.position} ${s.component}: sheet ${s.unitCostAvg}/${s.extCost}, re-costed ${l.unitCost.toFixed(5)}/${l.value.toFixed(4)}`]
    })

    out.push({
      product,
      lines: sap.lines.length,
      lineMismatches,
      sapTotal: exact(sap.total!.materialCost),
      recostedTotal: exact(costed.materialCost),
      oldBomTotal: exact(oldBom.totalMaterialCost),
      recostedOldTotal: exact(old.materialCost),
      oldLineMismatches,
    })
  }
  return out
}

// Exact decimal text without trailing zeros ("61.600500" -> "61.6005"), so equal amounts give equal strings.
const exact = (v: string | Dec) => new Dec(v).toFixed()
