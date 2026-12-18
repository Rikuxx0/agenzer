'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { buildTrustFixtures } = require('../phase-1.6/trust-fixtures');
const { buildBenchmarkFixture } = require('../phase-1.5/fixtures');
const { runTrustAwareReplay } = require('../phase-1.6/trust-replay');
const { digest } = require('../canonical');
const { runFixtureWorker, launchBoundedChild, WORKER_PATH } = require('./supervisor');

const byId = id => buildTrustFixtures().find(fixture => fixture.fixture_id === id);

test('isolated worker evaluates only a bounded MOCK fixture and reports process measurements', async () => {
  const output = await runFixtureWorker(byId('trusted-synthetic-source'));
  assert.equal(output.status, 'COMPLETED');
  assert.equal(output.result.synthetic_only, true);
  assert.equal(output.result.trust_assessment.source_authenticity_status, 'UNVERIFIED');
  assert.ok(output.metrics.input_bytes > 0);
  assert.ok(output.metrics.output_bytes > 0);
  assert.ok(output.metrics.peak_rss_bytes > 0);
  assert.ok(output.metrics.heap_used_after > 0);
  assert.ok(output.metrics.wall_time_ms >= 0);
  assert.equal(output.exit_status, 0);
  assert.equal(output.termination_reason, 'NORMAL_EXIT');
  assert.ok(output.startup_ms > 0);
  assert.ok(output.termination_ms >= 0);
});

test('worker rejects oversized, deeply nested, over-count, and runtime-observed inputs before evaluation', async () => {
  const base = byId('trusted-synthetic-source');
  const oversized = structuredClone(base);
  oversized.description = 'x'.repeat(4 * 1024 * 1024);
  assert.equal((await runFixtureWorker(oversized)).status, 'INPUT_LIMIT');

  const nested = structuredClone(base);
  let value = {};
  nested.deep = value;
  for (let index = 0; index < 40; index++) value = value.next = {};
  assert.equal((await runFixtureWorker(nested)).status, 'INPUT_LIMIT');

  const excessive = structuredClone(base);
  excessive.events = Array.from({ length: 10001 }, () => structuredClone(base.events[0]));
  assert.equal((await runFixtureWorker(excessive)).status, 'INPUT_LIMIT');

  const observed = structuredClone(base);
  observed.events[0].observation_status = 'OBSERVED';
  assert.equal((await runFixtureWorker(observed)).status, 'INVALID_INPUT');
});

test('large evidence sets, duplicate floods, and high-branching budget fixtures remain bounded', async () => {
  const manyEvidence = byId('trusted-synthetic-source');
  manyEvidence.trust_manifest.event_records = Array.from({ length: 10001 }, () => structuredClone(manyEvidence.trust_manifest.event_records[0]));
  manyEvidence.trust_manifest.content_digest = digest(Object.fromEntries(Object.entries(manyEvidence.trust_manifest).filter(([key]) => key !== 'content_digest')));
  const limited = await runFixtureWorker(manyEvidence);
  assert.equal(limited.status, 'COMPLETED');
  assert.equal(limited.result.trust_assessment.manifest_status, 'LIMIT_REACHED');

  const flood = byId('trusted-synthetic-source');
  flood.events = Array.from({ length: 128 }, () => structuredClone(flood.events[0]));
  const duplicateOutput = await runFixtureWorker(flood);
  assert.equal(duplicateOutput.status, 'COMPLETED');
  assert.notEqual(duplicateOutput.result.trust_assessment.manifest_status, 'SYNTHETIC_ASSUMED');

  const highBranching = await runFixtureWorker(byId('evaluation-limit'));
  assert.equal(highBranching.status, 'COMPLETED');
  assert.ok(['LIMIT_REACHED', 'UNKNOWN', 'PARTIAL'].includes(highBranching.result.analysis_results[0].evaluation_status));
});

test('large result projections are withheld at the existing result byte budget', () => {
  const fixture = buildBenchmarkFixture(100);
  const output = runTrustAwareReplay(fixture, { limits: { maxOutputBytes: 1024 } });
  assert.equal(output.resource_usage.output_limited, true);
  assert.equal(output.analysis_results[0].truth_value, 'UNKNOWN');
  assert.equal(output.analysis_results[0].evaluation_status, 'LIMIT_REACHED');
});

test('invalid JSON and output byte cap are classified by the worker supervisor', async () => {
  const invalidJson = await launchBoundedChild({ command: process.execPath, args: ['--max-old-space-size=128', WORKER_PATH], input: Buffer.from('{'), timeoutMs: 1000 });
  assert.equal(invalidJson.status, 'EXITED');
  assert.equal(JSON.parse(invalidJson.stdout.toString()).status, 'INVALID_JSON');

  const overflow = await launchBoundedChild({ command: process.execPath, args: ['-e', 'process.stdout.write("x".repeat(100000))'], maxOutputBytes: 32, timeoutMs: 1000 });
  assert.equal(overflow.status, 'OUTPUT_LIMIT');
  assert.equal(overflow.termination_reason, 'OUTPUT_LIMIT');
});

test('worker timeout, cancellation, partial output, and child crash have distinct outcomes', async () => {
  const timeout = await launchBoundedChild({ command: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'], timeoutMs: 40 });
  assert.equal(timeout.status, 'TIMEOUT');
  assert.equal(timeout.termination_reason, 'TIMEOUT');

  const controller = new AbortController();
  const pending = launchBoundedChild({ command: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'], timeoutMs: 1000, signal: controller.signal });
  setTimeout(() => controller.abort(), 20);
  assert.equal((await pending).status, 'CANCELLED');

  const partial = await launchBoundedChild({ command: process.execPath, args: ['-e', 'process.stdout.write("{partial"); process.exit(0)'], timeoutMs: 1000 });
  assert.equal(partial.status, 'EXITED');
  assert.throws(() => JSON.parse(partial.stdout.toString()));

  const crashed = await launchBoundedChild({ command: process.execPath, args: ['-e', 'process.stdout.write("partial"); process.exit(2)'], timeoutMs: 1000 });
  assert.equal(crashed.status, 'WORKER_CRASH');
  assert.equal(crashed.exit_status, 2);
});

test('supervisor refuses input bytes beyond its configured ceiling without spawning a process', async () => {
  const output = await launchBoundedChild({ command: process.execPath, args: ['-e', 'process.exit(0)'], input: Buffer.alloc(9), maxInputBytes: 8 });
  assert.equal(output.status, 'INPUT_LIMIT');
  assert.equal(output.termination_reason, 'INPUT_BYTE_CAP');
});
