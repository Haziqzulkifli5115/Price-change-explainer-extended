// GET /api/health: app status, version and database status. 503 when the database is down.
export default defineEventHandler(async (event) => {
  const { appVersion } = useRuntimeConfig(event)
  const result = await checkHealth({
    ping: pingDb,
    version: appVersion,
    onDbError: err => logger.warn('health: database check failed', {
      requestId: event.context.requestId,
      err: err instanceof Error ? err.message : String(err),
    }),
  })
  setResponseStatus(event, result.httpStatus)
  setResponseHeader(event, 'Cache-Control', 'no-store')
  return result.body
})
