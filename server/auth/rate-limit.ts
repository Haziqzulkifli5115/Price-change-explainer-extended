// In-memory sliding-window rate limit (e.g. sign-in attempts per IP address).
//
// SINGLE INSTANCE ONLY: the counts live in this server process. With several app instances behind a
// load balancer each would count separately (and a restart forgets them); a shared store such as
// Redis or a database table would then be needed. The per-account lockout (locked_until) is in the
// database and does work across instances.
export class SlidingWindowLimiter {
  private hits = new Map<string, number[]>()

  constructor(private readonly limit: number, private readonly windowMs: number) {}

  /** Records an attempt; false when the key already used up its attempts in the window. */
  hit(key: string, now = Date.now()): boolean {
    const since = now - this.windowMs
    const recent = (this.hits.get(key) ?? []).filter(t => t > since)
    if (recent.length >= this.limit) {
      this.hits.set(key, recent)
      return false
    }
    recent.push(now)
    this.hits.set(key, recent)
    if (this.hits.size > 10_000) this.prune(now)
    return true
  }

  /** Seconds until the oldest attempt in the window expires (for the Retry-After header). */
  retryAfterSeconds(key: string, now = Date.now()): number {
    const oldest = (this.hits.get(key) ?? [])[0]
    return oldest === undefined ? 0 : Math.max(1, Math.ceil((oldest + this.windowMs - now) / 1000))
  }

  reset(): void {
    this.hits.clear()
  }

  private prune(now: number) {
    for (const [k, v] of this.hits) if (!v.some(t => t > now - this.windowMs)) this.hits.delete(k)
  }
}

/** 10 sign-in attempts per minute per IP address. */
export const loginLimiter = new SlidingWindowLimiter(10, 60_000)
