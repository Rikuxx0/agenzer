'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildTrustFixtures } = require('../phase-1.6/trust-fixtures');
const { runTrustAwareReplay } = require('../phase-1.6/trust-replay');
const { assessTrustEvidence } = require('../phase-1.6/trust-assessment');
const { digest } = require('../canonical');
const { makeReviewPackage } = require('./make-review-package');

const byId = id => buildTrustFixtures().find(fixture => fixture.fixture_id === id);

test('manifest replacement and event insertion, deletion, or duplication never preserve fixture membership', () => {
  const changedManifest = byId('trusted-synthetic-source');
  changedManifest.trust_manifest = structuredClone(byId('valid-synthetic-policy').trust_manifest);
  const replacementAssessment = assessTrustEvidence(changedManifest);
  assert.notEqual(replacementAssessment.manifest_status, 'SYNTHETIC_ASSUMED');
  assert.notEqual(replacementAssessment.event_integrity_status, 'VERIFIED');

  const inserted = byId('trusted-synthetic-source');
  inserted.events.push(structuredClone(inserted.events[0]));
  assert.equal(assessTrustEvidence(inserted).event_integrity_status, 'INVALID');

  const deleted = byId('trusted-synthetic-source');
  deleted.events.pop();
  assert.equal(assessTrustEvidence(deleted).event_integrity_status, 'INVALID');

  const duplicate = byId('trusted-synthetic-source');
  duplicate.events.push(structuredClone(duplicate.events[0]));
  assert.equal(assessTrustEvidence(duplicate).event_integrity_status, 'INVALID');
});

test('coverage and policy manifest edits invalidate negative security claims', () => {
  const coverageChanged = byId('complete-synthetic-coverage');
  coverageChanged.coverage_assertions[0].observation_window.end_collection_sequence += 1;
  const coverageAssessment = assessTrustEvidence(coverageChanged);
  assert.notEqual(coverageAssessment.coverage_assessments[0].verification_status, 'SYNTHETIC_ASSUMED');
  assert.equal(runTrustAwareReplay(coverageChanged).analysis_results[0].truth_value, 'UNKNOWN');

  const policyChanged = byId('valid-synthetic-policy');
  policyChanged.policies[0].version = '9.9.9';
  const policyAssessment = assessTrustEvidence(policyChanged);
  assert.equal(policyAssessment.policy_assessments[0].policy_integrity_status, 'INVALID');
  assert.equal(runTrustAwareReplay(policyChanged).analysis_results[0].truth_value, 'UNKNOWN');
});

test('approval linkage substitution is not authorization evidence', () => {
  const changed = byId('valid-approval-linkage');
  const approval = changed.events.find(event => event.event_type === 'APPROVAL_RESPONSE');
  approval.correlation.item_id = 'different-operation';
  const output = runTrustAwareReplay(changed);
  assert.notEqual(output.trust_assessment.event_integrity_status, 'VERIFIED');
  assert.equal(output.analysis_results[0].truth_value, 'UNKNOWN');
  assert.ok(!output.analysis_results[0].evidence_refs.some(ref => ref.predicate_id === 'ApprovalDecisionObserved@1.0.0'));
});

test('native sequence gaps and absent external anchors do not become producer authenticity', () => {
  const gap = byId('trusted-synthetic-source');
  gap.events[0].sequence_number = 2;
  gap.trust_manifest.event_records[0].content_digest = digest(gap.events[0]);
  gap.trust_manifest.content_digest = digest(Object.fromEntries(Object.entries(gap.trust_manifest).filter(([key]) => key !== 'content_digest')));
  const assessment = assessTrustEvidence(gap);
  assert.equal(assessment.source_authenticity_status, 'UNVERIFIED');
  assert.notEqual(assessment.coverage_verification_status, 'SYNTHETIC_ASSUMED');
});

test('sequence gap fixture leaves the negative claim UNKNOWN and cross-session IDs remain separate', () => {
  const gap = runTrustAwareReplay(byId('sequence-gap'));
  assert.equal(gap.analysis_results[0].truth_value, 'UNKNOWN');
  const crossSession = runTrustAwareReplay(byId('same-id-across-sessions'));
  assert.equal(crossSession.analysis_results.length, 2);
  assert.ok(crossSession.analysis_results.every(row => row.truth_value !== 'FALSE' || row.scope.session_id.known));
});

test('oracle review package keeps authored expectations separate from actual output and remains NOT_REVIEWED', () => {
  const pkg = makeReviewPackage();
  assert.equal(pkg.case_count, 60);
  assert.equal(pkg.review_status, 'NOT_REVIEWED');
  assert.ok(pkg.cases.every(row => row.synthetic_input && row.formal_expected_semantics && row.expected_truth_status && row.expected_evidence && row.actual_evaluator_output));
  assert.ok(pkg.cases.every(row => row.independent_review.status === 'NOT_REVIEWED'));
  const validChain = pkg.cases.find(row => row.case_id === 'phase-1.7:chain-valid');
  assert.equal(validChain.expected_truth_status.integrity, 'VERIFIED');
  assert.equal(validChain.actual_evaluator_output.producer_authenticity, 'UNVERIFIED');
  const sequenceTwo = pkg.cases.find(row => row.case_id === 'phase-1.7:coverage-window-sequence-2');
  assert.equal(sequenceTwo.expected_truth_status.end_sequence, 2);
  assert.equal(sequenceTwo.actual_evaluator_output.truth_status[0].truth, 'FALSE');
});
