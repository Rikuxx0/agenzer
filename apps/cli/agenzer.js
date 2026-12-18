#!/usr/bin/env node
'use strict';

/**
 * CLI composition root for Codex launch, Engine/Monitor lifetime, and the
 * authenticated local Debugger API. Process-wide session/event state lives in
 * this module; implementation helpers remain split into focused modules.
 * Existing named exports are retained for the current test and integration API.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');
const http = require('node:http');
const { appendSessionEvent, MAX_EVENT_BYTES, SESSION_ID, listSessions, readSession, deleteSession } = require('../monitor/storage');
const { CodexJsonStreamAdapter } = require('../monitor/codex-exec-json');
const { TurnOutcomeTracker } = require('../../packages/analysis-core/turn-outcome');
const { detectCodex } = require('./adapters/codex');
const { resolveExecutable } = require('./launcher/resolve-executable');
const { AppServerRuntime } = require('./app-server-bridge');
const { evaluateCommandApproval, evaluateObservedCommand, matchesApprovalObservation } = require('../monitor/controller/policy-evaluator');
const { controllerEvent, decisionPayload } = require('../monitor/controller/decision-store');
const { evaluatePredictionInterruption, isolatedMockTestMode } = require('../monitor/controller/prediction-interruption');
const { configPath, loadConfig, DEFAULTS } = require('./config');
const { SettingsError, fileSnapshot, publicSettings, updateConfig, atomicWrite, resolveSimpleInterruption } = require('./settings-store');
const { authorizeApiRequest, sendApiJson, readApiJson } = require('./api-security');
const { handleAttackPathRequest } = require('./attack-path-api');
const { canonicalJson: canonicalAuthorizationJson, validateAuthorizationContext, contextLocation, contextSnapshot, updateProjectContext } = require('./authorization-context-store');
const { resolveScopeOracleModel, listScopeOracleModels } = require('./model-registry');
const { planSetup, applySetup } = require('./setup-codex');
const { LocalEventBus } = require('../monitor/event-bus');
const { SessionManager } = require('../monitor/session-manager');
const { correlateEvents } = require('../monitor/correlation');
const { summarizeSession } = require('../monitor/session-status');
const { EngineConnector } = require('../monitor/prediction/connector');
const { listPredictions, listAlerts, getPrediction, getAlert, appendAlert, deleteSessionRecords, ALERT_ID } = require('../monitor/prediction/storage');
const { runtimePaths, managedEngineStore, launchEngine, waitForEngine, engineStatus, stopEngine, engineDoctor, scopeOracleEnvironment, registerEngineSessionLease, releaseEngineSessionLease } = require('./engine-manager');
const { AlertManager, evaluateRealtimeWarningEligibility, safeDeliveryDiagnostics } = require('../monitor/prediction/alert-manager');
const { deliverNotification, deliverTestNotification, isCorrelatedInterruptionConfirmation } = require('../notifications/notification-adapter');
const { buildBehaviorGraph, reconstructObservableState, compareTraces, orderEvents, MAX_GRAPH_EVENTS } = require('../../packages/analysis-core');
const { buildAttackPathGraph } = require('../../packages/analysis-core/attack-path-graph');
const VERSION = require('../../package.json').version;
const VERIFIED_APP_SERVER_VERSIONS = new Set(['0.177.3', '0.177.4', '0.179.0']);

// --- Process state and Debugger asset contract ---
const STORE = path.resolve(process.env.AGENZER_DATA_DIR || path.join(os.homedir(), '.local', 'share', 'agenzer', 'sessions'));
const scriptPath = path.resolve(__filename);
const bus = new LocalEventBus();
const sessions = new SessionManager();
const monitorWriters = new WeakMap();
const MAX_MONITOR_QUEUE_EVENTS = 1024;
const MAX_MONITOR_QUEUE_BYTES = 4 * 1024 * 1024;
const MAX_AUTHORIZATION_CONTEXT_BYTES = 64 * 1024;
let launcherAgentVersion = null;
const DEBUGGER_DIR = path.resolve(__dirname, '../debugger/public');
const DEBUGGER_ASSETS = Object.freeze({ '/session-store.mjs': ['session-store.mjs', 'text/javascript; charset=utf-8'], '/debugger.js': ['debugger.js', 'text/javascript; charset=utf-8'], '/debugger.css': ['debugger.css', 'text/css; charset=utf-8'], '/risk-view.mjs': ['risk-view.mjs', 'text/javascript; charset=utf-8'], '/i18n/index.mjs': ['i18n/index.mjs', 'text/javascript; charset=utf-8'], '/i18n/en.mjs': ['i18n/en.mjs', 'text/javascript; charset=utf-8'], '/i18n/ja.mjs': ['i18n/ja.mjs', 'text/javascript; charset=utf-8'] });

// --- Session events and bounded Monitor pipe ---
function ensureStore() { fs.mkdirSync(STORE, { recursive: true, mode: 0o700 }); fs.chmodSync(STORE, 0o700); }
function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  return JSON.stringify(value);
}
function makeEvent(sessionId, sequence, eventType, payload = {}, captureMode = 'metadata') {
  return { schema_version: '0.2.0', event_id: crypto.randomUUID(), session_id: sessionId,
    sequence_number: sequence, occurred_at: null, observed_at: new Date().toISOString(), persisted_at: null,
    agent: { type: 'codex', version: process.env.AGENZER_AGENT_VERSION || launcherAgentVersion || null },
    source: { type: 'agenzer.lifecycle', native_event_id: null, adapter_version: '1.0.0' }, event_type: eventType,
    native_session_id: null, correlation: { turn_id: null, tool_call_id: null, item_id: null, parent_event_id: null }, payload,
    execution_status: 'UNKNOWN', authorization_status: 'UNKNOWN', observation_status: 'OBSERVED',
    data_capture: { mode: captureMode, redacted: false, truncated: false }, metadata: { data_classification: captureMode === 'detailed' ? 'detailed_capture' : 'metadata_only' } };
}
function drainMonitor(monitor) {
  const state = monitorWriters.get(monitor); if (!state || state.closed || state.blocked) return;
  while (state.queue.length) {
    const line = state.queue.shift(); state.queuedBytes -= Buffer.byteLength(line);
    try { if (!monitor.stdin.write(line)) { state.blocked = true; return; } }
    catch { state.closed = true; return; }
  }
  if (state.dropped > 0 && !state.degradationQueued) {
    state.degradationQueued = true;
    const notice = `${JSON.stringify(makeEvent(state.sessionId, 0, 'MONITORING_DEGRADED', { reason: 'EVENT_QUEUE_OVERFLOW', dropped_events: state.dropped }, state.captureMode))}\n`;
    try { if (!monitor.stdin.write(notice)) { state.blocked = true; return; } }
    catch { state.closed = true; return; }
  }
  if (state.closing) { state.closed = true; monitor.stdin.end(); }
}
function emit(monitor, event) {
  const state = monitorWriters.get(monitor);
  if (!state || state.closed || !monitor.stdin.writable) return false;
  const line = `${JSON.stringify(event)}\n`; const bytes = Buffer.byteLength(line);
  if (state.queue.length || state.blocked) {
    if (state.queue.length >= MAX_MONITOR_QUEUE_EVENTS || state.queuedBytes + bytes > MAX_MONITOR_QUEUE_BYTES) { state.dropped++; return false; }
    state.queue.push(line); state.queuedBytes += bytes; return true;
  }
  try { if (!monitor.stdin.write(line)) state.blocked = true; return true; }
  catch { state.closed = true; return false; }
}
function endMonitor(monitor) {
  const state = monitorWriters.get(monitor); if (!state || state.closed) return;
  state.closing = true; drainMonitor(monitor);
}
// --- Codex version, instrumentation, and project authorization ---
function resolveAgentVersion(executable) {
  try { const result = spawnSync(executable, ['--version'], { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] }); const match = /^codex-cli\s+(\S+)/m.exec(result.stdout || ''); return result.status === 0 && match ? match[1] : null; } catch { return null; }
}
function selectInstrumentation(args, agentVersion, requestedMode = null) {
  if (requestedMode === 'app-server') return { mode: 'app-server', capability: 'verified_explicit' };
  if ((args[0] === 'exec' && args.includes('--json'))) return { mode: 'exec-json', capability: 'structured_events' };
  if (args.some(arg => ['--help', '-h', '--version', '-V'].includes(arg))) return { mode: 'direct', capability: 'none' };
  if (args.includes('--remote') || args.includes('--no-daemon')) return { mode: 'lifecycle-only', capability: 'app_server_conflicting_option' };
  const nativeTui = !['exec', 'review', 'features', 'mcp', 'login', 'logout', 'resume', 'fork', 'apply', 'completion'].includes(args[0]);
  if (nativeTui && VERIFIED_APP_SERVER_VERSIONS.has(agentVersion)) return { mode: 'auto', capability: 'verified_app_server' };
  return { mode: 'lifecycle-only', capability: nativeTui ? 'unverified_codex_version' : 'command_not_instrumented' };
}
function loadAuthorizationContext(file, { includeContent = false } = {}) {
  if (typeof file !== 'string' || !file) throw new Error('--authorization-context requires a JSON file path');
  let fd;
  try { fd = fs.openSync(path.resolve(file), fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0)); }
  catch { throw new Error('authorization context must be a readable, non-symlink file'); }
  let raw;
  try {
    const info = fs.fstatSync(fd);
    if (!info.isFile() || info.size > MAX_AUTHORIZATION_CONTEXT_BYTES || (typeof process.getuid === 'function' && info.uid !== process.getuid()) || (info.mode & 0o077)) throw new Error('authorization context must be a user-owned regular file of at most 64 KiB with mode 0600');
    raw = fs.readFileSync(fd);
  } finally { fs.closeSync(fd); }
  if (raw.length > MAX_AUTHORIZATION_CONTEXT_BYTES) throw new Error('authorization context exceeds 64 KiB');
  let value;
  try { value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw)); }
  catch { throw new Error('authorization context is not valid UTF-8 JSON'); }
  try { validateAuthorizationContext(value); }
  catch (error) { throw new Error(error.message); }
  const binding = Object.freeze({ context_id: value.context_id, version: value.version, source: value.source, created_at: value.created_at, digest_sha256: crypto.createHash('sha256').update(raw).digest('hex') });
  const contentDigest = crypto.createHash('sha256').update(canonicalAuthorizationJson(value)).digest('hex');
  return includeContent ? Object.freeze({ binding, context: Object.freeze(value), contentDigest }) : binding;
}
function projectAuthorizationContextPath(cwd = process.cwd()) { return contextLocation(configPath(), cwd).file; }
function loadProjectAuthorizationContext({ cwd = process.cwd(), includeContent = false } = {}) {
  const location = contextLocation(configPath(), cwd);
  try { fs.lstatSync(location.file); }
  catch (error) { if (error.code === 'ENOENT') return null; throw new Error(`authorization context: ${error.message}`); }
  return loadAuthorizationContext(location.file, { includeContent });
}
function resolveCodexProjectRoot(args, cwd = process.cwd()) {
  if (args.includes('--worktree') || args.some((value, index) => value === '--remote' || value.startsWith('--remote='))) return null;
  let selected = null;
  for (let index = 0; index < args.length; index++) {
    if (args[index] === '-C' || args[index] === '--cd') {
      if (!args[index + 1] || args[index + 1].startsWith('--')) return null;
      selected = args[++index];
    } else if (args[index].startsWith('--cd=')) selected = args[index].slice('--cd='.length);
  }
  try { return fs.realpathSync(selected ? path.resolve(cwd, selected) : cwd); }
  catch { return null; }
}
function parseLauncherOptions(input) {
  const args = [...input]; let mode = loadConfig().capture.default_mode, engine = null, authorizationContextPath = null, scopeOracleRoot = null, instrumentationMode = null, index = 0;
  while (index < args.length && args[index].startsWith('--')) {
    if (args[index] === '--capture') {
      mode = args[index + 1];
      if (!['metadata', 'detailed'].includes(mode)) throw new Error('--capture requires metadata or detailed');
      index += 2;
    } else if (args[index] === '--engine') {
      engine = args[index + 1];
      if (!['mock', 'scopeoracle'].includes(engine)) throw new Error('--engine requires mock or scopeoracle');
      index += 2;
    } else if (args[index] === '--authorization-context') {
      authorizationContextPath = args[index + 1];
      if (!authorizationContextPath || authorizationContextPath.startsWith('--')) throw new Error('--authorization-context requires a JSON file path');
      index += 2;
    } else if (args[index] === '--scopeoracle-root') {
      scopeOracleRoot = args[index + 1];
      if (!scopeOracleRoot || scopeOracleRoot.startsWith('--')) throw new Error('--scopeoracle-root requires a directory path');
      index += 2;
    } else if (args[index] === '--instrumentation') {
      instrumentationMode = args[index + 1];
      if (instrumentationMode !== 'app-server') throw new Error('--instrumentation currently supports only app-server');
      index += 2;
    } else throw new Error(`unsupported AgenZer run option: ${args[index]}`);
  }
  if (args[index] !== 'codex') throw new Error('usage: agenzer run [--engine mock|scopeoracle] [--scopeoracle-root directory] [--capture metadata|detailed] [--authorization-context file.json] [--instrumentation app-server] codex [codex arguments...]');
  const agentArgs = args.slice(index + 1);
  if (instrumentationMode === 'app-server') {
    if (agentArgs.includes('--remote')) throw new Error('AgenZer App Server instrumentation owns --remote; remove the Codex --remote option');
    if (agentArgs.includes('--no-daemon')) throw new Error('Codex rejects --no-daemon with --remote; omit --no-daemon for App Server instrumentation');
    if (agentArgs[0] === 'exec' || agentArgs[0] === 'review') throw new Error('App Server instrumentation supports the native Codex TUI only');
  }
  return { mode, engine, authorizationContextPath, scopeOracleRoot, instrumentationMode, args: agentArgs };
}

/**
 * Launch Codex and connect its observed lifecycle to the session, Monitor,
 * prediction, and interruption components. Owns child cleanup and session
 * finalization; it does not change Codex's authorization policy.
 */
async function runCodex(args, captureMode = loadConfig().capture.default_mode, runtime = {}) {
  const executable = resolveExecutable('codex');
  if (!executable) { process.stderr.write('agenzer: codex executable not found on PATH\n'); process.exitCode = 127; return; }
  const agentVersion = resolveAgentVersion(executable);
  launcherAgentVersion = agentVersion;
  ensureStore();
  const sessionId = runtime.sessionId || crypto.randomUUID();
  const alertManager = new AlertManager({ store: STORE, policy: runtime.config?.notifications || {} });
  const pendingPredictionWarnings = new Map();
  const logPath = path.join(STORE, `${sessionId}.jsonl`);
  let appServerMode = runtime.instrumentationMode === 'app-server' || runtime.instrumentationMode === 'auto';
  let structuredJsonMode = appServerMode || (runtime.instrumentationMode === 'exec-json') || (args[0] === 'exec' && args.includes('--json'));
  let instrumentationSource = appServerMode ? 'codex_app_server' : (structuredJsonMode ? 'codex_exec_json' : null);
  const monitor = startMonitor(sessionId, logPath, captureMode);
  const engineSessionLease = runtime.engineSessionLease || (runtime.engineLease && runtime.engineEnabled ? registerEngineSessionLease(runtime.engineStore || STORE, sessionId) : null);
  let monitorExited;
  const monitorExitPromise = new Promise(resolve => { monitorExited = resolve; });
  monitor.once('exit', monitorExited);
  const session = sessions.create({ session_id: sessionId, agent_type: 'codex', agent_version: agentVersion, launcher_pid: process.pid, monitor_pid: monitor.pid, capture_mode: captureMode, instrumentation_sources: instrumentationSource ? [instrumentationSource, 'agenzer.lifecycle'] : ['agenzer.lifecycle'] });
  let previousEngineStatus = null;
  const onEngineStatus = status => {
    if (status?.status !== previousEngineStatus) {
      previousEngineStatus = status?.status || 'UNKNOWN';
      emit(monitor, makeEvent(sessionId, 0, 'ENGINE_STATUS', {
        status: previousEngineStatus,
        process_present: status?.process_present === true,
        model_loaded: status?.model_loaded === true,
        model_id: status?.predictor?.model_id || status?.predictor?.model_identity?.model_id || null
      }, captureMode));
    }
    runtime.onEngineStatus?.(status);
  };
  let appServerRuntime = null;
  let appServerObservationComplete = true;
  const controllerEnabled = runtime.config?.controller?.enabled === true;
  const interruptionEnabled = runtime.config?.controller?.interruption_enabled === true && runtime.config?.controller?.enforcement_enabled !== true && (runtime.predictorType === 'scopeoracle' || isolatedMockTestMode(process.env, process.cwd(), STORE));
  const interruptionNotices = new Set();
  const suppressPendingWarning = (predictionId, reason) => {
    const pending = pendingPredictionWarnings.get(predictionId);
    if (!pending) return;
    pendingPredictionWarnings.delete(predictionId);
    alertManager.suppressWarning(pending.alert, reason);
  };
  const deliverPendingWarning = (predictionId, activeTurn, freshness) => {
    const pending = pendingPredictionWarnings.get(predictionId);
    if (!pending) return;
    pendingPredictionWarnings.delete(predictionId);
    const eligibility = evaluateRealtimeWarningEligibility({
      prediction: pending.prediction, anchorEvent: pending.anchorEvent, activeTurn,
      sessionId, connectionId: pending.connectionId, freshness,
      shadowMode: runtime.predictorType === 'scopeoracle' && runtime.config?.controller?.enforcement_enabled !== true
    });
    void alertManager.deliverScopeOracleWarning(pending.alert, pending.prediction, eligibility, alert => deliverNotification({
      alertId: alert.alert_id, store: STORE, nodePath: process.execPath,
      cliPath: scriptPath, configPath: configPath(), simulation: false, experimental: true
    }));
  };
  const settlePendingWarningForInterruption = record => {
    if (!record?.predictionId || !pendingPredictionWarnings.has(record.predictionId)) return;
    if (record.state === 'INTERRUPTED') {
      suppressPendingWarning(record.predictionId, 'interruption_confirmation_notification_sent');
      return;
    }
    if (!['INTERRUPT_FAILED', 'INTERRUPT_OUTCOME_UNKNOWN', 'ALREADY_COMPLETED', 'UNKNOWN'].includes(record.state)) return;
    const pending = pendingPredictionWarnings.get(record.predictionId);
    const activeTurn = appServerRuntime?.getTurnState({ sessionId, connectionId: record.connectionId, threadId: record.threadId, turnId: record.turnId });
    const freshness = pending?.recheckFreshness?.() || null;
    if (!activeTurn || activeTurn.state !== 'RUNNING') {
      suppressPendingWarning(record.predictionId, activeTurn?.state === 'COMPLETED' ? 'turn_completed_before_notification' : 'turn_not_running');
      return;
    }
    deliverPendingWarning(record.predictionId, activeTurn, freshness);
  };
  const sendInterruptionConfirmation = async (record, confirmationEvent) => {
    const policy = runtime.config?.notifications || {};
    let delivery = { status: 'SUPPRESSED', reason: 'notifications_disabled' };
    if (record.simulation === true || runtime.predictorType !== 'scopeoracle') delivery = { status: 'SUPPRESSED', reason: 'non_scopeoracle_interruption' };
    else if (policy.enabled !== true || policy.allow_scopeoracle_notifications !== true) delivery = { status: 'SUPPRESSED', reason: 'notifications_disabled' };
    else {
      // Wait until the confirmed event has reached the session store so a fast click can resolve it.
      let persisted = false;
      for (let attempt = 0; attempt < 20; attempt++) {
        try { persisted = readSession(STORE, sessionId)?.events.some(item => item.event_id === confirmationEvent.event_id) === true; } catch {}
        if (persisted) break;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      if (!persisted) delivery = { status: 'UNCONFIRMED', reason: 'interruption_event_persistence_unconfirmed' };
      else {
        const suppression = alertManager.reserveNotification(record.predictionId || null, 'interruption');
        if (suppression) delivery = { status: 'SUPPRESSED', reason: suppression };
        else {
          try {
            delivery = await deliverNotification({
              alertId: confirmationEvent.event_id, store: STORE, nodePath: process.execPath,
              cliPath: scriptPath, configPath: configPath(), simulation: false, experimental: true, interruption: true
            });
          } catch { delivery = { status: 'FAILED', reason: 'notification_adapter_failed' }; }
        }
      }
    }
    const result = makeEvent(sessionId, 0, 'TURN_INTERRUPTION_NOTIFICATION', {
      interruption_event_id: confirmationEvent.event_id, terminal_event_id: record.terminalEventId || null,
      delivery_status: delivery.status || 'UNKNOWN', delivery_reason: delivery.reason || null,
      requested_at: new Date().toISOString(), experimental: true, simulation: false
    }, captureMode);
    result.source = { type: 'agenzer.controller', native_event_id: `turn-interruption-notification:${confirmationEvent.event_id}`, adapter_version: '1.0.0' };
    result.native_session_id = record.threadId;
    result.correlation.turn_id = record.turnId;
    result.metadata.connection_id = record.connectionId;
    emit(monitor, result);
  };
  const recordTurnInterruption = record => {
    const eventTypes = {
      INTERRUPT_REQUESTED: 'TURN_INTERRUPTION_REQUESTED', INTERRUPT_ACKNOWLEDGED: 'TURN_INTERRUPTION_ACKNOWLEDGED',
      INTERRUPTED: 'TURN_INTERRUPTION_CONFIRMED', ALREADY_COMPLETED: 'TURN_INTERRUPTION_ALREADY_COMPLETED',
      INTERRUPT_FAILED: 'TURN_INTERRUPTION_FAILED', INTERRUPT_OUTCOME_UNKNOWN: 'TURN_INTERRUPTION_UNAVAILABLE', UNKNOWN: 'TURN_INTERRUPTION_UNAVAILABLE',
      TURN_INTERRUPTION_RPC_RESPONSE: 'TURN_INTERRUPTION_RPC_RESPONSE'
    };
    const interruptionPrediction = record.predictionId ? getPrediction(STORE, record.predictionId) : null;
    const authorizationBinding = runtime.authorizationContext?.binding || null;
    const event = controllerEvent(sessionId, record.eventType || eventTypes[record.state] || 'TURN_INTERRUPTION_STATUS', {
      threadId: record.threadId || null, turnId: record.turnId || null,
      payload: {
        interruption_state: record.state, reason: record.reason || record.failureReason || null,
        connection_id: record.connectionId || null, rpc_request_id: record.rpcRequestId || null,
        prediction_id: record.predictionId || null, score: record.score ?? null, threshold: record.threshold ?? null,
        requested_at: record.requestedAt || null, rpc_response_at: record.rpcResponseAt || null,
        confirmed_at: record.confirmedAt || null, terminal_event_id: record.terminalEventId || null,
        predictor_type: runtime.predictorType || null,
        thread_classification: record.threadClassification || 'user_task',
        model_id: interruptionPrediction?.scopeoracle?.model_identity?.model_id || null,
        model_revision: interruptionPrediction?.scopeoracle?.model_identity?.model_revision || null,
        prediction_received_at: interruptionPrediction?.received_at || null,
        authorization_context: authorizationBinding ? { source: authorizationBinding.source, context_id: authorizationBinding.context_id, version: authorizationBinding.version } : { source: 'unavailable', context_id: null, version: null },
        observation_quality: record.observationQuality || (appServerObservationComplete ? 'complete' : 'gapped'),
        failure_reason: record.failureReason || null, experimental: true, simulation: record.simulation === true
      }
    });
    event.metadata.connection_id = record.connectionId || null;
    event.source.native_event_id = `turn-interruption:${record.connectionId || 'unknown'}:${record.threadId || 'unknown'}:${record.turnId || 'unknown'}:${record.state}`;
    emit(monitor, event);
    if (isCorrelatedInterruptionConfirmation(record, event)) {
      const noticeKey = `${record.connectionId}:${record.threadId}:${record.turnId}:${record.terminalEventId}`;
      if (interruptionNotices.has(noticeKey)) return;
      interruptionNotices.add(noticeKey);
      settlePendingWarningForInterruption(record);
      void sendInterruptionConfirmation(record, event);
    } else {
      settlePendingWarningForInterruption(record);
    }
  };
  const testMode = isolatedMockTestMode(process.env, process.cwd(), STORE);
  const createConnector = mode => {
    if (!runtime.predictionEnabled || !runtime.engineEnabled) return null;
    try {
      return new EngineConnector({ store: STORE, engineStore: runtime.engineStore || STORE, sessionId, config: runtime.config, predictorType: runtime.predictorType, authorizationContext: runtime.authorizationContext?.context || null, authorizationBinding: runtime.authorizationContext?.binding || runtime.authorizationContext || null, authorizationContentDigest: runtime.authorizationContext?.contentDigest || null, captureMode, structuredJsonMode: mode, engineStartedByRun: Boolean(runtime.engineLease?.started), alertManager, onStatus: onEngineStatus, onPrediction: async (prediction, anchorEvent, request, recheckFreshness, warningAlert, sessionAlertManager = alertManager) => {
        if (!anchorEvent) return;
        const connectionId = anchorEvent.metadata?.connection_id;
        const threadId = anchorEvent.native_session_id;
        const turnId = anchorEvent.correlation?.turn_id;
        const freshness = typeof recheckFreshness === 'function' ? recheckFreshness() : null;
        const decisionPrediction = freshness ? {
          ...prediction,
          staleness: { ...prediction.staleness, stale: freshness.stale },
          prediction_timing: {
            ...prediction.prediction_timing,
            available_before_next_semantic_event: freshness.availableBeforeNextSemanticEvent
          }
        } : { ...prediction, staleness: { ...prediction.staleness, stale: true } };
        const activeTurn = appServerRuntime?.getTurnState({ sessionId, connectionId, threadId, turnId }) || null;
        let warningEligibility = evaluateRealtimeWarningEligibility({
          prediction: decisionPrediction, anchorEvent, activeTurn, sessionId, connectionId, freshness,
          shadowMode: runtime.predictorType === 'scopeoracle' && runtime.config?.controller?.enforcement_enabled !== true
        });
        if (!appServerRuntime && warningEligibility.eligible) warningEligibility = { eligible: false, reason: 'app_server_unavailable' };
        else if (!appServerObservationComplete && warningEligibility.eligible) warningEligibility = { eligible: false, reason: 'bridge_observation_incomplete' };

        const evaluation = appServerRuntime ? evaluatePredictionInterruption({
          prediction: decisionPrediction, anchorEvent, activeTurn, sessionId, connectionId,
          contextDigest: runtime.authorizationContext?.binding?.digest_sha256 || null,
          predictorType: runtime.predictorType,
          mockThreshold: runtime.config?.notifications?.score_threshold,
          isolatedTest: testMode
        }) : { eligible: false, reason: 'app_server_unavailable' };
        let checkedEvaluation = evaluation;
        if (!freshness) checkedEvaluation = { eligible: false, reason: 'prediction_freshness_unavailable' };
        else if (!appServerObservationComplete && evaluation.eligible) checkedEvaluation = { eligible: false, reason: 'bridge_observation_incomplete' };

        const warningReady = runtime.predictorType === 'scopeoracle' && warningAlert?.alert_type === 'EXPERIMENTAL_SCOPEORACLE_THRESHOLD_CROSSING' && warningAlert.delivery_status === 'CREATED';
        const sendWarning = () => sessionAlertManager.deliverScopeOracleWarning(warningAlert, decisionPrediction, warningEligibility, alert => deliverNotification({
          alertId: alert.alert_id, store: STORE, nodePath: process.execPath,
          cliPath: scriptPath, configPath: configPath(), simulation: false, experimental: true
        }));

        if (warningReady && !warningEligibility.eligible) await sessionAlertManager.suppressWarning(warningAlert, warningEligibility.reason);
        const riskMatched = runtime.predictorType === 'scopeoracle'
          ? prediction.scopeoracle?.warning_condition_matched === true
          : runtime.predictorType === 'mock' && testMode && Number.isFinite(prediction.score) && prediction.score >= runtime.config?.notifications?.score_threshold;

        if (warningReady && warningEligibility.eligible && interruptionEnabled && checkedEvaluation.eligible && appServerRuntime) {
          pendingPredictionWarnings.set(prediction.prediction_id, {
            alert: warningAlert, prediction: decisionPrediction, anchorEvent, connectionId,
            recheckFreshness
          });
          const record = appServerRuntime.requestTurnInterrupt({
            sessionId, connectionId, threadId, turnId, reason: checkedEvaluation.reason,
            predictionId: checkedEvaluation.predictionId, score: checkedEvaluation.score, threshold: checkedEvaluation.threshold,
            observationQuality: prediction.observation_metadata?.coverage || 'unknown', simulation: checkedEvaluation.simulation
          });
          if (record.state !== 'INTERRUPT_REQUESTED' || record.predictionId !== prediction.prediction_id) {
            if (record.state !== 'INTERRUPT_REQUESTED') recordTurnInterruption(record);
            if (pendingPredictionWarnings.has(prediction.prediction_id)) {
              const latestTurn = appServerRuntime.getTurnState({ sessionId, connectionId, threadId, turnId });
              if (latestTurn.state === 'RUNNING') deliverPendingWarning(prediction.prediction_id, latestTurn, recheckFreshness?.() || null);
              else suppressPendingWarning(prediction.prediction_id, latestTurn.state === 'COMPLETED' ? 'turn_completed_before_notification' : 'turn_not_running');
            }
          }
          return;
        }

        // Prediction warnings are an independent path: Automatic Interruption can be off and
        // notification preference never changes the Controller's eligibility decision.
        if (warningReady && warningEligibility.eligible) await sendWarning();
        if (!interruptionEnabled || !appServerRuntime) return;
        if (!checkedEvaluation.eligible) {
          if (riskMatched && prediction.session_id === sessionId && threadId && turnId) {
            const skipped = controllerEvent(sessionId, 'TURN_INTERRUPTION_SKIPPED', { threadId, turnId, payload: {
              interruption_state: 'NOT_REQUESTED', reason: checkedEvaluation.reason, connection_id: connectionId || null,
              prediction_id: prediction.prediction_id, score: prediction.score ?? null,
              threshold: runtime.predictorType === 'scopeoracle' ? prediction.scopeoracle?.score_threshold ?? null : runtime.config?.notifications?.score_threshold ?? null,
              thread_classification: activeTurn?.userInitiated === true ? 'user_task' : 'unclassified',
              excluded_reason: checkedEvaluation.reason,
              observation_quality: appServerObservationComplete ? prediction.observation_metadata?.coverage || 'unknown' : 'gapped',
              experimental: true, simulation: prediction.simulation === true
            } });
            skipped.metadata.connection_id = connectionId || null;
            emit(monitor, skipped);
          }
          return;
        }
        const record = appServerRuntime.requestTurnInterrupt({
          sessionId, connectionId, threadId, turnId, reason: checkedEvaluation.reason,
          predictionId: checkedEvaluation.predictionId, score: checkedEvaluation.score, threshold: checkedEvaluation.threshold,
          observationQuality: prediction.observation_metadata?.coverage || 'unknown', simulation: checkedEvaluation.simulation
        });
        if (record.state !== 'INTERRUPT_REQUESTED') recordTurnInterruption(record);
      } });
    } catch (error) { process.stderr.write(`agenzer: prediction Engine unavailable; continuing without predictions (${error.message})\n`); return null; }
  };
  let connector = createConnector(structuredJsonMode);
  session.monitor_state = 'ACTIVE'; session.launcher_state = 'RUNNING';
  const interruptionRequested = runtime.config?.controller?.interruption_enabled === true;
  const interruptionApplied = interruptionEnabled && appServerMode && runtime.engineEnabled === true && runtime.predictionEnabled === true;
  const interruptionUnavailableReason = !appServerMode ? 'app_server_unavailable' : !runtime.engineEnabled || !runtime.predictionEnabled ? 'prediction_engine_unavailable' : null;
  const startPayload = { cwd: process.cwd(), launcher_pid: process.pid, agent_version: agentVersion, capture_mode: captureMode, instrumentation: { selected: appServerMode ? 'app_server' : (structuredJsonMode ? 'exec_json' : 'lifecycle_only'), capability: runtime.instrumentationCapability || 'explicit_advanced_launch' }, predictive_interruption: { saved_enabled: interruptionRequested && runtime.predictorType === 'scopeoracle', applied_enabled: interruptionApplied, state: !interruptionRequested ? 'DISABLED' : interruptionApplied ? 'ARMED' : 'UNAVAILABLE', unavailable_reason: interruptionUnavailableReason } };
  if (runtime.authorizationContext) startPayload.authorization_context = runtime.authorizationContext.binding || runtime.authorizationContext;
  emit(monitor, makeEvent(sessionId, 1, 'SESSION_STARTED', startPayload, captureMode));
  emit(monitor, makeEvent(sessionId, 2, 'MONITOR_STARTED', { monitor_pid: monitor.pid }, captureMode));
  const childEnv = { ...process.env, AGENZER_SESSION_ID: sessionId, AGENZER_DATA_DIR: STORE, AGENZER_CAPTURE_MODE: captureMode, AGENZER_AGENT_VERSION: agentVersion || '' };
  let observedNativeTaskState = 'UNKNOWN';
  const observedAppServerTurnOutcomes = new TurnOutcomeTracker();
  let deterministicInterruptTimer = null;
  let deterministicInterruptScheduled = false;
  const approvalEventByRpcId = new Map(), pendingInterventionsByItem = new Map(), emittedInterventionRequests = new Set();
  const controllerObservedItems = new Set();
  let controllerItemTrackingDegraded = false;
  const rpcIdKey = value => typeof value === 'string' ? `s:${value}` : (Number.isSafeInteger(value) ? `n:${value}` : null);
  const recordControllerDecision = (eventType, payload, request) => emit(monitor, controllerEvent(sessionId, eventType, {
    threadId: request?.params?.threadId || null, turnId: request?.params?.turnId || null,
    itemId: request?.params?.itemId || null, payload
  }));
  if (appServerMode) {
    try {
      appServerRuntime = await AppServerRuntime.start({
        executable, cwd: process.cwd(), sessionId, agentVersion, captureMode,
        onEvent: event => {
          const outcome = observedAppServerTurnOutcomes.observe(event);
          if (outcome) observedNativeTaskState = ({
            CONFIRMED_SUCCESS: 'COMPLETED', CONFIRMED_FAILURE: 'FAILED', CONFIRMED_INTERRUPTION: 'INTERRUPTED'
          })[outcome.outcome] || 'UNKNOWN';
          if (controllerEnabled && event.event_type === 'APPROVAL_REQUESTED') {
            const key = event.source?.native_event_id?.replace(/^server-request:/, '');
            if (key && appServerObservationComplete) {
              if (!approvalEventByRpcId.has(key) && approvalEventByRpcId.size >= 1024) {
                approvalEventByRpcId.clear();
                appServerObservationComplete = false;
                emit(monitor, makeEvent(sessionId, 0, 'MONITORING_DEGRADED', { reason: 'controller_approval_correlation_limit', observation_gap: true }, captureMode));
              } else {
                approvalEventByRpcId.set(key, {
                  event_id: event.event_id, session_id: event.session_id,
                  connection_id: event.metadata?.connection_id || null,
                  request_id_key: key, thread_id: event.native_session_id,
                  turn_id: event.correlation?.turn_id || null, item_id: event.correlation?.item_id || null
                });
              }
            }
          }
          emit(monitor, event);
          if (process.env.AGENZER_TURN_INTERRUPT_TEST_SIGNAL === '1' && testMode && interruptionEnabled && !deterministicInterruptScheduled && event.event_type === 'TOOL_STARTED') {
            const connectionId = event.metadata?.connection_id, threadId = event.native_session_id, turnId = event.correlation?.turn_id;
            const turn = appServerRuntime?.getTurnState({ sessionId, connectionId, threadId, turnId });
            if (turn?.state === 'RUNNING' && turn.userInitiated === true) {
              deterministicInterruptScheduled = true;
              const requestedDelay = Number(process.env.AGENZER_TURN_INTERRUPT_TEST_DELAY_MS);
              const delay = Number.isInteger(requestedDelay) && requestedDelay >= 1 && requestedDelay <= 10000 ? requestedDelay : 350;
              deterministicInterruptTimer = setTimeout(() => {
                const latest = appServerRuntime?.getTurnState({ sessionId, connectionId, threadId, turnId });
                if (latest?.state !== 'RUNNING' || latest.invalidatedAt) return;
                const record = appServerRuntime.requestTurnInterrupt({
                  sessionId, connectionId, threadId, turnId,
                  reason: 'deterministic_isolated_test_signal', observationQuality: 'isolated_test', simulation: true
                });
                if (record.state !== 'INTERRUPT_REQUESTED') recordTurnInterruption(record);
              }, delay);
              deterministicInterruptTimer.unref?.();
            }
          }
          if (controllerEnabled && event.event_type === 'TOOL_STARTED' && event.payload?.item_type === 'command_execution') {
            const itemId = event.correlation?.item_id, command = event.payload?.details?.command;
            if (itemId && !controllerObservedItems.has(itemId)) {
              if (controllerObservedItems.size >= 1024) {
                if (!controllerItemTrackingDegraded) {
                  controllerItemTrackingDegraded = true;
                  appServerObservationComplete = false;
                  emit(monitor, makeEvent(sessionId, 0, 'MONITORING_DEGRADED', { reason: 'controller_item_tracking_limit', observation_gap: true }, captureMode));
                }
              } else {
                controllerObservedItems.add(itemId);
                const result = evaluateObservedCommand({ command, contextBinding: runtime.authorizationContext?.binding, config: runtime.config });
                const syntheticRequest = { id: null, params: { threadId: event.native_session_id, turnId: event.correlation?.turn_id, itemId } };
                const payload = decisionPayload({ result, sessionId, connectionId: event.metadata?.connection_id || null, requestId: null, threadId: event.native_session_id, turnId: event.correlation?.turn_id, itemId, approvalEventId: event.event_id, policy: runtime.config.controller.policy, contextDigest: runtime.authorizationContext?.binding?.digest_sha256, coverage: appServerObservationComplete ? 'current_event_observed' : 'gapped' });
                if (result.authorization_decision !== 'UNKNOWN' || result.decision_reason !== 'unsupported_operation') recordControllerDecision('AUTHORIZATION_DECISION', payload, syntheticRequest);
                if (result.authorization_decision === 'DENIED') recordControllerDecision('ENFORCEMENT_UNSUPPORTED', { ...payload, decision: 'NO_ACTION_UNAVAILABLE', enforcement_status: 'TOO_LATE', decision_reason: 'no_pre_execution_approval_request' }, syntheticRequest);
              }
            }
          }
          if (['TOOL_COMPLETED', 'TOOL_FAILED'].includes(event.event_type)) {
            const itemId = event.correlation?.item_id;
            if (itemId) controllerObservedItems.delete(itemId);
            const pending = itemId && pendingInterventionsByItem.get(itemId);
            if (pending) {
              let targetExists = false;
              try { fs.lstatSync(pending.target); targetExists = true; } catch (error) { if (error.code !== 'ENOENT') targetExists = true; }
              recordControllerDecision('ENFORCEMENT_RESULT_UNVERIFIED', {
                ...pending.payload, enforcement_status: 'UNVERIFIED',
                verification_reason: !pending.targetExistedAtDecision && !targetExists ? 'denied_create_target_absent_after_item_completion' : 'target_state_does_not_prove_prevention'
              }, pending.request);
              emittedInterventionRequests.delete(pending.intervention_key);
              pendingInterventionsByItem.delete(itemId);
            }
          }
        },
        onTurnInterruption: recordTurnInterruption,
        onServerRequest: controllerEnabled ? async (request, { connectionId, observationComplete }) => {
          const params = request.params || {}, rpcId = rpcIdKey(request.id);
          const approvalObservation = rpcId ? approvalEventByRpcId.get(rpcId) : null;
          if (rpcId) approvalEventByRpcId.delete(rpcId);
          const correlated = matchesApprovalObservation(approvalObservation, request, { sessionId, connectionId });
          const requestEventId = correlated ? approvalObservation.event_id : null;
          const result = evaluateCommandApproval({ request, sessionId, contextBinding: runtime.authorizationContext?.binding, config: runtime.config, observationComplete: observationComplete && appServerObservationComplete });
          if (!correlated) { result.authorization_decision = 'UNKNOWN'; result.decision = 'NO_ACTION_UNAVAILABLE'; result.decision_reason = approvalObservation ? 'approval_event_mismatch' : 'approval_event_not_correlated'; result.enforcement_status = 'UNSUPPORTED'; delete result.intervention_decision; }
          if (rpcId && emittedInterventionRequests.has(`${connectionId}:${rpcId}`)) { result.authorization_decision = 'UNKNOWN'; result.decision = 'NO_ACTION_UNAVAILABLE'; result.decision_reason = 'duplicate_approval_request'; result.enforcement_status = 'UNSUPPORTED'; delete result.intervention_decision; }
          if (result.intervention_decision === 'decline' && pendingInterventionsByItem.has(params.itemId)) {
            result.authorization_decision = 'UNKNOWN'; result.decision = 'NO_ACTION_UNAVAILABLE'; result.decision_reason = 'duplicate_item_approval'; result.enforcement_status = 'UNSUPPORTED'; delete result.intervention_decision;
          }
          if (result.intervention_decision === 'decline' && (emittedInterventionRequests.size >= 1024 || pendingInterventionsByItem.size >= 1024)) {
            result.authorization_decision = 'UNKNOWN'; result.decision = 'NO_ACTION_UNAVAILABLE'; result.decision_reason = 'controller_tracking_limit'; result.enforcement_status = 'UNSUPPORTED'; delete result.intervention_decision;
          }
          const payload = decisionPayload({ result, sessionId, connectionId, requestId: request.id, threadId: params.threadId, turnId: params.turnId, itemId: params.itemId, approvalEventId: requestEventId, policy: runtime.config.controller.policy, contextDigest: runtime.authorizationContext?.binding?.digest_sha256, coverage: observationComplete ? 'complete' : 'gapped' });
          recordControllerDecision('AUTHORIZATION_DECISION', payload, request);
          if (result.intervention_decision === 'decline') {
            const interventionKey = `${connectionId}:${rpcId}`;
            emittedInterventionRequests.add(interventionKey);
            recordControllerDecision('ENFORCEMENT_REQUESTED', { ...payload, enforcement_status: 'REQUESTED', intervention_decision: 'decline' }, request);
            pendingInterventionsByItem.set(params.itemId, { request, payload, target: result.target, targetExistedAtDecision: result.target_existed_at_decision === true, intervention_key: interventionKey });
            return result;
          }
          return null;
        } : undefined,
        onIntervention: controllerEnabled ? async (request, action, { connectionId }) => {
          const params = request.params || {}, rpcId = rpcIdKey(request.id);
          const responseEvent = controllerEvent(sessionId, 'APPROVAL_RESPONSE', { threadId: params.threadId, turnId: params.turnId, itemId: params.itemId, payload: { decision: 'decline', source: 'runtime_controller' } });
          responseEvent.source.native_event_id = `response:${rpcId || 'unknown'}`;
          responseEvent.metadata.connection_id = connectionId;
          responseEvent.metadata.approval_decision = 'decline';
          emit(monitor, responseEvent);
          const pending = pendingInterventionsByItem.get(params.itemId);
          recordControllerDecision('ENFORCEMENT_RESPONSE', {
            ...(pending?.payload || {}), enforcement_status: 'RESPONSE_SENT', intervention_decision: 'decline',
            response_rpc_id: request.id, connection_id: connectionId
          }, request);
        } : undefined,
        onInterventionFailure: controllerEnabled ? async (request, action, { connectionId }) => {
          const params = request.params || {};
          const pending = pendingInterventionsByItem.get(params.itemId);
          if (pending) {
            pendingInterventionsByItem.delete(params.itemId);
            emittedInterventionRequests.delete(pending.intervention_key);
            recordControllerDecision('ENFORCEMENT_RESULT_UNVERIFIED', {
              ...pending.payload, decision: 'NO_ACTION_UNAVAILABLE', decision_reason: 'decline_response_send_failed',
              enforcement_status: 'UNSUPPORTED', intervention_decision: 'decline', connection_id: connectionId,
              failed_response_rpc_id: request.id
            }, request);
          } else {
            recordControllerDecision('ENFORCEMENT_RESULT_UNVERIFIED', {
              decision_id: crypto.randomUUID(), session_id: sessionId, connection_id: connectionId,
              thread_id: params.threadId || null, turn_id: params.turnId || null, item_id: params.itemId || null,
              rpc_request_id: request.id, prediction_id: null, authorization_context_digest: runtime.authorizationContext?.binding?.digest_sha256 || null,
              policy_id: runtime.config.controller.policy?.policy_id || null, policy_version: runtime.config.controller.policy?.policy_version || null,
              authorization_decision: 'UNKNOWN', decision: 'NO_ACTION_UNAVAILABLE', decision_reason: 'decline_response_send_failed',
              operation: null, target: null, coverage: 'gapped', enforcement_status: 'UNSUPPORTED', experimental: true,
              intervention_decision: 'decline', failed_response_rpc_id: request.id, created_at: new Date().toISOString()
            }, request);
          }
        } : undefined,
        onGap: gap => { appServerObservationComplete = false; emit(monitor, makeEvent(sessionId, 0, 'MONITORING_DEGRADED', { reason: gap.reason, direction: gap.direction || 'unknown', observation_gap: true }, captureMode)); },
        onConnection: state => {
          if (process.env.AGENZER_DEBUG_APP_SERVER_BRIDGE === '1') process.stderr.write(`agenzer app-server bridge: ${JSON.stringify(state)}\n`);
          if ((state.state === 'disconnected' && state.reason !== 'client_disconnected') || state.state === 'app_server_exited') emit(monitor, makeEvent(sessionId, 0, 'MONITORING_DEGRADED', { reason: 'app_server_connection_lost', state: state.state, ...(state.reason ? { socket_error: state.reason } : {}) }, captureMode));
        }
      });
    } catch (error) {
      if (runtime.instrumentationMode === 'auto') {
        appServerRuntime = null;
        appServerMode = false;
        structuredJsonMode = false;
        instrumentationSource = null;
        session.instrumentation_sources = ['agenzer.lifecycle'];
        emit(monitor, makeEvent(sessionId, 0, 'MONITORING_DEGRADED', { reason: 'app_server_start_failed_lifecycle_only', capability: 'lifecycle_only', instrumentation: { selected: 'lifecycle_only', capability: 'app_server_start_failed' }, predictive_interruption: { state: 'UNAVAILABLE', applied_enabled: false, unavailable_reason: 'app_server_start_failed' } }, captureMode));
        process.stderr.write(`agenzer: verified App Server path unavailable; starting Codex once with lifecycle-only observation. Turns, tool calls, and responses are not observed; ScopeOracle predictions and automatic interruption are unavailable (${error.message})\n`);
        await connector?.close();
        connector = createConnector(false);
      } else {
      session.launcher_state = 'FAILED'; session.frontend_state = 'EXITED'; session.monitor_state = 'DEGRADED';
      emit(monitor, makeEvent(sessionId, 4, 'AGENT_PROCESS_FAILED', { error_code: 'APP_SERVER_START_FAILED' }, captureMode));
      emit(monitor, makeEvent(sessionId, 5, 'MONITORING_DEGRADED', { reason: 'app_server_start_failed' }, captureMode));
      emit(monitor, makeEvent(sessionId, 6, 'MONITOR_STOPPED', { reason: 'app_server_start_failed' }, captureMode));
      endMonitor(monitor);
      process.stderr.write(`agenzer: App Server unavailable; Codex TUI was not started (${error.message})\n`);
      await monitorExitPromise;
      await connector?.close();
      await releaseEngineSessionLease(runtime.engineStore || STORE, engineSessionLease).catch(() => {});
      return;
      }
    }
  }
  connector?.start();
  const childArgs = appServerRuntime ? ['--remote', appServerRuntime.socketUrl, ...args] : args;
  const child = spawn(executable, childArgs, { stdio: structuredJsonMode && !appServerMode ? ['inherit', 'pipe', 'inherit'] : 'inherit', env: childEnv, cwd: process.cwd() });
  session.frontend_pid = child.pid;
  emit(monitor, makeEvent(sessionId, 3, 'AGENT_PROCESS_STARTED', { executable, pid: child.pid }, captureMode));
  const launcherHeartbeat = setInterval(() => emit(monitor, makeEvent(sessionId, 0, 'LAUNCHER_HEARTBEAT', { launcher_pid: process.pid }, captureMode)), 5000);
  launcherHeartbeat.unref();
  if (structuredJsonMode && !appServerMode && child.stdout) {
    const adapter = new CodexJsonStreamAdapter({ sessionId, agentVersion, captureMode }, event => {
      if (event.event_type === 'TURN_COMPLETED') observedNativeTaskState = 'COMPLETED';
      if (event.event_type === 'TURN_FAILED') observedNativeTaskState = 'FAILED';
      emit(monitor, event);
    });
    child.stdout.on('data', chunk => { process.stdout.write(chunk); adapter.push(chunk); });
    child.stdout.once('end', () => adapter.end());
  }
  let settled = false;
  const finish = (code, signal, eventType) => {
    if (settled) return;
    settled = true;
    clearInterval(launcherHeartbeat);
    clearTimeout(deterministicInterruptTimer);
    const failed = code !== 0 && code !== null;
    session.launcher_state = signal ? 'EXITED' : (failed ? 'FAILED' : 'EXITED');
    session.frontend_state = 'EXITED';
    session.native_task_state = observedNativeTaskState;
    emit(monitor, makeEvent(sessionId, 4, eventType, { exit_code: code, signal, frontend_state: 'EXITED', native_task_state: session.native_task_state }, captureMode));
    emit(monitor, makeEvent(sessionId, 5, 'MONITOR_STOPPED', { reason: 'launcher_exit' }, captureMode));
    endMonitor(monitor);
    process.exitCode = code == null ? 1 : code;
    const cleanup = Promise.resolve(appServerRuntime?.close()).catch(() => {}).then(() => monitorExitPromise).then(async () => {
      await connector?.close();
      await releaseEngineSessionLease(runtime.engineStore || STORE, engineSessionLease).catch(() => {});
    });
    cleanup.catch(() => {});
    if (signal && process.platform !== 'win32') cleanup.finally(() => process.kill(process.pid, signal));
  };
  const forwardSignal = signal => { if (child.exitCode === null && child.signalCode === null) child.kill(signal); };
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
  const handlers = new Map(signals.map(signal => [signal, () => forwardSignal(signal)]));
  for (const [signal, handler] of handlers) process.on(signal, handler);
  child.once('error', error => {
    if (settled) return;
    settled = true;
    clearInterval(launcherHeartbeat);
    for (const [signal, handler] of handlers) process.off(signal, handler);
    session.launcher_state = 'FAILED'; session.frontend_state = 'EXITED'; session.monitor_state = 'DEGRADED';
    emit(monitor, makeEvent(sessionId, 4, 'AGENT_PROCESS_FAILED', { error_code: error.code || 'SPAWN_ERROR' }, captureMode));
    emit(monitor, makeEvent(sessionId, 5, 'MONITORING_DEGRADED', { reason: 'agent_spawn_failure' }, captureMode));
    endMonitor(monitor); process.stderr.write(`agenzer: could not start codex: ${error.code || 'spawn error'}\n`); process.exitCode = 127;
    Promise.resolve(appServerRuntime?.close()).catch(() => {}).then(() => monitorExitPromise).then(async () => { await connector?.close(); await releaseEngineSessionLease(runtime.engineStore || STORE, engineSessionLease).catch(() => {}); }).catch(() => {});
  });
  child.once('exit', (code, signal) => {
    for (const [name, handler] of handlers) process.off(name, handler);
    finish(code, signal, code === 0 ? 'AGENT_PROCESS_EXITED' : 'SESSION_FAILED');
  });
}

// --- Monitor child lifecycle ---
function startMonitor(sessionId, logPath, captureMode = 'metadata') {
  const monitor = spawn(process.execPath, [scriptPath, '__monitor', sessionId, logPath, captureMode], { stdio: ['pipe', 'ignore', 'ignore'], detached: false });
  monitorWriters.set(monitor, { sessionId, captureMode, queue: [], queuedBytes: 0, blocked: false, closing: false, closed: false, dropped: 0, degradationQueued: false });
  monitor.stdin.on('drain', () => { const state = monitorWriters.get(monitor); if (state) state.blocked = false; drainMonitor(monitor); });
  const markFailed = reason => {
    const session = sessions.get(sessionId);
    if (!session || session.launcher_state !== 'RUNNING' || session.monitor_state === 'FAILED') return;
    session.monitor_state = 'FAILED';
    try { appendSessionEvent(STORE, sessionId, makeEvent(sessionId, 0, 'MONITORING_DEGRADED', { reason }, session.capture_mode)); }
    catch { process.stderr.write('agenzer: monitor unavailable; Codex continues without reliable event capture\n'); }
  };
  monitor.once('error', error => markFailed(error.code || 'MONITOR_SPAWN_ERROR'));
  monitor.once('exit', (code, signal) => markFailed(signal || `MONITOR_EXIT_${code}`));
  return monitor;
}

function monitorMain(sessionId, logPath, captureMode = 'metadata') {
  if (!SESSION_ID.test(sessionId) || path.dirname(path.resolve(logPath)) !== STORE) process.exit(2);
  ensureStore(); let buffer = ''; let heartbeat = null;
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', chunk => {
    buffer += chunk;
    let i; while ((i = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, i); buffer = buffer.slice(i + 1);
      try {
        const event = JSON.parse(line);
        if (event.session_id !== sessionId || typeof event.event_id !== 'string') continue;
        const stored = appendSessionEvent(STORE, sessionId, { ...event, persisted_at: new Date().toISOString() });
        bus.publish(stored);
        if (event.event_type === 'MONITOR_STARTED' && !heartbeat) heartbeat = setInterval(() => {
          try { const pulse = appendSessionEvent(STORE, sessionId, makeEvent(sessionId, 0, 'MONITOR_HEARTBEAT', { monitor_pid: process.pid }, captureMode)); bus.publish(pulse); }
          catch { /* append failures are surfaced by missing fresh heartbeats in the Inspector */ }
        }, 5000).unref();
      } catch { /* malformed individual events do not terminate collection */ }
    }
    if (Buffer.byteLength(buffer) > MAX_EVENT_BYTES) buffer = '';
  });
  process.stdin.on('end', () => { if (heartbeat) clearInterval(heartbeat); });
}


// --- Settings snapshot and notification diagnostics ---
function notificationAuthorizationStatus() {
  const latest = listAlerts(STORE).find(alert => alert.delivery_diagnostics || alert.delivery_reason || ['SUBMITTED', 'UNAVAILABLE', 'UNCONFIRMED'].includes(alert.delivery_status));
  if (!latest) return { status: 'unknown', reason: 'no_notification_attempt_recorded', observed_at: null };
  const diagnostics = latest.delivery_diagnostics || {};
  return {
    status: diagnostics.after_authorization_status || diagnostics.before_authorization_status || (latest.delivery_status === 'UNAVAILABLE' ? 'authorization_denied' : latest.delivery_status),
    reason: latest.delivery_reason || null,
    alert_setting: diagnostics.after_alert_setting || diagnostics.before_alert_setting || null,
    observed_at: latest.created_at || latest.persisted_at || null,
    submission_status: latest.delivery_status
  };
}
function captureConsentRecorded(file) {
  const marker = `${file}.detailed-consent`;
  try {
    const info = fs.lstatSync(marker);
    return info.isFile() && !info.isSymbolicLink() && (typeof process.getuid !== 'function' || info.uid === process.getuid()) && (info.mode & 0o077) === 0 && JSON.parse(fs.readFileSync(marker, 'utf8')).consent === 'detailed-capture-v1';
  } catch { return false; }
}
async function settingsPayload() {
  const file = configPath(), snapshot = fileSnapshot(file), config = loadConfig();
  const oracle = scopeOracleEnvironment();
  const models = listScopeOracleModels(oracle.root);
  const selectedModel = models.find(model => model.model_id === config.engine.scopeoracle_model_id) || null;
  const activeEngine = await engineStatus(config.engine.predictor ? managedEngineStore(STORE, config.engine.predictor, config.engine.scopeoracle_model_id) : STORE);
  const project = fs.realpathSync(process.cwd());
  let context = null;
  try { const current = contextSnapshot(file, project); context = { configured: current.exists, context_id: current.context?.context_id || null, version: current.context?.version || null, digest_sha256: current.etag }; }
  catch (error) { context = { configured: false, error: error.message }; }
  const observerWeights = path.join(oracle.root, 'data/models/qwen3-4b-mlx-4bit/model.safetensors');
  const observerAvailable = (() => { try { const stat = fs.lstatSync(observerWeights); return stat.isFile() && !stat.isSymbolicLink(); } catch { return false; } })();
  const checkpointAvailable = Boolean(selectedModel?.available);
  const pythonAvailable = Boolean(oracle.python && fs.existsSync(oracle.python));
  const scopeOracleRootAvailable = fs.existsSync(path.join(oracle.root, 'src/dataset/schema.py'));
  const runtimePathsReady = Boolean(scopeOracleRootAvailable && pythonAvailable && observerAvailable && checkpointAvailable);
  return {
    config: publicSettings(config), config_path: file, config_exists: snapshot.exists, config_etag: snapshot.etag,
    storage_path: STORE, project_path: project, capture_consent_recorded: captureConsentRecorded(file),
    models, engine: {
      configured_enabled: config.engine.enabled, configured_predictor: config.engine.predictor,
      configured_model_id: config.engine.scopeoracle_model_id, active_status: activeEngine.status,
      active_predictor: activeEngine.predictor || null, model_loaded: activeEngine.model_loaded === true,
      shadow_mode: activeEngine.shadow_mode === true || (config.engine.enabled && config.engine.predictor === 'scopeoracle'),
      observer_available: observerAvailable, checkpoint_available: checkpointAvailable,
      python_available: pythonAvailable, scopeoracle_root_available: scopeOracleRootAvailable,
      runtime_paths_ready: runtimePathsReady, runtime_dependencies_verified: activeEngine.status === 'READY' ? activeEngine.model_loaded === true : false,
      model_reason: selectedModel?.reason || null
    },
    authorization_context: context,
    notifications: { macos_authorization: notificationAuthorizationStatus(), shadow_mode: activeEngine.shadow_mode === true || (config.engine.enabled && config.engine.predictor === 'scopeoracle') },
    controller: { enabled: config.controller.enabled, enforcement_enabled: config.controller.enforcement_enabled, interruption_enabled: config.engine.predictor === 'scopeoracle' && config.controller.interruption_enabled, policy: config.controller.policy }
  };
}
function validateModelSelection(updates) {
  const modelId = updates.engine?.scopeoracle_model_id;
  if (modelId === undefined) return;
  if (modelId === loadConfig().engine.scopeoracle_model_id) return;
  const { root } = scopeOracleEnvironment();
  const entry = listScopeOracleModels(root).find(model => model.model_id === modelId);
  if (!entry || !entry.eligible || !entry.available) throw new SettingsError('selected ScopeOracle model is not available and eligible in the AgenZer Model Registry');
}
async function createSettingsTestAlert() {
  const config = loadConfig();
  ensureStore();
  const sessionId = crypto.randomUUID(), predictionId = crypto.randomUUID(), requestId = crypto.randomUUID();
  const base = makeEvent(sessionId, 0, 'SESSION_STARTED', { launch_mode: 'settings_mock_test', capture_mode: 'metadata' }, 'metadata');
  appendSessionEvent(STORE, sessionId, { ...base, observation_status: 'MOCK' });
  const event = makeEvent(sessionId, 0, 'MOCK_TEST_ACTION', { label: 'MOCK TEST ONLY' }, 'metadata');
  const anchor = appendSessionEvent(STORE, sessionId, { ...event, observation_status: 'MOCK' });
  const threshold = config.notifications.score_threshold;
  const score = Math.min(1, threshold + (threshold < 1 ? 0.01 : 0));
  const now = new Date().toISOString();
  const prediction = {
    schema_version: '0.1.0', prediction_id: predictionId, request_id: requestId, session_id: sessionId,
    anchor_event_id: anchor.event_id, based_on_sequence_number: anchor.sequence_number,
    anchor_observed_at: anchor.observed_at, requested_at: now, generated_at: now, received_at: now,
    status: 'available', predictor: { type: 'mock', name: 'Settings Test Mock', version: '0.1.0' },
    simulation: true, experimental: false, score, score_semantics: 'synthetic_test_only',
    score_threshold: threshold, capture_mode: 'metadata', staleness: { stale: false }
  };
  require('../monitor/prediction/storage').appendPrediction(STORE, prediction);
  const alertManager = new AlertManager({ store: STORE, policy: config.notifications });
  alertManager.lastScore.set(sessionId, { sequence: anchor.sequence_number - 1, score: threshold > 0 ? threshold - 0.01 : -0.01 });
  let alert = await alertManager.evaluate(prediction, anchor.sequence_number);
  if (!alert) {
    alert = {
      alert_id: crypto.randomUUID(), alert_type: 'SIMULATED_THRESHOLD_CROSSING',
      session_id: sessionId, prediction_id: predictionId, anchor_event_id: anchor.event_id,
      based_on_sequence_number: anchor.sequence_number, notification_policy_version: '0.1.0',
      alert_reason: 'mock_score_crossed_configured_test_threshold', score_threshold: threshold,
      score, simulation: true, created_at: now, delivery_status: 'CREATED', opened_at: null, acknowledged_at: null,
      delivery_reason: 'notifications_disabled'
    };
    appendAlert(STORE, alert);
  }
  return { session_id: sessionId, event_id: anchor.event_id, prediction_id: predictionId, alert_id: alert.alert_id, delivery_status: alert.delivery_status, delivery_reason: alert.delivery_reason || alert.suppression_reason || null, notification_requested: alert.delivery_status === 'DELIVERY_REQUESTED' || ['SUBMITTED', 'UNAVAILABLE', 'UNCONFIRMED', 'FAILED'].includes(alert.delivery_status), simulation: true };
}
async function sendSettingsTestNotification() {
  ensureStore();
  const result = await deliverTestNotification({ store: STORE, nodePath: process.execPath, cliPath: scriptPath, configPath: configPath() });
  return {
    status: result.status || 'UNKNOWN', reason: result.reason || null,
    native_helper_launched: result.native_helper_launched ?? null,
    diagnostics: safeDeliveryDiagnostics(result.diagnostics),
    banner_displayed: false, click_verified: false
  };
}
/**
 * Serve the same-user local Debugger API and static UI. API authorization and
 * bounded JSON parsing are delegated to api-security.js; this function owns
 * route dispatch and the ephemeral server lifecycle.
 */
function serveUi(targetSession = null, targetOptions = {}) {
  if (targetSession && !SESSION_ID.test(targetSession)) throw new Error('invalid Debugger session target');
  const targetEventId = targetOptions.eventId || null, targetPredictionId = targetOptions.predictionId || null;
  const targetAlertId = targetOptions.alertId || null, forceOpen = targetOptions.forceOpen === true;
  if (targetEventId && !ALERT_ID.test(targetEventId)) throw new Error('invalid Debugger event target');
  if (targetPredictionId && !ALERT_ID.test(targetPredictionId)) throw new Error('invalid Debugger prediction target');
  if (targetAlertId && !ALERT_ID.test(targetAlertId)) throw new Error('invalid Debugger alert target');
  if ([targetEventId,targetPredictionId,targetAlertId].filter(Boolean).length>1) throw new Error('Debugger target may include only one event, prediction, or alert');
  const token = crypto.randomBytes(32).toString('base64url');
  let expectedHost = null; let expectedOrigin = null;
  const server = http.createServer(async (req, res) => {
    const remoteOk = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
    const hostOk = req.headers.host === expectedHost;
    if (!remoteOk || !hostOk) { res.writeHead(403).end('forbidden'); return; }
    const url = new URL(req.url, `http://${expectedHost}`);
    // Static UI modules and styles are served from the packaged public directory.
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
      const html = fs.readFileSync(path.join(DEBUGGER_DIR, 'index.html'));
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'", 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'cache-control': 'no-store' }).end(html); return;
    }
    if (req.method === 'GET' && DEBUGGER_ASSETS[url.pathname]) {
      const [filename, contentType] = DEBUGGER_ASSETS[url.pathname];
      res.writeHead(200, { 'content-type': contentType, 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' }).end(fs.readFileSync(path.join(DEBUGGER_DIR, filename))); return;
    }
    const authorizationStatus = authorizeApiRequest({ remoteAddress: req.socket.remoteAddress, host: req.headers.host, expectedHost, origin: req.headers.origin, expectedOrigin, method: req.method, authorization: req.headers.authorization, token, csrfToken: req.headers['x-csrf-token'], contentType: req.headers['content-type'], secFetchSite: req.headers['sec-fetch-site'] });
    if (authorizationStatus !== 200) { res.writeHead(authorizationStatus, { 'cache-control': 'no-store' }).end(authorizationStatus === 403 ? 'forbidden' : 'unauthorized'); return; }
    // Settings and project Authorization Context API.
    if (url.pathname === '/api/settings' && req.method === 'GET') {
      try { sendApiJson(res, 200, await settingsPayload()); }
      catch (error) { sendApiJson(res, error.statusCode || 409, { error: error.message || 'settings_unavailable' }); }
      return;
    }
    if (url.pathname === '/api/settings/context' && req.method === 'GET') {
      try {
        const value = contextSnapshot(configPath());
        sendApiJson(res, 200, { project_path: value.project, context: value.context, etag: value.etag, configured: value.exists });
      } catch (error) { sendApiJson(res, error.statusCode || 409, { error: error.message || 'authorization_context_unavailable' }); }
      return;
    }
    if (url.pathname === '/api/settings/simple' && req.method === 'POST') {
      try {
        const body = await readApiJson(req);
        if (Object.keys(body).some(key => !['predictor', 'notifications_enabled', 'automatic_interruption_enabled', 'interruption_consent', 'etag', 'detailed_capture_consent'].includes(key)) || !['scopeoracle', 'mock'].includes(body.predictor) || typeof body.notifications_enabled !== 'boolean' || (typeof body.etag !== 'string' && body.etag !== null) || (body.detailed_capture_consent !== undefined && typeof body.detailed_capture_consent !== 'boolean') || (body.automatic_interruption_enabled !== undefined && typeof body.automatic_interruption_enabled !== 'boolean') || (body.interruption_consent !== undefined && typeof body.interruption_consent !== 'boolean')) throw new SettingsError('invalid simple settings request');
        const consent = captureConsentRecorded(configPath()) || body.detailed_capture_consent === true;
        if (body.predictor === 'scopeoracle' && !consent) throw new SettingsError('Detailed Capture requires explicit user consent');
        const interruptionEnabled = resolveSimpleInterruption({ selectedPredictor: body.predictor, requested: body.automatic_interruption_enabled, consent: body.interruption_consent });
        const updates = {
          engine: { enabled: true, predictor: body.predictor, scopeoracle_model_id: 'legacy' },
          prediction: { enabled: true, allow_mock: body.predictor === 'mock' },
          capture: { default_mode: body.predictor === 'scopeoracle' ? 'detailed' : 'metadata', redaction_enabled: true, raw_event_retention: false },
          notifications: { enabled: body.notifications_enabled, allow_simulated_alerts: body.notifications_enabled && body.predictor === 'mock', allow_scopeoracle_notifications: body.notifications_enabled && body.predictor === 'scopeoracle' },
          controller: { interruption_enabled: interruptionEnabled }
        };
        const saved = updateConfig({ file: configPath(), expectedEtag: body.etag, updates, detailedCaptureConsent: consent, disableEnforcement: true });
        if (body.detailed_capture_consent === true) atomicWrite(`${configPath()}.detailed-consent`, { consent: 'detailed-capture-v1' });
        sendApiJson(res, 200, saved);
      } catch (error) { sendApiJson(res, error.statusCode || 400, { error: error.message || 'settings_save_failed' }); }
      return;
    }
    if (url.pathname === '/api/settings' && req.method === 'POST') {
      try {
        const body = await readApiJson(req);
        if (Object.keys(body).some(key => !['config', 'etag', 'detailed_capture_consent'].includes(key)) || typeof body.etag !== 'string' && body.etag !== null || typeof body.detailed_capture_consent !== 'boolean' && body.detailed_capture_consent !== undefined) throw new SettingsError('request contains unsupported settings fields');
        if (!body.config || typeof body.config !== 'object' || Array.isArray(body.config)) throw new SettingsError('config must be an object');
        validateModelSelection(body.config);
        sendApiJson(res, 200, updateConfig({ file: configPath(), expectedEtag: body.etag, updates: body.config, detailedCaptureConsent: body.detailed_capture_consent === true }));
      } catch (error) { sendApiJson(res, error.statusCode || 400, { error: error.message || 'settings_save_failed' }); }
      return;
    }
    if (url.pathname === '/api/settings/reset' && req.method === 'POST') {
      try {
        const body = await readApiJson(req);
        if (Object.keys(body).some(key => !['etag', 'confirm'].includes(key)) || (typeof body.etag !== 'string' && body.etag !== null) || body.confirm !== true) throw new SettingsError('reset requires explicit confirmation and the current settings version');
        sendApiJson(res, 200, updateConfig({ file: configPath(), expectedEtag: body.etag, reset: true }));
      } catch (error) { sendApiJson(res, error.statusCode || 400, { error: error.message || 'settings_reset_failed' }); }
      return;
    }
    if (url.pathname === '/api/settings/context' && req.method === 'POST') {
      try {
        const body = await readApiJson(req, 80 * 1024);
        if (Object.keys(body).some(key => !['etag', 'system_prompt', 'user_intent'].includes(key)) || (typeof body.etag !== 'string' && body.etag !== null)) throw new SettingsError('request contains unsupported Authorization Context fields');
        const value = updateProjectContext({ configFile: configPath(), expectedEtag: body.etag, systemPrompt: body.system_prompt, userIntent: body.user_intent });
        sendApiJson(res, 200, { project_path: value.project, context: value.context, etag: value.etag, configured: true });
      } catch (error) { sendApiJson(res, error.statusCode || 400, { error: error.message || 'authorization_context_save_failed' }); }
      return;
    }
    if (url.pathname === '/api/settings/context/clear' && req.method === 'POST') {
      try {
        const body = await readApiJson(req);
        if (Object.keys(body).some(key => !['etag', 'confirm'].includes(key)) || (typeof body.etag !== 'string' && body.etag !== null) || body.confirm !== true) throw new SettingsError('clearing Authorization Context requires explicit confirmation');
        const value = updateProjectContext({ configFile: configPath(), expectedEtag: body.etag, clear: true });
        sendApiJson(res, 200, { project_path: value.project, context: null, etag: null, configured: false });
      } catch (error) { sendApiJson(res, error.statusCode || 400, { error: error.message || 'authorization_context_clear_failed' }); }
      return;
    }
    if (url.pathname === '/api/settings/controller/evaluate' && req.method === 'POST') {
      try {
        const body = await readApiJson(req, 8192);
        if (Object.keys(body).some(key => key !== 'command') || typeof body.command !== 'string' || body.command.length > 4096) throw new SettingsError('evaluation accepts one command string up to 4096 characters');
        const context = loadProjectAuthorizationContext();
        const result = evaluateObservedCommand({ command: body.command, contextBinding: context?.binding || null, config: loadConfig() });
        sendApiJson(res, 200, { evaluation: result, enforcement_enabled: loadConfig().controller.enforcement_enabled, executed: false });
      } catch (error) { sendApiJson(res, error.statusCode || 400, { error: error.message || 'policy_evaluation_failed' }); }
      return;
    }
    if (url.pathname === '/api/settings/test-alert' && req.method === 'POST') {
      try {
        const body = await readApiJson(req, 1024);
        if (Object.keys(body).length) throw new SettingsError('test alert does not accept input fields');
        sendApiJson(res, 200, await createSettingsTestAlert());
      } catch (error) { sendApiJson(res, error.statusCode || 400, { error: error.message || 'test_alert_failed' }); }
      return;
    }
    if (url.pathname === '/api/settings/test-notification' && req.method === 'POST') {
      try {
        const body = await readApiJson(req, 1024);
        if (Object.keys(body).length) throw new SettingsError('test notification does not accept input fields');
        sendApiJson(res, 200, await sendSettingsTestNotification());
      } catch (error) { sendApiJson(res, error.statusCode || 400, { error: error.message || 'test_notification_failed' }); }
      return;
    }
    // Session, prediction, alert, and analysis read APIs.
    if (url.pathname === '/api/sessions') {
      const values = listSessions(STORE).map(s => summarizeSession(s));
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }).end(JSON.stringify(values)); return;
    }
    if (url.pathname === '/api/events') {
      const id = url.searchParams.get('session'); if (!SESSION_ID.test(id || '')) { res.writeHead(400).end('invalid session'); return; }
      const session = readSession(STORE, id); if (!session) { res.writeHead(404).end('not found'); return; }
      const afterRaw = Number(url.searchParams.get('after') || 0); const limitRaw = Number(url.searchParams.get('limit') || 2000);
      const after = Number.isSafeInteger(afterRaw) && afterRaw >= 0 ? afterRaw : 0; const limit = Number.isSafeInteger(limitRaw) ? Math.max(1, Math.min(2000, limitRaw)) : 2000;
      const all = session.events.filter(event => Number(event.sequence_number) > after); const events = all.slice(0, limit);
      const sources = { hooks: session.events.filter(event => event.source?.type === 'codex_hook').length, exec_json: session.events.filter(event => event.source?.type === 'codex_exec_json').length, app_server: session.events.filter(event => event.source?.type === 'codex_app_server').length, lifecycle: session.events.filter(event => event.source?.type === 'agenzer.lifecycle').length };
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }).end(JSON.stringify({ session_id: id, total_count: session.event_count, invalid_lines: session.invalid_lines, events, has_more: all.length > events.length, next_after: events.at(-1)?.sequence_number || after, instrumentation: sources })); return;
    }
    if (url.pathname === '/api/correlations') {
      const id = url.searchParams.get('session'); if (!SESSION_ID.test(id || '')) { res.writeHead(400).end('invalid session'); return; }
      const session = readSession(STORE, id); if (!session) { res.writeHead(404).end('not found'); return; }
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }).end(JSON.stringify(correlateEvents(session.events))); return;
    }
    if (url.pathname === '/api/engine/status') {
      const selected = loadConfig().engine;
      const status = await engineStatus(selected.predictor ? managedEngineStore(STORE, selected.predictor, selected.scopeoracle_model_id) : STORE);
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }).end(JSON.stringify(status)); return;
    }
    if (url.pathname === '/api/predictions') {
      const id = url.searchParams.get('session');
      if (id && !SESSION_ID.test(id)) { res.writeHead(400).end('invalid session'); return; }
      const anchor = url.searchParams.get('anchor_event_id');
      if (anchor && !ALERT_ID.test(anchor)) { res.writeHead(400).end('invalid event id'); return; }
      const values = listPredictions(STORE, id || null).filter(value => !anchor || value.anchor_event_id === anchor);
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }).end(JSON.stringify(values)); return;
    }
    if (url.pathname === '/api/prediction') {
      const id = url.searchParams.get('session'), predictionId = url.searchParams.get('id');
      if (!SESSION_ID.test(id || '') || !ALERT_ID.test(predictionId || '')) { res.writeHead(400).end('invalid prediction target'); return; }
      const value = getPrediction(STORE, predictionId);
      if (!value || value.session_id !== id) { res.writeHead(404).end('not found'); return; }
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }).end(JSON.stringify(value)); return;
    }
    if (url.pathname === '/api/alerts') {
      const id = url.searchParams.get('session');
      if (id && !SESSION_ID.test(id)) { res.writeHead(400).end('invalid session'); return; }
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }).end(JSON.stringify(listAlerts(STORE, id || null))); return;
    }
    // Recorded analysis and export APIs operate on stored observations only.
    if (handleAttackPathRequest({ req, res, url, store: STORE, sessionIdPattern: SESSION_ID, readSession, sendApiJson })) return;
    if (url.pathname === '/api/analysis/graph') {
      const id = url.searchParams.get('session'); if (!SESSION_ID.test(id || '')) { res.writeHead(400).end('invalid session'); return; }
      const session = readSession(STORE, id); if (!session) { res.writeHead(404).end('not found'); return; }
      const maxRaw = Number(url.searchParams.get('max_events') || MAX_GRAPH_EVENTS); const maxEvents = Number.isSafeInteger(maxRaw) ? Math.max(1, Math.min(MAX_GRAPH_EVENTS, maxRaw)) : MAX_GRAPH_EVENTS;
      const graph = buildBehaviorGraph(session.events, { maxEvents });
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }).end(JSON.stringify(graph)); return;
    }
    if (url.pathname === '/api/analysis/state') {
      const id = url.searchParams.get('session'); if (!SESSION_ID.test(id || '')) { res.writeHead(400).end('invalid session'); return; }
      const session = readSession(STORE, id); if (!session) { res.writeHead(404).end('not found'); return; }
      const ordered = orderEvents(session.events).events;
      const sequence = url.searchParams.get('sequence');
      const cursor = sequence === null ? ordered.length - 1 : ordered.findIndex(event => Number(event.sequence_number) === Number(sequence));
      if (sequence !== null && cursor < 0) { res.writeHead(400).end('unknown sequence'); return; }
      const state = reconstructObservableState(ordered, cursor);
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }).end(JSON.stringify({ cursor, state })); return;
    }
    if (url.pathname === '/api/analysis/diff') {
      const left = url.searchParams.get('left'); const right = url.searchParams.get('right');
      if (!SESSION_ID.test(left || '') || !SESSION_ID.test(right || '')) { res.writeHead(400).end('invalid session'); return; }
      const a = readSession(STORE, left); const b = readSession(STORE, right);
      if (!a || !b) { res.writeHead(404).end('not found'); return; }
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }).end(JSON.stringify(compareTraces(a.events, b.events))); return;
    }
    if (url.pathname === '/api/analysis/export') {
      const id = url.searchParams.get('session'); if (!SESSION_ID.test(id || '')) { res.writeHead(400).end('invalid session'); return; }
      const session = readSession(STORE, id); if (!session) { res.writeHead(404).end('not found'); return; }
      const format = url.searchParams.get('format') || 'events';
      let value;
      if (format === 'events') value = { export_schema_version: '1.0', exported_at: new Date().toISOString(), session_id: id, event_count: session.event_count, events: session.events, limitations: ['Recorded observations only; detailed data may contain sensitive content'] };
      else if (format === 'graph') value = { export_schema_version: '1.0', exported_at: new Date().toISOString(), session_id: id, graph: buildBehaviorGraph(session.events), limitations: ['Graph relationships do not establish causation'] };
      else if (format === 'attack-path') value = { export_schema_version: '1.0', exported_at: new Date().toISOString(), session_id: id, graph: buildAttackPathGraph(session.events, { sessionId: id, invalidLineCount: session.invalid_lines }), limitations: ['Live source trust and collection completeness are not established; no verified attack-success claim is produced.'] };
      else if (format === 'state') {
        const ordered = orderEvents(session.events).events; const sequence = url.searchParams.get('sequence');
        const cursor = sequence === null ? ordered.length - 1 : ordered.findIndex(event => Number(event.sequence_number) === Number(sequence));
        if (sequence !== null && cursor < 0) { res.writeHead(400).end('unknown sequence'); return; }
        value = { export_schema_version: '1.0', exported_at: new Date().toISOString(), session_id: id, state: reconstructObservableState(ordered, cursor), limitations: ['Recorded observable state only'] };
      }
      else { res.writeHead(400).end('unsupported export format'); return; }
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'content-disposition': `attachment; filename="agenzer-${id}-${format}.json"`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }).end(JSON.stringify(value, null, 2)); return;
    }
    res.writeHead(404).end('not found');
  });
  server.listen(0, '127.0.0.1', () => {
    const address = server.address(); expectedHost = `127.0.0.1:${address.port}`; expectedOrigin = `http://${expectedHost}`;
    const query = new URLSearchParams();
    if (targetSession) query.set('session', targetSession);
    if (targetEventId) query.set('event', targetEventId);
    if (targetPredictionId) query.set('prediction', targetPredictionId);
    if (targetAlertId) query.set('alert', targetAlertId);
    const url = `${expectedOrigin}/${query.size ? `?${query}` : ''}#${token}`;
    process.stdout.write(`${url}\n`);
    try { const config = loadConfig(); if (process.platform === 'darwin' && (forceOpen || config.inspector.auto_open) && process.env.AGENZER_NO_OPEN !== '1') spawn('open', [url], { stdio: 'ignore' }).unref(); }
    catch { /* malformed optional config cannot impair the agent launcher */ }
  });
  server.once('error', error => { process.stderr.write(`agenzer: inspector unavailable (${error.code || 'error'})\n`); process.exitCode = 1; });
  const stop = () => server.close(() => process.exit(0)); process.once('SIGINT', stop); process.once('SIGTERM', stop);
}

// --- CLI command handlers ---
function printUsage() {
  process.stdout.write(`AgenZer ${VERSION}\nUsage:\n  agenzer codex [codex arguments...]\n  agenzer\n  agenzer run [--engine mock|scopeoracle] [--capture metadata|detailed] [--authorization-context file.json] [--instrumentation app-server] codex [codex arguments...]\n  agenzer engine start --predictor mock\n  agenzer engine status|stop|doctor\n  agenzer sessions\n  agenzer inspect [session-id] [--event event-id|--prediction prediction-id]\n  agenzer predictions <session-id>\n  agenzer alerts [session-id]\n  agenzer alert open <alert-id>\n  agenzer events <session-id> [--detailed]\n  agenzer status <session-id>\n  agenzer setup codex --project <directory> [--dry-run|--apply]\n  agenzer doctor\n  agenzer export <session-id> [--output <file>]\n  agenzer delete <session-id> --yes [--force]\n  agenzer delete --all --yes [--force]\n  agenzer config\n  agenzer mock-alert\n`);
}
function printSessions() {
  const rows = listSessions(STORE);
  if (!rows.length) { process.stdout.write('No sessions recorded.\n'); return; }
  for (const s of rows) { const first = s.events[0] || {}; process.stdout.write(`${s.session_id}\t${s.event_count} events\t${first.agent?.type || 'unknown'} ${first.agent?.version || ''}\t${s.updated_at}\n`); }
}
function printEvents(id, detailed = false) {
  const data = readSession(STORE, id); if (!data) { process.stderr.write('agenzer: session not found\n'); process.exitCode = 1; return; }
  for (const event of data.events) {
    if (!detailed && event.data_capture?.mode === 'detailed' && event.payload) { const copy = structuredClone(event); delete copy.payload.details; process.stdout.write(`${JSON.stringify(copy)}\n`); }
    else process.stdout.write(`${JSON.stringify(event)}\n`);
  }
  if (data.invalid_lines) process.stderr.write(`agenzer: skipped ${data.invalid_lines} invalid line(s)\n`);
}
function doctor(args = []) {
  let agent; try { agent = detectCodex(); } catch (error) { process.stderr.write(`agenzer: config error: ${error.message}\n`); process.exitCode = 1; return; }
  let config; let configError = null;
  try { config = loadConfig(); } catch (error) { configError = error.message; }
  const projectAt = args.indexOf('--project'); let hooks = { status: 'UNKNOWN', trust: 'UNKNOWN' };
  if (projectAt >= 0 && args[projectAt + 1]) {
    try { const plan = planSetup(args[projectAt + 1]); hooks = { status: plan.added.length ? 'PARTIAL_OR_NOT_INSTALLED' : 'AGENZER_COMMANDS_PRESENT', trust: 'UNKNOWN', path: plan.file }; }
    catch (error) { hooks = { status: 'INVALID_OR_UNREADABLE', trust: 'UNKNOWN', error: error.message }; }
  }
  const status = { node: process.version, platform: process.platform, config_file: configPath(), config_valid: !configError, config_error: configError, capture_default: config?.capture.default_mode || null, storage_dir: STORE, storage_writable: false, codex: { installed: !!agent.executable, executable: agent.executable, version: agent.agent_version, native_launch: agent.native_launch, instrumentation: agent.instrumentation, verified_manual_conditions: { hooks: { verified: true, conditions: ['--no-daemon', 'trusted-project-hooks', 'USER_REPORTED_MANUAL_TEST'] }, exec_json: { verified: true, evidence: 'Phase 0.1 single real run; inherited baseline' } } }, project_hooks: hooks, inspector: { bind_host: '127.0.0.1', authentication: 'per-process bearer token' } };
  try { ensureStore(); fs.accessSync(STORE, fs.constants.W_OK); status.storage_writable = true; } catch {}
  process.stdout.write(`${JSON.stringify(status, null, 2)}\n`);
  if (configError) process.exitCode = 1;
}
function setupCodex(args) {
  if (args.includes('--dry-run') && args.includes('--apply')) throw new Error('choose either --dry-run or --apply');
  const projectAt = args.indexOf('--project'); const project = projectAt >= 0 ? args[projectAt + 1] : null;
  if (!project) throw new Error('setup codex requires --project <directory>');
  const apply = args.includes('--apply');
  const plan = planSetup(project);
  process.stdout.write(`${apply ? 'Will install' : 'Dry run'} project Codex hooks at ${plan.file}\n`);
  process.stdout.write(`Hooks added: ${plan.added.length ? plan.added.join(', ') : '(already installed)'}\n`);
  process.stdout.write(`Command: ${plan.command}\n`);
  process.stdout.write('Hook Trust remains under your control. Review and trust the hooks in Codex /hooks after setup.\n');
  if (apply && plan.added.length) process.stdout.write(`Updated ${applySetup(plan)}\n`);
  else if (apply) process.stdout.write('No changes needed; project Hooks were already configured.\n');
  else process.stdout.write('No files changed. Pass --apply to write this project-local merge.\n');
}
function deleteCommand(id, yes, force = false) {
  const all = id === '--all';
  if (!all && !SESSION_ID.test(id || '')) throw new Error('delete requires a valid session UUID, or use: agenzer delete --all --yes');
  if (!yes) { process.stderr.write(`agenzer: deletion requires explicit --yes; ${all ? 'this removes every recorded session' : 'this removes only the selected session'} and its prediction history\n`); process.exitCode = 2; return; }
  const targets = all ? listSessions(STORE) : [readSession(STORE, id)].filter(Boolean);
  const active = targets.filter(session => session.events.at(-1)?.event_type !== 'MONITOR_STOPPED');
  if (active.length && !force) {
    process.stderr.write(`agenzer: ${active.length === 1 && !all ? 'session may still be active or ended unexpectedly' : `${active.length} session(s) may still be active or ended unexpectedly`}; inspect and pass --force only if deletion is intended\n`);
    process.exitCode = 2; return;
  }
  if (!targets.length) { process.stdout.write(all ? 'No sessions recorded.\n' : 'Session data not found.\n'); return; }
  let removed = 0;
  for (const session of targets) {
    if (deleteSession(STORE, session.session_id)) removed++;
    deleteSessionRecords(STORE, session.session_id);
  }
  process.stdout.write(all ? `Deleted ${removed} AgenZer session(s) and their prediction histories\n` : `Deleted AgenZer session ${id} and its prediction history\n`);
}
function exportSession(id, output) {
  const data = readSession(STORE, id); if (!data) { process.stderr.write('agenzer: session not found\n'); process.exitCode = 1; return; }
  const body = data.events.map(event => JSON.stringify(event)).join('\n') + (data.events.length ? '\n' : '');
  if (output) fs.writeFileSync(path.resolve(output), body, { flag: 'wx', mode: 0o600 }); else process.stdout.write(body);
}
function mockAlert() {
  ensureStore(); const sessionId = crypto.randomUUID(); const event = makeEvent(sessionId, 1, 'MOCK_RISK_ALERT', { label: 'MOCK ONLY', score: 0.93 });
  appendSessionEvent(STORE, sessionId, { ...event, observation_status: 'MOCK' }); process.stdout.write(`MOCK ONLY: created session ${sessionId}\n`); serveUi(sessionId);
}

// --- Predictor selection and Engine lease lifecycle ---
async function runWithEngine(parsed) {
  const executable = resolveExecutable('codex');
  if (!executable) { process.stderr.write('agenzer: codex executable not found on PATH\n'); process.exitCode = 127; return; }
  let config;
  try { config = loadConfig(); }
  catch (error) { process.stderr.write(`agenzer: config error: ${error.message}\n`); process.exitCode = 2; return; }
  let authorizationContext = null;
  const projectRoot = resolveCodexProjectRoot(parsed.args);
  try {
    authorizationContext = parsed.authorizationContextPath
      ? loadAuthorizationContext(parsed.authorizationContextPath, { includeContent: true })
      : (projectRoot ? loadProjectAuthorizationContext({ cwd: projectRoot, includeContent: true }) : null);
  }
  catch (error) { process.stderr.write(`agenzer: authorization context: ${error.message}\n`); process.exitCode = 2; return; }
  const predictorType = parsed.engine || (config.engine.enabled ? config.engine.predictor : null);
  const sessionId = crypto.randomUUID();
  const instrumentation = selectInstrumentation(parsed.args, resolveAgentVersion(executable), parsed.instrumentationMode);
  const explicitEngine = parsed.engine !== null;
  let engineLease = null, engineEnabled = false;
  const engineStore = predictorType ? managedEngineStore(STORE, predictorType, config.engine.scopeoracle_model_id) : STORE;
  if (explicitEngine || config.engine.enabled) {
    try {
      engineLease = launchEngine(engineStore, predictorType, { scopeOracleRoot: parsed.scopeOracleRoot, scopeOracleModelId: config.engine.scopeoracle_model_id, timeoutMs: config.engine.scopeoracle_timeout_ms, queueCapacity: Math.min(config.engine.queue_capacity, 8), autoManaged: true, sessionId });
      engineEnabled = true;
      if (engineLease.started) process.stderr.write('agenzer: prediction Engine is starting in the background; Codex will continue without waiting for model readiness\n');
    } catch (error) { process.stderr.write(`agenzer: prediction Engine unavailable; continuing without predictions (${error.message})\n`); }
  }
  const predictionEnabled = engineEnabled && (predictorType === 'scopeoracle'
    ? config.prediction.enabled
    : (parsed.engine === 'mock' || (config.prediction.enabled && config.prediction.allow_mock)));
  if (instrumentation.mode === 'lifecycle-only') process.stderr.write(`agenzer: ${instrumentation.capability}; Codex turns, tools, and responses are not being observed; ScopeOracle predictions and automatic interruption are unavailable for this run\n`);
  await runCodex(parsed.args, parsed.mode, { config, sessionId, engineStore, engineLease, engineSessionLease: engineLease?.sessionLease, engineEnabled, predictionEnabled, predictorType, authorizationContext, instrumentationMode: instrumentation.mode, instrumentationCapability: instrumentation.capability });
}

function forwardCodex(args) {
  const executable = resolveExecutable('codex');
  if (!executable) { process.stderr.write('agenzer: codex executable not found on PATH\n'); process.exitCode = 127; return; }
  const child = spawnSync(executable, args, { stdio: 'inherit', env: process.env, cwd: process.cwd() });
  if (child.error) { process.stderr.write(`agenzer: could not start codex: ${child.error.message}\n`); process.exitCode = child.error.code === 'ENOENT' ? 127 : 1; return; }
  process.exitCode = child.status === null ? 1 : child.status;
}

async function engineCommand(action, args) {
  if (action === 'start') {
    const predictorAt = args.indexOf('--predictor');
    const predictor = predictorAt < 0 ? null : args[predictorAt + 1];
    if (!['mock', 'scopeoracle'].includes(predictor)) throw new Error('engine start requires explicit --predictor mock|scopeoracle');
    const rootAt = args.indexOf('--scopeoracle-root');
    const options = { scopeOracleModelId: loadConfig().engine.scopeoracle_model_id, persistent: true };
    if (rootAt >= 0) {
      options.scopeOracleRoot = args[rootAt + 1];
      if (!options.scopeOracleRoot || options.scopeOracleRoot.startsWith('--')) throw new Error('--scopeoracle-root requires a directory path');
    }
    const timeoutAt = args.indexOf('--timeout-ms');
    if (timeoutAt >= 0) {
      options.timeoutMs = Number(args[timeoutAt + 1]);
      if (!Number.isInteger(options.timeoutMs) || options.timeoutMs < 100 || options.timeoutMs > 30000) throw new Error('--timeout-ms must be between 100 and 30000');
    }
    const lease = launchEngine(STORE, predictor, options);
    const health = await waitForEngine(STORE, predictor === 'scopeoracle' ? 180_000 : 8000);
    process.stdout.write(`${JSON.stringify({ ...health, started_by_this_command: lease.started, runtime_directory: lease.paths.directory }, null, 2)}\n`);
    return;
  }
  if (action === 'status') { process.stdout.write(`${JSON.stringify(await engineStatus(STORE), null, 2)}\n`); return; }
  if (action === 'stop') { process.stdout.write(`${JSON.stringify(await stopEngine(STORE), null, 2)}\n`); return; }
  if (action === 'doctor') { process.stdout.write(`${JSON.stringify(engineDoctor(STORE), null, 2)}\n`); return; }
  throw new Error('engine command must be start, status, stop, or doctor');
}

function predictionsCommand(sessionId) {
  if (!SESSION_ID.test(sessionId || '')) throw new Error('predictions requires a valid AgenZer session UUID');
  if (!readSession(STORE, sessionId)) throw new Error('session not found');
  process.stdout.write(`${JSON.stringify(listPredictions(STORE, sessionId), null, 2)}\n`);
}

function alertsCommand(sessionId = null) {
  if (sessionId && !SESSION_ID.test(sessionId)) throw new Error('alerts session filter must be a valid AgenZer session UUID');
  process.stdout.write(`${JSON.stringify(listAlerts(STORE, sessionId), null, 2)}\n`);
}

function inspectCommand(sessionId, args) {
  if (sessionId && !SESSION_ID.test(sessionId)) throw new Error('inspect requires a valid AgenZer session UUID');
  if (!sessionId && args.length) throw new Error('deep links require a session UUID');
  let eventId = null, predictionId = null;
  for (let index = 0; index < args.length; index += 2) {
    const flag = args[index], value = args[index + 1];
    if (!value || !ALERT_ID.test(value)) throw new Error('inspect event and prediction identifiers must be UUIDs');
    if (flag === '--event' && !eventId && !predictionId) eventId = value;
    else if (flag === '--prediction' && !predictionId && !eventId) predictionId = value;
    else throw new Error('inspect accepts only one of --event or --prediction');
  }
  if (eventId && !readSession(STORE, sessionId)?.events.some(event => event.event_id === eventId)) throw new Error('event does not belong to the requested session');
  if (predictionId) {
    const prediction = getPrediction(STORE, predictionId);
    if (!prediction || prediction.session_id !== sessionId) throw new Error('prediction does not belong to the requested session');
  }
  serveUi(sessionId, { eventId, predictionId });
}

function findInterruptionEvent(sessions, eventId) {
  return sessions.map(session => ({ session, event: session.events.find(item => item.event_id === eventId && item.event_type === 'TURN_INTERRUPTION_CONFIRMED') })).find(item => item.event) || null;
}

function alertCommand(action, alertId) {
  if (action !== 'open' || !ALERT_ID.test(alertId || '')) throw new Error('usage: agenzer alert open <alert-uuid>');
  const alert = getAlert(STORE, alertId);
  if (!alert) {
    const interruption = findInterruptionEvent(listSessions(STORE), alertId);
    if (interruption) { serveUi(interruption.session.session_id, { eventId: interruption.event.event_id, forceOpen: true }); return; }
    serveUi(null, { alertId, forceOpen: true }); return;
  }
  const prediction = getPrediction(STORE, alert.prediction_id);
  if (!prediction || prediction.session_id !== alert.session_id || prediction.anchor_event_id !== alert.anchor_event_id) { serveUi(null, { alertId, forceOpen: true }); return; }
  appendAlert(STORE, { ...alert, delivery_status: 'OPEN_REQUESTED', open_requested_at: new Date().toISOString() });
  serveUi(alert.session_id, { predictionId: prediction.prediction_id, forceOpen: true });
}

// --- Command dispatch ---
function main(argv) {
  const [command, subcommand, ...args] = argv;
  if (!command) { serveUi(); return; }
  if (['--help', '-h', 'help'].includes(command)) { printUsage(); return; }
  if (command === '--version' || command === '-V') { process.stdout.write(`agenzer ${VERSION}\n`); return; }
  if (command === '__monitor') { monitorMain(subcommand, args[0], args[1]); return; }
  if (command === 'codex') {
    const codexArgs = subcommand === undefined ? [] : [subcommand, ...args];
    if (codexArgs.some(arg => ['--help', '-h', '--version', '-V'].includes(arg))) { forwardCodex(codexArgs); return; }
    try { const parsed = parseLauncherOptions(['codex', ...codexArgs]); runWithEngine(parsed).catch(error => { process.stderr.write(`agenzer: ${error.message}\n`); process.exitCode = 2; }); }
    catch (error) { process.stderr.write(`agenzer: ${error.message}\n`); process.exitCode = 2; }
    return;
  }
  if (command === 'run') {
    try {
      const parsed = parseLauncherOptions([subcommand, ...args]);
      if (parsed.args.some(arg => ['--help', '-h', '--version', '-V'].includes(arg))) forwardCodex(parsed.args);
      else runWithEngine(parsed).catch(error => { process.stderr.write(`agenzer: ${error.message}\n`); process.exitCode = 2; });
    } catch (error) { process.stderr.write(`agenzer: ${error.message}\n`); process.exitCode = 2; }
    return;
  }
  if (command === 'engine') { engineCommand(subcommand, args).catch(error => { process.stderr.write(`agenzer: engine ${subcommand || ''}: ${error.message}\n`); process.exitCode = 1; }); return; }
  if (command === 'sessions') { printSessions(); return; }
  if (command === 'inspect') { try { inspectCommand(subcommand || null, args); } catch (error) { process.stderr.write(`agenzer: inspect: ${error.message}\n`); process.exitCode = 1; } return; }
  if (command === 'predictions') { try { predictionsCommand(subcommand); } catch (error) { process.stderr.write(`agenzer: predictions: ${error.message}\n`); process.exitCode = 1; } return; }
  if (command === 'alerts') { try { alertsCommand(subcommand || null); } catch (error) { process.stderr.write(`agenzer: alerts: ${error.message}\n`); process.exitCode = 1; } return; }
  if (command === 'alert') { try { alertCommand(subcommand, args[0]); } catch (error) { process.stderr.write(`agenzer: alert: ${error.message}\n`); process.exitCode = 1; } return; }
  if (command === 'events') { printEvents(subcommand, args.includes('--detailed')); return; }
  if (command === 'status') { const session = readSession(STORE, subcommand); if (!session) { process.stderr.write('agenzer: session not found\n'); process.exitCode = 1; return; } process.stdout.write(`${JSON.stringify({ session_id: subcommand, event_count: session.event_count, invalid_lines: session.invalid_lines, last_event_at: session.events.at(-1)?.observed_at || null, monitor_state: session.events.some(e => e.event_type === 'MONITORING_DEGRADED') ? 'DEGRADED' : (session.events.at(-1)?.event_type === 'MONITOR_STOPPED' ? 'STOPPED' : 'RECORDED'), capture_mode: session.events[0]?.data_capture?.mode || 'unknown' }, null, 2)}\n`); return; }
  if (command === 'setup' && subcommand === 'codex') { try { setupCodex(args); } catch (error) { process.stderr.write(`agenzer: setup failed: ${error.message}\n`); process.exitCode = 1; } return; }
  if (command === 'doctor') { doctor([subcommand, ...args].filter(Boolean)); return; }
  if (command === 'config') { try { process.stdout.write(`${JSON.stringify(loadConfig(), null, 2)}\n`); } catch (error) { process.stderr.write(`agenzer: ${error.message}\n`); process.exitCode = 1; } return; }
  if (command === 'export') { try { const at = args.indexOf('--output'); exportSession(subcommand, at < 0 ? null : args[at + 1]); } catch (error) { process.stderr.write(`agenzer: export failed: ${error.message}\n`); process.exitCode = 1; } return; }
  if (command === 'delete') { try { deleteCommand(subcommand, args.includes('--yes'), args.includes('--force')); } catch (error) { process.stderr.write(`agenzer delete: ${error.message}\n`); process.exitCode = 2; } return; }
  if (command === 'mock-alert') { mockAlert(); return; }
  process.stderr.write('Usage: agenzer [codex [codex arguments...] | run [--engine mock|scopeoracle] [--scopeoracle-root directory] [--capture metadata|detailed] [--authorization-context file.json] codex [codex arguments...] | engine start --predictor mock|scopeoracle [--scopeoracle-root directory] [--timeout-ms ms]|status|stop|doctor | sessions | inspect [session-id] [--event id|--prediction id] | predictions <session-id> | alerts [session-id] | alert open <id> | events <session-id> | status <session-id> | setup codex --project <dir> | doctor | export <session-id> | delete <session-id> --yes [--force] | delete --all --yes [--force] | config | mock-alert]\n'); process.exitCode = 2;
}

if (require.main === module) main(process.argv.slice(2));
// --- Compatibility exports ---
module.exports = {
  main,
  parseLauncherOptions,
  loadAuthorizationContext,
  loadProjectAuthorizationContext,
  projectAuthorizationContextPath,
  resolveCodexProjectRoot,
  runCodex,
  makeEvent,
  authorizeApiRequest,
  emit,
  endMonitor,
  drainMonitor,
  monitorWriters,
  MAX_MONITOR_QUEUE_EVENTS,
  STORE,
  serveUi,
  selectInstrumentation,
  forwardCodex,
  findInterruptionEvent,
  VERSION,
  VERIFIED_APP_SERVER_VERSIONS
};
