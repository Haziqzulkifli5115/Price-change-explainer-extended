# Data protection (PR-17, Malaysia PDPA 2010 and its 2024 amendments)

| Point | How this system handles it |
| --- | --- |
| What personal data | Only user accounts: name, work email, role, the SAP vendor a supplier user belongs to, password hash, sign-in times. No phone numbers, addresses or IDs. Supplier companies' prices and remarks are business data, not personal data. |
| Purpose (notice and choice) | Signing in and recording who submitted or approved a price (audit duty). Users are told this when their account is created. |
| Minimum data | The account form asks only for name, email and role. The AI receives no names of people, no emails and no user ids (`server/procurement/evidence.ts`; checked by a test). Logs hold user ids and roles, never emails, passwords or keys. |
| Disclosure | The AI provider (OpenAI) receives only the evidence facts (item, supplier company, prices, remark words). No other third party. |
| Retention | Active accounts: while the person works with the company. Disabled accounts: kept 7 years with the audit log (tax and audit records), then deleted by the administrator. Backups: 30 days. AI run log: 12 months. |
| Security | argon2id hashes, lockout, httpOnly sameSite cookies, role checks on every route, HTTPS behind a reverse proxy, database not exposed, backups stored securely. |
| Access and correction | A user can ask an administrator to see or correct their name and email. The audit log itself is never edited (it is a legal record); corrections are new entries. |
| Breach | Revoke keys, rotate `NUXT_APP_SECRET` (signs everyone out), notify the Personal Data Protection Commissioner and affected users as the 2024 amendment requires. |
| Data processor | If hosted in the cloud, the hosting contract must cover PDPA processor duties. |
