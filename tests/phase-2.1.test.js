const test=require('node:test');
const assert=require('node:assert/strict');
test('late detailed pages cannot replace metadata after repeated switches',async()=>{
  const {SessionStore}=await import('../apps/debugger/public/session-store.mjs');
  const requests=[];
  const store=new SessionStore((id,after,signal)=>new Promise(resolve=>requests.push({id,signal,resolve})));
  const pending=[];
  for(const id of ['A','B','A','B']){store.switchTo(id);pending.push(store.update());}
  for(const r of requests.reverse()){
    const events=Array.from({length:r.id==='A'?10:16},(_,i)=>({session_id:r.id,sequence_number:i+1,data_capture:{mode:r.id==='A'?'detailed':'metadata'},payload:r.id==='A'?{details:'private'}:{}}));
    r.resolve({session_id:r.id,events});await Promise.resolve();
  }
  await Promise.all(pending);
  assert.equal(store.events.length,16);assert.equal(store.id,'B');
  assert.ok(store.events.every(e=>e.session_id==='B'&&e.data_capture.mode==='metadata'&&!e.payload.details));
  assert.equal(store.selected,null);assert.equal(store.cursor,0);
});
