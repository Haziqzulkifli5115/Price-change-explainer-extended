// The reconcile step that runs inside every import (server/import/run-import.ts), in the same
// transaction as the fresh SAP data: exported, not-yet-confirmed approved prices are looked up in
// the new SAP price conditions (rules: server/pricing/sap-reconcile.ts).
//  - a match sets sap_confirmed_at / sap_confirmed_run_id on the submission;
//  - a different price, or still missing 7 days after export, becomes an import issue
//    'sap_not_updated' (in the import report and on the review pages).
import { and, eq, inArray, isNotNull, isNull } from 'drizzle-orm'
import { sapExportBatches, submissions } from '../db/schema'
import type { DbOrTx } from '../db/types'
import { writeAudit } from '../utils/audit'
import { supersededSubmissions } from '../pricing/latest-price'
import { reconcileWithSap, type ImportedCondition, type ReconcileResult } from '../pricing/sap-reconcile'
import type { Issue } from '../import/types'

export interface SapSyncResult extends ReconcileResult {
  checked: number
}

export async function reconcileSapAfterImport(tx: DbOrTx, runId: number, conditions: ImportedCondition[], now: Date): Promise<{ result: SapSyncResult, issues: Issue[] }> {
  const exported = await tx.select({
    id: submissions.id,
    vendor: submissions.supplierLifnr,
    item: submissions.item,
    effectiveDate: submissions.effectiveDate,
    price: submissions.price,
    currency: submissions.currency,
    priceUnit: submissions.priceUnit,
    exportedAt: sapExportBatches.createdAt,
  }).from(submissions)
    .innerJoin(sapExportBatches, eq(sapExportBatches.id, submissions.exportedBatchId))
    .where(and(eq(submissions.status, 'approved'), isNotNull(submissions.exportedBatchId), isNull(submissions.sapConfirmedAt)))
  if (exported.length === 0) return { result: { checked: 0, confirmed: [], waiting: [], issues: [] }, issues: [] }

  // A price replaced by a later approval for the same date is not expected in SAP.
  const approved = await tx.select({
    id: submissions.id, supplierLifnr: submissions.supplierLifnr, item: submissions.item, effectiveDate: submissions.effectiveDate,
    currency: submissions.currency, price: submissions.price, priceUnit: submissions.priceUnit, status: submissions.status, reviewedAt: submissions.reviewedAt,
  }).from(submissions).where(eq(submissions.status, 'approved'))
  const replaced = supersededSubmissions(approved)
  const toCheck = exported.filter(e => !replaced.has(e.id))

  const result = reconcileWithSap(toCheck, conditions, now)
  if (result.confirmed.length) {
    await tx.update(submissions).set({ sapConfirmedAt: now, sapConfirmedRunId: runId }).where(inArray(submissions.id, result.confirmed))
  }
  await writeAudit(null, {
    action: 'sap_reconciled',
    actor: { userId: null, role: 'system' },
    entityType: 'import_run',
    entityId: String(runId),
    newValue: { checked: toCheck.length, confirmed: result.confirmed, waiting: result.waiting, notUpdated: result.issues.map(i => i.submissionId) },
  }, tx)
  const issues: Issue[] = result.issues.map(i => ({
    type: 'sap_not_updated',
    severity: 'error',
    item: i.item,
    vendor: i.vendor,
    message: i.message,
    submissionId: i.submissionId,
  }))
  return { result: { ...result, checked: toCheck.length }, issues }
}
