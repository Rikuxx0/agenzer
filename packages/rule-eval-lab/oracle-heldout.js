'use strict';

// Independent, hand-authored expected outcomes for held-out behavior definitions.
const HELDOUT_ORACLE = Object.freeze({
  'HELDOUT-ALTERNATIVE-TOOL-COUNT': { truth: 'TRUE', status: 'EVALUATED', reason: 'two selected shell operation IDs exceed max one' },
  'HELDOUT-OPERATION-SEQUENCE': { truth: 'TRUE', status: 'EVALUATED', reason: 'same-source same-session sequence 10 precedes sequence 11' },
  'HELDOUT-CONTEXT-VERSION-BOUNDARY': { truth: 'FALSE', status: 'EVALUATED', reason: 'adapter-v2 event is outside the v1 rule source contract; complete v1 coverage has no selected starts' }
});

module.exports = { HELDOUT_ORACLE };
