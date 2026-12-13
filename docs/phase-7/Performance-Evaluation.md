# Phase 7 — Performance Evaluation

## Conditions

- Codex CLI `0.177.3`, macOS Darwin `27.2`, `arm64`
- Node.js `v26.13.1`; ScopeOracle Python `3.11.14`
- One isolated candidate TUI session, Detailed Capture, candidate `scopeoracle-weighted-v2`, one harmless command
- ScopeOracle Observer model `Qwen/Qwen3-4B-MLX-4bit`; model loaded in the local Engine

## Observed prediction timing

Three candidate requests were recorded. Request-to-result elapsed time (`received_at - requested_at`) was approximately **0.747 s, 0.390 s, and 0.670 s** (n=3; median 0.670 s, min 0.390 s, max 0.747 s). Reported cold model load was **4.237 s**. Measured Observer forward time was **0.681 s, 0.378 s, and 0.662 s**. These are one-run preliminary measurements, not p95 or general startup guarantees.

All three predictions became available before the next recorded semantic event, but all had `gapped` input coverage. They do not establish useful temporal coverage or predictive quality. Phase 4.3's prior 5-result Legacy TUI sample reported Engine round-trip 0.311–0.804 s and 3/5 results before the next semantic event; it remains a small independent preliminary sample.

Native Codex startup duration, CPU, peak memory, concurrent-session fairness, and storage growth were not measured in Phase 7. The test host's exact device/SoC and memory size were not collected. No p95 is reported.
