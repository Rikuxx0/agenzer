#!/usr/bin/env node
'use strict';

const { loadBuiltinFixture, parseBoundedJson, LIMITS, ReplayInputError } = require('./event-schema');
const { expandFixtureSpec } = require('./fixtures');
const { runOfflineReplay } = require('./replay');

function parseErrorOutput(fixture, error) {
  return { schema_version: 'phase-1.5-input-error.v1', fixture_id: fixture.fixture_id, synthetic_only: true, error: { code: error.code || 'INPUT_ERROR', category: error.code === 'JSON_PARSE_ERROR' ? 'PARSER_ERROR' : 'INPUT_LIMIT_OR_VALIDATION_ERROR', message: error.message }, truth_value: null };
}
function runFixtureId(fixtureId) {
  const spec = loadBuiltinFixture(fixtureId);
  if (spec.fixture_kind === 'parser_error_case') {
    try {
      const text = spec.parser_case.kind === 'oversized' ? ' '.repeat(LIMITS.maxInputBytes + spec.parser_case.extra_bytes) : spec.parser_case.text;
      parseBoundedJson(text);
      throw new Error('expected parser boundary did not reject input');
    } catch (error) { return parseErrorOutput(spec, error); }
  }
  const fixture = expandFixtureSpec(spec);
  return runOfflineReplay(fixture);
}
function main(argv = process.argv.slice(2)) {
  try {
    if (argv.length !== 1) throw new ReplayInputError('usage: node cli.js <built-in-fixture-id>', 'FIXTURE_ID_REQUIRED');
    const output = runFixtureId(argv[0]);
    process.stdout.write(JSON.stringify(output, null, 2) + '\n');
    if (output.analysis_results?.some(item => item.evaluation_status === 'NOT_EVALUATED')) process.exitCode = 2;
  } catch (error) {
    const output = parseErrorOutput({ fixture_id: argv[0] || null }, error);
    process.stdout.write(JSON.stringify(output, null, 2) + '\n');
    process.exitCode = 2;
  }
}
if (require.main === module) main();

module.exports = { runFixtureId, main };
