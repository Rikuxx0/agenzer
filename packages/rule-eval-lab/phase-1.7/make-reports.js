'use strict';

const fs = require('node:fs');
const path = require('node:path');

const OUT = path.resolve(__dirname, '../../../artifacts/research-reports/phase-1.7');
const benchmark = require('./benchmark-results.json');
const resourceResults = require('./resource-exhaustion-results.json');
const cases = benchmark.cases;
const fmt = value => Number(value).toFixed(3);
const stageRows = cases.map(row => {
  const timings = row.stage_timings_ms;
  return `| ${row.event_count.toLocaleString()} | ${fmt(timings.input_loading.median_ms)} / ${fmt(timings.input_loading.p95_ms)} | ${fmt(timings.event_validation.median_ms)} / ${fmt(timings.event_validation.p95_ms)} | ${fmt(timings.source_contract_resolution.median_ms)} / ${fmt(timings.source_contract_resolution.p95_ms)} | ${fmt(timings.integrity_verification.median_ms)} / ${fmt(timings.integrity_verification.p95_ms)} | ${fmt(timings.coverage_validation.median_ms)} / ${fmt(timings.coverage_validation.p95_ms)} | ${fmt(timings.fact_extraction.median_ms)} / ${fmt(timings.fact_extraction.p95_ms)} | ${fmt(timings.model_input_projection.median_ms)} / ${fmt(timings.model_input_projection.p95_ms)} | ${fmt(timings.model_b_evaluation.median_ms)} / ${fmt(timings.model_b_evaluation.p95_ms)} | ${fmt(timings.result_projection.median_ms)} / ${fmt(timings.result_projection.p95_ms)} | ${fmt(timings.end_to_end.median_ms)} / ${fmt(timings.end_to_end.p95_ms)} | ${Math.round(row.median_peak_rss_bytes / 1048576)} MiB | ${Math.round(row.median_heap_used_bytes / 1048576)} MiB | ${Math.round(row.median_output_bytes / 1024)} KiB | ${row.limit_reached_rate} | ${row.unknown_result_rate} | ${row.output_limited_rate} |`;
});
const resourceRows = resourceResults.cases.map(row => `| ${row.case} | ${row.classification}${row.analysis_status?.length ? `; analysis ${row.analysis_truth.join('/')} ${row.analysis_status.join('/')}` : ''} | ${fmt(row.wall_clock_ms)} | ${row.child_cpu_user_ms === null ? 'NOT AVAILABLE' : fmt(row.child_cpu_user_ms)} / ${row.child_cpu_system_ms === null ? 'NOT AVAILABLE' : fmt(row.child_cpu_system_ms)} | ${row.child_peak_rss_bytes === null ? 'NOT AVAILABLE' : `${Math.round(row.child_peak_rss_bytes / 1048576)} MiB`} | ${row.child_heap_used_bytes === null ? 'NOT AVAILABLE' : `${Math.round(row.child_heap_used_bytes / 1048576)} MiB`} | ${row.child_output_bytes} | ${row.evaluation_steps ?? 'N/A'} | ${row.exit_status ?? 'null'} | ${row.termination_reason} |`);

const reports = {
'00-Baseline-and-Repository-Audit.md': `# Phase 1.7 — Baseline and Repository Audit

## Primary repository at task start

| Item | Recorded value |
|---|---|
| Revision | \`beac6ecf10c95685f9bae933f2960ca7903de7fe\` |
| Branch | \`main\` tracking \`origin/main\` |
| Tracked working tree | Clean in the initial \`git status --short --branch\` output |
| Node.js | \`v26.13.1\` |
| OS / architecture | macOS Darwin 27.2.0, arm64, Apple Silicon |
| Package test scripts | No \`scripts\` entry in root \`package.json\`; tests are invoked with \`node --test\` |

Pre-existing untracked research material was present before this phase and was preserved: \`docs/attack-analysis/\` (Phase 0 through 1.6 reports/data), \`packages/rule-eval-lab/\` (the existing research module), and \`tests/phase-1.3-benchmark.js\`, \`tests/phase-1.3-rule-eval.test.js\`, \`tests/phase-1.4-benchmark.js\`, \`tests/phase-1.4-rule-eval.test.js\`, \`tests/phase-1.5.test.js\`, and \`tests/phase-1.6.test.js\`. No cleanup or Git history mutation was performed.

## Reference repository

CAPRA was read-only inspected at revision \`6cea818616ee96550307bda2e2d70ab26928d761\`, branch \`main\`. Its status at inspection showed existing \`.DS_Store\` modifications at the repository root and under \`capra/\`, \`examples/\`, and \`tests/\`; no CAPRA files were changed. Its state before this task was not separately captured.

## Research module layout at baseline

The module already contained shared Model B/C evaluators and schemas at its root; Phase 1.4 frozen evaluation modules; Phase 1.5 source contracts, event schema, fixtures, identity, fact adapter, replay, and benchmark; and Phase 1.6 trust manifest, trust assessment, replay, fixtures, and oracle. Phase 1.7 adds only research modules under \`packages/rule-eval-lab/phase-1.7/\`, with the explicitly authorized minimum Coverage fixture correction in \`phase-1.5/fixtures.js\`.

## Existing test commands and initial result

There is no root test script. The Phase 1.3–1.6 suite was run before changes:

\`\`\`sh
node --test tests/phase-1.3-rule-eval.test.js tests/phase-1.4-rule-eval.test.js tests/phase-1.5.test.js tests/phase-1.6.test.js
\`\`\`

Result: 51 tests passed, 0 failed. This baseline does not include browser/live tests or the entire AgenZer product suite.

## Scope

No Runtime Monitor, Codex Adapter, Native Bridge, Event Store, Runtime Controller, ScopeOracle, or Factory source was edited. Collector modules were statically read and only pure normalizer entry points were called with synthetic inputs. No App Server, Hook process, user session, Event Store, or network service was contacted.
`,
'01-Collector-Implementation-Conformance.md': `# Phase 1.7 — Collector Implementation Conformance

## Classification key

\`STATICALLY CONFIRMED\` means source was read without running the collector. \`UNIT-TESTED PURE NORMALIZER\` means a pure mapping function was called directly with synthetic input. \`SCHEMA-CONFORMANT SYNTHETIC\` means only a synthetic context or event was mapped. \`NOT EXECUTED\` means no collector process, transport, storage, or live source was invoked. \`UNKNOWN\` means implementation behavior outside the inspected path was not established.

## Source matrix

| Source | Implementation and evidence | Contract | Guaranteed after persistence | Optional / nullable | Semantic discrepancy | Test classification |
|---|---|---|---|---|---|---|
| Codex App Server | \`apps/cli/app-server-bridge.js\`: \`AppServerRuntime.accept\` creates a per-connection UUID and a new adapter; \`apps/monitor/codex-app-server-protocol.js\`: \`mapAppServerMessage\` maps notifications/RPC responses (lines 48–82, 132–187). | \`codex_app_server/common-event-0.2.0/adapter-0.1.0\` in \`phase-1.5/source-contracts.js:14–38\`. | AgenZer Event ID and session context are assigned; storage replaces sequence 0 with the session append sequence. Normalized status and event type reflect the mapper’s mapping. | Native thread/turn/item, connection in low-level contexts, native timestamp, policy/channel/actor, and approval result details may be null or absent. | Unknown \`turn/completed\` status is labeled \`TURN_FAILED\` while execution status is \`UNKNOWN\`. Pending RPC linkage is connection-local and not replayed across reconnect. App Server approval mapping has no generic policy/version/channel/actor tuple. | Mapper exercised with a synthetic context; no server/socket/process used. Connection boundary and new-context reconnection behavior: \`SCHEMA-CONFORMANT SYNTHETIC\`. Runtime transport: \`NOT EXECUTED\`. |
| Exec JSON | \`apps/monitor/codex-exec-json.js\`: \`normalizeExecEvent\` lines 7–53; JSONL stream parser lines 55–101. | \`codex_exec_json/common-event-0.2.0/adapter-0.1.0\`, \`source-contracts.js:40–61\`. | Event ID is random UUID; AgenZer session comes from context; storage supplies positive collection sequence. Explicit item type/status maps to supported tool lifecycle vocabulary. | Missing native Thread ID falls back to previous stream context; turn/item/call IDs and timestamp can be absent; native event ID is null; unknown native events become \`UNKNOWN\` or \`ITEM_EVENT\`. | Repeated identical native records get fresh AgenZer Event IDs; this mapper does not deduplicate. Oversize JSONL records increment an in-memory dropped counter but do not themselves append a durable gap event. Exit code 0 is a process result, not an independently verified effect. | \`normalizeExecEvent\`: \`UNIT-TESTED PURE NORMALIZER\`; no real JSONL stream or Codex process was run. |
| Hook | \`apps/monitor/codex-hook.js\`: \`normalizeHookInput\` lines 14–53; bounded stdin and append path lines 55–89. | \`codex_hook/common-event-0.2.0/adapter-0.1.0\`, \`source-contracts.js:63–75\`. | Hook event name maps to a fixed AgenZer event type; AgenZer session is provided by process context; storage later supplies sequence. | Hook tool-use ID, turn ID, source native event ID, occurred time and content may be absent. | \`PreToolUse\` becomes \`TOOL_REQUESTED/PROPOSED\`, not started. \`PostToolUse\` becomes completion report, not successful effect. PermissionRequest supplies no response decision. | \`normalizeHookInput\`: \`UNIT-TESTED PURE NORMALIZER\`; no Hook process, command, or real stdin was run. |
| AgenZer lifecycle | \`apps/cli/agenzer.js\`: \`makeEvent\` lines 63–71 and bounded monitor writer lines 72–101; persisted through \`apps/monitor/storage.js\`. | \`agenzer.lifecycle/common-event-0.2.0/adapter-1.0.0\`, \`source-contracts.js:77–86\`. | Lifecycle event producer supplies event/session and observation time; Event Store assigns sequence and persisted time. | Native Agent/Thread/Turn/operation identity is normally absent. | Runtime emits \`MONITOR_HEARTBEAT\` at \`agenzer.js:727–730\`, but the exact registry supported-event list omits it. Queue overflow has an explicit degradation event; an oversized residual monitor input buffer can be cleared at line 733 without a durable gap event. | Emitter, queue and persistence path: \`STATICALLY CONFIRMED\`; not executed. |
| Controller decision events | \`apps/monitor/controller/decision-store.js\`: \`controllerEvent\` and \`decisionPayload\` lines 5–30; caller in \`apps/cli/agenzer.js\`. | \`agenzer.controller/common-event-0.2.0/adapter-0.1.0\`, \`source-contracts.js:88–98\`. | Event records the Controller’s own narrow decision fields and optional anchor reference. Storage supplies sequence. | Source native event ID is null; policy/context/linkage may be null; no generic channel/actor or independent effect proof. | It is derived controller output. It cannot be treated as independent user approval or universal authorization ground truth. | \`STATICALLY CONFIRMED\`; controller path not invoked. |
| Event Store / normalizer boundary | \`apps/monitor/storage.js\`: \`appendSessionEvent\` lines 31–62; \`readSession\` lines 80–97. | Common Event structure plus source-specific registry. | Per-session lock protects append. Sequence is loaded from a separate counter and persisted before JSONL append; stored event receives that sequence and persisted timestamp. Reader filters by session and sorts by sequence. | No authenticated source signature, hash checkpoint, restart epoch, complete-observation record, or sequence-gap rejection is added by storage. | Counter replacement preceding append means a write failure can consume a sequence. Reader sorts but does not reject gaps/duplicates or prove complete tails. | Code read only: \`STATICALLY CONFIRMED\`; no Event Store read or write occurred. |

## Conformance conclusion

Source Contract Resolution is exact-version allowlisting, not runtime Collector conformance. The three pure normalizers were tested using handcrafted native-shaped messages. Side-effect collectors and transports were not run. Actual Collector-to-Contract conformance therefore remains \`UNKNOWN\`; no report claim treats the tests as a live Collector execution result.

Evidence paths: \`packages/rule-eval-lab/phase-1.5/source-contracts.js\`, \`apps/monitor/codex-exec-json.js\`, \`apps/monitor/codex-app-server-protocol.js\`, \`apps/monitor/codex-hook.js\`, \`apps/monitor/storage.js\`, \`apps/cli/agenzer.js\`, \`apps/monitor/controller/decision-store.js\`.
`,
'02-Source-Contract-Discrepancy-Analysis.md': `# Phase 1.7 — Source Contract Discrepancy Analysis

## Material discrepancies

| ID | Implementation evidence | Registry claim / current interpretation | Impact | Proposed contract or implementation correction |
|---|---|---|---|---|
| C-01 Lifecycle heartbeat | \`apps/cli/agenzer.js:727–730\` appends \`MONITOR_HEARTBEAT\`. | Lifecycle registry at \`source-contracts.js:77–86\` does not list it. A synthetic heartbeat resolves as \`EVENT_TYPE_UNSUPPORTED\`. | A valid stored lifecycle event cannot be evaluated under the allowlisted lifecycle contract. | Add it only in a new exact registry version after defining its narrow meaning as “heartbeat record observed at this sequence”; do not imply current process liveness beyond that instant. |
| C-02 Unknown completed-turn status | \`codex-app-server-protocol.js:143–147\` assigns \`TURN_FAILED\` for any status other than completed/interrupted, while leaving status \`UNKNOWN\`. | Registry describes terminal lifecycle semantics but does not describe this catch-all. | Event type can falsely claim failure. Current fact adapter does not use it as a policy fact, but downstream consumers could. | Normalize unknown statuses to an explicit unknown/other event type (or omit terminal mapping) and preserve bounded raw status; do not emit \`TURN_FAILED\` unless native status is failed. Add version-pinned regression fixtures. |
| C-03 Nullable “required” header fields | Contract’s common required list includes \`agent.version\` and \`source.native_event_id\`; event schema and normalizers allow null. | “Required” currently means key present, not value known. | A consumer may overread required as guaranteed identity/timestamp content. | Document structural presence separately from non-null guarantees; keep unknown values explicit and do not promote them to authenticated provenance. |
| C-04 Exec thread inheritance | \`codex-exec-json.js:23–25, 93–100\` carries prior native session context when a line omits \`thread_id\`. | Registry already says ID may be inherited. | Stream boundary/reconnect can make inherited attribution ambiguous if context is not reset. | Add stream epoch/connection namespace to a future source contract and invalidate inherited Thread identity after parser reset/reconnect. |
| C-05 Native time/ordering | App Server, Exec and Hook do not provide a reliable shared native sequence. App Server occurred time is optional numeric native time; Exec parses optional timestamp; Hook sets occurred time null. | Registry correctly says AgenZer collection order is append order only. | No cross-source total order or causality can be derived. | Keep the restriction. Any future native sequence must be source-versioned and source-local, never inferred from append order. |
| C-06 Dropped input indication | Exec oversize parser increments local \`droppedLines\` (\`codex-exec-json.js:65–90\`); monitor residual buffer can be cleared at \`agenzer.js:733\`. | Contract advertises capture/gap capability but does not specify persistence for each dropped-line path. | A missing event can be silent in persisted evidence. | Contract a durable gap record/counter with scope, sequence bounds and reason; until then no complete-coverage claim for affected intervals. |
| C-07 App Server reconnect | Bridge generates connection ID per accepted connection and creates a new adapter state (\`app-server-bridge.js:145–193\`). | Registry notes optional connection ID but has no restart epoch or pending-RPC continuity. | Pending approval/thread correlation across a disconnect cannot be assumed. | Make connection ID non-null for bridge-originated App Server records; define a connection epoch and explicitly invalidate pending RPCs at disconnect. |
| C-08 Approval semantics | \`codex-app-server-protocol.js:115–128, 171–186\` records RPC/request IDs and decision labels. | Existing contract correctly says policy version/channel/actor are absent. | This is insufficient for generic policy authorization facts or closed-world absence. | Retain events as observations; do not upgrade them to ApprovalDecisionObserved without exact policy, version, channel, actor, operation, response and native ordering linkage. |

## Contract fields that are not implementation guarantees

Across sources, \`observed_at\` is a collector timestamp, not an authenticated source clock. \`occurred_at\`, native thread/turn/item/call IDs, source native IDs, agent version, connection ID and detailed content are optional or nullable. Event ID identifies the AgenZer record, not the native producer event. Collection sequence is assigned by AgenZer storage. None establishes producer identity, authority, complete observation, native ordering, causal order or verified effect.

## Recommendation

The current registry should not be loosened to make tests pass. Use a new immutable registry version after fixing the heartbeat omission and unknown-turn mapping; update the fixture corpus and oracle as explicit versioned changes. Phase 1.7 makes no Runtime or Collector code change, as required.
`,
'03-Evidence-Provenance-Threat-Model.md': `# Phase 1.7 — Evidence Provenance Threat Model

All cases below concern synthetic event/manifest mutation. No exploit procedure is specified or executed. “Trusted anchor” means a separately retained test object in this phase; it is not a production key or authenticated checkpoint.

## T-01 Event modification

**Attacker Capability:** Modify event content. **Trust Boundary:** Fixture/manifest to verifier. **Potential False Claim:** Modified payload appears as original evidence. **Required Evidence:** Event digest in an independently retained manifest/checkpoint. **Possible Mitigation:** Per-event canonical digest chained to a trusted anchor. **Verification Limitation:** A co-modifier can recompute an unanchored chain. **Residual Risk:** Producer origin and claim truth remain unverified.

## T-02 Event deletion

**Attacker Capability:** Remove an interior event. **Trust Boundary:** Ordered collection to offline replay. **Potential False Claim:** Fewer operations or missing denial appears complete. **Required Evidence:** Contiguous sequence and expected terminal count/head. **Possible Mitigation:** Sequence continuity plus externally retained terminal checkpoint. **Verification Limitation:** Interior gaps are visible only relative to declared sequence; tail deletion is unknown without terminal. **Residual Risk:** A signed but incomplete collector can omit data before sealing.

## T-03 Event injection

**Attacker Capability:** Add fabricated event. **Trust Boundary:** Collector output/fixture boundary. **Potential False Claim:** Fabricated operation or approval is treated as source observation. **Required Evidence:** Authenticated producer identity plus signed event commitment. **Possible Mitigation:** Authenticate producer channel and bind its identity/version to signed batches. **Verification Limitation:** Hash chain detects changes only relative to an external anchor. **Residual Risk:** A compromised authenticated producer can lie.

## T-04 Replay

**Attacker Capability:** Re-submit an old event or payload. **Trust Boundary:** Session and connection namespace. **Potential False Claim:** Old approval or operation appears current. **Required Evidence:** Nonce/epoch, source-local sequence, freshness and session binding. **Possible Mitigation:** Include connection/restart epoch and monotonic source counter in signed envelope. **Verification Limitation:** Current registry has no authenticated freshness signal. **Residual Risk:** Content replay under new IDs can be internally consistent.

## T-05 Reordering

**Attacker Capability:** Permute stored events. **Trust Boundary:** Native input to persisted collection. **Potential False Claim:** Approval appears before operation or sequence implies causality. **Required Evidence:** Source-native ordering evidence or trusted collection anchor. **Possible Mitigation:** Chain persisted sequence for storage integrity; source-local native sequence only where provided. **Verification Limitation:** Collection order does not prove native order. **Residual Risk:** Clock skew and reconnect boundaries remain.

## T-06 Duplication

**Attacker Capability:** Repeat an event. **Trust Boundary:** Event identity/deduplication. **Potential False Claim:** One operation counts as multiple or approval appears repeated. **Required Evidence:** Stable source event identity plus session/epoch namespace. **Possible Mitigation:** Reject duplicate Event IDs and duplicate sequence positions; preserve conflicts. **Verification Limitation:** Same content under a new Event ID is not known to be a duplicate. **Residual Risk:** Native idempotency is source-dependent.

## T-07 Source spoofing

**Attacker Capability:** Change \`source.type\`, adapter or attribution strings. **Trust Boundary:** Event metadata to source contract resolver. **Potential False Claim:** A labeled event is treated as produced by that source. **Required Evidence:** Authenticated process/transport identity bound to contract version. **Possible Mitigation:** Peer credentials/code identity and signed producer envelope. **Verification Limitation:** Schema/contract match proves only declared syntax and mapping. **Residual Risk:** Compromised process or key can emit false events.

## T-08 Manifest replacement

**Attacker Capability:** Replace manifest, or rewrite both manifest and fixture. **Trust Boundary:** Evidence set to claimed coverage/integrity. **Potential False Claim:** Replacement is treated as an independent complete-record assertion. **Required Evidence:** Manifest issuer signature or independently retained digest. **Possible Mitigation:** Signed/checkpointed manifest with explicit signer scope and expiry. **Verification Limitation:** Current synthetic content digest is co-modifiable. **Residual Risk:** A signer may certify incomplete input.

## T-09 Event Store truncation

**Attacker Capability:** Remove a tail or alter JSONL/counter. **Trust Boundary:** Persisted file to reader. **Potential False Claim:** Recorded prefix is the full session. **Required Evidence:** Independently retained terminal sequence/head and gap record. **Possible Mitigation:** External append-only terminal anchor. **Verification Limitation:** Reader currently sorts records but does not authenticate them. **Residual Risk:** Unanchored final tail omission is undetectable.

## T-10 Cross-session substitution

**Attacker Capability:** Substitute event with equal-looking Thread/Turn/Item strings from another session. **Trust Boundary:** Typed identity join. **Potential False Claim:** Facts from one session authorize another. **Required Evidence:** Typed namespace including session and source contract. **Possible Mitigation:** Require namespace equality; never join display IDs alone. **Verification Limitation:** Native IDs remain producer-asserted. **Residual Risk:** Source lies about its session field.

## T-11 Source-contract version spoofing

**Attacker Capability:** Change declared adapter/schema version. **Trust Boundary:** Versioned semantic resolver. **Potential False Claim:** New semantics accepted under old rules. **Required Evidence:** Exact allowlisted version plus authenticated producer version. **Possible Mitigation:** Reject unknown versions and bind version to signature. **Verification Limitation:** Exact registry resolution does not authenticate who supplied the version. **Residual Risk:** A producer may be mislabeled upstream.

## T-12 Collector restart ambiguity

**Attacker Capability:** Restart collector or lose counter/pending correlation state. **Trust Boundary:** Process epoch and connection state. **Potential False Claim:** Sequence continuity or pending approval survives restart. **Required Evidence:** Restart epoch, persisted monotonic counter, explicit restart/gap record and new connection ID. **Possible Mitigation:** New signed epoch and invalidate pending RPC linkage on disconnect. **Verification Limitation:** Current Event contract has no universal collector epoch. **Residual Risk:** Silent state loss before a gap event.

\`source\` attribution, a valid schema, a manifest digest and a hash chain are separate evidence dimensions. None alone proves producer authenticity or complete observation.
`,
'04-Integrity-Chain-Formal-Specification.md': `# Phase 1.7 — Integrity Chain Formal Specification

## Implemented research format

Version: \`phase-1.7-integrity-chain.v1\`. Hash: SHA-256. Domain separator: UTF-8 string \`AGENZER-RESEARCH-EVIDENCE-CHAIN\\u0000\`. The implementation serializes structured bodies with \`canonical.js:stableStringify\`: object keys sorted recursively, arrays retain order, JSON encoding then UTF-8 hashing. It rejects undefined/non-JSON values, non-finite numbers, cycles, unsafe keys, non-plain objects, depth over 64, event over 1 MiB, more than 10,000 events, or aggregate canonical event bytes over 16 MiB. This is deterministic project serialization, not a claim of full RFC 8785 canonical JSON interoperability.

Let namespace \`N = {source_type, schema_version, adapter_version, session_id}\`. Let \`C\` be a separately retained synthetic test checkpoint. The test checkpoint's initial commitment is:

\`H0 = SHA256(UTF8(stableJSON({domain: D, chain_version: V, checkpoint_id, source_scope: N, first_sequence})))\`

For each event at expected collection sequence \`i\`:

\`Hi = SHA256(UTF8(stableJSON({domain: D, chain_version: V, source_scope: N, sequence: i, canonical_event: event_i, previous_hash: H(i-1)})))\`

The chain records event ID, canonical event digest, prior hash, new hash, sequence, and canonical event. The input must be ordered and contiguous from \`first_sequence\`; duplicate Event IDs, namespace changes, sequence gaps or reordering are rejected. No sorting is done to make input pass.

## Termination and verification

The chain envelope carries event count, terminal sequence and head hash. These fields are checked against records. Since the terminal fields are not independently signed by the initial checkpoint, tail truncation cannot be ruled out from the chain alone. An optional separately retained terminal test anchor binds namespace, first sequence, count, end sequence and head. Mismatch is \`truncation_status=INVALID\`; absence is \`UNKNOWN_WITHOUT_TERMINAL_CHECKPOINT\`.

Verification reports independent fields:

| Property | Meaning |
|---|---|
| Internal consistency | Recomputed event digests, sequence, prior links and chain hashes match. |
| Checkpoint binding | Chain starts at the independently supplied test checkpoint. |
| Producer authenticity | Always \`UNVERIFIED\`; no producer key or authenticated transport exists. |
| Complete observation | Always \`UNVERIFIED\`; a sealed batch cannot prove events were not omitted before sealing. |
| Truncation | Verified only relative to the separately retained test terminal anchor; otherwise unknown. |

## Failure semantics

Changed content, reordered/gapped/duplicate records and a broken head are \`INVALID\` internal consistency. A chain that starts from a replacement checkpoint is \`INVALID\` checkpoint binding. A chain that is internally consistent but shorter than the retained terminal commitment remains internally \`VERIFIED\` while truncation is \`INVALID\`. With no retained initial checkpoint, verification is \`UNKNOWN\`.

Code: \`packages/rule-eval-lab/phase-1.7/integrity-chain.js\`, symbols \`canonicalEvent\`, \`createTestCheckpoint\`, \`sealChain\`, \`createTestTerminalAnchor\`, \`verifyChain\`. Test anchors are frozen in-process test premises, not cryptographically authenticated production artifacts. Hashes do not prove source authority, truth, freshness, producer identity or completeness.
`,
'05-Integrity-Chain-Validation.md': `# Phase 1.7 — Integrity Chain Validation

Command: \`node --test packages/rule-eval-lab/phase-1.7/integrity-chain.test.js\`. Result: 7 tests passed. The combined Phase 1.3–1.7 suite later passed all 79 cases.

| Synthetic transformation | Result |
|---|---|
| Valid three-event sequence | Internal consistency and retained test checkpoint verified; producer authenticity and complete observation remain unverified. |
| Payload modification | Event digest/chain hash mismatch: invalid. Checkpoint itself remains verified. |
| Interior deletion | Sequence continuity failure: invalid. |
| Insertion using a repeated record | Sequence/identity failure: invalid. |
| Reorder | Expected sequence failure: invalid. |
| Duplicate Event ID | Identity failure: invalid. |
| Session/source/adapter version substitution | Namespace/content mismatch: invalid. |
| Replacement initial checkpoint | Checkpoint binding invalid. |
| Tail truncation without terminal anchor | Remaining prefix internally verifies; tail completeness unknown. |
| Tail truncation against retained terminal anchor | Internal prefix remains valid; terminal comparison marks truncation invalid. |

The checks establish internal consistency relative to retained test values. If an attacker can replace events, initial checkpoint and terminal checkpoint together, this implementation has no cryptographic signer or external anchor to distinguish the replacement. No production key, keychain, secure enclave, IPC peer identity or Event Store integration was used.
`,
'06-Producer-Authenticity-Design.md': `# Phase 1.7 — Producer Authenticity Design

## Evidence dimensions

1. **Internal consistency:** Canonical content and sequence links recompute correctly.
2. **Tamper evidence relative to a trusted checkpoint:** An independently retained hash/signature catches changes after its commitment.
3. **Authenticated producer origin:** A verifier can tie the commitment to a specific authorized process/key and source-contract version.
4. **Complete observation:** The producer can account for its capture scope, loss conditions, sequence range, restarts and terminal state.

Only the first two are exercised here, and only with synthetic test anchors. A hash chain is not producer authentication. A signed batch is not proof the source observed every event.

## Candidate mechanisms

| Mechanism | Benefit | Limitation / needed binding |
|---|---|---|
| Authenticated local IPC | Peer credentials can bind local endpoint to UID/process identity and reduce arbitrary writers. | Process credentials do not prove binary integrity, truthful events or complete capture; bind peer identity, session, contract version and per-connection nonce. |
| OS-bound producer identity | Code-signing identity/audit token can identify an executable or process at collection time. | Must define verification and upgrades, validate code identity continuously, and account for process compromise. |
| Signed event batches | Verifier checks batch bytes, source/session/version, sequence range and signer. Supports an independently stored checkpoint. | Secure key provisioning, rotation, revocation and signer scope are required; signature proves key use, not observation completeness. |
| Keyed MAC | Lower-cost integrity among trusted peers. | Shared verifier secret expands the trust boundary; any holder can forge. Does not provide third-party attribution. |
| Append-only external checkpoint | Detects replacement or tail truncation relative to a separately retained head. | Checkpoint cadence and availability matter; it does not authenticate the event producer on its own. |

## Recommended future design

Use an authenticated local channel whose peer identity is checked by the OS; have a dedicated collector signer bind \`producer_id\`, executable identity, source-contract ID/version, session ID, connection/restart epoch, first/last source-local sequence, event count, batch digest, prior head, capture mode, gaps and redaction/truncation indicators. Keep the private signing key outside the analysis worker and expose only a narrow signing operation. Anchor terminal commitments independently and include explicit “capture incomplete” state on drop/restart. The analysis verifier must distinguish signature validity from producer authority and completeness.

No live signing or key management is implemented. A test checkpoint helper is not an OS key. Integration remains blocked until privacy review, key lifecycle, failure recovery and independently reviewed collector tests exist.
`,
'07-Coverage-Window-Defect-Analysis.md': `# Phase 1.7 — Coverage Window Defect Analysis

## Reproduction and cause

The Phase 1.5 helper \`makeCoverage()\` assigned \`eventCount = 1\` and always emitted \`{start_collection_sequence: 1, end_collection_sequence: eventCount}\` (pre-fix lines 93–99). Fixtures with real collection Sequence 2 or 3 therefore had an under-sized window. Phase 1.6's trust fixture helper recomputed some windows and detected/downgraded mismatches, while the Phase 1.5 source generator remained defective.

## Fix

\`packages/rule-eval-lab/phase-1.5/fixtures.js:87–106\` now receives the fixture event list and derives the inclusive end from the maximum positive safe collection sequence for the target session. All fixture builders pass their session events. The start remains 1 because generated Phase 1 fixtures model a session beginning at sequence 1. No Event Store or Runtime implementation changed.

Regression: \`phase-1.7/integrity-chain.test.js\` checks two-event and three-event fixtures end at 2 and 3. \`tests/phase-1.6.test.js:59–68\` now asserts that the two-event fixture is correctly covered and evaluates FALSE/EVALUATED under its explicit synthetic closed-world premise. The prior UNKNOWN/PARTIAL expectation encoded the known window defect and was updated. The three-event over-limit synthetic fixture remains TRUE/PARTIAL.

Result: the generator and test oracle now agree with fixture collection sequences. This is not evidence that a production collector reports authoritative scope windows, gap counts or terminal state.
`,
'08-Coverage-Manifest-Conformance.md': `# Phase 1.7 — Coverage Manifest Conformance

## Checked fields

Coverage assertions carry exact source contract ID, typed scope, predicate, fields, inclusive collection window, state, closed-world bit, gap list, assertion authority and fixture validity. Phase 1.6 trust assessment checks the assertion digest, source contract closure support, required predicate fields, synthetic authority, window shape, relevant event sequences within the window and source availability (\`trust-assessment.js:95–127\`). Manifest source availability is derived from fixture event/coverage presence unless explicitly overridden (\`trust-manifest.js:25–48\`).

## Findings

* The Phase 1.5 source generation defect is fixed: window end follows the maximum observed collection sequence in the target session.
* The windows refer to AgenZer collection sequences. They do not represent native source sequence or a causal interval.
* \`expected_sequence\` in coverage assessment is null. The verifier checks that represented relevant events lie inside the window, but it cannot establish that the source emitted every expected event or that no unrepresented source event existed.
* \`SYNTHETIC_FIXTURE_AUTHORED\`, \`AVAILABLE_IN_FIXTURE\`, and \`COMPLETE_FOR_DECLARED_SCOPE\` are fixture premises. Manifest presence and digest do not authenticate a collector or prove complete capture.
* The exact lifecycle contract rejects runtime \`MONITOR_HEARTBEAT\` until a versioned contract correction. Unknown source availability and explicit gaps keep negative claims UNKNOWN.
* A changed coverage assertion after sealing fails its digest check; forged completeness or a changed scope/window cannot restore closed-world authority.

Test evidence: coverage sequence 2/3 regression; Phase 1.6 missing window, sequence gap, unknown availability, and forged completeness tests; P1.7 coverage-manifest adversarial mutation. No negative production claim is supported by this fixture format.
`,
'09-Identity-and-Ordering-Conformance.md': `# Phase 1.7 — Identity and Ordering Conformance

## Identity

\`phase-1.5/identity.js:10–53\` tags operation keys as item ID or tool-call ID and binds them to source contract namespace, AgenZer session, native Thread, Turn, and App Server connection when required. Missing IDs remain typed UNKNOWN. Tests verify equal-looking operation strings in different sessions/connections/threads do not join. Phase 1.6 records cross-source mappings for review but explicitly sets \`applied_to_model_b=false\`.

This proves join discipline inside the evaluator, not authenticity of native IDs. String equality alone is not Operation Identity. The Hook \`tool_use_id\` and App Server/Exec item/call IDs are distinct source namespaces.

## Ordering

\`storage.js:31–62\` assigns per-session append sequence. Registry entries say this is collection order only. App Server native occurred times and Exec JSON timestamps are optional and not a shared total order; Hook occurred time is null. No Collector provides a common native sequence. Only explicit \`metadata.native_sequence_number\` in synthetic fixtures is treated as native order.

Chain validation enforces record sequence in the supplied chain but does not upgrade it to native order or causality. Collection reordering remains semantically invariant in Phase 1.6 tests. Native order and cross-source approval timing remain UNKNOWN when source-local evidence is absent.

Evidence: \`phase-1.5/identity.js\`, \`fact-adapter.js\`, \`source-contracts.js:28–30, 51–54, 68–74, 82–96\`, and \`phase-1.7/conformance.test.js\`.
`,
'10-Approval-Source-Contract-Assessment.md': `# Phase 1.7 — Approval Source Contract Assessment

## What the App Server mapping records

The normalizer tracks request IDs in per-connection maps and emits \`APPROVAL_REQUESTED\`/\`APPROVAL_RESPONSE\` with RPC request ID and, when available, approval ID, thread, turn and item linkage (\`codex-app-server-protocol.js:115–128, 171–186\`). A response is emitted only for a tracked pending server request. Disconnect clears the adapter context; reconnect creates new maps.

## Missing evidence for a general authorization fact

Normalized responses do not provide a generic policy ID/version, approval channel, authenticated actor, complete policy decision tuple, or reliable native sequence. A mapped accept/decline response is an observation about a protocol response, not ground-truth authorization. Controller decision records are a separate narrow derived source and are not user approval or universal policy evidence.

P1.5 deliberately allows \`ApprovalDecisionObserved\` only for explicit synthetic fixture tuples. App Server response events remain \`EventObserved\` absent a sufficient source contract. Missing approval is not proof of non-approval unless every relevant source/channel has authoritative complete coverage; no production coverage authority exists here. A linkage mismatch is not accepted as authorization evidence and yields UNKNOWN/withheld evidence.

Tests: direct synthetic App Server mapper request/reconnect case; Phase 1.6 exact-operation, different-operation, conflict, missing-evidence and channel coverage cases; P1.7 approval linkage mutation. No real approval RPC or user session was used.
`,
'11-Isolated-Worker-Architecture.md': `# Phase 1.7 — Isolated Worker Architecture

\`supervisor.js\` spawns a fixed Node worker path with \`shell:false\`, minimal \`PATH/LANG/NODE_NO_WARNINGS\` environment, and \`--max-old-space-size=128\`. The worker receives one JSON fixture on stdin. Parent checks byte size, nesting, fixture schema, event count and \`MOCK\` markers; worker repeats bounded parsing and rejects non-MOCK events. It does not accept a file path or access an Event Store. The evaluator returns a bounded result packet.

Implemented controls:

| Control | Setting / behavior |
|---|---|
| Input | 4 MiB cap; depth 32; at most 10,000 events; MOCK-only event marker |
| Wall time | Default 2,000 ms; supervisor sends SIGTERM then SIGKILL after 75 ms |
| Cancellation | AbortSignal terminates the child |
| Output | 1 MiB result cap and parent-side output cap |
| Evaluation | Existing Model B logical budget and phase 1.5/1.6 record caps |
| Failure classes | Invalid input/JSON, input/output limit, timeout, cancellation, spawn error, partial output, nonzero exit, completed result |
| Network | No network dependency or network calls in worker path; no OS network deny policy |

The worker reports CPU time, V8 heap usage and peak RSS on normal completion. Separate process address space limits memory corruption/crashes in the worker from the supervisor’s JS heap, but this is not a complete OS sandbox. Node's old-space option is not a strict total heap or RSS cap. No macOS Seatbelt profile, resource limit, UID change, filesystem sandbox, or network deny rule was applied. Worker remains same-user and a malicious module/runtime compromise could access host resources. Timeout and output bounds do not stop kernel/native allocations before termination.

This is suitable only for the bounded synthetic research interface. A production-grade hostile-input worker requires OS-level CPU/RSS limits, restricted filesystem, deny-by-default network, and independently validated cleanup behavior.
`,
'12-Resource-Exhaustion-Test-Results.md': `# Phase 1.7 — Resource Exhaustion Test Results

Test inputs were built from synthetic MOCK fixtures or local Node child-process test programs. No shell was used to launch worker payloads; the process tests used fixed inline programs for sleep, output, or exit behavior. Completed-worker measurements are child-reported. For forced termination, Node’s ChildProcess API did not provide per-child CPU/RSS to this harness; those cells are \`NOT AVAILABLE\`, and host supervisor measurements are kept separately in \`resource-exhaustion-results.json\`.

| Case | Classification / analysis | Wall ms | Child CPU user/system ms | Child peak RSS | Child heap | Output bytes | Steps | Exit | Termination |
|---|---|---:|---:|---:|---:|---:|---:|---:|---|
${resourceRows.join('\n')}

The oversized, deeply nested and 10,001-event inputs were rejected before child creation. Large manifest evidence reached the worker and returned a bounded LIMIT_REACHED result. A 100-event result projection hit the 1 KiB output limit and withheld truth/evidence. The high-step fixture returned LIMIT_REACHED with UNKNOWN; it did not run indefinitely. Duplicate flood completed with an invalid/non-trusted fixture manifest. Worker timeout, abort, partial output and crash had distinct classifications. An abnormal exit alone is not evidence of an enforced memory cap.

Limitations: RSS/heap are measured only for normal worker completion. Forced-termination rows expose only host-side timings and exit/signal classification. There is no OS-level RSS limit, no child CPU quota and no macOS sandbox. Full per-case CPU/RSS telemetry would require an OS process supervisor or sampling facility.
`,
'13-Independent-Oracle-Review-Status.md': `# Phase 1.7 — Independent Oracle Review Status

Review package: \`packages/rule-eval-lab/phase-1.7/fixtures/oracle-review-package.json\` (60 cases). It separates Synthetic Input, Formal Expected Semantics, Expected Truth/Status, Expected Evidence and Actual Evaluator Output. The first 43 cases reproduce Phase 1.6 trust cases. Seventeen P1.7 cases cover chain mutations, sequence 2/3 windows, manifest replacement, approval linkage and policy version substitution. P1.7 expected chain outcomes are authored in \`phase-1.7/oracle.js\`; Phase 1.6 expectations remain in \`phase-1.6/oracle.js\`.

The package was generated by \`make-review-package.js\`; actual outputs are filled from the code after expectation objects are loaded. Expected semantics are not derived from actual outputs. Automated tests compare actual results to the separately authored expected values.

**Status: NOT_REVIEWED.** No second human reviewer was available. No review is claimed by automated tests, model comparison or report generation. Reviewer ID/date/rationale remain null for every case. The package is ready for blinded human review but does not satisfy independent-review entry criteria.
`,
'14-Adversarial-Synthetic-Validation.md': `# Phase 1.7 — Adversarial Synthetic Validation

Synthetic transformations exercised in \`adversarial.test.js\` and \`integrity-chain.test.js\`:

| Transformation | Outcome |
|---|---|
| Event modification | Chain hash or sealed manifest mismatch; integrity invalid, cited evidence withheld. |
| Event deletion | Manifest-set mismatch or chain sequence gap; no false negative claim. |
| Event insertion | Manifest-set mismatch; chain insertion/resequence invalid. |
| Reordering | Chain sequence invalid; P1.6 collection permutation does not create native ordering. |
| Duplicate injection | Repeated Event ID rejected by chain/manifest; no second distinct operation from one exact duplicate. |
| Initial checkpoint replacement | Binding invalid relative to retained checkpoint. |
| Session substitution | Chain namespace/hash failure; typed identity does not cross session. |
| Source Contract/adapter version change | Exact resolver rejects unsupported version; chain content binding fails. |
| Coverage manifest/window mutation | Coverage digest/sequence validation fails; negative claim becomes UNKNOWN. |
| Approval linkage change | Event digest invalid; ApprovalDecisionObserved evidence is absent/withheld; truth UNKNOWN. |
| Policy version change | Policy integrity/digest mismatch; result UNKNOWN/UNSUPPORTED. |
| Native sequence gap | Chain invalid; native ordering is not inferred from storage order. |

The chain reports producer authenticity UNVERIFIED even for a valid test chain. Without a terminal anchor, tail truncation remains UNKNOWN. Coverage gaps do not become FALSE; absence of approval does not become denial. All cases use synthetic values and do not reconstruct attack paths.
`,
'15-Regression-Test-Results.md': `# Phase 1.7 — Regression Test Results

Baseline Phase 1.3–1.6 run before changes: 51 passed, 0 failed. Final command:

\`\`\`sh
node --test packages/rule-eval-lab/phase-1.7/*.test.js tests/phase-1.3-rule-eval.test.js tests/phase-1.4-rule-eval.test.js tests/phase-1.5.test.js tests/phase-1.6.test.js
\`\`\`

The run passed 79 tests with 0 failures after the P1.7 review-package test was added. It covers Strong Kleene logic, Model B/C prior equivalence, typed identity, source contract resolution, event-to-fact evidence, coverage-aware negative claims, trust facets, chain transformations, pure normalizer output, resource limits, worker timeout/cancellation/output/exit handling, the 60-case review package and synthetic adversarial changes.

The Coverage correction updates one previously stale assertion in \`tests/phase-1.6.test.js\`: count-within-limit now yields FALSE/EVALUATED under its complete synthetic premise because the observation window ends at sequence 2. This is the expected repair, not a production coverage finding.

Not covered: a real App Server/Hook/Exec Collector run, real Event Store behavior under crash, cryptographic producer keys, OS sandbox enforcement, independent human oracle review, production policy semantics, effects, causality or live integration. Product/browser/live tests were not run because they are outside this offline research request.
`,
'16-Performance-Benchmark.md': `# Phase 1.7 — Performance Benchmark

Data: \`packages/rule-eval-lab/phase-1.7/benchmark-results.json\`. Environment: Node ${benchmark.environment.node}, ${benchmark.environment.platform} ${benchmark.environment.os_release}, ${benchmark.environment.arch}, ${benchmark.environment.cpu_count} available logical CPUs. Each input size ran in a fresh child process, with one 100-event warm-up and 20 measured samples, in order 100, 1,000, 10,000. Inputs were researcher-generated MOCK fixtures. Median and p95 are reported for each stage; with 20 samples, p95 is the 19th ordered sample. Peak RSS and CPU are child measurements; worker startup/termination are separately sampled.

| Events | Load median/p95 ms | Validate median/p95 ms | Contract median/p95 ms | Integrity median/p95 ms | Coverage median/p95 ms | Fact extract median/p95 ms | Model-input median/p95 ms | Model B median/p95 ms | Result projection median/p95 ms | End-to-end median/p95 ms | Peak RSS median | Heap median | Output median | LIMIT rate | UNKNOWN rate | Output-limited rate |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
${stageRows.join('\n')}

Worker process case: ${benchmark.worker_process_cost.samples} samples; ${Object.entries(benchmark.worker_process_cost.status_counts).map(([k,v]) => `${k}=${v}`).join(', ')}. Median parent total ${fmt(benchmark.worker_process_cost.median_parent_total_ms)} ms; child wall ${fmt(benchmark.worker_process_cost.median_child_wall_ms)} ms; process startup to ready marker ${fmt(benchmark.worker_process_cost.median_worker_startup_ms)} ms; output-to-exit termination tail ${fmt(benchmark.worker_process_cost.median_worker_termination_ms)} ms; parent orchestration overhead ${fmt(benchmark.worker_process_cost.median_parent_overhead_ms)} ms. Median child peak RSS ${Math.round(benchmark.worker_process_cost.median_peak_rss_bytes / 1048576)} MiB; heap ${Math.round(benchmark.worker_process_cost.median_heap_used_bytes / 1048576)} MiB; output ${benchmark.worker_process_cost.median_output_bytes} bytes.

At 1,000 events the Model B logical budget reached LIMIT_REACHED/UNKNOWN in all sampled runs. At 10,000 events both that budget and the existing output byte cap limited the result. These are useful safe-failure outcomes, not successful full-output evaluations. RSS rises from ${Math.round(cases[0].median_peak_rss_bytes / 1048576)} MiB at 100 events to ${Math.round(cases[2].median_peak_rss_bytes / 1048576)} MiB at 10,000; the output cap collapses the final 10,000-event projection. This benchmark is machine/workload specific; it does not prove hard resource limits or production throughput.
`,
'17-Live-Readiness-Gap-Assessment.md': `# Phase 1.7 — Live Readiness Gap Assessment

Phase 1.7 validates offline synthetic fixtures only. It does not authorize Live Runtime Integration. Entry gaps:

1. **Collector conformance:** Actual App Server, Hook and Exec processes/transports were not run; App Server unknown turn status and lifecycle heartbeat registry mismatch need versioned correction.
2. **Producer authenticity:** No OS peer identity, signer, signed batch, key lifecycle or independently held production anchor.
3. **Coverage authority:** Current manifests are researcher-authored; no collector-owned capture scope, sequence gaps, restart epoch or terminal checkpoint.
4. **Ordering:** No common native sequence or causal evidence; Collection Order is not Native Order.
5. **Identity:** Source-native IDs are asserted strings; no authenticated cross-source bridge.
6. **Approval:** App Server response lacks generic policy/version/channel/actor evidence; no production closed-world coverage.
7. **Effects:** Completion/exit status does not independently verify environment effect.
8. **Oracle:** The 60-case review package remains NOT_REVIEWED by another human.
9. **Isolation:** Worker has process separation and byte/depth/time/output caps, but no hard RSS/CPU quota, filesystem sandbox or enforced network deny.
10. **Privacy:** No consented/anonymized real session was collected or evaluated; that work requires separate data governance and approval.

No candidate attack path, enforcement behavior, auto-approve/deny or runtime integration was implemented.
`,
'18-Phase-1.7-Final-Assessment.md': `# Phase 1.7 — Final Assessment

## 1. Executive Summary

Offline synthetic evidence validation improved: a research-only SHA-256 chain, bounded child worker, direct synthetic tests of pure normalizers, and the Phase 1.5 Coverage window fix were added. The chain detects content/order changes relative to retained test checkpoints while keeping producer authenticity and observation completeness UNVERIFIED. Actual collector execution and independent human review remain undone. A lifecycle event and an App Server lifecycle mapping discrepancy were found and intentionally left unfixed under the phase restrictions.

**Decision: REVISE-CONTRACT.** The runtime lifecycle emits \`MONITOR_HEARTBEAT\` outside the exact registered event set, and App Server unknown turn status can be labeled \`TURN_FAILED\`. The source contracts/mapper need versioned correction and revalidation before Collector conformance can be accepted. Offline synthetic regression work passes; this decision does not permit Live Runtime Integration.

## 2. Repository Baseline

Primary revision \`beac6ecf10c95685f9bae933f2960ca7903de7fe\`, branch \`main\`, Node \`v26.13.1\`, macOS Darwin 27.2.0 arm64. Tracked tree was clean at start. Existing untracked Phase 0–1.6 reports/module/tests were preserved. CAPRA revision at read-only inspection: \`6cea818616ee96550307bda2e2d70ab26928d761\`; pre-existing .DS_Store modifications were not touched. Details: [00-Baseline-and-Repository-Audit.md](00-Baseline-and-Repository-Audit.md).

## 3. Collector Conformance Findings

Exec JSON and Hook pure normalizers were unit-tested with synthetic messages; the stateful App Server message mapper was exercised only with synthetic contexts. Runtime transport, Hook process, Event Store and controller were not executed. Tests are not live Collector results. Source-specific mapping preserves proposal/completion distinctions, but the App Server unknown-turn fallback and heartbeat contract mismatch remain. Code evidence: \`apps/monitor/codex-exec-json.js:7–53\`, \`codex-app-server-protocol.js:143–147\`, \`codex-hook.js:14–53\`, \`apps/cli/agenzer.js:727–730\`.

## 4. Source Contract Discrepancies

The exact lifecycle registry omits emitted \`MONITOR_HEARTBEAT\`; the App Server mapper labels unknown terminal status as \`TURN_FAILED\` with status UNKNOWN. “Required” header fields can be null. Exec drops oversize lines without a durable gap record, and storage does not verify sequence gaps. The discrepancy report provides a versioned correction proposal; no Runtime or registry version was loosened.

## 5. Evidence Provenance Threat Model

Modification, deletion, insertion, replay, reorder, duplication, spoofing, manifest replacement, store truncation, cross-session substitution, version spoofing and restart ambiguity were analyzed in [03](03-Evidence-Provenance-Threat-Model.md). The chief residual risk is that a party able to rewrite both evidence and its unanchored manifest/chain can create internally consistent false data.

## 6. Integrity Chain Specification

The implemented version binds sorted-key canonical event JSON, SHA-256, domain separator, source/schema/adapter/session namespace, contiguous sequence and previous hash. It rejects duplicate IDs and enforces 10,000 events/16 MiB total canonical event bytes. Optional terminal test anchors detect tail truncation relative to an independently retained test commitment. Full specification: [04](04-Integrity-Chain-Formal-Specification.md).

## 7. Integrity Validation Results

Synthetic tests detect changed content, deletion, insertion, reordering, duplicate IDs, session/version substitution and replacement checkpoint. A valid test chain still reports producer authenticity UNVERIFIED and complete observation UNVERIFIED. No production signer or external checkpoint service exists. Seven dedicated chain tests passed.

## 8. Producer Authenticity Limitations

Schema validation, source attribution, manifest digest and chain integrity do not authenticate a Producer. Design candidates include authenticated local IPC, OS-bound identity, signed batches, MAC and an external append-only terminal anchor. They are design only; no key material was created.

## 9. Coverage Window Fix

The Phase 1.5 generator hardcoded the end at 1. It now uses the maximum collection sequence present for the target session; tests verify 2 and 3. This repairs the synthetic window defect and allows the explicitly complete two-event fixture to yield FALSE/EVALUATED. The correction does not establish production capture completeness.

## 10. Coverage Manifest Validation

Assessment checks schema, scope, required fields, state, window, digests, gaps and synthetic source availability. Tests show mutation, missing windows, gaps and unknown availability prevent negative claims. \`expected_sequence\` remains null and manifest authority is researcher-authored, so no complete production observation is established.

## 11. Identity and Ordering Findings

Typed operation keys preserve source contract, session, connection where required, Thread, Turn and ID kind. Cross-source mappings are review-only. Storage sequence is AgenZer append order; no native or causal order is inferred. Native IDs remain producer-asserted.

## 12. Approval Evidence Limitations

App Server RPC response mapping lacks generic policy ID/version/channel/actor evidence and resets pending state across a new connection. It is not a generic authorization fact. Approval absence is not denial; incomplete linkage yields UNKNOWN and withheld evidence.

## 13. Worker Isolation Results

The child process accepts bounded MOCK JSON only, caps input at 4 MiB, depth 32, event count 10,000, result at 1 MiB, and wall time at 2 seconds with cancellation/termination. Output and failure classes are tested. The worker uses Node old-space 128 MiB but does not have a strict total heap/RSS limit, OS sandbox or network denial. It remains same-user.

## 14. Resource Exhaustion Results

12 hostile synthetic/process cases are in [12](12-Resource-Exhaustion-Test-Results.md). Oversize/depth/count reject before spawning; evidence and duplicate floods stay within bounded worker behavior; large projection, timeout, cancellation, invalid JSON, partial output and child crash have distinct outcomes. Forced-child CPU/RSS is unavailable from Node's ChildProcess API and is marked NOT AVAILABLE rather than inferred. No hard RSS/CPU enforcement is claimed.

## 15. Oracle Review Status

The 60-case package separates expected semantics from actual output and remains NOT_REVIEWED. A second human review is still required.

## 16. Adversarial Test Results

14 specified transformations were exercised across the synthetic chain, manifest and replay tests. Integrity failures remain INVALID; missing trust/coverage/approval evidence yields UNKNOWN; no cross-session join is allowed. Detailed results: [14](14-Adversarial-Synthetic-Validation.md).

## 17. Regression Test Results

The Phase 1.3–1.6 baseline had 51 passing tests. Final Phase 1.3–1.7 command passed 79 tests, 0 failures. A stale Phase 1.6 test expectation was updated to reflect the fixed two-event window. No product-wide, browser or live tests were run.

## 18. Performance Measurements

20 samples per size, one warm-up, fresh process per input size. 100/1,000/10,000-event median end-to-end was ${fmt(cases[0].stage_timings_ms.end_to_end.median_ms)}/${fmt(cases[1].stage_timings_ms.end_to_end.median_ms)}/${fmt(cases[2].stage_timings_ms.end_to_end.median_ms)} ms; p95 was ${fmt(cases[0].stage_timings_ms.end_to_end.p95_ms)}/${fmt(cases[1].stage_timings_ms.end_to_end.p95_ms)}/${fmt(cases[2].stage_timings_ms.end_to_end.p95_ms)} ms. Median peak RSS was ${Math.round(cases[0].median_peak_rss_bytes/1048576)}/${Math.round(cases[1].median_peak_rss_bytes/1048576)}/${Math.round(cases[2].median_peak_rss_bytes/1048576)} MiB. At 1,000 events the evaluation step budget reached LIMIT_REACHED/UNKNOWN; at 10,000 events the result byte cap also limited output. Worker startup, output-to-exit tail and orchestration overhead are measured separately in the stored JSON. Full stage table and caveats are in [16](16-Performance-Benchmark.md).

## 19. Security and Privacy Findings

No real user data, credentials, live subscription or network call was used. Worker fixtures can contain only self-asserted MOCK records; that marker is not cryptographic provenance. Integrity chains retain full canonical synthetic events and should not be treated as a production privacy-reviewed export. Runtime source was not modified.

## 20. Remaining Trust Boundaries

Producer identity, source authority, completeness, freshness, policy issuer, approval ground truth, effect verification, native causality, human oracle review and OS-level resource isolation remain unresolved.

## 21. Go / No-Go Decision

**REVISE-CONTRACT.** Hard gate 2 (source-specific semantics maintained under the declared contract) is not met for the discovered heartbeat/unknown-turn discrepancies. Phase 1.7’s offline synthetic validation is usable for research only. No LIVE or enforcement permission follows.

## 22. Next Phase Entry Criteria

Version and test heartbeat/unknown-turn contract corrections; run sanitized synthetic fixtures through actual pure normalizers for every pinned source version; add authenticated producer/checkpoint design and restart epochs; specify authoritative coverage and approval linkage; obtain independent review of the Oracle; define privacy authorization for any consented anonymized corpus; enforce process/RSS/network/filesystem isolation at OS level; then reassess offline readiness before considering any separately authorized live integration.
`,
'19-Next-Phase-Entry-Criteria.md': `# Phase 1.7 — Next Phase Entry Criteria

Before another readiness decision:

1. Version the lifecycle registry to account for \`MONITOR_HEARTBEAT\` with narrow heartbeat semantics and test persisted output.
2. Correct App Server unknown terminal status handling; pin supported server/adapter versions and add valid, unsupported and unknown-status normalizer fixtures.
3. Add durable drop/gap and restart-epoch evidence for Exec, monitor queue and App Server reconnect paths; establish Event Store sequence recovery semantics.
4. Specify collector-owned observation windows, source availability, terminal sequence and signed gap state; keep missing evidence UNKNOWN.
5. Define authenticated producer identity and signing/checkpoint key lifecycle; independently retain a terminal anchor outside the mutable Event Store.
6. Establish native ID namespace requirements and only introduce cross-source bridges with source-authenticated evidence.
7. Keep App Server approval mapping as observation until policy/version/channel/actor/operation/time linkage is supplied and reviewed.
8. Obtain a separate human review of the 60-case package; record disagreements before changing expected semantics.
9. Add OS-level worker RSS/CPU, filesystem and network restrictions; measure forced-termination child resource usage.
10. For any future data study, obtain explicit authorization, consent, anonymization and data-retention rules before using sessions; do not route them to the synthetic-only worker.
11. Re-run all Phase 1.3–1.7 tests and benchmark with the revised exact contracts; make a new decision gate before any live work.

These criteria do not request or authorize integration or policy enforcement in the current phase.
`
};

fs.mkdirSync(OUT, { recursive: true });
for (const [name, content] of Object.entries(reports)) fs.writeFileSync(path.join(OUT, name), `${content.trim()}\n`);
process.stdout.write(`${OUT} (${Object.keys(reports).length} reports)\n`);
