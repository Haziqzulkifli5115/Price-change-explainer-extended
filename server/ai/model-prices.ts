// What one AI call costs, from the tokens the provider reports. Used for the daily cost cap
// (NUXT_AI_DAILY_COST_CAP_USD) and logged with every call. Decimal arithmetic, never JS floats.
//
// Prices are USD per 1 million tokens, copied by hand from the provider's pricing page. When a
// model is missing here (or its price is not filled in), it is counted at UNKNOWN_MODEL_PRICE: a
// deliberately HIGH price, so a new or mistyped model can only reach the cap sooner, never overspend.
import { Dec } from '../costing/decimal'

export interface ModelPrice {
  model: string
  /** USD per 1M input tokens; null = not filled in yet (counted at the unknown-model price). */
  inputPerMillionUsd: string | null
  outputPerMillionUsd: string | null
  source: string
  /** The date the price was read from the source (YYYY-MM-DD). */
  read: string | null
}

export const PRICING_SOURCE = 'https://developers.openai.com/api/docs/pricing'

export const MODEL_PRICES: readonly ModelPrice[] = [
  { model: 'gpt-6-luna', inputPerMillionUsd: '0.10', outputPerMillionUsd: '0.50', source: PRICING_SOURCE, read: '2026-12-06' },
  // TODO(owner): fill in gpt-6-sol from the pricing page above, with the date you read it.
  // Until then it is counted at UNKNOWN_MODEL_PRICE (safe for the cost cap).
  { model: 'gpt-6-sol', inputPerMillionUsd: null, outputPerMillionUsd: null, source: PRICING_SOURCE, read: null },
]

/** Deliberately high, so an unknown model reaches the daily cap early instead of overspending. */
export const UNKNOWN_MODEL_PRICE = { inputPerMillionUsd: '30.00', outputPerMillionUsd: '120.00' } as const

/** The price used for `model`, and whether it is a real price from the table. */
export function priceFor(model: string): { inputPerMillionUsd: string, outputPerMillionUsd: string, known: boolean } {
  const p = MODEL_PRICES.find(m => m.model === model)
  if (p?.inputPerMillionUsd && p.outputPerMillionUsd) return { inputPerMillionUsd: p.inputPerMillionUsd, outputPerMillionUsd: p.outputPerMillionUsd, known: true }
  return { ...UNKNOWN_MODEL_PRICE, known: false }
}

/**
 * USD cost of a call: input tokens x input price / 1M + output tokens x output price / 1M (exact).
 * The fake provider (scripted, no network) costs nothing.
 */
export function callCostUsd(model: string, inputTokens: number, outputTokens: number, provider = 'openai'): Dec {
  if (provider === 'fake') return new Dec(0)
  const p = priceFor(model)
  return new Dec(inputTokens).mul(p.inputPerMillionUsd).add(new Dec(outputTokens).mul(p.outputPerMillionUsd)).div(1_000_000)
}
