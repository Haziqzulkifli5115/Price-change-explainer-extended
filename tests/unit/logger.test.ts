import { afterEach, describe, expect, it, vi } from 'vitest'
import { logger, redact } from '../../server/utils/logger'

describe('structured logger', () => {
  afterEach(() => vi.restoreAllMocks())

  it('redacts secret-looking fields at any depth', () => {
    const out = redact({
      user: 'alice',
      password: 'hunter2',
      nested: { apiKey: 'sk-abc', sessionPassword: 'x', headers: { authorization: 'Bearer t', cookie: 'c' } },
    }) as { user: string, password: string, nested: { apiKey: string, sessionPassword: string, headers: Record<string, string> } }

    expect(out.user).toBe('alice')
    expect(out.password).toBe('[REDACTED]')
    expect(out.nested.apiKey).toBe('[REDACTED]')
    expect(out.nested.sessionPassword).toBe('[REDACTED]')
    expect(out.nested.headers.authorization).toBe('[REDACTED]')
    expect(out.nested.headers.cookie).toBe('[REDACTED]')
  })

  it('writes one JSON line with time, level, message and fields', () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {})
    logger.info('request', { requestId: 'abc-123', status: 200, password: 'nope' })

    expect(spy).toHaveBeenCalledOnce()
    const line = JSON.parse(spy.mock.calls[0]![0] as string)
    expect(line).toMatchObject({ level: 'info', msg: 'request', requestId: 'abc-123', status: 200, password: '[REDACTED]' })
    expect(typeof line.time).toBe('string')
  })
})
