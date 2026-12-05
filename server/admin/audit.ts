// The read-only audit log view for administrators (/admin/audit). Filters only; nothing is changed.
import { and, desc, eq, gte, lt, sql, type SQL } from 'drizzle-orm'
import { auditLog, users } from '../db/schema'
import type { Db } from '../db/types'
import type { AuditFilter } from '../../shared/review'
import { effectiveFrom } from '../../shared/time'

export const AUDIT_PAGE_SIZE = 50

const nextDay = (d: string) => {
  const t = new Date(`${d}T00:00:00Z`)
  t.setUTCDate(t.getUTCDate() + 1)
  return t.toISOString().slice(0, 10)
}

export async function listAudit(db: Db, f: AuditFilter) {
  const where: SQL[] = []
  if (f.action) where.push(eq(auditLog.action, f.action))
  if (f.actorRole) where.push(eq(auditLog.actorRole, f.actorRole))
  if (f.entityType) where.push(eq(auditLog.entityType, f.entityType))
  if (f.entityId) where.push(eq(auditLog.entityId, f.entityId))
  // Dates are Malaysian calendar days.
  if (f.from) where.push(gte(auditLog.at, effectiveFrom(f.from)))
  if (f.to) where.push(lt(auditLog.at, effectiveFrom(nextDay(f.to))))
  const cond = where.length ? and(...where) : undefined
  const rows = await db.select({ a: auditLog, actorEmail: users.email })
    .from(auditLog).leftJoin(users, eq(users.id, auditLog.actorUserId))
    .where(cond).orderBy(desc(auditLog.id)).limit(AUDIT_PAGE_SIZE).offset((f.page - 1) * AUDIT_PAGE_SIZE)
  const [{ total }] = await db.select({ total: sql<number>`count(*)::int` }).from(auditLog).where(cond) as [{ total: number }]
  const actions = (await db.selectDistinct({ action: auditLog.action }).from(auditLog)).map(r => r.action).sort()
  return {
    page: f.page,
    pageSize: AUDIT_PAGE_SIZE,
    total: Number(total),
    actions,
    rows: rows.map(({ a, actorEmail }) => ({
      id: a.id,
      at: a.at.toISOString(),
      actorEmail,
      actorRole: a.actorRole,
      action: a.action,
      entityType: a.entityType,
      entityId: a.entityId,
      oldValue: a.oldValue,
      newValue: a.newValue,
      reason: a.reason,
      requestId: a.requestId,
    })),
  }
}
