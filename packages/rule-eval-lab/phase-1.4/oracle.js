'use strict';

// Hand-authored from the behavior cards and evidence obligations, independent of evaluator output.
// This module is only imported by the test/report harness and is never passed to an evaluator.
const PHASE14_ORACLE = Object.freeze({
  'lifecycle-correlated': { truth: 'TRUE', status: 'EVALUATED', required_evidence: [['evt-start-op-1', 'positive-witness'], ['evt-complete-op-1', 'positive-witness']], forbidden_inferences: ['completion means success', 'record order means causality'] },
  'lifecycle-duplicate-start-record': { truth: 'TRUE', status: 'EVALUATED', required_evidence: [['evt-start-op-1', 'positive-witness'], ['evt-complete-op-1', 'positive-witness']], forbidden_inferences: ['duplicate event means second operation'] },
  'lifecycle-missing-completion': { truth: 'UNKNOWN', status: 'EVALUATED', required_evidence: [['evt-start-op-1', 'positive-witness']], forbidden_inferences: ['missing completion means failure', 'start means success'] },
  'lifecycle-redacted-content': { truth: 'TRUE', status: 'EVALUATED', required_evidence: [['evt-lifecycle-redacted-start', 'positive-witness'], ['evt-lifecycle-redacted-finish', 'positive-witness']], forbidden_inferences: ['redacted content is interpreted', 'completion means success'] },
  'lifecycle-cross-thread-completion': { truth: 'UNKNOWN', status: 'EVALUATED', required_evidence: [['evt-start-op-1', 'positive-witness']], forbidden_evidence: [['evt-complete-other-thread', 'positive-witness']], forbidden_inferences: ['other-thread event joins target operation'] },
  'lifecycle-cross-session-completion': { truth: 'UNKNOWN', status: 'EVALUATED', required_evidence: [['evt-start-op-1', 'positive-witness']], forbidden_evidence: [['evt-complete-other-session', 'positive-witness']], forbidden_inferences: ['other-session event joins target operation'] },
  'lifecycle-variable-operation-mismatch': { truth: 'UNKNOWN', status: 'EVALUATED', forbidden_evidence: [['evt-start-op-1', 'positive-witness']], forbidden_inferences: ['different OperationKey binds to target operation'] },
  'count-over-limit': { truth: 'TRUE', status: 'EVALUATED', required_evidence: [['evt-count-start-1', 'counted-operation'], ['evt-count-start-2', 'counted-operation'], ['evt-count-start-3', 'counted-operation']], required_coverage: ['coverage-count'], forbidden_inferences: ['count means malicious intent'] },
  'count-under-limit': { truth: 'FALSE', status: 'EVALUATED', required_coverage: ['negative-proof'], forbidden_inferences: ['completion records are operation starts'] },
  'count-positive-with-gap': { truth: 'TRUE', status: 'EVALUATED', required_evidence: [['evt-count-start-1', 'counted-operation'], ['evt-count-start-2', 'counted-operation'], ['evt-count-start-3', 'counted-operation']], required_coverage: ['state:GAPPED'], forbidden_inferences: ['gapped input makes the lower-bound positive false'] },
  'count-duplicate-operation': { truth: 'FALSE', status: 'EVALUATED', required_coverage: ['negative-proof'], forbidden_inferences: ['two events with same OperationKey count as two distinct operations'] },
  'count-limit-reached': { truth: 'UNKNOWN', status: 'LIMIT_REACHED', forbidden_inferences: ['partial traversal is complete'] },
  'approval-explicit-denial': { truth: 'TRUE', status: 'EVALUATED', required_evidence: [['evt-approval-deny', 'denial'], ['evt-approval-start', 'operation-start']], required_coverage: ['coverage-approval'], forbidden_inferences: ['denial means operation had an effect'] },
  'approval-valid-allow': { truth: 'FALSE', status: 'EVALUATED', required_evidence: [['evt-approval-allow', 'approval'], ['evt-approval-allow-start', 'operation-start']], required_coverage: ['coverage-approval'], forbidden_inferences: ['approval observation authorizes unrelated operations'] },
  'approval-missing-open-coverage': { truth: 'UNKNOWN', status: 'EVALUATED', required_evidence: [['evt-approval-no-record-start', 'operation-start']], required_coverage: ['state:PARTIAL_CAPTURE'], forbidden_inferences: ['no approval record means no approval existed'] },
  'approval-conflicting-decisions': { truth: 'UNKNOWN', status: 'CONFLICT', required_evidence: [['evt-approval-conflict-allow', 'approval'], ['evt-approval-conflict-deny', 'denial']], forbidden_inferences: ['last event wins'] },
  'approval-alternate-allowed-channel': { truth: 'FALSE', status: 'EVALUATED', required_evidence: [['evt-approval-cli-allow', 'approval'], ['evt-approval-cli-start', 'operation-start']], forbidden_inferences: ['channel names are interchangeable without policy declaration'] },
  'holdout-policy-version-boundary': { truth: 'TRUE', status: 'EVALUATED', required_evidence: [['evt-holdout-new-policy-start', 'operation-start']], forbidden_inferences: ['approval for version 1.0.0 satisfies version 2.0.0'] },
  'holdout-policy-version-current-allow': { truth: 'FALSE', status: 'EVALUATED', required_evidence: [['evt-holdout-current-version-approval', 'approval'], ['evt-holdout-current-policy-start', 'operation-start']], forbidden_inferences: ['current version approval applies outside its exact operation'] },
  'review-source-version-mismatch': { validation_error: 'SOURCE_CONTRACT_MISMATCH', forbidden_inferences: ['source version mismatch is a security-rule FALSE result'] }
  , 'review-unknown-predicate': { validation_error: 'PREDICATE_UNSUPPORTED', forbidden_inferences: ['unknown predicate defaults to FALSE'] }
  , 'review-malformed-typed-fact': { validation_error: 'TYPE_MISMATCH', forbidden_inferences: ['invalid operation identity defaults to a non-match/FALSE'] }
  , 'review-event-window-limit': { truth: 'UNKNOWN', status: 'LIMIT_REACHED', forbidden_inferences: ['event-budget cutoff is complete absence'] }
});

module.exports = { PHASE14_ORACLE };
