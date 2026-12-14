# Microarchitecture Refactoring Report

Date: 2026-12-14

## Objective and scope

This pass makes the AgenZer function clusters, state owners, and internal
contracts easier to follow without changing runtime behavior. The starting
worktree already contained Phase 7–8.3 changes and the prior behavior-preserving
extractions. Those edits were preserved; this pass did not reset or rewrite
them.

The existing focused seams are retained: local API security, App Server RPC
gating, RPC-to-Event mapping, prediction input/response contracts, and pure
interruption eligibility. This pass adds module/section documentation around
the actual ownership boundaries and records their function-level relationships
in [Function-Cluster-Map.md](Function-Cluster-Map.md).

## Refactoring and documentation changes

- Added a browser module overview and section headers in `debugger.js` for the
  local API client, transient UI state, localization/navigation, session/trace,
  Inspector, deep-link focus, graph/replay/compare, Settings/Authorization
  Context, and refresh lifecycle.
- Clarified the transport observer versus RPC-to-event mapper and the
  connector's event-intake, queue, Engine communication, persistence, and
  shutdown clusters.
- Added Engine module docstrings for the schema, service, transport, Mock
  predictor, and ScopeOracle adapter. Added section boundaries for transport,
  runtime configuration, API handling, model selection, and inference service.
- Added ScopeOracle runtime section boundaries for user-supplied context/input
  validation, semantic mapping, artifact selection, and inference response
  construction. No inference code or mathematical operation was changed.
- Added Swift documentation for the short-lived UserNotifications delegate,
  OS-controlled authorization, identifier validation, click handoff, and app
  entrypoint.
- Added small Factory training section labels. Existing Factory module
  docstrings already identify dataset, evaluation, registry, audit, diagnosis,
  and reproduction roles.
- Corrected one CLI route comment to describe the packaged static module/style
  assets accurately.
- Expanded `Architecture.md` with state ownership, interfaces, and security
  invariants. No new service, framework, or dependency was introduced.

No function bodies were relocated. The current initialization and closure
capture order is relied on by the CLI's one-session orchestration and local API
routes. A source move would not improve the current ownership split enough to
justify changing evaluation order without a narrower integration harness.

## Encapsulation and interface boundaries

The principal state is now documented at its current owner:

- `AppServerRuntime` owns process/socket/connection/Thread/Turn lifecycle;
  `ServerRequestGate` owns per-connection frame buffering and internal RPC
  correlation.
- `CodexAppServerAdapter` owns per-connection protocol correlation; each
  `WebSocketObserver` owns only its directional frame buffer. The mapper takes
  an explicit context and preserves native Thread identity.
- `EngineConnector` owns a single session's prefix, queue, timer, Engine status,
  persistence, and alert sequencing. Contract helpers do not own those effects.
- Interruption eligibility is a pure decision. The runtime caller owns the
  re-check and RPC side effect; turn lifecycle observation owns confirmation.
- The Debugger API handler closure owns one authenticated loopback token and
  expected origin. Browser view filters are ephemeral, while `SessionStore`
  owns event paging and cancels requests on session switches.
- Swift owns one short-lived helper invocation. It only passes a validated
  Alert ID through to the existing CLI route; macOS owns permission and click
  delivery.
- `EngineService` owns predictor initialization, inference serialization, and
  request-ID idempotency. `server.py` owns private transport and process state.
- Factory functions consume explicit dataset/output paths; the registry owns
  artifact identity validation and selection.

Existing public/compatibility exports remain unchanged. In particular,
`agenzer.js`, `app-server-bridge.js`, `codex-app-server.js`, and the prediction
connector retain the entrypoints already used by CLI flows and tests. Newly
extracted helper modules remain internal implementation boundaries, even where
their small functions are exported for direct unit coverage.

## Security rationale made explicit

- Different native Threads are not merged from matching prompt strings because
  prompt equality does not establish shared RPC or execution history.
- A stale prediction cannot interrupt a later Turn; the prediction must be
  timely and bound to the same session, connection, Thread, Turn, and anchor.
- An unknown/unclassified Thread is excluded from intervention because it
  cannot be shown to represent the user's active task.
- An interrupt RPC response acknowledges the request only. The terminal Turn
  event establishes whether Codex actually interrupted.
- Interruption is not automatically resumed: a new user instruction is a
  separate decision and can carry different intent.
- ScopeOracle scores are experimental risk signals; existing user and Codex
  authorization policy remains the permission boundary.
- Missing frame/event coverage is recorded as a gap and blocks control input;
  an unobserved event is not treated as a normal or safe event.
- Authorization Context is accepted only through its existing user-supplied,
  validated project binding and digest; predictor output cannot invent it.
- Automatic interruption remains off by default. The Mock predictor retains
  synthetic markers and is not substituted for a ScopeOracle result.

These points describe existing guards and protocol handling; they do not add or
weaken a runtime condition.

## Dependency and behavior compatibility

- No package, framework, service, CLI command, API route, Settings field, Event
  or Prediction schema, model artifact, checkpoint, feature, threshold, or
  authorization rule changed.
- No import edge or public export was added or removed.
- No model math, Factory training/evaluation math, notification authorization,
  Sandbox, Approval Policy, Shadow Mode, or default-off controller behavior was
  changed.
- Comments and docstrings do not alter evaluation order. No function or
  declaration was moved.

## Remaining design debt

- `apps/cli/agenzer.js` remains the process composition root and still contains
  a long `runCodex` lifecycle and a large `serveUi` route dispatcher. They share
  process/session callbacks and the token/Host/Origin closure, so an extraction
  needs a focused injected-interface design and live local API tests.
- `apps/debugger/public/debugger.js` remains a single browser entrypoint. Its
  view state and rendering functions are grouped, but splitting it requires
  preserving ES-module asset serving, translation evaluation, and deep-link
  initialization order.
- `apps/engine/src/agenzer_engine/server.py` still defines the HTTP handler
  inside `make_handler`; this keeps the handler bound to one service/config/
  limiter instance but makes static inspection less direct.
- `apps/factory/training.py` retains the established grouped-fold workflow in
  one orchestration function. Splitting its phases risks changing the fixed
  evaluation and artifact-registration sequence.
- A static CommonJS dependency scan cannot see computed imports, Python runtime
  path manipulation, or dynamic Swift/LaunchServices behavior.

## Verification

Post-comment/post-document checks are recorded in
[Verification-Log.md](Verification-Log.md). The previous baseline's five Node
environment failures, missing Factory `scikit-learn`, and unavailable live
Debugger/Engine runtime are tracked separately from source regressions.
