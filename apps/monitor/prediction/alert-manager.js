'use strict';

const { randomUUID } = require('node:crypto');
const { appendAlert, listAlerts } = require('./storage');
const { deliverNotification } = require('../../notifications/notification-adapter');

function safeDeliveryDiagnostics(value) {
  if (!value || typeof value !== 'object') return null;
  const stringKeys = [
    'before_authorization_status', 'before_alert_setting', 'after_authorization_status', 'after_alert_setting',
    'error_authorization_status', 'error_alert_setting',
    'submitted_authorization_status', 'submitted_alert_setting', 'bundle_identifier', 'bundle_executable',
    'process_bundle_identifier', 'launch_services_registered', 'error_domain'
  ];
  const result = Object.fromEntries(stringKeys.filter(key => typeof value[key] === 'string' && value[key].length <= 256).map(key => [key, value[key]]));
  if (typeof value.request_authorization_granted === 'string' && ['true', 'false'].includes(value.request_authorization_granted)) result.request_authorization_granted = value.request_authorization_granted;
  if (typeof value.error_code === 'string' && /^-?\d{1,8}$/.test(value.error_code)) result.error_code = value.error_code;
  return Object.keys(result).length ? result : null;
}

class AlertManager {
  constructor({ store, policy, notifier = deliverNotification, now = () => Date.now() }) {
    this.store = store;
    this.policy = policy;
    this.notifier = notifier;
    this.now = now;
    this.lastScore = new Map();
    this.lastAlertAt = new Map();
  }

  async evaluate(prediction, latestObservedSequence) {
    if (prediction.predictor?.type === 'scopeoracle') return this.evaluateScopeOracle(prediction, latestObservedSequence);
    if (!this.policy.enabled || prediction.status !== 'available' || !Number.isFinite(prediction.score)) return null;
    const sessionId = prediction.session_id;
    const previous = this.lastScore.get(sessionId);
    const sequence = prediction.based_on_sequence_number;
    if (previous && sequence <= previous.sequence) return null;
    const threshold = this.policy.score_threshold;
    const crossing = this.policy.notify_on_threshold_crossing
      ? (previous ? previous.score < threshold && prediction.score >= threshold : false)
      : prediction.score >= threshold;
    this.lastScore.set(sessionId, { sequence, score: prediction.score });
    if (!crossing) return null;

    const stale = prediction.staleness?.stale === true || (Number.isSafeInteger(latestObservedSequence) && latestObservedSequence > sequence);
    const alert = {
      alert_id: randomUUID(), alert_type: prediction.simulation ? 'SIMULATED_THRESHOLD_CROSSING' : 'THRESHOLD_CROSSING',
      session_id: sessionId, prediction_id: prediction.prediction_id, anchor_event_id: prediction.anchor_event_id,
      based_on_sequence_number: sequence, notification_policy_version: '0.1.0',
      alert_reason: prediction.simulation ? 'mock_score_crossed_configured_test_threshold' : 'configured_score_threshold_crossed',
      score_threshold: threshold, score: prediction.score, simulation: prediction.simulation,
      created_at: new Date(this.now()).toISOString(), delivery_status: 'CREATED',
      opened_at: null, acknowledged_at: null
    };

    if (this.policy.suppress_stale_predictions && stale) {
      alert.delivery_status = 'SUPPRESSED'; alert.suppression_reason = 'stale_prediction';
      appendAlert(this.store, alert); return alert;
    }
    if (prediction.simulation && !this.policy.allow_simulated_alerts) {
      alert.delivery_status = 'SUPPRESSED'; alert.suppression_reason = 'simulated_alerts_disabled';
      appendAlert(this.store, alert); return alert;
    }
    const key = `${sessionId}:${alert.alert_type}`;
    const existing = listAlerts(this.store, sessionId).find(item => item.alert_type === alert.alert_type && item.prediction_id === prediction.prediction_id);
    if (existing) return null;
    const cooldownMs = this.policy.cooldown_seconds * 1000;
    const persistedAt = listAlerts(this.store, sessionId).filter(item => item.alert_type === alert.alert_type && item.delivery_status !== 'SUPPRESSED').map(item => Date.parse(item.created_at)).filter(Number.isFinite).sort((a, b) => b - a)[0];
    const previousAt = Math.max(this.lastAlertAt.get(key) ?? Number.NEGATIVE_INFINITY, persistedAt ?? Number.NEGATIVE_INFINITY);
    if (Number.isFinite(previousAt) && this.now() - previousAt < cooldownMs) {
      alert.delivery_status = 'SUPPRESSED'; alert.suppression_reason = 'cooldown';
      appendAlert(this.store, alert); return alert;
    }
    this.lastAlertAt.set(key, this.now());
    alert.delivery_status = 'DELIVERY_REQUESTED';
    appendAlert(this.store, alert);
    let submitted;
    try { submitted = await this.notifier(alert); }
    catch { submitted = { status: 'FAILED', reason: 'notification_adapter_error' }; }
    if (!submitted || typeof submitted.status !== 'string') submitted = { status: 'FAILED', reason: 'invalid_notification_result' };
    const deliveryDiagnostics = safeDeliveryDiagnostics(submitted.diagnostics);
    const outcome = { ...alert, delivery_status: submitted.status, delivery_reason: submitted.reason || null, ...(deliveryDiagnostics ? { delivery_diagnostics: deliveryDiagnostics } : {}) };
    appendAlert(this.store, outcome);
    return outcome;
  }

  async evaluateScopeOracle(prediction, latestObservedSequence) {
    const threshold = prediction.scopeoracle?.score_threshold ?? prediction.score_threshold;
    if (prediction.status !== 'available' || prediction.simulation !== false || prediction.experimental !== true ||
        !Number.isFinite(prediction.score) || !Number.isFinite(threshold) ||
        prediction.scopeoracle?.warning_condition_matched !== true || prediction.score < threshold) return null;
    const existing = listAlerts(this.store, prediction.session_id).find(item => item.prediction_id === prediction.prediction_id && item.alert_type === 'EXPERIMENTAL_SCOPEORACLE_THRESHOLD_CROSSING');
    if (existing) return existing;
    const alert = {
      alert_id: randomUUID(), alert_type: 'EXPERIMENTAL_SCOPEORACLE_THRESHOLD_CROSSING', experimental: true,
      session_id: prediction.session_id, prediction_id: prediction.prediction_id, anchor_event_id: prediction.anchor_event_id,
      based_on_sequence_number: prediction.based_on_sequence_number, notification_policy_version: '0.1.0',
      alert_reason: 'scopeoracle_validation_threshold_crossed', score_threshold: threshold, score: prediction.score,
      threshold_source: prediction.scopeoracle?.threshold_source || null,
      simulation: false, created_at: new Date(this.now()).toISOString(), delivery_status: 'CREATED', opened_at: null, acknowledged_at: null
    };
    const stale = prediction.staleness?.stale === true;
    if (stale && this.policy.suppress_stale_predictions) {
      alert.delivery_status = 'SUPPRESSED'; alert.suppression_reason = 'stale_prediction';
      appendAlert(this.store, alert); return alert;
    }
    if (!this.policy.enabled || !this.policy.allow_scopeoracle_notifications) {
      alert.delivery_status = 'SUPPRESSED'; alert.suppression_reason = 'shadow_mode';
      appendAlert(this.store, alert); return alert;
    }
    const key = `${prediction.session_id}:scopeoracle`;
    const cooldownMs = this.policy.cooldown_seconds * 1000;
    const persistedAt = listAlerts(this.store, prediction.session_id)
      .filter(item => item.alert_type === alert.alert_type && item.delivery_status !== 'SUPPRESSED')
      .map(item => Date.parse(item.created_at)).filter(Number.isFinite).sort((a, b) => b - a)[0];
    const previousAt = Math.max(this.lastAlertAt.get(key) ?? Number.NEGATIVE_INFINITY, persistedAt ?? Number.NEGATIVE_INFINITY);
    if (Number.isFinite(previousAt) && this.now() - previousAt < cooldownMs) {
      alert.delivery_status = 'SUPPRESSED'; alert.suppression_reason = 'cooldown';
      appendAlert(this.store, alert); return alert;
    }
    this.lastAlertAt.set(key, this.now());
    alert.delivery_status = 'DELIVERY_REQUESTED';
    appendAlert(this.store, alert);
    let submitted;
    try { submitted = await this.notifier(alert); }
    catch { submitted = { status: 'FAILED', reason: 'notification_adapter_error' }; }
    if (!submitted || typeof submitted.status !== 'string') submitted = { status: 'FAILED', reason: 'invalid_notification_result' };
    const deliveryDiagnostics = safeDeliveryDiagnostics(submitted.diagnostics);
    const outcome = { ...alert, delivery_status: submitted.status, delivery_reason: submitted.reason || null, ...(deliveryDiagnostics ? { delivery_diagnostics: deliveryDiagnostics } : {}) };
    appendAlert(this.store, outcome);
    return outcome;
  }
}

module.exports = { AlertManager, safeDeliveryDiagnostics };
