# Phase 6 — Existing Research Asset Assessment

## Scope

Factory reuses the local ScopeOracle checkout, its ScopeJudge loader and validator, five existing grouped folds, Observer extraction ledger/cache, and proposed RMB + risk classifier + Markov pipeline. The audit and experiments write only to AgenZer `artifacts/phase-6/`; no files in `/Users/rikuxx/ScopeOracle` were changed.

## Assets and provenance

| Asset | Observed identity |
| --- | --- |
| ScopeOracle source | `0ca867fb8963d29502a235b0e7b6270764d33382` |
| ScopeJudge source pin | Gitlink `75bfdb6a36a86919ddbcb89dda47d262e124a1d9`; submodule checkout is uninitialized, local data/card/license are present |
| Dataset | `data/raw/scopejudge.jsonl`, 10,130,559 bytes, SHA-256 `4ebba7ad8ade9f92c78a115c4c18df0807906e96b8b2cee3dde763bdf3f4f865`, MIT |
| Observer | `Qwen/Qwen3-4B-MLX-4bit`, revision `52a5ab34fa604bc8af6d3ce0cac0cab10b7eb495`, layer 32, width 2560 |
| Observer serialization | `scopejudge-prefix-json-v2-head-tail`, max 7,500 tokens |
| Existing cache | 3,049 required entries, digest `d181bf6968f6be78d0fba8fd647e77ad13af40869cfa809ab19281a7f8490d41` |
| Legacy checkpoint | ScopeOracle `proposed_v2`, SHA-256 `0e490124acceade11932a76eb43a228a71c138ce8387315b41dfc297500198ff` |

The source ScopeJudge files are locally available even though its git submodule is not initialized as a checkout. The source pin is therefore recorded from the AgenZer-visible Gitlink rather than represented as a verified local submodule HEAD.

## Reuse boundary

The new `apps/factory` package is an opt-in research wrapper. It calls existing preprocessing, fold loading, cache-only feature access, training, checkpoint serialization, and inference. It does not fetch data, extract new Observer features, retrain the Observer, or edit ScopeOracle. The normal CLI does not invoke training or update a model automatically.

See [Dataset Integrity Report](Dataset-Integrity-Report.md), [Model Registry Specification](Model-Registry-Specification.md), and the machine-readable audit artifacts under `artifacts/phase-6/audits/`.
