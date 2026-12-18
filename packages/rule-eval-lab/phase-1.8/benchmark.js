'use strict';

const { spawnSync } = require('node:child_process');
const { performance } = require('node:perf_hooks');
const { buildBenchmarkFixture } = require('../phase-1.5/fixtures');
const { validateFixtureEnvelope } = require('../phase-1.5/event-schema');
const { REGISTRY_V2, resolveSourceContract } = require('../phase-1.5/source-contracts');
const { extractRuntimeFacts } = require('../phase-1.5/fact-adapter');
const { sealSyntheticFixture } = require('../phase-1.6/trust-manifest');
const { verifyEventRecords } = require('../phase-1.6/trust-assessment');
const { runTrustAwareReplay } = require('../phase-1.6/trust-replay');
const { mapNativeTurnStatus } = require('./mapper-correction');

const SIZES = [100, 1000, 10000];
const SAMPLES = 5;
const REGISTRY_VERSION = REGISTRY_V2.schema_version;
function timed(fn) {
  const start = performance.now(); const value = fn();
  return { value, ms: Number((performance.now() - start).toFixed(4)) };
}
function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)];
}
function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function sample(size) {
  const fixture = buildBenchmarkFixture(size);
  const validation = timed(() => validateFixtureEnvelope(fixture));
  const mapping = timed(() => fixture.events.map(() => mapNativeTurnStatus('future-status')));
  const resolution = timed(() => fixture.events.map(event => resolveSourceContract(event, REGISTRY_VERSION)));
  const sealed = sealSyntheticFixture(fixture);
  const integrity = timed(() => verifyEventRecords(sealed, sealed.trust_manifest.event_records));
  const extraction = timed(() => extractRuntimeFacts(fixture.events, { contractRegistryVersion: REGISTRY_VERSION }));
  const endToEndStart = performance.now();
  const replay = runTrustAwareReplay(sealed, { contractRegistryVersion: REGISTRY_VERSION });
  const total = Number((performance.now() - endToEndStart).toFixed(4));
  const mem = process.memoryUsage();
  return {
    event_count: size,
    stage_ms: { event_validation: validation.ms, event_type_mapping: mapping.ms, source_contract_resolution: resolution.ms, fact_extraction: extraction.ms, trust_assessment: replay.timings_ms.trust_assessment || 0, integrity_verification: integrity.ms, model_b_evaluation: replay.timings_ms.predicate_evaluation || 0, result_projection: replay.timings_ms.result_projection || 0, total_end_to_end: total },
    peak_rss_bytes: process.resourceUsage().maxRSS * 1024,
    heap_used_bytes: mem.heapUsed,
    unknown_rate: replay.analysis_results.length ? replay.analysis_results.filter(row => row.truth_value === 'UNKNOWN').length / replay.analysis_results.length : 0,
    unsupported_rate: size ? extraction.value.unsupported_events / size : 0,
    limit_reached_rate: replay.analysis_results.length ? replay.analysis_results.filter(row => row.evaluation_status === 'LIMIT_REACHED').length / replay.analysis_results.length : 0,
    integrity_status: replay.trust_assessment?.event_integrity_status || 'UNKNOWN',
    coverage_status: replay.trust_assessment?.coverage_verification_status || 'UNKNOWN'
  };
}

function aggregate(size, rows) {
  const stages = Object.keys(rows[0].stage_ms);
  return {
    event_count: size, sample_count: rows.length,
    stage_timings_ms: Object.fromEntries(stages.map(stage => [stage, { median: Number(median(rows.map(row => row.stage_ms[stage])).toFixed(4)), p95: Number(percentile(rows.map(row => row.stage_ms[stage]), 0.95).toFixed(4)) }])),
    median_peak_rss_bytes: median(rows.map(row => row.peak_rss_bytes)),
    median_heap_used_bytes: median(rows.map(row => row.heap_used_bytes)),
    unknown_rate: Number(median(rows.map(row => row.unknown_rate)).toFixed(3)),
    unsupported_rate: Number(median(rows.map(row => row.unsupported_rate)).toFixed(3)),
    limit_reached_rate: Number(median(rows.map(row => row.limit_reached_rate)).toFixed(3)),
    integrity_statuses: [...new Set(rows.map(row => row.integrity_status))],
    coverage_statuses: [...new Set(rows.map(row => row.coverage_status))]
  };
}

function main() {
  if (process.argv[2] === '--sample') {
    const size = Number(process.argv[3]);
    if (!SIZES.includes(size)) process.exit(2);
    sample(Math.min(size, 100)); // warm-up
    process.stdout.write(`${JSON.stringify({ samples: Array.from({ length: SAMPLES }, () => sample(size)) })}\n`);
    return;
  }
  const cases = SIZES.map(size => {
    const child = spawnSync(process.execPath, ['--max-old-space-size=768', __filename, '--sample', String(size)], { encoding: 'utf8', timeout: 120000, maxBuffer: 4 * 1024 * 1024, env: { PATH: process.env.PATH || '', LANG: process.env.LANG || 'C', NODE_NO_WARNINGS: '1' } });
    if (child.error || child.status !== 0) throw new Error(`benchmark failed for ${size}: ${child.error?.message || child.stderr || child.status}`);
    return aggregate(size, JSON.parse(child.stdout.trim()).samples);
  });
  process.stdout.write(`${JSON.stringify({
    schema_version: 'phase-1.8-performance-benchmark.v1', registry_version: REGISTRY_VERSION,
    protocol: { samples_per_size: SAMPLES, warmup_per_child: 1, input: 'synthetic MOCK Exec JSON benchmark fixture; no store, app server, API, or network access', model_b_replay: 'trust-aware Phase 1.6 replay with Phase 1.8 registry selection' },
    environment: { node: process.version, platform: process.platform, arch: process.arch, cpu_count: require('node:os').availableParallelism?.() || require('node:os').cpus().length },
    cases, caveats: ['Peak RSS is child-process maximum high-water mark; heap is sampled after a replay.', 'This benchmark exercises the enlarged registry with historical adapter 0.1.0 Exec JSON events; the new App Server 0.2.0 event is separately covered by offline conformance tests.', 'Trust assessment, integrity verification, Model B evaluation, and projection are included in end-to-end replay; stage timings are instrumentation outputs and should not be summed because some are nested.']
  }, null, 2)}\n`);
}

if (require.main === module) {
  try { main(); }
  catch (error) { process.stderr.write(`${error.stack || error}\n`); process.exitCode = 1; }
}
module.exports = { SIZES, SAMPLES, sample, aggregate, percentile, median };
