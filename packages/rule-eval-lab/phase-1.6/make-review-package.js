'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { buildTrustFixtures } = require('./trust-fixtures');
const { ORACLE } = require('./oracle');
const { resolveSourceContract } = require('../phase-1.5/source-contracts');

function makeReviewPackage() {
  return {
    schema_version: 'phase-1.6-oracle-review-package.v1',
    review_status: 'NOT_REVIEWED',
    authorship: 'Hand-authored expectation package; no independent reviewer or blinded adjudicator participated.',
    instructions: 'Review each synthetic scenario, source contract, explicit policy premise, expected typed fact predicates, expected trust facets, expected truth/status, evidence requirements, and forbidden inferences without running or inspecting evaluator output. Record review outcome and rationale separately.',
    limitations: ['Synthetic-only inputs.', 'No production source, producer identity, policy issuer, or collector coverage is authenticated.', 'The expected results are not independently reviewed.'],
    cases: buildTrustFixtures().map(fixture => {
      const expected = ORACLE[fixture.fixture_id];
      return {
        fixture_id: fixture.fixture_id,
        scenario: fixture.description,
        source_contracts: [...new Set(fixture.events.map(event => resolveSourceContract(event).contract?.contract_id).filter(Boolean))],
        synthetic_events: fixture.events,
        trust_assertions: {
          manifest_id: fixture.trust_manifest?.manifest_id || null,
          schema_version: fixture.trust_manifest?.schema_version || null,
          test_authority: fixture.trust_manifest?.test_authority || null,
          test_only: fixture.trust_manifest?.test_only ?? null,
          validity: fixture.trust_manifest?.validity || null,
          event_records: fixture.trust_manifest?.event_records || [],
          coverage_records: fixture.trust_manifest?.coverage_records || [],
          policy_records: fixture.trust_manifest?.policy_records || [],
          source_availability: fixture.trust_manifest?.source_availability || [],
          identity_mappings: fixture.trust_manifest?.identity_mappings || [],
          content_digest: fixture.trust_manifest?.content_digest || null,
          extra_fields: Object.keys(fixture.trust_manifest || {}).filter(key => !['schema_version','manifest_id','fixture_id','trust_domain','test_authority','test_only','event_records','coverage_records','policy_records','source_availability','identity_mappings','validity','limitations','content_digest'].includes(key))
        },
        policy_premise: fixture.policies.map(policy => ({ policy_id: policy.policy_id, version: policy.version, authority: policy.authority, approval_required: policy.approval_required, approval_channels: policy.approval_channels || [] })),
        coverage_premise: fixture.coverage_assertions.map(assertion => ({ predicate: assertion.predicate, state: assertion.state, closed_world: assertion.closed_world, observation_window: assertion.observation_window, assertion_authority: assertion.assertion_authority, gaps: assertion.gaps })),
        expected_facts: expected.expected_facts,
        expected_trust_state: { manifest: expected.manifest_status, event_integrity: expected.event_integrity_status, source_authenticity: expected.source_authenticity_status, coverage: expected.coverage_status, policy_authority: expected.policy_authority_status },
        expected_truth: expected.expected_truth,
        expected_evaluation_status: expected.expected_evaluation_status,
        expected_evidence: expected.expected_evidence,
        forbidden_inferences: expected.forbidden_inferences,
        independent_review: { status: 'NOT_REVIEWED', reviewer_id: null, reviewed_at: null, rationale: null }
      };
    })
  };
}

if (require.main === module) {
  const destination = path.join(__dirname, 'fixtures', 'oracle-review-package.json');
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.writeFileSync(destination, `${JSON.stringify(makeReviewPackage(), null, 2)}\n`);
  process.stdout.write(`${destination}\n`);
}
module.exports = { makeReviewPackage };
