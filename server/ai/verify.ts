// The verifier: checks the AI's answer against the evidence before anything is shown. PURE.
// It returns a list of problems in plain words; an EMPTY list means verified. The problems go back
// to the model once ("fix these"); a second failure gives the facts-only fallback.
//
// What it checks (each rule is one block below):
//  1. The answer has the required shape (zod).
//  2. Every fact id it uses exists in the evidence pack.
//  3. Every quote is an EXACT, case-sensitive substring of that fact's reason_text; a fact with no
//     reason (blank, or a computed FX / quantity fact) has quote null; a fact with a reason is quoted.
//  4. Every fact whose reason_quality is blank is in unexplained_fact_ids and in no theme; a fact
//     with an ok reason, or a computed fact, is never called unexplained.
//  5. Every changed line's facts are covered: each fact is in items or in unexplained_fact_ids.
//  6. The AI's own text (summary, themes, explanations, comments, warnings) has no digits (numbers
//     only come from code), no URLs, no HTML, stays within the length limits, and uses no word that
//     only a supplier used (see vocabulary.ts): those words may only appear inside a quote.
//  7. Every data warning is mentioned exactly once ("W1: ...").
import type { AiInput } from './input'
import { ALLOWED_WORDS, stem, words } from './vocabulary'
import { explanationSchema, type Explanation } from '../../shared/ai'

export const LIMITS = {
  summaryWords: 120,
  summaryChars: 1000,
  themes: 10,
  themeChars: 40,
  explanationChars: 300,
  commentChars: 200,
  warningChars: 250,
  quoteChars: 500,
} as const

const DIGIT = /\p{Nd}/u
const URL = /\b(?:https?:\/\/|ftp:\/\/|www\.)|\b[\w-]+\.(?:com|net|org|io|my|cn|co|info|biz|xyz)\b/i
const HTML = /[<>]|&#?\w+;/

export interface VerifyResult {
  explanation: Explanation | null // the parsed answer (also when it has problems)
  problems: string[]
}

export function verifyExplanation(output: unknown, input: AiInput): VerifyResult {
  // 1. Shape.
  const parsed = explanationSchema.strict().safeParse(output)
  if (!parsed.success) {
    return { explanation: null, problems: parsed.error.issues.slice(0, 10).map(i => `the answer does not match the required JSON: ${i.path.join('.') || '(root)'}: ${i.message}`) }
  }
  const ans = parsed.data
  const problems: string[] = []
  const facts = new Map(input.evidence.facts.map(f => [f.id, f]))
  const exists = (id: string, where: string) => {
    if (facts.has(id)) return true
    problems.push(`${where}: fact id "${id}" does not exist in the evidence`)
    return false
  }
  const hasReason = (id: string) => {
    const f = facts.get(id)!
    return 'reason_text' in f && f.reason_quality !== 'blank' && f.reason_text !== null && f.reason_text.trim() !== ''
  }

  // Supplier words: in some remark, but neither an allowed word nor a name already in the evidence.
  const trusted = new Set(ALLOWED_WORDS)
  const ev = input.evidence
  for (const t of [ev.product.description, ev.comparison.label, ev.comparison.old.name, ev.comparison.new.name, ...ev.lines.map(l => l.item_description)]) {
    for (const w of words(t ?? '')) trusted.add(w)
  }
  for (const f of ev.facts) {
    for (const t of [f.item_description, 'supplier_name' in f ? f.supplier_name : null, f.currency]) for (const w of words(t ?? '')) trusted.add(w)
  }
  const supplierWords = new Map<string, string>() // stem -> as written
  for (const f of ev.facts) {
    if (!('reason_text' in f) || !f.reason_text) continue
    for (const raw of f.reason_text.match(/\p{L}+/gu) ?? []) {
      const s = stem(raw)
      if (s.length >= 3 && !trusted.has(s) && !supplierWords.has(s)) supplierWords.set(s, raw)
    }
  }

  // 6. The AI's own text.
  const text = (where: string, value: string, maxChars: number, required = true) => {
    if (required && value.trim() === '') problems.push(`${where} is empty`)
    if (value.length > maxChars) problems.push(`${where} is longer than ${maxChars} characters`)
    if (DIGIT.test(value)) problems.push(`${where} contains a digit; write no numbers, the app shows them from the facts`)
    if (value.includes('%')) problems.push(`${where} contains "%"; write no numbers or percentages`)
    if (URL.test(value)) problems.push(`${where} contains a URL or web address`)
    if (HTML.test(value)) problems.push(`${where} contains HTML or angle brackets`)
    const used = [...new Set(words(value).filter(w => supplierWords.has(w)))]
    if (used.length > 0) {
      problems.push(`${where} uses ${used.map(w => `"${supplierWords.get(w)}"`).join(', ')}, found only in supplier text: a supplier's words may only appear inside that fact's quote`)
    }
  }

  const summaryWords = ans.summary.trim().split(/\s+/).filter(Boolean).length
  if (summaryWords > LIMITS.summaryWords) problems.push(`summary has ${summaryWords} words; the limit is ${LIMITS.summaryWords}`)
  text('summary', ans.summary, LIMITS.summaryChars)

  if (ans.themes.length > LIMITS.themes) problems.push(`there are ${ans.themes.length} themes; the limit is ${LIMITS.themes}`)
  const inTheme = new Set<string>()
  ans.themes.forEach((t, i) => {
    const where = `themes[${i}] "${t.theme.slice(0, 40)}"`
    text(`${where} theme name`, t.theme, LIMITS.themeChars)
    text(`${where} explanation`, t.explanation, LIMITS.explanationChars)
    if (t.fact_ids.length === 0) problems.push(`${where} lists no fact ids`)
    // A theme named "No reason recorded" may group the facts without a reason; it gives them no reason.
    const noReasonTheme = /\bno (recorded )?reasons?\b|\bunexplained\b|\bwithout (a )?reasons?\b|\bmissing reasons?\b|\bnot (recorded|given)\b|\bblank\b/i.test(t.theme)
    for (const id of t.fact_ids) if (exists(id, where) && !noReasonTheme) inTheme.add(id)
  })

  // 2 + 3. Items and quotes.
  const inItems = new Set<string>()
  ans.items.forEach((it, i) => {
    const where = `items[${i}] (${it.fact_id})`
    text(`${where} comment`, it.comment, LIMITS.commentChars)
    if (!exists(it.fact_id, where)) return
    if (inItems.has(it.fact_id)) problems.push(`${where}: fact ${it.fact_id} appears more than once in items`)
    inItems.add(it.fact_id)
    const f = facts.get(it.fact_id)!
    if (!hasReason(it.fact_id)) {
      if (it.quote !== null) problems.push(`${where}: quote must be null, because this fact has no recorded reason (${'reason_text' in f ? 'reason_quality blank' : 'a computed fact'})`)
      return
    }
    const reason = (f as { reason_text: string }).reason_text
    if (it.quote === null || it.quote.trim() === '') problems.push(`${where}: this fact has a reason, so quote must be the supplier's exact words from its reason_text`)
    else if (it.quote.length > LIMITS.quoteChars) problems.push(`${where}: quote is longer than ${LIMITS.quoteChars} characters`)
    else if (!reason.includes(it.quote)) problems.push(`${where}: quote "${it.quote.slice(0, 80)}" is not an exact part of the reason_text (copy the characters exactly, same case)`)
  })

  // 4. Unexplained facts.
  const unexplained = new Set<string>()
  for (const id of ans.unexplained_fact_ids) {
    if (!exists(id, 'unexplained_fact_ids')) continue
    if (unexplained.has(id)) problems.push(`unexplained_fact_ids lists ${id} more than once`)
    unexplained.add(id)
    const f = facts.get(id)!
    if (!('reason_quality' in f)) problems.push(`unexplained_fact_ids: ${id} is a computed fact (${f.kind}); it explains itself and is never unexplained`)
    else if (f.reason_quality === 'ok') problems.push(`unexplained_fact_ids: ${id} has a recorded reason (reason_quality ok); it is not unexplained`)
  }
  for (const f of ev.facts) {
    if (!('reason_quality' in f) || f.reason_quality !== 'blank') continue
    if (!unexplained.has(f.id)) problems.push(`${f.id} has reason_quality blank, so it must be in unexplained_fact_ids`)
    if (inTheme.has(f.id)) problems.push(`${f.id} has reason_quality blank (no reason recorded), so it must not be in a reason theme (only in one named \"No reason recorded\")`)
  }

  // 5. Coverage of every changed line.
  for (const l of ev.lines) {
    const missing = l.fact_ids.filter(id => !inItems.has(id) && !unexplained.has(id))
    if (missing.length > 0) problems.push(`changed item ${l.item} (line ${l.line}): facts ${missing.join(', ')} are in neither items nor unexplained_fact_ids`)
  }

  // 7. Warnings: each one exactly once, "W<n>: words".
  const known = new Set(input.warnings.map(w => w.id))
  const seen = new Set<string>()
  ans.warnings.forEach((w, i) => {
    const m = /^\s*(W\d+)\s*:\s*([\s\S]*)$/.exec(w)
    if (!m) {
      problems.push(`warnings[${i}] must start with a warning id and a colon, e.g. "W1: ..."`)
      return
    }
    const id = m[1]!
    if (!known.has(id)) problems.push(`warnings[${i}]: ${id} is not one of the data warnings`)
    else if (seen.has(id)) problems.push(`warnings[${i}]: ${id} is mentioned more than once`)
    seen.add(id)
    text(`warnings[${i}] (${id})`, m[2]!, LIMITS.warningChars)
  })
  const notMentioned = input.warnings.filter(w => !seen.has(w.id)).map(w => w.id)
  if (notMentioned.length > 0) problems.push(`these data warnings are not mentioned: ${notMentioned.join(', ')}`)

  return { explanation: ans, problems }
}
