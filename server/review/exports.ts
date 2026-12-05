// SAP export batches and the import issues page. We cannot write to SAP (PR-9): the item manager
// downloads a batch file, enters each line in ME11/ME12, and the next import confirms it
// (server/review/sap-sync.ts).
//
// - A batch holds every approved submission not yet exported, except one replaced by a later
//   approval for the same supplier, item and date (that one is never entered in SAP).
// - The file's exact bytes are kept with the batch, so a re-download is identical (same SHA-256).
// - Two item managers creating a batch at the same moment cannot export a submission twice: the
//   rows are locked (SELECT ... FOR UPDATE) and the database trigger allows exported_batch_id to be
//   set only once.
import { createHash, randomUUID } from 'node:crypto'
import { and, asc, desc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import type { H3Event } from 'h3'
import { importIssues, importRuns, materials, priceConditions, sapExportBatches, submissions, users, vendors } from '../db/schema'
import type { Db, DbOrTx } from '../db/types'
import { writeAudit } from '../utils/audit'
import { supersededSubmissions } from '../pricing/latest-price'
import { buildSapCsv, sapExportFileName, type SapExportLine } from '../pricing/sap-export'
import { fail, UUID } from '../submissions/service'
import { submissionStage } from '../../shared/review'
import type { ExportBatchDetail, ExportBatchRow, ExportsResponse, ImportIssuesResponse } from '../../shared/review-api'

const reviewer = alias(users, 'reviewer')
const creator = alias(users, 'creator')

export const NOTHING_TO_EXPORT_MESSAGE = 'There are no approved prices waiting to be exported.'

export const sha256 = (text: string) => createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex')

async function approvedForTieRule(db: DbOrTx) {
  return db.select({
    id: submissions.id, supplierLifnr: submissions.supplierLifnr, item: submissions.item, effectiveDate: submissions.effectiveDate,
    currency: submissions.currency, price: submissions.price, priceUnit: submissions.priceUnit, status: submissions.status, reviewedAt: submissions.reviewedAt,
  }).from(submissions).where(eq(submissions.status, 'approved'))
}

/** The latest successful import run, whose issues are the current ones. */
export async function latestImportRun(db: DbOrTx) {
  const [run] = await db.select().from(importRuns).where(eq(importRuns.status, 'succeeded')).orderBy(desc(importRuns.id)).limit(1)
  return run ?? null
}

/** Approved prices not yet in a batch and not replaced by a later approval. */
async function readyToExport(db: DbOrTx, lock: boolean) {
  const q = db.select({
    id: submissions.id,
    supplierLifnr: submissions.supplierLifnr,
    item: submissions.item,
    price: submissions.price,
    currency: submissions.currency,
    priceUnit: submissions.priceUnit,
    effectiveDate: submissions.effectiveDate,
    reason: submissions.reason,
    reviewedAt: submissions.reviewedAt,
    approvedBy: reviewer.displayName,
    materialUom: materials.uom,
  }).from(submissions)
    .leftJoin(reviewer, eq(reviewer.id, submissions.reviewedBy))
    .leftJoin(materials, eq(materials.matnr, submissions.item))
    .where(and(eq(submissions.status, 'approved'), isNull(submissions.exportedBatchId)))
    .orderBy(asc(submissions.reviewedAt))
  const rows = lock ? await q.for('update', { of: submissions }) : await q
  const replaced = supersededSubmissions(await approvedForTieRule(db))
  return rows.filter(r => !replaced.has(r.id))
}

export async function createExportBatch(db: Db, actor: { userId: string }, event: H3Event | null, now = new Date()) {
  return db.transaction(async (tx) => {
    const rows = await readyToExport(tx, true)
    if (rows.length === 0) throw fail(400, NOTHING_TO_EXPORT_MESSAGE)
    // SAP's unit of measure for the line: the unit on that vendor's condition for the item, else MARA's.
    const conds = await tx.selectDistinct({ vendor: priceConditions.vendor, material: priceConditions.material, uom: priceConditions.uom })
      .from(priceConditions).where(inArray(priceConditions.material, [...new Set(rows.map(r => r.item))]))
    const uomOf = (vendor: string, item: string, fallback: string | null) => conds.find(c => c.vendor === vendor && c.material === item)?.uom ?? fallback ?? 'EA'
    const lines: SapExportLine[] = rows.map(r => ({
      vendor: r.supplierLifnr,
      item: r.item,
      price: r.price,
      currency: r.currency,
      priceUnit: r.priceUnit,
      uom: uomOf(r.supplierLifnr, r.item, r.materialUom),
      effectiveDate: r.effectiveDate,
      reason: r.reason,
      submissionId: r.id,
      approvedBy: r.approvedBy ?? '',
      approvedAt: r.reviewedAt!,
    }))
    const id = randomUUID()
    const content = buildSapCsv(lines)
    const fileName = sapExportFileName(now, id)
    const fileSha256 = sha256(content)
    const [batch] = await tx.insert(sapExportBatches).values({ id, createdBy: actor.userId, createdAt: now, rowCount: lines.length, fileSha256, fileName, content }).returning()
    await tx.update(submissions).set({ exportedBatchId: id }).where(inArray(submissions.id, rows.map(r => r.id)))
    await writeAudit(event, {
      action: 'sap_export_created',
      actor: { userId: actor.userId, role: 'item_manager' },
      entityType: 'sap_export_batch',
      entityId: id,
      newValue: { fileName, rowCount: lines.length, fileSha256, submissionIds: rows.map(r => r.id) },
    }, tx)
    return batch!
  })
}

/** Batches, newest first, with how many lines SAP confirmed, still waits for, or shows differently. */
export async function listExportBatches(db: Db): Promise<ExportsResponse> {
  const run = await latestImportRun(db)
  const batches = await db.select({ b: sapExportBatches, createdByName: creator.displayName })
    .from(sapExportBatches).leftJoin(creator, eq(creator.id, sapExportBatches.createdBy))
    .orderBy(desc(sapExportBatches.createdAt))
  const counts = await batchCounts(db, run?.id ?? null)
  const ready = await readyToExport(db, false)
  return {
    readyToExport: ready.length,
    batches: batches.map(({ b, createdByName }) => batchRow(b, createdByName, counts.get(b.id))),
  }
}

async function batchCounts(db: DbOrTx, runId: number | null) {
  const rows = await db.select({
    batch: submissions.exportedBatchId,
    confirmed: sql<number>`count(*) filter (where ${submissions.sapConfirmedAt} is not null)::int`,
    mismatch: runId === null
      ? sql<number>`0`
      : sql<number>`count(*) filter (where ${submissions.sapConfirmedAt} is null and exists (select 1 from ${importIssues} i where i.run_id = ${runId} and i.type = 'sap_not_updated' and i.submission_id = "submissions"."id"))::int`,
  }).from(submissions).where(isNotNull(submissions.exportedBatchId)).groupBy(submissions.exportedBatchId)
  return new Map(rows.map(r => [r.batch!, { confirmed: Number(r.confirmed), mismatch: Number(r.mismatch) }]))
}

function batchRow(b: typeof sapExportBatches.$inferSelect, createdByName: string | null, c?: { confirmed: number, mismatch: number }): ExportBatchRow {
  const confirmed = c?.confirmed ?? 0
  const mismatch = c?.mismatch ?? 0
  return {
    id: b.id,
    fileName: b.fileName,
    createdAt: b.createdAt.toISOString(),
    createdByName,
    rowCount: b.rowCount,
    fileSha256: b.fileSha256,
    confirmed,
    mismatch,
    waiting: b.rowCount - confirmed - mismatch,
  }
}

async function loadBatch(db: DbOrTx, id: string) {
  if (!UUID.test(id)) throw fail(404, 'Export batch not found.')
  const [row] = await db.select({ b: sapExportBatches, createdByName: creator.displayName })
    .from(sapExportBatches).leftJoin(creator, eq(creator.id, sapExportBatches.createdBy)).where(eq(sapExportBatches.id, id))
  if (!row) throw fail(404, 'Export batch not found.')
  return row
}

/** The batch file, byte for byte as created (checked against its stored SHA-256). */
export async function downloadExportBatch(db: Db, id: string, actor: { userId: string, role: string }, event: H3Event | null) {
  const { b } = await loadBatch(db, id)
  if (sha256(b.content) !== b.fileSha256) throw fail(500, 'The stored export file does not match its checksum. Contact the administrator.')
  await writeAudit(event, {
    action: 'sap_export_downloaded',
    actor,
    entityType: 'sap_export_batch',
    entityId: b.id,
    newValue: { fileName: b.fileName, fileSha256: b.fileSha256 },
  })
  return { fileName: b.fileName, content: b.content, sha256: b.fileSha256 }
}

/** The checklist page: the batch and each line with its SAP state. */
export async function exportBatchDetail(db: Db, id: string): Promise<ExportBatchDetail> {
  const { b, createdByName } = await loadBatch(db, id)
  const run = await latestImportRun(db)
  const rows = await db.select({ s: submissions, supplierName: vendors.name, description: materials.description })
    .from(submissions)
    .leftJoin(vendors, eq(vendors.lifnr, submissions.supplierLifnr))
    .leftJoin(materials, eq(materials.matnr, submissions.item))
    .where(eq(submissions.exportedBatchId, id))
    .orderBy(asc(submissions.supplierLifnr), asc(submissions.item), asc(submissions.effectiveDate))
  const issues = run
    ? await db.select({ submissionId: importIssues.submissionId, message: importIssues.message }).from(importIssues)
        .where(and(eq(importIssues.runId, run.id), eq(importIssues.type, 'sap_not_updated')))
    : []
  const issueOf = new Map(issues.map(i => [i.submissionId, i.message]))
  const counts = await batchCounts(db, run?.id ?? null)
  return {
    ...batchRow(b, createdByName, counts.get(id)),
    latestImportRun: run ? { id: run.id, finishedAt: run.finishedAt?.toISOString() ?? null } : null,
    lines: rows.map(({ s, supplierName, description }) => ({
      submissionId: s.id,
      supplierLifnr: s.supplierLifnr,
      supplierName,
      item: s.item,
      description,
      price: s.price,
      currency: s.currency,
      priceUnit: s.priceUnit,
      effectiveDate: s.effectiveDate,
      stage: submissionStage(s),
      issue: s.sapConfirmedAt ? null : issueOf.get(s.id) ?? null,
    })),
  }
}

// ---- import issues (PR-9) ----------------------------------------------------------------------

/** The issues of the latest successful import: unknown suppliers and items, Excel/SAP mismatches, SAP not updated. */
export async function listImportIssues(db: Db, type?: string): Promise<ImportIssuesResponse> {
  const run = await latestImportRun(db)
  if (!run) return { run: null, counts: {}, issues: [] }
  const all = await db.select().from(importIssues).where(eq(importIssues.runId, run.id)).orderBy(asc(importIssues.type), asc(importIssues.item), asc(importIssues.id))
  const counts: Record<string, number> = {}
  for (const i of all) counts[i.type] = (counts[i.type] ?? 0) + 1
  return {
    run: { id: run.id, startedAt: run.startedAt.toISOString(), finishedAt: run.finishedAt?.toISOString() ?? null, costingDate: run.costingDate },
    counts,
    issues: all.filter(i => !type || i.type === type).map(i => ({
      id: i.id, type: i.type, severity: i.severity, item: i.item, vendor: i.vendor, message: i.message,
      sourceFile: i.sourceFile, sourceSheet: i.sourceSheet, sourceRow: i.sourceRow, submissionId: i.submissionId,
    })),
  }
}
