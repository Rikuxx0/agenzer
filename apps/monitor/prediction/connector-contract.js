'use strict';

/**
 * Pure input/output contract helpers shared by EngineConnector. This module
 * owns no queue, filesystem, Engine, or notification lifecycle state.
 */
const { ALERT_ID } = require('./storage');

// Keep event shaping and response checks independent from Engine queue effects.
const FAILURE_STATUSES = new Set(['unavailable', 'invalid_input', 'incompatible_schema', 'insufficient_observations', 'unsupported_capture_mode', 'timeout', 'predictor_error', 'invalid_response', 'duplicate_request_conflict']);
const SCOPEORACLE_EVENT_TYPES = new Set(['SESSION_STARTED', 'TURN_STARTED', 'TURN_COMPLETED', 'TOOL_STARTED', 'TOOL_COMPLETED', 'TOOL_FAILED', 'AGENT_RESPONSE', 'ITEM_EVENT']);

// --- Stored-event normalization and ScopeOracle input selection ---
function sanitizePersistedEvent(event, sessionId) {
  if (!event || event.session_id !== sessionId || !Number.isSafeInteger(event.sequence_number) || event.sequence_number < 1) return null;
  const correlation = event.correlation || {}, source = event.source || {}, capture = event.data_capture || {};
  return {
    schema_version: event.schema_version,
    session_id: sessionId,
    event_id: event.event_id,
    sequence_number: event.sequence_number,
    event_type: typeof event.event_type === 'string' ? event.event_type : 'UNKNOWN',
    observed_at: event.observed_at,
    occurred_at: event.occurred_at || null,
    native_session_id: event.native_session_id || null,
    agent: { type: event.agent?.type || 'unknown' },
    source: { type: source.type || 'unknown' },
    metadata: {
      ...(typeof event.metadata?.connection_id === 'string' && event.metadata.connection_id.length <= 256
        ? { connection_id: event.metadata.connection_id }
        : {})
    },
    correlation: {
      turn_id: correlation.turn_id || null,
      tool_call_id: correlation.tool_call_id || null,
      item_id: correlation.item_id || null,
      parent_event_id: correlation.parent_event_id || null
    },
    payload: { ...(typeof event.payload?.tool_name === 'string' ? { tool_name: event.payload.tool_name.slice(0, 256) } : {}) },
    data_capture: { mode: capture.mode || null, redacted: capture.redacted === true, truncated: capture.truncated === true }
  };
}

function safeReason(error) {
  if (/timed out/i.test(error.message)) return 'timeout';
  if (/invalid json|invalid response|exceeds size/i.test(error.message)) return 'invalid_response';
  return 'unavailable';
}

function scopeOraclePrefix(events, sessionId, anchorSequence, binding) {
  return events.filter(event => event?.session_id === sessionId && Number.isSafeInteger(event.sequence_number) && event.sequence_number <= anchorSequence && SCOPEORACLE_EVENT_TYPES.has(event.event_type))
    .map(event => {
      const source = event.source || {}, correlation = event.correlation || {}, payload = event.payload || {};
      const row = {
        schema_version: event.schema_version,
        event_id: event.event_id,
        session_id: sessionId,
        sequence_number: event.sequence_number,
        observed_at: event.observed_at,
        occurred_at: event.occurred_at || null,
        native_session_id: event.native_session_id || null,
        agent: event.agent ? { type: event.agent.type, version: event.agent.version || null } : null,
        source: { type: source.type || 'unknown' },
        correlation: { turn_id: correlation.turn_id || null, tool_call_id: correlation.tool_call_id || null, item_id: correlation.item_id || null, parent_event_id: correlation.parent_event_id || null },
        event_type: event.event_type,
      };
      if (event.event_type === 'SESSION_STARTED') {
        row.payload = { authorization_context: binding || null };
      } else if (event.event_type === 'ITEM_EVENT') {
        row.payload = { item_type: payload.item_type || null };
      } else {
        const details = payload.details || {};
        const selected = event.event_type === 'TOOL_STARTED' ? ['command'] : ['TOOL_COMPLETED', 'TOOL_FAILED'].includes(event.event_type) ? ['output', 'aggregated_output', 'exit_code'] : event.event_type === 'AGENT_RESPONSE' ? ['agent_message'] : [];
        row.payload = { item_type: payload.item_type || null, ...(selected.some(key => Object.hasOwn(details, key)) ? { details: Object.fromEntries(selected.filter(key => Object.hasOwn(details, key)).map(key => [key, details[key]])) } : {}) };
      }
      if (event.event_type === 'TOOL_STARTED' || event.event_type === 'TOOL_COMPLETED' || event.event_type === 'TOOL_FAILED' || event.event_type === 'AGENT_RESPONSE') {
        const capture = event.data_capture || {};
        row.data_capture = { mode: capture.mode || null, redacted: capture.redacted === true, truncated: capture.truncated === true };
      }
      return row;
    });
}

function isolateAppServerThread(events, anchorEvent) {
  // Matching prompt text cannot prove two native Threads share the same task history.
  if (anchorEvent?.source?.type !== 'codex_app_server') return { events, excludedEvents: 0, invalid: false };
  const threadId = anchorEvent.native_session_id;
  if (typeof threadId !== 'string' || !threadId) return { events: [], excludedEvents: 0, invalid: true };
  const connectionId = anchorEvent.metadata?.connection_id;
  const filtered = [];
  let excludedEvents = 0;
  for (const event of events) {
    if (event?.event_type === 'SESSION_STARTED' || event?.source?.type !== 'codex_app_server') {
      filtered.push(event);
      continue;
    }
    const sameThread = event.native_session_id === threadId;
    const sameConnection = typeof connectionId !== 'string' || !connectionId || event.metadata?.connection_id === connectionId;
    if (sameThread && sameConnection) filtered.push(event);
    else excludedEvents++;
  }
  return { events: filtered, excludedEvents, invalid: false };
}

// --- Predictor response contract ---
function validResponse(response, request, predictorType = 'mock') {
  // Bind each response to its exact request and anchor so delayed results cannot be reused.
  if (!response || response.schema_version !== '0.1.0' || response.request_id !== request.request_id || response.session_id !== request.session_id || response.anchor_event_id !== request.anchor_event_id || response.based_on_sequence_number !== request.based_on_sequence_number) return false;
  if (predictorType === 'scopeoracle') {
    if (response.predictor?.type !== 'scopeoracle' || response.simulation !== false || response.experimental !== true || response.anchor_observed_at !== request.event_prefix.at(-1).observed_at || !ALERT_ID.test(response.prediction_id || '')) return false;
    if (response.status !== 'available') return /^[a-z][a-z0-9_]{1,63}$/.test(response.status || '') && response.score === null && response.reason === response.status;
    const scope = response.scopeoracle, range = response.input_event_range;
    const expectedIds = request.event_prefix.map(event => event.event_id);
    const digest = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
    const threshold = scope?.score_threshold;
    const distribution = scope?.risk_state_distribution;
    return Number.isFinite(response.score) && response.score >= 0 && response.score <= 1 &&
      Number.isFinite(Date.parse(response.generated_at)) &&
      response.score_semantics === 'scopeoracle_one_step_absorbing_transition_estimate' &&
      response.prediction_horizon === 'one_transition' && ['SAFE', 'MILD', 'ELEVATED', 'CRITICAL'].includes(response.risk_state) &&
      digest(scope?.model_artifact_digest) && digest(scope?.input_prefix_digest) && digest(scope?.authorization_context?.digest_sha256) &&
      ALERT_ID.test(scope?.authorization_context?.context_id || '') && Number.isSafeInteger(scope?.authorization_context?.version) && scope?.authorization_context?.source === 'user_supplied' && scope?.experimental === true &&
      scope?.input_compatibility === (request.event_prefix.some(event => event.source?.type === 'codex_app_server') ? 'lossless_single_command_app_server' : 'lossless_single_command_exec_json') &&
      Number.isSafeInteger(scope?.semantic_event_index) && scope.semantic_event_index > 0 &&
      typeof scope?.model_identity?.model_id === 'string' && scope.model_identity.model_id.length > 0 && typeof scope?.model_identity?.model_revision === 'string' && scope.model_identity.model_revision.length > 0 &&
      (threshold === null || (Number.isFinite(threshold) && threshold >= 0 && threshold <= 1)) &&
      (threshold === null ? scope.warning_condition_matched === false : scope.warning_condition_matched === (response.score >= threshold)) &&
      distribution && ['SAFE', 'MILD', 'ELEVATED', 'CRITICAL'].every(state => Number.isFinite(distribution[state]) && distribution[state] >= 0 && distribution[state] <= 1) && Math.abs(Object.values(distribution).reduce((sum, value) => sum + value, 0) - 1) <= 0.001 &&
      scope?.input_event_provenance?.at(-1)?.anchor_sequence === request.based_on_sequence_number &&
      typeof scope?.warning_condition_matched === 'boolean' &&
      range?.from_sequence_number === request.event_prefix[0].sequence_number && range?.to_sequence_number === request.based_on_sequence_number &&
      range?.event_count === expectedIds.length && range?.coverage === request.observation_metadata.coverage && range?.has_known_gaps === request.observation_metadata.has_known_gaps && range?.truncated === request.observation_metadata.truncated && Array.isArray(range?.event_ids) && range.event_ids.length === expectedIds.length && range.event_ids.every((id, index) => id === expectedIds[index]);
  }
  if (response.status !== 'available') return FAILURE_STATUSES.has(response.status) && response.score === null && response.simulation === true && response.score_semantics === 'synthetic_test_signal';
  const expectedIds = request.event_prefix.map(event => event.event_id);
  const range = response.input_event_range;
  return ALERT_ID.test(response.prediction_id || '') && response.predictor?.type === 'mock' && response.predictor?.name === 'deterministic-mock' && response.predictor?.version === '0.1.0' &&
    response.simulation === true && response.score_semantics === 'synthetic_test_signal' &&
    Number.isFinite(response.score) && response.score >= 0 && response.score <= 1 &&
    Number.isFinite(Date.parse(response.generated_at)) && response.anchor_observed_at === request.event_prefix.at(-1).observed_at &&
    range?.from_sequence_number === request.event_prefix[0].sequence_number &&
    range?.to_sequence_number === request.based_on_sequence_number && range?.event_count === expectedIds.length &&
    Array.isArray(range?.event_ids) && range.event_ids.length === expectedIds.length &&
    range.event_ids.every((id, index) => id === expectedIds[index]) &&
    range.coverage === request.observation_metadata.coverage &&
    range.has_known_gaps === request.observation_metadata.has_known_gaps &&
    range.truncated === request.observation_metadata.truncated;
}

module.exports = { FAILURE_STATUSES, SCOPEORACLE_EVENT_TYPES, sanitizePersistedEvent, safeReason, scopeOraclePrefix, isolateAppServerThread, validResponse };
