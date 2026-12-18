'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { makeEvent, SOURCE } = require('../phase-1.5/fixtures');
const { resolveSourceContract, REGISTRY_V2, getRegistryDigest } = require('../phase-1.5/source-contracts');
const { extractRuntimeFacts } = require('../phase-1.5/fact-adapter');
const { makeOperationKey } = require('../phase-1.5/identity');
const { getContractById } = require('../phase-1.5/source-contracts');
const { applyCorrectedTerminalMapping } = require('./mapper-correction');
const { resolveWithRegistryDigest, classifyLegacyEvent } = require('./compatibility');
const { APP_SERVER_V2_ID } = require('./fixtures');

const V2 = REGISTRY_V2.schema_version;

function heartbeat(label, overrides = {}) {
  return makeEvent('phase-1-8-adversarial', label, Object.assign({ sourceType: SOURCE.lifecycle, eventType: 'MONITOR_HEARTBEAT', sequence: 1, payload: { monitor_pid: 42 } }, overrides));
}

test('unsupported lifecycle and spoofed source versions do not produce runtime facts', () => {
  const unknown = heartbeat('future-lifecycle', { eventType: 'MONITOR_RESTARTED' });
  const versionSpoof = heartbeat('bad-version'); versionSpoof.source.adapter_version = '9.9.9';
  for (const event of [unknown, versionSpoof]) {
    assert.equal(resolveSourceContract(event, V2).supported, false);
    assert.equal(extractRuntimeFacts([event], { contractRegistryVersion: V2 }).facts.length, 0);
  }
});

test('registry digest mismatch fails closed before contract resolution', () => {
  const event = heartbeat('digest-mismatch');
  assert.equal(resolveWithRegistryDigest(event, V2, '0'.repeat(64)).code, 'CONTRACT_DIGEST_MISMATCH');
  assert.equal(resolveWithRegistryDigest(event, V2, getRegistryDigest(V2)).supported, true);
});

test('duplicate heartbeats remain observations and cross-session events remain isolated', () => {
  const one = heartbeat('dup-one');
  const duplicate = structuredClone(one);
  const otherSession = heartbeat('cross-session', { sequence: 1 });
  otherSession.session_id = 'b7d6d719-3a84-4548-a887-10ce773dd765';
  otherSession.event_id = '658a5830-cb25-43d1-9f15-6c164d5521d2';
  const extraction = extractRuntimeFacts([one, duplicate, otherSession], { contractRegistryVersion: V2 });
  assert.equal(extraction.duplicate_event_count, 1);
  assert.equal(extraction.facts.length, 2);
  assert.ok(extraction.facts.every(row => row.fact.predicate === 'EventObserved'));
  assert.notEqual(extraction.facts[0].fact.scope.session_id.value, extraction.facts[1].fact.scope.session_id.value);
});

test('duplicate IDs with conflicting bytes and conflicting terminal statuses do not become failure facts', () => {
  const event = heartbeat('id-conflict');
  const conflicting = structuredClone(event); conflicting.payload.monitor_pid = 999;
  assert.throws(() => extractRuntimeFacts([event, conflicting], { contractRegistryVersion: V2 }), { code: 'EVENT_ID_CONFLICT' });

  const base = makeEvent('phase-1-8-adversarial', 'conflicting-terminal', { sourceType: SOURCE.app, eventType: 'TURN_COMPLETED', sequence: 1 });
  base.source.adapter_version = '0.2.0';
  const completed = applyCorrectedTerminalMapping(base, 'completed');
  const failed = applyCorrectedTerminalMapping(base, 'failed');
  failed.event_id = '92a6eb88-961d-41f3-9481-e6c54e56d5f5';
  failed.sequence_number = 2;
  completed.source.native_event_id = failed.source.native_event_id = 'same-native-terminal';
  const rows = extractRuntimeFacts([completed, failed], { contractRegistryVersion: V2 });
  assert.equal(rows.facts.filter(row => row.fact.predicate === 'ToolFailureReported').length, 0);
  assert.equal(rows.possible_native_duplicates.length, 1);
});

test('cross-source identity collision does not merge namespaces', () => {
  const app = makeEvent('phase-1-8-adversarial', 'app-start', { sourceType: SOURCE.app, eventType: 'TOOL_STARTED', connectionId: 'conn-a', payload: { item_type: 'command_execution' } });
  app.source.adapter_version = '0.2.0';
  const exec = makeEvent('phase-1-8-adversarial', 'exec-start', { sourceType: SOURCE.exec, eventType: 'TOOL_STARTED', payload: { item_type: 'command_execution' } });
  const appKey = makeOperationKey(getContractById(APP_SERVER_V2_ID), app);
  const execKey = makeOperationKey(getContractById('codex_exec_json/common-event-0.2.0/adapter-0.1.0'), exec);
  assert.notEqual(appKey.namespace, execKey.namespace);
  assert.notEqual(appKey.value, execKey.value);
});

test('legacy adapter 0.1.0 TURN_FAILED with UNKNOWN is ambiguous and requires original evidence', () => {
  const legacy = makeEvent('phase-1-8-adversarial', 'legacy-unknown', { sourceType: SOURCE.app, eventType: 'TURN_FAILED', executionStatus: 'UNKNOWN' });
  assert.equal(classifyLegacyEvent(legacy).status, 'AMBIGUOUS_LEGACY_EVENT');
  assert.equal(classifyLegacyEvent(legacy).action, 'REQUIRES_ORIGINAL_NATIVE_EVIDENCE');
});
