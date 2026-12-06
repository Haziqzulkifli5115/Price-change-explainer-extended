// Copies the AI settings from runtimeConfig (server-only, never runtimeConfig.public) into
// server/ai/settings.ts at start-up. Logs which provider and model are used and whether a key is
// set: never the key itself.
import { aiSettings, hasApiKey, llmEnv, parseAiSettings } from '../ai/settings'
import { logger } from '../utils/logger'

export default defineNitroPlugin(() => {
  const c = useRuntimeConfig()
  // NUXT_LLM_* fills runtimeConfig; the plain LLM_* names (as in the course .env) are accepted too.
  const env = process.env
  const or = (fromConfig: unknown, name: Parameters<typeof llmEnv>[1]) =>
    llmEnv(env, name) ?? (fromConfig === '' ? undefined : fromConfig)
  Object.assign(aiSettings, parseAiSettings({
    provider: or(c.llmProvider, 'PROVIDER'),
    model: or(c.llmModel, 'MODEL'),
    apiKey: or(c.llmApiKey, 'API_KEY'),
    baseUrl: or(c.llmBaseUrl, 'BASE_URL'),
    reasoningEffort: or(c.llmReasoningEffort, 'REASONING_EFFORT'),
    timeoutMs: c.aiTimeoutMs,
    maxRetries: c.aiMaxRetries,
    userLimitPerHour: c.aiUserLimitPerHour,
    dailyCostCapUsd: c.aiDailyCostCapUsd,
    logFile: c.aiLogFile,
    promptsDir: c.promptsDir,
  }, msg => logger.warn(msg)))
  logger.info('AI settings', {
    provider: aiSettings.provider,
    model: aiSettings.model,
    customEndpoint: aiSettings.baseUrl !== '',
    reasoningEffort: aiSettings.reasoningEffort || 'default',
    keyConfigured: aiSettings.provider === 'fake' || hasApiKey(aiSettings),
    timeoutMs: aiSettings.timeoutMs,
    maxRetries: aiSettings.maxRetries,
    userLimitPerHour: aiSettings.userLimitPerHour,
    dailyCostCapUsd: aiSettings.dailyCostCapUsd,
  })
})
