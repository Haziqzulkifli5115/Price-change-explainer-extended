// The phrase lists used to judge supplier remarks. Kept in one place so they are easy to
// explain and to extend. Matching is case-insensitive on the remark with any trailing "?"
// and surrounding spaces removed (see remark.ts).

/** Remarks that say nothing about the cause. Whole-remark matches. */
export const VAGUE_REMARKS: string[] = [
  'price up',
  'increase',
  'see email',
  'tbc',
  'supplier to revert',
  'chasing, no reply yet',
  'general cost increase',
  'cost up across the board',
  'supplier said cost up',
  'price revision for next year',
  'annual price review',
  'yearly adjustment',
  'annual increment',
  'inflation adjustment',
]

/** Remarks that count as no remark at all. */
export const BLANK_REMARKS: string[] = ['', '-']

/**
 * Remarks whose meaning can contradict the direction of the price change.
 * Patterns are matched anywhere in the remark (case-insensitive).
 */
export const DIRECTION_RULES = {
  /** Says the price did not change. Contradiction when the price moved. */
  // "hold price" but not "cannot hold price" (which means the price had to go up).
  unchanged: [/\bunchanged\b/i, /\bno change\b/i, /\bsame as last year\b/i, /(?<!\b(?:cannot|can't|not)\s)\b(?:hold|hlod) price\b/i],
  /** Says the price went down. Contradiction when the price went up. */
  down: [/discount/i, /\bpromo\b/i, /reduc/i, /price down/i, /better price/i, /competitive/i],
  /** Says the price went up. Contradiction when the price went down. */
  up: [/increase/i, /\bup\b/i, /surge/i, /higher/i, /\bhike\b/i, /\bnaik\b/i],
}
