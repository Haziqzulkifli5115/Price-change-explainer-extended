import { describe, expect, it } from 'vitest'
import ExcelJS from 'exceljs'
import { parseSapList, parsePriceConditionsExport } from '../../server/import/sap-list'
import { parseTcurr } from '../../server/import/se16'
import { buildSupplierMatcher } from '../../server/import/supplier-map'
import { classifyRemark, remarkContradiction } from '../../server/import/remark'
import { detectLayout, parsePriceList } from '../../server/import/price-list'

describe('SAP list parsing', () => {
  const text = [
    'Info record price conditions - list by vendor;;;;;;;;;;',
    'Purchasing org: 1000   Condition type: PB00;;;;;;;;;;',
    'Run date: 01.12.2026  08:15:42   Page 1;;;;;;;;;;',
    ';;;;;;;;;;',
    'Vendor;Vendor name;Material;Material description;Net price;Crcy;Per;UoM;Valid from;Valid to;Chg %',
    '------;-----------;--------;--------------------;---------;----;---;---;----------;--------;-----',
    '0000100001;MAJU TRADING SDN BHD   ;000000000000100019;MESH FILTER ;1,40;MYR;1;EA;01.01.2026;31.12.9999;3,45-',
    '*;;;Vendor 0000100001:;1;;;;;;',
    '',
    'Info record price conditions - list by vendor;;;;;;;;;;',
    'Run date: 01.12.2026  08:15:42   Page 2;;;;;;;;;;',
    'Vendor;Vendor name;Material;Material description;Net price;Crcy;Per;UoM;Valid from;Valid to;Chg %',
    '------;-----------;--------;--------------------;---------;----;---;---;----------;--------;-----',
    '0000100005;UTAMA COMPONENTS SDN BHD;000000000000100025;LED INDICATOR RED;169,04;MYR;1.000;EA;01.10.2025;31.12.9999;3,62',
  ].join('\r\n')

  it('skips repeated page headers, underlines and * lines and keeps the real line numbers', () => {
    const list = parseSapList(text, ['Vendor', 'Material'])
    expect(list.rows.map(r => r.line)).toEqual([7, 14])
    expect(list.summaries).toHaveLength(1)
    expect(list.runDate).toBe('2026-12-01')
  })
  it('converts codes and numbers in price conditions', () => {
    const [a, b] = parsePriceConditionsExport(text)
    expect(a).toMatchObject({ vendor: '0000100001', material: '100019', currency: 'MYR', priceUnit: 1, validTo: '9999-12-31' })
    expect(a!.netPrice.toFixed()).toBe('1.4')
    expect(b!.priceUnit).toBe(1000)
  })
})

describe('SE16 TCURR', () => {
  it('reads the header on line 4 and converts inverted dates and factors', () => {
    const tcurr = 'Table:   TCURR\r\nNumber of entries selected:   1\r\n\r\nKURST\tFCURR\tTCURR\tGDATU\tUKURS\tFFACT\tTFACT\r\nM\tUSD\tMYR\t79738998\t4.28\t1\t1\r\n'
    const [r] = parseTcurr(tcurr)
    expect(r).toMatchObject({ from: 'USD', to: 'MYR', validFrom: '2026-10-01', line: 5 })
    expect(r!.rate.toFixed()).toBe('4.28')
  })
})

describe('supplier mapping by first word', () => {
  const match = buildSupplierMatcher([
    { lifnr: '0000100006', name: 'HARMONI INDUSTRIAL SDN BHD' },
    { lifnr: '0000100018', name: 'HO CHI MINH HARDWARE JSC' },
    { lifnr: '0000100016', name: 'TEXAS POLYMER RESINS INC' },
  ])
  it('maps full, short and truncated names', () => {
    expect(match('HARMONI INDUSTRIAL SDN BHD')).toBe('0000100006')
    expect(match('Harmoni Industrial')).toBe('0000100006')
    expect(match('Texas Polymer')).toBe('0000100016')
    expect(match('Ho Chi')).toBe('0000100018')
  })
  it('returns null for a supplier SAP does not know', () => {
    expect(match('Kedah Metalcraft')).toBeNull()
    expect(match('BANGKOK ALLIED COMPONENTS CO LTD')).toBeNull()
  })
  it('does not match a different company that shares only the first word', () => {
    expect(match('Harmoni Plastics Sdn Bhd')).toBeNull()
  })
})

describe('remark classification', () => {
  it('blank: empty, null or "-"', () => {
    expect(classifyRemark(null)).toBe('blank')
    expect(classifyRemark('')).toBe('blank')
    expect(classifyRemark('-')).toBe('blank')
    expect(classifyRemark('- ?')).toBe('blank')
  })
  it('vague: generic phrases, any case', () => {
    expect(classifyRemark('price up')).toBe('vague')
    expect(classifyRemark('TBC')).toBe('vague')
    expect(classifyRemark('General cost increase')).toBe('vague')
    expect(classifyRemark('see email')).toBe('vague')
  })
  it('doubtful: ends with "?"', () => {
    expect(classifyRemark('Aluminium price increase ?')).toBe('doubtful')
  })
  it('ok: a real reason, including Malay and typos', () => {
    expect(classifyRemark('gaji min naik, labour cost up')).toBe('ok')
    expect(classifyRemark('Copper csot surge, cannot hold price')).toBe('ok')
  })
  it('flags remarks that contradict the change', () => {
    expect(remarkContradiction('Volume discount', 'up')).toMatch(/lower price/)
    expect(remarkContradiction('unchanged', 'up')).toMatch(/no change/)
    expect(remarkContradiction('Same as last year', 'down')).toMatch(/no change/)
    expect(remarkContradiction('Metal raw material cost increase', 'down')).toMatch(/higher price/)
    expect(remarkContradiction('Aluminium price increase', 'up')).toBeNull()
    expect(remarkContradiction('Copper cost surge, cannot hold price', 'up')).toBeNull()
    expect(remarkContradiction('hold price', 'up')).toMatch(/no change/)
    expect(remarkContradiction('unchanged', 'unchanged')).toBeNull()
  })
})

// Builds a small in-memory workbook like the real price lists (no files needed).
function sheet(rows: (string | number | Date | null)[][], merges: string[] = [], yellowRow?: number) {
  const wb = new ExcelJS.Workbook()
  const ws = wb.addWorksheet('prices')
  rows.forEach(r => ws.addRow(r))
  merges.forEach(m => ws.mergeCells(m))
  if (yellowRow) ws.getRow(yellowRow).getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF2CC' } }
  return { wb, ws }
}

describe('price list layout detection and parsing', () => {
  it('detects layout A', () => {
    const { ws } = sheet([['Price history: X'], ['Material 100001'], [], ['Date', 'Supplier', 'Cur', 'Price', 'Why']])
    expect(detectLayout(ws)).toMatchObject({ layout: 'A', headerRow: 4 })
  })
  it('detects layout B', () => {
    const { ws } = sheet([['ITEM PRICE LIST'], [], [], [], [], ['Eff. Date', 'Supplier Name', 'Origin', 'CCY', 'UOM Qty', 'Unit Price', 'chg %', 'Supplier remarks', 'Recv']])
    expect(detectLayout(ws)).toMatchObject({ layout: 'B', headerRow: 6 })
  })
  it('detects layout C', () => {
    const { ws } = sheet([['MASTER PRICE LIST'], [], [], [], ['Supplier', 'Local/OS', 'Effective', 'Cur', 'Per', 'Old Price', 'New Price', '%', 'Reason (supplier)', 'Date rec\'d']])
    expect(detectLayout(ws)).toMatchObject({ layout: 'C', headerRow: 5 })
  })
  it('detects layout D', () => {
    const { ws } = sheet([['100008 FAN BLADE'], [], ['No.', 'Date', 'Vendor', 'Curr', 'Before', 'After', 'Chg', 'Remarks']])
    expect(detectLayout(ws)).toMatchObject({ layout: 'D', headerRow: 3 })
  })
  it('returns null when no known header is present', () => {
    const { ws } = sheet([['a', 'b', 'c']])
    expect(detectLayout(ws)).toBeNull()
  })

  it('layout C: fills merged supplier down, reads "pc", prefixed prices, yellow rows and keeps remarks exact', () => {
    const { wb } = sheet([
      ['MASTER PRICE LIST'],
      ['Item Code', '100024'],
      [],
      [],
      ['Supplier', 'Local/OS', 'Effective', 'Cur', 'Per', 'Old Price', 'New Price', '%', 'Reason (supplier)', 'Date rec\'d'],
      ['JAYA ENTERPRISE SDN BHD', 'Local (fixed)', new Date(Date.UTC(2026, 0, 1)), 'MYR', 'pc', 1.03, 1.08, 0.048, 'General cost increase ', null],
      [null, null, '01-Jan-27', 'MYR', 1, 1.08, 'MYR 1.15', 0.065, null, '26-Nov-26'],
      [null, null, '01/01/2027', 'MYR', 1, 1.15, null, null, 'TBC', null],
    ], ['A6:A8', 'B6:B8'], 8)
    const out = parsePriceList(wb, 'price_lists/PriceList_100024_X.xlsx', '100024')
    expect(out.layout).toBe('C')
    expect(out.rows).toHaveLength(3)
    const [r1, r2, r3] = out.rows
    expect(r1).toMatchObject({ supplierNameRaw: 'JAYA ENTERPRISE SDN BHD', isFixedSupplier: true, effectiveDate: '2026-01-01', priceUnit: 1, sourceRow: 6, remarkRaw: 'General cost increase ' })
    expect(r2).toMatchObject({ supplierNameRaw: 'JAYA ENTERPRISE SDN BHD', effectiveDate: '2027-01-01', receivedDate: '2026-11-26', sourceRow: 7 })
    expect(r2!.price!.toFixed()).toBe('1.15')
    expect(r3).toMatchObject({ isPendingReply: true, price: null, effectiveDate: '2027-01-01', remarkRaw: 'TBC' })
    expect(out.issues).toHaveLength(0)
  })

  it('layout B: skips year separators and blank rows', () => {
    const { wb } = sheet([
      ['ITEM PRICE LIST (all suppliers)'], [], ['Part No:', null, 100015], ['Part Name:', null, 'BRASS TERMINAL'], [],
      ['Eff. Date', 'Supplier Name', 'Origin', 'CCY', 'UOM Qty', 'Unit Price', 'chg %', 'Supplier remarks', 'Recv'],
      ['--- 2024 ---'],
      [new Date(Date.UTC(2024, 0, 1)), 'Bintang Supplies', 'Local', 'MYR', 100, 43.85],
      [],
      ['01-Jan-24', 'SEOUL MICRO DEVICES CO LTD', 'Overseas', 'USD', 100, 9.06],
    ])
    const out = parsePriceList(wb, 'price_lists/PriceList_100015_X.xlsx', '100015')
    expect(out.rows.map(r => r.sourceRow)).toEqual([8, 10])
    expect(out.rows.map(r => r.priceUnit)).toEqual([100, 100])
  })
})
