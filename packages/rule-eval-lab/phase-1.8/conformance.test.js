'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeExecEvent } = require('../../../apps/monitor/codex-exec-json');
const { mapAppServerMessage } = require('../../../apps/monitor/codex-app-server-protocol');
const { normalizeHookInput } = require('../../../apps/monitor/codex-hook');
const { validateEvent } = require('../phase-1.5/event-schema');
const { makeEvent, SOURCE } = require('../phase-1.5/fixtures');
const { resolveSourceContract, REGISTRY, REGISTRY_V2, REGISTRY_V3, REGISTRY_V4, getRegistryDigest, getContractById } = require('../phase-1.5/source-contracts');
const { extractRuntimeFacts } = require('../phase-1.5/fact-adapter');
const { mapNativeTurnStatus, applyCorrectedTerminalMapping } = require('./mapper-correction');
const { classifyLegacyEvent } = require('./compatibility');
const { P18_ORACLE } = require('./oracle');
const { APP_SERVER_V2_ID, appServerV2CountFixture } = require('./fixtures');

const sessionId = '12b6a4d1-4d54-4a01-8d13-2c52083ed1f3';
function appContext(connectionId = 'p18-connection') {
  return { sessionId, nativeSessionId: 'thread-p18', connectionId, captureMode: 'metadata', pendingClientRequests: new Map(), pendingServerRequests: new Map(), onGap() {} };
}
function terminalBase() {
  return makeEvent('phase-1-8', 'terminal', { sourceType: SOURCE.app, eventType: 'TURN_FAILED', sessionId, sequence: 1, executionStatus: 'UNKNOWN' });
}
function persisted(event, sequence = 1) {
  const copy = structuredClone(event);
  copy.sequence_number = sequence;
  validateEvent(copy, 0);
  return copy;
}

test('candidate mapper preserves all known native terminal meanings', () => {
  for (const [native, expected] of Object.entries({ completed: P18_ORACLE.statuses.completed, failed: P18_ORACLE.statuses.failed, interrupted: P18_ORACLE.statuses.interrupted })) {
    const result = mapNativeTurnStatus(native);
    assert.equal(result.event_type, expected.event_type);
    assert.equal(result.execution_status, expected.execution_status);
    assert.equal(result.native_turn_status, native);
  }
});

test('unknown, missing, malformed, and oversized statuses stay neutral and retain bounded provenance', () => {
  const unsupported = mapNativeTurnStatus('future-status');
  assert.deepEqual({ event_type: unsupported.event_type, execution_status: unsupported.execution_status }, { event_type: P18_ORACLE.statuses.unsupported.event_type, execution_status: P18_ORACLE.statuses.unsupported.execution_status });
  assert.equal(unsupported.native_turn_status, 'future-status');
  assert.equal(mapNativeTurnStatus(undefined).native_turn_status_state, 'MISSING');
  assert.equal(mapNativeTurnStatus(undefined, { present: false }).native_turn_status_state, 'MISSING');
  assert.equal(mapNativeTurnStatus(null).native_turn_status_state, 'INVALID_TYPE');
  const oversized = mapNativeTurnStatus('x'.repeat(4096));
  assert.equal(oversized.event_type, 'TURN_STATUS_UNKNOWN');
  assert.equal(oversized.native_turn_status.length, 128);
  assert.equal(oversized.native_turn_status_state, 'TRUNCATED_UNSUPPORTED');
});

test('production mapper 0.3.0 and preserved research correction emit versioned status-neutral events', () => {
  const actual = mapAppServerMessage({ method: 'turn/completed', params: { threadId: 'thread-p18', turn: { id: 'turn-p18', items: [], status: 'future-status' } } }, appContext())[0];
  assert.equal(actual.source.adapter_version, '0.3.0');
  assert.equal(actual.event_type, 'TURN_STATUS_UNKNOWN');
  assert.equal(actual.execution_status, 'UNKNOWN');
  assert.equal(actual.payload.native_turn_message_state, 'VALID');
  assert.equal(resolveSourceContract(actual, REGISTRY_V4.schema_version).supported, true);
  const corrected = persisted(applyCorrectedTerminalMapping(actual, 'future-status'));
  assert.equal(corrected.source.adapter_version, P18_ORACLE.invariants.adapter_version);
  assert.equal(corrected.event_type, 'TURN_STATUS_UNKNOWN');
  assert.equal(corrected.execution_status, 'UNKNOWN');
  assert.equal(corrected.payload.native_turn_status, 'future-status');
  assert.equal(corrected.schema_version, P18_ORACLE.invariants.common_event_schema_version);
  assert.equal(resolveSourceContract(corrected, REGISTRY_V2.schema_version).contract.contract_id, APP_SERVER_V2_ID);
});

test('App Server native identity absence, timestamp absence, duplicate observations, and reconnect are explicit', () => {
  const message = { method: 'turn/completed', params: { threadId: 'thread-p18', turn: { status: 'completed' } } };
  const first = mapAppServerMessage(message, appContext())[0];
  const second = mapAppServerMessage(message, appContext())[0];
  assert.equal(first.correlation.turn_id, null);
  assert.equal(first.occurred_at, null);
  assert.notEqual(first.event_id, second.event_id); // pure mapper does not deduplicate
  const requestContext = appContext('reconnected-a');
  mapAppServerMessage({ method: 'item/requestApproval', id: 'rpc-p18', params: { threadId: 'thread-p18', itemId: 'item-p18' } }, requestContext);
  assert.deepEqual(mapAppServerMessage({ id: 'rpc-p18', result: { decision: 'accept' } }, appContext('reconnected-b'), 'client_to_server'), []);
});

test('exact contract resolution keeps schema, adapter, event, and registry versions isolated', () => {
  const heartbeat = makeEvent('phase-1-8', 'heartbeat', { sourceType: SOURCE.lifecycle, eventType: 'MONITOR_HEARTBEAT', payload: { monitor_pid: 9001 } });
  assert.equal(resolveSourceContract(heartbeat).supported, true);
  assert.equal(resolveSourceContract(heartbeat, REGISTRY.schema_version).supported, false);
  const heartbeatV2 = resolveSourceContract(heartbeat, REGISTRY_V2.schema_version);
  assert.equal(heartbeatV2.supported, true);
  assert.equal(heartbeatV2.contract.version, '1.1.0');
  const wrongAdapter = structuredClone(heartbeat); wrongAdapter.source.adapter_version = '99.0.0';
  assert.equal(resolveSourceContract(wrongAdapter, REGISTRY_V2.schema_version).code, 'SOURCE_VERSION_UNSUPPORTED');
  const wrongRegistry = resolveSourceContract(heartbeat, 'source-contract-registry.v99');
  assert.equal(wrongRegistry.code, 'REGISTRY_VERSION_UNSUPPORTED');
  assert.equal(REGISTRY.schema_version, 'source-contract-registry.v1');
  assert.equal(getRegistryDigest(REGISTRY.schema_version), 'cd9ee5faf60e0acf5ab36906fbb643785bea3d3aafd82186d84f9034f5be5a26');
  assert.equal(getRegistryDigest(REGISTRY_V2.schema_version), '1b33162687cb6f8203b649ecd9dace6491052e2d90b0afd65e55e27dbb78442c');
  assert.notEqual(getRegistryDigest(REGISTRY_V2.schema_version), getRegistryDigest(REGISTRY.schema_version));
});

test('heartbeat produces EventObserved only and does not imply tool use or completeness', () => {
  const heartbeat = persisted(makeEvent('phase-1-8', 'heartbeat-fact', { sourceType: SOURCE.lifecycle, eventType: 'MONITOR_HEARTBEAT', sequence: 1, payload: { monitor_pid: 9001 } }));
  const extraction = extractRuntimeFacts([heartbeat], { contractRegistryVersion: REGISTRY_V2.schema_version });
  assert.deepEqual(extraction.facts.map(row => row.fact.predicate), P18_ORACLE.invariants.heartbeat_predicates);
  assert.equal(extraction.contract_registry_version, REGISTRY_V2.schema_version);
  assert.equal(extraction.facts[0].fact.coverage.state, 'UNKNOWN');
  assert.equal(extraction.facts[0].source_contract_version, '1.1.0');
  assert.equal(extraction.facts[0].fact.provenance.source_contract_id, getContractById(extraction.facts[0].fact.provenance.source_contract_id).contract_id);
});

test('Exec JSON and Hook pure normalizers retain redaction and truncation semantics', () => {
  const redacted = normalizeExecEvent({ type: 'item.started', item: { type: 'command_execution', id: 'i', command: 'api_key=synthetic-secret' } }, { sessionId, captureMode: 'detailed' });
  assert.equal(redacted.data_capture.redacted, true);
  assert.ok(!JSON.stringify(redacted).includes('synthetic-secret'));
  const truncated = normalizeExecEvent({ type: 'item.completed', item: { type: 'command_execution', id: 'i', output: 'x'.repeat(70 * 1024) } }, { sessionId, captureMode: 'detailed' });
  assert.equal(truncated.data_capture.truncated, true);
  const hook = normalizeHookInput({ session_id: 'native-hook-session', hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_use_id: 'hook-call' }, sessionId, '2026-01-01T00:00:00.000Z');
  assert.equal(hook.event_type, 'TOOL_COMPLETED');
  assert.equal(hook.source.native_event_id, null);
});

test('legacy ambiguous TURN_FAILED remains non-reusable as confirmed failure', () => {
  const legacy = Object.assign(terminalBase(), { event_type: 'TURN_FAILED', execution_status: 'UNKNOWN', source: { type: 'codex_app_server', adapter_version: '0.1.0', native_event_id: 'notification:turn/completed:legacy' } });
  const classification = classifyLegacyEvent(legacy);
  assert.equal(classification.status, P18_ORACLE.legacy_ambiguous_status);
  assert.equal(classification.action, 'REQUIRES_ORIGINAL_NATIVE_EVIDENCE');
});

test('V2 Model B count result is invariant to an unknown terminal turn observation', () => {
  const { runOfflineReplay } = require('../phase-1.5/replay');
  const baselineFixture = appServerV2CountFixture();
  const withUnknown = appServerV2CountFixture({ includeUnknownTurn: true });
  const baseline = runOfflineReplay(baselineFixture, { contractRegistryVersion: REGISTRY_V2.schema_version });
  const defaultRun = runOfflineReplay(baselineFixture, { contractRegistryVersion: REGISTRY_V2.schema_version });
  const changed = runOfflineReplay(withUnknown, { contractRegistryVersion: REGISTRY_V2.schema_version });
  assert.equal(defaultRun.contract_registry_version, REGISTRY_V2.schema_version);
  assert.deepEqual(defaultRun.analysis_results[0], baseline.analysis_results[0]);
  assert.deepEqual(
    { truth_value: changed.analysis_results[0].truth_value, evaluation_status: changed.analysis_results[0].evaluation_status },
    { truth_value: baseline.analysis_results[0].truth_value, evaluation_status: baseline.analysis_results[0].evaluation_status }
  );
  assert.deepEqual(changed.runtime_facts.filter(fact => fact.predicate === 'ToolStarted').length, 1);
  assert.deepEqual(changed.runtime_facts.filter(fact => fact.predicate === 'ToolFailureReported').length, 0);
  assert.deepEqual(changed.analysis_results[0].truth_value, P18_ORACLE.knownModelBCount.truth_value);
});
