# Item manager review, SAP export and SAP check

How a submitted price is approved or rejected, takes effect, reaches SAP and is confirmed there.
Supplier side: [submissions.md](submissions.md). Dates: [time-zones.md](time-zones.md).

## The life of a submission

```
Pending ──approve──> Approved ──export batch──> Exported to SAP ──next import finds it──> Confirmed in SAP
   │                    │
   ├──reject──> Rejected (reason shown to the supplier)
   └──withdraw (supplier)──> Withdrawn
```

Every page shows this stage (`submissionStage` in `shared/review.ts`). An approved price also shows
when it applies: **"Approved, takes effect 01.01.2027"** before its date and **"In effect since
01.01.2027"** from that date, by the Malaysian calendar on the server (`effectLabel`).

## Deciding (item_manager only)

`/review` lists pending submissions, **flagged first, then oldest first**: supplier, item, old → new
price, change %, effective date, flag badges and age. `/review/[id]` is the decision page:

- previous vs new price, in the supplier's currency and in **MYR per 1 unit** at the latest rates;
- the change % and the flags;
- the supplier's reason with its quality badge (specific / vague / doubtful), as plain text;
- this supplier's earlier submissions for the item, and its **Excel price-list remarks** for the item
  with file, sheet and row;
- every **product that uses the item**, with its material cost on the effective date **before and
  after** this price (the SAP re-costing engine, `costBom`, with this price as an override; other
  approved prices in force that day are applied on both sides, so the difference is this price alone);
- the approve form (checkbox + note) and the reject form (reason), each with a confirmation step.

### Approve rules (`server/pricing/review-rules.ts`, pure)

1. The item manager must tick **"I have checked the supplier's reason"** (400 otherwise).
2. A **note is required** (10 to 500 characters) when the submission is flagged with a large change,
   a currency change, or a vague or doubtful reason, at submission or at the re-check (400).
   The note is internal; the supplier does not see it.
3. **Re-check at approval.** The price in force on the effective date and the flags are recomputed
   with today's data. If they differ from the snapshot taken at submission (typically: another price
   for the same item was approved in between), the page shows each difference ("Price it replaces: at
   submission MYR 1.4000 per 1 (SAP condition 2537); now MYR 1.8000 per 1 (approved submission …)").
   The item manager must confirm exactly these differences: the page sends back their fingerprint;
   without it, or if the data changed again, the server answers 409 `RECHECK_REQUIRED` with the new
   differences. The recomputed price is stored with the decision (`approved_previous_*`,
   `approved_change_pct`, `approved_flag_reasons`); the submission-time snapshot is kept unchanged.

### Reject rules

A reason of 10 to 500 characters is required (400). It is stored in `review_reason` and **shown to
the supplier** on "My submissions" and in their notification.

### Two item managers at once

The decision is one statement: `UPDATE submissions SET … WHERE id = $1 AND status = 'pending'`. If two
item managers press Approve at the same moment, PostgreSQL makes the second update wait for the first;
it then finds the status no longer pending, changes 0 rows, and gets **409** ("Another item manager
decided this price a moment ago"). The database trigger also refuses any status change on a submission
that is not pending. A test fires two approvals in parallel and checks one 200 and one 409.

## Taking effect

An approved submission **becomes the item's latest price from its effective date**: `latestPrice`
(server/pricing/latest-price.ts) already counts approved submissions with `effective_date <= the date`.
Nothing is copied or scheduled; on 01.01.2027 (Malaysia) the same function simply starts returning it.
A test checks 31.12.2026 15:59:59 UTC (still SAP's price) against 16:00:00 UTC (00:00 on 1 January in
Malaysia: the approved price).

**Same item, supplier and effective date approved twice: the one approved LAST wins** (compared by
`reviewed_at`). This can happen because only one *pending* price per date is allowed: after the first
is approved, the supplier may send a corrected one for the same date. The earlier one is shown as
"Replaced by a later approval for the same date", is not put in an SAP export, and is not checked
against SAP. On the same date an approved submission also beats the SAP condition.

## Audit and notifications

In the same transaction as the decision:

| Audit action | Old value | New value | Reason |
| --- | --- | --- | --- |
| `submission_approved` | the submission as it was (pending, snapshot) | status, reviewer, recomputed previous price, change, flags, re-check differences, note | the note |
| `submission_rejected` | the submission as it was | status, reviewer, rejection reason | the rejection reason |
| `price_changed` (approve only), entity `price` `<vendor>/<item>` | the old latest price (recomputed) | new price, currency, unit, effective date, submission id | the supplier's reason |

The supplier gets a notification addressed to them (`to_user_id`): "Your price for item 100019 was
approved / rejected", with the date it takes effect or the rejection reason.

The **bell** in the top bar shows each person's unread notifications (supplier: decisions; item
manager: new submissions). Read state is per person (`notification_reads`), so one item manager reading
a role notification does not hide it from the others.

## SAP export (PR-9: we cannot write to SAP)

`/review/exports` → **Create batch** puts every approved submission not yet exported into one file
(`sap_export_batches`: id, created_by, created_at, row_count, file_sha256, file_name, and the file
itself). Each submission gets `exported_batch_id`, which the database allows to be set **once**, only on
an approved submission. Re-downloading a batch returns the stored bytes, so the content and the SHA-256
are identical (checked on every download; also sent as `X-Content-SHA256`).

The file is in SAP's own style, like the legacy exports:

```
Vendor;Material;Plant;Condition type;Net price;Currency;Per;UoM;Valid from;Valid to;Reason (supplier);Submission ID;Approved by;Approved at
0000100001;000000000000100019;1000;PB00;1,8900;MYR;1;EA;01.02.2027;31.12.9999;"Stainless mesh wire price up 35% since September";4e2f…;"Demo Item Manager";06.12.2026 14:30
```

- `;` separated, CRLF, UTF-8 with a byte-order mark (Excel shows any text correctly);
- vendor 10 digits, material 18 digits zero-padded; plant 1000; condition type PB00;
- net price with **4 decimals and a decimal comma**; Per as SAP writes it (`1`, `100`, `1.000`);
- dates dd.mm.yyyy; valid to 31.12.9999; approved at in Malaysia time.
- **CSV injection**: any cell starting with `=`, `+`, `-`, `@`, tab or CR gets a leading apostrophe,
  so Excel shows it as text instead of running it. The supplier's reason and the approver's name are
  always quoted, with `"` doubled. A reason `=HYPERLINK("http://evil";"Click")` is written as
  `"'=HYPERLINK(""http://evil"";""Click"")"`.

The batch page is a short checklist: download, enter each line in **ME11/ME12**, run the import again.

## Keeping SAP in step (reconcile after every import)

`npm run import` replaces the SAP mirror and, **in the same transaction**, checks every exported,
not-yet-confirmed approved price against the new SAP price conditions (`server/review/sap-sync.ts`,
rules in `server/pricing/sap-reconcile.ts`):

| SAP shows | Result |
| --- | --- |
| a condition for the same vendor, material and valid-from, price equal when rounded to 2 decimals (SAP's export shows 2), same currency and Per | **Confirmed in SAP**: `sap_confirmed_at`, `sap_confirmed_run_id` |
| that condition with another price, currency or Per | import issue `sap_not_updated` (error): "SAP has …, but the approved price is …" |
| no such condition, 7 or more Malaysian calendar days after the export | import issue `sap_not_updated`: "still not in SAP N days after it was exported" |
| no such condition yet, under 7 days | waiting; nothing reported |

The issues appear in `docs/import-report.md`, on `/review/issues` (with unknown suppliers and items and
the Excel/SAP mismatches, PR-9), on the batch checklist, and as counts on `/review/exports`
(confirmed / waiting / not updated). Each run writes one `sap_reconciled` audit row.

## API

| Route | Who | Does |
| --- | --- | --- |
| `GET /api/review/queue` | item_manager | pending, flagged first, then oldest |
| `GET /api/review/submissions/:id` | item_manager | the decision page's data |
| `POST /api/review/submissions/:id/approve` | item_manager | `{ checkedReason: true, note?, confirmedRecheck? }`; 400 / 409 as above |
| `POST /api/review/submissions/:id/reject` | item_manager | `{ reason }` (10-500) |
| `GET /api/review/decided` | item_manager | approved / rejected; `status`, `supplier`, `item`, `from`, `to` |
| `POST /api/review/exports` | item_manager | create a batch (201); 400 when nothing to export |
| `GET /api/review/exports` | item_manager, admin | batches with counts, and how many are ready |
| `GET /api/review/exports/:id` | item_manager, admin | the CSV file (same bytes every time) |
| `GET /api/review/exports/:id/details` | item_manager, admin | the checklist data |
| `GET /api/review/import-issues` | item_manager | issues of the latest import; `?type=` |
| `GET /api/notifications`, `POST /api/notifications/read` | every role | the bell |
| `GET /api/admin/audit` | admin | the audit log, filtered, 50 per page |

All inputs are zod-validated (`shared/review.ts`); request bodies on every `/api/` route are limited
to 16 KB (413).
