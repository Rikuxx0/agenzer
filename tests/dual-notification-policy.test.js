'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { AlertManager, evaluateRealtimeWarningEligibility } = require('../apps/monitor/prediction/alert-manager');
const { getAlert, listAlerts } = require('../apps/monitor/prediction/storage');
const ja = require('../apps/debugger/public/i18n/ja.mjs').default;
const en = require('../apps/debugger/public/i18n/en.mjs').default;

const uuid = () => crypto.randomUUID();

function fixture(overrides = {}) {
  const sessionId = uuid(), connectionId = uuid(), threadId = uuid(), turnId = uuid();
  const anchorEvent = {
    event_id: uuid(), session_id: sessionId, sequence_number: 7,
    source: { type: 'codex_app_server' }, native_session_id: threadId,
    correlation: { turn_id: turnId }, metadata: { connection_id: connectionId }
  };
  const prediction = {
    prediction_id: uuid(), session_id: sessionId, status: 'available',
    predictor: { type: 'scopeoracle', name: 'ScopeOracle' }, simulation: false, experimental: true,
    native_session_id: threadId, correlation: { turn_id: turnId },
    anchor_event_id: anchorEvent.event_id, based_on_sequence_number: anchorEvent.sequence_number,
    score: 0.8, staleness: { stale: false },
    scopeoracle: { score_threshold: 0.7, warning_condition_matched: true, estimated_risk_state: 'ELEVATED' },
    prediction_timing: {
      phase: 'during_session', target_turn_status: 'RUNNING', realtime_warning_eligible: true,
      available_before_next_semantic_event: true
    },
    observation_metadata: { coverage: 'available_prefix', has_known_gaps: false, truncated: false },
    ...overrides.prediction
  };
  const activeTurn = { state: 'RUNNING', userInitiated: true, connectionId, threadId, turnId, ...overrides.activeTurn };
  const freshness = { stale: false, availableBeforeNextSemanticEvent: true, ...overrides.freshness };
  return { sessionId, connectionId, threadId, turnId, anchorEvent, prediction, activeTurn, freshness };
}

function temporaryStore() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'agenzer-dual-notification-'));
  return { directory, cleanup: () => fs.rmSync(directory, { recursive: true, force: true }) };
}

const enabledPolicy = { enabled: true, allow_scopeoracle_notifications: true, cooldown_seconds: 60 };

test('live ScopeOracle threshold warning is independently deliverable when automatic interruption is off', async () => {
  const temp = temporaryStore();
  const value = fixture();
  const manager = new AlertManager({ store: temp.directory, policy: enabledPolicy });
  let deliveredAlertId = null;
  try {
    const alert = await manager.evaluate(value.prediction, value.anchorEvent.sequence_number);
    assert.equal(alert.delivery_status, 'CREATED');
    const eligibility = evaluateRealtimeWarningEligibility({ ...value, sessionId: value.sessionId, shadowMode: true });
    assert.equal(eligibility.eligible, true);

    // This path is driven only by notification policy and live-prediction gates; it does not need
    // Automatic Interruption to be enabled or a Controller candidate to have been generated.
    const result = await manager.deliverScopeOracleWarning(alert, value.prediction, eligibility, async item => {
      deliveredAlertId = item.alert_id;
      return { status: 'SUBMITTED' };
    });
    assert.equal(result.delivery_status, 'SUBMITTED');
    assert.equal(deliveredAlertId, alert.alert_id);
    assert.equal(getAlert(temp.directory, alert.alert_id).prediction_id, value.prediction.prediction_id);
    assert.equal(listAlerts(temp.directory, value.sessionId).length, 1);
  } finally { temp.cleanup(); }
});

test('warning eligibility rejects stale, ended, cross-Thread, unknown-Thread, and gapped evidence', () => {
  const value = fixture();
  const options = { ...value, shadowMode: true };
  assert.equal(evaluateRealtimeWarningEligibility({ ...options, freshness: { stale: true, availableBeforeNextSemanticEvent: false } }).reason, 'prediction_stale_or_late');
  assert.equal(evaluateRealtimeWarningEligibility({ ...options, activeTurn: { ...value.activeTurn, state: 'COMPLETED' } }).reason, 'turn_not_interruption_eligible');
  assert.equal(evaluateRealtimeWarningEligibility({ ...options, activeTurn: { ...value.activeTurn, threadId: 'another-thread' } }).reason, 'turn_mismatch');
  assert.equal(evaluateRealtimeWarningEligibility({ ...options, activeTurn: { ...value.activeTurn, userInitiated: false } }).reason, 'turn_not_interruption_eligible');
  assert.equal(evaluateRealtimeWarningEligibility({ ...options, prediction: { ...value.prediction, observation_metadata: { coverage: 'gapped', has_known_gaps: true, truncated: false } } }).reason, 'observation_incomplete');
});

test('ended Turns, stale Predictions, and notifications OFF remain recorded without sending a warning', async () => {
  const temp = temporaryStore();
  const value = fixture();
  let notices = 0;
  const manager = new AlertManager({ store: temp.directory, policy: enabledPolicy });
  const notifyOff = new AlertManager({ store: temp.directory, policy: { ...enabledPolicy, enabled: false, allow_scopeoracle_notifications: false } });
  try {
    const ended = await manager.evaluate({
      ...value.prediction,
      prediction_id: uuid(),
      prediction_timing: { ...value.prediction.prediction_timing, target_turn_status: 'COMPLETED', realtime_warning_eligible: false }
    }, value.anchorEvent.sequence_number);
    assert.equal(ended.delivery_status, 'SUPPRESSED');
    assert.equal(ended.suppression_reason, 'turn_completed_before_prediction');

    const stale = await manager.evaluate({
      ...value.prediction,
      prediction_id: uuid(),
      staleness: { stale: true }
    }, value.anchorEvent.sequence_number);
    assert.equal(stale.delivery_status, 'SUPPRESSED');
    assert.equal(stale.suppression_reason, 'stale_prediction');

    const offPrediction = {
      ...value.prediction,
      prediction_id: uuid()
    };
    const off = await notifyOff.evaluate(offPrediction, value.anchorEvent.sequence_number);
    assert.equal(off.delivery_status, 'SUPPRESSED');
    assert.equal(off.suppression_reason, 'notifications_disabled');
    const rejected = await notifyOff.deliverScopeOracleWarning(off, offPrediction, { eligible: true }, async () => { notices++; return { status: 'SUBMITTED' }; });
    assert.notEqual(rejected.delivery_status, 'SUBMITTED');
    assert.equal(notices, 0);
  } finally { temp.cleanup(); }
});

test('warning and confirmed-interruption cooldowns stay separate and same-Prediction notices deduplicate', () => {
  let now = 1000;
  const manager = new AlertManager({ store: os.tmpdir(), policy: enabledPolicy, now: () => now });
  const predictionId = uuid();
  assert.equal(manager.reserveNotification(predictionId, 'prediction_warning'), null);
  assert.equal(manager.reserveNotification(predictionId, 'interruption'), 'duplicate_prediction_notification');
  assert.equal(manager.reserveNotification(uuid(), 'prediction_warning'), 'cooldown');
  assert.equal(manager.reserveNotification(uuid(), 'interruption'), null);

  now += 61_000;
  assert.equal(manager.reserveNotification(predictionId, 'interruption'), null, 'after the interruption cooldown and short cross-kind duplicate window a later confirmed event can notify');
  assert.equal(manager.reserveNotification(predictionId, 'interruption'), 'duplicate_prediction_notification');
});

test('notification help describes both warning and interruption notices in Japanese and English', () => {
  assert.deepEqual(Object.keys(ja).sort(), Object.keys(en).sort());
  assert.equal(ja['simple.notificationsDescription'], '予測警告および実行中断を通知します');
  assert.match(en['simple.notificationsDescription'], /prediction warnings and agent interruptions/i);
});
