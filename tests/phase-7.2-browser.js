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
const screenshots = path.resolve(process.env.AGENZER_SCREENSHOT_DIR || 'artifacts/screenshots/phase-7.2-browser');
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
  await send('Page.navigate',{url:address});
  await wait('document.querySelector("#settings")');
  await wait('document.querySelector("#content").textContent.includes("記録されたセッションはありません")');
  await js('document.querySelector("#settings").click()');
  await wait('document.querySelector("#content").textContent.includes("予測エンジン")');
  assert.equal(await js('document.querySelectorAll("#content select").length'),3);
  assert.equal(await js('document.querySelectorAll("#content button").length'),1);
  assert.equal(await js('document.querySelector("#content").textContent.includes("認可条件を保存")'),false);
  fs.writeFileSync(path.join(screenshots,'Settings-ja.png'),Buffer.from((await send('Page.captureScreenshot',{format:'png'})).data,'base64'));
  await js('(()=>{const s=document.querySelectorAll("#content select");s[0].value="mock";Array.from(document.querySelectorAll("#content button"))[0].click()})()');
  await wait('document.querySelector("#content").textContent.includes("保存しました")');
  let saved=JSON.parse(fs.readFileSync(path.join(root,'config.json'),'utf8'));
  assert.equal(saved.engine.predictor,'mock');assert.equal(saved.engine.enabled,true);
  assert.equal(saved.prediction.enabled,true);assert.equal(saved.prediction.allow_mock,true);
  assert.equal(saved.capture.default_mode,'metadata');
  assert.equal(saved.controller.interruption_enabled,false);
  await js('(()=>{window.confirm=()=>true;document.querySelector("#content select").value="scopeoracle";document.querySelector("#content button").click()})()');
  await wait('document.querySelector("#content").textContent.includes("保存しました")');
  saved=JSON.parse(fs.readFileSync(path.join(root,'config.json'),'utf8'));
  assert.equal(saved.engine.predictor,'scopeoracle');assert.equal(saved.engine.scopeoracle_model_id,'legacy');
  assert.equal(saved.capture.default_mode,'detailed');
  assert.equal(saved.controller.interruption_enabled,false);
  assert.equal(fs.existsSync(path.join(root,'config.json.detailed-consent')),true);
  await js('(()=>{window.confirm=()=>true;const s=document.querySelectorAll("#content select");s[2].value="on";document.querySelector("#content button").click()})()');
  await wait('document.querySelector("#content").textContent.includes("保存しました")');
  saved=JSON.parse(fs.readFileSync(path.join(root,'config.json'),'utf8'));
  assert.equal(saved.controller.interruption_enabled,true);
  await js('(()=>{const s=document.querySelectorAll("#content select");s[0].value="mock";s[0].dispatchEvent(new Event("change"));if(s[2].value!=="off"||!s[2].disabled)throw Error("Mock must disable automatic interruption")})()');
  await js('document.querySelector("#content button").click()');
  await wait('document.querySelector("#content").textContent.includes("保存しました")');
  saved=JSON.parse(fs.readFileSync(path.join(root,'config.json'),'utf8'));
  assert.equal(saved.controller.interruption_enabled,false);
  await js('document.querySelector("#language").click()');
  await wait('document.documentElement.lang==="en"&&document.querySelector("#content").textContent.includes("Prediction Engine")');
  assert.equal(await js('document.querySelectorAll("#content select").length'),3);
  fs.writeFileSync(path.join(screenshots,'Settings-en.png'),Buffer.from((await send('Page.captureScreenshot',{format:'png'})).data,'base64'));
  await js('document.querySelector("#context").click()');
  await wait('document.querySelectorAll("#content textarea").length===2');
  assert.equal(await js('document.querySelector("#content").textContent.includes("Applies to this project only")'),true);
  process.stdout.write('Phase 8.3 browser checks passed: three Settings fields, consent-gated ScopeOracle interruption, predictor-switch reset, Mock restriction, one Save action, bilingual UI, and separate project context.\n');
}

main().catch(error=>{process.stderr.write(`phase-7.1-browser: ${error.stack||error.message}\n`);process.exitCode=1;}).finally(async()=>{
  if(chrome&&chrome.exitCode===null){const done=once(chrome,'exit');chrome.kill();await done;}
  if(debuggerProcess&&debuggerProcess.exitCode===null){const done=once(debuggerProcess,'exit');debuggerProcess.kill('SIGINT');await done;}
  fs.rmSync(root,{recursive:true,force:true});
});
