'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { normalizeHookInput } = require('../apps/monitor/codex-hook');
const { CodexJsonStreamAdapter } = require('../apps/monitor/codex-exec-json');

const cli = path.resolve(__dirname, '../apps/cli/agenzer.js');

test('launcher inherits streams, forwards argv, records lifecycle, and preserves exit status', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agenzer-test-'));
  const bin = path.join(root, 'bin'); const store = path.join(root, 'data');
  fs.mkdirSync(bin);
  const fake = path.join(bin, 'codex');
  fs.writeFileSync(fake, '#!/bin/sh\nprintf "fake:%s\\n" "$1"\nexit 23\n', { mode: 0o700 });
  const result = spawnSync(process.execPath, [cli, 'run', 'codex', 'sentinel-arg'], {
    encoding: 'utf8', env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, AGENZER_DATA_DIR: store }
  });
  assert.equal(result.status, 23);
  assert.match(result.stdout, /fake:sentinel-arg/);
  const logs = fs.readdirSync(store).filter(x => x.endsWith('.jsonl'));
  assert.equal(logs.length, 1);
  const events = fs.readFileSync(path.join(store, logs[0]), 'utf8').trim().split('\n').map(JSON.parse);
  assert.deepEqual(events.map(e => e.event_type), ['SESSION_STARTED', 'MONITOR_STARTED', 'AGENT_PROCESS_STARTED', 'SESSION_FAILED', 'MONITOR_STOPPED']);
  assert.ok(events.every(e => e.session_id === logs[0].slice(0, -6)));
  assert.ok(events[0].payload.cwd);
  assert.equal(Object.hasOwn(events[0].payload, 'prompt'), false);
  fs.rmSync(root, { recursive: true, force: true });
});

test('malformed launcher invocation returns usage error', () => {
  const result = spawnSync(process.execPath, [cli, 'unknown'], { encoding: 'utf8' });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /Usage:/);
});

test('help flag prints usage', () => {
  const result = spawnSync(process.execPath, [cli, '--help'], { encoding: 'utf8' });
  assert.equal(result.status, 0);
  assert.match(result.stdout, /Usage:/);
});

test('hook adapter normalizes identifiers and drops sensitive prompt/tool payloads', () => {
  const normalized = normalizeHookInput({
    session_id: 'native-session', turn_id: 'turn-7', hook_event_name: 'PreToolUse',
    tool_name: 'Bash', tool_use_id: 'call-9', tool_input: { command: 'SECRET COMMAND' }
  }, '4b3b7e6a-2a53-4b1e-8b6e-75aab8d15a01', '2026-12-10T00:00:00.000Z');
  assert.equal(normalized.schema_version, '0.2.0');
  assert.equal(normalized.event_type, 'TOOL_REQUESTED');
  assert.equal(normalized.native_session_id, 'native-session');
  assert.equal(normalized.correlation.tool_call_id, 'call-9');
  assert.equal(normalized.payload.tool_name, 'Bash');
  assert.equal(JSON.stringify(normalized).includes('SECRET COMMAND'), false);
});

test('hook adapter refuses unsupported events and invalid AgenZer session ids', () => {
  assert.throws(() => normalizeHookInput({ session_id: 'native', hook_event_name: 'UnknownHook' }, '4b3b7e6a-2a53-4b1e-8b6e-75aab8d15a01'));
  assert.throws(() => normalizeHookInput({ session_id: 'native', hook_event_name: 'SessionStart' }, '../outside'));
});

test('hook handler stores synthetic input only in its correlated session log', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agenzer-hook-test-'));
  const session = '4b3b7e6a-2a53-4b1e-8b6e-75aab8d15a01';
  const input = { session_id: 'codex-thread-1', turn_id: 'turn-1', hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_use_id: 'call-1', tool_input: { command: 'PRIVATE INPUT' }, tool_response: 'PRIVATE OUTPUT' };
  const result = spawnSync(process.execPath, [path.resolve(__dirname, '../apps/monitor/codex-hook.js')], {
    input: JSON.stringify(input), encoding: 'utf8',
    env: { ...process.env, AGENZER_SESSION_ID: session, AGENZER_DATA_DIR: root, AGENZER_AGENT_VERSION: 'test-version' }
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '');
  const events = fs.readFileSync(path.join(root, `${session}.jsonl`), 'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(events.length, 1);
  assert.equal(events[0].native_session_id, 'codex-thread-1');
  assert.equal(events[0].source.native_event_id, null);
  assert.equal(events[0].correlation.tool_call_id, 'call-1');
  assert.equal(events[0].event_type, 'TOOL_COMPLETED');
  assert.equal(events[0].agent.version, 'test-version');
  assert.equal(events[0].execution_status, 'COMPLETED');
  assert.equal(JSON.stringify(events).includes('PRIVATE INPUT'), false);
  assert.equal(JSON.stringify(events).includes('PRIVATE OUTPUT'), false);
  fs.rmSync(root, { recursive: true, force: true });
});

test('hook handler is a non-blocking no-op without launcher session context', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agenzer-hook-noctx-'));
  const result = spawnSync(process.execPath, [path.resolve(__dirname, '../apps/monitor/codex-hook.js')], {
    input: JSON.stringify({ session_id: 'native', hook_event_name: 'SessionStart' }), encoding: 'utf8',
    env: { ...process.env, AGENZER_DATA_DIR: root }
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.readdirSync(root).length, 0);
  fs.rmSync(root, { recursive: true, force: true });
});

test('exec JSON stream normalizes tool lifecycle and correlates native item IDs without storing command data', () => {
  const session = '4b3b7e6a-2a53-4b1e-8b6e-75aab8d15a01';
  const events = [];
  const adapter = new CodexJsonStreamAdapter({ sessionId: session, agentVersion: '0.175.0' }, event => events.push(event));
  const lines = [
    { type: 'thread.started', thread_id: 'native-thread' },
    { type: 'item.started', item: { id: 'item-3', type: 'command_execution', command: 'SENSITIVE COMMAND', status: 'in_progress' } },
    { type: 'item.completed', item: { id: 'item-3', type: 'command_execution', command: 'SENSITIVE COMMAND', status: 'completed', output: 'SENSITIVE OUTPUT' } }
  ].map(x => `${JSON.stringify(x)}\n`).join('');
  const split = Math.floor(lines.length / 2);
  adapter.push(Buffer.from(lines.slice(0, split)));
  adapter.push(Buffer.from(lines.slice(split)));
  adapter.end();
  assert.deepEqual(events.map(e => e.event_type), ['SESSION_STARTED', 'TOOL_STARTED', 'TOOL_COMPLETED']);
  assert.ok(events.every(e => e.native_session_id === 'native-thread'));
  assert.equal(events[1].correlation.item_id, events[2].correlation.item_id);
  assert.equal(JSON.stringify(events).includes('SENSITIVE COMMAND'), false);
  assert.equal(JSON.stringify(events).includes('SENSITIVE OUTPUT'), false);
  assert.equal(events[2].execution_status, 'COMPLETED');
});

test('shared storage assigns unique ordered sequences to concurrent sources', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agenzer-storage-'));
  const session = '4b3b7e6a-2a53-4b1e-8b6e-75aab8d15a01';
  const storagePath = path.resolve(__dirname, '../apps/monitor/storage.js');
  const jobs = Array.from({ length: 6 }, (_, i) => new Promise((resolve, reject) => {
    const code = `const {appendSessionEvent}=require(${JSON.stringify(storagePath)}); appendSessionEvent(process.env.TEST_STORE, process.env.TEST_SESSION, {schema_version:"0.2.0",event_id:${JSON.stringify(`event-${i}`)},session_id:process.env.TEST_SESSION,agent:{type:"codex",version:null},source:{type:"test",native_event_id:null},event_type:"TEST",payload:{},execution_status:"UNKNOWN",authorization_status:"UNKNOWN",observation_status:"OBSERVED",metadata:{}})`;
    const child = spawn(process.execPath, ['-e', code], { env: { ...process.env, TEST_STORE: root, TEST_SESSION: session }, stdio: 'ignore' });
    child.once('error', reject); child.once('exit', code => code === 0 ? resolve() : reject(new Error(`storage child exited ${code}`)));
  }));
  await Promise.all(jobs);
  const written = fs.readFileSync(path.join(root, `${session}.jsonl`), 'utf8').trim().split('\n').map(JSON.parse);
  assert.deepEqual(written.map(e => e.sequence_number).sort((a, b) => a - b), [1, 2, 3, 4, 5, 6]);
  fs.rmSync(root, { recursive: true, force: true });
});
