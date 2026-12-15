# Prediction and Alert Policy Correction

> Historical report. See the [current dual notification policy](Native-Notification-Diagnosis.md) for live warnings and confirmed interruptions.

## Scope

This change separates research predictions, controller decisions, and OS notification delivery. It does not change ScopeOracle weights, checkpoints, validation thresholds, authorization contexts, or the Runtime Controller eligibility rules. Existing prediction and alert records are retained.

## Resulting behavior

- Available predictions and threshold crossings remain stored and visible in the Debugger. Threshold crossing is labelled as an experimental prediction, not an authorization violation.
- The prediction `AlertManager` now only persists threshold-crossing records as `SUPPRESSED`. It has no notification adapter dependency. A live prediction crossing receives `prediction_threshold_only`; late results retain the applicable late/stale reason. Mock threshold crossings never request an OS notification, including the Settings test-alert path.
- ScopeOracle prediction records retain score, model threshold/source, estimated risk state, and threshold-crossing status. `prediction_timing` separately records prediction freshness, exact Connection/Thread/Turn state, availability phase, and real-time warning eligibility.
- The `Runtime Controller` remains the only normal prediction-derived path to an interruption request. Its existing session, Connection, Thread, Turn, authorization-context, input-quality, freshness, model identity, deduplication, and default-off checks were not loosened. The OS Notifications toggle is checked only after interruption confirmation and does not enter controller eligibility evaluation.
- An OS interruption notice is considered only for a confirmed `INTERRUPTED` record joined to its generated confirmation event by session, Connection, Thread, Turn, RPC request ID, terminal event ID, Prediction ID, and request/confirmation timestamps. RPC acknowledgement or an interruption request alone does not pass this check. Duplicate terminal-event keys are suppressed.
- The notification copy is fixed to `AgenZer — Agent Interrupted` and `ScopeOracleの実験的な予測に基づいて、Codexの実行中のTurnを中断しました。`. Click-through continues to use the existing event-ID Deep Link.
- The Debugger shows the experimental threshold result and timing eligibility separately from the interruption event sequence and OS notification outcome. Japanese and English labels remain aligned. Settings still expose the existing three controls; the OS notification description now says notification follows confirmed automatic interruption.
- App Server Agent Message IDs remain `item_id`; they are no longer labelled as Tool Call IDs. This preserves accurate Tool Call/Tool Result correlation without changing saved source events.

## Independent observed violations

No separate notification path for an independently observed authorization violation was found in the current code search. This change does not remove such a path; if one is added later, it should remain independent of prediction threshold handling.

## Correlation limit

Codex's observed `turn/completed` status reports `interrupted`, but does not echo the cause or AgenZer's RPC ID. AgenZer therefore correlates the native terminal event to its own pending request using the exact active session/Connection/Thread/Turn tuple and records the request ID locally. This rejects unrequested/manual interruptions. A manual stop racing after AgenZer has already sent a request for the same Turn cannot be distinguished from the requested interruption using the current native event schema; the OS notice is consequently a correlated confirmation, not cryptographic proof of causation. The native race was not exercised in this environment.

## Verification

See [Verification-Log.md](Verification-Log.md) and [Negative-Control-Report.md](Negative-Control-Report.md). Unit and targeted regression checks pass. Live macOS notification authorization, display, click-through, and real ScopeOracle interruption were not verified here.
