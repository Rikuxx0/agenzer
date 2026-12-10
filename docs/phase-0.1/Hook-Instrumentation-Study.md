# Hook Instrumentation Study

## Target and sources

Target CLI: 0.175.0, selected executable `/opt/homebrew/bin/codex`. Local `codex exec --help` and `codex app-server --help` were inspected. Version-tagged source review: [Codex `rust-v0.175.0` hook schema](https://github.com/openai/codex/blob/rust-v0.175.0/codex-rs/hooks/src/schema.rs). Current event locations, trust review, and matcher limitations are documented in [Codex Hooks](https://learn.chatgpt.com/docs/hooks). Current documentation is not necessarily version-pinned; the release-tagged source is the stronger 0.175.0 schema reference.

The installed CLI supports `exec --json`, which emits JSONL to stdout in noninteractive mode. It was run through AgenZer against a disposable directory with a harmless `pwd` action. Nine native JSONL event records were normalized and persisted along with three AgenZer lifecycle events. This proves the noninteractive stream path; using it replaces the native TUI interaction mode, so ordinary `run codex` does not switch into it automatically.

## Documented hook interface

The version-tagged source defines command hook inputs including `session_id`; event-specific `turn_id`; for `PreToolUse` and `PostToolUse`, `tool_name`, `tool_use_id`, and tool data; `hook_event_name`; `cwd`; `model`; and permission mode. `PostToolUse` input exposes `tool_response`. This is source-code evidence for the tagged version, not an observed run. The handler input is JSON on stdin. Non-managed hooks require Codex trust review; this project does not bypass that review.

| Hook | Normalized event | Capture mode | Timing / limitation |
|---|---|---|---|
| SessionStart | SESSION_STARTED | Metadata | Startup event; actual runtime untested |
| UserPromptSubmit | USER_PROMPT | Prompt byte count only | Prompt text discarded |
| PreToolUse | TOOL_REQUESTED | Tool name and native IDs | Pre-execution; no input body stored |
| PostToolUse | TOOL_COMPLETED | Tool name and native IDs | Post-execution; result body discarded; success/failure left UNKNOWN |
| PermissionRequest | APPROVAL_REQUESTED | Tool name/permission mode if supplied | Approval outcome not assumed |
| SessionEnd | SESSION_ENDED | Reason if supplied | Hook lifecycle may not match frontend exit |

## Adapter implementation

`apps/monitor/codex-hook.js` accepts one bounded JSON object, validates the AgenZer UUID context and supported hook name, drops prompts, tool arguments, and tool responses, and appends metadata to the matching session JSONL. Shared storage allocates sequence numbers under a short-lived file lock so launcher and hook records do not race. Hook stdout stays empty; errors go to stderr. AgenZer passes its session ID and storage directory only to the launched Codex child. If a shared daemon invokes the hook without that context, it drains input and exits successfully without recording, so Observe Mode does not block Codex; that run is unobserved.

No hook configuration has been installed. No actual hook fired or reached the hook adapter; the real events came from `codex exec --json`, not Hooks. Hooks require a disposable project-scoped setup and developer review/trust in `/hooks`. See [Manual Verification Guide](Manual-Verification-Guide.md).

Local CLI help also offers `--no-daemon`; the feature list reports `daemon_auto_start stable true`. Because a pre-existing shared daemon may not inherit the current AgenZer launch environment, the manual test explicitly uses `--no-daemon` to test UUID routing. AgenZer does not force this option on normal runs.

## Failure behavior

Malformed or oversized input is rejected. If the adapter fails, the hook process exits nonzero and Codex may report it; the adapter does not return a blocking decision. Storage lock timeout/write failure is surfaced as hook failure. No automated trust or fail-open policy changes are made.
