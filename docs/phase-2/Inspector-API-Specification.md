# Inspector API Specification

All routes are served by the existing AgenZer Node HTTP server on an ephemeral `127.0.0.1` port. The frontend sends `Authorization: Bearer <per-process-token>`. The server rejects non-loopback remotes and mismatched Host; when an Origin is present, it must exactly match the generated local origin. Only GET is accepted. Responses use `Cache-Control: no-store` and JSON responses use `X-Content-Type-Options: nosniff`.

## Routes

| Route | Request / response |
|---|---|
| `GET /` or `/index.html` | Local GUI with restrictive CSP (`default-src 'self'`, no object/base/frame ancestors) |
| `GET /debugger.js`, `/debugger.css` | Static allowlisted assets; no arbitrary path serving |
| `GET /api/sessions` | Session summaries, status freshness, provenance counts, and observed limitations |
| `GET /api/events?session=<uuid>&after=<sequence>&limit=<n>` | Ordered records after sequence, count, invalid-line count, pagination cursor, source counts; `1 <= n <= 2000` |
| `GET /api/correlations?session=<uuid>` | Existing exact correlation summary |
| `GET /api/analysis/graph?session=<uuid>&max_events=<n>` | Analysis graph with cap no greater than 1,000 |
| `GET /api/analysis/state?session=<uuid>&sequence=<n>` | Projection at a stored event sequence; omitted sequence means latest stored prefix |
| `GET /api/analysis/diff?left=<uuid>&right=<uuid>` | LCS comparison; at most 400 valid events per trace |
| `GET /api/analysis/export?session=<uuid>&format=events\|graph\|state[&sequence=<n>]` | Explicit local JSON download; detailed records may contain sensitive content |
| `GET /api/engine/status` | `UNAVAILABLE`, `engine_connected:false`, `risk_score:null` |

Invalid session UUID returns 400. Missing sessions return 404. Invalid analysis sequence or export format returns 400. Missing/invalid token returns 401. Non-loopback, unexpected Host, or wrong Origin returns 403. No route accepts user-controlled file paths, write operations, scripts, or operation execution.

## Compatibility and storage

Events remain version 0.2.0 JSONL; old records are read as stored and missing optional fields remain unavailable. Page responses filter by positive sequence number. The current implementation opens/parses the addressed JSONL for each request; it does not yet keep a tail cursor or incremental byte offset.

## Verification

The existing unit suite tests the authorization decision function. A temporary synthetic-session HTTP integration run verified static page/CSP delivery, 401 without a token, 403 for a mismatched Origin, session listing, event pagination, graph correlation, prefix state, diff, export, and Engine unavailable output. Browser execution remains unverified in this environment.
