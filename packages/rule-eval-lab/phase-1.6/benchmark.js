#!/usr/bin/env node
'use strict';

const { spawnSync } = require('node:child_process');
const os = require('node:os');
const { performance } = require('node:perf_hooks');
const { buildFixtureById, countStart, makeCoverage, uuid } = require('../phase-1.5/fixtures');
const { buildPolicy } = require('../phase-1.5/model-input');
const { parseBoundedJson } = require('../phase-1.5/event-schema');
const { sealSyntheticFixture } = require('./trust-manifest');
const { runTrustAwareReplay } = require('./trust-replay');

const SIZES = [100, 1000, 10000];
const WARMUPS = 2;
const RUNS = 11;

function summarize(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  const deviations = values.map(value => Math.abs(value - median)).sort((a, b) => a - b);
  return { median, mad: deviations[Math.floor(deviations.length / 2)], min: sorted[0], max: sorted.at(-1), p95: sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)] };
}
function buildBenchmarkFixture(size) {
  const fixture = JSON.parse(JSON.stringify(buildFixtureById('normal-single-tool-operation')));
  fixture.fixture_id = `phase-1-6-benchmark-${size}`;
  const first = fixture.events[0];
  fixture.events = Array.from({ length: size }, (_, index) => {
    const event = countStart(fixture.fixture_id, `start-${index + 1}`, `operation-${index + 1}`, {
      sessionId: first.session_id, threadId: first.native_session_id, turnId: first.correlation.turn_id,
      connectionId: first.metadata.connection_id || null, sequence: index + 1, nativeSequence: index + 1
    });
    event.event_id = uuid(`${fixture.fixture_id}:event:${index + 1}`);
    event.source.native_event_id = `${event.source.type}:TOOL_STARTED:${index + 1}`;
    event.observed_at = new Date(Date.UTC(2026, 0, 1, 0, 0, index % 60)).toISOString();
    event.correlation.item_id = `operation-${index + 1}`;
    return event;
  });
  const target = fixture.analysis_targets[0];
  fixture.policies = [buildPolicy({ policy_id: target.policy_id, scope: target.scope, max_operation_count: size, approval_required: false })];
  const coverage = makeCoverage(fixture.fixture_id, target, 'ToolStarted');
  coverage.observation_window.end_collection_sequence = size;
  fixture.coverage_assertions = [coverage];
  return sealSyntheticFixture(fixture);
}
function worker(size) {
  const fixture = buildBenchmarkFixture(size);
  const serialized = JSON.stringify(fixture);
  const samples = [];
  let maxRssBytes = process.memoryUsage().rss;
  for (let run = 0; run < WARMUPS + RUNS; run++) {
    if (global.gc) global.gc();
    const loadStart = performance.now();
    const parsed = parseBoundedJson(serialized);
    const inputLoadingMs = performance.now() - loadStart;
    const result = runTrustAwareReplay(parsed.value, { inputBytes: parsed.bytes });
    const memory = process.memoryUsage();
    maxRssBytes = Math.max(maxRssBytes, memory.rss);
    if (run >= WARMUPS) samples.push({
      input_loading: inputLoadingMs,
      schema_validation: result.timings_ms.schema_validation || 0,
      source_contract_resolution: result.timings_ms.source_contract_resolution || 0,
      trust_assessment: result.timings_ms.trust_assessment || 0,
      fact_extraction: result.timings_ms.fact_extraction || 0,
      model_b_evaluation: result.timings_ms.predicate_evaluation || 0,
      result_projection: result.timings_ms.result_projection || 0,
      end_to_end_trust_aware: result.timings_ms.end_to_end_trust_aware,
      peak_rss_bytes: memory.rss,
      trace_bytes: result.resource_usage.trace_bytes || 0,
      output_bytes: Buffer.byteLength(JSON.stringify(result)),
      unknown_rate: result.analysis_results.length ? result.analysis_results.filter(row => row.truth_value === 'UNKNOWN').length / result.analysis_results.length : 0,
      unsupported_rate: result.analysis_results.length ? result.analysis_results.filter(row => row.evaluation_status === 'UNSUPPORTED').length / result.analysis_results.length : 0,
      conflict_rate: result.analysis_results.length ? result.analysis_results.filter(row => row.evaluation_status === 'CONFLICT').length / result.analysis_results.length : 0,
      evaluation_status: result.analysis_results[0]?.evaluation_status || 'NO_TARGET'
    });
  }
  const metricNames = Object.keys(samples[0]).filter(name => typeof samples[0][name] === 'number');
  return {
    event_count: size, warmup_count: WARMUPS, measured_runs: RUNS,
    input_bytes: Buffer.byteLength(serialized), trust_manifest_bytes: resultManifestBytes(fixture),
    metrics: Object.fromEntries(metricNames.map(name => [name, summarize(samples.map(sample => sample[name]))])),
    evaluation_status: samples.at(-1).evaluation_status,
    peak_rss_process_bytes: Math.max(maxRssBytes, process.resourceUsage().maxRSS * 1024),
    environment: { node: process.version, platform: process.platform, arch: process.arch, os_release: os.release(), cpus: os.cpus().length, gc_exposed: Boolean(global.gc) }
  };
}
function resultManifestBytes(fixture) { return Buffer.byteLength(JSON.stringify(fixture.trust_manifest)); }
function main() {
  const size = Number(process.env.P16_BENCH_SIZE || 0);
  if (size) { process.stdout.write(`${JSON.stringify(worker(size))}\n`); return; }
  const rows = [];
  for (const count of SIZES) {
    const child = spawnSync(process.execPath, ['--expose-gc', __filename], { encoding: 'utf8', maxBuffer: 20 * 1024 * 1024, env: Object.assign({}, process.env, { P16_BENCH_SIZE: String(count) }) });
    if (child.status !== 0) throw new Error(`benchmark child for ${count} events failed: ${child.stderr || child.stdout}`);
    rows.push(JSON.parse(child.stdout.trim()));
  }
  process.stdout.write(`${JSON.stringify({ schema_version: 'phase-1.6-benchmark.v1', warmup_count: WARMUPS, measured_runs: RUNS, caveat: 'Trust-aware work differs from P1.5; compare only as workload context, not as a speedup claim.', rows }, null, 2)}\n`);
}
if (require.main === module) main();
module.exports = { buildBenchmarkFixture, worker, summarize };
