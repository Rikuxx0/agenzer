# Final Refactoring Report

Date: 2026-12-14

## Summary

This pass made four bounded responsibility extractions and declared Factory dependencies. It preserves existing CLI/API behavior and the native Codex protocol while improving test seams. It is a first maintainability pass, not a wholesale decomposition of the largest files.

## Findings and changes

- Separated WebSocket frame observation from App Server RPC-to-event mapping. `codex-app-server.js` continues to export `SOURCE`, `MAX_MESSAGE_BYTES`, `MAX_PENDING_RPC_REQUESTS`, `WebSocketObserver`, `CodexAppServerAdapter`, `mapAppServerMessage`, and `normalizeItemType`.
- Moved App Server RPC interception, server approval relay, ID collision checks, and internal interruption request correlation to `apps/cli/app-server-rpc-gate.js`. `app-server-bridge.js` retains the existing `ServerRequestGate` and frame-encoder exports.
- Moved persisted-event sanitization, exact App Server Thread isolation, ScopeOracle prefix construction, Engine response validation, and failure reason mapping to `apps/monitor/prediction/connector-contract.js`. The existing Connector module continues to re-export the same helpers. The duplicate ScopeOracle event allowlist is now a single shared set.
- Moved loopback API authorization, constant-time token checks, JSON body size/content validation, and response security headers into `apps/cli/api-security.js`. `agenzer.js` still re-exports `authorizeApiRequest` for existing consumers.
- Added `tests/refactoring.test.js` for authorization, response headers, and JSON parser limits and shape checks.
- Added a pinned Factory requirements overlay and included it in the npm package file list. No external package was installed.
- Added audit, plan, architecture, verification, and final reports.

## File and responsibility changes

| Area | Before | After | Effect |
| --- | ---: | ---: | --- |
| CLI entrypoint | `agenzer.js`: 1,190 lines | 1,165 lines; new `api-security.js`: 34 lines | Extracted authorization and HTTP helpers; the entrypoint still owns launch orchestration and UI route dispatch. |
| App Server bridge | `app-server-bridge.js`: 413 lines | bridge: 282 lines; new RPC gate: 144 lines | Split RPC gating/correlation from process/socket lifecycle; combined count is 426 lines. |
| App Server monitor | `codex-app-server.js`: 316 lines | adapter: 144 lines; new protocol mapper: 182 lines | Split framing from RPC mapping. Combined count is 326 lines, including new module documentation and imports/exports. |
| Prediction connector | `connector.js`: 519 lines | connector: 396 lines; new contract module: 132 lines | Isolated pure input/output validation; combined count is 528 lines. |
| API/helper compatibility tests | none for the extracted modules | new test file: 76 lines | Added direct checks for security helpers, RPC/contract compatibility exports, and input validation. |
| Factory requirements | no Factory manifest | new `requirements-factory.txt` | Pinned NumPy, scikit-learn, and scikit-learn runtime dependencies. |

No measured cyclomatic-complexity tool was configured or added, so no numerical complexity delta is claimed. The verified duplicate ScopeOracle event allowlist was consolidated; no broader duplicate-code metric was established. The CLI, prediction connector, debugger, and Factory training files remain large and are documented as follow-up candidates.

## Compatibility and safety

- No Event Schema, Prediction Schema, public API route, CLI command, Settings field, Authorization Context rule, saved-data format, notification policy, Model Registry entry, model, checkpoint, feature, score, threshold, or Sandbox/Approval Policy was changed in this refactoring pass.
- Existing CLI exports and App Server module exports were retained.
- Native thread correlation remains identifier-based; prompt text is not used to merge Threads.
- Stale or unavailable predictions remain ineligible for interruption. RPC acknowledgement remains distinct from confirmed interruption. Automatic interruption remains default-off, and ScopeOracle remains a risk estimate rather than an authorization decision.
- The audit's CommonJS relative-require scan found no internal cycles. The scan does not cover computed/dynamic imports.

## Verification status

See [Verification-Log.md](Verification-Log.md). The final Node suite added six tests and passed 122/127; the same five local Engine/Debugger `EPERM` failures seen in the baseline remained. Engine Python tests passed 18/18. Factory tests remained 6/7 because the managed package index could not be resolved during the approved temporary install attempt. Swift helper build and ad-hoc signature verification passed, but this does not verify macOS notification authorization or click delivery.

## Remaining debt and unverified behavior

- `agenzer.js` (1,165 lines), `connector.js` (396), `debugger.js` (596), and `training.py` (347) still contain multiple related responsibilities. Further extraction should follow focused behavior tests rather than line-count-only splitting.
- No static unused-code or calibrated complexity analyzer is configured. Dynamic entrypoints and research tools were not removed.
- Factory tests need the pinned packages available. The approved isolated-venv install was attempted, but the configured managed package index failed DNS resolution; no packages were installed, and the temporary venv/cache were removed.
- A fixed-input ScopeOracle before/after score comparison and live Engine/TUI verification were not possible in this environment. The model/runtime and mathematical source were not changed.
- macOS notification authorization and click-to-Debugger behavior were not revalidated at runtime.
