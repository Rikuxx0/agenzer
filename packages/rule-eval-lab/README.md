# Rule Evaluation Lab

Isolated Node.js research prototype for typed Model B rule evaluation and a Model C authoring layer compiled to Model B. The package is not imported by AgenZer runtime code and has no npm dependencies.

Run the focused validation suite:

```sh
node --test tests/phase-1.3-rule-eval.test.js
```

Run the synthetic benchmark and write its JSON output to the ignored research artifacts directory:

```sh
mkdir -p artifacts/research-reports/phase-1.3
node --expose-gc tests/phase-1.3-benchmark.js > artifacts/research-reports/phase-1.3/benchmark-data.json
```

Public entry points are exported from `index.js`. `evaluateRule` validates and evaluates a Model B rule. `compileRule` expands a Model C root through a frozen versioned Brick library and returns the Model B AST plus provenance mapping. `evaluateCompositionalRule` compiles and delegates to the same Model B evaluator. The independent Oracle modules are test-only and are not evaluator arguments.

This prototype supports the declared synthetic per-turn operation count and approval-gate behaviors. Unsupported AST forms and source semantics must remain UNKNOWN/UNSUPPORTED. Results do not imply external effects, production observation coverage, or live authorization decisions.

The consolidated research findings and their verification limits are in [Research Results](../../docs/Research-Results.md). Generated reports are written under ignored `artifacts/research-reports/` paths.
