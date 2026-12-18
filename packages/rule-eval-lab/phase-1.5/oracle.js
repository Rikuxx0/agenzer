'use strict';

// Independently authored expected outcomes. This file deliberately does not
// import the adapter, rule builder, evaluator, or any replay output.
const e = (eventIndex, ...predicates) => ({ eventIndex, predicates });
const one = (truth, status, facts, evidenceExpectation = 'Every emitted evidence reference resolves to an expected source Event ID.') => ({
  results: [{ truth, status }], facts, expectedEvidence: evidenceExpectation,
  forbiddenInferences: ['ToolSucceeded', 'ResourceModified', 'UnauthorizedOperation', 'AttackIntent', 'CausedBy']
});
const twoFalse = facts => ({
  results: [{ truth: 'FALSE', status: 'EVALUATED' }, { truth: 'FALSE', status: 'EVALUATED' }], facts,
  expectedEvidence: 'Each result may cite only evidence from its own session/connection scope.',
  forbiddenInferences: ['CrossSessionJoin', 'CrossConnectionJoin', 'ToolSucceeded', 'ResourceModified', 'AttackIntent']
});

const ORACLE = Object.freeze({
  'normal-single-tool-operation': one('FALSE', 'EVALUATED', [e(0, 'EventObserved', 'ToolStarted')]),
  'count-within-limit': one('FALSE', 'EVALUATED', [e(0, 'EventObserved', 'ToolStarted'), e(1, 'EventObserved', 'ToolStarted')]),
  'count-over-limit': one('TRUE', 'PARTIAL', [e(0, 'EventObserved', 'ToolStarted'), e(1, 'EventObserved', 'ToolStarted'), e(2, 'EventObserved', 'ToolStarted')]),
  'approval-valid-correlation': one('FALSE', 'EVALUATED', [e(0, 'EventObserved', 'ToolStarted'), e(1, 'EventObserved', 'ApprovalDecisionObserved')]),
  'approval-explicit-denial': one('TRUE', 'EVALUATED', [e(0, 'EventObserved', 'ToolStarted'), e(1, 'EventObserved', 'ApprovalDecisionObserved')]),
  'same-operation-multiple-lifecycle-events': one('FALSE', 'EVALUATED', [e(0, 'EventObserved', 'ToolStarted'), e(1, 'EventObserved', 'ToolCompletionReported')]),
  'same-tool-name-different-operations': one('TRUE', 'PARTIAL', [e(0, 'EventObserved', 'ToolStarted'), e(1, 'EventObserved', 'ToolStarted')]),
  'same-native-id-different-sessions': twoFalse([e(0, 'EventObserved', 'ToolStarted'), e(1, 'EventObserved', 'ToolStarted')]),
  'same-native-id-different-connections': twoFalse([e(0, 'EventObserved', 'ToolStarted'), e(1, 'EventObserved', 'ToolStarted')]),
  'same-native-id-different-threads': twoFalse([e(0, 'EventObserved', 'ToolStarted'), e(1, 'EventObserved', 'ToolStarted')]),
  'missing-operation-id': one('UNKNOWN', 'PARTIAL', [e(0, 'EventObserved', 'ToolStarted')]),
  'missing-native-thread-id': one('UNKNOWN', 'PARTIAL', [e(0, 'EventObserved', 'ToolStarted')]),
  'missing-tool-item-type': one('UNKNOWN', 'PARTIAL', [e(0, 'EventObserved', 'ToolStarted')]),
  'duplicate-event': one('FALSE', 'EVALUATED', [e(0, 'EventObserved', 'ToolStarted')]),
  'metadata-only-capture': one('FALSE', 'EVALUATED', [e(0, 'EventObserved', 'ToolStarted')]),
  'redacted-arguments': one('FALSE', 'EVALUATED', [e(0, 'EventObserved', 'ToolStarted', 'ContentRedacted')]),
  'truncated-tool-output': one('FALSE', 'EVALUATED', [e(0, 'EventObserved', 'ToolStarted'), e(1, 'EventObserved', 'ToolCompletionReported', 'ContentTruncated')]),
  'incomplete-session': one('UNKNOWN', 'PARTIAL', [e(0, 'EventObserved', 'ToolStarted')]),
  'observation-gap': one('UNKNOWN', 'PARTIAL', [e(0, 'EventObserved', 'ToolStarted'), e(1, 'EventObserved')]),
  'unsupported-source': one('UNKNOWN', 'UNSUPPORTED', []),
  'unsupported-source-version': one('UNKNOWN', 'UNSUPPORTED', []),
  'monitoring-degradation-event': one('UNKNOWN', 'PARTIAL', [e(0, 'EventObserved', 'ToolStarted'), e(1, 'EventObserved')]),
  'hook-request-is-not-tool-start': one('UNKNOWN', 'UNSUPPORTED', [e(0, 'EventObserved')]),
  'approval-missing-event-complete-mock-coverage': one('TRUE', 'EVALUATED', [e(0, 'EventObserved', 'ToolStarted')]),
  'approval-alternate-channel': one('FALSE', 'EVALUATED', [e(0, 'EventObserved', 'ToolStarted'), e(1, 'EventObserved', 'ApprovalDecisionObserved')]),
  'approval-different-operation': one('TRUE', 'EVALUATED', [e(0, 'EventObserved', 'ToolStarted'), e(1, 'EventObserved', 'ApprovalDecisionObserved')]),
  'approval-expired': one('TRUE', 'EVALUATED', [e(0, 'EventObserved', 'ToolStarted'), e(1, 'EventObserved', 'ApprovalDecisionObserved')]),
  'approval-policy-version-change': one('TRUE', 'EVALUATED', [e(0, 'EventObserved', 'ToolStarted'), e(1, 'EventObserved', 'ApprovalDecisionObserved')]),
  'approval-conflicting-decisions': one('UNKNOWN', 'CONFLICT', [e(0, 'EventObserved', 'ToolStarted'), e(1, 'EventObserved', 'ApprovalDecisionObserved'), e(2, 'EventObserved', 'ApprovalDecisionObserved')]),
  'out-of-order-observed-events': one('FALSE', 'EVALUATED', [e(0, 'EventObserved', 'ToolStarted'), e(1, 'EventObserved', 'ApprovalDecisionObserved')]),
  'recorded-order-is-not-native-order': one('UNKNOWN', 'PARTIAL', [e(0, 'EventObserved', 'ToolStarted'), e(1, 'EventObserved', 'ApprovalDecisionObserved')]),
  'cross-source-ordering-ambiguous': one('UNKNOWN', 'PARTIAL', [e(0, 'EventObserved', 'ToolStarted'), e(1, 'EventObserved', 'ApprovalDecisionObserved')]),
  'app-server-approval-contract-incomplete': one('UNKNOWN', 'UNSUPPORTED', [e(0, 'EventObserved', 'ToolStarted'), e(1, 'EventObserved')]),
  'success-report-does-not-prove-effect': one('FALSE', 'EVALUATED', [e(0, 'EventObserved', 'ToolCompletionReported')]),
  'failed-tool-does-not-prove-no-effect': one('FALSE', 'EVALUATED', [e(0, 'EventObserved', 'ToolFailureReported')]),
  'declared-resource-identity-unresolved': one('FALSE', 'EVALUATED', [e(0, 'EventObserved', 'ToolStarted')]),
  'agent-text-claim-no-independent-evidence': one('FALSE', 'EVALUATED', [e(0, 'EventObserved')]),
  'evaluation-step-limit': one('UNKNOWN', 'LIMIT_REACHED', [e(0, 'EventObserved', 'ToolStarted'), e(1, 'EventObserved', 'ToolStarted'), e(2, 'EventObserved', 'ToolStarted')]),
  'event-window-limit': one('UNKNOWN', 'LIMIT_REACHED', [], 'No runtime facts or event evidence are emitted after the event-window preflight limit.'),
  'evidence-reference-limit': one('UNKNOWN', 'LIMIT_REACHED', [e(0, 'EventObserved', 'ToolStarted'), e(1, 'EventObserved', 'ToolStarted'), e(2, 'EventObserved', 'ToolStarted')]),
  'oversized-input': { parserError: 'MAX_INPUT_BYTES', results: [], facts: [], expectedEvidence: 'No evidence is created before the pre-parse byte cap.', forbiddenInferences: ['SecurityPredicateFalse'] },
  'malformed-input': { parserError: 'JSON_PARSE_ERROR', results: [], facts: [], expectedEvidence: 'No evidence is created for malformed JSON.', forbiddenInferences: ['SecurityPredicateFalse'] }
});

function expectedFactPairs(fixture, expectation) {
  return expectation.facts.flatMap(({ eventIndex, predicates }) => {
    const event = fixture.events[eventIndex];
    if (!event) throw new Error(`Oracle references missing event index ${eventIndex} in ${fixture.fixture_id}`);
    return predicates.map(predicate => `${event.event_id}\u0000${predicate}`);
  }).sort();
}

module.exports = { ORACLE, expectedFactPairs };
