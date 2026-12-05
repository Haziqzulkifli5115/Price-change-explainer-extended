// The item manager's rules, the price in force after an approval, the SAP export file and the
// reconcile step: pure functions, no database.
import { describe, expect, it } from 'vitest'
import { latestPrice, supersededSubmissions, type SapConditionInput, type SubmissionPriceInput } from '../../server/pricing/latest-price'
import { checkApproval, decisionNotice, recheckSubmission, type SubmissionSnapshot } from '../../server/pricing/review-rules'
import { buildSapCsv, csvCell, germanDecimal, padCode, sapExportFileName, sapPer, type SapExportLine } from '../../server/pricing/sap-export'
import { malaysiaDaysBetween, reconcileWithSap, type ExportedSubmission, type ImportedCondition } from '../../server/pricing/sap-reconcile'
import { approveSchema, effectLabel, rejectSchema, submissionStage } from '../../shared/review'
import { malaysiaToday } from '../../shared/time'

const V = '0000100001'
const sap: SapConditionInput[] = [
  { id: 1, vendor: V, material: '100019', validFrom: '2025-01-01', validTo: '2025-12-31', currency: 'MYR', priceUnit: 1, fullPrice: '1.300000' },
  { id: 2, vendor: V, material: '100019', validFrom: '2026-01-01', validTo: '9999-12-31', currency: 'MYR', priceUnit: 1, fullPrice: '1.400000' },
]
const sub = (id: string, effectiveDate: string, price: string, status = 'approved', reviewedAt: string | null = '2026-12-06T02:00:00Z'): SubmissionPriceInput =>
  ({ id, supplierLifnr: V, item: '100019', effectiveDate, currency: 'MYR', price, priceUnit: 1, status, reviewedAt })

describe('latestPrice after an approval', () => {
  const approved = [sub('s1', '2027-01-01', '1.890000')]

  it('the approved price is in force only from its effective date, 00:00 Malaysia time', () => {
    // 31.12.2026 23:59:59 in Malaysia is 15:59:59 UTC: still SAP's price.
    const before = malaysiaToday(new Date('2026-12-31T15:59:59Z'))
    expect(before).toBe('2026-12-31')
    expect(latestPrice('100019', V, before, sap, approved)).toMatchObject({ price: '1.400000', source: 'sap_condition', ref: '2' })
    // 16:00 UTC is 00:00 on 1 January in Malaysia: the approved price.
    const from = malaysiaToday(new Date('2026-12-31T16:00:00Z'))
    expect(from).toBe('2027-01-01')
    expect(latestPrice('100019', V, from, sap, approved)).toMatchObject({ price: '1.890000', source: 'submission', ref: 's1', validSince: '2027-01-01' })
  })

  it('pending, rejected and withdrawn submissions never count', () => {
    for (const status of ['pending', 'rejected', 'withdrawn']) {
      expect(latestPrice('100019', V, '2027-06-01', sap, [sub('x', '2027-01-01', '9.00', status)])!.source).toBe('sap_condition')
    }
  })

  it('same item, vendor and date: the one approved LAST wins, whatever the order in the list', () => {
    const early = sub('early', '2027-01-01', '1.800000', 'approved', '2026-12-06T01:00:00Z')
    const late = sub('late', '2027-01-01', '1.850000', 'approved', '2026-12-06T03:00:00Z')
    expect(latestPrice('100019', V, '2027-01-01', sap, [late, early])!.ref).toBe('late')
    expect(latestPrice('100019', V, '2027-01-01', sap, [early, late])!.ref).toBe('late')
    expect(supersededSubmissions([late, early])).toEqual(new Map([['early', 'late']]))
  })

  it('a newer date still beats a later approval for an older date', () => {
    const jan = sub('jan', '2027-01-01', '1.80', 'approved', '2026-12-07T00:00:00Z')
    const feb = sub('feb', '2027-02-01', '1.90', 'approved', '2026-12-06T00:00:00Z')
    expect(latestPrice('100019', V, '2027-03-01', sap, [jan, feb])!.ref).toBe('feb')
    expect(supersededSubmissions([jan, feb]).size).toBe(0)
  })
})

describe('approval rules', () => {
  const snap = (over: Partial<SubmissionSnapshot> = {}): SubmissionSnapshot => ({
    item: '100019', price: '1.890000', currency: 'MYR', priceUnit: 1, reason: 'Stainless mesh wire price up 35% since September',
    previousPrice: '1.400000', previousCurrency: 'MYR', previousPriceUnit: 1, previousSource: 'sap_condition', previousRef: '2',
    changePct: '35.00', flagReasons: ['large_change'], ...over,
  })
  const fx = { rates: [], date: '2026-12-06' }
  const previousSap = latestPrice('100019', V, '2027-01-01', sap, [])

  it('no differences when nothing changed since submission', () => {
    const r = recheckSubmission(snap(), previousSap, fx, 30, 1)
    expect(r.differences).toEqual([])
    expect(r.fingerprint).toBe('')
  })

  it('needs the box ticked, and a note (10+ characters) for a flagged price', () => {
    const r = recheckSubmission(snap(), previousSap, fx, 30, 1)
    expect(checkApproval(snap(), { checkedReason: false as unknown as true, note: '' }, r)).toMatchObject({ ok: false, status: 400, field: 'checkedReason' })
    expect(checkApproval(snap(), { checkedReason: true, note: '' }, r)).toMatchObject({ ok: false, status: 400, field: 'note' })
    expect(checkApproval(snap(), { checkedReason: true, note: 'ok' }, r)).toMatchObject({ ok: false, field: 'note' })
    expect(checkApproval(snap(), { checkedReason: true, note: 'Checked the LME steel index: +34%.' }, r)).toEqual({ ok: true, note: 'Checked the LME steel index: +34%.' })
  })

  it('an unflagged price needs no note', () => {
    const s = snap({ price: '1.450000', changePct: '3.57', flagReasons: [] })
    const r = recheckSubmission(s, previousSap, fx, 30, 1)
    expect(checkApproval(s, { checkedReason: true, note: '' }, r)).toEqual({ ok: true, note: null })
  })

  it('another price approved in between: shows the differences and needs them confirmed', () => {
    const newer = latestPrice('100019', V, '2027-02-01', sap, [sub('mid', '2027-01-01', '1.800000')])
    const s = snap()
    const r = recheckSubmission(s, newer, fx, 30, 1)
    expect(r.differences.map(d => d.what)).toEqual(['previous_price', 'change', 'flags'])
    expect(r.differences[0]).toMatchObject({ atSubmission: 'MYR 1.4000 per 1 (SAP condition 2)', now: 'MYR 1.8000 per 1 (approved submission mid)' })
    expect(r.differences[1]).toMatchObject({ atSubmission: '+35.00%', now: '+5.00%' })
    expect(r.fingerprint).toMatch(/^[0-9a-f]{32}$/)
    const note = 'Checked: steel index up a lot this year.'
    expect(checkApproval(s, { checkedReason: true, note }, r)).toMatchObject({ ok: false, status: 409, code: 'RECHECK_REQUIRED' })
    expect(checkApproval(s, { checkedReason: true, note, confirmedRecheck: 'something else' }, r)).toMatchObject({ ok: false, status: 409 })
    expect(checkApproval(s, { checkedReason: true, note, confirmedRecheck: r.fingerprint }, r)).toEqual({ ok: true, note })
  })

  it('the note is still required when the flag was there at submission but is gone at the re-check', () => {
    const newer = latestPrice('100019', V, '2027-02-01', sap, [sub('mid', '2027-01-01', '1.800000')])
    const r = recheckSubmission(snap(), newer, fx, 30, 1)
    expect(checkApproval(snap(), { checkedReason: true, note: '', confirmedRecheck: r.fingerprint }, r)).toMatchObject({ ok: false, field: 'note' })
  })

  it('schemas: approve needs checkedReason true; reject needs a 10-500 character reason', () => {
    expect(approveSchema.safeParse({ checkedReason: false }).success).toBe(false)
    expect(approveSchema.parse({ checkedReason: true, note: '  line\nbreak  ' }).note).toBe('line break')
    expect(rejectSchema.safeParse({}).success).toBe(false)
    expect(rejectSchema.safeParse({ reason: 'too short' }).success).toBe(false)
    expect(rejectSchema.safeParse({ reason: 'x'.repeat(501) }).success).toBe(false)
    expect(rejectSchema.parse({ reason: '  Please quote per 1000 pieces as before.  ' }).reason).toBe('Please quote per 1000 pieces as before.')
  })

  it('the supplier\'s notification states the decision and, for a rejection, the reason', () => {
    const base = { item: '100019', description: 'MESH FILTER', currency: 'MYR', price: '1.890000', priceUnit: 1, effectiveDate: '2027-01-01' }
    expect(decisionNotice({ ...base, decision: 'approved', reason: null })).toMatchObject({ subject: 'Your price for item 100019 was approved' })
    const rej = decisionNotice({ ...base, decision: 'rejected', reason: 'Please send the steel invoice.' })
    expect(rej.body).toContain('Reason: Please send the steel invoice.')
    expect(rej.body).toContain('MYR 1.8900 per 1 from 01.01.2027')
  })
})

describe('stages', () => {
  it('Pending -> Approved -> Exported to SAP -> Confirmed in SAP', () => {
    expect(submissionStage({ status: 'pending' })).toBe('pending')
    expect(submissionStage({ status: 'approved' })).toBe('approved')
    expect(submissionStage({ status: 'approved', exportedBatchId: 'b' })).toBe('exported')
    expect(submissionStage({ status: 'approved', exportedBatchId: 'b', sapConfirmedAt: '2027-01-02T00:00:00Z' })).toBe('confirmed')
    expect(submissionStage({ status: 'rejected' })).toBe('rejected')
  })

  it('"Takes effect" before the Malaysian date, "In effect" from it', () => {
    expect(effectLabel({ status: 'approved', effectiveDate: '2027-01-01' }, '2026-12-31')).toBe('Takes effect 01.01.2027')
    expect(effectLabel({ status: 'approved', effectiveDate: '2027-01-01' }, '2027-01-01')).toBe('In effect since 01.01.2027')
    expect(effectLabel({ status: 'pending', effectiveDate: '2027-01-01' }, '2027-01-01')).toBeNull()
  })
})

describe('SAP export file', () => {
  const line = (over: Partial<SapExportLine> = {}): SapExportLine => ({
    vendor: '0000100001', item: '100045', price: '11.954', currency: 'MYR', priceUnit: 1000, uom: 'EA', effectiveDate: '2027-01-01',
    reason: 'Wire rod price up', submissionId: '6f1c2a40-0000-4000-8000-000000000001', approvedBy: 'Ida Item-Manager', approvedAt: new Date('2026-12-06T06:30:00Z'), ...over,
  })

  it('German decimals, 18-digit material, 10-digit vendor, dd.mm.yyyy dates, Per 1.000, PB00 / plant 1000, open validity', () => {
    const csv = buildSapCsv([line()])
    expect(csv.charCodeAt(0) === 0xFEFF).toBe(true)
    const [header, row, end] = csv.slice(1).split('\r\n')
    expect(header).toBe('Vendor;Material;Plant;Condition type;Net price;Currency;Per;UoM;Valid from;Valid to;Reason (supplier);Submission ID;Approved by;Approved at')
    expect(row).toBe('0000100001;000000000000100045;1000;PB00;11,9540;MYR;1.000;EA;01.01.2027;31.12.9999;"Wire rod price up";6f1c2a40-0000-4000-8000-000000000001;"Ida Item-Manager";06.12.2026 14:30')
    expect(end).toBe('')
    expect(padCode('100045', 18)).toBe('000000000000100045')
    expect(germanDecimal('0.593250')).toBe('0,5933') // half-up to 4 decimals
    expect(sapPer(1)).toBe('1')
    expect(sapPer(100)).toBe('100')
  })

  it('CSV injection: a cell starting with = + - @ tab or CR gets an apostrophe; quotes are doubled', () => {
    const csv = buildSapCsv([line({ reason: '=HYPERLINK("http://evil.example";"Click")' })])
    expect(csv).toContain(';"\'=HYPERLINK(""http://evil.example"";""Click"")";')
    for (const bad of ['+1', '-1', '@SUM(A1)', '\tx', '\rx']) expect(csvCell(bad).replace(/^"/, '')).toMatch(/^'/)
    expect(csvCell('plain')).toBe('plain')
    expect(csvCell('a;b')).toBe('"a;b"')
  })

  it('stable order and file name', () => {
    const a = buildSapCsv([line({ item: '100046', submissionId: 'b' }), line({ item: '100045', submissionId: 'a' })])
    const b = buildSapCsv([line({ item: '100045', submissionId: 'a' }), line({ item: '100046', submissionId: 'b' })])
    expect(a).toBe(b)
    expect(sapExportFileName(new Date('2026-12-06T06:30:00Z'), '1a2b3c4d-0000')).toBe('SAP_PB00_UPDATE_20261206_1430_1a2b3c4d.csv')
  })
})

describe('reconcile with SAP after an import', () => {
  const exported = (id: string, over: Partial<ExportedSubmission> = {}): ExportedSubmission => ({
    id, vendor: V, item: '100019', effectiveDate: '2027-01-01', price: '1.894900', currency: 'MYR', priceUnit: 1, exportedAt: new Date('2026-12-06T06:00:00Z'), ...over,
  })
  const cond = (over: Partial<ImportedCondition> = {}): ImportedCondition => ({ vendor: V, material: '100019', validFrom: '2027-01-01', currency: 'MYR', priceUnit: 1, sapPrice2dp: '1.89', ...over })

  it('a matching SAP condition (price equal at 2 decimals) confirms', () => {
    const r = reconcileWithSap([exported('s1')], [cond()], new Date('2026-12-08T00:00:00Z'))
    expect(r).toEqual({ confirmed: ['s1'], waiting: [], issues: [] })
  })

  it('a different price in SAP is sap_not_updated', () => {
    const r = reconcileWithSap([exported('s1')], [cond({ sapPrice2dp: '1.98' })], new Date('2026-12-08T00:00:00Z'))
    expect(r.confirmed).toEqual([])
    expect(r.issues).toEqual([expect.objectContaining({ submissionId: 's1', kind: 'different' })])
    expect(r.issues[0]!.message).toContain('SAP has MYR 1,98 per 1 from 01.01.2027, but the approved price is MYR 1,8949 per 1')
  })

  it('another currency or price unit is not a match', () => {
    expect(reconcileWithSap([exported('s1')], [cond({ priceUnit: 100 })], new Date('2026-12-08T00:00:00Z')).issues).toHaveLength(1)
  })

  it('missing: waiting for up to 6 days, sap_not_updated from 7 days after the export (Malaysian dates)', () => {
    // exported 06.12.2026 14:00 Malaysia time
    expect(reconcileWithSap([exported('s1')], [], new Date('2026-12-12T15:59:00Z')).waiting).toEqual(['s1']) // 12.12 23:59 MYT = 6 days
    const late = reconcileWithSap([exported('s1')], [], new Date('2026-12-12T16:00:00Z')) // 13.12 00:00 MYT = 7 days
    expect(late.issues).toEqual([expect.objectContaining({ kind: 'missing', submissionId: 's1' })])
    expect(late.issues[0]!.message).toContain('still not in SAP 7 days after it was exported')
    expect(malaysiaDaysBetween('2026-12-06T15:59:00Z', '2026-12-06T16:00:00Z')).toBe(1)
  })
})
