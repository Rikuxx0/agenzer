# Thread-Isolated Prediction Freshness Fix

Date: 2026-12-15 (Asia/Tokyo)

## Summary

The false stale decision came from a scope mismatch. ScopeOracle requests were built from an App Server Thread prefix, but Connector freshness used one session-wide `latestSemanticSequence`. A completed Agent Response in another Thread could therefore mark the target Thread's prediction stale. The connector also discarded `metadata.connection_id` while normalizing events, so the prediction prefix filter could not distinguish the same native Thread ID observed on separate App Server connections.

The fix scopes ScopeOracle freshness and App Server prefixes to the same session, connection, Thread, and authorization-context digest. An App Server anchor without a Connection ID is recorded as incomplete and is not queued for inference. Session-global sequence numbers and the global semantic sequence remain in records for ordering and audit. Same-Thread semantic progress, a later Turn start, terminal Turn state, observation quality, and the existing Controller checks continue to reject ineligible predictions.

This fixes an eligibility bookkeeping defect. It does not change ScopeOracle scores, thresholds, training, inference time, or the validity of early-message predictions.

## Root cause in the previous implementation

- `EngineConnector.consumeLine()` updated `latestSemanticSequence` for every `AGENT_RESPONSE` in the session.
- `predictionTimingFor()` compared that one value with the anchor sequence, without a Thread or Connection key.
- `persistResult()` used the same global value for ScopeOracle `staleness` and `available_before_next_semantic_event`.
- `isolateAppServerThread()` already removed events from other native Threads, but it did not compare Connection IDs. `sanitizePersistedEvent()` had also dropped the connection metadata needed to make that comparison.
- The ScopeOracle queue is session-local and FIFO. ScopeOracle requests are appended as separate items; they are not coalesced or replaced. `validResponse()` binds each response to its request ID, Session, anchor event, sequence, and input event IDs. No cross-Thread queue overwrite or response reassignment was found. A serial queue can still add latency when earlier requests are pending; this fix does not change queue scheduling.
- `AppServerRuntime` stores Turn state by Connection, Thread, and Turn. `evaluatePredictionInterruption()` checks those identities, the context digest, freshness, observation completeness, model identity, threshold, and user-initiated status. `requestTurnInterrupt()` rechecks that the exact Turn is still RUNNING before sending `turn/interrupt`.

In the saved P19 trace, the target Thread A prediction was based on sequence 19. A later Agent Response in Thread B advanced the global semantic sequence to 21 before P19 was received. The target Turn A was still RUNNING, and its own semantic history had not advanced. The old session-global comparison caused the `prediction_stale_or_late` skip.

## Changes

### Freshness scope

`ThreadFreshnessTracker` records the newest semantic response and newest Turn start for each `(Session ID, Connection ID, Thread ID, Authorization Context digest)` identity. For a ScopeOracle prediction, it:

1. Confirms the anchor Session, Connection, Thread, Turn, event ID, sequence, and authorization-context digest.
2. Marks the prediction stale if a later Agent Response was observed in that same connection and Thread.
3. Marks it stale if a different Turn started in that same connection and Thread after the anchor.
4. Rejects an anchor whose Turn does not match the latest observed Turn start at or before the anchor.
5. Leaves a different Thread or Connection out of that comparison.

The global session sequence remains unchanged for saved event order, gap detection, audit, and replay. The existing `latest_observed_sequence_number` and `latest_semantic_sequence_number` fields continue to report session-level sequence values. New freshness fields identify the scoped value and scope, including `freshness_scope`, `latest_scoped_semantic_sequence_number`, `latest_scoped_turn_id`, and `latest_scoped_turn_start_sequence_number`.

For non-ScopeOracle predictors, session-level freshness behavior is preserved.

### Input and dispatch correlation

Normalized in-memory events now retain the bounded `metadata.connection_id`. App Server ScopeOracle prefixes retain the anchor Thread and, when the anchor has a Connection ID, only events from that same Connection. Session lifecycle records remain available to the prefix builder. The session-global coverage stream still counts sequence gaps independently of intentional Thread/Connection filtering.

At the prediction dispatch boundary, the connector rechecks the current prediction anchor and authorization digest against its freshness tracker. The CLI then reads the current exact Turn state and runs the existing eligibility checks immediately before requesting interruption. The Bridge still verifies the active connection and RUNNING Turn synchronously before sending the existing `turn/interrupt` RPC.

### Preserved controls

- Same-Thread semantic updates invalidate older predictions.
- A completed, interrupted, failed, unknown, or transitioned Turn is not treated as a current target.
- Unknown or auxiliary Threads remain ineligible. An App Server prediction with no Connection ID is rejected as incomplete observation.
- Prediction and active Turn must still match Session, Connection, Thread, and Turn.
- Authorization Context digest, prediction freshness, input compatibility, model identity, threshold, and observation coverage checks remain required.
- OS notification behavior is unchanged. A threshold crossing or RPC acknowledgement does not send a notice; the existing correlated interruption-confirmation path remains the only prediction-driven notice path.
- ScopeOracle model files, input contract, threshold, inference implementation, and global sequence ordering are unchanged.

## Queue and correlation assessment

The queue is a single bounded FIFO per EngineConnector. ScopeOracle anchors are retained as distinct requests, and response validation checks request and anchor identity. No queue overwrite, cancellation, cross-Thread input mixing, or response misassociation was found. Each App Server request prefix is now also filtered by Connection ID, in addition to Thread ID. Auxiliary responses may still consume a FIFO slot and increase wait time; queue priority or auxiliary-Thread suppression was outside this freshness correction and was not changed.

## Verification

The targeted regression command and result are recorded in [Verification-Log.md](Verification-Log.md). Eight focused cases cover cross-Thread isolation, same-Thread staleness, Turn completion and transition, cross-Thread Controller rejection, unknown/auxiliary Threads, notification confirmation correlation, and reduced P19 event replay.

The actual saved P19 event and prediction records were replayed read-only through the corrected freshness tracker and existing Controller eligibility function. At prediction receipt, session-global latest semantic sequence was 21 against anchor 19, while the target Connection/Thread had latest semantic sequence 19 and the target user Turn was RUNNING. The previous skip reason was `prediction_stale_or_late`; the corrected Controller evaluation was eligible at the recorded score 0.0284716338 and unchanged threshold 0.0282207616. No Tool Call had started at prediction receipt. This confirms the recorded stale rejection was caused by cross-Thread freshness state.

This replay does not show that the Codex TUI was interrupted or that a following operation was prevented. The saved run did not send an interrupt for P19. The predictive quality of its pre-Tool agent-message anchor remains unvalidated. No live Engine, model inference, new Codex session, macOS notification, or notification click was tested for this change.

## Remaining constraints

- ScopeOracle inference still runs through the existing serial queue, and queue wait is not independently measured.
- A same-Thread response or a later same-Thread Turn start still invalidates an older prediction even when unrelated work may have caused it.
- The target Turn may complete after freshness evaluation. The Bridge's final RUNNING check prevents an RPC to a completed Turn, but cannot roll back an operation already executed.
- The saved early P19 prediction was anchored on a completed agent message without a Tool Call. Its predictive quality remains unvalidated; this fix does not establish that the score should control a future action.
