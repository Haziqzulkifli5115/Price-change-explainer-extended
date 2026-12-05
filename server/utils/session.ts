// The session contract. In the server, server/plugins/02.auth.ts connects it to nuxt-auth-utils
// (a sealed, encrypted, httpOnly cookie); tests connect it to an in-memory fake. Either way the
// rest of the code only calls sessionApi().
//
// The cookie holds ONLY these four fields. Everything else (name, active, locked...) is read
// fresh from the database on every request by server/middleware/02.session.ts.
import type { H3Event } from 'h3'
import type { Role } from '../../shared/auth'

export interface SessionUser {
  id: string
  role: Role
  supplierLifnr: string | null
  sessionVersion: number
}

export interface SessionApi {
  read: (event: H3Event) => Promise<SessionUser | null>
  write: (event: H3Event, user: SessionUser) => Promise<void>
  clear: (event: H3Event) => Promise<void>
}

let api: SessionApi | undefined

export function setSessionApi(next: SessionApi): void {
  api = next
}

export function sessionApi(): SessionApi {
  if (!api) throw new Error('session API not configured (server/plugins/02.auth.ts)')
  return api
}

/** The signed-in user of a request, as reloaded from the database (event.context.auth). */
export interface AuthUser {
  id: string
  email: string
  displayName: string
  role: Role
  supplierLifnr: string | null
  sessionVersion: number
}

declare module 'h3' {
  interface H3EventContext {
    auth?: AuthUser
  }
}
