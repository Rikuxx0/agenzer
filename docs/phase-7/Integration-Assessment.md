# Phase 7 — Integration Assessment

**Date:** 2026-12-13 JST

## Existing system

Phase 7 reuses the current Node launcher, session-scoped Monitor/JSONL storage, Hooks and Exec JSON adapters, Codex App Server Bridge, authenticated local Engine, ScopeOracle runtime, prediction/alert history, local Debugger, Runtime Security Controller, and opt-in Factory. The root repository remains dependency-light; the optional ScopeOracle implementation and its research assets remain separate.

The Phase 4.3 and Phase 5 reports remain the authority for prior App Server, Thread-correlation, approval-relay, and narrow Controller observations. Phase 6 remains experimental: Legacy Fold 1 reproduction is exact, but the candidate did not demonstrate predictive improvement.

## Gaps addressed

- Added `agenzer codex` as the standard launch path while preserving the advanced `agenzer run` path and `agenzer` Debugger entry point.
- Codex Help/Version now bypasses AgenZer services. Arguments remain argv elements and are never joined into a shell command.
- Interactive App Server selection is gated to the locally verified Codex CLI `0.177.3`; `codex exec --json` uses the existing JSON adapter. Other command shapes or versions record reduced lifecycle capability. App Server startup failure before TUI startup falls back once to lifecycle-only observation.
- Removed Engine readiness waiting from the agent launch path. Engine status changes are recorded; Engine failure does not become SAFE or Mock.
- Added per-session private Engine leases. A last session stops an Engine only when AgenZer created it for automatic use; manual Engine starts persist. Explicit stop refuses while an AgenZer session lease remains active.
- Added user-local symlink install/uninstall scripts and version/package metadata.

## Safe defaults and boundaries

Metadata capture remains the default. Controller/enforcement, notifications, Mock prediction, training, and model promotion remain off unless explicitly configured. ScopeOracle Detailed Capture and Authorization Context are not inferred. User project/global Codex configuration and Hook trust were not changed. No ScopeOracle files were modified.

## Acceptance summary

| Area | Result | Evidence / limitation |
| --- | --- | --- |
| Basic CLI and argv | PASS | Phase 7 tests and local link test |
| Native Codex App Server TUI | PASS | Codex 0.177.3; real harmless TUI session and clean exit |
| Engine non-blocking / reuse | PASS with limits | Real candidate load and inference; lease tests; abrupt SIGKILL recovery is manual |
| Legacy ScopeOracle | PASS for prior baseline | Phase 4.3 report: 5 predictions; 3 available before the next semantic event; small sample |
| Candidate live compatibility | PASS, experimental | 3 available predictions in one TUI; every prefix was `gapped`; no promotion or quality claim |
| Thread/session isolation | LIMITED | One session contained two distinct App Server Threads and two different prompt fingerprints; no cause inferred; prefixes remained gapped |
| Engine failure isolation | PRIOR PASS; not reinjected in Phase 7 | Phase 4.3 real TUI test; Phase 7 unavailable-Engine and shared-lease regressions passed |
| Approval round-trip | PRIOR PASS; unchanged | Phase 4.3 actual TUI approval/denial records and RPC tests; not repeated in Phase 7 |
| Debugger | PASS | Browser E2E and bilingual screenshot |
| macOS Notification | UNAVAILABLE | Test helper returned `authorization_denied`; no notification was shown and click was not tested |
| Runtime prevention | NOT ESTABLISHED | Controller remains off by default and does not mediate all operations |

See the [final integration report](Final-Integration-Report.md) for release decision and residual limitations.
