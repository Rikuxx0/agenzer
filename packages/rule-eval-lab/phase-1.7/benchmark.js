'use strict';

const { spawnSync } = require('node:child_process');
const { performance } = require('node:perf_hooks');
const { buildBenchmarkFixture } = require('../phase-1.5/fixtures');
const { validateFixtureEnvelope } = require('../phase-1.5/event-schema');
const { resolveSourceContract, getContractById } = require('../phase-1.5/source-contracts');
const { extractRuntimeFacts } = require('../phase-1.5/fact-adapter');
const { sealSyntheticFixture } = require('../phase-1.6/trust-manifest');
const { verifyEventRecords, coverageAssessment } = require('../phase-1.6/trust-assessment');
const { runTrustAwareReplay } = require('../phase-1.6/trust-replay');
const { buildTrustFixtures } = require('../phase-1.6/trust-fixtures');
const { runFixtureWorker } = require('./supervisor');

const SIZES = [100, 1000, 10000];
const SAMPLES = 20;
const monotonic = fn => {
  const start = performance.now();
  const value = fn();
  return { value, ms: Number((performance.now() - start).toFixed(4)) };
};
function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)];
}
function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function measureSample(size) {
  const cpuStart = process.resourceUsage();
  const loading = monotonic(() => buildBenchmarkFixture(size));
  const fixture = loading.value;
  const validation = monotonic(() => validateFixtureEnvelope(fixture));
  const sourceResolution = monotonic(() => fixture.events.map(event => resolveSourceContract(event)));
  const sealed = sealSyntheticFixture(fixture);
  const integrity = monotonic(() => verifyEventRecords(sealed, sealed.trust_manifest.event_records));
  const contractById = new Map();
  const coverage = monotonic(() => (fixture.coverage_assertions || []).map(assertion => {
    let contract = contractById.get(assertion.source_contract_id);
    if (!contract) { contract = getContractById(assertion.source_contract_id); contractById.set(assertion.source_contract_id, contract); }
    const policy = fixture.policies[0] || null;
    const record = sealed.trust_manifest.coverage_records.find(item => item.assertion_id === assertion.assertion_id);
    return coverageAssessment(assertion, sealed, record, policy, contract, 'SYNTHETIC_ASSUMED', sealed.trust_manifest.source_availability);
  }));
  const extraction = monotonic(() => extractRuntimeFacts(fixture.events));
  const fullRun = runTrustAwareReplay(sealed);
  const outputText = JSON.stringify(fullRun);
  const elapsed = fullRun.timings_ms.end_to_end_trust_aware;
  const summary = {
    event_count: size,
    timings_ms: {
      input_loading: loading.ms,
      event_validation: validation.ms,
      source_contract_resolution: sourceResolution.ms,
      integrity_verification: integrity.ms,
      coverage_validation: coverage.ms,
      fact_extraction: extraction.ms,
      model_b_evaluation: fullRun.timings_ms.predicate_evaluation || 0,
      model_input_projection: fullRun.timings_ms.model_input_projection || 0,
      result_projection: fullRun.timings_ms.result_projection || 0,
      end_to_end: elapsed
    },
    memory: { heap_used_bytes: process.memoryUsage().heapUsed, rss_bytes: process.memoryUsage().rss, peak_rss_bytes: process.resourceUsage().maxRSS * 1024 },
    cpu: { user_ms: Number(((process.resourceUsage().userCPUTime - cpuStart.userCPUTime) / 1000).toFixed(3)), system_ms: Number(((process.resourceUsage().systemCPUTime - cpuStart.systemCPUTime) / 1000).toFixed(3)) },
    output_bytes: Buffer.byteLength(outputText),
    fact_count: fullRun.runtime_facts.length,
    evaluation_steps: fullRun.analysis_results.reduce((sum, row) => sum + (row.resource_usage?.evaluation_steps || 0), 0),
    limit_reached: fullRun.analysis_results.filter(row => row.evaluation_status === 'LIMIT_REACHED').length,
    unknown_results: fullRun.analysis_results.filter(row => row.truth_value === 'UNKNOWN').length,
    event_integrity_status: fullRun.trust_assessment.event_integrity_status,
    coverage_status: fullRun.trust_assessment.coverage_verification_status,
    model_output_limited: fullRun.resource_usage?.output_limited === true
  };
  return summary;
}

async function workerCosts() {
  const fixture = buildTrustFixtures().find(row => row.fixture_id === 'trusted-synthetic-source');
  const rows = [];
  for (let index = 0; index < SAMPLES; index++) {
    const start = performance.now();
    const output = await runFixtureWorker(fixture);
    rows.push({ total_ms: performance.now() - start, child_wall_ms: output.metrics?.wall_time_ms || 0, startup_ms: output.startup_ms, termination_ms: output.termination_ms, cpu_user_ms: output.metrics?.cpu_user_ms || 0, peak_rss_bytes: output.metrics?.peak_rss_bytes || 0, heap_used_bytes: output.metrics?.heap_used_after || 0, output_bytes: output.output_bytes || 0, status: output.status });
  }
  return {
    samples: rows.length,
    status_counts: Object.fromEntries([...new Set(rows.map(row => row.status))].map(status => [status, rows.filter(row => row.status === status).length])),
    median_parent_total_ms: Number(median(rows.map(row => row.total_ms)).toFixed(3)),
    median_child_wall_ms: Number(median(rows.map(row => row.child_wall_ms)).toFixed(3)),
    median_worker_startup_ms: Number(median(rows.map(row => row.startup_ms || 0)).toFixed(3)),
    median_worker_termination_ms: Number(median(rows.map(row => row.termination_ms || 0)).toFixed(3)),
    median_parent_overhead_ms: Number(median(rows.map(row => Math.max(0, row.total_ms - row.child_wall_ms))).toFixed(3)),
    median_peak_rss_bytes: median(rows.map(row => row.peak_rss_bytes)),
    median_heap_used_bytes: median(rows.map(row => row.heap_used_bytes)),
    median_output_bytes: median(rows.map(row => row.output_bytes))
  };
}

async function main() {
  const mode = process.argv[2];
  if (mode === '--worker-costs') {
    process.stdout.write(`${JSON.stringify(await workerCosts())}\n`);
    return;
  }
  if (mode === '--sample') {
    const size = Number(process.argv[3]);
    if (!SIZES.includes(size)) process.exit(2);
    const rows = [];
    measureSample(Math.min(size, 100)); // warm-up
    for (let index = 0; index < SAMPLES; index++) rows.push(measureSample(size));
    process.stdout.write(`${JSON.stringify({ size, samples: rows })}\n`);
    return;
  }
  const cases = [];
  for (const size of SIZES) {
    const child = spawnSync(process.execPath, ['--max-old-space-size=768', __filename, '--sample', String(size)], { encoding: 'utf8', timeout: 120000, maxBuffer: 4 * 1024 * 1024, env: { PATH: process.env.PATH || '', LANG: process.env.LANG || 'C', NODE_NO_WARNINGS: '1' } });
    if (child.error || child.status !== 0) throw new Error(`benchmark sample failed for ${size}: ${child.error?.message || child.stderr || child.status}`);
    const input = JSON.parse(child.stdout.trim());
    const rows = input.samples;
    const keys = Object.keys(rows[0].timings_ms);
    const aggregated = {};
    for (const key of keys) aggregated[key] = { median_ms: Number(median(rows.map(row => row.timings_ms[key])).toFixed(4)), p95_ms: Number(percentile(rows.map(row => row.timings_ms[key]), 0.95).toFixed(4)) };
    cases.push({
      event_count: size, sample_count: rows.length, warmup_count: 1,
      stage_timings_ms: aggregated,
      median_peak_rss_bytes: median(rows.map(row => row.memory.peak_rss_bytes)),
      median_heap_used_bytes: median(rows.map(row => row.memory.heap_used_bytes)),
      median_cpu_user_ms: median(rows.map(row => row.cpu.user_ms)),
      median_cpu_system_ms: median(rows.map(row => row.cpu.system_ms)),
      median_output_bytes: median(rows.map(row => row.output_bytes)),
      median_evaluation_steps: median(rows.map(row => row.evaluation_steps)),
      limit_reached_rate: Number((rows.reduce((sum, row) => sum + row.limit_reached, 0) / rows.length).toFixed(3)),
      unknown_result_rate: Number((rows.reduce((sum, row) => sum + row.unknown_results, 0) / rows.length).toFixed(3)),
      output_limited_rate: Number((rows.filter(row => row.model_output_limited).length / rows.length).toFixed(3)),
      verification_statuses: [...new Set(rows.map(row => `${row.event_integrity_status}/${row.coverage_status}`))]
    });
  }
  const result = {
    schema_version: 'phase-1.7-performance-benchmark.v1',
    environment: { node: process.version, platform: process.platform, arch: process.arch, os_release: require('node:os').release(), cpu_count: require('node:os').availableParallelism?.() || require('node:os').cpus().length },
    protocol: { samples_per_size: SAMPLES, warmup_per_child: 1, execution_order: SIZES, input_kind: 'researcher-generated synthetic MOCK events; no store/API reads' },
    cases,
    worker_process_cost: await workerCosts(),
    caveats: ['Peak RSS and CPU are measured in fresh child processes per input size; the worker-only samples separately include process startup and termination.', 'Stage timings are local Node.js wall-clock readings; they are workload and machine specific.', 'The Model B stage and result projection timings are the instrumented runTrustAwareReplay timings; other phases are separately timed around the same canonical functions.']
  };
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}

if (require.main === module) main().catch(error => { process.stderr.write(`${error.stack || error}\n`); process.exitCode = 1; });
module.exports = { measureSample, percentile, median };
