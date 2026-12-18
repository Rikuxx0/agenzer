'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const lab = require('../packages/rule-eval-lab');
const { ORACLE } = require('../packages/rule-eval-lab/oracle');
const { buildFixtures, scope, policy, makeInput, fact, coverageEntry } = require('../packages/rule-eval-lab/fixtures');
const { COUNT_RULE, APPROVAL_RULE, SOURCE_ID } = require('../packages/rule-eval-lab/rules');
const { BRICK_LIBRARY, compositionalRoot, evaluateCompositionalRule } = require('../packages/rule-eval-lab/compositional');
const { alternativeToolCount, operationSequence, contextVersionBoundary } = require('../packages/rule-eval-lab/heldout');
const { HELDOUT_ORACLE } = require('../packages/rule-eval-lab/oracle-heldout');

const selectedRule = fixture => fixture.rule === 'count' ? COUNT_RULE : APPROVAL_RULE;
const optionsFor = fixture => fixture.fixture_id === 'budget-limit' ? { budget: { maxEvaluationSteps: 1 } } : {};

test('Strong Kleene AND, OR, and NOT truth tables', () => {
  const values = ['TRUE', 'FALSE', 'UNKNOWN'];
  const expectedAnd = [
    ['TRUE', 'FALSE', 'UNKNOWN'],
    ['FALSE', 'FALSE', 'FALSE'],
    ['UNKNOWN', 'FALSE', 'UNKNOWN']
  ];
  const expectedOr = [
    ['TRUE', 'TRUE', 'TRUE'],
    ['TRUE', 'FALSE', 'UNKNOWN'],
    ['TRUE', 'UNKNOWN', 'UNKNOWN']
  ];
  for (let row = 0; row < values.length; row += 1) {
    assert.deepEqual(values.map(right => lab.and([values[row], right])), expectedAnd[row]);
    assert.deepEqual(values.map(right => lab.or([values[row], right])), expectedOr[row]);
  }
  assert.deepEqual(values.map(lab.not), ['FALSE', 'TRUE', 'UNKNOWN']);
});

test('all deterministic fixtures match the independent oracle in B and C', () => {
  const fixtures = buildFixtures();
  assert.equal(fixtures.length, Object.keys(ORACLE).length);
  for (const fixture of fixtures) {
    const rule = selectedRule(fixture);
    const options = optionsFor(fixture);
    const b = lab.evaluateRule(rule, fixture.input, options).results[0];
    const c = evaluateCompositionalRule(compositionalRoot(rule), fixture.input, options).results[0];
    const expected = ORACLE[fixture.fixture_id];
    assert.ok(expected, 'missing independent oracle case: ' + fixture.fixture_id);
    assert.equal(b.truth_value, expected.truth, fixture.fixture_id + ' B truth');
    assert.equal(b.evaluation_status, expected.status, fixture.fixture_id + ' B status');
    assert.deepEqual(lab.commonProjection(c), lab.commonProjection(b), fixture.fixture_id + ' B/C common projection');
    assert.equal(c.truth_value, expected.truth, fixture.fixture_id + ' C truth');
    assert.equal(c.evaluation_status, expected.status, fixture.fixture_id + ' C status');
  }
});

test('evidence, coverage, conflict, and uncertainty obligations are retained', () => {
  const fixtures = buildFixtures();
  const byId = new Map(fixtures.map(fixture => [fixture.fixture_id, fixture]));
  const get = (id, rule) => lab.evaluateRule(rule, byId.get(id).input, optionsFor(byId.get(id))).results[0];
  const positiveCount = get('count-over-limit', COUNT_RULE);
  assert.ok(positiveCount.evidence_refs.some(ref => ref.role === 'counted-operation'));
  assert.equal(positiveCount.matched_evidence_ids.length, 3);
  const negativeCount = get('count-below-limit', COUNT_RULE);
  assert.ok(negativeCount.coverage_status.some(item => item.proof_role === 'negative-proof'));
  const lowerBound = get('count-monotone-positive-gapped', COUNT_RULE);
  assert.equal(lowerBound.truth_value, 'TRUE');
  assert.equal(lowerBound.completeness, 'PARTIAL');
  assert.ok(lowerBound.missing_evidence.length > 0);
  const approved = get('approval-valid', APPROVAL_RULE);
  assert.ok(approved.evidence_refs.some(ref => ref.role === 'approval'));
  const denied = get('approval-explicit-denial', APPROVAL_RULE);
  assert.ok(denied.evidence_refs.some(ref => ref.role === 'denial'));
  const conflict = get('approval-conflicting-evidence', APPROVAL_RULE);
  assert.equal(conflict.truth_value, 'UNKNOWN');
  assert.equal(conflict.evaluation_status, 'CONFLICT');
  assert.ok(conflict.conflicts[0].evidence_ids.length >= 2);
  assert.equal(get('approval-missing-event-open-world', APPROVAL_RULE).truth_value, 'UNKNOWN');
});

test('canonical output and compilation are stable across repeated calls', () => {
  const fixture = buildFixtures().find(item => item.fixture_id === 'approval-valid');
  const rule = selectedRule(fixture);
  const root = compositionalRoot(rule);
  const first = evaluateCompositionalRule(root, fixture.input, { explain: true });
  const second = evaluateCompositionalRule(root, fixture.input, { explain: true });
  assert.equal(lab.stableStringify(first.compilation), lab.stableStringify(second.compilation));
  assert.equal(lab.stableStringify(first.results), lab.stableStringify(second.results));
  assert.equal(first.results[0].result_id, second.results[0].result_id);
  const compiledApproval = lab.compileRule(root, BRICK_LIBRARY).rule;
  const approvalBase = buildFixtures().find(item => item.fixture_id === 'approval-valid').input;
  assert.equal(lab.evaluateRule(compiledApproval, approvalBase).results[0].result_id, first.results[0].result_id);
  assert.equal(lab.evaluateRule(APPROVAL_RULE, approvalBase).results[0].result_id, first.results[0].result_id);
  assert.equal(first.results[0].extensions.model_c.brick_instances[0].brick_id, 'CurrentTurnScope');
  assert.ok(first.results[0].extensions.model_c.rule_to_ast_mapping.length > 0);
  const approvalNode = first.results[0].extensions.model_c.evaluated_predicates.find(item => item.operator === 'APPROVAL_GATE_VIOLATION');
  assert.ok(approvalNode && approvalNode.matched_evidence.some(ref => ref.role === 'approval'));
  assert.ok(first.results[0].evidence_refs.some(ref => ref.role === 'operation-start'));
});

test('typed namespaces and unknown identities never unify', () => {
  assert.equal(lab.typedEqual(lab.typed('OperationKey', 'op-1', 'namespace-a'), lab.typed('OperationKey', 'op-1', 'namespace-b')), false);
  assert.equal(lab.typedEqual(lab.unknown('OperationKey', 'namespace-a', 'missing'), lab.unknown('OperationKey', 'namespace-a', 'missing')), undefined);
  assert.equal(lab.typedEqual(lab.typed('OperationKey', 'op-1', 'namespace-a'), lab.typed('ThreadId', 'op-1', 'namespace-a')), false);
});

test('malformed input, conflicting duplicate IDs, and unknown predicates are not treated as FALSE', () => {
  const base = buildFixtures().find(item => item.fixture_id === 'count-over-limit').input;
  const malformed = structuredClone(base);
  malformed.facts[0].arguments.operation_key = { type: 'ThreadId', namespace: 'synthetic-thread', value: 'op-0' };
  assert.throws(() => lab.evaluateRule(COUNT_RULE, malformed), error => error.code === 'TYPE_MISMATCH');
  const conflict = structuredClone(base);
  conflict.facts.push(structuredClone(conflict.facts[0]));
  conflict.facts.at(-1).arguments.operation_key.value = 'different-op';
  assert.throws(() => lab.evaluateRule(COUNT_RULE, conflict), error => error.code === 'FACT_ID_CONFLICT');
  const unsupported = structuredClone(COUNT_RULE);
  unsupported.condition.children[1].predicate = 'UnlistedPredicate';
  const result = lab.evaluateRule(unsupported, base).results[0];
  assert.equal(result.truth_value, 'UNKNOWN');
  assert.equal(result.evaluation_status, 'UNSUPPORTED');
  const invalidInput = structuredClone(base);
  invalidInput.facts[0].predicate = 'UnlistedPredicate';
  assert.throws(() => lab.evaluateRule(COUNT_RULE, invalidInput), error => error.code === 'PREDICATE_UNSUPPORTED');
  const missingSource = structuredClone(buildFixtures().find(item => item.fixture_id === 'count-below-limit').input);
  missingSource.source_contracts[0].closed_world_predicates = [];
  const unsupportedSourceResult = lab.evaluateRule(COUNT_RULE, missingSource).results[0];
  assert.equal(unsupportedSourceResult.truth_value, 'UNKNOWN');
  assert.equal(unsupportedSourceResult.completeness, 'PARTIAL');
});

test('completion observation is not success and approval observation is not automatic authorization', () => {
  assert.match(lab.PREDICATES.ToolCompletionReported.evaluation_semantics, /does not imply success/);
  assert.match(lab.PREDICATES.ApprovalDecisionObserved.evaluation_semantics, /not by itself authorization/);
  const input = makeInput({
    facts: [fact({ id: 'only-completion', predicate: 'ToolCompletionReported', op: 'op-1', seq: 1 })],
    policy_: policy({ max: 0 }),
    coverage: [coverageEntry({ id: 'closed-starts', predicate: 'ToolStarted', fields: ['operation_key', 'tool_class'], targetScope: scope() })],
    scope_: scope()
  });
  assert.equal(lab.evaluateRule(COUNT_RULE, input).results[0].truth_value, 'FALSE');
});

test('coverage-aware negation never turns missing coverage into TRUE', () => {
  const base = buildFixtures().find(item => item.fixture_id === 'count-below-limit').input;
  const rule = {
    schema_version: 'model-b-rule.v1', rule_id: 'coverage-negation', version: '1.0.0', candidate_scope: 'turn', variables: [],
    source_contract_ids: [SOURCE_ID],
    condition: { op: 'NOT', child: { op: 'COVERAGE_CONSTRAINT', predicate: 'ToolStarted', required_state: 'COMPLETE_FOR_DECLARED_SCOPE', closed_world: true, fields: ['operation_key', 'tool_class'] } },
    claim: 'coverage is not sufficient'
  };
  assert.equal(lab.evaluateRule(rule, base).results[0].truth_value, 'FALSE');
  const missingCoverage = structuredClone(base);
  missingCoverage.coverage = [];
  const unknown = lab.evaluateRule(rule, missingCoverage).results[0];
  assert.equal(unknown.truth_value, 'UNKNOWN');
  assert.equal(unknown.evaluation_status, 'EVALUATED');
  const missingContract = structuredClone(COUNT_RULE);
  missingContract.source_contract_ids = ['unavailable.source.v1'];
  const unsupportedSource = lab.evaluateRule(missingContract, base).results[0];
  assert.equal(unsupportedSource.truth_value, 'UNKNOWN');
  assert.equal(unsupportedSource.evaluation_status, 'UNSUPPORTED');
});

test('brick library is immutable, version-pinned, acyclic, and deterministic', () => {
  assert.ok(Object.isFrozen(BRICK_LIBRARY.bricks[0]));
  assert.throws(() => BRICK_LIBRARY.bricks.push({}), TypeError);
  const fixture = buildFixtures()[0];
  const root = compositionalRoot(COUNT_RULE);
  const wrongVersion = structuredClone(root);
  wrongVersion.condition.children[0].version = '9.9.9';
  assert.throws(() => lab.compileRule(wrongVersion, BRICK_LIBRARY), error => error.code === 'BRICK_VERSION_NOT_FOUND');
  const cyclicLibrary = {
    schema_version: 'model-c-library.v1',
    bricks: [
      { brick_id: 'A', version: '1', parameters: [], body: { op: 'BRICK_CALL', brick_id: 'B', version: '1', arguments: {} }, scope_contract: 's', source_contract_ids: [SOURCE_ID], evidence_requirements: [], coverage_requirements: [], result_semantics: 's' },
      { brick_id: 'B', version: '1', parameters: [], body: { op: 'BRICK_CALL', brick_id: 'A', version: '1', arguments: {} }, scope_contract: 's', source_contract_ids: [SOURCE_ID], evidence_requirements: [], coverage_requirements: [], result_semantics: 's' }
    ]
  };
  const cyclicRoot = { schema_version: 'model-c-rule.v1', rule_id: 'cycle', version: '1', candidate_scope: 'turn', variables: [], source_contract_ids: [SOURCE_ID], claim: 'x', condition: { op: 'BRICK_CALL', brick_id: 'A', version: '1', arguments: {} } };
  assert.throws(() => lab.compileRule(cyclicRoot, cyclicLibrary), error => error.code === 'BRICK_CYCLE');
  assert.throws(() => lab.compileRule(root, BRICK_LIBRARY, { budget: { maxBrickDepth: 0 } }), error => error.code === 'BRICK_DEPTH_LIMIT');
  assert.ok(fixture.input);
});

test('typed substitution is literal and does not capture an existing rule variable', () => {
  const library = {
    schema_version: 'model-c-library.v1',
    bricks: [{
      brick_id: 'CheckScopeKey', version: '1.0.0', parameters: [{ name: 'scopeKey', type: 'ScopeKey' }],
      body: { op: 'SCOPE_CONSTRAINT', keys: [{ $param: 'scopeKey' }] },
      scope_contract: 'one scope key must be known', source_contract_ids: [SOURCE_ID],
      evidence_requirements: [], coverage_requirements: [], result_semantics: 'known scope key'
    }]
  };
  const root = {
    schema_version: 'model-c-rule.v1', rule_id: 'capture-check', version: '1.0.0', candidate_scope: 'turn',
    variables: [{ name: 'turn_id', type: 'TurnId', identity_namespace: 'synthetic-turn' }],
    source_contract_ids: [SOURCE_ID], claim: 'literal scope check',
    condition: { op: 'BRICK_CALL', brick_id: 'CheckScopeKey', version: '1.0.0', arguments: { scopeKey: { type: 'ScopeKey', value: 'turn_id' } } }
  };
  const compiled = lab.compileRule(root, library).rule;
  assert.deepEqual(compiled.variables, root.variables);
  assert.deepEqual(compiled.condition, { op: 'SCOPE_CONSTRAINT', keys: ['turn_id'] });
});

test('resource limits produce explicit incomplete results', () => {
  const base = buildFixtures().find(item => item.fixture_id === 'count-over-limit').input;
  const checks = [
    { budget: { maxEvaluationSteps: 1 }, limit: 'maxEvaluationSteps' },
    { budget: { maxActivePartialMatches: 0 }, limit: 'maxActivePartialMatches' },
    { budget: { maxVariableBindings: 0 }, limit: 'maxVariableBindings' },
    { budget: { maxEvidenceReferences: 0 }, limit: 'maxEvidenceReferences' },
    { budget: { maxEventsPerWindow: 1 }, limit: 'maxEventsPerWindow' },
    { budget: { maxRuleDepth: 1 }, limit: 'maxRuleDepth' }
  ];
  for (const item of checks) {
    const result = lab.evaluateRule(COUNT_RULE, base, item).results[0];
    assert.equal(result.evaluation_status, 'LIMIT_REACHED', item.limit);
    assert.equal(result.truth_value, 'UNKNOWN', item.limit);
    assert.ok(result.unresolved_conditions.some(value => value.includes(item.limit)), item.limit);
  }
  const twoScopes = structuredClone(base);
  twoScopes.scope_instances.push(Object.assign({}, structuredClone(twoScopes.scope_instances[0]), { scope_id: 'second-scope' }));
  const capped = lab.evaluateRule(COUNT_RULE, twoScopes, { budget: { maxResultCount: 1 } });
  assert.equal(capped.status, 'LIMIT_REACHED');
  assert.equal(capped.results.length, 1);
  const boundInput = structuredClone(base);
  boundInput.scope_instances[0].bindings = { operation: lab.typed('OperationKey', 'bound-op', 'synthetic-op') };
  const variableCap = lab.evaluateRule(COUNT_RULE, boundInput, { budget: { maxVariableBindings: 0 } }).results[0];
  assert.equal(variableCap.evaluation_status, 'LIMIT_REACHED');
  assert.equal(variableCap.truth_value, 'UNKNOWN');
});

test('recorded-before uses same-session sequence numbers only', () => {
  const beforeRule = {
    schema_version: 'model-b-rule.v1', rule_id: 'time-order', version: '1.0.0', candidate_scope: 'turn', variables: [],
    source_contract_ids: [SOURCE_ID], condition: { op: 'RECORDED_BEFORE', left_fact: 'earlier', right_fact: 'later' }, claim: 'earlier precedes later'
  };
  const fixture = buildFixtures()[0];
  const input = structuredClone(fixture.input);
  input.facts = [fact({ id: 'earlier', seq: 1 }), fact({ id: 'later', seq: 2 })];
  assert.equal(lab.evaluateRule(beforeRule, input).results[0].truth_value, 'TRUE');
  input.facts[1].scope.session_id = lab.typed('SessionId', 'other', 'synthetic-session');
  assert.equal(lab.evaluateRule(beforeRule, input).results[0].truth_value, 'FALSE');
});

test('frozen C library is reused on three held-out behavior families', () => {
  const frozenDigest = lab.digest(BRICK_LIBRARY);
  const heldout = [alternativeToolCount(), operationSequence(), contextVersionBoundary()];
  const familySet = new Set(heldout.map(item => item.family));
  assert.equal(familySet.size, 3);
  for (const item of heldout) {
    const b = lab.evaluateRule(item.b_rule, item.input).results[0];
    const c = evaluateCompositionalRule(item.c_root, item.input).results[0];
    const expected = HELDOUT_ORACLE[item.behavior_id];
    assert.ok(expected, item.behavior_id + ' independent expected result exists');
    assert.equal(b.truth_value, expected.truth, item.behavior_id + ' independent expectation');
    assert.equal(b.evaluation_status, expected.status, item.behavior_id + ' status');
    assert.deepEqual(lab.commonProjection(c), lab.commonProjection(b), item.behavior_id + ' B/C projection');
  }
  assert.equal(lab.digest(BRICK_LIBRARY), frozenDigest, 'held-out evaluation did not mutate the frozen library');
  assert.equal(BRICK_LIBRARY.bricks.length, 1);
});
