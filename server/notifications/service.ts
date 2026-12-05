// The notification bell: the simulated email outbox, per signed-in person. A notification is
// addressed to one user (to_user_id: a supplier's decision) or to a whole role (to_role: new
// submissions for the item managers). Read state is per person (notification_reads), so one item
// manager reading a role notification does not hide it from the others.
import { and, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm'
import { notificationReads, notifications } from '../db/schema'
import type { Db } from '../db/types'
import type { Role } from '../../shared/auth'
import type { NotificationsResponse } from '../../shared/review-api'

const mine = (user: { id: string, role: Role }) => or(eq(notifications.toUserId, user.id), and(isNull(notifications.toUserId), eq(notifications.toRole, user.role)))

export async function listNotifications(db: Db, user: { id: string, role: Role }, limit = 30): Promise<NotificationsResponse> {
  const rows = await db.select({ n: notifications, readAt: notificationReads.readAt })
    .from(notifications)
    .leftJoin(notificationReads, and(eq(notificationReads.notificationId, notifications.id), eq(notificationReads.userId, user.id)))
    .where(mine(user))
    .orderBy(desc(notifications.createdAt), desc(notifications.id))
    .limit(limit)
  const [{ unread }] = await db.select({ unread: sql<number>`count(*)::int` })
    .from(notifications)
    .leftJoin(notificationReads, and(eq(notificationReads.notificationId, notifications.id), eq(notificationReads.userId, user.id)))
    .where(and(mine(user), isNull(notificationReads.userId))) as [{ unread: number }]
  return {
    unread: Number(unread),
    items: rows.map(({ n, readAt }) => ({ id: n.id, subject: n.subject, body: n.body, createdAt: n.createdAt.toISOString(), read: readAt !== null })),
  }
}

/** Marks the given notifications (or all of mine) as read. Ids that are not mine are ignored. */
export async function markNotificationsRead(db: Db, user: { id: string, role: Role }, ids: string[] | 'all'): Promise<number> {
  const where = ids === 'all' ? mine(user) : and(mine(user), inArray(notifications.id, ids.length ? ids : ['00000000-0000-0000-0000-000000000000']))
  const targets = await db.select({ id: notifications.id }).from(notifications).where(where)
  if (targets.length === 0) return 0
  await db.insert(notificationReads).values(targets.map(t => ({ notificationId: t.id, userId: user.id }))).onConflictDoNothing()
  return targets.length
}
