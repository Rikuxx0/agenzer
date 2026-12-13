'use strict';

const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { Transform } = require('node:stream');
const { spawn } = require('node:child_process');
const { CodexAppServerAdapter } = require('../monitor/codex-app-server');

const STARTUP_TIMEOUT_MS = 8000;
const PROCESS_STOP_TIMEOUT_MS = 1500;

function encodeClientTextFrame(value) {
  const payload = Buffer.from(value), mask = crypto.randomBytes(4);
  let header;
  if (payload.length < 126) header = Buffer.from([0x81, 0x80 | payload.length]);
  else if (payload.length <= 0xffff) { header = Buffer.alloc(4); header[0] = 0x81; header[1] = 0x80 | 126; header.writeUInt16BE(payload.length, 2); }
  else { header = Buffer.alloc(10); header[0] = 0x81; header[1] = 0x80 | 127; header.writeBigUInt64BE(BigInt(payload.length), 2); }
  const body = Buffer.from(payload);
  for (let i = 0; i < body.length; i++) body[i] ^= mask[i & 3];
  return Buffer.concat([header, mask, body]);
}

class ServerRequestGate extends Transform {
  constructor({ onServerRequest = async () => null, onIntervention = async () => {}, onInterventionFailure = async () => {}, onUnsupportedFrame = () => {}, onGateFault = () => {}, onGateStatus = () => {}, sendToServer, connectionId }) {
    super(); this.buffer = Buffer.alloc(0); this.handshake = true; this.onServerRequest = onServerRequest;
    this.onIntervention = onIntervention; this.onInterventionFailure = onInterventionFailure; this.sendToServer = sendToServer; this.connectionId = connectionId;
    this.passthrough = false; this.onUnsupportedFrame = onUnsupportedFrame; this.onGateFault = onGateFault; this.onGateStatus = onGateStatus; this.autoDeclinedIds = new Set();
  }
  _transform(chunk, encoding, callback) {
    if (this.passthrough) { callback(null, chunk); return; }
    this.buffer = Buffer.concat([this.buffer, chunk]);
    this.processPending().then(output => callback(null, output), () => { this.onGateFault('server_request_gate_parse_failed'); this.passthrough = true; const output = this.buffer; this.buffer = Buffer.alloc(0); callback(null, output); });
  }
  async processPending() {
    const output = [];
    try {
    if (this.handshake) {
      const end = this.buffer.indexOf('\r\n\r\n');
      if (end < 0) {
        if (this.buffer.length && !this.waitLogged) { this.waitLogged = true; this.onGateStatus({ state: 'server_http_header_partial', bytes: this.buffer.length }); }
        if (this.buffer.length > 16 * 1024) { this.passthrough = true; output.push(this.buffer); this.buffer = Buffer.alloc(0); }
        return Buffer.concat(output);
      }
      this.onGateStatus({ state: 'server_http_header_complete', bytes: end + 4, status_line: this.buffer.subarray(0, end).toString('latin1').split('\r\n', 1)[0] });
      output.push(this.buffer.subarray(0, end + 4)); this.buffer = this.buffer.subarray(end + 4); this.handshake = false;
    }
    while (this.buffer.length >= 2) {
      const first = this.buffer[0], second = this.buffer[1]; let length = second & 0x7f, headerLength = 2;
      if (length === 126) { if (this.buffer.length < 4) break; length = this.buffer.readUInt16BE(2); headerLength = 4; }
      else if (length === 127) { if (this.buffer.length < 10) break; const big = this.buffer.readBigUInt64BE(2); if (big > 1024n * 1024n) { this.onUnsupportedFrame('frame_exceeds_interception_limit'); this.passthrough = true; output.push(this.buffer); this.buffer = Buffer.alloc(0); return Buffer.concat(output); } length = Number(big); headerLength = 10; }
      if (length > 1024 * 1024) { this.onUnsupportedFrame('frame_exceeds_interception_limit'); this.passthrough = true; output.push(this.buffer); this.buffer = Buffer.alloc(0); return Buffer.concat(output); }
      const masked = (second & 0x80) !== 0; headerLength += masked ? 4 : 0;
      if (this.buffer.length < headerLength + length) break;
      const frame = this.buffer.subarray(0, headerLength + length); this.buffer = this.buffer.subarray(headerLength + length);
      if ((first & 0x0f) === 1 && !(first & 0x80)) this.onUnsupportedFrame('fragmented_server_message_not_interceptable');
      if ((first & 0x80) && (first & 0x0f) === 1 && !masked) {
        let message;
        try { message = JSON.parse(frame.subarray(headerLength).toString('utf8')); } catch {}
        if (message && message.id !== undefined && message.method === 'item/commandExecution/requestApproval') {
          let action = null;
          const requestKey = `${typeof message.id}:${String(message.id)}`;
          if (this.autoDeclinedIds.has(requestKey)) this.onUnsupportedFrame('duplicate_approval_request_id');
          else {
            await new Promise(resolve => setImmediate(resolve));
            try { action = await this.onServerRequest(message, { connectionId: this.connectionId }); } catch {}
          }
          if (action?.intervention_decision === 'decline') {
            try { this.sendToServer(encodeClientTextFrame(JSON.stringify({ id: message.id, result: { decision: 'decline' } }))); }
            catch {
              this.onUnsupportedFrame('intervention_response_send_failed');
              try { await this.onInterventionFailure(message, action, { connectionId: this.connectionId }); }
              catch { this.onGateFault('intervention_failure_recording_failed'); }
              output.push(frame);
              continue;
            }
            this.autoDeclinedIds.add(requestKey);
            try { await this.onIntervention(message, action, { connectionId: this.connectionId }); }
            catch { this.onGateFault('intervention_result_recording_failed'); }
            continue;
          }
        }
      }
      output.push(frame);
    }
    return Buffer.concat(output);
    } catch {
      this.onGateFault('server_request_gate_parse_failed');
      this.passthrough = true;
      if (this.buffer.length) output.push(this.buffer);
      this.buffer = Buffer.alloc(0);
      return Buffer.concat(output);
    }
  }
  _flush(callback) { if (this.buffer.length) this.push(this.buffer); this.buffer = Buffer.alloc(0); callback(); }
}

function codexSocketLinkTarget(socketPath, { requireSocket = true } = {}) {
  const link = fs.readlinkSync(socketPath);
  if (!path.isAbsolute(link)) throw new Error('Codex App Server socket link must use an absolute target');
  const target = path.resolve(path.dirname(socketPath), link);
  const directory = path.dirname(target);
  const uid = typeof process.getuid === 'function' ? process.getuid() : null;
  if (!path.isAbsolute(target) || uid === null || path.basename(directory) !== `codex-daemon-${uid}` || !/^[0-9a-f]{64}$/.test(path.basename(target))) throw new Error('Codex App Server socket link failed target validation');
  try {
    const directoryInfo = fs.lstatSync(directory);
    if (!directoryInfo.isDirectory() || directoryInfo.isSymbolicLink() || directoryInfo.uid !== uid || (directoryInfo.mode & 0o077) !== 0) throw new Error('Codex App Server socket directory is unsafe');
  } catch (error) { if (error.code !== 'ENOENT' || requireSocket) throw error; }
  if (requireSocket) {
    const socketInfo = fs.lstatSync(target);
    if (!socketInfo.isSocket() || socketInfo.isSymbolicLink() || socketInfo.uid !== uid) throw new Error('Codex App Server link target is not a user-owned Unix socket');
  }
  return target;
}

function safeSocketUnlink(socketPath) {
  try {
    const info = fs.lstatSync(socketPath);
    if (typeof process.getuid === 'function' && info.uid !== process.getuid()) throw new Error('refusing to remove an unexpected App Server socket');
    if (info.isSymbolicLink()) codexSocketLinkTarget(socketPath, { requireSocket: false });
    else if (!info.isSocket()) throw new Error('refusing to remove an unexpected App Server socket');
    fs.unlinkSync(socketPath);
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
}

function waitForExit(child, milliseconds) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);
  return new Promise(resolve => {
    const timer = setTimeout(() => { cleanup(); resolve(false); }, milliseconds);
    const done = () => { cleanup(); resolve(true); };
    const cleanup = () => { clearTimeout(timer); child.off('exit', done); };
    child.once('exit', done);
  });
}

class AppServerRuntime {
  constructor({ directory, upstreamSocket, bridgeSocket, serverProcess, listener, onConnection, onMessage, onGap, onServerRequest, onIntervention, onInterventionFailure, agentVersion, captureMode, sessionId, createConnection = socketPath => net.createConnection(socketPath) }) {
    this.directory = directory;
    this.upstreamSocket = upstreamSocket;
    this.bridgeSocket = bridgeSocket;
    this.serverProcess = serverProcess;
    this.listener = listener;
    this.onConnection = onConnection;
    this.onMessage = onMessage;
    this.onGap = onGap;
    this.onServerRequest = onServerRequest;
    this.onIntervention = onIntervention;
    this.onInterventionFailure = onInterventionFailure;
    this.agentVersion = agentVersion;
    this.captureMode = captureMode;
    this.sessionId = sessionId;
    this.createConnection = createConnection;
    this.connections = new Set();
    this.connected = false;
    this.closed = false;
    this.observationComplete = true;
  }

  static async start({ executable, cwd, sessionId, agentVersion, captureMode, onEvent, onGap = () => {}, onConnection = () => {}, onServerRequest, onIntervention, onInterventionFailure }) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'agenzer-as-'));
    fs.chmodSync(directory, 0o700);
    const upstreamSocket = path.join(directory, 'u.sock');
    const bridgeSocket = path.join(directory, 'b.sock');
    const serverProcess = spawn(executable, ['app-server', '--listen', `unix://${upstreamSocket}`], { cwd, stdio: ['ignore', 'ignore', 'inherit'], env: process.env, detached: false });
    const runtime = new AppServerRuntime({ directory, upstreamSocket, bridgeSocket, serverProcess, listener: null, onConnection, onMessage: onEvent, onGap, onServerRequest, onIntervention, onInterventionFailure, agentVersion, captureMode, sessionId });
    serverProcess.once('exit', (code, signal) => {
      if (!runtime.closed) {
        onConnection({ state: 'app_server_exited', code, signal });
        for (const socket of runtime.connections) socket.destroy();
      }
    });
    try {
      await runtime.waitForUpstreamSocket();
      await runtime.listen();
      return runtime;
    } catch (error) {
      await runtime.close().catch(() => {});
      throw error;
    }
  }

  async waitForUpstreamSocket() {
    const until = Date.now() + STARTUP_TIMEOUT_MS;
    while (Date.now() < until) {
      if (this.serverProcess.exitCode !== null || this.serverProcess.signalCode !== null) throw new Error('Codex App Server exited before its socket became ready');
      try {
        const info = fs.lstatSync(this.upstreamSocket);
        if (typeof process.getuid === 'function' && info.uid !== process.getuid()) throw new Error('Codex App Server created an unsafe socket endpoint');
        if (info.isSymbolicLink()) codexSocketLinkTarget(this.upstreamSocket);
        else if (!info.isSocket()) throw new Error('Codex App Server created an unsafe socket endpoint');
        return;
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    throw new Error('Codex App Server socket startup timed out');
  }

  listen() {
    return new Promise((resolve, reject) => {
      const listener = net.createServer({ allowHalfOpen: false }, client => this.accept(client));
      listener.maxConnections = 1;
      this.listener = listener;
      listener.once('error', reject);
      listener.listen(this.bridgeSocket, () => {
        listener.off('error', reject);
        try { fs.chmodSync(this.bridgeSocket, 0o600); }
        catch (error) { listener.close(); reject(error); return; }
        const info = fs.lstatSync(this.bridgeSocket);
        if (!info.isSocket() || info.isSymbolicLink() || (typeof process.getuid === 'function' && info.uid !== process.getuid())) { listener.close(); reject(new Error('AgenZer App Server socket failed ownership validation')); return; }
        resolve();
      });
    });
  }

  accept(client) {
    if (this.closed || this.connected) { client.destroy(); return; }
    this.connected = true;
    const upstream = this.createConnection(this.upstreamSocket);
    const connectionId = crypto.randomUUID();
    this.connections.add(client); this.connections.add(upstream);
    const adapter = new CodexAppServerAdapter({ sessionId: this.sessionId, agentVersion: this.agentVersion, captureMode: this.captureMode, connectionId }, this.onMessage, gap => { this.observationComplete = false; this.onGap(gap); });
    const responseGate = new ServerRequestGate({
      connectionId,
      onUnsupportedFrame: reason => { this.observationComplete = false; this.onGap({ direction: 'server_to_client', reason }); },
      onGateFault: reason => { this.observationComplete = false; this.onGap({ direction: 'server_to_client', reason }); },
      onGateStatus: state => this.onConnection({ state: 'response_gate', ...state, connection_id: connectionId }),
      onServerRequest: (request, context) => this.onServerRequest?.(request, { ...context, observationComplete: this.observationComplete }),
      onIntervention: (request, action, context) => this.onIntervention?.(request, action, context),
      onInterventionFailure: (request, action, context) => this.onInterventionFailure?.(request, action, context),
      sendToServer: frame => { if (upstream.destroyed) throw new Error('App Server connection is closed'); upstream.write(frame); }
    });
    this.onConnection({ state: 'connecting' });
    upstream.once('connect', () => {
      if (this.closed || client.destroyed) { upstream.destroy(); return; }
      this.onConnection({ state: 'connected', connection_id: connectionId });
      client.pipe(upstream);
      if (typeof this.onServerRequest === 'function') upstream.pipe(responseGate).pipe(client);
      else upstream.pipe(client);
    });
    client.on('data', chunk => adapter.push('client_to_server', chunk));
    upstream.on('data', chunk => {
      adapter.push('server_to_client', chunk);
      if (adapter.server.lossReported || adapter.client.lossReported) this.observationComplete = false;
    });
    const fail = reason => {
      if (!client.destroyed) client.destroy();
      if (!upstream.destroyed) upstream.destroy();
      this.connections.delete(client); this.connections.delete(upstream);
      if (this.connected) { this.connected = false; if (!this.closed) this.onConnection({ state: 'disconnected', reason }); }
    };
    client.once('error', error => fail(error.code || 'client_socket_error'));
    upstream.once('error', error => fail(error.code || 'upstream_socket_error'));
    client.once('close', () => fail('client_disconnected'));
    upstream.once('close', () => fail('upstream_disconnected'));
  }

  get socketUrl() { return `unix://${this.bridgeSocket}`; }

  async close() {
    if (this.closed) return;
    this.closed = true;
    for (const socket of this.connections) socket.destroy();
    this.connections.clear();
    this.listener?.close();
    if (this.serverProcess.exitCode === null && this.serverProcess.signalCode === null) {
      this.serverProcess.kill('SIGTERM');
      if (!await waitForExit(this.serverProcess, PROCESS_STOP_TIMEOUT_MS)) {
        this.serverProcess.kill('SIGKILL');
        if (!await waitForExit(this.serverProcess, PROCESS_STOP_TIMEOUT_MS)) throw new Error('Codex App Server did not exit after SIGKILL');
      }
    }
    safeSocketUnlink(this.bridgeSocket);
    safeSocketUnlink(this.upstreamSocket);
    const info = fs.lstatSync(this.directory);
    if (!info.isDirectory() || info.isSymbolicLink() || (typeof process.getuid === 'function' && info.uid !== process.getuid())) throw new Error('refusing to remove an unexpected App Server runtime directory');
    fs.rmdirSync(this.directory);
  }
}

module.exports = { AppServerRuntime, ServerRequestGate, encodeClientTextFrame, STARTUP_TIMEOUT_MS, safeSocketUnlink, codexSocketLinkTarget };
