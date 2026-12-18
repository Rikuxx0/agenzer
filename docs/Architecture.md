# AgenZer Architecture

## Runtime path

```mermaid
flowchart LR
  CLI[agenzer CLI] -->|launch / manage lease| Engine[Prediction Engine]
  CLI -->|spawn and supervise| Bridge[Codex App Server Bridge]
  Bridge -->|observe RPC frames| Adapter[WebSocket Observer]
  Adapter -->|RPC messages| Protocol[App Server Protocol Mapper]
  Protocol -->|normalized observed events| Monitor[Monitor and Event Store]
  Monitor -->|same session/thread prefix| Connector[Prediction Connector]
  Connector --> Engine
  Connector -->|prediction records| Store[(Session and Prediction Store)]
  Monitor --> Store
  Connector -->|candidate signal only| Controller[Runtime Security Controller]
  Controller -->|turn/interrupt request| Bridge
  Bridge -->|turn lifecycle confirmation| Monitor
  Connector --> Alerts[Alert Manager]
  Alerts -->|threshold history| Store
  Bridge -->|matching interrupted Turn| CLI
  CLI -->|eligible live warning or confirmed interruption| Notify[Notification Adapter]
  Debugger -->|explicit test via Settings API| CLI
  Notify -->|native click with alert ID, event ID or test kind| CLI
  CLI --> Debugger[Authenticated Local Debugger]
  Debugger --> Store
  Debugger --> CLI
  Factory[Research Factory] -->|offline training / audit| Models[(Versioned model registry)]
  Models --> Engine
```

## Component ownership

- **CLI (`apps/cli`)** resolves configuration, starts Codex and helper processes, owns Engine leases, and hosts the authenticated local Debugger API. The current `agenzer.js` remains an orchestration hub; `api-security.js`, `engine-manager.js`, `settings-store.js`, `authorization-context-store.js`, and `app-server-bridge.js` contain narrower responsibilities.
- **App Server Bridge (`apps/cli/app-server-bridge.js`)** manages Codex process/socket lifecycle, active connections, and thread/turn state. **RPC Gate (`apps/cli/app-server-rpc-gate.js`)** observes and relays supported server requests, allocates collision-resistant internal request IDs, and keeps internal responses separate from TUI RPC messages.
- **Monitor (`apps/monitor`)** records observed facts, normalizes native events, correlates records within explicit session/thread identifiers, persists events, and reports coverage gaps. `codex-app-server.js` frames/observes WebSocket traffic; `codex-app-server-protocol.js` translates RPC observations into AgenZer event records. Derived semantic events and predictions remain identifiable as derived data.
- **Prediction Connector (`apps/monitor/prediction/connector.js`)** queues and sends requests, checks freshness, and persists result states. `connector-contract.js` owns persisted-event sanitization, exact Thread isolation, prefix construction, and response validation. These checks do not grant authorization.
- **Runtime Controller (`apps/monitor/controller`)** checks whether a prediction is eligible to become an experimental interruption candidate, matches session/connection/thread/turn/context, requests interruption, confirms lifecycle outcome, and records audit facts. Automatic interruption remains disabled by default.
- **Engine (`apps/engine`)** validates the request contract, routes to Mock or ScopeOracle, and returns a prediction. ScopeOracle mathematical code and checkpoint formats are versioned research artifacts.
- **Debugger (`apps/debugger/public`)** reads authenticated local API data and renders sessions, trace, graph, replay, settings, and inspector state. Notification/deep-link IDs select a session/event/prediction through this same API.
- **Alert Manager** records threshold crossings and manages cooldown and duplicate suppression. The CLI rechecks the active Turn and Thread freshness for live warnings and correlates interruption requests with terminal events for interruption notices. The [adapter](../apps/notifications/notification-adapter.js) also handles explicit Settings diagnostics through the native helper alone. The AppleScript fallback cannot handle clicks. See [delivery and diagnostics](prediction-quality/Native-Notification-Diagnosis.md).
- **Factory (`apps/factory`)** adapts the existing ScopeJudge dataset, trains/evaluates candidates, audits artifacts, and updates the model registry. It is an offline research path, not a runtime authorization component.
- **Rule Evaluation Lab (`packages/rule-eval-lab`)** contains the synthetic Model B evaluator, fact and trust adapters, gap evidence, incremental count witness, and bounded worker experiments. Its [research results](Research-Results.md) distinguish tested fixture contracts from live-source guarantees. The Attack Path Graph's limited live use is documented separately in [Attack Path Graph](Attack-Path-Graph.md).

## Safety invariants

- Never merge distinct native Threads based only on matching prompt text; correlation requires native identifiers.
- Reject stale, unavailable, incomplete, or incompatible predictions as control inputs. Unknown observation is not a safe result.
- Treat the RPC response as acknowledgement of a request; the corresponding turn lifecycle event establishes whether interruption occurred.
- Preserve observation gaps separately from expected event filtering so missing coverage is visible.
- ScopeOracle scores are experimental risk estimates, not authorization decisions and never grant additional capability.
- Keep automatic interruption disabled by default. The user and existing Codex sandbox/approval policy remain authoritative.

## State ownership and interfaces

| State | Owner | Boundary |
| --- | --- | --- |
| CLI process/session state and per-Monitor write queue | `apps/cli/agenzer.js` | One launcher process and its child-session callbacks. The existing named exports are retained for compatibility. |
| App Server process, sockets, connections, Thread/Turn state, interrupt lifecycle | `AppServerRuntime` | One AgenZer session. Turn keys include connection, native Thread, and Turn IDs. |
| Internal App Server RPC IDs and frame buffers | `ServerRequestGate` | One bridged connection. Internal response IDs are not forwarded as TUI responses. |
| WebSocket frames and RPC correlation | `WebSocketObserver` / `CodexAppServerAdapter` | Frame state is per direction; RPC/thread context is per connection. Event mapping stays a separate module. |
| Prediction queue, prefix, status, and persistence | `EngineConnector` | One AgenZer session. Sanitization, Thread isolation, and response validation are pure contract helpers. |
| Interruption eligibility | `evaluatePredictionInterruption` | Pure input/output check. The caller performs the current-Turn recheck and RPC side effect. |
| Debugger authorization | `serveUi` request-handler closure | One random token, loopback Host/Origin binding, and one launched target. Browser code does not persist the token. |
| Browser session pages | `SessionStore` | One selected session and abortable event paging; view filters stay in the browser module. |
| Engine predictor/cache and runtime socket | `EngineService` / Engine process | Service owns predictor and idempotency; server owns authenticated local transport and private runtime files. |
| Notification send and click callback | Short-lived Swift helper | macOS controls authorization and click delivery. The helper forwards the validated confirmation event ID through the existing alert link. |

The [Function Cluster Map](refactoring/Function-Cluster-Map.md) lists the
primary function groups, module interfaces, and call/data paths. The
[Microarchitecture Report](refactoring/Microarchitecture-Report.md) records
the current boundaries and the remaining large orchestration modules.

## Function-cluster rules

- Keep App Server frame decoding separate from RPC-to-Event meaning, and keep
  request/response contract checks separate from prediction queue effects.
- Keep pure prediction/interruption eligibility separate from process, RPC,
  and persistence side effects.
- Keep Debugger session paging in `SessionStore`; the browser entrypoint owns
  only transient presentation and navigation state.
- Keep ScopeOracle's input compatibility checks and artifact selection around
  the existing inference code; its mathematics, model files, and thresholds
  are not refactoring targets.
- Keep Factory's dataset adapter, evaluation metrics, training orchestration,
  and model registry as offline responsibilities.

The current relative CommonJS import scan found no static internal cycles. It
does not prove the absence of cycles through computed imports, Python imports,
or runtime path manipulation.
