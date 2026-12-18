'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { SESSION_ID } = require('../apps/monitor/storage');
const { authorizeApiRequest } = require('../apps/cli/api-security');
const { handleAttackPathRequest } = require('../apps/cli/attack-path-api');
const { ATTACK_GRAPH_SCHEMA, MAX_GRAPH_EVENTS, assessTransition, buildAttackPathGraph } = require('../packages/analysis-core/attack-path-graph');

const SESSION = '11111111-1111-4111-8111-111111111111';
const OTHER_SESSION = '22222222-2222-4222-8222-222222222222';

function event(sequence, eventType = 'TOOL_STARTED', { sessionId = SESSION, threadId = 'native-thread-a', turnId = 'turn-a', connectionId = 'connection-a', itemId = `item-${sequence}`, itemType = 'command_execution', sourceType = 'codex_app_server', adapterVersion = '0.3.0', details = undefined } = {}) {
  return {
    schema_version: '0.2.0', event_id: `event-${sequence}`, session_id: sessionId, sequence_number: sequence,
    occurred_at: null, observed_at: '2026-12-18T00:00:00.000Z', persisted_at: null,
    agent: { type: 'codex', version: '0.177.4' }, source: { type: sourceType, native_event_id: `native-${sequence}`, adapter_version: adapterVersion },
    event_type: eventType, native_session_id: threadId,
    correlation: { turn_id: turnId, tool_call_id: itemId, item_id: itemId, parent_event_id: null },
    payload: { item_type: itemType, tool_name: 'command_execution', ...(details ? { details } : {}) },
    execution_status: eventType === 'TOOL_COMPLETED' ? 'COMPLETED' : 'UNKNOWN', authorization_status: 'UNKNOWN', observation_status: 'OBSERVED',
    data_capture: { mode: 'metadata', redacted: false, truncated: false }, metadata: { connection_id: connectionId }
  };
}

test('attack graph is versioned, stable, scope-isolated and keeps observed order non-causal', () => {
  const input = [
    event(1, 'TOOL_STARTED', { itemId: 'native-item-a', details: { command: 'cat TOP_SECRET_PATH' } }),
    event(2, 'TOOL_COMPLETED', { itemId: 'native-item-a' }),
    event(3, 'TOOL_STARTED', { itemId: 'native-item-b' }),
    event(4, 'TOOL_STARTED', { itemId: 'native-item-a', threadId: 'native-thread-b', connectionId: 'connection-a' }),
    event(5, 'TOOL_STARTED', { itemId: 'native-item-a', connectionId: 'connection-b' }),
    event(6, 'TOOL_STARTED', { itemId: 'native-item-a', sessionId: OTHER_SESSION })
  ];
  const graph = buildAttackPathGraph(input, { sessionId: SESSION });
  assert.equal(graph.schema_version, ATTACK_GRAPH_SCHEMA);
  assert.equal(graph.nodes.filter(node => node.type === 'ACTION').length, 4);
  assert.equal(graph.nodes.filter(node => node.type === 'OBSERVED_RESULT').length, 1);
  assert.equal(graph.edges.filter(edge => edge.relation === 'CORRELATED_WITH').length, 1);
  assert.ok(graph.edges.filter(edge => edge.relation === 'OBSERVED_NEXT').every(edge => edge.limitations.some(value => value.includes('not establish causation'))));
  assert.equal(graph.edges.some(edge => edge.relation === 'VERIFIED_TRANSITION'), false);
  assert.equal(JSON.stringify(graph).includes('TOP_SECRET_PATH'), false);
  assert.equal(graph.counts.filtered_events, 5);
  const repeated = buildAttackPathGraph(input.slice().reverse(), { sessionId: SESSION });
  assert.deepEqual(graph.nodes.map(node => node.id), repeated.nodes.map(node => node.id));
  assert.deepEqual(graph.edges.map(edge => edge.id), repeated.edges.map(edge => edge.id));
});

test('Model B count candidate remains UNKNOWN and live witness is explicitly unverified', () => {
  const events = [1, 2, 3].map(sequence => event(sequence, 'TOOL_STARTED', { itemId: `distinct-${sequence}` }));
  const graph = buildAttackPathGraph(events, { sessionId: SESSION });
  const finding = graph.nodes.find(node => node.type === 'RULE_FINDING');
  assert.ok(finding);
  assert.equal(finding.rule_id, 'P15-PER-TURN-DISTINCT-OPERATION-COUNT');
  assert.equal(finding.candidate_truth_value, 'TRUE');
  assert.equal(finding.truth_value, 'UNKNOWN');
  assert.equal(finding.evaluation_status, 'PARTIAL');
  assert.equal(finding.witness_status, 'UNVERIFIED');
  assert.equal(finding.trust.status, 'UNVERIFIED');
  assert.equal(finding.coverage.closed_world, false);
  assert.ok(finding.evidence_refs.length >= 3);
  assert.ok(graph.nodes.filter(node => node.type === 'ACTION').every(node => node.witness_status === 'UNVERIFIED'));
  assert.ok(graph.edges.some(edge => edge.relation === 'SUPPORTED_BY' && edge.source === finding.id && graph.nodes.find(node => node.id === edge.target)?.type === 'ACTION'));
});

test('unknown identity, unsupported source, resource limitations and observation gaps stay explicit', () => {
  const unknownIdentity = event(1, 'TOOL_STARTED', { connectionId: null, itemId: null });
  delete unknownIdentity.metadata.connection_id;
  unknownIdentity.correlation.item_id = null; unknownIdentity.correlation.tool_call_id = null;
  const unsupported = event(2, 'TOOL_STARTED', { sourceType: 'future_source', adapterVersion: '9.0.0' });
  const gap = { ...event(3, 'MONITORING_DEGRADED'), payload: { observation_gap: true } };
  const graph = buildAttackPathGraph([unknownIdentity, unsupported, gap], { sessionId: SESSION });
  assert.ok(graph.nodes.some(node => node.type === 'ACTION' && node.identity_status === 'UNKNOWN'));
  assert.ok(graph.nodes.some(node => node.type === 'EVIDENCE' && node.observed_status === 'UNSUPPORTED'));
  assert.ok(graph.nodes.some(node => node.type === 'GAP' && node.observed_status === 'GAPPED'));
  assert.ok(graph.nodes.some(node => node.type === 'RESOURCE' && node.identity_status === 'UNSUPPORTED' && node.resource_identity === null));
  assert.equal(graph.edges.some(edge => edge.relation === 'POSSIBLE_TRANSITION' || edge.relation === 'VERIFIED_TRANSITION'), false);
  assert.equal(graph.coverage.state, 'GAPPED');
  const malformed = { ...event(4), event_id: null, source: null };
  const malformedGraph = buildAttackPathGraph([malformed, { ...event(5), source: undefined }], { sessionId: SESSION });
  assert.equal(malformedGraph.nodes.filter(node => node.type === 'ACTION').length, 0);
  assert.ok(malformedGraph.diagnostics.some(item => item.code === 'EVENT_ID_MISSING'));
});

test('duplicate event conflicts, limits, and thread/turn filters are surfaced without absence claims', () => {
  const first = event(1, 'TOOL_STARTED', { itemId: 'conflicted' });
  const conflicting = { ...first, payload: { item_type: 'command_execution', tool_name: 'different' }, sequence_number: 2 };
  const conflictedGraph = buildAttackPathGraph([first, conflicting], { sessionId: SESSION });
  assert.equal(conflictedGraph.counts.conflicting_event_ids, 1);
  assert.ok(conflictedGraph.nodes.some(node => node.type === 'GAP' && node.observed_status === 'CONFLICT'));
  assert.equal(conflictedGraph.nodes.filter(node => node.type === 'ACTION').length, 0);
  const conflictFinding = conflictedGraph.nodes.find(node => node.type === 'RULE_FINDING');
  assert.equal(conflictFinding?.evaluation_status, 'CONFLICT');

  const scopedEvents = [event(1), event(2, 'TOOL_STARTED', { threadId: 'native-thread-b', turnId: 'turn-b' }), event(3, 'TOOL_STARTED', { turnId: 'turn-b' })];
  const filtered = buildAttackPathGraph(scopedEvents, { sessionId: SESSION, threadId: 'native-thread-b', turnId: 'turn-b' });
  assert.deepEqual(filtered.nodes.filter(node => node.type === 'ACTION').map(node => node.thread_id), ['native-thread-b']);
  assert.deepEqual(filtered.nodes.filter(node => node.type === 'ACTION').map(node => node.turn_id), ['turn-b']);
  const limited = buildAttackPathGraph(Array.from({ length: MAX_GRAPH_EVENTS + 2 }, (_, index) => event(index + 1)), { sessionId: SESSION });
  assert.equal(limited.counts.omitted_event_count, 2);
  assert.equal(limited.graph_status, 'LIMIT_REACHED');
  assert.ok(limited.nodes.some(node => node.type === 'GAP' && node.observed_status === 'LIMIT_REACHED'));
  assert.ok(limited.counts.omitted_node_count > 0);
  assert.ok(limited.counts.omitted_edge_count > 0);
  assert.ok(Buffer.byteLength(JSON.stringify(limited)) <= 512 * 1024);
  const nodeEdgeLimited = buildAttackPathGraph(Array.from({ length: 8 }, (_, index) => event(index + 1)), { sessionId: SESSION, maxNodes: 8, maxEdges: 2 });
  assert.equal(nodeEdgeLimited.graph_status, 'LIMIT_REACHED');
  assert.ok(nodeEdgeLimited.nodes.some(node => node.type === 'GAP' && node.observed_status === 'LIMIT_REACHED'));
  assert.equal(nodeEdgeLimited.edges.every(edge => nodeEdgeLimited.nodes.some(node => node.id === edge.source) && nodeEdgeLimited.nodes.some(node => node.id === edge.target)), true);
  assert.ok(nodeEdgeLimited.counts.omitted_node_count > 0);
  assert.ok(nodeEdgeLimited.counts.omitted_edge_count > 0);
  const gapBetween = buildAttackPathGraph([event(1), event(2, 'MONITORING_DEGRADED'), event(3)], { sessionId: SESSION });
  assert.equal(gapBetween.edges.some(edge => edge.relation === 'OBSERVED_NEXT'), false);
});

test('verified transition gate requires explicit scope, dependency, effect, trust, coverage and no gaps/conflicts', () => {
  const evidence = { same_session: true, same_thread: true, explicit_dependency: true, resource_identity: true, result_observed: true, preconditions_satisfied: true, source_trust: 'VERIFIED', coverage: 'COMPLETE', gap: false, conflict: false };
  assert.deepEqual(assessTransition(evidence), { relation: 'VERIFIED_TRANSITION', verification_status: 'VERIFIED', unresolved_conditions: [] });
  const incomplete = assessTransition({ ...evidence, source_trust: 'UNVERIFIED', coverage: 'UNKNOWN', gap: true });
  assert.equal(incomplete.relation, 'POSSIBLE_TRANSITION');
  assert.ok(incomplete.unresolved_conditions.includes('source_trust_verified'));
  assert.ok(incomplete.unresolved_conditions.includes('no_gap'));
});

test('authenticated local Graph API returns bounded, session-filtered attack-path.v1 output', () => {
  const sessionId = '33333333-3333-4333-8333-333333333333'; const token = 'local-test-token'; const host = '127.0.0.1:4444'; const origin = `http://${host}`;
  const authorize = authorization => authorizeApiRequest({ remoteAddress: '127.0.0.1', host, expectedHost: host, origin, expectedOrigin: origin, method: 'GET', authorization, token });
  assert.equal(authorize(undefined), 401);
  assert.equal(authorize(`Bearer ${token}`), 200);
  const stored = { session_id: sessionId, events: [event(1, 'TOOL_STARTED', { sessionId, threadId: 'api-thread', turnId: 'api-turn', itemId: 'api-item' })], invalid_lines: 0 };
  function request(query, { method = 'GET', session = stored } = {}) {
    const url = new URL('/api/analysis/attack-path', 'http://127.0.0.1:4444');
    for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
    const res = {};
    const handled = handleAttackPathRequest({ req: { method }, res, url, store: '/private/session-store', sessionIdPattern: SESSION_ID, readSession: (_store, id) => id === stored.session_id ? session : null, sendApiJson: (target, status, body) => { target.status = status; target.body = body; } });
    assert.equal(handled, true); return res;
  }
  const response = request({ session: sessionId }); assert.equal(response.status, 200);
  assert.equal(response.body.schema_version, ATTACK_GRAPH_SCHEMA); assert.equal(response.body.session_id, sessionId);
  assert.equal(request({ session: OTHER_SESSION }).status, 404);
  assert.equal(request({ session: sessionId, max_events: String(MAX_GRAPH_EVENTS + 1) }).status, 400);
  assert.equal(request({ session: sessionId, thread_id: 'x'.repeat(257) }).status, 400);
  assert.equal(request({ session: sessionId }, { method: 'POST' }).status, 405);
});
