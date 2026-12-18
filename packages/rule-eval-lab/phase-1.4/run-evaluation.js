'use strict';

const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { digest } = require('../canonical');
const { evaluateRule, commonProjection } = require('../evaluator');
const { compileRule } = require('../model-c');
const { C_BRICK_LIBRARY, B_NAMED_MODULE_LIBRARY, buildDirectRule, buildNamedRoot, buildCRoot } = require('./artifacts');
const { expandNamedRule } = require('./named-module-control');
const { buildPhase14Fixtures } = require('./fixtures');
const { buildFrozenHoldout } = require('./frozen-heldout');
const { PHASE14_ORACLE } = require('./oracle');
const { FROZEN_HOLDOUT_ORACLE } = require('./frozen-heldout-oracle');

function runFor(fixture, expected, protocol) {
  const options = fixture.budget ? { budget: fixture.budget } : {};
  const directRule = buildDirectRule(fixture.family);
  const named = expandNamedRule(buildNamedRoot(fixture.family), B_NAMED_MODULE_LIBRARY);
  const c = compileRule(buildCRoot(fixture.family), C_BRICK_LIBRARY);
  const arms = [
    ['B_DIRECT', directRule],
    ['B_NAMED_MODULE', named.rule],
    ['C_COMPILED', c.rule]
  ];
  const outcomes = {};
  for (const [arm, rule] of arms) {
    try {
      const result = evaluateRule(rule, fixture.input, options).results[0];
      outcomes[arm] = { result: commonProjection(result), oracle_match: expected.validation_error ? false : result.truth_value === expected.truth && result.evaluation_status === expected.status };
    } catch (error) {
      outcomes[arm] = { validation_error: error.code || error.name, message: error.message, oracle_match: Boolean(expected.validation_error && error.code === expected.validation_error) };
    }
  }
  const projections = ['B_DIRECT', 'B_NAMED_MODULE', 'C_COMPILED'].map(key => outcomes[key].result || outcomes[key].validation_error);
  return {
    fixture_id: fixture.fixture_id,
    family: fixture.heldout_family || fixture.family,
    protocol_status: protocol,
    description: fixture.description,
    expected,
    common_projection_match: projections.every(value => JSON.stringify(value) === JSON.stringify(projections[0])),
    outcomes
  };
}

function runEvaluation() {
  const core = buildPhase14Fixtures();
  const first = core.filter(item => !item.frozen_holdout).map(item => runFor(item, PHASE14_ORACLE[item.fixture_id], 'design/exploratory; initial scoring preceded library hash freeze'));
  const disclosedHoldout = core.filter(item => item.frozen_holdout).map(item => runFor(item, PHASE14_ORACLE[item.fixture_id], 'prompt-disclosed exploratory family; library already frozen but case was authored/scored earlier'));
  const frozenHoldout = buildFrozenHoldout().map(item => runFor(item, FROZEN_HOLDOUT_ORACLE[item.fixture_id], 'post-freeze protocol holdout; prompt family disclosed'));
  const output = {
    schema: 'phase-1.4-evaluation-data.v1',
    generated_at: new Date().toISOString(),
    baseline_revision: 'beac6ecf10c95685f9bae933f2960ca7903de7fe',
    libraries: {
      b_named_module_digest: digest(B_NAMED_MODULE_LIBRARY),
      c_brick_library_digest: digest(C_BRICK_LIBRARY),
      frozen_manifest: 'frozen-libraries.json'
    },
    environment: { node: process.version, os: os.type() + ' ' + os.release(), platform: process.platform, arch: os.arch(), cpu_model: os.cpus()[0] ? os.cpus()[0].model : 'unknown', logical_cpus: os.availableParallelism ? os.availableParallelism() : os.cpus().length, total_memory_bytes: os.totalmem() },
    method: { evaluator_arguments_include_oracle: false, all_arms_use_same_model_b_evaluator: true, projection: 'commonProjection(result)', invalid_input_is_validation_error: true },
    results: [...first, ...disclosedHoldout, ...frozenHoldout]
  };
  return output;
}

if (require.main === module) {
  const outputPath = path.resolve(process.argv[2] || 'artifacts/research-reports/phase-1.4/semantic-results.json');
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, JSON.stringify(runEvaluation(), null, 2) + '\n');
  process.stdout.write(outputPath + '\n');
}

module.exports = { runEvaluation, runFor };
