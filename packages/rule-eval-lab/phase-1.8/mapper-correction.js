'use strict';

const MAX_NATIVE_STATUS_LENGTH = 128;

function mapNativeTurnStatus(value, { present = value !== undefined } = {}) {
  if (!present) return { event_type: 'TURN_STATUS_UNKNOWN', execution_status: 'UNKNOWN', native_turn_status: null, native_turn_status_state: 'MISSING' };
  if (typeof value !== 'string') {
    return { event_type: 'TURN_STATUS_UNKNOWN', execution_status: 'UNKNOWN', native_turn_status: null, native_turn_status_state: 'INVALID_TYPE', native_turn_status_type: value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value };
  }
  const normalized = value;
  const known = {
    completed: ['TURN_COMPLETED', 'COMPLETED'],
    failed: ['TURN_FAILED', 'FAILED'],
    interrupted: ['TURN_INTERRUPTED', 'INTERRUPTED']
  }[normalized];
  const truncated = normalized.length > MAX_NATIVE_STATUS_LENGTH;
  const retained = normalized.slice(0, MAX_NATIVE_STATUS_LENGTH);
  if (known) return { event_type: known[0], execution_status: known[1], native_turn_status: retained, native_turn_status_state: truncated ? 'TRUNCATED_KNOWN' : 'KNOWN' };
  return { event_type: 'TURN_STATUS_UNKNOWN', execution_status: 'UNKNOWN', native_turn_status: retained, native_turn_status_state: truncated ? 'TRUNCATED_UNSUPPORTED' : 'UNSUPPORTED' };
}

function applyCorrectedTerminalMapping(event, nativeStatus, options = {}) {
  if (!event || typeof event !== 'object' || Array.isArray(event) || event.source?.type !== 'codex_app_server') {
    throw new TypeError('a Codex App Server event is required');
  }
  if (!['TURN_COMPLETED', 'TURN_INTERRUPTED', 'TURN_FAILED', 'TURN_STATUS_UNKNOWN'].includes(event.event_type)) {
    throw new TypeError('event is not a terminal turn observation');
  }
  const mapped = mapNativeTurnStatus(nativeStatus, { present: options.statusPresent ?? nativeStatus !== undefined });
  const payload = Object.assign({}, event.payload || {}, {
    native_turn_status: mapped.native_turn_status,
    native_turn_status_state: mapped.native_turn_status_state
  });
  if (mapped.native_turn_status_type) payload.native_turn_status_type = mapped.native_turn_status_type;
  return Object.assign({}, structuredClone(event), {
    source: Object.assign({}, event.source, { adapter_version: '0.2.0' }),
    event_type: mapped.event_type,
    execution_status: mapped.execution_status,
    payload
  });
}

module.exports = { MAX_NATIVE_STATUS_LENGTH, mapNativeTurnStatus, applyCorrectedTerminalMapping };
