# Phase 3 Baseline Assessment

## Repository state and compatibility

Phase 2.2 sources and local uncommitted Phase 2 work were retained. No `AGENTS.md` was present. Before Phase 3 edits, `node --test tests/*.test.js` passed 46 tests. Node was v26.13.1 on macOS arm64; Python was 3.13.7. The repository has no package manifest or frontend build system. FastAPI was unavailable, so the Engine uses Python's standard library and adds no packages.

## Event paths

`monitorMain` publishes launcher lifecycle and `codex exec --json` events through `LocalEventBus` after appending them. Hook handlers append directly to the session JSONL from a separate process and do not pass through that bus. The Engine Connector therefore tails the persisted per-session JSONL, which covers both paths and makes persisted records the evidence boundary.

The tailer resumes by byte offset, holds partial JSON lines until their newline, detects file truncation and sequence gaps, ignores already observed sequence numbers, and limits each prefix to 128 sanitized event records. It does not copy `payload.details`, prompt text, commands, or tool output to the Engine.

## Prior constraints retained

- `agenzer run codex` remains the default launcher flow.
- Metadata capture remains the default; detailed capture stays explicit.
- Hook Trust remains under the developer's control.
- No Codex sandbox, approval, daemon, or global configuration setting is changed.
- Event schema 0.2.0 remains unchanged. Predictions and alerts are separate records.
- Existing Japanese/English localization and the five Phase 2.1 workspaces remain.

