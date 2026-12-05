// CSRF protection on top of the sameSite=strict cookie: a request that changes something
// (POST/PUT/PATCH/DELETE) must come from a page of this site. Browsers always send an Origin
// header on such requests, and a page on another site cannot fake it.
import { createError, getRequestHeader, getRequestURL, type H3Event } from 'h3'
import { settings } from './settings'

const UNSAFE = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

function originOf(url: string | undefined): string | null {
  if (!url) return null
  try {
    return new URL(url).origin
  }
  catch {
    return null
  }
}

export function checkOrigin(event: H3Event): void {
  if (!UNSAFE.has(event.method)) return
  const expected = getRequestURL(event, { xForwardedHost: settings.trustProxy, xForwardedProto: settings.trustProxy }).origin
  // Origin, or (older browsers, some privacy settings) the Referer's origin. Neither: refuse.
  const actual = originOf(getRequestHeader(event, 'origin')) ?? originOf(getRequestHeader(event, 'referer'))
  if (actual !== expected) {
    throw createError({ statusCode: 403, statusMessage: 'Forbidden', message: 'This request was blocked because it did not come from this site.' })
  }
}
