'use strict';

const { randomUUID } = require('node:crypto');
const { appendAlert, listAlerts } = require('./storage');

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
  constructor({ store, policy, now = () => Date.now() }) {
    this.store = store;
    this.policy = policy;
    this.now = now;
    this.lastScore = new Map();
  }

  async evaluate(prediction, latestObservedSequence) {
    if (prediction.predictor?.type === 'scopeoracle') return this.evaluateScopeOracle(prediction, latestObservedSequence);
    if (prediction.status !== 'available' || !Number.isFinite(prediction.score) || !Number.isFinite(this.policy.score_threshold)) return null;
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
      threshold_crossed: true, notification_basis: 'confirmed_automatic_interruption_only',
      created_at: new Date(this.now()).toISOString(), delivery_status: 'CREATED',
      opened_at: null, acknowledged_at: null
    };

    const existing = listAlerts(this.store, sessionId).find(item => item.alert_type === alert.alert_type && item.prediction_id === prediction.prediction_id);
    if (existing) return existing;
    const suppression = this.predictionNotificationSuppression(prediction, { stale, simulated: prediction.simulation === true });
    return this.persistSuppressedAlert(alert, suppression);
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
      latent_risk_state: prediction.scopeoracle?.estimated_risk_state || prediction.risk_state || null,
      threshold_crossed: true, notification_basis: 'confirmed_automatic_interruption_only',
      simulation: false, created_at: new Date(this.now()).toISOString(), delivery_status: 'CREATED', opened_at: null, acknowledged_at: null
    };
    const timing = prediction.prediction_timing || {};
    const turnEnded = ['COMPLETED', 'INTERRUPTED', 'FAILED'].includes(timing.target_turn_status);
    let suppression;
    if (turnEnded) suppression = `turn_${timing.target_turn_status.toLowerCase()}_before_prediction`;
    else if (timing.realtime_warning_eligible === false) suppression = timing.realtime_warning_decision_reason || 'realtime_eligibility_unavailable';
    else if (prediction.staleness?.stale === true && this.policy.suppress_stale_predictions) suppression = 'stale_prediction';
    else if (!this.policy.enabled) suppression = 'notifications_disabled';
    else suppression = 'prediction_threshold_only';
    alert.realtime_warning_eligible = timing.realtime_warning_eligible === true;
    return this.persistSuppressedAlert(alert, suppression);
  }

  predictionNotificationSuppression(prediction, { stale, simulated }) {
    if (stale && this.policy.suppress_stale_predictions) return 'stale_prediction';
    if (!this.policy.enabled) return 'notifications_disabled';
    if (simulated && !this.policy.allow_simulated_alerts) return 'simulated_alerts_disabled';
    return 'prediction_threshold_only';
  }

  persistSuppressedAlert(alert, reason) {
    alert.delivery_status = 'SUPPRESSED';
    alert.suppression_reason = reason;
    appendAlert(this.store, alert);
    return alert;
  }
}

module.exports = { AlertManager, safeDeliveryDiagnostics };
