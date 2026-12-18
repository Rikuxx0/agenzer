'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { buildTrustFixtures } = require('./trust-fixtures');
const { runTrustAwareReplay } = require('./trust-replay');

function makeResultsSummary() {
  const results = buildTrustFixtures().map(fixture => {
    const output = runTrustAwareReplay(fixture);
    return {
      fixture_id: fixture.fixture_id,
      trust: {
        manifest: output.trust_assessment.manifest_status,
        event_integrity: output.trust_assessment.event_integrity_status,
        source_authenticity: output.trust_assessment.source_authenticity_status,
        coverage: output.trust_assessment.coverage_verification_status,
        policy_authority: output.trust_assessment.policy_authority_status
      },
      fact_count: output.runtime_facts.length,
      results: output.analysis_results.map(item => ({ behavior_id: item.behavior_id, truth: item.truth_value, status: item.evaluation_status, evidence_ref_count: item.evidence_refs.length }))
    };
  });
  const counts = { cases: results.length, analysis_results: 0, facts: 0, truth: {}, status: {} };
  for (const row of results) {
    counts.facts += row.fact_count;
    counts.analysis_results += row.results.length;
    for (const item of row.results) {
      counts.truth[item.truth] = (counts.truth[item.truth] || 0) + 1;
      counts.status[item.status] = (counts.status[item.status] || 0) + 1;
    }
  }
  return { schema_version: 'phase-1.6-result-summary.v1', domain: 'SYNTHETIC_TEST_ONLY', counts, results };
}

if (require.main === module) {
  const destination = path.join(__dirname, 'fixtures', 'corpus-results-summary.json');
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.writeFileSync(destination, `${JSON.stringify(makeResultsSummary(), null, 2)}\n`);
  process.stdout.write(`${destination}\n`);
}
module.exports = { makeResultsSummary };
