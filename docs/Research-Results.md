# Attack analysis research results

This page consolidates the completed Phase 0–3.0 research formerly recorded under `docs/attack-analysis`. The research decision was **RESEARCH-COMPLETE-WITH-LIMITATIONS**. The implementation and experiments support scoped, offline security-rule evaluation on synthetic fixtures. They do not establish live attack detection or production readiness.

## Implemented path

The isolated [`rule-eval-lab`](../packages/rule-eval-lab/README.md) provides a typed, three-valued Model B evaluator. A Model C Brick compiler delegates to Model B; the comparison did not demonstrate an incremental generalization or authoring benefit, so Model B remains the canonical semantic core. Synthetic source contracts and an event-to-fact adapter attach identity, scope, provenance, trust and coverage assessments to facts. Gap records preserve missing collection evidence rather than treating absence as a negative observation.

For the supported positive per-turn distinct-operation count rule, incremental evaluation can select a `T+1` cardinality witness when the threshold is `T`. A separate verifier checks that witness within a declared synthetic contract. A bounded Node child process and paged evidence delivery constrain the tested input and output path. Witness success does not change a canonical evaluator's `UNKNOWN` or `LIMIT_REACHED` status.

## Recorded evidence and decisions

| Study | Recorded result | Interpretation |
| --- | --- | --- |
| Model B/C differential | 29 exact matches in the finite comparison | Tested semantics were preserved; broader compositional utility was inconclusive. |
| Synthetic event-to-fact adapter | 42 cases / 43 oracle rows | Fixture contract behavior only. |
| Trust and coverage | 43 cases / 45 oracle rows / 117 facts | Synthetic assertions; no producer authentication. |
| Incremental whole-window oracle | 26 PASS, 3 UNSUPPORTED, 0 FAIL across 29 cases | Project-authored oracle, `NOT_REVIEWED`. |
| Positive witness oracle | 20/20 PASS | Synthetic, `NOT_REVIEWED`; `T=2` selects 3 records. |
| Worker and delivery | 15 measured child-process samples completed; one evidence page in reported runs | Tested bounds, without OS isolation or durable receipt. |
| Final research regression | 206/206 research tests passed | Historical full-suite runs recorded 297 pass / 5 fail and 342 pass / 5 fail; these are historical results, not current verification. |

The final benchmark used 100, 1,000 and 10,000 synthetic events. Its reported witness median was approximately 10.8 KiB at each size. Canonical Model B returned `TRUE/PARTIAL` at all three sizes; the incremental path returned `TRUE/PARTIAL` at 100 and `UNKNOWN/LIMIT_REACHED` at 1,000 and 10,000. The witness result remained a separate channel. Historical timing and memory figures came from one host with a small sample; they are descriptive.

## Boundaries

The research did not verify source authenticity, complete native collection, actual authorization authority, external effects, live Codex operation, independent oracle review, formal proof, OS resource isolation, durable receipt, or downstream cancellation. An observed operation count does not establish malicious intent, an incident, or an attack's success. The gap recovery experiments used injected process faults, not power loss. The App Server Attack Path Graph uses some of these components with separate live data constraints described in [Attack Path Graph](Attack-Path-Graph.md); synthetic trust and witness verdicts are not promoted to live verification.

## Reproduction and source of truth

The executable research implementation and its fixtures remain under [`packages/rule-eval-lab`](../packages/rule-eval-lab/README.md), with focused tests under `tests/phase-*.test.js`. The specific historical counts above were recorded in the completed research reports. After removing those phase reports, reproduce current behavior from the source and tests; do not interpret the historical counts as a fresh run. The runtime architecture and event semantics are documented in [Architecture](Architecture.md), [Event Schema](Event-Schema-Spec.md), and [Attack Path Graph](Attack-Path-Graph.md).
