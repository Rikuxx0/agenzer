'use strict';

const { buildFixtureById, makeEvent } = require('../phase-1.5/fixtures');
const { getContractById } = require('../phase-1.5/source-contracts');
const { targetScope } = require('../phase-1.5/identity');
const { buildPolicy } = require('../phase-1.5/model-input');
const { applyCorrectedTerminalMapping } = require('./mapper-correction');

const APP_SERVER_V2_ID = 'codex_app_server/common-event-0.2.0/adapter-0.2.0';

function appServerV2CountFixture({ includeUnknownTurn = false, legacyFailed = false } = {}) {
  const fixture = buildFixtureById('normal-single-tool-operation');
  const contract = getContractById(APP_SERVER_V2_ID);
  const connectionId = 'phase-1.8-synthetic-connection';
  const oldTarget = fixture.analysis_targets[0];
  const sessionId = oldTarget.scope.session_id.value;
  const nativeSessionId = 'native-thread-1';
  const turnId = 'turn-1';
  fixture.events.forEach(event => {
    event.source.type = contract.source_type;
    event.source.adapter_version = contract.adapter_version;
    event.metadata.connection_id = connectionId;
    event.native_session_id = nativeSessionId;
  });
  const scope = targetScope(contract, { session_id: sessionId, native_session_id: nativeSessionId, connection_id: connectionId, turn_id: turnId, operation_id: null });
  oldTarget.contract_id = contract.contract_id;
  oldTarget.source_contract_ids = [contract.contract_id];
  oldTarget.scope = scope;
  const oldPolicy = fixture.policies[0];
  fixture.policies[0] = buildPolicy({
    policy_id: oldPolicy.policy_id, version: oldPolicy.version, scope,
    max_operation_count: oldPolicy.max_operation_count, approval_required: oldPolicy.approval_required,
    approval_channels: oldPolicy.approval_channels, required_actor_id: oldPolicy.required_actor_id,
    valid_from_sequence: oldPolicy.valid_from_sequence, valid_until_sequence: oldPolicy.valid_until_sequence
  });
  fixture.coverage_assertions.forEach(assertion => {
    assertion.source_contract_id = contract.contract_id;
    assertion.scope = scope;
  });
  if (includeUnknownTurn || legacyFailed) {
    const sequence = fixture.events.length + 1;
    let terminal = makeEvent(fixture.fixture_id, 'terminal-turn', {
      sourceType: 'codex_app_server', eventType: 'TURN_FAILED', sessionId,
      threadId: nativeSessionId, connectionId, turnId, sequence,
      payload: {}, executionStatus: legacyFailed ? 'UNKNOWN' : 'FAILED'
    });
    if (includeUnknownTurn) terminal = applyCorrectedTerminalMapping(terminal, 'future-terminal-status');
    else terminal.source.adapter_version = '0.1.0';
    terminal.sequence_number = sequence;
    fixture.events.push(terminal);
    fixture.coverage_assertions.forEach(assertion => { assertion.observation_window.end_collection_sequence = sequence; });
    fixture.event_labels[legacyFailed ? 'legacy-ambiguous-turn' : 'unknown-turn'] = terminal.event_id;
  }
  return fixture;
}

module.exports = { APP_SERVER_V2_ID, appServerV2CountFixture };
