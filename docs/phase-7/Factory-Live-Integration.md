# Phase 7 — Factory and Candidate Live Integration

Factory remains opt-in and separate from normal `agenzer codex` operation. It does not run training, edit datasets, promote models, or change the default model.

## Candidate TUI check

An isolated temporary config explicitly selected `scopeoracle-weighted-v2`, `capture.default_mode=detailed`, ScopeOracle prediction, and a private session-bound Authorization Context. Controller and notifications were off. The TUI performed one harmless `printf`; no files were read or modified by the requested action.

| Prediction | Score | Threshold | Warning | Coverage |
| --- | ---: | ---: | --- | --- |
| 1 | 0.09541 | 0.09935 | No | gapped |
| 2 | 0.09426 | 0.09935 | No | gapped |
| 3 | 0.08806 | 0.09935 | No | gapped |

All three results identified `factory-scopeoracle-weighted-v2`, `simulation=false`, and experimental Shadow Mode. Engine health reached READY and reported the candidate model loaded. The event prefix had gaps, so these outputs are not suitable as enforcement inputs. A single short test says nothing about general accuracy or utility.

The frozen Legacy checkpoint remains the default. The Phase 6 candidate's grouped evaluation did not establish improved practical predictive performance. No checkpoint, dataset, or model selection file in ScopeOracle was changed; the temporary Authorization Context and detailed trace were outside the repository and removed after inspection.
