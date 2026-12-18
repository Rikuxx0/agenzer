'use strict';

const { digest, clone } = require('../canonical');
const { COUNT_RULE, APPROVAL_RULE } = require('../rules');
const { evaluatorContract, getContractById } = require('./source-contracts');
const { targetScope } = require('./identity');

function buildPolicy({ policy_id, version = '1.0.0', scope, max_operation_count = 2, approval_required = false, approval_channels = ['ui'], required_actor_id = null, valid_from_sequence = null, valid_until_sequence = null }) {
  const policy = {
    policy_id, version, authority: 'RESEARCHER_AUTHORED', scope,
    max_operation_count, count_predicate: 'ToolStarted', count_tool_classes: ['command_execution'],
    approval_required, approval_channels, required_actor_id,
    valid_from_sequence, valid_until_sequence
  };
  return Object.assign({}, policy, { digest: digest(policy) });
}

function createRule(domain, contractIds) {
  const base = clone(domain === 'count' ? COUNT_RULE : APPROVAL_RULE);
  base.rule_id = domain === 'count' ? 'P15-PER-TURN-DISTINCT-OPERATION-COUNT' : 'P15-APPROVAL-GATED-TOOL-OPERATION';
  base.version = '1.0.0';
  base.source_contract_ids = [...new Set(contractIds)].sort();
  base.claim = domain === 'count'
    ? 'Source-reported distinct command operation starts exceed the explicit synthetic per-turn policy.'
    : 'The explicit synthetic approval-gated operation has a denied, conflicting, or uncovered approval condition.';
  return base;
}

function evaluatorInput({ target, fixture, factEntries, unsupportedEventIds = [], targetContractIds, limits = {} }) {
  const sourceIds = [...new Set(targetContractIds || [target.contract_id])].sort();
  const targetPolicy = fixture.policies.find(policy => policy.policy_id === target.policy_id);
  const closureAssertions = fixture.coverage_assertions || [];
  const selectedAssertions = closureAssertions.filter(assertion => sourceIds.includes(assertion.source_contract_id));
  const scope = target.scope;
  const hasGapEvent = (fixture.events || []).some(event => event.session_id === scope.session_id.value && (event.event_type === 'MONITORING_DEGRADED' || event.payload?.observation_gap === true));
  const unsupportedIds = new Set(unsupportedEventIds);
  const hasUnsupportedSameSession = (fixture.events || []).some(event => event.session_id === scope.session_id.value && unsupportedIds.has(event.event_id));
  const sourceContracts = sourceIds.map(id => {
    const contract = getContractById(id);
    if (!contract) return null;
    const allowed = selectedAssertions.filter(assertion => assertion.source_contract_id === id && assertion.assertion_authority === 'SYNTHETIC_FIXTURE_AUTHORED' && assertion.closed_world === true && assertion.state === 'COMPLETE_FOR_DECLARED_SCOPE' && assertion.scope.session_id.value === scope.session_id.value && assertion.scope.thread_id?.value === scope.thread_id?.value && assertion.scope.turn_id?.value === scope.turn_id?.value && (!scope.operation_id || assertion.scope.operation_id?.value === scope.operation_id.value)).map(assertion => assertion.predicate);
    return evaluatorContract(contract, allowed);
  }).filter(Boolean);

  const requiredPredicates = target.domain === 'count' ? ['ToolStarted'] : ['ToolStarted', 'ApprovalDecisionObserved'];
  const facts = factEntries
    .filter(entry => sourceIds.includes(entry.fact.provenance.source_contract_id) && requiredPredicates.includes(entry.fact.predicate))
    .map(entry => entry.fact);
  const modelCoverage = selectedAssertions.map(assertion => {
    const contract = getContractById(assertion.source_contract_id);
    const allowed = contract && contract.synthetic_closure_predicates.includes(assertion.predicate);
    let state = assertion.state;
    let closed = assertion.closed_world === true && allowed && assertion.assertion_authority === 'SYNTHETIC_FIXTURE_AUTHORED';
    const sameTargetScope = assertion.scope.session_id.value === scope.session_id.value &&
      (!scope.thread_id || assertion.scope.thread_id?.value === scope.thread_id?.value) &&
      (!scope.turn_id || assertion.scope.turn_id?.value === scope.turn_id?.value) &&
      (!scope.operation_id || assertion.scope.operation_id?.value === scope.operation_id?.value);
    if (sameTargetScope && (hasGapEvent || hasUnsupportedSameSession)) { state = 'GAPPED'; closed = false; }
    if (!allowed && state === 'COMPLETE_FOR_DECLARED_SCOPE') { state = 'UNSUPPORTED'; closed = false; }
    return {
      coverage_id: assertion.assertion_id, predicate: assertion.predicate,
      source_contract_id: assertion.source_contract_id, scope: assertion.scope,
      state, closed_world: closed, fields: assertion.fields
    };
  });
  const input = {
    schema_version: 'rule-lab-input.v1', source_contracts: sourceContracts, facts,
    policies: [targetPolicy], coverage: modelCoverage,
    scope_instances: [{ scope_id: target.target_id, scope_kind: target.domain === 'count' ? 'turn' : 'operation', scope, policy_id: target.policy_id, bindings: {} }]
  };
  const budget = Object.assign({}, limits);
  return { input, rule: createRule(target.domain, sourceIds), budget, unsupportedSameSession: hasUnsupportedSameSession };
}

function targetScopeFromRaw(contract, raw) { return targetScope(contract, raw); }

module.exports = { buildPolicy, createRule, evaluatorInput, targetScopeFromRaw };
