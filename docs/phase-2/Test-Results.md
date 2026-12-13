# Phase 2 Test Results

## Automated regression

Command: `node --check apps/cli/agenzer.js`, `node --check apps/debugger/public/debugger.js`, then `node --test tests/*.test.js`.

Latest result: **38 passed, 0 failed** (22 inherited Phase 0/1 tests and 16 Phase 2 tests). The Phase 2 tests cover ordering/malformed/duplicate events, exact Tool Operation identity, pre/post gaps, graph node/edge semantics and caps, replay cursor, future-event exclusion, unknowns, diff categories and cap, literal search, observation-only watchpoints, fresh/stale lifecycle states, storage `persisted_at`, session tool ID namespace separation, and safe renderer structure.

The suite does not instantiate a browser DOM, simulate actual pointer/keyboard input, or claim real Codex activity. API authorization decision logic is also covered by the inherited Phase 1 test.

## Synthetic HTTP integration

A temporary directory under `/private/tmp` held two synthetic detailed sessions. The running loopback server was checked with read-only requests; the temporary listener was closed and fixture directory removed afterward.

- Static root: HTTP 200 with same-origin script/style CSP.
- Missing API token: HTTP 401.
- Wrong Origin: HTTP 403.
- Sessions: 2 returned.
- Event page: 3 rows with `has_more=true`.
- Behavior Graph: derived Tool Operation and exact, non-causal Tool Correlation present.
- State projection at `TOOL_REQUESTED`: pending operation and no future output; one future event excluded.
- Diff between fixtures: `AVAILABLE`, with modified record.
- Graph export: HTTP 200 attachment.
- Engine: `UNAVAILABLE`, risk score null.

This is synthetic API integration evidence, not browser E2E.

## Real Codex environment

Codex CLI **0.175.0** was available. In an isolated `/private/tmp` project, two ephemeral `codex exec --json` runs used the AgenZer launcher, read-only sandbox, and synthetic fixture only. The first used Metadata Capture; the second used Detailed Capture and printed a synthetic `TEST_SECRET=synthetic-only` marker.

- Metadata run: 16 stored events, zero invalid JSONL lines, `codex_exec_json` and AgenZer lifecycle sources, observed tool start/completion, and `persisted_at` on all records. Metadata detail content was omitted. At pre-tool state, one later event was excluded and no tool output was present.
- Detailed run: 16 stored events, four events with detailed fields, three marked redacted. No stored detail included the synthetic marker in raw form; tool result content was captured. These checks validate the current `codex exec --json` adapter, not interactive Hooks.
- The real trace was read through the authenticated local analysis API. The monitor ended `STOPPED`; the launcher ended `EXITED`. The temporary trace files were deleted after verification.
- Codex printed nonfatal warnings about the existing local configuration/MCP environment; both task invocations exited successfully. No Codex configuration or trust settings were changed.

This is new **REAL_ENVIRONMENT** evidence for the CLI/adapter/API path. It is not browser interaction or GUI E2E evidence.

## Browser and real runtime

Browser E2E: **not run**. The computer-use browser host returned “unavailable”; no local Chromium/Playwright executable was present. The normal command sandbox rejected loopback bind with EPERM, but integration checks ran with approved local loopback access.

The earlier macOS Codex 0.175.0 interactive TUI and trusted Hook observations are inherited as **USER_REPORTED_MANUAL_TEST**. They are distinct from the new `codex exec --json` **REAL_ENVIRONMENT** checks. The step-by-step TUI/Hook/browser verification is in [Manual Verification Guide](Manual-Verification-Guide.md).

## Performance

Synthetic 100 / 1,000 / 10,000 event results are recorded in [Performance Evaluation](Performance-Evaluation.md). Browser render time and actual Codex overhead were not measured.
