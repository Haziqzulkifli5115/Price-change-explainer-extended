// Withdraw my own pending submission. Someone else's id answers 404, like an unknown id.
import { defineEventHandler, getRouterParam } from 'h3'
import { requireSupplier } from '../../../../utils/supplier'
import { parseBody } from '../../../../utils/validate'
import { useDb } from '../../../../utils/db'
import { withdrawSubmission } from '../../../../submissions/service'
import { withdrawSchema } from '../../../../../shared/submission'

export default defineEventHandler(async (event) => {
  const me = requireSupplier(event)
  const { reason } = await parseBody(event, withdrawSchema)
  return withdrawSubmission(useDb(), me, getRouterParam(event, 'id') ?? '', reason, event)
})
