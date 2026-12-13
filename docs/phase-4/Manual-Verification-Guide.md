# Phase 4 Manual Verification Guide

## Re-run currently available offline checks

Use the local ScopeOracle checkout and its pinned venv. These steps do not launch Codex, train a model, fit a threshold, or download weights:

```sh
cd /Users/rikuxx/ScopeOracle
.venv/bin/python -m experiments.run_proposed
.venv/bin/python -m pytest -q -p no:cacheprovider
```

The first command checks cache/split completeness only. Exact checkpoint-to-saved-prediction parity was verified by the Phase 4 assessment procedure documented in [Research-Reproduction-Report.md](Research-Reproduction-Report.md). Its comparison script is not included as a production AgenZer command.

## Observer verification prerequisite

Before attempting Observer inference, provide a writable, pinned Python 3.11 environment with the repository's declared `local-llm` extra (`mlx-lm>=0.32.2`) and compatible MLX installed. Verify package/model revisions and hashes against [ScopeOracle-Source-Assessment.md](ScopeOracle-Source-Assessment.md). Do not allow implicit model downloads or upgrades. The current environment lacks this runtime, so the following is a future step and was **not run**:

```sh
cd /Users/rikuxx/ScopeOracle
.venv/bin/python -m experiments.smoke_traces_observer
```

Compare the generated Layer-32 vector for a fixed cached prefix against the hash-bound cache before evaluating an Observer-to-RMB end-to-end prediction. Keep generated audit output in the writable ScopeOracle checkout and do not copy raw restricted dataset content into AgenZer fixtures.

## AgenZer runtime

There is no `--engine scopeoracle` runtime in this workspace yet. Do not pass that option or treat Mock output as a substitute. Current AgenZer offline regression commands remain:

```sh
cd /Users/rikuxx/agenzer
node --test tests/*.test.js
python3 -m unittest discover -s apps/engine/tests -v
```

A live Codex test, online latency/memory benchmark, and OS notification test require a later verified Observer runtime, a validated Authorization Context/Input Adapter, and an explicit Shadow Mode configuration. None were performed for this assessment.
