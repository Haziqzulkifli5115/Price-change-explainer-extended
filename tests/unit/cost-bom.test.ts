import { describe, expect, it } from 'vitest'
import { costBom, CostingError, lineValue, rateOn, type FxRateInput, type PriceConditionInput } from '../../server/costing/cost-bom'
import { Dec } from '../../server/costing/decimal'

const D = '2026-12-01'
const FX: FxRateInput[] = [
  { fromCurrency: 'EUR', validFrom: '2026-07-01', rate: '4.99' },
  { fromCurrency: 'EUR', validFrom: '2026-10-01', rate: '5.02' },
  { fromCurrency: 'USD', validFrom: '2026-10-01', rate: '4.28' },
  { fromCurrency: 'CNY', validFrom: '2026-10-01', rate: '0.60' },
  { fromCurrency: 'EUR', validFrom: '2027-01-01', rate: '9.99' }, // future: must be ignored
]
const cond = (vendor: string, material: string, currency: string, price: string, priceUnit = 1, validFrom = '2026-01-01', validTo = '9999-12-31'): PriceConditionInput =>
  ({ vendor, material, currency, price, priceUnit, validFrom, validTo })

describe('costBom: the SAP rule (data-notes 3.1)', () => {
  it('worked example 100005: ANGGUN MYR 0.7637 and STUTTGART EUR 0.1268 x 5.02 give 0.70012', () => {
    const r = costBom({
      lines: [{ position: '0010', component: '100005', qty: '1' }],
      conditions: [cond('0000100009', '100005', 'MYR', '0.7637'), cond('0000100015', '100005', 'EUR', '0.1268')],
      fxRates: FX,
      costingDate: D,
    })
    const [line] = r.lines
    expect(line!.suppliers.map(s => s.myrPerUnit.toFixed())).toEqual(['0.7637', '0.636536'])
    expect(line!.averageUnrounded.toFixed()).toBe('0.700118')
    expect(line!.unitCost.toFixed(5)).toBe('0.70012')
    expect(line!.value.toFixed(4)).toBe('0.7001')
    expect(r.materialCost.toFixed(4)).toBe('0.7001')
    expect(line!.suppliers[1]).toMatchObject({ vendor: '0000100015', currency: 'EUR', priceUnit: 1, rateValidFrom: '2026-10-01', source: 'condition' })
  })

  it('per-1000 item: price is divided by the price unit before averaging', () => {
    const r = costBom({
      lines: [{ position: '0130', component: '100043', qty: '12' }],
      conditions: [cond('0000100004', '100043', 'MYR', '18.5000', 1000), cond('0000100018', '100043', 'USD', '4.6000', 1000)],
      fxRates: FX,
      costingDate: D,
    })
    const [line] = r.lines
    // 18.50 / 1000 = 0.0185; 4.60 x 4.28 / 1000 = 0.019688; average 0.019094
    expect(line!.suppliers.map(s => s.myrPerUnit.toFixed())).toEqual(['0.0185', '0.019688'])
    expect(line!.unitCost.toFixed(5)).toBe('0.01909')
    expect(line!.value.toFixed(4)).toBe('0.2291') // 12 x 0.01909 = 0.22908
  })

  it('CNY item: converted at the CNY rate', () => {
    const r = costBom({ lines: [{ position: '0010', component: '100020', qty: '1' }], conditions: [cond('0000100010', '100020', 'CNY', '1.0497')], fxRates: FX, costingDate: D })
    expect(r.lines[0]!.unitCost.toFixed(5)).toBe('0.62982') // 1.0497 x 0.60
    expect(r.ratesUsed).toEqual([{ currency: 'CNY', rate: new Dec('0.60'), validFrom: '2026-10-01' }])
  })

  it('rate date rule: the latest valid-from on or before the costing date, never a future one', () => {
    expect(rateOn(FX, 'EUR', '2026-09-30')).toMatchObject({ validFrom: '2026-07-01' })
    expect(rateOn(FX, 'EUR', '2026-10-01')).toMatchObject({ validFrom: '2026-10-01' }) // the valid-from day itself counts
    expect(rateOn(FX, 'EUR', '2026-12-31').rate.toFixed()).toBe('5.02')
    expect(rateOn(FX, 'MYR', D)).toMatchObject({ validFrom: null })
    expect(() => rateOn(FX, 'EUR', '2026-06-30')).toThrow(CostingError)
  })

  it('only conditions valid on the costing date count (all vendors, from and to inclusive)', () => {
    const r = costBom({
      lines: [{ position: '0010', component: '100001', qty: '1' }],
      conditions: [
        cond('A', '100001', 'MYR', '1.0000', 1, '2025-01-01', '2025-12-31'), // expired
        cond('A', '100001', 'MYR', '2.0000', 1, '2026-01-01', '2026-12-01'), // ends on D: counts
        cond('B', '100001', 'MYR', '4.0000', 1, '2026-12-01'), // starts on D: counts
        cond('C', '100001', 'MYR', '9.0000', 1, '2026-12-02'), // starts after D
        cond('D', '100099', 'MYR', '9.0000'), // another item
      ],
      fxRates: FX,
      costingDate: D,
    })
    expect(r.lines[0]!.suppliers.map(s => s.vendor)).toEqual(['A', 'B'])
    expect(r.lines[0]!.unitCost.toFixed(5)).toBe('3.00000')
  })

  it('overrides replace a vendor\'s price or add a vendor', () => {
    const r = costBom({
      lines: [{ position: '0010', component: '100001', qty: '2' }],
      conditions: [cond('A', '100001', 'MYR', '2.0000'), cond('B', '100001', 'MYR', '4.0000')],
      fxRates: FX,
      costingDate: D,
      overrides: [
        { vendor: 'B', material: '100001', currency: 'MYR', priceUnit: 1, price: '5.0000', reference: 'submission 1' },
        { vendor: 'N', material: '100001', currency: 'USD', priceUnit: 1, price: '1.0000' },
      ],
    })
    const s = r.lines[0]!.suppliers
    expect(s.map(x => [x.vendor, x.source, x.price.toFixed()])).toEqual([['A', 'condition', '2'], ['B', 'override', '5'], ['N', 'override', '1']])
    expect(r.lines[0]!.unitCost.toFixed(5)).toBe('3.76000') // (2 + 5 + 4.28) / 3
    expect(r.materialCost.toFixed(4)).toBe('7.5200')
  })

  it('refuses an item without any valid price', () => {
    expect(() => costBom({ lines: [{ position: '0010', component: '100001', qty: '1' }], conditions: [], fxRates: FX, costingDate: D })).toThrow(/no price valid/)
  })
})

describe('lineValue: qty x unit cost to 4 decimals', () => {
  const v = (q: string, u: string) => lineValue(new Dec(q), new Dec(u)).toFixed(4)
  it('rounds half-up away from a tie', () => {
    expect(v('3', '0.13589')).toBe('0.4077') // 0.40767
    expect(v('14', '0.01197')).toBe('0.1676') // 0.16758
    expect(v('1', '0.70012')).toBe('0.7001')
  })
  it('decides an exact tie the way SAP\'s binary arithmetic does (values from the real exports)', () => {
    expect(v('1', '0.93595')).toBe('0.9359') // item 100036 in SAP
    expect(v('1', '1.76645')).toBe('1.7665') // item 100037 in SAP
    expect(v('1', '0.75305')).toBe('0.7530') // item 100022 in the FY2025 sheets
    expect(v('12', '0.02035')).toBe('0.2442') // item 100043 in the FY2025 sheets
    expect(v('5', '0.00791')).toBe('0.0396') // item 100046 in SAP
  })
})
