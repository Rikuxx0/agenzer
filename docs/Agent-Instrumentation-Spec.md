# Agent Instrumentation Specification (Phase 0.1)

## Evidence boundary

Phase 0 target was Codex CLI 0.172.0; the Phase 0.1 baseline was 0.175.0. The version-tagged [0.175.0 hook schema source](https://github.com/openai/codex/blob/rust-v0.175.0/codex-rs/hooks/src/schema.rs) is the source reference; trust review is described at [Codex Hooks](https://learn.chatgpt.com/docs/hooks). The Phase 1 request reports a successful trusted project Hook test under `--no-daemon`; classify that as USER_REPORTED_MANUAL_TEST, not this turn's real-environment reproduction. The shared-daemon path remains unverified.

## Interfaces

| Interface | Inputs / outputs | Timing and failure | Phase 0 disposition |
|---|---|---|---|
| Lifecycle command hooks | One JSON object on stdin; JSON or text on stdout; process exit status | Synchronous by default, configurable timeout. Non-managed hooks require trust review. | Project setup is opt-in; Hook adapter implemented. Developer reports trusted no-daemon TUI verification. |
| `PreToolUse` | Session/turn/cwd/model/permission fields plus tool name/input; handler response may block/rewrite some calls | Runs before supported local tool calls; error/timeout or malformed responses may fail open. Tool coverage is incomplete. | Candidate for constrained future policy; not a complete enforcement boundary. |
| `PermissionRequest` | Approval request context; handler may answer supported permission decisions | Invoked around approval requests; requires explicit user trust. | Not tested. Preserve Codex approval defaults. |
| `PostToolUse` | Tool call/result context for supported tool paths | After tool completion; cannot undo completed effects. | Candidate for audit events; sensitive payload minimization required. |
| `SessionStart` / `SessionEnd` | Session ID, transcript path (nullable), cwd, event-specific source/reason | Session lifecycle hooks; SessionEnd may occur after close/idle and is not an immediate process-exit event. | Candidate for correlation; not wired in by PoC. |
| Transcript path | Hook input may expose a transcript path | Docs explicitly say transcript format is not a stable hook interface. | Read-only adapter is a research option; format/version pinning required. |
| `codex exec --json` | JSONL event records on stdout | Local v0.175.0 help confirms the option; one actual stream was acquired through AgenZer. | Noninteractive only; not an invisible TUI tap. |
| App-server protocol | Newline-delimited JSON over stdio or other configured transport; structured protocol events | Official programmatic interface for hosting/controlling Codex, but replacing native TUI with app-server client changes user experience. | Not selected for transparent launcher. Experimental label in local CLI help. |

## Event policy

Store only observed metadata by default. Prompt bodies, tool arguments/results, transcript contents and credentials can contain secrets and are excluded from the lifecycle PoC. A future user-enabled hook adapter must record source, original event identifier where present, collection time, truncation/redaction state, and hook/config version. Do not infer hidden reasoning or authorization from model text. Prediction risk and authorization decision remain separate fields.

## Hook Adapter

`apps/monitor/codex-hook.js` accepts SessionStart, SessionEnd, UserPromptSubmit, PreToolUse, PostToolUse and PermissionRequest. It requires AgenZer session context, rejects unsupported/oversized input, and appends to the matching JSONL. Metadata is default. Detailed capture is explicit, per-event allowlisted, best-effort redacted and bounded. PreToolUse is PROPOSED; PostToolUse is COMPLETED without asserting success; permission is PENDING. See `docs/phase-1/Manual-Verification-Guide.md`.

`apps/monitor/codex-exec-json.js` parses `codex exec --json` line events while forwarding the original stdout bytes unchanged. This structured mode has been exercised once against Codex 0.175.0; it is not the native interactive TUI path.

## Per-session enablement

Hook setup is project-local, dry-run by default, merge-preserving, and requires `--apply`; existing file backups are created. The user must review and trust via `/hooks`; trust is never automated. `codex exec --json` is a separate noninteractive structured path, not transparent TUI instrumentation.
