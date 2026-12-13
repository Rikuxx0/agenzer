# Phase 6 — Training Experiment Report

## Protocol

Experiments reused the existing cache-only Observer layer-32 features and five scenario-grouped outer folds. Train data fit each model; validation selected the F1 threshold (ties choose the higher threshold). Test partitions were not used to select model, loss, or threshold. The comparative suite ran seeds 42 and 43, five folds each, with 30 Stage-1 RMB epochs and 50 Stage-2 epochs.

Variants were the existing unweighted loss, square-root class weighting, square-root class weighting without the two auxiliary temporal losses, a train-standardized linear Observer baseline, and an always-negative reference. The target remained the next semantic event containing the first out-of-scope tool call.

## Reproduction and correction

The fixed legacy Fold 1 reproduction produced all 561 predictions in matching target order, with maximum score difference 0 and 0 classification mismatches against ScopeOracle's saved result. This is a reproduction check; it did not select a model or threshold.

An initial experiment incorrectly assembled the Stage-1 training matrix without safe terminal feature rows. That run (`scopejudge-grouped-cv-42`) and its `scopeoracle-weighted-v1` artifact are superseded. The candidate has been quarantined (`runtime_compatible: false`) and the corrected implementation uses the exact matrix returned by ScopeOracle's existing partition builder. Corrected runs are `scopejudge-grouped-cv-final-42` and `scopejudge-grouped-cv-final-43`; the registered candidate was produced from corrected `scopejudge-grouped-cv-v2-42`.

Fold 1's test set was already inspected in the existing research baseline. Comparative results are internal and exploratory; the primary report uses folds 2–5. Although the five test partitions are disjoint in trajectory groups, all belong to the same 100-trajectory dataset. There is no untouched external holdout.

## Outputs

Each final experiment directory includes its configuration, per-fold metrics, prediction JSONL, fold summary, and scenario-family cluster bootstrap intervals. The candidate artifact is `artifacts/phase-6/registry/scopeoracle-weighted-v2/`. No user config or active selection was changed; the effective default remains the legacy checkpoint.

See [Model Evaluation](Model-Evaluation-Report.md) and [Ablation Study](Ablation-Study.md) for results and limitations.
