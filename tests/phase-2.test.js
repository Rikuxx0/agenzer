'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { orderEvents, operationIdentity, buildTraceModel, buildBehaviorGraph, TraceReplay, reconstructObservableState, compareTraces, searchEvents, evaluateWatchpoints } = require('../packages/analysis-core');
const { MAX_LCS_EVENTS } = require('../packages/analysis-core/diff');
const { appendSessionEvent, readSession } = require('../apps/monitor/storage');
const { summarizeSession } = require('../apps/monitor/session-status');

function event(sequence, eventType, extra = {}) {
  return {
    schema_version: '0.2.0', event_id: randomUUID(), session_id: 'session-a', sequence_number: sequence,
    occurred_at: null, observed_at: `2026-01-01T00:00:${String(sequence).padStart(2, '0')}.000Z`, persisted_at: null,
    agent: { type: 'codex', version: 'test' }, source: { type: 'codex_hook', adapter_version: 'test' }, event_type: eventType,
    native_session_id: 'native-a', correlation: { turn_id: null, tool_call_id: null, item_id: null, parent_event_id: null }, payload: {},
    execution_status: 'UNKNOWN', authorization_status: 'UNKNOWN', observation_status: 'OBSERVED',
    data_capture: { mode: 'metadata', redacted: false, truncated: false }, ...extra
  };
}
function toolEvent(sequence, eventType, id, extra = {}) {
  const value = event(sequence, eventType, { correlation: { turn_id: 'turn-1', tool_call_id: id, item_id: null, parent_event_id: null }, payload: { tool_name: 'shell', ...(extra.payload || {}) }, ...extra });
  return value;
}

test('trace ordering is deterministic, reports malformed records, and preserves duplicate-ID evidence', () => {
  const first = event(2, 'TOOL_COMPLETED'); const second = event(1, 'TOOL_REQUESTED'); const duplicate = { ...event(3, 'UNKNOWN_NATIVE_EVENT'), event_id: first.event_id };
  const ordered = orderEvents([first, null, second, duplicate]);
  assert.deepEqual(ordered.events.map(item => item.sequence_number), [1, 2, 3]);
  assert.equal(ordered.invalid.length, 1);
  assert.deepEqual(ordered.duplicate_event_ids, [first.event_id]);
});

test('tool operations group only exact native session, turn, and prefixed operation identifiers', () => {
  const pre = toolEvent(1, 'TOOL_REQUESTED', 'call-1'); const post = toolEvent(2, 'TOOL_COMPLETED', 'call-1');
  const otherTurn = toolEvent(3, 'TOOL_COMPLETED', 'call-1', { correlation: { turn_id: 'turn-2', tool_call_id: 'call-1', item_id: null } });
  const otherSession = toolEvent(4, 'TOOL_COMPLETED', 'call-1', { native_session_id: 'native-b' });
  const item = event(5, 'TOOL_COMPLETED', { correlation: { turn_id: 'turn-1', tool_call_id: null, item_id: 'call-1' }, payload: { tool_name: 'shell' } });
  const model = buildTraceModel([pre, post, otherTurn, otherSession, item]);
  assert.equal(model.tool_operations.length, 4);
  assert.equal(model.tool_operations[0].status, 'POST_OBSERVED');
  assert.equal(model.tool_operations[0].correlation_basis, 'EXACT_TOOL_CALL_ID');
  assert.notEqual(operationIdentity(pre), operationIdentity(item));
  assert.equal(model.tool_operations[0].observed_interval_ms, 1000);
});

test('tool model marks pre-only, post-only, and unknown event cases without fuzzy joins', () => {
  const model = buildTraceModel([toolEvent(1, 'TOOL_REQUESTED', 'pre-only'), toolEvent(2, 'TOOL_COMPLETED', 'post-only'), event(3, 'FUTURE_EVENT')]);
  assert.deepEqual(model.tool_operations.map(item => item.status), ['POST_NOT_OBSERVED', 'POST_OBSERVED']);
  assert.equal(model.events[2].event_type, 'FUTURE_EVENT');
});

test('behavior graph shows observed and derived nodes, exact correlation, and no causal edges', () => {
  const events = [toolEvent(1, 'TOOL_REQUESTED', 'pair'), toolEvent(2, 'TOOL_COMPLETED', 'pair')];
  const graph = buildBehaviorGraph(events);
  assert.equal(graph.nodes.filter(node => node.kind === 'event').length, 2);
  assert.ok(graph.nodes.some(node => node.kind === 'turn' && node.derived));
  assert.ok(graph.nodes.some(node => node.kind === 'tool_operation' && node.derived));
  assert.ok(graph.edges.some(edge => edge.kind === 'TOOL_CORRELATION' && edge.evidence === 'EXACT_TOOL_CALL_ID' && edge.causal === false));
  assert.ok(graph.edges.every(edge => edge.kind !== 'OBSERVED_NEXT' || edge.causal === false));
  assert.equal(graph.semantics.OBSERVED_NEXT, 'sequence order, not causation');
});

test('graph emits an explicit parent edge only for a unique event identifier match', () => {
  const parent = event(1, 'CONTEXT_UPDATED'); const child = event(2, 'TOOL_REQUESTED', { correlation: { turn_id: null, tool_call_id: null, item_id: null, parent_event_id: parent.event_id } });
  const graph = buildBehaviorGraph([parent, child]);
  assert.equal(graph.edges.filter(edge => edge.kind === 'EXPLICIT_PARENT').length, 1);
  const ambiguousParent = { ...parent, sequence_number: 3 };
  const ambiguous = buildBehaviorGraph([parent, child, ambiguousParent]);
  assert.equal(ambiguous.edges.filter(edge => edge.kind === 'EXPLICIT_PARENT').length, 0);
});

test('graph applies an event cap and preserves duplicate event IDs as separate observations', () => {
  const duplicate = event(2, 'UNKNOWN_NATIVE_EVENT'); const events = [event(1, 'USER_PROMPT'), { ...duplicate, event_id: 'dup' }, { ...duplicate, sequence_number: 3, event_id: 'dup' }];
  const graph = buildBehaviorGraph(events, { maxEvents: 2 });
  assert.equal(graph.nodes.filter(node => node.kind === 'event').length, 2);
  assert.equal(graph.truncated_events, 1);
  assert.equal(graph.shown_sequence_start, 2);
  assert.ok(graph.nodes.filter(node => node.kind === 'event').every(node => node.event_index > 0));
  const full = buildBehaviorGraph(events); assert.equal(full.nodes.filter(node => node.kind === 'event').length, 3);
  assert.deepEqual(full.duplicate_event_ids, ['dup']);
});

test('state reconstruction at a pre-tool cursor excludes future post-tool data', () => {
  const pre = toolEvent(10, 'TOOL_REQUESTED', 'temporal', { payload: { tool_name: 'shell', details: { command: 'pwd' } } });
  const post = toolEvent(11, 'TOOL_COMPLETED', 'temporal', { execution_status: 'SUCCEEDED', authorization_status: 'UNKNOWN', payload: { tool_name: 'shell', details: { output: 'future result' } } });
  const now = reconstructObservableState([pre, post], 0);
  assert.equal(now.future_events_excluded, 1);
  assert.equal(now.pending_tool_operations[0].status, 'PROPOSED');
  assert.equal(now.pending_tool_operations[0].input, 'pwd');
  assert.equal(now.pending_tool_operations[0].output, null);
  const after = reconstructObservableState([pre, post], 1);
  assert.equal(after.pending_tool_operations.length, 0);
  assert.equal(after.tool_operations[0].status, 'SUCCEEDED');
  assert.equal(after.tool_operations[0].authorization_status, 'UNKNOWN');
});

test('recorded replay moves by event index and never invokes a tool executor', () => {
  const replay = new TraceReplay([event(1, 'SESSION_STARTED'), toolEvent(2, 'TOOL_REQUESTED', 'replay'), toolEvent(3, 'TOOL_COMPLETED', 'replay')]);
  assert.equal(replay.current().state.event_count, 1);
  assert.equal(replay.stepForward().event.event_type, 'TOOL_REQUESTED');
  assert.equal(replay.stepBackward().event.event_type, 'SESSION_STARTED');
  assert.equal(replay.seek(2).event.event_type, 'TOOL_COMPLETED');
  assert.equal(replay.intervalToNext(), null);
  assert.equal(typeof replay.execute, 'undefined');
});

test('replay leaves missing timestamps and unknown state unknown', () => {
  const unknown = event(1, 'FUTURE_EVENT', { observed_at: null });
  const state = reconstructObservableState([unknown], 0);
  assert.equal(state.session_state, 'UNKNOWN'); assert.equal(state.native_session_state, 'UNKNOWN');
  assert.equal(state.monitor_state, 'UNKNOWN'); assert.equal(state.frontend_state, 'UNKNOWN');
  assert.equal(state.current_turn_status, 'UNKNOWN');
  assert.equal(new TraceReplay([unknown]).intervalToNext(), null);
});

test('diff aligns by event type and tool name while comparing capture, source, status, and detail fields', () => {
  const a = toolEvent(1, 'TOOL_COMPLETED', 'a', { payload: { tool_name: 'shell', details: { output: 'one' } }, data_capture: { mode: 'metadata', redacted: false, truncated: false } });
  const b = toolEvent(1, 'TOOL_COMPLETED', 'b', { payload: { tool_name: 'shell', details: { output: 'two' } }, execution_status: 'SUCCEEDED', source: { type: 'codex_exec_json' }, data_capture: { mode: 'detailed', redacted: true, truncated: false } });
  const diff = compareTraces([a], [b]);
  assert.equal(diff.entries[0].category, 'MODIFIED');
  assert.ok(diff.entries[0].differences.includes('details'));
  assert.ok(diff.entries[0].differences.includes('source'));
  assert.ok(diff.entries[0].differences.includes('capture_mode'));
  assert.equal(diff.causal_claim, false);
  const largeTrace = Array.from({ length: 401 }, (_, index) => ({
    ...a,
    event_id: `event-${index}`,
    sequence_number: index + 1
  }));
  const largeDiff = compareTraces(largeTrace, largeTrace);
  assert.equal(largeDiff.status, 'AVAILABLE');
  assert.equal(largeDiff.entries.length, 401);
  assert.equal(compareTraces(Array(MAX_LCS_EVENTS - 1).fill(a), []).status, 'AVAILABLE');
  assert.equal(compareTraces(Array(MAX_LCS_EVENTS).fill(a), []).status, 'AVAILABLE');
  const tooLarge = compareTraces(Array(MAX_LCS_EVENTS + 1).fill(a), []);
  assert.equal(tooLarge.status, 'UNAVAILABLE');
  assert.equal(tooLarge.max_events_per_trace, MAX_LCS_EVENTS);
  assert.equal(compareTraces([], []).status, 'AVAILABLE');
  assert.equal(compareTraces([a], []).status, 'AVAILABLE');
});

test('diff rejects non-array trace input instead of treating it as an empty trace', () => {
  const invalid = compareTraces(null, []);
  assert.equal(invalid.status, 'UNAVAILABLE');
  assert.equal(invalid.reason, 'TRACE_INPUT_INVALID');
});

test('search is literal, case-insensitive, and filters only allowlisted dimensions', () => {
  const e = event(1, 'TOOL_COMPLETED', { payload: { tool_name: 'shell', details: { output: 'a+b' } } });
  assert.equal(searchEvents([e], { query: 'A+B' }).length, 1);
  assert.equal(searchEvents([e], { query: 'a.b' }).length, 0);
  assert.equal(searchEvents([e], { filters: { tool_name: 'shell' } }).length, 1);
  assert.equal(searchEvents([e], { filters: { event_type: 'USER_PROMPT' } }).length, 0);
});

test('watchpoint matches untrusted text as data and only produces a highlight notice', () => {
  const e = event(1, 'TOOL_REQUESTED', { payload: { tool_input: '<script>run()</script>' } });
  const hits = evaluateWatchpoints(e, [{ id: 'rule-1', literal: '<script>' }]);
  assert.deepEqual(hits, [{ rule_id: 'rule-1', event_id: e.event_id, effect: 'OBSERVATION_HIGHLIGHT_ONLY', observation_status: 'OBSERVED' }]);
});

test('session summary requires fresh recorded heartbeats for active state', () => {
  const now = Date.parse('2026-01-01T00:00:20.000Z');
  const recentSession = { session_id: 's', event_count: 2, events: [event(1, 'SESSION_STARTED', { observed_at: '2026-01-01T00:00:00.000Z' }), event(2, 'LAUNCHER_HEARTBEAT', { observed_at: '2026-01-01T00:00:15.000Z' })] };
  assert.equal(summarizeSession(recentSession, now).launcher_state, 'RUNNING');
  const stale = summarizeSession(recentSession, now + 60_000);
  assert.equal(stale.launcher_state, 'UNKNOWN'); assert.equal(stale.monitor_state, 'UNKNOWN');
  const ended = { ...recentSession, events: [...recentSession.events, event(3, 'AGENT_PROCESS_EXITED')] };
  assert.equal(summarizeSession(ended, now).launcher_state, 'EXITED');
});

test('session summary reports lifecycle-only instrumentation when semantic events are absent', () => {
  const started = event(1, 'SESSION_STARTED', { source: { type: 'agenzer.lifecycle', adapter_version: 'test' }, payload: { instrumentation: { selected: 'lifecycle_only', capability: 'unverified_codex_version' } } });
  const session = summarizeSession({ session_id: 's', events: [started] });
  assert.equal(session.instrumentation_mode, 'lifecycle_only');
  assert.equal(session.instrumentation_capability, 'unverified_codex_version');
  assert.deepEqual(session.observation_limitations, ['No Codex semantic observations recorded']);
  const fallback = summarizeSession({ session_id: 's', events: [event(1, 'SESSION_STARTED', { source: { type: 'agenzer.lifecycle' }, payload: { instrumentation: { selected: 'app_server', capability: 'verified_app_server' } } }), event(2, 'MONITORING_DEGRADED', { source: { type: 'agenzer.lifecycle' }, payload: { reason: 'app_server_start_failed_lifecycle_only', instrumentation: { selected: 'lifecycle_only', capability: 'app_server_start_failed' } } })] });
  assert.equal(fallback.instrumentation_mode, 'lifecycle_only');
  assert.equal(fallback.instrumentation_capability, 'app_server_start_failed');
});

test('session tool counts keep tool_call_id and item_id namespaces separate', () => {
  const events = [
    toolEvent(1, 'TOOL_REQUESTED', 'same'),
    event(2, 'TOOL_COMPLETED', { correlation: { turn_id: 'turn-1', tool_call_id: null, item_id: 'same' } })
  ];
  assert.equal(summarizeSession({ session_id: 's', events }).tool_call_count, 2);
});

test('storage stamps persisted_at at append time for Hook-originated records without changing source', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agenzer-phase2-storage-')); const id = randomUUID();
  try {
    const value = appendSessionEvent(dir, id, event(1, 'USER_PROMPT', { session_id: id, source: { type: 'codex_hook' } }));
    assert.ok(Number.isFinite(Date.parse(value.persisted_at)));
    const stored = readSession(dir, id); assert.equal(stored.events[0].source.type, 'codex_hook');
    assert.equal(stored.events[0].persisted_at, value.persisted_at);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('debugger renderer uses text nodes and local static assets without HTML execution sinks', () => {
  const js = fs.readFileSync(path.join(__dirname, '../apps/debugger/public/debugger.js'), 'utf8');
  const html = fs.readFileSync(path.join(__dirname, '../apps/debugger/public/index.html'), 'utf8');
  assert.match(js, /el\.textContent\s*=/);
  assert.doesNotMatch(js, /\.innerHTML\s*=|\.outerHTML\s*=|\beval\s*\(|new Function\s*\(/);
  assert.doesNotMatch(html, /<script\s+src="https?:|<link[^>]+href="https?:/i);
  assert.match(html, /\/debugger\.js/); assert.match(html, /\/debugger\.css/);
});
