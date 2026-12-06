// The LangGraph explain workflow, run for real with a scripted (fake) model and an in-memory store:
// retry after a failed check, fallback after two, timeout, provider errors, cost cap, rate limit,
// cache. No network, no database.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { runExplain, type ExplainDeps, type ExplainRequest } from '../../server/ai/explain-graph'
import { createFakeClient, LlmHttpError, type FakeStep, type LlmClient } from '../../server/ai/llm'
import { createMemoryAiStore, type AiCallRecord, type MemoryAiStore } from '../../server/ai/store'
import { DEFAULT_AI_SETTINGS } from '../../server/ai/settings'
import { explainGraphMermaid } from '../../server/ai/graph-diagram'
import { loadPrompt, parsePrompt } from '../../server/ai/prompt'
import { warningsHash } from '../../server/ai/input'
import { evidenceHash } from '../../server/procurement/evidence'
import { callCostUsd } from '../../server/ai/model-prices'
import { correctAnswer, fixtureInput, fixturePack, fixtureResponse } from './ai-fixtures'

const NOW = new Date('2026-12-06T04:00:00Z') // 12:00 in Malaysia
const prompt = { version: 'explain_test', system: 'test system prompt' }

function setup(script: FakeStep[] | null, opts: { store?: MemoryAiStore, settings?: Partial<typeof DEFAULT_AI_SETTINGS>, llm?: LlmClient | null } = {}) {
  // Scripted, but reported as provider openai so the cost is counted at the gpt-6-luna price.
  const llm = opts.llm !== undefined ? opts.llm : script ? Object.assign(createFakeClient(script, 'gpt-6-luna'), { provider: 'openai' }) : null
  const store = opts.store ?? createMemoryAiStore()
  const stages: string[] = []
  const deps: ExplainDeps = {
    loadComparison: async code => (code === '299999' ? fixtureResponse() : null),
    llm,
    model: 'gpt-6-luna',
    provider: 'openai',
    store,
    prompt,
    settings: { ...DEFAULT_AI_SETTINGS, ...opts.settings },
    now: () => NOW,
    sleep: async () => {},
    onProgress: s => void stages.push(s),
  }
  return { deps, store, stages, llm: llm as ReturnType<typeof createFakeClient> | null }
}
const request = (o: Partial<ExplainRequest> = {}): ExplainRequest => ({
  requestId: 'req-1', code: '299999', kind: 'fy2025_to_current', date: '2026-12-06', includePending: false, today: '2026-12-06', userId: 'user-1', userRole: 'procurement', refresh: false, ...o,
})
const withDigit = () => ({ ...correctAnswer(), summary: 'Resin rose by 5 percent.' })
const record = (o: Partial<AiCallRecord>): AiCallRecord => ({
  at: NOW, day: '2026-12-06', requestId: 'old', userId: 'someone', userRole: 'procurement', product: '299999', comparison: 'fy2025_to_current', promptVersion: prompt.version, provider: 'openai', model: 'gpt-6-luna',
  inputTokens: 0, outputTokens: 0, costUsd: '0', latencyMs: 1, status: 'ok', problems: [], evidenceHash: 'x', warningsHash: 'y', input: {}, output: null, attempts: [], ...o,
})

describe('explain graph', () => {
  it('answers with a verified explanation and logs one ok call', async () => {
    const { deps, store, stages, llm } = setup([correctAnswer()])
    const r = await runExplain(deps, request())
    expect(r.outcome).toBe('answer')
    expect(r.status).toBe('ok')
    expect(r.explanation).toEqual(correctAnswer())
    expect(r.evidenceHash).toBe(evidenceHash(fixturePack()))
    expect(stages).toEqual(['Comparing', 'Asking AI', 'Checking the answer', 'Done'])
    expect(llm!.calls).toHaveLength(1)
    expect(store.records).toHaveLength(1)
    expect(store.records[0]).toMatchObject({ status: 'ok', promptVersion: 'explain_test', model: 'gpt-6-luna', userRole: 'procurement', problems: [] })
    const rec = store.records[0]!
    expect(rec.inputTokens).toBeGreaterThan(0)
    expect(rec.costUsd).toBe(callCostUsd('gpt-6-luna', rec.inputTokens, rec.outputTokens).toFixed(8))
    expect(r.usage).toMatchObject({ inputTokens: rec.inputTokens, outputTokens: rec.outputTokens, costUsd: rec.costUsd })
  })

  it('verify fails, then succeeds on the retry, which is told the problems', async () => {
    const { deps, store, llm, stages } = setup([withDigit(), correctAnswer()])
    const r = await runExplain(deps, request())
    expect(r.outcome).toBe('answer')
    expect(r.attempts).toBe(2)
    expect(llm!.calls).toHaveLength(2)
    expect(llm!.calls[0]!.user).not.toContain('rejected by the checker')
    expect(llm!.calls[1]!.user).toContain('Your previous answer was rejected by the checker')
    expect(llm!.calls[1]!.user).toContain('summary contains a digit')
    expect(stages).toEqual(['Comparing', 'Asking AI', 'Checking the answer', 'Asking AI', 'Checking the answer', 'Done'])
    expect(store.records[0]!.status).toBe('ok')
    expect(store.records[0]!.attempts.map(a => a.problems.length > 0)).toEqual([true, false])
  })

  it('verify fails twice: fallback with the facts only, logged as verify_failed', async () => {
    const { deps, store, llm, stages } = setup([withDigit(), withDigit()])
    const r = await runExplain(deps, request())
    expect(r.outcome).toBe('fallback')
    expect(r.status).toBe('verify_failed')
    expect(r.explanation).toBeNull()
    expect(r.message).toMatch(/did not pass the checks/)
    expect(llm!.calls).toHaveLength(2)
    expect(stages.at(-1)).toBe('Fallback')
    expect(store.records[0]!.status).toBe('verify_failed')
    expect(store.records[0]!.problems.join(' ')).toContain('summary contains a digit')
  })

  it('a timeout gives the fallback "AI timed out" and is not retried', async () => {
    const { deps, store, llm } = setup([{ delayMs: 2000, then: correctAnswer() }], { settings: { timeoutMs: 1000 } })
    deps.now = () => new Date() // real clock for the timer
    const r = await runExplain(deps, request())
    expect(r.status).toBe('timeout')
    expect(r.message).toBe('AI timed out.')
    expect(llm!.calls).toHaveLength(1)
    expect(store.records[0]!.status).toBe('timeout')
  })

  it('stops at the overall limit even when retries are left', async () => {
    let t = NOW.getTime()
    const { deps, llm } = setup([new LlmHttpError(503, 'unavailable')], { settings: { overallTimeoutMs: 1000, maxRetries: 5 } })
    deps.now = () => new Date(t)
    deps.sleep = async (ms) => {
      t += ms // the pauses use up the overall time
    }
    const r = await runExplain(deps, request())
    expect(r.outcome).toBe('fallback')
    expect(llm!.calls.length).toBeLessThan(6)
  })

  it('retries 429 / 5xx / network errors with backoff, then answers', async () => {
    const pauses: number[] = []
    const { deps, llm } = setup([new LlmHttpError(429, 'slow down'), Object.assign(new Error('fetch failed'), { code: 'ECONNRESET' }), correctAnswer()])
    deps.sleep = async ms => void pauses.push(ms)
    const r = await runExplain(deps, request())
    expect(r.outcome).toBe('answer')
    expect(llm!.calls).toHaveLength(3)
    expect(pauses).toEqual([500, 1000])
  })

  it('does not retry a rejected key, and says so plainly; the key is never logged', async () => {
    const key = 'sk-test-wrong-key-1234567890'
    const { deps, store, llm } = setup([new LlmHttpError(401, `Incorrect API key provided: ${key}`)])
    deps.secrets = [key]
    const r = await runExplain(deps, request())
    expect(r.status).toBe('error')
    expect(r.message).toBe('AI key rejected, ask the administrator.')
    expect(llm!.calls).toHaveLength(1)
    expect(JSON.stringify(store.records)).not.toContain(key)
    expect(JSON.stringify(store.records)).not.toContain('sk-test')
  })

  it('does not retry a 429 because the account has no credits', async () => {
    const { deps, llm } = setup([new LlmHttpError(429, 'You have no credits remaining.')])
    const r = await runExplain(deps, request())
    expect(r.message).toMatch(/no credits left/)
    expect(llm!.calls).toHaveLength(1)
  })

  it('cost cap reached: fallback for everyone, no AI call, one admin notice per day', async () => {
    const store = createMemoryAiStore([record({ costUsd: '1.50000000' }), record({ costUsd: '0.50000000', status: 'verify_failed' })])
    const { deps, llm } = setup([correctAnswer()], { store })
    const r = await runExplain(deps, request())
    expect(r.status).toBe('cost_cap')
    expect(r.message).toMatch(/Daily AI budget reached/)
    expect(llm!.calls).toHaveLength(0)
    await runExplain(deps, request({ userId: 'other-user' }))
    expect(llm!.calls).toHaveLength(0)
    expect(store.notices).toEqual([{ day: '2026-12-06', capUsd: '2.00', spentUsd: '2.000000' }])
    expect(store.records.filter(x => x.status === 'cost_cap')).toHaveLength(2)
  })

  it('just under the cap still calls the AI; yesterday\'s spend does not count', async () => {
    const store = createMemoryAiStore([record({ costUsd: '1.99999999' }), record({ costUsd: '5', day: '2026-12-05' })])
    const { deps, llm } = setup([correctAnswer()], { store })
    expect((await runExplain(deps, request())).status).toBe('ok')
    expect(llm!.calls).toHaveLength(1)
  })

  it('per-user rate limit: the 21st AI call in an hour is refused; cache hits and other users do not count', async () => {
    const hour = (min: number) => new Date(NOW.getTime() - min * 60_000)
    const store = createMemoryAiStore([
      ...Array.from({ length: 19 }, (_, i) => record({ userId: 'user-1', at: hour(i + 1) })),
      record({ userId: 'user-1', at: hour(90) }), // older than an hour
      record({ userId: 'user-1', status: 'cache_hit' }),
      record({ userId: 'user-2' }),
    ])
    const { deps, llm } = setup([correctAnswer()], { store })
    expect((await runExplain(deps, request({ refresh: true }))).status).toBe('ok') // the 20th
    const r = await runExplain(deps, request({ refresh: true }))
    expect(r.status).toBe('rate_limited')
    expect(r.message).toMatch(/20 AI explanations in the last hour/)
    expect(llm!.calls).toHaveLength(1)
    expect((await runExplain(deps, request({ refresh: true, userId: 'user-2' }))).status).toBe('ok')
  })

  it('cache hit: the stored verified answer, no AI call, logged as cache_hit with no cost', async () => {
    const input = fixtureInput()
    const store = createMemoryAiStore([record({ evidenceHash: evidenceHash(fixturePack()), warningsHash: warningsHash(input.warnings), output: correctAnswer() })])
    const { deps, llm, stages } = setup([withDigit()], { store })
    const r = await runExplain(deps, request())
    expect(r).toMatchObject({ outcome: 'answer', status: 'cache_hit', cached: true, attempts: 0 })
    expect(r.explanation).toEqual(correctAnswer())
    expect(llm!.calls).toHaveLength(0)
    expect(stages).toEqual(['Comparing', 'Done'])
    expect(store.records.at(-1)).toMatchObject({ status: 'cache_hit', inputTokens: 0, costUsd: '0.00000000' })
  })

  it('the cache needs the same prompt version and model, and is skipped on refresh', async () => {
    const input = fixtureInput()
    const stored = record({ evidenceHash: evidenceHash(fixturePack()), warningsHash: warningsHash(input.warnings), output: correctAnswer() })
    for (const [o, refresh] of [[{ promptVersion: 'explain_v0' }, false], [{ model: 'other-model' }, false], [{}, true]] as const) {
      const { deps, llm } = setup([correctAnswer()], { store: createMemoryAiStore([{ ...stored, ...o }]) })
      expect((await runExplain(deps, request({ refresh }))).status).toBe('ok')
      expect(llm!.calls).toHaveLength(1)
    }
  })

  it('no model configured: fallback asking for the administrator', async () => {
    const { deps } = setup(null, { llm: null })
    deps.llmUnavailable = 'AI is not configured, ask the administrator.'
    const r = await runExplain(deps, request())
    expect(r).toMatchObject({ outcome: 'fallback', status: 'error', message: 'AI is not configured, ask the administrator.' })
  })

  it('nothing changed or no product: fallback without AI and without a log row', async () => {
    const { deps, store, llm } = setup([correctAnswer()])
    expect((await runExplain(deps, request({ kind: 'current_to_submissions' }))).status).toBe('no_changes')
    expect((await runExplain(deps, request({ code: '288888' }))).status).toBe('not_available')
    expect(llm!.calls).toHaveLength(0)
    expect(store.records).toHaveLength(0)
  })
})

describe('graph diagram and prompt file', () => {
  it('docs/ai-graph.mmd is the current graph (run npm run ai:graph after changing it)', async () => {
    const mermaid = await explainGraphMermaid()
    expect(readFileSync('docs/ai-graph.mmd', 'utf8').replace(/\r\n/g, '\n')).toBe(mermaid)
    expect(readFileSync('README.md', 'utf8').replace(/\r\n/g, '\n')).toContain(mermaid)
  })

  it('the prompt file starts with its version and holds the rules', () => {
    const p = loadPrompt('prompts')
    expect(p.version).toBe('explain_v1')
    expect(p.system).toMatch(/UNTRUSTED supplier data/)
    expect(p.system).toMatch(/Never calculate, round or invent numbers/)
    expect(() => parsePrompt('no version line')).toThrow()
  })
})
