'use strict';

const { digest, stableStringify } = require('./canonical');
const { PREDICATES, OPERATORS } = require('./registry');

class InputValidationError extends Error {
  constructor(message, code = 'INPUT_INVALID') {
    super(message);
    this.name = 'InputValidationError';
    this.code = code;
  }
}
class UnsupportedPredicateError extends Error {
  constructor(name) {
    super('Unsupported predicate: ' + name);
    this.name = 'UnsupportedPredicateError';
    this.code = 'PREDICATE_UNSUPPORTED';
  }
}
class RuleValidationError extends Error {
  constructor(message, code = 'RULE_INVALID') {
    super(message);
    this.name = 'RuleValidationError';
    this.code = code;
  }
}
class BrickCompileError extends Error {
  constructor(message, code = 'BRICK_COMPILE_INVALID') {
    super(message);
    this.name = 'BrickCompileError';
    this.code = code;
  }
}

function assert(condition, message, ErrorType = InputValidationError, code) {
  if (!condition) throw new ErrorType(message, code);
}
function exactKeys(value, allowed, path, ErrorType = InputValidationError) {
  assert(value && typeof value === 'object' && !Array.isArray(value), path + ' must be an object', ErrorType);
  const unknown = Object.keys(value).filter(key => !allowed.includes(key));
  assert(unknown.length === 0, path + ' has unknown fields: ' + unknown.join(','), ErrorType);
}
function string(value, path, ErrorType = InputValidationError) {
  assert(typeof value === 'string' && value.length > 0 && value.length <= 512, path + ' must be a non-empty bounded string', ErrorType);
}
function integer(value, path, minimum = 0, ErrorType = InputValidationError) {
  assert(Number.isSafeInteger(value) && value >= minimum, path + ' must be a safe integer >= ' + minimum, ErrorType);
}
function array(value, path, ErrorType = InputValidationError) {
  assert(Array.isArray(value), path + ' must be an array', ErrorType);
}
function enumValue(value, values, path, ErrorType = InputValidationError) {
  assert(values.includes(value), path + ' has unsupported value', ErrorType);
}
function isKnown(value) {
  return value && value.known !== false;
}
function validateTyped(value, expectedType, path, ErrorType = InputValidationError) {
  exactKeys(value, ['type', 'namespace', 'known', 'reason', 'value'], path, ErrorType);
  assert(value.type === expectedType, path + '.type must be ' + expectedType, ErrorType, 'TYPE_MISMATCH');
  if (value.known === false) {
    string(value.namespace, path + '.namespace', ErrorType);
    string(value.reason, path + '.reason', ErrorType);
    assert(!Object.hasOwn(value, 'value'), path + ' unknown value must not contain a value', ErrorType);
    return;
  }
  assert(value.known === undefined || value.known === true, path + '.known must be boolean', ErrorType);
  if (expectedType.endsWith('Id') || expectedType === 'OperationKey' || expectedType === 'ApprovalRequestId' || expectedType === 'ActorId') {
    string(value.namespace, path + '.namespace', ErrorType);
  }
  const primitive = typeof value.value;
  assert(value.value !== undefined && value.value !== null && ['string', 'number', 'boolean'].includes(primitive), path + '.value must be a JSON primitive', ErrorType);
  if (primitive === 'number') assert(Number.isFinite(value.value), path + '.value must be finite', ErrorType);
  if (['EventId', 'SessionId', 'ConnectionId', 'ThreadId', 'TurnId', 'OperationKey', 'ApprovalRequestId', 'ActorId', 'PolicyId', 'PolicyVersion', 'ToolClass', 'ApprovalChannel'].includes(expectedType)) {
    assert(primitive === 'string', path + '.value must be a string for ' + expectedType, ErrorType, 'TYPE_MISMATCH');
  }
}
function typedEqual(a, b) {
  if (!isKnown(a) || !isKnown(b)) return undefined;
  return a.type === b.type && (a.namespace || null) === (b.namespace || null) && stableStringify(a.value) === stableStringify(b.value);
}
function scopeEqual(a, b, keys) {
  for (const key of keys) {
    const left = a[key] ?? null;
    const right = b[key] ?? null;
    if (!left || !right || !isKnown(left) || !isKnown(right)) return undefined;
    const equal = typedEqual(left, right);
    if (equal !== true) return equal;
  }
  if (a.source_type !== b.source_type || a.adapter_version !== b.adapter_version) return false;
  return true;
}
function validateScope(scope, path, { allowOperationNull = true } = {}) {
  exactKeys(scope, ['session_id', 'source_type', 'adapter_version', 'connection_id', 'thread_id', 'turn_id', 'operation_id'], path);
  validateTyped(scope.session_id, 'SessionId', path + '.session_id');
  string(scope.source_type, path + '.source_type');
  string(scope.adapter_version, path + '.adapter_version');
  const optional = [
    ['connection_id', 'ConnectionId'],
    ['thread_id', 'ThreadId'],
    ['turn_id', 'TurnId'],
    ['operation_id', 'OperationKey']
  ];
  for (const [key, type] of optional) {
    if (scope[key] !== null && scope[key] !== undefined) validateTyped(scope[key], type, path + '.' + key);
    else if (key === 'operation_id' && !allowOperationNull) assert(false, path + '.operation_id is required', InputValidationError);
  }
}
function validateSourceContracts(contracts) {
  array(contracts, 'source_contracts');
  const ids = new Set();
  for (const [i, contract] of contracts.entries()) {
    const path = 'source_contracts[' + i + ']';
    exactKeys(contract, ['contract_id', 'version', 'source_type', 'adapter_version', 'predicate_semantics', 'closed_world_predicates'], path);
    string(contract.contract_id, path + '.contract_id');
    string(contract.version, path + '.version');
    string(contract.source_type, path + '.source_type');
    string(contract.adapter_version, path + '.adapter_version');
    assert(!ids.has(contract.contract_id), 'duplicate source contract id: ' + contract.contract_id);
    ids.add(contract.contract_id);
    exactKeys(contract.predicate_semantics, Object.keys(contract.predicate_semantics || {}), path + '.predicate_semantics');
    for (const [name, meaning] of Object.entries(contract.predicate_semantics || {})) {
      if (!PREDICATES[name]) throw new UnsupportedPredicateError(name);
      string(meaning, path + '.predicate_semantics.' + name);
    }
    array(contract.closed_world_predicates, path + '.closed_world_predicates');
    for (const name of contract.closed_world_predicates) {
      if (!PREDICATES[name]) throw new UnsupportedPredicateError(name);
    }
  }
  return new Map(contracts.map(contract => [contract.contract_id, contract]));
}
function validateFact(fact, index, contracts) {
  const path = 'facts[' + index + ']';
  exactKeys(fact, ['fact_id', 'predicate', 'arguments', 'scope', 'time_context', 'epistemic_class', 'provenance', 'coverage', 'validity'], path);
  string(fact.fact_id, path + '.fact_id');
  string(fact.predicate, path + '.predicate');
  const def = PREDICATES[fact.predicate];
  if (!def) throw new UnsupportedPredicateError(fact.predicate);
  exactKeys(fact.arguments, Object.keys(def.arguments), path + '.arguments');
  const expectedArgs = Object.keys(def.arguments);
  assert(expectedArgs.every(name => Object.hasOwn(fact.arguments, name)), path + '.arguments missing required keys');
  for (const [name, type] of Object.entries(def.arguments)) validateTyped(fact.arguments[name], type, path + '.arguments.' + name);
  validateScope(fact.scope, path + '.scope');
  exactKeys(fact.time_context, ['sequence_number', 'observed_at', 'occurred_at'], path + '.time_context');
  if (fact.time_context.sequence_number !== null) integer(fact.time_context.sequence_number, path + '.time_context.sequence_number', 0);
  for (const key of ['observed_at', 'occurred_at']) {
    assert(fact.time_context[key] === null || (typeof fact.time_context[key] === 'string' && !Number.isNaN(Date.parse(fact.time_context[key]))), path + '.time_context.' + key + ' must be valid timestamp or null');
  }
  enumValue(fact.epistemic_class, ['OBSERVED', 'DETERMINISTICALLY_DERIVED', 'SEMANTICALLY_INFERRED', 'EXTERNALLY_VERIFIED'], path + '.epistemic_class');
  exactKeys(fact.provenance, ['event_ids', 'source_contract_id', 'source_type', 'adapter_version'], path + '.provenance');
  array(fact.provenance.event_ids, path + '.provenance.event_ids');
  assert(fact.provenance.event_ids.length > 0, path + '.provenance.event_ids must be non-empty');
  for (const eventId of fact.provenance.event_ids) string(eventId, path + '.provenance.event_ids[]');
  string(fact.provenance.source_contract_id, path + '.provenance.source_contract_id');
  string(fact.provenance.source_type, path + '.provenance.source_type');
  string(fact.provenance.adapter_version, path + '.provenance.adapter_version');
  const contract = contracts.get(fact.provenance.source_contract_id);
  assert(contract, path + ' references unknown source contract', InputValidationError, 'SOURCE_CONTRACT_UNKNOWN');
  assert(contract.source_type === fact.provenance.source_type && contract.adapter_version === fact.provenance.adapter_version, path + ' source contract mismatch', InputValidationError, 'SOURCE_CONTRACT_MISMATCH');
  assert(Object.hasOwn(contract.predicate_semantics, fact.predicate), path + ' predicate has no declared source semantics', InputValidationError, 'SOURCE_PREDICATE_UNSUPPORTED');
  assert(fact.scope.source_type === contract.source_type && fact.scope.adapter_version === contract.adapter_version, path + ' scope source contract mismatch');
  exactKeys(fact.coverage, ['state', 'capture_mode', 'redacted', 'truncated', 'gap'], path + '.coverage');
  enumValue(fact.coverage.state, ['COMPLETE_FOR_DECLARED_SCOPE', 'GAPPED', 'WINDOWED', 'PARTIAL_CAPTURE', 'UNSUPPORTED', 'UNKNOWN', 'CONFLICT'], path + '.coverage.state');
  enumValue(fact.coverage.capture_mode, ['metadata', 'detailed', 'mixed', 'unknown'], path + '.coverage.capture_mode');
  for (const key of ['redacted', 'truncated', 'gap']) assert(typeof fact.coverage[key] === 'boolean', path + '.coverage.' + key + ' must be boolean');
  exactKeys(fact.validity, ['state', 'valid_from_sequence', 'valid_until_sequence'], path + '.validity');
  enumValue(fact.validity.state, ['POINT_IN_TIME', 'BOUNDED', 'UNKNOWN'], path + '.validity.state');
  for (const key of ['valid_from_sequence', 'valid_until_sequence']) {
    assert(fact.validity[key] === null || Number.isSafeInteger(fact.validity[key]), path + '.validity.' + key + ' must be integer or null');
  }
}
function validatePolicy(policy, index) {
  const path = 'policies[' + index + ']';
  exactKeys(policy, ['policy_id', 'version', 'digest', 'authority', 'scope', 'max_operation_count', 'count_predicate', 'count_tool_classes', 'approval_required', 'approval_channels', 'required_actor_id', 'valid_from_sequence', 'valid_until_sequence'], path);
  string(policy.policy_id, path + '.policy_id');
  string(policy.version, path + '.version');
  string(policy.digest, path + '.digest');
  enumValue(policy.authority, ['RESEARCHER_AUTHORED'], path + '.authority');
  validateScope(policy.scope, path + '.scope');
  integer(policy.max_operation_count, path + '.max_operation_count');
  string(policy.count_predicate, path + '.count_predicate');
  if (!PREDICATES[policy.count_predicate]) throw new UnsupportedPredicateError(policy.count_predicate);
  array(policy.count_tool_classes, path + '.count_tool_classes');
  for (const value of policy.count_tool_classes) string(value, path + '.count_tool_classes[]');
  assert(typeof policy.approval_required === 'boolean', path + '.approval_required must be boolean');
  array(policy.approval_channels, path + '.approval_channels');
  for (const value of policy.approval_channels) string(value, path + '.approval_channels[]');
  if (policy.required_actor_id !== null) validateTyped(policy.required_actor_id, 'ActorId', path + '.required_actor_id');
  for (const key of ['valid_from_sequence', 'valid_until_sequence']) {
    assert(policy[key] === null || Number.isSafeInteger(policy[key]), path + '.' + key + ' must be integer or null');
  }
  const { digest: supplied, ...withoutDigest } = policy;
  assert(digest(withoutDigest) === supplied, path + '.digest does not match canonical policy', InputValidationError, 'POLICY_DIGEST_MISMATCH');
}
function validateCoverage(entry, index, contracts) {
  const path = 'coverage[' + index + ']';
  exactKeys(entry, ['coverage_id', 'predicate', 'source_contract_id', 'scope', 'state', 'closed_world', 'fields'], path);
  string(entry.coverage_id, path + '.coverage_id');
  string(entry.predicate, path + '.predicate');
  if (!PREDICATES[entry.predicate]) throw new UnsupportedPredicateError(entry.predicate);
  string(entry.source_contract_id, path + '.source_contract_id');
  assert(contracts.has(entry.source_contract_id), path + ' references unknown source contract');
  validateScope(entry.scope, path + '.scope');
  enumValue(entry.state, ['COMPLETE_FOR_DECLARED_SCOPE', 'GAPPED', 'WINDOWED', 'PARTIAL_CAPTURE', 'UNSUPPORTED', 'UNKNOWN', 'CONFLICT'], path + '.state');
  assert(typeof entry.closed_world === 'boolean', path + '.closed_world must be boolean');
  array(entry.fields, path + '.fields');
  for (const field of entry.fields) string(field, path + '.fields[]');
}
function validateScopeInstance(instance, index, policies) {
  const path = 'scope_instances[' + index + ']';
  exactKeys(instance, ['scope_id', 'scope_kind', 'scope', 'policy_id', 'bindings'], path);
  string(instance.scope_id, path + '.scope_id');
  enumValue(instance.scope_kind, ['turn', 'operation'], path + '.scope_kind');
  validateScope(instance.scope, path + '.scope');
  assert(instance.scope.session_id && isKnown(instance.scope.session_id), path + '.scope.session_id must be known');
  string(instance.policy_id, path + '.policy_id');
  assert(policies.has(instance.policy_id), path + ' references unknown policy');
  exactKeys(instance.bindings, Object.keys(instance.bindings || {}), path + '.bindings');
  for (const [name, value] of Object.entries(instance.bindings || {})) {
    string(name, path + '.bindings.' + name);
    validateTyped(value, value.type, path + '.bindings.' + name);
  }
  if (instance.scope_kind === 'turn') {
    assert(instance.scope.turn_id && isKnown(instance.scope.turn_id), path + ' turn scope requires known turn_id');
  }
  if (instance.scope_kind === 'operation') {
    assert(instance.scope.operation_id && isKnown(instance.scope.operation_id), path + ' operation scope requires known operation_id');
  }
}
function validateInput(input) {
  exactKeys(input, ['schema_version', 'source_contracts', 'facts', 'policies', 'coverage', 'scope_instances'], 'input');
  assert(input.schema_version === 'rule-lab-input.v1', 'unsupported input schema version', InputValidationError, 'INPUT_VERSION_UNSUPPORTED');
  const contracts = validateSourceContracts(input.source_contracts);
  array(input.facts, 'facts');
  const factIds = new Map();
  const normalizedFacts = [];
  for (const [i, fact] of input.facts.entries()) {
    validateFact(fact, i, contracts);
    const previous = factIds.get(fact.fact_id);
    if (previous && stableStringify(previous) !== stableStringify(fact)) {
      throw new InputValidationError('fact_id has conflicting payload: ' + fact.fact_id, 'FACT_ID_CONFLICT');
    }
    if (!previous) {
      factIds.set(fact.fact_id, fact);
      normalizedFacts.push(fact);
    }
  }
  array(input.policies, 'policies');
  const policies = new Map();
  for (const [i, policy] of input.policies.entries()) {
    validatePolicy(policy, i);
    assert(!policies.has(policy.policy_id), 'duplicate policy_id: ' + policy.policy_id);
    policies.set(policy.policy_id, policy);
  }
  array(input.coverage, 'coverage');
  const coverageIds = new Set();
  for (const [i, entry] of input.coverage.entries()) {
    validateCoverage(entry, i, contracts);
    assert(!coverageIds.has(entry.coverage_id), 'duplicate coverage_id: ' + entry.coverage_id);
    coverageIds.add(entry.coverage_id);
  }
  array(input.scope_instances, 'scope_instances');
  const scopeIds = new Set();
  for (const [i, instance] of input.scope_instances.entries()) {
    validateScopeInstance(instance, i, policies);
    assert(!scopeIds.has(instance.scope_id), 'duplicate scope_id: ' + instance.scope_id);
    scopeIds.add(instance.scope_id);
  }
  return { contracts, facts: normalizedFacts, policies, raw: input };
}
function validateOperatorName(name, path) {
  if (!OPERATORS[name]) throw new RuleValidationError(path + ' uses unsupported operator ' + name, 'OPERATOR_UNSUPPORTED');
}
function validateRule(rule, registry = { predicates: PREDICATES, operators: OPERATORS }) {
  exactKeys(rule, ['schema_version', 'rule_id', 'version', 'candidate_scope', 'variables', 'source_contract_ids', 'condition', 'claim'], 'rule', RuleValidationError);
  assert(rule.schema_version === 'model-b-rule.v1', 'unsupported Model B rule version', RuleValidationError, 'RULE_VERSION_UNSUPPORTED');
  string(rule.rule_id, 'rule.rule_id', RuleValidationError);
  string(rule.version, 'rule.version', RuleValidationError);
  enumValue(rule.candidate_scope, ['turn', 'operation'], 'rule.candidate_scope', RuleValidationError);
  array(rule.variables, 'rule.variables', RuleValidationError);
  const variableNames = new Map();
  for (const [i, variable] of rule.variables.entries()) {
    exactKeys(variable, ['name', 'type', 'identity_namespace'], 'rule.variables[' + i + ']', RuleValidationError);
    string(variable.name, 'variable.name', RuleValidationError);
    string(variable.type, 'variable.type', RuleValidationError);
    assert(variableNames.has(variable.name) === false, 'duplicate rule variable ' + variable.name, RuleValidationError);
    variableNames.set(variable.name, variable);
  }
  array(rule.source_contract_ids, 'rule.source_contract_ids', RuleValidationError);
  for (const id of rule.source_contract_ids) string(id, 'rule.source_contract_ids[]', RuleValidationError);
  string(rule.claim, 'rule.claim', RuleValidationError);
  function visit(node, path) {
    assert(node && typeof node === 'object' && !Array.isArray(node), path + ' must be an AST object', RuleValidationError);
    validateOperatorName(node.op, path);
    const keys = {
      AND: ['op', 'children'], OR: ['op', 'children'], NOT: ['op', 'child'],
      PREDICATE_CALL: ['op', 'predicate', 'arguments', 'scope_keys'],
      EQUAL: ['op', 'left', 'right'], NOT_EQUAL: ['op', 'left', 'right'],
      RECORDED_BEFORE: ['op', 'left_fact', 'right_fact'],
      DISTINCT_COUNT: ['op', 'predicate', 'argument', 'filter', 'comparison', 'threshold', 'policy_field', 'coverage_predicate'],
      COUNT_LIMIT_VIOLATION: ['op', 'predicate', 'operation_argument', 'tool_class_argument', 'policy_field', 'coverage_predicate'],
      APPROVAL_GATE_VIOLATION: ['op', 'start_predicate', 'approval_predicate'],
      SCOPE_CONSTRAINT: ['op', 'keys'],
      COVERAGE_CONSTRAINT: ['op', 'predicate', 'required_state', 'closed_world', 'fields'],
      POLICY_CONSTRAINT: ['op', 'field', 'comparison', 'value']
    }[node.op];
    exactKeys(node, keys, path, RuleValidationError);
    if (node.op === 'AND' || node.op === 'OR') {
      array(node.children, path + '.children', RuleValidationError);
      assert(node.children.length > 0, path + ' requires children', RuleValidationError);
      node.children.forEach((child, index) => visit(child, path + '.children[' + index + ']'));
    } else if (node.op === 'NOT') visit(node.child, path + '.child');
    else if (node.op === 'PREDICATE_CALL') {
      const def = registry.predicates[node.predicate];
      if (!def) throw new UnsupportedPredicateError(node.predicate);
      exactKeys(node.arguments, Object.keys(def.arguments), path + '.arguments', RuleValidationError);
      assert(Object.keys(def.arguments).every(k => Object.hasOwn(node.arguments, k)), path + ' predicate args incomplete', RuleValidationError);
      array(node.scope_keys, path + '.scope_keys', RuleValidationError);
    } else if (node.op === 'DISTINCT_COUNT') {
      const def = registry.predicates[node.predicate];
      if (!def) throw new UnsupportedPredicateError(node.predicate);
      string(node.argument, path + '.argument', RuleValidationError);
      enumValue(node.comparison, ['gt', 'gte', 'eq', 'lte', 'lt'], path + '.comparison', RuleValidationError);
      assert(Number.isSafeInteger(node.threshold) || typeof node.threshold === 'object', path + '.threshold invalid', RuleValidationError);
      if (node.policy_field !== null) string(node.policy_field, path + '.policy_field', RuleValidationError);
      if (node.coverage_predicate !== null) string(node.coverage_predicate, path + '.coverage_predicate', RuleValidationError);
    } else if (node.op === 'COUNT_LIMIT_VIOLATION') {
      const def = registry.predicates[node.predicate];
      if (!def) throw new UnsupportedPredicateError(node.predicate);
      string(node.operation_argument, path + '.operation_argument', RuleValidationError);
      string(node.tool_class_argument, path + '.tool_class_argument', RuleValidationError);
      string(node.policy_field, path + '.policy_field', RuleValidationError);
      string(node.coverage_predicate, path + '.coverage_predicate', RuleValidationError);
      assert(def.arguments[node.operation_argument] === 'OperationKey', path + ' operation_argument must name an OperationKey argument', RuleValidationError);
      assert(def.arguments[node.tool_class_argument] === 'ToolClass', path + ' tool_class_argument must name a ToolClass argument', RuleValidationError);
      assert(node.policy_field === 'max_operation_count' && node.coverage_predicate === node.predicate, path + ' count selector/policy/coverage contract mismatch', RuleValidationError);
    } else if (node.op === 'APPROVAL_GATE_VIOLATION') {
      const start = registry.predicates[node.start_predicate];
      const approval = registry.predicates[node.approval_predicate];
      if (!start) throw new UnsupportedPredicateError(node.start_predicate);
      if (!approval) throw new UnsupportedPredicateError(node.approval_predicate);
      assert(start.arguments.operation_key === 'OperationKey', path + ' start predicate must expose operation_key', RuleValidationError);
      assert(approval.arguments.operation_key === 'OperationKey' && approval.arguments.policy_version === 'PolicyVersion' && approval.arguments.decision === 'ApprovalDecision', path + ' approval predicate lacks required correlation fields', RuleValidationError);
    } else if (node.op === 'SCOPE_CONSTRAINT') {
      array(node.keys, path + '.keys', RuleValidationError);
    } else if (node.op === 'COVERAGE_CONSTRAINT') {
      if (!registry.predicates[node.predicate]) throw new UnsupportedPredicateError(node.predicate);
      enumValue(node.required_state, ['COMPLETE_FOR_DECLARED_SCOPE'], path + '.required_state', RuleValidationError);
      assert(typeof node.closed_world === 'boolean', path + '.closed_world must be boolean', RuleValidationError);
      array(node.fields, path + '.fields', RuleValidationError);
      node.fields.forEach((field, index) => string(field, path + '.fields[' + index + ']', RuleValidationError));
    } else if (node.op === 'RECORDED_BEFORE') {
      string(node.left_fact, path + '.left_fact', RuleValidationError);
      string(node.right_fact, path + '.right_fact', RuleValidationError);
    } else if (node.op === 'POLICY_CONSTRAINT') {
      string(node.field, path + '.field', RuleValidationError);
      enumValue(node.comparison, ['eq', 'neq', 'gt', 'gte', 'lte', 'lt', 'truthy'], path + '.comparison', RuleValidationError);
    }
  }
  visit(rule.condition, 'rule.condition');
  return rule;
}

module.exports = {
  InputValidationError,
  UnsupportedPredicateError,
  RuleValidationError,
  BrickCompileError,
  validateInput,
  validateRule,
  validateTyped,
  typedEqual,
  scopeEqual,
  isKnown,
  exactKeys,
  string,
  array,
  integer,
  assert
};
