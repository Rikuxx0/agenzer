# Observable State Model

## Definition

For ordered stored events `E` and cursor `k`, the API returns `S_obs(k) = reduce(E[0..k])`. Future events are not passed into the prefix projection. The result is a deterministic description of recorded observations, not the LLM's hidden state, complete model context, complete OS snapshot, or current process liveness.

## Projected fields

- AgenZer session: observed start/end or `UNKNOWN`.
- Native session: observed native start/end or `UNKNOWN`.
- Frontend process: observed process start/exit/failure or `UNKNOWN`.
- Monitor: observed heartbeat/start, stop, degraded record, or `UNKNOWN`.
- Current observed Turn ID.
- Turn evidence status (`OBSERVED_STARTED`, `OBSERVED_ENDED`, or `UNKNOWN`) when a Turn lifecycle record exists.
- Most recent captured user prompt metadata/content.
- Tool operations with exact source identifiers, evidence event IDs, input/output when present, execution and authorization statuses, and pending/completed/failed evidence.
- Event count, sequence boundary, future-event exclusion count, and limitations.

The monitor projection uses an `OBSERVED_HEARTBEAT` label at the selected cursor. It does not apply wall-clock freshness during historical replay. The live Session Explorer separately uses 15-second freshness for active `ACTIVE`/`RUNNING` summaries.

## Unknown and incomplete records

Missing prompts stay unavailable. Metadata mode displays byte counts or metadata only when captured. A requested tool with no matching post event stays `PROPOSED`/`RUNNING` and pending. A post event with unknown status does not become successful. Authorization remains `UNKNOWN` absent explicit captured evidence. Missing times remain unavailable. The projection carries source event IDs and a limitation warning.

## Temporal safety

The API resolves an exact `sequence_number` to its ordered event index and invokes the pure reducer with that index. Invalid or absent sequences return HTTP 400. Exported state can be tied to a selected sequence. Automated synthetic tests verify the PreToolUse prefix does not include the later result. This is the temporal-leakage guard intended for future offline inference evaluation; it does not establish model observability.
