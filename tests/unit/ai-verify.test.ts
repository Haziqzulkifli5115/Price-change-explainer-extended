// The verifier (server/ai/verify.ts): a correct answer passes; each kind of wrong answer is caught
// with a problem in plain words.
import { describe, expect, it } from 'vitest'
import { verifyExplanation } from '../../server/ai/verify'
import type { Explanation } from '../../shared/ai'
import { correctAnswer, fixtureInput } from './ai-fixtures'

const input = fixtureInput()
const check = (a: unknown) => verifyExplanation(a, input).problems
const edit = (f: (a: Explanation) => void) => {
  const a = structuredClone(correctAnswer())
  f(a)
  return check(a)
}
const expectProblem = (problems: string[], re: RegExp) => expect(problems.some(p => re.test(p)), problems.join('\n')).toBe(true)

describe('verifier', () => {
  it('passes a correct answer', () => {
    expect(check(correctAnswer())).toEqual([])
  })

  it('gives the AI only the warnings of this comparison (W1, W2)', () => {
    expect(input.warnings.map(w => w.id)).toEqual(['W1', 'W2'])
    expect(JSON.stringify(input)).not.toContain('pending price')
  })

  it('rejects an invented fact id', () => {
    expectProblem(edit(a => a.themes[0]!.fact_ids.push('E99')), /fact id "E99" does not exist/)
    expectProblem(edit(a => a.items.push({ fact_id: 'E42', quote: null, comment: 'Invented.' })), /"E42" does not exist/)
    expectProblem(edit(a => a.unexplained_fact_ids.push('E7')), /"E7" does not exist/)
  })

  it('rejects a quote that is not in the reason', () => {
    expectProblem(edit(a => (a.items[0]!.quote = 'Copper price increase')), /items\[0\] \(E1\): quote "Copper price increase" is not an exact part/)
  })

  it('rejects a paraphrased "quote" and a quote with different case', () => {
    expectProblem(edit(a => (a.items[0]!.quote = 'Resin costs went up')), /not an exact part of the reason_text/)
    expectProblem(edit(a => (a.items[0]!.quote = 'pp resin cost increase')), /not an exact part/)
  })

  it('accepts an exact part of a reason as a quote', () => {
    expect(edit(a => (a.items[0]!.quote = 'resin cost'))).toEqual([])
  })

  it('requires quote null for a blank reason and a computed fact, and a quote when there is a reason', () => {
    expectProblem(edit(a => (a.items[3]!.quote = 'none')), /items\[3\] \(E4\): quote must be null/)
    expectProblem(edit(a => (a.items[2]!.quote = 'rate')), /items\[2\] \(E3\): quote must be null.*computed fact/)
    expectProblem(edit(a => (a.items[0]!.quote = null)), /this fact has a reason, so quote must be/)
  })

  it('rejects a digit in the summary, a theme, a comment or a warning', () => {
    expectProblem(edit(a => (a.summary = 'Resin costs rose by 5% this year.')), /summary contains a digit/)
    expectProblem(edit(a => (a.themes[0]!.explanation = 'Resin up 0.10 MYR.')), /themes\[0\].*explanation contains a digit/)
    expectProblem(edit(a => (a.items[1]!.comment = 'Up since 2026.')), /items\[1\] \(E2\) comment contains a digit/)
    expectProblem(edit(a => (a.warnings[0] = 'W1: changed by -0.05 MYR')), /warnings\[0\] \(W1\) contains a digit/)
  })

  it('rejects a blank reason that is given a theme or is not unexplained', () => {
    expectProblem(edit(a => a.themes[0]!.fact_ids.push('E4')), /E4 has reason_quality blank .* must not be in a reason theme/)
    expectProblem(edit(a => (a.unexplained_fact_ids = ['E2'])), /E4 has reason_quality blank, so it must be in unexplained_fact_ids/)
  })

  it('rejects calling an ok reason or a computed fact unexplained', () => {
    expectProblem(edit(a => a.unexplained_fact_ids.push('E1')), /E1 has a recorded reason/)
    expectProblem(edit(a => a.unexplained_fact_ids.push('E3')), /E3 is a computed fact/)
  })

  it('rejects an answer that leaves out a changed item', () => {
    const problems = edit((a) => {
      a.items = a.items.filter(i => i.fact_id !== 'E5')
      a.themes[2]!.fact_ids = ['E2']
    })
    expectProblem(problems, /changed item 100030 \(line 0030\): facts E5 are in neither items nor unexplained_fact_ids/)
  })

  it('rejects URLs, HTML and over-long text', () => {
    expectProblem(edit(a => (a.summary = 'See www.example.com for details.')), /summary contains a URL/)
    expectProblem(edit(a => (a.items[0]!.comment = 'Resin <b>up</b>')), /contains HTML/)
    expectProblem(edit(a => (a.summary = Array.from({ length: 121 }, () => 'cost').join(' '))), /summary has 121 words; the limit is 120/)
    expectProblem(edit(a => (a.themes[0]!.theme = 'A theme name that is far too long to be a theme')), /theme name is longer than 40/)
  })

  it('requires every data warning, once, by id', () => {
    expectProblem(edit(a => a.warnings.pop()), /these data warnings are not mentioned: W2/)
    expectProblem(edit(a => a.warnings.push('W1: again')), /W1 is mentioned more than once/)
    expectProblem(edit(a => a.warnings.push('W9: unknown')), /W9 is not one of the data warnings/)
    expectProblem(edit(a => (a.warnings[0] = 'The coil changed.')), /must start with a warning id/)
  })

  it('rejects an answer that is not the required JSON', () => {
    expectProblem(check(null), /does not match the required JSON/)
    expectProblem(check({ summary: 'x' }), /does not match the required JSON: themes/)
    expectProblem(check({ ...correctAnswer(), extra: 'field' }), /does not match the required JSON/)
  })
})
