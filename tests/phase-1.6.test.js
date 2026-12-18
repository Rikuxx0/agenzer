'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildFixtureById } = require('../packages/rule-eval-lab/phase-1.5/fixtures');
const { runTrustAwareReplay } = require('../packages/rule-eval-lab/phase-1.6/trust-replay');
const { assessTrustEvidence } = require('../packages/rule-eval-lab/phase-1.6/trust-assessment');
const { buildTrustFixtures } = require('../packages/rule-eval-lab/phase-1.6/trust-fixtures');
const { sealSyntheticFixture } = require('../packages/rule-eval-lab/phase-1.6/trust-manifest');
const { ORACLE } = require('../packages/rule-eval-lab/phase-1.6/oracle');
const { makeReviewPackage } = require('../packages/rule-eval-lab/phase-1.6/make-review-package');
const { buildBenchmarkFixture } = require('../packages/rule-eval-lab/phase-1.6/benchmark');
const { estimateJsonBytes } = require('../packages/rule-eval-lab/phase-1.6/trust-replay');

const clone = value => JSON.parse(JSON.stringify(value));
const corpus = buildTrustFixtures();
const byId = id => corpus.find(item => item.fixture_id === id);

test('synthetic event integrity is distinct from source authenticity', () => {
  const assessment = assessTrustEvidence(byId('trusted-synthetic-source'));
  assert.equal(assessment.manifest_integrity_status, 'VERIFIED');
  assert.equal(assessment.event_integrity_status, 'VERIFIED');
  assert.equal(assessment.source_authenticity_status, 'UNVERIFIED');
  assert.equal(assessment.source_authority_status, 'UNVERIFIED');
  assert.equal(assessment.freshness_status, 'UNVERIFIED');
  assert.equal(assessment.event_assessments[0].transport_identity_status, 'UNKNOWN');
  assert.equal(assessment.assessment_domain, 'SYNTHETIC_TEST_ONLY');
});

test('missing trust manifest withholds typed facts and determinate results', () => {
  const fixture = clone(byId('trusted-synthetic-source'));
  delete fixture.trust_manifest;
  const output = runTrustAwareReplay(fixture);
  assert.equal(output.runtime_facts.length, 0);
  assert.equal(output.analysis_results[0].truth_value, 'UNKNOWN');
  assert.equal(output.analysis_results[0].evaluation_status, 'PARTIAL');
});

test('event tampering and unknown source contracts cannot be promoted to verified evidence', () => {
  for (const id of ['event-integrity-failure', 'unknown-source', 'source-version-mismatch', 'source-identity-spoof', 'conflicting-source-identity']) {
    const output = runTrustAwareReplay(byId(id));
    assert.equal(output.analysis_results[0].truth_value, 'UNKNOWN', id);
    assert.ok(['UNSUPPORTED', 'PARTIAL'].includes(output.analysis_results[0].evaluation_status), id);
    assert.equal(output.trust_boundary.runtime_source_authenticity_verified, false, id);
  }
  const changed = clone(byId('trusted-synthetic-source'));
  changed.events[0].payload.tool_name = 'altered-after-manifest';
  assert.equal(runTrustAwareReplay(changed).trust_assessment.manifest_status, 'INVALID');
});

test('source attribution string changes do not establish producer authenticity', () => {
  const output = runTrustAwareReplay(byId('forged-source-attribution'));
  assert.equal(output.trust_assessment.event_integrity_status, 'VERIFIED');
  assert.equal(output.trust_assessment.source_authenticity_status, 'UNVERIFIED');
  assert.equal(output.analysis_results[0].truth_value, 'FALSE');
  assert.equal(output.trust_boundary.production_authorization_ground_truth, false);
});

test('closed-world negative claims require internally consistent synthetic coverage', () => {
  const oldWindow = sealSyntheticFixture(buildFixtureById('count-within-limit'));
  const negative = runTrustAwareReplay(oldWindow).analysis_results[0];
  assert.equal(oldWindow.coverage_assertions[0].observation_window.end_collection_sequence, 2);
  assert.equal(negative.truth_value, 'FALSE');
  assert.equal(negative.evaluation_status, 'EVALUATED');

  const positive = runTrustAwareReplay(sealSyntheticFixture(buildFixtureById('count-over-limit'))).analysis_results[0];
  assert.equal(positive.truth_value, 'TRUE');
  assert.equal(positive.evaluation_status, 'PARTIAL');

  const missingWindow = runTrustAwareReplay(byId('missing-observation-window')).analysis_results[0];
  assert.equal(missingWindow.truth_value, 'UNKNOWN');
  assert.equal(runTrustAwareReplay(byId('unknown-source-availability')).analysis_results[0].truth_value, 'UNKNOWN');
  assert.equal(runTrustAwareReplay(byId('forged-completeness-assertion')).trust_assessment.coverage_verification_status, 'INVALID');
});

test('authorization decisions remain scoped to the synthetic policy and exact operation', () => {
  assert.equal(runTrustAwareReplay(byId('valid-approval-linkage')).analysis_results[0].truth_value, 'FALSE');
  assert.equal(runTrustAwareReplay(byId('explicit-denial')).analysis_results[0].truth_value, 'TRUE');
  assert.equal(runTrustAwareReplay(byId('different-operation-approval')).analysis_results[0].truth_value, 'TRUE');
  assert.equal(runTrustAwareReplay(byId('unknown-policy-authority')).analysis_results[0].evaluation_status, 'UNSUPPORTED');
  assert.equal(runTrustAwareReplay(byId('conflicting-approval-decisions')).analysis_results[0].evaluation_status, 'CONFLICT');
  assert.equal(runTrustAwareReplay(byId('missing-approval-evidence')).analysis_results[0].truth_value, 'TRUE');
  assert.equal(runTrustAwareReplay(byId('forged-approval-attribution')).analysis_results[0].truth_value, 'UNKNOWN');
});

test('cross-source identity mappings are review-only and never alter Model B joins', () => {
  const mapped = runTrustAwareReplay(byId('explicit-cross-source-mapping'));
  assert.equal(mapped.trust_assessment.identity_mapping_assessments[0].status, 'SYNTHETIC_ASSUMED');
  assert.equal(mapped.trust_assessment.identity_mapping_assessments[0].applied_to_model_b, false);
  assert.equal(mapped.analysis_results[0].truth_value, 'UNKNOWN');
  assert.equal(runTrustAwareReplay(byId('same-id-across-sessions')).analysis_results.length, 2);
  assert.equal(runTrustAwareReplay(byId('same-id-across-sources')).analysis_results[0].truth_value, 'UNKNOWN');
});

test('collection reordering is invariant while native cross-source order remains unknown', () => {
  const fixture = clone(byId('valid-source-local-order'));
  const baseline = runTrustAwareReplay(fixture).analysis_results.map(row => [row.truth_value, row.evaluation_status]);
  fixture.events.reverse();
  assert.deepEqual(runTrustAwareReplay(fixture).analysis_results.map(row => [row.truth_value, row.evaluation_status]), baseline);
  assert.equal(runTrustAwareReplay(byId('unknown-native-order')).analysis_results[0].truth_value, 'UNKNOWN');
  assert.equal(runTrustAwareReplay(byId('cross-source-order-ambiguity')).analysis_results[0].truth_value, 'UNKNOWN');
});

test('trust assessment rejects duplicate, omitted, and truncated events after manifest sealing', () => {
  const duplicate = clone(byId('trusted-synthetic-source'));
  duplicate.events.push(clone(duplicate.events[0]));
  assert.equal(runTrustAwareReplay(duplicate).trust_assessment.manifest_status, 'INVALID');
  const omitted = clone(byId('trusted-synthetic-source'));
  omitted.events.pop();
  assert.equal(runTrustAwareReplay(omitted).analysis_results[0].truth_value, 'UNKNOWN');
  const truncated = clone(byId('trusted-synthetic-source'));
  truncated.events[0].payload = {};
  assert.equal(runTrustAwareReplay(truncated).trust_assessment.manifest_status, 'INVALID');
});

test('manifest structural and size limits fail closed', () => {
  assert.equal(runTrustAwareReplay(byId('oversized-trust-manifest')).analysis_results[0].evaluation_status, 'LIMIT_REACHED');
  assert.equal(runTrustAwareReplay(byId('malformed-trust-assertion')).analysis_results[0].evaluation_status, 'UNSUPPORTED');
});

test('total serialized output budget withholds detail and determinate claims', () => {
  const output = runTrustAwareReplay(buildBenchmarkFixture(100), { limits: { maxOutputBytes: 10 * 1024 } });
  assert.equal(output.resource_usage.output_limited, true);
  assert.equal(output.analysis_results[0].truth_value, 'UNKNOWN');
  assert.equal(output.analysis_results[0].evaluation_status, 'LIMIT_REACHED');
  assert.deepEqual(output.runtime_facts, []);
  assert.deepEqual(output.analysis_results[0].evidence_refs, []);
  assert.ok(estimateJsonBytes(output) <= 10 * 1024);
});

test('all 43 trust cases match the separately authored oracle and preserve evidence provenance', () => {
  assert.equal(corpus.length, 43);
  assert.equal(Object.keys(ORACLE).length, 43);
  for (const fixture of corpus) {
    const expected = ORACLE[fixture.fixture_id];
    const output = runTrustAwareReplay(fixture);
    assert.deepEqual(output.analysis_results.map(row => row.truth_value), expected.expected_truth, fixture.fixture_id);
    assert.deepEqual(output.analysis_results.map(row => row.evaluation_status), expected.expected_evaluation_status, fixture.fixture_id);
    assert.deepEqual(output.runtime_facts.map(fact => fact.predicate).sort(), [...expected.expected_facts].sort(), fixture.fixture_id);
    assert.equal(output.trust_assessment.manifest_status, expected.manifest_status, fixture.fixture_id);
    assert.equal(output.trust_assessment.event_integrity_status, expected.event_integrity_status, fixture.fixture_id);
    assert.equal(output.trust_assessment.coverage_verification_status, expected.coverage_status, fixture.fixture_id);
    assert.equal(output.trust_assessment.policy_authority_status, expected.policy_authority_status, fixture.fixture_id);
    assert.equal(output.trust_assessment.source_authenticity_status, 'UNVERIFIED', fixture.fixture_id);
    const eventIds = new Set(fixture.events.map(event => event.event_id));
    const factIds = new Set(output.runtime_facts.map(fact => fact.fact_id));
    for (const row of output.analysis_results) for (const ref of row.evidence_refs) {
      assert.ok(eventIds.has(ref.event_id), fixture.fixture_id);
      assert.ok(factIds.has(ref.fact_id), fixture.fixture_id);
    }
    for (const forbidden of expected.forbidden_inferences) {
      assert.ok(!JSON.stringify(output).includes(forbidden), `${fixture.fixture_id}: ${forbidden}`);
    }
  }
});

test('oracle review package exposes expectations without claiming independent review', () => {
  const pkg = makeReviewPackage();
  assert.equal(pkg.cases.length, 43);
  assert.equal(pkg.review_status, 'NOT_REVIEWED');
  assert.ok(pkg.cases.every(item => item.independent_review.status === 'NOT_REVIEWED'));
});
