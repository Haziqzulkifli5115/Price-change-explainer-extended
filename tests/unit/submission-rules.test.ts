// The submission rules without a database: the shared schema, the price in force, the change and
// its flags, and "today" in Malaysia time.
import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { makeSubmissionSchema } from '../../shared/submission'
import { evaluateSubmission, formatChange, formatPrice, type FxRate, type LatestPrice } from '../../shared/pricing'
import { addMonths, effectiveFrom, formatMalaysiaDateTime, isIsoDate, malaysiaToday } from '../../shared/time'
import { latestPrice, sapPriceUnit, supplierItems, type SapConditionInput, type SubmissionPriceInput } from '../../server/pricing/latest-price'

const TODAY = '2026-12-06'
const schema = makeSubmissionSchema(TODAY)
const valid = () => ({
  item: '100016',
  price: '0.6500',
  currency: 'MYR',
  priceUnit: 1,
  effectiveDate: '2027-01-01',
  reason: 'Copper price up 12% since June',
  idempotencyKey: randomUUID(),
})
/** The first error message for one changed field, or null when valid. */
function problem(change: Record<string, unknown>): string | null {
  const r = schema.safeParse({ ...valid(), ...change })
  return r.success ? null : `${r.error.issues[0]!.path.join('.')}: ${r.error.issues[0]!.message}`
}

describe('submission schema (shared by the form and the server)', () => {
  it('accepts a valid submission and normalises the reason', () => {
    const r = schema.parse({ ...valid(), reason: '  Copper price up\n12% since June  ', priceUnit: '100' })
    expect(r.reason).toBe('Copper price up 12% since June')
    expect(r.priceUnit).toBe(100)
    expect(r.price).toBe('0.6500')
  })

  it('refuses each invalid field with a plain message', () => {
    expect(problem({ item: 'abc' })).toMatch(/^item: Choose one of your items/)
    expect(problem({ price: '0' })).toMatch(/^price: The price must be more than 0/)
    expect(problem({ price: '-1' })).toMatch(/^price: Enter the price as a number/)
    expect(problem({ price: '12,50' })).toMatch(/^price: Enter the price as a number/)
    expect(problem({ currency: 'GBP' })).toMatch(/^currency: Choose a currency: MYR, USD, EUR, CNY/)
    expect(problem({ priceUnit: 10 })).toMatch(/^priceUnit: Choose the price unit/)
    expect(problem({ effectiveDate: '2027-02-30' })).toMatch(/^effectiveDate: Choose the date/)
    expect(problem({ idempotencyKey: 'not-a-uuid' })).toMatch(/^idempotencyKey: This form has expired/)
  })

  it('allows 6 decimal places but not 7', () => {
    expect(problem({ price: '0.123456' })).toBeNull()
    expect(problem({ price: '0.1234567' })).toBe('price: Use at most 6 decimal places.')
  })

  it('refuses a date in the past; today is allowed', () => {
    expect(problem({ effectiveDate: TODAY })).toBeNull()
    expect(problem({ effectiveDate: '2026-12-05' })).toMatch(/cannot start in the past: the earliest date is today, 06\.12\.2026/)
  })

  it('allows up to 18 months ahead, not 19', () => {
    expect(addMonths(TODAY, 18)).toBe('2028-06-06')
    expect(problem({ effectiveDate: '2028-06-06' })).toBeNull()
    expect(problem({ effectiveDate: addMonths(TODAY, 19) })).toMatch(/at most 18 months ahead, by 06\.06\.2028/)
  })

  it('refuses blank, blank-quality, too short and too long reasons', () => {
    for (const reason of ['', '   ', '-', 'n/a', 'N/A', 'same', 'Same.', 'none']) {
      expect(problem({ reason }), reason).toMatch(/^reason: Please give a reason for the new price: say what changed/)
    }
    expect(problem({ reason: 'too short' })).toMatch(/^reason: The reason is too short: use at least 10 characters/)
    expect(problem({ reason: 'x'.repeat(501) })).toMatch(/at most 500 characters/)
    expect(problem({ reason: 'x'.repeat(500) })).toBeNull()
    expect(problem({ reason: 'Copper up \u0007 since June' })).toMatch(/characters that cannot be stored/)
  })
})

// ---- price in force -----------------------------------------------------------------------------
const cond = (id: number, material: string, validFrom: string, validTo: string, fullPrice: string, extra: Partial<SapConditionInput> = {}): SapConditionInput =>
  ({ id, vendor: 'A', material, validFrom, validTo, currency: 'USD', priceUnit: 1, fullPrice, ...extra })
const sub = (id: string, effectiveDate: string, price: string, status = 'approved', extra: Partial<SubmissionPriceInput> = {}): SubmissionPriceInput =>
  ({ id, supplierLifnr: 'A', item: '100016', effectiveDate, currency: 'USD', price, priceUnit: 1, status, ...extra })

const CONDITIONS = [
  cond(1, '100016', '2024-01-01', '2024-12-31', '0.6000'),
  cond(2, '100016', '2025-01-01', '9999-12-31', '0.6500'),
  cond(3, '100032', '2025-01-01', '9999-12-31', '30.00', { priceUnit: 100 }),
  cond(4, '100006', '2025-01-01', '9999-12-31', '1.00', { vendor: 'B' }),
]

describe('supplierItems', () => {
  it('lists the items with a SAP condition for that vendor only', () => {
    expect(supplierItems('A', CONDITIONS)).toEqual(['100016', '100032'])
    expect(supplierItems('B', CONDITIONS)).toEqual(['100006'])
    expect(supplierItems('C', CONDITIONS)).toEqual([])
  })
})

describe('latestPrice', () => {
  it('SAP only: the condition valid on the date', () => {
    expect(latestPrice('100016', 'A', '2024-06-01', CONDITIONS, [])).toMatchObject({ price: '0.6000', source: 'sap_condition', ref: '1', validSince: '2024-01-01' })
    expect(latestPrice('100016', 'A', '2026-12-06', CONDITIONS, [])).toMatchObject({ price: '0.6500', source: 'sap_condition', ref: '2', validSince: '2025-01-01' })
    expect(latestPrice('100016', 'B', '2026-12-06', CONDITIONS, [])).toBeNull()
  })

  it('an approved submission newer than SAP wins and is pointed to', () => {
    const subs = [sub('s1', '2026-03-01', '0.7000')]
    expect(latestPrice('100016', 'A', '2026-12-06', CONDITIONS, subs)).toEqual({ price: '0.7000', currency: 'USD', priceUnit: 1, validSince: '2026-03-01', source: 'submission', ref: 's1' })
    // ...but not on a date before it took effect
    expect(latestPrice('100016', 'A', '2026-02-28', CONDITIONS, subs)).toMatchObject({ source: 'sap_condition', ref: '2' })
  })

  it('ignores a submission effective in the future, and pending/rejected/withdrawn ones', () => {
    const subs = [sub('future', '2027-01-01', '0.9000'), sub('p', '2026-01-01', '0.8000', 'pending'), sub('r', '2026-01-01', '0.8000', 'rejected'), sub('w', '2026-01-01', '0.8000', 'withdrawn')]
    expect(latestPrice('100016', 'A', '2026-12-06', CONDITIONS, subs)).toMatchObject({ source: 'sap_condition', ref: '2' })
    expect(latestPrice('100016', 'A', '2027-01-01', CONDITIONS, subs)).toMatchObject({ source: 'submission', ref: 'future' })
  })

  it('an approved submission on the same date as SAP wins; another supplier\'s never counts', () => {
    expect(latestPrice('100016', 'A', '2026-12-06', CONDITIONS, [sub('same', '2025-01-01', '0.6600')])).toMatchObject({ ref: 'same' })
    expect(latestPrice('100016', 'A', '2026-12-06', CONDITIONS, [sub('b', '2026-01-01', '0.1', 'approved', { supplierLifnr: 'B' })])).toMatchObject({ ref: '2' })
  })

  it('SAP price unit for the item', () => {
    expect(sapPriceUnit('100032', 'A', '2026-12-06', CONDITIONS)).toBe(100)
    expect(sapPriceUnit('100006', 'A', '2026-12-06', CONDITIONS)).toBeNull()
  })
})

// ---- change and flags ---------------------------------------------------------------------------
const FX: FxRate[] = [
  { currency: 'USD', rate: '4.300000', validFrom: '2026-07-01' },
  { currency: 'USD', rate: '4.280000', validFrom: '2026-10-01' },
  { currency: 'EUR', rate: '5.020000', validFrom: '2026-10-01' },
]
const fx = { rates: FX, date: TODAY }
const latest = (price: string, currency = 'MYR', priceUnit = 1): LatestPrice => ({ price, currency, priceUnit, validSince: '2026-01-01', source: 'sap_condition', ref: '1' })
const REASON = 'Copper price up 12% since June'

describe('evaluateSubmission', () => {
  it('+31% is flagged as a large change, +29% is not (limit 30)', () => {
    const up31 = evaluateSubmission({ price: '1.31', currency: 'MYR', priceUnit: 1, reason: REASON }, latest('1.00'), fx, 30)
    expect(up31).toEqual({ changePct: '31.00', flags: ['large_change'], reasonQuality: 'ok' })
    const up29 = evaluateSubmission({ price: '1.29', currency: 'MYR', priceUnit: 1, reason: REASON }, latest('1.00'), fx, 30)
    expect(up29).toEqual({ changePct: '29.00', flags: [], reasonQuality: 'ok' })
    // exactly the limit is not "more than" it; a large drop counts too
    expect(evaluateSubmission({ price: '1.30', currency: 'MYR', priceUnit: 1, reason: REASON }, latest('1.00'), fx, 30).flags).toEqual([])
    expect(evaluateSubmission({ price: '0.60', currency: 'MYR', priceUnit: 1, reason: REASON }, latest('1.00'), fx, 30)).toMatchObject({ changePct: '-40.00', flags: ['large_change'] })
  })

  it('a currency change is compared in MYR at the latest rate', () => {
    // MYR 4.28 before; USD 1.00 now = MYR 4.28 at the latest USD rate (4.28 from 01.10.2026): no change.
    const same = evaluateSubmission({ price: '1.00', currency: 'USD', priceUnit: 1, reason: REASON }, latest('4.28'), fx, 30)
    expect(same).toEqual({ changePct: '0.00', flags: ['currency_changed'], reasonQuality: 'ok' })
    // USD 1.20 = MYR 5.136 vs MYR 4.28: +20%
    expect(evaluateSubmission({ price: '1.20', currency: 'USD', priceUnit: 1, reason: REASON }, latest('4.28'), fx, 30).changePct).toBe('20.00')
    // Both in USD: the rate cancels out
    expect(evaluateSubmission({ price: '0.7150', currency: 'USD', priceUnit: 1, reason: REASON }, latest('0.6500', 'USD'), fx, 30).changePct).toBe('10.00')
  })

  it('per 100 and per 1000 compare per 1 unit; a unit other than SAP\'s is flagged', () => {
    const sap100 = latest('30.00', 'MYR', 100) // MYR 0.30 per 1
    expect(evaluateSubmission({ price: '300.00', currency: 'MYR', priceUnit: 1000, reason: REASON }, sap100, fx, 30))
      .toEqual({ changePct: '0.00', flags: ['price_unit_changed'], reasonQuality: 'ok' })
    expect(evaluateSubmission({ price: '405.00', currency: 'MYR', priceUnit: 1000, reason: REASON }, sap100, fx, 30))
      .toEqual({ changePct: '35.00', flags: ['large_change', 'price_unit_changed'], reasonQuality: 'ok' })
    expect(evaluateSubmission({ price: '33.00', currency: 'MYR', priceUnit: 100, reason: REASON }, sap100, fx, 30).flags).toEqual([])
  })

  it('vague / doubtful reasons and a missing previous price', () => {
    expect(evaluateSubmission({ price: '1.05', currency: 'MYR', priceUnit: 1, reason: 'Annual increment' }, latest('1.00'), fx, 30).flags).toEqual(['vague_reason'])
    expect(evaluateSubmission({ price: '1.05', currency: 'MYR', priceUnit: 1, reason: 'Labour cost increase ?' }, latest('1.00'), fx, 30).flags).toEqual(['doubtful_reason'])
    expect(evaluateSubmission({ price: '1.05', currency: 'MYR', priceUnit: 1, reason: REASON }, null, fx, 30, 1)).toEqual({ changePct: null, flags: ['no_previous_price'], reasonQuality: 'ok' })
  })

  it('formats prices and changes for people', () => {
    expect(formatPrice('0.650000')).toBe('0.6500')
    expect(formatPrice('0.593215')).toBe('0.593215')
    expect(formatPrice('31.91')).toBe('31.9100')
    expect(formatChange('12.3')).toBe('+12.30%')
    expect(formatChange('-4')).toBe('-4.00%')
    expect(formatChange(null)).toBe('—')
  })
})

// ---- Malaysia time ------------------------------------------------------------------------------
describe('Malaysia "today" (UTC+8)', () => {
  it('at 23:30 UTC it is already tomorrow in Malaysia', () => {
    const now = new Date('2026-12-06T23:30:00Z')
    expect(malaysiaToday(now)).toBe('2026-12-07')
    // so the server refuses the 6th as "in the past" and accepts the 7th
    const s = makeSubmissionSchema(malaysiaToday(now))
    expect(s.safeParse({ ...valid(), effectiveDate: '2026-12-06' }).success).toBe(false)
    expect(s.safeParse({ ...valid(), effectiveDate: '2026-12-07' }).success).toBe(true)
  })

  it('15:59 UTC is still the same day, 16:00 UTC is the next day', () => {
    expect(malaysiaToday(new Date('2026-12-06T15:59:59Z'))).toBe('2026-12-06')
    expect(malaysiaToday(new Date('2026-12-06T16:00:00Z'))).toBe('2026-12-07')
  })

  it('a price takes effect at 00:00 Malaysia time (16:00 UTC the day before)', () => {
    expect(effectiveFrom('2027-01-01').toISOString()).toBe('2026-12-31T16:00:00.000Z')
    expect(formatMalaysiaDateTime('2026-12-31T16:00:00Z')).toBe('01.01.2027 00:00')
  })

  it('calendar helpers', () => {
    expect(isIsoDate('2028-02-29')).toBe(true)
    expect(isIsoDate('2027-02-29')).toBe(false)
    expect(addMonths('2027-08-31', 6)).toBe('2028-02-29')
  })
})
