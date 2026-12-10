# AgenZer Phase 0 — Final Feasibility Report

**Assessment date:** 2026-12-10 (Asia/Tokyo)  
**Decision:** **CONDITIONAL GO**  
**Target tested:** macOS 27.2.1 arm64, Node.js 26.13.1, npm 11.20.0, Codex CLI 0.172.0.

## 1. Executive Summary

A small native-process wrapper and a separate metadata-only lifecycle monitor are feasible. The PoC uses inherited standard streams and forwards child status, without PTY translation or changes to Codex configuration. Codex CLI exposes stable hooks in the installed feature list, and official documentation describes tool and lifecycle events, but no actual Codex hook or interactive session was run. Therefore the core condition of collecting an actual agent action event is not yet proven. A read-only session-log adapter is plausible but remains unverified because no test transcript was examined. Runtime intervention must remain a separate, limited research item.

Conditional Go is appropriate: the native launcher and local session bookkeeping path are technically plausible, while Phase 1 must first validate consented event collection and interactive TTY parity before building prediction or enforcement features.

## 2. Target Environment

See [Environment Assessment](Environment-Assessment.md). Existing higher-level requirements are in `docs/system_requirement.md`; the prompt refers to `docs/System-Requirements.md`. The filename mismatch is recorded without renaming the existing user file. No `AGENTS.md` or previous implementation was found.

## 3. Methodology

Inspected repository files and requirements; queried local OS/runtime/CLI version, executable path, CLI help, app-server help and feature flags; consulted current official Hooks and app-server docs; implemented a small launcher/monitor and schema; ran Node syntax and integration tests. Evidence categories are kept separate. No credentials or transcript content were inspected, and no configuration was modified.

## 4. Existing Interface Investigation

Local `codex --help` supports native interactive launch by default and shows `--no-alt-screen`, sandbox and approval options. Hooks are listed stable/enabled in `codex features list`. App-server supports stdio, Unix socket, and WebSocket transport in local help, while the subcommand is labeled experimental. Official hooks docs describe lifecycle and tool hooks, trust review, and limitations. Documentation may be newer than the installed 0.172.0 binary; actual event compatibility is not established.

## 5. Native CLI Launcher Evaluation

`apps/cli/agenzer.js run codex [args...]` resolves `codex` via PATH and launches it using `spawn` with inherited stdio/env/cwd. No shell is involved. A fake executable proved argv, stdout, and exit code pass-through. Interactive Codex TUI, tty resize, key bindings, terminal restoration, actual Ctrl+C and sandbox parity remain manual tests.

## 6. Background Monitor Evaluation

A separate Node child process writes session lifecycle events to per-session JSONL. The integration test verified unique session association and completion/failure event persistence. Monitor crashes, two live Codex sessions, and supervisor/restart behavior were not tested. It records only lifecycle metadata; this is not yet an agent behavior monitor.

## 7. Runtime Instrumentation Evaluation

Hooks are listed as stable/enabled locally. Official documentation describes `SessionStart`, `SessionEnd`, `UserPromptSubmit`, `PreToolUse`, `PermissionRequest`, `PostToolUse`, subagent and other events. Hook trust review is required; coverage is incomplete and failure behavior can be fail-open for some actions. Exact-version schemas and runtime timing were not verified on CLI 0.172.0.

## 8. Session Log Evaluation

Local session and archive directories exist, but their contents were not read. Official hook docs expose a transcript path but warn the transcript format is not stable. No saved test-session parser, partial-write handling, deduplication, or real-time tailer has been verified. FS-04 is blocked on a user-owned disposable test session and consented content inspection.

## 9. Runtime Intervention Evaluation

Official hooks provide candidate pre-tool and permission request integration points. Some synchronous hooks can deny or rewrite supported actions, but coverage and failure semantics prevent treating this as universal enforcement. No action was blocked or paused in a real session. AgenZer must not claim protect mode based on these results.

## 10. IPC and Storage Evaluation

PoC launcher-to-monitor IPC uses a private stdin pipe; events persist as JSONL under the user's local data directory with restrictive modes. Test verified this path. No Unix socket daemon was built. The inspector attempts a loopback HTTP server; this sandbox denied binding with `EPERM`, so a metadata-only terminal fallback was verified. SQLite was not selected; JSONL fits the minimal append-only prototype.

## 11. Alert and Debugger Activation Evaluation

`mock-alert` creates a visibly marked mock event and opens the session inspector command. The UI is read-only, escapes event output, and binds to loopback. HTTP render, browser navigation and OS notification click-to-session were not verified. No OS notification implementation exists in this PoC.

## 12. Fault Handling

Child exit code 23 was passed through and persisted as a failed session event. Syntax/usage failure is clear. Monitor termination, partial write/disk failure, UI open failure and notification failure were not injected. The terminal fallback path ran after loopback bind denial.

## 13. Security Assessment

No Codex config or security settings are modified. Launcher uses argv-based process execution and preserves caller environment/options. Logs exclude prompt and tool content, and files use user-only permissions. Same-UID tampering remains possible; observation is not a security boundary. Details: [Security Assessment](Security-Assessment.md).

## 14. Agent Capability Matrix

See [Agent Capability Matrix](../Agent-Capability-Matrix.md). Available interfaces and verified behavior are intentionally separated.

## 15. Architecture Decisions

Direct child process + inherited stdio; monitor child + stdin pipe; metadata-only JSONL; hooks as explicit opt-in future adapter; no PTY, app-server replacement, execution-control API, or SQLite. Full reasoning: [Architecture Decisions](Architecture-Decisions.md).

## 16. Known Limitations

No real Codex interaction or actual tool event was captured. No PTY fallback, hook installer, session log parser, notification, robust monitor supervision, or cross-session live event UI. Loopback UI is blocked in this sandbox. TUI parity remains unproven.

## 17. Unresolved Issues

1. Confirm native TTY/resize/Ctrl+C behavior in an interactive terminal.
2. On a disposable user-authorized session, verify hook event schemas, trust prompts, timing, failures and tool coverage for 0.172.0.
3. Confirm the exact session JSONL structure and safe retention approach without exposing unrelated history.
4. Determine local UI/notification behavior on a host permitting loopback binds.
5. Specify degraded monitoring and monitor-crash reporting.

## 18. Phase 1 Recommendations

Keep Phase 1 limited to launcher hardening, opt-in Codex hook adapter, metadata-first event normalization, read-only log ingestion behind an explicit setting, local storage, and health/degraded status. Require actual Codex evidence for one session lifecycle event and one tool event before claiming dynamic instrumentation. Defer predictive engine, factory, and enforcement.

## 19. Final Feasibility Assessment

The project is feasible as a staged local observer, subject to confirming the event source. Native CLI launch and session bookkeeping do not require weakening Codex controls. The defining “actual execution event capture” criterion remains unproven, so the result is Conditional Go rather than Go.

| ID | Verification | Status | Evidence | Limitation |
|---|---|---|---|---|
| FS-00 | Environment Assessment | PASS | REAL_ENVIRONMENT | No AGENTS.md; requirements filename case/name mismatch |
| FS-01 | Native CLI Launcher | PARTIAL | INTEGRATION_TEST | Codex TUI/manual controls not tested |
| FS-02 | Background Monitor | PARTIAL | INTEGRATION_TEST | Monitor fault recovery/concurrent sessions not tested |
| FS-03 | Runtime Instrumentation | PARTIAL | DOCUMENTATION | Actual hooks not executed |
| FS-04 | Session Log Analysis | BLOCKED | DOCUMENTATION | No consented test transcript inspected |
| FS-05 | Runtime Intervention | PARTIAL | DOCUMENTATION | No real denial/pause test |
| FS-06 | IPC and Storage | PARTIAL | INTEGRATION_TEST | HTTP bind blocked by sandbox; no UDS prototype |
| FS-07 | Alert and Debugger | PARTIAL | MOCK_TEST | Browser/notification path not verified |
| FS-08 | Fault Handling | PARTIAL | INTEGRATION_TEST | Only nonzero child exit and bind denial exercised |
| FS-09 | Security Assessment | PARTIAL | SOURCE_CODE | No adversarial test suite |
| FS-10 | Event Schema | PARTIAL | SOURCE_CODE | Native event normalization not verified |

## 20. Reproduction Instructions

Requirements: macOS, Node.js, installed Codex CLI on PATH. Run `./bin/agenzer run codex` to launch the installed CLI with normal terminal streams; append arguments after `codex` if needed. Run `./bin/agenzer` for the inspector, `./bin/agenzer mock-alert` for a clearly marked mock, and `node --test tests/phase-0.test.js` for integration checks. Set `AGENZER_DATA_DIR` to use a disposable trace directory. Set `AGENZER_NO_OPEN=1` to suppress opening the browser. Remove the configured AgenZer data directory to delete PoC traces; the default is `~/.local/share/agenzer/sessions`. This does not alter Codex configuration. Run manual verification items in [Test Results](Test-Results.md).

## Proposed requirement changes (not applied)

- State that the launcher preserves the existing CLI via inherited streams, while TTY parity requires platform-level verification.
- Treat hook instrumentation as opt-in and version-pinned; explicitly acknowledge incomplete coverage and fail-open cases.
- Separate process lifecycle telemetry from agent action-event capture in acceptance criteria.
- Require an explicit consent/data-classification policy before retaining prompt, tool argument, result, or transcript data.
- Define degraded monitor status and avoid representing Observe Mode as enforcement.
