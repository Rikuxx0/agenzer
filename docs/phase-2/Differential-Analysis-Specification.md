# Differential Analysis Specification

The optional Inspector Diff selects a second saved AgenZer session and calls `compareTraces` with both stored traces. The implementation uses a deterministic Longest Common Subsequence over `(event_type, tool_name)` signatures. It reports `MATCHED`, `MODIFIED`, `ADDED`, and `REMOVED` entries. Matched signatures compare payload details/metadata, execution status, authorization status, observation status, capture mode, redacted/truncated flags, and instrumentation source.

LCS uses `O(n*m)` time and typed-array memory and is restricted to 400 events per trace. Larger traces return `UNAVAILABLE` rather than starting an unbounded comparison. Tool input/output differences are available only when captured. The response includes source and capture-mode coverage on both sides and warns that capture gaps and model nondeterminism affect comparisons.

This alignment is useful for finding different recorded event/tool sequences; matching tool name/type does not prove semantic equivalence. Differences do not prove that a prompt or environment change caused an action difference. Exporting traces or diff details remains a local explicit action; there is no automatic external transmission.

## Limits

The current signature is event type plus tool name, not Turn-aware edit distance or full Tool Operation identity. The UI reports differing entries and changed fields, but does not yet provide side-by-side prompt and output panes or export a standalone diff JSON document. Treat this as an initial research comparison, not a causal experiment or evaluation metric.
