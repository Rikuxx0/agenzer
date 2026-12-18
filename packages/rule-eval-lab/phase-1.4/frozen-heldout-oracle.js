'use strict';

// Written from policy interval semantics before running either new held-out case.
const FROZEN_HOLDOUT_ORACLE = Object.freeze({
  'holdout-approval-outside-policy-validity': {
    truth: 'TRUE', status: 'EVALUATED', required_evidence: [['evt-holdout-start-before-validity', 'operation-start']],
    forbidden_evidence: [['evt-holdout-approval-before-validity', 'approval']],
    reason: 'The approval is before the policy valid-from sequence, so it does not cover the start; complete closed-world channel coverage proves no valid decision.'
  },
  'holdout-approval-inside-policy-validity': {
    truth: 'FALSE', status: 'EVALUATED', required_evidence: [['evt-holdout-approval-in-validity', 'approval'], ['evt-holdout-start-in-validity', 'operation-start']],
    reason: 'The exact approval precedes the start and both occur within the policy validity interval.'
  }
});

module.exports = { FROZEN_HOLDOUT_ORACLE };
