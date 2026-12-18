'use strict';

const RECENT_MS = 15_000;
function latest(events, types) {
  for (let i = events.length - 1; i >= 0; i--) if (types.includes(events[i].event_type)) return events[i];
  return null;
}
function recent(event, now, age = RECENT_MS) {
  const at = Date.parse(event?.observed_at || event?.persisted_at || '');
  return Number.isFinite(at) && at <= now + 1000 && now - at <= age;
}
function summarizeSession(session, now = Date.now()) {
  const events = session.events || [];
  const monitorActivity = latest(events, ['MONITOR_STARTED', 'MONITOR_HEARTBEAT', 'MONITOR_STOPPED', 'MONITORING_DEGRADED']);
  const launcherActivity = latest(events, ['SESSION_STARTED', 'LAUNCHER_HEARTBEAT', 'AGENT_PROCESS_EXITED', 'SESSION_FAILED', 'AGENT_PROCESS_FAILED']);
  const processEnd = ['AGENT_PROCESS_EXITED', 'SESSION_FAILED', 'AGENT_PROCESS_FAILED'].includes(launcherActivity?.event_type) ? launcherActivity : null;
  const monitorState = monitorActivity?.event_type === 'MONITOR_STOPPED' ? 'STOPPED'
    : monitorActivity?.event_type === 'MONITORING_DEGRADED' ? 'DEGRADED'
      : recent(monitorActivity, now) ? 'ACTIVE' : 'UNKNOWN';
  const launcherState = processEnd ? (processEnd.event_type === 'AGENT_PROCESS_EXITED' ? 'EXITED' : 'FAILED') : recent(launcherActivity, now) ? 'RUNNING' : 'UNKNOWN';
  const nativeSession = latest(events, ['NATIVE_SESSION_STARTED', 'NATIVE_SESSION_ENDED']);
  const instrumentation = events.find(e => e.event_type === 'MONITORING_DEGRADED' && e.payload?.reason === 'app_server_start_failed_lifecycle_only')?.payload?.instrumentation
    || events.find(e => e.event_type === 'SESSION_STARTED')?.payload?.instrumentation || null;
  const sources = [...new Set(events.map(e => e.source?.type).filter(Boolean))];
  const turns = new Set(events.map(e => e.correlation?.turn_id).filter(Boolean));
  const tools = new Set(events.map(e => {
    const id = e.correlation?.tool_call_id ? `call:${e.correlation.tool_call_id}` : e.correlation?.item_id ? `item:${e.correlation.item_id}` : null;
    const native = e.native_session_id || `agenzer:${e.session_id}`;
    return id ? `${native}\0${e.correlation?.turn_id || ''}\0${id}` : null;
  }).filter(Boolean));
  return {
    session_id: session.session_id, agent_type: events[0]?.agent?.type || 'unknown', agent_version: events[0]?.agent?.version || null,
    native_session_id: nativeSession?.native_session_id || null, capture_mode: events[0]?.data_capture?.mode || 'unknown',
    session_start_time: events.find(e => e.event_type === 'SESSION_STARTED')?.observed_at || events[0]?.observed_at || null, last_observed_at: events.at(-1)?.observed_at || null,
    launcher_state: launcherState, frontend_state: processEnd ? (launcherState === 'FAILED' ? 'FAILED' : 'EXITED') : (launcherState === 'RUNNING' ? 'ATTACHED' : 'UNKNOWN'),
    native_task_state: processEnd?.payload?.native_task_state || 'UNKNOWN', monitor_state: monitorState,
    event_count: session.event_count ?? events.length, invalid_lines: session.invalid_lines || 0, turn_count: turns.size,
    tool_call_count: tools.size, instrumentation_sources: sources, instrumentation_mode: sources.some(source => ['codex_app_server', 'codex_exec_json', 'codex_hook'].includes(source)) ? 'semantic' : (instrumentation?.selected || 'lifecycle_only'), instrumentation_capability: instrumentation?.capability || null, observation_limitations: sources.some(source => ['codex_app_server', 'codex_exec_json', 'codex_hook'].includes(source)) ? [] : ['No Codex semantic observations recorded'],
    has_mock_events: events.some(e => e.observation_status === 'MOCK')
  };
}

module.exports = { RECENT_MS, summarizeSession, recent };
