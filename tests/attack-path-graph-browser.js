/* Run with local Chrome and permission to bind a loopback port. */
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { appendSessionEvent } = require('../apps/monitor/storage');

const root = path.resolve(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agenzer-attack-browser-'));
const store = process.env.AGENZER_ATTACK_GRAPH_SMOKE_STORE || path.join(tmp, 'store');
if (!fs.existsSync(store)) fs.mkdirSync(store, { recursive: true, mode: 0o700 });
const sessionId = process.env.AGENZER_ATTACK_GRAPH_SMOKE_SESSION || randomUUID();
const expectedActions = Number(process.env.AGENZER_ATTACK_GRAPH_EXPECT_ACTIONS || 3);
const expectedEvents = Number(process.env.AGENZER_ATTACK_GRAPH_EXPECT_EVENTS || 4);
const expectedThread = process.env.AGENZER_ATTACK_GRAPH_EXPECT_THREAD || 'browser-thread';
function record(sequence, type, operation) {
  return {
    schema_version: '0.2.0', event_id: randomUUID(), session_id: sessionId, sequence_number: sequence,
    occurred_at: null, observed_at: new Date().toISOString(), persisted_at: null,
    agent: { type: 'codex', version: '0.177.4' },
    source: { type: 'codex_app_server', native_event_id: `native-${sequence}`, adapter_version: '0.3.0' },
    event_type: type, native_session_id: 'browser-thread',
    correlation: { turn_id: 'browser-turn', item_id: operation, tool_call_id: operation, parent_event_id: null },
    payload: { item_type: 'command_execution', tool_name: 'command_execution' }, execution_status: type === 'TOOL_COMPLETED' ? 'COMPLETED' : 'UNKNOWN',
    authorization_status: 'UNKNOWN', observation_status: 'OBSERVED', data_capture: { mode: 'metadata', redacted: false, truncated: false },
    metadata: { connection_id: 'browser-connection' }
  };
}
if (!process.env.AGENZER_ATTACK_GRAPH_SMOKE_STORE) for (const [sequence, type, operation] of [[1, 'TOOL_STARTED', 'browser-item-a'], [2, 'TOOL_COMPLETED', 'browser-item-a'], [3, 'TOOL_STARTED', 'browser-item-b'], [4, 'TOOL_STARTED', 'browser-item-c']]) appendSessionEvent(store, sessionId, record(sequence, type, operation));

const server = spawn(process.execPath, [path.join(root, 'apps/cli/agenzer.js')], { cwd: root, env: { ...process.env, AGENZER_DATA_DIR: store, AGENZER_CONFIG: path.join(tmp, 'config.json'), AGENZER_NO_OPEN: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
let chrome;
async function main() {
  let output = ''; let errors = ''; server.stdout.setEncoding('utf8').on('data', chunk => { output += chunk; }); server.stderr.setEncoding('utf8').on('data', chunk => { errors += chunk; });
  for (let n = 0; n < 200 && !output.includes('\n'); n++) await new Promise(resolve => setTimeout(resolve, 25));
  assert.ok(output.includes('\n'), `Debugger did not start: ${errors}`);
  const launchUrl = new URL(output.trim().split('\n')[0]); const token = launchUrl.hash.slice(1); launchUrl.searchParams.set('session', sessionId);
  const chromePath = process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  chrome = spawn(chromePath, ['--headless', '--disable-background-networking', '--disable-extensions', '--no-first-run', '--remote-debugging-pipe', `--user-data-dir=${path.join(tmp, 'profile')}`], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  let serial = 0, buffer = '', session;
  const pending = new Map();
  chrome.stdio[4].setEncoding('utf8').on('data', chunk => { buffer += chunk; let i; while ((i = buffer.indexOf('\0')) >= 0) { const message = JSON.parse(buffer.slice(0, i)); buffer = buffer.slice(i + 1); if (pending.has(message.id)) { pending.get(message.id)(message); pending.delete(message.id); } } });
  async function send(method, params = {}, sessionId = session) {
    const id = ++serial; const promise = new Promise(resolve => pending.set(id, resolve)); chrome.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + '\0');
    const message = await promise; if (message.error) throw new Error(message.error.message); return message.result;
  }
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' }, undefined);
  session = (await send('Target.attachToTarget', { targetId, flatten: true }, undefined)).sessionId;
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  async function evaluate(expression) { const result = await send('Runtime.evaluate', { expression, returnByValue: true }); if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text); return result.result.value; }
  async function wait(expression) { for (let i = 0; i < 160; i++) { if (await evaluate(expression)) return; await new Promise(resolve => setTimeout(resolve, 50)); } const state = await evaluate('JSON.stringify({url:location.href,title:document.title,body:document.body?.innerText.slice(0,1200)})'); throw new Error(`Timed out waiting for ${expression}; page=${state}; server=${errors}`); }
  await send('Page.navigate', { url: launchUrl.href });
  await wait(`document.body.innerText.includes("記録 ${expectedEvents} 件")`);
  await evaluate('Array.from(document.querySelectorAll("nav button")).find(button=>button.title==="行動グラフ").click()');
  await wait('document.querySelector("select[aria-label=グラフの表示]")');
  await evaluate('var mode=document.querySelector("select[aria-label=グラフの表示]");mode.value="Attack paths";mode.dispatchEvent(new Event("change"))');
  await wait('document.querySelector("svg .attack-node-type")?.textContent==="SESSION"');
  assert.equal(await evaluate('document.querySelectorAll("svg g[aria-label^=ACTION]").length'), expectedActions);
  if (expectedActions > 3) assert.equal(await evaluate('document.querySelectorAll("svg g[aria-label^=RULE_FINDING]").length'), 1);
  assert.ok(await evaluate('document.querySelectorAll("svg path.edge-observed").length>0'));
  assert.ok(await evaluate('document.querySelector("small.graph-note")?.textContent.includes("件")'));
  const before = await evaluate('document.querySelector("svg").getAttribute("viewBox")');
  await evaluate('Array.from(document.querySelectorAll("#tools button")).find(button=>button.textContent==="拡大").click()');
  assert.notEqual(await evaluate('document.querySelector("svg").getAttribute("viewBox")'), before);
  const zoomed = await evaluate('document.querySelector("svg").getAttribute("viewBox")');
  await evaluate('document.querySelector("svg").dispatchEvent(new WheelEvent("wheel",{deltaY:-100,bubbles:true,cancelable:true,clientX:300,clientY:300}))');
  assert.notEqual(await evaluate('document.querySelector("svg").getAttribute("viewBox")'), zoomed);
  await evaluate('var search=document.querySelector("input.graph-search");search.value="ACTION";search.dispatchEvent(new Event("input"))');
  assert.ok(await evaluate('document.querySelectorAll("svg g.graph-search-match").length>0'));
  await evaluate('Array.from(document.querySelectorAll("#tools button")).find(button=>button.textContent==="次の一致").click()');
  assert.ok(await evaluate('document.querySelector(".graph-search-status").textContent.includes("件中")'), await evaluate('document.querySelector(".graph-search-status").textContent'));
  const groupBox = await evaluate('(()=>{const r=document.querySelector("svg g[aria-label^=ACTION]").getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()');
  const nodeBefore = await evaluate('document.querySelector("svg g[aria-label^=ACTION]").getAttribute("transform")');
  await send('Input.dispatchMouseEvent',{type:'mousePressed',x:groupBox.x,y:groupBox.y,button:'left',clickCount:1});
  await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:groupBox.x+45,y:groupBox.y+30,button:'left',buttons:1});
  await send('Input.dispatchMouseEvent',{type:'mouseReleased',x:groupBox.x+45,y:groupBox.y+30,button:'left',clickCount:1});
  assert.notEqual(await evaluate('document.querySelector("svg g[aria-label^=ACTION]").getAttribute("transform")'), nodeBefore, await evaluate(`JSON.stringify({hit:document.elementFromPoint(${groupBox.x},${groupBox.y})?.outerHTML.slice(0,180),box:${JSON.stringify(groupBox)}})`));
  await evaluate('Array.from(document.querySelectorAll("svg g[aria-label^=ACTION]"))[0].dispatchEvent(new MouseEvent("click",{bubbles:true}))');
  await wait('!document.querySelector("aside").hidden');
  await evaluate('Array.from(document.querySelectorAll("aside button")).find(button=>button.textContent.includes("イベント詳細を開く")).click()');
  await wait('Array.from(document.querySelectorAll("aside details")).some(details=>details.querySelector("summary")?.textContent==="元のJSONデータ")');
  assert.equal(await evaluate('JSON.parse(Array.from(document.querySelectorAll("aside details")).find(details=>details.querySelector("summary")?.textContent==="元のJSONデータ").querySelector("pre").textContent).event_type'), 'TOOL_STARTED');
  await evaluate('document.querySelector("svg path[role=button]").dispatchEvent(new MouseEvent("click",{bubbles:true}))');
  assert.ok(await evaluate('document.querySelector("svg .selected-graph-path")!==null'));
  await evaluate('var f=document.querySelector("select[aria-label=経路フィルター]");f.value="candidates";f.dispatchEvent(new Event("change"))');
  await wait('document.querySelector("#content p")?.textContent.includes("このフィルター")');
  await evaluate('var f=document.querySelector("select[aria-label=経路フィルター]");f.value="all";f.dispatchEvent(new Event("change"))');
  await wait('document.querySelector("svg .attack-node-type")');
  await evaluate(`var th=document.querySelector("select[aria-label=ネイティブThread]");th.value=${JSON.stringify(expectedThread)};th.dispatchEvent(new Event("change"))`);
  await wait('document.querySelector("svg .attack-node-type")');
  assert.equal(await evaluate('document.querySelectorAll("svg g[aria-label^=ACTION]").length'), expectedActions);
  await evaluate('var mode=document.querySelector("select[aria-label=グラフの表示]");mode.value="Behavior";mode.dispatchEvent(new Event("change"))');
  await wait('document.querySelector("svg rect")');
  assert.equal(await evaluate('document.querySelector("svg .attack-node-type")===null'), true);
  console.log(`Attack Paths browser smoke passed: ${expectedActions} actions, graph search, wheel zoom, node drag, details, filters, and mode switch.`);
}
main().catch(error => { process.stderr.write(`${error.stack || error.message}\n`); process.exitCode = 1; }).finally(async () => {
  for (const child of [chrome, server]) if (child && child.exitCode === null) { const exited = once(child, 'exit'); child.kill('SIGTERM'); await exited.catch(() => {}); }
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});
