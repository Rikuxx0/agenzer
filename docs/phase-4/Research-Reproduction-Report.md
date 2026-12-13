# Research Reproduction Report

## Scope and commands

No training, threshold fitting, checkpoint writes, or Observer downloads were performed. The repository's cache-only audit command was run:

```sh
cd /Users/rikuxx/ScopeOracle
python -m experiments.run_proposed
```

It reported 61/19/20 Train/Validation/Test trajectories; 1,859/602/561 next-event targets; zero missing cached features for the saved evaluation; 532 post-violation Test prefixes and six safe-terminal prefixes excluded. The command reported `cache_check_only_no_training`.

The checkpoint was loaded with ScopeOracle's `load_proposed_checkpoint`, Test examples were rebuilt from the pinned fold and cached layer-32 features, and `predict_examples` was compared by `target_id` with `results/predictions.jsonl`.

## Results

- Checkpoint/model weights: Safetensors; strict state-dict load succeeded.
- Matched predictions: 561/561.
- Maximum and mean absolute probability difference: 0.0.
- Predicted-label disagreements: 0.
- Validation-selected threshold from checkpoint: 0.028220761567354202.
- Test metrics copied from the saved checkpoint: accuracy 0.8913, precision 0.0392, recall 0.1429, F1 0.0615, false-positive rate 0.0896. Test set contains 561 targets, with 500 matches and 61 mismatches against the ScopeJudge comparison labels.

This reproduces the saved checkpoint's cached-feature inference exactly on the fixed Test Split. It does not verify training reproducibility, raw-text Observer feature extraction, or online AgenZer input compatibility.

## Observer status

Observer weights, tokenizer, and configuration exist locally. The pinned ScopeOracle environment is Python 3.11.14 with PyTorch 2.15.0 and NumPy 2.4.6, but `mlx-lm` is declared only as an optional extra and is not importable in that environment. The Engine's current system Python 3.13 environment also has no MLX runtime. No Observer LLM forward pass was run, so no end-to-end Observer-to-RMB prediction or latency value is reported.

## Audit caveat

`python -m experiments.audit_formal_readiness` attempted to write `results/audit/phase10d0_feature_checksums.jsonl` in the separate ScopeOracle checkout and was denied by the workspace filesystem policy. No ScopeOracle files were changed. This audit is not treated as passed.
