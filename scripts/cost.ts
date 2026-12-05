// Prints a product's FY2025 vs current material cost comparison, for checking by eye.
//   npm run cost -- 200001            line table
//   npm run cost -- 200001 --detail   plus every supplier price used on both dates
// Reads the imported mirror tables (run `npm run import` first). Settings: NUXT_DATABASE_URL.
import { existsSync } from 'node:fs'
import pg from 'pg'
import { drizzle } from 'drizzle-orm/node-postgres'
import { inArray } from 'drizzle-orm'
import * as schema from '../server/db/schema'
import { compareProduct, loadSapCosting } from '../server/costing/load'
import type { RateUsed } from '../server/costing/cost-bom'
import type { Dec } from '../server/costing/decimal'

const args = process.argv.slice(2)
const product = args.find(a => !a.startsWith('--'))
const detail = args.includes('--detail')

function table(head: string[], rows: string[][], rightAlign: boolean[]) {
  const w = head.map((h, i) => Math.max(h.length, ...rows.map(r => r[i]!.length)))
  const fmt = (r: string[]) => r.map((c, i) => (rightAlign[i] ? c.padStart(w[i]!) : c.padEnd(w[i]!))).join('  ')
  console.log(fmt(head))
  console.log(w.map(n => '-'.repeat(n)).join('  '))
  rows.forEach(r => console.log(fmt(r)))
}
const signed = (d: Dec, dp: number) => (d.isPositive() && !d.isZero() ? '+' : '') + d.toFixed(dp)
const rates = (r: RateUsed[]) => r.filter(x => x.validFrom).map(x => `${x.currency} ${x.rate.toFixed()} (from ${x.validFrom})`).join(', ') || 'MYR only'

async function main() {
  if (!product || !/^\d{6}$/.test(product)) throw new Error('usage: npm run cost -- <6-digit product> [--detail]')
  if (existsSync('.env') && typeof process.loadEnvFile === 'function') process.loadEnvFile('.env')
  const url = process.env.NUXT_DATABASE_URL?.trim()
  if (!url) throw new Error('NUXT_DATABASE_URL is not set (see .env.example)')

  const pool = new pg.Pool({ connectionString: url, max: 2 })
  try {
    const db = drizzle(pool, { schema })
    const { old, current, oldBom, comparison: c } = await compareProduct(db, product)
    const sap = await loadSapCosting(db, product)
    const ids = [product, ...c.lines.map(l => l.component)]
    const names = new Map((await db.select().from(schema.materials).where(inArray(schema.materials.matnr, ids))).map(m => [m.matnr, m.description]))
    const vendors = new Map((await db.select().from(schema.vendors)).map(v => [v.lifnr, v.name]))

    console.log(`\nProduct ${product} ${names.get(product) ?? ''}`)
    console.log(`  FY${oldBom.fiscalYear}: costed ${old.costingDate}, rates ${rates(old.ratesUsed)}`)
    console.log(`  Now:    costed ${current.costingDate}, rates ${rates(current.ratesUsed)}\n`)

    table(
      ['Pos', 'Item', 'Description', 'Qty', 'Old unit', 'New unit', 'Delta', 'Contrib.', 'Share', 'Dir', 'Price eff.', 'FX eff.', 'Other'],
      c.lines.map(l => [
        l.position, l.component, (names.get(l.component) ?? '').slice(0, 24), l.newQty.toFixed(),
        l.oldUnitCost?.toFixed(5) ?? '-', l.newUnitCost?.toFixed(5) ?? '-', signed(l.delta, 5), signed(l.contribution, 4),
        l.share ? `${l.share.mul(100).toFixed(1)}%` : '-', l.direction,
        signed(l.priceEffect, 6), signed(l.fxEffect, 6), signed(l.mixEffect.add(l.quantityEffect).add(l.roundingEffect), 6),
      ]),
      [false, false, false, true, true, true, true, true, true, false, true, true, true],
    )

    const t = c.totals
    console.log(`\nMaterial cost  FY${oldBom.fiscalYear} ${c.oldMaterialCost.toFixed(4)}  ->  now ${c.newMaterialCost.toFixed(4)}   change ${signed(c.totalChange, 4)} (${c.percentChange ? signed(c.percentChange, 2) + '%' : '-'})`)
    console.log(`  = price ${signed(t.priceEffect, 6)} + FX ${signed(t.fxEffect, 6)} + supplier mix ${signed(t.mixEffect, 6)} + quantity ${signed(t.quantityEffect, 6)} + rounding ${signed(t.roundingEffect, 6)}`)
    for (const f of c.fxByCurrency) console.log(`  FX ${f.currency} ${f.oldRate.toFixed()} -> ${f.newRate.toFixed()}: ${signed(f.effect, 6)}`)

    const okOld = c.oldMaterialCost.eq(oldBom.totalMaterialCost)
    const okNew = sap.total ? c.newMaterialCost.eq(sap.total.materialCost) : false
    const sapLines = new Map(sap.lines.map(l => [l.position, l]))
    const lineMatches = current.lines.filter((l) => {
      const s = sapLines.get(l.position)
      return s && l.unitCost.eq(s.unitCost) && l.value.eq(s.value)
    }).length
    console.log(`\nCheck: FY${oldBom.fiscalYear} total vs old BOM file ${oldBom.totalMaterialCost}: ${okOld ? 'MATCH' : 'DIFFERENT'}`)
    console.log(`Check: current total vs SAP ${sap.total?.materialCost ?? '(none)'}: ${okNew ? 'MATCH' : 'DIFFERENT'}; lines ${lineMatches}/${sap.lines.length} match`)

    if (detail) {
      console.log('\nSupplier prices (old -> new):')
      for (const l of c.lines) {
        console.log(`  ${l.position} ${l.component} ${names.get(l.component) ?? ''}`)
        for (const s of l.suppliers) {
          const side = (p: typeof s.old) => (p ? `${p.currency} ${p.price.toFixed(4)}/${p.priceUnit} @${p.rate.toFixed()} = ${p.myrPerUnit.toDecimalPlaces(6).toFixed(6)}` : '-')
          console.log(`    ${s.vendor} ${(vendors.get(s.vendor) ?? '').slice(0, 26).padEnd(26)} ${s.status.padEnd(9)} ${side(s.old)}  ->  ${side(s.new)}   price ${signed(s.priceEffect, 6)} FX ${signed(s.fxEffect, 6)}`)
        }
      }
    }
    return okOld && okNew ? 0 : 2
  }
  finally {
    await pool.end()
  }
}

main().then(code => process.exit(code), (err) => {
  console.error(err instanceof Error ? err.message : String(err))
  process.exit(1)
})

