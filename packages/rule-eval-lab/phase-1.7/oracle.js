'use strict';

// These expectations are authored from the phase specification before the
// P1.7 evaluator and chain outputs are captured by the review-package builder.
const P17_ORACLE = Object.freeze({
  'chain-valid': { integrity: 'VERIFIED', checkpoint: 'VERIFIED', producer: 'UNVERIFIED', complete_observation: 'UNVERIFIED', truncation: 'VERIFIED_AGAINST_TEST_TERMINAL_CHECKPOINT' },
  'chain-modified-event': { integrity: 'INVALID', truth: 'UNKNOWN', evidence: 'withheld' },
  'chain-deleted-event': { integrity: 'INVALID', truth: 'UNKNOWN', evidence: 'withheld' },
  'chain-inserted-event': { integrity: 'INVALID', truth: 'UNKNOWN', evidence: 'withheld' },
  'chain-reordered-event': { integrity: 'INVALID', truth: 'UNKNOWN', evidence: 'withheld' },
  'chain-duplicate-event': { integrity: 'INVALID', truth: 'UNKNOWN', evidence: 'withheld' },
  'chain-replaced-checkpoint': { integrity: 'INVALID', checkpoint: 'INVALID', producer: 'UNVERIFIED', truth: 'UNKNOWN' },
  'chain-cross-session-substitution': { integrity: 'INVALID', truth: 'UNKNOWN' },
  'chain-source-version-spoof': { integrity: 'INVALID', truth: 'UNKNOWN' },
  'chain-tail-truncated-no-terminal': { integrity: 'VERIFIED', truncation: 'UNKNOWN_WITHOUT_TERMINAL_CHECKPOINT', complete_observation: 'UNVERIFIED' },
  'chain-tail-truncated-with-terminal': { integrity: 'VERIFIED', truncation: 'INVALID', complete_observation: 'UNVERIFIED' },
  'coverage-window-sequence-2': { end_sequence: 2, coverage: 'SYNTHETIC_ASSUMED', truth: 'FALSE', evaluation_status: 'EVALUATED' },
  'coverage-window-sequence-3': { end_sequence: 3, coverage: 'SYNTHETIC_ASSUMED', truth: 'TRUE', evaluation_status: 'PARTIAL' },
  'coverage-manifest-replacement': { truth: 'UNKNOWN', evidence: 'withheld' },
  'approval-linkage-substitution': { truth: 'UNKNOWN', approval_fact: 'absent', evidence: 'withheld' },
  'policy-version-substitution': { truth: 'UNKNOWN', policy_integrity: 'INVALID', evidence: 'withheld' },
  'native-sequence-gap': { integrity: 'INVALID', producer: 'UNVERIFIED', truth: 'UNKNOWN' }
});

module.exports = { P17_ORACLE };
