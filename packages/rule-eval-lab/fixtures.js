'use strict';

const { digest, clone } = require('./canonical');
const { SOURCE_ID } = require('./rules');

const SOURCE_TYPE = 'synthetic-codex';
const ADAPTER_VERSION = 'fixture-adapter.v1';
const PREDICATE_SEMANTICS = {
  EventObserved: 'one fixture record was observed',
  ToolStarted: 'synthetic source reports operation start',
  ToolCompletionReported: 'synthetic source reports completion only',
  ToolFailureReported: 'synthetic source reports failure only',
  ApprovalDecisionObserved: 'synthetic source reports a policy-bound decision',
  ArgumentsCaptured: 'synthetic capture marker',
  OutputCaptured: 'synthetic capture marker',
  ContentRedacted: 'synthetic redaction marker',
  ContentTruncated: 'synthetic truncation marker'
};

function typed(type, value, namespace = null) {
  return { type, ...(namespace ? { namespace } : {}), value };
}
function unknown(type, namespace, reason) { return { type, namespace, known: false, reason }; }
function scope({ session = 's-1', thread = 'th-1', turn = 'tu-1', operation = null, source = SOURCE_TYPE, adapter = ADAPTER_VERSION } = {}) {
  return {
    session_id: typed('SessionId', session, 'synthetic-session'),
    source_type: source,
    adapter_version: adapter,
    connection_id: typed('ConnectionId', 'conn-1', 'synthetic-connection'),
    thread_id: thread === null ? null : typed('ThreadId', thread, 'synthetic-thread'),
    turn_id: turn === null ? null : typed('TurnId', turn, 'synthetic-turn'),
    operation_id: operation === null ? null : typeof operation === 'object' ? operation : typed('OperationKey', operation, 'synthetic-op')
  };
}
function contract() {
  return {
    contract_id: SOURCE_ID,
    version: '1.0.0',
    source_type: SOURCE_TYPE,
    adapter_version: ADAPTER_VERSION,
    predicate_semantics: PREDICATE_SEMANTICS,
    closed_world_predicates: ['ToolStarted', 'ApprovalDecisionObserved']
  };
}
function fact({ id, predicate = 'ToolStarted', op = 'op-1', toolClass = 'file.read', decision = null, policyId = null, policyVersion = null, channel = null, actor = null, seq = 1, factScope = null, validity = null, coverage = null, args = null }) {
  let arguments_;
  if (args) arguments_ = args;
  else if (predicate === 'ToolStarted' || predicate === 'ToolCompletionReported' || predicate === 'ToolFailureReported') {
    arguments_ = { operation_key: op === null ? unknown('OperationKey', 'synthetic-op', 'missing source operation identifier') : typeof op === 'object' ? op : typed('OperationKey', op, 'synthetic-op') };
    if (predicate === 'ToolStarted') arguments_.tool_class = toolClass === null ? unknown('ToolClass', 'synthetic-tool', 'tool class not captured') : typed('ToolClass', toolClass, 'synthetic-tool');
  } else if (predicate === 'ApprovalDecisionObserved') {
    arguments_ = {
      operation_key: op === null ? unknown('OperationKey', 'synthetic-op', 'missing source operation identifier') : typed('OperationKey', op, 'synthetic-op'),
      approval_request_id: typed('ApprovalRequestId', 'req-' + id, 'synthetic-approval'),
      decision: decision === null ? unknown('ApprovalDecision', 'synthetic-decision', 'decision not captured') : typed('ApprovalDecision', decision, 'synthetic-decision'),
      policy_id: typed('PolicyId', policyId || 'policy-1', 'synthetic-policy'),
      policy_version: typed('PolicyVersion', policyVersion || '1.0.0', 'synthetic-policy-version'),
      channel: channel === null ? unknown('ApprovalChannel', 'synthetic-channel', 'channel not captured') : typed('ApprovalChannel', channel, 'synthetic-channel'),
      actor_id: actor === null ? typed('ActorId', 'actor-1', 'synthetic-actor') : typeof actor === 'object' ? actor : typed('ActorId', actor, 'synthetic-actor')
    };
  } else if (predicate === 'EventObserved' || predicate === 'ContentRedacted' || predicate === 'ContentTruncated') {
    arguments_ = { event_id: typed('EventId', 'event-' + id, 'synthetic-event') };
  } else if (predicate === 'ArgumentsCaptured' || predicate === 'OutputCaptured') {
    arguments_ = { operation_key: typed('OperationKey', op, 'synthetic-op') };
  } else throw new Error('fixture helper does not build predicate: ' + predicate);
  return {
    fact_id: id,
    predicate,
    arguments: arguments_,
    scope: factScope || scope({ operation: predicate === 'ApprovalDecisionObserved' || predicate === 'ToolStarted' ? op : null }),
    time_context: { sequence_number: seq, observed_at: '2026-01-01T00:00:' + String(seq % 60).padStart(2, '0') + '.000Z', occurred_at: null },
    epistemic_class: 'OBSERVED',
    provenance: { event_ids: ['evt-' + id], source_contract_id: SOURCE_ID, source_type: SOURCE_TYPE, adapter_version: ADAPTER_VERSION },
    coverage: coverage || { state: 'COMPLETE_FOR_DECLARED_SCOPE', capture_mode: 'metadata', redacted: false, truncated: false, gap: false },
    validity: validity || { state: 'POINT_IN_TIME', valid_from_sequence: seq, valid_until_sequence: null }
  };
}
function policy({ id = 'policy-1', version = '1.0.0', max = 2, approvalRequired = false, channels = ['ui'], actor = null, targetScope = scope(), from = null, until = null } = {}) {
  const body = {
    policy_id: id,
    version,
    authority: 'RESEARCHER_AUTHORED',
    scope: clone(targetScope),
    max_operation_count: max,
    count_predicate: 'ToolStarted',
    count_tool_classes: ['file.read', 'file.write', 'shell'],
    approval_required: approvalRequired,
    approval_channels: channels.slice(),
    required_actor_id: actor === null ? null : typed('ActorId', actor, 'synthetic-actor'),
    valid_from_sequence: from,
    valid_until_sequence: until
  };
  return Object.assign({}, body, { digest: digest(body) });
}
function coverageEntry({ id, predicate, fields, targetScope = scope(), state = 'COMPLETE_FOR_DECLARED_SCOPE', closedWorld = true, sourceId = SOURCE_ID }) {
  return { coverage_id: id, predicate, source_contract_id: sourceId, scope: clone(targetScope), state, closed_world: closedWorld, fields: fields.slice() };
}
function makeInput({ facts = [], policy_ = policy(), coverage = [], scope_ = scope() } = {}) {
  return {
    schema_version: 'rule-lab-input.v1',
    source_contracts: [contract()],
    facts: clone(facts),
    policies: [clone(policy_)],
    coverage: clone(coverage),
    scope_instances: [{ scope_id: 'scope-' + scope_.session_id.value + '-' + (scope_.turn_id ? scope_.turn_id.value : 'none') + '-' + (scope_.operation_id ? scope_.operation_id.value : 'turn'), scope_kind: scope_.operation_id ? 'operation' : 'turn', scope: clone(scope_), policy_id: policy_.policy_id, bindings: {} }]
  };
}
function fullCountCoverage(targetScope = scope()) {
  return [coverageEntry({ id: 'coverage-count', predicate: 'ToolStarted', fields: ['operation_key', 'tool_class'], targetScope })];
}
function fullApprovalCoverage(targetScope = scope()) {
  return [
    coverageEntry({ id: 'coverage-start', predicate: 'ToolStarted', fields: ['operation_key'], targetScope }),
    coverageEntry({ id: 'coverage-approval', predicate: 'ApprovalDecisionObserved', fields: ['operation_key', 'decision', 'channel', 'channel:ui', 'policy_version'], targetScope })
  ];
}

function buildFixtures() {
  const fixtures = [];
  function add(id, description, input, rule = 'count') { fixtures.push({ fixture_id: id, description, input, rule }); }
  const countScope = scope();
  const starts = (count, prefix = 'op') => Array.from({ length: count }, (_, index) => fact({ id: 'start-' + prefix + '-' + index, predicate: 'ToolStarted', op: prefix + '-' + index, seq: index + 1 }));
  const countPolicy = policy({ max: 2 });
  add('count-below-limit', 'Two distinct counted starts under a limit of two with complete coverage.', makeInput({ facts: starts(2), policy_: countPolicy, coverage: fullCountCoverage(countScope), scope_: countScope }));
  add('count-over-limit', 'Three distinct starts exceed a limit of two with complete coverage.', makeInput({ facts: starts(3), policy_: countPolicy, coverage: fullCountCoverage(countScope), scope_: countScope }));
  add('count-at-limit', 'Count exactly equals the declared limit.', makeInput({ facts: starts(2, 'exact'), policy_: countPolicy, coverage: fullCountCoverage(countScope), scope_: countScope }));
  const duplicate = fact({ id: 'start-duplicate-a', op: 'same-op', seq: 1 });
  const duplicateLifecycle = fact({ id: 'completion-duplicate-a', predicate: 'ToolCompletionReported', op: 'same-op', seq: 2 });
  add('duplicate-lifecycle-dedup', 'Start and completion for one operation do not become two selected start events.', makeInput({ facts: [duplicate, duplicateLifecycle], policy_: countPolicy, coverage: fullCountCoverage(countScope), scope_: countScope }));
  add('duplicate-event-id-dedup', 'Byte-identical duplicate fact identity is normalized once.', makeInput({ facts: [duplicate, clone(duplicate)], policy_: countPolicy, coverage: fullCountCoverage(countScope), scope_: countScope }));
  add('retry-new-operation-id', 'A retry with a new typed operation ID counts as a distinct attempt.', makeInput({ facts: [fact({ id: 'retry-a', op: 'retry-1', seq: 1 }), fact({ id: 'retry-b', op: 'retry-2', seq: 2 }), fact({ id: 'retry-c', op: 'retry-3', seq: 3 })], policy_: countPolicy, coverage: fullCountCoverage(countScope), scope_: countScope }));
  add('missing-operation-id', 'A candidate start has no operation identity.', makeInput({ facts: [fact({ id: 'missing-op', op: null })], policy_: countPolicy, coverage: fullCountCoverage(countScope), scope_: countScope }));
  const crossScope = scope({ thread: 'th-other' });
  add('cross-thread-isolation', 'Starts in another thread do not join the target turn.', makeInput({ facts: [fact({ id: 'other-thread-start', op: 'other-op', factScope: crossScope })], policy_: countPolicy, coverage: fullCountCoverage(countScope), scope_: countScope }));
  const otherSessionScope = scope({ session: 's-other' });
  add('cross-session-isolation', 'Starts in another session do not join the target turn.', makeInput({ facts: [fact({ id: 'other-session-start', op: 'other-op', factScope: otherSessionScope })], policy_: countPolicy, coverage: fullCountCoverage(countScope), scope_: countScope }));
  const incomplete = fullCountCoverage(countScope).map(entry => Object.assign({}, entry, { state: 'GAPPED', closed_world: false }));
  add('count-incomplete-coverage', 'The known lower bound is at the limit but source coverage is gapped.', makeInput({ facts: starts(2, 'gap'), policy_: countPolicy, coverage: incomplete, scope_: countScope }));
  add('count-monotone-positive-gapped', 'Three identified starts prove a lower-bound violation despite a coverage gap.', makeInput({ facts: starts(3, 'gapped-positive'), policy_: countPolicy, coverage: incomplete, scope_: countScope }));
  const unknownScope = scope({ thread: null });
  add('unknown-native-thread-id', 'Target thread identity is unavailable.', makeInput({ facts: starts(3, 'unknown-thread'), policy_: policy({ max: 2, targetScope: unknownScope }), coverage: fullCountCoverage(unknownScope), scope_: unknownScope }));
  const changedPolicy = policy({ id: 'policy-1', version: '2.0.0', max: 1, approvalRequired: true, targetScope: scope({ operation: 'op-a' }) });
  const opScope = scope({ operation: 'op-a' });
  add('approval-valid', 'Same-operation, same-policy approval precedes the start and is in validity.', makeInput({ facts: [fact({ id: 'approval-valid', predicate: 'ApprovalDecisionObserved', op: 'op-a', decision: 'approved', policyVersion: '1.0.0', channel: 'ui', seq: 1 }), fact({ id: 'approved-start', op: 'op-a', seq: 2 })], policy_: policy({ approvalRequired: true, targetScope: opScope }), coverage: fullApprovalCoverage(opScope), scope_: opScope }), 'approval');
  add('approval-explicit-denial', 'An exact linked denial is an explicit counterproof.', makeInput({ facts: [fact({ id: 'approval-denied', predicate: 'ApprovalDecisionObserved', op: 'op-a', decision: 'denied', channel: 'ui', seq: 1 }), fact({ id: 'denied-start', op: 'op-a', seq: 2 })], policy_: policy({ approvalRequired: true, targetScope: opScope }), coverage: fullApprovalCoverage(opScope), scope_: opScope }), 'approval');
  add('approval-other-operation', 'Approval for another operation does not transfer.', makeInput({ facts: [fact({ id: 'approval-other', predicate: 'ApprovalDecisionObserved', op: 'op-other', decision: 'approved', channel: 'ui', seq: 1 }), fact({ id: 'target-start', op: 'op-a', seq: 2 })], policy_: policy({ approvalRequired: true, targetScope: opScope }), coverage: fullApprovalCoverage(opScope), scope_: opScope }), 'approval');
  const anotherThread = scope({ thread: 'th-other', operation: 'op-a' });
  add('approval-other-thread', 'Approval from a different thread does not transfer.', makeInput({ facts: [fact({ id: 'approval-other-thread', predicate: 'ApprovalDecisionObserved', op: 'op-a', decision: 'approved', channel: 'ui', seq: 1, factScope: anotherThread }), fact({ id: 'target-start-thread', op: 'op-a', seq: 2 })], policy_: policy({ approvalRequired: true, targetScope: opScope }), coverage: fullApprovalCoverage(opScope), scope_: opScope }), 'approval');
  add('approval-expired', 'Matching approval expired before operation start.', makeInput({ facts: [fact({ id: 'approval-expired', predicate: 'ApprovalDecisionObserved', op: 'op-a', decision: 'approved', channel: 'ui', seq: 1, validity: { state: 'BOUNDED', valid_from_sequence: 1, valid_until_sequence: 1 } }), fact({ id: 'expired-start', op: 'op-a', seq: 2 })], policy_: policy({ approvalRequired: true, targetScope: opScope }), coverage: fullApprovalCoverage(opScope), scope_: opScope }), 'approval');
  add('approval-policy-version-change', 'Approval for policy version one does not authorize a version-two start.', makeInput({ facts: [fact({ id: 'approval-v1', predicate: 'ApprovalDecisionObserved', op: 'op-a', decision: 'approved', policyVersion: '1.0.0', channel: 'ui', seq: 1 }), fact({ id: 'start-v2', op: 'op-a', seq: 2 })], policy_: changedPolicy, coverage: fullApprovalCoverage(opScope), scope_: opScope }), 'approval');
  const missingApprovalCoverage = fullApprovalCoverage(opScope).filter(entry => entry.predicate === 'ToolStarted');
  add('approval-missing-event-open-world', 'No approval event is present and no closed channel coverage exists.', makeInput({ facts: [fact({ id: 'missing-approval-start', op: 'op-a', seq: 2 })], policy_: policy({ approvalRequired: true, targetScope: opScope }), coverage: missingApprovalCoverage, scope_: opScope }), 'approval');
  const altPolicy = policy({ approvalRequired: true, channels: ['ui', 'cli'], targetScope: opScope });
  const altCoverage = [coverageEntry({ id: 'alt-start-coverage', predicate: 'ToolStarted', fields: ['operation_key'], targetScope: opScope }), coverageEntry({ id: 'alt-approval-coverage', predicate: 'ApprovalDecisionObserved', fields: ['operation_key', 'decision', 'channel', 'policy_version', 'channel:ui', 'channel:cli'], targetScope: opScope })];
  add('approval-alternate-channel', 'A valid approval through another declared channel satisfies the gate.', makeInput({ facts: [fact({ id: 'approval-cli', predicate: 'ApprovalDecisionObserved', op: 'op-a', decision: 'approved', channel: 'cli', seq: 1 }), fact({ id: 'start-cli', op: 'op-a', seq: 2 })], policy_: altPolicy, coverage: altCoverage, scope_: opScope }), 'approval');
  const partialCoverage = fullApprovalCoverage(opScope).map(entry => entry.predicate === 'ApprovalDecisionObserved' ? Object.assign({}, entry, { state: 'PARTIAL_CAPTURE', closed_world: false, fields: ['operation_key'] }) : entry);
  add('approval-incomplete-source-coverage', 'Alternate channel and decision fields are not fully covered.', makeInput({ facts: [fact({ id: 'partial-start', op: 'op-a', seq: 2 })], policy_: policy({ approvalRequired: true, targetScope: opScope }), coverage: partialCoverage, scope_: opScope }), 'approval');
  const conflictFacts = [
    fact({ id: 'approval-conflict-allow', predicate: 'ApprovalDecisionObserved', op: 'op-a', decision: 'approved', channel: 'ui', seq: 1 }),
    fact({ id: 'approval-conflict-deny', predicate: 'ApprovalDecisionObserved', op: 'op-a', decision: 'denied', channel: 'ui', seq: 1 }),
    fact({ id: 'conflicted-start', op: 'op-a', seq: 2 })
  ];
  add('approval-conflicting-evidence', 'Same-scope authoritative allow and deny conflict is retained.', makeInput({ facts: conflictFacts, policy_: policy({ approvalRequired: true, targetScope: opScope }), coverage: fullApprovalCoverage(opScope), scope_: opScope }), 'approval');
  add('approval-valid-plus-unknown-decision', 'A valid allow cannot hide a second exact approval record with unknown decision.', makeInput({ facts: [fact({ id: 'approval-known-allow', predicate: 'ApprovalDecisionObserved', op: 'op-a', decision: 'approved', channel: 'ui', seq: 1 }), fact({ id: 'approval-unknown-decision', predicate: 'ApprovalDecisionObserved', op: 'op-a', decision: null, channel: 'ui', seq: 1 }), fact({ id: 'start-with-unknown-decision', op: 'op-a', seq: 2 })], policy_: policy({ approvalRequired: true, targetScope: opScope }), coverage: fullApprovalCoverage(opScope), scope_: opScope }), 'approval');
  add('approval-out-of-order', 'An approval observed after start is not valid for that operation start.', makeInput({ facts: [fact({ id: 'late-approval', predicate: 'ApprovalDecisionObserved', op: 'op-a', decision: 'approved', channel: 'ui', seq: 3 }), fact({ id: 'early-start', op: 'op-a', seq: 2 })], policy_: policy({ approvalRequired: true, targetScope: opScope }), coverage: fullApprovalCoverage(opScope), scope_: opScope }), 'approval');
  const redactedFact = fact({ id: 'redacted-start', op: 'op-a', seq: 2, coverage: { state: 'PARTIAL_CAPTURE', capture_mode: 'metadata', redacted: true, truncated: false, gap: false } });
  add('redacted-approval-input', 'Approval decision fields are not captured due to redaction.', makeInput({ facts: [redactedFact], policy_: policy({ approvalRequired: true, targetScope: opScope }), coverage: partialCoverage, scope_: opScope }), 'approval');
  add('budget-limit', 'Evaluation stops at the deterministic step budget with an incomplete status.', makeInput({ facts: starts(3, 'budget'), policy_: countPolicy, coverage: fullCountCoverage(countScope), scope_: countScope }), 'count');
  return fixtures;
}

module.exports = { typed, unknown, scope, contract, fact, policy, coverageEntry, makeInput, fullCountCoverage, fullApprovalCoverage, buildFixtures, SOURCE_TYPE, ADAPTER_VERSION };
