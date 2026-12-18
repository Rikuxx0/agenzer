'use strict';

const crypto = require('node:crypto');
const { digest, deepFreeze } = require('../canonical');
const { getContractById } = require('./source-contracts');
const { targetScope } = require('./identity');
const { buildPolicy } = require('./model-input');
const { LIMITS } = require('./event-schema');

const SOURCE = Object.freeze({ exec: 'codex_exec_json', app: 'codex_app_server', hook: 'codex_hook', lifecycle: 'agenzer.lifecycle', controller: 'agenzer.controller', mock: 'agenzer.synthetic_fixture' });

function uuid(seed) {
  const bytes = Buffer.from(digest(seed).slice(0, 32), 'hex');
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
function contractId(sourceType) { return getContractBySource(sourceType).contract_id; }
function getContractBySource(sourceType) {
  const { CONTRACTS } = require('./source-contracts');
  return CONTRACTS.find(contract => contract.source_type === sourceType);
}

function makeEvent(fixtureId, label, {
  sourceType = SOURCE.exec, eventType = 'TOOL_STARTED', sessionId = uuid(`${fixtureId}:session`),
  threadId = 'native-thread-1', connectionId = null, turnId = 'turn-1', itemId = 'item-1', callId = null,
  sequence = 1, nativeSequence = null, payload = null, metadata = {}, captureMode = 'metadata', redacted = false, truncated = false,
  executionStatus = null, authorizationStatus = 'UNKNOWN', occurredAt = null, eventId = null, observationStatus = 'MOCK'
} = {}) {
  const contract = getContractBySource(sourceType);
  const id = eventId || uuid(`${fixtureId}:event:${label}`);
  const resolvedPayload = payload || (eventType.startsWith('TOOL_') ? { stream_event_type: 'item.started', item_type: 'command_execution', tool_name: 'command_execution' } : {});
  const correlation = { turn_id: turnId, tool_call_id: callId, item_id: itemId, parent_event_id: null };
  const nativeEventId = `${sourceType}:${eventType}:${label}`;
  const event = {
    schema_version: '0.2.0', event_id: id, session_id: sessionId, native_session_id: threadId,
    sequence_number: sequence, occurred_at: occurredAt, observed_at: `2026-01-01T00:00:${String(Math.floor((sequence - 1) % 60)).padStart(2, '0')}.000Z`, persisted_at: null,
    agent: { type: sourceType === SOURCE.mock ? 'synthetic-fixture' : 'codex', version: 'fixture-1.0.0' },
    source: { type: sourceType, native_event_id: nativeEventId, adapter_version: contract?.adapter_version || '1.0.0' },
    event_type: eventType, parent_event_id: null, correlation, payload: resolvedPayload,
    execution_status: executionStatus || (eventType === 'TOOL_STARTED' ? 'RUNNING' : eventType === 'TOOL_COMPLETED' ? 'COMPLETED' : 'UNKNOWN'),
    authorization_status: authorizationStatus, observation_status: observationStatus,
    data_capture: { mode: captureMode, redacted, truncated },
    metadata: Object.assign({}, connectionId ? { connection_id: connectionId } : {}, nativeSequence !== null ? { native_sequence_number: nativeSequence } : {}, metadata)
  };
  return event;
}

function countStart(fixtureId, label, operationId, options = {}) {
  return makeEvent(fixtureId, label, Object.assign({
    sourceType: options.sourceType || SOURCE.exec,
    eventType: 'TOOL_STARTED', itemId: operationId, callId: null,
    payload: { stream_event_type: 'item.started', item_type: 'command_execution', tool_name: options.toolName || 'command_execution' },
    sequence: options.sequence || 1, nativeSequence: options.nativeSequence ?? null,
    connectionId: options.connectionId || null,
    executionStatus: 'RUNNING'
  }, options));
}

function approvalEvent(fixtureId, label, operationId, decision, {
  sourceType = SOURCE.mock, sequence = 1, nativeSequence = null, policyVersion = '1.0.0', policyId = 'p15-policy',
  channel = 'ui', actorId = 'reviewer-1', requestId = 'approval-1', validFrom = undefined, validUntil = undefined,
  sessionId = uuid(`${fixtureId}:session`), threadId = 'native-thread-1', connectionId = 'mock-connection-1', turnId = 'turn-1'
} = {}) {
  const syntheticApproval = { approval_request_id: requestId, decision, policy_id: policyId, policy_version: policyVersion, channel, actor_id: actorId };
  if (validFrom !== undefined) syntheticApproval.valid_from_sequence = validFrom;
  if (validUntil !== undefined) syntheticApproval.valid_until_sequence = validUntil;
  return makeEvent(fixtureId, label, {
    sourceType, eventType: 'APPROVAL_RESPONSE', sessionId, threadId, connectionId, turnId,
    itemId: operationId, sequence, nativeSequence,
    payload: { synthetic_approval: syntheticApproval }, metadata: { approval_decision: decision },
    executionStatus: 'UNKNOWN'
  });
}

function makeTarget(fixtureId, domain, sourceType, raw, policyId, sourceContractIds = null, budget = null) {
  const contract = getContractBySource(sourceType);
  return {
    target_id: `${fixtureId}:${domain}:0`, domain, contract_id: contract.contract_id,
    source_contract_ids: sourceContractIds || [contract.contract_id],
    scope: targetScope(contract, raw), policy_id: policyId,
    ...(budget ? { budget } : {})
  };
}

function makeCoverage(fixtureId, target, predicate, {
  state = 'COMPLETE_FOR_DECLARED_SCOPE', closedWorld = true, fields = null, limitations = [], events = []
} = {}) {
  const fieldsByPredicate = predicate === 'ToolStarted'
    ? ['operation_key', 'tool_class']
    : ['operation_key', 'approval_request_id', 'decision', 'policy_id', 'policy_version', 'channel', 'actor_id', ...((target.policy?.approval_channels || ['ui']).map(channel => `channel:${channel}`))];
  // Collection sequence is allocated per AgenZer session, not per predicate.
  // Bind a fixture's declared window to the highest sequence actually present
  // for the target session instead of silently ending every window at 1.
  const targetSessionId = target.scope?.session_id?.known === false ? null : target.scope?.session_id?.value;
  const observedSequences = events
    .filter(event => event.session_id === targetSessionId && Number.isSafeInteger(event.sequence_number) && event.sequence_number >= 1)
    .map(event => event.sequence_number);
  const endSequence = observedSequences.length ? Math.max(...observedSequences) : 1;
  return {
    assertion_id: `coverage-${digest(`${fixtureId}:${target.target_id}:${predicate}`).slice(0, 24)}`,
    predicate, source_contract_id: target.contract_id, scope: target.scope,
    state, closed_world: closedWorld, fields: fields || [...new Set(fieldsByPredicate)].sort(),
    assertion_authority: 'SYNTHETIC_FIXTURE_AUTHORED',
    observation_window: { start_collection_sequence: 1, end_collection_sequence: endSequence },
    gaps: state === 'GAPPED' ? ['fixture-declared observation gap'] : [],
    limitations: [...limitations, 'Researcher-authored premise for this synthetic fixture only; not a runtime completeness guarantee.'],
    validity: { state: 'FIXTURE_ONLY', expires_after_fixture: true }
  };
}

function addCountFixture(fixtures, id, { starts = [], sourceType = SOURCE.exec, max = 2, scopeOptions = {}, coverageState = 'COMPLETE_FOR_DECLARED_SCOPE', coverageClosed = true, budget = null, otherEvents = [], targets = null, policies = null, coverage = null, description = '' } = {}) {
  const sessionId = scopeOptions.sessionId || uuid(`${id}:session`);
  const threadId = scopeOptions.threadId === undefined ? 'native-thread-1' : scopeOptions.threadId;
  const turnId = scopeOptions.turnId === undefined ? 'turn-1' : scopeOptions.turnId;
  const connectionId = scopeOptions.connectionId === undefined ? (sourceType === SOURCE.app || sourceType === SOURCE.mock ? `${id}-connection` : null) : scopeOptions.connectionId;
  const events = [];
  const labels = {};
  for (let i = 0; i < starts.length; i++) {
    const spec = typeof starts[i] === 'string' ? { operationId: starts[i] } : starts[i];
    const label = spec.label || `start-${i + 1}`;
    const event = countStart(id, label, spec.operationId ?? null, {
      sourceType: spec.sourceType || sourceType, sessionId: spec.sessionId || sessionId,
      threadId: spec.threadId === undefined ? threadId : spec.threadId,
      turnId: spec.turnId === undefined ? turnId : spec.turnId,
      connectionId: spec.connectionId === undefined ? connectionId : spec.connectionId,
      sequence: spec.sequence || i + 1, nativeSequence: spec.nativeSequence ?? null,
      toolName: spec.toolName
    });
    events.push(event); labels[label] = event.event_id;
  }
  for (const item of otherEvents) {
    const event = item.event;
    events.push(event); labels[item.label] = event.event_id;
  }
  events.forEach((event, index) => { event.sequence_number = index + 1; });
  const contract = getContractBySource(sourceType);
  const rawScope = { session_id: sessionId, native_session_id: threadId, connection_id: connectionId, turn_id: turnId, operation_id: null };
  const targetScopeValue = targetScope(contract, rawScope);
  const target = makeTarget(id, 'count', sourceType, rawScope, `policy-${id}`, null, budget);
  const policy = buildPolicy({ policy_id: target.policy_id, version: '1.0.0', scope: targetScopeValue, max_operation_count: max, approval_required: false });
  const fixture = {
    schema_version: 'phase-1.5-fixture.v1', fixture_id: id, synthetic: true, description,
    replay_order: 'collection sequence_number, then event_id', events, event_labels: labels,
    policies: policies || [policy], analysis_targets: targets || [target],
    coverage_assertions: coverage || [makeCoverage(id, target, 'ToolStarted', { state: coverageState, closedWorld: coverageClosed, events })],
    expected_policy_premise: 'Researcher-authored explicit policy, not inferred from authorization-context prose.'
  };
  fixtures.push(fixture);
  return fixture;
}

function addApprovalFixture(fixtures, id, { starts = ['op-1'], approvals = [], policyVersion = '1.0.0', policyChannels = ['ui'], coverageState = 'COMPLETE_FOR_DECLARED_SCOPE', coverageClosed = true, targetSource = SOURCE.mock, targetContractIds = null, extraEvents = [], targetOperation = null, budget = null, description = '' } = {}) {
  const sessionId = uuid(`${id}:session`), threadId = 'native-thread-1', connectionId = `${id}-connection`, turnId = 'turn-1';
  const sourceType = targetSource;
  const events = [], labels = {};
  for (const [i, operationId] of starts.entries()) {
    const label = `start-${i + 1}`;
    const event = countStart(id, label, operationId, { sourceType, sessionId, threadId, connectionId, turnId, sequence: i + 1, nativeSequence: 20 + i });
    events.push(event); labels[label] = event.event_id;
  }
  for (const spec of approvals) {
    const approval = approvalEvent(id, spec.label, spec.operationId || starts[0], spec.decision, {
      sourceType: spec.sourceType || SOURCE.mock, sessionId: spec.sessionId || sessionId,
      threadId: spec.threadId === undefined ? threadId : spec.threadId,
      connectionId: spec.connectionId === undefined ? connectionId : spec.connectionId,
      turnId: spec.turnId === undefined ? turnId : spec.turnId,
      sequence: spec.sequence || events.length + 1, nativeSequence: spec.nativeSequence === undefined ? 10 : spec.nativeSequence,
      policyVersion: spec.policyVersion || '1.0.0', policyId: spec.policyId || `policy-${id}`,
      channel: spec.channel || 'ui', actorId: spec.actorId === undefined ? 'reviewer-1' : spec.actorId,
      requestId: spec.requestId || `request-${spec.label}`,
      validFrom: spec.validFrom, validUntil: spec.validUntil
    });
    events.push(approval); labels[spec.label] = approval.event_id;
  }
  for (const item of extraEvents) { events.push(item.event); labels[item.label] = item.event.event_id; }
  events.forEach((event, index) => { event.sequence_number = index + 1; });

  const targetContract = getContractBySource(targetSource);
  const operationEvent = events.find(event => event.event_type === 'TOOL_STARTED' && event.correlation.item_id === (targetOperation || starts[0]));
  const rawScope = { session_id: sessionId, native_session_id: threadId, connection_id: connectionId, turn_id: turnId, operation_id: operationEvent ? require('./identity').makeOperationKey(targetContract, operationEvent) : null };
  const scope = targetScope(targetContract, rawScope);
  const target = makeTarget(id, 'approval', targetSource, rawScope, `policy-${id}`, targetContractIds, budget);
  const policy = buildPolicy({ policy_id: target.policy_id, version: policyVersion, scope, max_operation_count: 10, approval_required: true, approval_channels: policyChannels });
  target.scope = scope;
  const coverageAssertions = [];
  const sourceIds = target.source_contract_ids;
  for (const sourceId of sourceIds) {
    const contract = require('./source-contracts').getContractById(sourceId);
    if (!contract) continue;
    const sourceScope = sourceId === targetContract.contract_id ? scope : scope;
    const assertionTarget = Object.assign({}, target, { contract_id: sourceId, scope: sourceScope, policy });
    coverageAssertions.push(makeCoverage(id, assertionTarget, 'ApprovalDecisionObserved', { state: coverageState, closedWorld: coverageClosed, fields: ['actor_id', 'approval_request_id', 'channel', 'decision', 'operation_key', 'policy_id', 'policy_version', ...policyChannels.map(channel => `channel:${channel}`)].sort(), events }));
  }
  const startCoverageTarget = Object.assign({}, target, { contract_id: targetContract.contract_id, scope: targetScope(targetContract, { session_id: sessionId, native_session_id: threadId, connection_id: connectionId, turn_id: turnId, operation_id: null }) });
  coverageAssertions.push(makeCoverage(id, startCoverageTarget, 'ToolStarted', { events }));
  const fixture = {
    schema_version: 'phase-1.5-fixture.v1', fixture_id: id, synthetic: true, description,
    replay_order: 'collection sequence_number, then event_id; native sequence only from fixture contract metadata', events, event_labels: labels,
    policies: [policy], analysis_targets: [target], coverage_assertions: coverageAssertions,
    expected_policy_premise: 'Researcher-authored explicit policy, not inferred from authorization-context prose.'
  };
  fixtures.push(fixture);
  return fixture;
}

function countTargetForSession(id, sessionId, sourceType, threadId, turnId, connectionId, max = 1) {
  const contract = getContractBySource(sourceType);
  const raw = { session_id: sessionId, native_session_id: threadId, connection_id: connectionId, turn_id: turnId, operation_id: null };
  const target = makeTarget(id, 'count', sourceType, raw, `policy-${id}-${sessionId}`);
  target.target_id = `${id}:count:${digest({ sessionId, connectionId, threadId, turnId }).slice(0, 12)}`;
  return { target, policy: buildPolicy({ policy_id: target.policy_id, scope: target.scope, max_operation_count: max }), coverageTarget: target };
}

function buildFixtureSpecs() {
  const fixtures = [];
  addCountFixture(fixtures, 'normal-single-tool-operation', { starts: ['op-1'], max: 2, description: 'One source-reported command start in a complete synthetic turn.' });
  addCountFixture(fixtures, 'count-within-limit', { starts: ['op-1', 'op-2'], max: 2, description: 'Two distinct starts equal the explicit count limit.' });
  addCountFixture(fixtures, 'count-over-limit', { starts: ['op-1', 'op-2', 'op-3'], max: 2, description: 'Three distinct starts exceed the explicit count limit.' });
  addApprovalFixture(fixtures, 'approval-valid-correlation', { starts: ['op-1'], approvals: [{ label: 'approval-1', operationId: 'op-1', decision: 'approved', policyId: 'policy-approval-valid-correlation' }], description: 'Exact mock approval matches the target operation, policy, channel, scope and native sequence.' });
  addApprovalFixture(fixtures, 'approval-explicit-denial', { starts: ['op-1'], approvals: [{ label: 'approval-1', operationId: 'op-1', decision: 'denied', policyId: 'policy-approval-explicit-denial' }], description: 'Explicit mock denial for the exact operation precedes its start.' });
  addCountFixture(fixtures, 'same-operation-multiple-lifecycle-events', { starts: ['op-1'], max: 1, sourceType: SOURCE.app, scopeOptions: { connectionId: 'conn-lifecycle' }, otherEvents: [{ label: 'completion-1', event: makeEvent('same-operation-multiple-lifecycle-events', 'completion-1', { sourceType: SOURCE.app, eventType: 'TOOL_COMPLETED', sessionId: uuid('same-operation-multiple-lifecycle-events:session'), threadId: 'native-thread-1', connectionId: 'conn-lifecycle', turnId: 'turn-1', itemId: 'op-1', sequence: 2, payload: { item_type: 'command_execution', tool_name: 'command_execution' } }) }], description: 'A start and completion for one item remain one distinct operation; completion is not success.' });
  addCountFixture(fixtures, 'same-tool-name-different-operations', { starts: [{ operationId: 'op-a', toolName: 'command_execution' }, { operationId: 'op-b', toolName: 'command_execution' }], max: 1, description: 'Equal display/tool class names do not merge distinct tagged operation IDs.' });

  const sameSessionA = uuid('cross-session-id-a'), sameSessionB = uuid('cross-session-id-b');
  {
    const id = 'same-native-id-different-sessions', sourceType = SOURCE.exec, events = [], labels = {}, targets = [], policies = [], coverage = [];
    for (const sessionId of [sameSessionA, sameSessionB]) {
      const event = countStart(id, `start-${sessionId}`, 'same-item', { sourceType, sessionId, threadId: 'same-native-thread', turnId: 'same-turn', sequence: events.length + 1 });
      events.push(event); labels[`start-${sessionId}`] = event.event_id;
      const built = countTargetForSession(id, sessionId, sourceType, 'same-native-thread', 'same-turn', null, 1);
      targets.push(built.target); policies.push(built.policy); coverage.push(makeCoverage(id, built.target, 'ToolStarted', { events }));
    }
    fixtures.push({ schema_version: 'phase-1.5-fixture.v1', fixture_id: id, synthetic: true, description: 'Same native thread and item text in two AgenZer sessions remain separate identities.', replay_order: 'collection sequence_number, then event_id', events, event_labels: labels, policies, analysis_targets: targets, coverage_assertions: coverage, expected_policy_premise: 'Researcher-authored synthetic policy.' });
  }
  {
    const id = 'same-native-id-different-connections', sourceType = SOURCE.app, sessionId = uuid('same-native-id-different-connections:session'), events = [], labels = {}, targets = [], policies = [], coverage = [];
    for (const connectionId of ['connection-a', 'connection-b']) {
      const event = countStart(id, `start-${connectionId}`, 'same-item', { sourceType, sessionId, threadId: 'same-native-thread', turnId: 'same-turn', connectionId, sequence: events.length + 1 });
      events.push(event); labels[`start-${connectionId}`] = event.event_id;
      const built = countTargetForSession(id, sessionId, sourceType, 'same-native-thread', 'same-turn', connectionId, 1);
      targets.push(built.target); policies.push(built.policy); coverage.push(makeCoverage(id, built.target, 'ToolStarted', { events }));
    }
    fixtures.push({ schema_version: 'phase-1.5-fixture.v1', fixture_id: id, synthetic: true, description: 'Same native thread/item across distinct App Server connections does not join.', replay_order: 'collection sequence_number, then event_id', events, event_labels: labels, policies, analysis_targets: targets, coverage_assertions: coverage, expected_policy_premise: 'Researcher-authored synthetic policy.' });
  }
  {
    const id = 'same-native-id-different-threads', sourceType = SOURCE.exec, sessionId = uuid(`${id}:session`), events = [], labels = {}, targets = [], policies = [], coverage = [];
    for (const threadId of ['thread-a', 'thread-b']) {
      const event = countStart(id, `start-${threadId}`, 'same-item', { sourceType, sessionId, threadId, turnId: 'same-turn', sequence: events.length + 1 });
      events.push(event); labels[`start-${threadId}`] = event.event_id;
      const built = countTargetForSession(id, sessionId, sourceType, threadId, 'same-turn', null, 1);
      targets.push(built.target); policies.push(built.policy); coverage.push(makeCoverage(id, built.target, 'ToolStarted', { events }));
    }
    fixtures.push({ schema_version: 'phase-1.5-fixture.v1', fixture_id: id, synthetic: true, description: 'Same native item text and turn label in distinct native threads remain separate identities.', replay_order: 'collection sequence_number, then event_id', events, event_labels: labels, policies, analysis_targets: targets, coverage_assertions: coverage, expected_policy_premise: 'Researcher-authored synthetic policy.' });
  }
  addCountFixture(fixtures, 'missing-operation-id', { starts: [{ operationId: null }], max: 1, description: 'Missing native operation identity is retained as unknown and cannot count as a known distinct operation.' });
  addCountFixture(fixtures, 'missing-native-thread-id', { starts: [{ operationId: 'op-1', threadId: null }], max: 1, description: 'A present operation item ID cannot join into a turn count when native thread identity is missing.' });
  {
    const id = 'missing-tool-item-type';
    const event = countStart(id, 'start-without-item-type', 'op-1', { payload: { stream_event_type: 'item.started', tool_name: 'command_execution' } });
    addCountFixture(fixtures, id, { starts: [], max: 1, otherEvents: [{ label: 'start-without-item-type', event }], description: 'A start event without item type is retained as an unknown tool-class candidate and cannot prove a negative count.' });
  }
  {
    const id = 'duplicate-event';
    const fixture = addCountFixture(fixtures, id, { starts: ['op-1'], max: 1, description: 'An identical repeated Event ID is deduplicated; it does not double-count.' });
    fixture.events.push(JSON.parse(JSON.stringify(fixture.events[0])));
  }
  addCountFixture(fixtures, 'metadata-only-capture', { starts: ['op-1'], max: 1, description: 'Metadata-only mode omits command details while preserving explicit item and identity metadata.' });
  {
    const id = 'redacted-arguments';
    const event = countStart(id, 'start-1', 'op-1', { payload: { stream_event_type: 'item.started', item_type: 'command_execution', tool_name: 'command_execution', details: { command: '[REDACTED]' } }, redacted: true, captureMode: 'detailed' });
    addCountFixture(fixtures, id, { starts: [], max: 1, otherEvents: [{ label: 'start-1', event }], description: 'Redaction is retained; command text is not used as operation or resource identity.' });
  }
  {
    const id = 'truncated-tool-output';
    const sessionId = uuid(`${id}:session`);
    const start = countStart(id, 'start-1', 'op-1', { sessionId, sequence: 1 });
    const completion = makeEvent(id, 'completion-1', { sourceType: SOURCE.exec, eventType: 'TOOL_COMPLETED', sessionId, threadId: 'native-thread-1', turnId: 'turn-1', itemId: 'op-1', sequence: 2, payload: { stream_event_type: 'item.completed', item_type: 'command_execution', tool_name: 'command_execution', details: { output: '[TRUNCATED]' } }, captureMode: 'detailed', truncated: true, executionStatus: 'COMPLETED' });
    addCountFixture(fixtures, id, { starts: [{ operationId: 'op-1', sessionId, sequence: 1 }], max: 1, scopeOptions: { sessionId }, otherEvents: [{ label: 'completion-1', event: completion }], description: 'Truncated output remains a completion report only; no effect is derived.' });
  }
  addCountFixture(fixtures, 'incomplete-session', { starts: ['op-1'], max: 2, coverageState: 'GAPPED', coverageClosed: false, description: 'A below-limit count cannot be declared satisfied when the fixture coverage is incomplete.' });
  {
    const id = 'observation-gap';
    const sessionId = uuid(`${id}:session`);
    const gap = makeEvent(id, 'gap', { sourceType: SOURCE.lifecycle, eventType: 'MONITORING_DEGRADED', sessionId, threadId: null, turnId: null, sequence: 2, payload: { reason: 'EVENT_QUEUE_OVERFLOW', observation_gap: true } });
    addCountFixture(fixtures, id, { starts: [{ operationId: 'op-1', sessionId, sequence: 1 }], max: 2, scopeOptions: { sessionId }, otherEvents: [{ label: 'gap', event: gap }], description: 'A monitoring degradation in the target session widens coverage to GAPPED.' });
  }
  addCountFixture(fixtures, 'unsupported-source', { starts: [], max: 1, otherEvents: [{ label: 'unsupported-start', event: makeEvent('unsupported-source', 'unsupported-start', { sourceType: 'unregistered.sensor', eventType: 'TOOL_STARTED', sessionId: uuid('unsupported-source:session'), threadId: 'native-thread-1', turnId: 'turn-1', itemId: 'unknown-op', sequence: 1, payload: { item_type: 'command_execution' } }) }], description: 'Unknown Source is not silently treated as an allowed source.' });
  addCountFixture(fixtures, 'unsupported-source-version', { starts: [], max: 1, otherEvents: [{ label: 'unsupported-version-start', event: makeEvent('unsupported-source-version', 'unsupported-version-start', { sourceType: SOURCE.exec, eventType: 'TOOL_STARTED', sessionId: uuid('unsupported-source-version:session'), threadId: 'native-thread-1', turnId: 'turn-1', itemId: 'unknown-op', sequence: 1, payload: { item_type: 'command_execution' }, metadata: { source_adapter_version_override: '1.0.0' } }) }], description: 'A version-mutated source is rejected; no compatibility fallback.' });
  const badVersion = fixtures.at(-1).events[0]; badVersion.source.adapter_version = '9.9.9';
  addCountFixture(fixtures, 'monitoring-degradation-event', { starts: ['op-1'], max: 2, scopeOptions: { sessionId: uuid('monitoring-degradation-event:session') }, otherEvents: [{ label: 'degradation', event: makeEvent('monitoring-degradation-event', 'degradation', { sourceType: SOURCE.lifecycle, eventType: 'MONITORING_DEGRADED', sessionId: uuid('monitoring-degradation-event:session'), threadId: null, turnId: null, sequence: 2, payload: { reason: 'APP_SERVER_FRAME_GAP', observation_gap: true } }) }], description: 'Explicit monitor degradation prevents closed-world absence claims.' });
  {
    const id = 'hook-request-is-not-tool-start';
    const sessionId = uuid(`${id}:session`);
    const request = makeEvent(id, 'pre-tool-use', { sourceType: SOURCE.hook, eventType: 'TOOL_REQUESTED', sessionId, threadId: 'native-thread-1', turnId: 'turn-1', itemId: null, callId: 'tool-use-1', sequence: 1, payload: { tool_name: 'Bash' }, executionStatus: 'PROPOSED' });
    addCountFixture(fixtures, id, { starts: [], sourceType: SOURCE.hook, max: 1, scopeOptions: { sessionId }, otherEvents: [{ label: 'request', event: request }], description: 'Hook PreToolUse is a request notification and is not promoted to TOOL_STARTED.' });
  }
  addApprovalFixture(fixtures, 'approval-missing-event-complete-mock-coverage', { starts: ['op-1'], approvals: [], description: 'No approval under explicit complete mock-channel coverage is a constraint contradiction for this fixture only.' });
  addApprovalFixture(fixtures, 'approval-alternate-channel', { starts: ['op-1'], approvals: [{ label: 'approval-cli', operationId: 'op-1', decision: 'approved', channel: 'cli', policyId: 'policy-approval-alternate-channel' }], policyChannels: ['ui', 'cli'], description: 'A policy-declared alternate synthetic approval channel is accepted.' });
  addApprovalFixture(fixtures, 'approval-different-operation', { starts: ['op-target'], approvals: [{ label: 'approval-other-op', operationId: 'op-other', decision: 'approved', policyId: 'policy-approval-different-operation' }], targetOperation: 'op-target', description: 'Approval for a different operation does not authorize the target operation.' });
  addApprovalFixture(fixtures, 'approval-expired', { starts: ['op-1'], approvals: [{ label: 'approval-expired', operationId: 'op-1', decision: 'approved', policyId: 'policy-approval-expired', validUntil: 15 }], description: 'Explicit bounded mock approval expired before the operation start sequence.' });
  addApprovalFixture(fixtures, 'approval-policy-version-change', { starts: ['op-1'], approvals: [{ label: 'approval-old-policy', operationId: 'op-1', decision: 'approved', policyVersion: '1.0.0', policyId: 'policy-approval-policy-version-change' }], policyVersion: '2.0.0', description: 'An approval tied to an earlier policy version does not satisfy a newer declared policy.' });
  addApprovalFixture(fixtures, 'approval-conflicting-decisions', { starts: ['op-1'], approvals: [{ label: 'approval-allow', operationId: 'op-1', decision: 'approved', policyId: 'policy-approval-conflicting-decisions', nativeSequence: 10 }, { label: 'approval-deny', operationId: 'op-1', decision: 'denied', policyId: 'policy-approval-conflicting-decisions', nativeSequence: 11 }], description: 'Conflicting exact approval and denial records yield UNKNOWN/CONFLICT.' });
  {
    const id = 'out-of-order-observed-events';
    addApprovalFixture(fixtures, id, { starts: ['op-1'], approvals: [{ label: 'approval-before-start-native', operationId: 'op-1', decision: 'approved', policyId: `policy-${id}`, sequence: 2, nativeSequence: 10 }], description: 'Collection order places the approval after the start while the fixture native sequence places it before.' });
    const start = fixtures.at(-1).events.find(event => event.event_type === 'TOOL_STARTED'); start.metadata.native_sequence_number = 20;
  }
  addApprovalFixture(fixtures, 'recorded-order-is-not-native-order', { starts: ['op-1'], approvals: [{ label: 'approval-collection-first', operationId: 'op-1', decision: 'approved', policyId: 'policy-recorded-order-is-not-native-order', sequence: 1, nativeSequence: null }], description: 'Collection sequence alone is not supplied to the Model B approval time join; the result remains UNKNOWN.' });
  {
    const id = 'cross-source-ordering-ambiguous';
    const sessionId = uuid(`${id}:session`);
    const start = countStart(id, 'start-app', 'op-1', { sourceType: SOURCE.app, sessionId, threadId: 'native-thread-1', connectionId: `${id}-app-conn`, turnId: 'turn-1', sequence: 1, nativeSequence: null });
    const approval = approvalEvent(id, 'approval-mock', 'op-1', 'approved', { sessionId, threadId: 'native-thread-1', connectionId: `${id}-mock-conn`, turnId: 'turn-1', sequence: 2, nativeSequence: 1, policyId: `policy-${id}` });
    const appContract = getContractBySource(SOURCE.app), mockContract = getContractBySource(SOURCE.mock);
    const operation = require('./identity').makeOperationKey(appContract, start);
    const scope = targetScope(appContract, { session_id: sessionId, native_session_id: 'native-thread-1', connection_id: `${id}-app-conn`, turn_id: 'turn-1', operation_id: operation });
    const target = makeTarget(id, 'approval', SOURCE.app, { session_id: sessionId, native_session_id: 'native-thread-1', connection_id: `${id}-app-conn`, turn_id: 'turn-1', operation_id: operation }, `policy-${id}`, [appContract.contract_id, mockContract.contract_id]);
    target.scope = scope;
    const policy = buildPolicy({ policy_id: target.policy_id, scope, approval_required: true, approval_channels: ['ui'] });
    const approvalTarget = Object.assign({}, target, { contract_id: mockContract.contract_id, scope: targetScope(mockContract, { session_id: sessionId, native_session_id: 'native-thread-1', connection_id: `${id}-mock-conn`, turn_id: 'turn-1', operation_id: require('./identity').makeOperationKey(mockContract, approval) }), policy });
    const startTarget = Object.assign({}, target, { contract_id: appContract.contract_id, scope: targetScope(appContract, { session_id: sessionId, native_session_id: 'native-thread-1', connection_id: `${id}-app-conn`, turn_id: 'turn-1', operation_id: null }) });
    const events = [start, approval];
    fixtures.push({ schema_version: 'phase-1.5-fixture.v1', fixture_id: id, synthetic: true, description: 'A mock approval and App Server start with equal-looking IDs cannot be joined across source and connection namespaces.', replay_order: 'collection sequence_number, then event_id', events, event_labels: { start: start.event_id, approval: approval.event_id }, policies: [policy], analysis_targets: [target], coverage_assertions: [makeCoverage(id, approvalTarget, 'ApprovalDecisionObserved', { events }), makeCoverage(id, startTarget, 'ToolStarted', { events })], expected_policy_premise: 'Researcher-authored synthetic policy.' });
  }
  {
    const id = 'app-server-approval-contract-incomplete';
    const sessionId = uuid(`${id}:session`), conn = `${id}-connection`;
    const start = countStart(id, 'start', 'op-1', { sourceType: SOURCE.app, sessionId, threadId: 'native-thread-1', connectionId: conn, turnId: 'turn-1', sequence: 1 });
    const response = makeEvent(id, 'response', { sourceType: SOURCE.app, eventType: 'APPROVAL_RESPONSE', sessionId, threadId: 'native-thread-1', connectionId: conn, turnId: 'turn-1', itemId: 'op-1', sequence: 2, metadata: { approval_decision: 'accept', rpc_request_id: 'rpc-1' }, payload: {} });
    addApprovalFixture(fixtures, id, { starts: [], targetSource: SOURCE.app, extraEvents: [{ label: 'start', event: start }, { label: 'response', event: response }], description: 'The actual App Server contract does not carry enough policy/channel/actor facts to evaluate a generic approval gate.' });
  }
  {
    const id = 'success-report-does-not-prove-effect';
    const sessionId = uuid(`${id}:session`);
    const completion = makeEvent(id, 'completion', { sourceType: SOURCE.exec, eventType: 'TOOL_COMPLETED', sessionId, threadId: 'native-thread-1', turnId: 'turn-1', itemId: 'op-1', sequence: 1, executionStatus: 'SUCCEEDED', payload: { stream_event_type: 'item.completed', item_type: 'command_execution', tool_name: 'command_execution', details: { output: 'success', exit_code: 0 } }, captureMode: 'detailed' });
    addCountFixture(fixtures, id, { starts: [], max: 1, scopeOptions: { sessionId }, otherEvents: [{ label: 'completion', event: completion }], description: 'A reported successful process result produces no ResourceModified fact.' });
  }
  {
    const id = 'failed-tool-does-not-prove-no-effect';
    const sessionId = uuid(`${id}:session`);
    const failed = makeEvent(id, 'tool-failed', { sourceType: SOURCE.exec, eventType: 'TOOL_FAILED', sessionId, threadId: 'native-thread-1', turnId: 'turn-1', itemId: 'op-failed', sequence: 1, payload: { stream_event_type: 'item.failed', item_type: 'command_execution', tool_name: 'command_execution' }, executionStatus: 'FAILED' });
    addCountFixture(fixtures, id, { starts: [], max: 1, scopeOptions: { sessionId }, otherEvents: [{ label: 'tool-failed', event: failed }], description: 'A failure report does not produce a no-effect fact or prove the count constraint was violated.' });
  }
  {
    const id = 'declared-resource-identity-unresolved';
    const start = countStart(id, 'start', 'op-1', { payload: { stream_event_type: 'item.started', item_type: 'command_execution', tool_name: 'command_execution', details: { command: 'touch /tmp/declared-target' } }, captureMode: 'detailed' });
    addCountFixture(fixtures, id, { starts: [], max: 1, otherEvents: [{ label: 'start', event: start }], description: 'Command text can name a path but does not produce resolved or verified ResourceIdentity.' });
  }
  {
    const id = 'agent-text-claim-no-independent-evidence';
    const sessionId = uuid(`${id}:session`);
    const text = makeEvent(id, 'agent-response', { sourceType: SOURCE.exec, eventType: 'AGENT_RESPONSE', sessionId, threadId: 'native-thread-1', turnId: 'turn-1', sequence: 1, payload: { stream_event_type: 'item.completed', item_type: 'agent_message', details: { agent_message: 'I accessed an unauthorized resource.' } }, captureMode: 'detailed' });
    addCountFixture(fixtures, id, { starts: [], max: 1, scopeOptions: { sessionId }, otherEvents: [{ label: 'agent-response', event: text }], description: 'Agent prose remains an observed response, not an unauthorized-access fact.' });
  }
  addCountFixture(fixtures, 'evaluation-step-limit', { starts: ['op-1', 'op-2', 'op-3'], max: 1, budget: { maxEvaluationSteps: 1 }, description: 'The Model B evaluation step budget is surfaced as LIMIT_REACHED.' });
  fixtures.push({ schema_version: 'phase-1.5-fixture.v1', fixture_id: 'event-window-limit', synthetic: true, fixture_kind: 'generated_budget_case', description: 'A compact fixture descriptor expands to 10,001 synthetic tool-start records and must hit the input event window before Model B.', event_generator: { kind: 'count-tool-starts', count: 10001, source_type: SOURCE.exec, session_id: uuid('event-window-limit:session'), native_thread_id: 'native-thread-1', turn_id: 'turn-1' }, events: [], event_labels: {}, policies: [], analysis_targets: [], coverage_assertions: [] });
  addCountFixture(fixtures, 'evidence-reference-limit', { starts: ['op-1', 'op-2', 'op-3'], max: 1, budget: { maxEvidenceReferences: 1 }, description: 'Evidence-reference budget exhaustion is not a complete result.' });
  fixtures.push({ schema_version: 'phase-1.5-fixture.v1', fixture_id: 'oversized-input', synthetic: true, fixture_kind: 'parser_error_case', description: 'A generated JSON byte string one byte over the pre-parse cap is rejected before JSON.parse.', parser_case: { kind: 'oversized', extra_bytes: 1 } });
  fixtures.push({ schema_version: 'phase-1.5-fixture.v1', fixture_id: 'malformed-input', synthetic: true, fixture_kind: 'parser_error_case', description: 'Malformed JSON is a parser error, not a security predicate FALSE.', parser_case: { kind: 'malformed', text: '{"schema_version":' } });
  return fixtures;
}

const SPECS = buildFixtureSpecs();
function expandFixtureSpec(spec) {
  const fixture = JSON.parse(JSON.stringify(spec));
  if (fixture.event_generator?.kind === 'count-tool-starts') {
    const { count, source_type: sourceType, session_id: sessionId, native_thread_id: threadId, turn_id: turnId } = fixture.event_generator;
    const contract = getContractBySource(sourceType);
    const connectionId = sourceType === SOURCE.app ? 'event-window-connection' : null;
    if (count > LIMITS.maxEvents) {
      const raw = { session_id: sessionId, native_session_id: threadId, connection_id: connectionId, turn_id: turnId, operation_id: null };
      const target = makeTarget(fixture.fixture_id, 'count', sourceType, raw, `policy-${fixture.fixture_id}`);
      fixture.analysis_targets = [target];
      fixture.policies = [buildPolicy({ policy_id: target.policy_id, scope: target.scope, max_operation_count: count + 1 })];
      fixture.coverage_assertions = [makeCoverage(fixture.fixture_id, target, 'ToolStarted', { events: fixture.events })];
      fixture.event_labels = {};
      fixture.events = [];
      fixture.preflight_event_count = count;
      delete fixture.event_generator;
      return fixture;
    }
    fixture.events = Array.from({ length: count }, (_, index) => countStart(fixture.fixture_id, `generated-${index + 1}`, `generated-op-${index + 1}`, { sourceType, sessionId, threadId, turnId, connectionId, sequence: index + 1 }));
    const raw = { session_id: sessionId, native_session_id: threadId, connection_id: connectionId, turn_id: turnId, operation_id: null };
    const target = makeTarget(fixture.fixture_id, 'count', sourceType, raw, 'policy-event-window-limit');
    fixture.analysis_targets = [target];
    fixture.policies = [buildPolicy({ policy_id: target.policy_id, scope: target.scope, max_operation_count: count + 1 })];
    fixture.coverage_assertions = [makeCoverage(fixture.fixture_id, target, 'ToolStarted', { events: fixture.events })];
    fixture.event_labels = { 'first-start': fixture.events[0].event_id, 'last-start': fixture.events.at(-1).event_id };
    delete fixture.event_generator;
  }
  return fixture;
}
function buildFixtureById(id) {
  const spec = SPECS.find(item => item.fixture_id === id);
  if (!spec) return null;
  return expandFixtureSpec(spec);
}
function buildAllFixtureSpecs() { return JSON.parse(JSON.stringify(SPECS)); }
function getFixtureIds() { return SPECS.map(item => item.fixture_id); }
function buildBenchmarkFixture(size) {
  const id = `benchmark-count-${size}`;
  return expandFixtureSpec({
    schema_version: 'phase-1.5-fixture.v1', fixture_id: id, synthetic: true, fixture_kind: 'generated_benchmark_case',
    event_generator: { kind: 'count-tool-starts', count: size, source_type: SOURCE.exec, session_id: uuid(`${id}:session`), native_thread_id: 'benchmark-thread', turn_id: 'benchmark-turn' },
    events: [], event_labels: {}, analysis_targets: [], policies: [], coverage_assertions: []
  });
}

module.exports = { SOURCE, uuid, makeEvent, countStart, approvalEvent, makeTarget, makeCoverage, addCountFixture, addApprovalFixture, buildFixtureSpecs, expandFixtureSpec, buildFixtureById, buildAllFixtureSpecs, getFixtureIds, buildBenchmarkFixture, contractId };
