// Price submissions: the business rules behind the supplier API and the demo seed.
//
// - The supplier (LIFNR) is ALWAYS the signed-in account's, passed in by the caller from the
//   session; it never comes from the request body or URL.
// - Another supplier's submission is answered with 404 (not 403), so ids do not leak.
// - A submission, its audit row and its notification are written in ONE transaction.
// - Submissions are never deleted and only their status fields change (database triggers,
//   migration 0003).
import { and, asc, desc, eq, inArray } from 'drizzle-orm'
import { createError, type H3Event } from 'h3'
import { fxRates, materials, notifications, priceConditions, submissions, vendors, type Submission } from '../db/schema'
import type { DbOrTx } from '../db/types'
import { writeAudit } from '../utils/audit'
import { latestPrice, sapPriceUnit, supplierItems, type SapConditionInput, type SubmissionPriceInput } from '../pricing/latest-price'
import { evaluateSubmission, FLAG_LABELS, formatChange, formatPrice, type Flag, type FxRate } from '../../shared/pricing'
import type { SubmissionInput } from '../../shared/submission'
import type { SubmissionView, SupplierItem } from '../../shared/supplier-api'
import { formatDate, malaysiaToday } from '../../shared/time'
import { effectLabel, submissionStage } from '../../shared/review'

export interface SupplierActor {
  userId: string
  lifnr: string
}

export const fail = (statusCode: number, message: string, data?: unknown) => createError({
  statusCode,
  statusMessage: ({ 400: 'Bad Request', 403: 'Forbidden', 404: 'Not Found', 409: 'Conflict' } as Record<number, string>)[statusCode] ?? 'Error',
  message,
  data,
})

export const NOT_FOUND_MESSAGE = 'Submission not found.'
export const DUPLICATE_PENDING_MESSAGE = 'You already have a pending price for this item starting on this date. Withdraw it first, or choose another date.'

// ---- loading -----------------------------------------------------------------------------------

export interface PricingData {
  conditions: SapConditionInput[]
  approved: SubmissionPriceInput[]
  fx: FxRate[]
}

/** The SAP conditions and approved submissions of one supplier, and the exchange rates to MYR. */
export async function loadPricingData(db: DbOrTx, lifnr: string): Promise<PricingData> {
  const conditions = await db.select({
    id: priceConditions.id,
    vendor: priceConditions.vendor,
    material: priceConditions.material,
    validFrom: priceConditions.validFrom,
    validTo: priceConditions.validTo,
    currency: priceConditions.currency,
    priceUnit: priceConditions.priceUnit,
    fullPrice: priceConditions.fullPrice,
  }).from(priceConditions).where(eq(priceConditions.vendor, lifnr))
  const approved = await db.select({
    id: submissions.id,
    supplierLifnr: submissions.supplierLifnr,
    item: submissions.item,
    effectiveDate: submissions.effectiveDate,
    currency: submissions.currency,
    price: submissions.price,
    priceUnit: submissions.priceUnit,
    status: submissions.status,
    reviewedAt: submissions.reviewedAt,
  }).from(submissions)
    .where(and(eq(submissions.supplierLifnr, lifnr), eq(submissions.status, 'approved')))
    .orderBy(asc(submissions.reviewedAt))
  const fx = await db.select({ currency: fxRates.fromCurrency, rate: fxRates.rate, validFrom: fxRates.validFrom })
    .from(fxRates).where(eq(fxRates.toCurrency, 'MYR'))
  return { conditions, approved, fx }
}

/** For each currency, the latest rate on or before `date` (what the page needs for its preview). */
export function ratesOn(fx: FxRate[], date: string): FxRate[] {
  const best = new Map<string, FxRate>()
  for (const r of fx) {
    if (r.validFrom > date) continue
    const b = best.get(r.currency)
    if (!b || r.validFrom > b.validFrom) best.set(r.currency, r)
  }
  return [...best.values()].sort((a, b) => a.currency.localeCompare(b.currency))
}

// ---- my items ----------------------------------------------------------------------------------

export async function listSupplierItems(db: DbOrTx, lifnr: string, today: string) {
  const data = await loadPricingData(db, lifnr)
  const codes = supplierItems(lifnr, data.conditions)
  const mats = codes.length
    ? await db.select({ matnr: materials.matnr, description: materials.description, uom: materials.uom }).from(materials).where(inArray(materials.matnr, codes))
    : []
  const byCode = new Map(mats.map(m => [m.matnr, m]))
  const items: SupplierItem[] = codes.map(item => ({
    item,
    description: byCode.get(item)?.description ?? null,
    uom: byCode.get(item)?.uom ?? null,
    latest: latestPrice(item, lifnr, today, data.conditions, data.approved),
    sapPriceUnit: sapPriceUnit(item, lifnr, today, data.conditions),
  }))
  return { items, fxRates: ratesOn(data.fx, today) }
}

// ---- views -------------------------------------------------------------------------------------

/** What the pages see of a submission. `today` (Malaysia) decides "takes effect" vs "in effect". */
export function view(s: Submission, description: string | null = null, today = malaysiaToday(), replacedBy: string | null = null): SubmissionView {
  return {
    id: s.id,
    item: s.item,
    description,
    currency: s.currency,
    price: s.price,
    priceUnit: s.priceUnit,
    effectiveDate: s.effectiveDate,
    reason: s.reason,
    reasonQuality: s.reasonQuality,
    status: s.status,
    submittedAt: s.submittedAt.toISOString(),
    previous: s.previousPrice
      ? { price: s.previousPrice, currency: s.previousCurrency!, priceUnit: s.previousPriceUnit!, source: s.previousSource!, ref: s.previousRef! }
      : null,
    changePct: s.changePct,
    flagged: s.flagged,
    flags: s.flagReasons as Flag[],
    reviewedAt: s.reviewedAt?.toISOString() ?? null,
    reviewReason: s.reviewReason,
    stage: submissionStage(s),
    effect: effectLabel({ status: s.status, effectiveDate: s.effectiveDate, replacedBy }, today),
    exportedBatchId: s.exportedBatchId,
    sapConfirmedAt: s.sapConfirmedAt?.toISOString() ?? null,
  }
}

/** What the audit log records of a submission. */
export function auditValue(s: Submission) {
  return {
    supplierLifnr: s.supplierLifnr,
    item: s.item,
    price: s.price,
    currency: s.currency,
    priceUnit: s.priceUnit,
    effectiveDate: s.effectiveDate,
    status: s.status,
    reasonQuality: s.reasonQuality,
    previousPrice: s.previousPrice,
    previousCurrency: s.previousCurrency,
    previousPriceUnit: s.previousPriceUnit,
    previousSource: s.previousSource,
    previousRef: s.previousRef,
    changePct: s.changePct,
    flags: s.flagReasons,
  }
}

export async function listSubmissions(db: DbOrTx, lifnr: string): Promise<SubmissionView[]> {
  const rows = await db.select({ s: submissions, description: materials.description })
    .from(submissions).leftJoin(materials, eq(materials.matnr, submissions.item))
    .where(eq(submissions.supplierLifnr, lifnr))
    .orderBy(desc(submissions.submittedAt), desc(submissions.id))
  return rows.map(r => view(r.s, r.description))
}

// ---- create ------------------------------------------------------------------------------------

/** The PostgreSQL error inside a (possibly wrapped) driver error. */
export function pgError(err: unknown): { code?: string, constraint?: string } | null {
  let e = err as { code?: unknown, constraint?: string, cause?: unknown } | undefined
  for (let i = 0; e && i < 5; i++) {
    if (typeof e.code === 'string') return { code: e.code, constraint: e.constraint }
    e = e.cause as typeof e
  }
  return null
}

async function findByKey(db: DbOrTx, key: string) {
  const [s] = await db.select().from(submissions).where(eq(submissions.idempotencyKey, key))
  return s ?? null
}

/** A repeated idempotency key: the original, if it is this supplier's; otherwise a refusal. */
function replay(original: Submission, actor: SupplierActor) {
  if (original.supplierLifnr !== actor.lifnr) throw fail(409, 'This form was already used. Please reload the page and try again.')
  return { submission: view(original), created: false }
}

export interface CreateOptions {
  today: string
  limitPct: number
  event?: H3Event | null
}

/**
 * Validated input -> stored submission. Returns `created: false` with the ORIGINAL submission when
 * the idempotency key was already used by this supplier (a double click or a retried request).
 */
export async function createSubmission(db: DbOrTx, actor: SupplierActor, input: SubmissionInput, opts: CreateOptions) {
  const existing = await findByKey(db, input.idempotencyKey)
  if (existing) return replay(existing, actor)

  const data = await loadPricingData(db, actor.lifnr)
  if (!supplierItems(actor.lifnr, data.conditions).includes(input.item)) {
    const message = 'This item is not one of the items you supply. Choose one from your list.'
    throw fail(400, message, { fieldErrors: { item: message } })
  }

  // The price the new one replaces: the one in force on the new price's effective date.
  const previous = latestPrice(input.item, actor.lifnr, input.effectiveDate, data.conditions, data.approved)
  let evaluation
  try {
    evaluation = evaluateSubmission(input, previous, { rates: data.fx, date: opts.today }, opts.limitPct,
      sapPriceUnit(input.item, actor.lifnr, input.effectiveDate, data.conditions))
  }
  catch {
    throw fail(400, `There is no exchange rate for ${input.currency} yet, so the price cannot be compared. Please contact the purchasing team.`)
  }
  if (evaluation.reasonQuality === 'blank') throw fail(400, 'Please give a reason for the new price.') // the schema already refuses this

  try {
    return await db.transaction(async (tx) => {
      const [created] = await tx.insert(submissions).values({
        supplierLifnr: actor.lifnr,
        item: input.item,
        currency: input.currency,
        price: input.price,
        priceUnit: input.priceUnit,
        effectiveDate: input.effectiveDate,
        reason: input.reason,
        reasonQuality: evaluation.reasonQuality as 'ok' | 'vague' | 'doubtful',
        submittedBy: actor.userId,
        idempotencyKey: input.idempotencyKey,
        previousPrice: previous?.price ?? null,
        previousCurrency: previous?.currency ?? null,
        previousPriceUnit: previous?.priceUnit ?? null,
        previousSource: previous?.source ?? null,
        previousRef: previous?.ref ?? null,
        changePct: evaluation.changePct,
        flagged: evaluation.flags.length > 0,
        flagReasons: evaluation.flags,
      }).returning()
      const s = created!

      await writeAudit(opts.event ?? null, {
        action: 'submission_created',
        actor: { userId: actor.userId, role: 'supplier' },
        entityType: 'submission',
        entityId: s.id,
        newValue: auditValue(s),
        reason: s.reason,
      }, tx)

      const [vendor] = await tx.select({ name: vendors.name }).from(vendors).where(eq(vendors.lifnr, actor.lifnr))
      await tx.insert(notifications).values(newSubmissionNotice(s, vendor?.name ?? actor.lifnr))
      return { submission: view(s), created: true }
    })
  }
  catch (err) {
    const pg = pgError(err)
    if (pg?.code === '23505' && pg.constraint === 'submissions_one_pending') throw fail(409, DUPLICATE_PENDING_MESSAGE)
    if (pg?.code === '23505' && pg.constraint === 'submissions_idempotency_key_unique') {
      // The same form submitted twice at the same moment: the other request stored it first.
      const original = await findByKey(db, input.idempotencyKey)
      if (original) return replay(original, actor)
    }
    throw err
  }
}

/** The simulated email to the item managers. Business facts only, never a secret or a link token. */
function newSubmissionNotice(s: Submission, vendorName: string) {
  const flags = (s.flagReasons as Flag[]).map(f => FLAG_LABELS[f])
  const previous = s.previousPrice
    ? `${s.previousCurrency} ${formatPrice(s.previousPrice)} per ${s.previousPriceUnit}`
    : 'none'
  return {
    toRole: 'item_manager' as const,
    subject: `${s.flagged ? '[Flagged] ' : ''}New price for item ${s.item} from ${vendorName}`,
    body: [
      `${vendorName} (${s.supplierLifnr}) submitted a new price for review.`,
      '',
      `Item: ${s.item}`,
      `New price: ${s.currency} ${formatPrice(s.price)} per ${s.priceUnit}, from ${formatDate(s.effectiveDate)}`,
      `Price it replaces: ${previous}`,
      `Change (MYR per 1 unit): ${formatChange(s.changePct)}`,
      `Flags: ${flags.length ? flags.join(', ') : 'none'}`,
      `Reason given: ${s.reason}`,
      '',
      'Open the review page to approve or reject it.',
    ].join('\n'),
  }
}

// ---- withdraw ----------------------------------------------------------------------------------

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Withdraws the supplier's OWN pending submission. Someone else's, or no such id: 404. */
export async function withdrawSubmission(db: DbOrTx, actor: SupplierActor, id: string, reason: string | undefined, event: H3Event | null = null) {
  if (!UUID.test(id)) throw fail(404, NOT_FOUND_MESSAGE)
  return db.transaction(async (tx) => {
    const [before] = await tx.select().from(submissions)
      .where(and(eq(submissions.id, id), eq(submissions.supplierLifnr, actor.lifnr))).for('update')
    if (!before) throw fail(404, NOT_FOUND_MESSAGE)
    if (before.status !== 'pending') throw fail(409, `Only a pending price can be withdrawn; this one is ${before.status}.`)
    const [after] = await tx.update(submissions).set({ status: 'withdrawn' }).where(eq(submissions.id, id)).returning()
    await writeAudit(event, {
      action: 'submission_withdrawn',
      actor: { userId: actor.userId, role: 'supplier' },
      entityType: 'submission',
      entityId: id,
      oldValue: { status: before.status },
      newValue: { status: after!.status, item: after!.item, effectiveDate: after!.effectiveDate },
      reason: reason || null,
    }, tx)
    return view(after!)
  })
}
