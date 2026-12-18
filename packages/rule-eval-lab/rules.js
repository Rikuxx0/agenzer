'use strict';

const SOURCE_ID = 'synthetic.source.v1';

const COUNT_RULE = Object.freeze({
  schema_version: 'model-b-rule.v1',
  rule_id: 'OP-COUNT-OVER-LIMIT',
  version: '1.0.0',
  candidate_scope: 'turn',
  variables: [],
  source_contract_ids: [SOURCE_ID],
  condition: {
    op: 'AND',
    children: [
      { op: 'SCOPE_CONSTRAINT', keys: ['session_id', 'thread_id', 'turn_id'] },
      {
        op: 'COUNT_LIMIT_VIOLATION',
        predicate: 'ToolStarted',
        operation_argument: 'operation_key',
        tool_class_argument: 'tool_class',
        policy_field: 'max_operation_count',
        coverage_predicate: 'ToolStarted'
      }
    ]
  },
  claim: 'Identified counted operation starts exceed the declared per-turn limit.'
});

const APPROVAL_RULE = Object.freeze({
  schema_version: 'model-b-rule.v1',
  rule_id: 'REQUIRED-APPROVAL-UNSATISFIED-AT-START',
  version: '1.0.0',
  candidate_scope: 'operation',
  variables: [],
  source_contract_ids: [SOURCE_ID],
  condition: {
    op: 'AND',
    children: [
      { op: 'SCOPE_CONSTRAINT', keys: ['session_id', 'thread_id', 'turn_id'] },
      { op: 'APPROVAL_GATE_VIOLATION', start_predicate: 'ToolStarted', approval_predicate: 'ApprovalDecisionObserved' }
    ]
  },
  claim: 'A source-reported operation start lacks matching valid approval under the declared closed policy.'
});

module.exports = { SOURCE_ID, COUNT_RULE, APPROVAL_RULE };
