# Common Event Schema 0.2.0

Machine-readable definition: [`packages/schemas/event.schema.json`](../packages/schemas/event.schema.json).

Phase 0.1 extends the Phase 0.1.0 schema to 0.2.0. New fields include `native_session_id`, `occurred_at`, `correlation` (turn/tool call IDs), `source.adapter_version`, and `data_capture` classification. Existing Phase 0 fields remain compatible with the schema. Hook events carry the AgenZer session UUID plus Codex's native session ID. Unknown values stay `UNKNOWN`; inferred observations use `INFERRED`; generated alert fixtures use `MOCK`. A risk score is not an authorization decision.

The launcher, hook adapter, and `codex exec --json` stream adapter persist metadata by default. Detailed capture is an explicit per-session opt-in and records only source-specific allowlisted fields after best-effort redaction and size limits. Stream item IDs are retained as `correlation.item_id`, not misrepresented as native event IDs. `occurred_at` is null when Codex does not supply a reliable action timestamp; `observed_at` is the local collection time; `persisted_at` is set after durable append. Keep source identifiers and adapter versions; do not silently fill absent fields.

Schema version remains 0.2.0 with additive optional `persisted_at`. `event_id` identifies a normalized record; `source.native_event_id` is optional and preserves native correlation when provided. Tool/session correlation fields remain exact native identifiers; absence is not reconstructed from timing or tool name. `execution_status` describes observed lifecycle only, while `authorization_status` remains independently UNKNOWN unless an explicit request is observed.
