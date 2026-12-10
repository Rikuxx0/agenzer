# Codex Capability Matrix — Phase 1

Runtime availability is detected by `doctor`. Historical verification and provenance are separate; user-reported manual results are not agent-reproduced tests.

| Capability | Runtime availability | Verification | Condition / limitation |
|---|---|---|---|
| Native CLI launch | Detected executable | SYNTHETIC_TEST; USER_REPORTED_MANUAL_TEST | argv/exit regression tested with fake CLI; TTY parity reported, not repeated this turn |
| Hook event schema | Hook support feature detected | USER_REPORTED_MANUAL_TEST | Trusted project Hooks under `--no-daemon`, per Phase 1 request |
| Shared daemon Hook routing | Unknown | NOT TESTED | Hook missing launcher context intentionally no-ops; degraded/unobserved |
| SessionStart/SessionEnd | Adapter supports both | USER_REPORTED_MANUAL_TEST for startup path | SessionEnd not reported/reproduced; native lifecycle uses distinct event names |
| Native session ID | Hook adapter field | USER_REPORTED_MANUAL_TEST | Report says matched; no current-turn real Hook |
| Prompt metadata | Hook adapter field | USER_REPORTED_MANUAL_TEST | 152 byte count reported; metadata omits body |
| PreToolUse/PostToolUse | Hook adapter supports | USER_REPORTED_MANUAL_TEST | Report says matching tool_call_id; no current-turn real Hook |
| PermissionRequest | Adapter supported | NOT TESTED | Recorded as pending; no decision handling |
| `codex exec --json` | `doctor` detects `--json` help | REAL_ENVIRONMENT in Phase 0.1 | One successful historical run; noninteractive only |
| Detailed capture | Implemented in Hook/Exec adapters | SYNTHETIC_TEST | Real Codex detailed capture not tested |
| Session logs/transcripts | Unknown | NOT IMPLEMENTED | No private rollout parser or history scan |
| Exact correlation | Implemented for native IDs | SYNTHETIC_TEST + USER_REPORTED_MANUAL_TEST | Cross-source observations kept distinct; no fuzzy match |
| Local Inspector API | Implemented | SYNTHETIC_TEST only this turn | Socket bind returned EPERM in sandbox; real listener/UI not independently verified |
| Data store | JSONL implemented | SYNTHETIC_TEST | Concurrent appends, UUID/path validation, local deletion tested |
| Pre-execution denial/pause/resume | Unavailable | NOT IMPLEMENTED | No runtime control endpoint |

Inspector refresh interval is 1 second by implementation; it is not a measured end-to-end latency.
