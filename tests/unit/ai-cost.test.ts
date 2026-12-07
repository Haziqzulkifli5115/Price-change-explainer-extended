// Cost arithmetic (decimal, never floats), the price table, the settings, and the offline fake model.
import { describe, expect, it } from 'vitest'
import { callCostUsd, MODEL_PRICES, priceFor, UNKNOWN_MODEL_PRICE } from '../../server/ai/model-prices'
import { aiSettingsFromEnv, hasApiKey, parseAiSettings } from '../../server/ai/settings'
import { classifyLlmError, LlmHttpError, LlmTimeoutError, ruleBasedAnswer } from '../../server/ai/llm'
import { createMemoryAiStore, jsonlLine } from '../../server/ai/store'
import { verifyExplanation } from '../../server/ai/verify'
import { parseSse } from '../../shared/sse'
import { fixtureInput } from './ai-fixtures'

describe('cost arithmetic', () => {
  it('tokens x price table, exact to the last digit', () => {
    // 1,234,567 x 0.10 / 1M + 89 x 0.50 / 1M = 0.1234567 + 0.0000445
    expect(callCostUsd('gpt-6-luna', 1_234_567, 89).toFixed()).toBe('0.1235012')
    expect(callCostUsd('gpt-6-luna', 11_033, 2_303).toFixed()).toBe('0.0022548')
    expect(callCostUsd('gpt-6-luna', 0, 0).toFixed()).toBe('0')
  })

  it('an unknown model, or one whose price is not filled in, counts at the deliberately high price', () => {
    expect(priceFor('gpt-6-luna')).toMatchObject({ inputPerMillionUsd: '0.10', outputPerMillionUsd: '0.50', known: true })
    expect(priceFor('gpt-6-sol')).toMatchObject({ inputPerMillionUsd: '2.00', outputPerMillionUsd: '10.00', known: true })
    expect(priceFor('no-such-model').known).toBe(false)
    expect(callCostUsd('no-such-model', 1_000_000, 1_000_000).toFixed()).toBe('150')
    expect(Number(UNKNOWN_MODEL_PRICE.inputPerMillionUsd)).toBeGreaterThan(Math.max(...MODEL_PRICES.filter(m => m.inputPerMillionUsd).map(m => Number(m.inputPerMillionUsd))))
  })

  it('every priced model names its source and the date it was read', () => {
    for (const m of MODEL_PRICES.filter(x => x.inputPerMillionUsd)) {
      expect(m.source).toBe('https://developers.openai.com/api/docs/pricing')
      expect(m.read).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    }
  })

  it('the fake provider costs nothing', () => {
    expect(callCostUsd('fake-rule-based', 50_000, 5_000, 'fake').toFixed()).toBe('0')
  })

  it('the daily sum adds decimals exactly (0.1 + 0.2 = 0.3, not 0.30000000000000004)', async () => {
    const base = { at: new Date(), requestId: 'r', userId: null, userRole: 'cli', product: 'p', comparison: 'c', promptVersion: 'v', provider: 'openai', model: 'm', inputTokens: 0, outputTokens: 0, latencyMs: 0, status: 'ok' as const, problems: [], evidenceHash: 'e', warningsHash: 'w', input: {}, output: null, attempts: [] }
    const store = createMemoryAiStore([{ ...base, day: '2026-12-06', costUsd: '0.10000000' }, { ...base, day: '2026-12-06', costUsd: '0.20000000' }, { ...base, day: '2026-12-05', costUsd: '9' }])
    expect((await store.spentOn('2026-12-06')).toFixed()).toBe('0.3')
  })
})

describe('settings', () => {
  it('reads the NUXT_ variables, with safe defaults for bad values', () => {
    const warnings: string[] = []
    const s = aiSettingsFromEnv({ NUXT_LLM_PROVIDER: 'fake', NUXT_LLM_MODEL: 'gpt-6-luna', NUXT_AI_TIMEOUT_MS: 'soon', NUXT_AI_MAX_RETRIES: '3', NUXT_AI_DAILY_COST_CAP_USD: '-1', NUXT_AI_LOG_FILE: 'none' }, w => warnings.push(w))
    expect(s).toMatchObject({ provider: 'fake', model: 'gpt-6-luna', timeoutMs: 25_000, maxRetries: 3, dailyCostCapUsd: '2.00', logFile: null, userLimitPerHour: 20 })
    expect(warnings.join(' ')).toMatch(/NUXT_AI_TIMEOUT_MS/)
    expect(warnings.join(' ')).toMatch(/NUXT_AI_DAILY_COST_CAP_USD/)
  })

  it('the placeholder key is no key', () => {
    expect(hasApiKey(parseAiSettings({ apiKey: 'your-api-key-here' }))).toBe(false)
    expect(hasApiKey(parseAiSettings({ apiKey: '' }))).toBe(false)
    expect(hasApiKey(parseAiSettings({ apiKey: 'sk-something' }))).toBe(true)
  })
})

describe('errors, run log and stream helpers', () => {
  it('classifies provider errors: only 429 / 5xx / network are retried', () => {
    expect(classifyLlmError(new LlmHttpError(429, 'rate limit'))).toBe('retryable')
    expect(classifyLlmError(new LlmHttpError(500, 'oops'))).toBe('retryable')
    expect(classifyLlmError(Object.assign(new Error('x'), { code: 'ECONNRESET' }))).toBe('retryable')
    expect(classifyLlmError(new LlmHttpError(401, 'bad key'))).toBe('auth')
    expect(classifyLlmError(new LlmHttpError(429, 'You have no credits remaining'))).toBe('quota')
    expect(classifyLlmError(new LlmHttpError(400, 'bad request'))).toBe('fatal')
    expect(classifyLlmError(new LlmTimeoutError(10))).toBe('timeout')
  })

  it('a run-log line holds no user id, even when the record has one', () => {
    const line = jsonlLine({ at: new Date(0), day: '1970-01-01', requestId: 'r', userId: '11111111-2222-3333-4444-555555555555', userRole: 'procurement', product: 'p', comparison: 'c', promptVersion: 'v', provider: 'openai', model: 'm', inputTokens: 1, outputTokens: 2, costUsd: '0', latencyMs: 3, status: 'ok', problems: [], evidenceHash: 'e', warningsHash: 'w', input: {}, output: null, attempts: [] })
    expect(line).not.toContain('11111111')
    expect(JSON.parse(line)).toMatchObject({ user_role: 'procurement', input_tokens: 1, output_tokens: 2, status: 'ok' })
  })

  it('the offline fake model (NUXT_LLM_PROVIDER=fake) builds an answer that passes the verifier', () => {
    expect(verifyExplanation(ruleBasedAnswer(fixtureInput()), fixtureInput()).problems).toEqual([])
  })

  it('parses server-sent events, also when split across chunks', () => {
    const a = parseSse('event: progress\ndata: {"stage":"Comparing"}\n\nevent: res')
    expect(a.events).toEqual([{ event: 'progress', data: '{"stage":"Comparing"}' }])
    expect(parseSse(`${a.rest}ult\ndata: {}\n\n`).events).toEqual([{ event: 'result', data: '{}' }])
  })
})
