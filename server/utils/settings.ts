// Security settings the request middleware needs, copied from runtimeConfig at startup by
// server/plugins/02.auth.ts. Kept in a plain module so middleware and tests need no Nuxt runtime.
export const settings = {
  /**
   * Trust X-Forwarded-For / -Host / -Proto (NUXT_TRUST_PROXY=true). Only behind a reverse proxy
   * that sets them; otherwise anyone could fake their IP for the rate limit or the origin check.
   */
  trustProxy: false,
}
