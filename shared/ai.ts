// The AI explanation's shapes, shared by the server (server/ai/) and the procurement page.
// The AI only writes WORDS. Every number and every source on the page comes from the evidence pack
// (code); the AI's answer is checked by server/ai/verify.ts before it is shown.
import { z } from 'zod'
import { COMPARISON_KINDS, costingDateSchema } from './procurement'

/** What happened to one explain request (the ai_calls.status column and logs/ai-calls.jsonl). */
export const AI_CALL_STATUSES = ['ok', 'verify_failed', 'timeout', 'error', 'rate_limited', 'cost_cap', 'cache_hit'] as const
export type AiCallStatus = (typeof AI_CALL_STATUSES)[number]

/**
 * The JSON the model must return (LangChain withStructuredOutput turns this into a JSON schema).
 * Structure only on purpose: the limits (120 words, no digits, exact quotes, ...) are checked by the
 * verifier, so a breach becomes a listed problem the model is asked to fix, not an opaque parse error.
 */
export const explanationSchema = z.object({
  summary: z.string().describe('Plain English, at most 120 words, no digits.'),
  themes: z.array(z.object({
    theme: z.string().describe('A short theme name, e.g. raw material, labour, FX, tariff or freight, discount.'),
    fact_ids: z.array(z.string()).describe('Ids of the facts in this theme (E1, E2, ...).'),
    explanation: z.string().describe('One or two sentences, no digits.'),
  })),
  items: z.array(z.object({
    fact_id: z.string(),
    quote: z.string().nullable().describe('Words copied EXACTLY from this fact\'s reason_text, or null when it has none.'),
    comment: z.string().describe('A short comment, no digits.'),
  })),
  unexplained_fact_ids: z.array(z.string()),
  warnings: z.array(z.string()).describe('One per data warning, starting with its id and a colon, e.g. "W1: ...".'),
})
export type Explanation = z.infer<typeof explanationSchema>

/** POST /api/procurement/products/:code/explain */
export const explainRequestSchema = z.object({
  comparison: z.enum(COMPARISON_KINDS).default('fy2025_to_current'),
  date: costingDateSchema.optional(),
  includePending: z.boolean().default(false),
  /** Ask the AI again even if a checked answer for the same evidence is stored. */
  refresh: z.boolean().default(false),
}).strict()
export type ExplainRequestBody = z.infer<typeof explainRequestSchema>

/** Progress events streamed to the page (server-sent events, `event: progress`). */
export const EXPLAIN_STAGES = ['Comparing', 'Asking AI', 'Checking the answer', 'Done', 'Fallback'] as const
export type ExplainStage = (typeof EXPLAIN_STAGES)[number]

/** A data warning as the AI is given it: an id (W1, W2, ...) the answer must mention. */
export interface AiWarning {
  id: string
  severity: 'error' | 'warning' | 'info'
  message: string
}

/** The final event (`event: result`). */
export interface ExplainResult {
  /** answer = a checked AI answer; fallback = the facts only, with `message` saying why. */
  outcome: 'answer' | 'fallback'
  /** no_changes: nothing changed, so nothing to explain; not_available: no evidence (no product, costing error). */
  status: AiCallStatus | 'no_changes' | 'not_available'
  message: string | null
  explanation: Explanation | null // only when outcome = answer (verified)
  warnings: AiWarning[] // the warnings the AI was given (W ids)
  evidenceHash: string | null
  promptVersion: string
  model: string
  cached: boolean
  attempts: number // AI calls made for this request (0 for a cache hit)
  usage: { inputTokens: number, outputTokens: number, costUsd: string, latencyMs: number }
  requestId: string
}
