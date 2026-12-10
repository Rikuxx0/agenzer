# Common Event Schema 0.2.0

Machine-readable definition: [`packages/schemas/event.schema.json`](../packages/schemas/event.schema.json).

Phase 0.1 extends the Phase 0.1.0 schema to 0.2.0. New fields include `native_session_id`, `occurred_at`, `correlation` (turn/tool call IDs), `source.adapter_version`, and `data_capture` classification. Existing Phase 0 fields remain compatible with the schema. Hook events carry the AgenZer session UUID plus Codex's native session ID. Unknown values stay `UNKNOWN`; inferred observations use `INFERRED`; generated alert fixtures use `MOCK`. A risk score is not an authorization decision.

The launcher, hook adapter, and `codex exec --json` stream adapter persist metadata-only events. Prompt text, tool commands/arguments, and tool results are discarded. Stream item IDs are retained as `correlation.item_id`, not misrepresented as native event IDs. `occurred_at` is null when Codex does not supply a reliable action timestamp; `observed_at` is the local collection time. Keep source identifiers and adapter versions; do not silently fill absent fields.

Schema versioning: additive compatible fields require a minor version; breaking required-field or semantic changes require a new major schema. `event_id` identifies a normalized record; `source.native_event_id` is optional and preserves native correlation when provided.
