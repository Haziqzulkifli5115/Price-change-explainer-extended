# Sign-in, roles and sessions (PR-6, PR-7)

## Accounts
- Roles: `supplier`, `item_manager`, `procurement`, `admin`. A supplier account is linked to one SAP
  vendor (`supplier_lifnr`) that must be known in SAP.
- No default account and no default password. The first administrator: `npm run create-admin`
  (Docker: `docker compose run --rm -it app node .output/server/scripts/create-admin.mjs`). It refuses
  when an active administrator exists. Further accounts: the admin page `/admin/users`.
- Passwords: argon2id (`@node-rs/argon2`, 19 MiB, 2 iterations), at least 12 characters, not the email.

## Signing in (`POST /api/auth/login`)
- One generic message for every failure, so the answer never tells whether an email is registered.
  An unknown email still costs one password check, so timing tells nothing either.
- 5 wrong passwords in a row lock the account for 15 minutes (`locked_until`, in the database); an
  admin can unlock it earlier. While locked, even the right password is refused.
- At most 10 attempts per minute per IP address, kept in memory: valid for ONE app instance (several
  instances would each count separately; use a shared store then). `NUXT_TRUST_PROXY=true` only
  behind a proxy that sets `X-Forwarded-For`.

## Sessions
- nuxt-auth-utils: a sealed (encrypted and signed) cookie `pcx-session`, `httpOnly`, `sameSite=strict`,
  `secure` unless `NUXT_COOKIE_SECURE=false`, 8 hours. Secret: `NUXT_APP_SECRET` (at least 32
  characters; the app refuses to start in production without it). Current nuxt-auth-utils derives
  the cookie key from Nuxt's `appSecret` and no longer reads `NUXT_SESSION_PASSWORD`.
- The cookie holds only: user id, role, supplier_lifnr, session_version.
- On EVERY request with a session the user is reloaded from the database
  (`server/middleware/02.session.ts`); the session is dropped if the account is disabled, its role
  changed, a supplier's vendor is no longer known in SAP, or `session_version` differs. The version
  goes up when an account is disabled or its password is reset, so its open sessions end at once.
- CSRF: on top of `sameSite=strict`, every POST/PUT/PATCH/DELETE must carry an `Origin` (or `Referer`)
  of this site (`server/middleware/01.csrf.ts`).

## Access control
- `requireUser(event)` (401) and `requireRole(event, ['admin'])` (403) in `server/utils/auth.ts`.
- `tests/unit/route-guard.test.ts` fails if any file in `server/api` does not call one of them
  before reading the body or the database. Public on purpose: `/api/health`, `/api/auth/login`.
- Pages declare their roles (`definePageMeta({ roles: [...] })`); `app/middleware/auth.global.ts`
  sends people to their own start page. This is only for a clear interface: the server decides.

## Admin API (admin only, all audited)
`GET /api/admin/users`, `POST /api/admin/users`, `POST /api/admin/users/:id/disable | enable | unlock | reset-password`,
`GET /api/admin/vendors`. An admin cannot disable their own account or the last active administrator.
