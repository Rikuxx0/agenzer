const HEARTBEAT_TYPES = new Set(['LAUNCHER_HEARTBEAT', 'MONITOR_HEARTBEAT']);
const THRESHOLD_REASONS = new Set([
  'mock_score_crossed_configured_test_threshold',
  'configured_score_threshold_crossed',
  'scopeoracle_validation_threshold_crossed'
]);

export function indexWarningAnchors(sessionId, events, predictions, alerts) {
  const eventIds = new Set(events.filter(event => event.session_id === sessionId).map(event => event.event_id));
  const predictionsById = new Map(predictions
    .filter(value => value.session_id === sessionId && value.status === 'available' && eventIds.has(value.anchor_event_id))
    .map(value => [value.prediction_id, value]));
  const result = new Map();
  for (const alert of alerts) {
    if (alert.session_id !== sessionId || !THRESHOLD_REASONS.has(alert.alert_reason)) continue;
    const prediction = predictionsById.get(alert.prediction_id);
    if (!prediction || alert.anchor_event_id !== prediction.anchor_event_id ||
        alert.based_on_sequence_number !== prediction.based_on_sequence_number ||
        alert.simulation !== prediction.simulation) continue;
    const values = result.get(alert.anchor_event_id) || [];
    values.push({ prediction, alert });
    result.set(alert.anchor_event_id, values);
  }
  for (const values of result.values()) {
    values.sort((a, b) => Date.parse(b.alert.created_at || '') - Date.parse(a.alert.created_at || ''));
  }
  return result;
}

export function isHeartbeat(event) {
  return HEARTBEAT_TYPES.has(event?.event_type);
}

export function isWarningNode(node, warningAnchors) {
  return typeof node?.event_id === 'string' && warningAnchors.has(node.event_id);
}

export function isTraceEventVisible(event, {
  matches = true,
  warningOnly = false,
  showHeartbeats = false,
  warningAnchors = new Map(),
  forcedEventId = null
} = {}) {
  if (forcedEventId && event.event_id === forcedEventId) return true;
  const warning = warningAnchors.has(event.event_id);
  if (!matches || (warningOnly && !warning)) return false;
  if (isHeartbeat(event) && !showHeartbeats && !(warningOnly && warning)) return false;
  return true;
}
