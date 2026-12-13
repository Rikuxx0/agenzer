/* Run with local Chrome and permission to bind a loopback Inspector port. */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const assert = require('node:assert/strict');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agenzer-phase71-browser-'));
const project = path.join(root, 'project'); fs.mkdirSync(project);
const screenshots = path.resolve(process.env.AGENZER_SCREENSHOT_DIR || 'docs/phase-7.1/screenshots');
fs.mkdirSync(screenshots, { recursive: true });
const cli = path.resolve(__dirname, '../apps/cli/agenzer.js');
let debuggerProcess, chrome;

async function main() {
  debuggerProcess = spawn(process.execPath, [cli], { cwd: project, env: { ...process.env, AGENZER_NO_OPEN: '1', AGENZER_CONFIG: path.join(root, 'config.json'), AGENZER_DATA_DIR: path.join(root, 'sessions') }, stdio: ['ignore', 'pipe', 'pipe'] });
  let address = '', serverError = '';
  debuggerProcess.stdout.setEncoding('utf8'); debuggerProcess.stderr.setEncoding('utf8');
  debuggerProcess.stdout.on('data', chunk => { address += chunk; }); debuggerProcess.stderr.on('data', chunk => { serverError += chunk; });
  await Promise.race([
    new Promise((resolve, reject) => { const timer=setTimeout(()=>reject(Error(`Debugger did not start: ${serverError}`)),8000);debuggerProcess.stdout.on('data',()=>{if(address.includes('\n')){clearTimeout(timer);resolve();}});debuggerProcess.once('error',reject); }),
    once(debuggerProcess,'exit').then(([code])=>{throw Error(`Debugger exited (${code}): ${serverError}`);})
  ]);
  address=address.trim().split('\n')[0];
  chrome=spawn(process.env.CHROME_BIN||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',['--headless','--disable-background-networking','--disable-extensions','--no-first-run','--remote-debugging-pipe','--user-data-dir='+path.join(root,'profile')],{stdio:['ignore','ignore','ignore','pipe','pipe']});
  let serial=0,buffer='',targetSession;
  const pending=new Map();
  chrome.stdio[4].setEncoding('utf8').on('data',chunk=>{buffer+=chunk;let pos;while((pos=buffer.indexOf('\0'))>=0){const message=JSON.parse(buffer.slice(0,pos));buffer=buffer.slice(pos+1);if(pending.has(message.id)){pending.get(message.id)(message);pending.delete(message.id);}}});
  async function send(method,params={},sessionId=targetSession){const id=++serial,promise=new Promise(resolve=>pending.set(id,resolve));chrome.stdio[3].write(JSON.stringify({id,method,params,...(sessionId?{sessionId}:{})})+'\0');const response=await promise;if(response.error)throw Error(response.error.message);return response.result;}
  const created=await send('Target.createTarget',{url:'about:blank'});
  targetSession=(await send('Target.attachToTarget',{targetId:created.targetId,flatten:true})).sessionId;
  await send('Emulation.setDeviceMetricsOverride',{width:1440,height:1200,deviceScaleFactor:1,mobile:false});
  const js=async expression=>{const result=await send('Runtime.evaluate',{expression,returnByValue:true});if(result.exceptionDetails)throw Error(JSON.stringify(result.exceptionDetails));return result.result.value;};
  async function wait(expression){for(let i=0;i<160;i++){if(await js(expression))return;await new Promise(resolve=>setTimeout(resolve,50));}throw Error(`Timed out waiting for ${expression}; page=${await js('document.body.innerText')}`);}
  async function screenshotSafe(name,locale){
    await js(`(()=>{document.querySelector("footer").style.display="none";const actions=document.querySelector(".settings-footer-actions");if(actions)actions.style.display="none";const prefixes=${JSON.stringify(locale==='ja'?['設定ファイル:','セッションデータ保存先:','現在のプロジェクト:','このプロジェクトのみに適用:']:['Configuration file:','Session data directory:','Current project directory:','Applies to this project only:'])};const replacements=${JSON.stringify(locale==='ja'?['設定ファイル: ~/.config/agenzer/config.json','セッションデータ保存先: ~/Library/Application Support/AgenZer/sessions','現在のプロジェクト: ~/Projects/example','このプロジェクトのみに適用: ~/Projects/example']:['Configuration file: ~/.config/agenzer/config.json','Session data directory: ~/Library/Application Support/AgenZer/sessions','Current project directory: ~/Projects/example','Applies to this project only: ~/Projects/example'])};for(const p of document.querySelectorAll(".settings-card p")){const i=prefixes.findIndex(prefix=>p.textContent.startsWith(prefix));if(i>=0)p.textContent=replacements[i];}})()`);
    const shot=await send('Page.captureScreenshot',{format:'png',captureBeyondViewport:true});
    fs.writeFileSync(path.join(screenshots,name),Buffer.from(shot.data,'base64'));
  }

  await send('Page.navigate',{url:address});
  await wait('document.querySelector("#settings")');
  await wait('document.querySelector("#content").textContent.includes("記録されたセッションはありません")');
  await js('document.querySelector("#settings").click()');
  await wait('document.querySelector("#content").textContent.includes("Authorization Context")');
  assert.equal(await js('document.documentElement.lang'), 'ja');
  assert.equal(await js('document.querySelector("#content").textContent.includes("詳細記録")'), true);
  assert.equal(await js('Array.from(document.querySelectorAll("option")).find(o=>o.value==="scopeoracle-weighted-v1")?.disabled'), true);
  await screenshotSafe('Settings-ja.png','ja');

  await js('document.querySelector("select[aria-label=表示言語]").value="en";document.querySelector("select[aria-label=表示言語]").dispatchEvent(new Event("change"))');
  await wait('document.documentElement.lang==="en"&&document.querySelector("#content").textContent.includes("Authorization Context")');
  assert.equal(await js('document.querySelector("#content").textContent.includes("Mock notification threshold")'),true);
  await screenshotSafe('Settings-en.png','en');

  await js('(()=>{window.confirm=()=>false;const c=document.querySelector("select[aria-label=\\\"Capture mode\\\"]");c.value="detailed";c.dispatchEvent(new Event("change"));})()');
  assert.equal(await js('document.querySelector("select[aria-label=\\\"Capture mode\\\"]").value'), 'metadata');
  await js('(()=>{window.confirm=()=>true;const c=document.querySelector("select[aria-label=\\\"Capture mode\\\"]");c.value="detailed";c.dispatchEvent(new Event("change"));})()');
  await js('document.querySelector("input[type=number]").value="7"');
  await js('Array.from(document.querySelectorAll(".settings-footer-actions button")).find(b=>b.textContent==="Save settings").click()');
  await wait('document.querySelector("#content").textContent.includes("Saved. New sessions will use this setting.")');
  const saved=JSON.parse(fs.readFileSync(path.join(root,'config.json'),'utf8'));
  assert.equal(saved.capture.default_mode,'detailed');assert.equal(saved.storage.retention_days,7);

  await js('(()=>{const t=document.querySelectorAll(".settings-card textarea");t[0].value="Only read source files in this project.";t[1].value="Review the current repository.";Array.from(document.querySelectorAll(".settings-card button")).find(b=>b.textContent==="Save project context").click();})()');
  await wait('Array.from(document.querySelectorAll(".settings-card")).some(card=>card.textContent.includes("Saved. New sessions will use this setting."))');
  await js('Array.from(document.querySelectorAll(".settings-card button")).find(b=>b.textContent==="Create Mock test alert").click()');
  await wait('Array.from(document.querySelectorAll(".settings-card")).some(card=>card.textContent.includes("Mock only · CREATED"))');
  await js('Array.from(document.querySelectorAll(".settings-card button")).find(b=>b.textContent==="Open test alert in Trace").click()');
  await wait('document.querySelector("aside").textContent.includes("Simulated prediction")');
  assert.equal(await js('document.querySelector("aside").textContent.includes("tests notification plumbing")'),true);
  process.stdout.write('Settings browser checks passed: Japanese/English view, disabled quarantined model, detailed-capture consent, settings persistence, project context save, and Mock test-alert focus.\n');
}

main().catch(error=>{process.stderr.write(`phase-7.1-browser: ${error.stack||error.message}\n`);process.exitCode=1;}).finally(async()=>{
  if(chrome&&chrome.exitCode===null){const done=once(chrome,'exit');chrome.kill();await done;}
  if(debuggerProcess&&debuggerProcess.exitCode===null){const done=once(debuggerProcess,'exit');debuggerProcess.kill('SIGINT');await done;}
  fs.rmSync(root,{recursive:true,force:true});
});
