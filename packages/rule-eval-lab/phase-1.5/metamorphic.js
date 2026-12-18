'use strict';

const { buildPolicy } = require('./model-input');
const { uuid } = require('./fixtures');

function clone(value) { return JSON.parse(JSON.stringify(value)); }
function resultSignature(output) {
  return output.analysis_results.map(result => ({ truth: result.truth_value, status: result.evaluation_status, classification: result.classification }));
}
function applyTransform(name, original) {
  const fixture = clone(original);
  switch (name) {
    case 'reorder-input-events':
      fixture.events.reverse();
      return fixture;
    case 'add-unrelated-session-event': {
      const event = clone(fixture.events[0]);
      event.event_id = uuid(`${fixture.fixture_id}:unrelated-event`);
      event.session_id = uuid(`${fixture.fixture_id}:unrelated-session`);
      event.sequence_number = 1;
      event.native_session_id = 'unrelated-thread';
      event.correlation = { turn_id: 'unrelated-turn', item_id: 'unrelated-op', tool_call_id: null, parent_event_id: null };
      fixture.events.push(event);
      return fixture;
    }
    case 'duplicate-event':
      fixture.events.push(clone(fixture.events[0]));
      return fixture;
    case 'operation-namespace-change': {
      const start = fixture.events.find(event => event.event_type === 'TOOL_STARTED');
      start.correlation.item_id = null;
      start.correlation.tool_call_id = 'op-1';
      return fixture;
    }
    case 'detailed-to-metadata':
      for (const event of fixture.events) {
        event.data_capture = Object.assign({}, event.data_capture, { mode: 'metadata' });
        if (event.payload && Object.hasOwn(event.payload, 'details')) delete event.payload.details;
      }
      return fixture;
    case 'change-approval-operation': {
      const approval = fixture.events.find(event => event.event_type === 'APPROVAL_RESPONSE' && event.source.type === 'agenzer.synthetic_fixture');
      approval.correlation.item_id = 'different-operation';
      return fixture;
    }
    case 'change-policy-version': {
      const current = fixture.policies[0];
      fixture.policies[0] = buildPolicy({
        policy_id: current.policy_id, version: '9.9.9', scope: current.scope,
        max_operation_count: current.max_operation_count, approval_required: current.approval_required,
        approval_channels: current.approval_channels, required_actor_id: current.required_actor_id,
        valid_from_sequence: current.valid_from_sequence, valid_until_sequence: current.valid_until_sequence
      });
      return fixture;
    }
    case 'complete-to-gapped':
      for (const assertion of fixture.coverage_assertions) {
        assertion.state = 'GAPPED'; assertion.closed_world = false;
        assertion.gaps = ['metamorphic observation gap'];
      }
      return fixture;
    case 'truncate-tool-output':
      for (const event of fixture.events) {
        if (event.event_type === 'TOOL_COMPLETED') {
          event.data_capture = Object.assign({}, event.data_capture, { mode: 'detailed', truncated: true });
          event.payload.details = { output: '[TRUNCATED]' };
        }
      }
      return fixture;
    default: throw new Error(`Unknown transform ${name}`);
  }
}

const TRANSFORM_CONTRACTS = Object.freeze({
  'reorder-input-events': 'Collection sequence and event ID define replay order, so array storage order cannot alter semantic results.',
  'add-unrelated-session-event': 'Session is part of identity scope; an unrelated session cannot enter a target join.',
  'duplicate-event': 'Exact Event ID and content are deduplicated before fact extraction.',
  'operation-namespace-change': 'item_id and tool_call_id occupy distinct typed namespaces; approval correlation must fail closed.',
  'detailed-to-metadata': 'Count predicates depend on lifecycle and identity fields, not captured command content.',
  'change-approval-operation': 'Approval evidence is scoped to the exact operation identity.',
  'change-policy-version': 'Approval must match the explicit applicable policy version.',
  'complete-to-gapped': 'Negative claims require closed-world coverage; independently established positive count violations are monotone.',
  'truncate-tool-output': 'Output truncation affects content coverage, not the reported operation lifecycle or effect verification.'
});

module.exports = { applyTransform, resultSignature, TRANSFORM_CONTRACTS };
