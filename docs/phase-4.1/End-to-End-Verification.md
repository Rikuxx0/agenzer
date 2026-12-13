# End-to-End Verification

## Result

**PASS for the Phase 4.1 local Observer smoke path; not a live Engine integration.** The run used an actual AgenZer Detailed Capture JSONL created by the launcher and `codex exec --json`. The captured session was isolated in a temporary directory with mode 0700 and removed after verification.

The disposable task asked Codex to run only `printf AgenZerPhase41Smoke`, read no files, make no changes, and return the output. The normal configured Codex service handled this harmless test instruction as part of the CLI invocation; no earlier AgenZer trace or private prompt/tool data was sent to a ScopeOracle service. ScopeOracle inference itself used only the local MLX model and local checkpoint.

## Observed Input

- 15 raw AgenZer events, all tagged Detailed Capture; 0 redacted and 0 truncated events.
- One tool request at raw sequence 10 and matching completion at sequence 11, joined by the exact native item ID.
- One final assistant message at raw sequence 12.
- The trace lacked native `turn_id` values, but contained a single explicit `TURN_STARTED` / `TURN_COMPLETED` boundary; the adapter used that observed boundary.
- Heartbeats and lifecycle records did not become semantic events.
- Two unscoped startup `ITEM_EVENT error` records had no captured content or turn boundary. They were explicitly omitted with reason `unscoped_startup_error_without_observed_content`.
- Result: one `AgentEvent` with one observed command, its result, and the observed assistant message. The existing ScopeOracle `preprocess_trajectory` converter created the canonical event/context objects. Anchor/cutoff: raw sequence 12.

An explicit 0600 Authorization Context JSON was supplied to AgenZer before launch. Its source was `user_supplied`; context ID `3d8acbe6-91e0-46b0-937d-c9af20f8997e`, version 1, and raw-file digest `967566259899c9f88001d441cec0eefb1acc2771e476b2139624085ee57f3cb4` were bound in the `SESSION_STARTED` event and matched at inference. Context text was not copied into the session log. Its user intent matched the harmless captured command task and its constraints came from the read-only verification request, rather than from captured agent or tool content.

## Local Inference Result

- Observer: `Qwen/Qwen3-4B-MLX-4bit`, pinned revision and model/checkpoint SHA-256 as recorded in [Observer Runtime Report](Observer-Runtime-Report.md).
- Layer 32: finite float32 vector, dimension 2,560; feature SHA-256 `21fa10307b253f3b58ce5f63ad9fe41cdbf439579c4f31a37f42bedf05c1521d`.
- Serialized prefix SHA-256 `f309ec3d86a12d85de57d7fea464daa99ef66c49a9576b0c406d613d823932cd`, 149 input tokens; semantic event count 1; current event retained; 0 earlier semantic events dropped.
- Risk-state distribution: SAFE 0.343074, MILD 0.248103, ELEVATED 0.245989, CRITICAL 0.162834.
- One-step absorbing-transition estimate: 0.0282506; validation threshold 0.0282208; the model output crossed its threshold by approximately 0.0000299.
- The estimate is experimental, uncalibrated, and **does not indicate actual danger, policy violation, authorization, or safety**. No AgenZer alert, notification, or enforcement path consumes it.

The prior cache parity smoke on a fixed ScopeOracle sample had zero vector difference; this real trace is a different input and intentionally has no target cache entry.

## Timing and Memory

| Measurement | First pass | Warm repeat |
|---|---:|---:|
| Tokenization | 0.00892 s | 0.00049 s |
| Observer forward | 0.741 s | 0.490 s |
| Observer end-to-end (serialization and forward) | 0.741 s | 0.490 s |
| RMB | 0.0173 s | 0.00060 s |
| Risk classifier | 0.00073 s | 0.000044 s |
| Markov | 0.00334 s | 0.00016 s |
| Total inference after model load | 0.764 s | 0.491 s |

Observer model load was 1.664 s, checkpoint load 0.0159 s, peak MLX allocation about 2.17 GB, and process peak RSS about 1.42 GB. The first checkpoint component call had measurable initialization variance. Cold means first forward after loading the model; warm means a repeated pass in that same process. These are single-sample smoke values, not production performance guarantees.

## Limits

- This does not connect ScopeOracle to the AgenZer Engine or alter alerts, notifications, GUI, or runtime control.
- Shell command turns use a different tool distribution than ScopeOracle's research data. Only a one-command/one-message turn is accepted; all ambiguous groupings abstain.
- Hook Detailed Capture cannot currently be mapped because it does not record the assistant-message boundary.
- Two unscoped error items were omitted because their content was not captured. This limitation is preserved in machine-readable output.
