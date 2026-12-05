// A difference found when a submission is re-checked at approval (server/pricing/review-rules.ts).
export interface Difference {
  what: 'previous_price' | 'change' | 'flags'
  label: string
  atSubmission: string
  now: string
}
