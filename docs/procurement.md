# Procurement page: three costings, comparisons and the evidence pack

`/procurement` lists the products; `/procurement/[code]` explains one product's cost change. **Every
number on these pages comes from code.** The AI explanation below the comparison is given only the
evidence pack described here (minus sources) and is checked before it is shown: [ai.md](ai.md).

Code: `server/procurement/` (pure functions + one thin loader), `shared/procurement*.ts`,
`shared/evidence.ts`. Rules of the costing engine: [data-notes.md](data-notes.md) section 3.

## Three costings per product (`costings.ts`)

| Costing | BOM | Date | Prices | FX | Checked against |
| --- | --- | --- | --- | --- | --- |
| **FY2025** | old BOM file's lines | its costing date, 31.12.2025 | SAP conditions valid that day | latest TCURR on or before: 01.10.2025 | `old_bom_headers.total_material_cost` and every line's unit / ext. cost |
| **Current SAP** | today's BOM | SAP's costing date, 01.12.2026 | SAP conditions | 01.10.2026 | `sap_costed_totals` and every `sap_costed_lines` row |
| **With approved submissions** | today's BOM | chosen date (default: today, Malaysia) | per vendor, the price in force that day (`latestPrice`): an approved submission effective by then replaces SAP's | latest TCURR on or before the date | (nothing to check against) |

- A failed reproduction check is shown as a **red warning** on the card and in "Data warnings", never
  hidden. A costing that cannot be calculated (e.g. no rate) is shown as an error.
- **FX note:** when the newest rate used is 3 months or more older than the date (a new quarterly rate
  would be due), the card says e.g. **"FX 01.10.2026 used, no newer rate available"** (01.01.2027).
- **What-if "include pending submissions":** pending prices are then treated as approved *now* (so on
  the same date they beat an approved one). Everywhere they show they are labelled **Not approved**.
  Off by default; the API only reads pending submissions when `includePending=true`.

## Comparisons (`server/costing/compare.ts`)

1. **FY2025 → Current SAP**: why the price went up this year.
2. **Current SAP → With approved submissions**: what the new submissions change.

For each line: old/new unit cost, delta, contribution (= new value − old value), share of the total
change, direction, and the split into per-supplier **price effects**, the **FX effect**, supplier
added/removed (**mix**), **BOM quantity** and SAP **rounding**. Each effect is rounded to 6 decimals
and rounding is the remainder, so the parts add up **exactly** to the line, and the lines exactly to
the total (tested on every sample product).

## The evidence pack (`evidence.ts`)

For one product and one comparison: the facts that explain the change, as plain JSON
(`shared/evidence.ts`), with ids **E1, E2, ...** in a fixed order (line position, then supplier, then
date) and an **`evidence_hash`** = sha256 of the canonical JSON (keys sorted at every level). Same
input, same ids, same hash.

| Fact | One per | Contents | Source |
| --- | --- | --- | --- |
| `supplier_price_change` | price **step** of a supplier on a changed line | item, description, supplier, old → new price, currency, per, effective date, MYR effect on the product, `reason_text`, `reason_quality`, flags | FY2025 → current: the price-list row (file, sheet, row) where that price starts. Current → submissions: the submission (id, supplier, submitted date, effective date, approved by) |
| `supplier_added` / `supplier_removed` | vendor that joined / left a line | same fields | same |
| `fx` | currency on a changed line | old / new rate and dates, MYR effect | `SE16_TCURR.txt`, type M (**computed**, not a supplier's reason) |
| `bom_quantity` | quantity change | old / new qty, MYR effect | the BOMs (computed) |

- **Price steps.** A supplier that changed twice in the period (e.g. 01.01.2026 and 01.09.2026) gives
  two facts, each with the remark of its own row. Step effect = new qty × (new price/per − old
  price/per) × old rate / number of suppliers; the last step takes the remainder, so the steps add up
  exactly to the supplier's price effect.
- **Exact sums:** for every line, Σ facts' `myr_effect` + `rounding_effect` = `contribution`.
- **`reason_text` is the supplier's EXACT words** (price-list cell or submission reason), unedited,
  `null` when blank. It is untrusted data: kept in its own string field, never joined into
  instructions.
- **`reason_quality`**: ok / blank / vague / doubtful (`shared/remarks.ts`, the import's labels).
- **Flags** per fact: `remark_contradicts_change` (e.g. "Volume discount" on an increase),
  `excel_sap_mismatch` (the import found the Excel and SAP prices disagree for this vendor and item in
  the period), `pending_reply` (a yellow "no reply yet" row for this vendor and item), `unknown_supplier`,
  `conflicting_remarks` (different suppliers of the item moved in opposite directions overall),
  `two_changes_in_one_year`.
- **Unexplained:** a line is marked `explained: false` by code when none of its supplier facts has an
  ok reason (blank, vague and doubtful do not count). A line moved only by FX or quantity is explained
  by those computed facts.
- **Data minimisation:** no user ids, no emails, no contact details; only the fields above. The only
  person named is the approving item manager (display name). A test scans the JSON.

## Data warnings panel

Failed reproduction checks and costing errors (red), then: Excel/SAP mismatches and unknown-supplier
quotes for the product's items (from the import), remarks that contradict the change, unexplained
lines, pending prices included in the what-if, conflicting suppliers, several changes in one year,
yellow rows waiting for a reply, and the FX note. Each names its source row where there is one.
Each warning also says which costing (`costing`) or comparison (`comparison`) it is about, so the AI
is given only the warnings of the comparison it explains.

## API (procurement; admin and item_manager may read)

| Route | Returns |
| --- | --- |
| `GET /api/procurement/products` | code, description, FY2025, current, change, change %, checks passed; largest % first |
| `GET /api/procurement/products/:code/comparison?date=&includePending=` | the three costings, both comparisons with their evidence packs and hashes, unchanged lines, warnings |
| `GET /api/procurement/products/:code/comparison.csv?comparison=&date=&includePending=` | the comparison as CSV (total, lines, facts) |

The code must be 6 digits and exist (400 / 404); `date` is a real date between 2024-01-01 and
2030-12-31; `includePending` is `true` or `false` (zod, `shared/procurement.ts`). Request bodies on
every `/api/` route are limited to 16 KB. A supplier gets 403.

**CSV:** comma separated, dot decimals, UTF-8 with a byte-order mark, CRLF. Text cells go through
`csvCell`: a cell starting with `=`, `+`, `-`, `@`, tab or CR gets a leading apostrophe, so a remark
like `=HYPERLINK(...)` is shown as text by Excel instead of being run.

## Speed: cache per import run

The legacy data (BOMs, conditions, rates, price lists, import issues) only changes with an import, so
`loadLegacyData` reads it once and keeps it in memory together with the FY2025 and current costings.
Each request asks one small question, "which is the latest successful import run?"; when the answer
changes, the cache is dropped and reloaded (this also works when the import ran in another process).
Submissions are read fresh on every request. A product page answers in well under 100 ms after the
first load.
