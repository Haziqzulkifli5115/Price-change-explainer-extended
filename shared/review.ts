// The item manager's decision: the shared validation schemas (page and server) and the plain-language
// stage of a submission, used on every page that shows one. See docs/review.md.
import { z } from 'zod'
import type { Flag } from './pricing'
import { normaliseReason, REASON_MAX, REASON_MIN } from './submission'
import { formatDate } from './time'

/** Flags for which an approval needs a note from the item manager. */
export const NOTE_REQUIRED_FLAGS: readonly Flag[] = ['large_change', 'currency_changed', 'vague_reason', 'doubtful_reason']

export function noteRequired(flags: readonly string[]): boolean {
  return flags.some(f => (NOTE_REQUIRED_FLAGS as readonly string[]).includes(f))
}

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001F\u007F-\u009F]/

/** A free-text field: line breaks become spaces, trimmed, no control characters, at most 500. */
const text = (what: string) => z.string({ message: `Enter the ${what}.` })
  .transform(normaliseReason)
  .refine(v => !CONTROL_CHARS.test(v), 'The text contains characters that cannot be stored. Please retype it.')
  .refine(v => v.length <= REASON_MAX, `Use at most ${REASON_MAX} characters.`)

export const NOTE_REQUIRED_MESSAGE = `This price is flagged: write a note (at least ${REASON_MIN} characters) saying why you approve it.`
export const CHECKED_REASON_MESSAGE = 'Tick "I have checked the supplier\'s reason" before approving.'

export const approveSchema = z.object({
  checkedReason: z.literal(true, { message: CHECKED_REASON_MESSAGE }),
  // Required (10 to 500 characters) when the submission is flagged; the server decides that.
  note: text('note').optional().default(''),
  // The fingerprint of the re-check differences the item manager saw and confirmed.
  confirmedRecheck: z.string().max(128).optional(),
})
export type ApproveInput = z.infer<typeof approveSchema>

export const rejectSchema = z.object({
  reason: text('reason for rejecting')
    .refine(v => v.length >= REASON_MIN, `Write the reason for rejecting (at least ${REASON_MIN} characters); the supplier will see it.`),
})
export type RejectInput = z.infer<typeof rejectSchema>

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2027-01-31.')
const blankToUndefined = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? undefined : v)

export const decidedFilterSchema = z.object({
  status: z.preprocess(blankToUndefined, z.enum(['approved', 'rejected']).optional()),
  supplier: z.preprocess(blankToUndefined, z.string().trim().regex(/^[0-9A-Z]{1,10}$/, 'Choose a supplier.').optional()),
  item: z.preprocess(blankToUndefined, z.string().trim().regex(/^\d{1,18}$/, 'Enter an item number.').optional()),
  from: z.preprocess(blankToUndefined, isoDate.optional()),
  to: z.preprocess(blankToUndefined, isoDate.optional()),
})
export type DecidedFilter = z.infer<typeof decidedFilterSchema>

// ---- stages ------------------------------------------------------------------------------------

export const STAGES = ['pending', 'approved', 'exported', 'confirmed', 'rejected', 'withdrawn'] as const
export type Stage = (typeof STAGES)[number]

export const STAGE_LABELS: Record<Stage, string> = {
  pending: 'Pending',
  approved: 'Approved',
  exported: 'Exported to SAP',
  confirmed: 'Confirmed in SAP',
  rejected: 'Rejected',
  withdrawn: 'Withdrawn',
}

export const STAGE_COLORS: Record<Stage, 'warning' | 'success' | 'info' | 'primary' | 'error' | 'neutral'> = {
  pending: 'warning',
  approved: 'success',
  exported: 'info',
  confirmed: 'primary',
  rejected: 'error',
  withdrawn: 'neutral',
}

export interface StageInput {
  status: string
  exportedBatchId?: string | null
  sapConfirmedAt?: string | Date | null
}

/** Pending -> Approved -> Exported to SAP -> Confirmed in SAP (or Rejected / Withdrawn). */
export function submissionStage(s: StageInput): Stage {
  if (s.status === 'approved') return s.sapConfirmedAt ? 'confirmed' : s.exportedBatchId ? 'exported' : 'approved'
  return s.status as Stage
}

/**
 * When an approved price applies, in Malaysia time (`today` is the server's Malaysian date):
 * "Takes effect 01.01.2027" before that date, "In effect since 01.01.2027" from it. A price replaced
 * by a later approval for the same date says so. null for anything not approved.
 */
export function effectLabel(s: { status: string, effectiveDate: string, replacedBy?: string | null }, today: string): string | null {
  if (s.status !== 'approved') return null
  if (s.replacedBy) return 'Replaced by a later approval for the same date'
  return s.effectiveDate > today ? `Takes effect ${formatDate(s.effectiveDate)}` : `In effect since ${formatDate(s.effectiveDate)}`
}

export const markReadSchema = z.object({
  ids: z.array(z.uuid()).max(200).optional(),
  all: z.literal(true).optional(),
}).refine(v => v.all === true || (v.ids?.length ?? 0) > 0, 'Say which notifications to mark as read.')

export const auditFilterSchema = z.object({
  action: z.preprocess(blankToUndefined, z.string().trim().regex(/^[a-z_]{1,40}$/, 'Choose an action.').optional()),
  actorRole: z.preprocess(blankToUndefined, z.enum(['supplier', 'item_manager', 'procurement', 'admin', 'system']).optional()),
  entityType: z.preprocess(blankToUndefined, z.string().trim().regex(/^[a-z_]{1,40}$/).optional()),
  entityId: z.preprocess(blankToUndefined, z.string().trim().max(100).optional()),
  from: z.preprocess(blankToUndefined, isoDate.optional()),
  to: z.preprocess(blankToUndefined, isoDate.optional()),
  page: z.preprocess(v => (v === undefined || v === '' ? 1 : Number(v)), z.number().int().min(1).max(10_000)),
})
export type AuditFilter = z.infer<typeof auditFilterSchema>
