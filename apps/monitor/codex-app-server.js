'use strict';

const crypto = require('node:crypto');
const { captureDetails } = require('./capture');

const SOURCE = 'codex_app_server';
const MAX_MESSAGE_BYTES = 1024 * 1024;
const MAX_PARTS = 64;
const MAX_PENDING_RPC_REQUESTS = 1024;

function idKey(id) {
  if (typeof id === 'string') return `s:${id}`;
  if (typeof id === 'number' && Number.isSafeInteger(id)) return `n:${id}`;
  return null;
}

function stringOrNull(value, max = 256) {
  return typeof value === 'string' && value.length > 0 && value.length <= max ? value : null;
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

function mapAppServerMessage(message, context, direction = 'client_to_server') {
  if (!message || typeof message !== 'object' || Array.isArray(message)) return [];
  const result = [];
  const method = typeof message.method === 'string' ? message.method : null;
  const params = message.params && typeof message.params === 'object' && !Array.isArray(message.params) ? message.params : {};
  const responseId = idKey(message.id);
  const emit = (eventType, { threadId = context.nativeSessionId, turnId = null, item = null, details = null, status = 'UNKNOWN', occurredAt = null, nativeEventId = null } = {}) => {
    const itemType = normalizeItemType(item?.type);
    const itemId = stringOrNull(item?.id);
    const callId = stringOrNull(item?.callId) || itemId;
    const input = { type: method, params, item: item || undefined };
    const event = {
      schema_version: '0.2.0', event_id: crypto.randomUUID(), session_id: context.sessionId,
      native_session_id: stringOrNull(threadId), sequence_number: 0,
      occurred_at: Number.isFinite(occurredAt) ? new Date(occurredAt).toISOString() : null,
      observed_at: new Date().toISOString(), agent: { type: 'codex', version: context.agentVersion || null },
      source: { type: SOURCE, native_event_id: nativeEventId || (method ? `${method}:${stringOrNull(threadId) || 'unbound'}:${stringOrNull(params.turnId) || 'no-turn'}:${itemId || 'no-item'}` : null), adapter_version: '0.1.0' },
      event_type: eventType,
      correlation: { turn_id: stringOrNull(turnId), tool_call_id: callId, item_id: itemId, parent_event_id: null },
      payload: { ...(itemType ? { item_type: itemType } : {}), ...(eventType.startsWith('TOOL_') ? { tool_name: 'command_execution' } : {}) },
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
      const promptMessage = { ...message, params: { ...params, input: inputItems } };
      const event = {
        schema_version: '0.2.0', event_id: crypto.randomUUID(), session_id: context.sessionId,
        native_session_id: context.nativeSessionId, sequence_number: 0, occurred_at: null, observed_at: new Date().toISOString(),
        agent: { type: 'codex', version: context.agentVersion || null },
        source: { type: SOURCE, native_event_id: `request:${responseId}`, adapter_version: '0.1.0' },
        event_type: 'USER_PROMPT', correlation: { turn_id: stringOrNull(params.parentTurnId), tool_call_id: null, item_id: null, parent_event_id: null },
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
      if (last && typeof decision === 'string') last.metadata.approval_decision = ['accept', 'decline', 'cancel'].includes(decision) ? decision : 'other';
    }
  }

  if (method === 'thread/started') {
    const nativeId = stringOrNull(params.thread?.id);
    if (nativeId) context.nativeSessionId = nativeId;
    emit('NATIVE_SESSION_STARTED', { threadId: nativeId, nativeEventId: `notification:${method}:${nativeId || 'unbound'}` });
  } else if (method === 'turn/started') {
    const turn = params.turn && typeof params.turn === 'object' ? params.turn : {};
    const threadId = stringOrNull(params.threadId) || context.latestTurnInput?.threadId || context.nativeSessionId;
    emit('TURN_STARTED', { threadId, turnId: stringOrNull(turn.id), status: 'RUNNING', occurredAt: Number.isFinite(turn.startedAtMs) ? turn.startedAtMs : null, nativeEventId: `notification:${method}:${threadId || 'unbound'}:${stringOrNull(turn.id) || 'unbound'}` });
  } else if (method === 'turn/completed') {
    const turn = params.turn && typeof params.turn === 'object' ? params.turn : {};
    const state = turn.status === 'completed' ? 'COMPLETED' : turn.status === 'failed' || turn.status === 'interrupted' ? 'FAILED' : 'UNKNOWN';
    emit(turn.status === 'completed' ? 'TURN_COMPLETED' : 'TURN_FAILED', { threadId: stringOrNull(params.threadId), turnId: stringOrNull(turn.id), status: state, occurredAt: Number.isFinite(turn.completedAtMs) ? turn.completedAtMs : null, nativeEventId: `notification:${method}:${stringOrNull(params.threadId) || 'unbound'}:${stringOrNull(turn.id) || 'unbound'}` });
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
    rememberPending(context.pendingServerRequests, responseId, { threadId, turnId, itemId, connectionId: context.connectionId }, context, direction);
    emit('APPROVAL_REQUESTED', { threadId, turnId, item: { id: itemId, type: 'commandExecution' }, status: 'PENDING', nativeEventId: `server-request:${responseId || 'unknown'}` });
  }
  return result;
}

class WebSocketObserver {
  constructor({ direction, onMessage, onGap = () => {}, maxMessageBytes = MAX_MESSAGE_BYTES }) {
    this.direction = direction;
    this.onMessage = onMessage;
    this.onGap = onGap;
    this.maxMessageBytes = maxMessageBytes;
    this.buffer = Buffer.alloc(0);
    this.fragments = [];
    this.fragmentBytes = 0;
    this.fragmentOpcode = null;
    this.droppingContinuation = false;
    this.lossReported = false;
    this.skipFrameBytes = 0;
    this.handshakeBuffer = Buffer.alloc(0);
    this.handshakeComplete = false;
  }

  gap(reason) {
    if (this.lossReported) return;
    this.lossReported = true;
    this.onGap({ direction: this.direction, reason });
  }

  push(chunk) {
    let input = Buffer.from(chunk);
    const parseChunkBytes = Math.max(1, Math.min(64 * 1024, this.maxMessageBytes));
    if (input.length > parseChunkBytes) {
      for (let offset = 0; offset < input.length; offset += parseChunkBytes) this.push(input.subarray(offset, Math.min(input.length, offset + parseChunkBytes)));
      return;
    }
    if (!this.handshakeComplete) {
      if (this.handshakeBuffer.length + input.length > 16 * 1024) {
        this.gap('websocket_handshake_exceeds_limit'); this.handshakeBuffer = Buffer.alloc(0); return;
      }
      const joined = Buffer.concat([this.handshakeBuffer, input]);
      const end = joined.indexOf('\r\n\r\n');
      if (end < 0) { this.handshakeBuffer = joined; return; }
      const header = joined.subarray(0, end).toString('latin1');
      const validHandshake = this.direction === 'client_to_server' ? /^GET\s+\S+\s+HTTP\/1\.[01](?:\r\n|$)/.test(header) : /^HTTP\/1\.[01]\s+101\b/.test(header);
      if (!validHandshake) this.gap('websocket_handshake_invalid');
      this.handshakeComplete = true;
      this.handshakeBuffer = Buffer.alloc(0);
      input = joined.subarray(end + 4);
      if (!input.length || !validHandshake) return;
    }
    if (this.skipFrameBytes) {
      const skip = Math.min(this.skipFrameBytes, input.length);
      this.skipFrameBytes -= skip;
      input = input.subarray(skip);
      if (!input.length) return;
    }
    if (this.buffer.length + input.length > this.maxMessageBytes + 14) {
      this.gap('websocket_observation_buffer_limit');
      this.buffer = Buffer.alloc(0);
      this.fragments = [];
      this.fragmentBytes = 0;
      this.fragmentOpcode = null;
      this.droppingContinuation = true;
      return;
    }
    this.buffer = Buffer.concat([this.buffer, input]);
    while (this.buffer.length >= 2) {
      const first = this.buffer[0], second = this.buffer[1];
      const fin = (first & 0x80) !== 0, opcode = first & 0x0f, masked = (second & 0x80) !== 0;
      let length = second & 0x7f, header = 2;
      if (length === 126) { if (this.buffer.length < 4) return; length = this.buffer.readUInt16BE(2); header = 4; }
      else if (length === 127) {
        if (this.buffer.length < 10) return;
        const big = this.buffer.readBigUInt64BE(2);
        if (big > BigInt(Number.MAX_SAFE_INTEGER)) { this.gap('websocket_frame_length_unsupported'); this.buffer = Buffer.alloc(0); return; }
        length = Number(big); header = 10;
      }
      const maskBytes = masked ? 4 : 0;
      header += maskBytes;
      if (length > this.maxMessageBytes || header + length > this.maxMessageBytes + 14) {
        this.gap('websocket_frame_exceeds_observation_limit');
        const bodyOffset = Math.min(this.buffer.length, header);
        const alreadyPresent = Math.min(length, this.buffer.length - bodyOffset);
        this.skipFrameBytes = length - alreadyPresent;
        this.buffer = this.buffer.subarray(bodyOffset + alreadyPresent);
        this.fragments = [];
        this.fragmentBytes = 0;
        this.fragmentOpcode = null;
        this.droppingContinuation = opcode === 1 || opcode === 0 ? !fin : false;
        continue;
      }
      if (this.buffer.length < header + length) return;
      const mask = masked ? this.buffer.subarray(header - 4, header) : null;
      const payload = Buffer.from(this.buffer.subarray(header, header + length));
      this.buffer = this.buffer.subarray(header + length);
      if (masked && payload.length) for (let index = 0; index < payload.length; index++) payload[index] ^= mask[index & 3];
      if (opcode >= 8) continue;
      if (opcode === 1 || opcode === 2) {
        this.fragments = []; this.fragmentBytes = 0; this.fragmentOpcode = opcode;
        this.droppingContinuation = false;
      } else if (opcode === 0) {
        if (this.droppingContinuation) { if (fin) this.droppingContinuation = false; continue; }
        if (this.fragmentOpcode === null) { this.gap('websocket_unexpected_continuation'); continue; }
      } else continue;
      if (this.fragmentOpcode === 1) {
        if (this.fragmentBytes + payload.length > this.maxMessageBytes || this.fragments.length >= MAX_PARTS) {
          this.gap('websocket_message_exceeds_observation_limit'); this.fragments = []; this.fragmentBytes = 0; this.fragmentOpcode = null; this.droppingContinuation = !fin; continue;
        }
        this.fragments.push(payload); this.fragmentBytes += payload.length;
      }
      if (fin) {
        if (this.fragmentOpcode === 1) {
          try {
            const message = JSON.parse(Buffer.concat(this.fragments, this.fragmentBytes).toString('utf8'));
            this.onMessage(message, this.direction);
          } catch { this.gap('websocket_json_message_invalid'); }
        }
        this.fragments = []; this.fragmentBytes = 0; this.fragmentOpcode = null;
      }
    }
  }
}

class CodexAppServerAdapter {
  constructor(context, onEvent, onGap = () => {}) {
    this.context = { ...context, onGap, pendingClientRequests: new Map(), pendingServerRequests: new Map(), nativeSessionId: null, latestTurnInput: null };
    this.onEvent = onEvent;
    this.onGap = onGap;
    this.client = new WebSocketObserver({ direction: 'client_to_server', onMessage: (message, direction) => this.consume(message, direction), onGap });
    this.server = new WebSocketObserver({ direction: 'server_to_client', onMessage: (message, direction) => this.consume(message, direction), onGap });
  }

  push(direction, chunk) {
    (direction === 'client_to_server' ? this.client : this.server).push(chunk);
  }

  consume(message, direction = 'client_to_server') {
    try { for (const event of mapAppServerMessage(message, this.context, direction)) this.onEvent(event); }
    catch { this.onGap({ direction: 'unknown', reason: 'app_server_observer_mapping_failed' }); }
  }
}

module.exports = { SOURCE, MAX_MESSAGE_BYTES, MAX_PENDING_RPC_REQUESTS, WebSocketObserver, CodexAppServerAdapter, mapAppServerMessage, normalizeItemType };
