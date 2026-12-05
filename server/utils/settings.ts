// Settings the request handlers need, copied from runtimeConfig at startup by
// server/plugins/02.auth.ts. Kept in a plain module so handlers and tests need no Nuxt runtime.
import { DEFAULT_LARGE_CHANGE_PCT } from '../../shared/pricing'

export const settings = {
  /**
   * Trust X-Forwarded-For / -Host / -Proto (NUXT_TRUST_PROXY=true). Only behind a reverse proxy
   * that sets them; otherwise anyone could fake their IP for the rate limit or the origin check.
   */
  trustProxy: false,
  /** A submission whose price changes by MORE than this percent is flagged (NUXT_LARGE_CHANGE_PCT). */
  largeChangePct: DEFAULT_LARGE_CHANGE_PCT,
}

/** Reads NUXT_LARGE_CHANGE_PCT: a number above 0 and at most 1000, else the default (30). */
export function parseLargeChangePct(value: unknown): number | null {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 && n <= 1000 ? n : null
}
