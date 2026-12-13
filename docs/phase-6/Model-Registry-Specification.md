# Phase 6 — Model Registry Specification

## Registry contract

Registry entries live under `artifacts/phase-6/registry/<model-id>/` and bind a validated manifest, exact checkpoint SHA-256, Observer revision/feature contract, dataset/split/cache digests, risk-state order, 5×5 Markov shape, absorbing state, prediction horizon, and threshold. Candidate checkpoint and metadata files are private regular files. Node and Python resolution validate the same canonical `model.safetensors` and `metadata.json` layout. The Engine rechecks the manifest, checkpoint digest, threshold, and RMB configuration before loading.

| ID | Status | Checkpoint SHA-256 | Threshold |
| --- | --- | --- | ---: |
| `legacy` | Frozen baseline; default | `0e490124acceade11932a76eb43a228a71c138ce8387315b41dfc297500198ff` | 0.0282207616 |
| `scopeoracle-weighted-v2` | Experimental, opt-in, not promoted | `1fd8f5b2dac6e301901b3bc161fc2f012c235c7d6a5f0707b928996c90afaedc` | 0.0993451625 |
| `scopeoracle-weighted-v1` | Quarantined; rejected by runtime validation | `c5d4a4c4d98b8b31b4cfcf62e3041f6de6d2c7db14f9b975772fe77e8bdb4a35` | — |

The v1 candidate came from the superseded Stage-1 assembly and has `runtime_compatible: false`. It is retained for provenance but cannot be selected by the Node or Python resolver.

## Explicit selection and rollback

Selection is a deliberate write to the chosen AgenZer config and registry pointer; the Engine must be restarted to load the new model. No automatic update or default change exists.

```sh
/Users/rikuxx/ScopeOracle/.venv/bin/python apps/factory/select_model.py scopeoracle-weighted-v2 \
  --scopeoracle-root /Users/rikuxx/ScopeOracle --config /path/to/agenzer-config.json

# Roll back to the frozen baseline
/Users/rikuxx/ScopeOracle/.venv/bin/python apps/factory/select_model.py legacy \
  --scopeoracle-root /Users/rikuxx/ScopeOracle --config /path/to/agenzer-config.json
```

These commands were not run against the user's active config. The current effective `engine.scopeoracle_model_id` default remains `legacy`; there is no active candidate pointer.
