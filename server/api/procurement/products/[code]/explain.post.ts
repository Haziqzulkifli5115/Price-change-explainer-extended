// The AI explanation for one product and one comparison, streamed as server-sent events:
//   event: progress  data: {"stage":"Comparing" | "Asking AI" | "Checking the answer" | "Done" | "Fallback"}
//   event: result    data: ExplainResult (shared/ai.ts)
// Body (JSON, at most 16 KB): { comparison, date?, includePending, refresh }.
// Roles: procurement, item_manager, admin. A failing AI never fails the request: the result is then
// a fallback with the reason, and the page shows the facts.
import { createEventStream, defineEventHandler } from 'h3'
import { randomUUID } from 'node:crypto'
import { requireRole } from '../../../../utils/auth'
import { useDb } from '../../../../utils/db'
import { parseBody } from '../../../../utils/validate'
import { logger } from '../../../../utils/logger'
import { loadLegacyData } from '../../../../procurement/data'
import { productExists } from '../../../../procurement/service'
import { noImport, productCode, productNotFound } from '../../../../procurement/http'
import { explainProduct } from '../../../../ai/service'
import { aiSettings } from '../../../../ai/settings'
import { PROCUREMENT_READERS } from '../../../../../shared/procurement'
import { explainRequestSchema, type ExplainResult } from '../../../../../shared/ai'
import { malaysiaToday } from '../../../../../shared/time'

export default defineEventHandler(async (event) => {
  const user = requireRole(event, PROCUREMENT_READERS)
  const code = productCode(event)
  const body = await parseBody(event, explainRequestSchema)
  const db = useDb()
  // Unknown product or no import: a normal HTTP error before the stream starts.
  const data = await noImport(() => loadLegacyData(db))
  if (!productExists(data, code)) productNotFound(code)

  const today = malaysiaToday()
  const requestId = event.context.requestId ?? randomUUID()
  const stream = createEventStream(event)
  const send = (name: string, payload: unknown) => stream.push({ event: name, data: JSON.stringify(payload) })

  void (async () => {
    try {
      const result = await explainProduct(db, {
        requestId,
        code,
        kind: body.comparison,
        date: body.date ?? today,
        includePending: body.includePending,
        today,
        userId: user.id,
        userRole: user.role,
        refresh: body.refresh,
      }, { settings: aiSettings, onProgress: stage => void send('progress', { stage }) })
      await send('result', result)
    }
    catch (err) {
      logger.error('explain failed', { requestId, err: (err as Error).message })
      const fallback: ExplainResult = {
        outcome: 'fallback',
        status: 'error',
        message: 'The explanation could not be prepared. The facts are shown below.',
        explanation: null,
        warnings: [],
        evidenceHash: null,
        promptVersion: '',
        model: aiSettings.model,
        cached: false,
        attempts: 0,
        usage: { inputTokens: 0, outputTokens: 0, costUsd: '0', latencyMs: 0 },
        requestId,
      }
      await send('progress', { stage: 'Fallback' })
      await send('result', fallback)
    }
    finally {
      await stream.close()
    }
  })()

  return stream.send()
})
