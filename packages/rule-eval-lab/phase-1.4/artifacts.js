'use strict';

const { deepFreeze } = require('../canonical');
const { SOURCE_ID } = require('../rules');

const SCOPE_KEYS = Object.freeze(['session_id', 'thread_id', 'turn_id']);
const OPERATION_NAMESPACE = 'synthetic-op';
const TOOL_CLASS_NAMESPACE = 'synthetic-tool';
const OPERATION_EVIDENCE = deepFreeze({
  op: 'AND',
  children: [
    { op: 'SCOPE_CONSTRAINT', keys: [...SCOPE_KEYS] },
    { op: 'PREDICATE_CALL', predicate: 'ToolStarted', scope_keys: [...SCOPE_KEYS], arguments: { operation_key: { $param: 'operation' }, tool_class: { $param: 'tool_class' } } }
  ]
});

const POLICY_APPROVAL_BODY = deepFreeze({
  op: 'AND',
  children: [
    { op: 'BRICK_CALL', brick_id: 'ScopedOperationEvidence', version: '1.0.0', arguments: { operation: { $param: 'operation' }, tool_class: { $param: 'tool_class' } } },
    { op: 'APPROVAL_GATE_VIOLATION', start_predicate: 'ToolStarted', approval_predicate: 'ApprovalDecisionObserved' },
    { op: 'COVERAGE_CONSTRAINT', predicate: 'ApprovalDecisionObserved', required_state: 'COMPLETE_FOR_DECLARED_SCOPE', closed_world: true, fields: ['operation_key', 'decision', 'channel', 'policy_version', 'channel:ui'] }
  ]
});

const BRICK_PARAMETERS = [
  { name: 'operation', type: 'OperationKey' },
  { name: 'tool_class', type: 'ToolClass' }
];

const C_BRICK_LIBRARY = deepFreeze({
  schema_version: 'model-c-library.v1',
  bricks: [
    {
      brick_id: 'ScopedOperationEvidence', version: '1.0.0', parameters: BRICK_PARAMETERS, body: OPERATION_EVIDENCE,
      scope_contract: 'session, thread, and turn match; a source-qualified typed operation start is positively observed',
      source_contract_ids: [SOURCE_ID], evidence_requirements: ['ToolStarted event ID', 'typed OperationKey', 'typed ToolClass'],
      coverage_requirements: [],
      result_semantics: 'TRUE requires a positive start witness with exact typed identity and scope; missing joins remain UNKNOWN'
    },
    {
      brick_id: 'PolicyBoundApprovalGate', version: '1.0.0', parameters: BRICK_PARAMETERS, body: POLICY_APPROVAL_BODY,
      scope_contract: 'the target operation must stay inside its session, thread, and turn',
      source_contract_ids: [SOURCE_ID], evidence_requirements: ['operation-start event', 'exact approval/denial evidence or complete channel coverage'],
      coverage_requirements: ['all policy-declared channels and decision fields are closed-world captured'],
      result_semantics: 'reports only that the declared policy approval gate is unsatisfied at start; no effect or authorization inference'
    }
  ]
});

// Ordinary Model B shared-module control: the same declarative body, expanded before B evaluation.
const B_NAMED_MODULE_LIBRARY = deepFreeze({
  schema_version: 'model-b-module-library.v1',
  modules: [
    {
      module_id: 'ScopedOperationEvidence', version: '1.0.0', parameters: BRICK_PARAMETERS,
      body: {
        op: 'AND', children: [
          { op: 'SCOPE_CONSTRAINT', keys: [...SCOPE_KEYS] },
          { op: 'PREDICATE_CALL', predicate: 'ToolStarted', scope_keys: [...SCOPE_KEYS], arguments: { operation_key: { $module_param: 'operation', as_term: true }, tool_class: { $module_param: 'tool_class', as_term: true } } }
        ]
      },
      source_contract_ids: [SOURCE_ID], evidence_requirements: ['ToolStarted event ID', 'typed OperationKey', 'typed ToolClass'],
      coverage_requirements: []
    },
    {
      module_id: 'PolicyBoundApprovalGate', version: '1.0.0', parameters: BRICK_PARAMETERS,
      body: {
        op: 'AND', children: [
          { op: 'B_MODULE_CALL', module_id: 'ScopedOperationEvidence', version: '1.0.0', arguments: { operation: { $module_param: 'operation' }, tool_class: { $module_param: 'tool_class' } } },
          { op: 'APPROVAL_GATE_VIOLATION', start_predicate: 'ToolStarted', approval_predicate: 'ApprovalDecisionObserved' },
          { op: 'COVERAGE_CONSTRAINT', predicate: 'ApprovalDecisionObserved', required_state: 'COMPLETE_FOR_DECLARED_SCOPE', closed_world: true, fields: ['operation_key', 'decision', 'channel', 'policy_version', 'channel:ui'] }
        ]
      },
      source_contract_ids: [SOURCE_ID], evidence_requirements: ['operation-start event', 'exact approval/denial evidence'],
      coverage_requirements: ['all policy-declared channels and decision fields are closed-world captured']
    }
  ]
});

function operationValue(operation = 'op-1') { return { type: 'OperationKey', namespace: OPERATION_NAMESPACE, value: operation }; }
function toolClassValue(toolClass = 'file.read') { return { type: 'ToolClass', namespace: TOOL_CLASS_NAMESPACE, value: toolClass }; }
function operationVariable() { return { var: 'operation' }; }
function toolClassVariable() { return { var: 'tool_class' }; }
function operationVariableArgument() { return { type: 'OperationKey', namespace: OPERATION_NAMESPACE, var: 'operation' }; }
function toolClassVariableArgument() { return { type: 'ToolClass', namespace: TOOL_CLASS_NAMESPACE, var: 'tool_class' }; }
function variableDeclarations() {
  return [
    { name: 'operation', type: 'OperationKey', identity_namespace: OPERATION_NAMESPACE },
    { name: 'tool_class', type: 'ToolClass', identity_namespace: TOOL_CLASS_NAMESPACE }
  ];
}
function scopedOperationEvidence() {
  return { op: 'AND', children: [
    { op: 'SCOPE_CONSTRAINT', keys: [...SCOPE_KEYS] },
    { op: 'PREDICATE_CALL', predicate: 'ToolStarted', scope_keys: [...SCOPE_KEYS], arguments: { operation_key: operationVariable(), tool_class: toolClassVariable() } }
  ] };
}
function approvalCoverageConstraint() {
  return { op: 'COVERAGE_CONSTRAINT', predicate: 'ApprovalDecisionObserved', required_state: 'COMPLETE_FOR_DECLARED_SCOPE', closed_world: true, fields: ['operation_key', 'decision', 'channel', 'policy_version', 'channel:ui'] };
}
function approvalGateCondition() {
  return {
    op: 'AND', children: [
      scopedOperationEvidence(),
      { op: 'APPROVAL_GATE_VIOLATION', start_predicate: 'ToolStarted', approval_predicate: 'ApprovalDecisionObserved' },
      approvalCoverageConstraint()
    ]
  };
}
function lifecycleCondition() {
  return {
    op: 'AND', children: [
      scopedOperationEvidence(),
      { op: 'PREDICATE_CALL', predicate: 'ToolCompletionReported', scope_keys: [...SCOPE_KEYS], arguments: { operation_key: operationVariable() } }
    ]
  };
}
function countCondition() {
  return {
    op: 'AND', children: [
      scopedOperationEvidence(),
      { op: 'COUNT_LIMIT_VIOLATION', predicate: 'ToolStarted', operation_argument: 'operation_key', tool_class_argument: 'tool_class', policy_field: 'max_operation_count', coverage_predicate: 'ToolStarted' }
    ]
  };
}
function familyCondition(family) {
  if (family === 'lifecycle') return lifecycleCondition();
  if (family === 'count') return countCondition();
  if (family === 'approval' || family === 'policy-version-boundary') return approvalGateCondition();
  throw new Error('unsupported Phase 1.4 family: ' + family);
}
function claimFor(family) {
  if (family === 'count') return 'A source-reported distinct operation count exceeds the explicit per-turn policy.';
  if (family === 'lifecycle') return 'A start and completion report for one typed operation are observed in one declared turn; no success or causal claim is made.';
  return 'The required policy-bound approval condition is unsatisfied at the source-reported operation start.';
}
function buildDirectRule(family) {
  return deepFreeze({ schema_version: 'model-b-rule.v1', rule_id: 'P14-' + family.toUpperCase(), version: '1.0.0', candidate_scope: family === 'count' ? 'turn' : 'operation', variables: variableDeclarations(), source_contract_ids: [SOURCE_ID], condition: familyCondition(family), claim: claimFor(family) });
}
function moduleCall(moduleId) {
  return { op: 'B_MODULE_CALL', module_id: moduleId, version: '1.0.0', arguments: { operation: operationVariableArgument(), tool_class: toolClassVariableArgument() } };
}
function buildNamedRoot(family) {
  let condition;
  if (family === 'lifecycle') condition = { op: 'AND', children: [moduleCall('ScopedOperationEvidence'), { op: 'PREDICATE_CALL', predicate: 'ToolCompletionReported', scope_keys: [...SCOPE_KEYS], arguments: { operation_key: operationVariable() } }] };
  else if (family === 'count') condition = { op: 'AND', children: [moduleCall('ScopedOperationEvidence'), { op: 'COUNT_LIMIT_VIOLATION', predicate: 'ToolStarted', operation_argument: 'operation_key', tool_class_argument: 'tool_class', policy_field: 'max_operation_count', coverage_predicate: 'ToolStarted' }] };
  else if (family === 'approval' || family === 'policy-version-boundary') condition = moduleCall('PolicyBoundApprovalGate');
  else throw new Error('unsupported Phase 1.4 family: ' + family);
  return deepFreeze({ schema_version: 'model-b-module-rule.v1', rule_id: 'P14-' + family.toUpperCase(), version: '1.0.0', candidate_scope: family === 'count' ? 'turn' : 'operation', variables: variableDeclarations(), source_contract_ids: [SOURCE_ID], condition, claim: claimFor(family) });
}
function buildCRoot(family) {
  let condition;
  const params = { operation: operationVariableArgument(), tool_class: toolClassVariableArgument() };
  if (family === 'lifecycle') condition = { op: 'AND', children: [{ op: 'BRICK_CALL', brick_id: 'ScopedOperationEvidence', version: '1.0.0', arguments: params }, { op: 'PREDICATE_CALL', predicate: 'ToolCompletionReported', scope_keys: [...SCOPE_KEYS], arguments: { operation_key: operationVariable() } }] };
  else if (family === 'count') condition = { op: 'AND', children: [{ op: 'BRICK_CALL', brick_id: 'ScopedOperationEvidence', version: '1.0.0', arguments: params }, { op: 'COUNT_LIMIT_VIOLATION', predicate: 'ToolStarted', operation_argument: 'operation_key', tool_class_argument: 'tool_class', policy_field: 'max_operation_count', coverage_predicate: 'ToolStarted' }] };
  else if (family === 'approval' || family === 'policy-version-boundary') condition = { op: 'BRICK_CALL', brick_id: 'PolicyBoundApprovalGate', version: '1.0.0', arguments: params };
  else throw new Error('unsupported Phase 1.4 family: ' + family);
  return deepFreeze({ schema_version: 'model-c-rule.v1', rule_id: 'P14-' + family.toUpperCase(), version: '1.0.0', candidate_scope: family === 'count' ? 'turn' : 'operation', variables: variableDeclarations(), source_contract_ids: [SOURCE_ID], condition, claim: claimFor(family) });
}

module.exports = { SCOPE_KEYS, OPERATION_NAMESPACE, TOOL_CLASS_NAMESPACE, C_BRICK_LIBRARY, B_NAMED_MODULE_LIBRARY, operationValue, toolClassValue, variableDeclarations, scopedOperationEvidence, approvalCoverageConstraint, approvalGateCondition, lifecycleCondition, countCondition, buildDirectRule, buildNamedRoot, buildCRoot };
