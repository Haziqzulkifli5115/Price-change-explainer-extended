import { randomUUID } from 'node:crypto'

// Gives every request an ID and writes one JSON log line when it finishes.
// The ID is taken from an incoming X-Request-Id (e.g. set by a reverse proxy) if it
// looks safe, otherwise generated, and sent back in the X-Request-Id response header.
const SAFE_ID = /^[\w-]{8,64}$/

export default defineNitroPlugin((nitroApp) => {
  nitroApp.hooks.hook('request', (event) => {
    const incoming = getRequestHeader(event, 'x-request-id')
    const requestId = incoming && SAFE_ID.test(incoming) ? incoming : randomUUID()
    event.context.requestId = requestId
    event.context.startedAt = Date.now()
    setResponseHeader(event, 'X-Request-Id', requestId)
  })

  nitroApp.hooks.hook('afterResponse', (event) => {
    logger.info('request', {
      requestId: event.context.requestId,
      method: event.method,
      // Path only: query strings can carry tokens, so they are never logged.
      path: event.path.split('?')[0],
      status: getResponseStatus(event),
      durationMs: Date.now() - (event.context.startedAt ?? Date.now()),
    })
  })

  nitroApp.hooks.hook('error', (error, { event }) => {
    logger.error('unhandled error', {
      requestId: event?.context.requestId,
      path: event?.path.split('?')[0],
      err: error.message,
    })
  })
})

declare module 'h3' {
  interface H3EventContext {
    requestId?: string
    startedAt?: number
  }
}
