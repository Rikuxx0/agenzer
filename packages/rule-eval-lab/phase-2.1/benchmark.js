'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const { performance } = require('node:perf_hooks');
const { mapAppServerMessage } = require('../../../apps/monitor/codex-app-server-protocol');
const { classifyTurnOutcome } = require('../../analysis-core/turn-outcome');
const { appServerV2CountFixture } = require('../phase-1.8/fixtures');
const { sealSyntheticFixture } = require('../phase-1.6/trust-manifest');
const { runTrustAwareReplay } = require('../phase-1.6/trust-replay');
const { runOfflineReplay } = require('../phase-1.5/replay');
const { runFixtureWorker } = require('../phase-1.7/supervisor');
const { createGapRecord, appendGapLedgerRecord, recoverGapLedger } = require('./gap-ledger');
const { projectTrustAwareReplay } = require('./bounded-trust-projection');

const ROOT = path.resolve(__dirname, '../../../');
const OUTPUT = path.join(ROOT, 'artifacts/research-reports/phase-2.1/benchmark-results.json');
const SIZES = [100, 1000, 10000];
const SAMPLES = 5;
const V4 = 'codex_app_server/common-event-0.2.0/adapter-0.3.0/contract-1.0.0';
const STATUS_MIX = ['completed', 'failed', 'interrupted', 'futureTerminal', 'inProgress', undefined];

function timed(fn) { const start = performance.now(); const value = fn(); return { value, ms: Number((performance.now() - start).toFixed(4)) }; }
function median(values) { const a = [...values].sort((x, y) => x - y); return a[Math.floor(a.length / 2)]; }
function p95(values) { const a = [...values].sort((x, y) => x - y); return a[Math.max(0, Math.ceil(a.length * 0.95) - 1)]; }
function uuidFromIndex(index) { return `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`; }

function buildFixture(eventCount) {
  const context = { sessionId: '12b6a4d1-4d54-4a01-8d13-2c52083ed1f3', nativeSessionId: 'phase-2.1-benchmark-thread', connectionId: 'phase-2.1-benchmark', captureMode: 'metadata', pendingClientRequests: new Map(), pendingServerRequests: new Map() };
  const events = [];
  for (let index = 0; index < eventCount - 1; index++) {
    const turn = { id: `phase-2.0-turn-${index + 1}`, items: [] };
    if (STATUS_MIX[index % STATUS_MIX.length] !== undefined) turn.status = STATUS_MIX[index % STATUS_MIX.length];
    const mapped = mapAppServerMessage({ method: 'turn/completed', params: { threadId: context.nativeSessionId, turn } }, context, 'server_to_client')[0];
    events.push({ ...mapped, event_id: uuidFromIndex(index + 1), observed_at: '2026-12-17T00:00:00.000Z', observation_status: 'MOCK', sequence_number: index + 2 });
  }
  const fixture = appServerV2CountFixture();
  for (const target of fixture.analysis_targets) { target.contract_id = V4; target.source_contract_ids = [V4]; }
  for (const coverage of fixture.coverage_assertions) coverage.source_contract_id = V4;
  for (const event of fixture.events) if (event.source.type === 'codex_app_server') event.source.adapter_version = '0.3.0';
  fixture.events = [...fixture.events, ...events];
  return sealSyntheticFixture(fixture);
}

function gapWorkload(fixture, eventCount) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agenzer-phase-2.1-bench-'));
  const count = Math.floor(eventCount / 100); // 1% record density
  const write = timed(() => {
    for (let index = 0; index < count; index++) {
      const record = createGapRecord({
        sourceType: 'codex_app_server', sourceContractId: V4,
        sessionId: fixture.events[0].session_id, connectionId: 'phase-2.1-benchmark',
        nativeSessionId: 'phase-2.1-benchmark-thread', collectorEpoch: 'bench-epoch-1',
        reason: 'OVERSIZED_JSONL_RECORD', observedAt: '2026-12-17T00:00:00.000Z',
        observedSequence: index + 1, droppedInputRecordCount: 1, countPrecision: 'EXACT', detector: 'synthetic-benchmark'
      });
      appendGapLedgerRecord(root, record);
    }
  });
  const recover = timed(() => recoverGapLedger(root));
  return { root, gap_count: count, write_ms: write.ms, recovery_ms: recover.ms, recovery_status: recover.value.status };
}

async function sample(eventCount) {
  const memoryBefore = process.memoryUsage();
  const fixture = buildFixture(eventCount);
  const fixtureJson = JSON.stringify(fixture);
  const fixtureBytes = Buffer.byteLength(fixtureJson);
  const classification = timed(() => fixture.events.map(classifyTurnOutcome));
  const replay = timed(() => runTrustAwareReplay(fixture));
  const rawOutputBytes = replay.value.resource_usage?.estimated_output_bytes_before_limit ?? Buffer.byteLength(JSON.stringify(replay.value));
  const projection = timed(() => projectTrustAwareReplay(fixture));
  const serialization = timed(() => JSON.stringify(projection.value.projection));
  const offline = timed(() => runOfflineReplay(fixture));
  const worker = await runFixtureWorker(fixture, { timeoutMs: 2000 });
  const ledger = gapWorkload(fixture, eventCount);
  const memoryAfter = process.memoryUsage();
  const result = replay.value.analysis_results?.[0] || {};
  const projectedResult = projection.value.status === 'COMPLETE'
    ? projection.value.output?.analysis_results?.[0] || {}
    : projection.value.projection.analysis_results?.[0] || {};
  const processUsage = process.resourceUsage();
  fs.rmSync(ledger.root, { recursive: true, force: true });
  return {
    event_count: eventCount,
    gap_density: '1%',
    gap_count: ledger.gap_count,
    timings_ms: {
      classification: classification.ms,
      trust_aware_replay: replay.ms,
      bounded_projection: projection.ms,
      projection_serialization: serialization.ms,
      model_b_evaluation: offline.ms,
      gap_write: ledger.write_ms,
      gap_recovery: ledger.recovery_ms,
      worker_wall_time: worker.metrics?.wall_time_ms ?? null
    },
    bytes: {
      fixture_input: fixtureBytes,
      phase_2_0_style_output_estimate: rawOutputBytes,
      raw_materialized_trust_output: projection.value.projection.resource_usage?.raw_materialized_bytes ?? null,
      bounded_projection_output: projection.value.output_bytes,
      worker_input: worker.input_bytes ?? fixtureBytes,
      worker_output: worker.output_bytes ?? null
    },
    statuses: {
      model_b_truth: result.truth_value || null,
      model_b_status: result.evaluation_status || null,
      evaluation_steps: offline.value.analysis_results?.[0]?.resource_usage?.evaluation_steps ?? null,
      unknown_rate: classification.value.length ? classification.value.filter(row => row.outcome === 'UNKNOWN_TERMINAL').length / classification.value.length : 0,
      baseline_limit_reached: result.evaluation_status === 'LIMIT_REACHED',
      projection_status: projection.value.status,
      projection_reportable_truth: projectedResult.reportable_truth || projectedResult.truth_value || projectedResult.internal_truth || null,
      projection_limit_reached: projection.value.status === 'LIMIT_REACHED',
      worker_status: worker.status,
      worker_model_b_truth: worker.result?.analysis_results?.[0]?.truth_value || null,
      worker_evaluation_status: worker.result?.analysis_results?.[0]?.evaluation_status || null,
      gap_recovery_status: ledger.recovery_status
    },
    peak_rss_bytes: process.platform === 'darwin' ? processUsage.maxRSS * 1024 : processUsage.maxRSS,
    heap_used_before_bytes: memoryBefore.heapUsed,
    heap_used_after_bytes: memoryAfter.heapUsed
  };
}

function aggregate(size, samples) {
  const timedNames = Object.keys(samples[0].timings_ms);
  const byteNames = Object.keys(samples[0].bytes);
  return {
    event_count: size,
    sample_count: samples.length,
    gap_density: '1%',
    median_p95_ms: Object.fromEntries(timedNames.map(name => {
      const values = samples.map(row => row.timings_ms[name]).filter(Number.isFinite);
      return [name, values.length ? { median: median(values), p95: p95(values) } : { median: null, p95: null }];
    })),
    median_bytes: Object.fromEntries(byteNames.map(name => [name, median(samples.map(row => row.bytes[name]).filter(Number.isFinite))])),
    statuses: Object.fromEntries(Object.keys(samples[0].statuses).map(name => [name, [...new Set(samples.map(row => row.statuses[name]))]])),
    peak_rss_bytes_median: median(samples.map(row => row.peak_rss_bytes)),
    heap_used_after_bytes_median: median(samples.map(row => row.heap_used_after_bytes)),
    samples
  };
}

async function runAll() {
  const cases = [];
  for (const size of SIZES) {
    const rows = [];
    for (let i = 0; i < SAMPLES; i++) {
      const child = spawnSync(process.execPath, ['--max-old-space-size=768', __filename, '--sample', String(size)], { cwd: ROOT, encoding: 'utf8', timeout: 180000, maxBuffer: 2 * 1024 * 1024, env: { PATH: process.env.PATH || '', LANG: process.env.LANG || 'C', NODE_NO_WARNINGS: '1' } });
      if (child.error || child.status !== 0) throw new Error(`benchmark sample failed for ${size}: ${child.error?.message || child.stderr || child.status}`);
      rows.push(JSON.parse(child.stdout.trim()));
    }
    cases.push(aggregate(size, rows));
  }
  const report = {
    schema_version: 'phase-2.1-benchmark.v1',
    environment: { node: process.version, platform: process.platform, release: os.release(), arch: process.arch, cpu_count: os.cpus().length },
    workload: { sizes: SIZES, samples_per_size: SAMPLES, gap_density: '1%', fixture: 'fixed synthetic App Server terminal notification status mix; deterministic IDs and timestamps', limits_unchanged: { trust_output_bytes: 8 * 1024 * 1024, worker_input_bytes: 4 * 1024 * 1024, worker_output_bytes: 1 * 1024 * 1024, worker_timeout_ms: 2000, event_count: 10000, depth: 32, old_space_mb: 128 } },
    cases,
    caveats: [
      'Synthetic offline data only; no live App Server, real session, external API, or tool execution.',
      'Gap append uses a temporary sidecar and fsyncs each record and commit; measurements are local filesystem observations, not power-loss tests.',
      'Bounded projection materializes the trust-aware result before interning it; memory use therefore includes the full intermediate result.',
      'Phase 2.0 output estimate and Phase 2.1 projection bytes are distinct formats; comparisons measure size and status, not byte-for-byte equivalence.',
      'Worker output is null when the existing 4 MiB input check rejects before child spawn.',
      'Stage timings overlap and are not additive; budget-rejected samples report LIMIT_REACHED separately from completed sample latency.'
    ]
  };
  fs.mkdirSync(path.dirname(OUTPUT), { recursive: true });
  fs.writeFileSync(OUTPUT, JSON.stringify(report, null, 2) + '\n');
  process.stdout.write(JSON.stringify({ output: OUTPUT, medians: cases.map(row => ({ event_count: row.event_count, time: row.median_p95_ms, bytes: row.median_bytes, statuses: row.statuses, rss: row.peak_rss_bytes_median })) }) + '\n');
}

if (require.main === module) {
  if (process.argv[2] === '--sample') sample(Number(process.argv[3])).then(row => process.stdout.write(JSON.stringify(row) + '\n')).catch(error => { process.stderr.write(error.stack + '\n'); process.exitCode = 1; });
  else runAll().catch(error => { process.stderr.write(error.stack + '\n'); process.exitCode = 1; });
}

module.exports = { buildFixture, sample, aggregate };
