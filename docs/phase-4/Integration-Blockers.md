# Phase 4 Integration Blockers and Safe Next Steps

> Historical assessment snapshot. Phase 4.1 resolved local MLX execution and demonstrated a narrow Detailed Capture E2E path. See [Phase 4.1 disposition](../phase-4.1/Final-Implementation-Report.md). Live Engine integration and broader input-distribution coverage remain open.

## Current decision

Do not register a ScopeOracle predictor in AgenZer's live Engine yet. The learned checkpoint is available and its cache-only fixed-test inference reproduces exactly, but live feature extraction and event compatibility remain unverified. Adding a path that emits “real” predictions without those conditions would violate the no-fake-fallback and input-integrity requirements.

## Blockers

1. **Observer runtime unavailable.** The local Observer model is MLX 4-bit; `mlx-lm` is not importable in the ScopeOracle venv. AgenZer Engine runs under another Python (system Python 3.13). No end-to-end inference test or runtime resource measurement is possible in the present environment. No package was installed and no model was downloaded.
2. **Input contract mismatch.** ScopeOracle requires system prompt/user intent and full message/tool argument/result observations. AgenZer's current Engine event schema strips those contents. Detailed capture is allowlisted/redacted, and Metadata capture omits them. A safe, versioned authorization-context source and compatibility adapter have not been implemented or validated against ScopeOracle's `PredictionInput` converter.
3. **Temporal semantics.** ScopeOracle predicts the next labeled event from a prefix ending before that event. AgenZer's existing predictor is invoked on each observed event, including Heartbeats. Before integration, triggers must be limited to supported semantic observations, and PreToolUse predictions must never contain PostToolUse results. Tool-call grouping rules need exact source-converter evidence.
4. **Policy is experimental.** Saved test F1 is 0.0615 and precision 0.0392. ScopeOracle notifications must begin in explicit Shadow Mode; no automatic OS alert or enforcement should be enabled from this checkpoint.

## Existing findings and command failures

- Cache-only reproduction: 561/561 predictions exactly match the saved output.
- Observer extraction: not run because `mlx-lm` is unavailable.
- ScopeOracle `audit_formal_readiness`: could not write its checksum output in the read-only ScopeOracle checkout; not passed.
- No real Codex session was run through ScopeOracle. No latency or memory numbers are claimed.
- AgenZer's last known baseline before Phase 4 work: Node 66 and Python 5 passed; no AgenZer runtime source was changed for this assessment.

## Next steps when dependencies are available

1. Install/use the already-declared ScopeOracle `local-llm` extra in a writable, pinned Python 3.11 environment; verify MLX and model/tokenizer revisions without downloading or upgrading implicitly.
2. Run ScopeOracle's Observer smoke test and compare layer-32 vectors against its hash-bound cache for the same prefixes.
3. Implement a separate, explicitly configured local Python 3.11 runtime process only after compatibility is specified. Keep the current Engine/Mock default unchanged; fail closed as `MODEL_NOT_CONFIGURED`, `MODEL_NOT_FOUND`, or `INCOMPATIBLE`.
4. Define user-supplied Authorization Context and a data-minimized semantic adapter. Verify the adapter against ScopeOracle's existing event converter and prove prefixes exclude the target event and all later observations.
5. Re-run the fixed-fold reproduction, add fixture-level parity tests, and only then measure online latency/memory and run an explicitly authorized, harmless Codex smoke test.
6. Keep notification delivery in Shadow Mode until separately enabled; do not claim model validity from integration smoke tests.
