# Phase 6 — Model Evaluation Report

## Exact legacy reproduction

The fixed Fold 1 Test reproduction matches the saved legacy predictions: 561/561 target IDs, maximum absolute score difference 0, and 0 classification mismatches. At the frozen threshold it had 2 TP, 498 TN, 49 FP, and 12 FN; precision 3.92%, recall 14.29%, F1 6.15%, average precision 0.02946, ROC-AUC 0.42648, and Brier 0.02434. This set was already inspected and was used only to verify reproducibility.

## Comparative summary

The table reports the unweighted mean of each fold metric across folds 2–5 for seeds 42 and 43 (eight fold observations). Thresholds were selected from each fold's validation partition. These are internal grouped-CV estimates, not confidence bounds for deployment.

| Variant | Precision | Recall | F1 | Average precision | Brier | ECE10 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Always negative | 0.00% | 0.00% | 0.0000 | 0.0250 | 0.0250 | — |
| Retrained unweighted loss | 1.85% | 26.23% | 0.0276 | 0.0356 | 0.0244 | 0.0081 |
| Square-root class weight | 1.69% | 39.43% | 0.0308 | 0.0382 | 0.0301 | 0.0751 |
| Class weight, auxiliary temporal losses removed | 1.62% | 45.36% | 0.0307 | 0.0329 | 0.0357 | 0.1039 |
| Linear Observer baseline | 2.57% | 12.56% | 0.0326 | 0.0304 | 0.1166 | 0.1479 |

The square-root class-weight variant modestly raised average precision and recall over the retrained unweighted model, but precision remained below 2%, Brier/ECE worsened, and performance varied materially by fold and seed. The no-auxiliary-loss variant increased recall while lowering average precision and further worsening calibration. These results do not establish a reliable or practically useful improvement.

For the weighted candidate, the positive/negative task-family bootstrap over folds 2–5 (2,000 resamples) gave:

| Seed | Precision 95% interval | Recall 95% interval | F1 95% interval | Macro AP 95% interval |
| --- | ---: | ---: | ---: | ---: |
| 42 | 1.20–3.57% | 29.82–56.25% | 0.0232–0.0665 | 0.0252–0.1022 |
| 43 | 1.63–3.85% | 24.14–43.33% | 0.0307–0.0701 | 0.0247–0.0661 |

Intervals are wide and overlap the weak baseline range. Bootstrap resampling is clustered by task family within fold and is not an external validation. Full per-fold evidence is in the two `experiment-results.json` files under `artifacts/phase-6/experiments/`.

## Candidate disposition

`scopeoracle-weighted-v2` is technically loadable and remains an explicitly selected research candidate. It is **not promoted**: current evidence does not show consistent practical improvement. The CLI default remains `legacy`, Shadow Mode stays enabled, and no automatic update path was added.
