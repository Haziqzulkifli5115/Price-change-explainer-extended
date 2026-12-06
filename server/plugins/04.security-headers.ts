import { randomBytes } from 'node:crypto'
import { addNonce, baseSecurityHeaders, htmlCsp } from '../security/headers'

// Security headers on every response (PR-11): see server/security/headers.ts for what each does.
// In development (`nuxt dev`) the page CSP is left out, because Vite's hot reload uses inline scripts.
export default defineNitroPlugin((nitroApp) => {
  // HSTS only when the site is served over HTTPS (the same setting as the secure cookie flag).
  const https = String(useRuntimeConfig().cookieSecure) === 'true'
  const base = baseSecurityHeaders({ https })
  if (import.meta.dev) delete base['Content-Security-Policy']
  nitroApp.hooks.hook('request', (event) => {
    setResponseHeaders(event, base)
  })

  // HTML pages: one nonce per response, added to Nuxt's own script tags and to the page CSP.
  nitroApp.hooks.hook('render:html', (html, { event }) => {
    if (import.meta.dev) return
    const nonce = randomBytes(16).toString('base64')
    event.context.cspNonce = nonce
    const add = (parts: string[]) => parts.map(p => addNonce(p, nonce))
    html.head = add(html.head)
    html.bodyPrepend = add(html.bodyPrepend)
    html.body = add(html.body)
    html.bodyAppend = add(html.bodyAppend)
  })

  nitroApp.hooks.hook('render:response', (response, { event }) => {
    const nonce = event.context.cspNonce as string | undefined
    if (!nonce) return
    response.headers = { ...response.headers, 'content-security-policy': htmlCsp(nonce) }
  })
})
