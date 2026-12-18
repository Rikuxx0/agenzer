'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const { performance } = require('node:perf_hooks');
const { mapAppServerMessage } = require('../../../apps/monitor/codex-app-server-protocol');
const { classifyTurnOutcome } = require('../../analysis-core/turn-outcome');
const { validateEvent } = require('../phase-1.5/event-schema');
const { resolveSourceContract, REGISTRY_V4 } = require('../phase-1.5/source-contracts');
const { extractRuntimeFacts } = require('../phase-1.5/fact-adapter');
const { runOfflineReplay } = require('../phase-1.5/replay');
const { assessTrustEvidence } = require('../phase-1.6/trust-assessment');
const { sealSyntheticFixture } = require('../phase-1.6/trust-manifest');
const { runTrustAwareReplay } = require('../phase-1.6/trust-replay');
const { appServerV2CountFixture } = require('../phase-1.8/fixtures');
const { runFixtureWorker } = require('../phase-1.7/supervisor');

const ROOT = path.resolve(__dirname, '../../../');
const OUTPUT = path.join(ROOT, 'artifacts/research-reports/phase-2.0/benchmark-results.json');
const PREOPT_BASELINE = path.join(__dirname, 'baseline-benchmark-before-index.json');
const SIZES = [100, 1000, 10000];
const SAMPLE_COUNT = 5;
const STATUS_MIX = ['completed', 'failed', 'interrupted', 'futureTerminal', 'inProgress', undefined];
const V4_ID = 'codex_app_server/common-event-0.2.0/adapter-0.3.0/contract-1.0.0';

function timed(fn) {
  const start = performance.now();
  const value = fn();
  return { value, ms: Number((performance.now() - start).toFixed(4)) };
}
function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}
function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)];
}
function mapperContext() {
  return { sessionId: '12b6a4d1-4d54-4a01-8d13-2c52083ed1f3', nativeSessionId: 'phase-2.0-benchmark-thread', connectionId: 'phase-2.0-benchmark', captureMode: 'metadata', pendingClientRequests: new Map(), pendingServerRequests: new Map() };
}
function mapEvents(size) {
  const context = mapperContext();
  const events = [];
  for (let index = 0; index < size; index++) {
    const status = STATUS_MIX[index % STATUS_MIX.length];
    const turn = { id: `phase-2.0-turn-${index + 1}`, items: [] };
    if (status !== undefined) turn.status = status;
    const event = mapAppServerMessage({ method: 'turn/completed', params: { threadId: 'phase-2.0-benchmark-thread', turn } }, context, 'server_to_client')[0];
    events.push({ ...event, observation_status: 'MOCK', sequence_number: index + 2 });
  }
  return events;
}
function buildFixture(events) {
  const fixture = appServerV2CountFixture();
  for (const target of fixture.analysis_targets) { target.contract_id = V4_ID; target.source_contract_ids = [V4_ID]; }
  for (const coverage of fixture.coverage_assertions) coverage.source_contract_id = V4_ID;
  for (const event of fixture.events) if (event.source.type === 'codex_app_server') event.source.adapter_version = '0.3.0';
  fixture.events = [...fixture.events, ...events];
  return fixture;
}
function projectEvidence(output) {
  const facts = new Map((output.runtime_facts || []).map(fact => [fact.fact_id, fact]));
  return (output.analysis_results || []).flatMap(result => (result.evidence_refs || []).map(reference => {
    const fact = facts.get(reference.fact_id);
    const evidence = fact?.evidence?.find(item => item.event_id === reference.event_id) || null;
    return { event_id: reference.event_id, fact_id: reference.fact_id, source_contract_id: reference.source_contract_id, event_type: evidence?.event_type || null, collection_sequence_number: evidence?.collection_sequence_number ?? null };
  }));
}
function resourceUsage(output) {
  const result = output.analysis_results?.[0] || {};
  return result.resource_usage || {};
}

async function sample(eventCount) {
  const startMemory = process.memoryUsage();
  const stages = {};
  const mapper = timed(() => mapEvents(eventCount - 1));
  stages.mapper = mapper.ms;
  const mapped = mapper.value;
  const classified = timed(() => mapped.map(event => classifyTurnOutcome(event)));
  stages.consumer_classification = classified.ms;
  const commonRows = [{ ...mapperContextEvent(), ...{ source: { ...mapped[0].source } } }, ...mapped];
  const schema = timed(() => commonRows.forEach((event, index) => validateEvent({ ...event, sequence_number: index + 1 }, index)));
  stages.event_schema_validation = schema.ms;
  const resolution = timed(() => commonRows.map(event => resolveSourceContract(event, REGISTRY_V4.schema_version)));
  stages.source_contract_resolution = resolution.ms;
  const factInput = commonRows.map((event, index) => ({ ...event, sequence_number: index + 1 }));
  const facts = timed(() => extractRuntimeFacts(factInput, { contractRegistryVersion: REGISTRY_V4.schema_version }));
  stages.fact_extraction = facts.ms;
  const fixturePrepared = timed(() => buildFixture(mapped));
  const fixture = fixturePrepared.value;
  const serializedFixture = JSON.stringify(fixture);
  const inputLoading = timed(() => JSON.parse(serializedFixture));
  stages.input_loading = inputLoading.ms;
  const sealing = timed(() => sealSyntheticFixture(inputLoading.value));
  stages.fixture_manifest_sealing = sealing.ms;
  const sealed = sealing.value;
  const trust = timed(() => assessTrustEvidence(sealed, { contractRegistryVersion: REGISTRY_V4.schema_version }));
  stages.trust_assessment = trust.ms;
  const offline = timed(() => runOfflineReplay(sealed, { contractRegistryVersion: REGISTRY_V4.schema_version }));
  stages.rule_evaluation_end_to_end = offline.ms;
  stages.model_b_predicate_evaluation = offline.value.timings_ms?.predicate_evaluation ?? null;
  const evidence = timed(() => projectEvidence(offline.value));
  stages.evidence_projection = evidence.ms;
  const trustReplay = timed(() => runTrustAwareReplay(sealed, { contractRegistryVersion: REGISTRY_V4.schema_version }));
  stages.end_to_end_trust_aware_replay = trustReplay.ms;
  const serialization = timed(() => JSON.stringify(trustReplay.value));
  stages.output_serialization = serialization.ms;
  const worker = await runFixtureWorker(sealed, { timeoutMs: 2000 });
  stages.worker_wall_time = worker.metrics?.wall_time_ms ?? worker.startup_ms ?? null;
  const usage = resourceUsage(offline.value);
  const result = trustReplay.value.analysis_results?.[0] || {};
  const processMetrics = process.resourceUsage();
  const memoryAfter = process.memoryUsage();
  const unknownCount = classified.value.filter(item => item.outcome === 'UNKNOWN_TERMINAL').length;
  return {
    input_event_count: eventCount,
    mapper_event_count: mapped.length,
    stage_ms: stages,
    counters: {
      terminal_events_classified: classified.value.length,
      unknown_terminal_count: unknownCount,
      unknown_rate: classified.value.length ? unknownCount / classified.value.length : 0,
      rules_evaluated: offline.value.analysis_results?.length ?? 0,
      evaluation_steps: usage.evaluation_steps ?? null,
      candidate_bindings: usage.variable_bindings ?? null,
      intermediate_states: usage.active_partial_matches ?? null,
      evidence_references: (offline.value.analysis_results || []).reduce((sum, row) => sum + (row.evidence_refs || []).length, 0),
      projected_evidence_records: evidence.value.length,
      runtime_fact_count: offline.value.runtime_facts?.length ?? null,
      trace_bytes: offline.value.resource_usage?.trace_bytes ?? null,
      estimated_raw_output_bytes_before_cap: trustReplay.value.resource_usage?.estimated_output_bytes_before_limit ?? Buffer.byteLength(serialization.value),
      result_bytes_after_cap: Buffer.byteLength(serialization.value),
      evaluation_status: result.evaluation_status || null,
      truth_value: result.truth_value || null,
      limit_reached_rate: (trustReplay.value.analysis_results || []).length ? trustReplay.value.analysis_results.filter(row => row.evaluation_status === 'LIMIT_REACHED').length / trustReplay.value.analysis_results.length : 0,
      unsupported_event_count: offline.value.unsupported_event_count ?? null,
      source_resolution_supported: resolution.value.filter(item => item.supported).length,
      source_resolution_unsupported: resolution.value.filter(item => !item.supported).length,
      trust_manifest_status: trust.value.manifest_status,
      trust_manifest_bytes: trust.value.resource_usage?.manifest_bytes ?? null,
      trust_manifest_event_records: trust.value.resource_usage?.event_records ?? null,
      event_input_bytes: Buffer.byteLength(serializedFixture),
      worker_status: worker.status,
      worker_input_bytes: worker.input_bytes ?? null,
      worker_startup_ms: worker.startup_ms ?? null,
      worker_peak_rss_bytes: worker.metrics?.peak_rss_bytes ?? null,
      worker_heap_used_after_bytes: worker.metrics?.heap_used_after ?? null
    },
    peak_rss_bytes: process.platform === 'darwin' ? processMetrics.maxRSS * 1024 : processMetrics.maxRSS,
    heap_used_before_bytes: startMemory.heapUsed,
    heap_used_after_bytes: memoryAfter.heapUsed
  };
}

function mapperContextEvent() {
  return {
    schema_version: '0.2.0', event_id: '2f5e0c61-594b-4d18-b171-6f3031bb4b3b', session_id: '12b6a4d1-4d54-4a01-8d13-2c52083ed1f3',
    native_session_id: 'phase-2.0-benchmark-thread', sequence_number: 1, occurred_at: null, observed_at: new Date().toISOString(),
    agent: { type: 'codex', version: null }, source: { type: 'codex_app_server', native_event_id: 'phase-2.0-baseline', adapter_version: '0.3.0' },
    event_type: 'TURN_STATUS_UNKNOWN', correlation: { turn_id: null, tool_call_id: null, item_id: null, parent_event_id: null },
    payload: { native_turn_status: 'unsupported', native_turn_status_state: 'UNSUPPORTED', native_turn_message_state: 'VALID' },
    execution_status: 'UNKNOWN', authorization_status: 'UNKNOWN', observation_status: 'MOCK',
    data_capture: { mode: 'metadata', redacted: false, truncated: false }, metadata: { collector: 'phase-2.0-benchmark', connection_id: 'phase-2.0-benchmark' }
  };
}

function aggregate(eventCount, rows) {
  const stages = Object.keys(rows[0].stage_ms);
  const counters = Object.keys(rows[0].counters);
  return {
    input_event_count: eventCount,
    sample_count: rows.length,
    stage_timing_ms: Object.fromEntries(stages.map(name => {
      const values = rows.map(row => row.stage_ms[name]).filter(Number.isFinite);
      return [name, values.length ? { median: median(values), p95: percentile(values, 0.95) } : { median: null, p95: null }];
    })),
    metric_medians: Object.fromEntries(counters.map(name => {
      const values = rows.map(row => row.counters[name]).filter(Number.isFinite);
      return [name, values.length ? median(values) : [...new Set(rows.map(row => row.counters[name]))]];
    })),
    evaluation_statuses: [...new Set(rows.map(row => row.counters.evaluation_status))],
    truth_values: [...new Set(rows.map(row => row.counters.truth_value))],
    worker_statuses: [...new Set(rows.map(row => row.counters.worker_status))],
    peak_rss_bytes_median: median(rows.map(row => row.peak_rss_bytes)),
    heap_used_after_bytes_median: median(rows.map(row => row.heap_used_after_bytes)),
    raw_samples: rows
  };
}

function runAll() {
  const cases = [];
  for (const size of SIZES) {
    const warmup = spawnSync(process.execPath, [__filename, '--sample', String(Math.min(size, 25))], { cwd: ROOT, encoding: 'utf8', timeout: 60000, maxBuffer: 8 * 1024 * 1024 });
    if (warmup.status !== 0) throw new Error(`warmup failed: ${warmup.stderr}`);
    const rows = [];
    for (let sampleIndex = 0; sampleIndex < SAMPLE_COUNT; sampleIndex++) {
      const child = spawnSync(process.execPath, ['--max-old-space-size=768', __filename, '--sample', String(size)], { cwd: ROOT, encoding: 'utf8', timeout: 180000, maxBuffer: 20 * 1024 * 1024, env: { PATH: process.env.PATH || '', LANG: process.env.LANG || 'C', NODE_NO_WARNINGS: '1' } });
      if (child.error || child.status !== 0) throw new Error(`sample failed at ${size}: ${child.error?.message || child.stderr || child.status}`);
      rows.push(JSON.parse(child.stdout.trim()));
    }
    cases.push(aggregate(size, rows));
  }
  const baseline = JSON.parse(fs.readFileSync(PREOPT_BASELINE, 'utf8'));
  const optimizationComparison = cases.map(after => {
    const before = baseline.cases.find(row => row.input_event_count === after.input_event_count);
    const delta = (oldValue, newValue) => Number.isFinite(oldValue) && Number.isFinite(newValue) && oldValue > 0 ? Number(((oldValue - newValue) / oldValue * 100).toFixed(2)) : null;
    return {
      input_event_count: after.input_event_count,
      baseline_trust_assessment_median_ms: before?.trust_assessment_median_ms ?? null,
      indexed_trust_assessment_median_ms: after.stage_timing_ms.trust_assessment.median,
      trust_assessment_reduction_percent: delta(before?.trust_assessment_median_ms, after.stage_timing_ms.trust_assessment.median),
      baseline_end_to_end_median_ms: before?.end_to_end_replay_median_ms ?? null,
      indexed_end_to_end_median_ms: after.stage_timing_ms.end_to_end_trust_aware_replay.median,
      end_to_end_reduction_percent: delta(before?.end_to_end_replay_median_ms, after.stage_timing_ms.end_to_end_trust_aware_replay.median),
      baseline_evaluation_status: before?.metric_medians.evaluation_status ?? null,
      indexed_evaluation_status: after.metric_medians.evaluation_status,
      baseline_truth_value: before?.metric_medians.truth_value ?? null,
      indexed_truth_value: after.metric_medians.truth_value
    };
  });
  return {
    schema_version: 'phase-2.0-benchmark.v1',
    protocol: { binary_versions: ['0.177.3', '0.177.4'], protocol_schema_digest: '7d548facf0f8d2b5b8412d0d149c9db22fe16812f67caa40ed7cf21cc3506884', adapter_version: '0.3.0', source_contract_registry: REGISTRY_V4.schema_version },
    workload: { sizes: SIZES, samples_per_size: SAMPLE_COUNT, events: 'one synthetic ToolStarted baseline plus N-1 synthetic turn/completed records', status_mix: 'completed, failed, interrupted, futureTerminal, inProgress, missing (equal round-robin)', model_b_rule: 'single synthetic per-turn distinct-operation count target; deterministic fixtures only', worker: 'Phase 1.7 worker with existing 4 MiB input, 10,000-event, 2-second and 1 MiB output limits' },
    environment: { node: process.version, platform: process.platform, arch: process.arch, cpu_count: os.availableParallelism?.() || os.cpus().length },
    optimization: { id: 'TRUST_EVENT_RECORD_INDEX_V1', semantics: 'Replaced repeated linear expected-record lookup by event-id and content-digest maps; no evaluator, truth, evidence, identity, trust, or budget semantics changed.', baseline_file: 'packages/rule-eval-lab/phase-2.0/baseline-benchmark-before-index.json', comparison: optimizationComparison },
    counters_not_exposed_by_evaluator: ['join_attempts', 'predicate_evaluation_count', 'distinct_candidate_operation_count separate from variable_bindings'],
    cases,
    caveats: [
      'Runs are separate child processes with synthetic data; no live App Server, session, external API, or tool execution.',
      'Stage timings overlap with end-to-end replay and are not additive.',
      'At 10,000 total events the worker may reject input before spawn at its unchanged 4 MiB limit; this is reported as an input boundary, not a worker execution timing.',
      'Peak RSS and heap are process high-water/point-in-time measurements; trust output byte estimate is recorded before withholding.',
      'A LIMIT_REACHED result is incomplete and is never counted as completed Model B evaluation.'
    ]
  };
}

async function main() {
  if (process.argv[2] === '--sample') {
    const size = Number(process.argv[3]);
    if (![...SIZES, 25].includes(size)) process.exit(2);
    process.stdout.write(`${JSON.stringify(await sample(size))}\n`);
    return;
  }
  const result = runAll();
  fs.mkdirSync(path.dirname(OUTPUT), { recursive: true });
  fs.writeFileSync(OUTPUT, `${JSON.stringify(result, null, 2)}\n`);
  process.stdout.write(`${OUTPUT}\n`);
}

if (require.main === module) main().catch(error => { process.stderr.write(`${error.stack || error}\n`); process.exitCode = 1; });

module.exports = { SIZES, SAMPLE_COUNT, mapEvents, buildFixture, projectEvidence, sample, aggregate, runAll };
