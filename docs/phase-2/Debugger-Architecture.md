# Debugger Architecture

## Selected stack

The existing CLI has no frontend package manifest, bundler, or framework dependencies. Phase 2 therefore uses the current Node.js Inspector plus local static HTML, CSS, and vanilla JavaScript. This keeps the production UI available without a development server or remote assets. React/TypeScript and a full application migration were not introduced because they would add a second build/runtime layer without an existing toolchain.

## Data path

```text
Codex Hooks / exec JSON / AgenZer lifecycle
                 ↓
       session-scoped monitor process
                 ↓
     private local JSONL append storage
                 ↓
 authenticated loopback Inspector API
                 ↓
     packages/analysis-core (pure JS)
                 ↓
 Session Explorer · Behavior Graph · Trace · Inspectors · Replay
```

The API continues to use the existing per-process bearer token, exact Host validation, loopback remote-address check, and optional exact Origin check. The token is initially carried in the URL fragment and removed from browser history by the frontend before API calls. Data APIs remain GET-only. The server serves only an explicit allowlist of three static files: `/`, `/debugger.js`, and `/debugger.css`.

## Workspace

- Left: searchable/sortable sessions, capture/monitor filters, native session metadata, Turn/Tool index, source coverage, and observation limits.
- Center top: bounded SVG graph with observed event nodes and derived Session/Turn/Tool nodes, pan and zoom controls, and relation evidence.
- Center bottom: windowed chronological trace, literal search, source/event/status/capture/time filters, live-follow toggle, and saved-event replay controls.
- Right: synchronized Event, Tool Operation, Observable State, and observed Context views; trace diff and local highlight-only watchpoints.
- Header/footer: Observe Mode, Monitor and Engine states, export selection, and local polling state.

Panel boundaries can be dragged. Selection in the graph or trace updates the inspector and replay cursor. Selecting an old trace event pauses follow in the UI; collection continues.

## API surface

Existing endpoints remain: `/api/sessions`, `/api/events`, `/api/correlations`. Additions:

| Endpoint | Purpose |
|---|---|
| `GET /api/engine/status` | Explicit `UNAVAILABLE`, null risk score |
| `GET /api/analysis/graph?session=…&max_events=…` | Bounded Behavior Graph JSON (maximum 1,000 events) |
| `GET /api/analysis/state?session=…&sequence=…` | State projection at an exact observed sequence |
| `GET /api/analysis/diff?left=…&right=…` | LCS-aligned comparison (maximum 400 events per side) |
| `GET /api/analysis/export?session=…&format=events\|graph\|state` | User-initiated local JSON download |

Every endpoint validates AgenZer session UUIDs and loads only the addressed file(s). `/api/events` accepts a bounded page size (1–2,000) and `after` sequence. All responses are no-store. No service sends telemetry or uploads traces.

## State synchronization and capture

The frontend keeps one selected AgenZer session and a chronological event array. New events are fetched by sequence and deduplicated by sequence number. Event IDs remain provenance identifiers; they are not used as a replacement for event order. Graph nodes point back to their source event index/ID. Search and filter operations affect presentation only.

Metadata content remains absent when the source did not capture it. Detailed content is rendered as text in inspectors and included in an export only after an explicit user click. URLs in event data are never opened or fetched.

## Engine boundary

Phase 2 exposes only an unavailable status response. No ScopeOracle model, prediction, risk score, network client, or mock prediction is registered. A future typed adapter should bind every result to `session_id`, `based_on_sequence_number`, `observed_at`, model version, and status; it must remain a separate prediction record rather than an event or authorization result.

## Limits

The static GUI is not browser-E2E verified in this environment. The list limits rendered trace rows to a moving window for large sessions; the graph limits events to 1,000; diff rejects traces over 400 events per side. The storage reader currently rereads/parses the entire session for each API request, so very long sessions or many simultaneous sessions may need an incremental reader in a later phase.
