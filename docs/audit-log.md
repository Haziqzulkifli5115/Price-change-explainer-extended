# Audit log (PR-4)

Every security-relevant action adds one row to `audit_log`: who (`actor_user_id`, `actor_role`),
what (`action`, `entity_type`, `entity_id`), the values before and after (`old_value`, `new_value`,
JSON), an optional `reason`, the time (`at`) and the request id (`request_id`, the same id as in the
JSON server log and the `X-Request-Id` response header).

| Action | When |
| --- | --- |
| `login_success`, `login_failed`, `account_locked`, `logout` | Sign-in. A failed sign-in keeps the real reason (`unknown_email`, `wrong_password`, `locked`, `disabled`, `vendor_not_in_sap`), which the person never sees. |
| `user_created`, `user_disabled`, `user_enabled`, `user_unlocked`, `password_reset` | Admin page, with old and new values |
| `admin_bootstrapped`, `demo_accounts_seeded` | `npm run create-admin`, `npm run seed:demo` (actor role `system`) |
| `submission_created` | A supplier submits a price: the new submission (price, currency, unit, date, the price it replaces, change, flags) as new value, the supplier's reason as reason |
| `submission_withdrawn` | A supplier withdraws a pending price: status before and after, optional reason |
| `submission_approved`, `submission_rejected` | An item manager decides: the submission before, the decision after (recomputed previous price, change, flags, re-check differences); reason = the note / the rejection reason |
| `price_changed` | With every approval: entity `price` `<vendor>/<item>`, old = the price in force it replaces, new = the new price and effective date; reason = the supplier's reason |
| `sap_export_created`, `sap_export_downloaded` | An SAP export batch is created (file name, rows, SHA-256, submission ids) or downloaded again |
| `sap_reconciled` | Each import: which exported prices SAP confirmed, which still wait, which are not updated (actor role `system`) |

**Written in one place**: `server/utils/audit.ts` (`writeAudit`). It drops any field whose name looks
like a password, hash, token, secret, cookie or session, at any depth, so these never reach the log.
Admin changes write the change and its audit row in the same transaction: both or neither.

## Unchangeable, enforced by the database

Migration `0002_auth_audit.sql` adds a trigger that raises an error on `UPDATE`, `DELETE` and
`TRUNCATE` of `audit_log`, whoever sends them (the app, psql, a bug). Rows can only be added.
`tests/integration/auth.test.ts` checks this.

The trigger can still be dropped by the table's owner or a superuser. In production, also take the
rights away from the app's database user:

```sql
-- As the database owner / superuser, once, after the first start (migrations have created the table).
-- app_user = the user in NUXT_DATABASE_URL.
REVOKE UPDATE, DELETE, TRUNCATE ON audit_log FROM app_user;
REVOKE TRIGGER ON audit_log FROM app_user;
```

Stronger: let a separate owner role own the tables, and give the app only what it needs:

```sql
CREATE ROLE pcx_owner LOGIN PASSWORD '...';   -- runs migrations
CREATE ROLE app_user  LOGIN PASSWORD '...';   -- the running app
ALTER TABLE audit_log OWNER TO pcx_owner;
GRANT SELECT, INSERT ON audit_log TO app_user;
GRANT USAGE ON SEQUENCE audit_log_id_seq TO app_user;
```

The app runs migrations at start-up, which needs table-owner rights; with the split roles, run the
migrations with the owner's URL (for example `npm run import` or a one-off start) and start the app
with the restricted user.

## Reading it

Administrators: **/admin/audit**, a read-only, filterable view (action, role, entity, dates; 50 per page).

```powershell
docker compose exec db psql -U app_user -d price_explainer -c "select at, actor_role, action, entity_id, reason, new_value from audit_log order by id desc limit 20"
```
