// Every API route must check who is calling: it calls requireUser(event) or requireRole(event, ...)
// before doing anything else. The only exceptions are listed here on purpose.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { describe, expect, it } from 'vitest'

const API_DIR = join(process.cwd(), 'server', 'api')
const PUBLIC_ROUTES = ['health.get.ts', 'auth/login.post.ts'] // /api/health, /api/auth/login

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name)
    return statSync(p).isDirectory() ? files(p) : /\.(ts|js|mjs)$/.test(name) ? [p] : []
  })
}
// Comments removed, so a guard mentioned in a comment does not count.
const code = (path: string) => readFileSync(path, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

describe('route guard scanner', () => {
  const all = files(API_DIR).map(p => relative(API_DIR, p).split(sep).join('/'))

  it('finds the API routes, and the public list only names files that exist', () => {
    expect(all.length).toBeGreaterThan(5)
    for (const p of PUBLIC_ROUTES) expect(all).toContain(p)
  })

  it('requireSupplier is itself a role check (supplier only)', () => {
    const src = code(join(process.cwd(), 'server', 'utils', 'supplier.ts'))
    expect(src).toMatch(/requireRole\(event, \['supplier'\]\)/)
  })

  it.each(all.filter(p => !PUBLIC_ROUTES.includes(p)))('%s calls requireUser, requireRole or requireSupplier before using the database', (route) => {
    const src = code(join(API_DIR, route))
    const guard = src.search(/\brequire(User|Role|Supplier)\(\s*event\b/)
    expect(guard, `${route} has no requireUser(event) / requireRole(event, ...) / requireSupplier(event)`).toBeGreaterThan(-1)
    const firstDb = src.search(/\buseDb\(|\breadBody\(|\bparseBody\(/)
    if (firstDb > -1) expect(guard, `${route} reads the body or database before checking the user`).toBeLessThan(firstDb)
  })
})
