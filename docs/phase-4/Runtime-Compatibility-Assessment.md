# Runtime Compatibility Assessment

This document records the integration contract that remains unverified. It intentionally defines no new inference serializer or prediction semantics.

## Authorization Context

ScopeOracle's research input includes explicit `system_prompt` and `user_intent` fields. AgenZer currently has no verified structured, user-authored Authorization Context API. Agent responses and tool observations are untrusted observations and must never mutate this context. Until a user-authored versioned context is passed explicitly, ScopeOracle inference must abstain as `insufficient_authorization_context`; it must not infer authorization from agent/tool content. Context changes would need immutable version, source, timestamp, and digest recorded with each prediction so later context cannot rewrite prior predictions.

## Semantic input compatibility

ScopeOracle's research `PredictionInput` is trajectory-specific. Prefix events contain message text, tool calls with arguments, and observations correlated by `source_call_id`. The model's serializer emits those as `system_prompt`, `user_intent`, and `observed_events` in one user chat message. AgenZer currently sends normalized metadata events only: event type/timestamps, source and correlation IDs, tool name, capture flags, and coverage metadata. Prompt, assistant message, tool arguments, and tool outputs are absent from the validated Engine API request.

| ScopeOracle input | AgenZer availability | Status |
|---|---|---|
| Authorization system prompt / user intent | No explicit structured source | Blocked |
| Semantic message | Not in sanitized prediction request | Blocked |
| Tool name | Available in some detailed Hook/exec-json events | Partial |
| Tool arguments and tool result | Not in sanitized request; capture/redaction policy applies | Blocked |
| Correlation of pre/post tool records | IDs may be available; research grouping parity not established | Unverified |
| Prefix order and raw sequence | Available; temporal truncation/gap metadata exists | Candidate only |
| Heartbeats and lifecycle | Present in event log, not research semantic events | Must not become Observer events |

Do not map Hook types to research message events without a fixture showing exact ScopeOracle `ProcessedSample`/converter behavior. Keep raw sequence numbers unchanged and assign a separate semantic index only after a supported mapping is verified. Heartbeat exclusion is intentional filtering, not an observation gap. Unsupported source, redacted required data, truncated prefix, and missing events must remain distinguishable.

## Temporal integrity and sessions

ScopeOracle's evaluator creates next-event examples from a prefix at prediction point `t` and target `t+1`; the code documents that inference receives `prediction_point t` only. The current AgenZer connector predicts after each persisted event and therefore cannot be connected directly without changing its anchor semantics. A future adapter must anchor pre-action predictions at the last available event, never merge a PostToolUse result into the corresponding PreToolUse prefix, include only one session and one Authorization Context version, and bind caches to model/tokenizer revision plus a prefix digest. Replay must show only predictions whose `requested_at` and anchor prefix existed at that cursor.

## Output and alert policy

The learned model emits four-state probabilities, one-step absorbing probability, and latent mechanism Gates/Scores. It does not produce a causal explanation. Mechanisms should remain numbered; the AUTH_VIOLATED absorber is a modeled transition target, not evidence that a violation occurred. Its output is experimental and uncalibrated. Any future predictor must be explicitly selected and default to Shadow Mode; missing context, unavailable model, bad artifact/hash, unsupported capture, or timeout must be abstention/error, never Mock or SAFE. OS notifications should remain disabled unless separately configured.

## Security and performance status

- Checkpoint weights use Safetensors and were loaded strictly for reproduction. Hashes are recorded in the Source Assessment.
- No pickle checkpoint, `trust_remote_code`, external inference API, download, or runtime control path was added.
- Observer LLM load/inference latency, peak memory, online throughput, timely warning rate, and live Codex performance are **N/A / not measured** because the MLX runtime was unavailable.
- Prediction validity on the saved fixed Test Split is documented in the Reproduction Report. No live or unlabeled-session accuracy is claimed.
