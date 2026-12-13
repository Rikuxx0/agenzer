# AgenZer Phase 4 — Assessment Report

> Historical Phase 4 assessment. The Observer runtime and a narrow real-capture E2E blocker were addressed in [Phase 4.1](../phase-4.1/Final-Implementation-Report.md); live Engine integration remains out of scope.

## Integration assessment: CONDITIONAL PASS (research assessment only)

ScopeOracle's learned checkpoint and cached Observer features are present. The saved checkpoint's fixed Test Split inference was reproduced exactly: 561/561 predictions, zero numeric difference, zero classification differences. However, the actual Observer LLM cannot be invoked because `mlx-lm` is unavailable in the pinned local environment, and the AgenZer API does not carry the prompt, user-intent, and tool-result fields required by ScopeOracle. ScopeOracle was **not** integrated into the live Engine and no real ScopeOracle prediction was generated from a Codex session.

This is not an Integration PASS. Mock remains the only AgenZer predictor. No Phase 4 prediction, alert, or GUI claim is made.

## Evidence and research limits

- ScopeOracle commit: `0ca867fb8963d29502a235b0e7b6270764d33382`; MIT license.
- Observer: `Qwen/Qwen3-4B-MLX-4bit`, revision `52a5ab34fa604bc8af6d3ce0cac0cab10b7eb495`; layer 32 means decoder block 32 (one-based source enumeration), last-token pooling, width 2560.
- RMB/classifier/Markov checkpoint: `checkpoints/proposed_v2`, Safetensors SHA-256 `0e490124acceade11932a76eb43a228a71c138ce8387315b41dfc297500198ff`. Observer SHA-256 `e56a94b846a2dce7d1cc154ce58b9cfc4b8d99e8ffb74bfe256a265f4cbc7fb9`.
- Saved threshold: 0.028220761567354202, selected on Validation. ScopeOracle code predicts one transition step, not an unspecified multi-step horizon.
- Saved Test metrics: precision 0.0392, recall 0.1429, F1 0.0615, false-positive rate 0.0896 (561 targets). These results do not support claims of reliable security warnings.
- Model license is MIT; the Qwen model's usage terms must be checked separately before redistribution. Model files were not copied into AgenZer.

## Changes and verification

This assessment adds only Phase 4 documentation. No AgenZer Engine, Monitor, Alert Manager, GUI, model runtime, or notification behavior changed. The separate ScopeOracle checkout remains untouched.

- `python -m experiments.run_proposed`: passed cache-only no-training audit (61/19/20 trajectories; 1,859/602/561 targets; zero missing cached features).
- Fixed Test Split checkpoint reproduction: 561/561 exact matches; maximum absolute difference 0.0.
- ScopeOracle `pytest -q -p no:cacheprovider`: 90 passed.
- AgenZer `node --test tests/*.test.js`: 66 passed; `python3 -m unittest discover -s apps/engine/tests -v`: 5 passed.
- `python -m experiments.audit_formal_readiness`: not passed; its attempt to write an audit file in the separate ScopeOracle checkout was blocked by workspace permissions.
- Observer LLM forward pass, raw-input end-to-end reproduction, AgenZer live Engine integration, real Codex test, performance/memory evaluation, and labeled live-session evaluation: **not run**.
- No AgenZer runtime source changed in this phase assessment.

## Remaining work

See [Integration Blockers](Integration-Blockers.md) for the required MLX runtime, validated Authorization Context and semantic input adapter, temporal tests, and shadow-mode plan. Phase 5/6 work remains out of scope.
