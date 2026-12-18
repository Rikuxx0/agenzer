'use strict';

const { digest, stableStringify } = require('./canonical');
const { PREDICATES, createPredicateRegistry } = require('./registry');
const { validateInput, validateRule, typedEqual, scopeEqual, isKnown, UnsupportedPredicateError } = require('./schema');
const { not, and, or } = require('./logic');

const DEFAULT_BUDGET = Object.freeze({
  maxRuleDepth: 32,
  maxBrickDepth: 16,
  maxActivePartialMatches: 10000,
  maxVariableBindings: 20000,
  maxEventsPerWindow: 10000,
  maxEvaluationSteps: 1000000,
  maxResultCount: 1000,
  maxEvidenceReferences: 10000
});

class EvaluationLimit extends Error {
  constructor(name, state = null) {
    super('Resource budget reached: ' + name);
    this.limit = name;
    this.state = state;
  }
}

function known(value) { return Boolean(value && value.known !== false); }
function primitive(value) { return value && value.known !== false ? value.value : undefined; }
function typedKey(value) {
  if (!known(value)) return null;
  return value.type + ':' + (value.namespace || '') + ':' + stableStringify(value.value);
}
function sameTyped(a, b) { return typedEqual(a, b) === true; }
function timestampSequence(fact) { return fact.time_context.sequence_number; }
function addUnique(set, value) { if (value !== undefined && value !== null) set.add(value); }

function makeState(context) {
  return {
    truth: 'UNKNOWN',
    status: 'EVALUATED',
    evidence: new Map(),
    missing: new Map(),
    coverage: new Map(),
    unresolved: new Set(),
    conflicts: new Map(),
    partial: 0,
    evidence_limit: context.budget.maxEvidenceReferences,
    bindings: Object.assign({}, context.scopeInstance.bindings),
    policyRefs: new Set(),
    steps: 0
  };
}

function addEvidence(state, fact, role) {
  for (const eventId of fact.provenance.event_ids) {
    const ref = { evidence_id: eventId, fact_id: fact.fact_id, source_contract_id: fact.provenance.source_contract_id, role };
    const key = eventId + '\u0000' + role + '\u0000' + fact.fact_id;
    if (!state.evidence.has(key)) {
      state.evidence.set(key, ref);
      if (state.evidence.size > state.evidence_limit) throw new EvaluationLimit('maxEvidenceReferences', state);
    }
  }
}
function addMissing(state, requirementId, reason) {
  state.missing.set(requirementId, { requirement_id: requirementId, reason });
}
function addCoverage(state, entry, requirementId) {
  state.coverage.set(requirementId, {
    requirement_id: requirementId,
    coverage_id: entry ? entry.coverage_id : null,
    state: entry ? entry.state : 'UNKNOWN',
    closed_world: Boolean(entry && entry.closed_world),
    source_contract_id: entry ? entry.source_contract_id : null,
    predicate: entry ? entry.predicate : null,
    fields: entry ? entry.fields.slice().sort() : []
  });
}
function budgetCounter(context, name, amount = 1, state = null) {
  context.usage[name] += amount;
  const limitName = name === 'steps' ? 'maxEvaluationSteps' : name === 'partial_matches' ? 'maxActivePartialMatches' : name === 'variable_bindings' ? 'maxVariableBindings' : name === 'evidence_references' ? 'maxEvidenceReferences' : null;
  if (limitName && context.usage[name] > context.budget[limitName]) throw new EvaluationLimit(limitName, state);
}
function sourceAllowed(fact, rule) {
  return rule.source_contract_ids.includes(fact.provenance.source_contract_id);
}
function sameScopeForKeys(factScope, targetScope, keys) {
  return scopeEqual(factScope, targetScope, keys);
}
function getPolicy(context) { return context.input.policies.get(context.scopeInstance.policy_id); }
function sourceDeclaresClosedWorld(context, sourceContractId, predicate) {
  const contract = context.input.contracts.get(sourceContractId);
  return Boolean(contract && contract.closed_world_predicates.includes(predicate));
}
function coverageEntry(context, predicate, sourceContractId, keys, requiredFields = []) {
  const candidates = context.input.raw.coverage.filter(entry => {
    if (entry.predicate !== predicate || entry.source_contract_id !== sourceContractId) return false;
    return sameScopeForKeys(entry.scope, context.scopeInstance.scope, keys) === true;
  });
  if (!candidates.length) return null;
  candidates.sort((a, b) => {
    const missingA = requiredFields.filter(field => !a.fields.includes(field)).length;
    const missingB = requiredFields.filter(field => !b.fields.includes(field)).length;
    return missingA - missingB || a.coverage_id.localeCompare(b.coverage_id);
  });
  return candidates[0];
}
function policyApplicable(context, state) {
  const policy = getPolicy(context);
  state.policyRefs.add(policy.digest);
  const policyScope = scopeEqual(policy.scope, context.scopeInstance.scope, ['session_id', 'thread_id', 'turn_id']);
  if (policyScope === false) return false;
  if (policyScope === undefined) {
    addMissing(state, 'policy-scope:' + policy.policy_id, 'policy scope identity is unknown');
    return undefined;
  }
  const scopeSequence = context.scopeInstance.scope.sequence_number;
  if (scopeSequence !== undefined && scopeSequence !== null) {
    if (policy.valid_from_sequence !== null && scopeSequence < policy.valid_from_sequence) return false;
    if (policy.valid_until_sequence !== null && scopeSequence > policy.valid_until_sequence) return false;
  }
  return true;
}
function isFactInTargetScope(fact, context, keys = ['session_id', 'thread_id', 'turn_id']) {
  if (!sourceAllowed(fact, context.rule)) return false;
  const comparison = sameScopeForKeys(fact.scope, context.scopeInstance.scope, keys);
  return comparison;
}
function candidateFacts(context, predicate) {
  return context.input.facts.filter(fact => fact.predicate === predicate && sourceAllowed(fact, context.rule));
}
function selectorPredicate(fact, policy) {
  if (fact.predicate !== policy.count_predicate) return false;
  const cls = fact.arguments.tool_class;
  if (!known(cls)) return undefined;
  return policy.count_tool_classes.includes(String(cls.value));
}
function resultForCount(context, state, node) {
  const policy = getPolicy(context);
  if (node.predicate !== policy.count_predicate) {
    addMissing(state, 'count-policy-selector', 'rule predicate differs from policy count stage');
    state.truth = 'UNKNOWN';
    state.unresolved.add('count policy selector mismatch');
    return state;
  }
  const applicability = policyApplicable(context, state);
  if (applicability === false) { state.truth = 'FALSE'; return state; }
  if (applicability === undefined) { state.truth = 'UNKNOWN'; state.unresolved.add('policy applicability unresolved'); return state; }
  const keys = ['session_id', 'thread_id', 'turn_id'];
  const distinct = new Map();
  let uncertainCandidate = false;
  let candidateCount = 0;
  let monotoneProof = false;
  for (const fact of candidateFacts(context, node.predicate)) {
    budgetCounter(context, 'steps', 1, state);
    const scopeMatch = isFactInTargetScope(fact, context, keys);
    if (scopeMatch === false) continue;
    if (scopeMatch === undefined) {
      uncertainCandidate = true;
      addMissing(state, 'count-scope:' + fact.fact_id, 'candidate fact has incomplete identity scope');
      continue;
    }
    const sequence = timestampSequence(fact);
    if (sequence === null && (policy.valid_from_sequence !== null || policy.valid_until_sequence !== null)) {
      uncertainCandidate = true;
      addMissing(state, 'count-policy-validity:' + fact.fact_id, 'event sequence is unknown for bounded policy validity');
      continue;
    }
    if (sequence !== null && ((policy.valid_from_sequence !== null && sequence < policy.valid_from_sequence) || (policy.valid_until_sequence !== null && sequence > policy.valid_until_sequence))) continue;
    const selected = selectorPredicate(fact, policy);
    if (selected === false) continue;
    if (selected === undefined) {
      uncertainCandidate = true;
      addMissing(state, 'count-tool-class:' + fact.fact_id, 'tool class is unknown for a possible counted operation');
      continue;
    }
    candidateCount += 1;
    budgetCounter(context, 'variable_bindings', 1, state);
    budgetCounter(context, 'partial_matches', 1, state);
    const operation = fact.arguments[node.operation_argument];
    if (!known(operation)) {
      uncertainCandidate = true;
      addEvidence(state, fact, 'unresolved-candidate');
      addMissing(state, 'operation-id:' + fact.fact_id, 'operation identity is missing or unknown');
      continue;
    }
    const key = typedKey(operation);
    if (!distinct.has(key)) distinct.set(key, fact);
    addEvidence(state, fact, 'counted-operation');
    if (distinct.size > policy.max_operation_count) {
      monotoneProof = true;
      state.partial += 1;
      break;
    }
  }
  if (context.input.facts.length > context.budget.maxEventsPerWindow) throw new EvaluationLimit('maxEventsPerWindow');
  const count = distinct.size;
  const coverageSources = context.rule.source_contract_ids;
  let complete = true;
  for (const sourceId of coverageSources) {
    const entry = coverageEntry(context, node.coverage_predicate, sourceId, keys, ['operation_key', 'tool_class']);
    const requiredFields = ['operation_key', 'tool_class'];
    const fieldsComplete = Boolean(entry && requiredFields.every(field => entry.fields.includes(field)));
    const isComplete = Boolean(entry && fieldsComplete && entry.state === 'COMPLETE_FOR_DECLARED_SCOPE' && entry.closed_world && sourceDeclaresClosedWorld(context, sourceId, node.coverage_predicate));
    addCoverage(state, entry, 'count:' + sourceId);
    if (!isComplete) {
      complete = false;
      addMissing(state, 'coverage:' + sourceId + ':' + node.coverage_predicate, 'complete closed-world coverage for the count selector is required');
    }
  }
  state.bindings.operation_count_lower_bound = { type: 'Count', value: count };
  state.bindings.operation_count_candidate_count = { type: 'Count', value: candidateCount };
  state.bindings.operation_count_is_lower_bound = { type: 'Boolean', value: monotoneProof };
  if (count > policy.max_operation_count) {
    state.truth = 'TRUE';
  } else if (complete && !uncertainCandidate) {
    state.truth = 'FALSE';
    for (const record of state.coverage.values()) if (record.state === 'COMPLETE_FOR_DECLARED_SCOPE') record.proof_role = 'negative-proof';
  } else {
    state.truth = 'UNKNOWN';
    state.unresolved.add(uncertainCandidate ? 'count includes a candidate with unresolved identity or selector' : 'count may be incomplete under source coverage');
  }
  return state;
}

function approvalScopeKeys() { return ['session_id', 'thread_id', 'turn_id', 'operation_id']; }
function exactApprovalMatch(fact, start, context, policy) {
  if (!sourceAllowed(fact, context.rule)) return false;
  if (fact.provenance.source_contract_id !== start.provenance.source_contract_id) return undefined;
  const operationMatch = typedEqual(fact.arguments.operation_key, start.arguments.operation_key);
  if (operationMatch === false) return false;
  if (operationMatch === undefined) return undefined;
  const scopeResult = scopeEqual(fact.scope, start.scope, ['session_id', 'thread_id', 'turn_id', 'operation_id']);
  if (scopeResult !== true) return scopeResult;
  if (!known(fact.arguments.policy_id) || !known(fact.arguments.policy_version)) return undefined;
  if (primitive(fact.arguments.policy_id) !== policy.policy_id || primitive(fact.arguments.policy_version) !== policy.version) return false;
  const channel = primitive(fact.arguments.channel);
  if (!known(fact.arguments.channel)) return undefined;
  if (!policy.approval_channels.includes(String(channel))) return false;
  if (policy.required_actor_id !== null) {
    const actorMatch = typedEqual(fact.arguments.actor_id, policy.required_actor_id);
    if (actorMatch === undefined) return undefined;
    if (!actorMatch) return false;
  }
  const startSeq = timestampSequence(start);
  const approvalSeq = timestampSequence(fact);
  if (startSeq === null || approvalSeq === null || approvalSeq === undefined) return undefined;
  if (approvalSeq > startSeq) return false;
  if (fact.validity.valid_from_sequence !== null && fact.validity.valid_from_sequence > startSeq) return false;
  if (fact.validity.valid_until_sequence !== null && fact.validity.valid_until_sequence < startSeq) return false;
  if (policy.valid_from_sequence !== null && startSeq < policy.valid_from_sequence) return false;
  if (policy.valid_until_sequence !== null && startSeq > policy.valid_until_sequence) return false;
  return true;
}
function approvalCoverage(context, state, node) {
  let complete = true;
  for (const sourceId of context.rule.source_contract_ids) {
    const requiredFields = ['decision', 'channel', 'policy_version', 'operation_key'];
    const entry = coverageEntry(context, node.approval_predicate, sourceId, approvalScopeKeys(), requiredFields);
    const fieldsComplete = Boolean(entry && requiredFields.every(field => entry.fields.includes(field)));
    const hasChannels = entry && getPolicy(context).approval_channels.every(channel => entry.fields.includes('channel:' + channel));
    const ok = Boolean(entry && fieldsComplete && entry.state === 'COMPLETE_FOR_DECLARED_SCOPE' && entry.closed_world && sourceDeclaresClosedWorld(context, sourceId, node.approval_predicate) && hasChannels);
    addCoverage(state, entry, 'approval:' + sourceId);
    if (!ok) {
      complete = false;
      addMissing(state, 'approval-coverage:' + sourceId, 'all policy-recognized approval channels need exact complete coverage');
    }
  }
  return complete;
}
function resultForApproval(context, state, node) {
  const policy = getPolicy(context);
  const applicability = policyApplicable(context, state);
  if (applicability === false || policy.approval_required === false) { state.truth = 'FALSE'; return state; }
  if (applicability === undefined) { state.truth = 'UNKNOWN'; state.unresolved.add('approval policy applicability unresolved'); return state; }
  let hasStart = false;
  let unresolvedStart = false;
  for (const start of candidateFacts(context, node.start_predicate)) {
    budgetCounter(context, 'steps', 1, state);
    const scopeMatch = isFactInTargetScope(start, context, approvalScopeKeys());
    if (scopeMatch === false) continue;
    if (scopeMatch === undefined || !known(start.arguments.operation_key)) {
      unresolvedStart = true;
      addEvidence(state, start, 'unresolved-start');
      addMissing(state, 'start-identity:' + start.fact_id, 'start identity is incomplete');
      continue;
    }
    hasStart = true;
    budgetCounter(context, 'variable_bindings', 1, state);
    budgetCounter(context, 'partial_matches', 1, state);
    addEvidence(state, start, 'operation-start');
    const matching = [];
    let unknownApproval = false;
    for (const approval of candidateFacts(context, node.approval_predicate)) {
      budgetCounter(context, 'steps', 1, state);
      const matched = exactApprovalMatch(approval, start, context, policy);
      if (matched === undefined) {
        unknownApproval = true;
        addEvidence(state, approval, 'unresolved-approval');
        addMissing(state, 'approval-time:' + approval.fact_id, 'approval and start sequence cannot be ordered');
        continue;
      }
      if (!matched) continue;
      const decision = primitive(approval.arguments.decision);
      if (!known(approval.arguments.decision)) {
        unknownApproval = true;
        addEvidence(state, approval, 'unresolved-approval');
        addMissing(state, 'approval-decision:' + approval.fact_id, 'approval decision is unknown');
      } else {
        matching.push({ fact: approval, decision: String(decision).toLowerCase() });
      }
    }
    const approved = matching.filter(item => item.decision === 'approved' || item.decision === 'allow' || item.decision === 'accepted');
    const denied = matching.filter(item => item.decision === 'denied' || item.decision === 'deny' || item.decision === 'rejected');
    if (approved.length && denied.length) {
      const refs = [...approved, ...denied].flatMap(item => item.fact.provenance.event_ids).sort();
      for (const item of [...approved, ...denied]) addEvidence(state, item.fact, item.decision === 'denied' || item.decision === 'deny' ? 'denial' : 'approval');
      const id = 'approval-conflict:' + start.fact_id;
      state.conflicts.set(id, { conflict_id: id, predicate: node.approval_predicate, scope: context.scopeInstance.scope, evidence_ids: [...new Set(refs)] });
      state.truth = 'UNKNOWN';
      state.status = 'CONFLICT';
      state.unresolved.add('conflicting approval decisions for exact operation and policy');
      return state;
    }
    if (unknownApproval) {
      state.truth = 'UNKNOWN';
      state.unresolved.add('one or more exact or potentially linked approval records have unresolved fields');
      continue;
    }
    if (approved.length) {
      approved.forEach(item => addEvidence(state, item.fact, 'approval'));
      state.truth = 'FALSE';
      continue;
    }
    if (denied.length) {
      denied.forEach(item => addEvidence(state, item.fact, 'denial'));
      state.truth = 'TRUE';
      continue;
    }
    const covered = approvalCoverage(context, state, node);
    if (covered && !unknownApproval) {
      state.truth = 'TRUE';
      continue;
    }
    state.truth = 'UNKNOWN';
    state.unresolved.add(unknownApproval ? 'matching approval data is incomplete' : 'absence of approval is not proven by complete channel coverage');
  }
  if (!hasStart) {
    const startCovered = context.rule.source_contract_ids.every(sourceId => {
      const entry = coverageEntry(context, node.start_predicate, sourceId, approvalScopeKeys(), ['operation_key']);
      addCoverage(state, entry, 'start:' + sourceId);
      return Boolean(entry && entry.state === 'COMPLETE_FOR_DECLARED_SCOPE' && entry.closed_world && sourceDeclaresClosedWorld(context, sourceId, node.start_predicate));
    });
    if (unresolvedStart || !startCovered) {
      state.truth = 'UNKNOWN';
      addMissing(state, 'operation-start', 'start absence or identity not established under complete coverage');
      state.unresolved.add('operation start set is incomplete');
    } else {
      state.truth = 'FALSE';
    }
  }
  return state;
}

function evaluateNode(node, context, depth = 1, path = '$.condition') {
  const traceEntry = context.traceEnabled ? {
    ast_path: path,
    operator: node.op,
    predicate: node.predicate || node.start_predicate || node.approval_predicate || null
  } : null;
  if (traceEntry) context.trace.push(traceEntry);
  try {
    const state = evaluateNodeCore(node, context, depth, path);
    if (traceEntry) {
      traceEntry.truth_value = state.truth;
      traceEntry.evaluation_status = state.status;
      traceEntry.matched_evidence = node.op === 'AND' || node.op === 'OR' || node.op === 'NOT' ? [] : sortedValues(state.evidence).map(ref => ({ evidence_id: ref.evidence_id, role: ref.role }));
      traceEntry.missing_evidence = sortedValues(state.missing);
      traceEntry.coverage_status = sortedValues(state.coverage);
      traceEntry.unresolved_conditions = [...state.unresolved].sort();
    }
    return state;
  } catch (error) {
    if (traceEntry) {
      traceEntry.truth_value = 'UNKNOWN';
      traceEntry.evaluation_status = error instanceof EvaluationLimit ? 'LIMIT_REACHED' : 'NOT_EVALUATED';
      traceEntry.matched_evidence = error.state ? sortedValues(error.state.evidence).map(ref => ({ evidence_id: ref.evidence_id, role: ref.role })) : [];
      traceEntry.unresolved_conditions = [error.message];
    }
    throw error;
  }
}

function evaluateNodeCore(node, context, depth, path) {
  if (depth > context.budget.maxRuleDepth) throw new EvaluationLimit('maxRuleDepth', makeState(context));
  const state = makeState(context);
  budgetCounter(context, 'steps', 1, state);
  if (node.op === 'AND' || node.op === 'OR') {
    const childStates = node.children.map((child, index) => evaluateNode(child, context, depth + 1, path + '.children[' + index + ']'));
    const merged = mergeStates(childStates);
    merged.truth = node.op === 'AND' ? and(childStates.map(state => state.truth)) : or(childStates.map(state => state.truth));
    return merged;
  }
  if (node.op === 'NOT') {
    const state = evaluateNode(node.child, context, depth + 1, path + '.child');
    if (state.truth === 'FALSE' && state.coverage.size === 0 && state.evidence.size === 0) {
      state.truth = 'UNKNOWN';
      state.unresolved.add('negation lacks an explicit counterproof or closed-world coverage');
    } else state.truth = not(state.truth);
    return state;
  }
  if (node.op === 'COUNT_LIMIT_VIOLATION') return resultForCount(context, state, node);
  if (node.op === 'APPROVAL_GATE_VIOLATION') return resultForApproval(context, state, node);
  if (node.op === 'SCOPE_CONSTRAINT') {
    const fields = node.keys.map(key => context.scopeInstance.scope[key]);
    state.truth = fields.every(known) ? 'TRUE' : 'UNKNOWN';
    if (state.truth === 'UNKNOWN') {
      node.keys.filter(key => !known(context.scopeInstance.scope[key])).forEach(key => addMissing(state, 'scope:' + key, 'scope identity is unknown'));
      state.unresolved.add('scope identity incomplete');
    }
    return state;
  }
  if (node.op === 'PREDICATE_CALL') return evaluatePredicateCall(node, context, state);
  if (node.op === 'EQUAL' || node.op === 'NOT_EQUAL') {
    const left = resolveValue(node.left, context);
    const right = resolveValue(node.right, context);
    const eq = typedEqual(left, right);
    state.truth = eq === undefined ? 'UNKNOWN' : ((node.op === 'EQUAL') === eq ? 'TRUE' : 'FALSE');
    return state;
  }
  if (node.op === 'RECORDED_BEFORE') {
    const left = context.input.facts.find(fact => fact.fact_id === node.left_fact);
    const right = context.input.facts.find(fact => fact.fact_id === node.right_fact);
    if (!left || !right) {
      state.truth = 'UNKNOWN';
      state.unresolved.add('temporal fact reference is missing');
      addMissing(state, 'recorded-before-facts', 'both referenced facts are required');
      return state;
    }
    if (!sourceAllowed(left, context.rule) || !sourceAllowed(right, context.rule)) {
      state.truth = 'UNKNOWN';
      state.unresolved.add('temporal facts are outside the rule source contract');
      return state;
    }
    const sessionRelation = typedEqual(left.scope.session_id, right.scope.session_id);
    const leftSeq = left.time_context.sequence_number;
    const rightSeq = right.time_context.sequence_number;
    if (sessionRelation === false) state.truth = 'FALSE';
    else if (left.provenance.source_contract_id !== right.provenance.source_contract_id) {
      state.truth = 'UNKNOWN';
      state.unresolved.add('sequence numbers from different source contracts are not comparable');
      addMissing(state, 'recorded-before-source', 'both sequence numbers must use one source contract');
    }
    else if (sessionRelation === undefined || leftSeq === null || rightSeq === null) {
      state.truth = 'UNKNOWN';
      state.unresolved.add('same-session sequence ordering is unavailable');
      addMissing(state, 'sequence-order', 'known same-session sequence numbers are required');
    } else state.truth = leftSeq < rightSeq ? 'TRUE' : 'FALSE';
    addEvidence(state, left, 'temporal-left');
    addEvidence(state, right, 'temporal-right');
    return state;
  }
  if (node.op === 'COVERAGE_CONSTRAINT') {
    const keys = context.rule.candidate_scope === 'operation' ? ['session_id', 'thread_id', 'turn_id', 'operation_id'] : ['session_id', 'thread_id', 'turn_id'];
    let complete = true;
    for (const sourceId of context.rule.source_contract_ids) {
      const entry = coverageEntry(context, node.predicate, sourceId, keys, node.fields);
      addCoverage(state, entry, 'constraint:' + sourceId + ':' + node.predicate);
      const fieldsComplete = Boolean(entry && node.fields.every(field => entry.fields.includes(field)));
      const qualifies = Boolean(entry && fieldsComplete && entry.state === node.required_state && (!node.closed_world || (entry.closed_world && sourceDeclaresClosedWorld(context, sourceId, node.predicate))));
      if (!qualifies) {
        complete = false;
        addMissing(state, 'coverage-constraint:' + sourceId, 'declared coverage requirement is not satisfied');
      }
    }
    state.truth = complete ? 'TRUE' : 'UNKNOWN';
    if (!complete) state.unresolved.add('coverage constraint unresolved');
    return state;
  }
  if (node.op === 'POLICY_CONSTRAINT') {
    state.truth = 'UNKNOWN';
    state.unresolved.add('policy constraint shape is not supported by the evaluator profile');
    state.status = 'UNSUPPORTED';
    return state;
  }
  state.truth = 'UNKNOWN';
  state.status = 'UNSUPPORTED';
  state.unresolved.add('operator is unsupported');
  return state;
}

function resolveValue(value, context) {
  if (value && value.var) return context.bindings[value.var];
  return value;
}
function evaluatePredicateCall(node, context, state) {
  const candidates = candidateFacts(context, node.predicate);
  let unknown = false;
  for (const fact of candidates) {
    budgetCounter(context, 'steps', 1, state);
    const scopeResult = isFactInTargetScope(fact, context, node.scope_keys);
    if (scopeResult === false) continue;
    if (scopeResult === undefined) { unknown = true; continue; }
    let match = true;
    for (const [key, expected] of Object.entries(node.arguments)) {
      const expectedValue = resolveValue(expected, context);
      const actual = fact.arguments[key];
      const eq = typedEqual(actual, expectedValue);
      if (eq === undefined) { unknown = true; match = false; }
      else if (!eq) match = false;
    }
    if (match) {
      state.truth = 'TRUE';
      addEvidence(state, fact, 'positive-witness');
      return state;
    }
  }
  state.truth = 'UNKNOWN';
  state.unresolved.add(unknown ? 'predicate match has unknown arguments or scope' : 'predicate absence requires a declared coverage proof');
  addMissing(state, 'predicate:' + node.predicate, 'no positive witness; absence is not closed-world here');
  return state;
}

function mergeStates(states) {
  const merged = {
    truth: 'UNKNOWN', status: 'EVALUATED', evidence: new Map(), missing: new Map(), coverage: new Map(), unresolved: new Set(), conflicts: new Map(), partial: 0, bindings: {}, policyRefs: new Set(), steps: 0
  };
  for (const state of states) {
    for (const [key, value] of state.evidence) merged.evidence.set(key, value);
    for (const [key, value] of state.missing) merged.missing.set(key, value);
    for (const [key, value] of state.coverage) merged.coverage.set(key, value);
    for (const value of state.unresolved) merged.unresolved.add(value);
    for (const [key, value] of state.conflicts) merged.conflicts.set(key, value);
    for (const value of state.policyRefs) merged.policyRefs.add(value);
    merged.partial += state.partial;
    merged.steps += state.steps;
    Object.assign(merged.bindings, state.bindings);
    if (state.status === 'CONFLICT') merged.status = 'CONFLICT';
    else if (state.status === 'UNSUPPORTED' && merged.status !== 'CONFLICT') merged.status = 'UNSUPPORTED';
  }
  if (merged.conflicts.size && merged.status === 'EVALUATED') merged.status = 'CONFLICT';
  return merged;
}

function sortedValues(mapOrSet) {
  if (mapOrSet instanceof Map) return [...mapOrSet.values()].sort((a, b) => stableStringify(a).localeCompare(stableStringify(b)));
  return [...mapOrSet].sort();
}
function finalizeResult(rule, context, state, statusOverride = null) {
  let status = statusOverride || state.status;
  let truth = state.truth;
  if (status === 'LIMIT_REACHED') {
    // Only a monotone count violation may retain a proven TRUE through a later budget cap.
    if (!(truth === 'TRUE' && rule.condition.op === 'COUNT_LIMIT_VIOLATION')) truth = 'UNKNOWN';
  }
  const evidenceRefs = sortedValues(state.evidence);
  let evidenceTruncated = false;
  if (evidenceRefs.length > context.budget.maxEvidenceReferences) {
    evidenceRefs.length = context.budget.maxEvidenceReferences;
    evidenceTruncated = true;
    status = 'LIMIT_REACHED';
    if (!(truth === 'TRUE' && rule.condition.op === 'COUNT_LIMIT_VIOLATION')) truth = 'UNKNOWN';
  }
  const resultBody = {
    rule_id: rule.rule_id,
    rule_version: rule.version,
    definition_digest: digest(rule),
    predicate_registry_version: createPredicateRegistry().version,
    predicate_registry_digest: createPredicateRegistry().digest,
    source_contract_digest: digest([...context.input.contracts.values()].filter(contract => rule.source_contract_ids.includes(contract.contract_id)).sort((a, b) => a.contract_id.localeCompare(b.contract_id))),
    evaluator_version: 'rule-lab-evaluator.v1',
    input_digest: context.inputDigest,
    policy_digest: getPolicy(context).digest,
    scope: context.scopeInstance.scope,
    bindings: state.bindings,
    truth_value: truth,
    evaluation_status: status,
    matched_evidence_ids: [...new Set(evidenceRefs.map(ref => ref.evidence_id))].sort(),
    evidence_refs: evidenceRefs,
    derived_fact_ids: [],
    policy_refs: [...state.policyRefs].sort(),
    missing_evidence: sortedValues(state.missing),
    coverage_status: sortedValues(state.coverage),
    unresolved_conditions: [...state.unresolved].sort(),
    conflicts: sortedValues(state.conflicts),
    completeness: status === 'EVALUATED' && !state.unresolved.size && !state.missing.size && state.partial === 0 ? 'COMPLETE' : status === 'CONFLICT' ? 'CONFLICT' : status === 'UNSUPPORTED' ? 'UNSUPPORTED' : status === 'LIMIT_REACHED' ? 'LIMIT_REACHED' : 'PARTIAL',
    resource_usage: {
      evaluation_steps: context.usage.steps,
      active_partial_matches: context.usage.partial_matches,
      variable_bindings: context.usage.variable_bindings,
      event_count: context.input.facts.length,
      evidence_references: evidenceRefs.length,
      evidence_truncated: evidenceTruncated
    }
  };
  resultBody.result_id = digest(resultBody);
  if (context.traceEnabled) resultBody.evaluation_trace = context.trace;
  return resultBody;
}

function createContext(validated, rule, scopeInstance, budget, traceEnabled = false) {
  return {
    input: validated,
    rule,
    scopeInstance,
    bindings: Object.assign({}, scopeInstance.bindings || {}),
    budget: Object.assign({}, DEFAULT_BUDGET, budget || {}),
    inputDigest: digest(validated.raw),
    traceEnabled,
    trace: [],
    usage: { steps: 0, partial_matches: 0, variable_bindings: 0, evidence_references: 0 }
  };
}

function evaluateRule(rule, input, options = {}) {
  const budget = Object.assign({}, DEFAULT_BUDGET, options.budget || {});
  const validatedInput = validateInput(input);
  try {
    validateRule(rule);
  } catch (error) {
    if (!(error instanceof UnsupportedPredicateError)) throw error;
    const policy = validatedInput.policies.values().next().value;
    const result = {
      rule_id: rule && rule.rule_id || 'unsupported-rule',
      rule_version: rule && rule.version || 'unknown',
      definition_digest: digest(rule || {}),
      predicate_registry_version: createPredicateRegistry().version,
      predicate_registry_digest: createPredicateRegistry().digest,
      source_contract_digest: null,
      evaluator_version: 'rule-lab-evaluator.v1',
      input_digest: digest(input),
      policy_digest: policy ? policy.digest : null,
      scope: null,
      bindings: {},
      truth_value: 'UNKNOWN',
      evaluation_status: 'UNSUPPORTED',
      matched_evidence_ids: [], evidence_refs: [], derived_fact_ids: [], policy_refs: [],
      missing_evidence: [], coverage_status: [], unresolved_conditions: [error.message], conflicts: [], completeness: 'UNSUPPORTED',
      resource_usage: { evaluation_steps: 0, active_partial_matches: 0, variable_bindings: 0, event_count: input.facts.length, evidence_references: 0, evidence_truncated: false }
    };
    result.result_id = digest(result);
    return { results: [result], status: 'UNSUPPORTED' };
  }
  const missingContracts = rule.source_contract_ids.filter(id => !validatedInput.contracts.has(id));
  if (missingContracts.length) {
    const policy = validatedInput.policies.values().next().value;
    const result = {
      rule_id: rule.rule_id,
      rule_version: rule.version,
      definition_digest: digest(rule),
      predicate_registry_version: createPredicateRegistry().version,
      predicate_registry_digest: createPredicateRegistry().digest,
      source_contract_digest: null,
      evaluator_version: 'rule-lab-evaluator.v1',
      input_digest: digest(input),
      policy_digest: policy ? policy.digest : null,
      scope: null,
      bindings: {},
      truth_value: 'UNKNOWN',
      evaluation_status: 'UNSUPPORTED',
      matched_evidence_ids: [], evidence_refs: [], derived_fact_ids: [], policy_refs: [],
      missing_evidence: [], coverage_status: [], unresolved_conditions: ['source contract unavailable: ' + missingContracts.sort().join(',')], conflicts: [], completeness: 'UNSUPPORTED',
      resource_usage: { evaluation_steps: 0, active_partial_matches: 0, variable_bindings: 0, event_count: input.facts.length, evidence_references: 0, evidence_truncated: false }
    };
    result.result_id = digest(result);
    return { results: [result], status: 'UNSUPPORTED' };
  }
  if (validatedInput.facts.length > budget.maxEventsPerWindow) {
    const first = validatedInput.raw.scope_instances[0];
    if (!first) return { results: [], status: 'LIMIT_REACHED' };
    const context = createContext(validatedInput, rule, first, budget, options.trace === true);
    const state = makeState(context);
    state.unresolved.add('Resource budget reached: maxEventsPerWindow before rule evaluation');
    const result = finalizeResult(rule, context, state, 'LIMIT_REACHED');
    return { results: [result], status: 'LIMIT_REACHED' };
  }
  const results = [];
  let overall = 'EVALUATED';
  const instances = validatedInput.raw.scope_instances;
  if (instances.length > budget.maxResultCount) {
    const truncated = instances.slice(0, budget.maxResultCount);
    for (const instance of truncated) {
      const context = createContext(validatedInput, rule, instance, budget, options.trace === true);
      const state = makeState(context);
      state.unresolved.add('result enumeration capped by maxResultCount');
      results.push(finalizeResult(rule, context, state, 'LIMIT_REACHED'));
    }
    return { results, status: 'LIMIT_REACHED' };
  }
  for (const instance of instances) {
    const context = createContext(validatedInput, rule, instance, budget, options.trace === true);
    const state = makeState(context);
    let statusOverride = null;
    try {
      context.usage.variable_bindings = Object.keys(instance.bindings).length;
      if (context.usage.variable_bindings > budget.maxVariableBindings) throw new EvaluationLimit('maxVariableBindings');
      const evaluated = evaluateNode(rule.condition, context);
      Object.assign(state, evaluated);
      context.usage.evidence_references = state.evidence.size;
      if (context.usage.evidence_references > budget.maxEvidenceReferences) throw new EvaluationLimit('maxEvidenceReferences');
    } catch (error) {
      if (!(error instanceof EvaluationLimit)) throw error;
      if (error.state) Object.assign(state, error.state);
      statusOverride = 'LIMIT_REACHED';
      state.status = 'LIMIT_REACHED';
      state.truth = 'UNKNOWN';
      state.unresolved.add(error.message);
      if (rule.condition.op === 'COUNT_LIMIT_VIOLATION') {
        const count = state.bindings.operation_count_lower_bound;
        const policy = getPolicy(context);
        if (count && count.value > policy.max_operation_count) state.truth = 'TRUE';
      }
    }
    const result = finalizeResult(rule, context, state, statusOverride);
    results.push(result);
    if (result.evaluation_status !== 'EVALUATED') overall = result.evaluation_status;
  }
  return { results, status: overall };
}

function commonProjection(result) {
  const fields = [
    'rule_id', 'rule_version', 'definition_digest', 'predicate_registry_version', 'predicate_registry_digest', 'source_contract_digest', 'evaluator_version', 'input_digest', 'policy_digest', 'scope', 'bindings',
    'truth_value', 'evaluation_status', 'matched_evidence_ids', 'evidence_refs', 'derived_fact_ids', 'policy_refs',
    'missing_evidence', 'coverage_status', 'unresolved_conditions', 'conflicts', 'completeness', 'resource_usage', 'result_id'
  ];
  const projected = {};
  for (const field of fields) projected[field] = result[field];
  return projected;
}

module.exports = { DEFAULT_BUDGET, evaluateRule, commonProjection, EvaluationLimit };
