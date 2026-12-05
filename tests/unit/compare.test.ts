import { describe, expect, it } from 'vitest'
import { costBom, type BomLineInput, type FxRateInput, type PriceConditionInput } from '../../server/costing/cost-bom'
import { compareCostings, type LineComparison } from '../../server/costing/compare'
import { sum } from '../../server/costing/decimal'

const OLD = '2025-12-31'
const NEW = '2026-12-01'
const FX: FxRateInput[] = [
  { fromCurrency: 'USD', validFrom: '2025-10-01', rate: '4.20' },
  { fromCurrency: 'EUR', validFrom: '2025-10-01', rate: '4.95' },
  { fromCurrency: 'CNY', validFrom: '2025-10-01', rate: '0.595' },
  { fromCurrency: 'USD', validFrom: '2026-10-01', rate: '4.28' },
  { fromCurrency: 'EUR', validFrom: '2026-10-01', rate: '5.02' },
  { fromCurrency: 'CNY', validFrom: '2026-10-01', rate: '0.60' },
]
// A price that changed on 2026-01-01: `before` until then, `after` from then (after = null: unchanged).
function priceHistory(vendor: string, material: string, currency: string, before: string, after: string | null, priceUnit = 1): PriceConditionInput[] {
  if (after === null) return [{ vendor, material, currency, priceUnit, price: before, validFrom: '2024-01-01', validTo: '9999-12-31' }]
  return [
    { vendor, material, currency, priceUnit, price: before, validFrom: '2024-01-01', validTo: '2025-12-31' },
    { vendor, material, currency, priceUnit, price: after, validFrom: '2026-01-01', validTo: '9999-12-31' },
  ]
}

const conditions: PriceConditionInput[] = [
  // 0010: two currencies, one price change, one supplier dropped and one added.
  ...priceHistory('A', '100001', 'MYR', '1.0000', '1.1000'),
  ...priceHistory('B', '100001', 'USD', '0.3333', null), // unchanged price: FX effect only
  { vendor: 'C', material: '100001', currency: 'EUR', priceUnit: 1, price: '0.2000', validFrom: '2024-01-01', validTo: '2026-06-30' }, // dropped
  { vendor: 'D', material: '100001', currency: 'CNY', priceUnit: 1, price: '1.5000', validFrom: '2026-07-01', validTo: '9999-12-31' }, // added
  // 0020: single supplier, price went down.
  ...priceHistory('E', '100002', 'MYR', '2.5000', '2.1000'),
  // 0030: per-1000 USD item, qty 12.
  ...priceHistory('F', '100003', 'USD', '4.6000', '4.9000', 1000),
  // 0040: single fixed MYR supplier, qty 2.
  ...priceHistory('G', '100004', 'MYR', '1.0300', '1.5800'),
]
const lines: BomLineInput[] = [
  { position: '0010', component: '100001', qty: '3' },
  { position: '0020', component: '100002', qty: '1' },
  { position: '0030', component: '100003', qty: '12' },
  { position: '0040', component: '100004', qty: '2' },
]
const oldCosting = costBom({ lines, conditions, fxRates: FX, costingDate: OLD })
const newCosting = costBom({ lines, conditions, fxRates: FX, costingDate: NEW })
const c = compareCostings(oldCosting, newCosting)
const line = (pos: string) => c.lines.find(l => l.position === pos)!
const parts = (l: LineComparison) => l.priceEffect.add(l.fxEffect).add(l.mixEffect).add(l.quantityEffect).add(l.roundingEffect)

describe('compareCostings', () => {
  it('the parts of every line add up exactly to its contribution, and the lines to the total change', () => {
    for (const l of c.lines) {
      expect(parts(l).eq(l.contribution), `line ${l.position}`).toBe(true)
      expect(l.contribution.eq(l.newValue.minus(l.oldValue))).toBe(true)
      expect(l.priceEffect.eq(sum(l.suppliers.map(s => s.priceEffect)))).toBe(true)
      expect(l.fxEffect.eq(sum(l.fxEffects.map(f => f.effect)))).toBe(true)
    }
    expect(c.totalChange.eq(newCosting.materialCost.minus(oldCosting.materialCost))).toBe(true)
    expect(sum(c.lines.map(l => l.contribution)).eq(c.totalChange)).toBe(true)
    const t = c.totals
    expect(t.priceEffect.add(t.fxEffect).add(t.mixEffect).add(t.quantityEffect).add(t.roundingEffect).eq(c.totalChange)).toBe(true)
    expect(sum(c.fxByCurrency.map(f => f.effect)).eq(t.fxEffect)).toBe(true)
  })

  it('splits a multi-supplier line into price, FX and supplier-mix effects', () => {
    const l = line('0010')
    expect(l.suppliers.map(s => [s.vendor, s.status])).toEqual([['A', 'changed'], ['B', 'unchanged'], ['C', 'removed'], ['D', 'added']])
    // A: 3 x (1.10 - 1.00) x 1 / 3 suppliers now = 0.1
    expect(l.suppliers[0]!.priceEffect.toFixed(6)).toBe('0.100000')
    // B: price unchanged, 3 x 0.3333 x (4.28 - 4.20) / 3 = 0.026664
    expect(l.suppliers[1]!.priceEffect.toFixed(6)).toBe('0.000000')
    expect(l.suppliers[1]!.fxEffect.toFixed(6)).toBe('0.026664')
    expect(l.fxEffects).toEqual([expect.objectContaining({ currency: 'USD', effect: l.suppliers[1]!.fxEffect })])
    expect(l.mixEffect.isZero()).toBe(false)
    expect(l.quantityEffect.isZero()).toBe(true)
    expect(l.share!.toNumber()).toBeGreaterThan(0)
  })

  it('an item that went down', () => {
    const l = line('0020')
    expect(l).toMatchObject({ direction: 'down' })
    expect(l.oldUnitCost!.toFixed(5)).toBe('2.50000')
    expect(l.newUnitCost!.toFixed(5)).toBe('2.10000')
    expect(l.delta.toFixed(5)).toBe('-0.40000')
    expect(l.contribution.toFixed(4)).toBe('-0.4000')
    expect(l.priceEffect.toFixed(6)).toBe('-0.400000')
    expect(l.share!.isNegative()).toBe(true)
  })

  it('a single fixed supplier in MYR: the whole change is its price effect', () => {
    const l = line('0040')
    expect(l.suppliers).toHaveLength(1)
    expect(l.direction).toBe('up')
    expect(l.contribution.toFixed(4)).toBe('1.1000') // 2 x (1.58 - 1.03)
    expect(l.priceEffect.toFixed(6)).toBe('1.100000')
    expect([l.fxEffect, l.mixEffect, l.quantityEffect, l.roundingEffect].every(x => x.isZero())).toBe(true)
    expect(l.share!.toFixed(6)).toBe(l.contribution.div(c.totalChange).toDecimalPlaces(6).toFixed(6))
  })

  it('a per-1000 USD item: price at the old rate, FX on the new price', () => {
    const l = line('0030')
    // price: 12 x (4.90 - 4.60) / 1000 x 4.20 = 0.01512; FX: 12 x 4.90 / 1000 x 0.08 = 0.004704
    expect(l.priceEffect.toFixed(6)).toBe('0.015120')
    expect(l.fxEffect.toFixed(6)).toBe('0.004704')
    expect(parts(l).eq(l.contribution)).toBe(true)
  })

  it('a line that is the same on both dates', () => {
    const same = compareCostings(oldCosting, oldCosting)
    expect(same.totalChange.isZero()).toBe(true)
    expect(same.lines.every(l => l.direction === 'same' && l.share === null && l.contribution.isZero())).toBe(true)
  })

  it('a component added to the BOM is all quantity effect', () => {
    const bigger = costBom({ lines: [...lines, { position: '0050', component: '100002', qty: '1' }], conditions, fxRates: FX, costingDate: NEW })
    const l = compareCostings(newCosting, bigger).lines.find(x => x.position === '0050')!
    expect(l.oldUnitCost).toBeNull()
    expect(l.quantityEffect.eq(l.contribution)).toBe(true)
    expect(l.contribution.toFixed(4)).toBe('2.1000')
  })
})
