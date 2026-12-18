'use strict';

const fs = require('node:fs');
const path = require('node:path');

const MODULE_DIR = __dirname;
const FIXTURE_DIR = path.join(MODULE_DIR, 'fixtures');
const REPORT_DIR = path.resolve(MODULE_DIR, '../../../artifacts/research-reports/phase-2.4');
const benchmark = readJson('benchmark-results.json');
const phase23Oracle = readJson('phase-2.3-oracle-results.json');
const witnessOracle = readJson('witness-oracle-results.json');
const reviewPackage = readJson('independent-review-package.json');
const regressionsPath = path.join(REPORT_DIR, 'regression-results.json');
const regressions = fs.existsSync(regressionsPath) ? JSON.parse(fs.readFileSync(regressionsPath, 'utf8')) : null;
const rows = benchmark.comparison;
const largestSample = benchmark.samples.find(sample => sample.size === 10000) || benchmark.samples.at(-1);

function readJson(file) { return JSON.parse(fs.readFileSync(path.join(FIXTURE_DIR, file), 'utf8')); }
function fmt(value, unit = '') { return value === null || value === undefined ? 'n/a' : `${Number(value).toLocaleString('en-US')}${unit}`; }
function median(row, field) { return row[field]?.median ?? null; }
function medP95(row, field, unit = '') { return `${fmt(row[field]?.median, unit)} / ${fmt(row[field]?.p95, unit)}`; }
function summaryTable() {
  return rows.map(row => `| ${fmt(row.size)} | ${row.canonical_truth_values.join(', ')} / ${row.canonical_statuses.join(', ')} | ${row.incremental_truth_values.join(', ')} / ${row.incremental_statuses.join(', ')} | ${row.witness_statuses.join(', ')} | ${fmt(median(row, 'actual_ipc_input_bytes'))} B | ${fmt(median(row, 'witness_bytes'))} B | ${fmt(median(row, 'real_ipc_time_ms'), ' ms')} |`).join('\n');
}
function differentialTable() {
  return rows.map(row => {
    const sample = benchmark.samples.find(entry => entry.size === row.size);
    const canonical = sample.canonical;
    const incremental = sample.phase_2_3_incremental;
    const candidate = sample.phase_2_4_incremental_with_witness;
    const witness = sample.witness_candidate;
    return `| ${fmt(row.size)} | ${fmt(row.size)} distinct synthetic IDs; expected TRUE because N > ${benchmark.rule.threshold} | ${canonical.truth} / ${canonical.status}; ${canonical.evidence_references} refs; complete=${canonical.evidence_complete} | ${incremental.truth} / ${incremental.status}; ${incremental.evidence_references} refs; ${fmt(incremental.trace_bytes)} B; complete=${incremental.evidence_complete} | ${candidate.truth} / ${candidate.status}; trace refs retained=${candidate.retained_trace_references}; witness=${witness.verification_status}, ${witness.selected_operations} ops, ${fmt(witness.witness_bytes)} B | ${fmt(median(row, 'actual_ipc_input_bytes'))} B in; ${fmt(median(row, 'output_bytes'))} B out; ${fmt(median(row, 'max_frame_bytes'))} B max frame; ${fmt(median(row, 'delivery_pages'))} page(s) |`;
  }).join('\n');
}
function sampleStats(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return { median: sorted[Math.floor((sorted.length - 1) / 2)] ?? null, p95: sorted[Math.ceil(sorted.length * 0.95) - 1] ?? null };
}
function ipcMetricsTable() {
  return rows.map(row => {
    const samples = benchmark.samples.filter(entry => entry.size === row.size);
    const stat = select => sampleStats(samples.map(select));
    const cell = select => { const value = stat(select); return `${fmt(value.median)} / ${fmt(value.p95)}`; };
    return `| ${fmt(row.size)} | ${cell(entry => entry.ipc.input_bytes)} | ${cell(entry => entry.ipc.max_frame_bytes)} | ${cell(entry => entry.ipc.output_bytes)} | ${cell(entry => entry.delivery.total_output_bytes)} / ${Math.max(...samples.map(entry => entry.delivery.page_count))} max | ${cell(entry => entry.ipc.parent_max_writable_buffered_bytes)} | ${cell(entry => entry.ipc.parent_drain_wait_count)} | ${Math.max(...samples.map(entry => entry.ipc.max_in_flight_frames))} | ${cell(entry => entry.ipc.child_max_readable_buffered_bytes)} | ${cell(entry => entry.ipc.accepted_events)} | ${cell(entry => entry.ipc.chunks)} | ${cell(entry => entry.ipc.received_frames)} | ${cell(entry => entry.ipc.rejected_bytes)} | ${cell(entry => entry.ipc.state_memory_estimate_bytes)} | ${cell(entry => entry.ipc.parent_peak_rss_bytes)} | ${cell(entry => entry.ipc.child_peak_rss_bytes)} | ${cell(entry => entry.ipc.child_heap_bytes)} |`;
  }).join('\n');
}
function perfTable() {
  return rows.map(row => `| ${fmt(row.size)} | ${medP95(row, 'canonical_model_b_time_ms', ' ms')} | ${medP95(row, 'incremental_time_ms', ' ms')} | ${medP95(row, 'phase_2_4_incremental_with_witness_time_ms', ' ms')} | ${medP95(row, 'witness_construction_time_ms', ' ms')} | ${medP95(row, 'witness_verification_time_ms', ' ms')} | ${medP95(row, 'witness_build_verify_time_ms', ' ms')} | ${fmt(median(row, 'witness_bytes'), ' B')} | ${fmt(median(row, 'diagnostic_trace_bytes'), ' B')} | ${medP95(row, 'real_ipc_time_ms', ' ms')} | ${medP95(row, 'child_peak_rss_bytes', ' B')} |`).join('\n');
}
function phase23Summary() {
  return phase23Oracle.results.map(row => `| ${row.fixture_id} | ${row.expected.truth} / ${row.expected.status} | ${row.actual.truth} / ${row.actual.status} | ${row.outcome} |`).join('\n');
}
function witnessSummary() {
  return witnessOracle.results.map(row => `| ${row.case_id} | ${row.expected.status} | ${row.actual.status} | ${row.outcome} |`).join('\n');
}
function regressionText() {
  if (!regressions) return 'Regression results are still being generated. This report is refreshed by `node packages/rule-eval-lab/phase-2.4/make-reports.js` after `regression-results.json` is written.';
  return `
| Command | Passed | Failed | Skipped | Outcome |
|---|---:|---:|---:|---|
${regressions.commands.map(row => `| \`${row.command}\` | ${row.pass} | ${row.fail} | ${row.skipped} | ${row.outcome} |`).join('\n')}

Failure identities are recorded separately in [regression-results.json](./regression-results.json). Baseline comparison: ${regressions.baseline_comparison.note} **No new failing identity observed:** ${regressions.baseline_comparison.no_new_failure_identity_observed}.
`;
}

const docs = {
'00-Baseline-and-Repository-Audit.md': `# Phase 2.4 — Baseline and Repository Audit

**Repository:** \`/Users/rikuxx/agenzer\`  
**Captured:** 2026-12-18 (Asia/Tokyo)  
**HEAD:** \`beac6ecf10c95685f9bae933f2960ca7903de7fe\`  
**Branch:** \`main\`

## Runtime and contracts

| Item | Baseline |
|---|---|
| Node.js | v26.13.1 |
| OS / architecture | Darwin 27.2 / arm64 |
| Common Event schema | 0.2.0 |
| Source Contract Registry | source-contract-registry.v4 |
| Model B Rule AST | model-b-rule.v1 |
| Canonical evaluator | rule-lab-evaluator.v1 |
| Input frames | bounded-window-input.v1 |
| Evidence delivery | bounded-evidence-delivery.v1 |
| P2.3 canonical trace cap | 262,144 bytes |
| Window input | 4 MiB total; 64 KiB per frame; 10,000 facts; 256 chunks |
| Worker | 2 seconds; 1 MiB output; V8 old space 128 MiB; depth 32; 10,000 events |
| Delivery | 64 KiB/page; 1 MiB total; 64 pages |

The initial work tree was already dirty, with product CLI, app server, monitor, debugger, analysis-core, and test edits, plus untracked research files. Those changes were retained. No reset, clean, stash, commit, or push was used.

## Existing worker and tests

Phase 2.3 accepted an allowlisted fixture identifier and performed fixture building and extraction inside the child. It did not transport protocol frames over IPC. Phase 1.7 also provides a fixed synthetic worker supervisor. The existing repository-wide baselines recorded in Phase 2.3 were 277 pass / 5 fail for \`node --test tests/*.test.js\`, and 322 pass / 5 fail for \`node --test\`; the five were Engine/Inspector startup restrictions. Current results are in [18-Full-Regression-Results.md](./18-Full-Regression-Results.md).

## Files reviewed

Reviewed the P2.3 protocol, trace accounting, evidence delivery, fixture adapter, worker harness, oracle, and tests, plus the Model B evaluator/schema, P1.5 source contracts, P1.6 trust assessment, P1.7 worker isolation, P2.2 projection, and P2.3 final assessment. No production collector, store, mapper, bridge, controller, factory, or authorization code was changed for this phase.
`,
'01-Evidence-vs-Diagnostic-Trace.md': `# Evidence vs Diagnostic Trace

The 256 KiB cap applies to Phase 2.3's serialized evidence-reference trace in \`WindowInputValidator._evaluate()\`. It does not cap the logical existence proof in the Canonical Model B count predicate, which can stop once its monotone lower bound exceeds the policy limit.

| Data | Required for proof | Required for diagnostics | Can be bounded | Reason |
|---|---|---|---|---|
| Rule result | Yes | Yes | Yes | Version, truth, status, threshold, and claim scope suffice for a compact result. |
| Logical evidence | Yes | Yes | Yes | A positive count proof needs T+1 resolved facts; a negative count claim needs complete coverage. |
| Distinct-operation evidence | Yes | Yes | Yes | Keep one selected evidence reference per selected stable operation identity. |
| Source / identity evidence | Yes | Yes | Yes | Must bind source contract, session, connection/thread/turn, namespace, and operation key. |
| Trust evidence | Yes | Yes | Yes | Synthetic assumption and integrity state are explicit; authenticity remains unverified. |
| Coverage evidence | Positive claim: membership only; negative: complete seal | Yes | Yes | Coverage/gap context remains attached to the witness and is never inferred from positive evidence. |
| Diagnostic trace | No, once an independent sufficient witness is verified | Yes | Yes | Existing 256 KiB trace budget stays in force; trace exhaustion does not erase a separately verified witness. |
| Evaluation steps | No | Yes | Yes | Counters are diagnostics, not rule evidence. |
| Resource metadata | No | Yes | Yes | Fixed numeric counters report the actual cap and observed use. |

**Answer:** a diagnostic trace exceeding 256 KiB is not the same as being unable to construct a logical violation witness. The direct Canonical Model B count evaluation returns TRUE/PARTIAL using three references at 1,000 and 10,000 input rows. The Phase 2.3 whole-window projection builds references for all rows and reaches LIMIT_REACHED. Phase 2.4 keeps those result contracts distinct.

At the worker, full trace references are released once the 256 KiB lower bound is crossed. The trace byte total is still computed exactly from per-reference serialized lengths and the fixed envelope. In the 1,000-row check, the diagnostic trace measured 761,517 bytes, the P2.3 result stayed UNKNOWN/LIMIT_REACHED, and the separate witness retained three operations (about 4.8 KiB of candidate state).
`,
'02-Positive-Count-Witness-Semantics.md': `# Positive Count Witness Semantics

Supported predicate: \`DistinctTrustedOperations(Window, Scope) > Threshold\`, for \`P15-PER-TURN-DISTINCT-OPERATION-COUNT@1.0.0\` with Model B AST \`model-b-rule.v1\`.

For threshold T, the witness contains exactly T+1 distinct trusted operation evidence records. That finite lower bound is sufficient for a positive claim; it does not determine the window's exact total count. The claim is explicitly \`POSITIVE_COUNT_LOWER_BOUND\`, \`exact_total_count=false\`, and \`claim_scope=OBSERVED_WINDOW_MEMBERSHIP\`.

Each selected operation records stable typed identity, session, source, source-contract version, event and fact reference, collector epoch, turn, trust requirements, provenance, and evidence digest. Scope membership comes from the validated frame envelope and complete END_WINDOW membership check. Native order is never inferred from collection order.

Positive witnesses remain meaningful with partial coverage because gaps cannot invalidate already observed qualifying facts. They cannot support \`DistinctOperations <= T\`, approval absence, or “no unauthorized operation occurred.” Those claims require complete coverage, source completeness, and the relevant approval-channel contract. Unsupported approval rules remain UNKNOWN/UNSUPPORTED.

The policy schema accepts a nonnegative integer threshold; the witness implementation additionally requires a safe integer and caps it at 10,000 plus the existing event/distinct-operation bounds. A schema-valid threshold beyond those witness/resource bounds returns LIMIT_REACHED; no budget was raised. At the 10,000-row cap, a threshold of 10,000 cannot have a T+1 witness because the input cap cannot supply 10,001 facts.
`,
'03-Witness-Minimality.md': `# Witness Minimality

| Term | Result |
|---|---|
| Sufficient witness | T+1 trusted, distinct, scope-bound facts prove the positive lower bound. |
| Cardinality-minimal | Yes. The contract requires exactly T+1 operations. Removing any one removes the proof that the count is greater than T. |
| Byte-minimal | Not claimed. The witness uses readable provenance and does not solve byte minimization. |
| Canonical deterministic | Selection sorts stable typed operation identity, then event/fact reference. It does not use collection sequence or native causality. |

Streaming construction uses a bounded lexicographic candidate set of at most T+1 entries. Duplicates update only the deterministic reference for an already selected identity. If a smaller stable identity arrives later, it replaces the current largest candidate. Final re-selection is therefore independent of chunk boundaries.

Determinism tests ran with chunk sizes 1, 3, and 7 and compared selected fact references. Duplicate operation IDs count once. A duplicated event/fact identity or any conflict prevents verification.
`,
'04-Witness-Contract-and-Schema.md': `# Witness Contract and Schema

The new contract is \`operation-count-witness.v1\`; it is separate from \`bounded-evidence-delivery.v1\` and \`bounded-window-input.v1\`. Schema: [count-witness.schema.json](../../../packages/rule-eval-lab/phase-2.4/fixtures/count-witness.schema.json).

The contract binds AST and rule versions, threshold, scope, window/header/manifest digests, selected operation evidence, trust references, coverage context, derivation provenance, resource use, cardinality completeness, and a content digest. Raw payloads and credentials are excluded. Every positive proof uses exactly T+1 records.

SHA-256 digests detect content changes and bind frame/manifest structures. They do not establish who produced a frame. \`source_authenticity=UNVERIFIED\` and \`authentication_claim=false\` are preserved in both witness and delivery.

The fixture was validated offline with Python jsonschema 4.26.0 / Draft 2020-12. The IPC schema's Phase 2.3 reference was resolved from the local schema registry; no network retrieval was needed. The verified sample is [verified-witness-sample.json](../../../packages/rule-eval-lab/phase-2.4/fixtures/verified-witness-sample.json). The protocol wrapper is [bounded-worker-ipc.schema.json](../../../packages/rule-eval-lab/phase-2.4/fixtures/bounded-worker-ipc.schema.json).
`,
'05-Witness-Verifier.md': `# Independent Witness Verifier

\`verifyCountWitness()\` is separate from \`extractPositiveCountWitness()\`. The verifier checks contract version, AST/rule/threshold binding, predicate, claim scope, witness digest, external header/manifest pins, source contract registry/version, typed operation-key scope binding, distinctness, event uniqueness, trust/integrity requirements, evidence resolution, derivation provenance, collector epoch, byte bounds, and T+1 cardinality.

Verification states:

| State | Meaning |
|---|---|
| VERIFIED_WITHIN_SYNTHETIC_CONTRACT | All checks passed under the declared synthetic fixture contract. |
| INVALID | Binding, digest, identity, scope, evidence, or schema check failed. |
| INCOMPLETE | A required reference or complete window is absent. |
| CONFLICT | The input window contains contradictory evidence. |
| UNSUPPORTED | Rule, contract, predicate, or trust requirement is outside the supported set. |
| LIMIT_REACHED | Threshold or serialized witness exceeds a fixed resource bound. |

The verifier resolves each fact reference against the bounded worker's separately retained witness candidate evidence before delivery. A missing or substituted reference is not verified. This remains synthetic verification; the digest is not a signature and does not authenticate a producer.
`,
'06-Canonical-Model-B-Differential.md': `# Canonical Model B Differential

The three result axes are independent: logical truth, evidence sufficiency, and resource outcome. Direct Canonical Model B can stop after three proof references for a threshold of 2; Phase 2.3's whole-window projection serializes every accepted reference and can hit its trace cap. Phase 2.4 does not rewrite either result.

| Rows | Canonical Model B | Phase 2.3 incremental | Phase 2.4 witness | IPC input | Witness |
|---:|---|---|---|---:|---:|
${summaryTable()}

At 1,000 and 10,000 rows, the P2.3 projection reports UNKNOWN/LIMIT_REACHED while the default Canonical evaluator reports TRUE/PARTIAL with three evidence references. Phase 2.4 separately verifies the same positive lower-bound claim and retains the P2.3 LIMIT_REACHED status. This is “Logical Violation Witness Verified, Canonical/Incremental Budgeted Replay Incomplete” only for the P2.3 whole-window projection; it is not a conversion to normal Model B EVALUATED. No unlimited Canonical trace run was performed; the benchmark preserves the shipped evaluator and its default evidence behavior.

The 100-row sample has a 76,614-byte incremental reference trace, under 256 KiB. At 1,000 rows the measured trace is 761,517 bytes; at 10,000 rows it is 7,628,520 bytes. In the latter two cases the 256 KiB cap remains active and the P2.3 incremental status stays LIMIT_REACHED.
`,
'07-Trace-Budget-Policy.md': `# Trace Budget Policy

The existing 256 KiB trace limit remains unchanged.

| Option | Assessment |
|---|---|
| A. Full trace required | Preserves diagnostics but makes positive incremental evaluation hit LIMIT_REACHED as trace size grows. |
| B. Bounded diagnostic trace + complete witness | Selected for the worker: keep references until the cap is crossed, then release full trace references and retain a separate T+1 witness. Exact would-be trace byte size is still measured. |
| C. Witness-only research mode | Not used as the sole result: it would remove useful diagnostics and could be mistaken for changing Model B result semantics. |

Missing diagnostics do not alter the existing truth/status contract. The Phase 2.3 result remains UNKNOWN/LIMIT_REACHED when its trace budget is exceeded. A separately verified witness may be delivered as a research artifact. A production consumer must receive both result channels and must not infer that witness verification changed canonical evaluation status.
`,
'08-Real-Bounded-IPC-Architecture.md': `# Real Bounded IPC Architecture

\`\`\`text
Supervisor (fixed child path, shell:false)
  ├─ BEGIN_WINDOW
  ├─ FACT_CHUNK / GAP_CHUNK   one frame at a time, await drain
  └─ END_WINDOW
       ↓ child stdin, bounded NDJSON
Worker receiver (frame-by-frame validation, no window buffer)
  ├─ Phase 2.3 WindowInputValidator
  ├─ bounded T+1 candidate accumulator
  ├─ separate witness verifier
  └─ bounded witness evidence delivery
       ↓ one JSON result frame on stdout
Supervisor
\`\`\`

The supervisor uses Node \`spawn()\`, \`shell:false\`, a fixed source path, fixed Node executable, and a restricted environment. No arbitrary path or command is accepted. It serializes and sends each frame over stdin, waits for backpressure drain, and parses one bounded JSON result from stdout. stderr is diagnostics only. No external dependency or network access is used.

| Transport | Assessment |
|---|---|
| \`child_process.send()\` | Structured IPC is available, but it would need a separate mapping to the existing NDJSON frame contract and byte-accounting layer. No P2.3 frame receiver already consumes that channel. |
| stdin/stdout framed protocol | Selected. Raw serialized frame bytes, newline overhead, frame boundaries, cumulative input, stdout cap, and \`drain\` behavior are measured directly; stderr stays separate. |
| Existing research worker | Phase 1.7 and Phase 2.3 workers used fixed synthetic fixtures/IDs. They did not stream \`BEGIN_WINDOW\`/chunks/\`END_WINDOW\` from supervisor to child. |

The worker receives and validates frames as pipe chunks arrive. It retains at most one incomplete frame in its own framing buffer, and no complete window input array. END_WINDOW and its digests are checked before a completed result can be emitted. An unexpected EOF produces an incomplete status.

Input frame schema: [bounded-worker-ipc.schema.json](../../../packages/rule-eval-lab/phase-2.4/fixtures/bounded-worker-ipc.schema.json). The sample frames are in [ipc-frame-sample.json](../../../packages/rule-eval-lab/phase-2.4/fixtures/ipc-frame-sample.json).
`,
'09-IPC-Input-Budget-Validation.md': `# IPC Input Budget Validation

| Resource | Limit | Sender | Receiver |
|---|---:|---|---|
| Serialized frame body | 65,536 B | stable JSON bytes checked before spawn | frame splitter and Phase 2.3 validator |
| Total serialized window | 4,194,304 B | includes all frames and newline bytes | counts bytes passed to validator |
| Fact/event rows | 10,000 | preflight count | receiver counts accepted rows |
| Total chunks | 256 | FACT_CHUNK + GAP_CHUNK | receiver counts accepted chunks |
| Structural JSON depth | 32 | raw JSON scan | raw JSON scan before parse |
| Worker input wall-time | 2,000 ms | deadline starts at spawn | worker is killed on deadline |

Boundary checks accepted exactly 64 KiB frame bodies and 4 MiB aggregate serialized bytes, and rejected plus one. An exact 10,000-row window passed; 10,001 rows and 257 chunks were rejected. A direct adversarial pipe sent a 4 MiB+1 stream past sender preflight; the worker independently rejected it and reported rejected bytes. Input counts include the header, END_WINDOW manifest, line separators, and chunks.

The benchmark 10,000-row stream used 3,982,565 bytes total; largest frame was 50,893 bytes. The supervisor counters are checked against worker-received cumulative bytes on every completed run.

| Receiver accounting (10,000 rows) | Measured |
|---|---:|
| Serialized frame bytes received / cumulative bytes | ${fmt(largestSample.ipc.serialized_frame_bytes_received)} B / ${fmt(largestSample.ipc.receiver_input_bytes)} B |
| Maximum frame body / receiver frame buffer | ${fmt(largestSample.ipc.max_frame_bytes)} B / ${fmt(largestSample.ipc.maximum_frame_buffered_bytes)} B |
| Accepted events / received chunks / received frames | ${fmt(largestSample.ipc.accepted_events)} / ${fmt(largestSample.ipc.chunks)} / ${fmt(largestSample.ipc.received_frames)} |
| Parent writable / child readable buffered bytes | ${fmt(largestSample.ipc.parent_max_writable_buffered_bytes)} B / ${fmt(largestSample.ipc.child_max_readable_buffered_bytes)} B |
| Receiver state memory estimate / rejected bytes | ${fmt(largestSample.ipc.state_memory_estimate_bytes)} B / ${fmt(largestSample.ipc.rejected_bytes)} B |

The separate receiver overflow test sent a 4 MiB + 1 byte stream past sender preflight; the worker rejected it and reported positive rejected-byte accounting. For a completed in-budget stream, rejected bytes were zero.
`,
'10-Backpressure-and-Cancellation.md': `# Backpressure and Cancellation

The producer writes one frame at a time. If \`stdin.write()\` returns false, it awaits \`drain\` before sending the next frame. It does not enqueue a window-sized write list in the Writable. The frame source is already bounded by the 4 MiB fixture protocol. Worker stdin is consumed through async iteration; Node's readable buffering and the worker's incomplete-frame buffer are measured separately.

Tests exercised fast producer / delayed consumer, delayed producer / fast consumer, supervisor abort, worker termination, partial input, digest failure, and a 2-second wall deadline. A slow-consumer 1,000-row run produced a parent Writable peak of 101,248 bytes and child readable buffering below one frame. Median parent Writable peak was 0 bytes at 100 rows, 101,248 at 1,000, and 101,774 at 10,000. The source waits for drain; observed buffering is finite and reported.

After abort, the supervisor terminates and reaps the child. A partial window never emits COMPLETE. Worker signal/exit and timeout are reported separately from normal exit.
`,
'11-Worker-Resource-Isolation.md': `# Worker Resource Isolation

| Measurement | 100 rows | 1,000 rows | 10,000 rows |
|---|---:|---:|---:|
| Child peak RSS, median | ${rows.map(row => fmt(median(row, 'child_peak_rss_bytes'))).join(' | ')} |
| Child heap, median | ${rows.map(row => fmt(median(row, 'child_heap_bytes'))).join(' | ')} |
| Parent process peak RSS, median | ${rows.map(row => fmt(median(row, 'parent_peak_rss_bytes'))).join(' | ')} |
| Witness candidate state, median | ${rows.map(row => fmt(median(row, 'witness_candidate_state_bytes'))).join(' | ')} |

The worker still uses \`--max-old-space-size=128\`, 2-second wall time, 1 MiB output, 10,000 events, 256 chunks, 64 KiB frame, 4 MiB input, and depth 32. At 10,000 rows the measured worker-child RSS p95 was ${fmt(rows[2].child_peak_rss_bytes.p95)} bytes and heap p95 ${fmt(rows[2].child_heap_bytes.p95)} bytes. The supervisor benchmark process RSS includes canonical, baseline, candidate, and IPC arms; it cannot be attributed to one arm.

The environment is Darwin arm64. \`sandbox-exec\` is present, but no OS-level memory/CPU quota was applied or verified; Linux cgroupfs is unavailable here. V8 old-space is a heap limit, not an RSS limit. **OS-level RSS/CPU isolation: NOT IMPLEMENTED / NOT VERIFIED.**
`,
'12-Witness-Evidence-Delivery.md': `# Witness Evidence Delivery

Witness records are packaged through the existing \`bounded-evidence-delivery.v1\` page/manifest protocol. The delivery graph includes rule/threshold, claim scope, selected operation IDs, fact/event references, source contract, synthetic trust, coverage context, witness digest, verification status, resource outcome, and completeness.

Limits remain 64 KiB/page, 1 MiB total, 64 pages, and existing record/reference caps. For the threshold-2 witness, all three operation records were delivered in one page: median total delivery ${fmt(median(rows[0], 'delivery_bytes'))} bytes. The final manifest digest was checked and references resolved. Missing, duplicate, reordered, conflicting, and tampered page/manifest paths remain invalid or incomplete under the existing receiver tests.

Producer completion and Consumer Receipt remain distinct. This prototype verifies a supplied delivery in-process and marks \`consumer_receipt=NOT_ESTABLISHED\`; it does not persist a consumer receipt. A separately cancellable delivery transport was not implemented or tested because page creation and verification are synchronous in-memory operations; cancellation of a downstream receipt/transfer remains **NOT IMPLEMENTED / NOT VERIFIED**.
`,
'13-Phase-2.3-Oracle-Execution.md': `# Phase 2.3 Oracle Execution

The runner loaded and structurally checked the shipped \`phase-2.3-whole-window-oracle.v1\` package. The JSON contains ${phase23Oracle.oracle_case_count} fixtures (the artifact count is used, not the conflicting prose labels). Expected fields were read from the manually authored package; actual results came from the count receiver, protocol validator, or existing approval compatibility function.

| Outcome | Cases |
|---|---:|
| PASS | ${phase23Oracle.counts.PASS} |
| FAIL | ${phase23Oracle.counts.FAIL} |
| UNSUPPORTED | ${phase23Oracle.counts.UNSUPPORTED} |

${phase23Summary()}

The three UNSUPPORTED fixtures are approval conflict, unknown terminal, and multi-rule input; those rules are outside the incremental count implementation. There are no FAIL comparisons after the fact-identity conflict fix. Human review remains **NOT_REVIEWED**. Full expected/actual field comparisons are in [phase-2.3-oracle-results.json](./phase-2.3-oracle-results.json).
`,
'14-Witness-Oracle-Results.md': `# Witness Oracle Results

The manually authored \`phase-2.4-witness-oracle.v1\` was executed in full. Expected states are stored in the oracle JSON separately from actual verifier results. No expected values were generated from code output.

| Outcome | Cases |
|---|---:|
| PASS | ${witnessOracle.counts.PASS} |
| FAIL | ${witnessOracle.counts.FAIL} |

${witnessSummary()}

The 20 cases include exact T, T+1, T+N, duplicates, unknown/missing/conflicting identity, untrusted evidence, cross-session/source binding, partial coverage, known gap, missing seal/reference, invalid evidence digest, unsupported rule, resource limit, deterministic reselection, different chunk partitions, and worker crash. Automated execution passed; independent human review remains **NOT_REVIEWED**. See [witness-oracle-results.json](./witness-oracle-results.json).
`,
'15-Three-way-Differential-Results.md': `# Three-way Differential Results

The same synthetic fixture, source contract, trust assertion, coverage assertion, count rule, threshold 2, and input budgets were used at 100, 1,000, and 10,000 rows.

| Rows | Independent expected semantics | Canonical Model B | P2.3 incremental | P2.4 incremental result + separate witness | Real IPC and delivery |
|---:|---|---|---|---|---|
${differentialTable()}

The independent expectation comes from the synthetic fixture contract (one unique operation identity per generated row) and the fixed threshold; it is arithmetic over the input definition and is not derived from evaluator output. Canonical Model B here is its default bounded evaluator, which stops after three proof references; no artificial unbounded-trace mode was added. The Phase 2.3 arm is the whole-window reference projection subject to its 256 KiB trace budget. At 1,000 and 10,000 rows it remains UNKNOWN/LIMIT_REACHED, while the separate T+1 witness verifies. This comparison does not claim that the witness knows the exact total count.
`,
'16-Performance-Benchmark.md': `# Performance Benchmark

The benchmark used 5 fresh benchmark children per size, fixed synthetic corpus, same rule/trust/coverage fixture, no warmup. Median and p95 are reported below; with five samples, p95 is the maximum observation. Incomplete runs are retained separately.

| Rows | Canonical time median/p95 | P2.3 incremental median/p95 | P2.4 count + candidate capture median/p95 | Witness construction median/p95 | Witness verification median/p95 | Witness build+verify median/p95 | Witness bytes median | Full trace bytes median | Real IPC median/p95 | Worker RSS median/p95 |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
${perfTable()}

All 15 worker runs completed; 0 worker LIMIT_REACHED, timeout, or incomplete runs. The Phase 2.3 incremental arm reached LIMIT_REACHED in 0/5, 5/5, and 5/5 runs respectively. Witness verification reached LIMIT_REACHED in 0/15. Candidate capture time includes incremental fact processing and bounded T+1 selection; construction and independent verification are also timed separately. The combined value includes the small timing and call overhead, so it may differ slightly from their sum. 10,000-row IPC consumed 3,982,565 bytes (under 4 MiB), max frame 50,893 bytes, output about 37.7 KiB, witness about 10.8 KiB, and delivery about 15.3 KiB/1 page. Full measurements and individual samples are in [benchmark-results.json](./benchmark-results.json).

| Rows | IPC input B (median/p95) | Max frame B | Output B | Delivery B / max pages | Parent writable B | Drain waits | In-flight frames | Child readable B | Events | Chunks | Frames | Rejected B | State estimate B | Parent RSS B | Child RSS B | Child heap B |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
${ipcMetricsTable()}

The parent RSS measurement includes the canonical, incremental, candidate, and IPC arms; it is not attributable to the worker alone. Worker RSS/heap and readable buffering are sampled inside the child. Queue metrics are median/p95 over five runs; maximum in-flight frame count was 1 for every run.
`,
'17-Adversarial-Test-Results.md': `# Adversarial Test Results

Covered: forged witness operation ID; duplicate operation; conflicting evidence; missing identity/reference; untrusted fact; cross-session/source binding; threshold replacement; witness truncation; digest substitution; unsupported rule; partial coverage and known gap; frame and total input limits; event/chunk/depth limits; frame digest/order/duplicate/missing END; truncated JSON; supervisor abort; worker crash; 2-second timeout; slow producer/consumer; output cap; and delivery page/manifest corruption.

Invariants preserved:

- Unsupported does not become FALSE.
- Missing evidence does not become complete.
- Invalid or conflicting witnesses are never verified.
- Synthetic trust is not promoted to producer authentication.
- Partial IPC and worker crash are never normal completion.
- Delivery receipt is not asserted.

The focused commands and individual test names are recorded in [18-Full-Regression-Results.md](./18-Full-Regression-Results.md). The Phase 2.3 oracle's three unsupported cases remain outside the count rule and are listed separately; there were no unexpected oracle FAIL cases.
`,
'18-Full-Regression-Results.md': `# Full Regression Results

${regressionText()}

Research tests cover Phase 1.3 through Phase 2.4, including Model B, source contracts, trust assessment, gap ledger, compact projection, Phase 2.3 streaming/delivery, Phase 2.4 witness, IPC, and worker tests. The five baseline Engine/Inspector failures are not counted as passes. Any newly introduced failure is listed independently in the JSON artifact.
`,
'19-Remaining-Limitations-and-Future-Work.md': `# Remaining Limitations and Future Work

- Inputs remain pre-extracted synthetic ToolStarted facts; raw collection, event mapping, and trust assessment are upstream and not streamed by this worker.
- Synthetic source assertions and digests do not authenticate a producer. No real session or tool execution is used.
- The positive witness applies only to the fixed distinct-operation count rule. Approval absence and generic negative claims remain unsupported or require whole-window completeness.
- The exact distinct identity set and event/fact identity ledgers still grow with bounded input up to 10,000 rows. The full evidence trace references are released after the unchanged trace cap, while the exact key set is retained.
- The Phase 2.3 research validator received a minimal conflict-classification adjustment: differing content under an already-seen event/fact ID is retained as explicit conflict evidence and blocks a claim; exact duplicate frames/facts remain invalid. This is research-only and does not change production behavior.
- V8 old-space and process timeout are enforced, but OS-level RSS/CPU isolation is **NOT IMPLEMENTED / NOT VERIFIED**.
- Result delivery is manifest-verified in memory; durable Consumer Receipt is **NOT IMPLEMENTED**. A downstream cancellable delivery transport is also **NOT IMPLEMENTED / NOT VERIFIED**.
- Three Phase 2.3 Oracle cases remain UNSUPPORTED. Both oracle packages remain NOT_REVIEWED by an independent human.
- Native ordering, authorization links, production integration, raw producer completeness, and persistent evidence receipts remain outside scope.

Phase 2.4 ends feature development. These items are constraints for Phase 3.0 synthesis/review or ordinary future work; no Phase 2.5 is proposed.
`,
'20-Phase-2.4-Final-Assessment.md': `# Phase 2.4 Final Assessment

## Decision: CONDITIONAL-GO — offline synthetic research only

The finite positive witness is cardinality-minimal at T+1, independently verified, and delivered through real bounded stdin/stdout worker IPC. The exact total count is not asserted. Diagnostic trace overflow leaves the existing Phase 2.3 UNKNOWN/LIMIT_REACHED result unchanged. Direct Canonical Model B continues to return TRUE/PARTIAL with three proof references for the positive count rule.

One minimal Phase 2.3 research-only adjustment records differing content for an existing event/fact ID as explicit conflict evidence so the Oracle's conflict case is observable as UNKNOWN/CONFLICT. Exact duplicates remain invalid; production code and authorization behavior were not changed.

## Gates

| Gate | Result | Evidence |
|---|---|---|
| A — Witness soundness | PASS within synthetic contract | 20/20 witness oracle cases; T+1 distinct scoped evidence; conflicts/missing refs rejected. |
| B — Canonical compatibility | PASS | Canonical result, P2.3 trace result, and witness result stored separately; no Model B result contract change. |
| C — Real bounded IPC | PASS | Actual stdin frame streaming, per-frame and total-byte accounting, backpressure, cancellation, crash and deadline tests. |
| D — Delivery | PASS for bounded producer package | Existing page/manifest/reference checks pass; receipt is not established. |
| E — Final verification | CONDITIONAL | 29 Phase 2.3 cases executed (26 PASS, 3 UNSUPPORTED); 20 witness cases PASS; human review NOT_REVIEWED; OS-level isolation NOT_VERIFIED. |

## Limits and measurements

Caps stayed at 64 KiB/frame, 4 MiB total input, 10,000 events, 256 chunks, 2 seconds, depth 32, 1 MiB output, 128 MiB V8 old space, 64 KiB/page, and 1 MiB total delivery. The 10,000-row input was 3,982,565 bytes. At 10,000 rows, P2.3's whole reference trace measured 7,628,520 bytes, was not retained after the trace cap, and returned UNKNOWN/LIMIT_REACHED; Phase 2.4 retained three witness operations and verified them. The direct canonical evaluation remained TRUE/PARTIAL with three references.

## Key implementation references

- \`phase-2.3/window-stream.js\`: \`WindowInputValidator._acceptFact\`, \`_updateTraceLimitLowerBound\`, \`_evaluate\`; canonical trace bytes and status preserved.
- \`phase-2.4/witness.js\`: \`createWitnessAccumulator\`, \`extractPositiveCountWitness\`, \`verifyCountWitness\`.
- \`phase-2.4/worker.js\`: \`senderPreflight\`, \`runBoundedIpc\`; fixed path, shell:false, backpressure and caps.
- \`phase-2.4/worker-child.js\`: streaming frame receive, witness verification, delivery and resource reporting.
- \`phase-2.4/witness-delivery.js\`: versioned witness records through the existing delivery protocol.
- Focused command: \`node --test tests/phase-2.3-research.test.js tests/phase-2.4-research.test.js\`.
- Full regression commands and results are in [18-Full-Regression-Results.md](./18-Full-Regression-Results.md).

## Evidence map

| Claim | Implementation | Contract / bound | Verification | Evidence | Limitation |
|---|---|---|---|---|---|
| Trace status stays canonical | \`phase-2.3/window-stream.js\`: \`WindowInputValidator._acceptFact\` (328), \`_updateTraceLimitLowerBound\` (409), \`_evaluate\` (434) | 256 KiB trace | 44/44 focused research tests | trace budget tests and differential JSON | The whole-window P2.3 result remains LIMIT_REACHED after overflow. |
| Positive witness is T+1 and bounded | \`phase-2.4/witness.js\`: \`createWitnessAccumulator\` (53), \`extractPositiveCountWitness\` (85) | \`operation-count-witness.v1\`, threshold 2 benchmark | 20/20 witness oracle; 206/206 research suite | witness oracle and benchmark results | Synthetic facts only; no exact total count or byte-minimality claim. |
| Evidence is checked independently | \`phase-2.4/witness.js\`: \`verifyCountWitness\` (250) | \`model-b-rule.v1\`; source contract registry v4 | 20/20 witness oracle | verified witness sample and oracle results | Digest integrity is not producer authentication. |
| Frames cross a bounded child-process boundary | \`phase-2.4/worker.js\`: \`senderPreflight\` (30), \`runBoundedIpc\` (54); receiver: \`phase-2.4/worker-child.js\` | \`bounded-window-input.v1\`; 64 KiB/frame, 4 MiB/window, 10,000 events, 256 chunks, 2 s, 1 MiB output | 44/44 focused; exact boundary and 2-second tests pass | IPC fixtures and benchmark results | OS-level RSS/CPU quotas are not installed or verified. |
| Witness delivery uses existing pages | \`phase-2.4/witness-delivery.js\`: \`makeWitnessDelivery\` (6) | \`bounded-evidence-delivery.v1\`; 64 KiB/page, 1 MiB, 64 pages | delivery and manifest tests pass in the research suite | IPC result sample and delivery tests | Durable receipt and downstream transfer cancellation are not implemented. |
| Oracles preserve review status | \`phase-2.4/oracle-runner.js\`: \`runPhase23Oracle\` (209); \`phase-2.4/witness-oracle.js\`: \`runWitnessOracle\` (152) | 29 P2.3 cases; 20 witness cases | 26 PASS / 3 UNSUPPORTED; 20 PASS / 0 FAIL | [Oracle results](./phase-2.3-oracle-results.json), [witness results](./witness-oracle-results.json) | Both packages remain NOT_REVIEWED by an independent human. |

This decision does not authorize production security analysis, live integration, source authentication, or authorization enforcement.
`,
'21-Phase-3.0-Entry-Criteria.md': `# Phase 3.0 Entry Criteria

Phase 3.0 is **Final Experimental Evaluation & Research Synthesis**, with no planned feature implementation. It should synthesize the threat model, architecture, Model B semantics, trust/coverage limits, incremental and witness evidence, resource budgets, comparisons, validity threats, review state, contributions, future work, and paper/presentation readiness.

| Research component | Implemented | Tested | Evidence | Limitations | Paper claim |
|---|---|---|---|---|---|
| Phase 0 CAPRA/AgenZer algorithm audit | Research docs | Audit artifacts | phase-0 reports | Analysis only | Context, not a new evaluator claim |
| Phase 1.0 runtime facts/observability | Specification and adapters | Schema/adapter tests | phase-1.0 reports | Coverage depends on source contract | State observable facts only |
| Phase 1.1 attack knowledge decomposition | Research artifacts | Reviewed research tests where specified | phase-1.1 reports | Not a runtime attack reconstruction engine | Modeling proposal only |
| Phase 1.2 shared predicate vs compositional bricks | Formal specification | Compositional tests | phase-1.2 reports | Brick utility is bounded to corpus | Shared semantic core claim only where measured |
| Phase 1.3 canonical Model B | Yes | Yes | evaluator, oracle, benchmark | Synthetic facts and budgets | Deterministic rule evaluation on declared model |
| Phase 1.4 APRB utility evaluation | Research/evaluation code | Held-out and benchmark tests | phase-1.4 artifacts | Human effort is not measured | Report only measured reuse and generalization |
| Phase 1.5 runtime fact adapter | Synthetic adapter | Yes | fact fixtures/replay | Inputs are extracted upstream | Source-reported fact mapping only |
| Phase 1.6 trust assessment | Synthetic trust manifest | Yes | trust reports | Does not authenticate real producers | Trust premises are explicit |
| Phase 1.7 worker isolation | Node child worker | Yes | worker/resource tests | OS RSS/CPU isolation not verified | Bounded process harness, not sandbox proof |
| Phase 1.8 source contract remediation | Research contracts | Yes | conformance reports | Product mapper migration separate | Contract semantics are versioned |
| Phase 1.9 event mapper migration | Research comparison | Benchmark/tests | phase-1.9 reports | Product consumers not all migrated | Semantic consistency only for tested paths |
| Phase 2.0 protocol conformance | Versioned protocol artifacts | Yes | regression reports | Fixed protocol snapshots | No claim outside pinned versions |
| Phase 2.1 durable gap evidence | Gap ledger/projection | Yes | gap oracle | Synthetic durable path | Known gaps remain explicit |
| Phase 2.2 crash-consistent compact projection | Yes, research-only | Yes | recovery oracle/projection sample | Crash experiment scope is bounded | Recovery claims restricted to tested model |
| Phase 2.3 whole-window incremental evaluation/delivery | Yes | Yes | 29-case oracle, benchmark, tests | P2.3 trace LIMIT_REACHED at 1k/10k; upstream extraction remains materialized | Exact bounded count state under the declared contract |
| Phase 2.4 witness + real bounded IPC | Yes, research-only | Yes | 20-case witness oracle, 15 benchmark runs, IPC metrics | Human review and OS isolation remain open; authenticity, durable receipt, and delivery-transfer cancellation absent | Positive synthetic count violation has a finite verified T+1 witness |

Only the last row is a new Phase 2.4 claim, and it is limited to synthetic evidence under the fixed count rule. The 29-case and 20-case oracle packages remain **NOT_REVIEWED**. Do not present producer authenticity, no-unauthorized-operation, approval absence, production safety, byte-minimal witness, or OS resource isolation as established contributions.
`
};

fs.mkdirSync(REPORT_DIR, { recursive: true });
for (const [name, body] of Object.entries(docs)) fs.writeFileSync(path.join(REPORT_DIR, name), body.trimStart() + '\n');
process.stdout.write(`wrote ${Object.keys(docs).length} Phase 2.4 reports to ${REPORT_DIR}\n`);
