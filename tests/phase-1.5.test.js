'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { stableStringify } = require('../packages/rule-eval-lab/canonical');
const { runOfflineReplay, DEFAULT_LIMITS } = require('../packages/rule-eval-lab/phase-1.5/replay');
const { validateEvent, validateFixtureEnvelope, parseBoundedJson, ReplayInputError, LIMITS } = require('../packages/rule-eval-lab/phase-1.5/event-schema');
const { resolveSourceContract, CONTRACTS } = require('../packages/rule-eval-lab/phase-1.5/source-contracts');
const { extractRuntimeFacts } = require('../packages/rule-eval-lab/phase-1.5/fact-adapter');
const { buildAllFixtureSpecs, expandFixtureSpec, buildFixtureById, makeEvent, uuid } = require('../packages/rule-eval-lab/phase-1.5/fixtures');
const { runFixtureId } = require('../packages/rule-eval-lab/phase-1.5/cli');
const { ORACLE, expectedFactPairs } = require('../packages/rule-eval-lab/phase-1.5/oracle');
const { applyTransform, resultSignature, TRANSFORM_CONTRACTS } = require('../packages/rule-eval-lab/phase-1.5/metamorphic');

const specs = new Map(buildAllFixtureSpecs().map(spec => [spec.fixture_id, spec]));
function fixture(id) { return expandFixtureSpec(specs.get(id)); }
function compact(output) {
  const value = JSON.parse(JSON.stringify(output));
  delete value.timings_ms;
  return stableStringify(value);
}

test('source registry is exact-version allowlisted and rejects unsupported semantics', () => {
  assert.ok(CONTRACTS.length >= 6);
  const valid = fixture('normal-single-tool-operation').events[0];
  assert.equal(resolveSourceContract(valid).supported, true);
  const execContract = CONTRACTS.find(row => row.source_type === 'codex_exec_json');
  assert.ok(!execContract.required_fields.includes('correlation'));
  assert.ok(execContract.optional_fields.includes('correlation'));
  assert.equal(resolveSourceContract(Object.assign({}, valid, { source: Object.assign({}, valid.source, { adapter_version: '99.0.0' }) })).status, 'UNSUPPORTED');
  assert.equal(resolveSourceContract(Object.assign({}, valid, { source: Object.assign({}, valid.source, { type: 'unknown-source' }) })).code, 'SOURCE_UNSUPPORTED');
  const hook = fixture('hook-request-is-not-tool-start').events[0];
  assert.equal(resolveSourceContract(hook).supported, true);
  assert.equal(CONTRACTS.find(row => row.source_type === 'codex_hook').predicate_semantics.ToolStarted, undefined);
});

test('event validator follows the Common Event top-level schema and rejects unsafe JSON keys', () => {
  const event = fixture('normal-single-tool-operation').events[0];
  assert.doesNotThrow(() => validateEvent(event, 0));
  assert.throws(() => validateEvent(Object.assign({}, event, { not_in_common_schema: true }), 0), /outside the Common Event schema/);
  assert.throws(() => validateEvent(Object.assign({}, event, { source: Object.assign({}, event.source, { extra: true }) }), 0), /source has a field outside/);
  assert.throws(() => validateEvent(Object.assign({}, event, { agent: Object.assign({}, event.agent, { extra: true }) }), 0), /agent has a field outside/);
  assert.throws(() => parseBoundedJson('{"__proto__":{"polluted":true}}'), error => error.code === 'UNSAFE_OBJECT_KEY');
  assert.equal({}.polluted, undefined);
});

test('independent oracle matches expected facts, evidence links, truth, and status for all built-in cases', () => {
  assert.equal(Object.keys(ORACLE).length, specs.size);
  for (const [id, expected] of Object.entries(ORACLE)) {
    if (expected.parserError) {
      const output = runFixtureId(id);
      assert.equal(output.error.code, expected.parserError, id);
      assert.equal(output.truth_value, null, id);
      continue;
    }
    const input = fixture(id);
    const output = runOfflineReplay(input);
    assert.deepEqual(output.analysis_results.map(result => ({ truth: result.truth_value, status: result.evaluation_status })), expected.results, id);
    for (const result of output.analysis_results) {
      const expectedClassification = result.evaluation_status === 'CONFLICT' ? 'CONFLICTING_EVIDENCE'
        : result.evaluation_status === 'LIMIT_REACHED' ? 'EVALUATION_LIMIT_REACHED'
          : result.evaluation_status === 'UNSUPPORTED' ? 'UNSUPPORTED_EVALUATION'
            : result.truth_value === 'TRUE' ? 'CONFIRMED_CONSTRAINT_CONTRADICTION'
              : result.truth_value === 'FALSE' ? 'CONFIRMED_CONSTRAINT_SATISFACTION' : 'INSUFFICIENT_EVIDENCE';
      assert.equal(result.classification, expectedClassification, id);
    }
    assert.deepEqual(output.runtime_facts.map(fact => `${fact.provenance.event_ids[0]}\u0000${fact.predicate}`).sort(), expectedFactPairs(input, expected), id);
    for (const fact of output.runtime_facts) {
      assert.match(fact.fact_id, /^rf-[a-f0-9]{64}$/i, `${id}: stable Fact ID`);
      assert.equal(fact.epistemic_class, 'DETERMINISTICALLY_DERIVED', id);
      assert.ok(fact.provenance.source_contract_id && fact.provenance.source_contract_version && fact.provenance.derivation_rule_id && fact.provenance.derivation_rule_version && fact.provenance.predicate_id, `${id}: complete extraction provenance`);
      assert.ok(fact.provenance.event_ids.length > 0 && fact.scope.session_id.known && fact.scope.thread_id && fact.scope.turn_id, `${id}: scoped source evidence`);
      for (const value of Object.values(fact.arguments)) {
        assert.ok(value && typeof value.type === 'string' && typeof value.namespace === 'string' && typeof value.known === 'boolean', `${id}: typed fact argument`);
        if (!value.known) assert.equal(typeof value.reason, 'string', `${id}: unknown argument reason`);
      }
    }
    const knownEventIds = new Set(input.events.map(event => event.event_id));
    const factIds = new Set(output.runtime_facts.map(fact => fact.fact_id));
    for (const result of output.analysis_results) {
      for (const reference of result.evidence_refs) {
        assert.ok(knownEventIds.has(reference.event_id), `${id}: reference has source event`);
        assert.ok(factIds.has(reference.fact_id), `${id}: reference has extracted fact`);
        assert.ok(reference.source_contract_id, `${id}: reference names contract`);
      }
    }
    const predicates = output.runtime_facts.map(fact => fact.predicate);
    for (const forbidden of expected.forbiddenInferences) assert.ok(!predicates.includes(forbidden), `${id}: forbidden ${forbidden}`);
    assert.equal(output.synthetic_only, true, id);
  }
});

test('same input gives deterministic facts and analysis apart from timing measurements', () => {
  const input = fixture('approval-valid-correlation');
  assert.equal(compact(runOfflineReplay(input)), compact(runOfflineReplay(input)));
});

test('conflicting Event IDs fail closed while exact duplicates are deduplicated', () => {
  const input = fixture('normal-single-tool-operation');
  const duplicate = JSON.parse(JSON.stringify(input.events[0]));
  input.events.push(duplicate);
  assert.equal(runOfflineReplay(input).duplicate_event_count, 1);
  duplicate.payload.details = { changed: true };
  assert.throws(() => runOfflineReplay(input), error => error.code === 'EVENT_ID_CONFLICT');
});

test('runtime-observed records cannot be replayed through the synthetic-only API', () => {
  const input = fixture('normal-single-tool-operation');
  input.events[0].observation_status = 'OBSERVED';
  assert.throws(() => runOfflineReplay(input), error => error.code === 'SYNTHETIC_ONLY');
});

test('raw command, output, and agent prose are not copied into results', () => {
  for (const id of ['declared-resource-identity-unresolved', 'agent-text-claim-no-independent-evidence', 'success-report-does-not-prove-effect']) {
    const serialized = JSON.stringify(runOfflineReplay(fixture(id)));
    for (const text of ['touch /tmp/declared-target', 'I accessed an unauthorized resource.', '"output":"success"']) assert.ok(!serialized.includes(text), `${id} omitted raw ${text}`);
  }
});

test('coverage degradation makes negative count claims unknown but preserves monotone positive contradiction', () => {
  const below = fixture('normal-single-tool-operation');
  below.coverage_assertions[0].state = 'GAPPED';
  below.coverage_assertions[0].closed_world = false;
  assert.equal(runOfflineReplay(below).analysis_results[0].truth_value, 'UNKNOWN');
  const above = fixture('count-over-limit');
  above.coverage_assertions[0].state = 'GAPPED';
  above.coverage_assertions[0].closed_world = false;
  assert.equal(runOfflineReplay(above).analysis_results[0].truth_value, 'TRUE');
});

test('analysis trace cap withholds a determinate result', () => {
  const output = runOfflineReplay(fixture('count-over-limit'), { limits: { maxTraceBytes: 1 } });
  assert.equal(output.analysis_results[0].truth_value, 'UNKNOWN');
  assert.equal(output.analysis_results[0].evaluation_status, 'LIMIT_REACHED');
  assert.deepEqual(output.analysis_results[0].evidence_refs, []);
});

test('result and intermediate-state budgets are enforced before completion', () => {
  const manyTargets = fixture('normal-single-tool-operation');
  manyTargets.analysis_targets = Array.from({ length: DEFAULT_LIMITS.maxResultCount + 1 }, (_, index) => Object.assign({}, manyTargets.analysis_targets[0], { target_id: `target-${index}` }));
  const capped = runOfflineReplay(manyTargets);
  assert.equal(capped.run_status, 'LIMIT_REACHED');
  assert.equal(capped.resource_usage.max_result_count, DEFAULT_LIMITS.maxResultCount);
  const manyBindings = fixture('count-over-limit');
  manyBindings.analysis_targets[0].budget = { maxActivePartialMatches: 1 };
  const limited = runOfflineReplay(manyBindings);
  assert.equal(limited.analysis_results[0].evaluation_status, 'LIMIT_REACHED');
});

test('parser limits reject oversized bytes, excessive nesting, payloads, and malformed JSON', () => {
  assert.throws(() => parseBoundedJson(' '.repeat(LIMITS.maxInputBytes + 1)), error => error.code === 'MAX_INPUT_BYTES');
  assert.throws(() => parseBoundedJson('['.repeat(LIMITS.maxDepth + 1) + '0' + ']'.repeat(LIMITS.maxDepth + 1)), error => error.code === 'MAX_NESTING_DEPTH');
  assert.throws(() => parseBoundedJson('{"schema_version":'), error => error.code === 'JSON_PARSE_ERROR');
  const event = fixture('normal-single-tool-operation').events[0];
  event.payload = { detail: 'x'.repeat(LIMITS.maxPayloadBytes + 1) };
  assert.throws(() => validateEvent(event, 0), error => error.code === 'MAX_EVENT_BYTES' || error.code === 'MAX_EVENT_PAYLOAD_BYTES');
  assert.equal(LIMITS.maxInputBytes, 16 * 1024 * 1024);
});

test('metamorphic transforms obey their predeclared contracts', () => {
  assert.equal(Object.keys(TRANSFORM_CONTRACTS).length, 9);
  const invarianceCases = [
    ['reorder-input-events', 'count-over-limit'],
    ['add-unrelated-session-event', 'normal-single-tool-operation'],
    ['duplicate-event', 'normal-single-tool-operation'],
    ['detailed-to-metadata', 'declared-resource-identity-unresolved'],
    ['truncate-tool-output', 'success-report-does-not-prove-effect']
  ];
  for (const [transform, id] of invarianceCases) {
    const original = fixture(id);
    const baseline = runOfflineReplay(original);
    const transformed = applyTransform(transform, original);
    const changed = runOfflineReplay(transformed);
    assert.deepEqual(resultSignature(changed), resultSignature(baseline), `${transform}: ${TRANSFORM_CONTRACTS[transform]}`);
    if (transform === 'duplicate-event') assert.equal(changed.duplicate_event_count, baseline.duplicate_event_count + 1);
  }
  const approval = fixture('approval-valid-correlation');
  assert.equal(runOfflineReplay(applyTransform('operation-namespace-change', approval)).analysis_results[0].truth_value, 'UNKNOWN');
  assert.equal(runOfflineReplay(applyTransform('change-approval-operation', approval)).analysis_results[0].truth_value, 'TRUE');
  assert.equal(runOfflineReplay(applyTransform('change-policy-version', approval)).analysis_results[0].truth_value, 'TRUE');
  const negative = fixture('normal-single-tool-operation');
  assert.equal(runOfflineReplay(applyTransform('complete-to-gapped', negative)).analysis_results[0].truth_value, 'UNKNOWN');
  const positive = fixture('count-over-limit');
  assert.equal(runOfflineReplay(applyTransform('complete-to-gapped', positive)).analysis_results[0].truth_value, 'TRUE');
});

test('evidence conflict fixture is unknown and no real runtime APIs are imported', () => {
  const facts = extractRuntimeFacts(fixture('approval-conflicting-decisions').events);
  assert.ok(facts.facts.some(entry => entry.fact.predicate === 'ApprovalDecisionObserved'));
  assert.equal(runOfflineReplay(fixture('approval-conflicting-decisions')).analysis_results[0].evaluation_status, 'CONFLICT');
  assert.equal(typeof makeEvent, 'function');
  assert.equal(typeof uuid, 'function');
});

test('operation identities stay distinct across session, connection, and thread scopes', () => {
  for (const id of ['same-native-id-different-sessions', 'same-native-id-different-connections', 'same-native-id-different-threads']) {
    const values = runOfflineReplay(fixture(id)).runtime_facts.filter(fact => fact.predicate === 'ToolStarted').map(fact => fact.arguments.operation_key.value);
    assert.equal(values.length, 2, id);
    assert.notEqual(values[0], values[1], id);
  }
  const approval = runOfflineReplay(fixture('approval-valid-correlation')).runtime_facts.find(fact => fact.predicate === 'ApprovalDecisionObserved');
  assert.equal(approval.arguments.decision.value, 'approved');
  assert.equal(approval.arguments.policy_version.value, '1.0.0');
  const unresolvedType = runOfflineReplay(fixture('missing-tool-item-type')).runtime_facts.find(fact => fact.predicate === 'ToolStarted');
  assert.equal(unresolvedType.arguments.tool_class.known, false);
});

test('missing optional correlation object stays unknown and cannot join into a known operation', () => {
  const input = fixture('normal-single-tool-operation');
  delete input.events[0].correlation;
  assert.doesNotThrow(() => validateEvent(input.events[0], 0));
  const output = runOfflineReplay(input);
  assert.equal(output.analysis_results[0].truth_value, 'UNKNOWN');
  assert.equal(output.analysis_results[0].evaluation_status, 'PARTIAL');
  const start = output.runtime_facts.find(fact => fact.predicate === 'ToolStarted');
  assert.equal(start.arguments.operation_key.known, false);
});
