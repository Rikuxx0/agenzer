/* Run with local Chrome and permission to bind a loopback port. */
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{spawn}=require('node:child_process');
const {once}=require('node:events'),assert=require('node:assert/strict');
const {makeEvent}=require('../apps/cli/agenzer'),{appendSessionEvent,readSession}=require('../apps/monitor/storage');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'agenzer-browser-'));
const screenshots='artifacts/screenshots/phase-2.2-browser';fs.mkdirSync(screenshots,{recursive:true});
const ids=['11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222'];
function add(j,i){
  const mode=j?'metadata':'detailed',type=['SESSION_STARTED','USER_PROMPT','TOOL_REQUESTED','TOOL_COMPLETED','AGENT_RESPONSE'][Math.min(i,4)];
  const e=makeEvent(ids[j],i+1,type,{},mode);e.correlation.turn_id='turn-fixture';if(i===2||i===3){e.correlation.tool_call_id='call-fixture';e.payload.tool_name='Read';}
  if(!j&&i>0)e.payload.details=i===3?{output:'fixture output'}:{prompt:'<b>Fixture only</b>'};appendSessionEvent(tmp,ids[j],e);
}
ids.forEach((_,j)=>Array.from({length:j?16:10},(_,i)=>add(j,i)));
const originalEvents=ids.map(id=>readSession(tmp,id).events);
const server=spawn(process.execPath,['apps/cli/agenzer.js'],{env:{...process.env,AGENZER_NO_OPEN:'1',AGENZER_DATA_DIR:tmp}});
let chrome;
(async()=>{
  const [line]=await once(server.stdout,'data');const url=line.toString().trim();
  chrome=spawn(process.env.CHROME_BIN||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',['--headless','--disable-background-networking','--disable-extensions','--no-first-run','--remote-debugging-pipe','--user-data-dir='+path.join(tmp,'profile')],{stdio:['ignore','ignore','ignore','pipe','pipe']});
  let serial=0,buffer='',sid;const pending=new Map();
  chrome.stdio[4].setEncoding('utf8').on('data',chunk=>{buffer+=chunk;let pos;while((pos=buffer.indexOf('\0'))>=0){const m=JSON.parse(buffer.slice(0,pos));buffer=buffer.slice(pos+1);if(pending.has(m.id)){pending.get(m.id)(m);pending.delete(m.id);}}});
  async function send(method,params={},sessionId=sid){const id=++serial;const p=new Promise(resolve=>pending.set(id,resolve));chrome.stdio[3].write(JSON.stringify({id,method,params,sessionId})+'\0');const m=await p;if(m.error)throw Error(m.error.message);return m.result;}
  const {targetId}=await send('Target.createTarget',{url:'about:blank'});sid=(await send('Target.attachToTarget',{targetId,flatten:true})).sessionId;
  async function js(expression){const r=await send('Runtime.evaluate',{expression,returnByValue:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.text);return r.result.value;}
  async function wait(expr){for(let i=0;i<120;i++){if(await js(expr))return;await new Promise(r=>setTimeout(r,50));}throw Error(expr);}
  const click=name=>js('Array.from(document.querySelectorAll("button")).find(b=>b.textContent==='+JSON.stringify(name)+').click()');
  const navLabels={Sessions:'セッション一覧',Trace:'実行履歴',Graph:'行動グラフ',Replay:'履歴再生',Compare:'差分解析'};
  const clickNav=name=>js('Array.from(document.querySelectorAll("nav button[data-icon]")).find(b=>b.title==='+JSON.stringify(navLabels[name])+').click()');
  await send('Page.navigate',{url});await wait('document.querySelectorAll("tbody tr").length===2');
  for(const [width,height] of [[1280,800],[1440,900],[1920,1080]]){
    await send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
    for(const page of ['Sessions','Trace','Graph','Replay','Compare']){
      if(page==='Trace'){await click('11111111');await wait('document.querySelector("main small")?.textContent.includes("記録 10 件")');await click('ユーザーからの指示');await wait('!document.querySelector("aside").hidden');assert.equal(await js('document.querySelector("aside pre b")===null'),true);
        const raw=await js('JSON.parse(Array.from(document.querySelectorAll("aside details")).find(d=>d.querySelector("summary")?.textContent==="元のJSONデータ").querySelector("pre").textContent)');assert.equal(raw.event_type,'USER_PROMPT');assert.equal(raw.payload.details.prompt,'<b>Fixture only</b>');}
      else await clickNav(page);
      if(page==='Graph'){
        await wait('document.querySelector("svg rect")');const initial=await js('document.querySelector("svg").getAttribute("viewBox")');
        await click('拡大');assert.notEqual(await js('document.querySelector("svg").getAttribute("viewBox")'),initial);
        const pos=await js('var bounds=document.querySelector("svg").getBoundingClientRect();[bounds.left+12,bounds.bottom-12]');
        for(const [type,x] of [['mousePressed',pos[0]],['mouseMoved',pos[0]+60],['mouseReleased',pos[0]+60]])await send('Input.dispatchMouseEvent',{type,x,y:pos[1],button:'left',buttons:type==='mouseReleased'?0:1,clickCount:1});
        assert.notEqual(await js('document.querySelector("svg").getAttribute("viewBox").split(" ")[0]'),'0');
        await click('全体表示');assert.equal(await js('document.querySelector("svg").getAttribute("viewBox")'),initial);
      }
      if(page==='Trace'){
        await click('閉じる');await wait('document.querySelector("aside").hidden');
        await js('var q=document.querySelector("#tools input[type=search]");q.value="USER_PROMPT";q.dispatchEvent(new Event("input"))');
        await wait('document.querySelector("#content small").textContent.includes("該当 1 件")');
        await js('q.value="";q.dispatchEvent(new Event("input"))');await click('ユーザーからの指示');
      }
      if(page==='Graph'){await js('document.querySelector("svg g").dispatchEvent(new MouseEvent("click"))');await wait('!document.querySelector("aside").hidden');await click('閉じる');}
      if(page==='Replay'){await click('次へ');await wait('document.querySelector("#content small").textContent.includes("2 /")');}
      if(page==='Compare')await wait('document.querySelector("tbody tr")');
      assert.ok(await js('document.documentElement.scrollWidth<=innerWidth'));
      if(width===1440){const {data}=await send('Page.captureScreenshot',{format:'png'});fs.writeFileSync(screenshots+'/'+page+'.png',Buffer.from(data,'base64'));}
    }
  }
  await js('document.querySelector("#settings").click()');
  await js('var language=document.querySelector("select[aria-label=表示言語]");language.value="en";language.dispatchEvent(new Event("change"))');
  await wait('document.documentElement.lang==="en"&&document.querySelector("select[aria-label=Language]")?.value==="en"');
  assert.equal(await js('localStorage.getItem("agenzer.locale")'),'en');assert.equal(await js('Array.from(document.querySelectorAll("nav button")).some(b=>b.textContent==="Sessions")'),true);
  await js('var language=document.querySelector("select[aria-label=Language]");language.value="ja";language.dispatchEvent(new Event("change"))');
  await wait('document.documentElement.lang==="ja"&&document.querySelector("select[aria-label=表示言語]")?.value==="ja"');
  assert.equal(await js('localStorage.getItem("agenzer.locale")'),'ja');
  await clickNav('Sessions');await click('22222222');await wait('document.querySelector("main small")?.textContent.includes("記録 16 件")');
  add(1,16);await wait('document.querySelector("main small")?.textContent.includes("記録 17 件")');
  await js('Array.from(document.querySelectorAll("nav button[data-icon]")).find(b=>b.title==="実行履歴").focus()');
  await send('Input.dispatchKeyEvent',{type:'rawKeyDown',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
  await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
  assert.equal(await js('document.activeElement.title'),'行動グラフ');
  assert.deepEqual(readSession(tmp,ids[0]).events,originalEvents[0]);
  const afterSecond=readSession(tmp,ids[1]).events;assert.equal(afterSecond.length,originalEvents[1].length+1);assert.deepEqual(afterSecond.slice(0,-1),originalEvents[1]);
  console.log('Chrome passed five Japanese workspaces at three viewport sizes, locale switching and persistence, raw event integrity, safe text, replay, graph controls, session switching and live append.');
})().catch(e=>{console.error(e.message);process.exitCode=1;}).finally(async()=>{for(const p of [chrome,server])if(p&&p.exitCode===null){const done=once(p,'exit');p.kill();await done;}fs.rmSync(tmp,{recursive:true,force:true});});
