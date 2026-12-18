'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { digest } = require('../packages/rule-eval-lab/canonical');
const { buildFixtureById } = require('../packages/rule-eval-lab/phase-1.5/fixtures');
const { getContractById } = require('../packages/rule-eval-lab/phase-1.5/source-contracts');
const { runTrustAwareReplay } = require('../packages/rule-eval-lab/phase-1.6/trust-replay');
const { sealSyntheticFixture } = require('../packages/rule-eval-lab/phase-1.6/trust-manifest');
const {
  createGapRecord, createEpochSeal, verifyRecord, appendGapLedgerRecord, recoverGapLedger,
  MAX_RECORD_BYTES, LEDGER_VERSION
} = require('../packages/rule-eval-lab/phase-2.1/gap-ledger');
const { applyGapLedgerToFixture } = require('../packages/rule-eval-lab/phase-2.1/gap-coverage');
const {
  buildObjectGraph, buildEvidenceRegistry, projectTrustAwareReplay, reconstructProjection
} = require('../packages/rule-eval-lab/phase-2.1/bounded-trust-projection');

const ORACLE = require('../packages/rule-eval-lab/phase-2.1/fixtures/gap-oracle.json');
const TMP = () => fs.mkdtempSync(path.join(os.tmpdir(), 'agenzer-phase-2.1-'));
const FIXED_TIME = '2026-12-17T01:02:03.000Z';

function findTrustFixture(id) {
  const { buildTrustFixtures } = require('../packages/rule-eval-lab/phase-1.6/trust-fixtures');
  const found = buildTrustFixtures().find(row => row.fixture_id === id);
  assert.ok(found, `missing trust fixture ${id}`);
  return structuredClone(found);
}

function scopeParts(fixture, assertionIndex = 0) {
  const assertion = fixture.coverage_assertions[assertionIndex];
  const thread = assertion.scope.thread_id?.known === false ? null : JSON.parse(assertion.scope.thread_id.value);
  const turn = assertion.scope.turn_id?.known === false ? null : JSON.parse(assertion.scope.turn_id.value);
  const contract = getContractById(assertion.source_contract_id);
  return { assertion, contract, sessionId: assertion.scope.session_id.value, connectionId: thread?.connection_id || null, nativeSessionId: thread?.native_thread_id || null, turnId: turn?.turn_id || null };
}

function makeGap(fixture, overrides = {}, assertionIndex = 0) {
  const parts = scopeParts(fixture, assertionIndex);
  return createGapRecord({
    sourceType: parts.contract.source_type,
    sourceContractId: parts.assertion.source_contract_id,
    sessionId: parts.sessionId,
    connectionId: parts.connectionId,
    nativeSessionId: parts.nativeSessionId,
    turnId: null,
    collectorEpoch: 'epoch-a',
    reason: 'OVERSIZED_JSONL_RECORD',
    observedAt: FIXED_TIME,
    observedSequence: null,
    droppedInputRecordCount: 1,
    countPrecision: 'EXACT',
    detector: 'fixture-detector',
    ...overrides
  });
}

function makeSeal(fixture, overrides = {}, assertionIndex = 0) {
  const parts = scopeParts(fixture, assertionIndex);
  return createEpochSeal({
    sourceType: parts.contract.source_type,
    sourceContractId: parts.assertion.source_contract_id,
    sessionId: parts.sessionId,
    connectionId: parts.connectionId,
    nativeSessionId: parts.nativeSessionId,
    collectorEpoch: 'epoch-a',
    observedAt: FIXED_TIME,
    observedInputRecordCount: 3,
    droppedInputRecordCount: 0,
    invalidInputRecordCount: 0,
    shutdownState: 'CLEAN_EOF',
    ...overrides
  });
}

function appendAll(root, records) { for (const record of records) appendGapLedgerRecord(root, record); }
function withLedger(fixture, records, options = {}) {
  const root = TMP();
  try {
    appendAll(root, records);
    const recovery = recoverGapLedger(root);
    const applied = applyGapLedgerToFixture(fixture, recovery, options);
    return { root, recovery, applied };
  } catch (error) { fs.rmSync(root, { recursive: true, force: true }); throw error; }
}

function withoutTimings(value) {
  const result = structuredClone(value);
  delete result.timings_ms;
  return result;
}

test('Phase 2.1 gap oracle package is explicit, complete, and separate from evaluator output', () => {
  assert.equal(ORACLE.schema_version, 'phase-2.1-gap-oracle.v1');
  assert.equal(ORACLE.review_status, 'NOT_REVIEWED_BY_INDEPENDENT_HUMAN');
  assert.equal(ORACLE.cases.length, 25);
  assert.equal(new Set(ORACLE.cases.map(row => row.fixture_id)).size, 25);
  for (const row of ORACLE.cases) {
    for (const field of ['input_events', 'collection_gap_records', 'expected_storage_state', 'expected_coverage', 'expected_truth', 'expected_status', 'expected_provenance', 'forbidden_inferences']) assert.ok(Object.hasOwn(row, field), `${row.fixture_id} missing ${field}`);
    assert.ok(Array.isArray(row.forbidden_inferences));
  }
});

test('gap contract separates dropped input records from unknown missing native events', () => {
  const fixture = findTrustFixture('trusted-synthetic-source');
  const gap = makeGap(fixture, { droppedInputRecordCount: 1, countPrecision: 'EXACT' });
  assert.equal(verifyRecord(gap), true);
  assert.equal(gap.record_type, 'collection_gap');
  assert.equal(gap.native_event, false);
  assert.equal(gap.dropped_input_record_count, 1);
  assert.equal(gap.dropped_input_record_count_precision, 'EXACT');
  assert.equal(gap.missing_native_event_count, null);
  assert.equal(gap.missing_native_event_count_precision, 'UNKNOWN');
  assert.equal(gap.provenance.authority, 'COLLECTOR_SELF_REPORT');
  assert.equal(gap.provenance.source_authenticity, 'UNVERIFIED');
  assert.equal(gap.provenance.raw_payload_stored, false);
  assert.equal(gap.persistence_state, 'COMMIT_FRAME_REQUIRED');
  assert.throws(() => makeGap(fixture, { droppedInputRecordCount: 0 }), /positive/);
  assert.throws(() => makeGap(fixture, { countPrecision: 'UNKNOWN', droppedInputRecordCount: 1 }), /null count/);
  assert.throws(() => makeGap(fixture, { collectorEpoch: '' }), /epoch/);
  const noRawPayload = createGapRecord({ ...scopeParts(fixture), sourceType: scopeParts(fixture).contract.source_type, sourceContractId: scopeParts(fixture).assertion.source_contract_id, sessionId: scopeParts(fixture).sessionId, connectionId: scopeParts(fixture).connectionId, nativeSessionId: scopeParts(fixture).nativeSessionId, collectorEpoch: 'epoch-safe', reason: 'OVERSIZED_JSONL_RECORD', observedAt: FIXED_TIME, droppedInputRecordCount: 1, countPrecision: 'EXACT', rawPayload: 'must-not-be-copied', observationContext: { streamRecordOrdinal: 1, secret: 'must-not-be-copied' } });
  assert.equal(JSON.stringify(noRawPayload).includes('must-not-be-copied'), false);
});

test('append, duplicate commit, epoch-seal recovery, and fresh-process recovery', () => {
  const root = TMP();
  try {
    const fixture = findTrustFixture('trusted-synthetic-source');
    const gap = makeGap(fixture);
    const seal = makeSeal(fixture, { droppedInputRecordCount: 1 });
    const first = appendGapLedgerRecord(root, gap);
    appendGapLedgerRecord(root, gap);
    appendGapLedgerRecord(root, seal);
    const recovered = recoverGapLedger(root);
    assert.equal(first.persistence_state, 'FILE_AND_DIRECTORY_FSYNC_RETURNED');
    assert.equal(recovered.status, 'VALID');
    assert.equal(recovered.gaps.length, 1);
    assert.equal(recovered.epoch_seals.length, 1);
    assert.equal(recovered.duplicate_records_deduplicated, 1);
    assert.equal(recovered.authenticity, 'UNVERIFIED_COLLECTOR_SELF_REPORT');
    assert.equal(recovered.source_completeness, 'NOT_ESTABLISHED_BY_LEDGER');
    assert.equal(fs.statSync(path.join(root, 'collection-gaps.jsonl')).mode & 0o777, 0o600);
    assert.equal(fs.statSync(root).mode & 0o777, 0o700);

    // Let a writer process exit, then recover the ledger from a fresh process.
    const processRoot = TMP();
    try {
      const ledgerModule = path.resolve(__dirname, '../packages/rule-eval-lab/phase-2.1/gap-ledger.js');
      const appendScript = "const ledger=require(process.argv[1]); ledger.appendGapLedgerRecord(process.argv[2], JSON.parse(process.argv[3]));";
      execFileSync(process.execPath, ['-e', appendScript, ledgerModule, processRoot, JSON.stringify(gap)], { stdio: 'pipe' });
      const recoverScript = "const ledger=require(process.argv[1]); const r=ledger.recoverGapLedger(process.argv[2]); console.log(JSON.stringify({status:r.status,gaps:r.gaps.length,recordId:r.gaps[0]?.gap_id}));";
      const afterProcessExit = JSON.parse(execFileSync(process.execPath, ['-e', recoverScript, ledgerModule, processRoot], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
      assert.deepEqual(afterProcessExit, { status: 'VALID', gaps: 1, recordId: gap.gap_id });
    } finally { fs.rmSync(processRoot, { recursive: true, force: true }); }

    const second = makeGap(fixture, { observedSequence: 2, observedAt: '2026-12-17T01:02:04.000Z' });
    const third = makeGap(fixture, { observedSequence: 3, observedAt: '2026-12-17T01:02:05.000Z' });
    appendGapLedgerRecord(root, second);
    appendGapLedgerRecord(root, third);
    assert.equal(recoverGapLedger(root).gaps.length, 3);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('partial writes, write errors, missing ledgers, and truncated frames stay non-complete', () => {
  const fixture = findTrustFixture('trusted-synthetic-source');
  const gap = makeGap(fixture);
  const partialRoot = TMP();
  const failureRoot = TMP();
  const missingRoot = path.join(TMP(), 'absent');
  const flushRoot = TMP();
  const commitFlushRoot = TMP();
  try {
    assert.throws(() => appendGapLedgerRecord(partialRoot, gap, { failAt: 'before-commit' }), { code: 'GAP_LEDGER_SIMULATED_FAILURE' });
    const partial = recoverGapLedger(partialRoot);
    assert.equal(partial.status, 'INCOMPLETE');
    assert.equal(partial.gaps.length, 0);
    const noRecord = recoverGapLedger(missingRoot);
    assert.equal(noRecord.status, 'MISSING');
    assert.throws(() => appendGapLedgerRecord(failureRoot, gap, { failAt: 'before-record' }), { code: 'GAP_LEDGER_SIMULATED_FAILURE' });
    assert.equal(recoverGapLedger(failureRoot).status, 'EMPTY');
    assert.throws(() => appendGapLedgerRecord(flushRoot, gap, { failAt: 'before-record-fsync' }), { code: 'GAP_LEDGER_SIMULATED_FAILURE' });
    assert.equal(recoverGapLedger(flushRoot).status, 'INCOMPLETE');
    assert.throws(() => appendGapLedgerRecord(commitFlushRoot, gap, { failAt: 'before-commit-fsync' }), { code: 'GAP_LEDGER_SIMULATED_FAILURE' });
    // A commit frame may be visible despite fsync returning an error. It is
    // syntactically committed, while power-loss durability remains UNKNOWN.
    assert.equal(recoverGapLedger(commitFlushRoot).status, 'VALID');
    assert.equal(recoverGapLedger(commitFlushRoot).source_completeness, 'NOT_ESTABLISHED_BY_LEDGER');
  } catch (error) {
    throw error;
  } finally {
    fs.rmSync(partialRoot, { recursive: true, force: true });
    fs.rmSync(failureRoot, { recursive: true, force: true });
    fs.rmSync(flushRoot, { recursive: true, force: true });
    fs.rmSync(commitFlushRoot, { recursive: true, force: true });
    fs.rmSync(path.dirname(missingRoot), { recursive: true, force: true });
  }
});

test('modified frame, invalid id, unsupported contract version, and hostile frames fail closed', () => {
  const fixture = findTrustFixture('trusted-synthetic-source');
  const gap = makeGap(fixture);
  const invalid = structuredClone(gap);
  invalid.gap_id = 'gap-forged';
  assert.equal(verifyRecord(invalid), false);
  const invalidRoot = TMP();
  try { assert.throws(() => appendGapLedgerRecord(invalidRoot, invalid), { code: 'GAP_LEDGER_RECORD_INVALID' }); }
  finally { fs.rmSync(invalidRoot, { recursive: true, force: true }); }
  const oversized = { ...gap, provenance: { ...gap.provenance, detector: 'd'.repeat(MAX_RECORD_BYTES) } };
  const root = TMP();
  try {
    fs.writeFileSync(path.join(root, 'collection-gaps.jsonl'), JSON.stringify({ record_type: 'not-json-schema', blob: 'x'.repeat(MAX_RECORD_BYTES) }) + '\n', { mode: 0o600 });
    assert.equal(recoverGapLedger(root).status, 'INVALID');
    assert.equal(verifyRecord(oversized), false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
  const invalidUtf8Root = TMP();
  try {
    fs.writeFileSync(path.join(invalidUtf8Root, 'collection-gaps.jsonl'), Buffer.from([0xff, 0x0a]), { mode: 0o600 });
    assert.equal(recoverGapLedger(invalidUtf8Root).status, 'INVALID');
  } finally { fs.rmSync(invalidUtf8Root, { recursive: true, force: true }); }
  const malformedRoot = TMP();
  try {
    fs.writeFileSync(path.join(malformedRoot, 'collection-gaps.jsonl'), '{bad-json\n', { mode: 0o600 });
    assert.equal(recoverGapLedger(malformedRoot).status, 'INVALID');
  } finally { fs.rmSync(malformedRoot, { recursive: true, force: true }); }
  const truncatedRoot = TMP();
  try {
    appendGapLedgerRecord(truncatedRoot, gap);
    const filename = path.join(truncatedRoot, 'collection-gaps.jsonl');
    const bytes = fs.readFileSync(filename);
    fs.writeFileSync(filename, bytes.subarray(0, bytes.length - 2), { mode: 0o600 });
    assert.notEqual(recoverGapLedger(truncatedRoot).status, 'VALID');
  } finally { fs.rmSync(truncatedRoot, { recursive: true, force: true }); }
  const badVersion = structuredClone(gap);
  badVersion.source_contract_version = '999.0.0';
  assert.equal(verifyRecord(badVersion), false);
  assert.throws(() => makeGap(fixture, { sourceContractId: 'unknown/source/v99' }), { code: 'GAP_SOURCE_CONTRACT_UNSUPPORTED' });
});

test('forged detector attribution remains an unauthenticated collector self-report', () => {
  const fixture = findTrustFixture('trusted-synthetic-source');
  const gap = makeGap(fixture, { detector: 'signed-production-collector' });
  assert.equal(verifyRecord(gap), true);
  assert.equal(gap.provenance.authority, 'COLLECTOR_SELF_REPORT');
  assert.equal(gap.provenance.source_authenticity, 'UNVERIFIED');
});

test('matching gaps downgrade coverage; missing or unrelated ledger evidence cannot prove completeness', () => {
  const target = findTrustFixture('trusted-synthetic-source');
  const gap = makeGap(target);
  const gapResult = withLedger(target, [gap]);
  try {
    assert.equal(gapResult.applied.fixture.coverage_assertions[0].state, 'GAPPED');
    assert.equal(gapResult.applied.fixture.coverage_assertions[0].closed_world, false);
    assert.deepEqual(gapResult.applied.fixture.coverage_assertions[0].gaps, ['collection-gap:' + gap.gap_id]);
  } finally { fs.rmSync(gapResult.root, { recursive: true, force: true }); }

  const clean = findTrustFixture('trusted-synthetic-source');
  const cleanResult = withLedger(clean, [makeSeal(clean)]);
  try {
    assert.equal(cleanResult.applied.fixture.coverage_assertions[0].state, 'COMPLETE_FOR_DECLARED_SCOPE');
    assert.equal(cleanResult.applied.source_completeness, 'NOT_ESTABLISHED_BY_LEDGER');
    assert.match(cleanResult.applied.fixture.coverage_assertions[0].limitations.join(' '), /does not establish production source completeness/i);
    const cleanReplay = runTrustAwareReplay(cleanResult.applied.fixture);
    assert.equal(cleanReplay.analysis_results[0].truth_value, 'FALSE');
    assert.equal(cleanReplay.analysis_results[0].evaluation_status, 'EVALUATED');
  } finally { fs.rmSync(cleanResult.root, { recursive: true, force: true }); }

  const noSeal = applyGapLedgerToFixture(findTrustFixture('trusted-synthetic-source'), { status: 'EMPTY', records: [] });
  assert.equal(noSeal.fixture.coverage_assertions[0].state, 'UNKNOWN');
  assert.equal(noSeal.fixture.coverage_assertions[0].closed_world, false);
  assert.equal(applyGapLedgerToFixture(findTrustFixture('trusted-synthetic-source'), recoverGapLedger(path.join(TMP(), 'missing'))).fixture.coverage_assertions[0].state, 'UNKNOWN');
  const capped = applyGapLedgerToFixture(findTrustFixture('trusted-synthetic-source'), { status: 'VALID', records: [gap, makeSeal(target, { droppedInputRecordCount: 1 })] }, { maxCorrelations: 1 });
  assert.equal(capped.coverage_status, 'LIMIT_REACHED');
  assert.equal(capped.fixture.coverage_assertions[0].state, 'UNKNOWN');
});

test('coverage matching is session and collector-epoch scoped and conservatively treats unknown sequence as overlapping', () => {
  const target = findTrustFixture('trusted-synthetic-source');
  const parts = scopeParts(target);
  target.coverage_assertions[0].collector_epochs = ['epoch-new'];
  const sealedTarget = sealSyntheticFixture(target);
  const foreign = makeGap(sealedTarget, { sessionId: '2d750cbe-a900-4cdb-bc5b-3269969235a6', collectorEpoch: 'epoch-new' });
  const oldEpoch = makeGap(sealedTarget, { collectorEpoch: 'epoch-old' });
  const newSeal = makeSeal(sealedTarget, { collectorEpoch: 'epoch-new' });
  const root = TMP();
  try {
    appendAll(root, [foreign, oldEpoch, newSeal]);
    const result = applyGapLedgerToFixture(sealedTarget, recoverGapLedger(root));
    assert.equal(result.fixture.coverage_assertions[0].state, 'COMPLETE_FOR_DECLARED_SCOPE');
    assert.equal(result.applied_gap_ids.length, 0);
    const unknownPosition = makeGap(sealedTarget, { collectorEpoch: 'epoch-new', observedSequence: null });
    const secondRoot = TMP();
    try {
      appendAll(secondRoot, [unknownPosition, newSeal]);
      assert.equal(applyGapLedgerToFixture(sealedTarget, recoverGapLedger(secondRoot)).fixture.coverage_assertions[0].state, 'GAPPED');
    } finally { fs.rmSync(secondRoot, { recursive: true, force: true }); }
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
  assert.ok(parts.sessionId);
});

test('out-of-window gap does not become an in-window gap but blocks non-window-specific clean sealing', () => {
  const fixture = findTrustFixture('trusted-synthetic-source');
  const assertion = fixture.coverage_assertions[0];
  const end = assertion.observation_window.end_collection_sequence;
  const gap = makeGap(fixture, { observedSequence: end + 1 });
  const seal = makeSeal(fixture, { droppedInputRecordCount: 1 });
  const { root, applied } = withLedger(fixture, [gap, seal]);
  try {
    assert.equal(applied.fixture.coverage_assertions[0].state, 'UNKNOWN');
    assert.equal(applied.fixture.coverage_assertions[0].closed_world, false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('Model B preserves positive lower-bound evidence and withholds negative and missing-approval claims under gaps', () => {
  const cases = [
    ['trusted-synthetic-source', 'UNKNOWN', 'PARTIAL'],
    ['valid-synthetic-policy', 'TRUE', 'PARTIAL'],
    ['missing-approval-evidence', 'UNKNOWN', 'PARTIAL']
  ];
  for (const [fixtureId, truth, status] of cases) {
    const fixture = findTrustFixture(fixtureId);
    const gap = makeGap(fixture);
    const { root, applied } = withLedger(fixture, [gap]);
    try {
      const output = runTrustAwareReplay(applied.fixture);
      assert.equal(output.analysis_results[0].truth_value, truth, fixtureId);
      assert.equal(output.analysis_results[0].evaluation_status, status, fixtureId);
      assert.equal(output.analysis_results[0].security_boundary.production_coverage_verified, false);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  }
});

test('projection reconstructs complete replay semantics and carries evidence refs, trust, scope, and coverage', () => {
  const fixture = findTrustFixture('trusted-synthetic-source');
  const baseline = runTrustAwareReplay(fixture);
  const projected = projectTrustAwareReplay(fixture);
  assert.equal(projected.status, 'COMPLETE');
  assert.ok(projected.output_bytes <= projected.projection.max_output_bytes);
  assert.deepEqual(withoutTimings(projected.output), withoutTimings(baseline));
  assert.equal(projected.projection.completeness.rule_evaluation_complete, true);
  assert.equal(projected.projection.completeness.evidence_resolution_complete, true);
  assert.equal(projected.projection.completeness.production_source_authenticity_verified, false);
  assert.equal(projected.projection.completeness.production_coverage_verified, false);
  assert.ok(projected.projection.evidence_registry.entries.length > 0);
  assert.ok(projected.projection.evidence_registry.entries.every(row => row.authenticity === 'UNVERIFIED'));
  assert.equal(projected.projection.resource_usage.serialized_bytes, projected.output_bytes);
  const normalizedProjection = structuredClone(projected.projection);
  normalizedProjection.resource_usage.serialized_bytes = 0;
  normalizedProjection.resource_usage.duplication_reduction_ratio = 0;
  assert.equal(projected.projection.resource_usage.duplication_reduction_ratio, Number((1 - Buffer.byteLength(JSON.stringify(normalizedProjection)) / projected.projection.resource_usage.raw_materialized_bytes).toFixed(6)));
});

test('projection limits expose UNKNOWN/LIMIT_REACHED and missing/cyclic refs cannot resolve', () => {
  const fixture = findTrustFixture('trusted-synthetic-source');
  const limited = projectTrustAwareReplay(fixture, { projectionLimits: { maxBytes: 10000 } });
  assert.equal(limited.status, 'LIMIT_REACHED');
  assert.equal(limited.projection.analysis_results[0].reportable_truth, 'UNKNOWN');
  assert.equal(limited.projection.analysis_results[0].projection_status, 'INCOMPLETE');
  const complete = projectTrustAwareReplay(fixture);
  const missing = structuredClone(complete.projection);
  missing.object_registry = missing.object_registry.filter(row => row.object_id !== missing.root.ref);
  assert.throws(() => reconstructProjection(missing), { code: 'PROJECTION_REFERENCE_MISSING' });
  const cyclic = {}; cyclic.self = cyclic;
  assert.throws(() => buildObjectGraph(cyclic), { code: 'PROJECTION_CYCLE' });
  const tampered = structuredClone(complete.projection);
  tampered.object_registry[0].object_id = 'obj-tampered';
  assert.throws(() => reconstructProjection(tampered), { code: 'PROJECTION_NODE_INVALID' });
  const forgedRegistry = structuredClone(complete.projection);
  forgedRegistry.evidence_registry.entries[0].source_type = 'forged-source';
  assert.throws(() => reconstructProjection(forgedRegistry), { code: 'PROJECTION_EVIDENCE_INVALID' });
  const tooHigh = projectTrustAwareReplay(fixture, { projectionLimits: { maxBytes: 16 * 1024 * 1024, maxNodes: 900000, maxReferences: 2000000, maxDepth: 64 } });
  assert.equal(tooHigh.projection.max_output_bytes, 8 * 1024 * 1024);
  assert.ok(tooHigh.projection.limits.max_nodes <= 300000);
  assert.ok(tooHigh.projection.limits.max_references <= 1000000);
  assert.ok(tooHigh.projection.limits.max_depth <= 32);
  const untrusted = findTrustFixture('unverifiable-producer');
  const untrustedProjection = projectTrustAwareReplay(untrusted);
  assert.equal(untrustedProjection.status, 'INCOMPLETE');
  assert.equal(untrustedProjection.projection.analysis_results[0].reportable_truth, 'UNKNOWN');
  assert.equal(untrustedProjection.projection.analysis_results[0].reportable_evaluation_status, 'PARTIAL');
});

test('projection graph limits reject excessive nodes, references, and depth', () => {
  assert.throws(() => buildObjectGraph({ a: [{ b: {} }] }, { maxDepth: 1 }), { code: 'PROJECTION_DEPTH_LIMIT' });
  assert.throws(() => buildObjectGraph({ a: {}, b: {} }, { maxNodes: 1 }), { code: 'PROJECTION_NODE_LIMIT' });
  assert.throws(() => buildObjectGraph({ a: {}, b: {} }, { maxReferences: 1 }), { code: 'PROJECTION_REFERENCE_LIMIT' });
});

test('evidence registry isolates sessions and contracts and marks duplicate-identity conflicts unresolved', () => {
  const eventId = 'event-stable-id';
  const fact = (session, source, contract) => ({
    fact_id: `fact-${session}-${source}`,
    scope: { session_id: { known: true, value: session } },
    provenance: { event_ids: [eventId], source_type: source, source_contract_id: contract, source_contract_version: '1.0.0' }
  });
  const trust = (source, contract, contentDigest) => ({
    event_id: eventId, source_type: source, source_contract_id: contract, source_contract_version: '1.0.0',
    event_integrity_status: 'VERIFIED', source_authenticity_status: 'UNVERIFIED', authority_status: 'UNVERIFIED',
    freshness_status: 'UNVERIFIED', contract_semantics_status: 'VERIFIED', synthetic_fixture_assertion_status: 'SYNTHETIC_ASSUMED',
    verification_evidence_refs: [{ event_id: eventId, digest: contentDigest }]
  });
  const sessionA = fact('s-a', 'source-a', 'contract-a');
  const sessionB = fact('s-b', 'source-b', 'contract-b');
  const trustA = trust('source-a', 'contract-a', 'digest-a');
  const trustB = trust('source-b', 'contract-b', 'digest-b');
  const output = { runtime_facts: [sessionA, sessionB], trust_assessment: { event_assessments: [trustA, trustB] } };
  const graph = buildObjectGraph(output);
  const registry = buildEvidenceRegistry(output, graph);
  assert.equal(registry.entries.length, 2);
  assert.deepEqual(registry.entries.map(entry => [entry.session_id, entry.source_type, entry.source_contract_id]).sort(), [['s-a', 'source-a', 'contract-a'], ['s-b', 'source-b', 'contract-b']]);
  assert.ok(registry.entries.every(entry => entry.fact_refs.length === 1 && entry.trust_assessment_refs.length === 1 && !entry.conflicting_event_identity));

  const duplicateA = trust('source-a', 'contract-a', 'digest-a');
  const duplicateB = trust('source-a', 'contract-a', 'digest-conflict');
  const conflictOutput = { runtime_facts: [sessionA], trust_assessment: { event_assessments: [duplicateA, duplicateB] } };
  const conflictGraph = buildObjectGraph(conflictOutput);
  const conflictRegistry = buildEvidenceRegistry(conflictOutput, conflictGraph);
  assert.ok(conflictRegistry.entries.filter(entry => entry.trust_assessment_refs.length).every(entry => entry.conflicting_event_identity && entry.fact_refs.length === 0));
  assert.ok(conflictRegistry.unresolved_references.some(row => row.reason === 'conflicting_trust_record_identity'));
});

test('epoch seal and modified-frame checks are self-consistency only, never source authentication', () => {
  const fixture = findTrustFixture('trusted-synthetic-source');
  const seal = makeSeal(fixture);
  assert.equal(verifyRecord(seal), true);
  assert.equal(seal.source_completeness_claim, 'NOT_ESTABLISHED');
  const root = TMP();
  try {
    appendGapLedgerRecord(root, seal);
    const filename = path.join(root, 'collection-gaps.jsonl');
    const data = fs.readFileSync(filename, 'utf8').replace('NOT_ESTABLISHED', 'COMPLETE');
    fs.writeFileSync(filename, data, { mode: 0o600 });
    const recovered = recoverGapLedger(root);
    assert.equal(recovered.status, 'INVALID');
    assert.equal(recovered.source_completeness, 'NOT_ESTABLISHED_BY_LEDGER');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('late detailed pages cannot replace metadata after repeated switches', async () => {
  const { SessionStore } = await import('../apps/debugger/public/session-store.mjs');
  const requests = [];
  const store = new SessionStore((id, after, signal) => new Promise(resolve => requests.push({ id, signal, resolve })));
  const pending = [];
  for (const id of ['A', 'B', 'A', 'B']) { store.switchTo(id); pending.push(store.update()); }
  for (const request of requests.reverse()) {
    const events = Array.from({ length: request.id === 'A' ? 10 : 16 }, (_, index) => ({
      session_id: request.id,
      sequence_number: index + 1,
      data_capture: { mode: request.id === 'A' ? 'detailed' : 'metadata' },
      payload: request.id === 'A' ? { details: 'private' } : {}
    }));
    request.resolve({ session_id: request.id, events });
    await Promise.resolve();
  }
  await Promise.all(pending);
  assert.equal(store.events.length, 16);
  assert.equal(store.id, 'B');
  assert.ok(store.events.every(event => event.session_id === 'B' && event.data_capture.mode === 'metadata' && !event.payload.details));
  assert.equal(store.selected, null);
  assert.equal(store.cursor, 0);
});

