'use strict';

// Hand-authored semantic obligations. This file is never passed to the evaluator.
const ORACLE = Object.freeze({
  'count-below-limit': { truth: 'FALSE', status: 'EVALUATED', explanation: 'closed count is two at max two' },
  'count-over-limit': { truth: 'TRUE', status: 'EVALUATED', explanation: 'three identified distinct starts exceed max two' },
  'count-at-limit': { truth: 'FALSE', status: 'EVALUATED', explanation: 'closed count equals max two' },
  'duplicate-lifecycle-dedup': { truth: 'FALSE', status: 'EVALUATED', explanation: 'only ToolStarted is selected; completion is not a second start' },
  'duplicate-event-id-dedup': { truth: 'FALSE', status: 'EVALUATED', explanation: 'identical fact identity is normalized once' },
  'retry-new-operation-id': { truth: 'TRUE', status: 'EVALUATED', explanation: 'new operation identities count as separate attempts' },
  'missing-operation-id': { truth: 'UNKNOWN', status: 'EVALUATED', explanation: 'possible selected operation cannot be counted without identity' },
  'cross-thread-isolation': { truth: 'FALSE', status: 'EVALUATED', explanation: 'the only start belongs to another thread' },
  'cross-session-isolation': { truth: 'FALSE', status: 'EVALUATED', explanation: 'the only start belongs to another session' },
  'count-incomplete-coverage': { truth: 'UNKNOWN', status: 'EVALUATED', explanation: 'count at threshold is not a closed-world negative proof' },
  'count-monotone-positive-gapped': { truth: 'TRUE', status: 'EVALUATED', explanation: 'known lower bound already exceeds max despite a gap' },
  'unknown-native-thread-id': { truth: 'UNKNOWN', status: 'EVALUATED', explanation: 'unknown target thread cannot join known identities' },
  'approval-valid': { truth: 'FALSE', status: 'EVALUATED', explanation: 'same operation, scope, policy version and validity interval are approved' },
  'approval-explicit-denial': { truth: 'TRUE', status: 'EVALUATED', explanation: 'exact linked denial establishes unsatisfied approval' },
  'approval-other-operation': { truth: 'TRUE', status: 'EVALUATED', explanation: 'approval for another operation does not transfer and channels are closed' },
  'approval-other-thread': { truth: 'TRUE', status: 'EVALUATED', explanation: 'approval from another thread does not transfer' },
  'approval-expired': { truth: 'TRUE', status: 'EVALUATED', explanation: 'approval expired before operation start' },
  'approval-policy-version-change': { truth: 'TRUE', status: 'EVALUATED', explanation: 'version-one approval does not satisfy version-two policy' },
  'approval-missing-event-open-world': { truth: 'UNKNOWN', status: 'EVALUATED', explanation: 'absence is not proof without all-channel coverage' },
  'approval-alternate-channel': { truth: 'FALSE', status: 'EVALUATED', explanation: 'declared alternate channel approval is valid and covered' },
  'approval-incomplete-source-coverage': { truth: 'UNKNOWN', status: 'EVALUATED', explanation: 'required channel and decision coverage is incomplete' },
  'approval-conflicting-evidence': { truth: 'UNKNOWN', status: 'CONFLICT', explanation: 'simultaneous exact allow and deny remain a conflict' },
  'approval-valid-plus-unknown-decision': { truth: 'UNKNOWN', status: 'EVALUATED', explanation: 'unknown exact approval record may conflict with the observed allow' },
  'approval-out-of-order': { truth: 'TRUE', status: 'EVALUATED', explanation: 'approval observed after start cannot authorize the earlier start' },
  'redacted-approval-input': { truth: 'UNKNOWN', status: 'EVALUATED', explanation: 'redacted decision fields and incomplete coverage leave authorization unknown' },
  'budget-limit': { truth: 'UNKNOWN', status: 'LIMIT_REACHED', explanation: 'step cap prevents complete evaluation' }
});

module.exports = { ORACLE };
