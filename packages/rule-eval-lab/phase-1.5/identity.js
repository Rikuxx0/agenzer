'use strict';

const { stableStringify } = require('../canonical');

function known(type, namespace, value) { return { type, namespace, known: true, value: String(value) }; }
function unknown(type, namespace, reason) { return { type, namespace, known: false, reason }; }
function field(value, type, namespace, reason) {
  return typeof value === 'string' && value.length > 0 ? known(type, namespace, value) : unknown(type, namespace, reason);
}
function correlationId(event) {
  const correlation = event.correlation || {};
  if (typeof correlation.item_id === 'string' && correlation.item_id) return { kind: 'item_id', value: correlation.item_id };
  if (typeof correlation.tool_call_id === 'string' && correlation.tool_call_id) return { kind: 'tool_call_id', value: correlation.tool_call_id };
  return null;
}
function connectionId(event) {
  return typeof event.metadata?.connection_id === 'string' && event.metadata.connection_id.length > 0 ? event.metadata.connection_id : null;
}
function identityNamespace(contract, kind) { return `${contract.contract_id}/${kind}`; }
function makeOperationKey(contract, event, identity = correlationId(event)) {
  const ns = identityNamespace(contract, `operation/${identity?.kind || 'missing'}`);
  if (!identity) return unknown('OperationKey', ns, 'native operation correlation is missing');
  if (contract.source_type === 'codex_app_server' && !connectionId(event)) return unknown('OperationKey', ns, 'App Server connection identity is missing');
  const nativeThread = event.native_session_id;
  const turn = event.correlation?.turn_id;
  if (typeof nativeThread !== 'string' || !nativeThread || typeof turn !== 'string' || !turn) return unknown('OperationKey', ns, 'native thread or turn identity is missing');
  const key = { session_id: event.session_id, connection_id: connectionId(event), native_thread_id: nativeThread, turn_id: turn, correlation_kind: identity.kind, correlation_value: identity.value };
  return known('OperationKey', ns, stableStringify(key));
}
function makeScope(contract, event, operation = null) {
  const source = `${contract.source_type}@${contract.adapter_version}`;
  const session = known('SessionId', 'agenzer.session.v1', event.session_id);
  const nativeThread = event.native_session_id;
  const connection = connectionId(event);
  const needsConnection = contract.source_type === 'codex_app_server' || contract.source_type === 'agenzer.synthetic_fixture';
  let thread;
  if (typeof nativeThread === 'string' && nativeThread && (!needsConnection || connection)) {
    thread = known('ThreadId', identityNamespace(contract, 'thread'), stableStringify({ session_id: event.session_id, connection_id: connection, native_thread_id: nativeThread }));
  } else {
    thread = unknown('ThreadId', identityNamespace(contract, 'thread'), needsConnection && !connection ? 'connection identity is missing; cross-connection join is unsafe' : 'native thread identity is missing');
  }
  const turnValue = event.correlation?.turn_id;
  const turn = typeof turnValue === 'string' && turnValue && thread.known !== false
    ? known('TurnId', identityNamespace(contract, 'turn'), stableStringify({ thread: thread.value, turn_id: turnValue }))
    : unknown('TurnId', identityNamespace(contract, 'turn'), typeof turnValue === 'string' && turnValue ? 'thread identity is unresolved' : 'turn identity is missing');
  let connectionTyped = null;
  if (connection) connectionTyped = known('ConnectionId', identityNamespace(contract, 'connection'), stableStringify({ session_id: event.session_id, connection_id: connection }));
  const op = operation || null;
  return {
    session_id: session, source_type: contract.source_type, adapter_version: contract.adapter_version,
    connection_id: connectionTyped, thread_id: thread, turn_id: turn,
    operation_id: op
  };
}
function targetScope(contract, raw) {
  const syntheticEvent = {
    session_id: raw.session_id,
    native_session_id: raw.native_session_id || null,
    metadata: raw.connection_id ? { connection_id: raw.connection_id } : {},
    correlation: { turn_id: raw.turn_id || null }
  };
  return makeScope(contract, syntheticEvent, raw.operation_id || null);
}

module.exports = { known, unknown, field, correlationId, connectionId, identityNamespace, makeOperationKey, makeScope, targetScope };
