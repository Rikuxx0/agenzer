# Event Correlation Study

## Correlation keys implemented

- AgenZer session: generated UUID, injected into the Codex child environment, used to route the hook to one local JSONL file.
- Native Codex session: hook `session_id`, retained in `native_session_id`.
- Turn: hook `turn_id`, retained under `correlation.turn_id` when supplied.
- Tool call: `tool_use_id`, retained as both source-native ID and `correlation.tool_call_id` for pre/post events.
- Event identity: AgenZer UUID; each stored event gets a monotonic per-session sequence under a file lock.

The AgenZer/native session mapping and start/completion item correlation were verified in one real `codex exec --json` run. The same Codex thread ID was attached to the `command_execution` start and complete events, both with item ID `item_3`. This is one sample only. No real hook pair was observed, so hook correlation remains unverified. Distinct pre and post observations remain separate records; no fuzzy merge by time/tool/arguments is performed. Process ID and timestamps do not prove native task identity.

## Lifecycle model

Launcher process events and hook-reported Codex session events are separate event types. A child frontend exit records the frontend process exit only. Native session end is recorded only when `SessionEnd` hook input arrives. Background task persistence after frontend disconnect, app-server ownership, and reconnect correlation remain UNKNOWN.
