'use strict';

const { buildTrustFixtures } = require('./trust-fixtures');
const { runTrustAwareReplay } = require('./trust-replay');

function runCorpus(options = {}) {
  return buildTrustFixtures().map(fixture => runTrustAwareReplay(fixture, options));
}
if (require.main === module) process.stdout.write(`${JSON.stringify({ schema_version: 'phase-1.6-corpus-results.v1', results: runCorpus() }, null, 2)}\n`);
module.exports = { runCorpus };
