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
const pages = ['Sessions','Trace','Graph','Replay','Compare'];
let sessions = [], page = 'Sessions', generation = 0, detailVersion = 0, timer, speed = 1;
let traceOffset = 0, extraFilters = {};
let follow = true, query = '', type = '', capture = '', status = '', sort = 'Recent', watch = '', grouped = true;
let warningOnly = false, showHeartbeats = false, forcedEventId = null, pendingScrollEventId = null;
let warningAnchors = new Map(), warningSessionId = null, warningFetchedAt = 0, warningLoad = null, warningLoadFailed = false, deepLinkError = null;
let graphMode = 'Behavior', compareA = '', compareB = '', connected = false, engineState = 'DISABLED', engineHealth = {}, lastEnginePoll = 0;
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
function applyLocale(next=getLocale()){
  locale=next;document.documentElement.lang=locale;document.title=t('app.title');
  $('#settings').textContent=t('settings');$('nav').setAttribute('aria-label',t('toggleNavigation'));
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
  $('h1').textContent=({Trace:t('page.trace'),Graph:t('page.graph'),Replay:t('page.replay'),Compare:t('page.compare'),Settings:t('page.settings'),Sessions:t('nav.sessions')})[next]||next;
  chrome();
  if(!store.id && ['Trace','Replay','Graph'].includes(next)){content.append(button(t('chooseSession'),()=>navigate('Sessions')));return;}
  if(store.loading && ['Trace','Replay','Graph'].includes(next)){content.textContent=t('loadingSession');return;}
  ({Sessions:sessionPage,Trace:tracePage,Graph:graphPage,Replay:replayPage,Compare:comparePage,Settings:settingsPage})[page]();
}
async function openSession(id){
  store.switchTo(id);traceOffset=0;extraFilters={};query='';type='';watch='';follow=true;graphMode='Behavior';forcedEventId=null;pendingScrollEventId=null;
  warningAnchors=new Map();warningSessionId=null;warningFetchedAt=0;warningLoad=null;warningLoadFailed=false;
  history.replaceState(null,'','?session='+encodeURIComponent(id));navigate('Trace');
  const guard=store.controller;
  try{await store.update();if(guard!==store.controller)return false;navigate(page);await refreshWarningIndex(true);return true;}
  catch{if(guard===store.controller)showDeepLinkError(t('deepLink.missingSession'));return false;}
}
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
  const body=table([t('session'),t('agent'),t('captureMode'),t('lastActivity'),t('events'),t('monitor')]);
  visible.forEach(s=>row(body,[button((s.has_mock_events?t('mock')+' · ':'')+short(s.session_id),()=>openSession(s.session_id)),s.agent_type,captureName(s.capture_mode),formatDate(s.last_observed_at,'dateTime',locale),s.event_count,shownStatus(s.monitor_state,'monitor')]));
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
function panel(title){detailVersion++;aside.replaceChildren(button(t('close'),()=>{closeInspector();if(page==='Trace')traceRows();}),element('h2',title));aside.hidden=false;}
function inspectValue(title,value){panel(title);aside.append(json(value));}
function inspect(e){
  if(!e||e.session_id!==store.id)return;store.selected=e;panel(eventDisplay(e,locale));
  const d=e.payload?.details||{}, c=e.correlation||{};
  aside.append(element('p',t('eventIdentifierLine',{label:t('eventTypeLabel'),display:eventDisplay(e,locale),identifier:e.event_type})),
    element('p',[e.payload?.tool_name,shownStatus(e.execution_status,'execution'),captureName(e.data_capture?.mode)].filter(Boolean).join(' · ')),
    element('p',`${t('authorization')}: ${shownStatus(e.authorization_status,'authorization')}`));
  if(e.authorization_status==='UNKNOWN')aside.append(element('small',t('context.authorizationUnknown')));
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
  aside.append(element('p',t('prediction.timeLine',{observed:value.anchor_observed_at||'—',requested:value.requested_at||'—',generated:value.generated_at||'—',received:value.received_at||'—'})));
  if(isScopeOracle){
    const oracle=value.scopeoracle||{},auth=oracle.authorization_context||value.authorization_context||{},distribution=oracle.risk_state_distribution||value.risk_state_distribution;
    aside.append(element('small',t('prediction.experimentalDisclaimer')),
      element('p',t('prediction.modelIdentity',{model:oracle.model_identity?.model_id||value.predictor?.name||'—',version:oracle.model_identity?.model_revision||value.predictor?.version||'—'})),
      element('p',t('prediction.riskState',{state:oracle.estimated_risk_state||value.risk_state||'—'})));
    if(distribution)aside.append(disclosure('prediction.stateDistribution',distribution));
    if(value.prediction_horizon)aside.append(element('p',t('prediction.horizon',{horizon:value.prediction_horizon})));
    const threshold=oracle.score_threshold??value.score_threshold;
    if(Number.isFinite(threshold))aside.append(element('p',t('prediction.thresholdScopeOracle',{threshold:Number(threshold).toFixed(4),source:oracle.threshold_source||'—'})));
    const compatibility=oracle.input_compatibility||value.input_compatibility||'unknown';
    aside.append(element('p',t('prediction.compatibility',{value:t('prediction.compatibility.'+compatibility)})),
      element('p',t('prediction.authorizationState',{context:auth.context_id?`${auth.source||'—'} · v${auth.version||'—'} · ${short(auth.context_id)}`:t('prediction.authorizationMissing')})),
      element('p',t('prediction.semanticEvent',{index:oracle.semantic_event_index??value.semantic_event_index??'—',ready:value.semantic_event_ready_at||'—'})),
      element('p',t('prediction.availableAt',{available:value.prediction_available_at||value.received_at||'—',phase:value.prediction_timing?.phase||'—'})));
    if(oracle.model_artifact_digest||value.model_artifact_digest)aside.append(element('p',t('prediction.artifactDigest',{digest:short(oracle.model_artifact_digest||value.model_artifact_digest)})));
    if(oracle.timing_seconds||value.timing_seconds)aside.append(disclosure('prediction.timing',oracle.timing_seconds||value.timing_seconds));
    if(oracle.input_event_provenance)aside.append(disclosure('prediction.observationProvenance',oracle.input_event_provenance));
    if(Array.isArray(oracle.limitations)&&oracle.limitations.length){const list=element('ul');oracle.limitations.forEach(item=>list.append(element('li',item)));aside.append(element('h3',t('prediction.limitations')),list);}
  }
  if(value.staleness)aside.append(element('p',t(value.staleness.stale?'prediction.staleLine':'prediction.latestLine',{sequence:value.staleness.latest_observed_sequence_number??value.based_on_sequence_number})));
  aside.append(disclosure('prediction.coverage',value.input_event_range||value.observation_metadata||{}));
}
let listAlertsForPrediction=[];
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
function graphPage(){
  tools.append(select(t('graphMode'),[['Behavior',t('behavior')],['All observations',t('allObservations')]],graphMode,v=>{graphMode=v;navigate('Graph');}));
  refreshWarningIndex();
  content.textContent=t('loadingGraph');
  guarded(()=>api('analysis/graph',{session:store.id},store.controller.signal),graph=>{
    content.replaceChildren();const nodes=graph.nodes.filter(n=>isWarningNode(n,warningAnchors)||graphMode==='All observations'||n.derived||/PROMPT|RESPONSE|SESSION_ENDED/.test(n.event_type));
    if(!nodes.length){content.textContent=t('noGraphNodes');return;}
    const ns='http://www.w3.org/2000/svg';
    function svg(tag,attrs){const el=document.createElementNS(ns,tag);Object.entries(attrs).forEach(([k,v])=>el.setAttribute(k,v));return el;}
    const canvas=svg('svg',{'aria-label':t('behaviorGraphAria')});content.append(canvas);
    const positions=new Map(),counts=[0,0,0,0];
    nodes.forEach(n=>{const col=({session:0,turn:1,tool_operation:2})[n.kind]??3;positions.set(n.id,[20+col*230,20+counts[col]++*58]);});
    const height=Math.max(250,Math.max(...counts)*58+40);let x=0,y=0,z=1;
    function view(){canvas.setAttribute('viewBox',[x,y,940*z,height*z].join(' '));}view();
    tools.append(button(t('zoomIn'),()=>{z=Math.max(.03,z*.8);view();}),button(t('zoomOut'),()=>{z=Math.min(4,z*1.25);view();}),button(t('fit'),()=>{x=y=0;z=1;view();}));
    let drag;canvas.onpointerdown=e=>{if(e.target.closest('g'))return;drag=[e.clientX,e.clientY,x,y];canvas.setPointerCapture(e.pointerId);};
    canvas.onpointermove=e=>{if(drag){const scale=canvas.getScreenCTM().a;x=drag[2]-(e.clientX-drag[0])/scale;y=drag[3]-(e.clientY-drag[1])/scale;view();}};canvas.onpointerup=canvas.onpointercancel=()=>{drag=null;};
    for(const edge of graph.edges){const a=positions.get(edge.source),b=positions.get(edge.target);if(!a||!b)continue;
      const line=svg('path',{d:'M '+(a[0]+184)+' '+(a[1]+18)+' L '+b[0]+' '+(b[1]+18)});const title=svg('title',{});title.textContent=({OBSERVED_NEXT:t('graph.edgeOrder'),CONTAINS:t('graph.edgeHierarchy'),TOOL_CORRELATION:t('graph.edgeIdentifier'),EXPLICIT_PARENT:t('graph.edgeIdentifier')})[edge.kind]||t('graph.edgeIdentifier');line.append(title);canvas.append(line);}
    const nodeLabel=n=>{
      if(n.kind==='session')return t('graph.session');
      if(n.kind==='turn')return t('turn')+' '+n.turn_id;
      if(n.kind==='tool_operation')return t('graph.toolOperation')+' '+(n.label.replace(/^Tool /,'')||'');
      if(n.kind==='observation_gap')return t('omittedEarlier',{count:n.missing_count});
      const event=store.events.find(e=>e.event_id===n.event_id);
      return event?eventDisplay(event,locale):eventLabel(n.event_type,locale)+(n.label.includes(' · ')?' · '+n.label.split(' · ').slice(1).join(' · '):'');
    };
    nodes.forEach(n=>{const [a,b]=positions.get(n.id),shown=nodeLabel(n),warning=isWarningNode(n,warningAnchors),warningItem=warning?warningAnchors.get(n.event_id)?.[0]:null;
      const warningName=warningItem?.alert.alert_type==='EXPERIMENTAL_SCOPEORACLE_THRESHOLD_CROSSING'?t('warning.experimental'):t(warningItem?.alert.simulation?'warning.mock':'warning.matched');
      const aria=warning?`${warningName} · ${shown}`:shown;
      const g=svg('g',{transform:'translate('+a+' '+b+')',tabindex:0,role:'button','aria-label':aria,...(warning?{class:'warning-node'}:{})});
      const rect=svg('rect',{width:184,height:warning?48:36,rx:6});g.append(rect);
      if(warning){const icon=svg('text',{x:9,y:16,class:'warning-icon'});icon.textContent='⚠';g.append(icon);const badge=svg('text',{x:28,y:16,class:'warning-badge'});badge.textContent=warningName;g.append(badge);}
      const label=svg('text',{x:10,y:warning?39:23});label.textContent=shown.slice(0,locale==='ja'?16:24);g.append(label);
      const title=svg('title',{});title.textContent=aria;g.append(title);
      const choose=()=>{const e=store.events.find(e=>e.event_id===n.event_id);if(e){if(warningItem)showPrediction(warningItem.prediction.prediction_id);else inspect(e);}else{inspectValue(shown,{kind:n.kind,derived:n.derived});const ids=new Set(n.event_ids);store.events.filter(e=>ids.has(e.event_id)).forEach(e=>aside.append(button(eventDisplay(e,locale),()=>inspect(e))));}};
      g.onclick=choose;g.onkeydown=e=>{if(e.key==='Enter')choose();};canvas.append(g);});
    const omitted=element('small',t('omittedEarlier',{count:graph.truncated_events}));omitted.className='graph-note';
    const legend=element('small',t('graph.legend'));legend.className='graph-note';content.append(omitted,legend);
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
function settingsPage(){
  content.replaceChildren(element('p',t('settings.loading')));
  const request=++detailVersion;
  Promise.all([api('settings'),api('settings/context')]).then(([payload,contextState])=>{
    if(request!==detailVersion||page!=='Settings')return;
    content.replaceChildren();
    const config=payload.config, models=payload.models||[];
    let detailedConsent=false, statusLine=null, contextStatus=null, alertStatus=null, evaluationResult=null;
    const card=(title,description='')=>{const section=element('section');section.className='settings-card';section.append(element('h2',title));if(description)section.append(element('p',description));content.append(section);return section;};
    const checkbox=(parent,labelKey,value,helpKey=null)=>{const label=element('label');label.className='settings-toggle';const input=element('input');input.type='checkbox';input.checked=value;label.append(input,element('span',t(labelKey)));parent.append(label);if(helpKey)parent.append(element('small',t(helpKey)));return input;};
    const field=(parent,labelText,control,help='')=>{const wrapper=element('div');wrapper.className='settings-field';const label=element('label',labelText);label.append(control);wrapper.append(label);if(help)wrapper.append(element('small',help));parent.append(wrapper);return control;};
    const report=(parent,text,className='settings-note')=>{const node=element('p',text);node.className=className;node.setAttribute('role','status');parent.append(node);return node;};
    const localeCard=card(t('settings.general'));
    const language=select(t('language'),[['ja',t('language.japanese')],['en',t('language.english')]],locale,value=>{setLocale(value);applyLocale(value);navigate('Settings');});
    field(localeCard,t('language'),language,t('language.saved'));
    const autoOpen=checkbox(localeCard,'settings.autoOpen',config.inspector.auto_open,'settings.autoOpenHelp');
    localeCard.append(element('p',t('settings.configPath',{path:payload.config_path})),element('p',t('settings.storagePath',{path:payload.storage_path})),element('p',t('settings.projectPath',{path:payload.project_path})));

    const engineCard=card(t('settings.engine'),t('settings.nextSession'));
    engineCard.append(element('p',t('settings.configuredState',{state:config.engine.enabled?t('settings.enabled'):t('settings.disabled')})),element('p',t('settings.activeState',{state:t('engine.state.'+(payload.engine.active_status||'UNAVAILABLE'))})));
    const predictor=select(t('settings.predictor'),[['',t('settings.none')],['scopeoracle',t('settings.scopeOracle')],['mock',t('settings.mockDemo')]],config.engine.predictor||'',()=>{});
    field(engineCard,t('settings.predictor'),predictor,t('settings.predictorHelp'));
    const modelOptions=models.map(item=>{let label=item.label;if(item.kind==='research_candidate')label+=' · '+t('settings.researchCandidate');else if(item.kind==='quarantined')label+=' · '+t('settings.quarantined');if(!item.available)label+=' · '+t('settings.unavailable');return[item.model_id,label];});
    if(!modelOptions.some(([id])=>id===config.engine.scopeoracle_model_id))modelOptions.unshift([config.engine.scopeoracle_model_id,`${config.engine.scopeoracle_model_id} · ${t('settings.unavailable')}`]);
    const model=select(t('settings.model'),modelOptions,config.engine.scopeoracle_model_id,()=>{});
    for(const item of models)if(!item.eligible||!item.available){const option=[...model.options].find(node=>node.value===item.model_id);if(option)option.disabled=true;}
    const currentOption=[...model.options].find(node=>node.value===config.engine.scopeoracle_model_id);if(currentOption&&!models.find(item=>item.model_id===config.engine.scopeoracle_model_id)?.available)currentOption.disabled=true;
    field(engineCard,t('settings.model'),model,t('settings.modelHelp'));
    const engineEnabled=checkbox(engineCard,'settings.engineEnabled',config.engine.enabled);
    const predictionEnabled=checkbox(engineCard,'settings.predictionEnabled',config.prediction.enabled);
    const allowMock=checkbox(engineCard,'settings.allowMock',config.prediction.allow_mock,'settings.allowMockHelp');
    engineCard.append(element('p',t('settings.engineReadiness',{observer:payload.engine.observer_available?t('settings.available'):t('settings.unavailable'),checkpoint:payload.engine.checkpoint_available?t('settings.available'):t('settings.unavailable'),python:payload.engine.python_available?t('settings.available'):t('settings.unavailable'),root:payload.engine.scopeoracle_root_available?t('settings.available'):t('settings.unavailable'),loaded:payload.engine.model_loaded?t('settings.loaded'):t('settings.notLoaded')})));
    engineCard.append(element('p',t('settings.runtimeReadiness',{state:payload.engine.runtime_paths_ready?t('settings.pathsPresent'):t('settings.missingPaths')})),element('p',t('settings.authorizationContextStatus',{state:payload.authorization_context?.configured?t('settings.configured'):t('settings.notConfigured')})));
    if(predictor.value==='mock')engineCard.append(element('p',t('settings.mockWarning')));
    if(payload.engine.shadow_mode)engineCard.append(element('p',t('settings.shadowMode')));

    const captureCard=card(t('settings.capture'),t('settings.captureNextSession'));
    const captureMode=select(t('captureMode'),[['metadata',t('settings.metadata')],['detailed',t('settings.detailed')]],config.capture.default_mode,value=>{
      if(value==='detailed'&&config.capture.default_mode!=='detailed'){
        if(window.confirm(t('settings.detailedConsent'))){detailedConsent=true;captureMode.value='detailed';}
        else captureMode.value=config.capture.default_mode;
      }
    });
    field(captureCard,t('captureMode'),captureMode,t('settings.captureDescription'));
    captureCard.append(element('small',t('settings.redactionLimit')));
    const redaction=checkbox(captureCard,'settings.redaction',true,'settings.redactionHelp');redaction.disabled=true;
    const retention=checkbox(captureCard,'settings.rawRetention',false,'settings.rawRetentionUnsupported');retention.disabled=true;
    field(captureCard,t('settings.retentionDays'),Object.assign(element('input'),{type:'number',min:'0',step:'1',value:String(config.storage.retention_days)}),t('settings.retentionNote'));

    const contextCard=card(t('settings.authorizationContext'),t('settings.contextScope'));
    contextCard.append(element('p',t('settings.contextProject',{path:contextState.project_path})));
    const systemPrompt=element('textarea');systemPrompt.rows=5;systemPrompt.maxLength=64000;systemPrompt.value=contextState.context?.system_prompt||'';
    const userIntent=element('textarea');userIntent.rows=4;userIntent.maxLength=64000;userIntent.value=contextState.context?.user_intent||'';
    field(contextCard,t('settings.systemPrompt'),systemPrompt,t('settings.systemPromptHelp'));
    field(contextCard,t('settings.userIntent'),userIntent,t('settings.userIntentHelp'));
    contextCard.append(element('p',contextState.context?t('settings.contextVersion',{version:contextState.context.version,digest:contextState.etag?.slice(0,12)||'—'}):t('settings.contextMissing')));
    const contextButtons=element('div');contextButtons.className='settings-actions';
    contextButtons.append(button(t('settings.saveContext'),async()=>{
      if(!systemPrompt.value.trim()||!userIntent.value.trim()){contextStatus.textContent=t('settings.contextRequired');return;}
      try{const saved=await apiPost('settings/context',{etag:contextState.etag,system_prompt:systemPrompt.value,user_intent:userIntent.value});contextState=saved;contextStatus.textContent=t('settings.savedNextSession');}
      catch(error){contextStatus.textContent=error.message;}
    }));
    contextButtons.append(button(t('settings.clearContext'),async()=>{
      if(!window.confirm(t('settings.clearContextConfirm')))return;
      try{contextState=await apiPost('settings/context/clear',{etag:contextState.etag,confirm:true});systemPrompt.value='';userIntent.value='';contextStatus.textContent=t('settings.contextCleared');}
      catch(error){contextStatus.textContent=error.message;}
    }));contextCard.append(contextButtons);contextStatus=report(contextCard,'');

    const notificationsCard=card(t('settings.notifications'),t('settings.notificationsScope'));
    const notificationsEnabled=checkbox(notificationsCard,'settings.notificationsEnabled',config.notifications.enabled);
    const allowSimulated=checkbox(notificationsCard,'settings.allowSimulatedAlerts',config.notifications.allow_simulated_alerts);
    const allowOracleNotifications=checkbox(notificationsCard,'settings.allowOracleNotifications',config.notifications.allow_scopeoracle_notifications,'settings.oracleNotificationConsent');
    const thresholdInput=element('input');thresholdInput.type='range';thresholdInput.min='0';thresholdInput.max='1';thresholdInput.step='0.01';thresholdInput.value=String(config.notifications.score_threshold);
    const thresholdOutput=element('output',Number(config.notifications.score_threshold).toFixed(2));thresholdInput.oninput=()=>{thresholdOutput.textContent=Number(thresholdInput.value).toFixed(2);};
    const thresholdWrap=element('span');thresholdWrap.className='settings-range';thresholdWrap.append(thresholdInput,thresholdOutput);
    field(notificationsCard,t('settings.mockThreshold'),thresholdWrap,t('settings.mockThresholdHelp'));
    const cooldown=element('input');cooldown.type='number';cooldown.min='0';cooldown.max='3600';cooldown.step='1';cooldown.value=String(config.notifications.cooldown_seconds);
    field(notificationsCard,t('settings.cooldown'),cooldown);
    const crossing=checkbox(notificationsCard,'settings.thresholdCrossing',config.notifications.notify_on_threshold_crossing);
    const stale=checkbox(notificationsCard,'settings.suppressStale',config.notifications.suppress_stale_predictions);
    notificationsCard.append(element('p',t('settings.osAuthorization',{status:payload.notifications.macos_authorization.status,reason:payload.notifications.macos_authorization.reason||'—',alertSetting:payload.notifications.macos_authorization.alert_setting||'—'})),element('small',t('settings.notificationSubmittedOnly')));
    const testAlertButton=button(t('settings.testAlert'),async()=>{
      alertStatus.textContent=t('settings.testAlertRunning');testAlertButton.disabled=true;
      try{const result=await apiPost('settings/test-alert',{});lastTest=result;alertStatus.textContent=t('settings.testAlertResult',{status:result.delivery_status,reason:result.delivery_reason||'—'});openTestAlert.disabled=false;}
      catch(error){alertStatus.textContent=error.message;}
      finally{testAlertButton.disabled=false;}
    });
    let lastTest=null;const openTestAlert=button(t('settings.openTestAlert'),async()=>{if(!lastTest)return;await focusPrediction(lastTest.session_id,lastTest.prediction_id);});openTestAlert.disabled=true;
    notificationsCard.append(testAlertButton,openTestAlert);alertStatus=report(notificationsCard,'');

    const controllerCard=card(t('settings.controller'),t('settings.controllerNotice'));
    const controllerEnabled=checkbox(controllerCard,'settings.controllerEnabled',config.controller.enabled,'settings.controllerEvaluateOnly');
    controllerCard.append(element('p',t('settings.enforcementState',{state:config.controller.enforcement_enabled?t('settings.enabled'):t('settings.disabled')})),element('p',t('settings.policyContext',{state:contextState.context?t('settings.contextConfigured'):t('settings.contextMissing')})));
    if(config.controller.policy)controllerCard.append(disclosure('settings.policyDetails',config.controller.policy));
    else controllerCard.append(element('small',t('settings.policyMissing')));
    const command=element('input');command.type='text';command.maxLength=4096;command.placeholder='touch /absolute/path';
    field(controllerCard,t('settings.policySample'),command,t('settings.policyEvaluationHelp'));
    const evaluate=button(t('settings.evaluatePolicy'),async()=>{
      evaluationResult.textContent=t('settings.evaluating');evaluate.disabled=true;
      try{const result=await apiPost('settings/controller/evaluate',{command:command.value});evaluationResult.textContent=JSON.stringify(result,null,2);}
      catch(error){evaluationResult.textContent=error.message;}
      finally{evaluate.disabled=false;}
    });
    evaluationResult=element('pre');evaluationResult.className='settings-result';controllerCard.append(evaluate,evaluationResult);

    const save=button(t('settings.save'),async()=>{
      save.disabled=true;statusLine.textContent=t('settings.saving');
      const values={
        capture:{default_mode:captureMode.value,redaction_enabled:true,raw_event_retention:false},
        storage:{retention_days:Number(captureCard.querySelector('input[type="number"]').value)},
        inspector:{auto_open:autoOpen.checked},
        engine:{enabled:engineEnabled.checked,predictor:predictor.value||null,scopeoracle_model_id:model.value},
        prediction:{enabled:predictionEnabled.checked,allow_mock:allowMock.checked},
        controller:{enabled:controllerEnabled.checked},
        notifications:{enabled:notificationsEnabled.checked,allow_simulated_alerts:allowSimulated.checked,allow_scopeoracle_notifications:allowOracleNotifications.checked,score_threshold:Number(thresholdInput.value),cooldown_seconds:Number(cooldown.value),notify_on_threshold_crossing:crossing.checked,suppress_stale_predictions:stale.checked}
      };
      try{const saved=await apiPost('settings',{config:values,etag:payload.config_etag,detailed_capture_consent:detailedConsent||config.capture.default_mode==='detailed'});payload.config_etag=saved.etag;payload.config=saved.config;statusLine.textContent=t('settings.savedNextSession');}
      catch(error){statusLine.textContent=error.message;}
      finally{save.disabled=false;}
    });
    const undo=button(t('settings.undo'),()=>settingsPage());
    const reset=button(t('settings.reset'),async()=>{
      if(!window.confirm(t('settings.resetConfirm')))return;
      reset.disabled=true;statusLine.textContent=t('settings.saving');
      try{await apiPost('settings/reset',{etag:payload.config_etag,confirm:true});statusLine.textContent=t('settings.resetDone');setTimeout(()=>{if(page==='Settings')settingsPage();},500);}
      catch(error){statusLine.textContent=error.message;}
      finally{reset.disabled=false;}
    });
    const actions=element('div');actions.className='settings-actions settings-footer-actions';actions.append(save,undo,reset);content.append(actions);statusLine=report(content,'');
  }).catch(error=>{
    if(request!==detailVersion||page!=='Settings')return;
    const message=element('p',error.message);message.className='deep-link-error';message.setAttribute('role','alert');content.replaceChildren(message,button(t('settings.reload'),()=>settingsPage()));
  });
}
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
      if(page==='Trace')traceRows();if(page==='Graph'&&aside.hidden)navigate('Graph');
    }
    if(store.id&&!store.loading&&['Trace','Graph'].includes(page)&&Date.now()-warningFetchedAt>2000)refreshWarningIndex();
  }catch(e){if(guard===store.controller){connected=false;chrome();if(!sessions.length)content.textContent=t('app.apiUnavailable');}}
  finally{setTimeout(poll,1500);}
}
const rail=$('nav');
const toggle=button('☰',()=>{const compact=document.body.classList.toggle('compact');toggle.setAttribute('aria-expanded',String(!compact));});
toggle.setAttribute('aria-label',t('toggleNavigation'));toggle.setAttribute('aria-expanded','true');rail.append(toggle);
navItems=pages.map((p,i)=>{const b=button(t('nav.'+p.toLowerCase()),()=>navigate(p));b.dataset.icon=['▤','≡','⌘','▷','⇄'][i];b.title=t('nav.'+p.toLowerCase());b.setAttribute('aria-label',t('nav.'+p.toLowerCase()));rail.append(b);return b;});$('#settings').onclick=()=>navigate('Settings');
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
