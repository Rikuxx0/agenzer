'use strict';
const FILTER_KEYS = new Set(['event_type', 'source', 'tool_name', 'turn_id', 'tool_call_id', 'capture_mode', 'execution_status', 'authorization_status', 'observation_status']);
function matchesFilters(event, filters = {}) {
  for (const [key, value] of Object.entries(filters)) {
    if (value === undefined || value === null || value === '' || !FILTER_KEYS.has(key)) continue;
    const actual = key === 'source' ? event.source?.type : key === 'tool_name' ? event.payload?.tool_name : key === 'turn_id' ? event.correlation?.turn_id : key === 'tool_call_id' ? event.correlation?.tool_call_id : key === 'capture_mode' ? event.data_capture?.mode : event[key];
    if (actual !== value) return false;
  }
  return true;
}
function searchEvents(events, { query = '', filters = {}, limit = 500 } = {}) {
  const needle = String(query).toLocaleLowerCase(); const found = [];
  for (const event of events || []) {
    if (!matchesFilters(event, filters)) continue;
    const haystack = [event.event_type, event.source?.type, event.payload?.tool_name, event.native_session_id, event.correlation?.turn_id, event.correlation?.tool_call_id, event.correlation?.item_id, event.event_id, JSON.stringify(event.payload?.details || {})].filter(Boolean).join('\n').toLocaleLowerCase();
    if (!needle || haystack.includes(needle)) { found.push(event); if (found.length >= Math.max(1, limit)) break; }
  }
  return found;
}
module.exports = { FILTER_KEYS, matchesFilters, searchEvents };
