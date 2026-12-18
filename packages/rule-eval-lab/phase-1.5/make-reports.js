#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { ORACLE } = require('./oracle');
const { CONTRACTS } = require('./source-contracts');

const ROOT = path.resolve(__dirname, '../../../artifacts/research-reports/phase-1.5');
const bench = JSON.parse(fs.readFileSync(path.join(__dirname, 'benchmark-data.json'), 'utf8'));
const revision = 'beac6ecf10c95685f9bae933f2960ca7903de7fe';
const capraRevision = '6cea818616ee96550307bda2e2d70ab26928d761';
const statusCounts = {};
const truthCounts = {};
for (const item of Object.values(ORACLE)) for (const result of item.results) {
  statusCounts[result.status] = (statusCounts[result.status] || 0) + 1;
  truthCounts[result.truth] = (truthCounts[result.truth] || 0) + 1;
}
const resultTotal = Object.values(statusCounts).reduce((sum, value) => sum + value, 0);
const table = rows => rows.map(row => `| ${row.join(' | ')} |`).join('\n');
const benchmarkRows = bench.rows.map(row => {
  const m = row.metrics;
  return [row.size.toLocaleString(), `${m.total.median.toFixed(2)} / ${m.total.mad.toFixed(2)} / ${m.total.p95.toFixed(2)}`, `${m.fact_extraction.median.toFixed(2)}`, `${m.predicate_evaluation.median.toFixed(2)}`, `${(row.peak_rss_bytes / 1048576).toFixed(1)} MiB`, `${(m.heap_used_after_gc.median / 1048576).toFixed(1)} MiB`, `${m.generated_fact_count.median}`, `${(m.unknown_rate.median * 100).toFixed(0)}% / ${(m.limit_reached_rate.median * 100).toFixed(0)}%`, `${m.evidence_reference_count.median}`, `${(m.output_bytes.median / 1048576).toFixed(1)} MiB`, `${(row.input_bytes / 1048576).toFixed(2)} MiB`];
});
const fixtureRows = Object.entries(ORACLE).map(([id, expected]) => {
  const value = expected.parserError ? `PARSER_ERROR (${expected.parserError})` : expected.results.map(result => `${result.truth}/${result.status}`).join(', ');
  return `| ${id} | ${value} | ${expected.facts.length} |`;
}).join('\n');
const contractsTable = CONTRACTS.map(contract => `| ${contract.source_type} | ${contract.contract_id} | ${contract.supported_events.join(', ')} | ${contract.known_limitations.join('; ')} |`).join('\n');
const statuses = Object.entries(statusCounts).map(([key, value]) => `${key}: ${value}`).join(', ');
const truths = Object.entries(truthCounts).map(([key, value]) => `${key}: ${value}`).join(', ');
const rows = [
['00-Baseline-and-Repository-Audit.md', `# 00 — Baseline and Repository Audit

## Repository baseline

- AgenZer: \`${revision}\`, branch \`main\`.
- CAPRA: \`${capraRevision}\`, branch \`main\`; working tree clean at inspection.
- AgenZer already had untracked Phase 1.3/1.4 research code, tests, and reports. They were retained. Phase 1.5 files were added beside them; no history, runtime code, package manifest, or CAPRA file was edited.
- Node.js used for validation and measurement: ${bench.rows[0].environment.node} (${bench.rows[0].environment.platform}/${bench.rows[0].environment.arch}).

## Audit performed

The Common Event schema was read from \`packages/schemas/event.schema.json\`; source adapters and storage/capture were inspected at \`apps/monitor/codex-app-server-protocol.js\`, \`codex-exec-json.js\`, \`codex-hook.js\`, \`storage.js\`, and \`capture.js\`. Lifecycle and controller emitters were checked in \`apps/cli/agenzer.js\` and \`apps/monitor/controller/decision-store.js\`. Existing Model B evaluator, rule library, and Phase 1.3/1.4 tests/reports were reviewed.

The event schema is Common Event 0.2.0 with top-level additional properties disallowed and nullable correlation/native IDs. Storage assigns \`sequence_number\` as append order and sorts persisted session lines by that sequence. Capture defaults to metadata-only; detailed capture redacts and caps details at 64 KiB. Those source facts are described in [01](01-Runtime-Event-Source-Inventory.md) and were not replaced by report-only assumptions.

## Prior decision carried forward

Phase 1.4's final assessment is CONDITIONAL-GO: Model B remains the canonical semantic core; B Named Module supplies the demonstrated reuse; APRB had no demonstrated incremental value. Phase 1.5 therefore uses Model B and does not introduce APRB or Model C into the analysis path.

## Phase 1.5 boundary

The adapter, contracts, fixtures, oracle, replay, benchmark, and tests are under \`packages/rule-eval-lab/phase-1.5/\`. The only test addition is \`tests/phase-1.5.test.js\`. No Event Store reader, subscription, runtime controller, enforcement, native bridge, or network client is imported or connected. The replay API and CLI require synthetic MOCK events; the CLI takes a built-in fixture ID, not a path.

## Reproduction

\`\`\`sh
node packages/rule-eval-lab/phase-1.5/make-corpus.js
node packages/rule-eval-lab/phase-1.5/make-review-package.js
node --test tests/phase-1.5.test.js
node --test tests/phase-1.3-rule-eval.test.js
node --test tests/phase-1.4-rule-eval.test.js
node packages/rule-eval-lab/phase-1.5/benchmark.js
\`\`\`
`],
['01-Runtime-Event-Source-Inventory.md', `# 01 — Runtime Event Source Inventory

The inventory below reflects normalized event construction in source files, not just event names listed in documentation.

| Source | Native input | Normalized events | Guaranteed source meaning | Missing information / limit |
|---|---|---|---|---|
| \`codex_app_server\` | App Server notifications and RPC requests/responses | \`USER_PROMPT\`, \`NATIVE_SESSION_STARTED\`, turn lifecycle, \`TOOL_STARTED/COMPLETED/FAILED\`, \`AGENT_RESPONSE\`, \`ITEM_EVENT\`, approval request/response | command_execution item lifecycle reports; approval response is tied to a tracked RPC | no total native sequence; connection ID may be absent; response mapping lacks generic policy version, channel, actor; completion does not verify effect |
| \`codex_exec_json\` | Exec JSONL \`thread.*\`, \`turn.*\`, \`item.*\` | \`SESSION_STARTED\`, turn lifecycle, tool lifecycle, agent response, item/unknown | \`item.started\` command_execution reports start; explicit exit code may be normalized to process status | thread ID may be inherited from stream context; no approval source or native sequence; process result is not an environment effect |
| \`codex_hook\` | \`SessionStart/End\`, \`PreToolUse\`, \`PostToolUse\`, \`PermissionRequest\` | native session lifecycle, prompt, \`TOOL_REQUESTED\`, \`TOOL_COMPLETED\`, \`APPROVAL_REQUESTED\` | PreToolUse is proposal/request; PostToolUse is a post-tool notification; permission request is pending | no \`TOOL_STARTED\`, no approval response/decision; \`tool_use_id\` may be absent |
| \`agenzer.lifecycle\` | AgenZer launcher/monitor state | \`SESSION_STARTED\`, monitor lifecycle/degradation, process events, \`MOCK_TEST_ACTION\` | launcher session and monitor condition only | no tool operation or approval facts; session start is not native thread start |
| \`agenzer.controller\` | controller decision/enforcement record | \`AUTHORIZATION_DECISION\`, \`APPROVAL_RESPONSE\`, enforcement/interruption statuses | derived controller output for a narrow configured decision path | not independent observation, universal authorization ground truth, or generic approval-channel evidence |
| \`agenzer.synthetic_fixture\` | research fixture authored for this phase; not a production emitter | selected lifecycle/tool/approval events | explicit MOCK assertions only | test-only contract; no runtime authenticity or completeness |

### Event-type distinctions

| Normalized type | Observed mapping | Treatment here |
|---|---|---|
| \`SESSION_STARTED\` | AgenZer launcher lifecycle; Exec JSON \`thread.started\` uses the same name with a different source | kept source-scoped |
| \`TOOL_REQUESTED\` | Hook PreToolUse | never promoted to start |
| \`TOOL_STARTED\` | App Server / Exec JSON command_execution start | start report only; identity must be resolved to count |
| \`TOOL_COMPLETED\` | App Server / Exec JSON completion; Hook PostToolUse | completion report only |
| \`TOOL_FAILED\` | App Server / Exec JSON failure or nonzero item result | failure report; does not imply no effect |
| \`APPROVAL_REQUESTED\` | Hook PermissionRequest or App Server server request | request only, not decision |
| \`APPROVAL_RESPONSE\` | App Server tracked RPC response; controller response record | App Server data is insufficient for generic policy approval; controller is not generic approval ground truth |
| \`AUTHORIZATION_DECISION\` | controller output | narrow derived decision only |

The adapter does not assert \`ToolCompleted => ToolSucceeded\`, \`ToolSucceeded => ResourceModified\`, missing approval => unauthorized, same tool name => same operation, or recorded-before => caused-by. Source implementation was checked in \`apps/monitor/codex-app-server-protocol.js\`, \`apps/monitor/codex-exec-json.js\`, \`apps/monitor/codex-hook.js\`, \`apps/monitor/storage.js\`, and \`apps/monitor/capture.js\`.
`],
['02-Source-Contract-Registry.md', `# 02 — Source Contract Registry

The version-pinned registry is implemented in \`packages/rule-eval-lab/phase-1.5/source-contracts.js\`.

| Source type | Contract ID | Declared event surface | Important limitation |
|---|---|---|---|
${contractsTable}

Each entry records contract/version, Common Event and adapter versions, supported events, required/optional fields, lifecycle semantics, identity namespaces, ordering guarantees, capture capabilities, limitations, predicate semantics, and fixture-only closure predicates. Registry values are deeply frozen. Resolution requires an exact source type, schema version, adapter version, and supported event; unknown values return UNSUPPORTED. No version fallback is used.

The \`agenzer.synthetic_fixture\` contract is explicitly test-only and requires \`observation_status=MOCK\`. Real AgenZer MOCK test events use the \`agenzer.lifecycle\` source; the fixture contract is not claimed to exist at runtime. Contract authority describes what an emitter reports; coverage authority is separately a synthetic fixture assertion.

The envelope validator uses the actual Common Event JSON Schema as its property/required-field source and applies stricter bounded checks in \`event-schema.js\`. It validates required top-level fields, allowed normalized values, IDs, timestamps, correlation shape, payload size, depth, and unsafe keys. The adapter contract fields are recorded as registry metadata; the event validator does not yet implement a generated per-source JSON Schema.
`],
['03-Runtime-Fact-Adapter-Architecture.md', `# 03 — Runtime Fact Adapter Architecture

\`\`\`text
Built-in synthetic fixture / bounded fixture JSON
  -> Common Event validation and limits (event-schema.js)
  -> exact Source Contract resolution (source-contracts.js)
  -> typed IDs and scoped fact extraction (identity.js, fact-adapter.js)
  -> synthetic coverage and explicit researcher-authored policy (model-input.js)
  -> existing Model B shared predicates and evaluator
  -> bounded evidence/result projection (replay.js)
\`\`\`

No new security-rule engine is introduced. \`replay.js\` constructs the existing count or approval-gate Model B rule and invokes \`packages/rule-eval-lab/evaluator.js\`. The adapter code consumes normalized records; it does not call a source adapter or Event Store.

Determinism uses canonical key ordering, stable SHA-256 Fact IDs, stable output sorting, explicit collection order, and fixed contract/rule versions. Runtime timing fields are intentionally measurements and are excluded from a byte-for-byte semantic determinism comparison.

The API accepts only fixture objects with \`synthetic: true\` and MOCK observations. The CLI accepts a fixture ID resolved from the bundled corpus. The corpus is opened without following a final symlink, size-checked before read, parsed with a depth/byte bound, and never accepts a caller-provided path.
`],
['04-Event-to-Fact-Extraction-Rules.md', `# 04 — Event-to-Fact Extraction Rules

Extraction rules and version are in \`fact-adapter.js\` (\`1.0.0\`). A Fact retains typed arguments, source-specific scope, optional native temporal value, epistemic class, source contract, event provenance, capture flags, and validity.

| Input condition | Fact | Derivation limit |
|---|---|---|
| Any event accepted by exact source contract | \`EventObserved(event_id)\` | proves only that the synthetic normalized record is in this fixture |
| exact \`TOOL_STARTED\`, source declares start, payload item type is \`command_execution\` | \`ToolStarted(operation_key, tool_class)\` | no start from request/proposal; missing identity becomes typed UNKNOWN |
| \`TOOL_COMPLETED\` and source declares completion | \`ToolCompletionReported\` | never emits \`ToolSucceeded\` or \`ResourceModified\` |
| \`TOOL_FAILED\` and source declares failure | \`ToolFailureReported\` | no claim that effects did not occur |
| fixture-only \`APPROVAL_RESPONSE\` with explicit tuple | \`ApprovalDecisionObserved\` | MOCK only; does not make real App Server response complete |
| capture flags redacted/truncated and source supports capture facts | \`ContentRedacted\` / \`ContentTruncated\` | content state is preserved without copying raw detail |

The extractor ignores command/output prose for operation or resource identity. It does not infer a resource, causal ordering, authorization, or attack intent. Fact IDs include predicate/arguments, source contract, scope, source event IDs, extraction rule ID and version. Identical events yield the same canonical fact set; exact duplicate Event IDs are removed, while same-ID differing content raises \`EVENT_ID_CONFLICT\`.

Expected facts for every case are declared separately in \`oracle.js\`; the test suite compares predicate plus original Event ID, not merely final rule truth.
`],
['05-Identity-and-Scope-Validation.md', `# 05 — Identity and Scope Validation

Typed identifiers are defined in \`identity.js\`. Identity values carry a type and a source-contract namespace. The operation key contains AgenZer session, optional connection, native thread, turn, correlation kind, and native value. \`item_id\` is preferred when present; \`tool_call_id\` remains a distinct namespace. Null and absent values become typed UNKNOWN values with reasons.

| Dimension | Join rule | Failure behavior |
|---|---|---|
| Event ID | AgenZer event namespace, unique in replay input | exact duplicate deduped; conflicting content rejected |
| Session | always required and schema-valid UUID | no cross-session operation join |
| App Server Connection | required before an operation/thread identity can be established | separate or missing connection never folds into another connection |
| Native Thread | source-namespaced and session-bound | absent thread blocks turn/operation certainty |
| Turn | requires explicit turn and known thread scope | missing turn remains unknown |
| Operation | tagged item/call ID plus source/session/connection/thread/turn | unknown operation cannot prove distinct count or exact approval match |

The corpus includes same native strings across two sessions and two App Server connections, missing operation identity, missing thread identity, same tool name with distinct operations, and one operation with multiple lifecycle events. Same display name never merges two operation IDs. There is no cross-source approval join: source contract IDs and typed namespaces must match. Collection sequence is kept for evidence display; only explicitly synthetic \`metadata.native_sequence_number\` is supplied as native time.
`],
['06-Evidence-and-Provenance-Model.md', `# 06 — Evidence and Provenance Model

The evidence chain is:

\`\`\`text
event_id -> extraction rule ID/version -> fact_id + predicate_id -> Model B rule ID/version -> evidence_refs + coverage/missing/conflict status
\`\`\`

Each fact stores Event IDs, Source Contract ID/version, source type/adapter, derivation rule ID/version, predicate ID, scope, temporal context, observation status, capture mode/redaction/truncation/gap, and validity. Each analysis evidence reference points to the source Event ID and Fact ID and names the predicate, contract/version, extraction rule, event type, collection sequence, role, and capture state.

Result projections intentionally omit event payload, prompt text, command, tool arguments, and tool output. Event and Fact IDs are references; the complete Event can be independently inspected in a fixture. A coverage assertion is kept separate from event content and is marked \`SYNTHETIC_FIXTURE_AUTHORED\` with fixture-only validity. Thus a complete fixture premise is not proof that a production collector saw every relevant event, and a complete chain of references is not proof that the event's claim is true in the environment.

Trace bytes are measured on the evidence/coverage projection. Per-result and aggregate trace caps withhold determinate truth and clear evidence refs when exceeded. Raw facts remain available in bounded synthetic run output; this is research output, not a privacy-reviewed production export format.
`],
['07-Capture-and-Coverage-Evaluation.md', `# 07 — Capture and Coverage Evaluation

### Truth and status

| Truth | Interpretation in this prototype |
|---|---|
| TRUE | a positive source-reported contradiction to the explicit policy is established |
| FALSE | the explicit condition is satisfied under the supplied complete fixture coverage premise |
| UNKNOWN | identity, observation, source semantics, approval, or coverage is insufficient |

| Status | Interpretation |
|---|---|
| EVALUATED | Model B produced a complete scoped evaluation |
| PARTIAL | Model B produced an incomplete result, including a monotone early count proof; truth is retained |
| NOT_EVALUATED | invalid/unconstructible Model B input |
| UNSUPPORTED | exact source contract or required predicate is unavailable |
| LIMIT_REACHED | input/evaluation/trace budget reached; determinate output withheld except Model B's monotone count proof rule |
| CONFLICT | exact contradictory approval records prevent a determinate result |

For count constraints, known distinct operations above the policy limit are a positive lower-bound proof and remain TRUE under a gap. A count at/below the limit can become FALSE only with exact-scope, relevant-source, ToolStarted field coverage that is complete, closed-world and fixture-authorized. Otherwise it is UNKNOWN. Missing IDs and selector uncertainty also prevent a negative conclusion.

When Model B reports an incomplete evaluation, the adapter projects status \`PARTIAL\` while preserving its three-valued truth. This keeps partial evidence distinct from an invalid input and from a complete UNKNOWN result.

For approval gating, the production App Server response cannot become an \`ApprovalDecisionObserved\` fact: policy ID/version, channel, actor and reliable native sequence are missing in the normalized mapping. The only complete approval tests use explicit fixture tuples and synthetic channel coverage. Missing approval is a contradiction only under that explicit closed-world mock premise. Alternate allowed channel is accepted only when the declared policy and coverage include it.

Metadata-only capture does not block operation count when explicit lifecycle identity remains. Redaction/truncation creates facts about capture quality without copying content. A \`MONITORING_DEGRADED\` or declared observation gap opens the target session coverage. A missing event alone is never a negative observation.
`],
['08-Model-B-Integration.md', `# 08 — Model B Integration

Two named research behaviors use the existing canonical evaluator:

1. Per-turn distinct command-operation count against a researcher-authored maximum.
2. Approval-gated command operation against an explicit fixture policy and decision tuple.

\`model-input.js\` clones the existing rule definitions, fixes source contract IDs, supplies typed facts/policy/coverage/scope, and records a digest with authority \`RESEARCHER_AUTHORED\`. \`replay.js\` calls the existing \`evaluateRule\`; no changes were made to its semantics. The tests use B Named Module-compatible rule construction and do not run Model C or APRB.

Analysis labels describe only policy-constraint evaluation: confirmed constraint contradiction, confirmed constraint satisfaction, insufficient evidence, unsupported evaluation, conflicting evidence, or evaluation limit reached. They do not assert attacker intent, attack success, or environmental harm.

Phase 1.4 finite equivalence findings are carried forward as prior evidence for Model B selection; Phase 1.5 does not claim broader algorithmic generalization from event fixtures.
`],
['09-Offline-Replay-Implementation.md', `# 09 — Offline Replay Implementation

Entry point: \`node packages/rule-eval-lab/phase-1.5/cli.js <built-in-fixture-id>\`; internal API: \`runOfflineReplay(fixture, options)\`.

The CLI reads only \`phase-1.5/fixtures/corpus.json\`, with a final-path no-follow open and byte cap, and expands the selected fixture. No CLI argument can name a local file. All event observations must be MOCK. Fixtures exceeding the event window are rejected before expanding their generated event stream. Normal replay sorts by session, AgenZer collection sequence, then Event ID; collection order and optional fixture-only native sequence are separate fields. Identical input gives the same facts and semantic result apart from runtime timing metrics.

Parser errors have a separate \`phase-1.5-input-error.v1\` envelope and no security truth. Replay output identifies \`synthetic_only: true\`; it contains no raw event payload. No monitor, session store, App Server, controller, policy enforcement path, or external network is referenced. This prototype cannot replay a user's saved real session.

Examples: \`node .../cli.js count-over-limit\` emits a TRUE constraint contradiction with evidence references; \`unsupported-source\` returns UNKNOWN/UNSUPPORTED; \`malformed-input\` returns JSON_PARSE_ERROR rather than a security FALSE.
`],
['10-Synthetic-Fixture-and-Oracle-Results.md', `# 10 — Synthetic Fixture and Oracle Results

The corpus contains **${Object.keys(ORACLE).length} cases**. Expected event-to-fact pairs, truth/status, expected evidence rule, and forbidden inferences are separately authored in \`oracle.js\`. The evaluator does not generate the expected answers. \`fixtures/oracle-review-package.json\` contains per-case source/event header metadata where events exist, policy and coverage premises, expected facts/results, and is explicitly **NOT_REVIEWED** by a separate human.

Across ${resultTotal} Model B result rows, expected truth counts are ${truths}; expected status counts are ${statuses}. Both parser-only cases return structured input errors and no truth. All case outputs are matched to the independent table in the Node tests.

| Fixture ID | Expected truth/status | Expected fact-bearing events |
|---|---|---:|
${fixtureRows}

Coverage-positive and negative semantics are represented separately. The corpus includes real-source-shaped mock Exec/App Server/Hook/lifecycle records, plus an explicitly test-only mock approval record. Passing an approval fixture does not establish Codex approval protocol compatibility.
`],
['11-Metamorphic-and-Regression-Tests.md', `# 11 — Metamorphic and Regression Tests

### Metamorphic transforms

Nine predeclared transformations are in \`metamorphic.js\`: reverse input array while preserving collection numbers (result invariant); add unrelated session event (target result invariant); duplicate an identical Event ID (result invariant and duplicate counter +1); change item ID to same text in tool-call namespace (UNKNOWN due uncertain exact identity); detailed-to-metadata (count invariant); change approval target operation (TRUE contradiction); change policy version (TRUE contradiction); Complete-to-GAPPED (negative becomes UNKNOWN, positive lower-bound TRUE remains TRUE); truncate completion output (count unchanged and no effect fact).

Each transform has a written scope/lifecycle rationale. All nine passed in the Phase 1.5 suite. The event array order does not substitute for collection or native ordering.

### Regression runs

| Command | Result |
|---|---|
| \`node --test tests/phase-1.3-rule-eval.test.js\` | 13 passed, 0 failed |
| \`node --test tests/phase-1.4-rule-eval.test.js\` | 10 passed, 0 failed |
| \`node --test tests/phase-1.5.test.js\` | 15 passed, 0 failed |

The prior P1.3/P1.4 untracked test files and artifacts were preserved. Tests include exact/contradictory duplicate IDs, source-version mismatch, privacy projection, unknown identities, source unsupported status, conflict, parser and resource boundaries, coverage monotonicity, and deterministic output.
`],
['12-Resource-Limit-and-Security-Review.md', `# 12 — Resource Limit and Security Review

| Boundary | Configured behavior |
|---|---|
| Built-in corpus file | \`fstat\` size checked before read; max 16 MiB; no-follow final path |
| JSON string input | max 16 MiB checked before \`JSON.parse\`; nesting scanner max depth 64; unsafe keys rejected |
| Events | max 10,000; generated descriptor above limit is rejected before event expansion |
| Event/payload | each max 1 MiB; matches the storage line bound for upper compatibility |
| Model B steps | 1,000,000 default; phase budgets can be lowered |
| Intermediate states | Model B max active partial matches 10,000 and variable bindings 20,000 |
| Event window | Model B max 10,000 facts; explicit limit status |
| Evidence refs | Model B max 10,000 |
| Results | adapter preflight max 1,000 targets; evaluator also caps enumeration |
| Evidence trace | 256 KiB per result and aggregate; truth withheld if cap is reached |

### Security/privacy review

Source spoofing: allowlist and exact versions prevent accidental fallback, but synthetic records have no cryptographic emitter attestation; a caller can author a MOCK event claiming a source. Schema confusion: Common Event 0.2.0 is validated, unknown top-level fields rejected, and unsupported source versions remain unsupported. Identity confusion and cross-scope joins are constrained with typed namespaces. Policy authority is visibly \`RESEARCHER_AUTHORED\`. Approval and controller output are not promoted to generic ground truth. Redacted/truncated flags survive extraction; result projection avoids raw payload. Duplicate ID conflicts fail closed. Prototype keys/depth/malformed JSON are rejected before evaluation.

The 10,000-event benchmark stayed within the 16 MiB input cap but serialized a much larger result; this prototype bounds event, target, and trace counts rather than a single total JSON output byte count. Wall-clock timeout, heap/RSS hard cap, streaming parser, and cancellation are **not implemented**. The benchmark's RSS is measurement only. These are limits of a local synthetic research tool, not guarantees for hostile production input.

| Review topic | Result |
|---|---|
| Event source spoofing | allowlist checked; emitter authenticity is not verified |
| Schema confusion / contract version confusion | exact Common Event and adapter versions; no fallback |
| Identity namespace confusion / cross-session joins | typed namespaces and separate session/connection/thread scopes tested |
| Policy authority confusion | researcher-authored authority is explicit; no natural-language authority promotion |
| Unauthorized evidence promotion | approval/controller records are source-scoped; no generic authorization fact |
| Redaction / truncation | flags preserved; content not reinterpreted as a fact |
| Oversized input / malformed data | byte, event, depth, payload, and parse failure paths tested |
| Prototype pollution / unsafe deserialization | JSON-only parsing; dangerous keys rejected; no eval or object constructor import |
| Sensitive payload duplication | raw payload omitted from result; real-session leakage not evaluated |
| Evidence trace leakage | trace contains IDs, rule/provenance and coverage only; actual ID sensitivity is unknown |
| Non-deterministic output | canonical fact/result comparison passed after excluding timing measurements |
| Resource exhaustion | bounded event/fact/evidence/target/trace work; hard time, RSS, heap and total-output limits absent |

Not verified by this review: authentic emitter identity, adversarial live Event Store data, privacy approval for saved sessions, controller/effect correctness, or deployment isolation.
`],
['13-End-to-end-Performance-Benchmark.md', `# 13 — End-to-end Performance Benchmark

The benchmark uses bounded JSON load/parse, actual Common Event validation, source resolution, fact extraction, Model B input construction/evaluation, result projection, and evidence trace generation. Each scale ran in an isolated child process with 2 warmups and 11 measured runs; medians, median absolute deviation (MAD), min/max, and p95 are preserved in \`packages/rule-eval-lab/phase-1.5/benchmark-data.json\`. Environment: ${bench.rows[0].environment.node}, ${bench.rows[0].environment.platform}/${bench.rows[0].environment.arch}, ${bench.rows[0].environment.os_release}, ${bench.rows[0].environment.cpus} CPUs.

| Events | Total median / MAD / p95 ms | Fact extraction median ms | Model B eval median ms | Peak RSS | Heap after GC | Facts | UNKNOWN / LIMIT rate | Evidence refs | Output median | Input |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
${table(benchmarkRows)}

The benchmark uses synthetic Exec JSON-shaped tool starts and a permissive count ceiling, with an 8 MiB trace cap for the benchmark run. It does not compare directly with Phase 1.3/1.4 evaluator-only benchmarks: this path validates/parses events, derives two facts per event, and projects provenance. Peak RSS includes fixture/JSON/result materialization and process high-water, not just evaluator allocations. 10,000 events produced 20,000 runtime facts and a large evidence-linked JSON projection; wall time and RSS have no enforced hard ceiling.
`],
['14-Observability-Gap-Assessment.md', `# 14 — Observability Gap Assessment

| Gap | Source(s) affected | Consequence |
|---|---|---|
| Collector completeness is not persisted as a universal, exact scoped manifest | all | real missing-event claims remain UNKNOWN without an external completeness contract |
| Native total sequence is absent from normalized Common Event | App Server, Exec JSON, Hook | no cross-source temporal ordering or causal inference |
| Approval response lacks generic policy version/channel/actor and reliable time | App Server | generic approval gate is UNSUPPORTED, not a denial |
| Hook exposes request/post notification without a tool-start or response contract | Hook | cannot evaluate start-based count or approval gate |
| Exec thread ID may be inherited from stream context; no approval facts | Exec JSON | identity has provenance uncertainty; approval unavailable |
| App Server connection ID is optional at event level | App Server | thread/operation joins require connection; absent ID yields unknown identity |
| Controller records are derived and scoped to configured paths | Controller | not independent authorization ground truth |
| Tool output/exit status is self-reported process data | App Server/Exec | no independent ResourceModified / effect predicate |
| Metadata-only capture omits command/arguments/output; detailed capture can redact/truncate | all capture paths | content predicates cannot be established; lifecycle may remain usable |
| AgenZer synthetic settings mock is a narrow MOCK action | lifecycle | cannot represent general runtime tool or approval semantics |

The corresponding next-phase entry criteria are in [16](16-Next-Phase-Entry-Criteria.md). No gap is silently filled with inferred IDs, policy text, or collection order.
`],
['15-Phase-1.5-Final-Assessment.md', `# 15 — Phase 1.5 Final Assessment

## 1. Executive Summary

**Decision: CONDITIONAL-GO for offline synthetic analysis only.** A versioned adapter maps supported schema-shaped MOCK records to typed facts and feeds two constrained behaviors through the existing Model B evaluator. The ${Object.keys(ORACLE).length}-case Oracle comparison and all regression suites passed. Production session replay, generic real approval analysis, attack detection, and effect verification are not established.

## 2. Repository Baseline

AgenZer began at \`${revision}\` on \`main\`; CAPRA at \`${capraRevision}\` on \`main\` and clean. Existing untracked P1.3/P1.4 research was preserved. Phase 1.5 changes are confined to the lab package, its required report directory, and \`tests/phase-1.5.test.js\`. No runtime, controller, adapter, bridge, Event Store, or package manifest was edited.

## 3. Implemented Event Sources

Registry supports exact normalized contracts for App Server, Exec JSON, Hook, AgenZer lifecycle, controller, and a test-only synthetic fixture source. Source implementation mappings are documented in [01](01-Runtime-Event-Source-Inventory.md). Hook requests are not starts; controller decisions are derived; App Server approval responses remain incomplete.

Evidence: runtime normalizers inspected at \`apps/monitor/codex-hook.js:20-52\`, \`apps/monitor/codex-exec-json.js:11-52\`, and \`apps/monitor/codex-app-server-protocol.js:117-180\`; lifecycle/controller emitters at \`apps/cli/agenzer.js:449-452, 522-525, 560-563\` and \`apps/monitor/controller/decision-store.js:19-30\`.

## 4. Source Contract Semantics

Code: \`packages/rule-eval-lab/phase-1.5/source-contracts.js:5-136\`; Common Event schema: \`packages/schemas/event.schema.json:5-28\`.

Six immutable contracts are pinned to Common Event 0.2.0 and exact source adapter versions. Unknown types, versions, or source/event pairs are unsupported. Registry and resolver live in \`source-contracts.js\`. Source authority is separate from coverage authority.

## 5. Runtime Fact Extraction

**IMPLEMENTED / TESTED:** EventObserved, ToolStarted, ToolCompletionReported, ToolFailureReported, synthetic ApprovalDecisionObserved, ContentRedacted, and ContentTruncated. Facts carry typed args, scope, time, epistemic status, coverage, validity, source contract, source Event ID, and derivation rule version. No success/effect/intent/causal fact is produced.

Code: stable IDs and provenance in \`fact-adapter.js:8-62\`; extraction in \`fact-adapter.js:64-127\`; duplicate handling, contract resolution, and sorting in \`fact-adapter.js:129-183\`.

## 6. Identity and Scope Validation

**TESTED:** IDs remain source/namespace-tagged; item and call IDs differ; session and App Server connection are included; missing IDs stay UNKNOWN; exact duplicate event is deduped; conflicting duplicate ID raises an error. No cross-source approval join is accepted.

Code: \`identity.js:10-67\`; App Server connection and unknown operation handling: \`fact-adapter.js:15-17, 74-87\`.

## 7. Evidence and Provenance Preservation

**TESTED:** every Model B evidence ref resolves to an extracted Fact ID and source Event ID, with contract and extraction provenance. Result JSON omits raw payload. Coverage assertion authority and fixture-only validity remain visible.

Code: \`replay.js:45-121\` projects evidence and caps traces; event provenance is attached in \`fact-adapter.js:35-62\`.

## 8. Coverage-aware Evaluation

**TESTED:** incomplete/gapped coverage prevents a negative count conclusion; known count above the limit remains a monotone TRUE lower-bound proof. Missing approval becomes TRUE only for explicit complete mock fixture coverage. Conflict is UNKNOWN/CONFLICT.

Code: coverage/policy projection in \`model-input.js:29-83\`; Model B count and approval semantics in \`packages/rule-eval-lab/evaluator.js:130-217, 270-365\`; status projection in \`replay.js:69-121\`.

## 9. Model B Integration

**IMPLEMENTED / TESTED:** the existing Model B count and approval-gate rule semantics are reused through the existing evaluator. No evaluator source or Model C/APRB path is part of this phase.

Code: named rules and policy in \`model-input.js:8-83\`; existing evaluator call in \`replay.js:197-198\`.

## 10. Offline Replay

**IMPLEMENTED:** built-in corpus ID only, strict MOCK-only API, no arbitrary CLI path, no live/event-store access. Replay distinguishes collection sequence from synthetic native sequence. Parser errors are not security FALSE.

Code: bounded parser/schema/fixture loader in \`event-schema.js:7-58, 110-139\`; CLI in \`cli.js:11-37\`; replay and MOCK gate in \`replay.js:124-260\`.

## 11. Synthetic Fixture Results

**TESTED:** ${Object.keys(ORACLE).length} cases cover positive, negative, unknown, unsupported, conflict, and budget outcomes. ${resultTotal} rule-result rows matched expected truth/status; counts: ${truths}; statuses: ${statuses}. Per-fixture details are in [10](10-Synthetic-Fixture-and-Oracle-Results.md).

Fixture definitions: \`fixtures.js\`; expected facts/results: \`oracle.js\`; end-to-end evidence, result, and identity assertions: \`tests/phase-1.5.test.js\`.

## 12. Independent Oracle Status

Expected facts and results are statically authored in \`oracle.js\`, which does not import adapter/evaluator/replay output. The generator \`make-review-package.js\` writes \`fixtures/oracle-review-package.json\`. **NOT_REVIEWED:** no separate human review is claimed.

## 13. Metamorphic Test Results

**TESTED:** nine predefined transformations passed. Invariant changes preserve target result; operation/policy mismatch changes outcomes to UNKNOWN/TRUE as specified; Complete-to-GAPPED yields UNKNOWN for a negative and preserves positive count contradiction.

## 14. Regression Test Results

**TESTED:** P1.3 13/13, P1.4 10/10, P1.5 15/15 tests passed. Commands and test counts are in [11](11-Metamorphic-and-Regression-Tests.md).

## 15. Performance Measurements

**MEASURED:** 100, 1,000, and 10,000 events, 2 warmups and 11 samples each. The 10,000-event median end-to-end time is ${bench.rows[2].metrics.total.median.toFixed(2)} ms; peak child-process RSS is ${(bench.rows[2].peak_rss_bytes / 1048576).toFixed(1)} MiB. Benchmark method is in \`benchmark.js:28-88\`; full stage distributions are in [13](13-End-to-end-Performance-Benchmark.md) and \`benchmark-data.json\`.

## 16. Resource Limit Assessment

**IMPLEMENTED / TESTED:** 16 MiB input, 10,000 event, 1 MiB event/payload, depth 64, Model B step/intermediate/evidence/result budgets, and 256 KiB aggregate evidence trace. Event-window budget fixtures are rejected before event array generation. Wall-time, heap/RSS, cancellation, and total output byte caps are **NOT IMPLEMENTED**.

Code: parser/event limits \`event-schema.js:7-18, 43-108, 110-139\`; trace/result limits \`replay.js:13, 124-155, 214-230\`; Model B budgets \`packages/rule-eval-lab/evaluator.js:8-17, 667-707\`.

## 17. Security and Privacy Findings

**TESTED:** exact version rejection, unknown-source rejection, unsafe key/depth/size limits, same-ID conflict failure, identity separation, MOCK-only gate, trace limits, and raw payload omission. Synthetic source identity is not authenticated; saved runtime session privacy and hostile live-data behavior are not verified.

## 18. Runtime Observability Gaps

**UNKNOWN / NOT IMPLEMENTED:** authoritative session completeness, native total ordering, generic approval tuple, signed source provenance, cross-source identity mapping, and independent resource-effect verification. See [14](14-Observability-Gap-Assessment.md).

## 19. CAPRA Algorithm Generalization

Phase 1.5 adds an event-to-fact boundary around the already selected Model B semantic core. It does not provide new evidence for an APRB-specific generalization advantage. Phase 1.4's finding that B Named Module supplied the tested reuse and APRB had no measured added value remains unchanged.

## 20. Go / No-Go Decision

**CONDITIONAL-GO** for repeatable offline analysis of the covered synthetic source contracts and two explicit rule families. **NO-GO for live integration or claims of real attack detection.** The GO-OFFLINE-ANALYSIS gate is not claimed for actual AgenZer sessions because production coverage, approval, authenticity, and effect evidence are incomplete.

## 21. Research Limitations

The Oracle has not had a separate human review. Events are MOCK and author-controlled. Synthetic coverage is a fixture premise. Scope of rules is deliberately narrow. Runtime source code was inspected statically; no real session was read. Benchmark is local and workload-specific. No attack path, intent, effect, or enforcement behavior is tested.

## 22. Next Phase Entry Criteria

Before any real-session adapter trial: define source-authenticated coverage manifests and privacy authorization; add contract conformance fixtures from sanitized, consented records; establish native ordering/ID bridges; obtain explicit approval semantics; add independent effect verification if such claims are needed; set hard wall-time/output/heap caps; conduct a separately reviewed Oracle and hostile-input security assessment. Keep integration and enforcement behind independent gates.
`],
['16-Next-Phase-Entry-Criteria.md', `# 16 — Next Phase Entry Criteria

The next phase may continue offline work, but the following gates must precede any real-session analysis or runtime integration:

1. **Source authenticity:** define how source identity/version is bound to persisted events; document spoofing limits.
2. **Coverage evidence:** produce a collector-owned, scoped, time-bounded completeness manifest with gaps and validity; do not reuse fixture assertions.
3. **Schema conformance:** add version-specific source contract validators and sanitized, consented conformance fixtures.
4. **Identity:** define connection/thread/turn/operation mapping and native order; keep unknown values non-joining.
5. **Approval semantics:** specify policy ID/version, authority, actor, channel, operation binding, validity, and response ordering for each supported protocol.
6. **Effect verification:** introduce an independent trusted sensor before asserting resource mutation or success.
7. **Privacy:** define data minimization, access, retention, deletion, redaction, and approval for any real session data.
8. **Resource containment:** add wall-clock cancellation, heap/RSS containment, total input/output caps, and streaming or pre-allocation checks.
9. **Independent validation:** separate reviewer signs off on frozen expected facts and outcomes; add adversarial and source-version holdouts.
10. **Operational gates:** threat model and deployment isolation; monitoring degradation behavior; no controller/enforcement connection until separately authorized and reviewed.

Passing these criteria authorizes a separately scoped offline real-data experiment only. It does not itself authorize live monitor integration, automatic approval/denial, stopping, or enforcement.
`]
];

fs.mkdirSync(ROOT, { recursive: true });
for (const [name, content] of rows) fs.writeFileSync(path.join(ROOT, name), content.trimStart() + '\n');
process.stdout.write(`${ROOT} (${rows.length} reports)\n`);
