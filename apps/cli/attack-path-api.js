'use strict';

const { buildAttackPathGraph, MAX_GRAPH_EVENTS, MAX_RESPONSE_BYTES } = require('../../packages/analysis-core/attack-path-graph');

function handleAttackPathRequest({ req, res, url, store, sessionIdPattern, readSession, sendApiJson }) {
  if (url.pathname !== '/api/analysis/attack-path') return false;
  if (req.method !== 'GET') { sendApiJson(res, 405, { error: 'method_not_allowed' }); return true; }
  const sessionId = url.searchParams.get('session');
  if (!sessionIdPattern.test(sessionId || '')) { sendApiJson(res, 400, { error: 'invalid_session' }); return true; }
  const threadId = url.searchParams.get('thread_id'); const turnId = url.searchParams.get('turn_id');
  if ((threadId !== null && (!threadId || threadId.length > 256)) || (turnId !== null && (!turnId || turnId.length > 256))) { sendApiJson(res, 400, { error: 'invalid_graph_filter' }); return true; }
  const maxRaw = Number(url.searchParams.get('max_events') || MAX_GRAPH_EVENTS);
  if (!Number.isSafeInteger(maxRaw) || maxRaw < 1 || maxRaw > MAX_GRAPH_EVENTS) { sendApiJson(res, 400, { error: 'invalid_max_events', max_events: MAX_GRAPH_EVENTS }); return true; }
  const session = readSession(store, sessionId);
  if (!session) { sendApiJson(res, 404, { error: 'not_found' }); return true; }
  const graph = buildAttackPathGraph(session.events, { sessionId, maxEvents: maxRaw, threadId, turnId, invalidLineCount: session.invalid_lines });
  if (Buffer.byteLength(JSON.stringify(graph)) > MAX_RESPONSE_BYTES) { sendApiJson(res, 413, { error: 'graph_response_limit_reached' }); return true; }
  sendApiJson(res, 200, graph); return true;
}

module.exports = { handleAttackPathRequest };
