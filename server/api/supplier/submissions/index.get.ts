// My submission history, newest first.
import { defineEventHandler } from 'h3'
import { requireSupplier } from '../../../utils/supplier'
import { useDb } from '../../../utils/db'
import { listSubmissions } from '../../../submissions/service'

export default defineEventHandler(async (event) => {
  const me = requireSupplier(event)
  return listSubmissions(useDb(), me.lifnr)
})
