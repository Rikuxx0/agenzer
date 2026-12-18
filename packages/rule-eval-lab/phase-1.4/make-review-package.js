'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { digest } = require('../canonical');
const { buildPhase14Fixtures } = require('./fixtures');
const { buildFrozenHoldout } = require('./frozen-heldout');
const { PHASE14_ORACLE } = require('./oracle');
const { FROZEN_HOLDOUT_ORACLE } = require('./frozen-heldout-oracle');

function reviewCard(fixture, expected) {
  return {
    fixture_id: fixture.fixture_id,
    security_behavior_specification: fixture.description,
    input_events_facts: fixture.input.facts,
    source_contract: fixture.input.source_contracts,
    policy: fixture.input.policies,
    scope: fixture.input.scope_instances,
    coverage: fixture.input.coverage,
    evaluation_budget: fixture.budget || null,
    expected: {
      truth: expected.truth || null,
      status: expected.status || null,
      validation_error: expected.validation_error || null,
      evidence_must_include: expected.required_evidence || [],
      evidence_must_exclude: expected.forbidden_evidence || [],
      coverage_obligations: expected.required_coverage || [],
      forbidden_inferences: expected.forbidden_inferences || []
    }
  };
}
function buildReviewPackage() {
  const core = buildPhase14Fixtures().map(item => reviewCard(item, PHASE14_ORACLE[item.fixture_id]));
  const holdout = buildFrozenHoldout().map(item => reviewCard(item, FROZEN_HOLDOUT_ORACLE[item.fixture_id]));
  const body = {
    schema: 'phase-1.4-blind-oracle-review-package.v1',
    reviewer_status: 'NOT_REVIEWED; no independent human reviewer was available during this run',
    instructions: 'Review each behavior specification and evidence obligation without consulting B/C outputs. Record agreement, disagreement, reasoning, omitted evidence, and prohibited inferences separately. This package contains proposed expected labels, not proof of independent adjudication.',
    baseline_revision: 'beac6ecf10c95685f9bae933f2960ca7903de7fe',
    frozen_library_digests: { b_named_module: 'ab3acae97713e1600303de81195e12e53ebefaa35cb293bb1d1503aaf8dc7181', c_bricks: 'a66c88150a82311edaec56135b765e17dc7bb6f4d50078e5cd8b2eb022215c7c' },
    cards: [...core, ...holdout]
  };
  return Object.assign(body, { package_digest: digest(body) });
}

if (require.main === module) {
  const outputPath = path.resolve(process.argv[2] || 'artifacts/research-reports/phase-1.4/oracle-review-package.json');
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, JSON.stringify(buildReviewPackage(), null, 2) + '\n');
  process.stdout.write(outputPath + '\n');
}

module.exports = { buildReviewPackage };
