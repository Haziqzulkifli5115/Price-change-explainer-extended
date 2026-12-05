// Maps the supplier names typed in the Excel files to SAP vendor numbers (LFA1.LIFNR).
//
// The Excel files have no supplier codes, and names come in long, short and truncated forms
// ("HARMONI INDUSTRIAL SDN BHD", "Harmoni Industrial", "Ho Chi"). The first word of every
// SAP vendor name is unique, so the first word (upper case) identifies the vendor.
// As a safety check, when the Excel name has a second word, it must be the start of the
// vendor's second word ("Ho Chi" -> HO CHI MINH ...), so an unrelated company that happens
// to share a first word is not matched by mistake.
// A name that does not match returns null: the row is kept and flagged as an unknown supplier.

export interface VendorName { lifnr: string, name: string }

function words(name: string): string[] {
  return name.toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim().split(' ').filter(Boolean)
}

export function buildSupplierMatcher(vendors: VendorName[]): (rawName: string) => string | null {
  const byFirstWord = new Map<string, VendorName[]>()
  for (const v of vendors) {
    const first = words(v.name)[0]
    if (!first) continue
    byFirstWord.set(first, [...(byFirstWord.get(first) ?? []), v])
  }

  return (rawName: string) => {
    const w = words(rawName)
    if (w.length === 0) return null
    const candidates = (byFirstWord.get(w[0]!) ?? []).filter((v) => {
      if (w.length < 2) return true
      const second = words(v.name)[1]
      return second !== undefined && second.startsWith(w[1]!)
    })
    // Zero matches: unknown. Two or more: ambiguous, treated as unknown rather than guessed.
    return candidates.length === 1 ? candidates[0]!.lifnr : null
  }
}
