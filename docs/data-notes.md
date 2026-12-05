# Data notes: legacy exports and company files

How the legacy files are laid out, what is messy in them, how they link together, and how SAP costs a BOM.
Everything here was found by reading the files read-only (`LEGACY\exports`, `LEGACY\company_files`).
No database was touched.

Snapshot: exports run on **01.12.2026 08:15:42**, plant 1000, costing date **01.12.2026**.

---

## 1. File inventory

### 1.1 `exports/` (SAP downloads)

All six are ASCII text with CRLF line endings.

| File | Format | Rows | What it is |
| --- | --- | --- | --- |
| `SAP_EXPORT_BOM.csv` | `;`-separated SAP list | 214 component lines, 12 products | Current BOM (CS03 without prices) |
| `SAP_EXPORT_COSTED_BOM.csv` | `;`-separated SAP list | 214 component lines + 12 product totals | Current costed BOM: unit cost and value in MYR |
| `SAP_EXPORT_PRICE_CONDITIONS.csv` | `;`-separated SAP list | 506 condition rows, 19 vendors | Vendor price history (info records, condition PB00) |
| `SE16_LFA1.txt` | Tab-separated SE16 dump | 19 | Vendor master |
| `SE16_MARA.txt` | Tab-separated SE16 dump | 61 (49 items + 12 products) | Material master |
| `SE16_TCURR.txt` | Tab-separated SE16 dump | 30 (3 currencies x 10 dates) | Exchange rates to MYR |

#### SAP_EXPORT_BOM.csv
- **Header:** lines 1-3 are report title, plant, run date; line 4 empty; **line 5 is the real header**; line 6 is a `-------` underline.
- **Columns:** `Product` (18-digit material no.), `Product description`, `Item` (BOM position 0010, 0020, ...), `Component` (18-digit), `Component description`, `Qty`, `UoM` (EA or G), `Valid from` (all 01.01.2024).
- **Mess:**
  - Report header block (blank line + 5 lines) **repeats at each page break** (4 times, e.g. lines 54, 109, 163, 218).
  - A `*` subtotal line closes each product (`*;;;Components for 000000000000200001:;15;;;`); a `**` grand total line at the end (`Total lines;214`).
  - Codes are zero-padded to 18 digits (`000000000000200001`). Descriptions are right-padded with spaces.
  - Decimal **comma**: `1,000` = 1, `12,000` = 12. Not thousands.
- Quantity mix: 174 lines x1 EA, others 2/3/4/5/12/14 EA, nine lines of 3 G (thermal paste).

#### SAP_EXPORT_COSTED_BOM.csv
- Same header block and page breaks as the BOM. Real header on line 5.
- **Columns:** BOM columns (without `Valid from`) + `Unit cost` (5 decimals, MYR), `Value` (4 decimals), `Crcy` (always MYR).
- `*;;;;Material cost 0000...200001:;;;;61,6005;MYR` closes each product: this is the **current material cost**.
- The (product, item, component, qty, UoM) keys are identical to `SAP_EXPORT_BOM.csv`.
- **This is material cost only:** no labour or overhead.

#### SAP_EXPORT_PRICE_CONDITIONS.csv
- Header on line 5, repeated after each page break (12 empty-field lines in total).
- **Columns:** `Vendor` (10-digit LIFNR), `Vendor name` (padded), `Material` (18-digit), `Material description`, `Net price`, `Crcy` (MYR/USD/EUR/CNY), `Per` (1, 100 or `1.000`), `UoM`, `Valid from`, `Valid to` (`31.12.9999` = open), `Chg %`.
- `*` line per vendor with its row count.
- **Mess:**
  - German number format: `Per` `1.000` means **1000** (dot = thousands); `Net price` `163,14` means 163.14.
  - Negative change shown with a trailing minus: `3,45-`.
  - **Net price is rounded to 2 decimals in this export.** SAP costs with the full 4-decimal price; for example the real EUR price is 0.1268, but the CSV shows `0,13`. You cannot reproduce the costed BOM from this file alone (see section 3).
  - `Chg %` is empty on the first condition of each vendor/material.
- Price units in use: per 1 (352 rows), per 100 (58), per 1000 (96). The price unit is a property of the item (screws, labels, LEDs, polybags and so on are per 1000).

#### SE16_LFA1.txt (vendors)
- Lines 1-2 are `Table:` and `Number of entries selected:`, line 3 blank, **header on line 4**.
- **Columns:** `LIFNR` (10-digit), `NAME1`, `LAND1` (MY/CN/DE/US/TW/VN/KR), `ORT01` (city), `WAERS` (order currency).
- 9 Malaysian vendors (MYR), 10 overseas (CNY/USD/EUR).
- `WAERS` is the default currency only. The condition records carry the actual quote currency.

#### SE16_MARA.txt (materials)
- Header on line 4. **Columns:** `MATNR` (18-digit), `MTART` (ROH raw, VERP packaging, FERT finished), `MATKL` (PLAS/METL/ELEC/WIRE/GLAS/PACK/FAST/MISC/FINISHED), `MAKTX`, `MEINS` (EA, G for 100048), `ERSDA` (20240101).
- Items 100001-100049; products 200001-200012.

#### SE16_TCURR.txt (exchange rates)
- Header on line 4. **Columns:** `KURST` (M), `FCURR`, `TCURR` (MYR), `GDATU`, `UKURS`, `FFACT`, `TFACT`.
- **Mess:** `GDATU` is SAP's **inverted date**: real date = `99999999 - GDATU`. For example, `79738998` gives 2026-10-01.
- Rates are quarterly or half-yearly: 2024-01-01, 2024-04-01, 2024-10-01, 2025-01-01, 2025-04-01, 2025-10-01, 2026-01-01, 2026-04-01, 2026-07-01, 2026-10-01.
- Latest rates (2026-10-01): USD 4.28, EUR 5.02, CNY 0.60 MYR. FY2025 costing used 2025-10-01: USD 4.20, EUR 4.95, CNY 0.595.
- All FFACT/TFACT are 1 (rate = UKURS x TFACT / FFACT, to be safe).

### 1.2 `company_files/price_lists/` (49 workbooks, one per item)

File name: `PriceList_<6-digit item>_<DESCRIPTION>.xlsx`. One visible sheet each, with no formulas, hidden sheets, hidden rows or comments.
**4 different layouts** (sheet names vary randomly: `Price History`, `prices`, `PRICE LIST`, `Sheet1`):

| Layout | Files | Header row | Columns | Notes |
| --- | --- | --- | --- | --- |
| A "Price history" | 13 | 4 | Date, Supplier, Cur, Price, Why | Newest first. **No Per column.** Item code in A2 as `Material 100001 ` (sometimes trailing space). |
| B "Item price list" | 12 | 6 | Eff. Date, Supplier Name, Origin, CCY, UOM Qty, Unit Price, chg %, Supplier remarks, Recv | `--- 2024 ---` year separator rows. Item code in C3 as a number. |
| C "Master price list" | 13 | 5 | Supplier, Local/OS, Effective, Cur, Per, Old Price, New Price, %, Reason (supplier), Date rec'd | **Supplier and Local/OS are merged cells** spanning that supplier's rows: fill down. Item code in B2 as text. |
| D "Supplier prices" | 11 | 3 | No., Date, Vendor, Curr, Before, After, Chg, Remarks | **No Per column.** Item code only inside title text in A1. |

Every sheet has a legend cell `yellow = no reply yet from supplier`. The header row is grey (`D9D9D9`). Rows filled yellow (`FFF2CC`) are 2027 quotes still awaiting a reply.

Per-file summary (data rows exclude year separators and blank rows):

| Item | Description | Layout | Sheet | Header row | Data rows | Blank rows | Yellow rows |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 100001 | PP_HOUSING_UPPER | A | Price History | 4 | 14 | 0 | 0 |
| 100002 | PP_HOUSING_LOWER | B | prices | 6 | 12 | 1 | 0 |
| 100003 | ABS_CONTROL_PANEL | A | Price History | 4 | 10 | 0 | 0 |
| 100004 | PC_TRANSPARENT_LID | C | prices | 5 | 16 | 0 | 0 |
| 100005 | SILICONE_SEAL_RING | A | Sheet1 | 4 | 12 | 2 | 0 |
| 100006 | NYLON_HANDLE | C | Sheet1 | 5 | 15 | 0 | 0 |
| 100007 | RUBBER_FOOT | C | prices | 5 | 15 | 0 | 0 |
| 100008 | FAN_BLADE_16IN | D | Price History | 3 | 17 | 2 | 0 |
| 100009 | INNER_POT_STAINLESS_304 | D | PRICE LIST | 3 | 25 | 1 | 0 |
| 100010 | ALUMINIUM_DIECAST_BASE | B | PRICE LIST | 6 | 22 | 1 | 1 |
| 100011 | STEEL_WIRE_GUARD | A | PRICE LIST | 4 | 17 | 1 | 0 |
| 100012 | COPPER_HEATING_COIL_1500W | C | Price History | 5 | 17 | 0 | 0 |
| 100013 | ALUMINIUM_HEAT_PLATE | D | Sheet1 | 3 | 6 | 0 | 0 |
| 100014 | NON-STICK_COATED_PAN | D | prices | 3 | 14 | 0 | 1 |
| 100015 | BRASS_TERMINAL | B | PRICE LIST | 6 | 26 | 1 | 0 |
| 100016 | NICKEL_PLATED_PLUG_PIN | A | Price History | 4 | 14 | 1 | 1 |
| 100017 | HEATING_ELEMENT_MICA | D | Price History | 3 | 14 | 0 | 0 |
| 100018 | AIR_FRYER_BASKET | D | prices | 3 | 27 | 2 | 0 |
| 100019 | MESH_FILTER | C | Sheet1 | 5 | 18 | 0 | 0 |
| 100020 | PCB_CONTROLLER | C | prices | 5 | 20 | 0 | 0 |
| 100021 | THERMOSTAT_85C | C | Sheet1 | 5 | 19 | 0 | 0 |
| 100022 | THERMAL_FUSE_192C | B | Sheet1 | 6 | 16 | 1 | 0 |
| 100023 | MOTOR_120W | C | Price History | 5 | 7 | 0 | 0 |
| 100024 | POWER_SWITCH_ROCKER | C | Sheet1 | 5 | 20 | 0 | 1 |
| 100025 | LED_INDICATOR_RED | A | prices | 4 | 15 | 1 | 0 |
| 100026 | CAPACITOR_2.2UF | A | prices | 4 | 11 | 0 | 0 |
| 100027 | TRIAC_BTA16 | C | Price History | 5 | 5 | 0 | 0 |
| 100028 | NTC_TEMPERATURE_SENSOR | B | Sheet1 | 6 | 15 | 1 | 0 |
| 100029 | RELAY_16A | D | Sheet1 | 3 | 12 | 0 | 0 |
| 100030 | POWER_CORD_3-PIN_1.5M | D | prices | 3 | 18 | 3 | 0 |
| 100031 | INTERNAL_WIRE_HARNESS | A | PRICE LIST | 4 | 18 | 0 | 0 |
| 100032 | CONNECTOR_6P | D | prices | 3 | 25 | 1 | 0 |
| 100033 | TEMPERED_GLASS_LID | C | prices | 5 | 14 | 0 | 0 |
| 100034 | GLASS_JAR_1.5L | B | prices | 6 | 5 | 0 | 0 |
| 100035 | CORRUGATED_CARTON_5-PLY | B | Sheet1 | 6 | 15 | 1 | 0 |
| 100036 | POLYFOAM_INSERT | A | prices | 4 | 24 | 1 | 0 |
| 100037 | COLOUR_BOX_PRINTED | A | PRICE LIST | 4 | 11 | 0 | 0 |
| 100038 | USER_MANUAL_MULTILANG | A | PRICE LIST | 4 | 8 | 0 | 0 |
| 100039 | WARRANTY_CARD | B | Price History | 6 | 4 | 0 | 0 |
| 100040 | POLYBAG_LDPE | D | PRICE LIST | 3 | 17 | 1 | 0 |
| 100041 | RATING_LABEL | D | prices | 3 | 5 | 0 | 0 |
| 100042 | BARCODE_STICKER | C | Price History | 5 | 6 | 0 | 0 |
| 100043 | SCREW_M4X12_PAN_HEAD | B | Sheet1 | 6 | 9 | 0 | 0 |
| 100044 | SCREW_M3X8 | C | Sheet1 | 5 | 14 | 0 | 0 |
| 100045 | SELF_TAP_SCREW_3X10 | A | prices | 4 | 16 | 1 | 0 |
| 100046 | WASHER_4MM | A | Price History | 4 | 15 | 0 | 0 |
| 100047 | COMPRESSION_SPRING | B | PRICE LIST | 6 | 15 | 0 | 1 |
| 100048 | THERMAL_PASTE | B | PRICE LIST | 6 | 5 | 0 | 0 |
| 100049 | CERAMIC_INSULATOR | B | PRICE LIST | 6 | 9 | 1 | 0 |

Totals: **704 price rows** (2024: 177, 2025: 200, 2026: 192, 2027: 135), 48 year-separator rows, 24 blank rows.

**Mess found in the price lists:**
- **Dates in 3 forms in the same column:** real Excel dates (508), text `01/10/2025` (dd/mm/yyyy, 102) and text `01-Jan-27` (dd-Mon-yy, 94). Same for the `Recv` / `Date rec'd` column. Layout A is newest-first; the others are oldest-first.
- **Price with a currency prefix as text:** `MYR 1.15`, `CNY 3.74`, `EUR 0.193` (18 cells in New Price/Price, 4 in Old Price). The currency is also in its own column.
- **Price unit:** layouts B/C use 1 / 100 / 1000 and the text `pc` (= per 1, 27 cells). **Layouts A and D have no price unit at all**: per-1000 items like 100045 SELF TAP SCREW show 11.95 with no unit. The unit must come from SAP (`Per` in the conditions) for the same item.
- **Change % in two forms:** numbers formatted as % (0.0452) and text `+6.0%` / `-2.3%`. Some blank. Not needed: recompute from prices.
- **Supplier names are inconsistent; there are no supplier codes anywhere in the Excel files.** Full SAP name (`HARMONI INDUSTRIAL SDN BHD`), short form (`Harmoni Industrial`, `Texas Polymer`, `Taipei Thermal`) and truncated (`Ho Chi`). The **first word** of the name is unique among the 19 SAP vendors and maps every known name to its LIFNR.
- **Origin codes vary:** `Local`, `L`, `Overseas`, `OS`, plus `Local (fixed)` / `Overseas (fixed)` / `L (fixed)` / `OS (fixed)` marking a **single fixed supplier**. Items with only one supplier today: 100013, 100023, 100027, 100034, 100039, 100041, 100042, 100048.
- **Item descriptions vary:** `ALU HEAT PLATE`, `NON-STICK CTD PAN`, `INNER POT SS 304`, title case `Pp Housing Upper`. Always join on the 6-digit code, never on the name.
- **Remarks (`Why` / `Supplier remarks` / `Reason (supplier)` / `Remarks`):**
  - 181 rows have no remark; another 25 are just `-`.
  - Vague remarks: `price up`, `increase`, `supplier said cost up`, `General cost increase`, `Cost up across the board`, `see email`, `TBC`, `Supplier to revert`, `Chasing, no reply yet`.
  - Many typos: `Promop rice`, `Proom price`, `F Ximpact`, `cu priceu p`, `Anunal price review`, `Worker awges up`, `Laboru cost ...`.
  - Mixed case (`LABOUR COST`), Malay (`gaji min naik` = minimum wage up).
  - Item manager's doubt marker: a trailing ` ?` (`Aluminium price increase ?`, `labour cost ?`).
  - Remarks that **contradict the change**: `unchanged` / `Same as last year` written on rows where the price moved, `Volume discount` on an increase (100032 Texas Polymer 2026), `EUR rate adjustment ?` from a USD supplier.
  - Of the 192 rows dated 2026, about 50 have a blank or vague remark and 11 are marked `?`.
- **Prompt-injection / hidden instructions:** I checked every cell, comment and defined name in all 61 workbooks and all export text. **None found.** Remarks are all short business phrases. The pipeline must still treat remarks as untrusted data.
- **Duplicates:** no exact duplicate rows. Many rows simply repeat the previous price (`unchanged` rows). SAP did not create a new condition for these (58 rows, see 3.4).
- **Formulas:** none. All values, including `chg %`, are typed or pasted values.

### 1.3 `company_files/Old Product Bom/` (12 workbooks, frozen FY2025 costing)

File name: `OldBOM_FY2025_<product>_<DESCRIPTION>.xlsx`. Three visible sheets: `Costing FY2025`, `FX Rates`, `Summary`. No formulas: all values are frozen.

**`Costing FY2025` layout:**
- Rows 1-4: title, `Product` (C2, number), description (F2), `Plant` 1000, `Costing date:` **31/12/2025** (G3), `Base qty` 1 EA, `Currency: MYR`.
- Row 6: merged group headers (`COMPONENT`, `USAGE`, `SUPPLIER PRICES AT COSTING DATE`, `COST IN MYR`).
- **Row 7 is the real header:** `Item, Part No, Part Description, Qty, UoM, Supplier, Origin, Cur, Price, Per, MYR / unit, Unit Cost (avg), Ext. Cost, % of Matl`.
- Body is grouped by category with merged section-title rows (`PLASTIC PARTS`, `METAL PARTS`, `ELECTRICAL PARTS`, `WIRING`, `GLASS PARTS`, `PACKAGING`, `FASTENERS`, `MISCELLANEOUS`) and a `Sub-total ...` row after each group.
- **One component spans several rows: one per supplier.** Item, Part No, Description, Qty, UoM, Unit Cost, Ext. Cost and % are **vertically merged** across those rows; only the first row holds the value.
- Footer: `TOTAL MATERIAL COST`, `Assembly labour (8% of material)`, `Factory overhead (12% of material)`, `TOTAL PRODUCT COST`. A note at the bottom states the rule (see 3.2).
- 214 component rows and 557 supplier rows across the 12 files.

`FX Rates` sheet: USD 4.20, EUR 4.95, CNY 0.595, valid from 01/10/2025 (identical to TCURR 2025-10-01).
`Summary` sheet: parts count and material cost by category.

**Mess:**
- Merged cells everywhere (about 120 ranges per sheet).
- `Part No` stored as **text** (`'100005'`) while the product code in C2 is a number.
- Descriptions in mixed case and abbreviated (`Silicone Seal Ring`, `ALU HEAT PLATE`, `Thermal Fuse 192C`).
- Supplier names in the same mixed long/short forms as the price lists.
- **Totals include labour and overhead.** SAP's costed BOM is material only, so compare `TOTAL MATERIAL COST` with SAP's `Material cost`, never `TOTAL PRODUCT COST`.

**Quality check (all passed):**
- Each `Unit Cost (avg)` is the average of its suppliers' `MYR / unit`.
- `Ext. Cost` = qty x unit cost.
- Sub-totals and totals add up.
- Every supplier price matches the SAP condition valid on 31.12.2025.
- Components and quantities are **identical to today's SAP BOM** for all 12 products. Nothing was added or removed, so the year-over-year change is caused only by price and FX.

---

## 2. How the data links (keys)

```
MARA (FERT) product 2000xx ──< BOM line (Product, Item pos.) >── MARA (ROH/VERP) item 1000xx
                                        │
               Costed BOM line (same Product + Item + Component key)
                                        │
item 1000xx ──< price condition (Vendor LIFNR, Material, Valid from..to, Price, Crcy, Per) >── LFA1 vendor
                                        │                                          │
                     Crcy ──> TCURR (FCURR, valid-from = 99999999-GDATU) ──> MYR rate
item 1000xx ── PriceList_1000xx_*.xlsx (one row per supplier x effective date: price + remark)
product 2000xx ── OldBOM_FY2025_2000xx_*.xlsx (FY2025 frozen costing)
```

| Join | Key in source A | Key in source B | Normalise |
| --- | --- | --- | --- |
| Product to BOM | MARA `MATNR` (18-digit) | BOM `Product` (18-digit) | strip leading zeros, keep 6 digits |
| BOM to item | BOM `Component` | MARA `MATNR` / conditions `Material` | same |
| Item to price list file | `1000xx` | file name `PriceList_1000xx_...` (also the item code in the header area) | 6 digits |
| Product to old BOM | `2000xx` | file name `OldBOM_FY2025_2000xx_...` and C2 | 6 digits |
| Old BOM line to BOM line | `Part No` (text) | `Component` | 6 digits. Item position (`0010`...) also matches |
| Condition to vendor | `Vendor` (10-digit) | LFA1 `LIFNR` | keep 10 digits as text |
| Price list row to vendor | **name only** | LFA1 `NAME1` | first word, upper case, maps to LIFNR (e.g. `Ho Chi` -> 0000100018). Names that do not match are **flagged** (5 new suppliers, see 4) |
| Price list row to condition | (item, LIFNR, effective date) | (Material, Vendor, Valid from) | 504 of 506 conditions match, and the full price rounds to the CSV price |
| Currency to rate | condition `Crcy` | TCURR `FCURR`, latest valid-from <= costing date | MYR = 1 |

---

## 3. How SAP calculates a BOM's current cost

### 3.1 The rule (reproduced exactly)

For costing date **D** (01.12.2026 in the export):

1. For each component, take **every vendor's** price condition valid on D (`Valid from <= D <= Valid to`).
2. Convert each to MYR per base unit: `price x rate(Crcy, D) / Per`, where `rate` is the TCURR type-M rate with the **latest valid-from on or before D**. For D = 01.12.2026 that is the **01.10.2026** rate: USD 4.28, EUR 5.02, CNY 0.60.
3. **Unit cost** = simple (unweighted) **average** across those vendors, rounded to **5 decimals**.
4. **Value** = Qty x **unit cost** (the rounded 5-decimal one), rounded to **4 decimals**. *Corrected 2026-12-05
   while building the re-costing engine:* an exact tie (the product ends in 5 at the 5th decimal) goes the way
   binary floating point stores it, because that is how the legacy values were produced. `1 x 0.93595` is stored as
   0.935949999..., giving **0.9359** (item 100036, which earlier looked like "value from the unrounded average"), but
   `1 x 1.76645` is stored as 1.766450000...1, giving **1.7665** (item 100037), and `12 x 0.02035` gives 0.2442 (item
   100043, FY2025). This rule reproduces **428 of 428** line values (214 SAP + 214 FY2025). "Unrounded average"
   gets only 397 and plain half-up on the unit cost 410. `server/costing/cost-bom.ts` (`lineValue`) calculates in
   decimal.js and uses the binary product only to decide such a tie.
5. **Material cost** = sum of the values. No labour, overhead or scrap.

Rounding is half-up (with the tie rule in step 4). Use `decimal.js` at every step, never floats for money.

**Worked example (100005 SILICONE SEAL RING):**
- ANGGUN MYR 0.7637/1 gives 0.7637 MYR.
- STUTTGART EUR 0.1268/1 x 5.02 gives 0.636536 MYR.
- Average 0.700118 rounds to **0.70012**, which matches the export.

**Result of the check:**
- With the full-precision prices, **214 of 214 lines** and **12 of 12 product totals** match `SAP_EXPORT_COSTED_BOM.csv` exactly.
- The two mismatching lines come from two typos in the price lists (3.3). Using SAP's price for those two makes everything match.

### 3.2 Same rule for last year

The FY2025 sheets state and follow the same rule: costing date 31.12.2025, FX from 01.10.2025, plus labour 8% and overhead 12% on top.

### 3.3 Full-precision prices (important for re-costing)

The conditions CSV rounds `Net price` to 2 decimals (e.g. `0,13` for EUR 0.1268, `1,05` for CNY 1.0497), but SAP costs with 4 decimals. The full-precision price is in the price-list row with the same item, vendor and effective date.

**Import rule:**
- Take the condition (vendor, item, validity, currency, per) from SAP.
- Take the price digits from the matching Excel row, provided they round to the SAP value.
- Otherwise use the SAP value and flag the row.

### 3.4 Where Excel and SAP disagree (to flag, not to fix silently)

**Digit transpositions in the Excel** (SAP is right, because the costed BOM proves it):

| Item | Vendor | Valid from | Excel | SAP |
| --- | --- | --- | --- | --- |
| 100040 POLYBAG LDPE (`PriceList_100040`, row 14) | UTAMA 0000100005 | 2026-01-01 | 82.41 | 82.14 |
| 100018 AIR FRYER BASKET (`PriceList_100018`, row 25) | DONGGUAN 0000100011 | 2026-09-01 | 2.64 | 2.46 |

**Price changes in the Excel that were never entered in SAP** (SAP still has the older price):

| Item | Supplier | Effective | Excel | SAP running price | Remark |
| --- | --- | --- | --- | --- | --- |
| 100008 FAN BLADE | Guangzhou Pearl | 2026-04-01 | 0.8902 | 0.83 | tariff impact |
| 100011 STEEL WIRE GUARD | Taipei Thermal | 2026-01-01 | 0.633 | 0.65 | Volume discount |
| 100019 MESH FILTER | Ho Chi Minh | 2026-01-01 | 0.318 | 0.30 | Metal raw material cost increase |
| 100032 CONNECTOR 6P | Texas Polymer | 2026-01-01 | 7.16 | 7.42 | Volume discount |
| 100040 POLYBAG LDPE | Utama | 2026-07-01 | 87.12 | 82.14 | Plastic raw material up |

The other 58 Excel rows with no SAP condition just repeat the running price (`unchanged`). This is expected, because SAP only creates a condition when the price changes.

### 3.5 Current vs FY2025 material cost (from the files)

| Product | FY2025 material (old BOM) | Now (SAP costed) | Change | % |
| --- | --- | --- | --- | --- |
| 200001 RICE COOKER 1.8L | 58.0214 | 61.6005 | +3.5791 | +6.17% |
| 200002 RICE COOKER 1.0L | 67.0459 | 71.8726 | +4.8267 | +7.20% |
| 200003 ELECTRIC KETTLE 1.7L | 47.5843 | 50.7320 | +3.1477 | +6.61% |
| 200004 AIR FRYER 4L | 52.4988 | 56.1390 | +3.6402 | +6.93% |
| 200005 BLENDER 1.5L | 59.2945 | 62.8377 | +3.5432 | +5.98% |
| 200006 STANDING FAN 16IN | 50.7180 | 53.8554 | +3.1374 | +6.19% |
| 200007 STEAM IRON 2200W | 45.6603 | 48.1082 | +2.4479 | +5.36% |
| 200008 HAIR DRYER 1800W | 58.2076 | 61.6115 | +3.4039 | +5.85% |
| 200009 TOASTER 2-SLICE | 45.9105 | 47.5909 | +1.6804 | +3.66% |
| 200010 INDUCTION COOKER 2000W | 48.7426 | 51.3535 | +2.6109 | +5.36% |
| 200011 WATER DISPENSER HOT/COLD | 45.6486 | 46.1451 | +0.4965 | +1.09% |
| 200012 SLOW COOKER 3.5L | 66.2678 | 71.3584 | +5.0906 | +7.68% |

**Explaining an item's change:**
- Item delta = new unit cost minus old unit cost, and line contribution = qty x item delta.
- Each line's change splits into **price changes per supplier** (each with its remark) and an **FX effect** (2025-10-01 rates vs 2026-10-01 rates).
- Because the unit cost is an unweighted average over n suppliers, one supplier's change moves the item by `delta price x rate / Per / n`.

---

## 4. Where the 2026 remarks and the 2027 quotes live

- **2026 remarks:** the price-list rows whose effective date is in 2026. There are 192 of them:
  - 130 on 01-01-2026 (the annual round);
  - mid-year changes on 01-03, 01-04, 01-07, 01-08 and 01-09-2026.

  The reason for a price is the remark **on the row where that price starts**. An item can change twice in 2026 (e.g. January and September). Both rows are part of the explanation from the FY2025 price to the 01.12.2026 price.

  Column per layout: A `Why`, B `Supplier remarks`, C `Reason (supplier)`, D `Remarks`.
- **2027 quotes:** 135 rows dated 01-01-2027, received in November 2026 (`Recv` / `Date rec'd` column).
  - None of these are in SAP yet; they are the realistic examples for test submissions.
  - **5 are yellow (no reply):** price blank, remark `TBC`, `Supplier to revert` or `Chasing, no reply yet`. Items 100010, 100014, 100016, 100024, 100047.
  - **5 come from suppliers SAP does not know.** These must be flagged as unknown suppliers (PR-9):

    | Supplier | Item | Remark |
    | --- | --- | --- |
    | FOSHAN GREENLINE MOULDING CO LTD | 100026 | `New supplier - trial quote ?` |
    | PENANG PRECISION PARTS SDN BHD | 100033 | |
    | BANGKOK ALLIED COMPONENTS CO LTD | 100036 | |
    | Munich Sensortechnik | 100040 | |
    | Kedah Metalcraft | 100045 | `New vendor, sample approved?` |

  - 2027 rates are unknown. Re-costing 2027 quotes has to use the latest TCURR rate (01.10.2026) and say so.

---

## 5. Import rules that follow from this (for the import job)

1. Parse the SAP lists by **pattern, not by line number**:
   - a data row starts with a 10- or 18-digit code;
   - skip the repeated page headers and the `*` / `**` lines;
   - numbers use comma decimals and dot thousands, with a trailing `-` for negatives.
2. Convert TCURR `GDATU` with `99999999 - GDATU`.
3. Price lists: find the header row by matching one of the 4 known header sets in the first 12 rows.
   - Fill merged Supplier/Origin down (layout C).
   - Skip `--- yyyy ---` and blank rows.
   - Parse all 3 date forms (text dates are **day-first**).
   - Strip a `CCY ` prefix from prices.
   - `pc` means 1.
   - Take `Per` from SAP when the layout has none.
4. Map suppliers by first word to LIFNR; unmatched names are imported as **unknown supplier** (flagged).
5. Keep provenance on every imported price and remark: file, sheet, row.
6. Keep SAP as the source for "current cost". Report the 7 Excel/SAP disagreements in an import report.
   **Decision (2026-12-05): SAP wins.** When an Excel price disagrees with SAP, the SAP condition is used. The Excel value is kept only as a flagged line in the import report, never used for costing.
7. Treat remark text as untrusted (none is malicious today, but it will be shown to an LLM).
