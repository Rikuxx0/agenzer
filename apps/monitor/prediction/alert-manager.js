'use strict';

const { randomUUID } = require('node:crypto');
const { appendAlert, listAlerts } = require('./storage');

const SCOPEORACLE_WARNING_TYPE = 'EXPERIMENTAL_SCOPEORACLE_THRESHOLD_CROSSING';

// --- Live warning eligibility ---
function evaluateRealtimeWarningEligibility({ prediction, anchorEvent, activeTurn, sessionId, connectionId, freshness, shadowMode = true }) {
  const deny = reason => ({ eligible: false, reason });
  if (prediction?.predictor?.type !== 'scopeoracle' || prediction.simulation !== false || prediction.experimental !== true) return deny('not_a_real_scopeoracle_prediction');
  if (prediction.status !== 'available') return deny('prediction_unavailable');
  const scope = prediction.scopeoracle || {};
  const threshold = scope.score_threshold ?? prediction.score_threshold;
  if (!Number.isFinite(prediction.score) || !Number.isFinite(threshold) || scope.warning_condition_matched !== true || prediction.score < threshold) return deny('model_threshold_not_matched');
  if (!shadowMode) return deny('shadow_mode_required');
  if (!anchorEvent || anchorEvent.session_id !== sessionId || prediction.session_id !== sessionId) return deny('session_mismatch');
  if (anchorEvent.source?.type !== 'codex_app_server' || typeof anchorEvent.native_session_id !== 'string' || !anchorEvent.native_session_id || typeof anchorEvent.correlation?.turn_id !== 'string' || !anchorEvent.correlation.turn_id) return deny('anchor_missing_native_turn');
  if (anchorEvent.metadata?.connection_id !== connectionId || activeTurn?.connectionId !== connectionId) return deny('connection_mismatch');
  if (prediction.anchor_event_id !== anchorEvent.event_id || prediction.based_on_sequence_number !== anchorEvent.sequence_number || prediction.native_session_id !== anchorEvent.native_session_id || prediction.correlation?.turn_id && prediction.correlation.turn_id !== anchorEvent.correlation.turn_id) return deny('prediction_anchor_mismatch');
  if (activeTurn?.threadId !== anchorEvent.native_session_id || activeTurn?.turnId !== anchorEvent.correlation.turn_id) return deny('turn_mismatch');
  if (activeTurn?.state !== 'RUNNING' || activeTurn?.userInitiated !== true || activeTurn?.invalidatedAt) return deny('turn_not_interruption_eligible');
  if (!freshness || freshness.stale !== false || freshness.availableBeforeNextSemanticEvent !== true || prediction.staleness?.stale !== false || prediction.prediction_timing?.phase !== 'during_session' || prediction.prediction_timing?.available_before_next_semantic_event !== true) return deny('prediction_stale_or_late');
  if (prediction.prediction_timing?.realtime_warning_eligible !== true || prediction.prediction_timing?.target_turn_status !== 'RUNNING') return deny(prediction.prediction_timing?.realtime_warning_decision_reason || 'realtime_eligibility_unavailable');
  const observation = prediction.observation_metadata || {};
  if (observation.coverage !== 'available_prefix' || observation.has_known_gaps !== false || observation.truncated !== false) return deny('observation_incomplete');
  return { eligible: true, reason: 'realtime_scopeoracle_warning', threshold, score: prediction.score, predictionId: prediction.prediction_id };
}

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
    this.lastNotificationAt = new Map();
    this.notificationByPrediction = new Map();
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
      threshold_crossed: true, notification_basis: 'prediction_warning_or_confirmed_interruption',
      simulation: false, created_at: new Date(this.now()).toISOString(), delivery_status: 'CREATED', opened_at: null, acknowledged_at: null
    };
    const timing = prediction.prediction_timing || {};
    const turnEnded = ['COMPLETED', 'INTERRUPTED', 'FAILED'].includes(timing.target_turn_status);
    let suppression;
    if (turnEnded) suppression = `turn_${timing.target_turn_status.toLowerCase()}_before_prediction`;
    else if (timing.realtime_warning_eligible !== true) suppression = timing.realtime_warning_decision_reason || 'realtime_eligibility_unavailable';
    else if (prediction.staleness?.stale !== false) suppression = prediction.staleness?.stale === true ? 'stale_prediction' : 'prediction_freshness_unavailable';
    else if (this.policy.enabled !== true || this.policy.allow_scopeoracle_notifications !== true) suppression = 'notifications_disabled';
    alert.realtime_warning_eligible = timing.realtime_warning_eligible === true;
    if (suppression) return this.persistSuppressedAlert(alert, suppression);
    appendAlert(this.store, alert);
    return alert;
  }

  /** Persist a realtime ScopeOracle warning outcome after the caller rechecks live Turn state. */
  async deliverScopeOracleWarning(alert, prediction, eligibility, notifier) {
    if (!alert || alert.alert_type !== SCOPEORACLE_WARNING_TYPE || alert.prediction_id !== prediction?.prediction_id) return null;
    if (eligibility?.eligible !== true) return this.suppressWarning(alert, eligibility?.reason || 'realtime_eligibility_unavailable');
    if (this.policy.enabled !== true || this.policy.allow_scopeoracle_notifications !== true) return this.suppressWarning(alert, 'notifications_disabled');
    if (alert.delivery_status !== 'CREATED') return alert;
    const suppression = this.reserveNotification(prediction.prediction_id, 'prediction_warning');
    if (suppression) return this.suppressWarning(alert, suppression);

    const requested = { ...alert, delivery_status: 'DELIVERY_REQUESTED', suppression_reason: null };
    appendAlert(this.store, requested);
    let result;
    try { result = await notifier(alert, prediction); }
    catch { result = { status: 'FAILED', reason: 'notification_adapter_failed' }; }
    const delivered = {
      ...alert,
      delivery_status: result?.status || 'UNCONFIRMED',
      delivery_reason: result?.reason || null,
      delivery_diagnostics: safeDeliveryDiagnostics(result?.diagnostics),
      suppression_reason: null
    };
    appendAlert(this.store, delivered);
    return delivered;
  }

  /** Record why a threshold match could not be sent as a live warning. */
  suppressWarning(alert, reason) {
    if (!alert || alert.alert_type !== SCOPEORACLE_WARNING_TYPE || alert.delivery_status !== 'CREATED') return alert;
    const suppressed = { ...alert, delivery_status: 'SUPPRESSED', suppression_reason: reason || 'realtime_eligibility_unavailable' };
    appendAlert(this.store, suppressed);
    return suppressed;
  }

  /** Keep each notice type's cooldown independent, while preventing near-duplicate notices for one Prediction. */
  reserveNotification(predictionId = null, kind = 'interruption') {
    const now = this.now();
    const cooldownMs = Math.max(0, Number(this.policy.cooldown_seconds) || 0) * 1000;
    const previousForPrediction = predictionId ? this.notificationByPrediction.get(predictionId) : null;
    if (previousForPrediction && (previousForPrediction.kind === kind || now - previousForPrediction.at < 1500)) return 'duplicate_prediction_notification';
    const previousForKind = this.lastNotificationAt.get(kind);
    if (previousForKind !== undefined && now - previousForKind < cooldownMs) return 'cooldown';
    this.lastNotificationAt.set(kind, now);
    if (predictionId) {
      this.notificationByPrediction.delete(predictionId);
      this.notificationByPrediction.set(predictionId, { kind, at: now });
      if (this.notificationByPrediction.size > 4096) this.notificationByPrediction.delete(this.notificationByPrediction.keys().next().value);
    }
    return null;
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

module.exports = { AlertManager, SCOPEORACLE_WARNING_TYPE, evaluateRealtimeWarningEligibility, safeDeliveryDiagnostics };
