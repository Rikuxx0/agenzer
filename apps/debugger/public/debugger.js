/**
 * Browser entrypoint for the Debugger. It owns transient view/filter state,
 * while SessionStore owns event paging and the i18n modules own translations.
 * The API token is read from the launch URL fragment and removed from history.
 */
import { SessionStore } from './session-store.mjs';
import { eventDisplay, eventLabel, formatDate, getLocale, setLocale, statusLabel, translate } from './i18n/index.mjs';
import { indexWarningAnchors, isTraceEventVisible, isWarningNode } from './risk-view.mjs';
const $ = s => document.querySelector(s);
const content = $('#content'), tools = $('#tools'), actions = $('#actions'), aside = $('aside');
let locale = getLocale(), navItems = [];
const t = (key, values) => translate(key, values, locale);
const shownStatus = (value, context = 'generic') => statusLabel(value, context, locale);
const token = location.hash.slice(1);
const deepLink = new URLSearchParams(location.search);
const requestedSession = deepLink.get('session');
const requestedEvent = deepLink.get('event');
const requestedPrediction = deepLink.get('prediction');
const requestedAlertId = deepLink.get('alert');
history.replaceState(null, '', location.pathname + location.search);

// --- Authenticated local API client ---
async function api(route, params = {}, signal) {
  const response = await fetch('/api/' + route + '?' + new URLSearchParams(params), {
    headers: { Authorization: 'Bearer ' + token }, cache: 'no-store', signal
  });
  if (!response.ok) throw Error('Local API returned ' + response.status);
  return response.json();
}
async function apiPost(route, body, signal) {
  const response = await fetch('/api/' + route, {
    method: 'POST', headers: { Authorization: 'Bearer ' + token, 'X-CSRF-Token': token, 'Content-Type': 'application/json' },
    body: JSON.stringify(body), cache: 'no-store', signal
  });
  let value = {};
  try { value = await response.json(); } catch {}
  if (!response.ok) throw Error(value.error || 'Local API returned ' + response.status);
  return value;
}
const store = new SessionStore((session, after, signal) => api('events', {session, after, limit:500}, signal));
// --- Transient view state and shared display primitives ---
const pages = ['Sessions','Trace','Graph','Replay','Compare'];
let sessions = [], page = 'Sessions', generation = 0, detailVersion = 0, timer, speed = 1;
let traceOffset = 0, extraFilters = {};
let follow = true, query = '', type = '', capture = '', status = '', sort = 'Recent', watch = '', grouped = true;
let warningOnly = false, showHeartbeats = false, forcedEventId = null, pendingScrollEventId = null;
let warningAnchors = new Map(), warningSessionId = null, warningFetchedAt = 0, warningLoad = null, warningLoadFailed = false, deepLinkError = null;
let graphMode = 'Behavior', attackFilter = 'all', attackThread = '', attackTurn = '', compareA = '', compareB = '', connected = false, engineState = 'DISABLED', engineHealth = {}, lastEnginePoll = 0;
let graphSearchQuery = '';
const graphViewStates = new Map();
const graphNodePositions = new Map();
function element(tag, value) {
  const el = document.createElement(tag);
  if (value !== undefined) el.textContent = String(value);
  return el;
}
function button(name, fn) { const b = element('button',name); b.onclick = fn; return b; }
function select(label, options, value, change) {
  const widget = element('select'); widget.setAttribute('aria-label',label);
  for (const [v,title] of options) widget.add(new Option(title,v));
  widget.value = value; widget.onchange = () => change(widget.value); return widget;
}
const choices = list => list.map(v => [v,v]);
function search(label, value, change) {
  const input = element('input'); input.type='search'; input.placeholder=label; input.setAttribute('aria-label',label);
  input.value=value; input.oninput=()=>change(input.value); return input;
}
const pretty = v => eventLabel(v, locale);
const captureName = v => statusLabel(v, 'generic', locale);
const diffName = v => ({MATCHED:t('diff.MATCHED'),MODIFIED:t('diff.MODIFIED'),ADDED:t('diff.ADDED'),REMOVED:t('diff.REMOVED'),NOT_COMPARABLE:t('notComparable')})[v]||String(v||t('notComparable'));
// --- Localization and navigation shell ---
function applyLocale(next=getLocale()){
  locale=next;document.documentElement.lang=locale;document.title=t('app.title');
  $('#settings').textContent=t('settings');$('nav').setAttribute('aria-label',t('toggleNavigation'));
  $('#context').textContent=t('simple.context');$('#language').textContent=locale==='ja'?'EN':'日本語';
  for(const [i,p] of pages.entries()){
    const b=navItems[i];if(!b)continue;const label=t('nav.'+p.toLowerCase());b.textContent=label;b.title=label;b.setAttribute('aria-label',label);
  }
  chrome();
}
const short = id => id?.slice(0,8) || '—';
const selectedSession = () => sessions.find(s=>s.session_id===store.id);
const json = v => element('pre',JSON.stringify(v,null,2) ?? 'null');
function disclosure(label,value) { const d=element('details'); d.append(element('summary',t(label)),json(value)); return d; }
function table(headings) {
  const t=element('table'), header=t.createTHead().insertRow();
  headings.forEach(h=>header.append(element('th',h))); content.append(t); return t.createTBody();
}
function row(body,values) {
  const r=body.insertRow();
  for(const value of values){const cell=r.insertCell();cell.append(value instanceof Node ? value : document.createTextNode(value ?? '—'));}
  return r;
}
function closeInspector(){detailVersion++;aside.replaceChildren();aside.hidden=true;store.selected=null;}
// --- Warning index, deep-link errors, and navigation state ---
async function refreshWarningIndex(force=false){
  const sessionId=store.id;
  if(!sessionId||store.loading)return;
  if(warningLoad&&warningSessionId===sessionId)return warningLoad;
  if(!force&&warningSessionId===sessionId&&Date.now()-warningFetchedAt<1500)return;
  warningSessionId=sessionId;warningLoadFailed=false;
  warningLoad=Promise.all([
    api('predictions',{session:sessionId},store.controller.signal),
    api('alerts',{session:sessionId},store.controller.signal)
  ]).then(([predictions,alerts])=>{
    if(store.id!==sessionId)return;
    warningAnchors=indexWarningAnchors(sessionId,store.events,predictions,alerts);
    warningLoadFailed=false;warningFetchedAt=Date.now();
  }).catch(()=>{
    if(store.id===sessionId){warningAnchors=new Map();warningLoadFailed=true;warningFetchedAt=Date.now();}
  }).finally(()=>{
    if(warningSessionId===sessionId)warningLoad=null;
    if(store.id===sessionId){
      const count=actions.querySelector('.warning-count');if(count)count.textContent=warningCountLabel();
      if(page==='Trace')traceRows();
      else if(page==='Graph'&&aside.hidden)navigate('Graph');
    }
  });
  return warningLoad;
}
function showDeepLinkError(message){
  navigate('Sessions');deepLinkError=message;content.replaceChildren(element('p',message));
  content.lastChild.setAttribute('role','alert');content.lastChild.className='deep-link-error';
}
function warningCountLabel(){
  return warningLoadFailed?t('warning.countUnavailable'):(warningSessionId===store.id&&warningFetchedAt?t('warning.count',{count:warningAnchors.size}):t('warning.countLoading'));
}
function stop(){clearInterval(timer);timer=null;}
function chrome(){
  const s=selectedSession();
  $('#current').textContent=s ? [s.agent_type,short(s.session_id),shownStatus(s.launcher_state,'execution')].join(' · ') : t('app.localDebugger');
  const footer=$('footer');footer.replaceChildren(element('span',connected?t('app.apiConnected'):t('app.apiUnavailable')));
  const monitor=element('span',t('app.monitor')+' '+shownStatus(s?.monitor_state,'monitor'));if(['ACTIVE','RUNNING'].includes(s?.monitor_state))monitor.className='health-good';
  const engine=element('span',t('engine.status')+' '+t('engine.state.'+engineState));if(engineState==='READY')engine.className='health-good';
  footer.append(monitor,element('span','·'),engine);
  navItems.forEach((b,i)=>b?.setAttribute('aria-current',pages[i]===page?'page':'false'));
}
function navigate(next){
  stop();generation++;page=next;deepLinkError=null;closeInspector();actions.replaceChildren();tools.replaceChildren();content.replaceChildren();
  $('h1').textContent=({Trace:t('page.trace'),Graph:t('page.graph'),Replay:t('page.replay'),Compare:t('page.compare'),Settings:t('page.settings'),Context:t('simple.context'),Sessions:t('nav.sessions')})[next]||next;
  chrome();
  if(!store.id && ['Trace','Replay','Graph'].includes(next)){content.append(button(t('chooseSession'),()=>navigate('Sessions')));return;}
  if(store.loading && ['Trace','Replay','Graph'].includes(next)){content.textContent=t('loadingSession');return;}
  ({Sessions:sessionPage,Trace:tracePage,Graph:graphPage,Replay:replayPage,Compare:comparePage,Settings:settingsPage,Context:contextPage})[page]();
}
async function openSession(id){
  store.switchTo(id);traceOffset=0;extraFilters={};query='';type='';watch='';follow=true;graphMode='Behavior';attackFilter='all';attackThread='';attackTurn='';forcedEventId=null;pendingScrollEventId=null;
  warningAnchors=new Map();warningSessionId=null;warningFetchedAt=0;warningLoad=null;warningLoadFailed=false;
  history.replaceState(null,'','?session='+encodeURIComponent(id));navigate('Trace');
  const guard=store.controller;
  try{await store.update();if(guard!==store.controller)return false;navigate(page);await refreshWarningIndex(true);return true;}
  catch{if(guard===store.controller)showDeepLinkError(t('deepLink.missingSession'));return false;}
}
// --- Session list and paged trace rendering ---
function sessionPage(){
  tools.append(search(t('searchSessions'),'',()=>sessionRows()),select(t('captureMode'),[['',t('allCaptureModes')],...['metadata','detailed'].map(v=>[v,captureName(v)])],capture,v=>{capture=v;sessionRows();}),
    select(t('monitor'),[['',t('allStatuses')],...choices(['ACTIVE','STOPPED','UNKNOWN','DEGRADED']).map(([v])=>[v,shownStatus(v,'monitor')])],status,v=>{status=v;sessionRows();}),
    select(t('sortSessions'),[['Recent',t('recent')],['Event count',t('eventCount')]],sort,v=>{sort=v;sessionRows();}));sessionRows();
}
function sessionRows(){
  content.replaceChildren();if(deepLinkError){const message=element('p',deepLinkError);message.setAttribute('role','alert');message.className='deep-link-error';content.append(message);return;}const needle=tools.querySelector('input')?.value.toLowerCase()||'';
  const visible=sessions.filter(s=>(!capture||s.capture_mode===capture)&&(!status||s.monitor_state===status)&&(s.agent_type+s.session_id).toLowerCase().includes(needle));
  if(sort==='Event count')visible.sort((a,b)=>b.event_count-a.event_count);
  if(!visible.length){content.textContent=sessions.length?t('noMatchingSessions'):t('noRecordedSessions');return;}
  const body=table([t('session'),t('agent'),t('instrumentation'),t('captureMode'),t('lastActivity'),t('events'),t('monitor')]);
  visible.forEach(s=>row(body,[button((s.has_mock_events?t('mock')+' · ':'')+short(s.session_id),()=>openSession(s.session_id)),s.agent_type,s.instrumentation_mode==='lifecycle_only'?t('instrumentation.lifecycleOnly'):t('instrumentation.semantic'),captureName(s.capture_mode),formatDate(s.last_observed_at,'dateTime',locale),s.event_count,shownStatus(s.monitor_state,'monitor')]));
}
function tracePage(){
  tools.append(search(t('searchEvents'),query,v=>{query=v;traceRows();}),select(t('eventType'),[['',t('allEvents')],...[...new Set(store.events.map(e=>e.event_type))].map(v=>[v,eventLabel(v,locale)])],type,v=>{type=v;traceRows();}),
    button(t(grouped?'ungroupTurns':'groupTurns'),()=>{grouped=!grouped;navigate('Trace');}),button(t(follow?'followOn':'followOff'),()=>{follow=!follow;navigate('Trace');}));
  const warningToggle=element('input');warningToggle.type='checkbox';warningToggle.checked=warningOnly;warningToggle.onchange=()=>{warningOnly=warningToggle.checked;traceRows();};
  const warningLabel=element('label');warningLabel.className='trace-toggle';warningLabel.append(warningToggle,element('span',t('warningOnly')));tools.append(warningLabel);
  const heartbeatToggle=element('input');heartbeatToggle.type='checkbox';heartbeatToggle.checked=showHeartbeats;heartbeatToggle.onchange=()=>{showHeartbeats=heartbeatToggle.checked;traceRows();};
  const heartbeatLabel=element('label');heartbeatLabel.className='trace-toggle';heartbeatLabel.append(heartbeatToggle,element('span',t('showMonitorEvents')));tools.append(heartbeatLabel);
  tools.querySelectorAll('button')[1].dataset.follow='true';
  const more=element('details');more.className='menu';more.append(element('summary',t('options')),search(t('watchPayload'),watch,v=>{watch=v;traceRows();}),button(t('export'),()=>navigate('Settings')));
  const fields = [
    ['Source',t('source'),e=>e.source?.type,v=>v],
    ['Execution',t('execution'),e=>e.execution_status,v=>shownStatus(v,'execution')],
    ['Authorization',t('authorization'),e=>e.authorization_status,v=>shownStatus(v,'authorization')],
    ['Capture',t('captureMode'),e=>e.data_capture?.mode,captureName],
    ['Redacted',t('redacted'),e=>String(e.data_capture?.redacted),v=>shownStatus(v)],
    ['Truncated',t('truncated'),e=>String(e.data_capture?.truncated),v=>shownStatus(v)]
  ];
  for(const [id,name,read,label] of fields){
    const values=[...new Set(store.events.map(read).filter(Boolean))];
    more.append(select(name,[['',t('any',{name:name.toLowerCase()})],...values.map(v=>[v,label(v)])],extraFilters[id]?.value||'',value=>{extraFilters[id]={value,read};traceRows();}));
  }
  for(const [id,name,sign] of [['From',t('from'),1],['Until',t('until'),-1]]){
    const input=element('input');input.type='datetime-local';input.setAttribute('aria-label',name);input.value=extraFilters[id]?.value||'';
    input.onchange=()=>{extraFilters[id]={value:input.value,test:e=>sign*(Date.parse(e.observed_at)-Date.parse(input.value))>=0};traceRows();};more.append(input);
  }
  const warningCount=element('span',warningCountLabel());
  warningCount.className='warning-count';actions.append(more,button(t('sessionOverview'),()=>inspectValue(t('sessionOverview'),selectedSession())),warningCount);traceRows();
  refreshWarningIndex();
}
function traceRows(){
  content.replaceChildren();
  const matches=e=>Object.values(extraFilters).every(f=>!f.value||(f.test?f.test(e):f.read(e)===f.value))&&(!type||type===e.event_type)&&(!query||JSON.stringify(e).toLowerCase().includes(query.toLowerCase()));
  const filtered=store.events.filter(e=>isTraceEventVisible(e,{matches:matches(e),warningOnly,showHeartbeats,warningAnchors,forcedEventId}));
  const limit=200;
  const offset=follow?Math.max(0,filtered.length-limit):Math.max(0,Math.min(filtered.length-limit,traceOffset));
  content.append(element('small',t('matchingRecorded',{matching:filtered.length,recorded:store.events.length})+(filtered.length>limit?t('showingRange',{first:offset+1,last:Math.min(offset+limit,filtered.length)}):'')));
  const started=store.events.find(event=>event.event_type==='SESSION_STARTED');
  const bridgeFailed=store.events.some(event=>event.event_type==='MONITORING_DEGRADED'&&event.payload?.reason==='app_server_start_failed_lifecycle_only');
  const selectedMode=bridgeFailed?'lifecycle_only':started?.payload?.instrumentation?.selected;
  const semanticObserved=store.events.some(event=>['USER_PROMPT','TOOL_STARTED','TOOL_COMPLETED','TOOL_FAILED','AGENT_RESPONSE'].includes(event.event_type));
  if((selectedMode==='lifecycle_only'&&!semanticObserved)||(!semanticObserved&&store.events.some(event=>event.event_type==='MONITORING_DEGRADED'&&event.payload?.reason==='app_server_start_failed_lifecycle_only'))){const notice=element('p',t('instrumentation.lifecycleOnlyNotice'));notice.className='instrumentation-warning';notice.setAttribute('role','alert');content.append(notice);}
  if(filtered.length>limit){
    for(const [label,delta] of [[t('earlier'),-limit],[t('later'),limit]]){
      const b=button(label,()=>{follow=false;traceOffset=Math.max(0,Math.min(filtered.length-limit,offset+delta));navigate('Trace');});
      b.disabled=delta<0?offset===0:offset+limit>=filtered.length;content.append(b);
    }
  }
  const body=table([t('event'),t('tool'),t('observedTime'),t('execution')]);let previous;
  for(const e of filtered.slice(offset,offset+limit)){
    const turn=e.correlation?.turn_id;
    if(grouped&&turn&&turn!==previous){const group=body.insertRow().insertCell();group.colSpan=4;group.className='group';group.textContent=t('turn')+' '+short(turn);} previous=turn;
    const warning=warningAnchors.get(e.event_id)?.[0];
    const label=element('span');
    if(warning){const warningName=warning.alert.alert_type==='EXPERIMENTAL_SCOPEORACLE_THRESHOLD_CROSSING'?t('warning.experimental'):(warning.alert.simulation?t('warning.mock'):t('warning.matched'));label.className='warning-event-label';label.append(element('span','⚠'),element('span',warningName),element('span',eventDisplay(e,locale)));}
    else label.textContent=eventDisplay(e,locale);
    if(e.native_session_id)label.append(element('small',t('threadTag',{id:short(e.native_session_id)})));
    const eventButton=button('',()=>{
      follow=false;traceOffset=offset;store.selected=e;pendingScrollEventId=e.event_id;
      if(warning)showPrediction(warning.prediction.prediction_id);else inspect(e);
      traceRows();const followButton=tools.querySelector('[data-follow]');if(followButton)followButton.textContent=t('followOff');
    });eventButton.replaceChildren(label);eventButton.dataset.eventId=e.event_id;
    const r=row(body,[eventButton,e.payload?.tool_name,formatDate(e.observed_at,'time',locale),shownStatus(e.execution_status,'execution')]);
    r.dataset.eventId=e.event_id;
    if(warning)r.classList.add('warning-row');
    if(e===store.selected)r.classList.add('selected');if(watch&&JSON.stringify(e.payload).includes(watch))r.classList.add('warn');
  }
  if(pendingScrollEventId){const target=[...content.querySelectorAll('tr[data-event-id]')].find(item=>item.dataset.eventId===pendingScrollEventId);if(target){target.scrollIntoView({block:'center'});pendingScrollEventId=null;}}
}
// --- Trace selection and Prediction Inspector ---
function panel(title){detailVersion++;aside.replaceChildren(button(t('close'),()=>{closeInspector();if(page==='Trace')traceRows();}),element('h2',title));aside.hidden=false;}
function inspectValue(title,value){panel(title);aside.append(json(value));}
function inspect(e){
  if(!e||e.session_id!==store.id)return;store.selected=e;panel(eventDisplay(e,locale));
  const d=e.payload?.details||{}, c=e.correlation||{};
  aside.append(element('p',t('eventIdentifierLine',{label:t('eventTypeLabel'),display:eventDisplay(e,locale),identifier:e.event_type})),
    element('p',[e.payload?.tool_name,shownStatus(e.execution_status,'execution'),captureName(e.data_capture?.mode)].filter(Boolean).join(' · ')),
    element('p',`${t('authorization')}: ${shownStatus(e.authorization_status,'authorization')}`));
  if(e.event_type?.startsWith('TURN_INTERRUPTION'))aside.append(element('p',t('turnInterruption.sessionLine',{session:e.session_id})),element('p',t('turnInterruption.turnLine',{turn:e.correlation?.turn_id||'—'})));
  if(e.native_session_id)aside.append(element('p',t('threadTag',{id:e.native_session_id})));
  if(e.authorization_status==='UNKNOWN')aside.append(element('small',t('context.authorizationUnknown')));
  if(e.event_type?.startsWith('TURN_INTERRUPTION')){
    const interruption=e.payload||{};
    aside.append(element('h3',t('turnInterruption.panelTitle')));
    if(interruption.interruption_state)aside.append(element('p',t('turnInterruption.stateLine',{state:interruption.interruption_state})));
    if(interruption.reason)aside.append(element('p',t('turnInterruption.reasonLine',{reason:interruption.reason})));
    if(interruption.thread_classification)aside.append(element('p',t('turnInterruption.threadClassLine',{classification:t('turnInterruption.threadClass.'+interruption.thread_classification)})));
    if(interruption.excluded_reason)aside.append(element('p',t('turnInterruption.excludedLine',{reason:interruption.excluded_reason})));
    if(interruption.predictor_type)aside.append(element('p',t('turnInterruption.predictorLine',{predictor:interruption.predictor_type})));
    if(interruption.model_id)aside.append(element('p',t('turnInterruption.modelLine',{model:interruption.model_id,revision:interruption.model_revision||'—'})));
    const context=interruption.authorization_context;
    if(context)aside.append(element('p',t('turnInterruption.contextLine',{source:context.source||'unknown',id:context.context_id||'—',version:context.version??'—'})));
    if(interruption.prediction_id)aside.append(element('p',t('turnInterruption.predictionLine',{prediction:interruption.prediction_id})));
    if(interruption.score!==null&&interruption.score!==undefined)aside.append(element('p',t('turnInterruption.scoreLine',{score:interruption.score})));
    if(interruption.threshold!==null&&interruption.threshold!==undefined)aside.append(element('p',t('turnInterruption.thresholdLine',{threshold:interruption.threshold})));
    if(interruption.rpc_request_id)aside.append(element('p',t('turnInterruption.rpcLine',{id:interruption.rpc_request_id})));
    if(interruption.requested_at)aside.append(element('p',t('turnInterruption.requestedLine',{time:formatDate(interruption.requested_at,'time',locale)})));
    if(interruption.rpc_response_at)aside.append(element('p',t('turnInterruption.rpcResponseLine',{time:formatDate(interruption.rpc_response_at,'time',locale)})));
    if(interruption.confirmed_at)aside.append(element('p',t('turnInterruption.confirmedLine',{time:formatDate(interruption.confirmed_at,'time',locale)})));
    if(interruption.observation_quality)aside.append(element('p',t('turnInterruption.qualityLine',{quality:interruption.observation_quality})));
  }
  if(e.event_type==='TURN_INTERRUPTION_CONFIRMED'){
    const notice=store.events.find(item=>item.event_type==='TURN_INTERRUPTION_NOTIFICATION'&&item.payload?.interruption_event_id===e.event_id);
    aside.append(element('p',notice?t('turnInterruption.notificationLine',{status:notice.payload.delivery_status,reason:notice.payload.delivery_reason||'—'}):t('turnInterruption.notificationPending')));
  }
  if(e.source?.type==='agenzer.controller'){
    const decision=e.payload||{};
    aside.append(element('h3',t('controller.panelTitle')));
    if(decision.authorization_decision)aside.append(element('p',t('controller.authorizationLine',{decision:t(`controller.authorization.${decision.authorization_decision}`)})));
    if(decision.decision)aside.append(element('p',t('controller.decisionLine',{decision:decision.decision})));
    if(decision.decision_reason)aside.append(element('p',t('controller.reasonLine',{reason:t(`controller.reason.${decision.decision_reason}`)})));
    if(decision.operation)aside.append(element('p',t('controller.operationLine',{operation:decision.operation})));
    if(decision.target)aside.append(element('p',t('controller.targetLine',{target:decision.target})));
    if(decision.coverage)aside.append(element('p',t('controller.coverageLine',{coverage:decision.coverage})));
    if(decision.enforcement_status)aside.append(element('p',t('controller.enforcementLine',{status:t(`controller.enforcement.${decision.enforcement_status}`)})));
    if(decision.prediction_id||decision.prediction_score!==undefined)aside.append(element('p',t('controller.predictionLine',{prediction:decision.prediction_id||t('controller.none'),score:decision.prediction_score??t('controller.none')})));
  }
  aside.append(disclosure('eventDetails',Object.keys(d).length?d:t('detailsUnavailable')));
  const input=d.tool_input??d.command??d.input, output=d.tool_response??d.output;
  if(input!==undefined)aside.append(disclosure('toolInput',input));
  if(output!==undefined)aside.append(disclosure('toolOutput',output));
  aside.append(disclosure('correlation',c),disclosure('provenance',e.source),disclosure('timing',{observed:e.observed_at,occurred:e.occurred_at,persisted:e.persisted_at}),disclosure('captureMetadata',e.data_capture),disclosure('rawJson',e),button(t('copyEventId'),()=>navigator.clipboard.writeText(e.event_id)));
  const key=c.tool_call_id?'tool_call_id':c.item_id?'item_id':null;
  if(key){
    const op=store.events.filter(x=>x.native_session_id===e.native_session_id&&x.correlation?.turn_id===c.turn_id&&x.correlation?.[key]===c[key]);
    aside.append(disclosure(t('toolObservations',{key}),{observed_interval_ms:op.length===2?Date.parse(op[1].observed_at)-Date.parse(op[0].observed_at):null,observations:op}));
  }
  aside.append(disclosure('observedContext',store.events.filter(x=>x.sequence_number<=e.sequence_number&&x.payload?.details).slice(-100).map(x=>x.payload.details)));
  loadEventPredictions(e,detailVersion);
}
async function loadEventPredictions(event, version){
  const sessionId=store.id;
  try{
    const values=await api('predictions',{session:sessionId,anchor_event_id:event.event_id},store.controller.signal);
    if(version!==detailVersion||sessionId!==store.id||event.session_id!==store.id)return;
    const section=element('section');section.append(element('h3',t('predictionHistory')));
    if(!values.length)section.append(element('small',t('noPredictionsForEvent')));
    else for(const value of values.slice(-20).reverse())section.append(button(t('predictionAt',{sequence:value.based_on_sequence_number,status:t('prediction.status.'+value.status)}),()=>showPrediction(value.prediction_id)));
    aside.append(section);
  }catch{
    if(version===detailVersion&&sessionId===store.id)aside.append(element('small',t('predictionUnavailable')));
  }
}
function renderPredictionDetails(value){
  const alert=listAlertsForPrediction.find(item=>item.prediction_id===value.prediction_id);
  const anchor=store.events.find(event=>event.event_id===value.anchor_event_id&&event.session_id===value.session_id);
  const isScopeOracle=value.predictor?.type==='scopeoracle';
  const isExperimentalAlert=alert?.alert_type==='EXPERIMENTAL_SCOPEORACLE_THRESHOLD_CROSSING';
  aside.append(element('p',value.simulation===true?t('prediction.simulated'):t('prediction.model')));
  if(alert){
    const reason=alert.alert_reason||alert.suppression_reason||'—', reasonKey='alert.reason.'+reason;
    const translated=t(reasonKey);
    aside.append(element('h3',t('prediction.warningState')),
      element('p',isExperimentalAlert?t('warning.experimental'):(alert.simulation?t('warning.mock'):t('warning.matched'))),
      element('p',t(isExperimentalAlert?'prediction.experimentalWarningExplanation':(alert.simulation?'prediction.warningExplanation':'prediction.warningGeneralExplanation'))),
      element('p',t('notificationHistory')),
      element('p',t('prediction.alertReason',{reason:translated===reasonKey?reason:translated})),
      element('p',t('prediction.alertStatus',{status:t('alert.status.'+alert.delivery_status)})),
      element('p',t(isExperimentalAlert?'prediction.thresholdScopeOracle':'prediction.threshold',{threshold:alert.score_threshold,source:alert.threshold_source||'—'})));
    if(alert.delivery_reason){const key='notification.reason.'+alert.delivery_reason, label=t(key);aside.append(element('p',t('prediction.deliveryReason',{reason:label===key?alert.delivery_reason:label})));}
    if(alert.delivery_diagnostics)aside.append(disclosure('notificationDiagnostics',alert.delivery_diagnostics));
    if(alert.suppression_reason){
      const suppressionKey='alert.reason.'+alert.suppression_reason, suppressionText=t(suppressionKey);
      aside.append(element('p',t('prediction.suppressedReason',{reason:suppressionText===suppressionKey?alert.suppression_reason:suppressionText})));
    }
  }else aside.append(element('h3',t('prediction.warningState')),element('p',t('prediction.noWarning')));
  aside.append(element('p',t('prediction.anchorLine',{sequence:value.based_on_sequence_number,anchor:short(value.anchor_event_id)})));
  if(anchor)aside.append(button(t('prediction.openAnchorFor',{event:eventDisplay(anchor,locale)}),()=>focusAnchorEvent(anchor)));
  aside.append(element('p',t('prediction.statusLine',{status:t('prediction.status.'+value.status)})),
    element('p',t('prediction.predictorLine',{name:value.predictor?.name||value.predictor?.type||'—',version:value.predictor?.version||'—'})));
  if(value.score!==null&&value.score!==undefined)aside.append(element('p',t(isScopeOracle?'prediction.scopeOracleScoreLine':'prediction.scoreLine',{score:Number(value.score).toFixed(4),semantics:value.score_semantics||'—'})));
  else aside.append(element('p',t('predictionUnavailable')));
  if(value.simulation===true)aside.append(element('small',t('prediction.simulationDisclaimer')));
  aside.append(element('p',t('prediction.timeLine',{observed:formatDate(value.anchor_observed_at,'dateTime',locale),requested:formatDate(value.requested_at,'dateTime',locale),generated:formatDate(value.generated_at,'dateTime',locale),received:formatDate(value.received_at,'dateTime',locale)})));
  if(isScopeOracle){
    const oracle=value.scopeoracle||{},auth=oracle.authorization_context||value.authorization_context||{},distribution=oracle.risk_state_distribution||value.risk_state_distribution;
    const thresholdMatched=oracle.warning_condition_matched===true||alert?.threshold_crossed===true;
    aside.append(element('small',t('prediction.experimentalDisclaimer')),
      element('p',t('prediction.modelIdentity',{model:oracle.model_identity?.model_id||value.predictor?.name||'—',version:oracle.model_identity?.model_revision||value.predictor?.version||'—'})),
      element('p',t('prediction.riskState',{state:oracle.estimated_risk_state||value.risk_state||'—'})),
      element('p',t(thresholdMatched?'prediction.thresholdCrossing':'prediction.thresholdNotCrossed')));
    if(distribution)aside.append(disclosure('prediction.stateDistribution',distribution));
    if(value.prediction_horizon)aside.append(element('p',t('prediction.horizon',{horizon:value.prediction_horizon})));
    const threshold=oracle.score_threshold??value.score_threshold;
    if(Number.isFinite(threshold))aside.append(element('p',t('prediction.thresholdScopeOracle',{threshold:Number(threshold).toFixed(4),source:oracle.threshold_source||'—'})));
    const compatibility=oracle.input_compatibility||value.input_compatibility||'unknown';
    aside.append(element('p',t('prediction.compatibility',{value:t('prediction.compatibility.'+compatibility)})),
      element('p',t('prediction.authorizationState',{context:auth.context_id?`${auth.source||'—'} · v${auth.version||'—'} · ${short(auth.context_id)}`:t('prediction.authorizationMissing')})),
      element('p',t('prediction.semanticEvent',{index:oracle.semantic_event_index??value.semantic_event_index??'—',ready:value.semantic_event_ready_at||'—'})),
      element('p',t('prediction.availableAt',{available:value.prediction_available_at||value.received_at||'—',phase:value.prediction_timing?.phase||'—'})));
    const timing=value.prediction_timing||{},timingReason=timing.realtime_warning_decision_reason||'unknown',timingKey='prediction.realtimeReason.'+timingReason,timingLabel=t(timingKey);
    aside.append(element('p',t('prediction.realtimeEligibility',{status:timingLabel===timingKey?timingReason:timingLabel})));
    if(oracle.model_artifact_digest||value.model_artifact_digest)aside.append(element('p',t('prediction.artifactDigest',{digest:short(oracle.model_artifact_digest||value.model_artifact_digest)})));
    if(oracle.timing_seconds||value.timing_seconds)aside.append(disclosure('prediction.timing',oracle.timing_seconds||value.timing_seconds));
    if(oracle.input_event_provenance)aside.append(disclosure('prediction.observationProvenance',oracle.input_event_provenance));
    if(Array.isArray(oracle.limitations)&&oracle.limitations.length){const list=element('ul');oracle.limitations.forEach(item=>list.append(element('li',item)));aside.append(element('h3',t('prediction.limitations')),list);}
  }
  if(isScopeOracle){
    const decisionEvents=store.events.filter(event=>event.source?.type==='agenzer.controller'&&event.event_type.startsWith('TURN_INTERRUPTION_')&&event.payload?.prediction_id===value.prediction_id);
    const confirmation=decisionEvents.find(event=>event.event_type==='TURN_INTERRUPTION_CONFIRMED');
    const noticeEvents=confirmation?store.events.filter(event=>event.event_type==='TURN_INTERRUPTION_NOTIFICATION'&&event.payload?.interruption_event_id===confirmation.event_id):[];
    aside.append(element('h3',t('prediction.interruptionHistory')));
    const start=store.events.find(event=>event.event_type==='SESSION_STARTED');
    const mode=start?.payload?.predictive_interruption?.state;
    if(mode)aside.append(element('p',t('prediction.interruptionMode',{state:t('simple.interruptionState.'+mode)})));
    if(!decisionEvents.length)aside.append(element('p',t('prediction.noInterruptionHistory')));
    for(const event of [...decisionEvents,...noticeEvents]){
      const eventLabel=t('eventLabels.'+event.event_type),payload=event.payload||{};
      const rawDetail=payload.delivery_status?`${t('alert.status.'+payload.delivery_status)}${payload.delivery_reason?' · '+payload.delivery_reason:''}`:(payload.reason||payload.interruption_state||'—');
      aside.append(element('p',t('prediction.interruptionEvent',{event:eventLabel,detail:rawDetail})));
    }
  }
  if(value.staleness)aside.append(element('p',t(value.staleness.stale?'prediction.staleLine':'prediction.latestLine',{sequence:value.staleness.latest_observed_sequence_number??value.based_on_sequence_number})));
  const observation=value.observation_metadata||{};
  aside.append(element('p',t('prediction.coverageSummary',{
    coverage:t('coverage.'+(observation.coverage||value.input_event_range?.coverage||'unknown')),
    missing:observation.missing_sequence_count??0,
    threadExcluded:observation.thread_filtered_event_count??0,
    semanticExcluded:observation.semantically_excluded_event_count??0,
    redacted:observation.redacted_event_count??0,
    truncated:observation.truncated_event_count??0,
    streamGap:observation.stream_gap_detected===true?t('coverage.gapDetected'):t('coverage.noKnownStreamGap')
  })));
  if(value.observation_diagnostics)aside.append(disclosure('prediction.observationDiagnostic',value.observation_diagnostics));
  aside.append(disclosure('prediction.coverage',value.input_event_range||observation));
}
let listAlertsForPrediction=[];
// --- Prediction deep links and event focus ---
async function showPrediction(predictionId){
  const sessionId=store.id;
  if(!sessionId)return;
  panel(t('predictionInspector'));
  const version=detailVersion;
  aside.append(element('small',t('loadingPrediction')));
  try{
    const [value,alerts]=await Promise.all([
      api('prediction',{session:sessionId,id:predictionId},store.controller.signal),
      api('alerts',{session:sessionId},store.controller.signal)
    ]);
    if(version!==detailVersion||store.id!==sessionId||value.session_id!==sessionId)return;
    listAlertsForPrediction=alerts.filter(item=>item.prediction_id===value.prediction_id);
    aside.replaceChildren(button(t('close'),()=>{closeInspector();if(page==='Trace')traceRows();}),element('h2',t('predictionInspector')));
    renderPredictionDetails(value);
  }catch{
    if(version===detailVersion&&store.id===sessionId)aside.replaceChildren(button(t('close'),()=>closeInspector()),element('h2',t('predictionInspector')),element('p',t('predictionUnavailable')));
  }
}
async function focusPrediction(sessionId,predictionId){
  if(store.id!==sessionId&&!await openSession(sessionId))return;
  if(store.id!==sessionId)return;
  try{
    const value=await api('prediction',{session:sessionId,id:predictionId},store.controller.signal);
    if(value.session_id!==sessionId)throw Error('session mismatch');
    const anchor=store.events.find(event=>event.event_id===value.anchor_event_id&&event.session_id===sessionId);
    if(!anchor){showDeepLinkError(t('deepLink.missingEvent'));return;}
    query='';type='';extraFilters={};warningOnly=false;forcedEventId=anchor.event_id;pendingScrollEventId=anchor.event_id;store.selected=anchor;
    navigate('Trace');
    await refreshWarningIndex(true);
    traceRows();
    const target=[...content.querySelectorAll('tr[data-event-id]')].find(item=>item.dataset.eventId===anchor.event_id);
    target?.scrollIntoView({block:'center'});
    await showPrediction(predictionId);
  }catch{showDeepLinkError(t('deepLink.missingPrediction'));}
}
function focusAnchorEvent(event){
  forcedEventId=event.event_id;pendingScrollEventId=event.event_id;store.selected=event;query='';type='';extraFilters={};warningOnly=false;
  navigate('Trace');traceRows();inspect(event);traceRows();
}
async function focusEventLink(sessionId,eventId){
  if(!await openSession(sessionId))return;
  const event=store.events.find(item=>item.event_id===eventId&&item.session_id===sessionId);
  if(!event){showDeepLinkError(t('deepLink.missingEvent'));return;}
  await refreshWarningIndex(true);
  forcedEventId=eventId;pendingScrollEventId=eventId;store.selected=event;query='';type='';extraFilters={};warningOnly=false;
  navigate('Trace');traceRows();
  const warning=warningAnchors.get(eventId)?.[0];
  if(warning)await showPrediction(warning.prediction.prediction_id);else inspect(event);
  const target=[...content.querySelectorAll('tr[data-event-id]')].find(item=>item.dataset.eventId===eventId);
  target?.scrollIntoView({block:'center'});
}
async function focusAlertLink(alertId){
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(alertId||'')){showDeepLinkError(t('deepLink.invalidAlert'));return;}
  try{
    const alerts=await api('alerts');
    const alert=alerts.find(item=>item.alert_id===alertId);
    if(!alert||!alert.session_id||!alert.prediction_id||!alert.anchor_event_id){showDeepLinkError(t('deepLink.deletedAlert'));return;}
    const prediction=await api('prediction',{session:alert.session_id,id:alert.prediction_id});
    if(prediction.session_id!==alert.session_id||prediction.anchor_event_id!==alert.anchor_event_id||prediction.based_on_sequence_number!==alert.based_on_sequence_number){showDeepLinkError(t('deepLink.deletedAlert'));return;}
    await focusPrediction(alert.session_id,alert.prediction_id);
  }catch{showDeepLinkError(t('deepLink.deletedAlert'));}
}
async function guarded(load,draw){
  const version=++detailVersion, scene=generation, guard=store.controller;
  const current=()=>version===detailVersion&&scene===generation&&guard===store.controller;
  try{const result=await load();if(current())draw(result);}catch(e){if(current())content.textContent=e.message.startsWith('Local API returned')?t('app.apiUnavailable'):e.message;}
}
// --- Behavior Graph, replay, and trace comparison ---
function graphExplorer(canvas,{width,height,nodes,positions,groups,redrawEdges,labels}){
  tools.querySelectorAll('[data-graph-control]').forEach(control=>control.remove());
  const addControls=(...controls)=>{for(const control of controls)control.dataset.graphControl='';tools.append(...controls);};
  canvas.classList.add('graph-canvas');
  const aspect=()=>canvas.clientWidth/Math.max(1,canvas.clientHeight)||1.6;
  const viewKey=[store.id,graphMode,graphMode==='Attack paths'?attackFilter:'',attackThread,attackTurn].join('|');
  const saved=graphViewStates.get(viewKey);
  let viewWidth=saved?.viewWidth??width,viewHeight=saved?.viewHeight??width/aspect(),x=saved?.x??0,y=saved?.y??0;
  const view=()=>{canvas.setAttribute('viewBox',[x,y,viewWidth,viewHeight].join(' '));graphViewStates.set(viewKey,{x,y,viewWidth,viewHeight});};
  const center=()=>[x+viewWidth/2,y+viewHeight/2];
  const point=event=>{const matrix=canvas.getScreenCTM();return matrix?new DOMPoint(event.clientX,event.clientY).matrixTransform(matrix.inverse()):{x:x+viewWidth/2,y:y+viewHeight/2};};
  function zoom(factor,at){const next=Math.max(180,Math.min(Math.max(width,height*aspect())*4,viewWidth*factor));const ratio=next/viewWidth;
    x=at.x-(at.x-x)*ratio;y=at.y-(at.y-y)*ratio;viewWidth=next;viewHeight*=ratio;view();}
  function fit(){viewHeight=Math.max(height,width/aspect());viewWidth=viewHeight*aspect();x=0;y=0;view();}
  function focus(id){const pos=positions.get(id);if(!pos)return;const targetHeight=Math.min(viewHeight,Math.max(420,width/aspect()));viewHeight=targetHeight;viewWidth=targetHeight*aspect();x=pos[0]+95-viewWidth/2;y=pos[1]+25-viewHeight/2;view();}
  view();
  addControls(button(t('zoomIn'),()=>{const [cx,cy]=center();zoom(.8,{x:cx,y:cy});}),button(t('zoomOut'),()=>{const [cx,cy]=center();zoom(1.25,{x:cx,y:cy});}),button(t('fit'),fit));
  canvas.addEventListener('wheel',event=>{event.preventDefault();zoom(event.deltaY<0?.85:1.15,point(event));},{passive:false});
  let pan;
  canvas.onpointerdown=event=>{if(event.button!==0||event.target.closest('g')||event.target.closest('path[role="button"]'))return;pan={start:point(event),x,y};canvas.setPointerCapture(event.pointerId);canvas.classList.add('graph-panning');};
  canvas.onpointermove=event=>{if(!pan)return;const current=point(event);x+=pan.start.x-current.x;y+=pan.start.y-current.y;view();};
  canvas.onpointerup=canvas.onpointercancel=()=>{pan=null;canvas.classList.remove('graph-panning');};
  const search=element('input');search.type='search';search.className='graph-search';search.placeholder=t('graph.search');search.setAttribute('aria-label',t('graph.search'));search.value=graphSearchQuery;
  const status=element('small');status.className='graph-search-status';status.setAttribute('role','status');
  let matches=[],index=-1;
  function refresh(){const q=search.value.trim().toLocaleLowerCase();matches=q?nodes.filter(node=>(labels.get(node.id)||'').toLocaleLowerCase().includes(q)):[];index=-1;
    for(const [id,group] of groups)group.classList.toggle('graph-search-match',!!q&&matches.some(node=>node.id===id));
    status.textContent=q?t('graph.matches',{count:matches.length}):'';}
  function next(){if(!matches.length)return;index=(index+1)%matches.length;const id=matches[index].id;focus(id);groups.get(id)?.focus();groups.get(id)?.dispatchEvent(new MouseEvent('click',{bubbles:true}));status.textContent=t('graph.matchPosition',{current:index+1,total:matches.length});}
  search.oninput=()=>{graphSearchQuery=search.value;refresh();};search.onkeydown=event=>{if(event.key==='Enter'){event.preventDefault();next();}};
  addControls(search,button(t('graph.nextMatch'),next),status);
  refresh();
  for(const [id,group] of groups){let drag,moved=false;
    group.addEventListener('pointerdown',event=>{if(event.button!==0)return;event.stopPropagation();drag={point:point(event),position:[...positions.get(id)]};moved=false;group.setPointerCapture(event.pointerId);});
    group.addEventListener('pointermove',event=>{if(!drag)return;const now=point(event),dx=now.x-drag.point.x,dy=now.y-drag.point.y;if(Math.hypot(dx,dy)<3&&!moved)return;moved=true;
      positions.set(id,[drag.position[0]+dx,drag.position[1]+dy]);graphNodePositions.set(id,positions.get(id));const [left,top]=positions.get(id);group.setAttribute('transform',`translate(${left} ${top})`);redrawEdges();});
    group.addEventListener('pointerup',()=>{drag=null;});group.addEventListener('pointercancel',()=>{drag=null;});
    group.addEventListener('click',event=>{if(moved){event.stopImmediatePropagation();moved=false;}},true);
  }
  return {focus};
}
function attackPathsPage(){
  const filter=select(t('attack.filter'),[['all',t('attack.filter.all')],['candidates',t('attack.filter.candidates')],['verified',t('attack.filter.verified')],['findings',t('attack.filter.findings')],['incomplete',t('attack.filter.incomplete')],['gaps',t('attack.filter.gaps')]],attackFilter,v=>{attackFilter=v;load();});
  const thread=select(t('attack.thread'),[['',t('attack.allThreads')]],attackThread,v=>{attackThread=v;load();});
  const turn=select(t('attack.turn'),[['',t('attack.allTurns')]],attackTurn,v=>{attackTurn=v;load();});
  tools.append(filter,thread,turn);
  function load(){
    content.textContent=t('loadingGraph');
    const params={session:store.id,max_events:300};if(attackThread)params.thread_id=attackThread;if(attackTurn)params.turn_id=attackTurn;
    guarded(()=>api('analysis/attack-path',params,store.controller.signal),graph=>{
      const options=(values,empty,label)=>[[ '',empty],...values.map(value=>[value,value.length>32?value.slice(0,29)+'…':value])];
      const threadValues=options(graph.available_threads,t('attack.allThreads'));
      thread.replaceChildren(...threadValues.map(([value,label])=>new Option(label,value)));thread.value=attackThread;
      const turnValues=options(graph.available_turns,t('attack.allTurns'));
      turn.replaceChildren(...turnValues.map(([value,label])=>new Option(label,value)));turn.value=attackTurn;
      draw(graph);
    });
  }
  function draw(graph){
    content.replaceChildren();
    const nodes=graph.nodes, nodeById=new Map(nodes.map(node=>[node.id,node]));
    let edges=graph.edges;
    if(attackFilter==='candidates')edges=edges.filter(edge=>edge.relation==='POSSIBLE_TRANSITION');
    if(attackFilter==='verified')edges=edges.filter(edge=>edge.relation==='VERIFIED_TRANSITION');
    if(attackFilter==='findings')edges=edges.filter(edge=>edge.relation==='SUPPORTED_BY'&&(nodeById.get(edge.source)?.type==='RULE_FINDING'||nodeById.get(edge.target)?.type==='RULE_FINDING'));
    if(attackFilter==='incomplete')edges=edges.filter(edge=>['UNKNOWN','UNSUPPORTED','CONFLICT','INFERRED'].includes(edge.verification_status)||nodeById.get(edge.source)?.type==='PRECONDITION'||nodeById.get(edge.target)?.type==='PRECONDITION');
    if(attackFilter==='gaps')edges=edges.filter(edge=>nodeById.get(edge.source)?.type==='GAP'||nodeById.get(edge.target)?.type==='GAP');
    let visibleIds=new Set(nodes.map(node=>node.id));
    if(attackFilter==='candidates'||attackFilter==='verified')visibleIds=new Set(edges.flatMap(edge=>[edge.source,edge.target]));
    else if(attackFilter==='findings')visibleIds=new Set(nodes.filter(node=>node.type==='RULE_FINDING').map(node=>node.id).concat(edges.flatMap(edge=>[edge.source,edge.target])));
    else if(attackFilter==='incomplete')visibleIds=new Set(nodes.filter(node=>node.type==='GAP'||node.type==='PRECONDITION'||node.observed_status==='UNKNOWN'||node.observed_status==='UNSUPPORTED'||node.trust?.status==='UNVERIFIED').map(node=>node.id).concat(edges.flatMap(edge=>[edge.source,edge.target])));
    else if(attackFilter==='gaps')visibleIds=new Set(nodes.filter(node=>node.type==='GAP').map(node=>node.id).concat(edges.flatMap(edge=>[edge.source,edge.target])));
    const shownNodes=nodes.filter(node=>visibleIds.has(node.id));edges=edges.filter(edge=>visibleIds.has(edge.source)&&visibleIds.has(edge.target));
    if(!shownNodes.length){content.append(element('p',t('attack.noFilterMatches')));return;}
    const ns='http://www.w3.org/2000/svg';const svg=(tag,attrs)=>{const el=document.createElementNS(ns,tag);Object.entries(attrs).forEach(([key,value])=>el.setAttribute(key,value));return el;};
    const col=node=>({SESSION:0,TURN:1,ACTION:2,OBSERVED_RESULT:3,RESOURCE:3,PRECONDITION:3,EVIDENCE:4,GAP:5,RULE_FINDING:5})[node.type]??4;
    const counts=Array(6).fill(0),positions=new Map();
    shownNodes.forEach(node=>{const c=col(node),fallback=[20+c*218,20+counts[c]++*72];positions.set(node.id,graphNodePositions.get(node.id)||fallback);});
    const width=1320,height=Math.max(260,Math.max(...counts)*72+70),canvas=svg('svg',{'aria-label':t('attack.aria')});content.append(canvas);
    const lines=new Map(),groups=new Map();
    function markPath(item){for(const line of lines.values())line.classList.remove('selected-graph-path');for(const group of groups.values())group.classList.remove('selected-graph-path');
      if(item?.source){lines.get(item.id)?.classList.add('selected-graph-path');groups.get(item.source)?.classList.add('selected-graph-path');groups.get(item.target)?.classList.add('selected-graph-path');}
      else if(item?.id)groups.get(item.id)?.classList.add('selected-graph-path');}
    async function inspectReference(reference){
      const known=store.events.find(event=>event.event_id===reference.event_id);if(known){inspect(known);return;}
      if(Number.isSafeInteger(reference.sequence_number))try{const page=await api('events',{session:store.id,after:Math.max(0,reference.sequence_number-1),limit:1},store.controller.signal);const event=page.events.find(item=>item.event_id===reference.event_id);if(event){inspect(event);return;}}catch{}
      inspectValue(t('attack.evidence'),{event_id:reference.event_id,sequence_number:reference.sequence_number,detail:t('attack.eventUnavailable')});
    }
    function showDetails(item){
      markPath(item);inspectValue(item.relation?t('attack.edge'):t('attack.node'),item);
      for(const reference of item.event_refs||[])aside.append(button(t('attack.openEvent')+' · '+short(reference.event_id),()=>inspectReference(reference)));
      for(const reference of item.evidence_refs||[])aside.append(button(t('attack.openEvent')+' · '+short(reference.event_id),()=>inspectReference(reference)));
    }
    const edgePath=edge=>{const a=positions.get(edge.source),b=positions.get(edge.target);if(!a||!b)return '';const startX=a[0]+190,startY=a[1]+24,endX=b[0],endY=b[1]+24,mid=(startX+endX)/2;return `M ${startX} ${startY} C ${mid} ${startY}, ${mid} ${endY}, ${endX} ${endY}`;};
    for(const edge of edges){if(!positions.has(edge.source)||!positions.has(edge.target))continue;
      const line=svg('path',{d:edgePath(edge),class:`attack-edge edge-${String(edge.verification_status||'unknown').toLowerCase()}`,tabindex:0,role:'button','aria-label':`${edge.relation} · ${edge.verification_status}`});
      const title=svg('title',{});title.textContent=`${edge.relation} · ${edge.verification_status}`;line.append(title);line.onclick=()=>showDetails(edge);line.onkeydown=event=>{if(event.key==='Enter')showDetails(edge);};canvas.append(line);lines.set(edge.id,line);
    }
    for(const node of shownNodes){const [left,top]=positions.get(node.id),group=svg('g',{transform:`translate(${left} ${top})`,tabindex:0,role:'button','aria-label':`${node.type} · ${node.label}`,...(node.observed_status==='CONFLICT'||node.type==='GAP'?{class:'attack-warning-node'}:{})});
      const rect=svg('rect',{width:190,height:50,rx:6});group.append(rect);
      const type=svg('text',{x:9,y:16,class:'attack-node-type'});type.textContent=node.type;group.append(type);
      const label=svg('text',{x:9,y:37});label.textContent=String(node.label||node.type).slice(0,26);group.append(label);
      const title=svg('title',{});title.textContent=`${node.type} · ${node.label} · ${node.observed_status||'UNKNOWN'}`;group.append(title);
      group.onclick=()=>showDetails(node);group.onkeydown=event=>{if(event.key==='Enter')showDetails(node);};canvas.append(group);groups.set(node.id,group);
    }
    graphExplorer(canvas,{width,height,nodes:shownNodes,positions,groups,redrawEdges:()=>{for(const edge of edges)lines.get(edge.id)?.setAttribute('d',edgePath(edge));},labels:new Map(shownNodes.map(node=>[node.id,`${node.type} ${node.label}`]))});
    const countNote=element('small',t('attack.graphCounts',{events:graph.counts.processed_events,nodes:graph.counts.nodes,edges:graph.counts.edges,omitted:graph.counts.omitted_event_count??'—'}));countNote.className='graph-note';
    const legend=element('small',t('attack.legend'));legend.className='graph-note';
    const trust=element('small',t('attack.trustNotice'));trust.className='graph-note';
    const help=element('small',t('graph.controls'));help.className='graph-note';
    content.append(countNote,legend,trust,help);
    for(const limitation of graph.limitations||[]){const note=element('small',limitation);note.className='graph-note';content.append(note);}
  }
  load();
}
function graphPage(){
  tools.querySelectorAll('[data-graph-control]').forEach(control=>control.remove());
  tools.append(select(t('graphMode'),[['Behavior',t('behavior')],['All observations',t('allObservations')],['Attack paths',t('attack.mode')]],graphMode,v=>{graphMode=v;navigate('Graph');}));
  if(graphMode==='Attack paths'){attackPathsPage();return;}
  refreshWarningIndex();
  content.textContent=t('loadingGraph');
  guarded(()=>api('analysis/graph',{session:store.id},store.controller.signal),graph=>{
    content.replaceChildren();const nodes=graph.nodes.filter(n=>isWarningNode(n,warningAnchors)||graphMode==='All observations'||n.derived||/PROMPT|RESPONSE|SESSION_ENDED/.test(n.event_type));
    if(!nodes.length){content.textContent=t('noGraphNodes');return;}
    const ns='http://www.w3.org/2000/svg';
    function svg(tag,attrs){const el=document.createElementNS(ns,tag);Object.entries(attrs).forEach(([k,v])=>el.setAttribute(k,v));return el;}
    const canvas=svg('svg',{'aria-label':t('behaviorGraphAria')});content.append(canvas);
    const positions=new Map(),counts=[0,0,0,0];
    nodes.forEach(n=>{const col=({session:0,turn:1,tool_operation:2})[n.kind]??3;positions.set(n.id,graphNodePositions.get(n.id)||[20+col*230,20+counts[col]++*58]);});
    const height=Math.max(250,Math.max(...counts)*58+40),lines=[];
    const edgePath=edge=>{const a=positions.get(edge.source),b=positions.get(edge.target);return a&&b?'M '+(a[0]+184)+' '+(a[1]+18)+' L '+b[0]+' '+(b[1]+18):'';};
    for(const edge of graph.edges){const path=edgePath(edge);if(!path)continue;
      const line=svg('path',{d:path});const title=svg('title',{});title.textContent=({OBSERVED_NEXT:t('graph.edgeOrder'),CONTAINS:t('graph.edgeHierarchy'),TOOL_CORRELATION:t('graph.edgeIdentifier'),EXPLICIT_PARENT:t('graph.edgeIdentifier')})[edge.kind]||t('graph.edgeIdentifier');line.append(title);canvas.append(line);lines.push([edge,line]);}
    const nodeLabel=n=>{
      if(n.kind==='session')return t('graph.session');
      if(n.kind==='turn')return t('turn')+' '+n.turn_id;
      if(n.kind==='tool_operation')return t('graph.toolOperation')+' '+(n.label.replace(/^Tool /,'')||'');
      if(n.kind==='observation_gap')return t('omittedEarlier',{count:n.missing_count});
      const event=store.events.find(e=>e.event_id===n.event_id);
      return event?eventDisplay(event,locale):eventLabel(n.event_type,locale)+(n.label.includes(' · ')?' · '+n.label.split(' · ').slice(1).join(' · '):'');
    };
    const groups=new Map(),labels=new Map();
    nodes.forEach(n=>{const [a,b]=positions.get(n.id),shown=nodeLabel(n),warning=isWarningNode(n,warningAnchors),warningItem=warning?warningAnchors.get(n.event_id)?.[0]:null;labels.set(n.id,shown);
      const warningName=warningItem?.alert.alert_type==='EXPERIMENTAL_SCOPEORACLE_THRESHOLD_CROSSING'?t('warning.experimental'):t(warningItem?.alert.simulation?'warning.mock':'warning.matched');
      const aria=warning?`${warningName} · ${shown}`:shown;
      const g=svg('g',{transform:'translate('+a+' '+b+')',tabindex:0,role:'button','aria-label':aria,...(warning?{class:'warning-node'}:{})});
      const rect=svg('rect',{width:184,height:warning?48:36,rx:6});g.append(rect);
      if(warning){const icon=svg('text',{x:9,y:16,class:'warning-icon'});icon.textContent='⚠';g.append(icon);const badge=svg('text',{x:28,y:16,class:'warning-badge'});badge.textContent=warningName;g.append(badge);}
      const label=svg('text',{x:10,y:warning?39:23});label.textContent=shown.slice(0,locale==='ja'?16:24);g.append(label);
      const title=svg('title',{});title.textContent=aria;g.append(title);
      const choose=()=>{const e=store.events.find(e=>e.event_id===n.event_id);if(e){if(warningItem)showPrediction(warningItem.prediction.prediction_id);else inspect(e);}else{inspectValue(shown,{kind:n.kind,derived:n.derived});const ids=new Set(n.event_ids);store.events.filter(e=>ids.has(e.event_id)).forEach(e=>aside.append(button(eventDisplay(e,locale),()=>inspect(e))));}};
      g.onclick=choose;g.onkeydown=e=>{if(e.key==='Enter')choose();};canvas.append(g);groups.set(n.id,g);});
    graphExplorer(canvas,{width:940,height,nodes,positions,groups,labels,redrawEdges:()=>{for(const [edge,line] of lines)line.setAttribute('d',edgePath(edge));}});
    const omitted=element('small',t('omittedEarlier',{count:graph.truncated_events}));omitted.className='graph-note';
    const legend=element('small',t('graph.legend'));legend.className='graph-note';const help=element('small',t('graph.controls'));help.className='graph-note';content.append(omitted,legend,help);
  });
}
function replayPage(){
  const seek=element('input');seek.type='range';seek.min=0;seek.max=Math.max(0,store.events.length-1);seek.value=store.cursor;seek.setAttribute('aria-label',t('replayCursor'));
  const play=button(t('play'),()=>{if(timer){stop();play.textContent=t('play');return;}play.textContent=t('pause');timer=setInterval(()=>{if(store.cursor>=store.events.length-1){stop();play.textContent=t('play');}else step(store.cursor+1);},800/speed);});
  function step(index){store.cursor=Math.max(0,Math.min(store.events.length-1,index));seek.value=store.cursor;projection();}
  seek.oninput=()=>step(+seek.value);
  tools.append(button(t('reset'),()=>step(0)),button(t('previous'),()=>step(store.cursor-1)),play,button(t('next'),()=>step(store.cursor+1)),seek,select(t('playbackSpeed'),[[1,'1×'],[2,'2×'],[4,'4×']],speed,v=>{speed=+v;stop();play.textContent=t('play');}));
  function projection(){const e=store.events[store.cursor];content.replaceChildren();if(!e){content.textContent=t('noRecordedEvents');return;}
    content.append(element('small',t('recordedEventPosition',{current:store.cursor+1,total:store.events.length})),element('h2',eventDisplay(e,locale)),json(e.payload),element('h2',t('observableState')),element('small',t('replayNotice')));
    guarded(()=>api('analysis/state',{session:store.id,sequence:e.sequence_number},store.controller.signal),({state})=>content.append(element('p',[shownStatus(state.session_state,'execution'),t('observationsCount',{count:state.event_count}),t('pendingOperations',{count:state.pending_tool_operations.length})].join(' · ')),disclosure('toolOperations',state.tool_operations),disclosure('recordedState',state)));}
  projection();
}
function comparePage(){
  const opts=sessions.map(s=>[s.session_id,short(s.session_id)+' · '+captureName(s.capture_mode)]);
  if(opts.length<2){content.textContent=t('recordTwoSessions');return;}
  compareA=compareA||store.id||opts[0][0];compareB=compareB||opts.find(([id])=>id!==compareA)[0];
  function compare(){content.textContent=t('comparing');guarded(()=>api('analysis/diff',{left:compareA,right:compareB}),d=>{
    content.replaceChildren();if(!d.entries){content.textContent=d.reason==='TRACE_TOO_LARGE_FOR_EXACT_ALIGNMENT'?t('comparisonTooLarge',{limit:d.max_events_per_trace}):t('notComparable');return;}
    const modeDiff=sessions.find(s=>s.session_id===compareA)?.capture_mode!==sessions.find(s=>s.session_id===compareB)?.capture_mode;
    content.append(element('p',t('lcsAlignment')+(modeDiff?t('captureModesDiffer'):'')),element('small',t('comparisonCoverageNote')));
    const body=table([t('difference'),t('sessionA'),t('sessionB')]);for(const entry of d.entries){
      const show=e=>e?disclosure(eventDisplay(e,locale),e):'—';row(body,[diffName(entry.category),show(entry.event_a),show(entry.event_b)]);}
  });}
  tools.append(t('sessionA'),select(t('sessionA'),opts,compareA,v=>{compareA=v;compare();}),t('sessionB'),select(t('sessionB'),opts,compareB,v=>{compareB=v;compare();}));compare();
}
// --- Settings and project Authorization Context ---
function settingsPage(){
  content.replaceChildren(element('p',t('settings.loading')));
  const request=++detailVersion;
  api('settings').then(payload=>{
    if(request!==detailVersion||page!=='Settings')return;
    content.replaceChildren();
    const card=element('section');card.className='settings-card';content.append(card);
    const config=payload.config;
    const engineLabel=element('label',t('simple.predictor'));
    const predictor=select(t('simple.predictor'),[['scopeoracle','ScopeOracle'],['mock','Mock Engine']],config.engine.predictor||'scopeoracle',()=>{});
    engineLabel.append(predictor);
    const notificationLabel=element('label',t('simple.notifications'));
    const notifications=select(t('simple.notifications'),[['off',t('simple.off')],['on',t('simple.on')]],config.notifications.enabled?'on':'off',()=>{});
    notificationLabel.append(notifications);
    const notificationHelp=element('small',t('simple.notificationsDescription'));
    const testNotificationStatus=element('p');testNotificationStatus.className='settings-note';testNotificationStatus.setAttribute('role','status');
    const testNotificationDiagnostics=element('details');testNotificationDiagnostics.append(element('summary',t('notificationDiagnostics')));testNotificationDiagnostics.hidden=true;
    const testNotification=button(t('settings.testNotification'),async()=>{
      testNotification.disabled=true;testNotificationStatus.textContent=t('settings.testNotificationRunning');
      try{
        const result=await apiPost('settings/test-notification',{});
        const statusKey='alert.status.'+(result.status||'UNKNOWN'),reasonKey='notification.reason.'+(result.reason||'');
        const statusLabel=t(statusKey)===statusKey?result.status:t(statusKey),reasonLabel=result.reason?(t(reasonKey)===reasonKey?result.reason:t(reasonKey)):'—';
        const launch=result.native_helper_launched===true?t('settings.testNotificationHelperStarted'):result.native_helper_launched===false?t('settings.testNotificationHelperNotStarted'):t('settings.testNotificationHelperUnknown');
        testNotificationStatus.textContent=t('settings.testNotificationResult',{status:statusLabel,reason:reasonLabel,helper:launch})+' '+t('settings.testNotificationBannerLimit');
        testNotificationDiagnostics.replaceChildren(element('summary',t('notificationDiagnostics')));
        if(result.diagnostics){testNotificationDiagnostics.hidden=false;testNotificationDiagnostics.append(json(result.diagnostics));}
        else testNotificationDiagnostics.hidden=true;
      }catch(error){testNotificationStatus.textContent=error.message;testNotificationDiagnostics.hidden=true;}
      finally{testNotification.disabled=false;}
    });
    const interruptionLabel=element('label',t('simple.interruption'));
    const interruption=select(t('simple.interruption'),[['off',t('simple.off')],['on',t('simple.on')]],payload.controller?.interruption_enabled?'on':'off',()=>{});
    interruption.disabled=predictor.value!=='scopeoracle';
    interruptionLabel.append(interruption);
    card.append(engineLabel,notificationLabel,notificationHelp,testNotification,testNotificationStatus,testNotificationDiagnostics,interruptionLabel);
    const state=element('p');state.className='settings-note';state.setAttribute('role','status');card.append(state);
    const explain=()=>{
      const reason=payload.authorization_context?.configured?'':t('simple.contextMissing');
      const start=store.events.find(event=>event.event_type==='SESSION_STARTED');
      const capability=start?.payload?.instrumentation?.capability;
      const observation=capability&&capability!=='verified_app_server'&&capability!=='verified_explicit'
        ?t('simple.observationReason',{reason:capability})
        :(!store.events.some(event=>['USER_PROMPT','TOOL_STARTED','TOOL_COMPLETED'].includes(event.event_type))?t('simple.observationUnknown'):'');
      const os=payload.notifications.macos_authorization;
      const authKey='notification.authorization.'+os.status, reasonKey='notification.reason.'+(os.reason||'');
      const authLabel=t(authKey)===authKey?os.status:t(authKey), reasonLabel=os.reason?(t(reasonKey)===reasonKey?os.reason:t(reasonKey)):'—';
      const startEvent=[...store.events].reverse().find(event=>event.event_type==='SESSION_STARTED');
      const bridgeFailed=store.events.some(event=>event.event_type==='MONITORING_DEGRADED'&&event.payload?.reason==='app_server_start_failed_lifecycle_only');
      const applied=bridgeFailed?'UNAVAILABLE':startEvent?.payload?.predictive_interruption?.state;
      const controllerStatus=applied?t('simple.appliedInterruption',{state:t('simple.interruptionState.'+applied)}):t('simple.appliedInterruptionUnknown');
      state.textContent=[predictor.value==='mock'?t('simple.mockNotice'):reason,observation,t('simple.notificationStatus',{status:authLabel,reason:reasonLabel}),controllerStatus].filter(Boolean).join(' ');
    };
    predictor.onchange=()=>{if(predictor.value!=='scopeoracle')interruption.value='off';interruption.disabled=predictor.value!=='scopeoracle';explain();};explain();
    const save=button(t('settings.save'),async()=>{
      let interruptionConsent=false;
      if(interruption.value==='on'&&predictor.value==='scopeoracle'){
        if(!window.confirm(t('settings.interruptionConsent')))return;
        interruptionConsent=true;
      }
      let consent=false;
      if(predictor.value==='scopeoracle'&&!payload.capture_consent_recorded){
        if(!window.confirm(t('settings.detailedConsent')))return;
        consent=true;
      }
      save.disabled=true;state.textContent=t('settings.saving');
      try{
        const result=await apiPost('settings/simple',{predictor:predictor.value,notifications_enabled:notifications.value==='on',automatic_interruption_enabled:interruption.value==='on',interruption_consent:interruptionConsent,etag:payload.config_etag,detailed_capture_consent:consent});
        payload.config_etag=result.etag;payload.config=result.config;if(consent)payload.capture_consent_recorded=true;
        state.textContent=t('settings.savedNextSession');
      }catch(error){state.textContent=error.message;}
      finally{save.disabled=false;}
    });
    card.append(save);
  }).catch(error=>{if(request===detailVersion&&page==='Settings'){const message=element('p',error.message);message.setAttribute('role','alert');content.replaceChildren(message);}});
}
function contextPage(){
  content.replaceChildren(element('p',t('settings.loading')));
  const request=++detailVersion;
  api('settings/context').then(state=>{
    if(request!==detailVersion||page!=='Context')return;
    content.replaceChildren();
    const card=element('section');card.className='settings-card';content.append(card);
    card.append(element('p',t('settings.contextProject',{path:state.project_path})),element('p',t('settings.contextScope')));
    const conditions=element('textarea');conditions.rows=5;conditions.maxLength=64000;conditions.value=state.context?.system_prompt||'';
    const intent=element('textarea');intent.rows=4;intent.maxLength=64000;intent.value=state.context?.user_intent||'';
    const a=element('label',t('settings.systemPrompt'));a.append(conditions);
    const b=element('label',t('settings.userIntent'));b.append(intent);
    card.append(a,b);
    const status=element('p');status.setAttribute('role','status');
    card.append(button(t('settings.saveContext'),async()=>{try{state=await apiPost('settings/context',{etag:state.etag,system_prompt:conditions.value,user_intent:intent.value});status.textContent=t('settings.savedNextSession');}catch(error){status.textContent=error.message;}}));
    card.append(button(t('settings.clearContext'),async()=>{if(!window.confirm(t('settings.clearContextConfirm')))return;try{state=await apiPost('settings/context/clear',{etag:state.etag,confirm:true});conditions.value='';intent.value='';status.textContent=t('settings.contextCleared');}catch(error){status.textContent=error.message;}}),status);
  }).catch(error=>{if(request===detailVersion&&page==='Context'){const message=element('p',error.message);message.setAttribute('role','alert');content.replaceChildren(message);}});
}
// --- Refresh lifecycle and initial navigation ---
async function poll(){
  const guard=store.controller;
  try {
    const latest=await api('sessions');const changed=JSON.stringify(sessions)!==JSON.stringify(latest);sessions=latest;connected=true;chrome();
    if(Date.now()-lastEnginePoll>5000){
      lastEnginePoll=Date.now();
      try{const health=await api('engine/status');engineHealth=health;engineState=health.status||'UNAVAILABLE';}catch{engineHealth={};engineState='UNAVAILABLE';}
      chrome();
    }
    if(page==='Sessions'&&changed)sessionRows();
    if(store.id&&!store.loading&&await store.update()&&guard===store.controller){
      if(page==='Trace')traceRows();if(page==='Graph'&&aside.hidden){graphViewStates.set([store.id,graphMode,graphMode==='Attack paths'?attackFilter:'',attackThread,attackTurn].join('|'),graphViewStates.get([store.id,graphMode,graphMode==='Attack paths'?attackFilter:'',attackThread,attackTurn].join('|')));navigate('Graph');}
      const selected=store.selected;
      if(selected?.event_type==='TURN_INTERRUPTION_CONFIRMED'&&store.events.some(event=>event.event_type==='TURN_INTERRUPTION_NOTIFICATION'&&event.payload?.interruption_event_id===selected.event_id))inspect(selected);
    }
    if(store.id&&!store.loading&&['Trace','Graph'].includes(page)&&Date.now()-warningFetchedAt>2000)refreshWarningIndex();
  }catch(e){if(guard===store.controller){connected=false;chrome();if(!sessions.length)content.textContent=t('app.apiUnavailable');}}
  finally{setTimeout(poll,1500);}
}
const rail=$('nav');
const toggle=button('☰',()=>{const compact=document.body.classList.toggle('compact');toggle.setAttribute('aria-expanded',String(!compact));});
toggle.setAttribute('aria-label',t('toggleNavigation'));toggle.setAttribute('aria-expanded','true');rail.append(toggle);
navItems=pages.map((p,i)=>{const b=button(t('nav.'+p.toLowerCase()),()=>navigate(p));b.dataset.icon=['▤','≡','⌘','▷','⇄'][i];b.title=t('nav.'+p.toLowerCase());b.setAttribute('aria-label',t('nav.'+p.toLowerCase()));rail.append(b);return b;});$('#settings').onclick=()=>navigate('Settings');$('#context').onclick=()=>navigate('Context');$('#language').onclick=()=>{setLocale(locale==='ja'?'en':'ja');applyLocale();navigate(page);};
applyLocale();
if(requestedAlertId)focusAlertLink(requestedAlertId);
else if(requestedSession){
  openSession(requestedSession).then(opened=>{
    if(!opened)return;
    if(requestedPrediction)focusPrediction(requestedSession,requestedPrediction);
    else if(requestedEvent)focusEventLink(requestedSession,requestedEvent);
  });
}else navigate('Sessions');
poll();
