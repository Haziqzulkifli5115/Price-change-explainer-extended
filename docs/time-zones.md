# Time zones: the Malaysia time rule

The company works in Malaysia time: **Asia/Kuala_Lumpur, UTC+8, no daylight saving time**. Every
business date in this system follows these rules.

## The rules

1. **Effective dates are calendar dates in Malaysia time.** "01.01.2027" means 1 January 2027 in
   Malaysia. It is stored in a `DATE` column (no time, no zone) and handled in code as the text
   `'2027-01-01'`, so no conversion can ever shift it by a day.
2. **"Today" is computed on the server, in Malaysia time.** It is never taken from the browser: a
   supplier's laptop may have the wrong clock or be set to another zone. The server sends its "today"
   to the page, and the page uses only that value (for the date picker's earliest date and the
   messages). The server checks again on every submission.
3. **A price takes effect at 00:00 Malaysia time on its effective date**, which is 16:00 UTC on the
   day before. A price with effective date 01.01.2027 applies from 31.12.2026 16:00 UTC.
4. **Instants (when something happened) are stored as `timestamptz`** (an exact moment, saved in UTC)
   and **shown in Malaysia time**, e.g. "Submitted 06.12.2026 14:05".

## What this means for a supplier

- The effective date may be **today or later**, up to **18 months ahead**, where "today" is the date
  in Malaysia right now.
- At 23:30 UTC on 6 December it is already 07:30 on **7 December** in Malaysia, so 06.12 counts as
  "in the past" and is refused, and 07.12 is accepted. (A unit test checks exactly this.)
- A supplier in another country picks the Malaysian calendar date. The form says so: "Dates are in
  Malaysia time; today is 06.12.2026."

## How it is implemented

`shared/time.ts` (used by the server and the pages):

| Function | Does |
| --- | --- |
| `malaysiaToday(now)` | the Malaysian calendar date at that instant: the UTC time plus 8 hours, date part |
| `addMonths(date, n)` | calendar months, day clamped to the month's end (used for "18 months ahead") |
| `effectiveFrom(date)` | the instant a price starts: `date` at 00:00 +08:00 |
| `formatDate`, `formatMalaysiaDateTime` | "DD.MM.YYYY" and "DD.MM.YYYY HH:MM" in Malaysia time |

Malaysia has used UTC+8 all year since 1982, so a fixed offset is used instead of the time zone
database. The result does not depend on the server's own zone (the Docker image runs with `TZ=UTC`)
or on the ICU data installed with Node.

**Comparisons use the date text.** "Is this price in force on D?" is
`valid_from <= D <= valid_to` (SAP conditions) or `effective_date <= D` (approved submissions), with D
a Malaysian calendar date. The exchange rate used to compare prices is the latest one valid on or
before today (Malaysia).

If the company ever works across zones, change `malaysiaToday` and `effectiveFrom` only; the stored
dates stay valid because they are already Malaysian calendar dates.
