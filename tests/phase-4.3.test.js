'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Duplex } = require('node:stream');
const { WebSocketObserver, CodexAppServerAdapter, MAX_PENDING_RPC_REQUESTS } = require('../apps/monitor/codex-app-server');
const { AppServerRuntime, codexSocketLinkTarget, safeSocketUnlink } = require('../apps/cli/app-server-bridge');
const { parseLauncherOptions } = require('../apps/cli/agenzer');
const { isolateAppServerThread, scopeOraclePrefix } = require('../apps/monitor/prediction/connector');
const { buildPredictionRequest } = require('../apps/monitor/prediction/event-stream-adapter');

function websocketFrame(value, { masked = false, fin = true, opcode = 1 } = {}) {
  const payload = Buffer.isBuffer(value) ? value : Buffer.from(JSON.stringify(value));
  let head;
  if (payload.length < 126) {
    head = Buffer.from([(fin ? 0x80 : 0) | opcode, (masked ? 0x80 : 0) | payload.length]);
  } else if (payload.length <= 0xffff) {
    head = Buffer.alloc(4); head[0] = (fin ? 0x80 : 0) | opcode; head[1] = (masked ? 0x80 : 0) | 126; head.writeUInt16BE(payload.length, 2);
  } else {
    head = Buffer.alloc(10); head[0] = (fin ? 0x80 : 0) | opcode; head[1] = (masked ? 0x80 : 0) | 127; head.writeBigUInt64BE(BigInt(payload.length), 2);
  }
  if (!masked) return Buffer.concat([head, payload]);
  const mask = crypto.randomBytes(4), encoded = Buffer.from(payload);
  for (let index = 0; index < encoded.length; index++) encoded[index] ^= mask[index & 3];
  return Buffer.concat([head, mask, encoded]);
}

function beginWebSocket(adapter) {
  adapter.push('client_to_server', Buffer.from('GET / HTTP/1.1\r\nUpgrade: websocket\r\n\r\n'));
  adapter.push('server_to_client', Buffer.from('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n\r\n'));
}

test('App Server frames map a single observed command turn to session scoped events', () => {
  const sessionId = crypto.randomUUID(), threadId = 'thr-phase43', turnId = 'turn-phase43', events = [], gaps = [];
  const adapter = new CodexAppServerAdapter({ sessionId, agentVersion: '0.177.3', captureMode: 'detailed' }, event => events.push(event), gap => gaps.push(gap));
  beginWebSocket(adapter);
  adapter.push('server_to_client', websocketFrame({ method: 'thread/started', params: { thread: { id: threadId } } }));
  adapter.push('client_to_server', websocketFrame({ id: 11, method: 'turn/start', params: { threadId, input: [{ type: 'text', text: 'Run printf smoke.' }] } }, { masked: true }));
  adapter.push('server_to_client', websocketFrame({ method: 'turn/started', params: { threadId, turn: { id: turnId, status: 'inProgress' } } }));
  adapter.push('server_to_client', websocketFrame({ method: 'item/started', params: { threadId, turnId, startedAtMs: Date.now(), item: { id: 'item-1', type: 'commandExecution', command: 'printf smoke', cwd: '/tmp' } } }));
  adapter.push('server_to_client', websocketFrame({ method: 'item/completed', params: { threadId, turnId, completedAtMs: Date.now(), item: { id: 'item-1', type: 'commandExecution', status: 'completed', command: 'printf smoke', exitCode: 0, aggregatedOutput: 'smoke' } } }));
  adapter.push('server_to_client', websocketFrame({ method: 'item/completed', params: { threadId, turnId, completedAtMs: Date.now(), item: { id: 'item-2', type: 'agentMessage', text: 'smoke' } } }));

  assert.deepEqual(gaps, []);
  assert.deepEqual(events.map(event => event.event_type), ['NATIVE_SESSION_STARTED', 'USER_PROMPT', 'TURN_STARTED', 'TOOL_STARTED', 'TOOL_COMPLETED', 'AGENT_RESPONSE']);
  assert.ok(events.every(event => event.session_id === sessionId && event.source.type === 'codex_app_server'));
  assert.equal(events[1].native_session_id, threadId);
  assert.equal(events[1].payload.details.prompt, 'Run printf smoke.');
  assert.equal(events[2].correlation.turn_id, turnId);
  assert.equal(events[3].correlation.item_id, 'item-1');
  assert.equal(events[3].payload.details.command, 'printf smoke');
  assert.equal(events[4].payload.details.aggregated_output, 'smoke');
  assert.equal(events[4].payload.details.exit_code, 0);
  assert.equal(events[5].correlation.turn_id, turnId);
  assert.equal(events[3].correlation.tool_call_id, 'item-1', 'command item ID remains the fallback call ID for observed Tool events');
  assert.equal(events[5].correlation.item_id, 'item-2', 'Agent Message ID remains the item ID');
  assert.equal(events[5].correlation.tool_call_id, null, 'Agent Message ID is not labelled as a Tool Call ID');
  assert.equal(events[5].payload.details.agent_message, 'smoke');
});

test('App Server event details stay absent in Metadata Capture', () => {
  const events = [];
  const adapter = new CodexAppServerAdapter({ sessionId: crypto.randomUUID(), captureMode: 'metadata' }, event => events.push(event));
  adapter.consume({ id: 1, method: 'turn/start', params: { threadId: 'thr-meta', input: [{ type: 'text', text: 'private prompt' }] } }, 'client_to_server');
  assert.equal(events.length, 1);
  assert.equal(events[0].data_capture.mode, 'metadata');
  assert.equal(Object.hasOwn(events[0].payload, 'details'), false);
  assert.equal(JSON.stringify(events).includes('private prompt'), false);
});

test('WebSocket observer handles masked, fragmented, partial, and bounded frames without blocking messages', () => {
  const messages = [], gaps = [];
  const observer = new WebSocketObserver({ direction: 'client_to_server', maxMessageBytes: 256, onMessage: message => messages.push(message), onGap: gap => gaps.push(gap) });
  observer.push(Buffer.from('GET / HTTP/1.1\r\nUpgrade: websocket\r\n\r\n'));
  const first = Buffer.from('{"method":"turn/');
  const second = Buffer.from('started","params":{}}');
  const fragmented = Buffer.concat([websocketFrame(first, { masked: true, fin: false }), websocketFrame(second, { masked: true, fin: true, opcode: 0 })]);
  observer.push(fragmented.subarray(0, 7));
  observer.push(fragmented.subarray(7));
  observer.push(websocketFrame('x'.repeat(300), { masked: true }));
  observer.push(websocketFrame({ method: 'turn/completed', params: { threadId: 'thr', turn: { id: 'turn', status: 'completed' } } }, { masked: true }));
  assert.equal(messages.length, 2);
  assert.equal(messages[0].method, 'turn/started');
  assert.equal(messages[1].method, 'turn/completed');
  assert.equal(gaps.length, 1);
  assert.equal(gaps[0].reason, 'websocket_frame_exceeds_observation_limit');

  const invalidMessages = [], invalidGaps = [];
  const invalidObserver = new WebSocketObserver({ direction: 'server_to_client', onMessage: message => invalidMessages.push(message), onGap: gap => invalidGaps.push(gap) });
  invalidObserver.push(Buffer.from('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n\r\n'));
  invalidObserver.push(websocketFrame(Buffer.from('{invalid-json')));
  assert.deepEqual(invalidMessages, []);
  assert.equal(invalidGaps[0].reason, 'websocket_json_message_invalid');
});

test('server approval requests and native client decisions are observed without rewriting them', () => {
  const events = [];
  const adapter = new CodexAppServerAdapter({ sessionId: crypto.randomUUID(), captureMode: 'metadata' }, event => events.push(event));
  const request = { id: 'approval-1', method: 'item/commandExecution/requestApproval', params: { threadId: 'thr', turnId: 'turn', itemId: 'item', reason: 'sandbox' } };
  adapter.consume(request, 'server_to_client');
  adapter.consume({ id: 'approval-1', result: { decision: 'decline' } }, 'client_to_server');
  assert.deepEqual(events.map(event => event.event_type), ['APPROVAL_REQUESTED', 'APPROVAL_RESPONSE']);
  assert.equal(events[1].metadata.approval_decision, 'decline');
  assert.equal(JSON.stringify(events).includes('sandbox'), false);
});

test('humanCommand approval history captures the proposed operation and matches its one-time TUI response', () => {
  const events = [];
  const adapter = new CodexAppServerAdapter({ sessionId: crypto.randomUUID(), captureMode: 'detailed', connectionId: 'connection-human' }, event => events.push(event));
  const request = { id: 'rpc-human-1', method: 'item/commandExecution/requestApproval', params: {
    kind: 'humanCommand', approvalId: 'approval-callback-1', threadId: 'thread-human', turnId: 'turn-human', itemId: 'item-human',
    startedAtMs: 123456789, command: 'touch /private/tmp/approval-marker', cwd: '/private/tmp/fixture', reason: 'managed human checkpoint'
  } };
  adapter.consume(request, 'server_to_client');
  adapter.consume({ id: request.id, result: { decision: 'accept' } }, 'client_to_server');
  assert.deepEqual(events.map(event => event.event_type), ['APPROVAL_REQUESTED', 'APPROVAL_RESPONSE']);
  assert.deepEqual(events[0].payload.details, {
    kind: 'humanCommand', approvalId: 'approval-callback-1', reason: 'managed human checkpoint',
    command: 'touch /private/tmp/approval-marker', cwd: '/private/tmp/fixture', startedAtMs: 123456789
  });
  assert.equal(events[0].native_session_id, 'thread-human');
  assert.equal(events[0].correlation.turn_id, 'turn-human');
  assert.equal(events[0].correlation.item_id, 'item-human');
  assert.equal(events[0].source.native_event_id, 'server-request:s:rpc-human-1');
  assert.equal(events[0].metadata.approval_kind, 'humanCommand');
  assert.equal(events[0].metadata.approval_id, 'approval-callback-1');
  assert.equal(events[0].metadata.rpc_request_id, 's:rpc-human-1');
  assert.equal(events[0].metadata.thread_id, 'thread-human');
  assert.equal(events[0].metadata.connection_id, 'connection-human');
  assert.equal(events[1].native_session_id, 'thread-human');
  assert.equal(events[1].correlation.turn_id, 'turn-human');
  assert.equal(events[1].correlation.item_id, 'item-human');
  assert.equal(events[1].source.native_event_id, 'response:s:rpc-human-1');
  assert.equal(events[1].metadata.approval_decision, 'accept');
  assert.equal(events[1].metadata.approval_id, 'approval-callback-1');
  assert.equal(events[1].metadata.rpc_request_id, 's:rpc-human-1');
  assert.equal(events[1].metadata.thread_id, 'thread-human');
  assert.equal(events[1].metadata.connection_id, 'connection-human');
});

test('App Server is explicit and conflicting native remote options are rejected', () => {
  const parsed = parseLauncherOptions(['--instrumentation', 'app-server', '--capture', 'detailed', 'codex', '--model', 'model-name']);
  assert.equal(parsed.instrumentationMode, 'app-server');
  assert.deepEqual(parsed.args, ['--model', 'model-name']);
  assert.throws(() => parseLauncherOptions(['--instrumentation', 'auto', 'codex']), /supports only app-server/);
  assert.throws(() => parseLauncherOptions(['--instrumentation', 'app-server', 'codex', '--remote', 'unix:///tmp/external.sock']), /owns --remote/);
  assert.throws(() => parseLauncherOptions(['--instrumentation', 'app-server', 'codex', '--no-daemon']), /omit --no-daemon/);
  assert.throws(() => parseLauncherOptions(['--instrumentation', 'app-server', 'codex', 'exec', '--json']), /native Codex TUI only/);
});

test('App Server ScopeOracle prefixes isolate the anchor thread and account for omitted threads', () => {
  const sessionId = crypto.randomUUID();
  const anchor = { session_id: sessionId, source: { type: 'codex_app_server' }, native_session_id: 'thread-a' };
  const events = [
    { event_type: 'SESSION_STARTED', source: { type: 'agenzer.lifecycle' }, native_session_id: null },
    { event_type: 'USER_PROMPT', source: { type: 'codex_app_server' }, native_session_id: 'thread-a' },
    { event_type: 'TOOL_STARTED', source: { type: 'codex_app_server' }, native_session_id: 'thread-b' },
    { event_type: 'AGENT_RESPONSE', source: { type: 'codex_app_server' }, native_session_id: null },
    { event_type: 'AGENT_RESPONSE', source: { type: 'codex_app_server' }, native_session_id: 'thread-a' }
  ];
  const result = isolateAppServerThread(events, anchor);
  assert.equal(result.invalid, false);
  assert.equal(result.excludedEvents, 2);
  assert.deepEqual(result.events, [events[0], events[1], events[4]]);
  assert.equal(isolateAppServerThread(events, { ...anchor, native_session_id: null }).invalid, true);
  assert.equal(isolateAppServerThread(events, { ...anchor, source: { type: 'codex_exec_json' } }).events, events);
});

test('session-global sequence gaps do not count intentionally excluded App Server threads', () => {
  const sessionId = crypto.randomUUID(), now = new Date().toISOString();
  const row = (sequence, eventType, thread) => ({
    schema_version: '0.2.0', event_id: crypto.randomUUID(), session_id: sessionId, sequence_number: sequence,
    observed_at: now, event_type: eventType, native_session_id: thread,
    source: { type: thread ? 'codex_app_server' : 'agenzer.lifecycle' },
    correlation: {}, payload: {}, data_capture: { mode: 'detailed', redacted: false, truncated: false }
  });
  const sessionStart = row(1, 'SESSION_STARTED', null);
  const otherThread = row(2, 'TOOL_STARTED', 'thread-b');
  const anchor = row(3, 'AGENT_RESPONSE', 'thread-a');
  const request = buildPredictionRequest({ sessionId, events: [sessionStart, anchor], coverageEvents: [sessionStart, otherThread, anchor], anchorEvent: anchor, captureMode: 'detailed', threadFilteredEventCount: 1 });
  assert.equal(request.observation_metadata.sequence_scope, 'session_global');
  assert.equal(request.observation_metadata.thread_filtered_event_count, 1);
  assert.equal(request.observation_metadata.missing_sequence_count, 0);
  assert.equal(request.observation_metadata.coverage, 'available_prefix');

  const genuinelyMissing = buildPredictionRequest({ sessionId, events: [sessionStart, anchor], coverageEvents: [sessionStart, anchor], anchorEvent: anchor, captureMode: 'detailed' });
  assert.equal(genuinelyMissing.observation_metadata.missing_sequence_count, 1);
  assert.equal(genuinelyMissing.observation_metadata.coverage, 'gapped');
});

test('failed App Server command results retain only observed output and exit status in ScopeOracle input', () => {
  const sessionId = crypto.randomUUID(), events = [];
  const adapter = new CodexAppServerAdapter({ sessionId, captureMode: 'detailed' }, event => events.push(event));
  adapter.consume({ method: 'item/failed', params: { threadId: 'thread-failure', turnId: 'turn-failure', completedAtMs: Date.now(), item: { id: 'item-failure', type: 'commandExecution', status: 'failed', exitCode: 7, aggregatedOutput: 'safe failure output' } } }, 'server_to_client');
  assert.equal(events[0].event_type, 'TOOL_FAILED');
  assert.deepEqual(events[0].payload.details, { aggregated_output: 'safe failure output', exit_code: 7 });
  const binding = { context_id: crypto.randomUUID(), version: 1, source: 'user_supplied', created_at: new Date().toISOString(), digest_sha256: 'a'.repeat(64) };
  const failed = { ...events[0], sequence_number: 2 };
  const start = { ...events[0], event_id: crypto.randomUUID(), sequence_number: 1, event_type: 'SESSION_STARTED', source: { type: 'agenzer.lifecycle' }, native_session_id: null, payload: {} };
  const prefix = scopeOraclePrefix([start, failed], sessionId, 2, binding);
  assert.deepEqual(prefix[1].payload.details, { aggregated_output: 'safe failure output', exit_code: 7 });
});

test('raw bridge preserves both directions, server approvals, IDs, and unknown RPCs', async () => {
  const observed = [], upstreamBytes = [], clientBytes = [];
  let client, upstream, sentResponse = false, sentServerResponse = false;
  const clientHandshake = Buffer.from('GET / HTTP/1.1\r\nUpgrade: websocket\r\n\r\n');
  const serverRequest = websocketFrame({ id: 'approval-11', method: 'item/commandExecution/requestApproval', params: { threadId: 'thr-11', turnId: 'turn-11', itemId: 'item-11' } });
  const serverHandshake = Buffer.from('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n\r\n');
  const expectedServerToClient = Buffer.concat([serverHandshake, serverRequest]);
  const unknownRequest = websocketFrame({ id: 71, method: 'future/opaque', params: { untouched: true } }, { masked: true });
  const approvalResponse = websocketFrame({ id: 'approval-11', result: { decision: 'decline' } }, { masked: true });
  const expectedClientToServer = Buffer.concat([clientHandshake, unknownRequest, approvalResponse]);
  const runtime = new AppServerRuntime({
    directory: '', upstreamSocket: '', bridgeSocket: '', serverProcess: {}, listener: null,
    onConnection: () => {}, onMessage: event => observed.push(event), onGap: () => {},
    agentVersion: 'test', captureMode: 'metadata', sessionId: crypto.randomUUID(),
    createConnection: () => {
      upstream = new TestDuplex(chunk => {
        upstreamBytes.push(Buffer.from(chunk));
        const accumulated = Buffer.concat(upstreamBytes);
        if (accumulated.indexOf(Buffer.from('\r\n\r\n')) >= 0 && !sentServerResponse) {
          sentServerResponse = true;
          upstream.receive(expectedServerToClient);
        }
        if (accumulated.length >= expectedClientToServer.length) {
          assert.ok(accumulated.subarray(0, expectedClientToServer.length).equals(expectedClientToServer));
          assert.equal(sentResponse, true);
          finishRelay();
        }
      });
      setImmediate(() => upstream.emit('connect'));
      return upstream;
    }
  });
  let resolveRelay, rejectRelay;
  const relayPromise = new Promise((resolve, reject) => { resolveRelay = resolve; rejectRelay = reject; });
  const timeout = setTimeout(() => rejectRelay(new Error('raw App Server relay test timed out')), 3000);
  function finishRelay(error) { clearTimeout(timeout); error ? rejectRelay(error) : resolveRelay(); }
  try {
    client = new TestDuplex(chunk => {
      clientBytes.push(Buffer.from(chunk));
      const accumulated = Buffer.concat(clientBytes);
      if (accumulated.length >= expectedServerToClient.length && !sentResponse) {
        assert.ok(accumulated.subarray(0, expectedServerToClient.length).equals(expectedServerToClient));
        sentResponse = true;
        client.receive(Buffer.concat([unknownRequest, approvalResponse]));
      }
    });
    runtime.accept(client);
    await new Promise(resolve => setImmediate(resolve));
    client.receive(clientHandshake);
    await relayPromise;
    assert.deepEqual(observed.map(event => event.event_type), ['APPROVAL_REQUESTED', 'APPROVAL_RESPONSE']);
    assert.equal(observed[1].metadata.approval_decision, 'decline');
  } finally {
    client?.destroy(); upstream?.destroy();
    clearTimeout(timeout);
  }
});

test('Codex daemon socket links are validated and cleanup removes only AgenZer’s symlink', { skip: typeof process.getuid !== 'function' }, () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'agenzer-app-server-link-test-'));
  try {
    const daemonDirectory = path.join(directory, `codex-daemon-${process.getuid()}`);
    fs.mkdirSync(daemonDirectory, { mode: 0o700 });
    const target = path.join(daemonDirectory, 'a'.repeat(64));
    const link = path.join(directory, 'u.sock');
    fs.symlinkSync(target, link);
    assert.equal(codexSocketLinkTarget(link, { requireSocket: false }), target);
    safeSocketUnlink(link);
    assert.equal(fs.existsSync(link), false);
    assert.equal(fs.existsSync(target), false);

    const outside = path.join(directory, 'outside.sock');
    fs.symlinkSync(path.join(directory, 'untrusted-target'), outside);
    assert.throws(() => codexSocketLinkTarget(outside, { requireSocket: false }), /failed target validation/);
    assert.throws(() => safeSocketUnlink(outside), /failed target validation/);
    assert.equal(fs.lstatSync(outside).isSymbolicLink(), true);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});

test('unanswered App Server requests use a bounded ID-only observer map', () => {
  const events = [], gaps = [];
  const adapter = new CodexAppServerAdapter({ sessionId: crypto.randomUUID(), captureMode: 'metadata' }, event => events.push(event), gap => gaps.push(gap));
  for (let id = 1; id <= MAX_PENDING_RPC_REQUESTS + 1; id++) {
    adapter.consume({ id, method: 'turn/start', params: { threadId: 'thread-bounded', input: [{ type: 'text', text: 'private user input' }] } }, 'client_to_server');
  }
  assert.equal(adapter.context.pendingClientRequests.size, MAX_PENDING_RPC_REQUESTS);
  assert.equal(Object.hasOwn(adapter.context.pendingClientRequests.get('n:1'), 'params'), false);
  assert.equal(Object.hasOwn(adapter.context.latestTurnInput, 'text'), false);
  assert.equal(gaps.at(-1).reason, 'app_server_rpc_tracking_limit');
  assert.equal(events.every(event => event.data_capture.mode === 'metadata'), true);
  assert.equal(JSON.stringify(events).includes('private user input'), false);
});

class TestDuplex extends Duplex {
  constructor(onWrite) { super(); this.onWrite = onWrite; }
  _read() {}
  _write(chunk, _encoding, callback) { try { this.onWrite(Buffer.from(chunk)); callback(); } catch (error) { callback(error); } }
  receive(chunk) { this.push(chunk); }
}
