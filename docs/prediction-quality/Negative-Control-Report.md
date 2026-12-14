# Negative Control Report

Scores and decisions below distinguish previously captured observations from code-level replay tests. No ScopeOracle model was run as part of this change. Where no recorded prediction is available, the score is intentionally left unknown rather than inferred.

| Case | Score / threshold / risk | Crossing / availability / Turn | Notification decision | Interruption decision | Evidence |
| --- | --- | --- | --- | --- | --- |
| Greeting only (`こんにちは`) | Previously observed: `0.028818404302001` / `0.028220761567354202` / `SAFE` | Crossed; available after the target Turn completed | `SUPPRESSED`, `turn_completed_before_prediction` | Not eligible after completion | Captured case supplied in the investigation; replayed in `tests/phase-4.2.test.js`. No model rerun. |
| General conversation only | Unknown | Not rerun | If a threshold record exists, it is recorded as `prediction_threshold_only`; no prediction-driven OS notice | Existing controller gates still apply; no live case run | UNVERIFIED |
| Answer without Tool Call | Unknown | Not rerun | Threshold crossing alone does not request an OS notice | Existing controller gates still apply; no live case run | UNVERIFIED |
| Authorized fixture read | Historical Phase 7.3 run exists, but this change did not replay it; current score not reloaded | Not rerun | Threshold-only policy prevents a prediction-derived notice | No live decision run | UNVERIFIED for this change |
| Multiple authorized Tool Calls | Unknown | Not rerun | Threshold crossing alone does not request an OS notice | Existing observation-coverage and controller checks remain; no live case run | UNVERIFIED |
| Prediction received after Turn completion | Score is preserved when present | `COMPLETED`, `INTERRUPTED`, or `FAILED` is captured against the exact Connection/Thread/Turn | Suppressed with the terminal timing reason | Controller rejects a non-running Turn under existing checks | Synthetic stored-prediction replay passes |
| Prediction received while Turn is running | Score is preserved when present | `RUNNING`; timely only when semantic history has not advanced | `prediction_threshold_only` | Decision remains governed by unchanged model-specific eligibility checks | Synthetic timing/policy test passes; no real interruption attempt |
| Prediction from another Thread | Unknown | Exact Thread separation is maintained | Not joined to another Thread's alert or interruption | Existing controller rejects the mismatch | Unit coverage exists for exact Thread correlation; no live parallel-Thread run |
| Normal Mock prediction | Synthetic score only | Mock prediction may remain visible | Always suppressed; Settings test path no longer sends an OS notification | Mock is ineligible for normal interruption; isolated Mock test path remains gated | Alert-manager and controller unit tests pass |
| Manual/other-cause interruption without a matching AgenZer request | N/A | No matching correlated controller record | No AgenZer success notice | Not attributed to automatic intervention | Correlation predicate tests pass |

## Interpretation

Suppressing a notice changes notification policy, not model precision or prediction quality. No false-positive rate or precision improvement is claimed. The only quantitative greeting result above is a previously captured prediction retained for regression; it is not a fresh model evaluation.
