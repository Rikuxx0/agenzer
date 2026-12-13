# Phase 6 — Ablation Study

All variants used the same existing Observer features, grouped splits, one-transition target, validation-F1 thresholding, and seeds 42/43. The values below are the fold-2–5 means across both seeds.

| Variant | Change | Average precision | Recall | Precision | Brier | ECE10 |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Always negative | Reference with no positive decisions | 0.0250 | 0.00% | 0.00% | 0.0250 | — |
| Retrained unweighted | Existing loss, `pos_weight=1` | 0.0356 | 26.23% | 1.85% | 0.0244 | 0.0081 |
| Square-root weight | Existing auxiliary losses retained; `pos_weight=sqrt(neg/pos)`, capped at 20 | 0.0382 | 39.43% | 1.69% | 0.0301 | 0.0751 |
| Weighted, no auxiliary temporal losses | Same weight; `lambda2=lambda3=0` | 0.0329 | 45.36% | 1.62% | 0.0357 | 0.1039 |
| Linear Observer | Balanced linear baseline, standardization fitted on Train | 0.0304 | 12.56% | 2.57% | 0.1166 | 0.1479 |

Class weighting trades precision and calibration for recall. Removing temporal losses did not improve ranking quality. The linear baseline had the highest mean precision but very weak calibration and low recall. The all-negative reference has average precision equal to the approximately 2.5% positive prevalence.

The ablation is exploratory and small: only 100 trajectories and 31 task families, rare positives, previously inspected Fold 1, and no independent external dataset. It supports keeping the model research-only, not selecting a winner for production.
