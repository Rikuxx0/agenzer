'use strict';
const { buildTraceModel, operationIdentity } = require('./trace');

const MAX_GRAPH_EVENTS = 1000;
function buildBehaviorGraph(inputEvents, { maxEvents = MAX_GRAPH_EVENTS } = {}) {
  const model = buildTraceModel(inputEvents); const count = Math.max(0, Math.floor(maxEvents)); const shown = count ? model.events.slice(-count) : []; const startIndex = model.events.length - shown.length;
  const nodes = []; const edges = []; const eventNode = new WeakMap(); const eventNodesById = new Map(); const turnNode = new Map(); const turnModels = new Map(); const operationNode = new Map(); const operationModels = new Map();
  const sessionId = shown[0]?.session_id || model.events[0]?.session_id || 'unknown';
  const sessionKey = `derived:session:${sessionId}`;
  if (shown.length) nodes.push({ id: sessionKey, kind: 'session', derived: true, label: 'AgenZer Session', event_ids: shown.map(e => e.event_id).filter(Boolean), event_sequences: shown.map(e => e.sequence_number).filter(Number.isSafeInteger) });
  const nodeEvent = (event, index) => {
    const existing = eventNode.get(event); if (existing) return existing;
    const occurrence = Number.isSafeInteger(event.sequence_number) ? `seq:${event.sequence_number}` : `index:${index}`;
    const id = `event:${event.event_id || occurrence}:${index}`;
    nodes.push({ id, kind: 'event', derived: false, label: event.payload?.tool_name ? `${event.event_type} · ${event.payload.tool_name}` : event.event_type, event_id: event.event_id || null, event_type: event.event_type, source: event.source?.type || 'unknown', sequence_number: event.sequence_number ?? null, observed_at: event.observed_at || null, event_index: startIndex + index });
    eventNode.set(event, id); if (event.event_id) { if (!eventNodesById.has(event.event_id)) eventNodesById.set(event.event_id, []); eventNodesById.get(event.event_id).push(id); }
    edges.push({ id: `contains:${sessionKey}:${id}`, source: sessionKey, target: id, kind: 'CONTAINS', evidence: 'SAME_AGENZER_SESSION' }); return id;
  };
  let prior = null;
  shown.forEach((event, index) => {
    const id = nodeEvent(event, index);
    if (prior) edges.push({ id: `next:${prior}:${id}`, source: prior, target: id, kind: 'OBSERVED_NEXT', evidence: 'SEQUENCE_ORDER', causal: false });
    prior = id;
    const turnId = event.correlation?.turn_id;
    if (turnId) {
      const key = `${event.native_session_id || event.session_id}\0${turnId}`;
      if (!turnNode.has(key)) {
        const derivedId = `derived:turn:${turnNode.size}`; turnNode.set(key, derivedId);
        const turnModel = { id: derivedId, kind: 'turn', derived: true, label: `Turn ${turnId}`, turn_id: turnId, native_session_id: event.native_session_id || null, event_ids: [], event_sequences: [] };
        turnModels.set(key, turnModel); nodes.push(turnModel);
        edges.push({ id: `contains:${sessionKey}:${derivedId}`, source: sessionKey, target: derivedId, kind: 'CONTAINS', evidence: 'TURN_ID' });
      }
      const turnNodeId = turnNode.get(key); turnModels.get(key).event_ids.push(event.event_id || null); if (Number.isSafeInteger(event.sequence_number)) turnModels.get(key).event_sequences.push(event.sequence_number);
      edges.push({ id: `contains:${turnNodeId}:${id}`, source: turnNodeId, target: id, kind: 'CONTAINS', evidence: 'TURN_ID' });
    }
    const operationKey = operationIdentity(event);
    if (operationKey) {
      if (!operationNode.has(operationKey)) {
        const operationId = `derived:tool:${operationNode.size}`; operationNode.set(operationKey, operationId);
        const operationModel = { id: operationId, kind: 'tool_operation', derived: true, label: `Tool ${event.payload?.tool_name || 'unknown'}`, tool_call_id: event.correlation?.tool_call_id || null, item_id: event.correlation?.item_id || null, turn_id: turnId || null, event_ids: [], event_sequences: [] };
        operationModels.set(operationKey, operationModel); nodes.push(operationModel);
        const parent = turnId ? turnNode.get(`${event.native_session_id || event.session_id}\0${turnId}`) : sessionKey;
        if (parent) edges.push({ id: `contains:${parent}:${operationId}`, source: parent, target: operationId, kind: 'CONTAINS', evidence: event.correlation?.tool_call_id ? 'TOOL_CALL_ID' : 'ITEM_ID' });
      }
      const operationId = operationNode.get(operationKey); operationModels.get(operationKey).event_ids.push(event.event_id || null); if (Number.isSafeInteger(event.sequence_number)) operationModels.get(operationKey).event_sequences.push(event.sequence_number);
      edges.push({ id: `contains:${operationId}:${id}`, source: operationId, target: id, kind: 'CONTAINS', evidence: event.correlation?.tool_call_id ? 'TOOL_CALL_ID' : 'ITEM_ID' });
    }
  });
  for (const operation of buildTraceModel(shown).tool_operations) {
    for (const pre of operation.pre_events) for (const post of operation.post_events) {
      const preNode = eventNode.get(pre); const postNode = eventNode.get(post);
      if (!preNode || !postNode) continue;
      edges.push({ id: `correlation:${preNode}:${postNode}`, source: preNode, target: postNode, kind: 'TOOL_CORRELATION', evidence: operation.correlation_basis, causal: false });
    }
  }
  for (const event of shown) {
    const parentId = event.correlation?.parent_event_id; const children = event.event_id ? eventNodesById.get(event.event_id) : null; const parents = parentId ? eventNodesById.get(parentId) : null;
    if (!children?.length || parents?.length !== 1 || children.length !== 1) continue;
    edges.push({ id: `parent:${parents[0]}:${children[0]}`, source: parents[0], target: children[0], kind: 'EXPLICIT_PARENT', evidence: 'PARENT_EVENT_ID', causal: false });
  }
  const truncated = Math.max(0, model.events.length - shown.length);
  if (truncated) nodes.push({ id: 'derived:gap:truncated', kind: 'observation_gap', derived: true, label: `${truncated} events not drawn (graph limit)`, event_ids: [], missing_count: truncated });
  return { nodes, edges, truncated_events: truncated, shown_sequence_start: shown[0]?.sequence_number ?? null, shown_sequence_end: shown.at(-1)?.sequence_number ?? null, invalid_records: model.invalid_records, duplicate_event_ids: model.duplicate_event_ids, semantics: { OBSERVED_NEXT: 'sequence order, not causation', TOOL_CORRELATION: 'exact identifier match, not causation', EXPLICIT_PARENT: 'parent identifier provided by instrumentation; not a causal claim', CONTAINS: 'derived hierarchy' } };
}

module.exports = { MAX_GRAPH_EVENTS, buildBehaviorGraph };
