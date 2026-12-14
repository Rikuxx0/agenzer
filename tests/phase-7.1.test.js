'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const { loadConfig, DEFAULTS } = require('../apps/cli/config');
const { contextLocation, contextSnapshot } = require('../apps/cli/authorization-context-store');
const { listAlerts } = require('../apps/monitor/prediction/storage');

const cli = path.resolve(__dirname, '../apps/cli/agenzer.js');

async function startDebugger(root, { configPath, storePath, extraEnv = {} } = {}) {
  const child = spawn(process.execPath, [cli], {
    cwd: root,
    env: { ...process.env, AGENZER_NO_OPEN: '1', AGENZER_CONFIG: configPath, AGENZER_DATA_DIR: storePath, ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let stdout = '', stderr = '';
  child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
  child.stdout.on('data', chunk => { stdout += chunk; }); child.stderr.on('data', chunk => { stderr += chunk; });
  const started = await Promise.race([
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Debugger did not start: ${stderr}`)), 8000);
      child.stdout.on('data', () => { if (stdout.includes('\n')) { clearTimeout(timer); resolve(); } });
      child.once('error', reject);
    }),
    once(child, 'exit').then(([code]) => { throw new Error(`Debugger exited before serving (${code}): ${stderr}`); })
  ]);
  void started;
  const address = stdout.trim().split('\n')[0];
  assert.match(address, /^http:\/\/127\.0\.0\.1:\d+\/#[-_A-Za-z0-9]+$/);
  return { child, url: new URL(address), token: address.split('#')[1], get stderr() { return stderr; } };
}

async function request(server, pathname, { method = 'GET', body, token = server.token, origin, csrf = token, contentType = 'application/json' } = {}) {
  const headers = { Host: server.url.host };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (origin !== undefined) headers.Origin = origin;
  if (method === 'POST') {
    headers['Content-Type'] = contentType;
    if (csrf) headers['X-CSRF-Token'] = csrf;
  }
  const response = await fetch(new URL(pathname, server.url), { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await response.text();
  let value;
  try { value = JSON.parse(text); } catch { value = text; }
  return { status: response.status, value };
}

async function stopDebugger(server) {
  if (server.child.exitCode === null && server.child.signalCode === null) server.child.kill('SIGINT');
  if (server.child.exitCode === null && server.child.signalCode === null) await once(server.child, 'exit');
}

test('Settings API authenticates updates, validates CSRF and fields, preserves unknown values, detects conflicts, and resets explicitly', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agenzer-phase71-api-'));
  const project = path.join(root, 'project'); fs.mkdirSync(project);
  const configPath = path.join(root, 'private', 'settings.json');
  const storePath = path.join(root, 'sessions');
  const server = await startDebugger(project, { configPath, storePath });
  try {
    assert.equal((await request(server, '/api/settings', { token: null })).status, 401);
    assert.equal((await request(server, '/api/settings', { origin: 'https://attacker.invalid' })).status, 403);
    const initial = await request(server, '/api/settings');
    assert.equal(initial.status, 200);
    assert.equal(initial.value.config.engine.enabled, false);
    assert.equal(initial.value.config.engine.scopeoracle_model_id, 'legacy');
    assert.equal(JSON.stringify(initial.value).includes(server.token), false);
    const desired = {
      capture: { default_mode: 'detailed', redaction_enabled: true, raw_event_retention: false },
      engine: { enabled: true, predictor: 'scopeoracle', scopeoracle_model_id: 'legacy' },
      prediction: { enabled: true, allow_mock: false },
      inspector: { auto_open: false }
    };
    const body = { config: desired, etag: initial.value.config_etag, detailed_capture_consent: true };
    assert.equal((await request(server, '/api/settings', { method: 'POST', body, csrf: 'wrong' })).status, 403);
    assert.equal((await request(server, '/api/settings', { method: 'POST', body, origin: 'https://attacker.invalid' })).status, 403);
    assert.equal((await request(server, '/api/settings', { method: 'POST', body, origin: server.url.origin })).status, 200);
    assert.equal(fs.statSync(configPath).mode & 0o777, 0o600);
    let stored = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    assert.equal(stored.capture.default_mode, 'detailed');
    assert.equal(loadConfig({ AGENZER_CONFIG: configPath }).engine.enabled, true);
    const shown = spawnSync(process.execPath, [cli, 'config'], { encoding: 'utf8', env: { ...process.env, AGENZER_CONFIG: configPath } });
    assert.equal(shown.status, 0, shown.stderr);
    assert.deepEqual(JSON.parse(shown.stdout), loadConfig({ AGENZER_CONFIG: configPath }));
    let saved = await request(server, '/api/settings');
    const switchedToMock = await request(server, '/api/settings', { method: 'POST', origin: server.url.origin, body: { etag: saved.value.config_etag, config: { engine: { enabled: true, predictor: 'mock' }, prediction: { enabled: true, allow_mock: true } } } });
    assert.equal(switchedToMock.status, 200, JSON.stringify(switchedToMock.value));
    assert.equal(loadConfig({ AGENZER_CONFIG: configPath }).engine.predictor, 'mock');
    const restoredScopeOracle = await request(server, '/api/settings', { method: 'POST', origin: server.url.origin, body: { etag: switchedToMock.value.etag, config: { engine: { enabled: true, predictor: 'scopeoracle' }, prediction: { enabled: true, allow_mock: false } } } });
    assert.equal(restoredScopeOracle.status, 200, JSON.stringify(restoredScopeOracle.value));
    assert.equal(loadConfig({ AGENZER_CONFIG: configPath }).engine.predictor, 'scopeoracle');

    stored.custom_extension = { keep: true };
    stored.engine.custom_engine_value = 'keep too';
    fs.writeFileSync(configPath, JSON.stringify(stored), { mode: 0o600 });
    const beforeUpdate = await request(server, '/api/settings');
    assert.equal(beforeUpdate.status, 200);
    const update = await request(server, '/api/settings', { method: 'POST', origin: server.url.origin, body: { etag: beforeUpdate.value.config_etag, config: { storage: { retention_days: 9 } } } });
    assert.equal(update.status, 200, JSON.stringify(update.value));
    stored = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    assert.deepEqual(stored.custom_extension, { keep: true });
    assert.equal(stored.engine.custom_engine_value, 'keep too');
    assert.equal(stored.storage.retention_days, 9);

    const snapshot = fs.readFileSync(configPath, 'utf8');
    const invalid = await request(server, '/api/settings', { method: 'POST', origin: server.url.origin, body: { etag: update.value.etag, config: { notifications: { score_threshold: 1.4 } } } });
    assert.equal(invalid.status, 400);
    assert.equal(fs.readFileSync(configPath, 'utf8'), snapshot);
    const polluted = await request(server, '/api/settings', { method: 'POST', origin: server.url.origin, body: JSON.parse('{"etag":"' + update.value.etag + '","config":{"engine":{"__proto__":{"polluted":true}}}}') });
    assert.equal(polluted.status, 400);
    const stale = await request(server, '/api/settings', { method: 'POST', origin: server.url.origin, body: { etag: beforeUpdate.value.config_etag, config: { storage: { retention_days: 11 } } } });
    assert.equal(stale.status, 409);

    const current = await request(server, '/api/settings');
    const noConsent = await request(server, '/api/settings', { method: 'POST', origin: server.url.origin, body: { etag: current.value.config_etag, config: { capture: { default_mode: 'detailed' } }, detailed_capture_consent: false } });
    assert.equal(noConsent.status, 400);
    const quarantined = await request(server, '/api/settings', { method: 'POST', origin: server.url.origin, body: { etag: current.value.config_etag, config: { engine: { scopeoracle_model_id: 'scopeoracle-weighted-v1' } } } });
    assert.equal(quarantined.status, 400);

    const reset = await request(server, '/api/settings/reset', { method: 'POST', origin: server.url.origin, body: { etag: current.value.config_etag, confirm: true } });
    assert.equal(reset.status, 200, JSON.stringify(reset.value));
    stored = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    assert.deepEqual(stored.custom_extension, { keep: true });
    assert.equal(stored.engine.custom_engine_value, 'keep too');
    const resetConfig = loadConfig({ AGENZER_CONFIG: configPath });
    assert.equal(resetConfig.engine.enabled, DEFAULTS.engine.enabled);
    assert.equal(resetConfig.engine.predictor, DEFAULTS.engine.predictor);
    const mock = await request(server, '/api/settings/simple', { method: 'POST', origin: server.url.origin, body: { etag: reset.value.etag, predictor: 'mock', notifications_enabled: false } });
    assert.equal(mock.status, 200, JSON.stringify(mock.value));
    assert.equal(mock.value.config.engine.enabled, true);
    assert.equal(mock.value.config.prediction.allow_mock, true);
    assert.equal(mock.value.config.capture.default_mode, 'metadata');
    assert.equal(mock.value.config.controller.interruption_enabled, false);
    const refused = await request(server, '/api/settings/simple', { method: 'POST', origin: server.url.origin, body: { etag: mock.value.etag, predictor: 'scopeoracle', notifications_enabled: false } });
    assert.equal(refused.status, 400);
    const oracle = await request(server, '/api/settings/simple', { method: 'POST', origin: server.url.origin, body: { etag: mock.value.etag, predictor: 'scopeoracle', notifications_enabled: true, detailed_capture_consent: true } });
    assert.equal(oracle.status, 200, JSON.stringify(oracle.value));
    assert.equal(oracle.value.config.engine.scopeoracle_model_id, 'legacy');
    assert.equal(oracle.value.config.capture.default_mode, 'detailed');
    assert.equal(oracle.value.config.notifications.allow_scopeoracle_notifications, true);
    assert.equal(oracle.value.config.controller.interruption_enabled, false, 'switching predictors must not restore the previous interruption setting');
    assert.equal(fs.statSync(`${configPath}.detailed-consent`).mode & 0o777, 0o600);
    const mockCannotInterrupt = await request(server, '/api/settings/simple', { method: 'POST', origin: server.url.origin, body: { etag: oracle.value.etag, predictor: 'mock', notifications_enabled: false, automatic_interruption_enabled: true, interruption_consent: true } });
    assert.equal(mockCannotInterrupt.status, 200);
    assert.equal(mockCannotInterrupt.value.config.controller.interruption_enabled, false);
    const scopeOracleAfterMock = await request(server, '/api/settings/simple', { method: 'POST', origin: server.url.origin, body: { etag: mockCannotInterrupt.value.etag, predictor: 'scopeoracle', notifications_enabled: false, automatic_interruption_enabled: false, interruption_consent: false } });
    assert.equal(scopeOracleAfterMock.status, 200);
    assert.equal(scopeOracleAfterMock.value.config.controller.interruption_enabled, false, 'switching predictors without opting in must stay off');
    const enabled = await request(server, '/api/settings/simple', { method: 'POST', origin: server.url.origin, body: { etag: scopeOracleAfterMock.value.etag, predictor: 'scopeoracle', notifications_enabled: false, automatic_interruption_enabled: true, interruption_consent: true } });
    assert.equal(enabled.status, 200);
    assert.equal(enabled.value.config.controller.interruption_enabled, true);
    const backToMock = await request(server, '/api/settings/simple', { method: 'POST', origin: server.url.origin, body: { etag: oracle.value.etag, predictor: 'mock', notifications_enabled: false } });
    assert.equal(backToMock.status, 200);
    const again = await request(server, '/api/settings/simple', { method: 'POST', origin: server.url.origin, body: { etag: backToMock.value.etag, predictor: 'scopeoracle', notifications_enabled: false } });
    assert.equal(again.status, 200, JSON.stringify(again.value));
    assert.equal(JSON.parse(fs.readFileSync(configPath, 'utf8')).custom_extension.keep, true);
  } finally {
    await stopDebugger(server);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Authorization Context is stored per exact project and Mock test alerts remain simulated and openable', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agenzer-phase71-context-'));
  const project = path.join(root, 'project'); fs.mkdirSync(project);
  const otherProject = path.join(root, 'other'); fs.mkdirSync(otherProject);
  const configPath = path.join(root, 'settings.json'), storePath = path.join(root, 'sessions');
  const server = await startDebugger(project, { configPath, storePath });
  try {
    const initial = await request(server, '/api/settings/context');
    assert.equal(initial.status, 200);
    assert.equal(initial.value.configured, false);
    assert.equal(initial.value.project_path, fs.realpathSync(project));
    const saved = await request(server, '/api/settings/context', { method: 'POST', origin: server.url.origin, body: { etag: null, system_prompt: 'Only read files under this project.', user_intent: 'Review the source code.' } });
    assert.equal(saved.status, 200, JSON.stringify(saved.value));
    assert.equal(saved.value.context.source, 'user_supplied');
    const contextFile = contextLocation(configPath, project).file;
    assert.equal(fs.statSync(contextFile).mode & 0o777, 0o600);
    assert.equal(contextSnapshot(configPath, otherProject).exists, false);

    const bin = path.join(root, 'bin'); fs.mkdirSync(bin);
    const fakeCodex = path.join(bin, 'codex');
    fs.writeFileSync(fakeCodex, '#!/bin/sh\nif [ "$1" = "--version" ]; then printf "codex-cli 99.0.0\\n"; fi\n', { mode: 0o700 });
    const launch = spawnSync(process.execPath, [cli, 'codex'], { cwd: project, encoding: 'utf8', env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, AGENZER_CONFIG: configPath, AGENZER_DATA_DIR: storePath, AGENZER_NO_OPEN: '1' } });
    assert.equal(launch.status, 0, launch.stderr);
    const sessionFile = fs.readdirSync(storePath).find(name => name.endsWith('.jsonl'));
    const events = fs.readFileSync(path.join(storePath, sessionFile), 'utf8').trim().split('\n').map(JSON.parse);
    const start = events.find(event => event.event_type === 'SESSION_STARTED');
    assert.equal(start.payload.authorization_context.source, 'user_supplied');
    assert.equal(start.payload.authorization_context.context_id, saved.value.context.context_id);

    const otherLaunch = spawnSync(process.execPath, [cli, 'codex', '--cd', otherProject], { cwd: project, encoding: 'utf8', env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, AGENZER_CONFIG: configPath, AGENZER_DATA_DIR: storePath, AGENZER_NO_OPEN: '1' } });
    assert.equal(otherLaunch.status, 0, otherLaunch.stderr);
    const sessionFiles = fs.readdirSync(storePath).filter(name => name.endsWith('.jsonl'));
    const otherEvents = fs.readFileSync(path.join(storePath, sessionFiles.find(name => name !== sessionFile)), 'utf8').trim().split('\n').map(JSON.parse);
    const otherStart = otherEvents.find(event => event.event_type === 'SESSION_STARTED');
    assert.equal(Object.hasOwn(otherStart.payload, 'authorization_context'), false);

    const testAlert = await request(server, '/api/settings/test-alert', { method: 'POST', origin: server.url.origin, body: {} });
    assert.equal(testAlert.status, 200, JSON.stringify(testAlert.value));
    assert.equal(testAlert.value.simulation, true);
    assert.equal(testAlert.value.delivery_status, 'SUPPRESSED');
    assert.equal(testAlert.value.delivery_reason, 'notifications_disabled');
    assert.equal(testAlert.value.notification_requested, false);
    const alerts = listAlerts(storePath, testAlert.value.session_id);
    assert.equal(alerts[0].alert_id, testAlert.value.alert_id);
    assert.equal(alerts[0].simulation, true);
    assert.equal(alerts[0].alert_reason, 'mock_score_crossed_configured_test_threshold');
  } finally {
    await stopDebugger(server);
    fs.rmSync(root, { recursive: true, force: true });
  }
});
