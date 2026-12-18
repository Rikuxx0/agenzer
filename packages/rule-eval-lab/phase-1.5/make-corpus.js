'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { buildAllFixtureSpecs } = require('./fixtures');

const target = path.join(__dirname, 'fixtures', 'corpus.json');
fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
const corpus = { schema_version: 'phase-1.5-fixture-corpus.v1', synthetic_only: true, generated_by: 'packages/rule-eval-lab/phase-1.5/make-corpus.js', fixtures: buildAllFixtureSpecs() };
fs.writeFileSync(target, JSON.stringify(corpus, null, 2) + '\n', { mode: 0o600 });
process.stdout.write(`${target} (${corpus.fixtures.length} fixture specifications)\n`);
