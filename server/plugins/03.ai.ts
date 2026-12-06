// Copies the AI settings from runtimeConfig (server-only, never runtimeConfig.public) into
// server/ai/settings.ts at start-up. Logs which provider and model are used and whether a key is
// set: never the key itself.
import { aiSettings, hasApiKey, parseAiSettings } from '../ai/settings'
import { logger } from '../utils/logger'

export default defineNitroPlugin(() => {
  const c = useRuntimeConfig()
  Object.assign(aiSettings, parseAiSettings({
    provider: c.llmProvider,
    model: c.llmModel,
    apiKey: c.llmApiKey,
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
    keyConfigured: aiSettings.provider === 'fake' || hasApiKey(aiSettings),
    timeoutMs: aiSettings.timeoutMs,
    maxRetries: aiSettings.maxRetries,
    userLimitPerHour: aiSettings.userLimitPerHour,
    dailyCostCapUsd: aiSettings.dailyCostCapUsd,
  })
})
