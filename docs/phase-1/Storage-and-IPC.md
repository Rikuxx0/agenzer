# Storage and Local IPC

## Store choice

Keep JSONL: appends are the dominant operation, the existing monitor/hook share a lock-protected append path, and the project needs no external database dependency. SQLite would help richer filtering and atomic multi-record transactions but would require migration and native/runtime dependency decisions without current query evidence. Storage functions form the adapter boundary for a future migration.

Per-session files are `<uuid>.jsonl` and `<uuid>.sequence`; directory mode is 0700 and event/sequence/backup files are 0600. UUID syntax is checked before constructing paths. Symlink/non-regular session logs are rejected; append uses no-follow flags where supported. Invalid or cross-session lines are skipped and counted by read APIs. Writes are size-limited, lock-serialized and sequence-numbered. Old 0.1.0/0.2.0 JSONL remains readable without rewrite.

## CLI operations

List, read, export and delete are scoped to AgenZer-owned session files. Export to a path uses exclusive creation and mode 0600; stdout export is explicit. `delete` requires `--yes` and removes only the matching JSONL and sequence. No bulk deletion, Codex history deletion, retention scheduler or content migration is implemented.

## IPC

The Inspector has a loopback HTTP read API: session list, session events and exact-ID correlations. It supports GET only, rejects non-loopback peers, requires exact Host and same-origin checks when Origin is present, and uses a random per-process bearer token delivered in a URL fragment (not sent in HTTP requests). No CORS is enabled. API operations cannot launch commands or change policy. Same-UID local processes can inspect process/browser state and can tamper with local files; this is not a privilege boundary.

Event delivery to the Inspector uses one-second polling over persisted JSONL, which supports reconnect/re-read but is not a streaming SSE subscription. `LocalEventBus` is available inside the monitor core; cross-process push and slow-client queue metrics are deferred. Socket binding was denied with EPERM in this sandbox, so actual HTTP listener behavior is not verified here.
