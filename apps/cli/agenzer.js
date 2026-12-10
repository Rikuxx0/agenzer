#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');
const http = require('node:http');
const { appendSessionEvent, MAX_EVENT_BYTES, SESSION_ID, listSessions, readSession, deleteSession } = require('../monitor/storage');
const { CodexJsonStreamAdapter } = require('../monitor/codex-exec-json');
const { detectCodex } = require('./adapters/codex');
const { resolveExecutable } = require('./launcher/resolve-executable');
const { configPath, loadConfig } = require('./config');
const { planSetup, applySetup } = require('./setup-codex');
const { LocalEventBus } = require('../monitor/event-bus');
const { SessionManager } = require('../monitor/session-manager');
const { correlateEvents } = require('../monitor/correlation');

const STORE = path.resolve(process.env.AGENZER_DATA_DIR || path.join(os.homedir(), '.local', 'share', 'agenzer', 'sessions'));
const scriptPath = path.resolve(__filename);
const bus = new LocalEventBus();
const sessions = new SessionManager();
const monitorWriters = new WeakMap();
const MAX_MONITOR_QUEUE_EVENTS = 1024;
const MAX_MONITOR_QUEUE_BYTES = 4 * 1024 * 1024;

function ensureStore() { fs.mkdirSync(STORE, { recursive: true, mode: 0o700 }); fs.chmodSync(STORE, 0o700); }
function makeEvent(sessionId, sequence, eventType, payload = {}, captureMode = 'metadata') {
  return { schema_version: '0.2.0', event_id: crypto.randomUUID(), session_id: sessionId,
    sequence_number: sequence, occurred_at: null, observed_at: new Date().toISOString(), persisted_at: null,
    agent: { type: 'codex', version: process.env.AGENZER_AGENT_VERSION || null },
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
function resolveAgentVersion(executable) {
  try { const result = spawnSync(executable, ['--version'], { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] }); const match = /^codex-cli\s+(\S+)/m.exec(result.stdout || ''); return result.status === 0 && match ? match[1] : null; } catch { return null; }
}
function parseLauncherOptions(input) {
  const args = [...input]; let mode = loadConfig().capture.default_mode;
  if (args[0] === '--capture') {
    mode = args[1];
    if (!['metadata', 'detailed'].includes(mode)) throw new Error('--capture requires metadata or detailed');
    args.splice(0, 2);
  }
  if (args[0] !== 'codex') throw new Error('usage: agenzer run [--capture metadata|detailed] codex [codex arguments...]');
  return { mode, args: args.slice(1) };
}

function runCodex(args, captureMode = loadConfig().capture.default_mode) {
  const executable = resolveExecutable('codex');
  if (!executable) { process.stderr.write('agenzer: codex executable not found on PATH\n'); process.exitCode = 127; return; }
  const agentVersion = resolveAgentVersion(executable);
  ensureStore();
  const sessionId = crypto.randomUUID();
  const logPath = path.join(STORE, `${sessionId}.jsonl`);
  const monitor = startMonitor(sessionId, logPath, captureMode);
  const session = sessions.create({ session_id: sessionId, agent_type: 'codex', agent_version: agentVersion, launcher_pid: process.pid, monitor_pid: monitor.pid, capture_mode: captureMode, instrumentation_sources: args[0] === 'exec' && args.includes('--json') ? ['codex_exec_json', 'agenzer.lifecycle'] : ['codex_hook', 'agenzer.lifecycle'] });
  session.monitor_state = 'ACTIVE'; session.launcher_state = 'RUNNING';
  emit(monitor, makeEvent(sessionId, 1, 'SESSION_STARTED', { cwd: process.cwd(), launcher_pid: process.pid, capture_mode: captureMode }, captureMode));
  emit(monitor, makeEvent(sessionId, 2, 'MONITOR_STARTED', { monitor_pid: monitor.pid }, captureMode));
  const childEnv = { ...process.env, AGENZER_SESSION_ID: sessionId, AGENZER_DATA_DIR: STORE, AGENZER_CAPTURE_MODE: captureMode, AGENZER_AGENT_VERSION: agentVersion || '' };
  const structuredJsonMode = args[0] === 'exec' && args.includes('--json');
  const child = spawn(executable, args, { stdio: structuredJsonMode ? ['inherit', 'pipe', 'inherit'] : 'inherit', env: childEnv, cwd: process.cwd() });
  session.frontend_pid = child.pid;
  emit(monitor, makeEvent(sessionId, 3, 'AGENT_PROCESS_STARTED', { executable, pid: child.pid }, captureMode));
  let observedNativeTaskState = 'UNKNOWN';
  if (structuredJsonMode && child.stdout) {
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
    const failed = code !== 0 && code !== null;
    session.launcher_state = signal ? 'EXITED' : (failed ? 'FAILED' : 'EXITED');
    session.frontend_state = 'EXITED';
    session.native_task_state = observedNativeTaskState;
    emit(monitor, makeEvent(sessionId, 4, eventType, { exit_code: code, signal, frontend_state: 'EXITED', native_task_state: session.native_task_state }, captureMode));
    emit(monitor, makeEvent(sessionId, 5, 'MONITOR_STOPPED', { reason: 'launcher_exit' }, captureMode));
    endMonitor(monitor);
    if (signal && process.platform !== 'win32') { process.kill(process.pid, signal); return; }
    process.exitCode = code == null ? 1 : code;
  };
  const forwardSignal = signal => { if (child.exitCode === null && child.signalCode === null) child.kill(signal); };
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
  const handlers = new Map(signals.map(signal => [signal, () => forwardSignal(signal)]));
  for (const [signal, handler] of handlers) process.on(signal, handler);
  child.once('error', error => {
    if (settled) return;
    settled = true;
    for (const [signal, handler] of handlers) process.off(signal, handler);
    session.launcher_state = 'FAILED'; session.frontend_state = 'EXITED'; session.monitor_state = 'DEGRADED';
    emit(monitor, makeEvent(sessionId, 4, 'AGENT_PROCESS_FAILED', { error_code: error.code || 'SPAWN_ERROR' }, captureMode));
    emit(monitor, makeEvent(sessionId, 5, 'MONITORING_DEGRADED', { reason: 'agent_spawn_failure' }, captureMode));
    endMonitor(monitor); process.stderr.write(`agenzer: could not start codex: ${error.code || 'spawn error'}\n`); process.exitCode = 127;
  });
  child.once('exit', (code, signal) => {
    for (const [name, handler] of handlers) process.off(name, handler);
    finish(code, signal, code === 0 ? 'AGENT_PROCESS_EXITED' : 'SESSION_FAILED');
  });
}

function startMonitor(sessionId, logPath, captureMode = 'metadata') {
  const monitor = spawn(process.execPath, [scriptPath, '__monitor', sessionId, logPath], { stdio: ['pipe', 'ignore', 'ignore'], detached: false });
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

function monitorMain(sessionId, logPath) {
  if (!SESSION_ID.test(sessionId) || path.dirname(path.resolve(logPath)) !== STORE) process.exit(2);
  ensureStore(); let buffer = '';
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
      } catch { /* malformed individual events do not terminate collection */ }
    }
    if (Buffer.byteLength(buffer) > MAX_EVENT_BYTES) buffer = '';
  });
}

function escapeHtml(s) { return s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function constantTimeEqual(a, b) { const left = Buffer.from(String(a)); const right = Buffer.from(String(b)); return left.length === right.length && crypto.timingSafeEqual(left, right); }
function authorizeApiRequest({ remoteAddress, host, expectedHost, origin, expectedOrigin, method, authorization, token }) {
  if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(remoteAddress) || host !== expectedHost) return 403;
  if (origin && origin !== expectedOrigin) return 403;
  if (method !== 'GET' || !constantTimeEqual(String(authorization || '').replace(/^Bearer\s+/i, ''), token)) return 401;
  return 200;
}
function serveUi(targetSession = null) {
  const token = crypto.randomBytes(32).toString('base64url');
  let expectedHost = null; let expectedOrigin = null;
  const server = http.createServer((req, res) => {
    const remoteOk = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
    const hostOk = req.headers.host === expectedHost;
    if (!remoteOk || !hostOk) { res.writeHead(403).end('forbidden'); return; }
    const url = new URL(req.url, `http://${expectedHost}`);
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
      const html = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"><title>AgenZer Inspector</title><style>body{font:14px system-ui;margin:2rem auto;max-width:1100px;padding:0 1rem;color:#172033}select{padding:.5rem}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#f4f6fa;padding:1rem;border-radius:8px}li{margin:.35rem 0}.bar{display:flex;gap:1rem;align-items:center}</style><h1>AgenZer Inspector</h1><div class="bar"><label>Session <select id="session"></select></label><span id="status">Connecting…</span></div><h2>Timeline</h2><ol id="timeline"></ol><h2>Event details</h2><pre id="detail">Select an event</pre><script>const token=location.hash.slice(1);history.replaceState(null,'',location.pathname);let cursor=0;let chosen=${JSON.stringify(targetSession)};const auth={headers:{Authorization:'Bearer '+token}};const select=document.querySelector('#session');async function load(){if(!token){document.querySelector('#status').textContent='Inspector token missing; restart AgenZer.';return}const sr=await fetch('/api/sessions',{...auth,cache:'no-store'});if(!sr.ok){document.querySelector('#status').textContent='Unauthorized or unavailable';return}const all=await sr.json();const prior=select.value;select.replaceChildren(...all.map(s=>{const o=document.createElement('option');o.value=s.session_id;o.textContent=s.session_id+' · '+s.agent_type+' '+(s.agent_version||'')+' · '+s.event_count+' events · '+(s.capture_mode||'recorded')+' · launcher '+s.launcher_state+' · monitor '+s.monitor_state;return o}));if(chosen&&all.some(s=>s.session_id===chosen))select.value=chosen;else if(prior&&all.some(s=>s.session_id===prior))select.value=prior;chosen=select.value;if(!chosen){document.querySelector('#status').textContent='No sessions recorded · waiting for local events';return}const er=await fetch('/api/events?session='+encodeURIComponent(chosen),{...auth,cache:'no-store'});if(!er.ok)return;const body=await er.json();cursor=body.events.length;const list=document.querySelector('#timeline');list.replaceChildren(...body.events.map(e=>{const li=document.createElement('li');const b=document.createElement('button');b.textContent='#'+e.sequence_number+' '+e.event_type+' · '+e.source.type+' · '+e.observed_at+(e.payload.tool_name?' · '+e.payload.tool_name:'');b.onclick=()=>document.querySelector('#detail').textContent=JSON.stringify(e,null,2);li.append(b);return li}));const status=all.find(s=>s.session_id===chosen);document.querySelector('#status').textContent='Monitor '+(status?.monitor_state||'UNKNOWN')+' · Native task '+(status?.native_task_state||'UNKNOWN')+' · Hooks '+body.instrumentation.hooks+' · Exec JSON '+body.instrumentation.exec_json+(body.invalid_lines?' · '+body.invalid_lines+' invalid lines skipped':'')+' · refreshes every second'}setInterval(()=>load().catch(()=>document.querySelector('#status').textContent='Monitor/storage unavailable'),1000);select.onchange=()=>{chosen=select.value;load()};load().catch(()=>document.querySelector('#status').textContent='Monitor/storage unavailable');</script>`;
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'", 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'cache-control': 'no-store' }).end(html); return;
    }
    const authorizationStatus = authorizeApiRequest({ remoteAddress: req.socket.remoteAddress, host: req.headers.host, expectedHost, origin: req.headers.origin, expectedOrigin, method: req.method, authorization: req.headers.authorization, token });
    if (authorizationStatus !== 200) { res.writeHead(authorizationStatus, { 'cache-control': 'no-store' }).end(authorizationStatus === 403 ? 'forbidden' : 'unauthorized'); return; }
    if (url.pathname === '/api/sessions') {
      const values = listSessions(STORE).map(s => { const first = s.events[0] || {}; const last = s.events.at(-1) || {}; const processEnd = [...s.events].reverse().find(event => ['AGENT_PROCESS_EXITED', 'SESSION_FAILED', 'AGENT_PROCESS_FAILED'].includes(event.event_type)); const degraded = s.events.some(event => event.event_type === 'MONITORING_DEGRADED'); return { session_id: s.session_id, event_count: s.event_count, invalid_lines: s.invalid_lines, started_at: first.observed_at || null, updated_at: s.updated_at, agent_type: first.agent?.type || null, agent_version: first.agent?.version || null, capture_mode: first.data_capture?.mode || 'unknown', launcher_state: !processEnd ? 'UNKNOWN' : (processEnd.event_type === 'AGENT_PROCESS_EXITED' ? 'EXITED' : 'FAILED'), native_task_state: processEnd?.payload?.native_task_state || 'UNKNOWN', monitor_state: degraded ? 'DEGRADED' : (last.event_type === 'MONITOR_STOPPED' ? 'STOPPED' : 'UNKNOWN') }; });
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }).end(JSON.stringify(values)); return;
    }
    if (url.pathname === '/api/events') {
      const id = url.searchParams.get('session'); if (!SESSION_ID.test(id || '')) { res.writeHead(400).end('invalid session'); return; }
      const session = readSession(STORE, id); if (!session) { res.writeHead(404).end('not found'); return; }
      const sources = { hooks: session.events.filter(event => event.source?.type === 'codex_hook').length, exec_json: session.events.filter(event => event.source?.type === 'codex_exec_json').length, lifecycle: session.events.filter(event => event.source?.type === 'agenzer.lifecycle').length };
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }).end(JSON.stringify({ ...session, instrumentation: sources })); return;
    }
    if (url.pathname === '/api/correlations') {
      const id = url.searchParams.get('session'); if (!SESSION_ID.test(id || '')) { res.writeHead(400).end('invalid session'); return; }
      const session = readSession(STORE, id); if (!session) { res.writeHead(404).end('not found'); return; }
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }).end(JSON.stringify(correlateEvents(session.events))); return;
    }
    res.writeHead(404).end('not found');
  });
  server.listen(0, '127.0.0.1', () => {
    const address = server.address(); expectedHost = `127.0.0.1:${address.port}`; expectedOrigin = `http://${expectedHost}`;
    const url = `${expectedOrigin}${targetSession ? `/?session=${encodeURIComponent(targetSession)}` : '/'}#${token}`;
    process.stdout.write(`${url}\n`);
    try { const config = loadConfig(); if (process.platform === 'darwin' && config.inspector.auto_open && process.env.AGENZER_NO_OPEN !== '1') spawn('open', [url], { stdio: 'ignore' }).unref(); }
    catch { /* malformed optional config cannot impair the agent launcher */ }
  });
  server.once('error', error => { process.stderr.write(`agenzer: inspector unavailable (${error.code || 'error'})\n`); process.exitCode = 1; });
  const stop = () => server.close(() => process.exit(0)); process.once('SIGINT', stop); process.once('SIGTERM', stop);
}

function printUsage() {
  process.stdout.write(`AgenZer 1.0.0\nUsage:\n  agenzer\n  agenzer run [--capture metadata|detailed] codex [codex arguments...]\n  agenzer sessions\n  agenzer inspect [session-id]\n  agenzer events <session-id> [--detailed]\n  agenzer status <session-id>\n  agenzer setup codex --project <directory> [--dry-run|--apply]\n  agenzer doctor\n  agenzer export <session-id> [--output <file>]\n  agenzer delete <session-id> --yes [--force]\n  agenzer config\n  agenzer mock-alert\n`);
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
function deleteCommand(id, yes) {
  if (!SESSION_ID.test(id || '')) throw new Error('delete requires a valid AgenZer session UUID');
  if (!yes) { process.stderr.write('agenzer: deletion requires explicit --yes; only this AgenZer session JSONL and sequence files are removed\n'); process.exitCode = 2; return; }
  const existing = readSession(STORE, id);
  if (existing && existing.events.at(-1)?.event_type !== 'MONITOR_STOPPED' && !process.argv.includes('--force')) {
    process.stderr.write('agenzer: session may still be active or ended unexpectedly; inspect it and pass --force only if deletion is intended\n'); process.exitCode = 2; return;
  }
  process.stdout.write(deleteSession(STORE, id) ? `Deleted AgenZer session ${id}\n` : 'Session data not found.\n');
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

function main(argv) {
  const [command, subcommand, ...args] = argv;
  if (!command) { serveUi(); return; }
  if (['--help', '-h', 'help'].includes(command)) { printUsage(); return; }
  if (command === '--version' || command === '-V') { process.stdout.write('agenzer 1.0.0\n'); return; }
  if (command === '__monitor') { monitorMain(subcommand, args[0]); return; }
  if (command === 'run' && subcommand === 'codex') { try { runCodex(args); } catch (error) { process.stderr.write(`agenzer: run failed: ${error.message}\n`); process.exitCode = 2; } return; }
  if (command === 'run') { try { const parsed = parseLauncherOptions([subcommand, ...args]); runCodex(parsed.args, parsed.mode); } catch (error) { process.stderr.write(`agenzer: ${error.message}\n`); process.exitCode = 2; } return; }
  if (command === 'sessions') { printSessions(); return; }
  if (command === 'inspect') { serveUi(subcommand || null); return; }
  if (command === 'events') { printEvents(subcommand, args.includes('--detailed')); return; }
  if (command === 'status') { const session = readSession(STORE, subcommand); if (!session) { process.stderr.write('agenzer: session not found\n'); process.exitCode = 1; return; } process.stdout.write(`${JSON.stringify({ session_id: subcommand, event_count: session.event_count, invalid_lines: session.invalid_lines, last_event_at: session.events.at(-1)?.observed_at || null, monitor_state: session.events.some(e => e.event_type === 'MONITORING_DEGRADED') ? 'DEGRADED' : (session.events.at(-1)?.event_type === 'MONITOR_STOPPED' ? 'STOPPED' : 'RECORDED'), capture_mode: session.events[0]?.data_capture?.mode || 'unknown' }, null, 2)}\n`); return; }
  if (command === 'setup' && subcommand === 'codex') { try { setupCodex(args); } catch (error) { process.stderr.write(`agenzer: setup failed: ${error.message}\n`); process.exitCode = 1; } return; }
  if (command === 'doctor') { doctor([subcommand, ...args].filter(Boolean)); return; }
  if (command === 'config') { try { process.stdout.write(`${JSON.stringify(loadConfig(), null, 2)}\n`); } catch (error) { process.stderr.write(`agenzer: ${error.message}\n`); process.exitCode = 1; } return; }
  if (command === 'export') { try { const at = args.indexOf('--output'); exportSession(subcommand, at < 0 ? null : args[at + 1]); } catch (error) { process.stderr.write(`agenzer: export failed: ${error.message}\n`); process.exitCode = 1; } return; }
  if (command === 'delete') { try { deleteCommand(subcommand, args.includes('--yes')); } catch (error) { process.stderr.write(`agenzer: ${error.message}\n`); process.exitCode = 2; } return; }
  if (command === 'mock-alert') { mockAlert(); return; }
  process.stderr.write('Usage: agenzer [run [--capture metadata|detailed] codex [args...] | sessions | inspect [session-id] | events <session-id> | status <session-id> | setup codex --project <dir> | doctor | export <session-id> | delete <session-id> --yes | config | mock-alert]\n'); process.exitCode = 2;
}

if (require.main === module) main(process.argv.slice(2));
module.exports = { main, parseLauncherOptions, makeEvent, authorizeApiRequest, emit, endMonitor, drainMonitor, monitorWriters, MAX_MONITOR_QUEUE_EVENTS, STORE };
