// "Download as CSV" for one comparison: a total row, one row per changed line, one row per fact.
// PURE. Comma separated, dot decimals, CRLF, UTF-8 with a byte-order mark (Excel shows the text
// correctly). Every text cell goes through csvCell: a supplier remark starting with = + - @ is
// written with a leading apostrophe, so Excel shows it as text instead of running it as a formula.
// Numbers are written as they come from code (never through csvCell, so "-0.0234" stays a number).
import { csvCell } from '../pricing/sap-export'
import { formatDate } from '../../shared/time'
import { FACT_FLAG_LABELS, REASON_QUALITY_LABELS } from '../../shared/procurement'
import { factSourceText as sourceText, isSupplierFact, type EvidencePack, type Fact } from '../../shared/evidence'

const BOM = String.fromCharCode(0xFEFF)

export const PROCUREMENT_CSV_HEADER = [
  'Row type', 'Fact ID', 'Line', 'Item', 'Description', 'Supplier', 'Old', 'New', 'Currency', 'Per',
  'Effective date', 'MYR effect', 'Share of change %', 'Direction', 'Explained', 'Reason (supplier, original words)',
  'Reason quality', 'Source', 'Flags',
]

function factRow(f: Fact): string[] {
  const t = (v: string | null | undefined) => csvCell(v ?? '')
  if (!isSupplierFact(f)) {
    return [
      f.kind === 'fx' ? 'FX effect' : 'BOM quantity', f.id, t(f.line), t(f.item), t(f.item_description), '',
      f.kind === 'fx' ? f.old_rate ?? '' : f.old_qty ?? '', f.kind === 'fx' ? f.new_rate ?? '' : f.new_qty ?? '',
      t(f.currency), '', '', f.myr_effect, '', '', '', '', 'computed', t(sourceText(f.source)), '',
    ]
  }
  return [
    f.kind === 'supplier_price_change' ? 'Supplier price change' : f.kind === 'supplier_added' ? 'Supplier added' : 'Supplier removed',
    f.id, t(f.line), t(f.item), t(f.item_description), csvCell(f.supplier_name, true),
    f.old_price ?? '', f.new_price ?? '', t(f.currency), f.per === null ? '' : String(f.per),
    f.effective_date ? formatDate(f.effective_date) : '', f.myr_effect, '', f.direction, '',
    csvCell(f.reason_text ?? '', true), t(REASON_QUALITY_LABELS[f.reason_quality] + (f.not_approved ? ' (NOT APPROVED)' : '')),
    csvCell(sourceText(f.source), true), t(f.flags.map(x => FACT_FLAG_LABELS[x]).join('; ')),
  ]
}

export function buildComparisonCsv(pack: EvidencePack): string {
  const c = pack.comparison
  const pct = (share: string | null) => (share === null ? '' : (Number(share) * 100).toFixed(2))
  const rows: string[][] = [PROCUREMENT_CSV_HEADER.map(h => csvCell(h))]
  rows.push([
    'Total', '', '', csvCell(pack.product.code), csvCell(`${pack.product.description ?? ''}: ${c.label}`, true), '',
    c.old.material_cost, c.new.material_cost, 'MYR', '', `${formatDate(c.old.costing_date)} -> ${formatDate(c.new.costing_date)}`,
    c.total_change, '100.00', '', '', '', '', '', c.includes_not_approved ? 'Includes prices NOT approved (what-if)' : '',
  ])
  for (const l of pack.lines) {
    rows.push([
      'Line', '', csvCell(l.line), csvCell(l.item), csvCell(l.item_description ?? ''), '',
      l.old_unit_cost ?? '', l.new_unit_cost ?? '', 'MYR', '1', '', l.contribution, pct(l.share), l.direction,
      l.explained ? 'yes' : 'NO (unexplained)', '', '', csvCell(l.fact_ids.join(' ')), '',
    ])
    for (const f of pack.facts.filter(x => x.line === l.line)) rows.push(factRow(f))
  }
  return `${BOM}${rows.map(r => r.join(',')).join('\r\n')}\r\n`
}

export function comparisonCsvFileName(product: string, kind: string, date: string): string {
  return `cost_change_${product}_${kind}_${date}.csv`
}
