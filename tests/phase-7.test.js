'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const { selectInstrumentation, VERIFIED_APP_SERVER_VERSIONS } = require('../apps/cli/agenzer');
const { runtimePaths, registerEngineSessionLease, releaseEngineSessionLease, stopEngine, launchEngine, waitForEngine, engineStatus } = require('../apps/cli/engine-manager');

const cli = path.resolve(__dirname, '../apps/cli/agenzer.js');

test('automatic instrumentation is restricted to verified App Server versions and uses Exec JSON when explicit in argv', () => {
  assert.ok(VERIFIED_APP_SERVER_VERSIONS.has('0.177.3'));
  assert.ok(VERIFIED_APP_SERVER_VERSIONS.has('0.177.4'));
  assert.ok(VERIFIED_APP_SERVER_VERSIONS.has('0.179.0'));
  assert.deepEqual(selectInstrumentation([], '0.177.3'), { mode: 'auto', capability: 'verified_app_server' });
  assert.deepEqual(selectInstrumentation([], '0.177.4'), { mode: 'auto', capability: 'verified_app_server' });
  assert.deepEqual(selectInstrumentation([], '0.179.0'), { mode: 'auto', capability: 'verified_app_server' });
  assert.deepEqual(selectInstrumentation(['exec', '--json', 'read only'], 'unknown'), { mode: 'exec-json', capability: 'structured_events' });
  assert.deepEqual(selectInstrumentation([], '0.177.5'), { mode: 'lifecycle-only', capability: 'unverified_codex_version' });
  assert.deepEqual(selectInstrumentation([], '0.178.0'), { mode: 'lifecycle-only', capability: 'unverified_codex_version' });
  assert.deepEqual(selectInstrumentation(['--no-daemon'], '0.177.3'), { mode: 'lifecycle-only', capability: 'app_server_conflicting_option' });
  assert.deepEqual(selectInstrumentation(['--remote', 'unix:///tmp/native.sock'], '0.177.3'), { mode: 'lifecycle-only', capability: 'app_server_conflicting_option' });
  assert.deepEqual(selectInstrumentation(['review'], '0.177.3'), { mode: 'lifecycle-only', capability: 'command_not_instrumented' });
  assert.deepEqual(selectInstrumentation(['--help'], '0.177.3'), { mode: 'direct', capability: 'none' });
});

test('agenzer codex forwards special argv values without shell evaluation and help bypasses config and storage', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agenzer-phase7-argv-'));
  const bin = path.join(root, 'bin'), store = path.join(root, 'store');
  fs.mkdirSync(bin);
  const capture = path.join(root, 'argv');
  const fakeCodex = path.join(bin, 'codex');
  fs.writeFileSync(fakeCodex, `#!/bin/sh\nif [ "$1" = "--version" ]; then printf 'codex-cli 99.0.0\\n'; exit 0; fi\nif [ "$1" != "--help" ]; then printf '%s\\0' "$@" > "$AGENZER_TEST_ARGV"; fi\nprintf 'fake-codex\\n'\n`, { mode: 0o700 });
  const env = { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, AGENZER_DATA_DIR: store, AGENZER_CONFIG: path.join(root, 'invalid-config.json'), AGENZER_TEST_ARGV: capture };
  const help = spawnSync(process.execPath, [cli, 'codex', '--help'], { encoding: 'utf8', env });
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /fake-codex/);
  assert.equal(fs.existsSync(store), false);
  const values = ['-C', './folder with spaces', 'literal $(touch /tmp/agenzer-should-not-exist);$HOME'];
  const launch = spawnSync(process.execPath, [cli, 'codex', ...values], { encoding: 'utf8', env: { ...env, AGENZER_CONFIG: path.join(root, 'missing-config.json') } });
  assert.equal(launch.status, 0, launch.stderr);
  assert.deepEqual(fs.readFileSync(capture).toString().split('\0').filter(Boolean), values);
  assert.equal(fs.existsSync('/tmp/agenzer-should-not-exist'), false);
  const sessionFile = fs.readdirSync(store).find(name => name.endsWith('.jsonl'));
  const events = fs.readFileSync(path.join(store, sessionFile), 'utf8').trim().split('\n').map(JSON.parse);
  const start = events.find(event => event.event_type === 'SESSION_STARTED');
  assert.equal(start.agent.version, '99.0.0');
  assert.equal(start.payload.capture_mode, 'metadata');
  assert.equal(start.payload.instrumentation.selected, 'lifecycle_only');
  assert.ok(events.some(event => event.event_type === 'AGENT_PROCESS_EXITED'));
  fs.rmSync(root, { recursive: true, force: true });
});

test('agenzer with no arguments serves the existing local Debugger and shuts down cleanly', async () => {
  const store = fs.mkdtempSync(path.join(os.tmpdir(), 'agenzer-phase7-debugger-'));
  const child = spawn(process.execPath, [cli], { env: { ...process.env, AGENZER_DATA_DIR: store, AGENZER_NO_OPEN: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '', stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { stderr += chunk; });
  try {
    await Promise.race([
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Debugger did not start: ${stderr}`)), 5000);
        child.stdout.on('data', () => { if (output.includes('\n')) { clearTimeout(timer); resolve(); } });
        child.once('error', reject);
      }),
      once(child, 'exit').then(([code]) => { throw new Error(`Debugger exited early with ${code}: ${stderr}`); })
    ]);
    assert.match(output.trim(), /^http:\/\/127\.0\.0\.1:\d+\/#[-_A-Za-z0-9]+$/);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGINT');
    if (child.exitCode === null && child.signalCode === null) await once(child, 'exit');
    fs.rmSync(store, { recursive: true, force: true });
  }
  assert.equal(child.exitCode, 0);
});

test('Engine session leases protect shared sessions and preserve manually managed Engine lifetime', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agenzer-phase7-leases-'));
  const paths = runtimePaths(root);
  fs.mkdirSync(paths.directory, { recursive: true, mode: 0o700 });
  fs.writeFileSync(paths.ownership, JSON.stringify({ schema_version: '0.1.0', owner: 'agenzer-codex-session' }), { mode: 0o600 });
  const first = registerEngineSessionLease(root, '00000000-0000-4000-8000-000000000001');
  const second = registerEngineSessionLease(root, '00000000-0000-4000-8000-000000000002');
  assert.equal((await stopEngine(root)).status, 'IN_USE');
  const one = await releaseEngineSessionLease(root, first);
  assert.equal(one.status, 'IN_USE');
  assert.equal(one.active_sessions, 1);
  const last = await releaseEngineSessionLease(root, second);
  assert.equal(last.active_sessions, 0);
  assert.equal(fs.existsSync(paths.ownership), false);

  const manual = registerEngineSessionLease(root, '00000000-0000-4000-8000-000000000003');
  assert.equal((await releaseEngineSessionLease(root, manual)).status, 'PERSISTENT');

  const liveRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'az-p7-engine-'));
  const previousPython = process.env.AGENZER_PYTHON;
  process.env.AGENZER_PYTHON = path.resolve(__dirname, '../.venv-phase4.1/bin/python');
  try {
    const ownedA = launchEngine(liveRoot, 'mock', { autoManaged: true, sessionId: '00000000-0000-4000-8000-000000000011' });
    const ownedB = launchEngine(liveRoot, 'mock', { autoManaged: true, sessionId: '00000000-0000-4000-8000-000000000012' });
    assert.equal(ownedA.started, true);
    assert.equal(ownedB.started, false);
    assert.equal((await waitForEngine(liveRoot)).status, 'READY');
    assert.equal((await releaseEngineSessionLease(liveRoot, ownedA.sessionLease)).status, 'IN_USE');
    assert.equal((await engineStatus(liveRoot)).status, 'READY');
    const released = await releaseEngineSessionLease(liveRoot, ownedB.sessionLease);
    assert.equal(released.status, 'STOPPED');
    assert.equal(released.stopped, true);
    assert.equal(fs.existsSync(runtimePaths(liveRoot).ownership), false);
  } finally {
    if (previousPython === undefined) delete process.env.AGENZER_PYTHON;
    else process.env.AGENZER_PYTHON = previousPython;
  }
  fs.rmSync(liveRoot, { recursive: true, force: true });
  fs.rmSync(root, { recursive: true, force: true });
});
