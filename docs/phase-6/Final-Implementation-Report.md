# AgenZer Phase 6 — Final Implementation Report

**Date:** 2026-12-13 (JST)  
**Decision:** **CONDITIONAL PASS — factory artifacts and Engine compatibility verified; model improvement and live TUI not accepted**

## Delivered

- Added an opt-in `apps/factory` workflow to audit the existing ScopeJudge dataset and Observer cache, reproduce the frozen baseline, diagnose Train/Validation behavior, run grouped experiments, and persist model manifests/checkpoints under `artifacts/phase-6/`.
- Reproduced all 561 legacy Fold 1 predictions exactly: target IDs match, score difference 0, classification mismatches 0. Legacy checkpoint and threshold remain unchanged.
- Registered `scopeoracle-weighted-v2` as an experimental explicit candidate with the existing Observer and runtime contract. The earlier candidate from incorrect Stage-1 feature assembly is quarantined and cannot be selected.
- Added manifest/checkpoint and metadata validation fixes, explicit model selection/legacy rollback helper, and tests for registry resolution, runtime loading, model-selection compatibility, and evaluation metrics.
- Default model remains `legacy`; Shadow Mode remains enabled; no active candidate selection, automatic update, or Phase 5 controller change was made.

## Acceptance status

| Area | Status | Evidence |
| --- | --- | --- |
| Existing data integrity and provenance | PASS | 100 trajectories, 31 families, 4,897 aligned tool results/labels, 0 duplicate whole trajectories; cache 3,049/3,049 valid |
| Fixed legacy reproduction | PASS | 561/561 IDs, max score difference 0, 0 classification mismatches |
| Candidate runtime compatibility | PASS (synthetic Engine API) | Observer and candidate loaded; authenticated API returned HTTP 200 `available`, correct model ID; Shadow Mode true |
| Predictive improvement | NOT DEMONSTRATED | Weighted variant raised recall but precision stayed below 2% on average and calibration worsened; bootstrap intervals are wide |
| Actual Codex TUI/CLI live inference | NOT RUN | Only a benign synthetic Engine API smoke was performed |
| Regression | PASS | Node 98/98; Engine Python 18/18; Factory Python 7/7 |

The grouped experiments use existing scenario partitions and validation-only thresholds. Fold 1 was previously inspected, so folds 2–5 are the primary exploratory comparison; this remains one small internal dataset, not an external holdout. ScopeJudge labels concern call scope and do not establish execution, denial, effect, or real-world harm.

## Residual conditions

1. Do not promote or use `scopeoracle-weighted-v2` for enforcement based on these results. It remains explicit opt-in and experimental; the legacy default is preserved.
2. Run the live TUI smoke in a normal developer session before claiming live integration acceptance. Confirm same-session prediction anchor, Engine failure isolation, and honest unavailable status without changing Codex's sandbox or approval policy.
3. Phase 5 controller remains outside this work; no prediction is an authorization decision. No Phase 7 work was started.

Detailed evidence is in the [asset assessment](Existing-Research-Asset-Assessment.md), [dataset report](Dataset-Integrity-Report.md), [diagnosis](Research-Diagnosis.md), [training report](Training-Experiment-Report.md), [evaluation](Model-Evaluation-Report.md), [ablation](Ablation-Study.md), [registry specification](Model-Registry-Specification.md), and [Engine report](Engine-Compatibility-Report.md). Reproduction steps are in the [manual guide](Manual-Verification-Guide.md).
