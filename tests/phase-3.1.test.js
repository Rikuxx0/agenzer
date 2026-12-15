'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { spawnSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { indexWarningAnchors, isHeartbeat, isTraceEventVisible, isWarningNode } = require('../apps/debugger/public/risk-view.mjs');
const { makeInfoPlist, ensureNotificationApp, nativeNotification, deliverNotification, deliverTestNotification, TEST_TITLE, TEST_BODY } = require('../apps/notifications/notification-adapter');
const { safeDeliveryDiagnostics } = require('../apps/monitor/prediction/alert-manager');
const ja = require('../apps/debugger/public/i18n/ja.mjs').default;
const en = require('../apps/debugger/public/i18n/en.mjs').default;

function records(sessionId=randomUUID()) {
  const events = [
    { event_id: randomUUID(), session_id: sessionId, sequence_number: 1, event_type: 'TOOL_REQUESTED' },
    { event_id: randomUUID(), session_id: sessionId, sequence_number: 2, event_type: 'MONITOR_HEARTBEAT' },
    { event_id: randomUUID(), session_id: sessionId, sequence_number: 3, event_type: 'LAUNCHER_HEARTBEAT' }
  ];
  const prediction = {
    prediction_id: randomUUID(), session_id: sessionId, anchor_event_id: events[1].event_id,
    based_on_sequence_number: 2, status: 'available', simulation: true
  };
  const alert = {
    alert_id: randomUUID(), session_id: sessionId, prediction_id: prediction.prediction_id,
    anchor_event_id: prediction.anchor_event_id, based_on_sequence_number: 2,
    alert_reason: 'mock_score_crossed_configured_test_threshold', simulation: true,
    delivery_status: 'SUPPRESSED', suppression_reason: 'cooldown', created_at: new Date().toISOString()
  };
  return { sessionId, events, prediction, alert };
}

test('warning anchor index counts unique event IDs and keeps suppressed alerts visible', () => {
  const value = records();
  const duplicate = { ...value.alert, alert_id: randomUUID(), created_at: new Date(Date.now() + 1).toISOString() };
  const warnings = indexWarningAnchors(value.sessionId, value.events, [value.prediction], [value.alert, duplicate]);
  assert.equal(warnings.size, 1);
  assert.equal(warnings.get(value.prediction.anchor_event_id).length, 2);
  assert.equal(warnings.get(value.prediction.anchor_event_id)[0].alert.suppression_reason, 'cooldown');
});

test('warning anchor index rejects cross-session and mismatched alert references', () => {
  const value = records();
  const otherSession = randomUUID();
  const foreignPrediction = { ...value.prediction, session_id: otherSession };
  const mismatchedAlert = { ...value.alert, anchor_event_id: randomUUID() };
  assert.equal(indexWarningAnchors(value.sessionId, value.events, [foreignPrediction], [value.alert]).size, 0);
  assert.equal(indexWarningAnchors(value.sessionId, value.events, [value.prediction], [mismatchedAlert]).size, 0);
});

test('heartbeat visibility defaults off but warning and forced deep-link targets remain visible', () => {
  const value = records();
  const warnings = indexWarningAnchors(value.sessionId, value.events, [value.prediction], [value.alert]);
  assert.equal(isHeartbeat(value.events[1]), true);
  assert.equal(isTraceEventVisible(value.events[0]), true);
  assert.equal(isTraceEventVisible(value.events[1]), false);
  assert.equal(isTraceEventVisible(value.events[2], { showHeartbeats: true }), true);
  assert.equal(isTraceEventVisible(value.events[1], { warningOnly: true, warningAnchors: warnings }), true);
  assert.equal(isTraceEventVisible(value.events[2], { warningOnly: true, warningAnchors: warnings }), false);
  assert.equal(isTraceEventVisible(value.events[2], { matches: false, forcedEventId: value.events[2].event_id }), true);
});

test('graph warning styling matches only the exact anchor event node', () => {
  const value = records();
  const warnings = indexWarningAnchors(value.sessionId, value.events, [value.prediction], [value.alert]);
  assert.equal(isWarningNode({ kind: 'event', event_id: value.events[1].event_id }, warnings), true);
  assert.equal(isWarningNode({ kind: 'tool_operation', event_ids: [value.events[1].event_id] }, warnings), false);
});

test('Phase 3.1 and Phase 7.3 diagnostic labels are bilingual', () => {
  for (const key of ['warning.mock','warning.matched','warningOnly','showMonitorEvents','warning.count','deepLink.missingEvent','deepLink.deletedAlert','prediction.warningExplanation','prediction.coverageSummary','coverage.available_prefix','threadTag','notificationDiagnostics','notification.authorization.denied','notification.reason.authorization_denied','settings.testNotification','settings.testNotificationRunning','settings.testNotificationResult','settings.testNotificationBannerLimit','eventLabels.ENGINE_STATUS','prediction.compatibility.lossless_single_command_app_server']) {
    assert.ok(ja[key], `Japanese key ${key}`);
    assert.ok(en[key], `English key ${key}`);
  }
  assert.match(ja['prediction.warningExplanation'], /通知機構の検証用/);
  assert.match(ja['prediction.noWarning'], /安全性の判定ではありません/);
});

test('native notification helper bundle is ad-hoc signed, private, and identifies AgenZer without embedding a token', t => {
  if (process.platform !== 'darwin') return t.skip('macOS bundle metadata');
  const store = fs.mkdtempSync(path.join(os.tmpdir(), 'agenzer-notifier-test-'));
  const calls = [];
  try {
    const app = ensureNotificationApp({ store, nodePath: process.execPath, cliPath: path.resolve(__dirname, '../apps/cli/agenzer.js'), spawnProcess: (command, args) => {
      calls.push({ command, args });
      const output = command === '/usr/bin/swiftc' ? args[args.indexOf('-o') + 1] : null;
      if (output) fs.writeFileSync(output, 'synthetic binary', { mode: 0o700 });
      return { status: 0, error: null };
    } });
    const info = fs.readFileSync(path.join(app.appPath, 'Contents', 'Info.plist'), 'utf8');
    assert.match(info, /<key>CFBundleDisplayName<\/key><string>AgenZer<\/string>/);
    assert.match(info, /<key>LSUIElement<\/key><true\/>/);
    assert.doesNotMatch(info, /token|bearer/i);
    assert.deepEqual(calls.map(call => call.command), ['/usr/bin/swiftc','/usr/bin/codesign','/usr/bin/codesign']);
    assert.ok(calls[1].args.includes('-'));
    assert.equal(fs.statSync(path.join(store, 'notification-helper')).mode & 0o777, 0o700);
  } finally { fs.rmSync(store, { recursive: true, force: true }); }
});

test('native notification payload carries only a validated alert ID and returns the system submission result', async t => {
  if (process.platform !== 'darwin') return t.skip('macOS notification submission');
  const store = fs.mkdtempSync(path.join(os.tmpdir(), 'agenzer-notifier-send-'));
  const alertId = randomUUID();
  try {
    const value = await nativeNotification({
      alertId, store, nodePath: process.execPath, cliPath: path.resolve(__dirname, '../apps/cli/agenzer.js'), timeoutMs: 300,
      syncSpawn: (command, args) => {
        const output = command === '/usr/bin/swiftc' ? args[args.indexOf('-o') + 1] : null;
        if (output) fs.writeFileSync(output, 'synthetic binary', { mode: 0o700 });
        return { status: 0, error: null };
      },
      spawnProcess: (command, args, options) => {
        assert.equal(command, '/usr/bin/open');assert.equal(options.shell, false);
        assert.deepEqual(args.slice(-3, -1), [alertId, args.at(-2)]);
        assert.equal(args.at(-1), 'mock');
        const id = args.at(-2);const child = new EventEmitter();
        setImmediate(() => {
          fs.writeFileSync(path.join(store, 'notifications', 'requests', `${id}.json`), JSON.stringify({ status: 'SUBMITTED' }));
          child.emit('exit', 0);
        });
        return child;
      }
    });
    assert.equal(value.status, 'SUBMITTED');
    const invalid = await nativeNotification({ alertId: 'bad id', store, spawnProcess: () => { throw Error('should not spawn'); } });
    assert.equal(invalid.reason, 'invalid_alert_id');
  } finally { fs.rmSync(store, { recursive: true, force: true }); }
});

test('Settings diagnostic sends the fixed test notification through Native Helper only', async t => {
  if (process.platform !== 'darwin') return t.skip('macOS native notification helper');
  const store = fs.mkdtempSync(path.join(os.tmpdir(), 'agenzer-native-test-notification-'));
  try {
    const result = await deliverTestNotification({
      store, nodePath: process.execPath, cliPath: path.resolve(__dirname, '../apps/cli/agenzer.js'),
      syncSpawn: (command, args) => {
        const output = command === '/usr/bin/swiftc' ? args[args.indexOf('-o') + 1] : null;
        if (output) fs.writeFileSync(output, 'synthetic binary', { mode: 0o700 });
        return { status: 0, error: null };
      },
      spawnProcess: (command, args, options) => {
        assert.equal(command, '/usr/bin/open');assert.equal(options.shell, false);
        assert.match(args.at(-3), /^[0-9a-f-]{36}$/i);
        assert.match(args.at(-2), /^[0-9a-f-]{36}$/i);
        assert.equal(args.at(-1), 'test');
        const child = new EventEmitter(), requestId = args.at(-2);
        setImmediate(() => {
          fs.writeFileSync(path.join(store, 'notifications', 'requests', `${requestId}.json`), JSON.stringify({
            status: 'SUBMITTED', before_authorization_status: 'authorized', after_authorization_status: 'authorized',
            after_alert_setting: 'enabled', bundle_identifier: 'com.agenzer.local-notification-helper',
            bundle_executable: 'AgenZerNotifier', launch_services_registered: 'true'
          }));
          child.emit('exit', 0);
        });
        return child;
      }
    });
    assert.equal(result.status, 'SUBMITTED');
    assert.equal(result.native_helper_launched, true);
    assert.equal(result.diagnostics.after_authorization_status, 'authorized');
    assert.equal(TEST_TITLE, 'AgenZer — Test Notification');
    assert.equal(TEST_BODY, 'macOS notification delivery test.');
    const swift = fs.readFileSync(path.join(__dirname, '../apps/notifications/macos-notifier.swift'), 'utf8');
    assert.ok(swift.includes(TEST_TITLE));assert.ok(swift.includes(TEST_BODY));
    assert.match(swift, /launchCLI\(alertID: alertID, openDebuggerRoot: kind == "test"\)/);
  } finally { fs.rmSync(store, { recursive: true, force: true }); }
});

test('LaunchServices acceptance without a helper result does not claim confirmed helper startup', async t => {
  if (process.platform !== 'darwin') return t.skip('macOS native notification helper');
  const store = fs.mkdtempSync(path.join(os.tmpdir(), 'agenzer-native-launch-unconfirmed-'));
  try {
    const result = await nativeNotification({
      alertId: randomUUID(), store, nodePath: process.execPath,
      cliPath: path.resolve(__dirname, '../apps/cli/agenzer.js'), timeoutMs: 5,
      syncSpawn: (command, args) => {
        const output = command === '/usr/bin/swiftc' ? args[args.indexOf('-o') + 1] : null;
        if (output) fs.writeFileSync(output, 'synthetic binary', { mode: 0o700 });
        return { status: 0, error: null };
      },
      spawnProcess: () => {
        const child = new EventEmitter();
        setImmediate(() => child.emit('exit', 0));
        return child;
      }
    });
    assert.equal(result.status, 'UNCONFIRMED');
    assert.equal(result.reason, 'native_submission_unconfirmed');
    assert.equal(result.helper_launched, null);
  } finally { fs.rmSync(store, { recursive: true, force: true }); }
});

test('Native-only diagnostic reports helper preparation failure without using osascript', async t => {
  if (process.platform !== 'darwin') return t.skip('macOS native notification helper');
  const store = fs.mkdtempSync(path.join(os.tmpdir(), 'agenzer-native-test-failure-'));
  let scripts = 0;
  try {
    const result = await deliverTestNotification({
      store, syncSpawn: () => ({ status: 1, error: new Error('synthetic build failure') }),
      spawnProcess: command => { if (command === '/usr/bin/osascript') scripts++; throw new Error('unexpected spawn'); }
    });
    assert.equal(result.status, 'UNAVAILABLE');
    assert.equal(result.reason, 'native_helper_unavailable');
    assert.equal(result.native_helper_launched, false);
    assert.equal(scripts, 0);
  } finally { fs.rmSync(store, { recursive: true, force: true }); }
});

test('notification authorization denial does not invoke the osascript fallback', async t => {
  if (process.platform !== 'darwin') return t.skip('macOS notification authorization');
  const store = fs.mkdtempSync(path.join(os.tmpdir(), 'agenzer-notifier-denied-'));
  let scripts = 0;
  try {
    const value = await deliverNotification({
      alertId: randomUUID(), store, nodePath: process.execPath, cliPath: path.resolve(__dirname, '../apps/cli/agenzer.js'),
      syncSpawn: (command, args) => {
        const output = command === '/usr/bin/swiftc' ? args[args.indexOf('-o') + 1] : null;
        if (output) fs.writeFileSync(output, 'synthetic binary', { mode: 0o700 });
        return { status: 0, error: null };
      },
      spawnProcess: (command, args) => {
        if (command === '/usr/bin/osascript') scripts++;
        const child = new EventEmitter();const id=args.at(-2);
        setImmediate(()=>{fs.writeFileSync(path.join(store,'notifications','requests',`${id}.json`),JSON.stringify({status:'FAILED',reason:'user_notification_authorization_UNErrorDomain_1',before_authorization_status:'denied',error_authorization_status:'denied',error_alert_setting:'enabled',error_domain:'UNErrorDomain',error_code:'1'}));child.emit('exit',0);});
        return child;
      }
    });
    assert.deepEqual(value,{status:'UNAVAILABLE',reason:'authorization_denied',diagnostics:{before_authorization_status:'denied',error_authorization_status:'denied',error_alert_setting:'enabled',error_domain:'UNErrorDomain',error_code:'1'}});
    assert.equal(scripts,0);
  } finally { fs.rmSync(store, { recursive: true, force: true }); }
});

test('notification diagnostic persistence keeps authorization and identity evidence without paths', () => {
  assert.deepEqual(safeDeliveryDiagnostics({
    before_authorization_status:'not_determined', after_authorization_status:'denied', after_alert_setting:'enabled',
    request_authorization_granted:'false', bundle_identifier:'com.agenzer.local-notification-helper',
    process_bundle_identifier:'com.agenzer.local-notification-helper', launch_services_registered:'false', error_authorization_status:'denied', error_alert_setting:'enabled',
    error_domain:'UNErrorDomain', error_code:'1', bundle_path:'/private/path/should-not-persist', arbitrary:'drop'
  }), {
    before_authorization_status:'not_determined', after_authorization_status:'denied', after_alert_setting:'enabled',
    bundle_identifier:'com.agenzer.local-notification-helper', process_bundle_identifier:'com.agenzer.local-notification-helper',
    launch_services_registered:'false', error_authorization_status:'denied', error_alert_setting:'enabled', error_domain:'UNErrorDomain', request_authorization_granted:'false', error_code:'1'
  });
});

test('CLI rejects an invalid alert ID before opening a Debugger', () => {
  const store = fs.mkdtempSync(path.join(os.tmpdir(), 'agenzer-alert-id-'));
  try {
    const result = spawnSync(process.execPath, [path.resolve(__dirname, '../apps/cli/agenzer.js'), 'alert', 'open', 'not-a-uuid'], {
      encoding: 'utf8', env: { ...process.env, AGENZER_DATA_DIR: store, AGENZER_NO_OPEN: '1' }
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /usage: agenzer alert open/);
    assert.equal(result.stdout, '');
  } finally { fs.rmSync(store, { recursive: true, force: true }); }
});
