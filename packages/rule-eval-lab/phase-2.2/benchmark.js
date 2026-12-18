'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const { performance } = require('node:perf_hooks');
const { Writable } = require('node:stream');
const { buildFixture } = require('../phase-2.1/benchmark');
const { createTrustAwareOutput } = require('../phase-1.6/trust-replay');
const { projectTrustAwareReplay, reconstructProjection } = require('../phase-2.1/bounded-trust-projection');
const { encodeCompactProjection, decodeCompactProjection, streamCompactProjection } = require('./compact-projection');
const { runFixtureWorker } = require('../phase-1.7/supervisor');
const { createGapRecord, appendGapLedgerRecord, recoverGapLedger } = require('../phase-2.1/gap-ledger');
const { correlateLedger } = require('./window-correlation');

const ROOT = path.resolve(__dirname, '../../../');
const OUTPUT = path.join(ROOT, 'artifacts/research-reports/phase-2.2/benchmark-results.json');
const SIZES = [100, 1000, 10000];
const SAMPLE_COUNT = 5;
const V4 = 'codex_app_server/common-event-0.2.0/adapter-0.3.0/contract-1.0.0';

function timed(fn) {
  const start = performance.now();
  const value = fn();
  return { value, ms: Number((performance.now() - start).toFixed(4)) };
}
function median(values) { const list = [...values].sort((a, b) => a - b); return list[Math.floor(list.length / 2)] ?? null; }
function p95(values) { const list = [...values].sort((a, b) => a - b); return list[Math.max(0, Math.ceil(list.length * 0.95) - 1)] ?? null; }
function timingSummary(values) { return { median: median(values), p95: p95(values) }; }
function bytes(value) { return Buffer.byteLength(JSON.stringify(value)); }
function withoutTimings(value) {
  const copy = structuredClone(value);
  delete copy.timings_ms;
  delete copy.resource_usage?.estimated_output_bytes_before_limit;
  return copy;
}

function profileFields(root) {
  const keyCounts = new Map(), stringCounts = new Map(), shapeCounts = new Map();
  let primitiveJsonBytes = 0, keyJsonBytes = 0, containers = 0, edges = 0;
  const stack = [root];
  while (stack.length) {
    const value = stack.pop();
    if (typeof value === 'string') {
      const encoded = JSON.stringify(value), count = stringCounts.get(value) || { count: 0, bytes_each: Buffer.byteLength(encoded) };
      count.count++;
      stringCounts.set(value, count);
      primitiveJsonBytes += Buffer.byteLength(encoded);
    } else if (value === null || typeof value === 'number' || typeof value === 'boolean') primitiveJsonBytes += Buffer.byteLength(JSON.stringify(value));
    else if (Array.isArray(value)) {
      containers++;
      edges += value.length;
      for (const item of value) stack.push(item === undefined ? null : item);
    } else if (value && typeof value === 'object') {
      containers++;
      const keys = Object.keys(value).filter(key => value[key] !== undefined).sort();
      const shape = keys.join('\0');
      shapeCounts.set(shape, (shapeCounts.get(shape) || 0) + 1);
      edges += keys.length;
      for (const key of keys) {
        const encodedKey = JSON.stringify(key);
        const item = keyCounts.get(key) || { count: 0, bytes_each: Buffer.byteLength(encodedKey) + 1 };
        item.count++;
        keyCounts.set(key, item);
        keyJsonBytes += Buffer.byteLength(encodedKey) + 1;
        stack.push(value[key]);
      }
    }
  }
  const uniqueStringBytes = [...stringCounts.entries()].reduce((sum, [value]) => sum + Buffer.byteLength(JSON.stringify(value)), 0);
  const repeatedStringBytes = [...stringCounts.values()].filter(item => item.count > 1).reduce((sum, item) => sum + item.count * item.bytes_each, 0);
  const uniqueKeyBytes = [...keyCounts.entries()].reduce((sum, [key]) => sum + Buffer.byteLength(JSON.stringify(key)), 0);
  const repeatedKeyBytes = [...keyCounts.values()].filter(item => item.count > 1).reduce((sum, item) => sum + item.count * item.bytes_each, 0);
  const top = [
    ...[...keyCounts.entries()].filter(([, item]) => item.count > 1).map(([value, item]) => ({ kind: 'repeated_object_key', value, occurrences: item.count, repeated_json_bytes: item.count * item.bytes_each, unique_bytes: item.bytes_each - 1 })),
    ...[...stringCounts.entries()].filter(([, item]) => item.count > 1).map(([value, item]) => ({ kind: 'repeated_string_value', value: value.length > 120 ? value.slice(0, 117) + '...' : value, occurrences: item.count, repeated_json_bytes: item.count * item.bytes_each, unique_bytes: item.bytes_each }))
  ].sort((a, b) => (b.repeated_json_bytes - b.unique_bytes) - (a.repeated_json_bytes - a.unique_bytes)).slice(0, 20);
  const componentBytes = Object.fromEntries(Object.entries(root).map(([key, value]) => [key, bytes(value)]));
  const evidenceReferences = new Map();
  const refStack = [root];
  while (refStack.length) {
    const value = refStack.pop();
    if (Array.isArray(value)) { for (const item of value) refStack.push(item); continue; }
    if (!value || typeof value !== 'object') continue;
    for (const [key, member] of Object.entries(value)) {
      if (Array.isArray(member) && /evidence.*ref|ref.*evidence/i.test(key)) evidenceReferences.set(key, (evidenceReferences.get(key) || 0) + member.length);
      refStack.push(member);
    }
  }
  return {
    record_count: { runtime_facts: root.runtime_facts?.length || 0, trust_event_assessments: root.trust_assessment?.event_assessments?.length || 0, coverage_assertions: root.trust_assessment?.coverage_assessments?.length || 0, analysis_results: root.analysis_results?.length || 0 },
    object_shape_count: shapeCounts.size,
    repeated_object_shape_count: [...shapeCounts.values()].filter(count => count > 1).length,
    containers,
    edges,
    evidence_reference_counts: { by_field: Object.fromEntries([...evidenceReferences.entries()].sort(([a], [b]) => a.localeCompare(b))), total: [...evidenceReferences.values()].reduce((sum, count) => sum + count, 0) },
    serialized_field_bytes: componentBytes,
    aggregate: { primitive_json_bytes: primitiveJsonBytes, object_key_and_colon_bytes: keyJsonBytes, repeated_string_value_bytes: repeatedStringBytes, unique_string_dictionary_cost_upper_bound: uniqueStringBytes, repeated_object_key_bytes: repeatedKeyBytes, unique_object_key_bytes: uniqueKeyBytes, punctuation_and_format_bytes: Math.max(0, bytes(root) - primitiveJsonBytes - keyJsonBytes) },
    top_20_redundancies: top
  };
}

class CountingSink extends Writable {
  constructor() { super({ decodeStrings: true }); this.byteCount = 0; }
  _write(chunk, _encoding, callback) { this.byteCount += chunk.length; callback(); }
}

function buildGapSample(fixture, eventCount, gapCount) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agenzer-p22-gap-bench-'));
  const assertion = structuredClone(fixture.coverage_assertions[0]);
  const sessionId = assertion.scope.session_id.value;
  const connection = assertion.scope.connection_id?.known === false ? null : JSON.parse(assertion.scope.connection_id?.value || 'null');
  const thread = assertion.scope.thread_id?.known === false ? null : JSON.parse(assertion.scope.thread_id?.value || 'null');
  const sourceType = assertion.scope.source_type;
  const epochs = Math.max(1, Math.min(5, Math.ceil(gapCount / 20)));
  const records = [];
  const appendMs = [], commitFsyncMs = [], fileFsyncMs = [], directoryFsyncMs = [];
  const recordSizes = [];
  let duplicates = 0;
  try {
    assertion.collector_epochs = Array.from({ length: epochs }, (_, index) => `bench-epoch-${index}`);
    delete assertion.observation_window;
    for (let index = 0; index < gapCount; index++) {
      const record = createGapRecord({ sourceType, sourceContractId: assertion.source_contract_id, sessionId, connectionId: connection?.connection_id || null, nativeSessionId: thread?.native_thread_id || null, collectorEpoch: `bench-epoch-${index % epochs}`, reason: 'OVERSIZED_JSONL_RECORD', observedAt: '2026-12-17T00:00:00.000Z', observedSequence: index + 1, droppedInputRecordCount: 1, countPrecision: 'EXACT', detector: `phase-2.2-benchmark-${String(index).padStart(4, '0')}` });
      records.push(record);
      const start = performance.now();
      let commitStart = null;
      const io = {
        fsyncSync(fd) {
          const syncStart = performance.now();
          const isDirectory = fs.fstatSync(fd).isDirectory();
          const result = fs.fsyncSync(fd);
          const elapsed = performance.now() - syncStart;
          (isDirectory ? directoryFsyncMs : fileFsyncMs).push(elapsed);
          if (commitStart !== null && !isDirectory) { commitFsyncMs.push(elapsed); commitStart = null; }
          return result;
        }
      };
      appendGapLedgerRecord(root, record, { io, onStage(stage) { if (stage === 'COMMIT_FSYNC_STARTED') commitStart = performance.now(); } });
      appendMs.push(performance.now() - start);
      recordSizes.push(Buffer.byteLength(JSON.stringify(record)));
    }
    duplicates = Math.floor(gapCount / 10);
    for (let index = 0; index < duplicates; index++) appendGapLedgerRecord(root, records[index]);
    const recoveryMeasure = timed(() => recoverGapLedger(root));
    const correlationMeasure = timed(() => correlateLedger(recoveryMeasure.value, [assertion]));
    const filename = path.join(root, 'collection-gaps.jsonl');
    const ledgerBytes = fs.statSync(filename).size;
    const childScript = "const r=require(process.argv[1]).recoverGapLedger(process.argv[2]);process.stdout.write(JSON.stringify({status:r.status,records:r.records.length,gaps:r.gaps.length}));";
    const restartStart = performance.now();
    const restart = spawnSync(process.execPath, ['-e', childScript, path.resolve(__dirname, '../phase-2.1/gap-ledger.js'), root], { encoding: 'utf8', timeout: 5000, env: { PATH: process.env.PATH || '', LANG: 'C', TMPDIR: os.tmpdir(), NODE_NO_WARNINGS: '1' } });
    if (restart.error || restart.status !== 0) throw new Error('fresh-process gap ledger recovery failed');
    const restartMs = performance.now() - restartStart;
    fs.appendFileSync(filename, '{"record_type":"torn-tail"');
    const corruptMeasure = timed(() => recoverGapLedger(root));
    return {
      event_count: eventCount,
      gap_count: gapCount,
      record_size_mean_bytes: recordSizes.length ? recordSizes.reduce((sum, n) => sum + n, 0) / recordSizes.length : 0,
      duplicate_rate: gapCount ? duplicates / (gapCount + duplicates) : 0,
      corrupt_tail_bytes: Buffer.byteLength('{"record_type":"torn-tail"'),
      epoch_count: epochs,
      metrics_ms: { append: appendMs, commit_fsync: commitFsyncMs, file_fsync: fileFsyncMs, directory_fsync: directoryFsyncMs, recovery_scan: recoveryMeasure.ms, duplicate_detection_included_in_recovery: recoveryMeasure.ms, gap_to_coverage: correlationMeasure.ms, fresh_process_recovery: restartMs, corrupt_tail_recovery: corruptMeasure.ms },
      ledger_bytes: ledgerBytes,
      recovered_unique_records: recoveryMeasure.value.records.length,
      deduplicated_records: recoveryMeasure.value.duplicate_records_deduplicated,
      rejected_records_after_corrupt_tail: corruptMeasure.value.status === 'INVALID' ? 1 : 0,
      recovery_status: recoveryMeasure.value.status,
      corrupt_tail_status: corruptMeasure.value.status,
      correlation_status: correlationMeasure.value.status,
      fresh_process_result: JSON.parse(restart.stdout)
    };
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}

async function sample(eventCount) {
  const fixture = buildFixture(eventCount);
  const memoryBefore = process.memoryUsage();
  const rawRun = timed(() => createTrustAwareOutput(fixture));
  const raw = rawRun.value.output;
  const rawBytes = bytes(raw);
  const cappedReplay = { status: rawBytes > 8 * 1024 * 1024 ? 'LIMIT_REACHED' : 'WITHIN_OUTPUT_LIMIT', estimated_bytes: rawBytes, basis: 'unbounded trust output byte count compared to unchanged 8 MiB cap' };

  const compactEncode = timed(() => encodeCompactProjection(raw));
  let compactDecode = { status: 'NOT_EXECUTED', ms: null, semantically_equal: null, expanded_bytes: null };
  if (compactEncode.value.status === 'COMPLETE') {
    const decode = timed(() => decodeCompactProjection(compactEncode.value.bytes));
    compactDecode = { status: 'COMPLETE', ms: decode.ms, semantically_equal: require('node:util').isDeepStrictEqual(withoutTimings(decode.value.value), withoutTimings(raw)), expanded_bytes: decode.value.resource_usage.reconstructed_json_bytes };
  }
  const sink = new CountingSink();
  const streamStart = performance.now();
  const incremental = await streamCompactProjection(raw, sink);
  const streamMs = Number((performance.now() - streamStart).toFixed(4));

  const dagRun = timed(() => projectTrustAwareReplay(fixture));
  let dagReconstruction = { ms: null, semantically_equal: null };
  if (dagRun.value.status === 'COMPLETE') {
    const reconstruct = timed(() => reconstructProjection(dagRun.value.projection));
    dagReconstruction = { ms: reconstruct.ms, semantically_equal: require('node:util').isDeepStrictEqual(withoutTimings(reconstruct.value), withoutTimings(raw)) };
  }
  const workerStart = performance.now();
  const workerRun = await runFixtureWorker(fixture, { timeoutMs: 2000 });
  const workerParentWallMs = Number((performance.now() - workerStart).toFixed(4));
  const gapResult = buildGapSample(fixture, eventCount, Math.max(1, Math.floor(eventCount / 100)));
  const memoryAfter = process.memoryUsage();
  const usage = process.resourceUsage();

  return {
    event_count: eventCount,
    raw: { bytes: rawBytes, status: rawBytes <= 8 * 1024 * 1024 ? 'WITHIN_TRUST_OUTPUT_CAP' : 'OVER_TRUST_OUTPUT_CAP', materialization_ms: rawRun.ms, capped_replay_status: cappedReplay.status, capped_replay_estimated_bytes: cappedReplay.estimated_bytes },
    phase_2_1_dag: { status: dagRun.value.status, bytes: dagRun.value.output_bytes, encoding_ms: dagRun.ms, reconstructed_semantics_match: dagReconstruction.semantically_equal, decode_ms: dagReconstruction.ms, object_nodes: dagRun.value.projection.resource_usage?.object_nodes || null, object_references: dagRun.value.projection.resource_usage?.object_references || null },
    compact_buffered: { status: compactEncode.value.status, bytes: compactEncode.value.output_bytes ?? null, candidate_bytes: compactEncode.value.projection?.estimated_candidate_bytes ?? compactEncode.value.output_bytes ?? null, encoding_ms: compactEncode.ms, decode_status: compactDecode.status, decode_ms: compactDecode.ms, expanded_bytes: compactDecode.expanded_bytes, reconstructed_semantics_match: compactDecode.semantically_equal, dictionary_entries: compactEncode.value.projection?.resource_usage ? compactEncode.value.projection.resource_usage.key_dictionary_entries + compactEncode.value.projection.resource_usage.string_dictionary_entries : compactEncode.value.dictionary_entries || null },
    compact_streamed: { status: incremental.status, bytes_written: sink.byteCount, candidate_bytes: incremental.projection?.estimated_candidate_bytes ?? incremental.output_bytes ?? null, encoding_ms: streamMs, error_code: incremental.error_code || null },
    worker: { status: workerRun.status, input_bytes: workerRun.input_bytes || null, output_bytes: workerRun.output_bytes || null, exit_status: workerRun.exit_status, termination_reason: workerRun.termination_reason || workerRun.metrics?.termination_reason || null, parent_wall_time_ms: workerParentWallMs, worker_wall_time_ms: workerRun.metrics?.wall_time_ms || null, evaluation_wall_time_ms: workerRun.metrics?.evaluation_wall_time_ms || null, cpu_user_ms: workerRun.metrics?.cpu_user_ms ?? null, cpu_system_ms: workerRun.metrics?.cpu_system_ms ?? null, peak_rss_bytes_child: workerRun.metrics?.peak_rss_bytes || null, heap_before_bytes_child: workerRun.metrics?.heap_used_before || null, heap_after_bytes_child: workerRun.metrics?.heap_used_after || null, result_truth_value: workerRun.result?.analysis_results?.[0]?.truth_value || null, result_evaluation_status: workerRun.result?.analysis_results?.[0]?.evaluation_status || null },
    gap_recovery: gapResult,
    memory: { heap_used_before: memoryBefore.heapUsed, heap_used_after: memoryAfter.heapUsed, peak_rss_bytes_process: process.platform === 'darwin' ? usage.maxRSS * 1024 : usage.maxRSS, user_cpu_ms: usage.userCPUTime / 1000, system_cpu_ms: usage.systemCPUTime / 1000 },
    field_profile: eventCount === 10000 ? profileFields(raw) : null
  };
}

function summarizeMetric(rows, accessor) {
  const values = rows.map(accessor).filter(Number.isFinite);
  return values.length ? timingSummary(values) : { median: null, p95: null };
}

function aggregate(eventCount, rows) {
  const summary = { event_count: eventCount, sample_count: rows.length, samples: rows };
  const completeBytes = (name, field = 'bytes') => rows.map(row => row[name].status === 'COMPLETE' ? row[name][field] : NaN).filter(Number.isFinite);
  const outputSummary = values => ({ median: median(values), p95: p95(values) });
  summary.raw = { status_values: [...new Set(rows.map(row => row.raw.status))], bytes: outputSummary(rows.map(row => row.raw.bytes)), materialization_ms: summarizeMetric(rows, row => row.raw.materialization_ms) };
  summary.phase_2_1_dag = { status_values: [...new Set(rows.map(row => row.phase_2_1_dag.status))], complete_bytes: outputSummary(completeBytes('phase_2_1_dag')), complete_samples: completeBytes('phase_2_1_dag').length };
  summary.compact_buffered = { status_values: [...new Set(rows.map(row => row.compact_buffered.status))], complete_bytes: outputSummary(completeBytes('compact_buffered')), candidate_bytes: outputSummary(rows.map(row => row.compact_buffered.candidate_bytes).filter(Number.isFinite)), complete_samples: completeBytes('compact_buffered').length };
  summary.compact_streamed = { status_values: [...new Set(rows.map(row => row.compact_streamed.status))], complete_bytes: outputSummary(completeBytes('compact_streamed', 'bytes_written')), candidate_bytes: outputSummary(rows.map(row => row.compact_streamed.candidate_bytes).filter(Number.isFinite)), complete_samples: completeBytes('compact_streamed', 'bytes_written').length };
  summary.worker = { status_values: [...new Set(rows.map(row => row.worker.status))], input_bytes: outputSummary(rows.map(row => row.worker.input_bytes).filter(Number.isFinite)), output_bytes: outputSummary(rows.map(row => row.worker.output_bytes).filter(Number.isFinite)) };
  summary.timings_ms = {
    raw_materialization: summarizeMetric(rows, row => row.raw.materialization_ms),
    dag_encoding: summarizeMetric(rows, row => row.phase_2_1_dag.encoding_ms),
    dag_reconstruction: summarizeMetric(rows, row => row.phase_2_1_dag.decode_ms),
    compact_buffered_encode: summarizeMetric(rows, row => row.compact_buffered.encoding_ms),
    compact_decode: summarizeMetric(rows, row => row.compact_buffered.decode_ms),
    compact_incremental_serialize: summarizeMetric(rows, row => row.compact_streamed.encoding_ms),
    worker_wall: summarizeMetric(rows, row => row.worker.worker_wall_time_ms),
    worker_parent_wall: summarizeMetric(rows, row => row.worker.parent_wall_time_ms),
    worker_evaluation_wall: summarizeMetric(rows, row => row.worker.evaluation_wall_time_ms),
    worker_cpu_user: summarizeMetric(rows, row => row.worker.cpu_user_ms),
    worker_cpu_system: summarizeMetric(rows, row => row.worker.cpu_system_ms),
    gap_append: timingSummary(rows.flatMap(row => row.gap_recovery.metrics_ms.append)),
    gap_commit_fsync: timingSummary(rows.flatMap(row => row.gap_recovery.metrics_ms.commit_fsync)),
    gap_record_fsync: timingSummary(rows.flatMap(row => row.gap_recovery.metrics_ms.file_fsync)),
    gap_directory_fsync: timingSummary(rows.flatMap(row => row.gap_recovery.metrics_ms.directory_fsync)),
    gap_recovery_scan: summarizeMetric(rows, row => row.gap_recovery.metrics_ms.recovery_scan),
    gap_duplicate_detection_scan: summarizeMetric(rows, row => row.gap_recovery.metrics_ms.duplicate_detection_included_in_recovery),
    gap_to_coverage: timingSummary(rows.map(row => row.gap_recovery.metrics_ms.gap_to_coverage)),
    gap_fresh_process_recovery: summarizeMetric(rows, row => row.gap_recovery.metrics_ms.fresh_process_recovery),
    gap_corrupt_tail_recovery: summarizeMetric(rows, row => row.gap_recovery.metrics_ms.corrupt_tail_recovery)
  };
  summary.output_bytes = {
    raw_full_median: median(rows.map(row => row.raw.bytes)),
    dag_complete_median: median(completeBytes('phase_2_1_dag')),
    compact_complete_median: median(completeBytes('compact_buffered')),
    compact_candidate_median: median(rows.map(row => row.compact_buffered.candidate_bytes)),
    compact_stream_complete_median: median(completeBytes('compact_streamed', 'bytes_written')),
    compact_stream_candidate_median: median(rows.map(row => row.compact_streamed.candidate_bytes)),
    size_reduction_pct_compact_complete: median(rows.map(row => row.compact_buffered.status === 'COMPLETE' ? (1 - row.compact_buffered.bytes / row.raw.bytes) * 100 : NaN)),
    size_reduction_pct_dag_complete: median(rows.map(row => row.phase_2_1_dag.status === 'COMPLETE' ? (1 - row.phase_2_1_dag.bytes / row.raw.bytes) * 100 : NaN))
  };
  summary.memory = { parent_peak_rss_bytes_median: median(rows.map(row => row.memory.peak_rss_bytes_process)), heap_used_after_median: median(rows.map(row => row.memory.heap_used_after)), child_worker_peak_rss_bytes_median: median(rows.map(row => row.worker.peak_rss_bytes_child).filter(Number.isFinite)) };
  const compactComplete = rows.filter(row => row.compact_buffered.status === 'COMPLETE');
  const dagComplete = rows.filter(row => row.phase_2_1_dag.status === 'COMPLETE');
  summary.semantic_match = {
    compact_complete_samples: compactComplete.length,
    compact_all_complete_samples_match: compactComplete.length ? compactComplete.every(row => row.compact_buffered.reconstructed_semantics_match === true) : null,
    dag_complete_samples: dagComplete.length,
    dag_all_complete_samples_match: dagComplete.length ? dagComplete.every(row => row.phase_2_1_dag.reconstructed_semantics_match === true) : null
  };
  return summary;
}

async function runAll() {
  const cases = [];
  for (const size of SIZES) {
    const samples = [];
    for (let index = 0; index < SAMPLE_COUNT; index++) {
      const child = spawnSync(process.execPath, [__filename, '--sample', String(size)], { cwd: ROOT, encoding: 'utf8', timeout: 180000, maxBuffer: 4 * 1024 * 1024, env: { PATH: process.env.PATH || '', LANG: process.env.LANG || 'C', TMPDIR: os.tmpdir(), NODE_NO_WARNINGS: '1' } });
      if (child.error || child.status !== 0) throw new Error(`Phase 2.2 benchmark sample failed (${size}): ${child.error?.message || child.stderr || child.status}`);
      samples.push(JSON.parse(child.stdout.trim()));
    }
    cases.push(aggregate(size, samples));
  }
  const report = {
    schema_version: 'phase-2.2-benchmark.v1',
    environment: { node: process.version, platform: process.platform, release: os.release(), arch: process.arch, filesystem: 'APFS', mount: '/System/Volumes/Data' },
    workload: { sizes: SIZES, samples_per_size: SAMPLE_COUNT, corpus: 'deterministic synthetic App Server terminal status mix from phase-2.1 buildFixture', same_rule_and_contracts: true, worker_limits_unchanged: { input_bytes: 4 * 1024 * 1024, output_bytes: 1024 * 1024, wall_time_ms: 2000, events: 10000, depth: 32, old_space_mb: 128 }, compact_projection_limits: { output_bytes: 8 * 1024 * 1024, nodes: 300000, references: 1000000, depth: 32 } },
    field_profile_10000: cases.find(row => row.event_count === 10000)?.samples[0]?.field_profile || null,
    cases,
    caveats: [
      'Synthetic offline data only; no live runtime or real session was read.',
      'Raw trust-aware output is fully materialized before any Phase 2.1 or Phase 2.2 representation is built.',
      'Compact streaming avoids a second compact tree and serialized buffer, but not the full upstream analysis object or dictionaries.',
      '10,000-event compact candidate is reported only as an estimate when the existing 8 MiB output bound is exceeded; it is not a complete output or a final size-reduction claim.',
      'Worker RSS metrics come only from child-reported process.resourceUsage; parent RSS is reported separately.',
      'Node child kill tests establish process-failure recovery behavior, not filesystem or power-loss durability.'
    ]
  };
  fs.mkdirSync(path.dirname(OUTPUT), { recursive: true });
  fs.writeFileSync(OUTPUT, JSON.stringify(report, null, 2) + '\n');
  process.stdout.write(JSON.stringify({ output: OUTPUT, cases: cases.map(row => ({ events: row.event_count, raw: row.output_bytes.raw_full_median, dagComplete: row.output_bytes.dag_complete_median, compactComplete: row.output_bytes.compact_complete_median, compactCandidate: row.output_bytes.compact_candidate_median, statuses: { dag: row.phase_2_1_dag.status_values, compact: row.compact_buffered.status_values, worker: row.worker.status_values }, rss: row.memory.parent_peak_rss_bytes_median })) }) + '\n');
}

if (require.main === module) {
  if (process.argv[2] === '--sample') sample(Number(process.argv[3])).then(row => process.stdout.write(JSON.stringify(row) + '\n')).catch(error => { process.stderr.write(`${error.stack}\n`); process.exitCode = 1; });
  else runAll().catch(error => { process.stderr.write(`${error.stack}\n`); process.exitCode = 1; });
}

module.exports = { profileFields, sample, aggregate, runAll };
