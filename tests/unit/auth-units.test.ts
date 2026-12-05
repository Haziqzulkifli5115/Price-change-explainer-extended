import { describe, expect, it } from 'vitest'
import { hashPassword, verifyPassword } from '../../server/auth/password'
import { passwordProblem, createUserSchema } from '../../shared/auth'
import { sanitizeAuditValue } from '../../server/utils/audit'
import { SlidingWindowLimiter } from '../../server/auth/rate-limit'

describe('argon2id password hashing', () => {
  it('hashes with argon2id and verifies only the right password', async () => {
    const h = await hashPassword('correct horse battery staple')
    expect(h.startsWith('$argon2id$v=19$m=19456,t=2,p=1$')).toBe(true)
    expect(h).not.toContain('correct horse')
    expect(await verifyPassword(h, 'correct horse battery staple')).toBe(true)
    expect(await verifyPassword(h, 'correct horse battery stapler')).toBe(false)
  })
  it('uses a new salt every time', async () => {
    expect(await hashPassword('same password 123')).not.toBe(await hashPassword('same password 123'))
  })
  it('treats a malformed hash as a wrong password, not a crash', async () => {
    expect(await verifyPassword('not-a-hash', 'whatever')).toBe(false)
  })
})

describe('password rules', () => {
  it('needs at least 12 characters', () => {
    expect(passwordProblem('short-pass1', 'a@b.com')).toMatch(/at least 12/)
    expect(passwordProblem('long-enough-pass', 'a@b.com')).toBeNull()
  })
  it('rejects a password equal to the email (any case, spaces)', () => {
    expect(passwordProblem(' Supplier.One@Example.com ', 'supplier.one@example.com')).toMatch(/same as the email/)
  })
  it('create-user schema: supplier needs a vendor, staff must not have one', () => {
    const base = { displayName: 'X', email: 'x@example.com', password: 'a-good-password' }
    expect(createUserSchema.safeParse({ ...base, role: 'supplier' }).success).toBe(false)
    expect(createUserSchema.safeParse({ ...base, role: 'supplier', supplierLifnr: '0000100001' }).success).toBe(true)
    expect(createUserSchema.safeParse({ ...base, role: 'procurement', supplierLifnr: '0000100001' }).success).toBe(false)
    expect(createUserSchema.safeParse({ ...base, role: 'root' }).success).toBe(false)
  })
})

describe('audit values never keep secrets', () => {
  it('drops password, hash, token, session and cookie fields at any depth', () => {
    const out = sanitizeAuditValue({
      email: 'a@b.com',
      password: 'p',
      passwordHash: '$argon2id$...',
      nested: { apiKey: 'k', sessionVersion: 3, cookie: 'c', ok: 1, list: [{ token: 't', keep: true }] },
      when: new Date('2026-12-06T00:00:00Z'),
    })
    expect(out).toEqual({ email: 'a@b.com', nested: { ok: 1, list: [{ keep: true }] }, when: '2026-12-06T00:00:00.000Z' })
  })
})

describe('sign-in rate limit (per IP, in memory)', () => {
  it('allows 10 attempts per minute, then refuses until the window moves on', () => {
    const l = new SlidingWindowLimiter(10, 60_000)
    const t0 = 1_000_000
    for (let i = 0; i < 10; i++) expect(l.hit('1.2.3.4', t0 + i)).toBe(true)
    expect(l.hit('1.2.3.4', t0 + 100)).toBe(false)
    expect(l.hit('5.6.7.8', t0 + 100)).toBe(true) // other addresses are not affected
    expect(l.retryAfterSeconds('1.2.3.4', t0 + 100)).toBe(60)
    expect(l.hit('1.2.3.4', t0 + 60_001)).toBe(true)
  })
})
