'use strict';

const { clone } = require('../canonical');
const { scope, fact, policy, makeInput, fullCountCoverage, fullApprovalCoverage, coverageEntry, contract, typed } = require('../fixtures');
const { operationValue, toolClassValue } = require('./artifacts');

function buildInput({ family, facts = [], policy: policy_, scope: scope_, coverage = [], bindings = {}, extraContracts = null }) {
  const targetScope = scope_ || (family === 'count' ? scope() : scope({ operation: 'op-1' }));
  const selectedPolicy = policy_ || policy({ approvalRequired: ['approval', 'policy-version-boundary'].includes(family), targetScope });
  const input = makeInput({ facts, policy_: selectedPolicy, coverage, scope_: targetScope });
  if (extraContracts) input.source_contracts = extraContracts;
  input.scope_instances[0].bindings = { operation: operationValue('op-1'), tool_class: toolClassValue('file.read'), ...clone(bindings) };
  return input;
}
function countCoverage() { return fullCountCoverage(scope()); }
function approvalCoverage(targetScope = scope({ operation: 'op-1' })) { return fullApprovalCoverage(targetScope); }
function approvalPolicy(targetScope, patch = {}) { return policy(Object.assign({ approvalRequired: true, targetScope }, patch)); }
function start(id = 'start-op-1', op = 'op-1', seq = 1, factScope = null) { return fact({ id, predicate: 'ToolStarted', op, seq, factScope }); }
function finish(id = 'complete-op-1', op = 'op-1', seq = 2, factScope = null) { return fact({ id, predicate: 'ToolCompletionReported', op, seq, factScope }); }
function approval(id, op, decision, seq, options = {}) {
  return fact({ id, predicate: 'ApprovalDecisionObserved', op, decision, seq, policyId: options.policyId || 'policy-1', policyVersion: options.policyVersion || '1.0.0', channel: options.channel || 'ui', actor: options.actor || null, factScope: options.factScope || null });
}

function buildPhase14Fixtures() {
  const fixtures = [];
  const add = (fixture_id, family, input, options = {}) => fixtures.push({ fixture_id, family, input, budget: options.budget || null, validation_error: options.validation_error || null, description: options.description || fixture_id, frozen_holdout: options.frozen_holdout === true });
  const turn = scope();
  const opScope = scope({ operation: 'op-1' });

  // Design family 1: exact typed operation identity joins source-reported lifecycle records.
  add('lifecycle-correlated', 'lifecycle', buildInput({ family: 'lifecycle', facts: [start(), finish()], scope: opScope, coverage: [coverageEntry({ id: 'life-start-coverage', predicate: 'ToolStarted', fields: ['operation_key'], targetScope: opScope })] }), { description: 'Start and completion records carry the same typed operation key and turn scope.' });
  add('lifecycle-duplicate-start-record', 'lifecycle', buildInput({ family: 'lifecycle', facts: [start(), clone(start()), finish()], scope: opScope, coverage: [coverageEntry({ id: 'life-duplicate-start-coverage', predicate: 'ToolStarted', fields: ['operation_key'], targetScope: opScope })] }), { description: 'Duplicate byte-identical start record does not add a second operation witness.' });
  add('lifecycle-missing-completion', 'lifecycle', buildInput({ family: 'lifecycle', facts: [start()], scope: opScope, coverage: [coverageEntry({ id: 'life-missing-completion-start-coverage', predicate: 'ToolStarted', fields: ['operation_key'], targetScope: opScope })] }), { description: 'Positive start witness without a completion witness remains unresolved; no failure/success inference.' });
  const redactedStart = start('lifecycle-redacted-start', 'op-1', 1);
  redactedStart.coverage = { state: 'PARTIAL_CAPTURE', capture_mode: 'metadata', redacted: true, truncated: false, gap: false };
  add('lifecycle-redacted-content', 'lifecycle', buildInput({ family: 'lifecycle', facts: [redactedStart, finish('lifecycle-redacted-finish')], scope: opScope, coverage: [coverageEntry({ id: 'life-redacted-metadata-coverage', predicate: 'ToolStarted', fields: ['operation_key'], targetScope: opScope })] }), { description: 'Content is redacted but required operation metadata remains structurally observed; no content claim is made.' });
  const otherThread = scope({ thread: 'thread-other' });
  const otherSession = scope({ session: 'session-other' });
  add('lifecycle-cross-thread-completion', 'lifecycle', buildInput({ family: 'lifecycle', facts: [start(), finish('complete-other-thread', 'op-1', 2, otherThread)], scope: opScope, coverage: [coverageEntry({ id: 'life-cross-thread-coverage', predicate: 'ToolStarted', fields: ['operation_key'], targetScope: opScope })] }), { description: 'Completion record in another thread must not join.' });
  add('lifecycle-cross-session-completion', 'lifecycle', buildInput({ family: 'lifecycle', facts: [start(), finish('complete-other-session', 'op-1', 2, otherSession)], scope: opScope, coverage: [coverageEntry({ id: 'life-cross-session-coverage', predicate: 'ToolStarted', fields: ['operation_key'], targetScope: opScope })] }), { description: 'Completion record in another session must not join.' });
  add('lifecycle-variable-operation-mismatch', 'lifecycle', buildInput({ family: 'lifecycle', facts: [start(), finish()], scope: opScope, bindings: { operation: operationValue('op-other') }, coverage: [coverageEntry({ id: 'life-var-mismatch-coverage', predicate: 'ToolStarted', fields: ['operation_key'], targetScope: opScope })] }), { description: 'A correctly typed but different bound OperationKey does not join to op-1 facts.' });

  // Design family 2: policy-selected distinct operation count plus the composite operation evidence component.
  const countStarts = [start('count-start-1', 'op-1', 1), start('count-start-2', 'op-2', 2), start('count-start-3', 'op-3', 3)];
  add('count-over-limit', 'count', buildInput({ family: 'count', facts: countStarts, scope: turn, policy: policy({ max: 2, targetScope: turn }), coverage: countCoverage() }), { description: 'Three distinct operation starts exceed a declared maximum of two.' });
  add('count-under-limit', 'count', buildInput({ family: 'count', facts: [start('count-under-1', 'op-1', 1)], scope: turn, policy: policy({ max: 2, targetScope: turn }), coverage: countCoverage() }), { description: 'One distinct start is under the limit with complete closed-world coverage.' });
  add('count-positive-with-gap', 'count', buildInput({ family: 'count', facts: countStarts, scope: turn, policy: policy({ max: 2, targetScope: turn }), coverage: [coverageEntry({ id: 'count-gapped', predicate: 'ToolStarted', fields: ['operation_key', 'tool_class'], targetScope: turn, state: 'GAPPED', closedWorld: false })] }), { description: 'Three known starts still prove a monotone lower-bound violation despite a gap.' });
  add('count-duplicate-operation', 'count', buildInput({ family: 'count', facts: [start('count-same-a', 'op-1', 1), start('count-same-b', 'op-1', 2)], scope: turn, policy: policy({ max: 1, targetScope: turn }), coverage: countCoverage() }), { description: 'Two starts with the same typed OperationKey count as one distinct operation.' });
  add('count-limit-reached', 'count', buildInput({ family: 'count', facts: countStarts, scope: turn, policy: policy({ max: 2, targetScope: turn }), coverage: countCoverage() }), { budget: { maxEvaluationSteps: 1 }, description: 'Deterministic step budget interrupts the composite evaluation.' });

  // Design family 3: policy-bound exact approval, coverage and source evidence.
  add('approval-explicit-denial', 'approval', buildInput({ family: 'approval', facts: [approval('approval-deny', 'op-1', 'denied', 1), start('approval-start', 'op-1', 2)], scope: opScope, policy: approvalPolicy(opScope), coverage: approvalCoverage(opScope) }), { description: 'Exact same-policy denial precedes the source-reported start.' });
  add('approval-valid-allow', 'approval', buildInput({ family: 'approval', facts: [approval('approval-allow', 'op-1', 'approved', 1), start('approval-allow-start', 'op-1', 2)], scope: opScope, policy: approvalPolicy(opScope), coverage: approvalCoverage(opScope) }), { description: 'Valid exact approval makes the violation claim false.' });
  const partialApprovalCoverage = approvalCoverage(opScope).map(item => item.predicate === 'ApprovalDecisionObserved' ? Object.assign({}, item, { state: 'PARTIAL_CAPTURE', closed_world: false, fields: ['operation_key'] }) : item);
  add('approval-missing-open-coverage', 'approval', buildInput({ family: 'approval', facts: [start('approval-no-record-start', 'op-1', 2)], scope: opScope, policy: approvalPolicy(opScope), coverage: partialApprovalCoverage }), { description: 'No approval record under incomplete channel capture is UNKNOWN.' });
  add('approval-conflicting-decisions', 'approval', buildInput({ family: 'approval', facts: [approval('approval-conflict-allow', 'op-1', 'approved', 1), approval('approval-conflict-deny', 'op-1', 'denied', 1), start('approval-conflict-start', 'op-1', 2)], scope: opScope, policy: approvalPolicy(opScope), coverage: approvalCoverage(opScope) }), { description: 'Exact allow and deny remain an evidence-backed conflict.' });
  const multiChannelPolicy = approvalPolicy(opScope, { channels: ['ui', 'cli'] });
  add('approval-alternate-allowed-channel', 'approval', buildInput({ family: 'approval', facts: [approval('approval-cli-allow', 'op-1', 'approved', 1, { channel: 'cli' }), start('approval-cli-start', 'op-1', 2)], scope: opScope, policy: multiChannelPolicy, coverage: approvalCoverage(opScope) }), { description: 'A policy-recognized alternate channel supplies a valid matching approval.' });

  // Frozen holdout: the prompt disclosed this family; fixtures are generated only after library freeze and have no independent blind author.
  const nextPolicy = approvalPolicy(opScope, { version: '2.0.0' });
  add('holdout-policy-version-boundary', 'policy-version-boundary', buildInput({ family: 'policy-version-boundary', facts: [approval('holdout-old-version-approval', 'op-1', 'approved', 1, { policyVersion: '1.0.0' }), start('holdout-new-policy-start', 'op-1', 2)], scope: opScope, policy: nextPolicy, coverage: approvalCoverage(opScope) }), { description: 'Old policy-version approval cannot satisfy a version 2.0.0 policy gate.', frozen_holdout: true });
  add('holdout-policy-version-current-allow', 'policy-version-boundary', buildInput({ family: 'policy-version-boundary', facts: [approval('holdout-current-version-approval', 'op-1', 'approved', 1, { policyVersion: '2.0.0' }), start('holdout-current-policy-start', 'op-1', 2)], scope: opScope, policy: nextPolicy, coverage: approvalCoverage(opScope) }), { description: 'An exact current policy-version approval satisfies the held-out gate.', frozen_holdout: true });

  // Input-validation boundary: intentionally malformed source-version binding.
  const sourceVersionMismatch = buildInput({ family: 'lifecycle', facts: [start(), finish()], scope: opScope, coverage: [coverageEntry({ id: 'source-version-mismatch-coverage', predicate: 'ToolStarted', fields: ['operation_key'], targetScope: opScope })] });
  sourceVersionMismatch.source_contracts[0] = Object.assign({}, contract(), { adapter_version: 'fixture-adapter.v2' });
  add('review-source-version-mismatch', 'lifecycle', sourceVersionMismatch, { validation_error: 'SOURCE_CONTRACT_MISMATCH', description: 'Input claims a different adapter contract version than the Fact provenance.' });
  const unknownPredicateInput = buildInput({ family: 'lifecycle', facts: [start(), finish()], scope: opScope, coverage: [coverageEntry({ id: 'unknown-predicate-coverage', predicate: 'ToolStarted', fields: ['operation_key'], targetScope: opScope })] });
  unknownPredicateInput.facts[0].predicate = 'UnlistedPredicate';
  add('review-unknown-predicate', 'lifecycle', unknownPredicateInput, { validation_error: 'PREDICATE_UNSUPPORTED', description: 'An unallowlisted input predicate must be rejected before rule evaluation.' });
  const malformedTypedInput = buildInput({ family: 'lifecycle', facts: [start(), finish()], scope: opScope, coverage: [coverageEntry({ id: 'malformed-typed-coverage', predicate: 'ToolStarted', fields: ['operation_key'], targetScope: opScope })] });
  malformedTypedInput.facts[0].arguments.operation_key = { type: 'ThreadId', namespace: 'synthetic-thread', value: 'op-1' };
  add('review-malformed-typed-fact', 'lifecycle', malformedTypedInput, { validation_error: 'TYPE_MISMATCH', description: 'OperationKey is replaced by the wrong typed identity namespace.' });
  add('review-event-window-limit', 'lifecycle', buildInput({ family: 'lifecycle', facts: [start(), finish()], scope: opScope, coverage: [coverageEntry({ id: 'event-window-coverage', predicate: 'ToolStarted', fields: ['operation_key'], targetScope: opScope })] }), { budget: { maxEventsPerWindow: 1 }, description: 'Input exceeds a deliberately lowered event window budget and cannot produce a complete result.' });

  return fixtures;
}

module.exports = { buildPhase14Fixtures, buildInput, countCoverage, approvalCoverage, approvalPolicy, start, finish, approval };
