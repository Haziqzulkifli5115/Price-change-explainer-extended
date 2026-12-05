# Supplier price submissions

A supplier signs in, sees the items it supplies with the price in force, and submits a new price
with a reason. The item manager approves or rejects it ([review.md](review.md)). This page explains
the supplier-side rules. Dates follow [time-zones.md](time-zones.md).

## What a supplier supplies

The items with a **SAP purchasing condition** (`price_conditions`, from the import) for the
supplier's vendor number. A supplier can only submit prices for those items; the server checks
this on every submission, so calling the API directly with another supplier's item is refused
(400, "This item is not one of the items you supply").

The vendor number always comes from the signed-in account (reloaded from the database on every
request), never from the request body or URL. A `supplierLifnr` field in the body is ignored.

## The price in force ("latest price")

For an item, supplier and date D, the most recent of:

1. the SAP condition valid on D, and
2. APPROVED submissions effective on or before D.

The one that started last wins; on the same start date an approved submission wins, and between two
approved submissions for the same date the one **approved last** wins. Pending, rejected and withdrawn
submissions never count, nor does an approved one that starts after D.
Code: `server/pricing/latest-price.ts` (pure functions).

## What is stored for a submission

Price (up to 6 decimals), currency (MYR, USD, EUR, CNY), price unit (per 1, 100 or 1000),
effective date, reason, and:

- **a snapshot of the price it replaces**: the price in force on the effective date, its
  currency, unit, and where it came from (`sap_condition` with the condition id, or `submission`
  with the submission id). Later price changes do not change the snapshot.
- **change_pct**: the change in percent, both prices converted to **MYR per 1 unit** with the same
  latest exchange rates, so USD vs MYR, or per 100 vs per 1000, compare fairly and an exchange-rate
  move alone is not counted as a price change.
- **flags** (shown to the item manager; `flagged` is true when there is at least one):

| Flag | When |
| --- | --- |
| `large_change` | the change is more than `NUXT_LARGE_CHANGE_PCT` percent, up or down (default 30) |
| `currency_changed` | the currency differs from the price it replaces |
| `price_unit_changed` | the unit differs from SAP's unit for this item and supplier |
| `vague_reason` / `doubtful_reason` | the reason matches the vague-remark list, or ends with "?" (`shared/remark-rules.ts`, the same rules as the price-list import) |
| `no_previous_price` | there is no price to compare with |

## Validation (one schema for the form and the server)

`shared/submission.ts`. The page uses it for early messages; the server always checks again.

- item: one of my items (server); price > 0, at most 6 decimals, a dot for decimals
- currency in the list; price unit 1, 100 or 1000
- effective date: today (Malaysia) or later, at most 18 months ahead
- reason: required, line breaks become spaces, trimmed, 10 to 500 characters, no control
  characters; "-", "n/a", "same", "none" and similar are refused with "Please give a reason…"
- idempotency key: a UUID made when the form opens

## Safe against double clicks and races

- **Idempotency key**: the same key sent again returns the ORIGINAL submission (200) and stores
  nothing new. The form also disables its button while sending.
- **One pending price per item and date**: a partial unique index
  (`supplier_lifnr, item, effective_date WHERE status = 'pending'`). A second one gets 409: "You
  already have a pending price for this item starting on this date. Withdraw it first, or choose
  another date." After a withdrawal a new one is allowed.

## History is kept

Submissions are **never deleted**. Only the decision fields change (`status`, `reviewed_by`,
`reviewed_at`, `review_reason`, `decision_note`, `approved_*`), and only while pending: pending ->
approved / rejected / withdrawn. After approval only the SAP fields can be set, each once
(`exported_batch_id`, then `sap_confirmed_at` / `sap_confirmed_run_id`). Triggers in migrations 0003
and 0004 refuse anything else, including `TRUNCATE`.

Stages shown everywhere: Pending -> Approved -> Exported to SAP -> Confirmed in SAP (or Rejected /
Withdrawn). The supplier sees the stage, "takes effect" / "in effect", and a rejection's reason.

## Audit log and notifications

In the same transaction as the submission:

- an audit row `submission_created` (new value = the stored submission, reason = the supplier's reason);
- a notification for the role `item_manager` in `notifications`, the simulated email outbox: subject
  "[Flagged] New price for item 100016 from …", and a body with the item, new and old price, change,
  flags and reason. Notifications never contain passwords, tokens or links with secrets.

Withdrawing writes `submission_withdrawn`. Decisions write `submission_approved` / `submission_rejected`
and `price_changed`, and notify the supplier ([review.md](review.md)).

## API (supplier role only)

| Route | Does |
| --- | --- |
| `GET /api/supplier/items` | my items: description, latest price, currency, unit, valid since, source; plus today (Malaysia), the limit and the exchange rates for the preview |
| `POST /api/supplier/submissions` | submit (201), replay (200), 400 invalid, 409 duplicate pending |
| `GET /api/supplier/submissions` | my history, newest first |
| `POST /api/supplier/submissions/:id/withdraw` | only my own and only while pending; someone else's id gives 404 |

Other roles get 403; signed-out 401. Request bodies on these routes are limited to 16 KB (413).

## Pages

- `/supplier`: My items, with "Submit new price" per row.
- `/supplier/submit`: the form, with a live preview ("Latest: USD 0.6500 per 1 since 01.01.2025;
  change +12.30%"), warnings for a large change, a currency or unit change and a vague reason, a
  confirmation step, then "Price submitted — Pending".
- `/supplier/submissions`: history with status badges, submitted time (Malaysia), effective date,
  price, change, flags, reason, review reason, and Withdraw on pending ones.
