// Connects the explain graph to the real world: the database, the configured model, the prompt file
// and the settings. Used by the API route and by `npm run ai:smoke`.
import type { Db } from '../db/types'
import { productComparison } from '../procurement/service'
import type { ExplainResult, ExplainStage } from '../../shared/ai'
import { runExplain, FALLBACK_MESSAGES, type ExplainDeps, type ExplainRequest } from './explain-graph'
import { createOpenAiClient, createRuleBasedFakeClient, type LlmClient } from './llm'
import { loadPrompt } from './prompt'
import { hasApiKey, type AiSettings } from './settings'
import { createDbAiStore, type AiStore } from './store'

/** The model the settings ask for, or null with the reason when it cannot be used. */
export function createLlmClient(s: AiSettings): { client: LlmClient | null, problem: string | null } {
  if (s.provider === 'fake') return { client: createRuleBasedFakeClient(), problem: null }
  if (!hasApiKey(s)) return { client: null, problem: FALLBACK_MESSAGES.notConfigured }
  return { client: createOpenAiClient({ model: s.model, apiKey: s.apiKey, timeoutMs: s.timeoutMs, baseUrl: s.baseUrl, reasoningEffort: s.reasoningEffort }), problem: null }
}

let shared: { key: string, client: LlmClient | null, problem: string | null } | undefined

/** One client per process for the same settings (LangChain clients are reusable). */
function sharedClient(s: AiSettings) {
  const key = `${s.provider}|${s.model}|${s.apiKey}|${s.timeoutMs}|${s.baseUrl}|${s.reasoningEffort}`
  if (shared?.key !== key) shared = { key, ...createLlmClient(s) }
  return shared
}

export interface ExplainOptions {
  settings: AiSettings
  onProgress?: (stage: ExplainStage) => void
  /** Tests: use this model / store instead of the configured ones. */
  llm?: LlmClient | null
  store?: AiStore
}

export function explainDeps(db: Db, o: ExplainOptions): ExplainDeps {
  const { client, problem } = o.llm !== undefined ? { client: o.llm, problem: o.llm ? null : FALLBACK_MESSAGES.notConfigured } : sharedClient(o.settings)
  return {
    loadComparison: (code, opts) => productComparison(db, code, opts),
    llm: client,
    llmUnavailable: problem ?? undefined,
    model: client?.model ?? o.settings.model,
    provider: client?.provider ?? o.settings.provider,
    store: o.store ?? createDbAiStore(db, o.settings.logFile),
    prompt: loadPrompt(o.settings.promptsDir),
    settings: o.settings,
    secrets: [o.settings.apiKey],
    onProgress: o.onProgress,
  }
}

export function explainProduct(db: Db, request: ExplainRequest, o: ExplainOptions): Promise<ExplainResult> {
  return runExplain(explainDeps(db, o), request)
}
