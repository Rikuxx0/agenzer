'use strict';

/**
 * Converts observed Codex App Server RPC messages into AgenZer Event records.
 * The supplied context owns request correlation and native Thread identity;
 * message detail remains subject to the existing capture/redaction policy.
 */
const crypto = require('node:crypto');
const { captureDetails, redact } = require('./capture');
const { mapNativeTurnStatus } = require('../../packages/analysis-core/turn-outcome');

const SOURCE = 'codex_app_server';
const MAX_PENDING_RPC_REQUESTS = 1024;

/**
 * Converts one native RPC observation into AgenZer events while retaining the
 * request/thread state required to correlate later protocol messages. Native
 * thread IDs remain distinct; matching prompt text is not a correlation key.
 */
// --- RPC identifiers and normalized item vocabulary ---
function idKey(id) {
  if (typeof id === 'string') return `s:${id}`;
  if (typeof id === 'number' && Number.isSafeInteger(id)) return `n:${id}`;
  return null;
}

function stringOrNull(value, max = 256) {
  return typeof value === 'string' && value.length > 0 && value.length <= max ? value : null;
}

function protocolTimestampSecondsToMs(value) {
  if (!Number.isSafeInteger(value)) return null;
  const milliseconds = value * 1000;
  return Number.isFinite(milliseconds) && Math.abs(milliseconds) <= 8.64e15 ? milliseconds : null;
}

function normalizeItemType(type) {
  if (type === 'commandExecution') return 'command_execution';
  if (type === 'agentMessage') return 'agent_message';
  if (type === 'mcpToolCall') return 'mcp_tool_call';
  return typeof type === 'string' ? type.replace(/[A-Z]/g, value => `_${value.toLowerCase()}`).slice(0, 64) : null;
}

function rememberPending(map, id, value, context, direction) {
  if (!id) return false;
  if (!map.has(id) && map.size >= MAX_PENDING_RPC_REQUESTS) {
    context.onGap?.({ direction, reason: 'app_server_rpc_tracking_limit' });
    return false;
  }
  map.set(id, value);
  return true;
}

// --- Pending request correlation and Event Schema mapping ---
function mapAppServerMessage(message, context, direction = 'client_to_server') {
  if (!message || typeof message !== 'object' || Array.isArray(message)) return [];
  const result = [];
  const method = typeof message.method === 'string' ? message.method : null;
  const params = message.params && typeof message.params === 'object' && !Array.isArray(message.params) ? message.params : {};
  const responseId = idKey(message.id);
  const emit = (eventType, { threadId = context.nativeSessionId, turnId = null, item = null, details = null, status = 'UNKNOWN', occurredAt = null, nativeEventId = null, payload = null } = {}) => {
    const itemType = normalizeItemType(item?.type);
    const itemId = stringOrNull(item?.id);
    const callId = eventType.startsWith('TOOL_')
      ? stringOrNull(item?.callId) || (itemType === 'command_execution' ? itemId : null)
      : null;
    const input = { type: method, params, item: item || undefined };
    const event = {
      schema_version: '0.2.0', event_id: crypto.randomUUID(), session_id: context.sessionId,
      native_session_id: stringOrNull(threadId), sequence_number: 0,
      occurred_at: Number.isFinite(occurredAt) ? new Date(occurredAt).toISOString() : null,
      observed_at: new Date().toISOString(), agent: { type: 'codex', version: context.agentVersion || null },
      source: { type: SOURCE, native_event_id: nativeEventId || (method ? `${method}:${stringOrNull(threadId) || 'unbound'}:${stringOrNull(params.turnId) || 'no-turn'}:${itemId || 'no-item'}` : null), adapter_version: '0.3.0' },
      event_type: eventType,
      correlation: { turn_id: stringOrNull(turnId), tool_call_id: callId, item_id: itemId, parent_event_id: null },
      payload: { ...(itemType ? { item_type: itemType } : {}), ...(eventType.startsWith('TOOL_') ? { tool_name: 'command_execution' } : {}), ...(payload || {}) },
      execution_status: status, authorization_status: 'UNKNOWN', observation_status: 'OBSERVED',
      data_capture: { mode: context.captureMode === 'detailed' ? 'detailed' : 'metadata', redacted: false, truncated: false },
      metadata: { collector: 'app_server_websocket_bridge', ...(context.connectionId ? { connection_id: context.connectionId } : {}) }
    };
    if (details) {
      const selectedItem = { ...(item || {}) };
      if (eventType === 'TOOL_STARTED' && typeof item?.command === 'string') selectedItem.command = item.command;
      if (eventType === 'TOOL_COMPLETED' && typeof item?.aggregatedOutput === 'string') selectedItem.aggregated_output = item.aggregatedOutput;
      if (eventType === 'TOOL_COMPLETED' && typeof item?.exitCode === 'number') selectedItem.exit_code = item.exitCode;
      if (eventType === 'AGENT_RESPONSE' && typeof item?.text === 'string') selectedItem.agent_message = item.text;
      input.item = selectedItem;
    }
    result.push(captureDetails(event, SOURCE, input, context.captureMode || 'metadata'));
  };

  if (direction === 'client_to_server' && message.id !== undefined && message.method && responseId) {
    rememberPending(context.pendingClientRequests, responseId, { method: message.method }, context, direction);
    if ((method === 'turn/start' || method === 'turn/steer') && stringOrNull(params.threadId)) {
      const inputItems = Array.isArray(params.input) ? params.input : [];
      context.nativeSessionId = stringOrNull(params.threadId);
      context.latestTurnInput = { threadId: context.nativeSessionId };
      if (!context.foregroundThreads) context.foregroundThreads = new Set();
      if ((method === 'turn/start' && !stringOrNull(params.parentTurnId)) || method === 'turn/steer') context.foregroundThreads.add(context.nativeSessionId);
      const promptMessage = { ...message, params: { ...params, input: inputItems } };
      const event = {
        schema_version: '0.2.0', event_id: crypto.randomUUID(), session_id: context.sessionId,
        native_session_id: context.nativeSessionId, sequence_number: 0, occurred_at: null, observed_at: new Date().toISOString(),
        agent: { type: 'codex', version: context.agentVersion || null },
        source: { type: SOURCE, native_event_id: `request:${responseId}`, adapter_version: '0.3.0' },
        event_type: 'USER_PROMPT', correlation: { turn_id: stringOrNull(params.expectedTurnId) || stringOrNull(params.parentTurnId), tool_call_id: null, item_id: null, parent_event_id: null },
        payload: {}, execution_status: 'UNKNOWN', authorization_status: 'UNKNOWN', observation_status: 'OBSERVED',
        data_capture: { mode: context.captureMode === 'detailed' ? 'detailed' : 'metadata', redacted: false, truncated: false },
        metadata: { collector: 'app_server_websocket_bridge', ...(context.connectionId ? { connection_id: context.connectionId } : {}) }
      };
      result.push(captureDetails(event, SOURCE, promptMessage, context.captureMode || 'metadata'));
    }
  } else if (message.id !== undefined && responseId && direction === 'server_to_client') {
    const request = context.pendingClientRequests.get(responseId);
    if (request) {
      context.pendingClientRequests.delete(responseId);
      if (request.method === 'thread/start' || request.method === 'thread/resume') {
        const nativeId = stringOrNull(message.result?.thread?.id);
        if (nativeId) context.nativeSessionId = nativeId;
      }
    }
  } else if (message.id !== undefined && responseId && direction === 'client_to_server') {
    const serverRequest = context.pendingServerRequests.get(responseId);
    if (serverRequest) {
      context.pendingServerRequests.delete(responseId);
      const decision = message.result && typeof message.result === 'object' ? message.result.decision : null;
      emit('APPROVAL_RESPONSE', { threadId: serverRequest.threadId, turnId: serverRequest.turnId, item: { id: serverRequest.itemId, type: 'commandExecution' }, status: message.error ? 'FAILED' : 'OBSERVED', nativeEventId: `response:${responseId}` });
      const last = result.at(-1);
      if (last) {
        last.metadata.rpc_request_id = responseId;
        last.metadata.thread_id = serverRequest.threadId;
        last.metadata.approval_kind = serverRequest.kind;
        if (serverRequest.approvalId) last.metadata.approval_id = serverRequest.approvalId;
        if (typeof decision === 'string') last.metadata.approval_decision = ['accept', 'acceptForSession', 'decline', 'cancel'].includes(decision) ? decision : 'other';
      }
    }
  }

  if (method === 'thread/started') {
    const nativeId = stringOrNull(params.thread?.id);
    if (nativeId) context.nativeSessionId = nativeId;
    emit('NATIVE_SESSION_STARTED', { threadId: nativeId, nativeEventId: `notification:${method}:${nativeId || 'unbound'}` });
  } else if (method === 'turn/started') {
    const turn = params.turn && typeof params.turn === 'object' ? params.turn : {};
    const threadId = stringOrNull(params.threadId) || context.latestTurnInput?.threadId || context.nativeSessionId;
    emit('TURN_STARTED', { threadId, turnId: stringOrNull(turn.id), status: 'RUNNING', occurredAt: protocolTimestampSecondsToMs(turn.startedAt), nativeEventId: `notification:${method}:${threadId || 'unbound'}:${stringOrNull(turn.id) || 'unbound'}` });
    const last = result.at(-1);
    const rootTurnId = stringOrNull(turn.rootTurnId);
    if (last) last.metadata.user_initiated_turn = Boolean(threadId && context.foregroundThreads?.has(threadId) && (!rootTurnId || rootTurnId === stringOrNull(turn.id)));
  } else if (method === 'turn/completed') {
    const turnValue = params.turn;
    const turnValid = Boolean(turnValue && typeof turnValue === 'object' && !Array.isArray(turnValue));
    const turn = turnValid ? turnValue : {};
    const statusPresent = turnValid && Object.hasOwn(turn, 'status');
    const mapped = mapNativeTurnStatus(turn.status, { present: statusPresent, malformedTurn: !turnValid });
    const requiredFieldsValid = typeof params.threadId === 'string' && params.threadId.length > 0 &&
      typeof turn.id === 'string' && turn.id.length > 0 && Array.isArray(turn.items) && statusPresent && typeof turn.status === 'string';
    const messageState = requiredFieldsValid ? 'VALID' : 'MALFORMED_REQUIRED_FIELDS';
    const eventType = requiredFieldsValid ? mapped.event_type : 'TURN_STATUS_UNKNOWN';
    const executionStatus = requiredFieldsValid ? mapped.execution_status : 'UNKNOWN';
    emit(eventType, {
      threadId: stringOrNull(params.threadId), turnId: stringOrNull(turn.id), status: executionStatus,
      occurredAt: protocolTimestampSecondsToMs(turn.completedAt),
      nativeEventId: `notification:${method}:${stringOrNull(params.threadId) || 'unbound'}:${stringOrNull(turn.id) || 'unbound'}`,
      payload: {
        native_turn_status: typeof mapped.native_turn_status === 'string' ? redact(mapped.native_turn_status) : mapped.native_turn_status,
        native_turn_status_state: mapped.native_turn_status_state,
        native_turn_message_state: messageState,
        ...(mapped.native_turn_status_type ? { native_turn_status_type: mapped.native_turn_status_type } : {})
      }
    });
  } else if (method === 'item/started' || method === 'item/completed' || method === 'item/failed') {
    const item = params.item && typeof params.item === 'object' ? params.item : {};
    const threadId = stringOrNull(params.threadId), turnId = stringOrNull(params.turnId);
    const itemType = normalizeItemType(item.type);
    const completedAt = Number.isFinite(params.completedAtMs) ? params.completedAtMs : Number.isFinite(params.startedAtMs) ? params.startedAtMs : null;
    if (itemType === 'command_execution') {
      const completed = method !== 'item/started';
      const failed = method === 'item/failed' || (completed && item.status === 'failed') || (completed && typeof item.exitCode === 'number' && item.exitCode !== 0);
      emit(failed ? 'TOOL_FAILED' : completed ? 'TOOL_COMPLETED' : 'TOOL_STARTED', {
        threadId, turnId, item,
        details: completed ? { output: typeof item.aggregatedOutput === 'string' ? item.aggregatedOutput : '', ...(typeof item.exitCode === 'number' ? { exit_code: item.exitCode } : {}) } : { command: item.command },
        status: failed ? 'FAILED' : completed ? 'COMPLETED' : 'RUNNING', occurredAt: completedAt,
        nativeEventId: `notification:${method}:${threadId || 'unbound'}:${turnId || 'unbound'}:${stringOrNull(item.id) || 'unbound'}`
      });
    } else if (itemType === 'agent_message') {
      if (method === 'item/completed' && typeof item.text === 'string' && item.text.length > 0) {
        emit('AGENT_RESPONSE', { threadId, turnId, item, details: { agent_message: item.text }, status: 'COMPLETED', occurredAt: completedAt, nativeEventId: `notification:${method}:${threadId || 'unbound'}:${turnId || 'unbound'}:${stringOrNull(item.id) || 'unbound'}` });
      } else {
        emit('ITEM_EVENT', { threadId, turnId, item, status: method === 'item/started' ? 'RUNNING' : 'COMPLETED', occurredAt: completedAt, nativeEventId: `notification:${method}:${threadId || 'unbound'}:${turnId || 'unbound'}:${stringOrNull(item.id) || 'unbound'}` });
      }
    } else {
      emit('ITEM_EVENT', { threadId, turnId, item, status: method === 'item/started' ? 'RUNNING' : 'COMPLETED', occurredAt: completedAt, nativeEventId: `notification:${method}:${threadId || 'unbound'}:${turnId || 'unbound'}:${stringOrNull(item.id) || 'unbound'}` });
    }
  } else if (method && /requestApproval|approvalRequest/i.test(method) && message.id !== undefined) {
    const threadId = stringOrNull(params.threadId), turnId = stringOrNull(params.turnId), itemId = stringOrNull(params.itemId);
    const approval = {
      threadId, turnId, itemId, connectionId: context.connectionId,
      kind: stringOrNull(params.kind) || 'command',
      approvalId: stringOrNull(params.approvalId)
    };
    rememberPending(context.pendingServerRequests, responseId, approval, context, direction);
    emit('APPROVAL_REQUESTED', { threadId, turnId, item: { id: itemId, type: 'commandExecution' }, status: 'PENDING', nativeEventId: `server-request:${responseId || 'unknown'}` });
    const last = result.at(-1);
    if (last) {
      last.metadata.rpc_request_id = responseId;
      last.metadata.thread_id = threadId;
      last.metadata.approval_kind = approval.kind;
      if (approval.approvalId) last.metadata.approval_id = approval.approvalId;
    }
  }
  return result;
}

module.exports = { SOURCE, MAX_PENDING_RPC_REQUESTS, mapAppServerMessage, normalizeItemType };
