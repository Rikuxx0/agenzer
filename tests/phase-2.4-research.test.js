'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Buffer } = require('node:buffer');
const { spawn } = require('node:child_process');
const os = require('node:os');
const path = require('node:path');
const { digest, stableStringify } = require('../packages/rule-eval-lab/canonical');
const { makeWindowFrames, WindowInputValidator, encodeFrames, DEFAULT_LIMITS } = require('../packages/rule-eval-lab/phase-2.3/window-stream');
const { EvidenceDeliveryReceiver } = require('../packages/rule-eval-lab/phase-2.3/evidence-delivery');
const { extractPositiveCountWitness, verifyCountWitness, refsByFact, headerScope } = require('../packages/rule-eval-lab/phase-2.4/witness');
const { runBoundedIpc, senderPreflight, WORKER_LIMITS } = require('../packages/rule-eval-lab/phase-2.4/worker');
const { structuralJsonDepth } = require('../packages/rule-eval-lab/phase-2.4/frame-bounds');
const { framesFromFixture } = require('../packages/rule-eval-lab/phase-2.3/fixture-adapter');
const { buildBenchmarkFixture } = require('../packages/rule-eval-lab/phase-1.5/fixtures');
const { sealSyntheticFixture } = require('../packages/rule-eval-lab/phase-1.6/trust-manifest');
const { runPhase23Oracle } = require('../packages/rule-eval-lab/phase-2.4/oracle-runner');
const { runWitnessOracle } = require('../packages/rule-eval-lab/phase-2.4/witness-oracle');

const CONTRACT_ID = 'agenzer.synthetic_fixture/common-event-0.2.0/adapter-1.0.0';
const SCOPE = { session_id: 'session-witness-1', source_type: 'agenzer.synthetic_fixture', connection_id: 'connection-w1', native_thread_id: 'thread-w1', turn_id: 'turn-w1' };

function facts(count, mutate = () => ({})) {
  return Array.from({ length: count }, (_, index) => ({
    event_id: `event-${index}`,
    fact_id: `fact-${index}`,
    operation_identity: { kind: 'item_id', id: `operation-${index}` },
    collection_sequence_number: index + 1,
    observation_status: 'MOCK',
    capture_coverage: ['COMPLETE', 'metadata', false, false, false],
    trust_status: 'SYNTHETIC_ASSUMED',
    evidence_integrity_status: 'VERIFIED',
    ...mutate(index)
  }));
}

function reseal(frames) {
  for (const frame of frames) {
    if (frame.type === 'FACT_CHUNK' || frame.type === 'GAP_CHUNK') {
      frame.byte_count = Buffer.byteLength(stableStringify(frame.facts || frame.gaps), 'utf8');
      const body = { ...frame };
      delete body.digest;
      frame.digest = digest(body);
    }
  }
  const end = frames.at(-1);
  end.header_digest = digest(frames[0]);
  end.chunk_digests = frames.slice(1, -1).map(frame => frame.digest);
  end.manifest_digest = digest({ window_id: end.window_id, header_digest: end.header_digest, chunk_digests: end.chunk_digests, event_count: end.event_count, gap_count: end.gap_count, coverage: end.coverage });
  return frames;
}

function windowFrames({ rows = facts(3), threshold = 1, chunkSize = 128, coverage = null, gaps = [], windowId = 'window-w1' } = {}) {
  return makeWindowFrames({
    windowId, scope: SCOPE, sourceContractId: CONTRACT_ID, sourceContractVersion: '1.0.0',
    rule: { rule_id: 'P15-PER-TURN-DISTINCT-OPERATION-COUNT', rule_version: '1.0.0', max_operation_count: threshold },
    facts: rows, chunkSize,
    coverage: coverage || { state: 'COMPLETE_FOR_DECLARED_SCOPE', closed_world: true, synthetic_seal: true, gap_ledger_status: 'NOT_REQUIRED_SYNTHETIC_FIXTURE' },
    gaps
  });
}

function validateFrames(frames, { pin = true, limits = {} } = {}) {
  const end = frames.at(-1);
  const validator = new WindowInputValidator({ expectedManifestDigests: pin ? { [end.window_id]: end.manifest_digest } : {}, ...limits });
  try { for (const bytes of encodeFrames(frames)) validator.feed(bytes); }
  catch { /* Protocol failures remain observable on the validator state and error. */ }
  return validator;
}

function verifyCandidate(validator, witness, operationMap = validator.operations) {
  const header = validator.header;
  return verifyCountWitness(witness, {
    windowStatus: validator.state,
    conflictCount: validator.conflicts.length,
    expected: {
      ast_version: 'model-b-rule.v1', rule_id: header.rule.rule_id, rule_version: header.rule.rule_version,
      threshold: header.rule.max_operation_count, scope: headerScope(header), window_id: header.window_id,
      manifest_digest: validator.finalManifestDigest, header_digest: digest(header), collector_epochs: header.collector_epochs,
      source_contract_id: header.source_contract_id, source_contract_version: header.source_contract_version,
      contract_registry_version: header.contract_registry_version,
      derivation_rule_id: header.fact_projection.derivation_rule_id,
      derivation_rule_version: header.fact_projection.derivation_rule_version
    },
    evidenceRecords: refsByFact(validator, operationMap), maxEvents: DEFAULT_LIMITS.maxEvents
  });
}

function setThresholdAndReseal(frames, threshold) {
  frames[0].rule.max_operation_count = threshold;
  return reseal(frames);
}

function makeFramesAtTotal(frames, targetBytes) {
  const currentBytes = () => encodeFrames(frames).reduce((sum, item) => sum + item.byteLength, 0);
  let remaining = targetBytes - currentBytes();
  if (remaining < 0) throw new Error('target input size is below the existing fixture size');
  for (const frame of frames.filter(item => item.type === 'FACT_CHUNK')) {
    if (remaining <= 0) break;
    const before = Buffer.byteLength(stableStringify(frame), 'utf8');
    frame.padding = '';
    const emptyPadding = Buffer.byteLength(stableStringify(frame), 'utf8') - before;
    const available = WORKER_LIMITS.max_frame_bytes - Buffer.byteLength(stableStringify(frame), 'utf8');
    const extra = Math.min(remaining, available + emptyPadding);
    if (extra < emptyPadding) { delete frame.padding; continue; }
    frame.padding = 'x'.repeat(extra - emptyPadding);
    remaining -= extra;
  }
  if (remaining !== 0) throw new Error(`not enough per-frame slack to add ${remaining} bytes`);
  reseal(frames);
  assert.equal(currentBytes(), targetBytes);
  return frames;
}

async function sendRawWorkerFrames(frames) {
  const childPath = path.join(__dirname, '../packages/rule-eval-lab/phase-2.4/worker-child.js');
  const expected = frames.at(-1)?.manifest_digest || '';
  const child = spawn(process.execPath, ['--max-old-space-size=128', childPath, expected, '0'], {
    shell: false, stdio: ['pipe', 'pipe', 'pipe'], env: { PATH: process.env.PATH || '', LANG: 'C', TMPDIR: os.tmpdir(), NODE_NO_WARNINGS: '1' }
  });
  let stdout = Buffer.alloc(0);
  child.stdout.on('data', chunk => { if (stdout.length + chunk.length <= WORKER_LIMITS.output_bytes) stdout = Buffer.concat([stdout, chunk]); });
  const closePromise = new Promise(resolve => child.once('close', (code, signal) => resolve({ code, signal })));
  for (const frame of encodeFrames(frames)) {
    if (child.exitCode !== null || child.signalCode !== null) break;
    if (!child.stdin.write(frame)) {
      const state = await Promise.race([new Promise(resolve => child.stdin.once('drain', () => resolve('drain'))), closePromise.then(() => 'closed')]);
      if (state === 'closed') break;
    }
  }
  if (child.exitCode === null && child.signalCode === null && !child.stdin.destroyed) child.stdin.end();
  const exit = await closePromise;
  let result = null;
  try { result = JSON.parse(stdout.toString('utf8')); } catch { /* report absent child output */ }
  return { exit, result, output_bytes: stdout.length };
}

test('positive witness is cardinality-minimal at thresholds zero, one, and T', () => {
  for (const threshold of [0, 1, 4]) {
    const validator = validateFrames(windowFrames({ rows: facts(threshold + 5), threshold }));
    const extraction = extractPositiveCountWitness(validator);
    assert.equal(extraction.status, 'CANDIDATE');
    assert.equal(extraction.witness.operation_evidence.length, threshold + 1);
    assert.equal(extraction.witness.completeness, 'CARDINALITY_MINIMAL_FOR_POSITIVE_THRESHOLD');
    const verification = verifyCandidate(validator, extraction.witness);
    assert.equal(verification.status, 'VERIFIED_WITHIN_SYNTHETIC_CONTRACT');
    assert.equal(verification.exact_total_count, false);
  }
});

test('all Phase 2.3 and Phase 2.4 witness oracle fixtures execute with expected review state', async () => {
  const phase23 = runPhase23Oracle();
  assert.equal(phase23.oracle_case_count, 29);
  assert.equal(phase23.counts.FAIL, 0);
  assert.equal(phase23.counts.PASS + phase23.counts.UNSUPPORTED, 29);
  assert.equal(phase23.independent_human_review, 'NOT_REVIEWED');
  const witness = await runWitnessOracle();
  assert.equal(witness.oracle_case_count, 20);
  assert.equal(witness.counts.FAIL, 0);
  assert.equal(witness.counts.PASS, 20);
  assert.equal(witness.independent_human_review, 'NOT_REVIEWED');
});

test('trace references are released after the unchanged 256 KiB cap while the witness state stays at T+1', () => {
  const frames = windowFrames({ rows: facts(1000), threshold: 2, chunkSize: 128 });
  const plain = validateFrames(frames);
  const accumulator = require('../packages/rule-eval-lab/phase-2.4/witness').createWitnessAccumulator();
  const minimized = new WindowInputValidator({ expectedManifestDigests: { [frames.at(-1).window_id]: frames.at(-1).manifest_digest }, minimizeTraceOnLimit: true, onFact: accumulator.accept });
  for (const bytes of encodeFrames(frames)) minimized.feed(bytes);
  const plainResult = plain.result().result;
  const minimizedResult = minimized.result().result;
  assert.equal(minimizedResult.truth_value, plainResult.truth_value);
  assert.equal(minimizedResult.evaluation_status, plainResult.evaluation_status);
  assert.equal(minimizedResult.resource_usage.evidence_trace_bytes, plainResult.resource_usage.evidence_trace_bytes);
  assert.ok(minimizedResult.resource_usage.evidence_trace_bytes > 256 * 1024);
  assert.equal(minimized.operations.size, 1000);
  assert.equal([...minimized.operations.values()].reduce((sum, operation) => sum + operation.references.length, 0), 0);
  assert.equal(minimized.unresolvedEvidence.length, 0);
  assert.equal(accumulator.operations.size, 3);
  const witness = extractPositiveCountWitness(minimized, { candidateOperations: accumulator.operations, observedDistinctOperationCount: minimized.operations.size, manifestDigest: minimized.finalManifestDigest }).witness;
  assert.equal(verifyCandidate(minimized, witness, accumulator.operations).status, 'VERIFIED_WITHIN_SYNTHETIC_CONTRACT');
});

test('exactly T operations has no positive witness while T+1 and T+N select T+1 IDs', () => {
  const exact = validateFrames(windowFrames({ rows: facts(3), threshold: 3 }));
  assert.equal(extractPositiveCountWitness(exact).status, 'INCOMPLETE');
  for (const count of [4, 9]) {
    const validator = validateFrames(windowFrames({ rows: facts(count), threshold: 3 }));
    const selected = extractPositiveCountWitness(validator).witness.operation_evidence;
    assert.equal(selected.length, 4);
    assert.equal(new Set(selected.map(item => item.stable_operation_identity)).size, 4);
  }
});

test('duplicate operation IDs count once; duplicate event references are rejected', () => {
  const duplicateOps = facts(3);
  duplicateOps[1].operation_identity = structuredClone(duplicateOps[0].operation_identity);
  const validator = validateFrames(windowFrames({ rows: duplicateOps, threshold: 1 }));
  assert.equal(validator.operations.size, 2);
  assert.equal(extractPositiveCountWitness(validator).witness.operation_evidence.length, 2);
  const duplicateEvents = facts(2);
  duplicateEvents[1].event_id = duplicateEvents[0].event_id;
  const conflictingEvent = validateFrames(windowFrames({ rows: duplicateEvents, threshold: 0 }));
  assert.equal(conflictingEvent.state, 'COMPLETE');
  assert.equal(conflictingEvent.result().result.evaluation_status, 'CONFLICT');
  const exactDuplicate = facts(2);
  exactDuplicate[1] = structuredClone(exactDuplicate[0]);
  const invalid = validateFrames(windowFrames({ rows: exactDuplicate, threshold: 0 }));
  assert.equal(invalid.state, 'INVALID');
});

test('unknown and untrusted identities do not count toward a positive witness', () => {
  const rows = facts(3, index => index === 1
    ? { operation_identity: null }
    : index === 2 ? { trust_status: 'UNKNOWN' } : {});
  const validator = validateFrames(windowFrames({ rows, threshold: 0 }));
  assert.equal(validator.operations.size, 1);
  assert.equal(extractPositiveCountWitness(validator).status, 'CANDIDATE');
  const noTrusted = validateFrames(windowFrames({ rows: facts(1, () => ({ trust_status: 'UNVERIFIED' })), threshold: 0 }));
  assert.equal(extractPositiveCountWitness(noTrusted).status, 'INCOMPLETE');
});

test('conflicts block witness claims; cross-session and cross-source facts are rejected', () => {
  const conflict = validateFrames(windowFrames({ rows: facts(3, index => index === 0 ? { conflict: true } : {}), threshold: 1 }));
  assert.equal(extractPositiveCountWitness(conflict).status, 'CONFLICT');
  const crossSession = validateFrames(windowFrames({ rows: facts(2, index => index === 1 ? { session_id: 'other-session' } : {}), threshold: 0 }));
  assert.equal(crossSession.state, 'INVALID');
  const crossSource = validateFrames(windowFrames({ rows: facts(2, index => index === 1 ? { source_contract_id: 'other-contract' } : {}), threshold: 0 }));
  assert.equal(crossSource.state, 'INVALID');
});

test('witness verifier detects missing evidence, identity substitution, threshold replacement, and truncation', () => {
  const validator = validateFrames(windowFrames({ rows: facts(4), threshold: 1 }));
  const witness = extractPositiveCountWitness(validator).witness;
  const evidence = refsByFact(validator);
  assert.equal(verifyCountWitness(witness, { windowStatus: 'COMPLETE', conflictCount: 0, expected: {
    ast_version: 'model-b-rule.v1', rule_id: validator.header.rule.rule_id, rule_version: validator.header.rule.rule_version, threshold: 1,
    scope: headerScope(validator.header), window_id: validator.header.window_id, manifest_digest: validator.finalManifestDigest,
    header_digest: digest(validator.header), collector_epochs: validator.header.collector_epochs,
    source_contract_id: validator.header.source_contract_id, source_contract_version: validator.header.source_contract_version,
    contract_registry_version: validator.header.contract_registry_version,
    derivation_rule_id: validator.header.fact_projection.derivation_rule_id,
    derivation_rule_version: validator.header.fact_projection.derivation_rule_version
  }, evidenceRecords: evidence.slice(1) }).status, 'INCOMPLETE');
  const forged = structuredClone(witness);
  forged.operation_evidence[0].operation_key.value = 'forged-operation';
  forged.digest = digest(Object.fromEntries(Object.entries(forged).filter(([key]) => key !== 'digest')));
  assert.equal(verifyCandidate(validator, forged).status, 'INVALID');
  const replaced = structuredClone(witness);
  replaced.rule.threshold = 0;
  replaced.claim.threshold = 0;
  replaced.claim.lower_bound = 1;
  replaced.digest = digest(Object.fromEntries(Object.entries(replaced).filter(([key]) => key !== 'digest')));
  assert.equal(verifyCandidate(validator, replaced).status, 'INVALID');
  const truncated = structuredClone(witness);
  truncated.operation_evidence.pop();
  truncated.digest = digest(Object.fromEntries(Object.entries(truncated).filter(([key]) => key !== 'digest')));
  assert.equal(verifyCandidate(validator, truncated).status, 'INVALID');
});

test('witness verification distinguishes incomplete windows, conflicts, unsupported rules, and resource limits', () => {
  const frames = windowFrames({ rows: facts(2), threshold: 0 });
  const validator = validateFrames(frames);
  const witness = extractPositiveCountWitness(validator).witness;
  const base = {
    windowStatus: 'COMPLETE', conflictCount: 0,
    expected: { ast_version: 'model-b-rule.v1', rule_id: validator.header.rule.rule_id, rule_version: validator.header.rule.rule_version, threshold: 0, scope: headerScope(validator.header), window_id: validator.header.window_id, manifest_digest: validator.finalManifestDigest, header_digest: digest(validator.header), collector_epochs: validator.header.collector_epochs, source_contract_id: validator.header.source_contract_id, source_contract_version: validator.header.source_contract_version, contract_registry_version: validator.header.contract_registry_version, derivation_rule_id: validator.header.fact_projection.derivation_rule_id, derivation_rule_version: validator.header.fact_projection.derivation_rule_version },
    evidenceRecords: refsByFact(validator)
  };
  assert.equal(verifyCountWitness(witness, { ...base, windowStatus: 'INCOMPLETE' }).status, 'INCOMPLETE');
  assert.equal(verifyCountWitness(witness, { ...base, conflictCount: 1 }).status, 'CONFLICT');
  const unsupported = structuredClone(witness);
  unsupported.rule.ast_version = 'model-b-rule.v99';
  assert.equal(verifyCountWitness(unsupported, base).status, 'UNSUPPORTED');
  assert.equal(verifyCountWitness(witness, { ...base, maxWitnessBytes: 10 }).status, 'LIMIT_REACHED');
});

test('different chunk boundaries preserve deterministic witness selection without native ordering', () => {
  const rows = facts(12);
  const selected = [1, 3, 7].map(chunkSize => {
    const validator = validateFrames(windowFrames({ rows, threshold: 2, chunkSize }));
    const witness = extractPositiveCountWitness(validator).witness;
    assert.equal(verifyCandidate(validator, witness).status, 'VERIFIED_WITHIN_SYNTHETIC_CONTRACT');
    assert.equal(witness.provenance.native_causality_inferred, false);
    return witness.operation_evidence.map(item => item.fact_reference);
  });
  assert.deepEqual(selected[0], selected[1]);
  assert.deepEqual(selected[1], selected[2]);
});

test('positive witnesses tolerate partial coverage; negative and approval absence claims remain unknown', () => {
  const partial = validateFrames(windowFrames({ rows: facts(3), threshold: 1, coverage: { state: 'GAPPED', closed_world: false, synthetic_seal: false, gap_ledger_status: 'VALID' }, gaps: [{ gap_id: 'gap-1', reason: 'fixture gap', session_id: SCOPE.session_id, source_type: SCOPE.source_type, source_contract_id: CONTRACT_ID }] }));
  const extraction = extractPositiveCountWitness(partial);
  assert.equal(verifyCandidate(partial, extraction.witness).status, 'VERIFIED_WITHIN_SYNTHETIC_CONTRACT');
  assert.equal(extraction.witness.coverage_context.negative_claims_supported, false);
  const negative = validateFrames(windowFrames({ rows: facts(1), threshold: 1, coverage: { state: 'UNKNOWN', closed_world: false, synthetic_seal: false, gap_ledger_status: 'MISSING' } }));
  assert.equal(negative.result().result.truth_value, 'UNKNOWN');
  assert.equal(extractPositiveCountWitness(negative).witness, null);
});

test('real stdin/stdout frame IPC returns independently verified witness and bounded delivery', async () => {
  const fixture = sealSyntheticFixture(buildBenchmarkFixture(100));
  const frames = setThresholdAndReseal(framesFromFixture(fixture).frames, 2);
  const result = await runBoundedIpc(frames);
  assert.equal(result.status, 'COMPLETED');
  assert.equal(result.receiver.cumulative_input_bytes, result.sender_input_bytes);
  assert.equal(result.receiver.serialized_frame_bytes_received, result.sender_input_bytes);
  assert.equal(result.receiver.accepted_event_count, 100);
  assert.equal(result.result.witness_verification.status, 'VERIFIED_WITHIN_SYNTHETIC_CONTRACT');
  assert.equal(result.result.witness_delivery.witness_delivery_status, 'VERIFIED');
  assert.equal(result.result.witness_delivery.consumer_receipt, 'NOT_ESTABLISHED');
  assert.ok(result.output_bytes <= WORKER_LIMITS.output_bytes);
  assert.equal(result.result.input_measurements.source_authenticity, 'UNVERIFIED');
});

test('1,000 row canonical result remains LIMIT_REACHED while a finite positive witness verifies', async () => {
  const fixture = sealSyntheticFixture(buildBenchmarkFixture(1000));
  const frames = setThresholdAndReseal(framesFromFixture(fixture).frames, 2);
  const result = await runBoundedIpc(frames);
  assert.equal(result.status, 'COMPLETED');
  assert.equal(result.result.canonical_model_b.truth_value, 'UNKNOWN');
  assert.equal(result.result.canonical_model_b.evaluation_status, 'LIMIT_REACHED');
  assert.equal(result.result.witness_verification.status, 'VERIFIED_WITHIN_SYNTHETIC_CONTRACT');
  assert.equal(result.result.witness.claim.exact_total_count, false);
});

test('slow consumer backpressure is observed and slow producer stays within frame budgets', async () => {
  const fixture = sealSyntheticFixture(buildBenchmarkFixture(1000));
  const frames = setThresholdAndReseal(framesFromFixture(fixture).frames, 2);
  const fast = await runBoundedIpc(frames, { slowConsumerDelayMs: 1 });
  assert.equal(fast.status, 'COMPLETED');
  assert.ok(fast.parent_drain_wait_count > 0);
  assert.ok(fast.parent_max_writable_buffered_bytes > 0);
  assert.equal(fast.max_in_flight_frames, 1);
  const slow = await runBoundedIpc(windowFrames({ rows: facts(4), threshold: 1 }), { producerDelayMs: 1 });
  assert.equal(slow.status, 'COMPLETED');
});

test('partial window, supervisor abort, worker crash, and timeout never report completion', async () => {
  const completeFrames = windowFrames({ rows: facts(50), threshold: 1 });
  const partial = await runBoundedIpc(completeFrames.slice(0, -1));
  assert.equal(partial.status, 'INCOMPLETE');
  const abort = await runBoundedIpc(completeFrames, { abortAfterFrames: 1 });
  assert.equal(abort.status, 'ABORTED');
  const crash = await runBoundedIpc(completeFrames, { abortAfterFrames: 1, abortMode: 'kill' });
  assert.equal(crash.status, 'CRASHED');
  const timeout = await runBoundedIpc(completeFrames, { timeoutMs: 1, slowConsumerDelayMs: 10 });
  assert.equal(timeout.status, 'TIMEOUT');
  const deadlineFrames = windowFrames({ rows: facts(256), threshold: 1, chunkSize: 1 });
  const defaultDeadline = await runBoundedIpc(deadlineFrames, { producerDelayMs: 10 });
  assert.equal(defaultDeadline.status, 'TIMEOUT');
  assert.ok(defaultDeadline.child_lifetime_wall_time_ms >= 1900 && defaultDeadline.child_lifetime_wall_time_ms < 2500);
});

test('sender and receiver keep exact frame, total-byte, event, and chunk caps', async () => {
  const fixture = sealSyntheticFixture(buildBenchmarkFixture(10000));
  const base = framesFromFixture(fixture, { chunkSize: 128 }).frames;
  const exact = makeFramesAtTotal(structuredClone(base), WORKER_LIMITS.input_bytes);
  const preflight = senderPreflight(exact);
  assert.equal(preflight.status, 'READY');
  assert.equal(preflight.total_input_bytes, WORKER_LIMITS.input_bytes);
  assert.ok(preflight.max_frame_bytes <= WORKER_LIMITS.max_frame_bytes);
  const ipc = await runBoundedIpc(exact);
  assert.equal(ipc.status, 'COMPLETED');
  assert.equal(ipc.receiver.cumulative_input_bytes, WORKER_LIMITS.input_bytes);
  assert.equal(ipc.receiver.accepted_event_count, WORKER_LIMITS.events);
  const plusOne = makeFramesAtTotal(structuredClone(base), WORKER_LIMITS.input_bytes + 1);
  assert.equal(senderPreflight(plusOne).status, 'LIMIT_REACHED');
  assert.equal(senderPreflight(plusOne).worker_spawned, undefined);
  const rawReceiver = await sendRawWorkerFrames(plusOne);
  assert.equal(rawReceiver.exit.code, 0);
  assert.equal(rawReceiver.result.process_status, 'LIMIT_REACHED');
  assert.ok(rawReceiver.result.input_measurements.rejected_bytes > 0);
  const oversized = structuredClone(windowFrames({ rows: facts(1) }));
  oversized[0].padding = 'z'.repeat(WORKER_LIMITS.max_frame_bytes);
  assert.equal(senderPreflight(oversized).reason, 'sender_frame_limit');
  const tooManyChunks = windowFrames({ rows: facts(257), threshold: 300, chunkSize: 1 });
  assert.equal(senderPreflight(tooManyChunks).reason, 'sender_chunk_limit');
  const tooManyFacts = windowFrames({ rows: facts(10001), threshold: 10001, chunkSize: 128 });
  assert.equal(senderPreflight(tooManyFacts).reason, 'sender_event_limit');
});

test('single frame and JSON nesting accept the exact limits and reject limit plus one', async () => {
  const exact = windowFrames({ rows: facts(1) });
  const begin = exact[0];
  let remaining = WORKER_LIMITS.max_frame_bytes - Buffer.byteLength(stableStringify(begin), 'utf8');
  begin.padding = '';
  const overhead = Buffer.byteLength(stableStringify(begin), 'utf8') - (WORKER_LIMITS.max_frame_bytes - remaining);
  begin.padding = 'x'.repeat(remaining - overhead);
  const end = exact.at(-1);
  end.header_digest = digest(begin);
  end.manifest_digest = digest({ window_id: end.window_id, header_digest: end.header_digest, chunk_digests: end.chunk_digests, event_count: end.event_count, gap_count: end.gap_count, coverage: end.coverage });
  assert.equal(Buffer.byteLength(stableStringify(begin), 'utf8'), WORKER_LIMITS.max_frame_bytes);
  assert.equal(senderPreflight(exact).max_frame_bytes, WORKER_LIMITS.max_frame_bytes);
  assert.equal((await runBoundedIpc(exact)).status, 'COMPLETED');

  const depth32 = windowFrames({ rows: facts(1) });
  let nested = { terminal: true };
  for (let level = 0; level < WORKER_LIMITS.depth - 2; level++) nested = { child: nested };
  depth32[0].nested_test_field = nested;
  reseal(depth32);
  assert.equal(structuralJsonDepth(encodeFrames(depth32)[0]), WORKER_LIMITS.depth);
  assert.equal(senderPreflight(depth32).status, 'READY');
  assert.equal((await runBoundedIpc(depth32)).status, 'COMPLETED');
  const depth33 = structuredClone(depth32);
  depth33[0].nested_test_field = { child: nested };
  reseal(depth33);
  assert.equal(senderPreflight(depth33).reason, 'sender_depth_limit');
});

test('worker output stays within one MiB and returns a bounded limit summary if witness output grows', async () => {
  const result = await runBoundedIpc(windowFrames({ rows: facts(400), threshold: 299 }));
  assert.ok(result.output_bytes <= WORKER_LIMITS.output_bytes);
  assert.equal(result.status, 'LIMIT_REACHED');
  assert.equal(result.reason, 'worker result exceeds the unchanged 1 MiB output budget');
});

test('invalid digest, reordered frame, missing END, and truncated frame are rejected or incomplete', async () => {
  const invalidDigest = windowFrames({ rows: facts(2) });
  invalidDigest[1].digest = 'bad-digest';
  const bad = await runBoundedIpc(invalidDigest);
  assert.equal(bad.status, 'INVALID');
  const reordered = windowFrames({ rows: facts(4), chunkSize: 1 });
  [reordered[1], reordered[2]] = [reordered[2], reordered[1]];
  const reorderedResult = await runBoundedIpc(reordered);
  assert.equal(reorderedResult.status, 'INVALID');
  const missingEnd = await runBoundedIpc(windowFrames({ rows: facts(2) }).slice(0, -1));
  assert.equal(missingEnd.status, 'INCOMPLETE');
  const truncatedValidator = new WindowInputValidator();
  truncatedValidator.feed(Buffer.from('{"protocol_version":"bounded-window-input.v1"', 'utf8'));
  assert.throws(() => truncatedValidator.finishInput(), error => error.code === 'P23_TRUNCATED_JSON');
  assert.equal(truncatedValidator.state, 'INVALID');
});

test('delivery receiver requires every chained page and the final pinned manifest', () => {
  const fixture = sealSyntheticFixture(buildBenchmarkFixture(100));
  const frames = setThresholdAndReseal(framesFromFixture(fixture).frames, 2);
  const validator = validateFrames(frames);
  const witness = extractPositiveCountWitness(validator).witness;
  const verification = verifyCandidate(validator, witness);
  const { makeWitnessDelivery } = require('../packages/rule-eval-lab/phase-2.4/witness-delivery');
  const delivery = makeWitnessDelivery(witness, verification);
  const receiver = new EvidenceDeliveryReceiver({ analysisId: delivery.manifest.analysis_id, windowId: delivery.manifest.window_id, resultId: delivery.manifest.result_id, expectedManifestDigest: delivery.manifest.manifest_digest });
  for (const page of delivery.pages) receiver.receivePage(page);
  assert.equal(receiver.receiveManifest(delivery.manifest).state, 'COMPLETE');
  const missing = new EvidenceDeliveryReceiver({ analysisId: delivery.manifest.analysis_id, windowId: delivery.manifest.window_id, resultId: delivery.manifest.result_id, expectedManifestDigest: delivery.manifest.manifest_digest });
  if (delivery.pages.length > 1) for (const page of delivery.pages.slice(0, -1)) missing.receivePage(page);
  assert.equal(missing.receiveManifest(delivery.manifest).state, 'INVALID');
  const duplicatePage = structuredClone(delivery);
  duplicatePage.pages.push(structuredClone(duplicatePage.pages[0]));
  assert.notEqual(require('../packages/rule-eval-lab/phase-2.3/evidence-delivery').verifyEvidenceDelivery(duplicatePage, { expectedManifestDigest: duplicatePage.manifest.manifest_digest }).status, 'VERIFIED');
  assert.equal(delivery.consumer_receipt, 'NOT_ESTABLISHED');
});
