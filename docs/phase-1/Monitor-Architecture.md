# Monitor Architecture

```text
Codex process / Hook process
        |
  Codex Adapter --> Capture Policy --> Event Normalization
        |                                  |
        +---- lifecycle JSONL pipe --------+
                                           v
                               Session-scoped monitor child
                                validation + ordered storage
                                           |
                                      JSONL store
                                       /      \
                           CLI / read APIs   Inspector poller
```

The monitor pipeline is deliberately a small set of in-process modules rather than microservices. Hook input and Exec JSON each have source adapters. Lifecycle events arrive over a private pipe. Storage validates UUID session boundaries, serializes concurrent appenders, assigns sequence numbers and restricts permissions. The local event bus is an in-process publish/subscribe interface; the independent Inspector currently reads persisted JSONL through a loopback read-only API and refreshes once per second.

## Session lifecycle

Launcher, frontend, monitor and native-task states are distinct in `SessionManager`. Persisted lifecycle records distinguish `SESSION_STARTED` (legacy-compatible AgenZer record), `MONITOR_STARTED`, `AGENT_PROCESS_STARTED`, `AGENT_PROCESS_EXITED` / `SESSION_FAILED`, `MONITOR_STOPPED` and `MONITORING_DEGRADED`. Hook lifecycle uses `NATIVE_SESSION_STARTED` / `NATIVE_SESSION_ENDED`, avoiding the Phase 0.1 ambiguity where both AgenZer and native start appeared as `SESSION_STARTED`.

Frontend exit never asserts native task completion by itself. TUI process exit leaves native task state UNKNOWN; the Exec JSON adapter marks a task completed/failed only when it observes the matching terminal turn event. There is no detach/reattach manager; shared-daemon and resumed-task routing stay degraded/unverified.

## Correlation and duplicates

`correlation.js` groups observations only by exact native session, turn, and tool-call/item identifiers and records the basis. It does not infer identity from time or tool name. Duplicate detection flags repeated observation IDs; records from different sources remain separate observations and are never merged or deleted automatically. Missing identifiers remain missing.

## Health and backpressure

Input lines and events are capped at 1 MiB; detailed payload is capped at 64 KiB. The launcher-to-monitor queue is limited to 1,024 events and 4 MiB; overflow emits a `MONITORING_DEGRADED` record with the dropped count if the monitor pipe remains writable. Storage uses a lock with timeout. Malformed individual monitor records are skipped without terminating the session monitor. Full disk, monitor crash while Codex runs, automatic restart and detailed health IPC remain limitations; persisted records and CLI status do not claim ACTIVE where no live process check exists.
