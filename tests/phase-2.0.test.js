'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { mapAppServerMessage } = require('../apps/monitor/codex-app-server-protocol');
const { CodexJsonStreamAdapter } = require('../apps/monitor/codex-exec-json');
const { MAX_EVENT_BYTES, appendSessionEvent, readSession } = require('../apps/monitor/storage');
const { classifyTurnOutcome, TurnOutcomeTracker } = require('../packages/analysis-core/turn-outcome');
const { validateEvent } = require('../packages/rule-eval-lab/phase-1.5/event-schema');
const { extractRuntimeFacts } = require('../packages/rule-eval-lab/phase-1.5/fact-adapter');
const { resolveSourceContract, REGISTRY_V3, REGISTRY_V4, ACTIVE_REGISTRY_VERSION, getRegistryDigest } = require('../packages/rule-eval-lab/phase-1.5/source-contracts');
const { buildFixtureById } = require('../packages/rule-eval-lab/phase-1.5/fixtures');
const { runOfflineReplay } = require('../packages/rule-eval-lab/phase-1.5/replay');
const { eventRecord } = require('../packages/rule-eval-lab/phase-1.6/trust-manifest');
const { indexExpectedEventRecords, expectedRecordForEvent } = require('../packages/rule-eval-lab/phase-1.6/trust-assessment');
const { assessEventHeaders } = require('../packages/rule-eval-lab/phase-2.0/header-evidence');
const { execJsonDropEvidence, createGapEvidence, applyObservedGapToCoverage } = require('../packages/rule-eval-lab/phase-2.0/gap-evidence');
const { assessNativeSequence } = require('../packages/rule-eval-lab/phase-2.0/native-sequence');

const ROOT = path.resolve(__dirname, '..');
const PHASE = path.join(ROOT, 'packages/rule-eval-lab/phase-2.0');
const SESSION_ID = '12b6a4d1-4d54-4a01-8d13-2c52083ed1f3';
const FIXTURES = JSON.parse(fs.readFileSync(path.join(PHASE, 'protocol-fixtures.json'), 'utf8'));
const LOCK = JSON.parse(fs.readFileSync(path.join(PHASE, 'protocol-lock.json'), 'utf8'));

function mapperContext(connectionId = 'phase-2.0-synthetic') {
  return { sessionId: SESSION_ID, nativeSessionId: 'thread-fixture', connectionId, captureMode: 'metadata', pendingClientRequests: new Map(), pendingServerRequests: new Map() };
}

function mapFixture(fixture, context = mapperContext()) {
  return mapAppServerMessage({ method: fixture.method, params: fixture.native_event }, context, 'server_to_client')[0];
}

function persistable(event, sequence = 1) { return { ...event, sequence_number: sequence }; }

test('pinned binary outputs retain exact schema digests and terminal required-field definitions', () => {
  assert.equal(LOCK.binary_versions.length, 2);
  for (const binary of LOCK.binary_versions) {
    assert.equal(binary.compatibility_status, 'PINNED_AND_VERIFIED');
    assert.equal(binary.schema_tree_sha256, FIXTURES.protocol_digest);
    for (const [relative, expected] of Object.entries(binary.component_sha256)) {
      const actual = crypto.createHash('sha256').update(fs.readFileSync(path.join(PHASE, 'protocol-schema', binary.version, relative))).digest('hex');
      assert.equal(actual, expected, `${binary.version}/${relative}`);
    }
    const schema = JSON.parse(fs.readFileSync(path.join(PHASE, 'protocol-schema', binary.version, 'v2/TurnCompletedNotification.json'), 'utf8'));
    assert.deepEqual(schema.required, ['threadId', 'turn']);
    assert.deepEqual(schema.definitions.Turn.required, ['id', 'items', 'status']);
    assert.deepEqual(schema.definitions.TurnStatus.enum, ['completed', 'interrupted', 'failed', 'inProgress']);
    const startSchema = JSON.parse(fs.readFileSync(path.join(PHASE, 'protocol-schema', binary.version, 'v2/TurnStartedNotification.json'), 'utf8'));
    assert.deepEqual(startSchema.required, ['threadId', 'turn']);
    assert.deepEqual(startSchema.definitions.Turn.required, ['id', 'items', 'status']);
  }
  assert.equal(LOCK.generation.runtime_server_started, false);
  assert.equal(LOCK.generation.network_used, false);
});

test('versioned native fixtures map through V4, resolve exact contract, and preserve three-valued outcomes', () => {
  assert.equal(ACTIVE_REGISTRY_VERSION, REGISTRY_V4.schema_version);
  assert.equal(getRegistryDigest(REGISTRY_V3.schema_version), '046384ca9f46dfdaa4858c01f9b84f9c2c0fb59586e97d98e4b1c5442ff3f186');
  assert.equal(getRegistryDigest(REGISTRY_V4.schema_version), 'bc94c61a212fec9a9ec9c14681871f7d0d676df9b1564dd4c0d7f676e34fbcd9');
  for (const binaryVersion of FIXTURES.binary_versions) {
    for (const fixture of FIXTURES.fixtures) {
      const event = mapFixture(fixture);
      assert.equal(event.source.adapter_version, '0.3.0', `${binaryVersion}/${fixture.id}`);
      for (const [key, value] of Object.entries(fixture.expected_normalized_event)) assert.equal(key.startsWith('native_turn_') ? event.payload[key] : event[key], value, `${binaryVersion}/${fixture.id}/${key}`);
      assert.equal(classifyTurnOutcome(event).outcome, fixture.expected_consumer_outcome, `${binaryVersion}/${fixture.id}`);
      assert.equal(resolveSourceContract(event, REGISTRY_V4.schema_version).supported, true, `${binaryVersion}/${fixture.id}`);
      assert.equal(resolveSourceContract(event, REGISTRY_V3.schema_version).supported, false, 'V3 remains exact and does not silently resolve V4 events');
      const stored = persistable(event);
      assert.doesNotThrow(() => validateEvent(stored, 0), `${binaryVersion}/${fixture.id}`);
      const facts = extractRuntimeFacts([stored], { contractRegistryVersion: REGISTRY_V4.schema_version });
      assert.deepEqual(facts.facts.map(row => row.fact.predicate), fixture.expected_fact_semantics, `${binaryVersion}/${fixture.id}`);
    }
  }
});

test('schema-valid completed timestamp uses protocol seconds and is normalized to Common Event time', () => {
  const fixture = FIXTURES.fixtures.find(row => row.id === 'completed-valid');
  const event = mapFixture(fixture);
  assert.equal(event.occurred_at, '2023-11-14T22:13:20.000Z');
  const started = mapAppServerMessage({ method: 'turn/started', params: { threadId: 'thread-fixture', turn: { id: 'turn-started', items: [], status: 'inProgress', startedAt: 1700000000 } } }, mapperContext(), 'server_to_client')[0];
  assert.equal(started.occurred_at, '2023-11-14T22:13:20.000Z');
});

test('persistence round-trip retains V4 status evidence and runtime fact provenance', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agenzer-phase20-store-'));
  try {
    const fixture = FIXTURES.fixtures.find(row => row.id === 'failed-valid');
    const mapped = mapFixture(fixture);
    const saved = appendSessionEvent(root, SESSION_ID, mapped);
    const loaded = readSession(root, SESSION_ID).events[0];
    assert.equal(loaded.source.adapter_version, '0.3.0');
    assert.equal(classifyTurnOutcome(loaded).outcome, 'CONFIRMED_FAILURE');
    assert.equal(saved.sequence_number, 1);
    const facts = extractRuntimeFacts([loaded], { contractRegistryVersion: REGISTRY_V4.schema_version });
    assert.deepEqual(facts.facts.map(row => row.fact.predicate), ['EventObserved']);
    assert.equal(facts.facts[0].fact.provenance.source_contract_id, LOCK.normalization.source_contract_id);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('indexed trust-manifest lookup matches the prior linear lookup for duplicate, conflicting, and absent IDs', () => {
  const fixture = buildFixtureById('normal-single-tool-operation');
  const event = fixture.events[0];
  const correct = eventRecord(event);
  const firstConflicting = { ...correct, content_digest: '0'.repeat(64) };
  const otherId = { ...correct, event_id: 'other-event-id' };
  const records = [firstConflicting, correct, otherId, { ...correct }];
  const index = indexExpectedEventRecords(records);
  const changedSameId = { ...event, payload: { ...event.payload, extra: 'conflict' } };
  const missingId = { ...event, event_id: 'not-in-manifest' };
  const reference = (candidate, rows) => rows.find(row => row.event_id === candidate.event_id && row.content_digest === require('../packages/rule-eval-lab/canonical').digest(candidate)) || rows.find(row => row.event_id === candidate.event_id) || null;
  for (const candidate of [event, changedSameId, missingId]) assert.deepEqual(expectedRecordForEvent(candidate, index), reference(candidate, records));
});

test('duplicate, contradictory, late-start, reconnect, and terminal-without-start cases stay isolated', () => {
  const tracker = new TurnOutcomeTracker();
  const completed = mapFixture(FIXTURES.fixtures.find(row => row.id === 'completed-valid'));
  assert.equal(tracker.observe(completed).outcome, 'CONFIRMED_SUCCESS');
  assert.equal(tracker.observe({ ...completed, event_id: crypto.randomUUID() }).outcome, 'CONFIRMED_SUCCESS');
  const lateStart = mapAppServerMessage({ method: 'turn/started', params: { threadId: 'thread-fixture', turn: { id: 'turn-completed', items: [], status: 'inProgress' } } }, mapperContext(), 'server_to_client')[0];
  tracker.observe(lateStart);
  assert.equal(tracker.turns.values().next().value.state, 'COMPLETED');
  const failed = mapFixture(FIXTURES.fixtures.find(row => row.id === 'failed-valid'));
  assert.equal(tracker.observe(failed).outcome, 'CONFIRMED_FAILURE');
  const conflicting = mapAppServerMessage({ method: 'turn/completed', params: { threadId: 'thread-fixture', turn: { id: 'turn-completed', items: [], status: 'failed' } } }, mapperContext(), 'server_to_client')[0];
  assert.equal(tracker.observe(conflicting).outcome, 'CONFLICT');
  const reconnected = mapFixture(FIXTURES.fixtures.find(row => row.id === 'completed-valid'), mapperContext('connection-after-reconnect'));
  const separate = new TurnOutcomeTracker();
  assert.equal(separate.observe(reconnected).outcome, 'CONFIRMED_SUCCESS');
  assert.equal(mapFixture(FIXTURES.fixtures.find(row => row.id === 'missing-turn-id')).event_type, 'TURN_STATUS_UNKNOWN');
  assert.equal(classifyTurnOutcome(mapFixture(FIXTURES.fixtures.find(row => row.id === 'completed-valid'))).outcome, 'CONFIRMED_SUCCESS', 'a complete native terminal is self-contained evidence even if turn/started was not observed');
});

test('H3 distinguishes schema presence, explicit null, empty values, types, identity, and contract support', () => {
  const base = persistable(mapFixture(FIXTURES.fixtures.find(row => row.id === 'completed-valid')));
  const nullable = { ...base, agent: { ...base.agent, version: null }, source: { ...base.source, native_event_id: null } };
  assert.doesNotThrow(() => validateEvent(nullable, 0));
  assert.deepEqual(assessEventHeaders(nullable).schema_required, { agent_version: 'PRESENT_NULL', native_event_id: 'PRESENT_NULL' });
  assert.equal(assessEventHeaders(nullable).thread_identity, 'USABLE');
  const missingId = structuredClone(base); delete missingId.source.native_event_id;
  assert.throws(() => validateEvent(missingId, 0), /native_event_id is invalid/);
  assert.equal(assessEventHeaders(missingId).schema_required.native_event_id, 'MISSING');
  const wrongType = { ...base, agent: { type: 'codex', version: 7 } };
  assert.throws(() => validateEvent(wrongType, 0), /agent is invalid/);
  assert.equal(assessEventHeaders(wrongType).schema_required.agent_version, 'WRONG_TYPE');
  const emptyIdentity = { ...base, native_session_id: '', metadata: { ...base.metadata, connection_id: '' }, correlation: { ...base.correlation, turn_id: '' } };
  assert.equal(assessEventHeaders(emptyIdentity).thread_identity, 'UNRESOLVED');
  assert.equal(assessEventHeaders(emptyIdentity).turn_identity, 'UNRESOLVED');
  const missingAdapter = { ...base, source: { type: 'codex_app_server', native_event_id: base.source.native_event_id } };
  assert.doesNotThrow(() => validateEvent(missingAdapter, 0), 'adapter_version is optional in Common Event JSON Schema');
  assert.equal(resolveSourceContract(missingAdapter, REGISTRY_V4.schema_version).supported, false);
  const unsupported = { ...base, source: { ...base.source, type: 'unregistered_source' } };
  assert.equal(resolveSourceContract(unsupported, REGISTRY_V4.schema_version).code, 'SOURCE_UNSUPPORTED');
});

test('H4 oversized exec JSON records yield exact in-memory gap evidence, never a native event', () => {
  const observed = [];
  const context = { sessionId: SESSION_ID, nativeSessionId: 'thread-h4', connectionId: 'exec-h4' };
  const adapter = new CodexJsonStreamAdapter(context, event => observed.push(event));
  adapter.push(Buffer.alloc(MAX_EVENT_BYTES + 64, 0x78));
  assert.equal(adapter.droppedLines, 1);
  assert.equal(adapter.invalidLines, 0);
  assert.equal(observed.length, 0);
  adapter.push(Buffer.from(`\n${JSON.stringify({ type: 'turn.started', thread_id: 'thread-h4', turn_id: 'turn-after-gap' })}\n`));
  assert.equal(observed.length, 1);
  const evidence = execJsonDropEvidence(adapter, context, '2026-12-17T00:00:00.000Z');
  assert.equal(evidence.dropped_record_count, 1);
  assert.equal(evidence.count_precision, 'EXACT');
  assert.equal(evidence.persistence_state, 'IN_MEMORY_ONLY');
  assert.equal(evidence.coverage_impact, 'OBSERVED_GAP');
  assert.equal(evidence.native_event, false);
  assert.equal(execJsonDropEvidence({ droppedLines: 0 }, context), null);
  const unknownCount = createGapEvidence({ source: 'codex_exec_json', reason: 'OVERSIZED_JSONL_RECORD', observedAt: '2026-12-17T00:00:00Z', droppedRecordCount: null });
  assert.equal(unknownCount.dropped_record_count, null);
  assert.equal(unknownCount.count_precision, 'UNKNOWN');
  assert.throws(() => createGapEvidence({ source: 'codex_exec_json', reason: 'OVERSIZED_JSONL_RECORD', observedAt: 'bad-date', droppedRecordCount: 2 }), /requires source/);
});

test('H5 separates native sequence anomalies from append order and keeps completeness unknown', () => {
  const evaluate = records => assessNativeSequence(records);
  const contiguous = evaluate([{ source: 'a', epoch: 'c1', native_sequence: 4, append_sequence: 1 }, { source: 'a', epoch: 'c1', native_sequence: 5, append_sequence: 2 }]);
  assert.equal(contiguous.epochs[0].native_continuity, 'CONTIGUOUS_NATIVE_SEQUENCE_OBSERVED');
  assert.equal(contiguous.epochs[0].append_order, 'CONTIGUOUS_APPEND_ORDER');
  assert.equal(contiguous.source_completeness, 'NOT_ESTABLISHED_BY_SEQUENCE_OBSERVATIONS');
  assert.equal(evaluate([{ source: 'a', epoch: 'c1', native_sequence: 4, append_sequence: 1 }, { source: 'a', epoch: 'c1', native_sequence: 6, append_sequence: 2 }]).epochs[0].native_continuity, 'SEQUENCE_GAP');
  assert.equal(evaluate([{ source: 'a', epoch: 'c1', native_sequence: 4, append_sequence: 1 }, { source: 'a', epoch: 'c1', native_sequence: 4, append_sequence: 2 }]).epochs[0].native_continuity, 'DUPLICATE_SEQUENCE');
  assert.equal(evaluate([{ source: 'a', epoch: 'c1', native_sequence: 5, append_sequence: 1 }, { source: 'a', epoch: 'c1', native_sequence: 4, append_sequence: 2 }]).epochs[0].native_continuity, 'OUT_OF_ORDER');
  const reconnect = evaluate([{ source: 'a', epoch: 'connection-1', native_sequence: 8, append_sequence: 1 }, { source: 'a', epoch: 'connection-2', native_sequence: 1, append_sequence: 2 }]);
  assert.equal(reconnect.reconnection_or_restart_present, true);
  assert.equal(reconnect.source_completeness, 'NOT_ESTABLISHED_BY_SEQUENCE_OBSERVATIONS');
  assert.equal(evaluate([{ source: 'a', epoch: 'worker-restart', native_sequence: null, append_sequence: 1 }]).epochs[0].native_continuity, 'UNKNOWN');
  const crossSource = evaluate([{ source: 'a', epoch: 'c1', native_sequence: 88, append_sequence: 1 }, { source: 'b', epoch: 'c1', native_sequence: 2, append_sequence: 2 }]);
  assert.equal(crossSource.epochs.length, 2);
  assert.equal(crossSource.cross_source_ordering, 'NOT_COMPARABLE');
});

test('observed gap evidence invalidates negative closed-world inference while positive lower bounds remain provable', () => {
  const gapFor = fixture => createGapEvidence({
    source: 'codex_exec_json', session: fixture.events[0].session_id,
    reason: 'OVERSIZED_JSONL_RECORD', observedAt: '2026-12-17T00:00:00Z',
    affectedScope: fixture.analysis_targets[0].scope.thread_id.value, droppedRecordCount: 1,
    persistenceState: 'IN_MEMORY_ONLY'
  });
  const negativeBase = buildFixtureById('normal-single-tool-operation');
  const negativeApplied = applyObservedGapToCoverage(negativeBase, gapFor(negativeBase));
  assert.equal(negativeApplied.invalidated_coverage_ids.length, 1);
  assert.equal(runOfflineReplay(negativeApplied.fixture).analysis_results[0].truth_value, 'UNKNOWN');
  const positiveBase = buildFixtureById('count-over-limit');
  const positiveApplied = applyObservedGapToCoverage(positiveBase, gapFor(positiveBase));
  assert.equal(positiveApplied.invalidated_coverage_ids.length, 1);
  const positiveResult = runOfflineReplay(positiveApplied.fixture).analysis_results[0];
  assert.equal(positiveResult.truth_value, 'TRUE');
  assert.equal(positiveResult.evaluation_status, 'PARTIAL');
  assert.throws(() => applyObservedGapToCoverage(negativeBase, { evidence_type: 'native_event' }), /only observed research gap evidence/);
});
