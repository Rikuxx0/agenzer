# Function Cluster Map

Date: 2026-12-14

This map describes the checked-in module boundaries and the primary function
clusters within them. It follows state ownership and data flow rather than
line count or naming similarity. Function order is intentionally unchanged in
this pass so JavaScript evaluation, closure initialization, and Python import
registration retain their current behavior.

## Runtime flow

```mermaid
flowchart TD
  Main[CLI main / command dispatch] --> Args[Launcher option parsing]
  Args --> EngineLease[Engine selection and session lease]
  EngineLease --> Launch[runCodex and child lifecycle]
  Launch --> Bridge[AppServerRuntime]
  Bridge --> Gate[Per-connection ServerRequestGate]
  Bridge --> Observer[WebSocketObserver]
  Observer --> Mapper[App Server RPC-to-event mapper]
  Mapper --> Monitor[Monitor process and Event Store]
  Monitor --> Connector[Session EngineConnector]
  Connector --> Contract[Prediction request/response contract]
  Contract --> Engine[EngineService]
  Engine --> Predictor[Mock or ScopeOracle adapter]
  Connector --> Prediction[(Prediction records)]
  Connector --> Alert[AlertManager]
  Alert --> History[(Threshold history)]
  Bridge -->|matching interrupted Turn| Launch
  Launch -->|confirmed automatic interruption and delivery enabled| Notify[Notification adapter]
  Connector --> Eligibility[Pure interruption eligibility]
  Eligibility --> Bridge
  Bridge -->|turn/interrupt RPC and later lifecycle event| Monitor

  Main --> LocalAPI[serveUi and authenticated local API]
  LocalAPI --> Browser[Debugger browser entrypoint]
  Browser --> SessionStore[SessionStore event paging]
  Browser --> Inspector[Trace / Graph / Replay / Inspector / Settings]
  Notify -->|validated confirmation event ID on click| CLIAlert[agenzer alert open]
  CLIAlert --> LocalAPI

  Factory[Offline Factory commands] --> Data[Read-only ScopeJudge adapter]
  Data --> Train[Training and evaluation]
  Train --> Registry[Hash-checked model registry]
  Registry --> Predictor
```

The `turn/interrupt` RPC acknowledgement is a transport fact. The matching
turn lifecycle event is the separate confirmation of an interruption.

## Runtime clusters and state ownership

| Component | Function cluster | State owner and data boundary | Interface boundary |
| --- | --- | --- | --- |
| `apps/cli/agenzer.js` | Command dispatch: `main`, command handlers, `parseLauncherOptions` | Process-level `STORE`, event bus, session manager, monitor writers, version cache, static asset contract | CLI entrypoint and compatibility `module.exports`; named exports and their order are retained. |
|  | Launch orchestration: `runWithEngine`, `runCodex`, `forwardCodex` | `runCodex` owns the child process, Monitor child, session finalization, and their callbacks for one invocation | Calls focused engine, bridge, monitor, connector, and controller modules. |
|  | Event construction and bounded Monitor pipe: `makeEvent`, `emit`, `drainMonitor`, `endMonitor` | WeakMap stores per-Monitor queue/backpressure state; limits are module constants | JSONL Event Schema is unchanged. Queue overflow becomes an explicit degradation event. |
|  | Codex / authorization context: version and instrumentation selection, context loading and project-root resolution | Current process owns only the resolved launch context; per-project context persistence belongs to `authorization-context-store.js` | Existing CLI options and validated context contract. |
|  | Debugger API: `serveUi`, settings and session routes, static assets | HTTP handler closure owns one random API token, expected Host/Origin, and selected deep-link target | Authenticated loopback API; browser receives the token in the URL fragment, which the entrypoint removes from browser history. |
| `apps/cli/app-server-bridge.js` | Socket validation and runtime lifecycle: `codexSocketLinkTarget`, `safeSocketUnlink`, `AppServerRuntime.listen/accept/close` | One `AppServerRuntime` owns the server process, private sockets, connections, active connection, turn map, and interruption records | `AppServerRuntime` methods; compatibility exports remain in place. |
|  | Thread/Turn observation and interruption: `observeTurnEvent`, `getTurnState`, `requestTurnInterrupt` | Correlation is keyed by connection + native Thread + Turn and scoped to the AgenZer session | Uses the gate's internal RPC API. RPC success does not mark the turn interrupted. |
| `apps/cli/app-server-rpc-gate.js` | JSON-RPC ID/frame helpers and per-connection request/response gate | Each Transform instance owns a bounded frame buffer, internal pending requests, and declined-request tracking | Exports only `ServerRequestGate` and `encodeClientTextFrame`; TUI-originated RPC IDs and internal IDs are isolated. |
| `apps/monitor/codex-app-server.js` | WebSocket framing and per-direction transport observer | Each `WebSocketObserver` owns bounded handshake/frame/fragment state; adapter owns client/server observers and a session-local mapping context | Exports compatibility mapper names from the protocol module. |
| `apps/monitor/codex-app-server-protocol.js` | Identifier normalization, request correlation, Thread/Turn extraction, normalized Event mapping | Caller-supplied context owns pending maps and Thread identity; the mapper does not merge by prompt text | `mapAppServerMessage` and normalized item vocabulary. Native event identity is preserved. |
| `apps/monitor/prediction/connector.js` | Engine status/polling, event intake, prediction queue, Engine request, persistence, alert evaluation, shutdown | One `EngineConnector` owns one AgenZer session's event prefix, queue, timers, status, and persistence lifecycle | `EngineConnector` is the runtime interface; helper exports remain for compatibility. |
| `apps/monitor/prediction/connector-contract.js` | Persisted event sanitization, ScopeOracle input selection, exact Thread prefix, response validation | Pure contract functions; no Engine, filesystem, or queue state | Internal shared helpers, also directly tested. Cross-session/cross-Thread inputs fail closed. |
| `apps/monitor/controller/prediction-interruption.js` | Isolated Mock test boundary and prediction eligibility | Pure functions; they return eligibility/reason and perform no RPC | Caller must separately re-check current active Turn and issue the bridge request. ScopeOracle remains a risk estimate, not permission. |
| `apps/monitor/controller/*` | Authorization/policy evaluation, interruption lifecycle/audit persistence | Decision store persists observed requests, responses, and terminal lifecycle facts | Existing controller and event schemas. Eligibility does not widen Codex policy. |
| `apps/debugger/public/debugger.js` | Authenticated API calls, transient filters/navigation, trace selection, Inspector, graph/replay/compare, Settings/context, refresh/bootstrap | Browser module owns transient view state; `SessionStore` owns selected session, paged events, cursor, and in-flight cancellation | Browser entrypoint is served as a packaged ES module; no additional backend API. |
| `apps/debugger/public/session-store.mjs` | Session switch and paged event refresh | A single `SessionStore` owns event-page state and cancels stale fetches on session change | Small class API used by the browser entrypoint. It verifies each page belongs to its selected session. |
| `apps/debugger/public/i18n/*` and `risk-view.mjs` | Translation/display labels and warning-anchor/filter derivation | Locale belongs to i18n state; risk index is derived from session prediction/alert data | Pure presentation helpers; no changes to event or prediction schemas. |
| `apps/notifications/notification-adapter.js` | Copy/kind policy, identifier validation, private helper build/sign, bounded helper IPC, fallback | Adapter invocation owns one request/result wait; no daemon or permission database state | `deliverNotification` plus compatibility helper exports. OS permission is left to macOS. |
| `apps/notifications/macos-notifier.swift` | Bundle identity diagnostics, UserNotifications authorization/send, click payload validation, CLI deep-link handoff | Short-lived app delegate owns send completion and diagnostics; click relaunch is driven by macOS | Bundle command arguments and private result record; action payload carries only validated Alert ID. |
| `apps/engine/src/agenzer_engine/schemas.py` | Request/result validation and bounded primitives | Stateless | Versioned Engine JSON contract. |
| `apps/engine/src/agenzer_engine/service.py` | Predictor lifecycle/status, serialized inference, request-ID idempotency, response construction | One `EngineService` owns predictor and bounded cache/locks | `(status, schema response)` boundary consumed by the local server. |
| `apps/engine/src/agenzer_engine/server.py` | Private runtime config/state, Unix HTTP server, token validation, rate limit, process lifecycle | One Engine process owns private socket/config state and server workers | Existing local HTTP paths and bearer token; no external network listener. |
| `apps/engine/src/agenzer_engine/predictors/*` and `tools/scopeoracle_runtime.py` | Mock signal or ScopeOracle artifact loading, compatible input mapping, inference, result metadata | Predictor instance owns model resources; runtime loader validates local context/events/checkpoint identity | Predictor protocol. ScopeOracle mathematics, checkpoint, features, and thresholds are unchanged. |
| `apps/factory/*` | Read-only dataset adapter, training orchestration, metrics, audit/diagnosis, registry and CLI wrappers | Training and registry functions own their explicit filesystem outputs; dataset adapter temporarily exposes existing research code for import | Offline research commands and JSON manifests; not part of runtime authorization. |

## Component-local function ordering

- **CLI** keeps process constants/state first, then event/write helpers, launch
  selection and Authorization Context handling, `runCodex`, Monitor/settings
  lifecycle, `serveUi` routes, handlers, Engine lifecycle, and dispatch/exports.
  `runCodex` and `serveUi` remain orchestration hubs; their nested ordering is
  left intact because callbacks and route closures capture runtime state.
- **Bridge** keeps validated socket helpers before `AppServerRuntime`; lifecycle
  methods initialize the connection path before Thread/Turn observation and
  interruption, then teardown. The RPC gate is a separate Transform module.
- **Monitor** keeps WebSocket decoding in `codex-app-server.js` and RPC meaning
  in `codex-app-server-protocol.js`. The connector keeps event intake before
  enqueue/drain, then persistence/alert evaluation, then close.
- **Controller** keeps pure eligibility separate from the caller's side effects
  and separate again from persisted decision/audit lifecycle.
- **Debugger** keeps API setup and transient state before rendering; event paging
  is delegated to `SessionStore`; trace/Inspector, graph/replay, Settings/context,
  and polling remain in their existing dependency order.
- **Engine and Factory** retain their schema → service → transport and
  dataset → training/evaluation → registry layering. No inference or training
  function was moved in this pass.

## Dependency notes

The statically discoverable relative CommonJS `require()` graph has no internal
cycles. This scan cannot prove absence of cycles through computed imports,
runtime path manipulation, or Python imports. No module dependency was added by
this pass. Compatibility re-exports from the original bridge/adapter modules
remain so existing internal and test consumers keep their current entrypoints.
