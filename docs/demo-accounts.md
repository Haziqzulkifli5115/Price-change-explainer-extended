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
