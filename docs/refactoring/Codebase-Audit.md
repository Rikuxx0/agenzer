# AgenZer Codebase Audit

Date: 2026-12-14

## Scope and baseline

This audit covers the CLI, App Server bridge, monitor and prediction pipeline, runtime controller, engine, debugger, notification adapter, and research Factory. The worktree already contained Phase 7–8.3 edits and untracked phase reports/tests before this refactoring began. Those changes are baseline work and must be preserved.

The codebase has 28 application JavaScript files. A static scan of relative CommonJS `require()` edges found no internal cycles. This scan does not cover computed imports or Python imports. The project has no configured lint, unused-code, or cyclomatic-complexity tool, so complexity findings below are responsibility and control-flow observations rather than a calibrated metric.

Baseline checks before refactoring:

| Check | Result | Notes |
| --- | --- | --- |
| Node tests (`node --test tests/*.test.js`) | 116/121 passed | Five failures were environment `EPERM` failures for local inspector/engine startup. |
| Engine Python tests | 18/18 passed | Baseline before source edits. |
| Factory Python tests | 6/7 passed | One failure because `scikit-learn` is not installed (`ModuleNotFoundError: sklearn`). No package was installed. |
| CommonJS internal cycle scan | 0 cycles | Static relative-require scan only. |

## Findings by area

### CLI and process management

- `apps/cli/agenzer.js` is 1,190 lines and owns CLI dispatch, Codex launch orchestration, monitor lifecycle, local API authorization, settings assembly/update routes, notification diagnostics, and debugger serving. `runCodex` spans roughly lines 180–589 and `serveUi` starts around line 757; these are the highest-risk responsibility concentrations.
- Engine leases and predictor/model selection already have a separate module (`engine-manager.js`), and settings persistence is in `settings-store.js`. Preserve those boundaries and avoid relocating policy checks without focused tests.
- `package.json` declares no npm scripts or runtime dependencies. The app uses Node built-ins and internal modules.

### App Server bridge and Monitor

- `apps/cli/app-server-bridge.js` (413 lines at baseline) combined server-request gating with socket-path validation, process/socket lifecycle, connection handling, thread/turn state, and interrupt dispatch. `app-server-rpc-gate.js` now owns RPC interception, request ID correlation, and internal approval/interruption relay; the bridge owns runtime lifecycle and turn state.
- `apps/monitor/codex-app-server.js` (316 lines at baseline) combined WebSocket frame observation with JSON-RPC message-to-event normalization. These are separate responsibilities; protocol mapping now lives in `codex-app-server-protocol.js`, while the original module keeps compatibility exports.
- `apps/monitor/prediction/connector.js` (519 lines at baseline) combined event sanitization/thread isolation, prefix construction, response validation, Engine communication and queueing, timeout/status handling, and prediction persistence. Input/prefix sanitization, Thread isolation, and response validation now live in `prediction/connector-contract.js`; the connector still owns asynchronous transport, ordering, status, and persistence.
- Thread identity is intentionally kept explicit. Equal prompt text is not sufficient evidence that two Thread streams are duplicates.

### Runtime controller and predictions

- `apps/monitor/controller/prediction-interruption.js` is already a small, isolated prediction eligibility gate. Keep its rejection conditions explicit and side-effect free where possible.
- Prediction generation and intervention are distinct. Engine unavailability or missing observation data must remain unavailable/unknown; neither can become a safe/allow result.
- A stale or cross-thread prediction must not be treated as a control signal. RPC acknowledgement and confirmed `turn/completed` interruption are separate lifecycle facts.
- Automatic interruption is experiment-only and defaults off; ScopeOracle risk is not authorization.

### Debugger and notifications

- `apps/debugger/public/debugger.js` is 596 lines and owns API calls, UI state, session navigation, trace, graph, replay, inspector, settings, authorization context, localization, and deep-link focus. It is ordinary browser JavaScript without a module bundler; splitting requires preserving script loading and deep-link ordering.
- `apps/notifications/notification-adapter.js` (174 lines) combines native helper discovery/build/signing, helper IPC, notification dispatch, and fallback behavior. The OS authorization path must remain unchanged.
- `apps/notifications/macos-notifier.swift` (212 lines) implements the native UserNotifications helper. It requires macOS validation for signing, notification permission, and click delivery; source inspection alone cannot establish those behaviors.

### Engine and Factory

- The Python Engine is divided into schema validation, service, predictor, and HTTP server modules. `server.py` (315 lines) still combines HTTP/socket setup with request handling, but it is a coherent process boundary and not the first refactoring target.
- Factory files separate dataset adaptation, evaluation, training, audit, diagnosis, and model registry. `training.py` (347 lines) is the largest Factory module. The core workflow imports NumPy and scikit-learn; diagnosis additionally uses PyTorch through the existing ScopeOracle research environment.
- The only Python dependency manifest found was `apps/engine/tools/requirements-scopeoracle-mlx.txt`. It pins the ScopeOracle/MLX runtime, but no Factory manifest existed. The local test interpreter has NumPy 2.5.0 and no scikit-learn. `dataset_adapter.py` also looks for the existing ScopeOracle repository's Python 3.11 `.venv`; its research/runtime dependencies are managed outside this repository.
- Exact versions, dataset loaders, checkpoints, and model outputs are part of the research reproducibility boundary and must not be modified as a side effect of code cleanup.

### Tests, duplication, naming, and comments

- Node phase suites cover CLI/API, App Server, predictions, notification, and controller paths. Engine and Factory use Python `unittest`. Browser scripts are separate from `tests/*.test.js` and require a live debugger environment.
- The tests are phase-oriented rather than module-oriented, so responsibilities are sometimes tested only through CLI/API integration. Add tests at extracted pure seams without changing external schemas.
- Existing code uses named constants for many protocol and safety limits, but some protocol event names and status literals remain inline. Only promote them when doing so clarifies a shared contract; broad string replacement would add risk.
- Local API authorization and bounded JSON request/response helpers were also co-located in `agenzer.js`; they are now in `apps/cli/api-security.js`, with direct tests for host, origin, token, CSRF, content-type, shape, and size constraints.
- No dead-code finding is asserted: there is no configured whole-repository usage analyzer, and command-line/research entry points may be consumed externally.
- Magic values are a mix of named protocol/settings constants and localized per-route limits. The RPC gate's internal timeout, ID allocation attempts, and frame-size ceiling now have named constants; remaining limits should be named only where they represent a shared contract.
- Error handling differs by boundary: user-facing CLI/API paths propagate typed errors, while monitors and notification observers often catch failures and record a gap/degraded status so they do not stop the observed process. Some best-effort catches are terse and deserve case-by-case rationale rather than blanket normalization.
- Legacy launcher paths (Hooks and Exec JSON) and tested Codex version selection remain active compatibility surfaces; no compatibility code was removed as obsolete without evidence.
- Comments should explain security invariants, not restate syntax. The rationale for preserving Thread separation, stale-prediction rejection, RPC-vs-interruption confirmation, observation gaps, non-authoritative risk estimates, and default-off interruption should remain visible near the relevant guards.

## Audit conclusion

The low-risk extractions separate App Server protocol normalization from WebSocket framing, prediction input/response contracts from Engine transport, and local API security/body handling from the CLI entrypoint, while preserving current exports and behavior. Injected settings payload construction and the CLI's launch/API route responsibilities remain candidates for later steps with focused integration coverage. No broad rewrite, UI redesign, model change, or safety-condition reduction is justified by this audit.
