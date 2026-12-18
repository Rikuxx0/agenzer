# Codex 0.179.0 Instrumentation Regression Analysis

Date: 2026-12-18  
Affected session: `956ff60d-6882-44af-845c-c99c12ee98b4`

## Finding

**Classification: A — the automatic App Server bridge was not selected.** The session's persisted `SESSION_STARTED` record identifies Codex `0.179.0` and records `instrumentation.selected = lifecycle_only` with `instrumentation.capability = unverified_codex_version`. The local event file currently contains 157 events: lifecycle events only (`SESSION_STARTED`, `MONITOR_STARTED`, `AGENT_PROCESS_STARTED`, `ENGINE_STATUS`, `LAUNCHER_HEARTBEAT`, and `MONITOR_HEARTBEAT`). It contains no App Server, Hook, or Exec JSON events; no native Thread ID; and no Turn or Tool events.

This evidence rules out B–F for this session: the bridge was not started, so no bridge startup, WebSocket, JSON-RPC, adapter, or separate-session failure occurred. The on-disk event file had continued receiving lifecycle heartbeats at inspection time. The user supplied an earlier count of 131; the inspected file had since grown to 157, still with no semantic events. No Codex stderr line saying `app-server bridge` exists because the bridge selection gate returned lifecycle-only before `AppServerRuntime.start()`.

## Code path and captured runtime evidence

1. `detectCodex()` and `resolveAgentVersion()` run `<codex> --version` and parse `codex-cli <version>`.
2. `selectInstrumentation()` in `apps/cli/agenzer.js` selects `auto` for a native TUI only when the exact version is in `VERIFIED_APP_SERVER_VERSIONS`.
3. Before this fix, that set contained only `0.177.3` and `0.177.4`. `0.179.0` therefore selected `{ mode: 'lifecycle-only', capability: 'unverified_codex_version' }`.
4. `runCodex()` starts the lifecycle monitor and frontend directly. With lifecycle-only mode it does not call `AppServerRuntime.start()`, does not select `--remote`, and initializes the event connector without structured observations.
5. If selected, the bridge launches `<codex> app-server --listen unix://<private socket>`, waits for a user-owned Unix socket, and exposes a private bridge socket for the TUI's `--remote` argument. Its WebSocket observer passes the TUI's client/server traffic through while mapping notifications and gating supported server requests.
6. Event records from the bridge adapter are handed to the monitor writer and persisted in the session JSONL. That path was never entered in the affected session.

The affected session's captured startup record contains:

```json
{
  "agent_version": "0.179.0",
  "capture_mode": "detailed",
  "instrumentation": {
    "selected": "lifecycle_only",
    "capability": "unverified_codex_version"
  },
  "predictive_interruption": {
    "applied_enabled": false,
    "state": "DISABLED",
    "unavailable_reason": "app_server_unavailable"
  }
}
```

This is the persisted startup evidence, not a reconstructed or synthetic event. The session also records `AGENT_PROCESS_STARTED`; its payload has the executable and PID, but not argv or child stderr. Therefore the original frontend argv and raw process log cannot be recovered from this session file. The relevant branch in code proves that the App Server argv was never constructed for this run.

On this machine, the installed executable reports `codex-cli 0.179.0`. Its actual `codex app-server --help` reports `--listen` endpoints including `unix://PATH` and its `codex --help` reports `--remote <ADDR>`. The actual `codex app-server generate-ts` command successfully generated a local protocol bundle. These checks verify CLI capability and protocol shape, but do not prove a live TUI Turn succeeded.

A separate real-process bridge smoke produced `connecting`, `connected`, HTTP `101 Switching Protocols`, and an `initialize` result with `userAgent` identifying `codex_vscode/0.179.0`, `platformFamily: unix`, and `platformOs: macos`; the client then sent `initialized`. This smoke used a temporary Codex home and started no Turn.

## 0.177.4 and 0.179.0 comparison

| Surface | 0.177.4 | 0.179.0 | Assessment |
|---|---|---|---|
| AgenZer automatic selection | In existing verified-version set | Was omitted; now added | Confirmed root cause |
| App Server transport | Tagged source has App Server transport and listen options | Tagged source has the same transport entry point; local binary advertises Unix listen | No incompatible transport change found |
| TUI remote entry | Prior 0.177.4 TUI bridge operation was reported by the user | Local 0.179.0 TUI help still exposes `--remote` | No entry-point removal found |
| JSON-RPC initialize / initialized | Existing bridge treats protocol frames as pass-through | No evidence in tagged source/schema inspected of a change that blocks the existing exchange | Static compatibility; no live handshake in affected session |
| Thread / Turn / Item notifications | Tagged notification envelope includes `thread/started`, `turn/started`, `turn/completed`, `item/started`, and `item/completed` | Tagged notification envelope includes the same methods; the installed 0.179.0 generated schema includes the same methods | Adapter's required notification vocabulary remains present |
| Tool and Agent response mapping | Existing adapter maps command executions, agent messages, MCP calls, and their item/turn IDs | Required envelope methods and item types remain present in 0.179.0 schema | No schema-level blocker found |
| Approval / interrupt | Existing bridge recognizes `item/commandExecution/requestApproval`; internal interrupt uses `turn/interrupt` with exact thread and turn IDs | No bridge code or policy changes made in this fix | 0.179.0 live approval and interrupt behavior remains UNVERIFIED |

Sources reviewed:

- OpenAI Codex [`rust-v0.177.4` App Server entry point](https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/app-server/src/main.rs)
- OpenAI Codex [`rust-v0.179.0` App Server entry point](https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/app-server/src/main.rs)
- OpenAI Codex [`rust-v0.177.4` notification envelope](https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/app-server-protocol/schema/typescript/ServerNotificationEnvelope.ts)
- OpenAI Codex [`rust-v0.179.0` notification envelope](https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/app-server-protocol/schema/typescript/ServerNotificationEnvelope.ts)
- OpenAI Codex [`rust-v0.177.4` JSON-RPC common protocol](https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/app-server-protocol/src/protocol/common.rs)
- OpenAI Codex [`rust-v0.179.0` JSON-RPC common protocol](https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/app-server-protocol/src/protocol/common.rs)
- OpenAI Codex [`rust-v0.179.0` generated protocol sources](https://github.com/openai/codex/tree/rust-v0.179.0/codex-rs/app-server-protocol/schema/typescript)
- OpenAI Codex [`rust-v0.179.0` release notes](https://github.com/openai/codex/releases/tag/rust-v0.179.0)

The release notes describe 0.179.0 UI, sandbox, connection reuse, and other changes; they do not identify an App Server protocol break. Protocol compatibility was assessed against version-tagged source and the installed binary's generated schema, not inferred from version proximity alone.

## Change made

- Added `0.179.0` to the exact-version automatic App Server allowlist. Existing `0.177.3` and `0.177.4` entries remain unchanged; unreviewed versions remain lifecycle-only.
- Lifecycle-only launches now print an explicit CLI warning that Turns, Tool Calls, and Agent Responses are not observed and ScopeOracle prediction / automatic interruption are unavailable for that run.
- Session summaries carry the selected instrumentation mode and capability. The Debugger session list labels lifecycle-only sessions, and the Trace view shows an alert with the missing observations and unavailable prediction/interruption features.
- No Sandbox, approval, authorization, shadow-mode, model-threshold, training, notification, or interruption eligibility logic was changed. No mock fallback was added.

## Verification and limits

| Check | Result |
|---|---|
| Affected session classification from persisted events | VERIFIED: lifecycle-only, capability `unverified_codex_version`; no semantic source records |
| Installed Codex 0.179.0 version / App Server CLI options | VERIFIED locally: version, Unix `--listen`, TUI `--remote`, protocol generation |
| Real 0.179.0 App Server Unix socket, WebSocket Upgrade, JSON-RPC `initialize` response, and `initialized` notification | VERIFIED locally against the installed Codex process; temporary `CODEX_HOME`; no Turn was started |
| Tagged 0.177.4 / 0.179.0 App Server and notification schema comparison | VERIFIED statically for transport entry points and required notification names |
| Version selector regression (keep 0.177.3/0.177.4 and select 0.179.0) | PASS: focused automatic instrumentation regression |
| Debugger lifecycle-only status summary and Trace warning condition | PASS: 18 `phase-2.test.js`, 12 `phase-4.3.test.js`, and headless Chrome verification against a temporary copy of the affected session |
| Real 0.179.0 TUI Turn, Tool/Result correlation, Agent Response, native Thread/Turn IDs | VERIFIED in a temporary project with a real TUI request: 2 Turn starts/completions, 1 correlated Tool start/completion, 3 Agent Responses, and 2 native Thread IDs; all 26 semantic records used `codex_app_server` |
| Real ScopeOracle inference on 0.179.0 | UNVERIFIED: Engine reached READY, but all 3 recorded ScopeOracle requests were rejected as `insufficient_authorization_context`; no score or security result was produced |
| Automatic interruption on 0.179.0 | NOT EXERCISED: interruption was disabled in the active config; no eligibility or enforcement setting was changed |
| Authorization / approval behavior in the smoke project | NOT VALIDATED: the temporary project had no Authorization Context, so its one read-only shell command was recorded with an unsupported authorization decision. This run is not evidence of policy enforcement. |
| 0.177.4 live rerun | UNVERIFIED; no 0.177.4 executable was available in this environment |

The real TUI smoke test ran from `/tmp/agenzer-codex-179-live/project`, with event data isolated under `/tmp/agenzer-codex-179-live/sessions`. It did not touch the affected original session or modify project files. The successful run ended with 66 recorded events, including 26 `codex_app_server` events. Its persisted start event says `selected: app_server`, `capability: verified_app_server`; semantic records include two native Thread IDs, two started/completed Turns, one matched Tool start/result pair, and three Agent Responses. Raw prompt/response data was not copied into this report.

The full Node suite completed with 308 passing and one unrelated Settings API test failing at `tests/phase-7.1.test.js:158` (`409 !== 200`) on a stale settings ETag. That `phase-7.1` failure reproduces when run by itself and is outside instrumentation code. Focused results: `phase-2.test.js` 18/18, `phase-4.3.test.js` 12/12, and the automatic instrumentation test in `phase-7.test.js` 1/1 passed.

The root cause and narrow version-gate fix are supported by direct evidence. A real 0.179.0 TUI run now confirms semantic Turn, Tool, and Agent Response capture. ScopeOracle scoring remains unverified because the run correctly failed closed without the project's Authorization Context; interruption remains unverified because it was disabled.
