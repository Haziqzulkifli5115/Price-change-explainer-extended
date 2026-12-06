// The AI explanation workflow, as a LangGraph state graph. FIXED steps; the AI is one step of eight.
//
//   load_comparison (code)  costings + comparison + evidence pack, exactly as the page shows them
//   build_evidence  (code)  the AI's input: the evidence pack (minimised) + this comparison's warnings
//   check_cache     (code)  a verified answer for the same evidence_hash + warnings + prompt + model?
//   check_limits    (code)  per-user rate limit, then the daily cost cap
//   call_llm        (AI)    the only step that talks to the model; timeout + retries on 429/5xx/network
//   verify          (code)  verify.ts; problems -> call_llm ONCE more with the list of problems
//   answer                  the verified answer (logged)
//   fallback                the facts only, with the reason (logged)
//
//   verify ok -> answer | verify failed once -> call_llm | failed twice, timeout, error, rate limit,
//   cost cap, no evidence -> fallback.   Diagram: docs/ai-graph.mmd (npm run ai:graph).
//
// The state is typed with zod. Every dependency (database, model, clock) is passed in, so the tests
// run the real graph with a scripted model and an in-memory store.
import { z } from 'zod'
import { END, START, StateGraph } from '@langchain/langgraph'
import { Dec } from '../costing/decimal'
import { malaysiaToday } from '../../shared/time'
import type { ComparisonKind } from '../../shared/procurement'
import type { ComparisonView, DataWarning, ProductComparisonResponse } from '../../shared/procurement-api'
import { AI_CALL_STATUSES, type AiCallStatus, type Explanation, type ExplainResult, type ExplainStage } from '../../shared/ai'
import type { ComparisonOptions } from '../procurement/service'
import { buildAiInput, comparisonWarnings, warningsHash, type AiInput } from './input'
import { buildUserMessage, type Prompt } from './prompt'
import { callWithRetries, classifyLlmError, type LlmClient } from './llm'
import { verifyExplanation } from './verify'
import { callCostUsd } from './model-prices'
import type { AiSettings } from './settings'
import type { AiStore, AttemptLog } from './store'
import { logger } from '../utils/logger'

export interface ExplainRequest {
  requestId: string
  code: string
  kind: ComparisonKind
  date: string
  includePending: boolean
  today: string
  userId: string | null
  userRole: string
  /** Skip the cache and ask the AI again. */
  refresh: boolean
}

export interface ExplainDeps {
  loadComparison: (code: string, opts: ComparisonOptions) => Promise<ProductComparisonResponse | null>
  /** null when no model is configured (e.g. no API key): the request falls back with `llmUnavailable`. */
  llm: LlmClient | null
  llmUnavailable?: string
  /** Model and provider names for the cache key and the log (the client's own when there is one). */
  model: string
  provider: string
  store: AiStore
  prompt: Prompt
  settings: Pick<AiSettings, 'timeoutMs' | 'maxRetries' | 'overallTimeoutMs' | 'userLimitPerHour' | 'dailyCostCapUsd'>
  /** Secrets to scrub from any error text before it is logged (the API key). */
  secrets?: string[]
  now?: () => Date
  sleep?: (ms: number) => Promise<void>
  onProgress?: (stage: ExplainStage) => void
}

export const FALLBACK_MESSAGES = {
  timeout: 'AI timed out.',
  auth: 'AI key rejected, ask the administrator.',
  quota: 'The AI account has no credits left, ask the administrator.',
  notConfigured: 'AI is not configured, ask the administrator.',
  costCap: 'Daily AI budget reached. The facts are shown without AI until tomorrow (Malaysia time).',
  verifyFailed: 'The AI\'s answer did not pass the checks against the data, so only the facts are shown.',
  noChanges: 'Nothing changed in this comparison, so there is nothing to explain.',
} as const

const STATUSES = [...AI_CALL_STATUSES, 'no_changes', 'not_available'] as const

const attemptSchema = z.object({
  output: z.unknown(),
  problems: z.array(z.string()),
  input_tokens: z.number(),
  output_tokens: z.number(),
  latency_ms: z.number(),
  error: z.string().nullable(),
})

export const explainStateSchema = z.object({
  request: z.custom<ExplainRequest>(),
  startedAt: z.number(),
  comparison: z.custom<ComparisonView>().nullable().default(null),
  dataWarnings: z.array(z.custom<DataWarning>()).default([]),
  aiInput: z.custom<AiInput>().nullable().default(null),
  evidenceHash: z.string().nullable().default(null),
  warningsHash: z.string().nullable().default(null),
  attempts: z.array(attemptSchema).default([]),
  explanation: z.custom<Explanation>().nullable().default(null),
  problems: z.array(z.string()).default([]),
  status: z.enum(STATUSES).nullable().default(null),
  message: z.string().nullable().default(null),
  cached: z.boolean().default(false),
  usage: z.object({ inputTokens: z.number(), outputTokens: z.number(), costUsd: z.string(), latencyMs: z.number() }).nullable().default(null),
  /** Where to go next: set by each node, read by the conditional edges. */
  next: z.string().default(''),
})
export type ExplainState = z.infer<typeof explainStateSchema>
type Update = Partial<ExplainState>

/** The start of a Malaysia calendar day as an instant (Malaysia is UTC+8 all year). */
export const malaysiaDayStart = (day: string) => new Date(`${day}T00:00:00+08:00`)

/** An error as safe text: name, HTTP status and message, with the key and anything key-like removed. */
export function safeErrorText(err: unknown, secrets: string[] = []): string {
  const e = err as { name?: string, status?: number, message?: string }
  let text = `${e?.name ?? 'Error'}${typeof e?.status === 'number' ? ` (HTTP ${e.status})` : ''}: ${e?.message ?? String(err)}`
  for (const s of secrets) if (s && s.length >= 6) text = text.split(s).join('[redacted]')
  return text.replace(/\bsk-[\w*-]+/g, 'sk-[redacted]').replace(/Bearer\s+\S+/gi, 'Bearer [redacted]').slice(0, 300)
}

export function buildExplainGraph(deps: ExplainDeps) {
  const now = deps.now ?? (() => new Date())
  const progress = (stage: ExplainStage) => deps.onProgress?.(stage)
  const model = deps.llm?.model ?? deps.model
  const provider = deps.llm?.provider ?? deps.provider

  async function loadComparison(s: ExplainState): Promise<Update> {
    progress('Comparing')
    const r = s.request
    const res = await deps.loadComparison(r.code, { date: r.date, includePending: r.includePending, today: r.today })
    if (!res) return { status: 'not_available', message: `Product ${r.code} was not found.`, next: 'fallback' }
    return { comparison: res.comparisons[r.kind], dataWarnings: res.warnings, next: 'build_evidence' }
  }

  async function buildEvidence(s: ExplainState): Promise<Update> {
    const c = s.comparison!
    if (!c.evidence || !c.evidenceHash) return { status: 'not_available', message: `This comparison could not be calculated: ${c.error ?? 'unknown reason'}.`, next: 'fallback' }
    if (c.evidence.lines.length === 0) return { status: 'no_changes', message: FALLBACK_MESSAGES.noChanges, next: 'fallback' }
    const warnings = comparisonWarnings(s.dataWarnings, s.request.kind, c.evidence)
    return { aiInput: buildAiInput(c.evidence, warnings), evidenceHash: c.evidenceHash, warningsHash: warningsHash(warnings), next: 'check_cache' }
  }

  async function checkCache(s: ExplainState): Promise<Update> {
    if (s.request.refresh) return { next: 'check_limits' }
    const stored = await deps.store.findVerified({ evidenceHash: s.evidenceHash!, warningsHash: s.warningsHash!, promptVersion: deps.prompt.version, model })
    if (stored) {
      // Checked again: a stored answer is only reused if it still passes today's verifier.
      const v = verifyExplanation(stored, s.aiInput!)
      if (v.problems.length === 0) return { explanation: v.explanation, status: 'cache_hit', cached: true, next: 'answer' }
    }
    return { next: 'check_limits' }
  }

  async function checkLimits(s: ExplainState): Promise<Update> {
    const t = now()
    const limit = deps.settings.userLimitPerHour
    if (s.request.userId) {
      const used = await deps.store.countUserCalls(s.request.userId, new Date(t.getTime() - 3600_000))
      if (used >= limit) return { status: 'rate_limited', message: `You have asked for ${limit} AI explanations in the last hour, the limit. Try again later; the facts are shown below.`, next: 'fallback' }
    }
    const day = malaysiaToday(t)
    const spent = await deps.store.spentOn(day)
    const cap = new Dec(deps.settings.dailyCostCapUsd)
    if (spent.gte(cap)) {
      await deps.store.notifyCostCap(day, cap.toFixed(2), spent.toFixed(6), malaysiaDayStart(day))
      return { status: 'cost_cap', message: FALLBACK_MESSAGES.costCap, next: 'fallback' }
    }
    return { next: 'call_llm' }
  }

  async function callLlm(s: ExplainState): Promise<Update> {
    progress('Asking AI')
    const attempt = (a: Partial<AttemptLog>): AttemptLog => ({ output: null, problems: [], input_tokens: 0, output_tokens: 0, latency_ms: 0, error: null, ...a })
    if (!deps.llm) {
      return { attempts: [...s.attempts, attempt({ error: 'no model configured' })], status: 'error', message: deps.llmUnavailable ?? FALLBACK_MESSAGES.notConfigured, next: 'fallback' }
    }
    const t0 = now().getTime()
    try {
      const { reply } = await callWithRetries(deps.llm, deps.prompt.system, buildUserMessage(s.aiInput!, s.problems), {
        timeoutMs: deps.settings.timeoutMs,
        maxRetries: deps.settings.maxRetries,
        deadline: s.startedAt + deps.settings.overallTimeoutMs,
        now: () => now().getTime(),
        sleep: deps.sleep,
      })
      const a = attempt({ output: reply.output, problems: reply.parseError ? [reply.parseError] : [], input_tokens: reply.inputTokens, output_tokens: reply.outputTokens, latency_ms: now().getTime() - t0 })
      return { attempts: [...s.attempts, a], next: 'verify' }
    }
    catch (err) {
      const kind = classifyLlmError(err)
      const status: AiCallStatus = kind === 'timeout' ? 'timeout' : 'error'
      const message = kind === 'timeout' ? FALLBACK_MESSAGES.timeout : kind === 'auth' ? FALLBACK_MESSAGES.auth : kind === 'quota' ? FALLBACK_MESSAGES.quota : 'The AI service is not available right now.'
      const a = attempt({ latency_ms: now().getTime() - t0, error: safeErrorText(err, deps.secrets) })
      return { attempts: [...s.attempts, a], status, message, next: 'fallback' }
    }
  }

  async function verify(s: ExplainState): Promise<Update> {
    progress('Checking the answer')
    const last = s.attempts.at(-1)!
    const v = verifyExplanation(last.output, s.aiInput!)
    const problems = [...last.problems, ...v.problems]
    const attempts = [...s.attempts.slice(0, -1), { ...last, problems }]
    if (problems.length === 0) return { attempts, explanation: v.explanation, problems: [], status: 'ok', next: 'answer' }
    if (attempts.length < 2) return { attempts, problems, next: 'call_llm' }
    return { attempts, problems, status: 'verify_failed', message: FALLBACK_MESSAGES.verifyFailed, next: 'fallback' }
  }

  /** Usage totals and the log record (only when there is evidence to log). */
  async function finish(s: ExplainState): Promise<Update> {
    const inputTokens = s.attempts.reduce((n, a) => n + a.input_tokens, 0)
    const outputTokens = s.attempts.reduce((n, a) => n + a.output_tokens, 0)
    const usage = { inputTokens, outputTokens, costUsd: callCostUsd(model, inputTokens, outputTokens, provider).toFixed(8), latencyMs: now().getTime() - s.startedAt }
    const status = s.status
    if (s.aiInput && s.evidenceHash && s.warningsHash && status && (AI_CALL_STATUSES as readonly string[]).includes(status)) {
      const t = now()
      try {
        await deps.store.record({
          at: t,
          day: malaysiaToday(t),
          requestId: s.request.requestId,
          userId: s.request.userId,
          userRole: s.request.userRole,
          product: s.request.code,
          comparison: s.request.kind,
          promptVersion: deps.prompt.version,
          provider,
          model,
          inputTokens,
          outputTokens,
          costUsd: usage.costUsd,
          latencyMs: usage.latencyMs,
          status: status as AiCallStatus,
          problems: s.problems,
          evidenceHash: s.evidenceHash,
          warningsHash: s.warningsHash,
          input: s.aiInput,
          output: s.explanation ?? s.attempts.at(-1)?.output ?? null,
          attempts: s.attempts,
        })
      }
      catch (err) {
        logger.error('could not record the AI call', { requestId: s.request.requestId, err: (err as Error).message })
      }
    }
    return { usage }
  }

  const answer = async (s: ExplainState): Promise<Update> => {
    progress('Done')
    return finish(s)
  }
  const fallback = async (s: ExplainState): Promise<Update> => {
    progress('Fallback')
    return { ...(await finish(s)), explanation: null }
  }

  const go = (s: ExplainState) => s.next
  return new StateGraph(explainStateSchema)
    .addNode('load_comparison', loadComparison)
    .addNode('build_evidence', buildEvidence)
    .addNode('check_cache', checkCache)
    .addNode('check_limits', checkLimits)
    .addNode('call_llm', callLlm)
    .addNode('verify', verify)
    .addNode('answer', answer)
    .addNode('fallback', fallback)
    .addEdge(START, 'load_comparison')
    .addConditionalEdges('load_comparison', go, ['build_evidence', 'fallback'])
    .addConditionalEdges('build_evidence', go, ['check_cache', 'fallback'])
    .addConditionalEdges('check_cache', go, ['answer', 'check_limits'])
    .addConditionalEdges('check_limits', go, ['call_llm', 'fallback'])
    .addConditionalEdges('call_llm', go, ['verify', 'fallback'])
    .addConditionalEdges('verify', go, ['answer', 'call_llm', 'fallback'])
    .addEdge('answer', END)
    .addEdge('fallback', END)
    .compile()
}

/** Runs the workflow once and shapes the page's result. */
export async function runExplain(deps: ExplainDeps, request: ExplainRequest): Promise<ExplainResult> {
  const now = deps.now ?? (() => new Date())
  const s = await buildExplainGraph(deps).invoke({ request, startedAt: now().getTime() }, { recursionLimit: 25 }) as ExplainState
  const ok = s.explanation !== null && (s.status === 'ok' || s.status === 'cache_hit')
  return {
    outcome: ok ? 'answer' : 'fallback',
    status: s.status ?? 'not_available',
    message: ok ? null : s.message,
    explanation: ok ? s.explanation : null,
    warnings: s.aiInput?.warnings ?? [],
    evidenceHash: s.evidenceHash,
    promptVersion: deps.prompt.version,
    model: deps.llm?.model ?? deps.model,
    cached: s.cached,
    attempts: s.attempts.length,
    usage: s.usage ?? { inputTokens: 0, outputTokens: 0, costUsd: '0.00000000', latencyMs: 0 }, // always set: every path ends in answer or fallback
    requestId: request.requestId,
  }
}
