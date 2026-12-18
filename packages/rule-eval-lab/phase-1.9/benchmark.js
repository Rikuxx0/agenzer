'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createRequire } = require('node:module');
const { spawnSync } = require('node:child_process');
const { performance } = require('node:perf_hooks');
const { mapAppServerMessage } = require('../../../apps/monitor/codex-app-server-protocol');
const { classifyTurnOutcome } = require('../../analysis-core/turn-outcome');
const { extractRuntimeFacts } = require('../phase-1.5/fact-adapter');
const { REGISTRY_V4 } = require('../phase-1.5/source-contracts');
const { appServerV2CountFixture } = require('../phase-1.8/fixtures');
const { sealSyntheticFixture } = require('../phase-1.6/trust-manifest');
const { runTrustAwareReplay } = require('../phase-1.6/trust-replay');

const ROOT = path.resolve(__dirname, '../../../');
const OUTPUT = path.join(ROOT, 'artifacts/research-reports/phase-1.9/benchmark-results.json');
const SIZES = [100, 1000, 10000];
const SAMPLES = 5;
const BASELINE_REVISION = 'beac6ecf10c95685f9bae933f2960ca7903de7fe';
const V4_ID = 'codex_app_server/common-event-0.2.0/adapter-0.3.0/contract-1.0.0';
const NATIVE_STATUSES = ['completed', 'failed', 'interrupted', 'future-status', undefined];
let baselineMapper;

function timed(fn) {
  const start = performance.now();
  const value = fn();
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

function mapperContext() {
  return { sessionId: '12b6a4d1-4d54-4a01-8d13-2c52083ed1f3', captureMode: 'metadata', connectionId: 'phase-1.9-benchmark', pendingClientRequests: new Map(), pendingServerRequests: new Map() };
}

function getBaselineMapper() {
  if (baselineMapper) return baselineMapper;
  const filename = path.join(ROOT, 'apps/monitor/codex-app-server-protocol.js');
  const source = spawnSync('git', ['show', `${BASELINE_REVISION}:apps/monitor/codex-app-server-protocol.js`], {
    cwd: ROOT, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024
  });
  if (source.status !== 0) throw new Error(`could not read pinned baseline mapper: ${source.stderr}`);
  const legacyModule = { exports: {} };
  new Function('require', 'module', 'exports', source.stdout)(createRequire(filename), legacyModule, legacyModule.exports);
  baselineMapper = legacyModule.exports.mapAppServerMessage;
  return baselineMapper;
}

function mapEvents(size) {
  const context = mapperContext();
  const events = [];
  for (let index = 0; index < size; index++) {
    const status = NATIVE_STATUSES[index % NATIVE_STATUSES.length];
    const turn = { id: `benchmark-turn-${index + 1}`, items: [] };
    if (status !== undefined) turn.status = status;
    const message = { method: 'turn/completed', params: { threadId: 'benchmark-thread', turn } };
    events.push(mapAppServerMessage(message, context, 'server_to_client')[0]);
  }
  return events;
}

function mapBaselineEvents(size, baseline) {
  const context = mapperContext();
  const events = [];
  for (let index = 0; index < size; index++) {
    const status = NATIVE_STATUSES[index % NATIVE_STATUSES.length];
    const turn = { id: `benchmark-turn-${index + 1}`, items: [] };
    if (status !== undefined) turn.status = status;
    const message = { method: 'turn/completed', params: { threadId: 'benchmark-thread', turn } };
    events.push(baseline(message, context, 'server_to_client')[0]);
  }
  return events;
}

function classifyBaselineConsumer(events) {
  return events.map(event => ({ outcome: event.event_type === 'TURN_COMPLETED' ? 'CONFIRMED_SUCCESS'
    : event.event_type === 'TURN_INTERRUPTED' ? 'CONFIRMED_INTERRUPTION'
      : event.event_type === 'TURN_FAILED' ? 'CONFIRMED_FAILURE' : 'NO_TERMINAL_OBSERVED' }));
}

function buildReplayFixture(events, size) {
  const fixture = appServerV2CountFixture();
  fixture.analysis_targets.forEach(target => { target.contract_id = V4_ID; target.source_contract_ids = [V4_ID]; });
  fixture.coverage_assertions.forEach(assertion => {
    assertion.source_contract_id = V4_ID;
    assertion.observation_window.end_collection_sequence = size;
  });
  const additions = events.map((event, index) => ({ ...event, observation_status: 'MOCK', sequence_number: index + fixture.events.length + 1 }));
  fixture.events = [...fixture.events, ...additions];
  return fixture;
}

function sample(size) {
  const mappedCount = size - 1;
  const legacyMapper = getBaselineMapper();
  const baselineMapped = timed(() => mapBaselineEvents(mappedCount, legacyMapper));
  const baselineInterpreted = timed(() => classifyBaselineConsumer(baselineMapped.value));
  const mapped = timed(() => mapEvents(mappedCount));
  const interpreted = timed(() => mapped.value.map(event => classifyTurnOutcome(event)));
  const serialized = timed(() => JSON.parse(JSON.stringify(mapped.value)));
  const extraction = timed(() => extractRuntimeFacts(serialized.value, { contractRegistryVersion: REGISTRY_V4.schema_version }));
  const fixture = buildReplayFixture(mapped.value, size);
  const sealing = timed(() => sealSyntheticFixture(fixture));
  const replayStart = performance.now();
  const replay = runTrustAwareReplay(sealing.value, { contractRegistryVersion: REGISTRY_V4.schema_version });
  const replayMs = Number((performance.now() - replayStart).toFixed(4));
  const resultBytes = Buffer.byteLength(JSON.stringify(replay));
  const unknownCount = interpreted.value.filter(row => row.outcome === 'UNKNOWN_TERMINAL').length;
  const processUsage = process.resourceUsage();
  const memory = process.memoryUsage();
  return {
    event_count: size,
    stage_ms: {
      baseline_mapper: baselineMapped.ms, baseline_consumer_classification: baselineInterpreted.ms,
      mapper: mapped.ms, consumer_classification: interpreted.ms, serialization_deserialization: serialized.ms,
      fact_extraction: extraction.ms, trust_manifest_sealing: sealing.ms, end_to_end_offline_replay: replayMs
    },
    peak_rss_bytes: process.platform === 'darwin' ? processUsage.maxRSS * 1024 : processUsage.maxRSS,
    heap_used_bytes: memory.heapUsed,
    unknown_rate: mappedCount ? unknownCount / mappedCount : 0,
    unsupported_rate: mappedCount ? extraction.value.unsupported_events / mappedCount : 0,
    result_size_bytes: resultBytes,
    limit_reached_rate: replay.analysis_results.length ? replay.analysis_results.filter(row => row.evaluation_status === 'LIMIT_REACHED').length / replay.analysis_results.length : 0,
    model_b_truth_value: replay.analysis_results[0]?.truth_value || 'UNKNOWN',
    model_b_evaluation_status: replay.analysis_results[0]?.evaluation_status || 'NOT_EVALUATED'
  };
}

function aggregate(size, rows) {
  const stages = Object.keys(rows[0].stage_ms);
  return {
    event_count: size, sample_count: rows.length,
    stage_timings_ms: Object.fromEntries(stages.map(stage => [stage, {
      median: Number(median(rows.map(row => row.stage_ms[stage])).toFixed(4)),
      p95: Number(percentile(rows.map(row => row.stage_ms[stage]), 0.95).toFixed(4))
    }])),
    median_peak_rss_bytes: median(rows.map(row => row.peak_rss_bytes)),
    median_heap_used_bytes: median(rows.map(row => row.heap_used_bytes)),
    median_result_size_bytes: median(rows.map(row => row.result_size_bytes)),
    unknown_rate: Number(median(rows.map(row => row.unknown_rate)).toFixed(3)),
    unsupported_rate: Number(median(rows.map(row => row.unsupported_rate)).toFixed(3)),
    limit_reached_rate: Number(median(rows.map(row => row.limit_reached_rate)).toFixed(3)),
    model_b_truth_values: [...new Set(rows.map(row => row.model_b_truth_value))],
    model_b_evaluation_statuses: [...new Set(rows.map(row => row.model_b_evaluation_status))]
  };
}

function runSamples() {
  const cases = [];
  for (const size of SIZES) {
    const warmupSize = Math.min(size, 100);
    sample(warmupSize);
    const child = spawnSync(process.execPath, ['--max-old-space-size=768', __filename, '--sample', String(size)], {
      cwd: ROOT, encoding: 'utf8', timeout: 180000, maxBuffer: 8 * 1024 * 1024,
      env: { PATH: process.env.PATH || '', LANG: process.env.LANG || 'C', NODE_NO_WARNINGS: '1' }
    });
    if (child.error || child.status !== 0) throw new Error(`benchmark failed at ${size} events: ${child.error?.message || child.stderr || child.status}`);
    cases.push(aggregate(size, JSON.parse(child.stdout.trim()).samples));
  }
  return {
    schema_version: 'phase-1.9-performance-benchmark.v1',
    baseline_revision: BASELINE_REVISION,
    common_event_schema: '0.2.0', adapter_version: '0.3.0', registry_version: REGISTRY_V4.schema_version,
    protocol: {
      samples_per_size: SAMPLES, warmup_per_size: 'one in a separate process',
      input: 'Synthetic App Server mapper events, no runtime, persistence, network, API, or live App Server',
      native_status_mix: 'completed, failed, interrupted, unsupported, missing (20% each)',
      replay: 'trust-aware Phase 1.6 Model B replay, Registry V4, synthetic fixture authority only'
    },
    environment: { node: process.version, platform: process.platform, arch: process.arch, cpu_count: os.availableParallelism?.() || os.cpus().length },
    cases,
    caveats: [
      'Baseline mapper is loaded from the pinned Phase 1.9 starting revision; baseline consumer timing reproduces the prior Bridge event-type-only terminal classification. Comparison covers mapper and terminal classification only; later pipeline stages use the migrated adapter and Registry V4.',
      'Model B evaluation and result size may hit existing input, evidence, output, or trust manifest budgets; LIMIT_REACHED and UNKNOWN are reported as incomplete results.',
      'Peak RSS is the child process high-water mark. Stage measurements are not additive when nested.',
      'All records are synthetic and do not establish source authenticity, runtime completeness, approval authority, or real-session behavior.'
    ]
  };
}

function main() {
  if (process.argv[2] === '--sample') {
    const size = Number(process.argv[3]);
    if (!SIZES.includes(size)) process.exit(2);
    process.stdout.write(`${JSON.stringify({ samples: Array.from({ length: SAMPLES }, () => sample(size)) })}\n`);
    return;
  }
  const result = runSamples();
  fs.mkdirSync(path.dirname(OUTPUT), { recursive: true });
  fs.writeFileSync(OUTPUT, `${JSON.stringify(result, null, 2)}\n`);
  process.stdout.write(`${OUTPUT}\n`);
}

if (require.main === module) {
  try { main(); }
  catch (error) { process.stderr.write(`${error.stack || error}\n`); process.exitCode = 1; }
}

module.exports = { SIZES, SAMPLES, sample, aggregate, percentile, median, mapEvents, buildReplayFixture };
