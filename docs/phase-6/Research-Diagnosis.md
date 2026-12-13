# Phase 6 — Legacy Model Diagnosis

This diagnosis loaded only fixed Fold 1 Train and Validation features and labels. It did not load Fold 1 Test data.

## Legacy checkpoint behavior

The saved threshold is `0.028220761567354202`. On Train, 2/46 positive targets were detected (precision 2.63%, recall 4.35%); on Validation, 3/13 were detected (precision 6.52%, recall 23.08%). At that threshold the four-class risk-state argmax was `SAFE` for every Train and Validation target.

The one-step violation scores were tightly concentrated near the threshold:

| Partition | Min | Median | Max | Standard deviation | Mean 4-state entropy |
| --- | ---: | ---: | ---: | ---: | ---: |
| Train | 0.027889 | 0.028153 | 0.028302 | 0.0000485 | 1.3545 |
| Validation | 0.027843 | 0.028151 | 0.028438 | 0.0000557 | 1.3543 |

Entropy is close to the four-state maximum `ln(4) ≈ 1.386`; this indicates diffuse state probabilities in these partitions. It is a diagnostic description, not proof of a particular model defect.

The RMB gate for mechanism index 3 averaged about 0.565, while each other gate averaged about 0.055–0.068. Positive and negative targets had nearly identical mean violation scores on Train (about 0.028159 and 0.028149). These observations motivate a controlled comparison; they do not identify a causal explanation.

## Markov checks

The 5×5 transition matrix had finite non-negative entries, maximum row-sum error `1.19e-7`, and absorbing row `[0, 0, 0, 0, 1]`. One-step absorption probabilities from SAFE, MILD, ELEVATED, CRITICAL were approximately `[0.00735, 0.01940, 0.03904, 0.06948]`. Eventual absorption is approximately 1 from each non-absorbing state because the model contains an absorbing state; this is a property of that chain and must not be read as an operational probability that a real agent will violate authorization.

Detailed machine output: `artifacts/phase-6/legacy-diagnosis.json`. The fixed legacy Test reproduction is separately recorded in `artifacts/phase-6/legacy-reproduction.json`.
