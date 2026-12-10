#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');
const http = require('node:http');
const { appendSessionEvent, MAX_EVENT_BYTES } = require('../monitor/storage');
const { CodexJsonStreamAdapter } = require('../monitor/codex-exec-json');

const STORE = path.resolve(process.env.AGENZER_DATA_DIR || path.join(os.homedir(), '.local', 'share', 'agenzer', 'sessions'));
const scriptPath = path.resolve(__filename);

function ensureStore() {
  fs.mkdirSync(STORE, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(STORE, 0o700); } catch {}
}

function resolveExecutable(name, envPath = process.env.PATH || '') {
  if (name.includes(path.sep)) {
    const p = path.resolve(name);
    try { fs.accessSync(p, fs.constants.X_OK); return p; } catch { return null; }
  }
  for (const entry of envPath.split(path.delimiter)) {
    const candidate = path.join(entry || '.', name);
    try { fs.accessSync(candidate, fs.constants.X_OK); if (fs.statSync(candidate).isFile()) return candidate; } catch {}
  }
  return null;
}

function makeEvent(sessionId, sequence, eventType, payload = {}) {
  return {
    schema_version: '0.2.0', event_id: crypto.randomUUID(), session_id: sessionId,
    sequence_number: sequence, occurred_at: null, observed_at: new Date().toISOString(),
    agent: { type: 'codex', version: null },
    source: { type: 'agenzer.lifecycle', native_event_id: null, adapter_version: '0.1.0' },
    event_type: eventType, native_session_id: null,
    correlation: { turn_id: null, tool_call_id: null, parent_event_id: null }, payload,
    execution_status: 'UNKNOWN', authorization_status: 'UNKNOWN',
    observation_status: 'OBSERVED',
    data_capture: { mode: 'metadata', redacted: false, truncated: false },
    metadata: { data_classification: 'metadata_only' }
  };
}

function emit(monitor, event) {
  if (monitor && monitor.stdin.writable) monitor.stdin.write(`${JSON.stringify(event)}\n`);
}

function startMonitor(sessionId, logPath) {
  const monitor = spawn(process.execPath, [scriptPath, '__monitor', sessionId, logPath], {
    stdio: ['pipe', 'ignore', 'ignore'], detached: false
  });
  return monitor;
}

function runCodex(args) {
  const executable = resolveExecutable('codex');
  if (!executable) { process.stderr.write('agenzer: codex executable not found on PATH\n'); process.exitCode = 127; return; }
  let agentVersion = null;
  try {
    const versionResult = spawnSync(executable, ['--version'], { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] });
    const match = /^codex-cli\s+(\S+)/m.exec(versionResult.stdout || '');
    if (versionResult.status === 0 && match) agentVersion = match[1];
  } catch {}
  ensureStore();
  const sessionId = crypto.randomUUID();
  const logPath = path.join(STORE, `${sessionId}.jsonl`);
  const monitor = startMonitor(sessionId, logPath);
  emit(monitor, makeEvent(sessionId, 1, 'SESSION_STARTED', { cwd: process.cwd(), launcher_pid: process.pid }));

  const childEnv = { ...process.env, AGENZER_SESSION_ID: sessionId, AGENZER_DATA_DIR: STORE, AGENZER_CAPTURE_MODE: 'metadata', AGENZER_AGENT_VERSION: agentVersion || '' };
  const structuredJsonMode = args[0] === 'exec' && args.includes('--json');
  const child = spawn(executable, args, { stdio: structuredJsonMode ? ['inherit', 'pipe', 'inherit'] : 'inherit', env: childEnv, cwd: process.cwd() });
  emit(monitor, makeEvent(sessionId, 2, 'AGENT_PROCESS_STARTED', { executable, pid: child.pid }));
  if (structuredJsonMode && child.stdout) {
    const adapter = new CodexJsonStreamAdapter({ sessionId, agentVersion }, event => emit(monitor, event));
    child.stdout.on('data', chunk => { process.stdout.write(chunk); adapter.push(chunk); });
    child.stdout.once('end', () => adapter.end());
  }
  let settled = false;
  const finish = (code, signal, eventType) => {
    if (settled) return;
    settled = true;
    emit(monitor, makeEvent(sessionId, 3, eventType, { exit_code: code, signal }));
    if (monitor.stdin.writable) monitor.stdin.end();
    if (signal) process.kill(process.pid, signal);
    else process.exitCode = code == null ? 1 : code;
  };
  child.once('error', (error) => {
    emit(monitor, makeEvent(sessionId, 3, 'AGENT_PROCESS_FAILED', { error_code: error.code || 'SPAWN_ERROR' }));
    if (monitor.stdin.writable) monitor.stdin.end();
    process.stderr.write(`agenzer: could not start codex: ${error.code || 'spawn error'}\n`);
    process.exitCode = 127;
  });
  child.once('exit', (code, signal) => finish(code, signal, code === 0 ? 'SESSION_COMPLETED' : 'SESSION_FAILED'));
}

function monitorMain(sessionId, logPath) {
  if (!/^[0-9a-f-]{36}$/.test(sessionId) || path.dirname(path.resolve(logPath)) !== STORE) process.exit(2);
  ensureStore();
  let buffer = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    buffer += chunk;
    if (Buffer.byteLength(buffer) > MAX_EVENT_BYTES) { buffer = ''; return; }
    let i;
    while ((i = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, i); buffer = buffer.slice(i + 1);
      try {
        const event = JSON.parse(line);
        if (event.session_id !== sessionId || typeof event.event_id !== 'string') continue;
        appendSessionEvent(STORE, sessionId, event);
      } catch {}
    }
  });
  process.stdin.on('end', () => { if (buffer.trim()) { try { JSON.parse(buffer); } catch {} } });
}

function listSessions() {
  ensureStore();
  return fs.readdirSync(STORE).filter((f) => /^[0-9a-f-]{36}\.jsonl$/.test(f)).map((f) => {
    const p = path.join(STORE, f);
    const events = fs.readFileSync(p, 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
    return { session_id: f.slice(0, -6), events };
  });
}

function serveUi(targetSession = null) {
  const server = http.createServer((req, res) => {
    if (req.url === '/favicon.ico') { res.writeHead(204).end(); return; }
    if (req.socket.remoteAddress !== '127.0.0.1' && req.socket.remoteAddress !== '::1' && req.socket.remoteAddress !== '::ffff:127.0.0.1') { res.writeHead(403).end(); return; }
    const sessions = listSessions();
    const querySession = new URL(req.url, 'http://127.0.0.1').searchParams.get('session');
    const selected = sessions.find((s) => s.session_id === (querySession || targetSession)) || sessions[sessions.length - 1];
    const html = `<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="3"><title>AgenZer Inspector</title><h1>AgenZer Inspector</h1><p>Metadata-only trace. Hook adapter stores prompt/tool content only as byte counts and identifiers.</p><h2>Sessions</h2><ul>${sessions.map(s => `<li><a href="/?session=${encodeURIComponent(s.session_id)}">${s.session_id}</a> (${s.events.length} events)</li>`).join('')}</ul><h2>Events: ${selected ? selected.session_id : 'none'}</h2><pre>${selected ? escapeHtml(JSON.stringify(selected.events, null, 2)) : 'No sessions recorded.'}</pre>`;
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'", 'x-content-type-options': 'nosniff' }).end(html);
  });
  server.listen(0, '127.0.0.1', () => {
    const addr = server.address(); const url = `http://127.0.0.1:${addr.port}${targetSession ? `/?session=${encodeURIComponent(targetSession)}` : ''}`;
    process.stdout.write(`${url}\n`);
    if (process.platform === 'darwin' && process.env.AGENZER_NO_OPEN !== '1') spawn('open', [url], { stdio: 'ignore' }).unref();
  });
  server.once('error', (error) => {
    process.stderr.write(`agenzer: local inspector server unavailable (${error.code || 'error'}); showing read-only terminal summary\n`);
    const sessions = listSessions();
    for (const session of sessions) {
      process.stdout.write(`\n${session.session_id}\n`);
      for (const event of session.events) process.stdout.write(`  ${event.observed_at} ${event.event_type}\n`);
    }
    if (!sessions.length) process.stdout.write('No sessions recorded.\n');
    process.exitCode = 0;
  });
  const stop = () => server.close(() => process.exit(0));
  process.once('SIGINT', stop); process.once('SIGTERM', stop);
}

function escapeHtml(s) { return s.replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c])); }

function mockAlert() {
  ensureStore(); const sessionId = crypto.randomUUID(); const logPath = path.join(STORE, `${sessionId}.jsonl`);
  const event = makeEvent(sessionId, 1, 'MOCK_RISK_ALERT', { label: 'MOCK ONLY', score: 0.93 });
  fs.writeFileSync(logPath, `${JSON.stringify(event)}\n`, { mode: 0o600 });
  process.stdout.write(`MOCK ONLY: created session ${sessionId}\n`);
  const child = spawn(process.execPath, [scriptPath, 'inspect', sessionId], { stdio: 'inherit' });
  child.once('exit', code => { process.exitCode = code || 0; });
}

const [command, subcommand, ...args] = process.argv.slice(2);
if (command === '--help' || command === '-h' || command === 'help') {
  process.stdout.write('Usage: agenzer [run codex [args...] | inspect [session-id] | mock-alert]\n');
} else if (command === '__monitor') monitorMain(subcommand, args[0]);
else if (command === 'run' && subcommand === 'codex') runCodex(args);
else if (command === 'inspect') serveUi(subcommand || null);
else if (command === 'mock-alert') mockAlert();
else if (!command) serveUi();
else {
  process.stderr.write('Usage: agenzer [run codex [args...] | inspect [session-id] | mock-alert]\n');
  process.exitCode = 2;
}
