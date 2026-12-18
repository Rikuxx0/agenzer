'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { normalizeExecEvent } = require('../../../apps/monitor/codex-exec-json');
const { mapAppServerMessage } = require('../../../apps/monitor/codex-app-server-protocol');
const { normalizeHookInput } = require('../../../apps/monitor/codex-hook');
const { resolveSourceContract } = require('../phase-1.5/source-contracts');
const { buildFixtureById, makeEvent, SOURCE } = require('../phase-1.5/fixtures');
const { makeOperationKey } = require('../phase-1.5/identity');
const { getContractById } = require('../phase-1.5/source-contracts');

const sessionId = '12b6a4d1-4d54-4a01-8d13-2c52083ed1f3';
function appContext(connectionId = 'conn-a') {
  return { sessionId, nativeSessionId: 'thread-a', connectionId, captureMode: 'metadata', pendingClientRequests: new Map(), pendingServerRequests: new Map(), onGap() {} };
}

test('pure Exec JSON normalizer maps lifecycle semantics and retains missing native identity as null', () => {
  const context = { sessionId, captureMode: 'metadata', nativeSessionId: null, agentVersion: 'fixture-agent' };
  const valid = normalizeExecEvent({ type: 'item.started', turn_id: 'turn-a', item: { type: 'command_execution', id: 'item-a', name: 'Bash' } }, context);
  assert.equal(valid.event_type, 'TOOL_STARTED');
  assert.equal(valid.execution_status, 'RUNNING');
  assert.equal(valid.native_session_id, null);
  assert.equal(valid.correlation.item_id, 'item-a');
  assert.equal(valid.occurred_at, null);
  assert.ok(Number.isFinite(Date.parse(valid.observed_at)));

  const unsupported = normalizeExecEvent({ type: 'future.event', item: {} }, context);
  assert.equal(unsupported.event_type, 'UNKNOWN');
  assert.equal(resolveSourceContract(unsupported).supported, true);
});

test('Exec JSON identical native inputs receive distinct event IDs; duplicate suppression is not in the pure mapper', () => {
  const input = { type: 'item.started', thread_id: 'thread-a', turn_id: 'turn-a', item: { type: 'command_execution', id: 'item-a' } };
  const first = normalizeExecEvent(input, { sessionId, captureMode: 'metadata' });
  const repeated = normalizeExecEvent(input, { sessionId, captureMode: 'metadata' });
  assert.notEqual(first.event_id, repeated.event_id);
  const changed = normalizeExecEvent({ ...input, type: 'item.failed' }, { sessionId, captureMode: 'metadata' });
  assert.equal(changed.correlation.item_id, first.correlation.item_id);
  assert.equal(changed.event_type, 'TOOL_FAILED');
});

test('pure detailed normalizers expose redaction and truncation flags without returning source payloads in analysis', () => {
  const redacted = normalizeExecEvent({ type: 'item.started', item: { type: 'command_execution', id: 'item-a', command: 'api_key=synthetic-secret' } }, { sessionId, captureMode: 'detailed' });
  assert.equal(redacted.data_capture.redacted, true);
  assert.ok(!JSON.stringify(redacted).includes('synthetic-secret'));
  const truncated = normalizeExecEvent({ type: 'item.completed', item: { type: 'command_execution', id: 'item-a', output: 'x'.repeat(70 * 1024) } }, { sessionId, captureMode: 'detailed' });
  assert.equal(truncated.data_capture.truncated, true);
});

test('App Server mapper preserves connection namespace and unknown turn status neutrally', () => {
  const message = { method: 'turn/completed', params: { threadId: 'thread-a', turn: { id: 'turn-a', items: [], status: 'future-status' } } };
  const eventA = mapAppServerMessage(message, appContext('conn-a'))[0];
  const eventB = mapAppServerMessage(message, appContext('conn-b'))[0];
  assert.equal(eventA.source.adapter_version, '0.3.0');
  assert.equal(eventA.event_type, 'TURN_STATUS_UNKNOWN');
  assert.equal(eventA.execution_status, 'UNKNOWN');
  assert.equal(eventA.payload.native_turn_status, 'future-status');
  assert.equal(eventA.payload.native_turn_status_state, 'UNSUPPORTED');
  assert.equal(eventA.payload.native_turn_message_state, 'VALID');
  assert.equal(eventA.occurred_at, null);
  assert.equal(eventA.metadata.connection_id, 'conn-a');
  assert.equal(eventB.metadata.connection_id, 'conn-b');
  assert.notEqual(eventA.event_id, eventB.event_id);
});

test('App Server reconnect starts without inherited pending approval linkage', () => {
  const firstConnection = appContext('conn-a');
  const request = mapAppServerMessage({ method: 'item/requestApproval', id: 'rpc-1', params: { threadId: 'thread-a', turnId: 'turn-a', itemId: 'item-a' } }, firstConnection);
  assert.equal(request[0].event_type, 'APPROVAL_REQUESTED');
  const afterReconnect = appContext('conn-b');
  assert.deepEqual(mapAppServerMessage({ id: 'rpc-1', result: { decision: 'accept' } }, afterReconnect), []);
});

test('Hook normalizer separates proposal from completion and its source does not claim approval response', () => {
  const contextId = randomUUID();
  const proposal = normalizeHookInput({ session_id: 'native-session', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_use_id: 'use-1' }, contextId, '2026-01-01T00:00:00.000Z');
  const completion = normalizeHookInput({ session_id: 'native-session', hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_use_id: 'use-1' }, contextId, '2026-01-01T00:00:01.000Z');
  assert.equal(proposal.event_type, 'TOOL_REQUESTED');
  assert.equal(proposal.execution_status, 'PROPOSED');
  assert.equal(completion.event_type, 'TOOL_COMPLETED');
  assert.equal(completion.execution_status, 'COMPLETED');
  assert.equal(proposal.sequence_number, undefined);
  assert.equal(proposal.source.native_event_id, null);
  assert.equal(proposal.occurred_at, null);
  assert.equal(resolveSourceContract(proposal).supported, true);
});

test('exact contract resolver rejects a changed adapter version and native IDs alone do not cross namespaces', () => {
  const fixture = buildFixtureById('normal-single-tool-operation');
  const event = fixture.events[0];
  const versionSpoof = structuredClone(event);
  versionSpoof.source.adapter_version = '99.0.0';
  assert.equal(resolveSourceContract(versionSpoof).status, 'UNSUPPORTED');

  const otherSession = structuredClone(event);
  otherSession.session_id = randomUUID();
  assert.notEqual(otherSession.session_id, event.session_id);
  assert.equal(otherSession.correlation.item_id, event.correlation.item_id);
  const contract = getContractById(resolveSourceContract(event).contract.contract_id);
  assert.notEqual(makeOperationKey(contract, event).value, makeOperationKey(contract, otherSession).value);
});

test('active lifecycle registry includes heartbeat while historical Registry V1 preserves its omission', () => {
  const heartbeat = makeEvent('phase-1-7-static', 'heartbeat', { sourceType: SOURCE.lifecycle, eventType: 'MONITOR_HEARTBEAT' });
  assert.equal(resolveSourceContract(heartbeat).supported, true);
  assert.equal(resolveSourceContract(heartbeat).contract.version, '1.1.0');
  assert.equal(resolveSourceContract(heartbeat, 'source-contract-registry.v1').supported, false);
  assert.equal(resolveSourceContract(heartbeat, 'source-contract-registry.v1').code, 'EVENT_TYPE_UNSUPPORTED');
});
