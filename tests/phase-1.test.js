'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { normalizeHookInput } = require('../apps/monitor/codex-hook');
const { LocalEventBus } = require('../apps/monitor/event-bus');
const { SessionManager } = require('../apps/monitor/session-manager');
const { planSetup, applySetup, HOOKS } = require('../apps/cli/setup-codex');
const { appendSessionEvent, readSession, listSessions, deleteSession } = require('../apps/monitor/storage');
const { authorizeApiRequest, emit, endMonitor, drainMonitor, monitorWriters, MAX_MONITOR_QUEUE_EVENTS } = require('../apps/cli/agenzer');
const { correlateEvents, duplicateObservations } = require('../apps/monitor/correlation');
const { loadConfig, DEFAULTS } = require('../apps/cli/config');
const { normalizeExecEvent } = require('../apps/monitor/codex-exec-json');

const cli = path.resolve(__dirname, '../apps/cli/agenzer.js');
const sid = '4b3b7e6a-2a53-4b1e-8b6e-75aab8d15a01';

test('metadata capture omits content while detailed hook capture allowlists, bounds, and redacts', () => {
  const input = { session_id: 'native', turn_id: 'turn-1', hook_event_name: 'UserPromptSubmit', prompt: 'use sk-abcdefghijklmnop1234', tool_input: { api_key: 'dummy-secret' } };
  const metadata = normalizeHookInput(input, sid);
  assert.equal(metadata.data_capture.mode, 'metadata');
  assert.equal(Object.hasOwn(metadata.payload, 'details'), false);
  assert.equal(JSON.stringify(metadata).includes('sk-'), false);
  const detailed = normalizeHookInput(input, sid, new Date().toISOString(), 'detailed');
  assert.equal(detailed.data_capture.mode, 'detailed');
  assert.equal(detailed.data_capture.redacted, true);
  assert.match(detailed.payload.details.prompt, /\[REDACTED\]/);
  assert.deepEqual(detailed.payload.details.tool_input, undefined);
  assert.equal(JSON.stringify(detailed).includes('abcdefghijklmnop1234'), false);
});

test('Exec JSON detailed capture redacts assignments and marks truncation', () => {
  const event = normalizeExecEvent({ type: 'item.completed', item: { id: 'i-1', type: 'command_execution', command: 'api_key=dummy-secret', output: 'x'.repeat(70 * 1024) } }, { sessionId: sid, agentVersion: 'test', captureMode: 'detailed' });
  assert.equal(event.data_capture.mode, 'detailed');
  assert.equal(event.data_capture.redacted, true);
  assert.equal(event.data_capture.truncated, true);
  assert.equal(JSON.stringify(event).includes('dummy-secret'), false);
  assert.ok(Buffer.byteLength(JSON.stringify(event.payload.details)) <= 64 * 1024 + 32);
});

test('configuration uses safe defaults and rejects unsafe or unsupported settings', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agenzer-config-'));
  const file = path.join(root, 'config.json');
  assert.deepEqual(loadConfig({ AGENZER_CONFIG: path.join(root, 'missing.json') }), DEFAULTS);
  fs.writeFileSync(file, JSON.stringify({ config_version: '0.1.0', capture: { default_mode: 'detailed' } }));
  assert.equal(loadConfig({ AGENZER_CONFIG: file }).capture.default_mode, 'detailed');
  fs.writeFileSync(file, JSON.stringify({ config_version: '0.1.0', capture: { redaction_enabled: false } }));
  assert.throws(() => loadConfig({ AGENZER_CONFIG: file }), /redaction_enabled/);
  fs.rmSync(root, { recursive: true, force: true });
});

test('Codex hook setup dry run preserves existing hooks and apply is idempotent with a scoped backup', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agenzer-setup-'));
  const codexDir = path.join(root, '.codex'); fs.mkdirSync(codexDir);
  const file = path.join(codexDir, 'hooks.json');
  const original = { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'existing-command' }] }] }, other: { keep: true } };
  fs.writeFileSync(file, JSON.stringify(original));
  const dry = planSetup(root);
  assert.equal(dry.added.length, HOOKS.length);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), original);
  applySetup(dry);
  const installed = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(installed.other, { keep: true });
  assert.equal(installed.hooks.PreToolUse[0].hooks[0].command, 'existing-command');
  for (const name of HOOKS) assert.ok(installed.hooks[name].some(group => group.hooks?.some(hook => hook.type === 'command' && hook.command.includes('codex-hook.js'))));
  assert.equal(fs.readdirSync(codexDir).filter(name => name.includes('agenzer-backup-')).length, 1);
  const repeat = planSetup(root); assert.equal(repeat.added.length, 0);
  fs.rmSync(root, { recursive: true, force: true });
});

test('storage isolates sessions, skips corrupt lines, and deletes only validated AgenZer files', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agenzer-storage-api-'));
  const event = { event_id: 'e1', session_id: sid, sequence_number: 1, event_type: 'TEST', payload: {}, observed_at: new Date().toISOString() };
  appendSessionEvent(root, sid, event);
  fs.appendFileSync(path.join(root, `${sid}.jsonl`), '{bad json}\n');
  const session = readSession(root, sid);
  assert.equal(session.event_count, 1); assert.equal(session.invalid_lines, 1);
  assert.equal(listSessions(root).length, 1);
  assert.throws(() => readSession(root, '../../etc/passwd'));
  assert.equal(deleteSession(root, sid), true);
  assert.equal(readSession(root, sid), null);
  fs.rmSync(root, { recursive: true, force: true });
});

test('event bus can filter by session and does not let subscriber exceptions escape', () => {
  const bus = new LocalEventBus(); let received = 0;
  bus.subscribe(() => { throw new Error('subscriber'); });
  bus.subscribe(() => received++, { sessionId: sid });
  bus.publish({ session_id: 'other' }); bus.publish({ session_id: sid });
  assert.equal(received, 1); assert.equal(bus.published, 2); assert.equal(bus.subscriberErrors, 2);
});

test('session manager keeps launcher, frontend, monitor and native task states separate', () => {
  const manager = new SessionManager();
  const session = manager.create({ session_id: sid, capture_mode: 'metadata' });
  manager.update(sid, { launcher_state: 'RUNNING', monitor_state: 'ACTIVE' });
  assert.equal(session.frontend_state, 'ATTACHED');
  assert.equal(session.native_task_state, 'UNKNOWN');
  assert.equal(manager.get(sid).monitor_state, 'ACTIVE');
  assert.throws(() => manager.create({ session_id: sid }));
});

test('correlation uses exact native identifiers and duplicate detection never merges observations', () => {
  const shared = { native_session_id: 'native-1', correlation: { turn_id: 'turn-2', tool_call_id: 'call-3' }, payload: { tool_name: 'Bash' } };
  const events = [
    { ...shared, event_id: 'e1', event_type: 'TOOL_REQUESTED', source: { type: 'codex_hook' }, sequence_number: 3 },
    { ...shared, event_id: 'e2', event_type: 'TOOL_STARTED', source: { type: 'codex_exec_json' }, sequence_number: 4 },
    { ...shared, event_id: 'e1', event_type: 'TOOL_REQUESTED', source: { type: 'codex_hook' }, sequence_number: 5 },
    { native_session_id: 'native-2', correlation: { turn_id: 'turn-2', tool_call_id: 'call-3' }, event_id: 'e4', source: { type: 'codex_hook' }, sequence_number: 6 }
  ];
  const groups = correlateEvents(events);
  assert.equal(groups.length, 2);
  assert.equal(groups[0].turns[0].tool_operations[0].observations.length, 3);
  assert.equal(groups[0].turns[0].tool_operations[0].relationship_basis, 'EXACT_NATIVE_IDENTIFIER');
  assert.equal(duplicateObservations(events).length, 1);
});

test('inspector API requires same-user loopback, exact Host/Origin and bearer token', () => {
  const base = { remoteAddress: '127.0.0.1', host: '127.0.0.1:4321', expectedHost: '127.0.0.1:4321', origin: 'http://127.0.0.1:4321', expectedOrigin: 'http://127.0.0.1:4321', method: 'GET', token: 'private-token' };
  assert.equal(authorizeApiRequest({ ...base, authorization: undefined }), 401);
  assert.equal(authorizeApiRequest({ ...base, authorization: 'Bearer wrong' }), 401);
  assert.equal(authorizeApiRequest({ ...base, authorization: 'Bearer private-token' }), 200);
  assert.equal(authorizeApiRequest({ ...base, host: 'attacker.invalid', authorization: 'Bearer private-token' }), 403);
  assert.equal(authorizeApiRequest({ ...base, origin: 'https://attacker.invalid', authorization: 'Bearer private-token' }), 403);
  assert.equal(authorizeApiRequest({ ...base, remoteAddress: '192.0.2.1', authorization: 'Bearer private-token' }), 403);
  assert.equal(authorizeApiRequest({ ...base, method: 'POST', authorization: undefined }), 401);
  // Settings writes now support POST only with the authenticated same-origin CSRF token.
  assert.equal(authorizeApiRequest({ ...base, method: 'POST', authorization: 'Bearer private-token' }), 403);
});

test('monitor pipe queue is bounded and records an explicit dropped-event marker', () => {
  const written = [];
  const monitor = { stdin: { writable: true, ended: false, first: true, write(line) { written.push(JSON.parse(line)); if (this.first) { this.first = false; return false; } return true; }, end() { this.ended = true; } } };
  const state = { sessionId: sid, captureMode: 'metadata', queue: [], queuedBytes: 0, blocked: false, closing: false, closed: false, dropped: 0, degradationQueued: false };
  monitorWriters.set(monitor, state);
  const event = i => ({ event_id: `event-${i}`, session_id: sid, event_type: 'TEST', payload: {} });
  emit(monitor, event(0));
  for (let i = 1; i <= MAX_MONITOR_QUEUE_EVENTS + 1; i++) emit(monitor, event(i));
  assert.equal(state.queue.length, MAX_MONITOR_QUEUE_EVENTS);
  assert.equal(state.dropped, 1);
  endMonitor(monitor); assert.equal(monitor.stdin.ended, false);
  state.blocked = false; drainMonitor(monitor);
  assert.equal(monitor.stdin.ended, true);
  assert.ok(written.some(value => value.event_type === 'MONITORING_DEGRADED' && value.payload.dropped_events === 1));
  monitorWriters.delete(monitor);
});

test('CLI exposes version and session operations without launching an agent', () => {
  const version = spawnSync(process.execPath, [cli, '--version'], { encoding: 'utf8' });
  assert.equal(version.status, 0); assert.match(version.stdout, /agenzer 0\.1\.0-alpha/);
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'agenzer-empty-'));
  const sessions = spawnSync(process.execPath, [cli, 'sessions'], { encoding: 'utf8', env: { ...process.env, AGENZER_DATA_DIR: empty } });
  assert.equal(sessions.status, 0); assert.match(sessions.stdout, /No sessions recorded/);
  fs.rmSync(empty, { recursive: true, force: true });
});

test('launcher capture option is consumed before codex while agent arguments remain unchanged', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agenzer-launch-options-'));
  const bin = path.join(root, 'bin'); const store = path.join(root, 'data'); fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'codex'), '#!/bin/sh\nprintf "mode=%s\\narg=%s\\n" "$AGENZER_CAPTURE_MODE" "$1"\nexit 0\n', { mode: 0o700 });
  const result = spawnSync(process.execPath, [cli, 'run', '--capture', 'detailed', 'codex', '--no-daemon'], { encoding: 'utf8', env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, AGENZER_DATA_DIR: store } });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /mode=detailed/); assert.match(result.stdout, /arg=--no-daemon/);
  const trace = JSON.parse(fs.readFileSync(path.join(store, fs.readdirSync(store).find(name => name.endsWith('.jsonl'))), 'utf8').split('\n')[0]);
  assert.equal(trace.data_capture.mode, 'detailed');
  assert.equal(trace.metadata.data_classification, 'detailed_capture');
  fs.rmSync(root, { recursive: true, force: true });
});

test('storage refuses a pre-existing session log symlink', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agenzer-symlink-'));
  const outside = path.join(root, 'outside.txt'); fs.writeFileSync(outside, 'untouched');
  const store = path.join(root, 'store'); fs.mkdirSync(store);
  fs.symlinkSync(outside, path.join(store, `${sid}.jsonl`));
  assert.throws(() => appendSessionEvent(store, sid, { session_id: sid, event_id: 'x' }));
  assert.equal(fs.readFileSync(outside, 'utf8'), 'untouched');
  fs.rmSync(root, { recursive: true, force: true });
});
