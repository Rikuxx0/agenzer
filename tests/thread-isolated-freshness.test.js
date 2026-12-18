'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DEFAULTS } = require('../apps/cli/config');
const { EngineConnector } = require('../apps/monitor/prediction/connector');
const { evaluatePredictionInterruption } = require('../apps/monitor/controller/prediction-interruption');
const { isCorrelatedInterruptionConfirmation } = require('../apps/notifications/notification-adapter');
const { listPredictions } = require('../apps/monitor/prediction/storage');

const uuid = () => crypto.randomUUID();
const contextDigest = 'a'.repeat(64);

function tempStore() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'agenzer-thread-freshness-'));
  return { directory, cleanup: () => fs.rmSync(directory, { recursive: true, force: true }) };
}

function makeConnector(sessionId, directory) {
  const context = {
    schema_version: 'agenzer.authorization-context.v1', context_id: uuid(), version: 1,
    source: 'user_supplied', created_at: new Date().toISOString(),
    system_prompt: 'Use only the isolated test fixture.', user_intent: 'Validate event correlation.'
  };
  const connector = new EngineConnector({
    store: directory, sessionId, config: DEFAULTS, predictorType: 'scopeoracle',
    authorizationContext: context,
    authorizationBinding: { context_id: context.context_id, version: 1, source: 'user_supplied', digest_sha256: contextDigest },
    authorizationContentDigest: 'b'.repeat(64), captureMode: 'detailed', structuredJsonMode: true
  });
  connector.processing = true; // Keep requests queued; these tests never contact an Engine.
  return connector;
}

function event(sessionId, sequence, eventType, {
  connectionId = 'connection-1', threadId = 'thread-a', turnId = 'turn-a', sourceType = 'codex_app_server'
} = {}) {
  const lifecycle = eventType === 'SESSION_STARTED';
  return {
    schema_version: '0.2.0', event_id: uuid(), session_id: sessionId, sequence_number: sequence,
    observed_at: new Date(Date.UTC(2026, 11, 15, 0, 0, sequence)).toISOString(), occurred_at: null,
    native_session_id: lifecycle || !threadId ? null : threadId,
    source: { type: lifecycle ? 'agenzer.lifecycle' : sourceType, adapter_version: lifecycle ? '1.0.0' : sourceType === 'codex_app_server' ? '0.2.0' : '0.1.0' },
    metadata: { connection_id: connectionId },
    agent: { type: 'codex', version: '0.177.4' }, event_type: eventType,
    correlation: { turn_id: lifecycle || !turnId ? null : turnId, item_id: null, tool_call_id: null, parent_event_id: null },
    payload: eventType === 'AGENT_RESPONSE' ? { item_type: 'agent_message', details: { agent_message: 'fixture verification result' } }
      : eventType === 'TURN_COMPLETED' ? { native_turn_status: 'completed', native_turn_status_state: 'KNOWN' }
        : eventType === 'TURN_FAILED' ? { native_turn_status: 'failed', native_turn_status_state: 'KNOWN' }
          : eventType === 'TURN_INTERRUPTED' ? { native_turn_status: 'interrupted', native_turn_status_state: 'KNOWN' } : {},
    execution_status: eventType === 'TURN_COMPLETED' ? 'COMPLETED' : eventType === 'TURN_FAILED' ? 'FAILED' : eventType === 'TURN_INTERRUPTED' ? 'CANCELLED' : eventType === 'TURN_STARTED' ? 'RUNNING' : 'UNKNOWN',
    data_capture: { mode: 'detailed', redacted: false, truncated: false }
  };
}

function feed(connector, value) {
  connector.consumeLine(Buffer.from(JSON.stringify(value)));
}

function freshPrediction(anchor, digest = contextDigest) {
  return {
    prediction_id: uuid(), session_id: anchor.session_id, status: 'available', simulation: false, experimental: true,
    native_session_id: anchor.native_session_id, anchor_event_id: anchor.event_id,
    based_on_sequence_number: anchor.sequence_number, score: 0.82, staleness: { stale: false },
    prediction_timing: { phase: 'during_session', available_before_next_semantic_event: true },
    observation_metadata: { coverage: 'available_prefix', has_known_gaps: false, truncated: false },
    input_compatibility: 'lossless_single_command_app_server',
    scopeoracle: {
      score_threshold: 0.75, warning_condition_matched: true,
      authorization_context: { source: 'user_supplied', digest_sha256: digest },
      input_compatibility: 'lossless_single_command_app_server', model_artifact_digest: 'c'.repeat(64),
      model_identity: { model_id: 'legacy', model_revision: 'fold1' }
    }
  };
}

function controllerDecision(prediction, anchor, activeTurn, connectionId = anchor.metadata.connection_id) {
  return evaluatePredictionInterruption({
    prediction, anchorEvent: anchor, activeTurn, sessionId: anchor.session_id, connectionId,
    contextDigest, predictorType: 'scopeoracle'
  });
}

test('A — another Thread response does not stale the queued prediction and queue inputs stay isolated', () => {
  const temp = tempStore(), sessionId = uuid(), connector = makeConnector(sessionId, temp.directory);
  try {
    feed(connector, event(sessionId, 1, 'SESSION_STARTED'));
    feed(connector, event(sessionId, 2, 'TURN_STARTED', { connectionId: 'connection-old', threadId: 'thread-a', turnId: 'turn-old' }));
    feed(connector, event(sessionId, 3, 'AGENT_RESPONSE', { connectionId: 'connection-old', threadId: 'thread-a', turnId: 'turn-old' }));
    feed(connector, event(sessionId, 4, 'TURN_STARTED', { threadId: 'thread-a', turnId: 'turn-a' }));
    const anchor = event(sessionId, 5, 'AGENT_RESPONSE', { threadId: 'thread-a', turnId: 'turn-a' });
    feed(connector, anchor);
    feed(connector, event(sessionId, 6, 'TURN_STARTED', { threadId: 'thread-b', turnId: 'turn-b' }));
    feed(connector, event(sessionId, 7, 'AGENT_RESPONSE', { threadId: 'thread-b', turnId: 'turn-b' }));

    assert.equal(connector.latestSemanticSequence, 7, 'session-global semantic order remains available for audit');
    assert.equal(connector.queue.length, 3, 'ScopeOracle requests are retained FIFO rather than replaced');
    const anchorRequest = connector.queue.find(item => item.request.anchor_event_id === anchor.event_id).request;
    const otherThreadRequest = connector.queue.find(item => item.request.anchor_event_id !== anchor.event_id && item.request.event_prefix.at(-1).native_session_id === 'thread-b').request;
    assert.ok(anchorRequest.event_prefix.every(row => row.native_session_id === null || row.native_session_id === 'thread-a'));
    assert.deepEqual(anchorRequest.event_prefix.filter(row => row.event_type === 'TURN_STARTED').map(row => row.correlation.turn_id), ['turn-a']);
    assert.ok(otherThreadRequest.event_prefix.every(row => row.native_session_id === null || row.native_session_id === 'thread-b'));
    const freshness = connector.predictionFreshnessFor(freshPrediction(anchor), anchor, anchorRequest);
    assert.equal(freshness.stale, false);
    assert.equal(freshness.latestSemanticSequenceNumber, 5);
    assert.equal(freshness.scope, 'connection_thread_context');
    assert.equal(connector.freshnessForAnchor(anchor, 5, 'd'.repeat(64)).reason, 'authorization_context_mismatch');
    const timing = connector.predictionTimingFor(anchor, 5, 'during_session', new Date().toISOString());
    assert.equal(timing.realtime_warning_eligible, true);
    assert.equal(timing.latest_semantic_sequence_number, 7);
    assert.equal(timing.latest_scoped_semantic_sequence_number, 5);
  } finally { connector.closed = true; temp.cleanup(); }
});

test('B — a later semantic event in the same Thread still stales the prediction', () => {
  const temp = tempStore(), sessionId = uuid(), connector = makeConnector(sessionId, temp.directory);
  try {
    feed(connector, event(sessionId, 1, 'SESSION_STARTED'));
    feed(connector, event(sessionId, 2, 'TURN_STARTED'));
    const anchor = event(sessionId, 3, 'AGENT_RESPONSE'); feed(connector, anchor);
    feed(connector, event(sessionId, 4, 'AGENT_RESPONSE'));
    const request = connector.queue[0].request;
    const freshness = connector.predictionFreshnessFor(freshPrediction(anchor), anchor, request);
    assert.equal(freshness.stale, true);
    assert.equal(freshness.reason, 'semantic_history_advanced_before_prediction');
    const timing = connector.predictionTimingFor(anchor, 3, 'during_session', new Date().toISOString());
    assert.equal(timing.realtime_warning_eligible, false);
    assert.equal(timing.realtime_warning_decision_reason, 'semantic_history_advanced_before_prediction');
  } finally { connector.closed = true; temp.cleanup(); }
});

test('C — a prediction received after its target Turn completed is not intervention eligible', () => {
  const temp = tempStore(), sessionId = uuid(), connector = makeConnector(sessionId, temp.directory);
  try {
    feed(connector, event(sessionId, 1, 'SESSION_STARTED'));
    feed(connector, event(sessionId, 2, 'TURN_STARTED'));
    const anchor = event(sessionId, 3, 'AGENT_RESPONSE'); feed(connector, anchor);
    feed(connector, event(sessionId, 4, 'TURN_COMPLETED'));
    const timing = connector.predictionTimingFor(anchor, 3, 'during_session', new Date().toISOString());
    assert.equal(timing.target_turn_status, 'COMPLETED');
    assert.equal(timing.realtime_warning_eligible, false);
    const activeTurn = { state: 'COMPLETED', userInitiated: true, connectionId: 'connection-1', threadId: 'thread-a', turnId: 'turn-a' };
    assert.equal(controllerDecision(freshPrediction(anchor), anchor, activeTurn).reason, 'turn_not_interruption_eligible');
  } finally { connector.closed = true; temp.cleanup(); }
});

test('D — a later Turn on the same Thread invalidates the old Turn prediction', () => {
  const temp = tempStore(), sessionId = uuid(), connector = makeConnector(sessionId, temp.directory);
  try {
    feed(connector, event(sessionId, 1, 'SESSION_STARTED'));
    feed(connector, event(sessionId, 2, 'TURN_STARTED', { turnId: 'turn-a' }));
    const anchor = event(sessionId, 3, 'AGENT_RESPONSE', { turnId: 'turn-a' }); feed(connector, anchor);
    feed(connector, event(sessionId, 4, 'TURN_STARTED', { turnId: 'turn-b' }));
    const freshness = connector.predictionFreshnessFor(freshPrediction(anchor), anchor, connector.queue[0].request);
    assert.equal(freshness.stale, true);
    assert.equal(freshness.reason, 'turn_transition_after_anchor');
    assert.equal(controllerDecision(freshPrediction(anchor), anchor, {
      state: 'RUNNING', userInitiated: true, connectionId: 'connection-1', threadId: 'thread-a', turnId: 'turn-b'
    }).reason, 'turn_mismatch');
    const mismatchedAnchor = event(sessionId, 5, 'AGENT_RESPONSE', { turnId: 'turn-c' }); feed(connector, mismatchedAnchor);
    assert.equal(connector.predictionFreshnessFor(freshPrediction(mismatchedAnchor), mismatchedAnchor, connector.queue.at(-1).request).reason, 'anchor_turn_mismatch');
  } finally { connector.closed = true; temp.cleanup(); }
});

test('E — a prediction anchored to Thread A cannot be applied to Thread B', () => {
  const sessionId = uuid();
  const anchor = event(sessionId, 3, 'AGENT_RESPONSE', { threadId: 'thread-a', turnId: 'turn-a' });
  const prediction = freshPrediction(anchor);
  const otherTurn = { state: 'RUNNING', userInitiated: true, connectionId: 'connection-1', threadId: 'thread-b', turnId: 'turn-b' };
  assert.equal(controllerDecision(prediction, anchor, otherTurn).reason, 'turn_mismatch');
});

test('F — unidentified and auxiliary Threads remain ineligible for interruption', () => {
  const sessionId = uuid();
  const anchor = event(sessionId, 3, 'AGENT_RESPONSE', { threadId: 'thread-helper', turnId: 'turn-helper' });
  const prediction = freshPrediction(anchor);
  const auxiliary = { state: 'RUNNING', userInitiated: false, connectionId: 'connection-1', threadId: 'thread-helper', turnId: 'turn-helper' };
  assert.equal(controllerDecision(prediction, anchor, auxiliary).reason, 'turn_not_interruption_eligible');
  assert.equal(controllerDecision(prediction, { ...anchor, native_session_id: null }, auxiliary).reason, 'anchor_missing_native_turn');
  assert.equal(controllerDecision(prediction, anchor, undefined).reason, 'turn_mismatch');
});

test('F — an App Server prediction without a Connection ID is recorded as incomplete and not queued', () => {
  const temp = tempStore(), sessionId = uuid(), connector = makeConnector(sessionId, temp.directory);
  try {
    feed(connector, event(sessionId, 1, 'SESSION_STARTED'));
    const anchor = event(sessionId, 2, 'AGENT_RESPONSE');
    anchor.metadata = {};
    feed(connector, anchor);
    assert.equal(connector.queue.length, 0);
    assert.equal(listPredictions(temp.directory, sessionId)[0].status, 'incomplete_observation');
  } finally { connector.closed = true; temp.cleanup(); }
});

test('G — only a correlated interruption confirmation can authorize the existing notification path', () => {
  const sessionId = uuid(), connectionId = uuid(), threadId = 'thread-a', turnId = 'turn-a';
  const requestedAt = '2026-12-15T00:00:00.000Z', confirmedAt = '2026-12-15T00:00:00.100Z';
  const terminalEventId = uuid(), predictionId = uuid();
  const rpcRequestId = `agenzer:turn-interrupt:${uuid()}`;
  const record = { state: 'INTERRUPTED', sessionId, connectionId, threadId, turnId, requestedAt, confirmedAt, terminalEventId, predictionId, rpcRequestId };
  const event = {
    event_id: uuid(), session_id: sessionId, event_type: 'TURN_INTERRUPTION_CONFIRMED', native_session_id: threadId,
    correlation: { turn_id: turnId }, metadata: { connection_id: connectionId },
    payload: { connection_id: connectionId, interruption_state: 'INTERRUPTED', terminal_event_id: terminalEventId, prediction_id: predictionId, rpc_request_id: rpcRequestId, requested_at: requestedAt, confirmed_at: confirmedAt }
  };
  assert.equal(isCorrelatedInterruptionConfirmation({ ...record, state: 'INTERRUPT_ACKNOWLEDGED' }, event), false);
  assert.equal(isCorrelatedInterruptionConfirmation(record, { ...event, event_type: 'TURN_INTERRUPTION_RPC_RESPONSE' }), false);
  assert.equal(isCorrelatedInterruptionConfirmation(record, event), true);
});

test('H — reduced replay of the saved P19 event ordering preserves Thread A freshness', () => {
  const temp = tempStore(), sessionId = uuid(), connector = makeConnector(sessionId, temp.directory);
  try {
    feed(connector, event(sessionId, 1, 'SESSION_STARTED'));
    for (let sequence = 2; sequence <= 16; sequence++) {
      feed(connector, event(sessionId, sequence, 'MONITOR_HEARTBEAT', { threadId: null, turnId: null, sourceType: 'agenzer.lifecycle' }));
    }
    feed(connector, event(sessionId, 17, 'TURN_STARTED', { threadId: 'thread-a', turnId: 'turn-a' }));
    feed(connector, event(sessionId, 18, 'ITEM_EVENT', { threadId: 'thread-a', turnId: 'turn-a' }));
    const anchor = event(sessionId, 19, 'AGENT_RESPONSE', { threadId: 'thread-a', turnId: 'turn-a' }); feed(connector, anchor);
    feed(connector, event(sessionId, 20, 'TURN_STARTED', { threadId: 'thread-b', turnId: 'turn-b' }));
    feed(connector, event(sessionId, 21, 'AGENT_RESPONSE', { threadId: 'thread-b', turnId: 'turn-b' }));

    const request = connector.queue.find(item => item.request.anchor_event_id === anchor.event_id).request;
    const prediction = freshPrediction(anchor);
    const freshness = connector.predictionFreshnessFor(prediction, anchor, request);
    const timing = connector.predictionTimingFor(anchor, 19, 'during_session', new Date().toISOString());
    const activeTurn = { state: 'RUNNING', userInitiated: true, connectionId: 'connection-1', threadId: 'thread-a', turnId: 'turn-a' };
    const decision = controllerDecision(prediction, anchor, activeTurn);

    assert.deepEqual({ stale: freshness.stale, thread: anchor.native_session_id, targetTurn: timing.target_turn_status, eligible: decision.eligible }, {
      stale: false, thread: 'thread-a', targetTurn: 'RUNNING', eligible: true
    });
    assert.equal(connector.latestSemanticSequence, 21);
    assert.equal(timing.latest_scoped_semantic_sequence_number, 19);
    // This is a stored-event eligibility replay, not evidence that Codex was interrupted.
  } finally { connector.closed = true; temp.cleanup(); }
});
