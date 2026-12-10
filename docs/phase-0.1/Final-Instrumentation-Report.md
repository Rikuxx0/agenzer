# AgenZer Phase 0.1 — Final Instrumentation Report

**Date:** 2026-12-10 (Asia/Tokyo)  
**Decision:** **CONDITIONAL GO — transparent native-TUI instrumentation remains unproven.**  
**Actual Codex events acquired by this agent:** **Yes, through noninteractive `codex exec --json`; none through interactive TUI Hooks.** One real run produced 9 native JSONL events, including a command execution start/completion pair, and AgenZer persisted 12 total events with native/AgenZer session correlation. The TUI hook path remains unverified. Developer-reported manual TUI/Inspector checks are recorded separately.

## 1. Executive Summary

Phase 0.1 adds a versioned metadata-only Hook adapter and a Codex `exec --json` stream adapter. One real noninteractive Codex tool execution was observed and persisted through AgenZer, with matching native thread and item IDs across start/completion. Unit and integration tests pass. This agent did not install/trust interactive TUI hooks or open Inspector on its actual trace; the session log format was not parsed. Coverage and latency remain unmeasured. A subsequent user-reported manual TUI result is appended below and separately attributed; the original agent-run result remains Conditional Go.

## 2. Phase 0 Baseline

Phase 0 launcher, monitor, JSONL store, inspector, mock alert and docs remain. Phase 0 regression tests pass. The developer reports having run the real native Codex launcher and Inspector on a regular macOS terminal; this is USER_REPORTED_MANUAL_TEST. The Phase 0 report's local version was 0.172.0; current CLI is 0.175.0.

## 3. Target Environment

macOS 27.2.1 build 26B131, arm64; Node v26.13.1; npm 11.20.0; Codex 0.175.0 at `/opt/homebrew/bin/codex` → `/opt/homebrew/Caskroom/codex/0.175.0/bin/codex`. No credentials or config contents were inspected. See [Baseline Assessment](Baseline-Assessment.md).

## 4. Codex CLI Interface Investigation

Local help exposes `codex exec --json` for noninteractive JSONL output, and `codex app-server` with stdio/Unix socket/WebSocket endpoints. App-server is still labeled experimental by local help. These are structured interfaces, but using them instead of the ordinary TUI changes the execution surface. The version-tagged Hooks source defines relevant IDs and event inputs. The official hook trust screen must approve non-managed hooks; no trust bypass was used.

## 5. Hook Adapter Implementation

`apps/monitor/codex-hook.js` supports SessionStart, SessionEnd, UserPromptSubmit, PreToolUse, PostToolUse and PermissionRequest. It bounds input, validates session and hook identifiers, maps event categories and persists only metadata. It is not configured automatically. A metadata-only test configuration and trust procedure are in the manual guide.

## 6. Session Log Adapter

No Session Log Adapter is implemented. Transcript path is exposed to hooks, but the exact rollout serialization and live update rules were not verified against an AgenZer-owned test session. Do not scan or select arbitrary history. See [Session Log Study](Session-Log-Study.md).

## 7. Event Normalization

Schema 0.2.0 adds `native_session_id`, `occurred_at`, `correlation`, `adapter_version`, and data capture classification. Unknown execution and authorization states stay UNKNOWN. Prompt bytes may be counted; prompt/tool content is omitted. Unit tests use synthetic payloads.

## 8. Session and Tool Call Correlation

AgenZer UUID is inherited by the launched Codex child. In one real JSON-stream run, native thread ID and AgenZer session ID were correlated, and `command_execution` start/completion events shared item ID `item_3`. Hook `session_id`, `turn_id`, and `tool_use_id` mappings remain fixture-tested only. Shared append storage sequences launcher and hook records under a per-session lock.

## 9. Native Task Lifecycle Analysis

Launcher process start/exit and Codex session start/end are represented as separate events. Local 0.175.0 reports shared daemon auto-start enabled and exposes `--no-daemon`. If an existing daemon services the new CLI, hooks may not inherit the launcher environment; normal-mode AgenZer/native-session correlation is therefore unresolved. The manual test uses `--no-daemon`. Frontend detach, native thread state, background task persistence and reattach are unresolved. A frontend exit does not imply a task ended.

## 10. Live Event Collection

The real `exec --json` stream emitted nine lines; AgenZer forwarded them unchanged to stdout and normalized/persisted all nine. The run exited 0. Hook events append directly to the same session JSONL but were not exercised with live Codex. `exec --json` is noninteractive and cannot be treated as transparent TUI capture.

## 11. Inspector Integration

The existing inspector reads session JSONL and automatically refreshes. The developer reports loopback HTTP works in a normal macOS terminal. This agent did not open Inspector on the real trace before its temporary data was deleted, so real event rendering remains unverified.

## 12. Instrumentation Coverage

One `exec --json` sample captured one actual command execution start/completion pair, with all 9 emitted JSONL records normalized and persisted in that sample. This is not a statistical coverage measure. No real hook event was acquired. General loss, duplicate, latency or resource metrics cannot be reported.

## 13. Latency and Performance

The stream supplied no usable action timestamp for the command pair, so action-to-observation latency is unknown. `observed_at` is captured when the adapter processes each line. Three-second browser refresh interval is implementation configuration, not a measured end-to-end latency.

## 14. Security Assessment

Hook adapter drops prompt, arguments and result content; validates IDs/events; caps input/events at 1 MiB; writes within a per-user AgenZer directory with restricted modes. Without AgenZer context it becomes a no-op so it does not disrupt native execution, but the session is unobserved. Codex sandbox and trust are unchanged. Same-UID tampering remains possible. Real hook execution, disk failure and concurrent crash scenarios are untested.

## 15. Fault Handling

Synthetic malformed/unsupported input is rejected; launcher regressions pass. No actual monitor kill or disk-full scenario was injected. Hook errors write to stderr and return nonzero, leaving Codex's own failure handling intact.

## 16. Updated Capability Matrix

See [Agent Capability Matrix](../Agent-Capability-Matrix.md). Available (source/docs) and verified (actual events) are separated.

## 17. ScopeOracle Integration Readiness

Identifiers and ordered metadata fields are compatible candidates, but default data omits semantic prompt/tool content and `occurred_at` is null. No ScopeOracle input contract was available. Compatibility and prediction utility are not established. See [ScopeOracle Readiness](ScopeOracle-Integration-Readiness.md).

## 18. Architecture Decisions

Keep native CLI launch; use opt-in hooks for transparent event capture; metadata-only JSONL; no automatic hook installation; no App Server replacement; no private rollout parser. See [Architecture Decisions](Architecture-Decisions.md).

## 19. Known Limitations

No real Hook or session-log event, no actual live Inspector event, no general event coverage/latency metrics, and no notification/intervention verification. One noninteractive stream correlation was observed; Hook correlation remains unverified. Hook configuration needs developer review and trust in a disposable project.

## 20. Unresolved Issues

1. User must manually review/trust the hook handler in Codex `/hooks` and run the harmless test.
2. Confirm the same AgenZer session UUID and native session ID appear in persisted records.
3. Confirm `PreToolUse` and `PostToolUse` share `tool_use_id` on an actual tool run.
4. Confirm native session log path and whether frontend disconnect leaves a running task.
5. Measure coverage and timing with actual reference events.

## 21. Phase 1 Recommendations

Do not begin full Phase 1 collection or make GO claims until the manual test produces at least one actual pre/post tool event and Inspector displays it. Then implement only a version-pinned read-only rollout tailer if hooks do not supply required result data. Maintain metadata mode as default; detailed mode needs a distinct user consent and retention policy.

## 22. Final Feasibility Assessment

At the time of this agent-run assessment, the TUI Hook path had not been evidenced by this agent. **CONDITIONAL GO** was the original result. The subsequent user-reported manual TUI evidence is recorded in the addendum below and supports scoped use, but does not establish shared-daemon behavior or independent reproduction.

| ID | Verification | Status | Evidence | Limitation |
|---|---|---|---|---|
| FS-11 | Baseline Assessment | PASS | REAL_ENVIRONMENT, USER_REPORTED_MANUAL_TEST | Manual claims not re-run |
| FS-12 | Hook Adapter | PARTIAL | SOURCE_CODE, UNIT_TEST | This agent did not trust/run a real hook; later developer report is in addendum |
| FS-13 | Session Log Adapter | NOT TESTED | DOCUMENTATION | No parser; target transcript unavailable |
| FS-14 | Event Normalization | PARTIAL | REAL_ENVIRONMENT, UNIT_TEST | One noninteractive source only |
| FS-15 | Session Correlation | PARTIAL | REAL_ENVIRONMENT, UNIT_TEST | One item pair; no hooks |
| FS-16 | Live Collector | PARTIAL | REAL_ENVIRONMENT, USER_REPORTED_MANUAL_TEST | Exec JSON agent-run; TUI Hook result user-reported |
| FS-17 | Deduplication | PARTIAL | UNIT_TEST | No source duplicate/replay test |
| FS-18 | Inspector | PARTIAL | USER_REPORTED_MANUAL_TEST | Later developer report says TUI events were displayed; this agent did not repeat it |
| FS-19 | Coverage/Latency | PARTIAL | REAL_ENVIRONMENT | One sample; no general metrics |
| FS-20 | Security/Faults | PARTIAL | SOURCE_CODE, UNIT_TEST | Runtime hook/fault tests pending |
| FS-21 | Runtime Intervention | NOT TESTED | — | Optional |
| FS-22 | Notification | NOT TESTED | — | Optional |

## 23. Reproduction Instructions

Run `node --test tests/phase-0.test.js`. For real hooks, follow [Manual Verification Guide](Manual-Verification-Guide.md) in a regular interactive macOS terminal; do not skip Codex's hook trust review. Remove only the temporary test project's hook config and the matching AgenZer session data afterward. No global Codex settings are changed by the Phase 0.1 code.

## Subsequent user-reported manual-test addendum

The Phase 1 request supplies a later interactive test result: Codex CLI 0.175.0 was launched with `--no-daemon` in a disposable project with project-local Hooks reviewed and trusted by the developer via `/hooks`. Inspector reportedly displayed AgenZer lifecycle, SessionStart, UserPromptSubmit, PreToolUse and PostToolUse observations. The developer reports matching AgenZer/native session IDs, native turn ID and Pre/Post `tool_use_id`; tool name Bash; 152 prompt bytes; and 512 ms between Hook `observed_at` timestamps. `occurred_at` was null, so 512 ms is neither tool duration nor measured source-to-observation latency. Classification: **USER_REPORTED_MANUAL_TEST**. This does not change the report above's statement that this agent did not run or trust the Hook configuration, and does not establish shared-daemon support.
