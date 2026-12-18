'use strict';

/**
 * Owns Codex App Server process/socket and per-connection Thread/Turn state.
 * RPC parsing and internal request correlation are delegated to
 * app-server-rpc-gate.js; this module owns runtime lifecycle and the
 * AppServerRuntime interface.
 */
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { classifyTurnOutcome, mergeTurnState } = require('../../packages/analysis-core/turn-outcome');
const { spawn } = require('node:child_process');
const { CodexAppServerAdapter } = require('../monitor/codex-app-server');
const { ServerRequestGate, encodeClientTextFrame } = require('./app-server-rpc-gate');

// --- Runtime limits and validated socket helpers ---
const STARTUP_TIMEOUT_MS = 8000;
const PROCESS_STOP_TIMEOUT_MS = 1500;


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

// --- App Server process and connection lifecycle ---
class AppServerRuntime {
  constructor({ directory, upstreamSocket, bridgeSocket, serverProcess, listener, onConnection, onMessage, onGap, onServerRequest, onIntervention, onInterventionFailure, onTurnInterruption = () => {}, agentVersion, captureMode, sessionId, createConnection = socketPath => net.createConnection(socketPath) }) {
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
    this.onTurnInterruption = onTurnInterruption;
    this.agentVersion = agentVersion;
    this.captureMode = captureMode;
    this.sessionId = sessionId;
    this.createConnection = createConnection;
    this.connections = new Set();
    this.connected = false;
    this.closed = false;
    this.observationComplete = true;
    this.turnStates = new Map();
    this.interruptionRecords = new Map();
    this.activeConnection = null;
  }

  static async start({ executable, cwd, sessionId, agentVersion, captureMode, onEvent, onGap = () => {}, onConnection = () => {}, onServerRequest, onIntervention, onInterventionFailure, onTurnInterruption }) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'agenzer-as-'));
    fs.chmodSync(directory, 0o700);
    const upstreamSocket = path.join(directory, 'u.sock');
    const bridgeSocket = path.join(directory, 'b.sock');
    const serverProcess = spawn(executable, ['app-server', '--listen', `unix://${upstreamSocket}`], { cwd, stdio: ['ignore', 'ignore', 'inherit'], env: process.env, detached: false });
    const runtime = new AppServerRuntime({ directory, upstreamSocket, bridgeSocket, serverProcess, listener: null, onConnection, onMessage: onEvent, onGap, onServerRequest, onIntervention, onInterventionFailure, onTurnInterruption, agentVersion, captureMode, sessionId });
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
    // The TUI can send its upgrade request before the upstream socket connects.
    // Keep those bytes queued until pipe() is installed, while still observing them.
    client.pause();
    this.connected = true;
    const upstream = this.createConnection(this.upstreamSocket);
    const connectionId = crypto.randomUUID();
    this.connections.add(client); this.connections.add(upstream);
    const adapter = new CodexAppServerAdapter({ sessionId: this.sessionId, agentVersion: this.agentVersion, captureMode: this.captureMode, connectionId }, event => {
      this.observeTurnEvent(event, connectionId);
      this.onMessage(event);
    }, gap => { this.observationComplete = false; this.onGap(gap); });
    const responseGate = new ServerRequestGate({
      connectionId,
      onUnsupportedFrame: reason => { this.observationComplete = false; this.onGap({ direction: 'server_to_client', reason }); },
      onGateFault: reason => { this.observationComplete = false; this.onGap({ direction: 'server_to_client', reason }); },
      onGateStatus: state => this.onConnection({ state: 'response_gate', ...state, connection_id: connectionId }),
      onServerRequest: (request, context) => this.onServerRequest?.(request, { ...context, observationComplete: this.observationComplete }),
      onIntervention: (request, action, context) => this.onIntervention?.(request, action, context),
      onInterventionFailure: (request, action, context) => this.onInterventionFailure?.(request, action, context),
      isRpcIdInUse: key => adapter.context.pendingClientRequests.has(key),
      sendToServer: frame => { if (upstream.destroyed) throw new Error('App Server connection is closed'); upstream.write(frame); }
    });
    this.activeConnection = { connectionId, client, upstream, adapter, responseGate };
    this.onConnection({ state: 'connecting' });
    upstream.once('connect', () => {
      if (this.closed || client.destroyed) { upstream.destroy(); return; }
      this.onConnection({ state: 'connected', connection_id: connectionId });
      client.pipe(upstream);
      upstream.pipe(responseGate).pipe(client);
    });
    client.on('data', chunk => adapter.push('client_to_server', chunk));
    upstream.on('data', chunk => {
      adapter.push('server_to_client', chunk);
      if (adapter.server.lossReported || adapter.client.lossReported) this.observationComplete = false;
    });
    const fail = reason => {
      responseGate.closePending(reason || 'App Server connection closed');
      if (!client.destroyed) client.destroy();
      if (!upstream.destroyed) upstream.destroy();
      this.connections.delete(client); this.connections.delete(upstream);
      if (this.connected) { this.connected = false; this.activeConnection = null; if (!this.closed) this.onConnection({ state: 'disconnected', reason }); }
    };
    client.once('error', error => fail(error.code || 'client_socket_error'));
    upstream.once('error', error => fail(error.code || 'upstream_socket_error'));
    client.once('close', () => fail('client_disconnected'));
    upstream.once('close', () => fail('upstream_disconnected'));
  }

  // --- Connection-local Thread and Turn state ---
  observeTurnEvent(event, connectionId) {
    if (!event || event.session_id !== this.sessionId) return;
    const turnId = event.correlation?.turn_id, threadId = event.native_session_id;
    if (event.event_type === 'USER_PROMPT' && typeof threadId === 'string' && typeof turnId === 'string') {
      const current = this.turnStates.get(`${connectionId}\0${threadId}\0${turnId}`);
      if (current?.state === 'RUNNING') current.invalidatedAt = event.observed_at;
    }
    if (typeof threadId !== 'string' || typeof turnId !== 'string' || !['TURN_STARTED', 'TURN_COMPLETED', 'TURN_INTERRUPTED', 'TURN_FAILED', 'TURN_STATUS_UNKNOWN'].includes(event.event_type)) return;
    const key = `${connectionId}\0${threadId}\0${turnId}`;
    const previous = this.turnStates.get(key) || null;
    const classification = classifyTurnOutcome(event);
    const merged = mergeTurnState(previous, event, classification);
    const current = { ...(merged || {}), sessionId: this.sessionId, connectionId, threadId, turnId };
    if (event.event_type === 'TURN_STARTED' && current.state === 'RUNNING') current.userInitiated = event.metadata?.user_initiated_turn === true;
    if (merged !== previous) current.updatedAt = event.observed_at;
    this.turnStates.set(key, current);
    const terminal = classification.terminal_observed;
    if (terminal && merged !== previous) {
      const request = this.interruptionRecords.get(key);
      if (request && !['INTERRUPTED', 'ALREADY_COMPLETED'].includes(request.state)) {
        request.state = current.state === 'INTERRUPTED' ? 'INTERRUPTED'
          : current.state === 'COMPLETED' ? 'ALREADY_COMPLETED'
            : current.state === 'FAILED' ? 'INTERRUPT_FAILED' : 'INTERRUPT_OUTCOME_UNKNOWN';
        request.confirmedAt = current.state === 'INTERRUPTED' ? event.observed_at : null;
        request.terminalEventId = event.event_id;
        this.onTurnInterruption(request);
      }
    }
  }

  getTurnState({ sessionId = this.sessionId, connectionId, threadId, turnId } = {}) {
    if (sessionId !== this.sessionId || typeof connectionId !== 'string' || typeof threadId !== 'string' || typeof turnId !== 'string') return { state: 'UNKNOWN', outcome: 'NO_TERMINAL_OBSERVED' };
    return this.turnStates.get(`${connectionId}\0${threadId}\0${turnId}`) || { state: 'UNKNOWN', outcome: 'NO_TERMINAL_OBSERVED', sessionId, connectionId, threadId, turnId };
  }

  /**
   * Request interruption only for the exact active session, connection,
   * Thread, and running Turn. Lifecycle events, not RPC acknowledgement,
   * determine whether interruption actually completed.
   */
  requestTurnInterrupt({ sessionId = this.sessionId, connectionId, threadId, turnId, reason, predictionId = null, score = null, threshold = null, observationQuality = null, simulation = false } = {}) {
    const now = () => new Date().toISOString();
    if (typeof threadId !== 'string' || !threadId || typeof turnId !== 'string' || !turnId || typeof reason !== 'string' || !reason || reason.length > 128) return { state: 'UNKNOWN', sessionId, connectionId: connectionId || null, threadId: threadId || null, turnId: turnId || null };
    if (sessionId !== this.sessionId || !this.activeConnection || connectionId !== this.activeConnection.connectionId || this.activeConnection.client.destroyed || this.activeConnection.upstream.destroyed) {
      return { state: 'UNKNOWN', sessionId, connectionId: connectionId || null, threadId: threadId || null, turnId: turnId || null };
    }
    const key = `${connectionId}\0${threadId}\0${turnId}`;
    const existing = this.interruptionRecords.get(key);
    if (existing) return existing;
    const turn = this.turnStates.get(key);
    if (!turn || turn.state !== 'RUNNING') return { ...turn, state: turn?.state === 'COMPLETED' ? 'ALREADY_COMPLETED' : turn?.state || 'UNKNOWN' };
    const record = {
      state: 'INTERRUPT_REQUESTED', sessionId, connectionId, threadId, turnId,
      predictionId: typeof predictionId === 'string' ? predictionId : null,
      score: Number.isFinite(score) ? score : null, threshold: Number.isFinite(threshold) ? threshold : null,
      reason, requestedAt: now(), rpcRequestId: null, rpcResponseAt: null, confirmedAt: null, terminalEventId: null,
      threadClassification: turn.userInitiated === true ? 'user_task' : 'unclassified',
      observationQuality: typeof observationQuality === 'string' ? observationQuality : null,
      simulation: simulation === true
    };
    this.interruptionRecords.set(key, record);
    this.onTurnInterruption(record);
    let rpc;
    try { rpc = this.activeConnection.responseGate.sendInternalRequest('turn/interrupt', { threadId, turnId }); }
    catch (error) {
      record.state = 'INTERRUPT_FAILED'; record.failureReason = error.message; this.onTurnInterruption(record); return record;
    }
    record.rpcRequestId = rpc.id;
    // The RPC response acknowledges the request; only the matching turn event confirms interruption.
    rpc.promise.then(() => {
      record.rpcResponseAt = now();
      if (record.state === 'INTERRUPT_REQUESTED') { record.state = 'INTERRUPT_ACKNOWLEDGED'; this.onTurnInterruption(record); }
      else if (['INTERRUPTED', 'ALREADY_COMPLETED'].includes(record.state)) this.onTurnInterruption({ ...record, eventType: 'TURN_INTERRUPTION_RPC_RESPONSE' });
    }, error => {
      record.rpcResponseAt = now(); record.failureReason = error.message;
      const latest = this.turnStates.get(key)?.state;
      record.state = latest === 'COMPLETED' ? 'ALREADY_COMPLETED' : latest === 'INTERRUPTED' ? 'INTERRUPTED' : latest === 'FAILED' ? 'INTERRUPT_FAILED' : latest && latest !== 'RUNNING' ? 'INTERRUPT_OUTCOME_UNKNOWN' : 'INTERRUPT_FAILED';
      this.onTurnInterruption(record);
    });
    return record;
  }

  get socketUrl() { return `unix://${this.bridgeSocket}`; }

  // --- Runtime teardown ---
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

// --- Compatibility interface ---
module.exports = { AppServerRuntime, ServerRequestGate, encodeClientTextFrame, STARTUP_TIMEOUT_MS, safeSocketUnlink, codexSocketLinkTarget };
