// My notifications (the bell in the top bar), newest first, with the unread count. Every role.
import { defineEventHandler } from 'h3'
import { requireUser } from '../../utils/auth'
import { useDb } from '../../utils/db'
import { listNotifications } from '../../notifications/service'

export default defineEventHandler(async (event) => {
  const me = requireUser(event)
  return listNotifications(useDb(), me)
})
