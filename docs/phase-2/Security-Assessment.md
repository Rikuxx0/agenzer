# Phase 2 Security Assessment

## Trust boundary and local data

The GUI treats stored prompts, tool inputs/outputs, identifiers, timestamps, and payload fields as untrusted data. It never executes event content, uses `innerHTML`, or auto-opens/fetches event URLs. Dynamic labels and JSON use `textContent`; SVG node labels use SVG `textContent`. The HTML references only same-origin local JS/CSS. A structural test guards against common HTML execution sinks; it is not a substitute for browser XSS testing.

The existing server remains loopback-only, checks remote address and exact Host, validates a supplied Origin, and requires a per-process bearer token for GET APIs. The root/static assets are local; analysis/data endpoints require the token. The HTML sets a restrictive CSP, `nosniff`, `no-referrer`, and `no-store`. Browser script removes the fragment from history before any API request. The server maps only a fixed asset allowlist and validates all session identifiers with the existing UUID pattern.

Storage retains restrictive private directory/file permissions, no-follow file opening, session-specific JSONL files, line limits, and append locking. The monitor uses a bounded IPC queue. No third-party UI dependency, remote font, telemetry endpoint, Engine connection, or outbound trace upload is present.

## Resource limits

- Event record: 1 MiB maximum; existing detailed field limit: 64 KiB.
- API page: 2,000 events.
- Graph: 1,000 event nodes.
- Diff: 400 events per trace.
- Trace DOM: a 300-row visible window for large traces.
- Context Inspector: last 100 relevant records before the cursor.
- Watchpoint: user-entered literal text, maximum 120 characters, local highlight only.

These limits reduce rendering/analysis spikes but do not cap the total on-disk session size or full-file read/parse cost. The JSONL reader currently reads the complete session per API request. One OS user can read/modify their own local files and process memory; the tool does not claim protection from same-user processes or tampering.

## Status and semantics

Missing/stale heartbeat evidence remains `UNKNOWN`; explicit stop/degraded/exit evidence is kept separate. Historical replay says that a heartbeat was observed at the cursor, not that a process is alive now. `persisted_at` is sampled immediately before JSONL serialization/append, not a durable-flush timestamp. Authorization status remains an independent recorded field. The Phase 2 Watchpoint only marks observations and cannot stop, deny, or resume an operation.

## Security verification

- Existing regression unit test covers loopback, Host, Origin, method, and bearer checks.
- New unit test checks safe text renderer structure and no dynamic HTML/eval sinks.
- Synthetic API integration observed `401` without a token and `403` for an unexpected Origin, plus no-store/CSP on the static page.
- Synthetic analysis tests cover graph bounds, exact ID grouping, malformed/duplicate records, literal watchpoints, and cursor temporal integrity.
- A real Codex 0.175.0 `exec --json` run in a disposable read-only project captured a synthetic secret marker in Detailed mode: three events were flagged redacted and the raw marker was absent from stored details. This checks the Exec JSON source only; real Hook-source redaction was not re-run. No browser E2E XSS/fuzz test ran because the browser automation host was unavailable.

## Residual risks

1. The token-bearing fragment is printed in the launch URL to the user's terminal; it is ephemeral and removed from the page URL after load, but terminal/session capture could retain it.
2. Full-file reads and per-second polling can raise I/O and CPU for large or numerous sessions.
3. Detailed Capture can contain sensitive material even after best-effort redaction. GUI export is explicit, but exported files are the user's responsibility.
4. Browser rendering and keyboard/pointer behavior have not been validated in a real browser this turn.
5. `persisted_at` is a writer timestamp before append, without an fsync guarantee; it must not be treated as durable-media commit time.
