/* Run with local Chrome and permission to bind a loopback port and Engine UDS. */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { makeEvent } = require('../apps/cli/agenzer');
const { appendSessionEvent } = require('../apps/monitor/storage');
const { appendPrediction, appendAlert } = require('../apps/monitor/prediction/storage');
const { launchEngine, waitForEngine, stopEngine } = require('../apps/cli/engine-manager');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'p3-'));
const screenshots = 'artifacts/screenshots/phase-3-browser';
fs.mkdirSync(screenshots, { recursive: true });
const sessionId = randomUUID(), otherSessionId = randomUUID();
let chrome, server;

function add(session, sequence, type) {
  const value = makeEvent(session, sequence, type, {}, 'metadata');
  value.source = { type: sequence === 2 ? 'codex_hook' : 'agenzer.lifecycle', adapter_version: 'test' };
  if (sequence === 2) value.payload.tool_name = 'Read';
  const saved = appendSessionEvent(tmp, session, value);
  return saved;
}

async function main() {
  const anchor = add(sessionId, 1, 'SESSION_STARTED');
  const target = add(sessionId, 2, 'TOOL_REQUESTED');
  add(otherSessionId, 1, 'SESSION_STARTED');
  launchEngine(tmp, 'mock');
  await waitForEngine(tmp);
  const predictionId = randomUUID();
  appendPrediction(tmp, {
    schema_version: '0.1.0', prediction_id: predictionId, request_id: randomUUID(), session_id: sessionId,
    native_session_id: null, anchor_event_id: target.event_id, anchor_observed_at: target.observed_at,
    based_on_sequence_number: target.sequence_number,
    input_event_range: { from_sequence_number: anchor.sequence_number, to_sequence_number: target.sequence_number, event_count: 2, event_ids: [anchor.event_id, target.event_id], coverage: 'available_prefix', has_known_gaps: false, truncated: false },
    status: 'available', predictor: { type: 'mock', name: 'deterministic-mock', version: '0.1.0' }, simulation: true,
    score: 0.8, score_semantics: 'synthetic_test_signal', risk_state: null, prediction_horizon: null, model_version: null,
    requested_at: new Date().toISOString(), generated_at: new Date().toISOString(), received_at: new Date().toISOString(),
    staleness: { stale: false, latest_observed_sequence_number: target.sequence_number }
  });
  const alertId = randomUUID();
  appendAlert(tmp, {
    alert_id: alertId, alert_type: 'SIMULATED_THRESHOLD_CROSSING', session_id: sessionId,
    prediction_id: predictionId, anchor_event_id: target.event_id, based_on_sequence_number: target.sequence_number,
    notification_policy_version: '0.1.0', alert_reason: 'mock_score_crossed_configured_test_threshold',
    score_threshold: 0.7, score: 0.8, simulation: true, created_at: new Date().toISOString(),
    delivery_status: 'SUBMITTED', opened_at: null, acknowledged_at: null
  });

  server = spawn(process.execPath, ['apps/cli/agenzer.js', 'alert', 'open', alertId], { env: { ...process.env, AGENZER_NO_OPEN: '1', AGENZER_DATA_DIR: tmp }, stdio: ['ignore', 'pipe', 'inherit'] });
  let url = '';
  for await (const chunk of server.stdout) { url += chunk.toString(); if (url.includes('\n')) break; }
  url = url.trim();
  assert.match(url, new RegExp(`session=${sessionId}`));
  assert.match(url, new RegExp(`prediction=${predictionId}`));

  chrome = spawn(process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless', '--disable-background-networking', '--disable-extensions', '--no-first-run', '--remote-debugging-pipe', '--user-data-dir=' + path.join(tmp, 'profile')], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  let serial = 0, buffer = '', targetSession;
  const pending = new Map();
  chrome.stdio[4].setEncoding('utf8').on('data', chunk => {
    buffer += chunk;
    let pos;
    while ((pos = buffer.indexOf('\0')) >= 0) {
      const message = JSON.parse(buffer.slice(0, pos)); buffer = buffer.slice(pos + 1);
      if (pending.has(message.id)) { pending.get(message.id)(message); pending.delete(message.id); }
    }
  });
  async function send(method, params = {}, sessionIdArg = targetSession) {
    const id = ++serial, promise = new Promise(resolve => pending.set(id, resolve));
    chrome.stdio[3].write(JSON.stringify({ id, method, params, ...(sessionIdArg ? { sessionId: sessionIdArg } : {}) }) + '\0');
    const message = await promise; if (message.error) throw new Error(message.error.message); return message.result;
  }
  const created = await send('Target.createTarget', { url: 'about:blank' });
  targetSession = (await send('Target.attachToTarget', { targetId: created.targetId, flatten: true })).sessionId;
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  const js = async expression => {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.text);
    return result.result.value;
  };
  async function wait(expression) {
    for (let attempt = 0; attempt < 120; attempt++) { if (await js(expression)) return; await new Promise(resolve => setTimeout(resolve, 50)); }
    throw new Error(`Timed out waiting for ${expression}`);
  }
  await send('Page.navigate', { url });
  await wait('document.querySelector("aside")?.textContent.includes("模擬予測")');
  assert.equal(await js('document.querySelector("aside").textContent.includes("0.80")'), true);
  assert.equal(await js('document.querySelector("aside").textContent.includes("実際の認可境界逸脱確率ではありません")'), true);
  assert.equal(await js('document.querySelector("aside").textContent.includes("模擬スコアが設定されたテスト閾値を超えました")'), true);
  assert.equal(await js('document.querySelector("aside").textContent.includes("Debuggerを開く要求済み")'), true);
  assert.equal(await js('document.querySelector("footer").textContent.includes("稼働中")'), true);
  const { data } = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(screenshots, 'Prediction-Inspector-ja.png'), Buffer.from(data, 'base64'));

  const anchorButton = await js('Array.from(document.querySelectorAll("aside button")).find(button=>button.textContent.startsWith("対象イベントを開く"))?.textContent');
  assert.match(anchorButton, /^対象イベントを開く/);
  await js('Array.from(document.querySelectorAll("aside button")).find(button=>button.textContent.startsWith("対象イベントを開く")).click()');
  await wait('document.querySelector("aside")?.textContent.includes("予測履歴")');
  assert.equal(await js('Array.from(document.querySelectorAll("aside button")).some(button=>button.textContent.includes("イベント #2"))'), true);

  const menuButton = await js('document.querySelector("#settings").textContent');
  assert.equal(menuButton, '設定');
  await js('document.querySelector("#settings").click()');
  await wait('document.querySelector("#content").textContent.includes("通知履歴")');
  assert.equal(await js('document.querySelector("#content").textContent.includes("模擬予測")'), true);

  const langSelect = await js('Array.from(document.querySelectorAll("select")).find(select=>select.getAttribute("aria-label")==="表示言語")?.getAttribute("aria-label")');
  assert.equal(langSelect, '表示言語');
  await js('var lang=document.querySelector("select[aria-label=表示言語]");lang.value="en";lang.dispatchEvent(new Event("change"))');
  await wait('document.documentElement.lang==="en"&&document.querySelector("select[aria-label=Language]")');
  await js('document.querySelector("nav button[data-icon]").click()');
  await wait('document.querySelectorAll("tbody tr").length===2');
  await js('Array.from(document.querySelectorAll("tbody tr button")).find(button=>button.textContent==="' + sessionId.slice(0, 8) + '").click()');
  await wait('document.querySelectorAll("tbody tr").length===2&&document.querySelector("tbody tr button").textContent.includes("Session")');
  await js('Array.from(document.querySelectorAll("tbody tr button")).find(button=>button.textContent.includes("Read requested")).click()');
  await wait('document.querySelector("aside")?.textContent.includes("Simulated prediction")');
  await js('Array.from(document.querySelectorAll("aside button")).find(button=>button.textContent.startsWith("Open target event")).click()');
  await wait('document.querySelector("aside")?.textContent.includes("Prediction history")');
  await js('Array.from(document.querySelectorAll("aside button")).find(button=>button.textContent.includes("Event #2")).click()');
  await wait('document.querySelector("aside")?.textContent.includes("Simulated prediction")');
  const screenshot = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(screenshots, 'Prediction-Inspector-en.png'), Buffer.from(screenshot.data, 'base64'));

  const base = url.split('#')[0].split('?')[0].replace(/\/$/, ''), token = url.split('#')[1];
  const eventDeepLink = `${base}/?session=${sessionId}&event=${target.event_id}#${token}`;
  await send('Page.navigate', { url: eventDeepLink });
  await wait('document.querySelector("aside")?.textContent.includes("Simulated prediction")');
  assert.equal(await js(`document.querySelector("aside").textContent.includes("${target.event_id.slice(0, 8)}")`), true);
  await js('document.querySelector("nav button[data-icon]").click()');
  await wait('document.querySelectorAll("tbody tr").length===2');
  await js('Array.from(document.querySelectorAll("tbody tr button")).find(button=>button.textContent.includes("' + otherSessionId.slice(0, 8) + '")).click()');
  await wait('document.querySelector("#current").textContent.includes("' + otherSessionId.slice(0, 8) + '")');
  assert.equal(await js(`document.querySelector("aside").textContent.includes("${predictionId}")`), false);
  process.stdout.write('Chrome verified Japanese and English simulated Prediction Inspector, anchor-event links, notification history, running Engine status, event deep link, and session isolation.\n');
}

main().catch(error => { process.stderr.write(`phase-3-browser: ${error.stack || error.message}\n`); process.exitCode = 1; }).finally(async () => {
  if (chrome && chrome.exitCode === null) { const done = once(chrome, 'exit'); chrome.kill(); await done; }
  if (server && server.exitCode === null) { const done = once(server, 'exit'); server.kill(); await done; }
  await stopEngine(tmp).catch(() => {});
  fs.rmSync(tmp, { recursive: true, force: true });
});
