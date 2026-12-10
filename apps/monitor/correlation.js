'use strict';

function correlateEvents(events) {
  const nativeSessions = new Map();
  for (const event of events) {
    const nativeId = event.native_session_id;
    if (!nativeId) continue;
    if (!nativeSessions.has(nativeId)) nativeSessions.set(nativeId, new Map());
    const turns = nativeSessions.get(nativeId);
    const turnId = event.correlation?.turn_id || null;
    if (!turns.has(turnId)) turns.set(turnId, new Map());
    const calls = turns.get(turnId);
    const callId = event.correlation?.tool_call_id || event.correlation?.item_id || null;
    if (!callId) continue;
    if (!calls.has(callId)) calls.set(callId, []);
    calls.get(callId).push({ event_id: event.event_id, event_type: event.event_type, source: event.source?.type || null, sequence_number: event.sequence_number, observed_at: event.observed_at, tool_name: event.payload?.tool_name || null });
  }
  return [...nativeSessions].map(([native_session_id, turns]) => ({ native_session_id, turns: [...turns].map(([turn_id, calls]) => ({ turn_id, tool_operations: [...calls].map(([tool_call_id, observations]) => ({ tool_call_id, relationship_basis: 'EXACT_NATIVE_IDENTIFIER', observations: observations.sort((a, b) => (a.sequence_number || 0) - (b.sequence_number || 0)) })) })) }));
}

function duplicateObservations(events) {
  const seen = new Set(); const duplicates = [];
  for (const event of events) {
    const key = event.event_id || (event.source?.native_event_id ? `${event.source.type}:${event.source.native_event_id}` : null);
    if (!key) continue;
    if (seen.has(key)) duplicates.push({ duplicate_event_id: event.event_id || null, source: event.source?.type || null });
    else seen.add(key);
  }
  return duplicates;
}

module.exports = { correlateEvents, duplicateObservations };
