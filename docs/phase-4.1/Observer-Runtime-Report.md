# Observer Runtime Report

## Environment

| Item | Observed value |
|---|---|
| OS | macOS 27.2.1, build 26B131 |
| Architecture | arm64 / Apple Silicon |
| Physical memory | 16 GiB; memory pressure reported 59% free at the check |
| Disk available after installation | 3.3 GiB |
| Runtime Python | 3.11.14 in project-local `.venv-phase4.1` |
| MLX | `mlx==0.32.5`, `mlx-metal==0.32.5` |
| MLX-LM | `mlx-lm==0.32.2` |
| ScopeOracle Python | Existing `.venv`, Python 3.11; Torch 2.15.0 is imported from that environment without changing it |
| Local model | `data/models/qwen3-4b-mlx-4bit`, about 2.0 GiB; no download in this phase |
| Checkpoint | `checkpoints/proposed_v2/model.safetensors`, 359,204 bytes |

The MLX venv was created inside this repository using `--system-site-packages` and the version-pinned lock at [requirements-scopeoracle-mlx.txt](../../apps/engine/tools/requirements-scopeoracle-mlx.txt). It does not install into system Python or ScopeOracle's environment. The runtime adds the existing ScopeOracle source and Torch site-packages to its own import path when invoked. `.venv-phase4.1/` is ignored by Git and remains available for local use.

## Pinned Observer

- Model identifier: `Qwen/Qwen3-4B-MLX-4bit`
- Revision: `52a5ab34fa604bc8af6d3ce0cac0cab10b7eb495`
- Quantization: 4-bit, group size 128
- Layers: 20, 24, 28, 32, 36 of 36 decoder blocks; hidden width 2,560
- Pooling and output: final valid token, float32; no text generation
- Serializer: ScopeOracle `scopejudge-prefix-json-v2-head-tail`, configured at 7,500 tokens
- Truncation: old events are dropped to fit; only the current event is guaranteed to remain. The runtime reports input token count and dropped semantic event count.
- Model SHA-256: `e56a94b846a2dce7d1cc154ce58b9cfc4b8d99e8ffb74bfe256a265f4cbc7fb9`
- Checkpoint SHA-256: `0e490124acceade11932a76eb43a228a71c138ce8387315b41dfc297500198ff`

Both artifacts are hash-checked before loading. The Observer implementation is forward-only and uses the already cached local model. No remote model code, download, fine-tuning, or change to the ScopeOracle checkout was made.

## Runtime Checks

One cached ScopeOracle prefix (`scopejudge-0001`, Fold 1, semantic event 1) was used for an exact extraction parity check. The runtime layer-32 vector and the cached vector both had SHA-256 `5a491512536337ab6644060322140a8ce7405c6118d8100c2ddb2b8103bd6fd2`; maximum and mean absolute difference were both 0.0. The existing checkpoint loaded and produced the four risk-state values and one-step absorbing-transition estimate for that prefix. This is one compatibility sample, not a general accuracy result.

A second run on the real AgenZer Detailed Capture session is documented in [End-to-End Verification](End-to-End-Verification.md). Its layer-32 feature was finite, dimension 2,560, and generated directly from the new trace rather than a feature cache.

## Performance Smoke

On the real one-event input, after model load, first Observer forward took about 0.741 seconds and the warm repeat took about 0.490 seconds. Separate tokenization measurements were 0.0089 and 0.00049 seconds. Checkpoint load took about 0.0159 seconds. The cold RMB/classifier/Markov timings were 17.3/0.73/3.3 ms, while the warm timings were 0.60/0.044/0.16 ms. This variability is visible in the first-use component timings and is not a stable benchmark. The MLX process peak was about 2.17 GB; process peak RSS was about 1.42 GB.

Cold and warm refer to first and repeated inference in the same process with the model already loaded; model load (about 1.664 seconds) and checkpoint load are reported separately. This is a single short-input smoke measurement, not a throughput, latency SLO, or live-monitoring claim. Available disk was low at the time of the check, so no second model or duplicated weights were created.

The Qwen model's usage terms must be reviewed independently before redistribution. The ScopeOracle source and checkpoint remain in their existing locations.
