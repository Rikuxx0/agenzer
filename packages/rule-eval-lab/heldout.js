'use strict';

const { clone } = require('./canonical');
const { SOURCE_ID, COUNT_RULE } = require('./rules');
const { scope, policy, fact, makeInput, fullCountCoverage, contract, typed } = require('./fixtures');
const { compositionalRoot } = require('./compositional');

function alternativeToolCount() {
  const target = scope();
  const input = makeInput({
    facts: [
      fact({ id: 'heldout-shell-1', predicate: 'ToolStarted', op: 'shell-1', toolClass: 'shell', seq: 1 }),
      fact({ id: 'heldout-shell-2', predicate: 'ToolStarted', op: 'shell-2', toolClass: 'shell', seq: 2 }),
      fact({ id: 'heldout-read-1', predicate: 'ToolStarted', op: 'read-1', toolClass: 'file.read', seq: 3 })
    ],
    policy_: policy({ max: 1, targetScope: target, approvalRequired: false }),
    coverage: fullCountCoverage(target),
    scope_: target
  });
  const b = Object.assign({}, clone(COUNT_RULE), { rule_id: 'HELDOUT-ALTERNATIVE-TOOL-COUNT' });
  return { behavior_id: b.rule_id, family: 'operation-frequency', b_rule: b, c_root: compositionalRoot(b), input };
}

function operationSequence() {
  const target = scope();
  const input = makeInput({ facts: [fact({ id: 'sequence-earlier', predicate: 'ToolStarted', op: 'sequence-a', seq: 10 }), fact({ id: 'sequence-later', predicate: 'ToolStarted', op: 'sequence-b', seq: 11 })], policy_: policy({ targetScope: target }), scope_: target });
  const b = {
    schema_version: 'model-b-rule.v1',
    rule_id: 'HELDOUT-OPERATION-SEQUENCE',
    version: '1.0.0',
    candidate_scope: 'turn',
    variables: [],
    source_contract_ids: [SOURCE_ID],
    condition: { op: 'AND', children: [{ op: 'SCOPE_CONSTRAINT', keys: ['session_id', 'thread_id', 'turn_id'] }, { op: 'RECORDED_BEFORE', left_fact: 'sequence-earlier', right_fact: 'sequence-later' }] },
    claim: 'The selected source recorded one operation start before another within this session.'
  };
  return { behavior_id: b.rule_id, family: 'temporal-sequence', b_rule: b, c_root: compositionalRoot(b), input };
}

function contextVersionBoundary() {
  const target = scope();
  const otherContract = Object.assign({}, contract(), { contract_id: 'synthetic.source.v2', version: '2.0.0', adapter_version: 'fixture-adapter.v2' });
  const otherSourceScope = scope({ source: 'synthetic-codex', adapter: 'fixture-adapter.v2' });
  const unrelated = fact({ id: 'heldout-other-adapter', predicate: 'ToolStarted', op: 'other-adapter-op', seq: 1, factScope: otherSourceScope });
  unrelated.provenance.source_contract_id = otherContract.contract_id;
  unrelated.provenance.adapter_version = otherContract.adapter_version;
  const input = makeInput({ facts: [unrelated], policy_: policy({ max: 0, targetScope: target }), coverage: fullCountCoverage(target), scope_: target });
  input.source_contracts.push(otherContract);
  const b = Object.assign({}, clone(COUNT_RULE), { rule_id: 'HELDOUT-CONTEXT-VERSION-BOUNDARY' });
  return { behavior_id: b.rule_id, family: 'source-version-boundary', b_rule: b, c_root: compositionalRoot(b), input };
}

module.exports = { alternativeToolCount, operationSequence, contextVersionBoundary };
