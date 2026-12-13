# Phase 2 Baseline Assessment

## Repository and runtime

- The project is a dependency-free CommonJS Node.js CLI. There is no root `package.json`, frontend build system, or installed browser automation package.
- The existing Inspector is implemented inside `apps/cli/agenzer.js`; storage, event normalization, hook adapters, and schemas live under `apps/monitor` and `packages/schemas`.
- Existing CLI commands and the Phase 1 monitor process were retained. The Debugger is static local HTML/CSS/JavaScript served by that Inspector.
- Verification host for this phase: macOS arm64, Node.js v26.13.1.

## Baseline and regression evidence

Before the Phase 2 additions, `node --test tests/*.test.js` passed 22/22 tests. After the additions, it passed 36/36 tests. Synthetic fixture tests cover the analysis core and selected security properties. A read-only HTTP integration check against two synthetic sessions in `/private/tmp` also passed; it verified authentication rejection, Origin rejection, pagination, graph construction, temporal state projection, diff, export, and unavailable Engine response.

The normal sandbox initially rejected the loopback listener with `EPERM`. API integration checks were run against temporary synthetic sessions and later against two new ephemeral real Codex `exec --json` traces stored under `/private/tmp`; no existing user session files were read. The browser automation host was unavailable, and no local Chromium/Playwright executable was found, so visual browser E2E and interaction checks were not run.

Codex CLI 0.175.0 completed a Metadata run and a Detailed run in the disposable read-only fixture project. Both produced 16 valid AgenZer records and zero invalid JSONL lines. The metadata trace contained no detail fields and both traces received `persisted_at` on append. The detailed run captured four detail-bearing events; three were marked redacted and the raw synthetic secret marker was absent. The `codex_exec_json` adapter recorded tool start/completion and the graph/state API parsed its exact correlation evidence. This does not exercise interactive Hook routing.

## Inherited Phase 1 evidence

The earlier Codex 0.175.0 macOS `--no-daemon` and trusted project-hook results are **USER_REPORTED_MANUAL_TEST** evidence copied from the Phase 1 request. They are not newly observed in this phase. The scoped manual results include 10 detailed events, exact native session/turn/tool call IDs, and a 108 ms observed Pre/Post timestamp interval. `occurred_at` was null; the interval was not an execution-duration measurement.

## Residual issues addressed

- Inspector session summaries now derive `ACTIVE`/`RUNNING` only from a recent recorded heartbeat or start observation. Stale/missing evidence remains `UNKNOWN`; explicit degraded/stop/process-end events remain distinct.
- Launcher and monitor heartbeats are persisted every five seconds during a managed run. These observations improve state freshness; they do not prove a process is alive at a later wall-clock time.
- Every newly appended record, including Hook records, receives `persisted_at` from the storage append path. This is sampled immediately before JSONL serialization/append, not after fsync. Historical records are not rewritten.
- Live event reads accept an `after` sequence and a bounded page limit. The current storage reader still parses a session file to serve each request.

## Remaining baseline limitations

Shared-daemon Hook routing, simultaneous real Codex sessions, PermissionRequest handling, Metadata content omission in a real GUI, detailed-capture redaction with synthetic secrets, and real Codex live browser updates were not revalidated. See [Manual Verification Guide](Manual-Verification-Guide.md).
