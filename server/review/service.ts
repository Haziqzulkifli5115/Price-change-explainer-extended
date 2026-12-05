// The item manager's side: the queue, the decision page's data, approve / reject. The rules
// themselves are pure functions in server/pricing/review-rules.ts; this file loads the rows, calls
// them and writes the result.
//
// - Two item managers cannot decide the same submission twice: the decision is ONE
//   `UPDATE ... WHERE id = $1 AND status = 'pending'`; 0 rows changed = someone else was first = 409.
// - The decision, its audit rows and the supplier's notification are written in ONE transaction.
// - An approved submission becomes the price in force from its effective date (latestPrice reads
//   approved submissions); nothing else has to change.
import { and, asc, desc, eq, gte, inArray, lt, ne } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import type { H3Event } from 'h3'
import { bomLines, materials, notifications, priceConditions, priceListRows, submissions, users, vendors, type Submission } from '../db/schema'
import type { Db, DbOrTx } from '../db/types'
import { writeAudit } from '../utils/audit'
import { latestPrice, sapPriceUnit, supersededSubmissions, type SapConditionInput, type SubmissionPriceInput } from '../pricing/latest-price'
import { checkApproval, decisionNotice, recheckSubmission, type Recheck, type SubmissionSnapshot } from '../pricing/review-rules'
import { costCurrentBom } from '../costing/load'
import type { PriceOverride } from '../costing/cost-bom'
import { Dec } from '../costing/decimal'
import { auditValue, fail, loadPricingData, ratesOn, UUID, view, type PricingData } from '../submissions/service'
import { myrPerUnit, type Flag } from '../../shared/pricing'
import { noteRequired, type ApproveInput, type DecidedFilter, type RejectInput } from '../../shared/review'
import type { DecidedRow, ExcelRemarkRow, ProductImpact, QueueResponse, ReviewDetail, ReviewSubmission } from '../../shared/review-api'
import { effectiveFrom } from '../../shared/time'

export interface ReviewerActor {
  userId: string
}

export const NOT_FOUND_MESSAGE = 'Submission not found.'
export const ALREADY_DECIDED_MESSAGE = 'Another item manager decided this price a moment ago. Reload the page to see the decision.'

const reviewer = alias(users, 'reviewer')

// ---- queue -------------------------------------------------------------------------------------

/** Pending submissions: flagged first, then oldest first. */
export async function listQueue(db: DbOrTx, now: Date, today: string): Promise<QueueResponse> {
  const rows = await db.select({ s: submissions, supplierName: vendors.name, description: materials.description })
    .from(submissions)
    .leftJoin(vendors, eq(vendors.lifnr, submissions.supplierLifnr))
    .leftJoin(materials, eq(materials.matnr, submissions.item))
    .where(eq(submissions.status, 'pending'))
    .orderBy(desc(submissions.flagged), asc(submissions.submittedAt), asc(submissions.id))
  return {
    now: now.toISOString(),
    today,
    rows: rows.map(({ s, supplierName, description }) => ({
      id: s.id,
      supplierLifnr: s.supplierLifnr,
      supplierName,
      item: s.item,
      description,
      currency: s.currency,
      price: s.price,
      priceUnit: s.priceUnit,
      previous: s.previousPrice ? { price: s.previousPrice, currency: s.previousCurrency!, priceUnit: s.previousPriceUnit! } : null,
      changePct: s.changePct,
      effectiveDate: s.effectiveDate,
      flags: s.flagReasons as Flag[],
      reasonQuality: s.reasonQuality,
      submittedAt: s.submittedAt.toISOString(),
    })),
  }
}

// ---- shared helpers ----------------------------------------------------------------------------

async function loadOne(db: DbOrTx, id: string) {
  if (!UUID.test(id)) throw fail(404, NOT_FOUND_MESSAGE)
  const [row] = await db.select({ s: submissions, supplierName: vendors.name, description: materials.description, reviewedByName: reviewer.displayName })
    .from(submissions)
    .leftJoin(vendors, eq(vendors.lifnr, submissions.supplierLifnr))
    .leftJoin(materials, eq(materials.matnr, submissions.item))
    .leftJoin(reviewer, eq(reviewer.id, submissions.reviewedBy))
    .where(eq(submissions.id, id))
  if (!row) throw fail(404, NOT_FOUND_MESSAGE)
  return row
}

/** Every approved submission (all suppliers), for the same-date tie rule. */
async function allApproved(db: DbOrTx): Promise<SubmissionPriceInput[]> {
  return db.select({
    id: submissions.id,
    supplierLifnr: submissions.supplierLifnr,
    item: submissions.item,
    effectiveDate: submissions.effectiveDate,
    currency: submissions.currency,
    price: submissions.price,
    priceUnit: submissions.priceUnit,
    status: submissions.status,
    reviewedAt: submissions.reviewedAt,
  }).from(submissions).where(eq(submissions.status, 'approved')).orderBy(asc(submissions.reviewedAt))
}

export function reviewView(
  r: { s: Submission, supplierName: string | null, description: string | null, reviewedByName: string | null },
  today: string,
  replacedBy: string | null = null,
): ReviewSubmission {
  const s = r.s
  return {
    ...view(s, r.description, today, replacedBy),
    supplierLifnr: s.supplierLifnr,
    supplierName: r.supplierName,
    reviewedByName: r.reviewedByName,
    decisionNote: s.decisionNote,
    approvedPrevious: s.approvedPreviousPrice
      ? { price: s.approvedPreviousPrice, currency: s.approvedPreviousCurrency!, priceUnit: s.approvedPreviousPriceUnit!, source: s.approvedPreviousSource!, ref: s.approvedPreviousRef!, validSince: s.approvedPreviousValidSince }
      : null,
    approvedChangePct: s.approvedChangePct,
    approvedFlags: (s.approvedFlagReasons as Flag[] | null) ?? null,
    replacedBy,
  }
}

const snapshot = (s: Submission): SubmissionSnapshot => ({
  item: s.item,
  price: s.price,
  currency: s.currency,
  priceUnit: s.priceUnit,
  reason: s.reason,
  previousPrice: s.previousPrice,
  previousCurrency: s.previousCurrency,
  previousPriceUnit: s.previousPriceUnit,
  previousSource: s.previousSource,
  previousRef: s.previousRef,
  changePct: s.changePct,
  flagReasons: s.flagReasons,
})

/** The price in force on the effective date and the flags, recomputed with today's data. */
function recheck(s: Submission, data: PricingData, today: string, limitPct: number): Recheck {
  const others = data.approved.filter(a => a.id !== s.id)
  const previousNow = latestPrice(s.item, s.supplierLifnr, s.effectiveDate, data.conditions, others)
  try {
    return recheckSubmission(snapshot(s), previousNow, { rates: data.fx, date: today }, limitPct, sapPriceUnit(s.item, s.supplierLifnr, s.effectiveDate, data.conditions))
  }
  catch {
    throw fail(409, `There is no exchange rate for ${s.currency} on ${today}, so the price cannot be re-checked. Import the latest SAP data first.`)
  }
}

// ---- detail ------------------------------------------------------------------------------------

export async function getReviewDetail(db: Db, id: string, today: string, limitPct: number): Promise<ReviewDetail> {
  const row = await loadOne(db, id)
  const s = row.s
  const data = await loadPricingData(db, s.supplierLifnr)
  const approved = await allApproved(db)
  const replacedBy = supersededSubmissions(approved).get(s.id) ?? null
  const re = s.status === 'pending' ? recheck(s, data, today, limitPct) : null

  const previousForMyr = re ? re.previous : s.previousPrice ? { price: s.approvedPreviousPrice ?? s.previousPrice, currency: s.approvedPreviousCurrency ?? s.previousCurrency!, priceUnit: s.approvedPreviousPriceUnit ?? s.previousPriceUnit! } : null
  const myr = (p: { price: string, currency: string, priceUnit: number } | null) => {
    if (!p) return null
    try {
      return myrPerUnit(p, data.fx, today).toFixed(6)
    }
    catch {
      return null
    }
  }

  const earlierRows = await db.select({ s: submissions, description: materials.description })
    .from(submissions).leftJoin(materials, eq(materials.matnr, submissions.item))
    .where(and(eq(submissions.supplierLifnr, s.supplierLifnr), eq(submissions.item, s.item), ne(submissions.id, s.id)))
    .orderBy(desc(submissions.submittedAt))

  const excel = await db.select().from(priceListRows)
    .where(and(eq(priceListRows.item, s.item), eq(priceListRows.vendorLifnr, s.supplierLifnr)))
    .orderBy(desc(priceListRows.effectiveDate), asc(priceListRows.sourceRow))
  const excelRows: ExcelRemarkRow[] = excel.map(r => ({
    effectiveDate: r.effectiveDate,
    price: r.price,
    currency: r.currency,
    priceUnit: r.priceUnit,
    remark: r.remarkRaw,
    quality: r.remarkQuality,
    pendingReply: r.isPendingReply,
    file: r.sourceFile,
    sheet: r.sourceSheet,
    row: r.sourceRow,
  }))

  return {
    today,
    limitPct,
    submission: reviewView(row, today, replacedBy),
    myr: { previous: myr(previousForMyr), new: myr(s)!, rates: ratesOn(data.fx, today) },
    recheck: re
      ? { previous: re.previous, changePct: re.evaluation.changePct, flags: re.evaluation.flags, differences: re.differences, fingerprint: re.fingerprint }
      : null,
    noteRequired: noteRequired([...s.flagReasons, ...(re?.evaluation.flags ?? [])]),
    earlier: earlierRows.map(r => view(r.s, r.description, today)),
    excelRows,
    products: await productImpact(db, s, approved),
  }
}

/**
 * Each product whose BOM uses the item, with its material cost on the effective date WITHOUT and
 * WITH this price (the SAP re-costing engine with an override price). Other approved prices in
 * force on that date are applied on both sides, so the difference is this price alone.
 */
async function productImpact(db: Db, s: Submission, approved: SubmissionPriceInput[]): Promise<ProductImpact[]> {
  const uses = await db.select({ product: bomLines.product, qty: bomLines.qty, uom: bomLines.uom, description: materials.description })
    .from(bomLines).leftJoin(materials, eq(materials.matnr, bomLines.product))
    .where(eq(bomLines.component, s.item)).orderBy(asc(bomLines.product), asc(bomLines.position))
  if (uses.length === 0) return []
  const products = [...new Set(uses.map(u => u.product))]
  const components = (await db.selectDistinct({ c: bomLines.component }).from(bomLines).where(inArray(bomLines.product, products))).map(r => r.c)
  const conditions: SapConditionInput[] = await db.select({
    id: priceConditions.id,
    vendor: priceConditions.vendor,
    material: priceConditions.material,
    validFrom: priceConditions.validFrom,
    validTo: priceConditions.validTo,
    currency: priceConditions.currency,
    priceUnit: priceConditions.priceUnit,
    fullPrice: priceConditions.fullPrice,
  }).from(priceConditions).where(inArray(priceConditions.material, components))
  const date = s.effectiveDate
  const others = approved.filter(a => a.id !== s.id && components.includes(a.item))
  const overridesBefore = overridesOn(date, conditions, others)
  const mine: PriceOverride = { vendor: s.supplierLifnr, material: s.item, currency: s.currency, priceUnit: s.priceUnit, price: s.price, reference: `submission ${s.id}` }
  const overridesAfter = [...overridesBefore.filter(o => !(o.vendor === s.supplierLifnr && o.material === s.item)), mine]

  const out: ProductImpact[] = []
  for (const product of products) {
    const u = uses.find(x => x.product === product)!
    const base = { product, description: u.description, qty: u.qty, uom: u.uom, costingDate: date }
    try {
      const before = await costCurrentBom(db, product, date, overridesBefore)
      const after = await costCurrentBom(db, product, date, overridesAfter)
      const change = after.materialCost.minus(before.materialCost)
      out.push({
        ...base,
        before: before.materialCost.toFixed(4),
        after: after.materialCost.toFixed(4),
        change: change.toFixed(4),
        changePct: before.materialCost.isZero() ? null : change.div(before.materialCost).mul(100).toDecimalPlaces(2, Dec.ROUND_HALF_UP).toFixed(2),
        error: null,
      })
    }
    catch (err) {
      out.push({ ...base, before: null, after: null, change: null, changePct: null, error: err instanceof Error ? err.message : String(err) })
    }
  }
  return out
}

/** Approved submissions that are the price in force on `date` for their vendor and item, as overrides. */
function overridesOn(date: string, conditions: SapConditionInput[], approved: SubmissionPriceInput[]): PriceOverride[] {
  const pairs = new Set(approved.map(a => `${a.supplierLifnr}|${a.item}`))
  const out: PriceOverride[] = []
  for (const pair of pairs) {
    const [vendor, material] = pair.split('|') as [string, string]
    const p = latestPrice(material, vendor, date, conditions, approved)
    if (p?.source === 'submission') out.push({ vendor, material, currency: p.currency, priceUnit: p.priceUnit, price: p.price, reference: `submission ${p.ref}` })
  }
  return out
}

// ---- decisions ---------------------------------------------------------------------------------

export interface DecisionOptions {
  today: string
  limitPct: number
  event?: H3Event | null
  now?: Date
}

async function loadPending(db: DbOrTx, id: string) {
  if (!UUID.test(id)) throw fail(404, NOT_FOUND_MESSAGE)
  const [s] = await db.select().from(submissions).where(eq(submissions.id, id))
  if (!s) throw fail(404, NOT_FOUND_MESSAGE)
  if (s.status !== 'pending') throw fail(409, `This price was already ${s.status}; it cannot be decided again.`)
  return s
}

async function supplierNotice(tx: DbOrTx, s: Submission, decision: 'approved' | 'rejected', reason: string | null) {
  const [m] = await tx.select({ description: materials.description }).from(materials).where(eq(materials.matnr, s.item))
  const n = decisionNotice({ decision, item: s.item, description: m?.description ?? null, currency: s.currency, price: s.price, priceUnit: s.priceUnit, effectiveDate: s.effectiveDate, reason })
  await tx.insert(notifications).values({ toUserId: s.submittedBy, subject: n.subject, body: n.body })
}

export async function approveSubmission(db: Db, actor: ReviewerActor, id: string, input: ApproveInput, opts: DecisionOptions) {
  const s = await loadPending(db, id)
  const data = await loadPricingData(db, s.supplierLifnr)
  const re = recheck(s, data, opts.today, opts.limitPct)
  const verdict = checkApproval(snapshot(s), input, re)
  if (!verdict.ok) {
    if (verdict.status === 400) throw fail(400, verdict.message, { fieldErrors: { [verdict.field]: verdict.message } })
    throw fail(409, verdict.message, { code: verdict.code, differences: verdict.recheck.differences, fingerprint: verdict.recheck.fingerprint })
  }
  const previous = re.previous
  return db.transaction(async (tx) => {
    const [after] = await tx.update(submissions).set({
      status: 'approved',
      reviewedBy: actor.userId,
      reviewedAt: opts.now ?? new Date(),
      decisionNote: verdict.note,
      approvedPreviousPrice: previous?.price ?? null,
      approvedPreviousCurrency: previous?.currency ?? null,
      approvedPreviousPriceUnit: previous?.priceUnit ?? null,
      approvedPreviousSource: previous?.source ?? null,
      approvedPreviousRef: previous?.ref ?? null,
      approvedPreviousValidSince: previous?.validSince ?? null,
      approvedChangePct: re.evaluation.changePct,
      approvedFlagReasons: re.evaluation.flags,
    }).where(and(eq(submissions.id, id), eq(submissions.status, 'pending'))).returning()
    if (!after) throw fail(409, ALREADY_DECIDED_MESSAGE)

    const actorRef = { userId: actor.userId, role: 'item_manager' }
    await writeAudit(opts.event ?? null, {
      action: 'submission_approved',
      actor: actorRef,
      entityType: 'submission',
      entityId: id,
      oldValue: auditValue(s),
      newValue: {
        status: after.status,
        reviewedBy: actor.userId,
        approvedPrevious: previous,
        approvedChangePct: after.approvedChangePct,
        approvedFlags: after.approvedFlagReasons,
        recheckDifferences: re.differences,
        note: after.decisionNote,
      },
      reason: after.decisionNote,
    }, tx)
    await writeAudit(opts.event ?? null, {
      action: 'price_changed',
      actor: actorRef,
      entityType: 'price',
      entityId: `${s.supplierLifnr}/${s.item}`,
      oldValue: previous,
      newValue: { price: s.price, currency: s.currency, priceUnit: s.priceUnit, effectiveDate: s.effectiveDate, submissionId: s.id },
      reason: s.reason,
    }, tx)
    await supplierNotice(tx, after, 'approved', null)
    return after
  })
}

export async function rejectSubmission(db: Db, actor: ReviewerActor, id: string, input: RejectInput, opts: Omit<DecisionOptions, 'limitPct'>) {
  const s = await loadPending(db, id)
  return db.transaction(async (tx) => {
    const [after] = await tx.update(submissions).set({
      status: 'rejected',
      reviewedBy: actor.userId,
      reviewedAt: opts.now ?? new Date(),
      reviewReason: input.reason,
    }).where(and(eq(submissions.id, id), eq(submissions.status, 'pending'))).returning()
    if (!after) throw fail(409, ALREADY_DECIDED_MESSAGE)
    await writeAudit(opts.event ?? null, {
      action: 'submission_rejected',
      actor: { userId: actor.userId, role: 'item_manager' },
      entityType: 'submission',
      entityId: id,
      oldValue: auditValue(s),
      newValue: { status: after.status, reviewedBy: actor.userId, reviewReason: after.reviewReason },
      reason: after.reviewReason,
    }, tx)
    await supplierNotice(tx, after, 'rejected', input.reason)
    return after
  })
}

/** The submission as the decision page shows it after a decision. */
export async function decidedView(db: Db, id: string, today: string): Promise<ReviewSubmission> {
  const row = await loadOne(db, id)
  return reviewView(row, today, supersededSubmissions(await allApproved(db)).get(id) ?? null)
}

// ---- history -----------------------------------------------------------------------------------

/** Approved and rejected submissions, newest decision first (at most 500). Dates are Malaysian. */
export async function listDecided(db: Db, f: DecidedFilter, today: string): Promise<DecidedRow[]> {
  const where = [inArray(submissions.status, f.status ? [f.status] : ['approved', 'rejected'])]
  if (f.supplier) where.push(eq(submissions.supplierLifnr, f.supplier))
  if (f.item) where.push(eq(submissions.item, f.item))
  if (f.from) where.push(gte(submissions.reviewedAt, effectiveFrom(f.from)))
  if (f.to) where.push(lt(submissions.reviewedAt, effectiveFrom(addDays(f.to, 1))))
  const rows = await db.select({ s: submissions, supplierName: vendors.name, description: materials.description, reviewedByName: reviewer.displayName })
    .from(submissions)
    .leftJoin(vendors, eq(vendors.lifnr, submissions.supplierLifnr))
    .leftJoin(materials, eq(materials.matnr, submissions.item))
    .leftJoin(reviewer, eq(reviewer.id, submissions.reviewedBy))
    .where(and(...where))
    .orderBy(desc(submissions.reviewedAt), desc(submissions.id))
    .limit(500)
  const replaced = supersededSubmissions(await allApproved(db))
  return rows.map(r => reviewView(r, today, replaced.get(r.s.id) ?? null))
}

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

