'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { DEFAULTS, loadConfig } = require('../apps/cli/config');
const { buildPredictionRequest } = require('../apps/monitor/prediction/event-stream-adapter');
const { EngineConnector, validResponse } = require('../apps/monitor/prediction/connector');
const { AlertManager } = require('../apps/monitor/prediction/alert-manager');
const { appendPrediction, appendAlert, listPredictions, listAlerts, deleteSessionRecords } = require('../apps/monitor/prediction/storage');
const { appendSessionEvent } = require('../apps/monitor/storage');
const { launchEngine, waitForEngine, engineStatus, requestEngine, runtimePaths, stopEngine } = require('../apps/cli/engine-manager');
const { deliverNotification, appleScriptString } = require('../apps/notifications/notification-adapter');
const ja = require('../apps/debugger/public/i18n/ja.mjs').default;
const en = require('../apps/debugger/public/i18n/en.mjs').default;

function event(sessionId, sequence, extra = {}) {
  return {
    schema_version: '0.2.0', event_id: randomUUID(), session_id: sessionId,
    sequence_number: sequence, observed_at: new Date(Date.now() + sequence).toISOString(), occurred_at: null,
    native_session_id: 'native-test', agent: { type: 'codex' }, source: { type: 'codex_exec_json' },
    event_type: 'TOOL_REQUESTED', correlation: { turn_id: null, tool_call_id: null, item_id: null, parent_event_id: null },
    payload: { tool_name: 'shell', details: { command: 'private command marker' } },
    data_capture: { mode: 'detailed', redacted: false, truncated: false }, ...extra
  };
}

function prediction(sessionId, sequence, score, extra = {}) {
  return {
    schema_version: '0.1.0', prediction_id: randomUUID(), request_id: randomUUID(), session_id: sessionId,
    anchor_event_id: randomUUID(), based_on_sequence_number: sequence, status: 'available',
    predictor: { type: 'mock', name: 'deterministic-mock', version: '0.1.0' }, simulation: true,
    score, score_semantics: 'synthetic_test_signal', risk_state: null, prediction_horizon: null,
    requested_at: new Date().toISOString(), generated_at: new Date().toISOString(), received_at: new Date().toISOString(),
    ...extra
  };
}

function temporaryStore(prefix = 'agenzer-phase3-') {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return { directory, cleanup: () => fs.rmSync(directory, { recursive: true, force: true }) };
}

test('Engine and prediction defaults remain explicitly disabled and validated', () => {
  assert.equal(DEFAULTS.engine.enabled, false);
  assert.equal(DEFAULTS.prediction.enabled, false);
  assert.equal(DEFAULTS.notifications.enabled, false);
  assert.equal(loadConfig({ AGENZER_CONFIG: path.join(os.tmpdir(), 'agenzer-config-that-does-not-exist') }).engine.enabled, false);
  const temp = temporaryStore('agenzer-config-');
  try {
    const invalidPath = path.join(temp.directory, 'config.json');
    fs.writeFileSync(invalidPath, JSON.stringify({ engine: { enabled: true, predictor: null } }));
    assert.throws(() => loadConfig({ AGENZER_CONFIG: invalidPath }), /requires engine\.predictor=mock/);
  } finally { temp.cleanup(); }
});

test('event adapter freezes an allowlisted prefix at its anchor and excludes all detail payloads', () => {
  const sessionId = randomUUID();
  const first = event(sessionId, 6);
  const future = event(sessionId, 7, { event_type: 'TOOL_COMPLETED', payload: { details: { output: 'future secret must never flow' } } });
  const request = buildPredictionRequest({ sessionId, events: [first, future], anchorEvent: first, captureMode: 'detailed', requestedAt: first.observed_at });
  assert.equal(request.based_on_sequence_number, 6);
  assert.deepEqual(request.event_prefix.map(row => row.sequence_number), [6]);
  assert.equal(JSON.stringify(request).includes('private command marker'), false);
  assert.equal(JSON.stringify(request).includes('future secret'), false);
  future.event_type = 'MUTATED';
  assert.equal(request.event_prefix.at(-1).event_type, 'TOOL_REQUESTED');
});

test('connector rejects a response that changes event IDs or the anchor observation time', () => {
  const sessionId = randomUUID(), row = event(sessionId, 1);
  const request = buildPredictionRequest({ sessionId, events: [row], anchorEvent: row, captureMode: 'detailed' });
  const response = {
    schema_version: '0.1.0', prediction_id: randomUUID(), request_id: request.request_id,
    session_id: sessionId, anchor_event_id: row.event_id, anchor_observed_at: row.observed_at,
    based_on_sequence_number: 1, status: 'available', predictor: { type: 'mock', name: 'deterministic-mock', version: '0.1.0' }, generated_at: new Date().toISOString(),
    simulation: true, score: 0.1, score_semantics: 'synthetic_test_signal',
    input_event_range: { from_sequence_number: 1, to_sequence_number: 1, event_count: 1, event_ids: [row.event_id], coverage: 'available_prefix', has_known_gaps: false, truncated: false }
  };
  assert.equal(validResponse(response, request), true);
  assert.equal(validResponse({ ...response, anchor_observed_at: '2027-01-01T00:00:00Z' }, request), false);
  assert.equal(validResponse({ ...response, prediction_id: 'not-a-uuid' }, request), false);
  assert.equal(validResponse({ ...response, input_event_range: { ...response.input_event_range, event_ids: [randomUUID()] } }, request), false);
  assert.equal(validResponse({ ...response, status: 'nonsense', score: null }, request), false);
});

test('ingestion gaps and window truncation are carried into observation coverage', () => {
  const sessionId = randomUUID();
  const rows = Array.from({ length: 4 }, (_, index) => event(sessionId, index + 1));
  const request = buildPredictionRequest({ sessionId, events: rows, anchorEvent: rows[3], captureMode: 'detailed', maxPrefixEvents: 2, ingestionGap: true });
  assert.equal(request.event_prefix.length, 2);
  assert.equal(request.observation_metadata.coverage, 'gapped');
  assert.equal(request.observation_metadata.has_known_gaps, true);
  assert.equal(request.observation_metadata.truncated, true);
});

test('connector preserves a window-truncation marker after it has trimmed its in-memory prefix', () => {
  const temp = temporaryStore(); const sessionId = randomUUID(), requests = [];
  const config = { ...DEFAULTS, engine: { ...DEFAULTS.engine, max_prefix_events: 2 } };
  const connector = new EngineConnector({ store: temp.directory, sessionId, config });
  connector.enqueue = anchorEvent => requests.push(buildPredictionRequest({ sessionId, events: connector.events, anchorEvent, captureMode: anchorEvent.data_capture.mode, maxPrefixEvents: connector.maxPrefixEvents, ingestionGap: connector.ingestionGap, prefixTruncated: connector.prefixTruncated }));
  for (let sequence = 1; sequence <= 4; sequence++) connector.consumeLine(Buffer.from(JSON.stringify(event(sessionId, sequence))));
  const request = requests.at(-1);
  assert.deepEqual(request.event_prefix.map(item => item.sequence_number), [3, 4]);
  assert.equal(request.observation_metadata.coverage, 'windowed');
  assert.equal(request.observation_metadata.truncated, true);
  assert.equal(request.observation_metadata.has_known_gaps, true);
  temp.cleanup();
});

test('prediction and alert histories are session scoped, deduplicated, and removed with the session', () => {
  const temp = temporaryStore(); const sessionA = randomUUID(), sessionB = randomUUID();
  try {
    const item = prediction(sessionA, 1, 0.8);
    appendPrediction(temp.directory, item);
    appendPrediction(temp.directory, { ...item });
    assert.equal(listPredictions(temp.directory, sessionA).length, 1);
    assert.equal(listPredictions(temp.directory, sessionB).length, 0);
    const alert = { alert_id: randomUUID(), session_id: sessionA, prediction_id: item.prediction_id, anchor_event_id: item.anchor_event_id, based_on_sequence_number: 1, created_at: item.generated_at, simulation: true, delivery_status: 'CREATED' };
    appendAlert(temp.directory, alert);
    appendAlert(temp.directory, { ...alert, delivery_status: 'OPENED', opened_at: new Date().toISOString() });
    assert.equal(listAlerts(temp.directory, sessionA)[0].delivery_status, 'OPENED');
    assert.deepEqual(deleteSessionRecords(temp.directory, sessionA).sort(), ['alert', 'prediction']);
    assert.equal(listPredictions(temp.directory, sessionA).length, 0);
    assert.equal(listAlerts(temp.directory, sessionA).length, 0);
  } finally { temp.cleanup(); }
});

test('prediction threshold crossings remain visible but never trigger OS notifications', async () => {
  const temp = temporaryStore(); const sessionId = randomUUID(); let notices = 0, clock = 1_000;
  const policy = { enabled: true, allow_simulated_alerts: true, score_threshold: 0.7, cooldown_seconds: 60, notify_on_threshold_crossing: true, suppress_stale_predictions: true };
  const manager = new AlertManager({ store: temp.directory, policy, notifier: async () => { notices++; return { status: 'SUBMITTED' }; }, now: () => clock });
  try {
    assert.equal(await manager.evaluate(prediction(sessionId, 1, 0.6), 1), null);
    const crossing = await manager.evaluate(prediction(sessionId, 2, 0.8), 2);
    assert.equal(crossing.delivery_status, 'SUPPRESSED');
    assert.equal(crossing.suppression_reason, 'prediction_threshold_only');
    assert.equal(crossing.threshold_crossed, true);
    assert.equal(crossing.notification_basis, 'confirmed_automatic_interruption_only');
    assert.equal(notices, 0);
    await manager.evaluate(prediction(sessionId, 3, 0.4), 3);
    const nextCrossing = await manager.evaluate(prediction(sessionId, 4, 0.9), 4);
    assert.equal(nextCrossing.delivery_status, 'SUPPRESSED');
    assert.equal(nextCrossing.suppression_reason, 'prediction_threshold_only');
    const stalePolicy = new AlertManager({ store: temp.directory, policy: { ...policy, cooldown_seconds: 0 }, notifier: async () => { notices++; return { status: 'SUBMITTED' }; }, now: () => clock + 61_000 });
    await stalePolicy.evaluate(prediction(sessionId, 5, 0.6), 5);
    const stale = await stalePolicy.evaluate(prediction(sessionId, 6, 0.9), 7);
    assert.equal(stale.suppression_reason, 'stale_prediction');
    const disallowed = new AlertManager({ store: temp.directory, policy: { ...policy, allow_simulated_alerts: false }, notifier: async () => { notices++; return { status: 'SUBMITTED' }; }, now: () => clock + 100_000 });
    await disallowed.evaluate(prediction(sessionId, 1, 0.6), 1);
    const suppressed = await disallowed.evaluate(prediction(sessionId, 2, 0.9), 2);
    assert.equal(suppressed.suppression_reason, 'simulated_alerts_disabled');
    const notificationsOff = new AlertManager({ store: temp.directory, policy: { ...policy, enabled: false }, notifier: async () => { notices++; return { status: 'SUBMITTED' }; }, now: () => clock + 200_000 });
    await notificationsOff.evaluate(prediction(sessionId, 1, 0.6), 1);
    const off = await notificationsOff.evaluate(prediction(sessionId, 2, 0.9), 2);
    assert.equal(off.delivery_status, 'SUPPRESSED');
    assert.equal(off.suppression_reason, 'notifications_disabled');
    assert.equal(notices, 0);
  } finally { temp.cleanup(); }
});

test('notification adapter uses fixed non-sensitive copy and reports unsupported platforms without spawning', async () => {
  let calls = 0;
  const unsupported = await deliverNotification({ platform: 'linux', spawnProcess: () => { calls++; } });
  assert.equal(unsupported.status, 'UNAVAILABLE');
  assert.equal(calls, 0);
  assert.equal(appleScriptString('x"; do shell script "id'), 'x\\"; do shell script \\"id');
});

test('prediction UI translations stay aligned and clearly label the synthetic test signal', () => {
  assert.deepEqual(Object.keys(ja).sort(), Object.keys(en).sort());
  assert.match(ja['prediction.simulationDisclaimer'], /実際の認可境界逸脱確率ではありません/);
  assert.match(en['prediction.simulationDisclaimer'], /not a probability/i);
});

test('local Engine health, authenticated prediction, idempotency, and persisted connector flow work end to end', async t => {
  const temp = temporaryStore('agenzer-engine-it-');
  t.after(async () => { await stopEngine(temp.directory).catch(() => {}); temp.cleanup(); });
  const sessionId = randomUUID();
  const started = launchEngine(temp.directory, 'mock');
  assert.equal(started.started, true);
  const health = await waitForEngine(temp.directory);
  assert.equal(health.status, 'READY');
  assert.equal((await engineStatus(temp.directory)).status, 'READY');
  // Hook-originated records are appended directly to JSONL, so this exercises
  // the persisted-file tailer rather than the in-process EventBus.
  const row = appendSessionEvent(temp.directory, sessionId, event(sessionId, 1, { source: { type: 'codex_hook' }, payload: { tool_name: 'shell', details: { output: 'private raw detail' } } }));
  const connector = new EngineConnector({ store: temp.directory, sessionId, config: DEFAULTS });
  connector.start();
  const deadline = Date.now() + 5000;
  while (!listPredictions(temp.directory, sessionId).length && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 25));
  const saved = listPredictions(temp.directory, sessionId);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].anchor_event_id, row.event_id);
  assert.equal(saved[0].based_on_sequence_number, row.sequence_number);
  assert.equal(saved[0].simulation, true);
  assert.equal(saved[0].score_semantics, 'synthetic_test_signal');
  assert.equal(JSON.stringify(saved[0]).includes('private raw detail'), false);
  await connector.close();
  const runtime = require('../apps/cli/engine-manager').readPrivateJson(runtimePaths(temp.directory).config);
  const request = buildPredictionRequest({ sessionId, events: [row], anchorEvent: row, captureMode: 'detailed' });
  const first = await requestEngine(runtime, 'POST', '/v1/predict', request);
  const duplicate = await requestEngine(runtime, 'POST', '/v1/predict', request);
  assert.equal(first.statusCode, 200);
  assert.equal(duplicate.body.prediction_id, first.body.prediction_id);
  const unauthorized = await new Promise(resolve => {
    const http = require('node:http');
    const req = http.request({ socketPath: runtime.socket_path, method: 'GET', path: '/v1/health', headers: { Host: 'agenzer-engine' } }, response => { response.resume(); response.on('end', () => resolve(response.statusCode)); });
    req.on('error', error => resolve(error.message)); req.end();
  });
  assert.equal(unauthorized, 401);
  const oversized = await new Promise(resolve => {
    const http = require('node:http');
    const req = http.request({ socketPath: runtime.socket_path, method: 'POST', path: '/v1/predict', headers: { Host: 'agenzer-engine', Authorization: `Bearer ${runtime.token}`, 'Content-Type': 'application/json', 'Content-Length': String(1024 * 1024 + 1) } }, response => { response.resume(); response.on('end', () => resolve(response.statusCode)); });
    req.on('error', error => resolve(error.message)); req.end('{}');
  });
  assert.equal(oversized, 413);
});

test('connector tolerates partial JSONL lines and Engine unavailability without blocking event storage', async t => {
  const temp = temporaryStore();
  t.after(() => temp.cleanup());
  const sessionId = randomUUID();
  const row = event(sessionId, 1, { source: { type: 'codex_hook' } });
  const file = path.join(temp.directory, `${sessionId}.jsonl`);
  const line = JSON.stringify({ ...row, persisted_at: new Date().toISOString() });
  fs.writeFileSync(file, line.slice(0, -12));
  const connector = new EngineConnector({ store: temp.directory, sessionId, config: DEFAULTS });
  connector.start();
  await new Promise(resolve => setTimeout(resolve, 80));
  assert.equal(listPredictions(temp.directory, sessionId).length, 0);
  fs.appendFileSync(file, line.slice(-12) + '\n');
  const deadline = Date.now() + 3000;
  while (!listPredictions(temp.directory, sessionId).length && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 25));
  const firstResult = listPredictions(temp.directory, sessionId)[0];
  assert.ok(firstResult);
  assert.equal(firstResult.anchor_event_id, row.event_id);
  assert.equal(firstResult.status, 'unavailable');
  const row2 = event(sessionId, 2, { source: { type: 'codex_hook' } });
  const replacement = `${file}.replacement`;
  fs.writeFileSync(replacement, `${JSON.stringify({ ...row2, persisted_at: new Date().toISOString() })}\n`, { mode: 0o600 });
  fs.renameSync(replacement, file);
  const replacementDeadline = Date.now() + 3000;
  while (listPredictions(temp.directory, sessionId).length < 2 && Date.now() < replacementDeadline) await new Promise(resolve => setTimeout(resolve, 25));
  await connector.close();
  const results = listPredictions(temp.directory, sessionId);
  assert.equal(results.length, 2);
  assert.equal(results[1].anchor_event_id, row2.event_id);
  assert.equal(results[1].observation_metadata.has_known_gaps, true);
});
