// Demo submissions (NUXT_DEMO_MODE=true only): PENDING submissions for the demo suppliers, made
// from their REAL quotes in the imported price lists (same price, currency, price unit, effective
// date, and the remark as the reason). Nothing is invented: a quote that would fail the normal
// rules (a blank or too-short remark, a date already past) is skipped and reported.
//
// Each quote gets a fixed idempotency key (derived from supplier, item and date), so running the
// seed again does not create duplicates.
import { createHash } from 'node:crypto'
import { and, asc, between, eq, inArray, isNotNull } from 'drizzle-orm'
import { priceListRows, users } from '../db/schema'
import type { Db } from '../db/types'
import { BootstrapError } from '../auth/bootstrap'
import { makeSubmissionSchema } from '../../shared/submission'
import { malaysiaToday } from '../../shared/time'
import type { Flag } from '../../shared/pricing'
import { createSubmission } from './service'

export const DEMO_SUPPLIER_EMAILS = ['demo.supplier1@example.com', 'demo.supplier2@example.com']
const QUOTE_YEAR = '2027'

export interface DemoSubmissionResult {
  supplier: string
  item: string
  outcome: 'created' | 'already there' | 'skipped'
  detail: string
  changePct?: string | null
  flags?: Flag[]
}

function stableKey(...parts: string[]): string {
  const h = createHash('sha256').update(`demo-submission|${parts.join('|')}`).digest('hex')
  // Shaped as a version-4 style UUID so it passes the same validation as a form's key.
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`
}

export async function seedDemoSubmissions(db: Db, opts: { demoMode: boolean, limitPct: number, now?: Date }) {
  if (!opts.demoMode) throw new BootstrapError('Demo submissions are only created when NUXT_DEMO_MODE=true.')
  const today = malaysiaToday(opts.now)
  const schema = makeSubmissionSchema(today)

  const suppliers = await db.select({ id: users.id, email: users.email, lifnr: users.supplierLifnr })
    .from(users).where(and(inArray(users.email, DEMO_SUPPLIER_EMAILS), eq(users.role, 'supplier'), eq(users.isActive, true)))
  if (suppliers.length === 0) throw new BootstrapError('Create the demo accounts first (npm run seed:demo without --submissions).')

  const results: DemoSubmissionResult[] = []
  for (const s of suppliers.sort((a, b) => a.email.localeCompare(b.email))) {
    const quotes = await db.select().from(priceListRows)
      .where(and(eq(priceListRows.vendorLifnr, s.lifnr!), between(priceListRows.effectiveDate, `${QUOTE_YEAR}-01-01`, `${QUOTE_YEAR}-12-31`), isNotNull(priceListRows.price)))
      .orderBy(asc(priceListRows.item), asc(priceListRows.effectiveDate))
    for (const q of quotes) {
      const base = { supplier: s.lifnr!, item: q.item }
      const parsed = schema.safeParse({
        item: q.item,
        price: q.price,
        currency: q.currency,
        priceUnit: q.priceUnit,
        effectiveDate: q.effectiveDate,
        reason: q.remarkRaw ?? '',
        idempotencyKey: stableKey(s.lifnr!, q.item, q.effectiveDate ?? ''),
      })
      if (!parsed.success) {
        results.push({ ...base, outcome: 'skipped', detail: `${parsed.error.issues[0]?.message} (remark: "${q.remarkRaw ?? ''}")` })
        continue
      }
      try {
        const r = await createSubmission(db, { userId: s.id, lifnr: s.lifnr! }, parsed.data, { today, limitPct: opts.limitPct })
        results.push({
          ...base,
          outcome: r.created ? 'created' : 'already there',
          detail: `${r.submission.currency} ${r.submission.price} per ${r.submission.priceUnit} from ${r.submission.effectiveDate}: "${r.submission.reason}"`,
          changePct: r.submission.changePct,
          flags: r.submission.flags,
        })
      }
      catch (err) {
        results.push({ ...base, outcome: 'skipped', detail: err instanceof Error ? err.message : String(err) })
      }
    }
  }

  // Which kinds of flag the real quotes produced (the data decides; nothing is made up).
  const seen = new Set(results.flatMap(r => r.flags ?? []))
  const coverage = {
    large_change: seen.has('large_change'),
    vague_reason: seen.has('vague_reason') || seen.has('doubtful_reason'),
    currency_changed: seen.has('currency_changed'),
  }
  return { today, results, coverage }
}
