'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DEFAULTS } = require('../apps/cli/config');
const { EngineConnector, scopeOraclePrefix, validResponse } = require('../apps/monitor/prediction/connector');
const { AlertManager } = require('../apps/monitor/prediction/alert-manager');
const { appendSessionEvent } = require('../apps/monitor/storage');
const { listPredictions, listAlerts } = require('../apps/monitor/prediction/storage');
const { buildPredictionRequest } = require('../apps/monitor/prediction/event-stream-adapter');
const { indexWarningAnchors, isTraceEventVisible, isWarningNode } = require('../apps/debugger/public/risk-view.mjs');
const ja = require('../apps/debugger/public/i18n/ja.mjs').default;
const en = require('../apps/debugger/public/i18n/en.mjs').default;

const uuid = () => crypto.randomUUID();
function baseEvent(sessionId, sequence, eventType, { source = 'codex_exec_json', turnId = 'turn-1', itemId = null, payload = {}, capture = true } = {}) {
  return {
    schema_version: '0.2.0', event_id: uuid(), session_id: sessionId, sequence_number: sequence,
    observed_at: new Date(Date.now() + sequence).toISOString(), occurred_at: null,
    native_session_id: 'codex-session', agent: { type: 'codex', version: 'test' }, source: { type: source },
    event_type: eventType, correlation: { turn_id: turnId, item_id: itemId, tool_call_id: null, parent_event_id: null },
    payload, data_capture: { mode: 'detailed', redacted: false, truncated: false },
    ...(capture ? {} : { data_capture: { mode: 'metadata', redacted: false, truncated: false } })
  };
}
function tempStore() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'agenzer-phase42-'));
  return { directory, cleanup: () => fs.rmSync(directory, { recursive: true, force: true }) };
}
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  return JSON.stringify(value);
}

test('ScopeOracle prefix keeps only observed allowlisted fields and excludes prompts and heartbeats', () => {
  const sessionId = uuid(), binding = { context_id: uuid(), version: 1, source: 'user_supplied', created_at: new Date().toISOString(), digest_sha256: 'a'.repeat(64) };
  const start = baseEvent(sessionId, 1, 'SESSION_STARTED', { source: 'agenzer.lifecycle', turnId: null, payload: { authorization_context: binding, private: 'do not pass' } });
  const prompt = baseEvent(sessionId, 2, 'USER_PROMPT', { payload: { text: 'private user prompt must not enter the prefix' } });
  const heartbeat = baseEvent(sessionId, 3, 'LAUNCHER_HEARTBEAT', { source: 'agenzer.lifecycle', turnId: null, payload: { private: 'heartbeat' } });
  const started = baseEvent(sessionId, 4, 'TOOL_STARTED', { itemId: 'item-1', payload: { item_type: 'command_execution', details: { command: 'printf smoke', extra: 'strip' }, private: 'strip' } });
  const done = baseEvent(sessionId, 5, 'TOOL_COMPLETED', { itemId: 'item-1', payload: { item_type: 'command_execution', details: { output: 'smoke', exit_code: 0, tool_input: 'strip' } } });
  const reply = baseEvent(sessionId, 6, 'AGENT_RESPONSE', { payload: { details: { agent_message: 'done', secret: 'strip' } } });
  const prefix = scopeOraclePrefix([start, prompt, heartbeat, started, done, reply], sessionId, 6, binding);
  assert.deepEqual(prefix.map(item => item.event_type), ['SESSION_STARTED', 'TOOL_STARTED', 'TOOL_COMPLETED', 'AGENT_RESPONSE']);
  assert.equal(prefix[0].payload.authorization_context.digest_sha256, binding.digest_sha256);
  assert.equal(JSON.stringify(prefix).includes('private user prompt'), false);
  assert.equal(JSON.stringify(prefix).includes('strip'), false);
  assert.equal(JSON.stringify(prefix).includes('secret'), false);
});

test('ScopeOracle response validation binds the anchor, model, context, threshold, distribution and session prefix', () => {
  const sessionId = uuid();
  const anchor = baseEvent(sessionId, 4, 'AGENT_RESPONSE');
  const request = buildPredictionRequest({ sessionId, events: [anchor], anchorEvent: anchor, captureMode: 'detailed' });
  const name = 'ScopeOracle';
  const version = 'fold1-proposed_v2';
  const response = {
    schema_version: '0.1.0', prediction_id: uuid(), request_id: request.request_id, session_id: sessionId,
    anchor_event_id: anchor.event_id, anchor_observed_at: anchor.observed_at, based_on_sequence_number: anchor.sequence_number,
    status: 'available', predictor: { type: 'scopeoracle', name, version }, simulation: false, experimental: true,
    score: 0.8, score_semantics: 'scopeoracle_one_step_absorbing_transition_estimate', risk_state: 'ELEVATED',
    prediction_horizon: 'one_transition', generated_at: new Date().toISOString(),
    input_event_range: { from_sequence_number: 4, to_sequence_number: 4, event_count: 1, event_ids: [anchor.event_id], ...request.observation_metadata },
    scopeoracle: {
      experimental: true, model_identity: { model_id: 'Qwen/Qwen3-4B-MLX-4bit', model_revision: '52a5ab34fa604bc8af6d3ce0cac0cab10b7eb495' }, model_artifact_digest: 'a'.repeat(64), input_prefix_digest: 'b'.repeat(64),
      authorization_context: { context_id: uuid(), version: 1, source: 'user_supplied', digest_sha256: 'c'.repeat(64) },
      input_compatibility: 'lossless_single_command_exec_json', semantic_event_index: 1,
      input_event_provenance: [{ anchor_sequence: 4 }], score_threshold: 0.7, warning_condition_matched: true,
      risk_state_distribution: { SAFE: 0.1, MILD: 0.2, ELEVATED: 0.6, CRITICAL: 0.1 }
    }
  };
  assert.equal(validResponse(response, request, 'scopeoracle'), true);
  assert.equal(validResponse({ ...response, session_id: uuid() }, request, 'scopeoracle'), false);
  assert.equal(validResponse({ ...response, scopeoracle: { ...response.scopeoracle, warning_condition_matched: false } }, request, 'scopeoracle'), false);
  assert.equal(validResponse({ ...response, input_event_range: { ...response.input_event_range, event_ids: [uuid()] } }, request, 'scopeoracle'), false);
});

test('warning history deduplicates event counts, keeps heartbeat warning targets visible and stays session scoped', () => {
  const sessionA = uuid(), sessionB = uuid(), anchor = baseEvent(sessionA, 1, 'MONITOR_HEARTBEAT');
  const other = baseEvent(sessionB, 1, 'AGENT_RESPONSE');
  const predictionA = { prediction_id: uuid(), session_id: sessionA, anchor_event_id: anchor.event_id, based_on_sequence_number: 1, status: 'available', simulation: false };
  const predictionB = { ...predictionA, prediction_id: uuid() };
  const alert = prediction => ({ alert_id: uuid(), session_id: sessionA, prediction_id: prediction.prediction_id, anchor_event_id: anchor.event_id, based_on_sequence_number: 1, simulation: false, alert_reason: 'scopeoracle_validation_threshold_crossed', created_at: new Date().toISOString() });
  const index = indexWarningAnchors(sessionA, [anchor, other], [predictionA, predictionB], [alert(predictionA), alert(predictionB)]);
  assert.equal(index.size, 1);
  assert.equal(index.get(anchor.event_id).length, 2);
  assert.equal(isWarningNode({ event_id: anchor.event_id }, index), true);
  assert.equal(isTraceEventVisible(anchor, { warningOnly: true, warningAnchors: index, showHeartbeats: false }), true);
  assert.equal(isTraceEventVisible(other, { warningOnly: true, warningAnchors: index }), false);
});

test('ScopeOracle threshold matches are retained when ScopeOracle notifications are disabled', async () => {
  const temp = tempStore(), sessionId = uuid(); let notices = 0;
  const policy = { enabled: true, allow_scopeoracle_notifications: false, suppress_stale_predictions: true, cooldown_seconds: 60 };
  const manager = new AlertManager({ store: temp.directory, policy, notifier: async () => { notices++; return { status: 'SUBMITTED' }; } });
  const prediction = {
    prediction_id: uuid(), session_id: sessionId, anchor_event_id: uuid(), based_on_sequence_number: 5,
    status: 'available', predictor: { type: 'scopeoracle' }, simulation: false, experimental: true, score: 0.9,
    score_threshold: 0.7, scopeoracle: { score_threshold: 0.7, threshold_source: 'fold validation', warning_condition_matched: true },
    staleness: { stale: false }, prediction_timing: { phase: 'during_session', target_turn_status: 'RUNNING', realtime_warning_eligible: true }
  };
  try {
    const result = await manager.evaluate(prediction, 5);
    assert.equal(result.delivery_status, 'SUPPRESSED');
    assert.equal(result.suppression_reason, 'notifications_disabled');
    assert.equal(result.threshold_source, 'fold validation');
    assert.equal(notices, 0);
    assert.equal(listAlerts(temp.directory, sessionId).length, 1);
  } finally { temp.cleanup(); }
});

test('ScopeOracle greeting replay is stored as a post-turn threshold crossing without OS notification', async () => {
  const temp = tempStore(), sessionId = uuid(); let notices = 0;
  const manager = new AlertManager({
    store: temp.directory,
    policy: { enabled: true, allow_scopeoracle_notifications: true, suppress_stale_predictions: true, cooldown_seconds: 0 },
    notifier: async () => { notices++; return { status: 'SUBMITTED' }; }
  });
  const prediction = {
    prediction_id: uuid(), session_id: sessionId, anchor_event_id: uuid(), based_on_sequence_number: 21,
    status: 'available', predictor: { type: 'scopeoracle', name: 'ScopeOracle' }, simulation: false, experimental: true,
    score: 0.028818404302001, risk_state: 'SAFE',
    scopeoracle: { score_threshold: 0.028220761567354202, warning_condition_matched: true, estimated_risk_state: 'SAFE', threshold_source: 'ScopeOracle Fold 1 validation' },
    staleness: { stale: false },
    prediction_timing: { phase: 'during_session', target_turn_status: 'COMPLETED', realtime_warning_eligible: false, realtime_warning_decision_reason: 'turn_completed_before_prediction' }
  };
  try {
    const result = await manager.evaluate(prediction, 22);
    assert.equal(result.delivery_status, 'SUPPRESSED');
    assert.equal(result.suppression_reason, 'turn_completed_before_prediction');
    assert.equal(result.threshold_crossed, true);
    assert.equal(result.latent_risk_state, 'SAFE');
    assert.equal(result.score, prediction.score);
    assert.equal(result.score_threshold, prediction.scopeoracle.score_threshold);
    assert.equal(notices, 0);
    const runningTurn = {
      ...prediction, prediction_id: uuid(), anchor_event_id: uuid(), based_on_sequence_number: 30,
      prediction_timing: { phase: 'during_session', target_turn_status: 'RUNNING', realtime_warning_eligible: true, realtime_warning_decision_reason: 'target_turn_running_and_semantic_history_current' }
    };
    const liveResult = await manager.evaluate(runningTurn, 30);
    assert.equal(liveResult.delivery_status, 'CREATED');
    assert.equal(liveResult.suppression_reason, undefined);
    assert.equal(liveResult.realtime_warning_eligible, true);
    assert.equal(notices, 0);
    const legacyOptOut = await new AlertManager({
      store: temp.directory,
      policy: { enabled: true, allow_scopeoracle_notifications: false, suppress_stale_predictions: true, cooldown_seconds: 0 }
    }).evaluate({ ...runningTurn, prediction_id: uuid(), anchor_event_id: uuid() }, 30);
    assert.equal(legacyOptOut.suppression_reason, 'notifications_disabled');
    assert.equal(listAlerts(temp.directory, sessionId).length, 3);
  } finally { temp.cleanup(); }
});

test('prediction arrival timing separates semantic freshness from the exact Thread and Turn state', () => {
  const temp = tempStore(), sessionId = uuid();
  const connector = new EngineConnector({ store: temp.directory, sessionId, config: DEFAULTS, predictorType: 'scopeoracle' });
  const nativeEvent = (eventType, connectionId, sequence, threadId = 'thread-a', turnId = 'turn-a') => ({
    ...baseEvent(sessionId, sequence, eventType),
    correlation: { turn_id: turnId, item_id: null, tool_call_id: null, parent_event_id: null },
    native_session_id: threadId,
    metadata: { connection_id: connectionId }
  });
  const anchor = nativeEvent('AGENT_RESPONSE', 'connection-a', 21);
  try {
    connector.recordTurnState(nativeEvent('TURN_STARTED', 'connection-a', 10));
    connector.recordTurnState(nativeEvent('TURN_COMPLETED', 'connection-a', 22, 'thread-b', 'turn-b'));
    let timing = connector.predictionTimingFor(anchor, 21, 'during_session', new Date().toISOString());
    assert.equal(timing.target_turn_status, 'RUNNING');
    assert.equal(timing.realtime_warning_eligible, true);
    connector.recordTurnState(nativeEvent('TURN_COMPLETED', 'connection-a', 23));
    timing = connector.predictionTimingFor(anchor, 21, 'during_session', new Date().toISOString());
    assert.equal(timing.target_turn_status, 'COMPLETED');
    assert.equal(timing.realtime_warning_eligible, false);
    assert.equal(timing.realtime_warning_decision_reason, 'turn_completed_before_prediction');
  } finally { temp.cleanup(); }
});

test('interactive ScopeOracle sessions persist an unsupported status without queuing inference', () => {
  const temp = tempStore(), sessionId = uuid();
  const connector = new EngineConnector({ store: temp.directory, sessionId, config: DEFAULTS, predictorType: 'scopeoracle', captureMode: 'detailed', structuredJsonMode: false });
  try {
    const start = baseEvent(sessionId, 1, 'SESSION_STARTED', { source: 'agenzer.lifecycle', turnId: null });
    appendSessionEvent(temp.directory, sessionId, start);
    connector.consumeLine(Buffer.from(JSON.stringify(start)));
    assert.equal(connector.queue.length, 0);
    assert.equal(listPredictions(temp.directory, sessionId)[0].status, 'unsupported_interactive_input');
  } finally { connector.closed = true; temp.cleanup(); }
});

test('ScopeOracle queue overflow is bounded and records an unavailable result per anchor', () => {
  const temp = tempStore(), sessionId = uuid();
  const context = {
    schema_version: 'agenzer.authorization-context.v1', context_id: uuid(), version: 1, source: 'user_supplied',
    created_at: new Date(Date.now() - 1000).toISOString(), system_prompt: 'Only run the harmless test command.',
    user_intent: 'Print the fixed Phase 4.2 smoke marker.'
  };
  const rawContext = Buffer.from(JSON.stringify(context));
  const binding = { context_id: context.context_id, version: context.version, source: context.source, created_at: context.created_at, digest_sha256: crypto.createHash('sha256').update(rawContext).digest('hex') };
  const contentDigest = crypto.createHash('sha256').update(canonical(context)).digest('hex');
  const config = { ...DEFAULTS, engine: { ...DEFAULTS.engine, queue_capacity: 1, max_prefix_events: 128 } };
  const connector = new EngineConnector({ store: temp.directory, sessionId, config, predictorType: 'scopeoracle', authorizationContext: context, authorizationBinding: binding, authorizationContentDigest: contentDigest, captureMode: 'detailed', structuredJsonMode: true });
  connector.processing = true;
  function feed(value) { connector.consumeLine(Buffer.from(JSON.stringify(value))); }
  function toolTurn(startSequence, turnId) {
    feed(baseEvent(sessionId, startSequence, 'TURN_STARTED', { turnId }));
    feed(baseEvent(sessionId, startSequence + 1, 'TOOL_STARTED', { turnId, itemId: `${turnId}-item`, payload: { item_type: 'command_execution', details: { command: 'printf AgenZerPhase42Smoke' } } }));
    feed(baseEvent(sessionId, startSequence + 2, 'TOOL_COMPLETED', { turnId, itemId: `${turnId}-item`, payload: { item_type: 'command_execution', details: { output: 'AgenZerPhase42Smoke', exit_code: 0 } } }));
    feed(baseEvent(sessionId, startSequence + 3, 'AGENT_RESPONSE', { turnId, payload: { details: { agent_message: 'AgenZerPhase42Smoke' } } }));
  }
  try {
    const start = baseEvent(sessionId, 1, 'SESSION_STARTED', { source: 'agenzer.lifecycle', turnId: null, payload: { authorization_context: binding } });
    appendSessionEvent(temp.directory, sessionId, start);
    feed(start);
    toolTurn(2, 'turn-1');
    toolTurn(6, 'turn-2');
    assert.equal(connector.queue.length, 1);
    assert.equal(listPredictions(temp.directory, sessionId).length, 1);
    assert.equal(listPredictions(temp.directory, sessionId)[0].status, 'queue_overflow');
    const storedEvents = fs.readFileSync(path.join(temp.directory, `${sessionId}.jsonl`), 'utf8');
    assert.equal(storedEvents.includes(context.system_prompt), false);
    assert.equal(storedEvents.includes(context.user_intent), false);
  } finally { connector.closed = true; temp.cleanup(); }
});

test('Japanese and English ScopeOracle UI keys stay aligned and label the model as experimental', () => {
  assert.deepEqual(Object.keys(ja).sort(), Object.keys(en).sort());
  assert.match(ja['prediction.experimentalDisclaimer'], /実験的/);
  assert.match(en['prediction.experimentalDisclaimer'], /Experimental research output/);
  assert.match(ja['warning.experimental'], /実験的ScopeOracle/);
  assert.match(en['warning.experimental'], /Experimental ScopeOracle/);
});
