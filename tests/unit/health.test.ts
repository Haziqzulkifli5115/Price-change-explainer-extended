import { describe, expect, it, vi } from 'vitest'
import { checkHealth } from '../../server/utils/health'

describe('health check (GET /api/health logic)', () => {
  it('reports ok with HTTP 200 when the database answers', async () => {
    const ping = vi.fn().mockResolvedValue(undefined)
    const result = await checkHealth({ ping, version: '1.2.3' })

    expect(ping).toHaveBeenCalledOnce()
    expect(result.httpStatus).toBe(200)
    expect(result.body.status).toBe('ok')
    expect(result.body.version).toBe('1.2.3')
    expect(result.body.database.status).toBe('ok')
  })

  it('reports the database as down with HTTP 503 when the query fails, without leaking the error', async () => {
    const onDbError = vi.fn()
    const result = await checkHealth({
      ping: () => Promise.reject(new Error('password authentication failed for user "x"')),
      version: '1.2.3',
      onDbError,
    })

    expect(result.httpStatus).toBe(503)
    expect(result.body.status).toBe('degraded')
    expect(result.body.database.status).toBe('down')
    expect(onDbError).toHaveBeenCalledOnce()
    expect(JSON.stringify(result.body)).not.toContain('password')
  })

  it('treats a database that does not answer in time as down', async () => {
    const result = await checkHealth({
      ping: () => new Promise(() => {}), // never resolves
      version: '1.2.3',
      timeoutMs: 20,
    })
    expect(result.httpStatus).toBe(503)
    expect(result.body.database.status).toBe('down')
  })
})
