// What the AI is given: the evidence pack (minus what it does not need) and the data warnings.
// PURE. The AI never sees the database, the BOM files, people or the page; only this JSON.
//
// Minimisation on top of the evidence pack's own: a fact's `source` (file / sheet / row, submission
// id, who approved it) is replaced by its type only. The AI writes no sources: the page shows them
// from the evidence pack. So the approver's name never reaches the AI, the log or the provider.
import { createHash } from 'node:crypto'
import type { ComparisonKind } from '../../shared/procurement'
import type { ComputedFact, EvidencePack, SupplierFact } from '../../shared/evidence'
import type { CostingView, DataWarning } from '../../shared/procurement-api'
import type { AiWarning } from '../../shared/ai'
import { canonicalJson } from '../procurement/evidence'

export type AiFact =
  | (Omit<SupplierFact, 'source'> & { source_type: string | null })
  | (Omit<ComputedFact, 'source'> & { source_type: string })

export type AiEvidence = Omit<EvidencePack, 'facts'> & { facts: AiFact[] }

export interface AiInput {
  evidence: AiEvidence
  warnings: AiWarning[]
}

const COSTINGS: Record<ComparisonKind, CostingView['key'][]> = {
  fy2025_to_current: ['fy2025', 'current'],
  current_to_submissions: ['current', 'submissions'],
}

/**
 * The data warnings that belong to this comparison: those about one of its two costings, those
 * about this comparison, and item warnings for the items that changed in it. Ids W1, W2, ... in
 * the panel's order (errors first).
 */
export function comparisonWarnings(warnings: DataWarning[], kind: ComparisonKind, pack: EvidencePack): AiWarning[] {
  const items = new Set(pack.lines.map(l => l.item))
  return warnings
    .filter(w => (w.costing ? COSTINGS[kind].includes(w.costing) : w.comparison ? w.comparison === kind : w.item ? items.has(w.item) : true))
    .map((w, i) => ({ id: `W${i + 1}`, severity: w.severity, message: w.message + (w.source ? ` (source: ${w.source})` : '') }))
}

export function buildAiInput(pack: EvidencePack, warnings: AiWarning[]): AiInput {
  const facts = pack.facts.map(({ source, ...rest }) => ({ ...rest, source_type: source?.type ?? null }) as AiFact)
  return { evidence: { ...pack, facts }, warnings }
}

/** sha256 of the warnings given to the AI (part of the cache key: the answer must mention them). */
export function warningsHash(warnings: AiWarning[]): string {
  return createHash('sha256').update(canonicalJson(warnings)).digest('hex')
}
