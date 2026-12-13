'use strict';

// Explicit macOS manual check. Use a disposable AGENZER_DATA_DIR and remove it after testing.
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { makeEvent } = require('../apps/cli/agenzer');
const { appendSessionEvent } = require('../apps/monitor/storage');
const { appendPrediction, appendAlert } = require('../apps/monitor/prediction/storage');
const { deliverNotification } = require('../apps/notifications/notification-adapter');

async function main() {
  if (process.platform !== 'darwin') throw new Error('This manual check requires macOS.');
  const store = path.resolve(process.env.AGENZER_DATA_DIR || path.join(os.tmpdir(), 'agenzer-phase-3.1-notification'));
  const sessionId = randomUUID(), predictionId = randomUUID(), alertId = randomUUID();
  const event = appendSessionEvent(store, sessionId, makeEvent(sessionId, 1, 'MONITOR_HEARTBEAT', { monitor_pid: process.pid }, 'metadata'));
  const timestamp = new Date().toISOString();
  appendPrediction(store, {
    schema_version: '0.1.0', prediction_id: predictionId, request_id: randomUUID(), session_id: sessionId,
    anchor_event_id: event.event_id, anchor_observed_at: event.observed_at, based_on_sequence_number: event.sequence_number,
    input_event_range: { from_sequence_number: 1, to_sequence_number: 1, event_count: 1, event_ids: [event.event_id], coverage: 'available_prefix', has_known_gaps: false, truncated: false },
    status: 'available', predictor: { type: 'mock', name: 'deterministic-mock', version: '0.1.0' }, simulation: true,
    score: 0.8, score_semantics: 'synthetic_test_signal', risk_state: null, prediction_horizon: null,
    requested_at: timestamp, generated_at: timestamp, received_at: timestamp
  });
  const alert = {
    alert_id: alertId, alert_type: 'SIMULATED_THRESHOLD_CROSSING', session_id: sessionId,
    prediction_id: predictionId, anchor_event_id: event.event_id, based_on_sequence_number: event.sequence_number,
    notification_policy_version: '0.1.0', alert_reason: 'mock_score_crossed_configured_test_threshold',
    score_threshold: 0.7, score: 0.8, simulation: true, created_at: timestamp, delivery_status: 'CREATED'
  };
  appendAlert(store, alert);
  const result = await deliverNotification({
    alertId, store, nodePath: process.execPath, cliPath: path.resolve(__dirname, '../apps/cli/agenzer.js')
  });
  appendAlert(store, { ...alert, delivery_status: result.status, delivery_reason: result.reason || null });
  process.stdout.write(JSON.stringify({ result, alert_id: alertId, session_id: sessionId, store }) + '\n');
}

main().catch(error => { process.stderr.write(`phase-3.1-notification-live: ${error.message}\n`); process.exitCode = 1; });
