# Codex Capability Matrix — Phase 0.1 / Codex CLI 0.175.0

`Available` is based on the installed CLI surface or official documentation. `Verified` means exercised against the installed Codex in an actual agent session. Mock launcher observations do not count as Codex event verification.

| Capability | Source | Available | Verified | Timing | Limitations |
|---|---|---|---|---|---|
| Native CLI launch | Local CLI 0.175.0 + user report + regression test | Yes | User reports manual launch; fake CLI passes | LIVE | Native TUI parity not rerun by agent |
| Session start/end hooks | Tag source / official docs | Yes | No | LIVE / DELAYED | Requires trust review; SessionEnd is not frontend exit |
| Frontend attach/detach | — | Unknown | No | UNKNOWN | Not observed |
| Native session ID | Tag source | Hook schema has `session_id` | No | LIVE | No real hook payload |
| User prompt | Tag source / official docs | `UserPromptSubmit` | No | LIVE | Adapter stores byte count only |
| Tool requested / args | Tag source | `PreToolUse` | No | PRE_EXECUTION | Adapter discards arguments; partial coverage |
| Tool completed / result | Tag source | `PostToolUse` | No | POST_EXECUTION | Adapter discards result; execution outcome remains UNKNOWN |
| Tool call ID | Tag source | `tool_use_id` in tool hooks | No | LIVE | Correlation code tested with fixtures only |
| Approval request/result | Official docs | `PermissionRequest` documented | No | PRE_EXECUTION | No decision handling implemented |
| Structured CLI event stream | Local CLI 0.175.0 help + one AgenZer run | `codex exec --json` | Yes (one run) | LIVE | Noninteractive; does not instrument TUI mode |
| Historical session log | Directory metadata | Session directories exist | No | HISTORICAL | No target rollout parsed |
| Pre-execution denial | Source/docs | Some hook control outcomes | No | PRE_EXECUTION | No policy/denial implementation or test |
| Pause/resume | Local app-server help | App-server protocol | No | LIVE | Alternative integration, not transparent TUI tap |
| Inspector activation | User-reported manual test | Loopback server works per report | Partial (user report) | DELAYED (3s refresh) | No real event rendered |
