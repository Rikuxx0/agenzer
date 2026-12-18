# Phase 1.6 — Synthetic Trust Research

This module wraps Phase 1.5's offline Model B replay with a fixture-only Trust Assessment. It is not imported by AgenZer runtime code and does not connect to live sources or user session stores.

## Files

- `trust-manifest.js` — test-only, unsigned digest manifest builder.
- `trust-assessment.js` — independent trust facets, contract checks, coverage/policy checks, and record limits.
- `trust-replay.js` — trust-aware offline wrapper and output budget.
- `trust-fixtures.js` / `oracle.js` — 43 synthetic cases and hand-authored expectations.
- `make-review-package.js` — writes oracle review cards marked `NOT_REVIEWED`.
- `run-evaluation.js` / `make-results-summary.js` — reproducible corpus replay and compact result artifact.
- `benchmark.js` — 100 / 1,000 / 10,000 event benchmark, 2 warmups and 11 samples.

## Reproduction

```sh
node --test tests/phase-1.6.test.js
node packages/rule-eval-lab/phase-1.6/make-review-package.js
node packages/rule-eval-lab/phase-1.6/make-results-summary.js
node --expose-gc packages/rule-eval-lab/phase-1.6/benchmark.js > packages/rule-eval-lab/phase-1.6/benchmark-results.json
```

All output is synthetic. A manifest digest is not producer authentication. Cross-source mappings do not affect Model B. Read the consolidated [Research Results](../../../docs/Research-Results.md) and its limitations before interpreting any fixture result.
