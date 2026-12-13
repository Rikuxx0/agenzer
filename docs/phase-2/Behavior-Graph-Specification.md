# Behavior Graph Specification

## Model

The graph is `G = (V, E)` over events that were actually stored and derived grouping nodes. It is not an LLM reasoning graph, complete context graph, causal model, or prediction.

### Nodes

- `event`: a recorded valid event. Unknown event types stay as event nodes. Duplicate event IDs still yield separate nodes and are listed in graph diagnostics.
- `session`: a derived AgenZer session grouping node.
- `turn`: derived from an observed Turn ID and native-session/session identity.
- `tool_operation`: derived only from an exact `tool_call_id` or `item_id` plus session/turn identity.
- `observation_gap`: derived display node when the configured graph event cap omits older events.

Derived grouping nodes include source event IDs. No inferred prompt, approval, tool, completion, or failure event is generated.

### Edges

| Edge | Evidence | Meaning |
|---|---|---|
| `OBSERVED_NEXT` | Positive sequence order | The first event was recorded before the second; not causation |
| `CONTAINS` | Same stored session, exact Turn ID, or exact operation ID | Derived hierarchy |
| `TOOL_CORRELATION` | Exact operation identity from `tool_call_id` or `item_id` | Observations share the explicit identifier; not causation |
| `EXPLICIT_PARENT` | Unique `correlation.parent_event_id` match | Parent identifier supplied by instrumentation; not a causal claim |

If a parent identifier is absent, duplicated, or outside the displayed graph cap, no parent edge is created. There are no `INFERRED_RELATION` edges in this phase.

## Layout and selection

The browser GUI renders a bounded SVG with Session → Turn → Tool Operation → Event columns. Event order controls vertical placement; derived grouping nodes are placed at the mean row of their child events. This deterministic layered layout is simple to inspect, has no external graph dependency, and avoids a force simulation that could imply relationships from visual proximity. Pan, zoom, fit, node selection, and edge evidence are supported. Selecting an event node or an aggregate node moves the shared trace/replay cursor and refreshes the Inspector.

The graph is capped at 1,000 events per response and defaults to the most recent 1,000 observations so a live or large session opens near its current activity. Older events are omitted from the graph response but remain in the full Trace. Event nodes carry their index in the full ordered trace so selection remains synchronized. The API reports `truncated_events`, shown sequence bounds, invalid rows, duplicate event IDs, and semantic descriptions. Export uses the same capped default.

## Performance trade-off

The layered layout is linear in graph size after analysis. It keeps all rendered nodes in an SVG and currently uses one `OBSERVED_NEXT` relation per adjacent event; source density can make long traces visually dense. Older events remain available in the trace and may be reached by selecting an event there. A later phase can add neighborhood expansion or type filtering after browser performance data is available.
