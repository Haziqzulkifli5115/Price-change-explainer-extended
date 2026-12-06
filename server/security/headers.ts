// Security headers (PR-11). Pure helpers, used by server/plugins/04.security-headers.ts and tested in
// tests/unit/security-headers.test.ts.
//
// Content Security Policy:
//  - HTML pages get a fresh random nonce per response. Nuxt's own inline <script> tags (the app config
//    and the colour-mode script) get that nonce added, so they run; any other inline script (for
//    example one injected through supplier text) has no nonce and is blocked by the browser.
//  - API responses (JSON, CSV) get the strictest policy: nothing may load, nothing may frame them.
//  - style-src allows 'unsafe-inline' because Vue/Nuxt UI set inline style attributes; styles cannot
//    run code, so this is the usual, documented trade-off.

export interface HeaderOptions {
  /** true when the site is served over HTTPS (NUXT_COOKIE_SECURE=true): adds HSTS. */
  https: boolean
}

/** Headers for every response, HTML or API. */
export function baseSecurityHeaders(opts: HeaderOptions): Record<string, string> {
  const h: Record<string, string> = {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'X-Permitted-Cross-Domain-Policies': 'none',
    // Strict default; HTML pages replace it with htmlCsp(nonce).
    'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  }
  if (opts.https) h['Strict-Transport-Security'] = 'max-age=31536000; includeSubDomains'
  return h
}

/** The policy for an HTML page rendered with this nonce. */
export function htmlCsp(nonce: string): string {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}'`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ')
}

/** Adds nonce="..." to every <script ...> tag that does not already have one. */
export function addNonce(html: string, nonce: string): string {
  return html.replace(/<script\b(?![^>]*\bnonce=)/gi, `<script nonce="${nonce}"`)
}
