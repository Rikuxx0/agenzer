'use strict';

function orderEvents(events) {
  const valid = []; const invalid = [];
  (Array.isArray(events) ? events : []).forEach((event, inputIndex) => {
    if (!event || typeof event !== 'object' || typeof event.event_type !== 'string') { invalid.push({ inputIndex, reason: 'MALFORMED_EVENT' }); return; }
    valid.push({ event, inputIndex });
  });
  valid.sort((a, b) => {
    const aSeq = Number.isInteger(a.event.sequence_number) && a.event.sequence_number > 0 ? a.event.sequence_number : null;
    const bSeq = Number.isInteger(b.event.sequence_number) && b.event.sequence_number > 0 ? b.event.sequence_number : null;
    if (aSeq !== null && bSeq !== null && aSeq !== bSeq) return aSeq - bSeq;
    if (aSeq !== null && bSeq === null) return -1;
    if (aSeq === null && bSeq !== null) return 1;
    return a.inputIndex - b.inputIndex;
  });
  const duplicateIds = new Set(); const seen = new Set();
  for (const { event } of valid) if (event.event_id) { if (seen.has(event.event_id)) duplicateIds.add(event.event_id); else seen.add(event.event_id); }
  return { events: valid.map(x => x.event), invalid, duplicate_event_ids: [...duplicateIds] };
}

function operationIdentity(event) {
  const correlation = event?.correlation || {};
  const nativeSession = event?.native_session_id || (event?.session_id ? `agenzer:${event.session_id}` : null);
  if (!nativeSession) return null;
  const turn = correlation.turn_id || '';
  if (correlation.tool_call_id) return `${nativeSession}\0${turn}\0call:${correlation.tool_call_id}`;
  if (correlation.item_id) return `${nativeSession}\0${turn}\0item:${correlation.item_id}`;
  return null;
}

function buildTraceModel(inputEvents) {
  const ordered = orderEvents(inputEvents); const turns = new Map(); const operations = new Map();
  for (const event of ordered.events) {
    const turnId = event.correlation?.turn_id;
    if (turnId) {
      const key = `${event.native_session_id || event.session_id || 'unknown'}\0${turnId}`;
      if (!turns.has(key)) turns.set(key, { id: key, turn_id: turnId, native_session_id: event.native_session_id || null, event_ids: [] });
      turns.get(key).event_ids.push(event.event_id || null);
    }
    const key = operationIdentity(event); if (!key) continue;
    if (!operations.has(key)) operations.set(key, { id: key, tool_call_id: event.correlation?.tool_call_id || null, item_id: event.correlation?.item_id || null, turn_id: turnId || null, native_session_id: event.native_session_id || null, tool_name: null, observations: [] });
    const operation = operations.get(key);
    operation.tool_name ||= event.payload?.tool_name || null;
    operation.observations.push(event);
  }
  for (const operation of operations.values()) {
    operation.pre_events = operation.observations.filter(e => ['TOOL_REQUESTED', 'TOOL_STARTED'].includes(e.event_type));
    operation.post_events = operation.observations.filter(e => ['TOOL_COMPLETED', 'TOOL_FAILED'].includes(e.event_type));
    operation.status = operation.post_events.length ? (operation.post_events.some(e => e.event_type === 'TOOL_FAILED' || e.execution_status === 'FAILED') ? 'OBSERVED_FAILED' : 'POST_OBSERVED') : operation.pre_events.length ? 'POST_NOT_OBSERVED' : 'INCOMPLETE';
    operation.correlation_basis = operation.tool_call_id ? 'EXACT_TOOL_CALL_ID' : 'EXACT_ITEM_ID';
    operation.observed_interval_ms = null;
    const pre = operation.pre_events.at(-1); const post = operation.post_events.at(-1);
    const a = Date.parse(pre?.observed_at || ''); const b = Date.parse(post?.observed_at || '');
    if (Number.isFinite(a) && Number.isFinite(b) && b >= a) operation.observed_interval_ms = b - a;
  }
  return { events: ordered.events, invalid_records: ordered.invalid, duplicate_event_ids: ordered.duplicate_event_ids, turns: [...turns.values()], tool_operations: [...operations.values()] };
}

module.exports = { orderEvents, operationIdentity, buildTraceModel };
