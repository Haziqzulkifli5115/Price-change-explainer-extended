// The issues of the latest import (PR-9): unknown suppliers and items, Excel/SAP mismatches,
// approved prices not updated in SAP. Optional ?type= filter.
import { defineEventHandler } from 'h3'
import { z } from 'zod'
import { requireRole } from '../../utils/auth'
import { parseQuery } from '../../utils/query'
import { useDb } from '../../utils/db'
import { listImportIssues } from '../../review/exports'
import { importIssueType } from '../../db/schema'

const querySchema = z.object({ type: z.preprocess(v => (v === '' ? undefined : v), z.enum(importIssueType, { message: 'Choose an issue type.' }).optional()) })

export default defineEventHandler(async (event) => {
  requireRole(event, ['item_manager'])
  const { type } = parseQuery(event, querySchema)
  return listImportIssues(useDb(), type)
})
