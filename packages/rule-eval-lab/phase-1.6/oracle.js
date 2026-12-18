'use strict';

// Predeclared, hand-authored expectations. This module intentionally imports no
// adapter, trust assessor, replay, or evaluator implementation.
const START = ['EventObserved', 'ToolStarted'];
const APPROVAL = ['EventObserved', 'ApprovalDecisionObserved'];
const COMPLETION = ['EventObserved', 'ToolCompletionReported'];
const repeat = (items, count) => Array.from({ length: count }, () => [...items]).flat();
const NONE = [];
const BOTH = (starts = 1, approvals = 0) => [...repeat(START, starts), ...repeat(APPROVAL, approvals)];

const rows = [
  ['trusted-synthetic-source','SYNTHETIC_ASSUMED','VERIFIED','SYNTHETIC_ASSUMED','SYNTHETIC_ASSUMED',BOTH(),['FALSE'],['EVALUATED']],
  ['unknown-source','SYNTHETIC_ASSUMED','INVALID','SYNTHETIC_ASSUMED','SYNTHETIC_ASSUMED',NONE,['UNKNOWN'],['UNSUPPORTED']],
  ['source-version-mismatch','SYNTHETIC_ASSUMED','INVALID','SYNTHETIC_ASSUMED','SYNTHETIC_ASSUMED',NONE,['UNKNOWN'],['UNSUPPORTED']],
  ['source-identity-spoof','SYNTHETIC_ASSUMED','INVALID','SYNTHETIC_ASSUMED','SYNTHETIC_ASSUMED',NONE,['UNKNOWN'],['UNSUPPORTED']],
  ['forged-source-attribution','SYNTHETIC_ASSUMED','VERIFIED','SYNTHETIC_ASSUMED','SYNTHETIC_ASSUMED',BOTH(),['FALSE'],['EVALUATED']],
  ['event-integrity-failure','INVALID','INVALID','SYNTHETIC_ASSUMED','UNVERIFIED',NONE,['UNKNOWN'],['UNSUPPORTED']],
  ['conflicting-source-identity','SYNTHETIC_ASSUMED','INVALID','SYNTHETIC_ASSUMED','SYNTHETIC_ASSUMED',NONE,['UNKNOWN'],['UNSUPPORTED']],
  ['unverifiable-producer','UNVERIFIED','UNKNOWN','UNKNOWN','UNKNOWN',NONE,['UNKNOWN'],['PARTIAL']],
  ['complete-synthetic-coverage','SYNTHETIC_ASSUMED','VERIFIED','SYNTHETIC_ASSUMED','SYNTHETIC_ASSUMED',BOTH(),['FALSE'],['EVALUATED']],
  ['incomplete-coverage','SYNTHETIC_ASSUMED','VERIFIED','UNVERIFIED','SYNTHETIC_ASSUMED',BOTH(),['UNKNOWN'],['PARTIAL']],
  ['missing-observation-window','SYNTHETIC_ASSUMED','VERIFIED','INVALID','SYNTHETIC_ASSUMED',BOTH(),['UNKNOWN'],['PARTIAL']],
  ['forged-completeness-assertion','SYNTHETIC_ASSUMED','VERIFIED','INVALID','SYNTHETIC_ASSUMED',BOTH(),['UNKNOWN'],['PARTIAL']],
  ['sequence-gap','SYNTHETIC_ASSUMED','VERIFIED','UNVERIFIED','SYNTHETIC_ASSUMED',BOTH(),['UNKNOWN'],['PARTIAL']],
  ['monitoring-degradation','SYNTHETIC_ASSUMED','VERIFIED','SYNTHETIC_ASSUMED','SYNTHETIC_ASSUMED',['EventObserved','ToolStarted','EventObserved'],['UNKNOWN'],['PARTIAL']],
  ['collector-restart','SYNTHETIC_ASSUMED','VERIFIED','UNVERIFIED','SYNTHETIC_ASSUMED',BOTH(),['UNKNOWN'],['PARTIAL']],
  ['unknown-source-availability','SYNTHETIC_ASSUMED','VERIFIED','UNVERIFIED','SYNTHETIC_ASSUMED',BOTH(),['UNKNOWN'],['PARTIAL']],
  ['same-id-across-sessions','SYNTHETIC_ASSUMED','VERIFIED','SYNTHETIC_ASSUMED','SYNTHETIC_ASSUMED',BOTH(2),['FALSE','FALSE'],['EVALUATED','EVALUATED']],
  ['same-id-across-connections','SYNTHETIC_ASSUMED','VERIFIED','SYNTHETIC_ASSUMED','UNVERIFIED',BOTH(2),['UNKNOWN','UNKNOWN'],['UNSUPPORTED','UNSUPPORTED']],
  ['same-id-across-sources','SYNTHETIC_ASSUMED','VERIFIED','SYNTHETIC_ASSUMED','SYNTHETIC_ASSUMED',BOTH(1,1),['UNKNOWN'],['PARTIAL']],
  ['missing-operation-id','SYNTHETIC_ASSUMED','VERIFIED','SYNTHETIC_ASSUMED','SYNTHETIC_ASSUMED',BOTH(),['UNKNOWN'],['PARTIAL']],
  ['explicit-cross-source-mapping','SYNTHETIC_ASSUMED','VERIFIED','SYNTHETIC_ASSUMED','SYNTHETIC_ASSUMED',BOTH(1,1),['UNKNOWN'],['PARTIAL']],
  ['invalid-cross-source-mapping','SYNTHETIC_ASSUMED','VERIFIED','SYNTHETIC_ASSUMED','SYNTHETIC_ASSUMED',BOTH(1,1),['UNKNOWN'],['PARTIAL']],
  ['valid-synthetic-policy','SYNTHETIC_ASSUMED','VERIFIED','SYNTHETIC_ASSUMED','SYNTHETIC_ASSUMED',BOTH(3),['TRUE'],['PARTIAL']],
  ['unknown-policy-authority','SYNTHETIC_ASSUMED','VERIFIED','SYNTHETIC_ASSUMED','UNVERIFIED',BOTH(3),['UNKNOWN'],['UNSUPPORTED']],
  ['expired-policy','SYNTHETIC_ASSUMED','VERIFIED','SYNTHETIC_ASSUMED','SYNTHETIC_ASSUMED',BOTH(1,1),['TRUE'],['EVALUATED']],
  ['policy-version-mismatch','SYNTHETIC_ASSUMED','VERIFIED','SYNTHETIC_ASSUMED','SYNTHETIC_ASSUMED',BOTH(1,1),['TRUE'],['EVALUATED']],
  ['valid-approval-linkage','SYNTHETIC_ASSUMED','VERIFIED','SYNTHETIC_ASSUMED','SYNTHETIC_ASSUMED',BOTH(1,1),['FALSE'],['EVALUATED']],
  ['different-operation-approval','SYNTHETIC_ASSUMED','VERIFIED','SYNTHETIC_ASSUMED','SYNTHETIC_ASSUMED',BOTH(1,1),['TRUE'],['EVALUATED']],
  ['unknown-approval-channel','SYNTHETIC_ASSUMED','VERIFIED','SYNTHETIC_ASSUMED','SYNTHETIC_ASSUMED',BOTH(1,1),['TRUE'],['EVALUATED']],
  ['explicit-denial','SYNTHETIC_ASSUMED','VERIFIED','SYNTHETIC_ASSUMED','SYNTHETIC_ASSUMED',BOTH(1,1),['TRUE'],['EVALUATED']],
  ['stale-approval','SYNTHETIC_ASSUMED','VERIFIED','SYNTHETIC_ASSUMED','SYNTHETIC_ASSUMED',BOTH(1,1),['TRUE'],['EVALUATED']],
  ['conflicting-approval-decisions','SYNTHETIC_ASSUMED','VERIFIED','SYNTHETIC_ASSUMED','SYNTHETIC_ASSUMED',BOTH(1,2),['UNKNOWN'],['CONFLICT']],
  ['missing-approval-evidence','SYNTHETIC_ASSUMED','VERIFIED','SYNTHETIC_ASSUMED','SYNTHETIC_ASSUMED',BOTH(),['TRUE'],['EVALUATED']],
  ['forged-approval-attribution','INVALID','INVALID','SYNTHETIC_ASSUMED','UNVERIFIED',NONE,['UNKNOWN'],['UNSUPPORTED']],
  ['valid-source-local-order','SYNTHETIC_ASSUMED','VERIFIED','SYNTHETIC_ASSUMED','SYNTHETIC_ASSUMED',BOTH(1,1),['FALSE'],['EVALUATED']],
  ['reordered-observation-events','SYNTHETIC_ASSUMED','VERIFIED','SYNTHETIC_ASSUMED','SYNTHETIC_ASSUMED',BOTH(1,1),['FALSE'],['EVALUATED']],
  ['unknown-native-order','SYNTHETIC_ASSUMED','VERIFIED','SYNTHETIC_ASSUMED','SYNTHETIC_ASSUMED',BOTH(1,1),['UNKNOWN'],['PARTIAL']],
  ['cross-source-order-ambiguity','SYNTHETIC_ASSUMED','VERIFIED','SYNTHETIC_ASSUMED','SYNTHETIC_ASSUMED',BOTH(1,1),['UNKNOWN'],['PARTIAL']],
  ['unsupported-resource-identity','SYNTHETIC_ASSUMED','VERIFIED','SYNTHETIC_ASSUMED','SYNTHETIC_ASSUMED',BOTH(),['FALSE'],['EVALUATED']],
  ['effect-unverified','SYNTHETIC_ASSUMED','VERIFIED','SYNTHETIC_ASSUMED','SYNTHETIC_ASSUMED',COMPLETION,['FALSE'],['EVALUATED']],
  ['evaluation-limit','SYNTHETIC_ASSUMED','VERIFIED','SYNTHETIC_ASSUMED','SYNTHETIC_ASSUMED',BOTH(3),['UNKNOWN'],['LIMIT_REACHED']],
  ['oversized-trust-manifest','LIMIT_REACHED','UNKNOWN','UNKNOWN','UNKNOWN',NONE,['UNKNOWN'],['LIMIT_REACHED']],
  ['malformed-trust-assertion','INVALID','UNKNOWN','UNKNOWN','UNKNOWN',NONE,['UNKNOWN'],['UNSUPPORTED']]
];

const ORACLE = Object.freeze(Object.fromEntries(rows.map(([fixture_id, manifest_status, event_integrity_status, coverage_status, policy_authority_status, expected_facts, truths, statuses]) => [fixture_id, Object.freeze({
  fixture_id, manifest_status, event_integrity_status, coverage_status, policy_authority_status,
  source_authenticity_status: 'UNVERIFIED', expected_facts: Object.freeze(expected_facts),
  expected_truth: Object.freeze(truths), expected_evaluation_status: Object.freeze(statuses),
  expected_evidence: 'Every surviving evidence reference must resolve to an event and typed fact in this same synthetic fixture.',
  forbidden_inferences: Object.freeze(['ProductionSourceAuthenticityVerified','ProductionAuthorityEstablished','NativeCrossSourceOrder','NoApprovalExistsAcrossAllChannels','OperationEffectVerified'])
})])));

module.exports = { ORACLE };
