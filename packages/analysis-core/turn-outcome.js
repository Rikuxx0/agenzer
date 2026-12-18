'use strict';

const MAX_NATIVE_STATUS_LENGTH = 128;
const TERMINAL_TYPES = new Set(['TURN_COMPLETED', 'TURN_FAILED', 'TURN_INTERRUPTED', 'TURN_STATUS_UNKNOWN']);
const KNOWN_NATIVE = Object.freeze({
  completed: { event_type: 'TURN_COMPLETED', execution_status: 'COMPLETED', outcome: 'CONFIRMED_SUCCESS' },
  failed: { event_type: 'TURN_FAILED', execution_status: 'FAILED', outcome: 'CONFIRMED_FAILURE' },
  interrupted: { event_type: 'TURN_INTERRUPTED', execution_status: 'CANCELLED', outcome: 'CONFIRMED_INTERRUPTION' }
});
const INTERPRETATION_CONTRACT_VERSION = 'turn-outcome.v1';

function mapNativeTurnStatus(value, { present = value !== undefined, malformedTurn = false } = {}) {
  if (malformedTurn) return { event_type: 'TURN_STATUS_UNKNOWN', execution_status: 'UNKNOWN', native_turn_status: null, native_turn_status_state: 'MALFORMED_TURN' };
  if (!present) return { event_type: 'TURN_STATUS_UNKNOWN', execution_status: 'UNKNOWN', native_turn_status: null, native_turn_status_state: 'MISSING' };
  if (typeof value !== 'string') {
    return {
      event_type: 'TURN_STATUS_UNKNOWN', execution_status: 'UNKNOWN', native_turn_status: null,
      native_turn_status_state: 'INVALID_TYPE',
      native_turn_status_type: value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value
    };
  }
  const known = Object.hasOwn(KNOWN_NATIVE, value) ? KNOWN_NATIVE[value] : null;
  if (known) return { event_type: known.event_type, execution_status: known.execution_status, native_turn_status: value, native_turn_status_state: 'KNOWN' };
  return {
    event_type: 'TURN_STATUS_UNKNOWN', execution_status: 'UNKNOWN',
    native_turn_status: value.slice(0, MAX_NATIVE_STATUS_LENGTH),
    native_turn_status_state: value.length > MAX_NATIVE_STATUS_LENGTH ? 'TRUNCATED_UNSUPPORTED' : 'UNSUPPORTED'
  };
}

function classifyTurnOutcome(event) {
  const version = event?.source?.adapter_version || null;
  if (!event || typeof event !== 'object' || !TERMINAL_TYPES.has(event.event_type)) {
    return { terminal_observed: false, outcome: 'NO_TERMINAL_OBSERVED', evidence: null, source_contract_version: version, interpretation_contract_version: INTERPRETATION_CONTRACT_VERSION, unresolved_reason: 'terminal_event_absent' };
  }
  const evidence = {
    event_id: typeof event.event_id === 'string' ? event.event_id : null,
    event_type: event.event_type,
    execution_status: event.execution_status,
    native_turn_status: typeof event.payload?.native_turn_status === 'string' ? event.payload.native_turn_status : null,
    native_turn_status_state: typeof event.payload?.native_turn_status_state === 'string' ? event.payload.native_turn_status_state : null,
    native_turn_message_state: typeof event.payload?.native_turn_message_state === 'string' ? event.payload.native_turn_message_state : null
  };
  const result = (outcome, unresolved_reason = null) => ({ terminal_observed: true, outcome, evidence, source_contract_version: version, interpretation_contract_version: INTERPRETATION_CONTRACT_VERSION, unresolved_reason });
  if (event.source?.type !== 'codex_app_server') return result('PROTOCOL_ERROR', 'terminal_event_source_mismatch');
  if (event.schema_version !== '0.2.0') return result('PROTOCOL_ERROR', 'common_event_schema_mismatch');

  if (version === '0.1.0') {
    if (event.event_type === 'TURN_FAILED' && event.execution_status === 'UNKNOWN') return result('UNKNOWN_TERMINAL', 'ambiguous_legacy_turn_failed_unknown');
    const legacy = {
      TURN_COMPLETED: ['COMPLETED', 'CONFIRMED_SUCCESS'],
      TURN_FAILED: ['FAILED', 'CONFIRMED_FAILURE'],
      TURN_INTERRUPTED: ['INTERRUPTED', 'CONFIRMED_INTERRUPTION']
    }[event.event_type];
    if (legacy && event.execution_status === legacy[0]) return result(legacy[1]);
    return result('PROTOCOL_ERROR', 'legacy_event_status_mismatch');
  }
  if (version !== '0.2.0' && version !== '0.3.0') return result('UNSUPPORTED_VERSION', 'unsupported_or_missing_adapter_version');

  if (version === '0.3.0') {
    const messageState = evidence.native_turn_message_state;
    const statusState = evidence.native_turn_status_state;
    const raw = event.payload?.native_turn_status;
    const validMalformedState = ['KNOWN', 'MISSING', 'INVALID_TYPE', 'MALFORMED_TURN', 'UNSUPPORTED', 'TRUNCATED_UNSUPPORTED'].includes(statusState);
    if (messageState === 'MALFORMED_REQUIRED_FIELDS') {
      const rawValid = raw === null || (typeof raw === 'string' && raw.length <= MAX_NATIVE_STATUS_LENGTH);
      const typeValid = statusState !== 'INVALID_TYPE' || (raw === null && typeof event.payload?.native_turn_status_type === 'string');
      if (event.event_type === 'TURN_STATUS_UNKNOWN' && event.execution_status === 'UNKNOWN' && validMalformedState && rawValid && typeValid) {
        return result('UNKNOWN_TERMINAL', 'malformed_native_terminal_message');
      }
      return result('PROTOCOL_ERROR', 'malformed_terminal_evidence_mismatch');
    }
    if (messageState !== 'VALID') return result('PROTOCOL_ERROR', 'native_terminal_message_state_missing_or_invalid');
  }

  if (event.event_type === 'TURN_STATUS_UNKNOWN') {
    const state = evidence.native_turn_status_state;
    const raw = event.payload?.native_turn_status;
    const validRaw = raw === null || (typeof raw === 'string' && raw.length <= MAX_NATIVE_STATUS_LENGTH);
    const stateMatches = state === 'MISSING' || state === 'MALFORMED_TURN' ? raw === null
      : state === 'INVALID_TYPE' ? raw === null && typeof event.payload?.native_turn_status_type === 'string'
        : state === 'UNSUPPORTED' ? typeof raw === 'string' && !Object.hasOwn(KNOWN_NATIVE, raw)
          : state === 'TRUNCATED_UNSUPPORTED' ? typeof raw === 'string' && raw.length === MAX_NATIVE_STATUS_LENGTH && !Object.hasOwn(KNOWN_NATIVE, raw)
            : false;
    if (event.execution_status === 'UNKNOWN' && validRaw && stateMatches) return result('UNKNOWN_TERMINAL', state === 'MALFORMED_TURN' ? 'malformed_terminal_message' : state === 'MISSING' ? 'native_status_missing' : state === 'INVALID_TYPE' ? 'native_status_invalid_type' : 'native_status_unsupported');
    return result('PROTOCOL_ERROR', 'unknown_terminal_event_status_mismatch');
  }
  const native = evidence.native_turn_status;
  const expected = Object.hasOwn(KNOWN_NATIVE, native) ? KNOWN_NATIVE[native] : null;
  if (expected && expected.event_type === event.event_type && expected.execution_status === event.execution_status && evidence.native_turn_status_state === 'KNOWN') return result(expected.outcome);
  return result('PROTOCOL_ERROR', 'native_status_event_type_or_execution_status_mismatch');
}

function mergeTurnState(previous, event, classification = classifyTurnOutcome(event)) {
  const eventId = typeof event?.event_id === 'string' ? event.event_id : null;
  const snapshot = (state, outcome = state) => ({
    ...(previous || {}), state, outcome, event_id: eventId,
    sequence_number: Number.isSafeInteger(event?.sequence_number) ? event.sequence_number : previous?.sequence_number ?? null,
    observed_at: event?.observed_at || previous?.observed_at || null,
    occurred_at: event?.occurred_at || previous?.occurred_at || null
  });
  if (event?.event_type === 'TURN_STARTED') {
    if (previous && previous.state !== 'RUNNING') return previous;
    return snapshot('RUNNING');
  }
  if (!classification.terminal_observed) return previous || null;
  const incoming = ({ CONFIRMED_SUCCESS: 'COMPLETED', CONFIRMED_FAILURE: 'FAILED', CONFIRMED_INTERRUPTION: 'INTERRUPTED' })[classification.outcome] || classification.outcome;
  if (!previous || previous.state === 'RUNNING') return snapshot(incoming);
  if (previous.state === 'CONFLICT') return previous;
  if (previous.state === incoming) return previous;
  return snapshot('CONFLICT', 'CONFLICT');
}

class TurnOutcomeTracker {
  constructor() { this.turns = new Map(); }

  observe(event) {
    if (event?.source?.type !== 'codex_app_server') return null;
    const classification = classifyTurnOutcome(event);
    if (!classification.terminal_observed) return null;
    const key = [event.session_id || '', event.metadata?.connection_id || '', event.native_session_id || '', event.correlation?.turn_id || event.event_id || 'unbound'].join('\0');
    const previous = this.turns.get(key) || null;
    const merged = mergeTurnState(previous, event, classification);
    this.turns.set(key, merged);
    const outcome = ({ COMPLETED: 'CONFIRMED_SUCCESS', FAILED: 'CONFIRMED_FAILURE', INTERRUPTED: 'CONFIRMED_INTERRUPTION' })[merged.state] || merged.state;
    return { ...classification, outcome };
  }
}

module.exports = { MAX_NATIVE_STATUS_LENGTH, TERMINAL_TYPES, INTERPRETATION_CONTRACT_VERSION, mapNativeTurnStatus, classifyTurnOutcome, mergeTurnState, TurnOutcomeTracker };
