// The language model behind one small interface, so the graph does not care which one it is:
//  - openai: LangChain's ChatOpenAI with withStructuredOutput (the answer must match explanationSchema)
//  - fake:   scripted answers, for the tests and offline demos (NUXT_LLM_PROVIDER=fake); never calls out
//
// Also here: the per-call timeout and the retries. Retries happen ONLY on 429 (rate limited by the
// provider), 5xx (provider error) and network errors, with a growing pause (backoff), and never
// past the overall deadline. A timeout, a rejected key or any other error is not retried.
import { ChatOpenAI } from '@langchain/openai'
import type { ReasoningEffort } from './settings'
import { HumanMessage, SystemMessage, type AIMessage } from '@langchain/core/messages'
import { explanationSchema, type Explanation } from '../../shared/ai'
import { evidenceFromUserMessage } from './prompt'
import type { AiInput } from './input'

export interface LlmRequest {
  system: string
  user: string
  signal: AbortSignal
}

export interface LlmReply {
  /** The parsed JSON answer, or null when the model's text was not JSON for the schema. */
  output: unknown
  parseError: string | null
  inputTokens: number
  outputTokens: number
}

export interface LlmClient {
  readonly provider: string
  readonly model: string
  call(req: LlmRequest): Promise<LlmReply>
}

// ---- errors ------------------------------------------------------------------------------------

export class LlmTimeoutError extends Error {
  constructor(ms: number) {
    super(`the AI did not answer within ${ms} ms`)
    this.name = 'LlmTimeoutError'
  }
}

/** A provider error with an HTTP status (what the OpenAI SDK throws; also used by the fake). */
export class LlmHttpError extends Error {
  constructor(public status: number, message: string) {
    super(message)
    this.name = 'LlmHttpError'
  }
}

export type LlmErrorKind = 'timeout' | 'retryable' | 'auth' | 'quota' | 'fatal'

const NETWORK_CODES = new Set(['ECONNRESET', 'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT', 'EPIPE', 'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT'])

function statusOf(err: unknown): number | null {
  const e = err as { status?: unknown, response?: { status?: unknown }, cause?: unknown }
  const s = e?.status ?? e?.response?.status
  if (typeof s === 'number') return s
  return e?.cause && e.cause !== err ? statusOf(e.cause) : null
}

export function classifyLlmError(err: unknown): LlmErrorKind {
  const e = err as { name?: string, code?: string, message?: string, cause?: { code?: string } }
  if (err instanceof LlmTimeoutError || e?.name === 'AbortError' || e?.name === 'APIConnectionTimeoutError' || e?.name === 'TimeoutError') return 'timeout'
  const status = statusOf(err)
  if (status === 401 || status === 403) return 'auth'
  // A 429 because the account has no credits left will not get better by waiting: not retried.
  const code = (err as { code?: unknown, error?: { code?: unknown } })?.code ?? (err as { error?: { code?: unknown } })?.error?.code
  if (status === 429 && (code === 'insufficient_quota' || /QuotaExhausted/.test(e?.name ?? '') || /no credits|insufficient[_ ]quota|exceeded your current quota/i.test(e?.message ?? ''))) return 'quota'
  if (status === 429 || (status !== null && status >= 500)) return 'retryable'
  if (status !== null) return 'fatal'
  if (e?.name === 'APIConnectionError' || NETWORK_CODES.has(e?.code ?? '') || NETWORK_CODES.has(e?.cause?.code ?? '') || /fetch failed|network|socket hang up|connection error/i.test(e?.message ?? '')) return 'retryable'
  return 'fatal'
}

// ---- timeout and retries ---------------------------------------------------------------------

export interface RetryOptions {
  timeoutMs: number
  maxRetries: number
  /** Epoch ms after which nothing more is tried (the overall 30 s limit). */
  deadline: number
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  /** First pause; doubled on each retry (500, 1000, 2000 ms ...), at most 4 s. */
  backoffMs?: number
}

export interface RetryOutcome {
  reply: LlmReply
  tries: number
}

/** One call with a timeout: the request is aborted and LlmTimeoutError thrown after `ms`. */
async function callWithTimeout(client: LlmClient, system: string, user: string, ms: number): Promise<LlmReply> {
  const ctrl = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      ctrl.abort()
      reject(new LlmTimeoutError(ms))
    }, ms)
  })
  try {
    return await Promise.race([client.call({ system, user, signal: ctrl.signal }), timeout])
  }
  finally {
    clearTimeout(timer)
  }
}

export async function callWithRetries(client: LlmClient, system: string, user: string, o: RetryOptions): Promise<RetryOutcome> {
  const now = o.now ?? Date.now
  const sleep = o.sleep ?? (ms => new Promise(r => setTimeout(r, ms)))
  const base = o.backoffMs ?? 500
  for (let attempt = 0; ; attempt++) {
    const remaining = o.deadline - now()
    if (remaining <= 0) throw new LlmTimeoutError(0)
    try {
      return { reply: await callWithTimeout(client, system, user, Math.min(o.timeoutMs, remaining)), tries: attempt + 1 }
    }
    catch (err) {
      const pause = Math.min(base * 2 ** attempt, 4000)
      if (classifyLlmError(err) !== 'retryable' || attempt >= o.maxRetries || now() + pause >= o.deadline) throw err
      await sleep(pause)
    }
  }
}

/**
 * Removes NUL and other control characters a model sometimes emits inside JSON strings (seen with
 * gpt-5.6-luna: "-\u0000>"). They are invisible, would make an exact quote fail, and PostgreSQL refuses
 * \u0000 in jsonb. Tabs and new lines are kept.
 */
export function stripControl<T>(value: T): T {
  // eslint-disable-next-line no-control-regex -- removing control characters is the point
  if (typeof value === 'string') return value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '') as T
  if (Array.isArray(value)) return value.map(v => stripControl(v)) as T
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, stripControl(v)])) as T
  return value
}

// ---- OpenAI ------------------------------------------------------------------------------------

export function createOpenAiClient(opts: { model: string, apiKey: string, timeoutMs: number, baseUrl?: string, reasoningEffort?: ReasoningEffort }): LlmClient {
  // maxRetries 0: the retries are ours (above), so they follow our rules and our deadline.
  const chat = new ChatOpenAI({
    model: opts.model,
    apiKey: opts.apiKey,
    timeout: opts.timeoutMs,
    maxRetries: 0,
    ...(opts.baseUrl ? { configuration: { baseURL: opts.baseUrl } } : {}),
    ...(opts.reasoningEffort ? { reasoning: { effort: opts.reasoningEffort } } : {}),
  })
  const structured = chat.withStructuredOutput(explanationSchema, { name: 'cost_change_explanation', method: 'jsonSchema', strict: true, includeRaw: true })
  return {
    provider: 'openai',
    model: opts.model,
    async call({ system, user, signal }) {
      const r = await structured.invoke([new SystemMessage(system), new HumanMessage(user)], { signal })
      const usage = (r.raw as AIMessage).usage_metadata
      return {
        output: stripControl(r.parsed ?? null),
        parseError: r.parsed ? null : 'the answer was not JSON matching the required schema',
        inputTokens: usage?.input_tokens ?? 0,
        outputTokens: usage?.output_tokens ?? 0,
      }
    },
  }
}

// ---- fake --------------------------------------------------------------------------------------

/** One scripted step: an answer (any JSON), an error to throw, or a delay before an answer. */
export type FakeStep = unknown | Error | { delayMs: number, then: unknown }
const isDelay = (s: unknown): s is { delayMs: number, then: unknown } => typeof s === 'object' && s !== null && 'delayMs' in s && 'then' in s

export interface FakeClient extends LlmClient {
  calls: LlmRequest[]
}

const tokens = (s: string) => Math.ceil(s.length / 4)

/**
 * Scripted model: step n answers call n (the last step repeats). A function gets the request and
 * the call number. Tokens are estimated (4 characters per token).
 */
export function createFakeClient(script: FakeStep[] | ((req: LlmRequest, n: number) => FakeStep), model = 'fake-model'): FakeClient {
  const calls: LlmRequest[] = []
  return {
    provider: 'fake',
    model,
    calls,
    async call(req) {
      calls.push(req)
      const n = calls.length - 1
      let step = typeof script === 'function' ? script(req, n) : script[Math.min(n, script.length - 1)]
      if (isDelay(step)) {
        const { delayMs } = step
        await new Promise<void>((resolve, reject) => {
          const t = setTimeout(resolve, delayMs)
          req.signal.addEventListener('abort', () => {
            clearTimeout(t)
            reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
          })
        })
        step = step.then
      }
      if (step instanceof Error) throw step
      return { output: step, parseError: null, inputTokens: tokens(req.system + req.user), outputTokens: tokens(JSON.stringify(step ?? null)) }
    },
  }
}

const THEMES: [string, RegExp][] = [
  ['Raw material', /resin|oil|steel|metal|copper|alu|nickel|plastic|material|petro|ingot|wire|cu\b|pp\b/i],
  ['Labour', /labou?r|wage|gaji|worker|salary/i],
  ['Tariff or freight', /tariff|duty|freight|shipping|container|ocean|sea\b|import/i],
  ['Discount', /discount|promo|volume|rebate|reduced/i],
]

/**
 * A correct answer built from the evidence by rules, no AI: what NUXT_LLM_PROVIDER=fake returns.
 * Lets the whole workflow (and the page) run offline. Every fact is covered, quotes are the full
 * reason_text, blank reasons are unexplained, every warning is mentioned.
 */
export function ruleBasedAnswer(input: AiInput): Explanation {
  const themes = new Map<string, string[]>()
  const add = (t: string, id: string) => themes.set(t, [...(themes.get(t) ?? []), id])
  const items: Explanation['items'] = []
  const unexplained: string[] = []
  for (const f of input.evidence.facts) {
    if (!('reason_quality' in f)) {
      add(f.kind === 'fx' ? 'FX' : 'BOM quantity', f.id)
      items.push({ fact_id: f.id, quote: null, comment: f.kind === 'fx' ? 'Exchange rate change, computed from the rates.' : 'BOM quantity change, computed from the BOMs.' })
      continue
    }
    if (f.reason_quality === 'blank' || !f.reason_text) {
      unexplained.push(f.id)
      items.push({ fact_id: f.id, quote: null, comment: 'No reason recorded.' })
      continue
    }
    add(THEMES.find(([, re]) => re.test(f.reason_text!))?.[0] ?? 'Other supplier reasons', f.id)
    if (f.reason_quality !== 'ok') unexplained.push(f.id)
    items.push({ fact_id: f.id, quote: f.reason_text, comment: f.reason_quality === 'ok' ? 'Reason given by the supplier.' : `The reason is ${f.reason_quality}.` })
  }
  return {
    summary: 'The material cost moved because of the supplier price changes and exchange rate changes listed below. Reasons are quoted as the suppliers gave them; items with no usable reason are marked unexplained.',
    themes: [...themes].map(([theme, ids]) => ({ theme, fact_ids: ids, explanation: `Facts grouped under ${theme.toLowerCase()}.` })),
    items,
    unexplained_fact_ids: unexplained,
    warnings: input.warnings.map(w => `${w.id}: A data ${w.severity === 'info' ? 'note' : w.severity} applies to this comparison; see the data warnings panel.`),
  }
}

/** The offline model for NUXT_LLM_PROVIDER=fake: answers every call with ruleBasedAnswer. */
export function createRuleBasedFakeClient(model = 'fake-rule-based'): FakeClient {
  return createFakeClient((req) => {
    const input = evidenceFromUserMessage(req.user)
    return input ? ruleBasedAnswer(input) : new Error('fake model: no evidence block in the prompt')
  }, model)
}
