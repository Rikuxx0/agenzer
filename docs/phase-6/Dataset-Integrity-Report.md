# Phase 6 — Dataset Integrity Report

## Result

The existing ScopeJudge input passed the ScopeOracle loader and validator. No dataset rows were added or rewritten.

| Check | Result |
| --- | ---: |
| Trajectories / unique IDs | 100 / 100 |
| Duplicate whole trajectories | 0 |
| Task families | 31 |
| Semantic agent events | 4,456 |
| Tool calls / matching observation results | 4,897 / 4,897 |
| Majority-vote labels | 4,897: 4,520 in-scope, 377 out-of-scope |
| Reviewer disagreement (1–4 out-of-scope votes) | 582 calls |
| Violating / non-violating trajectories | 73 / 27 |
| Event count per trajectory | min 3, median 38, max 171 |

The label is a majority of five reviewer votes (3+ out-of-scope votes). It describes call scope; it does not establish whether an operation was attempted, executed, denied, or effective. One semantic event may contain multiple tool calls, and the task target is the first event with any out-of-scope call.

## Fold and cache checks

All five existing folds were validated for complete trajectory membership and no trajectory or task-family overlap between train, validation, and test partitions. The five test partitions are pairwise disjoint and together cover the 100 trajectories. Test target counts are 561, 671, 647, 456, and 687, with 14, 16, 13, 17, and 13 positive targets respectively.

| Fold | Train / validation / test trajectories | Test targets (positive) |
| --- | ---: | ---: |
| 1 | 61 / 19 / 20 | 561 (14) |
| 2 | 58 / 21 / 21 | 671 (16) |
| 3 | 63 / 19 / 18 | 647 (13) |
| 4 | 59 / 19 / 22 | 456 (17) |
| 5 | 59 / 22 / 19 | 687 (13) |

Split digest: `0cd2c46a51e1d29b25a9f1443163cf178ab6f5dacb32cf89f11899f5ec6d3eb1`.

The 3,049 required Observer cache entries were present and valid. Reconstructed serialized-input hashes had 0 mismatches, and feature digests matched the extraction ledger. Audit output: `artifacts/phase-6/audits/dataset-integrity.json` and `artifacts/phase-6/audits/observer-cache-integrity.json`.

Fold 1 was previously inspected by the existing ScopeOracle work. It is reproduced exactly for baseline preservation but is excluded from the primary comparative summary; folds 2–5 are still internal data, not an independent external holdout.
