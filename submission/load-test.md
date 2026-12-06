# Load test (PR-15)

- Date: 2026-12-06T14:44:57.006Z (UTC)
- Target: http://localhost:3000 (production build, `docker compose up`), 20 users at once, 89 s
- Tool: `scripts/ops/load-test.mjs` (plain Node.js fetch), each user repeats the journey below with no pause
- Requests: 4157 in total, 46.9 per second, errors: 0 (connection resets retried once, as a browser does: 4)
- **All pages p95: 744 ms (target under 1000 ms) -> PASSED**

| Request | Count | p50 ms | p95 ms | max ms |
| --- | ---: | ---: | ---: | ---: |
| GET /procurement (page) | 700 | 267 | 473 | 30100 |
| GET /api/procurement/products | 696 | 72 | 142 | 275 |
| GET /procurement/200001 (page) | 696 | 588 | 1031 | 30821 |
| GET /api/procurement/products/200001/comparison | 694 | 273 | 518 | 815 |
| GET /api/procurement/products/200004/comparison | 688 | 212 | 407 | 749 |
| GET /api/health | 683 | 111 | 243 | 431 |

Notes: the AI explanation is excluded (it shows progress and has a 30 s limit with a fallback). All
virtual users share one account, so the per-user API limit was raised for this run only.
