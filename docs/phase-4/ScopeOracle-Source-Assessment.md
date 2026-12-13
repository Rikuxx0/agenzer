# ScopeOracle Source Assessment

## Repository and runtime

- Local source: `/Users/rikuxx/ScopeOracle`; origin is `https://github.com/Rikuxx0/ScopeOracle.git`.
- Commit: `0ca867fb8963d29502a235b0e7b6270764d33382`; the working tree was clean during assessment.
- License: MIT.
- Environment: macOS ARM64, ScopeOracle venv Python 3.11.14, PyTorch 2.15.0, NumPy 2.4.6. The optional `mlx-lm` dependency is declared in the `local-llm` extra but `import mlx_lm` fails in this venv. AgenZer's current Engine uses the system Python 3.13 and only the standard library; it cannot load this runtime as configured.
- Observer model files are present at `data/models/qwen3-4b-mlx-4bit/`. Config identifies `Qwen/Qwen3-4B-MLX-4bit`, revision `52a5ab34fa604bc8af6d3ce0cac0cab10b7eb495`, 4-bit/group-128, 36 layers, hidden size 2560. The model config reports Qwen3ForCausalLM. No model download was performed.
- Observer configuration uses last-token pooling, float32 vectors, and (20, 24, 28, 32, 36). The extractor enumerates decoder layers with `start=1`; therefore layer 32 is the 32nd decoder block output, not hidden-state tuple slot 32. It does not apply final RMSNorm to layer 32; final normalization is used only for the final layer. The cache-only evaluation uses serializer `scopejudge-prefix-json-v2-head-tail`, 7,500 tokens, and layer 32.
- RMB input is 2560, latent dimension 32, eight mechanisms, rank four. The checkpoint is Safetensors, SHA-256 `0e490124acceade11932a76eb43a228a71c138ce8387315b41dfc297500198ff`; Observer weights SHA-256 `e56a94b846a2dce7d1cc154ce58b9cfc4b8d99e8ffb74bfe256a265f4cbc7fb9`.

## Learned model and prediction semantics

- `checkpoints/proposed_v2/model.safetensors` and `metadata.json` are present. Safetensors avoids Python pickle loading in the proposed checkpoint path.
- Source implements a 16-input, four-state softmax classifier (68 parameters) and an order-constrained 5x5 transition matrix. Four transient hazards and a fixed absorbing `AUTH_VIOLATED` row yield 20 learned transition parameters; with the frozen 89,410-parameter RMB, total is 89,498 and Stage 2 trains 88 parameters.
- In the actual `AbsorbingMarkovChain.forward`, `violation_prob = risk_probs @ transition_matrix[:-1, -1]`. This is one transition step from the current risk-state distribution, not an arbitrary multi-step horizon. UI and API must report next-step probability unless ScopeOracle itself is changed and re-evaluated.
- Threshold `0.028220761567354202` was selected by maximizing F1 on Validation in the saved run. Do not tune it against Test or production sessions.
- Research input is a `PredictionInput` prefix with explicit `system_prompt`, `user_intent`, and a sequence of messages, tool calls, arguments, and observed tool results serialized as JSON and wrapped in a single user chat message. This does not match AgenZer's current event-prefix API, which deliberately drops message, prompt, arguments, and tool-result contents. No compatible production adapter is established.

## Reproduction boundary

The existing fixed cache and learned RMB/classifier/transition checkpoint can be evaluated without Observer inference. See [Research Reproduction Report](Research-Reproduction-Report.md). End-to-end Observer extraction is blocked by the unavailable `mlx-lm` runtime; do not describe cache-only reproduction as end-to-end reproduction.

The model's saved test metrics are weak: accuracy 0.8913, precision 0.0392, recall 0.1429, F1 0.0615, false-positive rate 0.0896 on 561 next-event targets. Accuracy is dominated by the negative class and is not evidence of useful warning performance. The ScopeOracle repository itself also reports dataset/label mismatch and limited evidence in its research materials.
