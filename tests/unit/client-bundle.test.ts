// The AI key never reaches the browser: no file of the built client (.output/public) contains the
// key's setting names or the key itself. Needs `npm run build` first; skipped when there is no build,
// unless REQUIRE_BUILD=1 (CI runs it after the build step). Failures name the file, never the key.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const DIR = join(process.cwd(), '.output', 'public')
const built = existsSync(DIR)
if (existsSync('.env') && typeof process.loadEnvFile === 'function') process.loadEnvFile('.env')

const files = (d: string): string[] => readdirSync(d).flatMap(n => (statSync(join(d, n)).isDirectory() ? files(join(d, n)) : [join(d, n)]))
const TEXT = /\.(m?js|css|html|json|map|txt|svg|xml|webmanifest)$/i

describe.skipIf(!built && process.env.REQUIRE_BUILD !== '1')('client bundle', () => {
  it('contains neither the AI key\'s setting names nor its value', () => {
    expect(built, 'no .output/public: run npm run build first').toBe(true)
    const key = process.env.NUXT_LLM_API_KEY?.trim() ?? ''
    const needles = ['NUXT_LLM_API_KEY', 'llmApiKey', 'aiDailyCostCapUsd', ...(key.length >= 8 && key !== 'your-api-key-here' ? [key] : [])]
    const all = files(DIR).filter(f => TEXT.test(f))
    expect(all.length).toBeGreaterThan(0)
    const offending = all.filter((f) => {
      const text = readFileSync(f, 'utf8')
      return needles.some(n => text.includes(n))
    })
    expect(offending).toEqual([])
  })
})
