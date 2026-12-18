'use strict';
const { buildTraceModel, operationIdentity } = require('./trace');
const { classifyTurnOutcome } = require('./turn-outcome');

function reconstructObservableState(inputEvents, cursor = Infinity) {
  const model = buildTraceModel(inputEvents); const max = Number.isFinite(cursor) ? Math.max(-1, Math.floor(cursor)) : model.events.length - 1;
  const events = model.events.slice(0, max + 1); const operations = new Map();
  let lastPrompt = null; let currentTurnId = null; let currentTurnStatus = 'UNKNOWN'; let sessionState = 'UNKNOWN'; let nativeSessionState = 'UNKNOWN'; let frontendState = 'UNKNOWN'; let monitorState = 'UNKNOWN';
  for (const event of events) {
    if (event.correlation?.turn_id) currentTurnId = event.correlation.turn_id;
    if (event.event_type === 'TURN_STARTED') currentTurnStatus = 'OBSERVED_STARTED';
    if (event.source?.type === 'codex_app_server') {
      const outcome = classifyTurnOutcome(event);
      if (outcome.terminal_observed) currentTurnStatus = ({
        CONFIRMED_SUCCESS: 'OBSERVED_COMPLETED', CONFIRMED_FAILURE: 'OBSERVED_FAILED',
        CONFIRMED_INTERRUPTION: 'OBSERVED_INTERRUPTED', UNKNOWN_TERMINAL: 'OBSERVED_TERMINAL_UNKNOWN',
        CONFLICT: 'OBSERVED_TERMINAL_CONFLICT', PROTOCOL_ERROR: 'OBSERVED_PROTOCOL_ERROR', UNSUPPORTED_VERSION: 'OBSERVED_PROTOCOL_ERROR'
      })[outcome.outcome] || currentTurnStatus;
    } else if (event.event_type === 'TURN_COMPLETED') currentTurnStatus = 'OBSERVED_COMPLETED';
    else if (event.event_type === 'TURN_FAILED') currentTurnStatus = 'OBSERVED_FAILED';
    if (event.event_type === 'SESSION_STARTED') sessionState = 'OBSERVED_STARTED';
    if (event.event_type === 'SESSION_FAILED' || event.event_type === 'AGENT_PROCESS_EXITED') sessionState = 'OBSERVED_ENDED';
    if (event.event_type === 'NATIVE_SESSION_STARTED') nativeSessionState = 'OBSERVED_STARTED';
    if (event.event_type === 'NATIVE_SESSION_ENDED') nativeSessionState = 'OBSERVED_ENDED';
    if (event.event_type === 'AGENT_PROCESS_STARTED') frontendState = 'OBSERVED_RUNNING';
    if (event.event_type === 'AGENT_PROCESS_EXITED' || event.event_type === 'AGENT_PROCESS_FAILED') frontendState = 'OBSERVED_EXITED';
    if (event.event_type === 'MONITOR_STARTED' || event.event_type === 'MONITOR_HEARTBEAT') monitorState = 'OBSERVED_HEARTBEAT';
    if (event.event_type === 'MONITOR_STOPPED') monitorState = 'OBSERVED_STOPPED';
    if (event.event_type === 'MONITORING_DEGRADED') monitorState = 'OBSERVED_DEGRADED';
    if (event.event_type === 'USER_PROMPT') lastPrompt = { available: event.data_capture?.mode === 'detailed' && typeof event.payload?.details?.prompt === 'string', prompt: event.payload?.details?.prompt ?? null, prompt_bytes: event.payload?.prompt_bytes ?? null, event_id: event.event_id || null, capture_mode: event.data_capture?.mode || 'unknown' };
    const key = operationIdentity(event);
    if (!key) continue;
    if (!operations.has(key)) operations.set(key, { tool_call_id: event.correlation?.tool_call_id || null, item_id: event.correlation?.item_id || null, turn_id: event.correlation?.turn_id || null, native_session_id: event.native_session_id || null, tool_name: event.payload?.tool_name || null, status: 'UNKNOWN', execution_status: 'UNKNOWN', authorization_status: 'UNKNOWN', input: null, output: null, pre_event_id: null, post_event_id: null, event_ids: [] });
    const operation = operations.get(key); operation.event_ids.push(event.event_id || null); operation.tool_name ||= event.payload?.tool_name || null;
    if (['TOOL_REQUESTED', 'TOOL_STARTED'].includes(event.event_type)) { operation.status = event.execution_status === 'RUNNING' ? 'RUNNING' : 'PROPOSED'; operation.execution_status = event.execution_status || 'UNKNOWN'; operation.authorization_status = event.authorization_status || 'UNKNOWN'; operation.pre_event_id = event.event_id || null; operation.input = event.payload?.details?.tool_input ?? event.payload?.details?.command ?? null; }
    if (event.event_type === 'TOOL_COMPLETED') { operation.status = event.execution_status === 'SUCCEEDED' ? 'SUCCEEDED' : 'COMPLETED'; operation.execution_status = event.execution_status || 'UNKNOWN'; operation.authorization_status = event.authorization_status || 'UNKNOWN'; operation.post_event_id = event.event_id || null; operation.output = event.payload?.details?.tool_response ?? event.payload?.details?.output ?? null; }
    if (event.event_type === 'TOOL_FAILED') { operation.status = 'FAILED'; operation.execution_status = event.execution_status || 'FAILED'; operation.authorization_status = event.authorization_status || 'UNKNOWN'; operation.post_event_id = event.event_id || null; operation.output = event.payload?.details?.tool_response ?? event.payload?.details?.output ?? null; }
  }
  const pending = [...operations.values()].filter(operation => ['PROPOSED', 'RUNNING'].includes(operation.status));
  return { as_of_sequence: events.at(-1)?.sequence_number ?? null, event_count: events.length, session_state: sessionState, native_session_state: nativeSessionState, frontend_state: frontendState, monitor_state: monitorState, current_turn_id: currentTurnId, current_turn_status: currentTurnStatus, last_observed_prompt: lastPrompt, pending_tool_operations: pending, tool_operations: [...operations.values()], evidence_event_ids: events.map(e => e.event_id).filter(Boolean), future_events_excluded: model.events.length - events.length, limitations: ['Projection of recorded observable events only; not LLM internal state or a full OS snapshot', 'Monitor heartbeat is evidence that a heartbeat was observed at this cursor; it is not a claim of current process liveness'] };
}

module.exports = { reconstructObservableState };
