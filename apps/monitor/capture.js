'use strict';

const MAX_DETAIL_BYTES = 64 * 1024;
const SECRET_KEY = /(authorization|api[_-]?key|token|secret|password|credential)/i;
const SECRET_VALUE = /\b(sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{20,}|AKIA[A-Z0-9]{16})\b/g;
const SECRET_ASSIGNMENT = /((?:api[_-]?key|access[_-]?token|refresh[_-]?token|password|secret|authorization)\s*[:=]\s*["']?)[^\s"'&,;]+/ig;

function redact(value) {
  if (typeof value === 'string') return value.replace(SECRET_VALUE, '[REDACTED]').replace(SECRET_ASSIGNMENT, '$1[REDACTED]');
  if (Array.isArray(value)) return value.map(redact);
  if (!value || typeof value !== 'object') return value;
  const result = {};
  for (const [key, entry] of Object.entries(value)) result[key] = SECRET_KEY.test(key) ? '[REDACTED]' : redact(entry);
  return result;
}

function bounded(value) {
  const safe = redact(value);
  let encoded = JSON.stringify(safe);
  let truncated = false;
  while (Buffer.byteLength(encoded) > MAX_DETAIL_BYTES) {
    truncated = true;
    if (typeof safe === 'string') return { value: safe.slice(0, MAX_DETAIL_BYTES / 2), truncated };
    if (safe && typeof safe === 'object') {
      const keys = Object.keys(safe);
      if (!keys.length) return { value: '[DETAIL OMITTED: SIZE LIMIT]', truncated };
      delete safe[keys[keys.length - 1]];
      safe._agenzer_truncated = true;
    } else return { value: '[DETAIL OMITTED: SIZE LIMIT]', truncated };
    encoded = JSON.stringify(safe);
  }
  return { value: safe, truncated };
}

function captureDetails(event, source, input, mode = 'metadata') {
  event.data_capture = { mode, redacted: false, truncated: false };
  event.metadata = event.metadata || {};
  if (mode !== 'detailed') {
    event.metadata.omitted_fields = ['prompt', 'tool_input', 'tool_response', 'command', 'output', 'content'];
    return event;
  }
  const details = {};
  if (source === 'codex_hook') {
    if (input.hook_event_name === 'UserPromptSubmit' && input.prompt !== undefined) details.prompt = input.prompt;
    if (input.hook_event_name === 'PreToolUse' && input.tool_input !== undefined) details.tool_input = input.tool_input;
    if (input.hook_event_name === 'PostToolUse' && input.tool_response !== undefined) details.tool_response = input.tool_response;
    if (input.hook_event_name === 'SessionEnd' && input.reason !== undefined) details.reason = input.reason;
  } else if (source === 'codex_exec_json') {
    const item = input.item && typeof input.item === 'object' ? input.item : {};
    for (const key of ['command', 'output', 'aggregated_output', 'text', 'content', 'exit_code']) if (item[key] !== undefined) details[key] = item[key];
    if (input.type === 'item.completed' && item.type === 'agent_message' && typeof item.text === 'string') details.agent_message = item.text;
  } else if (source === 'codex_app_server') {
    const params = input.params && typeof input.params === 'object' ? input.params : {};
    const item = input.item && typeof input.item === 'object' ? input.item : {};
    if (input.method === 'turn/start' || input.method === 'turn/steer' || input.type === 'turn/start' || input.type === 'turn/steer') {
      const inputs = Array.isArray(params.input) ? params.input : [];
      const text = inputs.filter(entry => entry && entry.type === 'text' && typeof entry.text === 'string').map(entry => entry.text).join('\n');
      if (text) details.prompt = text;
    }
    if (event.event_type === 'TOOL_STARTED' && typeof item.command === 'string') details.command = item.command;
    if (event.event_type === 'TOOL_COMPLETED' || event.event_type === 'TOOL_FAILED') {
      if (typeof item.aggregatedOutput === 'string') details.aggregated_output = item.aggregatedOutput;
      else if (typeof item.aggregated_output === 'string') details.aggregated_output = item.aggregated_output;
      else if (typeof item.output === 'string') details.output = item.output;
      if (typeof item.exitCode === 'number') details.exit_code = item.exitCode;
      else if (typeof item.exit_code === 'number') details.exit_code = item.exit_code;
    }
    if (event.event_type === 'APPROVAL_REQUESTED') {
      for (const key of ['kind', 'approvalId', 'reason', 'command', 'cwd', 'startedAtMs', 'commandActions']) {
        if (params[key] !== undefined) details[key] = params[key];
      }
    }
    if (event.event_type === 'AGENT_RESPONSE' && typeof item.text === 'string') details.agent_message = item.text;
  }
  const filtered = bounded(details);
  event.payload.details = filtered.value;
  event.data_capture = { mode: 'detailed', redacted: JSON.stringify(details) !== JSON.stringify(filtered.value), truncated: filtered.truncated };
  event.metadata.detail_fields = Object.keys(details);
  event.metadata.omitted_fields = [];
  return event;
}

module.exports = { MAX_DETAIL_BYTES, redact, captureDetails };
