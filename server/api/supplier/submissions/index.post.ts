// Submit a new price. 201 with the new submission; 200 with the ORIGINAL one when the same
// idempotency key is sent again (no duplicate); 409 when a pending price for the same item and
// effective date already exists. "Today" is the server's, in Malaysia time.
import { defineEventHandler, setResponseStatus } from 'h3'
import { requireSupplier } from '../../../utils/supplier'
import { parseBody } from '../../../utils/validate'
import { useDb } from '../../../utils/db'
import { settings } from '../../../utils/settings'
import { createSubmission } from '../../../submissions/service'
import { makeSubmissionSchema } from '../../../../shared/submission'
import { malaysiaToday } from '../../../../shared/time'

export default defineEventHandler(async (event) => {
  const me = requireSupplier(event)
  const today = malaysiaToday()
  const input = await parseBody(event, makeSubmissionSchema(today))
  const result = await createSubmission(useDb(), me, input, { today, limitPct: settings.largeChangePct, event })
  setResponseStatus(event, result.created ? 201 : 200)
  return result.submission
})
