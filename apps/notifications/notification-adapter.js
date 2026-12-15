'use strict';

/**
 * Applies notification copy/policy and dispatches to the short-lived macOS
 * UserNotifications helper when available, with the existing script fallback.
 * It sends validated identifiers only and leaves OS authorization to macOS.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');

// --- Fixed copy, identity, and identifier contract ---
const TITLE = 'AgenZer — 模擬予測アラート';
const BODY = '模擬予測が通知条件に一致しました。詳細を確認してください。';
const TEST_TITLE = 'AgenZer — Test Notification';
const TEST_BODY = 'macOS notification delivery test.';
const INTERRUPTION_TITLE = 'AgenZer — Agent Interrupted';
const INTERRUPTION_BODY = 'ScopeOracleの実験的な予測に基づいて、Codexの実行中のTurnを中断しました。';
const HELPER_NAME = 'AgenZerNotifier';
const ALERT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// --- Escaping and notification-kind policy ---
function appleScriptString(value) {
  return String(value).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\\/g, '\\\\').replace(/"/g, '\\"').slice(0, 256);
}

function xml(value) {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

function notificationKind({ testNotification = false, interruption = false, simulation = true, experimental = false } = {}) {
  return testNotification ? 'test' : interruption ? 'interruption' : simulation === true ? 'mock' : experimental === true ? 'scopeoracle' : 'alert';
}

/** Require the controller's exact pending RPC and matching native terminal event. */
function isCorrelatedInterruptionConfirmation(record, event) {
  const payload = event?.payload;
  const requestedAt = Date.parse(record?.requestedAt || '');
  const confirmedAt = Date.parse(record?.confirmedAt || '');
  return record?.state === 'INTERRUPTED' &&
    event?.event_type === 'TURN_INTERRUPTION_CONFIRMED' &&
    typeof record.sessionId === 'string' && event.session_id === record.sessionId &&
    typeof record.connectionId === 'string' && event.metadata?.connection_id === record.connectionId && payload?.connection_id === record.connectionId &&
    typeof record.threadId === 'string' && event.native_session_id === record.threadId &&
    typeof record.turnId === 'string' && event.correlation?.turn_id === record.turnId &&
    typeof record.rpcRequestId === 'string' && /^agenzer:turn-interrupt:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(record.rpcRequestId) && payload?.rpc_request_id === record.rpcRequestId &&
    typeof record.terminalEventId === 'string' && payload?.terminal_event_id === record.terminalEventId &&
    payload?.interruption_state === 'INTERRUPTED' && payload?.prediction_id === (record.predictionId || null) &&
    payload?.requested_at === record.requestedAt && payload?.confirmed_at === record.confirmedAt &&
    Number.isFinite(requestedAt) && Number.isFinite(confirmedAt) && confirmedAt >= requestedAt;
}

// --- Native helper bundle construction ---
function ensurePrivateDirectory(directory) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const info = fs.lstatSync(directory);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('notification helper directory is unsafe');
  fs.chmodSync(directory, 0o700);
}

function makeInfoPlist({ store, nodePath, cliPath, configPath }) {
  const values = {
    CFBundleIdentifier: 'com.agenzer.local-notification-helper',
    CFBundleName: 'AgenZer',
    CFBundleDisplayName: 'AgenZer',
    CFBundleExecutable: HELPER_NAME,
    CFBundlePackageType: 'APPL',
    CFBundleShortVersionString: '0.1.0',
    NSPrincipalClass: 'NSApplication',
    AgenZerStoreDirectory: store,
    AgenZerNodeExecutable: nodePath,
    AgenZerCliScript: cliPath,
    AgenZerConfigFile: configPath || ''
  };
  return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict>\n${Object.entries(values).map(([key, value]) => `<key>${key}</key><string>${xml(value)}</string>`).join('\n')}\n<key>LSUIElement</key><true/>\n</dict></plist>\n`;
}

function runSync(executable, args, { spawnProcess = spawnSync, env = process.env, timeout = 60_000 } = {}) {
  const result = spawnProcess(executable, args, { shell: false, encoding: 'utf8', timeout, maxBuffer: 1024 * 1024, env });
  if (result.error || result.status !== 0) throw new Error('notification_helper_build_failed');
  return result;
}

/** Build and ad-hoc sign the helper bundle at its stable private store path. */
function ensureNotificationApp({ store, nodePath = process.execPath, cliPath = path.resolve(__dirname, '../cli/agenzer.js'), configPath = process.env.AGENZER_CONFIG || '', spawnProcess = spawnSync } = {}) {
  if (!store || !path.isAbsolute(path.resolve(store))) throw new Error('notification helper needs an absolute store path');
  const storePath = path.resolve(store);
  const helperRoot = path.join(storePath, 'notification-helper');
  const requests = path.join(storePath, 'notifications', 'requests');
  ensurePrivateDirectory(helperRoot);
  ensurePrivateDirectory(requests);

  const appPath = path.join(helperRoot, 'AgenZerNotifier.app');
  const contents = path.join(appPath, 'Contents');
  const macos = path.join(contents, 'MacOS');
  const moduleCache = path.join(helperRoot, 'SwiftModuleCache');
  ensurePrivateDirectory(appPath);
  ensurePrivateDirectory(contents);
  ensurePrivateDirectory(macos);
  ensurePrivateDirectory(moduleCache);
  const executable = path.join(macos, HELPER_NAME);
  const infoPath = path.join(contents, 'Info.plist');
  const markerPath = path.join(helperRoot, 'agenzer-build.json');
  try { fs.unlinkSync(path.join(contents, 'agenzer-build.json')); } catch {}
  const source = path.join(__dirname, 'macos-notifier.swift');
  const info = makeInfoPlist({ store: storePath, nodePath: path.resolve(nodePath), cliPath: path.resolve(cliPath), configPath: configPath ? path.resolve(configPath) : '' });
  const marker = JSON.stringify({ source_mtime: fs.statSync(source).mtimeMs, nodePath: path.resolve(nodePath), cliPath: path.resolve(cliPath), configPath: configPath ? path.resolve(configPath) : '' });

  let currentMarker = '';
  try { currentMarker = fs.readFileSync(markerPath, 'utf8'); } catch {}
  let currentInfo = '';
  try { currentInfo = fs.readFileSync(infoPath, 'utf8'); } catch {}
  let currentExecutable = false;
  try { const stat = fs.lstatSync(executable); currentExecutable = stat.isFile() && !stat.isSymbolicLink(); } catch {}
  if (currentMarker !== marker || currentInfo !== info || !currentExecutable) {
    fs.writeFileSync(infoPath, info, { mode: 0o600 });
    runSync('/usr/bin/swiftc', ['-parse-as-library', '-O', '-module-cache-path', moduleCache, '-framework', 'AppKit', '-framework', 'UserNotifications', '-o', executable, source], { spawnProcess });
    runSync('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', appPath], { spawnProcess });
    runSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', appPath], { spawnProcess });
    fs.writeFileSync(markerPath, marker, { mode: 0o600 });
  }
  return { appPath, requests };
}

function waitForExit(child, timeoutMs) {
  return new Promise(resolve => {
    let settled = false;
    const done = value => { if (!settled) { settled = true; clearTimeout(timer); resolve(value); } };
    const timer = setTimeout(() => done({ code: null, reason: 'launch_timeout' }), timeoutMs);
    child.once('error', () => done({ code: null, reason: 'launch_failed' }));
    child.once('exit', code => done({ code, reason: code === 0 ? null : 'launch_failed' }));
  });
}

// --- Native helper request lifecycle ---
/** Sends one sanitized notification request and waits for its bounded result record. */
async function nativeNotification({ alertId, simulation = true, experimental = false, interruption = false, testNotification = false, store, nodePath, cliPath, configPath, spawnProcess = spawn, syncSpawn = spawnSync, timeoutMs = 12_000 } = {}) {
  if (!ALERT_ID.test(alertId || '')) return { status: 'FAILED', reason: 'invalid_alert_id', fallback: false, helper_launched: false };
  let app;
  try { app = ensureNotificationApp({ store, nodePath, cliPath, configPath, spawnProcess: syncSpawn }); }
  catch { return { status: 'FALLBACK', reason: 'native_helper_unavailable', fallback: true, helper_launched: false }; }

  const requestId = crypto.randomUUID();
  const alertKind = notificationKind({ testNotification, interruption, simulation, experimental });
  const resultFile = path.join(app.requests, `${requestId}.json`);
  const child = spawnProcess('/usr/bin/open', ['-n', app.appPath, '--args', 'send', alertId, requestId, alertKind], {
    shell: false, detached: false, stdio: 'ignore',
    env: { PATH: '/usr/bin:/bin', HOME: process.env.HOME || '' }
  });
  const launched = await waitForExit(child, 5_000);
  if (launched.reason === 'launch_timeout') return { status: 'UNCONFIRMED', reason: 'native_helper_launch_unconfirmed', fallback: false, helper_launched: null };
  if (launched.code !== 0) return { status: 'FALLBACK', reason: launched.reason || 'native_helper_launch_failed', fallback: true, helper_launched: false };

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const info = fs.lstatSync(resultFile);
      if (!info.isFile() || info.isSymbolicLink() || info.size > 4096) break;
      const result = JSON.parse(fs.readFileSync(resultFile, 'utf8'));
      fs.unlinkSync(resultFile);
      const diagnostics = Object.fromEntries(Object.entries(result).filter(([key]) => key.includes('authorization_status') || key.includes('alert_setting') || key.startsWith('bundle_') || key.startsWith('process_') || key === 'launch_services_registered' || key.startsWith('error_') || key === 'request_authorization_granted'));
      if (result.status === 'UNAVAILABLE' && ['authorization_denied', 'authorization_not_determined', 'authorization_not_granted'].includes(result.reason)) return { status: 'UNAVAILABLE', reason: result.reason, diagnostics, fallback: false, helper_launched: true };
      if (result.status === 'FAILED' && /^user_notification_(authorization|submission)_UNErrorDomain_1$/.test(result.reason || '')) {
        const denied = [result.before_authorization_status, result.after_authorization_status, result.error_authorization_status].includes('denied');
        return { status: 'UNAVAILABLE', reason: denied ? 'authorization_denied' : 'authorization_not_granted', diagnostics, fallback: false, helper_launched: true };
      }
      if (result.status === 'SUBMITTED') return { status: 'SUBMITTED', reason: null, diagnostics, fallback: false, helper_launched: true };
      return { status: result.status === 'FAILED' ? 'FAILED' : 'UNCONFIRMED', reason: result.reason || 'notification_result_unconfirmed', diagnostics, fallback: false, helper_launched: true };
    } catch (error) { if (error.code !== 'ENOENT') return { status: 'FAILED', reason: 'invalid_native_result', fallback: false }; }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  // LaunchServices accepting `open` does not prove that the helper ran. A
  // helper-written result record is the evidence used for a confirmed launch.
  return { status: 'UNCONFIRMED', reason: 'native_submission_unconfirmed', fallback: false, helper_launched: null };
}

// --- Existing platform fallback and public delivery entrypoint ---
function scriptNotification({ platform, title, body, executable, spawnProcess }) {
  if (platform !== 'darwin') return Promise.resolve({ status: 'UNAVAILABLE', reason: 'unsupported_platform' });
  const script = `display notification "${appleScriptString(body)}" with title "${appleScriptString(title)}"`;
  return new Promise(resolve => {
    let child;
    try { child = spawnProcess(executable, ['-e', script], { shell: false, detached: true, stdio: 'ignore', env: { PATH: '/usr/bin:/bin', HOME: process.env.HOME || '' } }); }
    catch { resolve({ status: 'FAILED', reason: 'spawn_failed' }); return; }
    let settled = false, timer;
    const finish = result => { if (!settled) { settled = true; clearTimeout(timer); resolve(result); } };
    child.once('error', () => finish({ status: 'FAILED', reason: 'spawn_failed' }));
    child.once('exit', code => finish(code === 0 ? { status: 'SUBMITTED', reason: 'osascript_fallback' } : { status: 'FAILED', reason: 'notification_command_failed' }));
    timer = setTimeout(() => finish({ status: 'UNCONFIRMED', reason: 'submission_not_confirmed' }), 3000);
  });
}

/** Applies policy, records native/helper outcome, and uses the established fallback when needed. */
async function deliverNotification({
  platform = process.platform, title = null, body = null, executable = '/usr/bin/osascript',
  spawnProcess = spawn, syncSpawn = spawnSync, alertId = null, store = null,
  simulation = true, experimental = false, interruption = false, testNotification = false, nativeOnly = false,
  nodePath = process.execPath, cliPath = path.resolve(__dirname, '../cli/agenzer.js'), configPath = process.env.AGENZER_CONFIG || ''
} = {}) {
  if (platform !== 'darwin') return { status: 'UNAVAILABLE', reason: 'unsupported_platform' };
  const resolvedTitle = title || (testNotification ? TEST_TITLE : interruption ? INTERRUPTION_TITLE : simulation === true ? TITLE : experimental === true ? 'AgenZer — 実験的予測警告' : 'AgenZer — 予測通知');
  const resolvedBody = body || (testNotification ? TEST_BODY : interruption ? INTERRUPTION_BODY : simulation === true ? BODY : experimental === true ? '実験的な予測が検証閾値に一致しました。詳細を確認してください。' : '予測通知の詳細を確認してください。');
  if (alertId && store) {
    const native = await nativeNotification({ alertId, simulation, experimental, interruption, testNotification, store, nodePath, cliPath, configPath, spawnProcess, syncSpawn });
    if (nativeOnly) {
      const { fallback, helper_launched: helperLaunched, ...result } = native;
      return { ...result, status: fallback ? 'UNAVAILABLE' : result.status, native_helper_launched: helperLaunched };
    }
    if (!native.fallback) { const { fallback, helper_launched, ...result } = native; return result; }
  }
  if (nativeOnly) return { status: 'UNAVAILABLE', reason: 'native_helper_unavailable', native_helper_launched: false };
  return scriptNotification({ platform, title: resolvedTitle, body: resolvedBody, executable, spawnProcess });
}

/** Sends a one-shot, non-prediction diagnostic through UserNotifications only. */
function deliverTestNotification(options = {}) {
  return deliverNotification({
    ...options,
    alertId: crypto.randomUUID(),
    simulation: false,
    experimental: false,
    interruption: false,
    testNotification: true,
    nativeOnly: true
  });
}

// --- Public adapter interface ---
module.exports = { TITLE, BODY, TEST_TITLE, TEST_BODY, INTERRUPTION_TITLE, INTERRUPTION_BODY, ALERT_ID, appleScriptString, notificationKind, isCorrelatedInterruptionConfirmation, makeInfoPlist, ensureNotificationApp, nativeNotification, deliverNotification, deliverTestNotification };
