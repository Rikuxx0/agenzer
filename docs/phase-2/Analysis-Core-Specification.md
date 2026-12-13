# Analysis Core Specification

Package: `packages/analysis-core` (CommonJS, deterministic, UI-independent).

## Trace normalization and grouping

`orderEvents(events)` ignores malformed values while reporting their input indexes. Valid events sort by positive integer `sequence_number`; equal/missing sequence values retain input order. Repeated `event_id` values are reported. Unknown string-valued event types remain valid observations.

`buildTraceModel(events)` groups Turns by native session (or AgenZer session fallback) plus Turn ID. Tool Operations group only when an exact `tool_call_id` or `item_id` is present, with a `call:`/`item:` namespace, native session, and Turn ID in the identity. Tool name and timing are not join keys. Each operation retains its event list, pre/post observations, correlation basis, status, and observed interval. Pre without post is `POST_NOT_OBSERVED`; post without pre is `POST_OBSERVED`; a failed event is `OBSERVED_FAILED`. An observed post event is not a success or authorization decision.

## Public functions

| Function | Contract |
|---|---|
| `orderEvents(events)` | Stable normalized event order plus malformed/duplicate-ID findings |
| `operationIdentity(event)` | Exact operation identity, or null if no usable native session and operation ID |
| `buildTraceModel(events)` | Turn and Tool Operation indexes with source event references |
| `buildBehaviorGraph(events, options)` | Bounded graph with evidence-bearing edge semantics |
| `reconstructObservableState(events, cursor)` | Deterministic projection from event indexes `0..cursor` only |
| `TraceReplay` | In-memory seek/step/prefix controller over recorded events |
| `searchEvents(events, options)` | Literal case-insensitive search plus allowlisted exact filters |
| `compareTraces(a, b)` | LCS alignment and field difference records; capped at 400 events per trace |
| `evaluateWatchpoints(event, rules)` | Literal observation highlight results only |

## Provenance and error behavior

Derived Tool/Turn operations and graph nodes retain originating event IDs where available. Malformed rows are skipped from analysis but counted. Duplicate event IDs remain visible as separate graph event nodes; ambiguous `parent_event_id` references are not linked. Unknown fields are not synthesized. The API reports invalid JSONL line counts from the storage reader.

## Complexity controls

- Graph construction receives at most 1,000 displayed events through the HTTP API. It uses maps for node indexes and reports omitted event count.
- Diff uses `O(n*m)` LCS time and `O(n*m)` typed-array storage for `n,m <= 400`, then reports unavailable above that cap.
- Trace DOM rendering keeps a window of up to 300 rows when the trace exceeds 300 events.
- Detailed payload size remains bounded by existing capture policy (64 KiB detail limit and 1 MiB event-record limit).

## Known limits

The current reducer rebuilds the trace model for each state query. This is fast in the measured synthetic 10,000-event fixture but is linear in the loaded trace. Search is literal (no regex/Redos path) and scans available event metadata/details in memory. The browser front end implements presentation-level filtering directly over the same recorded fields; its interaction behavior awaits browser E2E verification.
