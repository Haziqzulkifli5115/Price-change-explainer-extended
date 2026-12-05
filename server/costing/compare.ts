// Compares two costings of the same product (for example FY2025 vs today) and splits every
// line's change into its causes. PURE: takes two results of costBom, returns numbers. This is
// the arithmetic the AI explanation is built on; the LLM never calculates anything itself.
//
// METHOD (all amounts in MYR, per product unit)
// ---------------------------------------------
// For a line with old qty qO, new qty qN, old unit cost uO, new unit cost uN (5 decimals) and
// values vO, vN (4 decimals):
//
//   contribution = vN - vO                       (so the lines add up to the change in material cost)
//   delta        = uN - uO                       (change in unit cost)
//
// Each supplier's MYR price is t = price x rate / per, and the unrounded average over n suppliers
// is A = (t1 + ... + tn) / n. The contribution is split into:
//
//   price effect of supplier s  = qN x (pN/perN - pO/perO) x rO / nN
//       its price change, converted at the OLD rate, as a share of the new average;
//   FX effect of supplier s     = qN x pN/perN x (rN - rO) / nN
//       the rate change applied to its NEW price; summed per currency for the FX effect;
//       (price first, then FX: for each supplier price + FX = qN x (tN - tO) / nN exactly)
//   supplier-mix effect         = qN x [ sum(t of added suppliers) / nN
//                                       - sum(t of removed suppliers) / nO
//                                       + sum(tO of kept suppliers) x (1/nN - 1/nO) ]
//       a supplier added or dropped, which also changes n for the others; 0 when the set is the same.
//       A supplier whose currency changed counts as removed and added;
//   quantity effect             = (qN - qO) x uO
//       the BOM quantity changed; a line that exists on one side only is all quantity effect;
//   rounding effect             = contribution - (all of the above)
//       what SAP's rounding (unit cost to 5 decimals, value to 4) adds or removes.
//
// Algebra: price + FX + mix = qN x (AN - AO), and
//   vN - vO = (qN - qO) x uO + qN x (AN - AO) + qN x [(uN - AN) - (uO - AO)] + [(vN - qN uN) - (vO - qO uO)]
// so the last two brackets are exactly the rounding effect. Every effect is rounded to 6 decimals
// and the rounding effect is computed as the remainder, so the parts of a line add up EXACTLY to its
// contribution, and the line contributions add up EXACTLY to the change in material cost.
import { Dec, ZERO, sum } from './decimal'
import type { BomCosting, CostedLine, SupplierPriceUsed } from './cost-bom'

export const EFFECT_DECIMALS = 6

export type Direction = 'up' | 'down' | 'same'

export interface SupplierEffect {
  vendor: string
  status: 'changed' | 'unchanged' | 'added' | 'removed'
  old: Pick<SupplierPriceUsed, 'currency' | 'price' | 'priceUnit' | 'rate' | 'rateValidFrom' | 'myrPerUnit'> | null
  new: Pick<SupplierPriceUsed, 'currency' | 'price' | 'priceUnit' | 'rate' | 'rateValidFrom' | 'myrPerUnit'> | null
  priceEffect: Dec // 0 for added/removed suppliers (they are in the mix effect)
  fxEffect: Dec
}

export interface FxEffect {
  currency: string
  oldRate: Dec
  newRate: Dec
  effect: Dec
}

export interface LineComparison {
  position: string
  component: string
  oldQty: Dec
  newQty: Dec
  oldUnitCost: Dec | null // null = line not in the old costing
  newUnitCost: Dec | null // null = line not in the new costing
  delta: Dec
  oldValue: Dec
  newValue: Dec
  contribution: Dec
  share: Dec | null // contribution / total change; null when the total did not change
  direction: Direction
  suppliers: SupplierEffect[]
  fxEffects: FxEffect[]
  priceEffect: Dec // sum over suppliers
  fxEffect: Dec // sum over currencies
  mixEffect: Dec
  quantityEffect: Dec
  roundingEffect: Dec
}

export interface CostingComparison {
  oldCostingDate: string
  newCostingDate: string
  oldMaterialCost: Dec
  newMaterialCost: Dec
  totalChange: Dec
  percentChange: Dec | null // null when the old cost is 0
  lines: LineComparison[]
  totals: { priceEffect: Dec, fxEffect: Dec, mixEffect: Dec, quantityEffect: Dec, roundingEffect: Dec }
  fxByCurrency: FxEffect[]
}

const r6 = (d: Dec) => d.toDecimalPlaces(EFFECT_DECIMALS, Dec.ROUND_HALF_UP)
const key = (l: CostedLine) => `${l.position}|${l.component}`
const pick = (s: SupplierPriceUsed) => ({ currency: s.currency, price: s.price, priceUnit: s.priceUnit, rate: s.rate, rateValidFrom: s.rateValidFrom, myrPerUnit: s.myrPerUnit })

export function compareCostings(oldCosting: BomCosting, newCosting: BomCosting): CostingComparison {
  const oldByKey = new Map(oldCosting.lines.map(l => [key(l), l]))
  const newByKey = new Map(newCosting.lines.map(l => [key(l), l]))
  const keys = [...new Set([...newByKey.keys(), ...oldByKey.keys()])]
  const totalChange = newCosting.materialCost.minus(oldCosting.materialCost)

  const lines = keys.map(k => compareLine(oldByKey.get(k) ?? null, newByKey.get(k) ?? null, totalChange))
    .sort((a, b) => a.position.localeCompare(b.position) || a.component.localeCompare(b.component))

  const fx = new Map<string, FxEffect>()
  for (const l of lines) {
    for (const f of l.fxEffects) {
      const t = fx.get(f.currency)
      if (t) t.effect = t.effect.add(f.effect)
      else fx.set(f.currency, { ...f })
    }
  }

  return {
    oldCostingDate: oldCosting.costingDate,
    newCostingDate: newCosting.costingDate,
    oldMaterialCost: oldCosting.materialCost,
    newMaterialCost: newCosting.materialCost,
    totalChange,
    percentChange: oldCosting.materialCost.isZero() ? null : totalChange.div(oldCosting.materialCost).mul(100).toDecimalPlaces(2, Dec.ROUND_HALF_UP),
    lines,
    totals: {
      priceEffect: sum(lines.map(l => l.priceEffect)),
      fxEffect: sum(lines.map(l => l.fxEffect)),
      mixEffect: sum(lines.map(l => l.mixEffect)),
      quantityEffect: sum(lines.map(l => l.quantityEffect)),
      roundingEffect: sum(lines.map(l => l.roundingEffect)),
    },
    fxByCurrency: [...fx.values()].sort((a, b) => a.currency.localeCompare(b.currency)),
  }
}

function compareLine(o: CostedLine | null, n: CostedLine | null, totalChange: Dec): LineComparison {
  const ref = (n ?? o)!
  const oldQty = o?.qty ?? ZERO
  const newQty = n?.qty ?? ZERO
  const oldValue = o?.value ?? ZERO
  const newValue = n?.value ?? ZERO
  const contribution = newValue.minus(oldValue)
  const delta = (n?.unitCost ?? ZERO).minus(o?.unitCost ?? ZERO)

  const suppliers: SupplierEffect[] = []
  const fxByCurrency = new Map<string, FxEffect>()
  let mixEffect = ZERO
  let quantityEffect: Dec

  if (o && n) {
    quantityEffect = r6(newQty.minus(oldQty).mul(o.unitCost))
    const nO = o.suppliers.length
    const nN = n.suppliers.length
    const oldBy = new Map(o.suppliers.map(s => [s.vendor, s]))
    const newBy = new Map(n.suppliers.map(s => [s.vendor, s]))
    let mixUnrounded = ZERO
    for (const vendor of [...new Set([...oldBy.keys(), ...newBy.keys()])].sort()) {
      const so = oldBy.get(vendor)
      const sn = newBy.get(vendor)
      if (so && sn && so.currency === sn.currency) {
        // Kept supplier: its own price and FX effects, plus its share of the 1/n change in the mix.
        const priceEffect = r6(newQty.mul(sn.price.div(sn.priceUnit).minus(so.price.div(so.priceUnit))).mul(so.rate).div(nN))
        const fxEffect = r6(newQty.mul(sn.price.div(sn.priceUnit)).mul(sn.rate.minus(so.rate)).div(nN))
        mixUnrounded = mixUnrounded.add(so.myrPerUnit.mul(new Dec(1).div(nN).minus(new Dec(1).div(nO))))
        const changed = !sn.price.div(sn.priceUnit).eq(so.price.div(so.priceUnit))
        suppliers.push({ vendor, status: changed ? 'changed' : 'unchanged', old: pick(so), new: pick(sn), priceEffect, fxEffect })
        if (sn.currency !== 'MYR') {
          const f = fxByCurrency.get(sn.currency) ?? { currency: sn.currency, oldRate: so.rate, newRate: sn.rate, effect: ZERO }
          f.effect = f.effect.add(fxEffect)
          fxByCurrency.set(sn.currency, f)
        }
        continue
      }
      // Added, removed, or currency changed (= removed + added): goes into the mix effect.
      if (so) {
        mixUnrounded = mixUnrounded.minus(so.myrPerUnit.div(nO))
        suppliers.push({ vendor, status: 'removed', old: pick(so), new: null, priceEffect: ZERO, fxEffect: ZERO })
      }
      if (sn) {
        mixUnrounded = mixUnrounded.add(sn.myrPerUnit.div(nN))
        suppliers.push({ vendor, status: 'added', old: null, new: pick(sn), priceEffect: ZERO, fxEffect: ZERO })
      }
    }
    mixEffect = r6(newQty.mul(mixUnrounded))
  }
  else {
    // The component was added to or removed from the BOM.
    quantityEffect = contribution
    for (const s of (n ?? o)!.suppliers) {
      suppliers.push({ vendor: s.vendor, status: n ? 'added' : 'removed', old: n ? null : pick(s), new: n ? pick(s) : null, priceEffect: ZERO, fxEffect: ZERO })
    }
  }

  const fxEffects = [...fxByCurrency.values()].sort((a, b) => a.currency.localeCompare(b.currency))
  const priceEffect = sum(suppliers.map(s => s.priceEffect))
  const fxEffect = sum(fxEffects.map(f => f.effect))
  const roundingEffect = contribution.minus(priceEffect).minus(fxEffect).minus(mixEffect).minus(quantityEffect)

  return {
    position: ref.position,
    component: ref.component,
    oldQty,
    newQty,
    oldUnitCost: o?.unitCost ?? null,
    newUnitCost: n?.unitCost ?? null,
    delta,
    oldValue,
    newValue,
    contribution,
    share: totalChange.isZero() ? null : contribution.div(totalChange).toDecimalPlaces(EFFECT_DECIMALS, Dec.ROUND_HALF_UP),
    direction: delta.isZero() ? 'same' : delta.isPositive() ? 'up' : 'down',
    suppliers,
    fxEffects,
    priceEffect,
    fxEffect,
    mixEffect,
    quantityEffect,
    roundingEffect,
  }
}
