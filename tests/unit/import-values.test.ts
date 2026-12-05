import { describe, expect, it } from 'vitest'
import Decimal from 'decimal.js'
import {
  gdatuToDate,
  parseExcelDate,
  parseExcelPrice,
  parsePriceUnit,
  parseSapDate,
  parseSapNumber,
  round2,
  toLifnr10,
  toMatnr6,
} from '../../server/import/values'

describe('SAP number parsing', () => {
  it('reads a dot as thousands separator: "1.000" = 1000', () => {
    expect(parseSapNumber('1.000').toFixed()).toBe('1000')
  })
  it('reads a comma as decimal separator: "61,6005" = 61.6005, "1,000" = 1', () => {
    expect(parseSapNumber('61,6005').toFixed()).toBe('61.6005')
    expect(parseSapNumber('1,000').toFixed()).toBe('1')
    expect(parseSapNumber('12,000').toFixed()).toBe('12')
  })
  it('reads a trailing minus: "3,45-" = -3.45', () => {
    expect(parseSapNumber('3,45-').toFixed()).toBe('-3.45')
  })
  it('keeps exact decimals (no float rounding)', () => {
    expect(parseSapNumber('0,70012').plus(parseSapNumber('0,1')).toFixed()).toBe('0.80012')
  })
  it('rejects text that is not a number', () => {
    expect(() => parseSapNumber('abc')).toThrow()
    expect(() => parseSapNumber('1,2,3')).toThrow()
  })
})

describe('codes', () => {
  it('strips 18-digit material numbers to 6 digits', () => {
    expect(toMatnr6('000000000000100005')).toBe('100005')
    expect(toMatnr6('100005')).toBe('100005')
  })
  it('keeps vendor numbers as 10-digit text', () => {
    expect(toLifnr10('0000100001')).toBe('0000100001')
  })
})

describe('dates', () => {
  it('converts TCURR inverted dates: 99999999 - GDATU', () => {
    expect(gdatuToDate('79738998')).toBe('2026-10-01')
    expect(gdatuToDate('79759898')).toBe('2024-01-01')
    expect(gdatuToDate('79749898')).toBe('2025-01-01')
  })
  it('reads SAP dd.mm.yyyy', () => {
    expect(parseSapDate('31.12.9999')).toBe('9999-12-31')
  })
  it('reads all 3 Excel date forms, day first', () => {
    expect(parseExcelDate(new Date(Date.UTC(2026, 0, 1)))).toBe('2026-01-01') // real Excel date
    expect(parseExcelDate('01/10/2025')).toBe('2025-10-01') // dd/mm/yyyy: 1 October, not 10 January
    expect(parseExcelDate('01-Jan-27')).toBe('2027-01-01') // dd-Mon-yy
    expect(parseExcelDate('18-Nov-26')).toBe('2026-11-18')
  })
  it('returns null for non-dates and impossible dates', () => {
    expect(parseExcelDate('TBC')).toBeNull()
    expect(parseExcelDate('31/02/2026')).toBeNull()
    expect(parseExcelDate(null)).toBeNull()
  })
})

describe('Excel prices and price units', () => {
  it('reads plain numbers exactly', () => {
    expect(parseExcelPrice(0.5602)?.value.toFixed()).toBe('0.5602')
  })
  it('strips a currency prefix and remembers it', () => {
    expect(parseExcelPrice('MYR 1.15')).toEqual({ value: new Decimal('1.15'), prefixCurrency: 'MYR' })
    expect(parseExcelPrice('CNY 3.74')?.prefixCurrency).toBe('CNY')
    expect(parseExcelPrice('EUR 0.193')?.value.toFixed()).toBe('0.193')
    expect(parseExcelPrice('USD 0.5602')?.value.toFixed()).toBe('0.5602')
  })
  it('returns null for text that is not a price', () => {
    expect(parseExcelPrice('TBC')).toBeNull()
  })
  it('"pc" means a price per 1 unit', () => {
    expect(parsePriceUnit('pc')).toBe(1)
    expect(parsePriceUnit(1000)).toBe(1000)
    expect(parsePriceUnit(100)).toBe(100)
    expect(parsePriceUnit(7)).toBeNull()
  })
  it('rounds half-up to 2 decimals like the SAP export', () => {
    expect(round2(new Decimal('0.1268')).toFixed(2)).toBe('0.13')
    expect(round2(new Decimal('0.125')).toFixed(2)).toBe('0.13')
  })
})
