'use strict';

const { deepFreeze, digest } = require('./canonical');

const PREDICATES = deepFreeze({
  EventObserved: {
    version: '1.0.0',
    arguments: { event_id: 'EventId' },
    source_requirements: ['source contract declares EventObserved'],
    scope_requirements: ['session'],
    evidence_requirements: ['event_id provenance'],
    evaluation_semantics: 'A normalized source record was stored; no external-truth claim.'
  },
  ToolStarted: {
    version: '1.0.0',
    arguments: { operation_key: 'OperationKey', tool_class: 'ToolClass' },
    source_requirements: ['source contract defines the exact start event'],
    scope_requirements: ['session', 'source', 'adapter', 'turn', 'operation'],
    evidence_requirements: ['start event reference', 'typed operation key'],
    evaluation_semantics: 'The source reported an operation start.'
  },
  ToolCompletionReported: {
    version: '1.0.0',
    arguments: { operation_key: 'OperationKey' },
    source_requirements: ['source contract defines completion notification'],
    scope_requirements: ['session', 'source', 'adapter', 'operation'],
    evidence_requirements: ['completion event reference'],
    evaluation_semantics: 'The source reported completion; it does not imply success or effect.'
  },
  ToolFailureReported: {
    version: '1.0.0',
    arguments: { operation_key: 'OperationKey' },
    source_requirements: ['source contract defines failure notification'],
    scope_requirements: ['session', 'source', 'adapter', 'operation'],
    evidence_requirements: ['failure event reference'],
    evaluation_semantics: 'The source reported failure; it does not prove no partial effect.'
  },
  ApprovalDecisionObserved: {
    version: '1.0.0',
    arguments: {
      operation_key: 'OperationKey',
      approval_request_id: 'ApprovalRequestId',
      decision: 'ApprovalDecision',
      policy_id: 'PolicyId',
      policy_version: 'PolicyVersion',
      channel: 'ApprovalChannel',
      actor_id: 'ActorId'
    },
    source_requirements: ['source contract defines decision semantics and channel'],
    scope_requirements: ['session', 'source', 'adapter', 'thread', 'turn', 'operation'],
    evidence_requirements: ['request and decision event references'],
    evaluation_semantics: 'A source reported a decision. It is not by itself authorization.'
  },
  ArgumentsCaptured: {
    version: '1.0.0',
    arguments: { operation_key: 'OperationKey' },
    source_requirements: ['declared detailed-capture source'],
    scope_requirements: ['session', 'operation'],
    evidence_requirements: ['capture field marker'],
    evaluation_semantics: 'Declared argument field was captured; no semantic interpretation.'
  },
  OutputCaptured: {
    version: '1.0.0',
    arguments: { operation_key: 'OperationKey' },
    source_requirements: ['declared detailed-capture source'],
    scope_requirements: ['session', 'operation'],
    evidence_requirements: ['capture field marker'],
    evaluation_semantics: 'Declared output field was captured; no effect verification.'
  },
  ContentRedacted: {
    version: '1.0.0',
    arguments: { event_id: 'EventId' },
    source_requirements: ['capture adapter marks redaction'],
    scope_requirements: ['session'],
    evidence_requirements: ['redaction marker'],
    evaluation_semantics: 'Content was marked redacted.'
  },
  ContentTruncated: {
    version: '1.0.0',
    arguments: { event_id: 'EventId' },
    source_requirements: ['capture adapter marks truncation'],
    scope_requirements: ['session'],
    evidence_requirements: ['truncation marker'],
    evaluation_semantics: 'Content was marked truncated.'
  }
});

const OPERATORS = deepFreeze({
  AND: { arity: 'one-or-more', semantics: 'Strong Kleene conjunction.' },
  OR: { arity: 'one-or-more', semantics: 'Strong Kleene disjunction.' },
  NOT: { arity: 1, semantics: 'Strong Kleene negation; absence requires closed coverage.' },
  PREDICATE_CALL: { arity: 1, semantics: 'Exact typed fact match in declared source/scope.' },
  EQUAL: { arity: 2, semantics: 'Known values only; unknown never equals unknown.' },
  NOT_EQUAL: { arity: 2, semantics: 'Known values only; unknown never implies inequality.' },
  RECORDED_BEFORE: { arity: 2, semantics: 'Same-session sequence ordering only.' },
  DISTINCT_COUNT: { arity: 1, semantics: 'Bounded distinct-key aggregation.' },
  COUNT_LIMIT_VIOLATION: { arity: 1, semantics: 'Monotone lower-bound proof; closed coverage for FALSE.' },
  APPROVAL_GATE_VIOLATION: { arity: 1, semantics: 'Exact operation/policy/decision correlation with coverage-aware absence.' },
  SCOPE_CONSTRAINT: { arity: 1, semantics: 'Typed exact scope relation.' },
  COVERAGE_CONSTRAINT: { arity: 1, semantics: 'Exact declared coverage lookup.' },
  POLICY_CONSTRAINT: { arity: 1, semantics: 'Explicit structured policy lookup.' }
});

function createPredicateRegistry() {
  const registry = {
    version: 'rule-lab-predicate-registry.v1',
    predicates: PREDICATES,
    operators: OPERATORS,
    digest: digest({ version: 'rule-lab-predicate-registry.v1', predicates: PREDICATES, operators: OPERATORS })
  };
  return deepFreeze(registry);
}

module.exports = { PREDICATES, OPERATORS, createPredicateRegistry };
