'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { mapAppServerMessage } = require('../apps/monitor/codex-app-server-protocol');
const { classifyTurnOutcome, mapNativeTurnStatus, TurnOutcomeTracker } = require('../packages/analysis-core/turn-outcome');
const { AppServerRuntime } = require('../apps/cli/app-server-bridge');
const { appendSessionEvent, readSession } = require('../apps/monitor/storage');
const { EngineConnector } = require('../apps/monitor/prediction/connector');
const { reconstructObservableState } = require('../packages/analysis-core/state');
const { extractRuntimeFacts, DERIVATION_RULE_VERSION } = require('../packages/rule-eval-lab/phase-1.5/fact-adapter');
const { REGISTRY, REGISTRY_V2, REGISTRY_V3, REGISTRY_V4, ACTIVE_REGISTRY_VERSION, getRegistryDigest } = require('../packages/rule-eval-lab/phase-1.5/source-contracts');
const { runOfflineReplay } = require('../packages/rule-eval-lab/phase-1.5/replay');
const { validateEvent } = require('../packages/rule-eval-lab/phase-1.5/event-schema');
const { appServerV2CountFixture } = require('../packages/rule-eval-lab/phase-1.8/fixtures');
const { applyCorrectedTerminalMapping } = require('../packages/rule-eval-lab/phase-1.8/mapper-correction');

const SESSION_ID = '12b6a4d1-4d54-4a01-8d13-2c52083ed1f3';
const APP_SERVER_V4_ID = 'codex_app_server/common-event-0.2.0/adapter-0.3.0/contract-1.0.0';

function context(connectionId = 'phase-1.9-connection') {
  return { sessionId: SESSION_ID, nativeSessionId: 'thread-1.9', connectionId, captureMode: 'metadata', pendingClientRequests: new Map(), pendingServerRequests: new Map() };
}

function mappedStatus(status, { present = status !== undefined, turn = true, connectionId = 'phase-1.9-connection' } = {}) {
  const params = { threadId: 'thread-1.9' };
  if (turn === true) params.turn = { id: 'turn-1.9', items: [], ...(present ? { status } : {}) };
  else if (turn !== false) params.turn = turn;
  return mapAppServerMessage({ method: 'turn/completed', params }, context(connectionId), 'server_to_client')[0];
}

function bridge(sessionId = SESSION_ID) {
  return new AppServerRuntime({
    directory: '', upstreamSocket: '', bridgeSocket: '', serverProcess: {}, listener: null,
    onConnection() {}, onMessage() {}, onGap() {}, sessionId
  });
}

function persisted(event, sequence = 1) {
  return { ...event, sequence_number: sequence };
}

test('production App Server mapper maps known statuses and preserves unknown status evidence', () => {
  const expected = [
    ['completed', 'TURN_COMPLETED', 'COMPLETED'],
    ['failed', 'TURN_FAILED', 'FAILED'],
    ['interrupted', 'TURN_INTERRUPTED', 'CANCELLED']
  ];
  for (const [native, type, status] of expected) {
    const event = mappedStatus(native);
    assert.equal(event.source.adapter_version, '0.3.0');
    assert.equal(event.event_type, type);
    assert.equal(event.execution_status, status);
    assert.equal(event.payload.native_turn_status, native);
    assert.equal(event.payload.native_turn_status_state, 'KNOWN');
    validateEvent(persisted(event), 0);
    assert.equal(classifyTurnOutcome(event).outcome, type === 'TURN_COMPLETED' ? 'CONFIRMED_SUCCESS' : type === 'TURN_FAILED' ? 'CONFIRMED_FAILURE' : 'CONFIRMED_INTERRUPTION');
  }
  const future = mappedStatus('future-terminal-state');
  assert.equal(future.event_type, 'TURN_STATUS_UNKNOWN');
  assert.equal(future.execution_status, 'UNKNOWN');
  assert.equal(future.payload.native_turn_status, 'future-terminal-state');
  assert.equal(classifyTurnOutcome(future).outcome, 'UNKNOWN_TERMINAL');
  for (const prototypeKey of ['toString', 'constructor', '__proto__']) {
    const event = mappedStatus(prototypeKey);
    assert.equal(event.event_type, 'TURN_STATUS_UNKNOWN');
    assert.equal(event.execution_status, 'UNKNOWN');
    assert.equal(classifyTurnOutcome(event).outcome, 'UNKNOWN_TERMINAL');
  }
  const missing = mappedStatus(undefined, { present: false });
  assert.equal(missing.event_type, 'TURN_STATUS_UNKNOWN');
  assert.equal(missing.payload.native_turn_status_state, 'MISSING');
  const nullStatus = mappedStatus(null);
  assert.equal(nullStatus.event_type, 'TURN_STATUS_UNKNOWN');
  assert.equal(nullStatus.payload.native_turn_status_state, 'INVALID_TYPE');
  assert.equal(nullStatus.payload.native_turn_status_type, 'null');
  validateEvent(persisted(nullStatus), 0);
  const objectStatus = mappedStatus({ status: 'failed' });
  assert.equal(objectStatus.event_type, 'TURN_STATUS_UNKNOWN');
  assert.equal(objectStatus.payload.native_turn_status_state, 'INVALID_TYPE');
  const secretLikeStatus = mappedStatus('api_key=synthetic-secret');
  assert.equal(secretLikeStatus.event_type, 'TURN_STATUS_UNKNOWN');
  assert.equal(JSON.stringify(secretLikeStatus).includes('synthetic-secret'), false);
  const oversized = mappedStatus('z'.repeat(4096));
  assert.equal(oversized.event_type, 'TURN_STATUS_UNKNOWN');
  assert.equal(oversized.payload.native_turn_status.length, 128);
  assert.equal(oversized.payload.native_turn_status_state, 'TRUNCATED_UNSUPPORTED');
  assert.equal(classifyTurnOutcome(oversized).outcome, 'UNKNOWN_TERMINAL');
  const malformedTurn = mappedStatus(undefined, { turn: null });
  assert.equal(malformedTurn.event_type, 'TURN_STATUS_UNKNOWN');
  assert.equal(malformedTurn.payload.native_turn_status_state, 'MALFORMED_TURN');
  assert.equal(classifyTurnOutcome(malformedTurn).outcome, 'UNKNOWN_TERMINAL');
  const activeStatusInTerminalMessage = mappedStatus('inProgress');
  assert.equal(activeStatusInTerminalMessage.event_type, 'TURN_STATUS_UNKNOWN');
  assert.equal(activeStatusInTerminalMessage.payload.native_turn_status_state, 'UNSUPPORTED');
});

test('outcome classifier validates source version, native status, event type, and execution status', () => {
  const failed = mappedStatus('failed');
  assert.equal(classifyTurnOutcome({ ...failed, execution_status: 'COMPLETED' }).outcome, 'PROTOCOL_ERROR');
  assert.equal(classifyTurnOutcome({ ...failed, event_type: 'TURN_COMPLETED' }).outcome, 'PROTOCOL_ERROR');
  assert.equal(classifyTurnOutcome({ ...failed, source: { ...failed.source, adapter_version: '99.0.0' } }).outcome, 'UNSUPPORTED_VERSION');
  assert.equal(classifyTurnOutcome({ ...failed, schema_version: '99.0.0' }).outcome, 'PROTOCOL_ERROR');
  assert.equal(classifyTurnOutcome({ ...failed, source: { type: 'codex_app_server', adapter_version: '0.1.0' }, execution_status: 'UNKNOWN' }).outcome, 'UNKNOWN_TERMINAL');
  assert.equal(classifyTurnOutcome({ ...failed, source: { type: 'codex_app_server', adapter_version: '0.1.0' } }).outcome, 'CONFIRMED_FAILURE');
  assert.deepEqual(classifyTurnOutcome(null).outcome, 'NO_TERMINAL_OBSERVED');
  assert.equal(mapNativeTurnStatus({ status: 'failed' }).event_type, 'TURN_STATUS_UNKNOWN');
});

test('Bridge preserves unknown, duplicate, conflicting, out-of-order, reconnect, and session boundaries', () => {
  const runtime = bridge();
  const connection = 'connection-a';
  const start = mapAppServerMessage({ method: 'turn/started', params: { threadId: 'thread-1.9', turn: { id: 'turn-1.9', status: 'inProgress' } } }, context(connection), 'server_to_client')[0];
  runtime.observeTurnEvent(start, connection);
  assert.equal(runtime.getTurnState({ sessionId: SESSION_ID, connectionId: connection, threadId: 'thread-1.9', turnId: 'turn-1.9' }).state, 'RUNNING');
  const unknown = mappedStatus('future-status', { connectionId: connection });
  runtime.observeTurnEvent(unknown, connection);
  runtime.observeTurnEvent(unknown, connection);
  let state = runtime.getTurnState({ sessionId: SESSION_ID, connectionId: connection, threadId: 'thread-1.9', turnId: 'turn-1.9' });
  assert.equal(state.state, 'UNKNOWN_TERMINAL');
  const lateStart = { ...start, event_id: crypto.randomUUID(), observed_at: new Date().toISOString() };
  runtime.observeTurnEvent(lateStart, connection);
  assert.equal(runtime.getTurnState({ sessionId: SESSION_ID, connectionId: connection, threadId: 'thread-1.9', turnId: 'turn-1.9' }).state, 'UNKNOWN_TERMINAL');
  const otherConnection = 'connection-reconnected';
  assert.equal(runtime.getTurnState({ sessionId: SESSION_ID, connectionId: otherConnection, threadId: 'thread-1.9', turnId: 'turn-1.9' }).outcome, 'NO_TERMINAL_OBSERVED');
  runtime.observeTurnEvent({ ...mappedStatus('completed', { connectionId: connection }), session_id: crypto.randomUUID() }, connection);
  assert.equal(runtime.getTurnState({ sessionId: SESSION_ID, connectionId: connection, threadId: 'thread-1.9', turnId: 'turn-1.9' }).state, 'UNKNOWN_TERMINAL');

  const conflictRuntime = bridge();
  conflictRuntime.observeTurnEvent(mappedStatus('completed', { connectionId: connection }), connection);
  conflictRuntime.observeTurnEvent(mappedStatus('failed', { connectionId: connection }), connection);
  assert.equal(conflictRuntime.getTurnState({ sessionId: SESSION_ID, connectionId: connection, threadId: 'thread-1.9', turnId: 'turn-1.9' }).state, 'CONFLICT');
  const noTerminal = conflictRuntime.getTurnState({ sessionId: SESSION_ID, connectionId: 'connection-timeout', threadId: 'thread-1.9', turnId: 'turn-timeout' });
  assert.equal(noTerminal.state, 'UNKNOWN');
  assert.equal(noTerminal.outcome, 'NO_TERMINAL_OBSERVED');
});

test('Bridge interrupt requests never treat unknown, unsupported, or conflicting terminal outcomes as running', () => {
  const runtime = bridge();
  const connectionId = 'interrupt-connection';
  let sent = 0;
  runtime.activeConnection = {
    connectionId, client: { destroyed: false }, upstream: { destroyed: false },
    responseGate: { sendInternalRequest() { sent++; throw new Error('must not send'); } }
  };
  runtime.observeTurnEvent(mappedStatus('future-status', { connectionId }), connectionId);
  const result = runtime.requestTurnInterrupt({ sessionId: SESSION_ID, connectionId, threadId: 'thread-1.9', turnId: 'turn-1.9', reason: 'synthetic' });
  assert.equal(result.state, 'UNKNOWN_TERMINAL');
  const spoofed = { ...mappedStatus('failed', { connectionId }), source: { type: 'codex_app_server', adapter_version: '99.0.0' } };
  runtime.observeTurnEvent(spoofed, connectionId);
  assert.equal(runtime.getTurnState({ sessionId: SESSION_ID, connectionId, threadId: 'thread-1.9', turnId: 'turn-1.9' }).state, 'CONFLICT');
  assert.equal(sent, 0);
});

test('persisted and reloaded mapper event retains outcome provenance and collection metadata', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agenzer-phase19-store-'));
  try {
    const mapped = mappedStatus('future-status');
    const saved = appendSessionEvent(root, SESSION_ID, mapped);
    const loaded = readSession(root, SESSION_ID).events[0];
    assert.equal(loaded.event_type, 'TURN_STATUS_UNKNOWN');
    assert.equal(loaded.execution_status, 'UNKNOWN');
    assert.equal(loaded.schema_version, '0.2.0');
    assert.equal(loaded.source.adapter_version, '0.3.0');
    assert.equal(loaded.source.native_event_id, mapped.source.native_event_id);
    assert.equal(loaded.native_session_id, 'thread-1.9');
    assert.equal(loaded.correlation.turn_id, 'turn-1.9');
    assert.equal(loaded.payload.native_turn_status, 'future-status');
    assert.equal(loaded.payload.native_turn_status_state, 'UNSUPPORTED');
    assert.equal(loaded.sequence_number, 1);
    assert.equal(saved.persisted_at, loaded.persisted_at);
    assert.equal(loaded.observed_at, mapped.observed_at);
    assert.deepEqual(loaded.data_capture, mapped.data_capture);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Prediction Connector and Analysis Core retain an unknown terminal as unresolved state', () => {
  const event = persisted(mappedStatus('future-status'), 4);
  const connector = Object.create(EngineConnector.prototype);
  connector.turnStates = new Map();
  connector.recordTurnState(event);
  assert.equal(connector.turnStates.values().next().value.state, 'UNKNOWN_TERMINAL');
  assert.equal(reconstructObservableState([event]).current_turn_status, 'OBSERVED_TERMINAL_UNKNOWN');
  const failed = persisted(mappedStatus('failed'), 5);
  assert.equal(reconstructObservableState([failed]).current_turn_status, 'OBSERVED_FAILED');
});

test('Fact extraction keeps unknown, confirmed terminal, legacy ambiguous, and malformed outcomes separate', () => {
  assert.equal(ACTIVE_REGISTRY_VERSION, REGISTRY_V4.schema_version);
  assert.equal(getRegistryDigest(REGISTRY.schema_version), 'cd9ee5faf60e0acf5ab36906fbb643785bea3d3aafd82186d84f9034f5be5a26');
  assert.equal(getRegistryDigest(REGISTRY_V2.schema_version), '1b33162687cb6f8203b649ecd9dace6491052e2d90b0afd65e55e27dbb78442c');
  assert.equal(getRegistryDigest(REGISTRY_V3.schema_version), '046384ca9f46dfdaa4858c01f9b84f9c2c0fb59586e97d98e4b1c5442ff3f186');
  assert.notEqual(getRegistryDigest(REGISTRY_V3.schema_version), getRegistryDigest(REGISTRY_V2.schema_version));
  assert.equal(DERIVATION_RULE_VERSION, '1.0.0');
  const unknown = extractRuntimeFacts([persisted(mappedStatus('future-status'))]);
  assert.deepEqual(unknown.facts.map(row => row.fact.predicate), ['EventObserved']);
  assert.equal(unknown.resolved_events[0].result.contract.contract_id, APP_SERVER_V4_ID);
  assert.equal(unknown.diagnostics[0].code, 'TURN_OUTCOME_UNKNOWN');
  const knownFailure = extractRuntimeFacts([persisted(mappedStatus('failed'))]);
  assert.deepEqual(knownFailure.facts.map(row => row.fact.predicate), ['EventObserved']);
  const legacyEvent = persisted({
    ...mappedStatus('failed'), event_type: 'TURN_FAILED', execution_status: 'UNKNOWN',
    source: { type: 'codex_app_server', adapter_version: '0.1.0', native_event_id: 'legacy-native-turn' }, payload: {}
  });
  const legacy = extractRuntimeFacts([legacyEvent]);
  assert.deepEqual(legacy.facts.map(row => row.fact.predicate), ['EventObserved']);
  assert.equal(legacy.diagnostics[0].code, 'AMBIGUOUS_LEGACY_TURN_FAILURE');
  const malformed = extractRuntimeFacts([persisted({ ...mappedStatus('failed'), execution_status: 'COMPLETED' })]);
  assert.deepEqual(malformed.facts.map(row => row.fact.predicate), ['EventObserved']);
  assert.equal(malformed.diagnostics[0].code, 'TURN_OUTCOME_PROTOCOL_ERROR');
});

test('Model B count result is unchanged when the production unknown terminal is appended', () => {
  const v3Id = APP_SERVER_V4_ID;
  const rebind = fixture => {
    fixture.analysis_targets.forEach(target => { target.contract_id = v3Id; target.source_contract_ids = [v3Id]; });
    fixture.coverage_assertions.forEach(assertion => { assertion.source_contract_id = v3Id; });
    fixture.events.forEach(event => { if (event.source.type === 'codex_app_server') event.source.adapter_version = '0.3.0'; });
    return fixture;
  };
  const baseline = runOfflineReplay(rebind(appServerV2CountFixture()), { contractRegistryVersion: REGISTRY_V4.schema_version });
  const withUnknown = runOfflineReplay(rebind(appServerV2CountFixture({ includeUnknownTurn: true })), { contractRegistryVersion: REGISTRY_V4.schema_version });
  assert.equal(baseline.contract_registry_version, REGISTRY_V4.schema_version);
  assert.equal(withUnknown.runtime_facts.filter(fact => fact.predicate === 'EventObserved').length, baseline.runtime_facts.filter(fact => fact.predicate === 'EventObserved').length + 1);
  assert.deepEqual(
    { truth_value: withUnknown.analysis_results[0].truth_value, evaluation_status: withUnknown.analysis_results[0].evaluation_status },
    { truth_value: baseline.analysis_results[0].truth_value, evaluation_status: baseline.analysis_results[0].evaluation_status }
  );
  assert.equal(withUnknown.runtime_facts.filter(fact => fact.predicate === 'ToolFailureReported').length, 0);
});

test('CLI outcome tracker reports legacy ambiguity and turns conflicting terminal observations into unknown', () => {
  const tracker = new TurnOutcomeTracker();
  const legacy = { ...mappedStatus('failed'), event_type: 'TURN_FAILED', execution_status: 'UNKNOWN', source: { type: 'codex_app_server', adapter_version: '0.1.0' }, payload: {} };
  assert.equal(tracker.observe(legacy).outcome, 'UNKNOWN_TERMINAL');
  const isolated = new TurnOutcomeTracker();
  assert.equal(isolated.observe(mappedStatus('completed')).outcome, 'CONFIRMED_SUCCESS');
  assert.equal(isolated.observe(mappedStatus('failed')).outcome, 'CONFLICT');
});
