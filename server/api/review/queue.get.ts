// The approval queue: pending submissions, flagged first, then oldest first.
import { defineEventHandler } from 'h3'
import { requireRole } from '../../utils/auth'
import { useDb } from '../../utils/db'
import { listQueue } from '../../review/service'
import { malaysiaToday } from '../../../shared/time'

export default defineEventHandler(async (event) => {
  requireRole(event, ['item_manager'])
  const now = new Date()
  return listQueue(useDb(), now, malaysiaToday(now))
})
