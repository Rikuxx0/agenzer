'use strict';

const crypto = require('node:crypto');

function controllerEvent(sessionId, eventType, { threadId = null, turnId = null, itemId = null, payload, observedAt = new Date().toISOString() }) {
  return {
    schema_version: '0.2.0', event_id: crypto.randomUUID(), session_id: sessionId,
    native_session_id: threadId, sequence_number: 0, occurred_at: null, observed_at: observedAt,
    agent: { type: 'agenzer-controller', version: '0.1.0' },
    source: { type: 'agenzer.controller', native_event_id: null, adapter_version: '0.1.0' },
    event_type: eventType,
    correlation: { turn_id: turnId, tool_call_id: itemId, item_id: itemId, parent_event_id: null },
    payload, execution_status: payload.enforcement_status || 'OBSERVED', authorization_status: payload.authorization_decision || 'UNKNOWN', observation_status: 'OBSERVED',
    data_capture: { mode: 'metadata', redacted: true, truncated: false },
    metadata: { collector: 'runtime_security_controller' }
  };
}

function decisionPayload({ result, sessionId, connectionId, requestId, threadId, turnId, itemId, approvalEventId, policy, contextDigest, coverage }) {
  return {
    decision_id: crypto.randomUUID(), session_id: sessionId, connection_id: connectionId,
    thread_id: threadId, turn_id: turnId, item_id: itemId, rpc_request_id: requestId,
    anchor_event_id: approvalEventId || null, prediction_id: null,
    authorization_context_digest: contextDigest || null,
    policy_id: policy?.policy_id || null, policy_version: policy?.policy_version || null,
    authorization_decision: result.authorization_decision, decision: result.decision,
    decision_reason: result.decision_reason, operation: result.operation, target: result.target,
    coverage, enforcement_status: result.enforcement_status, experimental: true,
    created_at: new Date().toISOString()
  };
}

module.exports = { controllerEvent, decisionPayload };
