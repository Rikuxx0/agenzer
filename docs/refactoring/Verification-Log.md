# Refactoring Verification Log

Date: 2026-12-14

## Baseline and final comparison

| Check | Before refactoring | After refactoring | Status |
| --- | ---: | ---: | --- |
| Node suite | 116/121 passed | 122/127 passed | Same five environment failures; all six added refactoring tests pass. |
| Engine Python tests | 18/18 passed | 18/18 passed | PASS |
| Factory Python tests | 6/7 passed | 6/7 passed | One test requires missing `scikit-learn`; the approved isolated-venv install attempt could not resolve the managed package index. |

The five Node failures are unchanged from the recorded baseline: three local Debugger/Settings API launches fail with `EPERM`, and two local Engine starts exit during startup. The managed execution environment did not permit those localhost operations. No sandbox or proxy bypass was attempted.

## Focused checks

| Check | Result | Detail |
| --- | --- | --- |
| Protocol, prediction, interruption, and compatibility tests | 37/37 passed | Covers event mapping, request ID behavior, thread isolation, response validation, interruption confirmation, stale-prediction guards, and preserved exports. |
| API security extraction + existing Phase 1 tests | 19/19 passed | Verifies authorization behavior, security headers, JSON shape/content-type/size validation, compatibility re-exports, and prior API helper behavior. |
| JavaScript syntax | PASS | `node --check` succeeded for all application `.js` files. |
| Python Engine suite | PASS | `PYTHONPATH=apps/engine/src python3 -m unittest discover -s apps/engine/tests`. |
| Factory suite | 6/7 | `test_metrics_report_class_imbalance_without_accuracy_only` fails because `sklearn` is not installed. After approval, the install attempt failed because the managed package index hostname did not resolve. No package was installed; the temporary venv/cache were removed. |
| Swift helper build | PASS | Built `macos-notifier.swift` with `swiftc -parse-as-library`, writing compiler/module cache only under `/private/tmp`. |
| Swift helper signature | PASS | Ad-hoc signature verified; `codesign --verify` reports valid on disk and a satisfied designated requirement. This is not a bundled app identity or OS notification grant. |
| npm pack dry-run | PASS | Confirmed both extracted modules and `requirements-factory.txt` are in the package file set. No package was published. |
| CommonJS cycle scan | PASS | 32 app `.js` files; no cycles in statically discoverable relative `require()` edges. |
| `git diff --check` | PASS | No whitespace errors. |

## UNVERIFIED

- Live `agenzer` Debugger launch and `agenzer codex` native TUI flow: local server/Engine startup is blocked by the environment's `EPERM` failures.
- macOS notification authorization, delivery, notification click, and browser focus: source helper built and signed ad hoc, but no user-facing OS notification was sent or clicked.
- Fixed-input ScopeOracle output comparison: no model inference was run. ScopeOracle mathematical code, model checkpoints, feature construction, and prediction schema were unchanged by this pass.
- Settings API end-to-end HTTP behavior: existing integration launches are blocked by the same local Inspector `EPERM`; the extracted pure authorization/body helpers and prior direct tests pass.

## Dependency provenance

The Factory source imports NumPy and scikit-learn; scikit-learn's runtime dependencies (SciPy, joblib, and threadpoolctl) are pinned alongside them. NumPy's version matches the existing ScopeOracle requirements file. The chosen scikit-learn 1.8.0 release declares Python >=3.11 and NumPy/SciPy/joblib/threadpoolctl requirements in its [PyPI metadata](https://pypi.org/project/scikit-learn/1.8.0/). The existing adapter targets the ScopeOracle repository's Python 3.11 `.venv`. The external research repository's Torch/model runtime remains under that repository's own dependency management.

## Microarchitecture pass recheck

The following checks were run after the function-cluster comments, module
docstrings, and architecture documents were added. No function body, declaration
order, interface, schema, model code, or dependency changed in this pass.

| Check | Result | Notes |
| --- | --- | --- |
| Full Node suite | 122/127 passed | Same five environment startup failures as baseline: two Engine child startup failures and three Debugger/Settings local-server `EPERM` failures. |
| Focused Node suites | 43/43 passed | `refactoring`, Phase 1, Phase 4.3, and Phase 5. Includes App Server RPC Gate, prediction validation, interruption, API authentication, and compatibility-export coverage. |
| Engine Python suite | 18/18 passed | `PYTHONPATH=apps/engine/src python3 -m unittest discover -s apps/engine/tests`. |
| Factory Python suite | 6/7 passed | The same metrics test fails because `sklearn` is absent. No dependency installation was attempted in this pass. |
| JavaScript syntax | PASS | `node --check` succeeded for all application `.js` files. |
| Swift helper build and signature | PASS | `swiftc` built the helper; ad-hoc `codesign` verification reported a valid on-disk signature and satisfied Designated Requirement. This does not establish OS notification permission or click delivery. |
| npm package dry-run | PASS | Initial default npm cache access returned `EPERM` due root-owned cache entries. Re-running the non-installing `npm pack --dry-run --json` with a cache under `/private/tmp` succeeded; no package was published. |
| Static CommonJS cycle scan | PASS | 32 app `.js` files, no cycles among literal relative `require()` edges. Computed imports and non-CommonJS imports are outside this scan. |
| `git diff --check` | PASS | No whitespace errors. |

## Current unverified items

- The five Node startup tests cannot bind/start their local Debugger or Engine
  processes in this execution environment. Their failure modes match the
  recorded pre-pass baseline; no sandbox or proxy workaround was used.
- Factory's one failing test remains blocked by the missing `scikit-learn`
  dependency. The prior approved isolated install attempt could not reach the
  managed package index; this pass made no retry.
- No fixed-input ScopeOracle inference comparison or live `agenzer codex` TUI
  run was performed. The refactoring pass did not touch ScopeOracle math,
  checkpoints, input mapping, or thresholds.
- macOS notification permission, presentation, click callback, and Debugger
  focus remain unverified by this build/sign check.
