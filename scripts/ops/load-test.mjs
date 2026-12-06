// Load test (PR-15): 20 users at once for 60 seconds against the running production build.
// No extra packages: plain Node.js fetch. The AI answer is NOT part of this test (PR-15 measures pages;
// the AI has its own 30-second limit and fallback).
//
//   $env:LOADTEST_EMAIL="demo.procurement@example.com"; $env:LOADTEST_PASSWORD="..."
//   node scripts/ops/load-test.mjs                    (defaults: http://localhost:3000, 20 users, 60 s)
//   node scripts/ops/load-test.mjs http://localhost:3000 20 60
//
// All virtual users share one procurement account, so start the app with the per-user API limit
// raised for the test run (NUXT_API_RATE_LIMIT_PER_MIN=100000 in .env, then `docker compose up -d`),
// and set it back afterwards. Real users each have their own allowance.
// Writes submission/load-test.md with p50 / p95 / max per page and the error count.
import { mkdirSync, writeFileSync } from 'node:fs'

const base = (process.argv[2] ?? 'http://localhost:3000').replace(/\/$/, '')
const users = Number(process.argv[3] ?? 20)
const seconds = Number(process.argv[4] ?? 60)
const email = process.env.LOADTEST_EMAIL
const password = process.env.LOADTEST_PASSWORD
if (!email || !password) {
  console.error('Set LOADTEST_EMAIL and LOADTEST_PASSWORD (a procurement account) first.')
  process.exit(1)
}

// One user's journey: open the product list page, its API, a product page and its comparison.
const journey = [
  { name: 'GET /procurement (page)', path: '/procurement' },
  { name: 'GET /api/procurement/products', path: '/api/procurement/products' },
  { name: 'GET /procurement/200001 (page)', path: '/procurement/200001' },
  { name: 'GET /api/procurement/products/200001/comparison', path: '/api/procurement/products/200001/comparison' },
  { name: 'GET /api/procurement/products/200004/comparison', path: '/api/procurement/products/200004/comparison' },
  { name: 'GET /api/health', path: '/api/health' },
]

async function login() {
  const r = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: base },
    body: JSON.stringify({ email, password }),
  })
  if (!r.ok) throw new Error(`login failed: HTTP ${r.status} ${await r.text()}`)
  const cookie = r.headers.getSetCookie().map(c => c.split(';')[0]).join('; ')
  if (!cookie) throw new Error('login gave no session cookie (is NUXT_COOKIE_SECURE=false for http://localhost?)')
  return cookie
}

const samples = new Map(journey.map(j => [j.name, []]))
let errors = 0
let resetRetries = 0

// Like a browser: a GET on a reused keep-alive connection that the server closed at the same moment
// (ECONNRESET) is retried once on a new connection. The number of retries is reported.
async function get(url, opts) {
  try {
    return await fetch(url, opts)
  }
  catch (e) {
    if (e.cause?.code !== 'ECONNRESET') throw e
    resetRetries++
    return await fetch(url, opts)
  }
}
const errorKinds = new Map()

async function virtualUser(cookie, until) {
  while (Date.now() < until) {
    for (const step of journey) {
      if (Date.now() >= until) return
      const t0 = performance.now()
      try {
        const r = await get(base + step.path, { headers: { cookie, accept: step.path.startsWith('/api') ? 'application/json' : 'text/html' } })
        await r.arrayBuffer()
        const ms = performance.now() - t0
        if (!r.ok) {
          errors++
          errorKinds.set(`${step.name} -> ${r.status}`, (errorKinds.get(`${step.name} -> ${r.status}`) ?? 0) + 1)
        }
        else samples.get(step.name).push(ms)
      }
      catch (e) {
        errors++
        // Node's fetch hides the reason in e.cause (e.g. ECONNRESET, UND_ERR_SOCKET)
        const why = `${e.message}${e.cause ? ` (${e.cause.code ?? e.cause.message})` : ''}`
        errorKinds.set(`${step.name} -> ${why}`, (errorKinds.get(`${step.name} -> ${why}`) ?? 0) + 1)
      }
    }
  }
}

const pct = (arr, p) => {
  if (!arr.length) return NaN
  const s = [...arr].sort((a, b) => a - b)
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)]
}

// Wait until the app reports healthy (e.g. right after `docker compose up -d`), at most 60 s.
for (let i = 0; i < 60; i++) {
  try {
    const h = await fetch(`${base}/api/health`)
    if (h.ok) break
  }
  catch { /* not up yet */ }
  await new Promise(r => setTimeout(r, 1000))
}
const cookie = await login()
// Warm-up: one pass so the first-load caching is not counted.
for (const step of journey) await (await fetch(base + step.path, { headers: { cookie } })).arrayBuffer()

console.log(`Load test: ${users} users at once for ${seconds} s against ${base}`)
const started = Date.now()
const until = started + seconds * 1000
await Promise.all(Array.from({ length: users }, () => virtualUser(cookie, until)))
const elapsed = (Date.now() - started) / 1000

const all = [...samples.values()].flat()
const rows = journey.map((j) => {
  const a = samples.get(j.name)
  return `| ${j.name} | ${a.length} | ${pct(a, 50).toFixed(0)} | ${pct(a, 95).toFixed(0)} | ${Math.max(...a).toFixed(0)} |`
})
const p95all = pct(all, 95)
const verdict = p95all < 1000 && errors === 0 ? 'PASSED' : 'FAILED'
const md = `# Load test (PR-15)

- Date: ${new Date().toISOString()} (UTC)
- Target: ${base} (production build, \`docker compose up\`), ${users} users at once, ${elapsed.toFixed(0)} s
- Tool: \`scripts/ops/load-test.mjs\` (plain Node.js fetch), each user repeats the journey below with no pause
- Requests: ${all.length + errors} in total, ${(all.length / elapsed).toFixed(1)} per second, errors: ${errors} (connection resets retried once, as a browser does: ${resetRetries})
- **All pages p95: ${p95all.toFixed(0)} ms (target under 1000 ms) -> ${verdict}**

| Request | Count | p50 ms | p95 ms | max ms |
| --- | ---: | ---: | ---: | ---: |
${rows.join('\n')}
${errors ? `\nErrors:\n${[...errorKinds].map(([k, v]) => `- ${k}: ${v}`).join('\n')}\n` : ''}
Notes: the AI explanation is excluded (it shows progress and has a 30 s limit with a fallback). All
virtual users share one account, so the per-user API limit was raised for this run only.
`
mkdirSync('submission', { recursive: true })
writeFileSync('submission/load-test.md', md)
console.log(md)
