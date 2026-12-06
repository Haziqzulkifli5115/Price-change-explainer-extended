// AI settings. Server only: copied from runtimeConfig (never runtimeConfig.public) at start-up by
// server/plugins/03.ai.ts, or read from the environment by the command-line scripts. Kept in a
// plain module so the graph, the tests and the scripts need no Nuxt runtime.
//
// The API key lives only here, in server memory. It is never logged, never sent to the page and
// never written to ai_calls / logs/ai-calls.jsonl (tests/unit/client-bundle.test.ts and
// tests/integration/ai-explain.test.ts check this).
import { Dec } from '../costing/decimal'

export type LlmProvider = 'openai' | 'fake'

export interface AiSettings {
  provider: LlmProvider
  model: string
  apiKey: string
  /** Each AI call is abandoned after this many ms (NUXT_AI_TIMEOUT_MS). */
  timeoutMs: number
  /** Retries of one call, only on 429 / 5xx / network errors (NUXT_AI_MAX_RETRIES). */
  maxRetries: number
  /** All AI work for one request stops after this many ms, then the page gets the fallback. */
  overallTimeoutMs: number
  /** AI calls per user per hour (NUXT_AI_USER_LIMIT_PER_HOUR). */
  userLimitPerHour: number
  /** Daily spend limit in USD, Malaysia date (NUXT_AI_DAILY_COST_CAP_USD). Decimal text. */
  dailyCostCapUsd: string
  /** JSON-lines run log, relative to the working directory; null = off (NUXT_AI_LOG_FILE=none). */
  logFile: string | null
  /** Folder with the versioned prompt files (NUXT_PROMPTS_DIR). */
  promptsDir: string
}

export const OVERALL_TIMEOUT_MS = 30_000
export const PLACEHOLDER_KEY = 'your-api-key-here'

export const DEFAULT_AI_SETTINGS: AiSettings = {
  provider: 'openai',
  model: 'gpt-6-luna',
  apiKey: '',
  timeoutMs: 20_000,
  maxRetries: 2,
  overallTimeoutMs: OVERALL_TIMEOUT_MS,
  userLimitPerHour: 20,
  dailyCostCapUsd: '2.00',
  logFile: 'logs/ai-calls.jsonl',
  promptsDir: 'prompts',
}

/** The settings the server uses (filled in at start-up). */
export const aiSettings: AiSettings = { ...DEFAULT_AI_SETTINGS }

export interface RawAiSettings {
  provider?: unknown
  model?: unknown
  apiKey?: unknown
  timeoutMs?: unknown
  maxRetries?: unknown
  userLimitPerHour?: unknown
  dailyCostCapUsd?: unknown
  logFile?: unknown
  promptsDir?: unknown
}

const int = (v: unknown, min: number, max: number): number | null => {
  const n = Number(v)
  return Number.isInteger(n) && n >= min && n <= max ? n : null
}

/**
 * Validates raw values (strings from the environment, or runtimeConfig values). A bad value falls
 * back to the default and is reported through `warn` (the setting name only, never a value).
 */
export function parseAiSettings(raw: RawAiSettings, warn: (msg: string) => void = () => {}): AiSettings {
  const d = DEFAULT_AI_SETTINGS
  const str = (v: unknown) => (v === undefined || v === null ? '' : String(v).trim())
  const out: AiSettings = { ...d }

  const provider = str(raw.provider).toLowerCase()
  if (provider === 'openai' || provider === 'fake') out.provider = provider
  else if (provider) warn('NUXT_LLM_PROVIDER must be openai or fake; using openai')

  if (str(raw.model)) out.model = str(raw.model)
  out.apiKey = str(raw.apiKey)

  const pick = (name: string, v: unknown, min: number, max: number, fallback: number) => {
    if (str(v) === '') return fallback
    const n = int(v, min, max)
    if (n === null) warn(`${name} must be a whole number from ${min} to ${max}; using ${fallback}`)
    return n ?? fallback
  }
  out.timeoutMs = pick('NUXT_AI_TIMEOUT_MS', raw.timeoutMs, 1000, OVERALL_TIMEOUT_MS, d.timeoutMs)
  out.maxRetries = pick('NUXT_AI_MAX_RETRIES', raw.maxRetries, 0, 5, d.maxRetries)
  out.userLimitPerHour = pick('NUXT_AI_USER_LIMIT_PER_HOUR', raw.userLimitPerHour, 1, 1000, d.userLimitPerHour)

  const cap = str(raw.dailyCostCapUsd)
  if (cap) {
    try {
      const c = new Dec(cap)
      if (c.isNegative() || c.gt(1000)) throw new Error('out of range')
      out.dailyCostCapUsd = c.toFixed()
    }
    catch {
      warn(`NUXT_AI_DAILY_COST_CAP_USD must be an amount from 0 to 1000; using ${d.dailyCostCapUsd}`)
    }
  }

  const logFile = str(raw.logFile)
  if (logFile) out.logFile = ['none', 'off', 'false'].includes(logFile.toLowerCase()) ? null : logFile
  if (str(raw.promptsDir)) out.promptsDir = str(raw.promptsDir)
  return out
}

/** For the command-line scripts: the same NUXT_ variables, read from the environment. */
export function aiSettingsFromEnv(env: NodeJS.ProcessEnv = process.env, warn?: (msg: string) => void): AiSettings {
  return parseAiSettings({
    provider: env.NUXT_LLM_PROVIDER,
    model: env.NUXT_LLM_MODEL,
    apiKey: env.NUXT_LLM_API_KEY,
    timeoutMs: env.NUXT_AI_TIMEOUT_MS,
    maxRetries: env.NUXT_AI_MAX_RETRIES,
    userLimitPerHour: env.NUXT_AI_USER_LIMIT_PER_HOUR,
    dailyCostCapUsd: env.NUXT_AI_DAILY_COST_CAP_USD,
    logFile: env.NUXT_AI_LOG_FILE,
    promptsDir: env.NUXT_PROMPTS_DIR,
  }, warn)
}

/** True when a real key is set (not empty, not the .env.example placeholder). */
export function hasApiKey(s: AiSettings): boolean {
  return s.apiKey !== '' && s.apiKey !== PLACEHOLDER_KEY
}
