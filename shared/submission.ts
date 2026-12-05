// The ONE validation schema for a price submission, used by the form (early, friendly messages)
// and by the server (the authority). The server builds it with ITS "today" in Malaysia time;
// the page builds it with the "today" the server sent, never the browser's own date.
//
// Rules that need the database (the item must be one of this supplier's items) are checked by
// the server after this schema (server/submissions/service.ts).
import Decimal from 'decimal.js'
import { z } from 'zod'
import { CURRENCIES, PRICE_UNITS } from './pricing'
import { classifyRemark } from './remarks'
import { addMonths, formatDate, isIsoDate } from './time'

export const REASON_MIN = 10
export const REASON_MAX = 500
export const MAX_MONTHS_AHEAD = 18
export const PRICE_MAX_DECIMALS = 6
export const REASON_HINT = 'Say what changed, e.g. \'Copper price up 12% since June\''

/** Reasons that say nothing at all (besides an empty one). Compared lower case, trimmed. */
export const BLANK_REASONS = ['-', '--', '.', '...', '?', 'n/a', 'na', 'nil', 'none', 'same', 'no reason', 'tbc']

/** Line breaks and tabs become spaces, runs of spaces collapse, ends are trimmed. */
export function normaliseReason(value: string): string {
  return value.replace(/[\r\n\t]+/g, ' ').replace(/ {2,}/g, ' ').trim()
}

// Any other control character (C0, DEL, C1) is refused, not silently removed.
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001F\u007F-\u009F]/

/** Plain-language problem with a reason (already normalised), or null when it is acceptable. */
export function reasonProblem(reason: string): string | null {
  const core = reason.toLowerCase().replace(/[\s.!?-]+$/, '').trim()
  if (reason === '' || BLANK_REASONS.includes(reason.toLowerCase()) || BLANK_REASONS.includes(core) || classifyRemark(reason) === 'blank') {
    return 'Please give a reason for the new price: say what changed, e.g. "Copper price up 12% since June".'
  }
  if (CONTROL_CHARS.test(reason)) return 'The reason contains characters that cannot be stored. Please retype it.'
  if (reason.length < REASON_MIN) return `The reason is too short: use at least ${REASON_MIN} characters and say what changed.`
  if (reason.length > REASON_MAX) return `The reason is too long: use at most ${REASON_MAX} characters.`
  return null
}

const PRICE_TEXT = /^\d{1,12}(\.\d+)?$/

export function makeSubmissionSchema(today: string) {
  const lastDate = addMonths(today, MAX_MONTHS_AHEAD)
  return z.object({
    item: z.string({ message: 'Choose one of your items.' }).trim().regex(/^\d{1,18}$/, 'Choose one of your items.'),
    price: z.union([z.string(), z.number()], { message: 'Enter the price, e.g. 12.50.' })
      .transform(v => String(v).trim())
      .superRefine((v, ctx) => {
        const add = (message: string) => ctx.addIssue({ code: 'custom', message })
        if (!PRICE_TEXT.test(v)) return add('Enter the price as a number with a dot for decimals, e.g. 12.50 (at most 12 digits before the dot).')
        if ((v.split('.')[1]?.length ?? 0) > PRICE_MAX_DECIMALS) return add(`Use at most ${PRICE_MAX_DECIMALS} decimal places.`)
        if (!new Decimal(v).gt(0)) return add('The price must be more than 0.')
      }),
    currency: z.enum(CURRENCIES, { message: `Choose a currency: ${CURRENCIES.join(', ')}.` }),
    priceUnit: z.preprocess(
      v => (typeof v === 'string' && v.trim() !== '' ? Number(v) : v),
      z.number({ message: 'Choose the price unit: per 1, per 100 or per 1000.' })
        .refine(v => (PRICE_UNITS as readonly number[]).includes(v), 'Choose the price unit: per 1, per 100 or per 1000.'),
    ),
    effectiveDate: z.string({ message: 'Choose the date the new price starts.' })
      .refine(isIsoDate, 'Choose the date the new price starts.')
      .refine(d => !isIsoDate(d) || d >= today, `The new price cannot start in the past: the earliest date is today, ${formatDate(today)} (Malaysia time).`)
      .refine(d => !isIsoDate(d) || d <= lastDate, `The new price can start at most ${MAX_MONTHS_AHEAD} months ahead, by ${formatDate(lastDate)}.`),
    reason: z.string({ message: 'Please give a reason for the new price.' })
      .transform(normaliseReason)
      .superRefine((v, ctx) => {
        const problem = reasonProblem(v)
        if (problem) ctx.addIssue({ code: 'custom', message: problem })
      }),
    idempotencyKey: z.uuid({ message: 'This form has expired. Please reload the page and try again.' }),
  })
}

export type SubmissionInput = z.infer<ReturnType<typeof makeSubmissionSchema>>

export const withdrawSchema = z.object({ reason: z.string().trim().max(REASON_MAX).optional() })

export const STATUS_LABELS = {
  pending: 'Pending',
  approved: 'Approved',
  rejected: 'Rejected',
  withdrawn: 'Withdrawn',
} as const
