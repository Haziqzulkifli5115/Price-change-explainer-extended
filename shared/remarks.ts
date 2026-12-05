// Classifies supplier remarks (price lists and price submissions). The raw text is never changed:
// this only adds a label. Shared by the import, the submission API and the submission form.
import type Decimal from 'decimal.js'
import { BLANK_REMARKS, DIRECTION_RULES, VAGUE_REMARKS } from './remark-rules'

export type RemarkQuality = 'ok' | 'blank' | 'vague' | 'doubtful'

/** Lower case, single spaces, trailing "?" (the item manager's doubt marker) removed. */
function core(remark: string): string {
  return remark.trim().replace(/\s*\?+$/, '').trim().replace(/\s+/g, ' ').toLowerCase()
}

export function classifyRemark(remark: string | null | undefined): RemarkQuality {
  if (remark === null || remark === undefined) return 'blank'
  const c = core(remark)
  if (BLANK_REMARKS.includes(c)) return 'blank'
  if (/\?\s*$/.test(remark)) return 'doubtful'
  if (VAGUE_REMARKS.includes(c)) return 'vague'
  return 'ok'
}

export type Direction = 'up' | 'down' | 'unchanged'

export function priceDirection(previous: Decimal, current: Decimal): Direction {
  const cmp = current.comparedTo(previous)
  return cmp > 0 ? 'up' : cmp < 0 ? 'down' : 'unchanged'
}

/**
 * Returns a sentence explaining the contradiction, or null when the remark fits the change.
 * Example: remark "Volume discount" on a price that went up.
 */
export function remarkContradiction(remark: string | null | undefined, direction: Direction): string | null {
  if (!remark) return null
  const says = (key: keyof typeof DIRECTION_RULES) => DIRECTION_RULES[key].some(re => re.test(remark))
  if (direction !== 'unchanged' && says('unchanged')) return `remark says no change but the price went ${direction}`
  if (direction === 'up' && says('down') && !says('up')) return 'remark suggests a lower price but the price went up'
  if (direction === 'down' && says('up') && !says('down')) return 'remark suggests a higher price but the price went down'
  return null
}
