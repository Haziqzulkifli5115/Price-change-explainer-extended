# Windows installer (designed, not yet built)

**Status: designed only.** Time ran out before the installer could be built and tested on a clean machine.
The system runs today with Docker (docs/runbook.md). This is the design, so the work can be finished.

| Part (SUBMISSION.md 3.2) | Design |
| --- | --- |
| Runtime | Portable Node.js 24 for Windows x64 (`node.exe`) copied into the install folder; no Node needed on the PC |
| Web page | `npm run build` output (`.output/`), served by `node .output/server/index.mjs` on `127.0.0.1` |
| Database | **PGlite** (embedded PostgreSQL, a folder in `%APPDATA%\PriceChangeExplainer\data`) through `drizzle-orm/pglite`, same schema and migrations as the server database. Needs one change: `server/utils/db.ts` chooses PGlite when `NUXT_DATABASE_URL` starts with `file:` (to be confirmed with the lecturer that PGlite counts as an embedded file database) |
| Launcher | `launcher.cmd` / small Node script: finds a free port from 3000, starts the server, opens the browser; closing the window stops the server |
| First-run pop-up | a `/setup` page served only to `127.0.0.1` and only until set up: AI key (masked, **Test key** button), model under Advanced, the two legacy folders (checked not empty) or **Use sample data**, and the first administrator (name, email, own password); writes `%APPDATA%\PriceChangeExplainer\settings.json`, never shown again in full |
| Settings loader | environment variables first, then `settings.json`, same names as `.env.example` |
| Sample data | `sample_data/` copied read-only next to the program |
| Not inside | no key, no `.env`, no accounts, no tests, no legacy data apart from the sample |
| Packaging | Inno Setup script `installer/pcx.iss` → `PriceChangeExplainer-Setup-<version>.exe`, Start-menu and desktop shortcuts; the uninstaller asks "Also remove my data?" (default no) |
| Release | `.github/workflows/release.yml` on a `v*` tag, Windows runner: `npm ci`, `npm run build`, download portable Node, `iscc installer\pcx.iss`, upload to the GitHub Release |

Windows will show "Windows protected your PC" for an unsigned installer: **More info → Run anyway**.
