# ScopeOracle Integration Readiness (Preliminary)

ScopeOracle's input contract was not available in this repository, and no ScopeOracle service was run. Compatibility is not guaranteed.

| Signal | Hook adapter can expose | Status / limit |
|---|---|---|
| Event order | Per-session sequence number | Available in code; no real sample |
| Native/AgenZer session IDs | `session_id` pair | Available when hook supplies native ID |
| Turn and tool call IDs | `turn_id`, `tool_use_id` | Available on relevant tool hooks; runtime unverified |
| Tool names | `tool_name` | Metadata capture only |
| Tool arguments/results | Hook supplies them | Intentionally dropped by default; detailed capture absent |
| Execution status | Post hook timing | Kept UNKNOWN; hook response shape not yet verified against a real event |
| User prompt | Byte count only | Prompt text dropped |
| Occurred/observed time | `occurred_at=null`, local `observed_at` | Hook does not establish action timestamp in this adapter |
| Authorization state | None | UNKNOWN; success is not authorization |
| Missing observations | Hook source/status fields | Not yet implemented as coverage accounting |

Before model training, define event availability at prediction time. Do not use post-execution output as a pre-execution predictor feature. Separate the authorization scope ground truth from model predictions. A metadata-only stream likely lacks enough semantic content for a ScopeOracle model; detailed capture would require explicit opt-in, redaction review, local retention limits, and an agreed data contract. No dataset leakage, prediction horizon, or distribution analysis can be claimed yet.
