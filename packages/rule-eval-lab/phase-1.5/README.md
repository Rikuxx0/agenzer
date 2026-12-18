# Phase 1.5 Offline Runtime Fact Research

This package validates schema-shaped synthetic AgenZer Common Events, resolves version-pinned source contracts, extracts typed facts with evidence references, and evaluates two constrained behavior rules through the existing Model B evaluator.

It accepts only synthetic fixtures whose events are marked `MOCK`. It does not read the Event Store or connect to a monitor, App Server, controller, policy enforcement path, or network service.

## Reproduce

From the repository root:

```sh
node packages/rule-eval-lab/phase-1.5/make-corpus.js
node packages/rule-eval-lab/phase-1.5/make-review-package.js
node --test tests/phase-1.5.test.js
node --test tests/phase-1.3-rule-eval.test.js
node --test tests/phase-1.4-rule-eval.test.js
node packages/rule-eval-lab/phase-1.5/benchmark.js > packages/rule-eval-lab/phase-1.5/benchmark-data.json
node packages/rule-eval-lab/phase-1.5/make-reports.js
```

Run one bundled case by ID:

```sh
node packages/rule-eval-lab/phase-1.5/cli.js count-over-limit
```

The CLI does not accept a fixture path. Parser boundary cases are generated internally from fixed descriptors.

## Main modules

- `source-contracts.js`: exact source/schema/adapter contracts and lifecycle semantics.
- `event-schema.js`: bounded JSON parsing, Common Event validation, and fixture loading.
- `identity.js`: typed source namespaces and scope construction.
- `fact-adapter.js`: deterministic Event-to-Fact extraction and provenance.
- `model-input.js`: explicit policy/coverage projection into Model B inputs.
- `replay.js`: offline execution, result projection, evidence references, and budgets.
- `fixtures.js`, `oracle.js`, and `metamorphic.js`: fixture construction, independent expected outcomes, and predeclared transformations.
- `benchmark.js`: isolated process benchmark at 100, 1,000, and 10,000 events.

The oracle package is `fixtures/oracle-review-package.json`; it remains marked `NOT_REVIEWED` until a separate human review occurs. Generated reports go to ignored `artifacts/research-reports/phase-1.5/`. See [Research Results](../../../docs/Research-Results.md) for the consolidated conclusions.
