// Mark notifications as read: { ids: [...] } or { all: true }. Only my own are touched.
import { defineEventHandler } from 'h3'
import { requireUser } from '../../utils/auth'
import { parseBody } from '../../utils/validate'
import { useDb } from '../../utils/db'
import { markNotificationsRead } from '../../notifications/service'
import { markReadSchema } from '../../../shared/review'

export default defineEventHandler(async (event) => {
  const me = requireUser(event)
  const input = await parseBody(event, markReadSchema)
  return { marked: await markNotificationsRead(useDb(), me, input.all ? 'all' : input.ids!) }
})
