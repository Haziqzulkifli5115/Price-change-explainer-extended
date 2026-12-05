// The one way to write to the audit log (PR-4). Every security-relevant action calls writeAudit.
//
// - The actor (user id and role) is taken from the signed-in user of the request, unless given
//   (sign-in events name the account; scripts have no request).
// - old/new values are cleaned first: any field whose name looks like a password, hash, token,
//   secret, cookie or session is DROPPED, at any depth, so these can never reach the log.
// - Rows can only be added: the database refuses UPDATE, DELETE and TRUNCATE (migration 0002).
import type { H3Event } from 'h3'
import { auditLog } from '../db/schema'
import type { DbOrTx } from '../db/types'
import { useDb } from './db'

export type AuditAction =
  | 'login_success'
  | 'login_failed'
  | 'account_locked'
  | 'logout'
  | 'user_created'
  | 'user_disabled'
  | 'user_enabled'
  | 'user_unlocked'
  | 'password_reset'
  | 'admin_bootstrapped'
  | 'demo_accounts_seeded'
  | 'submission_created'
  | 'submission_withdrawn'
  | 'submission_approved'
  | 'submission_rejected'
  | 'price_changed'
  | 'sap_export_created'
  | 'sap_export_downloaded'
  | 'sap_reconciled'

export interface AuditEntry {
  action: AuditAction
  entityType?: string | null
  entityId?: string | null
  oldValue?: unknown
  newValue?: unknown
  reason?: string | null
  /** Overrides the signed-in user (sign-in events, scripts). null = no actor. */
  actor?: { userId: string | null, role: string | null }
}

const SENSITIVE_KEY = /pass(word)?|hash|secret|token|cookie|session|credential|api[-_]?key/i

/** Removes sensitive fields (by name, at any depth). Exported for tests. */
export function sanitizeAuditValue(value: unknown, depth = 0): unknown {
  if (value === undefined) return null
  if (value === null || typeof value !== 'object') return value
  if (depth > 8) return '[too deep]'
  if (value instanceof Date) return value.toISOString()
  if (Array.isArray(value)) return value.map(v => sanitizeAuditValue(v, depth + 1))
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(value)) {
    if (SENSITIVE_KEY.test(k)) continue
    out[k] = sanitizeAuditValue(v, depth + 1)
  }
  return out
}

/** Writes one audit row. Pass `db` to write inside a transaction together with the change. */
export async function writeAudit(event: H3Event | null, entry: AuditEntry, db: DbOrTx = useDb()): Promise<void> {
  const auth = event?.context.auth
  const actor = entry.actor ?? { userId: auth?.id ?? null, role: auth?.role ?? null }
  await db.insert(auditLog).values({
    actorUserId: actor.userId,
    actorRole: actor.role,
    action: entry.action,
    entityType: entry.entityType ?? null,
    entityId: entry.entityId ?? null,
    oldValue: entry.oldValue === undefined ? null : sanitizeAuditValue(entry.oldValue),
    newValue: entry.newValue === undefined ? null : sanitizeAuditValue(entry.newValue),
    reason: entry.reason ?? null,
    requestId: event?.context.requestId ?? null,
  })
}
