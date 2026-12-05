# Demo accounts (sample-data mode only)

For trying the system without real users, `npm run seed:demo` creates four accounts. It works ONLY
when `NUXT_DEMO_MODE=true`, and refuses otherwise (also in production). A normal installation has no
accounts at all until an administrator is created with `npm run create-admin`.

| Email | Role | Linked supplier |
| --- | --- | --- |
| `demo.supplier1@example.com` | Supplier | the first SAP vendor in the imported data (lowest LIFNR, e.g. 0000100001 MAJU TRADING SDN BHD) |
| `demo.supplier2@example.com` | Supplier | the second SAP vendor (e.g. 0000100002 PERKASA INDUSTRIES SDN BHD) |
| `demo.itemmanager@example.com` | Item manager | |
| `demo.procurement@example.com` | Procurement | |

**Password**: the same for all four, **printed by the script**. It is `NUXT_DEMO_PASSWORD` if set,
otherwise a new random one every run. Running it again resets the four passwords and re-enables them.

```powershell
npm run import
```
```powershell
$env:NUXT_DEMO_MODE = "true"; npm run seed:demo
```

Docker: `docker compose run --rm -e NUXT_DEMO_MODE=true app node .output/server/scripts/seed-demo.mjs`.

The run is recorded in the audit log (`demo_accounts_seeded`). The supplier accounts must point to
vendors known in SAP, so import the legacy data or the sample first.

## Demo submissions

```powershell
$env:NUXT_DEMO_MODE = "true"; npm run seed:demo -- --submissions
```

Docker: `docker compose run --rm -e NUXT_DEMO_MODE=true app node .output/server/scripts/seed-demo.mjs --submissions`.

This also creates PENDING price submissions for the two demo suppliers, made from **their real 2027
quotes in the imported price lists**: the same price, currency, price unit and effective date, with
the price-list remark as the reason. Nothing is invented:

- A quote that the normal rules would refuse is skipped and listed (a blank remark such as "-", a
  remark under 10 characters such as "increase", an effective date already in the past, a quote still
  waiting for the supplier's reply).
- Each quote has a fixed idempotency key, so running it again creates no duplicates.
- The script prints which flags the real quotes produced. With the current legacy data the demo
  suppliers have a vague reason ("Annual increment") but **no quote above 30%** and **no quote in a
  currency other than SAP's** (no supplier in the whole price list has one), so the script says so
  instead of making one up. Submit a large change by hand to see that flag.

Each demo submission is written exactly like a real one: an audit row (`submission_created`, actor =
the demo supplier) and a notification for the item managers.
