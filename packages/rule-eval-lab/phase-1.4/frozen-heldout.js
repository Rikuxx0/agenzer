'use strict';

const { approval, start, approvalCoverage, approvalPolicy, buildInput } = require('./fixtures');
const { scope } = require('../fixtures');

// These cases were defined only after frozen-libraries.json recorded both module library digests.
function buildFrozenHoldout() {
  const targetScope = scope({ operation: 'op-1' });
  const validFromThree = approvalPolicy(targetScope, { from: 3 });
  const validFromOne = approvalPolicy(targetScope, { from: 1 });
  return [
    {
      fixture_id: 'holdout-approval-outside-policy-validity', family: 'approval', heldout_family: 'policy-validity-boundary',
      description: 'Exact approved event precedes the policy valid-from sequence; it cannot satisfy the gate at start.',
      input: buildInput({ family: 'approval', facts: [approval('holdout-approval-before-validity', 'op-1', 'approved', 1), start('holdout-start-before-validity', 'op-1', 2)], scope: targetScope, policy: validFromThree, coverage: approvalCoverage(targetScope) })
    },
    {
      fixture_id: 'holdout-approval-inside-policy-validity', family: 'approval', heldout_family: 'policy-validity-boundary',
      description: 'Matching approval and operation start both fall within the policy validity interval.',
      input: buildInput({ family: 'approval', facts: [approval('holdout-approval-in-validity', 'op-1', 'approved', 1), start('holdout-start-in-validity', 'op-1', 2)], scope: targetScope, policy: validFromOne, coverage: approvalCoverage(targetScope) })
    }
  ];
}

module.exports = { buildFrozenHoldout };
