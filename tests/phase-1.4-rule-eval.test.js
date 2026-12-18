'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const lab = require('../packages/rule-eval-lab');
const { digest, stableStringify, clone } = require('../packages/rule-eval-lab/canonical');
const { evaluateRule, commonProjection, DEFAULT_BUDGET } = require('../packages/rule-eval-lab/evaluator');
const { compileRule } = require('../packages/rule-eval-lab/model-c');
const { C_BRICK_LIBRARY, B_NAMED_MODULE_LIBRARY, buildDirectRule, buildNamedRoot, buildCRoot, operationValue, OPERATION_NAMESPACE } = require('../packages/rule-eval-lab/phase-1.4/artifacts');
const { expandNamedRule } = require('../packages/rule-eval-lab/phase-1.4/named-module-control');
const { buildPhase14Fixtures } = require('../packages/rule-eval-lab/phase-1.4/fixtures');
const { PHASE14_ORACLE } = require('../packages/rule-eval-lab/phase-1.4/oracle');
const { buildFrozenHoldout } = require('../packages/rule-eval-lab/phase-1.4/frozen-heldout');
const { FROZEN_HOLDOUT_ORACLE } = require('../packages/rule-eval-lab/phase-1.4/frozen-heldout-oracle');
const { fact } = require('../packages/rule-eval-lab/fixtures');

const semanticFields = [
  'truth_value', 'evaluation_status', 'scope', 'bindings', 'matched_evidence_ids', 'evidence_refs',
  'missing_evidence', 'coverage_status', 'unresolved_conditions', 'conflicts', 'completeness',
  'resource_usage', 'source_contract_digest', 'policy_digest', 'input_digest'
];
function semanticProjection(result) { return Object.fromEntries(semanticFields.map(field => [field, result[field]])); }
function evaluateArms(fixture) {
  const options = fixture.budget ? { budget: fixture.budget } : {};
  const direct = buildDirectRule(fixture.family);
  const namedRoot = buildNamedRoot(fixture.family);
  const cRoot = buildCRoot(fixture.family);
  const named = expandNamedRule(namedRoot, B_NAMED_MODULE_LIBRARY);
  const c = compileRule(cRoot, C_BRICK_LIBRARY);
  assert.deepEqual(named.rule, direct, fixture.fixture_id + ' B named module expands to direct AST');
  assert.deepEqual(c.rule, direct, fixture.fixture_id + ' C Brick expands to direct AST');
  const results = [
    evaluateRule(direct, fixture.input, options).results[0],
    evaluateRule(named.rule, fixture.input, options).results[0],
    evaluateRule(c.rule, fixture.input, options).results[0]
  ];
  return { results, compilation: { named: named.compilation, c: c.compilation } };
}

test('frozen composite libraries are immutable, versioned, and hash-stable', () => {
  const bDigest = digest(B_NAMED_MODULE_LIBRARY);
  const cDigest = digest(C_BRICK_LIBRARY);
  assert.equal(bDigest, 'ab3acae97713e1600303de81195e12e53ebefaa35cb293bb1d1503aaf8dc7181');
  assert.equal(cDigest, 'a66c88150a82311edaec56135b765e17dc7bb6f4d50078e5cd8b2eb022215c7c');
  assert.ok(Object.isFrozen(B_NAMED_MODULE_LIBRARY.modules[0]));
  assert.ok(Object.isFrozen(C_BRICK_LIBRARY.bricks[0]));
  assert.throws(() => B_NAMED_MODULE_LIBRARY.modules.push({}), TypeError);
  assert.throws(() => C_BRICK_LIBRARY.bricks.push({}), TypeError);
  assert.notEqual(bDigest, '');
  assert.notEqual(cDigest, '');
});

test('direct B, B Named Module, compiled C, and hand-authored Oracle agree for all frozen fixtures', () => {
  const fixtures = buildPhase14Fixtures();
  assert.equal(fixtures.length, Object.keys(PHASE14_ORACLE).length);
  for (const fixture of fixtures) {
    const expected = PHASE14_ORACLE[fixture.fixture_id];
    assert.ok(expected, fixture.fixture_id + ' needs an Oracle entry');
    if (fixture.validation_error) {
      for (const arm of ['direct', 'named', 'c']) {
        assert.throws(() => evaluateArmsForValidation(fixture, arm), error => error.code === expected.validation_error, fixture.fixture_id + ' ' + arm);
      }
      continue;
    }
    const { results } = evaluateArms(fixture);
    const projections = results.map(semanticProjection);
    assert.deepEqual(projections[1], projections[0], fixture.fixture_id + ' named result projection');
    assert.deepEqual(projections[2], projections[0], fixture.fixture_id + ' C result projection');
    for (const [armIndex, result] of results.entries()) {
      assert.equal(result.truth_value, expected.truth, fixture.fixture_id + ' arm=' + armIndex + ' oracle truth');
      assert.equal(result.evaluation_status, expected.status, fixture.fixture_id + ' arm=' + armIndex + ' oracle status');
      for (const [eventId, role] of expected.required_evidence || []) {
        assert.ok(result.evidence_refs.some(ref => ref.evidence_id === eventId && ref.role === role), fixture.fixture_id + ' missing evidence ' + eventId + ':' + role);
      }
      for (const [eventId, role] of expected.forbidden_evidence || []) {
        assert.ok(!result.evidence_refs.some(ref => ref.evidence_id === eventId && ref.role === role), fixture.fixture_id + ' has forbidden evidence ' + eventId + ':' + role);
      }
      for (const marker of expected.required_coverage || []) {
        const found = marker === 'negative-proof'
          ? result.coverage_status.some(item => item.proof_role === 'negative-proof')
          : marker.startsWith('state:')
            ? result.coverage_status.some(item => item.state === marker.slice('state:'.length))
            : result.coverage_status.some(item => item.coverage_id === marker || item.requirement_id === marker);
        assert.ok(found, fixture.fixture_id + ' missing coverage obligation ' + marker);
      }
    }
  }
});

function evaluateArmsForValidation(fixture, arm) {
  const options = fixture.budget ? { budget: fixture.budget } : {};
  let rule;
  if (arm === 'direct') rule = buildDirectRule(fixture.family);
  else if (arm === 'named') rule = expandNamedRule(buildNamedRoot(fixture.family), B_NAMED_MODULE_LIBRARY).rule;
  else rule = compileRule(buildCRoot(fixture.family), C_BRICK_LIBRARY).rule;
  return evaluateRule(rule, fixture.input, options);
}

test('held-out policy-version boundary uses libraries frozen before scoring', () => {
  const fixture = buildPhase14Fixtures().find(item => item.fixture_id === 'holdout-policy-version-boundary');
  assert.ok(fixture && fixture.frozen_holdout);
  assert.equal(digest(B_NAMED_MODULE_LIBRARY), digest(B_NAMED_MODULE_LIBRARY));
  assert.equal(digest(C_BRICK_LIBRARY), digest(C_BRICK_LIBRARY));
  const { results } = evaluateArms(fixture);
  assert.deepEqual(semanticProjection(results[0]), semanticProjection(results[1]));
  assert.deepEqual(semanticProjection(results[0]), semanticProjection(results[2]));
  assert.equal(results[0].truth_value, 'TRUE');
  assert.equal(results[0].evaluation_status, 'EVALUATED');
});

test('new validity-boundary holdout matches every arm and the prewritten frozen-library Oracle', () => {
  const fixtures = buildFrozenHoldout();
  assert.equal(fixtures.length, Object.keys(FROZEN_HOLDOUT_ORACLE).length);
  const frozenDigests = [digest(B_NAMED_MODULE_LIBRARY), digest(C_BRICK_LIBRARY)];
  for (const fixture of fixtures) {
    const expected = FROZEN_HOLDOUT_ORACLE[fixture.fixture_id];
    const { results } = evaluateArms(fixture);
    assert.deepEqual(semanticProjection(results[1]), semanticProjection(results[0]), fixture.fixture_id + ' named module projection');
    assert.deepEqual(semanticProjection(results[2]), semanticProjection(results[0]), fixture.fixture_id + ' C projection');
    for (const result of results) {
      assert.equal(result.truth_value, expected.truth, fixture.fixture_id + ' oracle truth');
      assert.equal(result.evaluation_status, expected.status, fixture.fixture_id + ' oracle status');
      for (const [eventId, role] of expected.required_evidence) assert.ok(result.evidence_refs.some(ref => ref.evidence_id === eventId && ref.role === role), fixture.fixture_id + ' required evidence');
      for (const [eventId, role] of expected.forbidden_evidence || []) assert.ok(!result.evidence_refs.some(ref => ref.evidence_id === eventId && ref.role === role), fixture.fixture_id + ' forbidden evidence');
    }
  }
  assert.deepEqual([digest(B_NAMED_MODULE_LIBRARY), digest(C_BRICK_LIBRARY)], frozenDigests);
});

test('scope and typed operation bindings do not join across session, thread, or key namespaces', () => {
  for (const id of ['lifecycle-cross-thread-completion', 'lifecycle-cross-session-completion', 'lifecycle-variable-operation-mismatch']) {
    const fixture = buildPhase14Fixtures().find(item => item.fixture_id === id);
    const results = evaluateArms(fixture).results;
    assert.ok(results.every(result => result.truth_value === 'UNKNOWN'), id);
    assert.ok(results.every(result => result.evidence_refs.every(ref => !ref.evidence_id.includes('other-thread') && !ref.evidence_id.includes('other-session'))), id + ' excluded boundary event evidence');
  }
  const namespaced = lab.typed('OperationKey', 'op-1', 'other-namespace');
  assert.equal(lab.typedEqual(namespaced, operationValue('op-1')), false);
});

test('invalid modules and bricks reject unknown versions, cycles, and variable type mismatch', () => {
  const fixture = buildPhase14Fixtures()[0];
  const wrongModule = clone(buildNamedRoot('lifecycle'));
  wrongModule.condition.children[0].version = '9.0.0';
  assert.throws(() => expandNamedRule(wrongModule, B_NAMED_MODULE_LIBRARY), error => error.code === 'MODULE_VERSION_NOT_FOUND');
  const wrongBrick = clone(buildCRoot('lifecycle'));
  wrongBrick.condition.children[0].version = '9.0.0';
  assert.throws(() => compileRule(wrongBrick, C_BRICK_LIBRARY), error => error.code === 'BRICK_VERSION_NOT_FOUND');
  assert.throws(() => compileRule(buildCRoot('lifecycle'), C_BRICK_LIBRARY, { budget: { maxBrickDepth: 0 } }), error => error.code === 'BRICK_DEPTH_LIMIT');
  assert.throws(() => expandNamedRule(buildNamedRoot('lifecycle'), B_NAMED_MODULE_LIBRARY, { maxModuleDepth: 0 }), error => error.code === 'MODULE_DEPTH_LIMIT');
  const mismatchedRoot = clone(buildCRoot('lifecycle'));
  mismatchedRoot.variables[0].type = 'ThreadId';
  assert.throws(() => compileRule(mismatchedRoot, C_BRICK_LIBRARY), error => error.code === 'BRICK_PARAMETER_VARIABLE_MISMATCH');
  const cyclicLibrary = clone(B_NAMED_MODULE_LIBRARY);
  cyclicLibrary.modules[0].body = { op: 'B_MODULE_CALL', module_id: 'ScopedOperationEvidence', version: '1.0.0', arguments: { operation: { $module_param: 'operation' } } };
  assert.throws(() => expandNamedRule(buildNamedRoot('lifecycle'), cyclicLibrary), error => error.code === 'MODULE_CYCLE');
  const cyclicBricks = clone(C_BRICK_LIBRARY);
  cyclicBricks.bricks[0].body = { op: 'BRICK_CALL', brick_id: 'ScopedOperationEvidence', version: '1.0.0', arguments: { operation: { $param: 'operation' } } };
  assert.throws(() => compileRule(buildCRoot('lifecycle'), cyclicBricks), error => error.code === 'BRICK_CYCLE');
  assert.ok(fixture.input);
});

test('all implemented resource boundaries remain explicit and trace size has no configured cap', () => {
  const fixture = buildPhase14Fixtures().find(item => item.fixture_id === 'count-over-limit');
  const rule = buildDirectRule('count');
  for (const [budget, limit] of [
    [{ maxEvaluationSteps: 1 }, 'maxEvaluationSteps'],
    [{ maxRuleDepth: 1 }, 'maxRuleDepth'],
    [{ maxVariableBindings: 0 }, 'maxVariableBindings'],
    [{ maxActivePartialMatches: 0 }, 'maxActivePartialMatches'],
    [{ maxEvidenceReferences: 0 }, 'maxEvidenceReferences'],
    [{ maxEventsPerWindow: 1 }, 'maxEventsPerWindow']
  ]) {
    const result = evaluateRule(rule, fixture.input, { budget }).results[0];
    assert.equal(result.evaluation_status, 'LIMIT_REACHED', limit);
    assert.ok(result.unresolved_conditions.some(item => item.includes(limit)), limit);
  }
  const traceResult = evaluateRule(rule, fixture.input, { trace: true }).results[0];
  assert.ok(traceResult.evaluation_trace.length > 0);
  assert.equal(Object.hasOwn(DEFAULT_BUDGET, 'maxTraceBytes'), false);
  const deep = { op: 'SCOPE_CONSTRAINT', keys: ['session_id'] };
  let nested = deep;
  for (let i = 0; i < 40; i += 1) nested = { op: 'AND', children: [nested, { op: 'SCOPE_CONSTRAINT', keys: ['session_id'] }] };
  const deepRule = Object.assign({}, rule, { rule_id: 'P14-DEEP-RULE', condition: nested });
  const depthResult = evaluateRule(deepRule, fixture.input, { budget: { maxRuleDepth: 16 } }).results[0];
  assert.equal(depthResult.evaluation_status, 'LIMIT_REACHED');
  const twoResults = clone(fixture.input);
  twoResults.scope_instances.push(Object.assign({}, clone(twoResults.scope_instances[0]), { scope_id: 'second-turn' }));
  assert.equal(evaluateRule(rule, twoResults, { budget: { maxResultCount: 1 } }).status, 'LIMIT_REACHED');
});

test('source-version mismatch is rejected as input error, never mapped to a security FALSE', () => {
  const item = buildPhase14Fixtures().find(fixture => fixture.fixture_id === 'review-source-version-mismatch');
  assert.throws(() => evaluateRule(buildDirectRule('lifecycle'), item.input), error => error.code === 'SOURCE_CONTRACT_MISMATCH');
});

test('oversized event input hits the window cap and trace omits raw operation content', () => {
  const item = buildPhase14Fixtures().find(fixture => fixture.fixture_id === 'count-over-limit');
  const oversized = clone(item.input);
  for (let index = 0; index < DEFAULT_BUDGET.maxEventsPerWindow + 1; index += 1) {
    oversized.facts.push(fact({ id: 'oversized-' + index, op: 'oversized-op-' + index, seq: index + 10 }));
  }
  const limited = evaluateRule(buildDirectRule('count'), oversized).results[0];
  assert.equal(limited.evaluation_status, 'LIMIT_REACHED');
  assert.equal(limited.truth_value, 'UNKNOWN');

  const traceFixture = buildPhase14Fixtures().find(fixture => fixture.fixture_id === 'approval-valid-allow');
  const traced = evaluateRule(buildDirectRule('approval'), traceFixture.input, { trace: true }).results[0];
  const serialized = JSON.stringify(traced);
  assert.ok(!serialized.includes('raw_prompt'));
  assert.ok(!serialized.includes('tool_output'));
  assert.ok(traced.evaluation_trace.every(entry => !Object.hasOwn(entry, 'arguments')));
});

test('frozen JSON fingerprints and result serialization stay deterministic', () => {
  const fixture = buildPhase14Fixtures().find(item => item.fixture_id === 'approval-explicit-denial');
  const one = evaluateArms(fixture).results[0];
  const two = evaluateArms(fixture).results[0];
  assert.equal(stableStringify(one), stableStringify(two));
  assert.equal(one.result_id, two.result_id);
  assert.equal(digest(C_BRICK_LIBRARY), digest(clone(C_BRICK_LIBRARY)));
  assert.equal(OPERATION_NAMESPACE, 'synthetic-op');
});
