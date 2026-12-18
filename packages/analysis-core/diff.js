'use strict';
const { orderEvents } = require('./trace');
// The exact LCS table uses O(n*m) memory; bound it while covering normal sessions.
const MAX_LCS_EVENTS = 6000;
function signature(event) { return `${event.event_type}\0${event.payload?.tool_name || ''}`; }
function comparable(event) {
  return {
    details: event.payload?.details || {},
    payload_metadata: Object.fromEntries(Object.entries(event.payload || {}).filter(([key]) => key !== 'details')),
    execution_status: event.execution_status || 'UNKNOWN',
    authorization_status: event.authorization_status || 'UNKNOWN',
    observation_status: event.observation_status || 'UNKNOWN',
    capture_mode: event.data_capture?.mode || 'unknown',
    redacted: event.data_capture?.redacted ?? null,
    truncated: event.data_capture?.truncated ?? null,
    source: event.source?.type || 'unknown'
  };
}
function compareTraces(traceA, traceB) {
  if (!Array.isArray(traceA) || !Array.isArray(traceB)) {
    return { status: 'UNAVAILABLE', reason: 'TRACE_INPUT_INVALID', counts: { a: Array.isArray(traceA) ? traceA.length : null, b: Array.isArray(traceB) ? traceB.length : null } };
  }
  const a = orderEvents(traceA).events; const b = orderEvents(traceB).events;
  if (a.length > MAX_LCS_EVENTS || b.length > MAX_LCS_EVENTS) return { status: 'UNAVAILABLE', reason: 'TRACE_TOO_LARGE_FOR_EXACT_ALIGNMENT', max_events_per_trace: MAX_LCS_EVENTS, counts: { a: a.length, b: b.length } };
  const rows = a.length + 1; const cols = b.length + 1; const dp = Array.from({ length: rows }, () => new Uint16Array(cols));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) dp[i][j] = signature(a[i]) === signature(b[j]) ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const aligned = []; let i = 0; let j = 0;
  while (i < a.length && j < b.length) {
    if (signature(a[i]) === signature(b[j])) { const da = comparable(a[i]); const db = comparable(b[j]); const differences = Object.keys({ ...da, ...db }).filter(key => JSON.stringify(da[key]) !== JSON.stringify(db[key])); aligned.push({ category: differences.length ? 'MODIFIED' : 'MATCHED', event_a: a[i], event_b: b[j], differences }); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) aligned.push({ category: 'REMOVED', event_a: a[i++], event_b: null, differences: [] });
    else aligned.push({ category: 'ADDED', event_a: null, event_b: b[j++], differences: [] });
  }
  while (i < a.length) aligned.push({ category: 'REMOVED', event_a: a[i++], event_b: null, differences: [] });
  while (j < b.length) aligned.push({ category: 'ADDED', event_a: null, event_b: b[j++], differences: [] });
  return { status: 'AVAILABLE', alignment: 'LCS_EVENT_TYPE_AND_TOOL_NAME', causal_claim: false, entries: aligned, counts: { a: a.length, b: b.length }, coverage: { sources_a: [...new Set(a.map(e => e.source?.type).filter(Boolean))], sources_b: [...new Set(b.map(e => e.source?.type).filter(Boolean))], capture_modes_a: [...new Set(a.map(e => e.data_capture?.mode).filter(Boolean))], capture_modes_b: [...new Set(b.map(e => e.data_capture?.mode).filter(Boolean))] }, limitations: ['Alignment uses event type and tool name; it does not establish causal effects', 'Capture mode, source coverage, missing observations, and model non-determinism can affect comparisons'] };
}
module.exports = { MAX_LCS_EVENTS, compareTraces };
