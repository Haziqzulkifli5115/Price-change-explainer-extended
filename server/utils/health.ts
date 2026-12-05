// Pure health-check logic, kept free of Nuxt/h3 so it can be unit-tested directly.

export interface HealthReport {
  status: 'ok' | 'degraded'
  version: string
  uptimeSeconds: number
  time: string
  database: { status: 'ok' | 'down', latencyMs: number }
}

export interface HealthResult {
  httpStatus: 200 | 503
  body: HealthReport
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms`)), ms)
    p.then(
      (v) => { clearTimeout(timer); resolve(v) },
      (e) => { clearTimeout(timer); reject(e) },
    )
  })
}

export async function checkHealth(opts: {
  ping: () => Promise<void>
  version: string
  timeoutMs?: number
  onDbError?: (err: unknown) => void
}): Promise<HealthResult> {
  const started = Date.now()
  let dbOk = true
  try {
    await withTimeout(opts.ping(), opts.timeoutMs ?? 2000)
  }
  catch (err) {
    dbOk = false
    opts.onDbError?.(err)
  }
  const body: HealthReport = {
    status: dbOk ? 'ok' : 'degraded',
    version: opts.version,
    uptimeSeconds: Math.round(process.uptime()),
    time: new Date().toISOString(),
    // The error text is logged, not returned: the endpoint is public.
    database: { status: dbOk ? 'ok' : 'down', latencyMs: Date.now() - started },
  }
  return { httpStatus: dbOk ? 200 : 503, body }
}
