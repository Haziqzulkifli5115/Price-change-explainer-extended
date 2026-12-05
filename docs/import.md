# Legacy import (PR-9)

Copies the legacy SAP exports and the company Excel files into the app's own database (the
"legacy mirror" tables), read-only and re-runnable. Rules and file layouts: [data-notes.md](data-notes.md).

## Run it

Local (uses `.env`):

```powershell
npm run import
```

Production container (the legacy folders named in `.env` are mounted read-only at `/legacy/...`):

```powershell
docker compose run --rm app node .output/scripts/import.mjs
```

| Setting | Meaning |
| --- | --- |
| `NUXT_DATABASE_URL` | Database to write to |
| `NUXT_LEGACY_EXPORTS_DIR` | Folder with `SAP_EXPORT_*.csv` and `SE16_*.txt` |
| `NUXT_LEGACY_COMPANY_DIR` | Folder with `price_lists/` and `Old Product Bom/` |
| `NUXT_IMPORT_REPORT_PATH` | Report file, default `docs/import-report.md`; `none` to skip (the container skips it) |

Exit code 0 = success, 1 = failed (previous data unchanged), 2 = imported but a consistency check failed.

## What it does

1. **Find and read** the 6 export files, `PriceList_<item>_*.xlsx` and `OldBOM_FY<year>_<product>_*.xlsx`.
   Only those names are read; anything else is listed as ignored. Each file must be a regular file
   (no symbolic links), have the expected extension and be at most 20 MB. Files are opened read-only
   and a SHA-256 hash of each is stored in `import_runs.file_hashes`.
2. **Parse** with pure functions in `server/import/` (no database code):
   `sap-list.ts`, `se16.ts`, `price-list.ts`, `old-bom.ts`. Excel cells are read as data only:
   formulas are never evaluated, hyperlinks never followed.
3. **Map and label:** supplier names to SAP vendor numbers (`supplier-map.ts`), missing price units
   from SAP, remark quality (`remark.ts`, phrase lists in `remark-rules.ts`).
4. **Cross-check, SAP wins** (`reconcile.ts`): the costing price is always the SAP condition. The
   Excel digits are used only to restore the 4-decimal price when they round to the SAP value.
   Every disagreement is an `import_issues` row.
5. **Write in one transaction:** delete and refill all mirror tables, check SAP against our approved
   prices (step 5a), insert the issues, mark the run `succeeded`. Any error rolls everything back and
   marks the run `failed`.
   - 5a. **Is SAP up to date?** (`server/review/sap-sync.ts`): every approved price that was exported
     for SAP and is not yet confirmed is looked up in the new SAP conditions. A match confirms it; a
     different price, or still missing 7 days after the export, is a `sap_not_updated` issue. See
     [review.md](review.md#keeping-sap-in-step-reconcile-after-every-import).
6. **Report:** `docs/import-report.md` lists every issue with file, sheet and row.

## Issue types

| Type | Meaning |
| --- | --- |
| `sap_not_updated` | An approved price we exported is shown differently in SAP, or still missing 7 days after the export |
| `excel_sap_price_mismatch` | Excel row with the same item, vendor and date as a SAP condition, but its price does not round to the SAP price (typo) |
| `excel_change_not_in_sap` | Excel price change up to the costing date that was never entered in SAP |
| `unknown_supplier` | Supplier name that matches no SAP vendor (kept, with a synthetic vendor key `NEW000000n`) |
| `unknown_item` | Item not in SAP's material master |
| `pending_reply` | Yellow row: supplier has not replied yet |
| `unparseable_value` | A cell that could not be read (date, price, currency, price unit) |
| `remark_contradicts_change` | Remark says the opposite of what the price did (e.g. "price up" on a decrease) |
