# Evidence-grounded Attack Path Graph

## Overview

The Debugger's existing Graph page now has an **Attack paths / 攻撃経路** mode. It analyzes events already stored in an AgenZer session and returns the separate, versioned `attack-path-graph.v1` contract. It is read-only and is built on demand from the session JSONL; it does not create a second store or change agent execution, approval, interruption, prediction, or controller behavior.

The graph distinguishes recorded actions, reported results, resource identity gaps, Model B findings, evidence, collection gaps, and unresolved preconditions. It never treats an event sequence or a count finding as proof that an attack succeeded.

## Architecture audit

- **Existing UI:** `apps/debugger/public/debugger.js`, the Graph page's mode selector, SVG node/edge renderer, zoom, pan, fit, keyboard and pointer selection, and the shared event detail panel.
- **Existing graph builder:** `packages/analysis-core/graph.js` builds the Behavior graph from stored Common Events. Its `OBSERVED_NEXT` edges use AgenZer sequence numbers and are explicitly non-causal.
- **Rendering library:** none. The Debugger uses native SVG and a fixed-column layout. Attack Paths reuses that renderer and its controls.
- **Existing API:** `/api/analysis/graph` returns the behavior graph. `/api/analysis/attack-path` is a separate read-only route behind the same loopback, Host, Origin, bearer-token, and request-method checks.
- **Events and session storage:** `apps/monitor/storage.js` writes one private JSONL stream per AgenZer session. Each stored Common Event has `event_id`, `session_id`, append `sequence_number`, `source`, `event_type`, `native_session_id`, `correlation`, status fields, and capture metadata.
- **Runtime source:** the local App Server adapter reports `codex_app_server` adapter `0.3.0`. The research Source Contract Registry is `source-contract-registry.v4`; it distinguishes source-reported starts, completion reports, and failure reports. App Server connection, native thread, turn, and item identifiers scope operation correlation.
- **Prediction and event links:** the existing Behavior graph resolves warning anchors by event ID through `risk-view.mjs`. Attack Path findings link their evidence by event ID and open the same event detail inspector. They are separate from prediction warnings.
- **Derived versus observed:** existing Behavior graph nodes mark their own derived grouping. In `attack-path-graph.v1`, graph node categories identify grouping nodes; `EVIDENCE` nodes point to stored event IDs. `SESSION`, `TURN`, `ACTION`, `RESOURCE`, `PRECONDITION`, and `RULE_FINDING` nodes are graph projections, not source events.
- **Pagination:** the Trace view pages `/api/events`; graph APIs read the session store directly and apply their own event cap. They do not rely on whichever Trace rows happen to be loaded in the browser.

## Action and resource support matrix

| Category | Source event and required fields | Support | Limitation |
| --- | --- | --- | --- |
| Command action start | Exact registered contract; `TOOL_STARTED`, `payload.item_type=command_execution`, explicit native thread, turn and operation IDs for grouping | Supported as `ACTION` | Start report only; does not prove success or effect. Missing identity produces an ungrouped action with `identity_status=UNKNOWN`. |
| Completion result | Exact registered contract; `TOOL_COMPLETED`, command execution item and operation identity | Supported as `OBSERVED_RESULT` | Completion is a reported lifecycle state, not proof of file access or other external effect. |
| Failure result | Exact registered contract; `TOOL_FAILED`, command execution item and operation identity | Supported as `OBSERVED_RESULT` | Failure report does not prove that no partial external effect occurred. |
| Other tool items / proposed calls | Other item types, `TOOL_REQUESTED`, or unsupported event types | Evidence only or `UNSUPPORTED` | Not promoted to an executed command action. |
| File access or modification | No structured resource target in the current App Server Common Event mapping | `UNSUPPORTED` | Command strings and output are not parsed to guess a path or access result. |
| Network, host, service, process or repository target | No structured target identity or independently verified effect in the current mapper | `UNSUPPORTED` | No target or attack effect is invented. An `unknown` RESOURCE placeholder means the target is missing, not observed. |
| Agent tool invocation | Event evidence only unless a supported contract maps an operation lifecycle | Partial / unsupported | No generic cross-agent effect or dependency semantics are present. |
| Turn lifecycle | Native turn events with explicit scope | Evidence and `TURN` container | Turn completion is not a security outcome. |

Structured resource identity is not currently emitted by the registered App Server adapter. The graph therefore includes an explicitly unknown RESOURCE placeholder for each supported command action, with a `TARGETS` edge marked `UNSUPPORTED`. That placeholder is not an observed file, host, or process.

## Versioned graph contract

The builder is `buildAttackPathGraph()` in `packages/analysis-core/attack-path-graph.js`. IDs are deterministic SHA-256-derived IDs scoped by session and, where applicable, App Server connection, native thread, turn, and typed native operation ID. An event ID is an evidence reference, never an operation identity.

### Node types

- `SESSION`: one AgenZer session.
- `TURN`: explicit session + connection + native thread + turn container.
- `ACTION`: a supported source-reported command start.
- `RESOURCE`: unknown target placeholder while no structured resource identity exists.
- `OBSERVED_RESULT`: a source-reported completion or failure.
- `RULE_FINDING`: bounded Model B result plus trust, coverage, conflict, resource usage, and evidence references.
- `EVIDENCE`: reference to a stored event, exact source contract resolution, and collection sequence.
- `GAP`: collection loss, invalid stored lines, conflicting event IDs, or a graph limit.
- `PRECONDITION`: a required but unresolved target/effect condition.

Every node carries the applicable scope, event or fact references, source contract, observed status, trust, coverage, provenance, and limitations. Raw command text and detailed output are omitted from graph labels and graph records.

### Edge types and meaning

| Relation | Meaning |
| --- | --- |
| `CONTAINS` | Graph grouping by session or fully scoped turn. |
| `OBSERVED_NEXT` | AgenZer append order for actions within one explicit native thread. It is not causal. It is omitted when a collection gap is known. |
| `CORRELATED_WITH` | Matching exact native operation identity between a start and a reported result. Correlation is not proof of effect. |
| `TARGETS` | Target association. In the current source this is `UNSUPPORTED` and points to an unknown placeholder. |
| `PRODUCED` | Reserved for a supported explicit output relation; not emitted by the current adapter. |
| `INITIATED` | Reserved for an explicit initiation relation; not inferred from sequence. |
| `SUPPORTED_BY` | Node or finding cites the evidence event(s) that support it. |
| `REQUIRES` | An action has an unresolved resource/effect precondition. |
| `POSSIBLE_TRANSITION` | Candidate transition only where an explicit dependency, resource identity, and scoped evidence justify it. The current App Server event set does not provide these, so the builder emits none. |
| `VERIFIED_TRANSITION` | Emitted only if same-session/thread scope, explicit dependency and resource identity, observed result, satisfied preconditions, verified source trust, complete coverage, and no gap or conflict are all established. The current runtime adapter cannot satisfy these conditions, so the builder emits none. |

Each edge has `verification_status` (`OBSERVED`, `VERIFIED`, `INFERRED`, `UNKNOWN`, `CONFLICT`, or `UNSUPPORTED`), evidence references, required and unresolved conditions, and limitations. Solid, dashed, and dotted lines differ by state; warnings also have text and node-type labels, not color alone.

## Trust and coverage semantics

The completed [attack-analysis research](Research-Results.md) validated Model B, fact adaptation, trust/coverage logic, gap evidence, and bounded witness processing against synthetic offline fixtures. These results do not authenticate live Codex producers or prove runtime collection completeness.

Live graph data therefore reports `trust.status=UNVERIFIED`, `source_authenticity=UNVERIFIED`, and `coverage.closed_world=false`. Coverage is `UNKNOWN` unless a recorded gap or graph limit narrows it; `MONITORING_DEGRADED` and unreadable stored lines are shown as gaps. A missing gap event is not proof that collection was complete.

Exact duplicate event records are deduplicated. Conflicting records with the same event ID are excluded from action/result interpretation and shown as `CONFLICT`. Missing connection/thread/turn/operation IDs are not filled in by guessing. No operation is joined across sessions or threads.

## Model B integration

The builder resolves exact source contracts, uses the Phase 1.5 runtime fact adapter, and runs the existing `P15-PER-TURN-DISTINCT-OPERATION-COUNT` rule for a fully scoped App Server turn. Its threshold of two is explicitly labeled a **research baseline**, not a runtime authorization policy.

The graph preserves the evaluator's result as `candidate_truth_value`. Because live source authenticity and closed-world coverage are not established, its reportable `truth_value` remains `UNKNOWN` and evaluation status remains `PARTIAL` when the rule executes. Conflicts produce `CONFLICT`; unsupported inputs and reached resource limits remain distinguishable. A finding is not an attack path or an attack-success claim.

The finding includes rule ID/version, policy reference, evidence refs, trust, coverage, conflict flag, unresolved conditions, and resource usage. It connects to the cited evidence. If a candidate count exceeds two, the associated actions are marked as candidate witness evidence, but the witness remains `UNVERIFIED`.

## Witness integration

The Phase 2.4 witness verifier is intentionally not invoked for live events. It hard-codes a synthetic-only trust domain. Reinterpreting `VERIFIED_WITHIN_SYNTHETIC_CONTRACT` as a live Codex witness would exceed its contract. Instead, the graph displays the evaluator's positive evidence references as an `UNVERIFIED` candidate witness and highlights the cited actions. This is evidence selection only, not authenticated runtime verification.

## Candidate generation and verified transitions

An observed action sequence is represented only with `OBSERVED_NEXT`. A candidate attack relation requires explicit resource identity or dependency evidence from a supported source contract; the builder does not convert adjacency, matching tool names, free-form command text, or a Model B finding into an attack edge. The current adapter does not supply these target/dependency fields, so the present release shows observed action structure, count findings, and missing preconditions, with no `POSSIBLE_TRANSITION` or `VERIFIED_TRANSITION` edges.

`assessTransition()` is the fail-closed verification gate. It returns `POSSIBLE_TRANSITION` with unresolved requirements unless all edge-level conditions are met. Even a future verified edge would mean only that the edge contract's evidence conditions were satisfied; it would not imply attack intent or overall attack success.

## API, isolation, and storage choice

`GET /api/analysis/attack-path?session=<uuid>&thread_id=<native-thread>&turn_id=<native-turn>&max_events=<1..300>` is authenticated by the Debugger's existing local API checks. Session IDs, thread/turn filter sizes, event limits, method, and response bytes are validated. Session records outside the requested session are ignored. The response is capped at 512 KiB.

Graph construction is **on demand**. Materialized graph storage would add replay, invalidation, contract-version migration, and deletion behavior without helping this initial bounded view. The source of truth remains the session Event Store; graph IDs and projections are recomputed from its current contents. `agenzer export <session>` remains the raw event export; the Debugger export API also supports `format=attack-path`.

## Resource limits

- 300 events per graph request (recent events after filters); omitted event count is reported.
- 1,600 graph nodes and 4,000 graph edges.
- 100 Model B turn findings and 50,000 evaluator steps per turn.
- 250 ms cooperative analysis deadline; if reached, remaining turn scopes are `LIMIT_REACHED`.
- 512 KiB serialized graph response. If compacted, a `GAP` node is retained and exact node/edge omission counts are reported for the compacted projection.

The evaluator runs synchronously with these finite input and step caps; the time limit is checked between scopes and does not preempt a JavaScript operation already in progress. Phase 2.3/2.4 worker IPC is synthetic-only and is not reused for live events. These limits bound expected work but are not an OS-level sandbox.

## Debugger usage

1. Open a saved Codex session in the Debugger.
2. Open **Graph / 行動グラフ**.
3. In **Graph mode / グラフの表示**, choose **Attack paths / 攻撃経路**.
4. Filter by candidate, verified transition, Model B finding, incomplete evidence, or observation gaps; use Thread and Turn selectors for scope.
5. Select a node or edge to inspect its contract, trust, coverage, provenance, evidence references, conditions, and limitations. Follow an event reference to the existing Event Detail panel.
6. Use the existing zoom, pan, and fit controls.

An empty candidate or verified filter means the included evidence does not establish such a relation. It does not prove no path exists. The UI states that “verified” is edge-contract evidence only and does not mean verified external effect, authorization violation, or attack success.

## Tests and troubleshooting

Run the focused unit/API-handler suite:

```sh
node --test tests/attack-path-graph.test.js
node tests/attack-path-graph-browser.js
```

The browser check needs a local Chrome executable and permission to bind a loopback port. It uses a disposable Event Store and synthetic events unless the `AGENZER_ATTACK_GRAPH_SMOKE_*` environment variables target a disposable recorded session.

On this checkout, `node --test tests/*.test.js` completed with **303/308 passing** and `node --test` with **348/353 passing**. Both runs reported the same five existing Engine/Inspector environment failures: two Engine startup failures and three Debugger loopback startup failures (`EPERM`). The new Attack Path unit/API tests passed 6/6; the failures were not counted as passes.

If a source event appears as unsupported, compare its `source.type`, `source.adapter_version`, `schema_version`, and `event_type` with Source Contract Registry V4. If the action has an unknown identity, check for connection, native thread, turn, and item/tool-call IDs. If the target is unknown, the current adapter has no structured target field; detailed command text is intentionally not used to infer it. If a graph shows a limit gap, increase scope specificity with Thread/Turn filters or view a smaller session segment. Trust and coverage remain unknown without producer authentication and durable completeness evidence.

## Security limitations

The graph analyzes recorded observations only. It does not plan or execute attacks, infer resource access from commands, enforce authorization, control Codex, verify OS effects, or establish source authenticity. `TOOL_COMPLETED` means completion was reported, not that an operation succeeded externally. The feature adds only read-only graph API/UI behavior and does not change runtime approval, controller, prediction, or interruption paths.

## Runtime smoke validation

An actual Codex CLI `0.177.4` smoke test was run through AgenZer's App Server Bridge in `/private/tmp/agenzer-attack-smoke/workspace`, with an isolated Event Store/config and Codex `workspace-write` sandbox. The first default-sandbox launch failed before the App Server socket became ready (`EPERM`); a scoped retry started the bridge. Codex ran `pwd`, `ls`, read `smoke.txt`, appended one line, and confirmed the result. The temporary fixture ended with exactly the original line and `AgenZer smoke update`.

The resulting real session stored 85 events with no invalid lines, including a native session, turn lifecycle, five `TOOL_STARTED`, five `TOOL_COMPLETED`, and the closing turn event. The on-demand builder returned `attack-path-graph.v1` with five ACTIONs, five OBSERVED_RESULTs, five unknown RESOURCE placeholders, one P15 finding, and no candidate or verified transition edges. P15's candidate result was `TRUE`, while its reportable value remained `UNKNOWN`, status `PARTIAL`, and witness `UNVERIFIED`; coverage remained `UNKNOWN`. This reflects the source and effect limits above, not an attack finding.

`node tests/attack-path-graph-browser.js` passed in local headless Chrome for the synthetic API fixture. The same browser script then passed against the recorded real session: it rendered all five actions, switched modes, followed an action's event reference into the existing event detail panel, selected an edge, applied filters, used zoom, and returned to Behavior mode. The manual browser smoke used only the disposable local store and loopback API.
