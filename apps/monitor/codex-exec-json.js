'use strict';

const crypto = require('node:crypto');
const { MAX_EVENT_BYTES, SESSION_ID } = require('./storage');

function normalizeExecEvent(input, context) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || typeof input.type !== 'string') return null;
  if (!SESSION_ID.test(context.sessionId || '')) throw new Error('invalid AgenZer session id');
  const item = input.item && typeof input.item === 'object' && !Array.isArray(input.item) ? input.item : {};
  const itemType = typeof item.type === 'string' ? item.type : null;
  let eventType = 'UNKNOWN';
  if (input.type === 'thread.started') eventType = 'SESSION_STARTED';
  else if (input.type === 'turn.started') eventType = 'TURN_STARTED';
  else if (input.type === 'turn.completed') eventType = 'TURN_COMPLETED';
  else if (input.type === 'item.started' && itemType === 'command_execution') eventType = 'TOOL_STARTED';
  else if (input.type === 'item.completed' && itemType === 'command_execution') eventType = 'TOOL_COMPLETED';
  else if (input.type === 'item.failed' && itemType === 'command_execution') eventType = 'TOOL_FAILED';
  else if (input.type === 'item.completed' && itemType === 'agent_message') eventType = 'AGENT_RESPONSE';
  else if (input.type.startsWith('item.')) eventType = 'ITEM_EVENT';

  const nativeSessionId = typeof input.thread_id === 'string' ? input.thread_id : context.nativeSessionId || null;
  const turnId = typeof input.turn_id === 'string' ? input.turn_id : null;
  const itemId = typeof item.id === 'string' ? item.id : null;
  const toolCallId = typeof item.call_id === 'string' ? item.call_id : null;
  const toolName = typeof item.name === 'string' ? item.name.slice(0, 256) : null;
  const payload = { stream_event_type: input.type };
  if (itemType) payload.item_type = itemType;
  if (typeof item.status === 'string') payload.item_status = item.status.slice(0, 64);
  if (toolName) payload.tool_name = toolName;
  const occurredAt = typeof input.timestamp === 'string' && Number.isFinite(Date.parse(input.timestamp)) ? new Date(input.timestamp).toISOString() : null;

  return {
    schema_version: '0.2.0', event_id: crypto.randomUUID(), session_id: context.sessionId,
    native_session_id: nativeSessionId, sequence_number: 0, occurred_at: occurredAt,
    observed_at: new Date().toISOString(),
    agent: { type: 'codex', version: context.agentVersion || null },
    source: { type: 'codex_exec_json', native_event_id: null, adapter_version: '0.1.0' },
    event_type: eventType,
    correlation: { turn_id: turnId, tool_call_id: toolCallId, item_id: itemId, parent_event_id: null },
    payload, execution_status: 'UNKNOWN', authorization_status: 'UNKNOWN',
    observation_status: 'OBSERVED',
    data_capture: { mode: 'metadata', redacted: false, truncated: false },
    metadata: { collector: 'stdout_jsonl' }
  };
}

class CodexJsonStreamAdapter {
  constructor(context, onEvent) {
    this.context = context;
    this.onEvent = onEvent;
    this.buffer = Buffer.alloc(0);
    this.droppingOversize = false;
    this.invalidLines = 0;
    this.droppedLines = 0;
  }

  push(chunk) {
    let data = Buffer.from(chunk);
    if (this.droppingOversize) {
      const newline = data.indexOf(0x0a);
      if (newline < 0) return;
      this.droppingOversize = false;
      data = data.subarray(newline + 1);
    }
    this.buffer = Buffer.concat([this.buffer, data]);
    if (this.buffer.length > MAX_EVENT_BYTES && this.buffer.indexOf(0x0a) < 0) {
      this.buffer = Buffer.alloc(0); this.droppingOversize = true; this.droppedLines++; return;
    }
    let newline;
    while ((newline = this.buffer.indexOf(0x0a)) >= 0) {
      const line = this.buffer.subarray(0, newline);
      this.buffer = this.buffer.subarray(newline + 1);
      if (line.length > MAX_EVENT_BYTES) { this.droppedLines++; continue; }
      this.parseLine(line);
    }
    if (this.buffer.length > MAX_EVENT_BYTES) { this.buffer = Buffer.alloc(0); this.droppingOversize = true; this.droppedLines++; }
  }

  end() {
    if (this.buffer.length && this.buffer.length <= MAX_EVENT_BYTES) this.parseLine(this.buffer);
    else if (this.buffer.length) this.droppedLines++;
    this.buffer = Buffer.alloc(0);
  }

  parseLine(line) {
    if (!line.length) return;
    try {
      const input = JSON.parse(line.toString('utf8'));
      const nativeId = typeof input.thread_id === 'string' ? input.thread_id : this.context.nativeSessionId;
      const event = normalizeExecEvent(input, { ...this.context, nativeSessionId: nativeId });
      if (event) { this.context.nativeSessionId = nativeId; this.onEvent(event); }
    } catch { this.invalidLines++; }
  }
}

module.exports = { normalizeExecEvent, CodexJsonStreamAdapter };
