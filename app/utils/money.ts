// Display helpers for decimal text from the API (never parsed into floats for arithmetic).

/** "3.5791" -> "+3.58" (2 decimals, half-up), "-0.0633" -> "-0.06". Display only. */
export function signed(value: string | null | undefined, decimals = 2): string {
  if (value === null || value === undefined || value === '') return '—'
  const rounded = roundText(value, decimals)
  return /^-/.test(rounded) ? rounded : rounded === zero(decimals) ? rounded : `+${rounded}`
}

/** Fixed decimals without a sign: "61.6005" -> "61.60". */
export function fixed(value: string | null | undefined, decimals = 2): string {
  if (value === null || value === undefined || value === '') return '—'
  return roundText(value, decimals)
}

/** "0.061700" (a share) -> "+6.17%". */
export function sharePct(share: string | null | undefined): string {
  if (share === null || share === undefined) return '—'
  return `${signed(shiftDecimal(share, 2), 1)}%`
}

const zero = (d: number) => (d === 0 ? '0' : `0.${'0'.repeat(d)}`)

/** Half-up rounding on the decimal TEXT, so no binary floating point is involved. */
function roundText(value: string, decimals: number): string {
  const neg = value.trim().startsWith('-')
  const [int = '0', frac = ''] = value.trim().replace(/^[-+]/, '').split('.')
  const digits = (int + frac.padEnd(decimals + 1, '0').slice(0, decimals + 1)).replace(/^0+(?=\d)/, '')
  let n = BigInt(digits) // value x 10^(decimals+1), truncated
  n = (n + 5n) / 10n // half-up on the next digit
  const s = n.toString().padStart(decimals + 1, '0')
  const out = decimals === 0 ? s : `${s.slice(0, -decimals)}.${s.slice(-decimals)}`
  return neg && n !== 0n ? `-${out}` : out
}

/** Multiplies decimal text by 10^places without floats ("0.0617" , 2 -> "6.17"). */
function shiftDecimal(value: string, places: number): string {
  const neg = value.trim().startsWith('-')
  const [int = '0', frac = ''] = value.trim().replace(/^[-+]/, '').split('.')
  const f = frac.padEnd(places, '0')
  const whole = (int + f.slice(0, places)).replace(/^0+(?=\d)/, '')
  const rest = f.slice(places)
  return `${neg ? '-' : ''}${whole}${rest ? `.${rest}` : ''}`
}
