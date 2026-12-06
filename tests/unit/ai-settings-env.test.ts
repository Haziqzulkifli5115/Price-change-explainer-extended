import { describe, expect, it } from 'vitest'
import { aiSettingsFromEnv, llmEnv } from '../../server/ai/settings'

describe('AI settings from the environment', () => {
  it('accepts the plain LLM_* names used in the course .env', () => {
    const s = aiSettingsFromEnv({ LLM_PROVIDER: 'openai', LLM_MODEL: 'gpt-6-luna', LLM_API_KEY: 'k-plain', LLM_BASE_URL: '', LLM_REASONING_EFFORT: 'low' })
    expect(s.apiKey).toBe('k-plain')
    expect(s.model).toBe('gpt-6-luna')
    expect(s.baseUrl).toBe('')
    expect(s.reasoningEffort).toBe('low')
  })

  it('prefers NUXT_LLM_* when both are set, and ignores empty values', () => {
    expect(llmEnv({ NUXT_LLM_API_KEY: 'k-nuxt', LLM_API_KEY: 'k-plain' }, 'API_KEY')).toBe('k-nuxt')
    expect(llmEnv({ NUXT_LLM_API_KEY: '', LLM_API_KEY: 'k-plain' }, 'API_KEY')).toBe('k-plain')
    expect(llmEnv({}, 'API_KEY')).toBeUndefined()
  })

  it('rejects a bad base URL or effort and falls back, naming only the setting', () => {
    const warnings: string[] = []
    const s = aiSettingsFromEnv({ LLM_BASE_URL: 'not a url', LLM_REASONING_EFFORT: 'extreme' }, w => warnings.push(w))
    expect(s.baseUrl).toBe('')
    expect(s.reasoningEffort).toBe('')
    expect(warnings.join(' ')).toMatch(/LLM_BASE_URL/)
    expect(warnings.join(' ')).not.toContain('not a url')
  })
})
