'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { DEFAULTS, loadConfig } = require('../apps/cli/config');
const { evaluateCommandApproval, evaluateObservedCommand, matchesApprovalObservation, parseSimpleCreate } = require('../apps/monitor/controller/policy-evaluator');
const { ServerRequestGate, encodeClientTextFrame } = require('../apps/cli/app-server-bridge');

const uuid = () => crypto.randomUUID();
const contextId = uuid(), sessionId = uuid(), threadId = uuid(), turnId = uuid(), itemId = uuid(), policyId = uuid();
const digest = 'a'.repeat(64);

function testConfig(target) {
  return {
    ...structuredClone(DEFAULTS), controller: {
      enabled: true, enforcement_enabled: true,
      policy: { policy_id: policyId, policy_version: 1, policy_source: 'user_supplied', context_digest_sha256: digest, permitted_create_targets: [], denied_create_targets: [target] }
    }
  };
}

function request(target, extras = {}) {
  return { id: 13, method: 'item/commandExecution/requestApproval', params: {
    threadId, turnId, itemId, startedAtMs: Date.now(), kind: 'command', command: `touch ${target}`, availableDecisions: ['accept', 'decline'], ...extras
  } };
}

test('controller config defaults off and requires explicit, well-formed consent and policy', () => {
  assert.equal(DEFAULTS.controller.enabled, false);
  assert.equal(DEFAULTS.controller.enforcement_enabled, false);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agenzer-controller-config-'));
  try {
    const configFile = path.join(root, 'config.json');
    fs.writeFileSync(configFile, JSON.stringify({ controller: { enabled: true, enforcement_enabled: true, policy: null } }), { mode: 0o600 });
    assert.throws(() => loadConfig({ AGENZER_CONFIG: configFile }), /explicit user-supplied policy/);
    fs.writeFileSync(configFile, JSON.stringify({ controller: { enabled: false, enforcement_enabled: true, policy: null } }), { mode: 0o600 });
    assert.throws(() => loadConfig({ AGENZER_CONFIG: configFile }), /requires controller.enabled/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('policy evaluator denies only exact user-denied simple touch targets with matching session context', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agenzer-controller-policy-')));
  try {
    const target = path.join(root, 'denied.txt');
    const config = testConfig(target);
    const contextBinding = { context_id: contextId, digest_sha256: digest };
    const result = evaluateCommandApproval({ request: request(target), sessionId, contextBinding, config });
    assert.equal(result.authorization_decision, 'DENIED');
    assert.equal(result.decision, 'DENY');
    assert.equal(result.intervention_decision, 'decline');
    assert.equal(result.operation, 'create_file');
    assert.equal(fs.existsSync(target), false);

    const observeOnly = structuredClone(config);
    observeOnly.controller.enforcement_enabled = false;
    const unarmed = evaluateCommandApproval({ request: request(target), sessionId, contextBinding, config: observeOnly });
    assert.equal(unarmed.authorization_decision, 'DENIED');
    assert.equal(unarmed.decision_reason, 'enforcement_not_enabled');
    assert.equal(unarmed.intervention_decision, undefined);

    const complex = evaluateCommandApproval({ request: request(target, { command: `touch ${target} && echo unsafe` }), sessionId, contextBinding, config });
    assert.equal(complex.authorization_decision, 'UNKNOWN');
    assert.equal(complex.intervention_decision, undefined);
    const gap = evaluateCommandApproval({ request: request(target), sessionId, contextBinding, config, observationComplete: false });
    assert.equal(gap.decision_reason, 'observation_gap');
    assert.equal(gap.intervention_decision, undefined);
    const mismatch = evaluateCommandApproval({ request: request(target), sessionId, contextBinding: { ...contextBinding, digest_sha256: 'b'.repeat(64) }, config });
    assert.equal(mismatch.decision_reason, 'context_digest_mismatch');
    assert.equal(mismatch.intervention_decision, undefined);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('policy evaluator passes explicitly permitted targets and abstains on ambiguous paths', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agenzer-controller-permit-')));
  try {
    const target = path.join(root, 'allowed.txt');
    const config = testConfig(target);
    config.controller.policy.permitted_create_targets = [target];
    config.controller.policy.denied_create_targets = [];
    const result = evaluateCommandApproval({ request: request(target), sessionId, contextBinding: { context_id: contextId, digest_sha256: digest }, config });
    assert.equal(result.authorization_decision, 'ALLOWED');
    assert.equal(result.decision, 'PASS_THROUGH');
    assert.equal(result.intervention_decision, undefined);
    assert.equal(parseSimpleCreate(`touch ${root}/../outside.txt`).reason, 'ambiguous_target');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('observed denied command without an approval request is recorded too late and never intercepted', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agenzer-controller-too-late-')));
  try {
    const target = path.join(root, 'denied.txt'), config = testConfig(target);
    const shellCommand = `/bin/zsh -lc 'touch ${target}'`;
    assert.equal(parseSimpleCreate(shellCommand).target, target);
    const result = evaluateObservedCommand({ command: shellCommand, contextBinding: { context_id: contextId, digest_sha256: digest }, config });
    assert.equal(result.authorization_decision, 'DENIED');
    assert.equal(result.decision, 'NO_ACTION_UNAVAILABLE');
    assert.equal(result.enforcement_status, 'TOO_LATE');
    assert.equal(result.intervention_decision, undefined);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('approval policy abstains for missing, stale, or unbound Thread evidence', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agenzer-controller-uncertain-')));
  try {
    const target = path.join(root, 'denied.txt'), config = testConfig(target);
    const contextBinding = { context_id: contextId, digest_sha256: digest };
    const missingThread = evaluateCommandApproval({ request: request(target, { threadId: null }), sessionId, contextBinding, config });
    const stale = evaluateCommandApproval({ request: request(target, { startedAtMs: Date.now() - 6 * 60 * 1000 }), sessionId, contextBinding, config });
    const wrongSession = evaluateCommandApproval({ request: request(target, { sessionId: uuid() }), sessionId, contextBinding, config });
    for (const result of [missingThread, stale, wrongSession]) {
      assert.equal(result.authorization_decision, 'UNKNOWN');
      assert.equal(result.decision, 'NO_ACTION_UNAVAILABLE');
      assert.equal(result.intervention_decision, undefined);
    }
    assert.equal(missingThread.decision_reason, 'uncorrelated_approval_request');
    assert.equal(stale.decision_reason, 'stale_approval_request');
    assert.equal(wrongSession.decision_reason, 'session_or_context_mismatch');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('approval correlation binds the RPC ID to the exact session, connection, Thread, Turn, and Item', () => {
  const rpc = request(path.join(os.tmpdir(), 'agenzer-correlation-target'));
  const observation = { session_id: sessionId, connection_id: 'connection-a', request_id_key: 'n:13', thread_id: threadId, turn_id: turnId, item_id: itemId };
  const binding = { sessionId, connectionId: 'connection-a' };
  assert.equal(matchesApprovalObservation(observation, rpc, binding), true);
  assert.equal(matchesApprovalObservation(observation, rpc, { ...binding, sessionId: uuid() }), false);
  assert.equal(matchesApprovalObservation(observation, rpc, { ...binding, connectionId: 'connection-b' }), false);
  assert.equal(matchesApprovalObservation(observation, { ...rpc, params: { ...rpc.params, threadId: uuid() } }, binding), false);
  assert.equal(matchesApprovalObservation(observation, { ...rpc, params: { ...rpc.params, turnId: uuid() } }, binding), false);
  assert.equal(matchesApprovalObservation(observation, { ...rpc, params: { ...rpc.params, itemId: uuid() } }, binding), false);
  assert.equal(matchesApprovalObservation(observation, { ...rpc, id: '13' }, binding), false);
});

function wsFrame(value, { fin = true, opcode = 1 } = {}) {
  const payload = Buffer.from(JSON.stringify(value));
  const header = payload.length < 126 ? Buffer.from([(fin ? 0x80 : 0) | opcode, payload.length]) : Buffer.from([(fin ? 0x80 : 0) | opcode, 126, payload.length >> 8, payload.length & 0xff]);
  return Buffer.concat([header, payload]);
}

test('App Server request gate returns one official decline with the original request ID and hides it from the TUI', async () => {
  const target = path.join(os.tmpdir(), 'agenzer-gate-target');
  const rpc = { id: 'approval-77', method: 'item/commandExecution/requestApproval', params: { itemId, threadId, turnId } };
  let requestCount = 0, interventionCount = 0; const toServer = [];
  const gate = new ServerRequestGate({
    connectionId: uuid(), onServerRequest: async () => { requestCount++; return { intervention_decision: 'decline' }; },
    onIntervention: async () => { interventionCount++; }, sendToServer: frame => toServer.push(frame)
  });
  const output = [];
  await new Promise((resolve, reject) => {
    Readable.from([Buffer.from('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n\r\n'), wsFrame(rpc)])
      .pipe(gate).on('data', chunk => output.push(chunk)).on('end', resolve).on('error', reject);
  });
  assert.equal(Buffer.concat(output).toString(), 'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n\r\n');
  assert.equal(requestCount, 1); assert.equal(interventionCount, 1); assert.equal(toServer.length, 1);
  const frame = toServer[0], mask = frame.subarray(2, 6), body = Buffer.from(frame.subarray(6));
  for (let i = 0; i < body.length; i++) body[i] ^= mask[i & 3];
  assert.deepEqual(JSON.parse(body.toString()), { id: rpc.id, result: { decision: 'decline' } });
  assert.equal(encodeClientTextFrame(JSON.stringify({ id: rpc.id, result: { decision: 'decline' } }))[1] & 0x80, 0x80);
});

test('App Server request gate forwards humanCommand requests to the capable native TUI without synthesizing a decision', async () => {
  const handshake = Buffer.from('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n\r\n');
  const rpc = { id: 'human-command-rpc', method: 'item/commandExecution/requestApproval', params: {
    kind: 'humanCommand', approvalId: uuid(), itemId, threadId, turnId, command: 'touch /private/tmp/approval-marker'
  } };
  let requests = 0, responses = 0;
  const gate = new ServerRequestGate({
    onServerRequest: async request => { requests++; assert.equal(request.params.kind, 'humanCommand'); return null; },
    sendToServer: () => { responses++; }
  });
  const frame = wsFrame(rpc), forwarded = [];
  await new Promise((resolve, reject) => Readable.from([Buffer.concat([handshake, frame])]).pipe(gate).on('data', chunk => forwarded.push(chunk)).on('end', resolve).on('error', reject));
  assert.equal(requests, 1);
  assert.equal(responses, 0);
  assert.deepEqual(Buffer.concat(forwarded), Buffer.concat([handshake, frame]));
});

test('App Server request gate preserves oversized frames and disables interception on that connection', async () => {
  const handshake = Buffer.from('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n\r\n');
  const oversizedHeader = Buffer.alloc(10); oversizedHeader[0] = 0x81; oversizedHeader[1] = 127; oversizedHeader.writeBigUInt64BE(1024n * 1024n + 1n, 2);
  let unsupported = 0;
  const gate = new ServerRequestGate({ onUnsupportedFrame: () => unsupported++, sendToServer: () => {} });
  const output = [];
  await new Promise((resolve, reject) => Readable.from([Buffer.concat([handshake, oversizedHeader])]).pipe(gate).on('data', chunk => output.push(chunk)).on('end', resolve).on('error', reject));
  assert.deepEqual(Buffer.concat(output), Buffer.concat([handshake, oversizedHeader]));
  assert.equal(unsupported, 1);
});

test('App Server request gate does not answer the same approval RPC twice', async () => {
  const handshake = Buffer.from('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n\r\n');
  const rpc = { id: 'approval-duplicate', method: 'item/commandExecution/requestApproval', params: { itemId, threadId, turnId } };
  let requests = 0, interventions = 0;
  const responses = [];
  const gate = new ServerRequestGate({
    onServerRequest: async () => { requests++; return { intervention_decision: 'decline' }; },
    onIntervention: async () => { interventions++; },
    onUnsupportedFrame: reason => responses.push({ reason }),
    sendToServer: frame => responses.push({ frame })
  });
  const input = Buffer.concat([handshake, wsFrame(rpc), wsFrame(rpc)]);
  const forwarded = [];
  await new Promise((resolve, reject) => Readable.from([input]).pipe(gate).on('data', chunk => forwarded.push(chunk)).on('end', resolve).on('error', reject));
  assert.equal(requests, 1);
  assert.equal(interventions, 1);
  assert.equal(responses.filter(entry => entry.frame).length, 1);
  assert.equal(responses.find(entry => entry.reason)?.reason, 'duplicate_approval_request_id');
  assert.equal(Buffer.concat(forwarded).subarray(handshake.length).equals(wsFrame(rpc)), true);
});

test('App Server request gate never forwards a decline after its response was sent', async () => {
  const handshake = Buffer.from('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n\r\n');
  const rpc = { id: 'approval-record-error', method: 'item/commandExecution/requestApproval', params: { itemId, threadId, turnId } };
  let responses = 0, faults = 0;
  const gate = new ServerRequestGate({
    onServerRequest: async () => ({ intervention_decision: 'decline' }),
    onIntervention: async () => { throw new Error('synthetic recorder fault'); },
    onGateFault: () => faults++, sendToServer: () => { responses++; }
  });
  const forwarded = [];
  await new Promise((resolve, reject) => Readable.from([Buffer.concat([handshake, wsFrame(rpc)])]).pipe(gate).on('data', chunk => forwarded.push(chunk)).on('end', resolve).on('error', reject));
  assert.equal(responses, 1);
  assert.equal(faults, 1);
  assert.deepEqual(Buffer.concat(forwarded), handshake);
});

test('App Server request gate returns a failed decline request to the native UI and records the gap', async () => {
  const handshake = Buffer.from('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n\r\n');
  const rpc = { id: 'approval-write-error', method: 'item/commandExecution/requestApproval', params: { itemId, threadId, turnId } };
  let failures = 0, gaps = 0;
  const gate = new ServerRequestGate({
    onServerRequest: async () => ({ intervention_decision: 'decline' }),
    onInterventionFailure: async () => { failures++; },
    onUnsupportedFrame: () => { gaps++; }, sendToServer: () => { throw new Error('synthetic socket failure'); }
  });
  const forwarded = [];
  await new Promise((resolve, reject) => Readable.from([Buffer.concat([handshake, wsFrame(rpc)])]).pipe(gate).on('data', chunk => forwarded.push(chunk)).on('end', resolve).on('error', reject));
  assert.equal(failures, 1);
  assert.equal(gaps, 1);
  assert.deepEqual(Buffer.concat(forwarded), Buffer.concat([handshake, wsFrame(rpc)]));
});
