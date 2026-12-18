'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { AppServerRuntime, ServerRequestGate } = require('../apps/cli/app-server-bridge');
const { CodexAppServerAdapter } = require('../apps/monitor/codex-app-server');
const { DEFAULTS, validateConfig } = require('../apps/cli/config');
const { publicSettings, resolveSimpleInterruption } = require('../apps/cli/settings-store');
const { findInterruptionEvent } = require('../apps/cli/agenzer');
const { notificationKind, isCorrelatedInterruptionConfirmation, INTERRUPTION_TITLE, INTERRUPTION_BODY } = require('../apps/notifications/notification-adapter');
const { evaluatePredictionInterruption, isolatedMockTestMode } = require('../apps/monitor/controller/prediction-interruption');
const ja = require('../apps/debugger/public/i18n/ja.mjs').default;
const en = require('../apps/debugger/public/i18n/en.mjs').default;

function serverFrame(value) {
  const payload = Buffer.from(JSON.stringify(value));
  const header = payload.length < 126 ? Buffer.from([0x81, payload.length]) : Buffer.from([0x81, 126, payload.length >> 8, payload.length & 0xff]);
  return Buffer.concat([header, payload]);
}

function unmaskClientFrame(frame) {
  let length = frame[1] & 0x7f, offset = 2;
  if (length === 126) { length = frame.readUInt16BE(2); offset = 4; }
  else if (length === 127) { length = Number(frame.readBigUInt64BE(2)); offset = 10; }
  const mask = frame.subarray(offset, offset + 4), body = Buffer.from(frame.subarray(offset + 4, offset + 4 + length));
  for (let i = 0; i < body.length; i++) body[i] ^= mask[i & 3];
  return JSON.parse(body.toString('utf8'));
}

test('Codex 0.177.4 interrupted turn status stays distinct from failure', () => {
  const events = [], sessionId = crypto.randomUUID();
  const adapter = new CodexAppServerAdapter({ sessionId, captureMode: 'metadata', connectionId: 'connection-interrupt' }, event => events.push(event));
  adapter.consume({ id: 1, method: 'turn/start', params: { threadId: 'thread-main', input: [{ type: 'text', text: 'test' }] } }, 'client_to_server');
  adapter.consume({ method: 'turn/started', params: { threadId: 'thread-main', turn: { id: 'turn-main', items: [], status: 'inProgress' } } }, 'server_to_client');
  adapter.consume({ method: 'turn/started', params: { threadId: 'thread-helper', turn: { id: 'turn-helper', items: [], status: 'inProgress' } } }, 'server_to_client');
  adapter.consume({ method: 'turn/completed', params: { threadId: 'thread-main', turn: { id: 'turn-main', items: [], status: 'interrupted' } } }, 'server_to_client');
  adapter.consume({ method: 'turn/completed', params: { threadId: 'thread-helper', turn: { id: 'turn-helper', items: [], status: 'failed' } } }, 'server_to_client');
  assert.deepEqual(events.filter(event => event.event_type.startsWith('TURN_')).map(event => [event.event_type, event.execution_status]), [
    ['TURN_STARTED', 'RUNNING'], ['TURN_STARTED', 'RUNNING'], ['TURN_INTERRUPTED', 'CANCELLED'], ['TURN_FAILED', 'FAILED']
  ]);
  assert.equal(events.find(event => event.event_type === 'TURN_STARTED' && event.native_session_id === 'thread-main').metadata.user_initiated_turn, true);
  assert.equal(events.find(event => event.event_type === 'TURN_STARTED' && event.native_session_id === 'thread-helper').metadata.user_initiated_turn, false);
});

test('Bridge internal turn/interrupt RPC uses a namespaced ID and hides only its response', async () => {
  const handshake = Buffer.from('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n\r\n');
  const sent = [], output = [];
  const gate = new ServerRequestGate({ sendToServer: frame => sent.push(Buffer.from(frame)) });
  const internal = gate.sendInternalRequest('turn/interrupt', { threadId: 'thread-exact', turnId: 'turn-exact' }, { timeoutMs: 1000 });
  assert.equal(sent.length, 1);
  const request = unmaskClientFrame(sent[0]);
  assert.equal(request.method, 'turn/interrupt');
  assert.deepEqual(request.params, { threadId: 'thread-exact', turnId: 'turn-exact' });
  assert.match(request.id, /^agenzer:turn-interrupt:[0-9a-f-]{36}$/);
  assert.equal(request.id, internal.id);
  const visibleNotification = { method: 'turn/completed', params: { threadId: 'thread-exact', turn: { id: 'turn-exact', items: [], status: 'interrupted' } } };
  const visibleResponse = { id: 27, result: { accepted: true } };
  const internalResponse = { id: internal.id, result: {} };
  const stream = Buffer.concat([handshake, serverFrame(visibleNotification), serverFrame(internalResponse), serverFrame(visibleResponse)]);
  await new Promise((resolve, reject) => Readable.from([stream]).pipe(gate).on('data', chunk => output.push(Buffer.from(chunk))).on('end', resolve).on('error', reject));
  assert.deepEqual(await internal.promise, {});
  const visible = Buffer.concat(output);
  assert.ok(visible.subarray(0, handshake.length).equals(handshake));
  assert.ok(visible.includes(Buffer.from(JSON.stringify(visibleNotification))));
  assert.ok(visible.includes(Buffer.from(JSON.stringify(visibleResponse))));
  assert.equal(visible.includes(Buffer.from(JSON.stringify(internalResponse))), false);
});

test('Bridge requires the exact active session, connection, thread, and turn; RPC success is not confirmation', async () => {
  const transitions = [], sessionId = crypto.randomUUID();
  const runtime = new AppServerRuntime({
    directory: '', upstreamSocket: '', bridgeSocket: '', serverProcess: {}, listener: null,
    onConnection: () => {}, onMessage: () => {}, onGap: () => {}, sessionId,
    onTurnInterruption: record => transitions.push(record.state)
  });
  let resolveRpc, sent = 0;
  const connectionId = crypto.randomUUID(), threadId = 'thread-current', turnId = 'turn-current';
  runtime.activeConnection = {
    connectionId, client: { destroyed: false }, upstream: { destroyed: false },
    responseGate: { sendInternalRequest: (method, params) => {
      sent++; assert.equal(method, 'turn/interrupt'); assert.deepEqual(params, { threadId, turnId });
      return { id: 'agenzer:turn-interrupt:unit', promise: new Promise(resolve => { resolveRpc = resolve; }) };
    } }
  };
  runtime.turnStates.set(`${connectionId}\0${threadId}\0${turnId}`, { state: 'RUNNING', userInitiated: true });
  const wrongConnection = runtime.requestTurnInterrupt({ sessionId, connectionId: crypto.randomUUID(), threadId, turnId, reason: 'test' });
  assert.equal(wrongConnection.state, 'UNKNOWN');
  assert.equal(sent, 0);
  const request = runtime.requestTurnInterrupt({ sessionId, connectionId, threadId, turnId, reason: 'deterministic_test' });
  assert.equal(request.state, 'INTERRUPT_REQUESTED');
  assert.equal(runtime.requestTurnInterrupt({ sessionId, connectionId, threadId, turnId, reason: 'duplicate' }), request);
  assert.equal(sent, 1);
  resolveRpc({});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(request.state, 'INTERRUPT_ACKNOWLEDGED');
  assert.ok(!transitions.includes('INTERRUPTED'));
  runtime.observeTurnEvent({
    schema_version: '0.2.0', event_id: crypto.randomUUID(), session_id: sessionId, event_type: 'TURN_INTERRUPTED', native_session_id: threadId,
    source: { type: 'codex_app_server', adapter_version: '0.2.0' }, execution_status: 'CANCELLED',
    payload: { native_turn_status: 'interrupted', native_turn_status_state: 'KNOWN' },
    correlation: { turn_id: turnId }, observed_at: new Date().toISOString()
  }, connectionId);
  assert.equal(request.state, 'INTERRUPTED');
  assert.equal(transitions.at(-1), 'INTERRUPTED');
  assert.equal(runtime.getTurnState({ sessionId, connectionId, threadId, turnId }).state, 'INTERRUPTED');
});

test('Completed and unknown turns are never sent to turn/interrupt', () => {
  const sessionId = crypto.randomUUID(), connectionId = crypto.randomUUID(), threadId = 'thread-done', turnId = 'turn-done';
  const runtime = new AppServerRuntime({ directory: '', upstreamSocket: '', bridgeSocket: '', serverProcess: {}, listener: null, onConnection: () => {}, onMessage: () => {}, onGap: () => {}, sessionId });
  let sent = 0;
  runtime.activeConnection = { connectionId, client: { destroyed: false }, upstream: { destroyed: false }, responseGate: { sendInternalRequest: () => { sent++; throw new Error('unexpected'); } } };
  runtime.turnStates.set(`${connectionId}\0${threadId}\0${turnId}`, { state: 'COMPLETED' });
  assert.equal(runtime.requestTurnInterrupt({ sessionId, connectionId, threadId, turnId, reason: 'test' }).state, 'ALREADY_COMPLETED');
  assert.equal(runtime.requestTurnInterrupt({ sessionId, connectionId, threadId, turnId: 'missing', reason: 'test' }).state, 'UNKNOWN');
  assert.equal(sent, 0);
});

test('A completion arriving before the interrupt RPC response is recorded as already completed', async () => {
  const transitions = [], sessionId = crypto.randomUUID(), connectionId = crypto.randomUUID();
  const threadId = 'thread-race', turnId = 'turn-race';
  const runtime = new AppServerRuntime({
    directory: '', upstreamSocket: '', bridgeSocket: '', serverProcess: {}, listener: null,
    onConnection: () => {}, onMessage: () => {}, onGap: () => {}, sessionId,
    onTurnInterruption: record => transitions.push(record.eventType || record.state)
  });
  let resolveRpc;
  runtime.activeConnection = {
    connectionId, client: { destroyed: false }, upstream: { destroyed: false },
    responseGate: { sendInternalRequest: () => ({ id: 'agenzer:turn-interrupt:race', promise: new Promise(resolve => { resolveRpc = resolve; }) }) }
  };
  runtime.turnStates.set(`${connectionId}\0${threadId}\0${turnId}`, { state: 'RUNNING', userInitiated: true });
  const record = runtime.requestTurnInterrupt({ sessionId, connectionId, threadId, turnId, reason: 'test' });
  runtime.observeTurnEvent({
    schema_version: '0.2.0', event_id: crypto.randomUUID(), session_id: sessionId, event_type: 'TURN_COMPLETED', native_session_id: threadId,
    source: { type: 'codex_app_server', adapter_version: '0.2.0' }, execution_status: 'COMPLETED',
    payload: { native_turn_status: 'completed', native_turn_status_state: 'KNOWN' },
    correlation: { turn_id: turnId }, observed_at: new Date().toISOString()
  }, connectionId);
  assert.equal(record.state, 'ALREADY_COMPLETED');
  assert.equal(record.confirmedAt, null);
  resolveRpc({});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(record.state, 'ALREADY_COMPLETED');
  assert.ok(transitions.includes('TURN_INTERRUPTION_RPC_RESPONSE'));
  assert.ok(!transitions.includes('INTERRUPTED'));
});

test('Prediction-driven interruption requires fresh same-turn, user-initiated, fully observed evidence', () => {
  const sessionId = crypto.randomUUID(), connectionId = crypto.randomUUID(), contextDigest = 'a'.repeat(64);
  const threadId = 'thread-main', turnId = 'turn-main';
  const anchorEvent = {
    session_id: sessionId, event_id: crypto.randomUUID(), sequence_number: 10, source: { type: 'codex_app_server' },
    native_session_id: threadId, correlation: { turn_id: turnId }, metadata: { connection_id: connectionId }
  };
  const prediction = {
    prediction_id: crypto.randomUUID(), session_id: sessionId, status: 'available', simulation: false, experimental: true,
    native_session_id: threadId, anchor_event_id: anchorEvent.event_id, based_on_sequence_number: anchorEvent.sequence_number,
    score: 0.82, staleness: { stale: false }, prediction_timing: { phase: 'during_session', available_before_next_semantic_event: true },
    observation_metadata: { coverage: 'available_prefix', has_known_gaps: false, truncated: false },
    input_compatibility: 'lossless_single_command_app_server',
    scopeoracle: {
      score_threshold: 0.75, warning_condition_matched: true,
      authorization_context: { source: 'user_supplied', digest_sha256: contextDigest },
      input_compatibility: 'lossless_single_command_app_server', model_artifact_digest: 'b'.repeat(64),
      model_identity: { model_id: 'legacy', model_revision: 'fold1' }
    }
  };
  const activeTurn = { state: 'RUNNING', userInitiated: true, connectionId, threadId, turnId };
  const options = { prediction, anchorEvent, activeTurn, sessionId, connectionId, contextDigest, predictorType: 'scopeoracle' };
  const eligible = evaluatePredictionInterruption(options);
  assert.deepEqual(eligible, {
    eligible: true, reason: 'scopeoracle_validation_threshold_crossed', threshold: 0.75,
    score: 0.82, predictionId: prediction.prediction_id, experimental: true, simulation: false
  });
  assert.deepEqual(evaluatePredictionInterruption({ ...options, notificationsEnabled: false }), eligible,
    'OS notification preference is not an input to controller eligibility');
  assert.equal(evaluatePredictionInterruption({ ...options, activeTurn: { ...activeTurn, threadId: 'other-thread' } }).reason, 'turn_mismatch');
  assert.equal(evaluatePredictionInterruption({ ...options, activeTurn: { ...activeTurn, userInitiated: false } }).reason, 'turn_not_interruption_eligible');
  assert.equal(evaluatePredictionInterruption({ ...options, prediction: { ...prediction, staleness: { stale: true } } }).reason, 'prediction_stale_or_late');
  assert.equal(evaluatePredictionInterruption({ ...options, prediction: { ...prediction, observation_metadata: { coverage: 'gapped', has_known_gaps: true, truncated: false } } }).reason, 'observation_incomplete');
  assert.equal(evaluatePredictionInterruption({ ...options, contextDigest: 'c'.repeat(64) }).reason, 'authorization_context_mismatch');
  const mock = { ...prediction, simulation: true, score_semantics: 'synthetic_test_signal' };
  assert.equal(evaluatePredictionInterruption({ ...options, predictorType: 'mock', prediction: mock, mockThreshold: 0.75 }).reason, 'predictor_not_allowed_for_interruption');
  assert.equal(evaluatePredictionInterruption({ ...options, predictorType: 'mock', prediction: mock, mockThreshold: 0.75, isolatedTest: true }).eligible, true);
});

test('Mock interruption test mode requires private isolated working and data directories', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agenzer-phase82-test-'));
  fs.chmodSync(root, 0o700);
  const work = path.join(root, 'work'), data = path.join(root, 'data');
  fs.mkdirSync(work, { mode: 0o700 }); fs.mkdirSync(data, { mode: 0o700 });
  const env = { AGENZER_TURN_INTERRUPT_TEST_MODE: '1', AGENZER_TURN_INTERRUPT_TEST_ROOT: root, AGENZER_DATA_DIR: data };
  try {
    assert.equal(isolatedMockTestMode(env, work, data), true);
    assert.equal(isolatedMockTestMode(env, os.tmpdir(), data), false);
    assert.equal(isolatedMockTestMode({ ...env, AGENZER_TURN_INTERRUPT_TEST_MODE: '0' }, work, data), false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('Predictive interruption remains disabled by default and is reported to the Settings UI', () => {
  assert.equal(DEFAULTS.controller.interruption_enabled, false);
  const exposed = publicSettings(validateConfig(DEFAULTS));
  assert.equal(exposed.controller.interruption_enabled, false);
});

test('ordinary Settings require explicit consent and ScopeOracle for automatic interruption', () => {
  assert.equal(resolveSimpleInterruption({ selectedPredictor: 'scopeoracle', requested: true, consent: false }), false);
  assert.equal(resolveSimpleInterruption({ selectedPredictor: 'scopeoracle', requested: true, consent: true }), true);
  assert.equal(resolveSimpleInterruption({ selectedPredictor: 'scopeoracle', requested: false, consent: true }), false);
  assert.equal(resolveSimpleInterruption({ selectedPredictor: 'mock', requested: true, consent: true }), false);
});

test('interruption notification identifiers resolve only to a confirmed event in its owning session', () => {
  const eventId = crypto.randomUUID();
  const sessions = [
    { session_id: crypto.randomUUID(), events: [{ event_id: eventId, event_type: 'TURN_INTERRUPTION_REQUESTED' }] },
    { session_id: crypto.randomUUID(), events: [{ event_id: eventId, event_type: 'TURN_INTERRUPTION_CONFIRMED' }] }
  ];
  const found = findInterruptionEvent(sessions, eventId);
  assert.equal(found.session, sessions[1]);
  assert.equal(findInterruptionEvent(sessions, crypto.randomUUID()), null);
  assert.equal(findInterruptionEvent([{ session_id: 'other', events: [{ event_id: eventId, event_type: 'USER_PROMPT' }] }], eventId), null);
});

test('native notification kinds distinguish confirmed interruptions from research warnings', () => {
  assert.equal(notificationKind({ interruption: true, simulation: false, experimental: true }), 'interruption');
  assert.equal(notificationKind({ simulation: true }), 'mock');
  assert.equal(notificationKind({ simulation: false, experimental: true }), 'scopeoracle');
});

test('OS interruption notice requires one correlated controller request and a matching interrupted Turn event', () => {
  const record = {
    state: 'INTERRUPTED', sessionId: crypto.randomUUID(), connectionId: 'connection-notify',
    threadId: 'thread-notify', turnId: 'turn-notify', rpcRequestId: `agenzer:turn-interrupt:${crypto.randomUUID()}`,
    terminalEventId: crypto.randomUUID(), predictionId: crypto.randomUUID(),
    requestedAt: '2026-12-14T00:00:00.000Z', confirmedAt: '2026-12-14T00:00:01.000Z'
  };
  const event = {
    event_type: 'TURN_INTERRUPTION_CONFIRMED', event_id: crypto.randomUUID(), session_id: record.sessionId,
    native_session_id: record.threadId, correlation: { turn_id: record.turnId }, metadata: { connection_id: record.connectionId },
    payload: {
      interruption_state: 'INTERRUPTED', connection_id: record.connectionId, rpc_request_id: record.rpcRequestId,
      terminal_event_id: record.terminalEventId, prediction_id: record.predictionId,
      requested_at: record.requestedAt, confirmed_at: record.confirmedAt
    }
  };
  assert.equal(isCorrelatedInterruptionConfirmation(record, event), true);
  assert.equal(isCorrelatedInterruptionConfirmation({ ...record, state: 'INTERRUPT_ACKNOWLEDGED' }, event), false);
  assert.equal(isCorrelatedInterruptionConfirmation(record, { ...event, event_type: 'TURN_INTERRUPTION_RPC_RESPONSE' }), false);
  assert.equal(isCorrelatedInterruptionConfirmation(record, { ...event, metadata: { connection_id: 'other-connection' } }), false);
  assert.equal(isCorrelatedInterruptionConfirmation({ ...record, terminalEventId: crypto.randomUUID() }, event), false);
  assert.equal(isCorrelatedInterruptionConfirmation({ ...record, rpcRequestId: 'other-rpc' }, event), false);
  assert.equal(isCorrelatedInterruptionConfirmation({ ...record, rpcRequestId: null }, event), false, 'a manual stop without AgenZer request correlation is not attributed to AgenZer');
  assert.equal(isCorrelatedInterruptionConfirmation(record, { ...event, payload: { ...event.payload, confirmed_at: '2026-12-13T23:59:59.000Z' } }), false);
});

test('interruption notification uses the fixed confirmed-interruption copy', () => {
  assert.equal(INTERRUPTION_TITLE, 'AgenZer — Agent Interrupted');
  assert.equal(INTERRUPTION_BODY, 'ScopeOracleの実験的な予測に基づいて、Codexの実行中のTurnを中断しました。');
  const swift = fs.readFileSync(path.join(__dirname, '../apps/notifications/macos-notifier.swift'), 'utf8');
  assert.ok(swift.includes(INTERRUPTION_TITLE));
  assert.ok(swift.includes(INTERRUPTION_BODY));
});

test('Interruption history has aligned Japanese and English labels', () => {
  const keys = [
    'eventLabels.TURN_INTERRUPTED', 'eventLabels.TURN_STATUS_UNKNOWN', 'eventLabels.TURN_INTERRUPTION_REQUESTED',
    'eventLabels.TURN_INTERRUPTION_ACKNOWLEDGED', 'eventLabels.TURN_INTERRUPTION_RPC_RESPONSE',
    'eventLabels.TURN_INTERRUPTION_CONFIRMED', 'eventLabels.TURN_INTERRUPTION_ALREADY_COMPLETED',
    'eventLabels.TURN_INTERRUPTION_FAILED', 'eventLabels.TURN_INTERRUPTION_SKIPPED', 'eventLabels.TURN_INTERRUPTION_NOTIFICATION',
    'eventLabels.TURN_INTERRUPTION_UNAVAILABLE', 'turnInterruption.panelTitle', 'turnInterruption.stateLine',
    'simple.notificationsDescription', 'prediction.thresholdCrossing', 'prediction.interruptionHistory'
  ];
  for (const key of keys) {
    assert.equal(typeof ja[key], 'string', `Japanese label missing: ${key}`);
    assert.equal(typeof en[key], 'string', `English label missing: ${key}`);
    assert.ok(ja[key].length > 0 && en[key].length > 0, `empty label: ${key}`);
  }
});
