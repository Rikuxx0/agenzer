#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { appendSessionEvent, SESSION_ID, MAX_EVENT_BYTES } = require('./storage');
const { captureDetails } = require('./capture');

const ALLOWED = new Set(['SessionStart', 'SessionEnd', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PermissionRequest']);
const STORE = path.resolve(process.env.AGENZER_DATA_DIR || path.join(os.homedir(), '.local', 'share', 'agenzer', 'sessions'));

function normalizeHookInput(input, agenzerSessionId, observedAt = new Date().toISOString(), captureMode = 'metadata') {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('hook input must be a JSON object');
  if (!SESSION_ID.test(agenzerSessionId || '')) throw new Error('AgenZer session context is missing');
  if (typeof input.session_id !== 'string' || input.session_id.length > 128) throw new Error('invalid Codex session id');
  if (!ALLOWED.has(input.hook_event_name)) throw new Error('unsupported Codex hook event');

  const names = {
    SessionStart: 'NATIVE_SESSION_STARTED', SessionEnd: 'NATIVE_SESSION_ENDED',
    UserPromptSubmit: 'USER_PROMPT', PreToolUse: 'TOOL_REQUESTED',
    PostToolUse: 'TOOL_COMPLETED', PermissionRequest: 'APPROVAL_REQUESTED'
  };
  const toolName = typeof input.tool_name === 'string' && input.tool_name.length <= 256 ? input.tool_name : null;
  const callId = typeof input.tool_use_id === 'string' && input.tool_use_id.length <= 256 ? input.tool_use_id : null;
  const turnId = typeof input.turn_id === 'string' && input.turn_id.length <= 256 ? input.turn_id : null;
  let payload = {};
  if (toolName) payload.tool_name = toolName;
  if (input.hook_event_name === 'UserPromptSubmit' && typeof input.prompt === 'string') {
    payload.prompt_bytes = Buffer.byteLength(input.prompt);
  }
  if (input.hook_event_name === 'SessionStart' && typeof input.source === 'string') payload.start_source = input.source;
  if (input.hook_event_name === 'SessionEnd' && typeof input.reason === 'string') payload.end_reason = input.reason;
  if (input.hook_event_name === 'PermissionRequest' && typeof input.permission_mode === 'string') payload.permission_mode = input.permission_mode;

  const event = {
    schema_version: '0.2.0', event_id: crypto.randomUUID(), session_id: agenzerSessionId,
    native_session_id: input.session_id, occurred_at: null, observed_at: observedAt,
    agent: { type: 'codex', version: process.env.AGENZER_AGENT_VERSION || null },
    source: { type: 'codex_hook', native_event_id: null, adapter_version: '0.1.0' },
    event_type: names[input.hook_event_name],
    correlation: { turn_id: turnId, tool_call_id: callId, parent_event_id: null },
    payload, execution_status: 'UNKNOWN', authorization_status: 'UNKNOWN',
    observation_status: 'OBSERVED',
    data_capture: { mode: 'metadata', redacted: false, truncated: false },
    metadata: { hook_event_name: input.hook_event_name }
  };
  if (input.hook_event_name === 'PreToolUse') event.execution_status = 'PROPOSED';
  if (input.hook_event_name === 'PostToolUse') event.execution_status = 'COMPLETED';
  if (input.hook_event_name === 'PermissionRequest') event.authorization_status = 'PENDING';
  return captureDetails(event, 'codex_hook', input, captureMode);
}

function readInput() {
  const chunks = []; let bytes = 0;
  return new Promise((resolve, reject) => {
    process.stdin.on('data', (chunk) => {
      bytes += chunk.length;
      if (bytes > MAX_EVENT_BYTES) { reject(new Error('hook input exceeds 1 MiB limit')); process.stdin.destroy(); return; }
      chunks.push(chunk);
    });
    process.stdin.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(new Error('hook input is not valid JSON')); }
    });
    process.stdin.on('error', reject);
  });
}

async function main() {
  const agenzerSessionId = process.env.AGENZER_SESSION_ID;
  // A shared Codex daemon may execute this hook without the launcher-specific context.
  // In that case remain a no-op so observation cannot disrupt the native agent.
  if (!SESSION_ID.test(agenzerSessionId || '')) {
    process.stdin.resume();
    await new Promise(resolve => process.stdin.once('end', resolve));
    return;
  }
  const input = await readInput();
  const mode = process.env.AGENZER_CAPTURE_MODE === 'detailed' ? 'detailed' : 'metadata';
  const event = normalizeHookInput(input, agenzerSessionId, new Date().toISOString(), mode);
  appendSessionEvent(STORE, agenzerSessionId, event);
}

if (require.main === module) main().catch((error) => {
  process.stderr.write(`agenzer hook adapter: ${error.message}\n`);
  process.exitCode = 1;
});

module.exports = { normalizeHookInput };
