import { describe, expect, it } from 'vitest'
import { addNonce, baseSecurityHeaders, htmlCsp } from '../../server/security/headers'
import { SlidingWindowLimiter } from '../../server/auth/rate-limit'

describe('security headers (PR-11)', () => {
  it('sets no-sniff, no-framing and a strict default CSP', () => {
    const h = baseSecurityHeaders({ https: false })
    expect(h['X-Content-Type-Options']).toBe('nosniff')
    expect(h['X-Frame-Options']).toBe('DENY')
    expect(h['Content-Security-Policy']).toContain("frame-ancestors 'none'")
    expect(h['Content-Security-Policy']).toContain("default-src 'none'")
    expect(h['Strict-Transport-Security']).toBeUndefined()
  })

  it('adds HSTS only over HTTPS', () => {
    expect(baseSecurityHeaders({ https: true })['Strict-Transport-Security']).toMatch(/max-age=\d+/)
  })

  it('page CSP allows scripts only from this site or with the nonce', () => {
    const csp = htmlCsp('abc123')
    expect(csp).toContain("script-src 'self' 'nonce-abc123'")
    expect(csp).not.toContain("'unsafe-inline' 'nonce")
    expect(csp).not.toMatch(/script-src[^;]*unsafe-inline/)
    expect(csp).toContain("frame-ancestors 'none'")
  })

  it('adds the nonce to every script tag once', () => {
    const html = '<script>window.__NUXT__={}</script><script type="module" src="/_nuxt/a.js"></script><script nonce="x">a</script>'
    const out = addNonce(html, 'N')
    expect(out).toContain('<script nonce="N">window')
    expect(out).toContain('<script nonce="N" type="module"')
    expect(out).toContain('<script nonce="x">a')
    expect(out.match(/nonce=/g)).toHaveLength(3)
  })
})

describe('API rate limit', () => {
  it('refuses the request after the limit within the window, and allows it again later', () => {
    const l = new SlidingWindowLimiter(3, 60_000)
    expect([l.hit('u', 0), l.hit('u', 1), l.hit('u', 2)]).toEqual([true, true, true])
    expect(l.hit('u', 3)).toBe(false)
    expect(l.hit('other', 3)).toBe(true)
    expect(l.hit('u', 60_001)).toBe(true)
  })
})
