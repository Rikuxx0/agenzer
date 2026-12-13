# Phase 3 Temporal Integrity

For observation sequence `k`, the Connector builds a new immutable request from persisted events no greater than `k`, requires the anchor event to be the final prefix element, and stores the exact input event IDs and range. The Engine independently validates session ownership, strict ordering, duplicate IDs, event schema, and the anchor. The response must echo the same event IDs/range and anchor observation time before it is accepted.

Events arriving after request creation cannot mutate the JSON request object. They may make its eventual result stale; the Connector records `staleness.stale` and the latest observed sequence at result arrival. Alert policy suppresses stale results by default. Older responses remain historical records and do not overwrite a newer record or event.

The persisted-file tailer handles partial lines, duplicate sequence reads, truncation, ordering, gaps, and a capped 128-event prefix. Missing sequences, file changes, capture truncation, prefix windowing, and skipped inference requests are represented in observation metadata. The Engine never receives content that was not persisted or fields outside the allowlist.

The browser's Replay workspace only reads stored events and prediction history. It does not instantiate a Connector, start an Engine, infer again, or emit notifications.

