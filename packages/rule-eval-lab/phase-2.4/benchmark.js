'use strict';

const { spawnSync } = require('node:child_process');
const path = require('node:path');
const os = require('node:os');
const { performance } = require('node:perf_hooks');
const { Buffer } = require('node:buffer');
const { digest, stableStringify } = require('../canonical');
const { buildBenchmarkFixture } = require('../phase-1.5/fixtures');
const { sealSyntheticFixture } = require('../phase-1.6/trust-manifest');
const { runOfflineReplay } = require('../phase-1.5/replay');
const { framesFromFixture } = require('../phase-2.3/fixture-adapter');
const { WindowInputValidator, encodeFrames, DEFAULT_LIMITS } = require('../phase-2.3/window-stream');
const { extractPositiveCountWitness, verifyCountWitness, refsByFact, headerScope, createWitnessAccumulator } = require('./witness');
const { makeWitnessDelivery } = require('./witness-delivery');
const { runBoundedIpc, WORKER_LIMITS } = require('./worker');

const SIZES = [100, 1000, 10000];
const SAMPLE_COUNT = 5;
const THRESHOLD = 2;

function percentile(values, p) { const sorted = [...values].sort((a, b) => a - b); return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * p) - 1)] ?? null; }
function aggregate(values) { return { samples: values.length, median: percentile(values, 0.5), p95: percentile(values, 0.95), min: Math.min(...values), max: Math.max(...values) }; }
function withoutDigest(value) { const copy = { ...value }; delete copy.digest; return copy; }

function fixtureAtThreshold(size) {
  const fixture = buildBenchmarkFixture(size);
  for (const policy of fixture.policies) {
    policy.max_operation_count = THRESHOLD;
    policy.digest = digest(withoutDigest(policy));
  }
  return sealSyntheticFixture(fixture);
}

function localWitness(validator, accumulator) {
  const header = validator.header;
  const candidateOperations = accumulator?.operations || validator.operations;
  const constructionStarted = performance.now();
  const extraction = extractPositiveCountWitness(validator, {
    manifestDigest: validator.finalManifestDigest,
    candidateOperations,
    observedDistinctOperationCount: validator.operations.size,
    witnessStateBytes: accumulator?.stateBytes()
  });
  const constructionMs = performance.now() - constructionStarted;
  if (!extraction.witness) return { extraction, verification: { status: extraction.status, verified: false }, witness: null, timing: { construction_ms: constructionMs, verification_ms: 0 } };
  const verificationStarted = performance.now();
  const verification = verifyCountWitness(extraction.witness, {
    windowStatus: validator.state,
    conflictCount: validator.conflicts.length,
    expected: {
      ast_version: 'model-b-rule.v1', rule_id: header.rule.rule_id, rule_version: header.rule.rule_version,
      threshold: header.rule.max_operation_count, scope: headerScope(header), window_id: header.window_id,
      manifest_digest: validator.finalManifestDigest, header_digest: digest(header), collector_epochs: header.collector_epochs,
      source_contract_id: header.source_contract_id, source_contract_version: header.source_contract_version,
      contract_registry_version: header.contract_registry_version,
      derivation_rule_id: header.fact_projection.derivation_rule_id,
      derivation_rule_version: header.fact_projection.derivation_rule_version
    },
    evidenceRecords: refsByFact(validator, candidateOperations)
  });
  const verificationMs = performance.now() - verificationStarted;
  return { extraction, verification, witness: extraction.witness, timing: { construction_ms: constructionMs, verification_ms: verificationMs } };
}

async function runOne(size, sample) {
  const fixture = fixtureAtThreshold(size);
  let start = performance.now();
  const canonical = runOfflineReplay(fixture).analysis_results[0];
  const canonicalMs = performance.now() - start;
  const prepared = framesFromFixture(fixture, { chunkSize: 128 });

  start = performance.now();
  const validator = new WindowInputValidator({ expectedManifestDigests: { [fixture.fixture_id]: prepared.expectedManifestDigest } });
  const inputFrames = encodeFrames(prepared.frames);
  for (const input of inputFrames) validator.feed(input);
  const incremental = validator.result().result;
  const incrementalMs = performance.now() - start;

  start = performance.now();
  const accumulator = createWitnessAccumulator();
  const candidateValidator = new WindowInputValidator({ expectedManifestDigests: { [fixture.fixture_id]: prepared.expectedManifestDigest }, minimizeTraceOnLimit: true, onFact: accumulator.accept });
  for (const input of inputFrames) candidateValidator.feed(input);
  const candidateIncremental = candidateValidator.result().result;
  const candidateProcessingMs = performance.now() - start;

  start = performance.now();
  const witnessResult = localWitness(candidateValidator, accumulator);
  const witnessMs = performance.now() - start;

  start = performance.now();
  const delivery = witnessResult.witness && witnessResult.verification.status === 'VERIFIED_WITHIN_SYNTHETIC_CONTRACT'
    ? makeWitnessDelivery(witnessResult.witness, witnessResult.verification)
    : { status: 'INCOMPLETE', pages: [], manifest: null, total_bytes_including_manifest: 0 };
  const deliveryMs = performance.now() - start;

  const ipc = await runBoundedIpc(prepared.frames);
  const elapsed = {
    canonical_model_b_ms: Number(canonicalMs.toFixed(4)),
    phase_2_3_incremental_ms: Number(incrementalMs.toFixed(4)),
    phase_2_4_incremental_with_witness_ms: Number(candidateProcessingMs.toFixed(4)),
    witness_construction_ms: Number(witnessResult.timing.construction_ms.toFixed(4)),
    witness_verification_ms: Number(witnessResult.timing.verification_ms.toFixed(4)),
    witness_construction_and_verification_ms: Number(witnessMs.toFixed(4)),
    witness_delivery_build_ms: Number(deliveryMs.toFixed(4)),
    real_ipc_end_to_end_ms: Number(ipc.child_lifetime_wall_time_ms?.toFixed(4) || 0)
  };
  return {
    size,
    sample,
    threshold: THRESHOLD,
    canonical: {
      truth: canonical.truth_value,
      status: canonical.evaluation_status,
      evidence_complete: canonical.evaluation_status !== 'LIMIT_REACHED' && canonical.evidence_refs?.length > 0,
      evidence_references: canonical.evidence_refs?.length || 0,
      trace_bytes: canonical.trace_bytes || canonical.resource_usage?.evidence_trace_bytes || null,
      resource_usage: canonical.resource_usage || null
    },
    phase_2_3_incremental: {
      truth: incremental.truth_value,
      status: incremental.evaluation_status,
      evidence_complete: incremental.evaluation_status !== 'LIMIT_REACHED' && incremental.evidence_refs?.length > 0,
      evidence_references: incremental.evidence_refs?.length || 0,
      trace_bytes: incremental.resource_usage?.evidence_trace_bytes || null,
      input_bytes: validator.totalInputBytes,
      max_frame_bytes: Math.max(...inputFrames.map(frame => frame.byteLength - 1)),
      max_buffered_frame_bytes: validator.maxBufferedInputBytes,
      retained_evidence_references: validator._referenceCount || 0,
      state_memory_estimate_bytes: validator.stateEstimateBytes
    },
    phase_2_4_incremental_with_witness: {
      truth: candidateIncremental.truth_value,
      status: candidateIncremental.evaluation_status,
      pre_trace_truth_diagnostic: candidateIncremental.internal_truth_diagnostic || candidateIncremental.truth_value,
      evidence_complete: candidateIncremental.evaluation_status !== 'LIMIT_REACHED' && candidateIncremental.evidence_refs?.length > 0,
      evidence_references: candidateIncremental.evidence_refs?.length || 0,
      trace_bytes_computed: candidateIncremental.resource_usage?.evidence_trace_bytes || null,
      trace_references_released: candidateValidator.traceOverLimit,
      retained_trace_references: [...candidateValidator.operations.values()].reduce((sum, operation) => sum + operation.references.length, 0) + candidateValidator.unresolvedEvidence.length,
      observed_distinct_operations: candidateValidator.operations.size,
      retained_witness_operations: accumulator.operations.size,
      witness_candidate_state_bytes: accumulator.stateBytes(),
      input_bytes: candidateValidator.totalInputBytes
    },
    witness_candidate: {
      verification_status: witnessResult.verification.status,
      selected_operations: witnessResult.witness?.operation_evidence.length || 0,
      exact_total_count: witnessResult.witness?.claim.exact_total_count ?? false,
      witness_bytes: witnessResult.extraction.witness_bytes || 0,
      evidence_complete: witnessResult.verification.status === 'VERIFIED_WITHIN_SYNTHETIC_CONTRACT',
      source_authenticity: 'UNVERIFIED'
    },
    delivery: {
      producer_status: delivery.status,
      consumer_verification: delivery.witness_delivery_status || null,
      complete: delivery.delivery_complete || false,
      total_output_bytes: delivery.total_bytes_including_manifest || 0,
      page_bytes_max: Math.max(0, ...(delivery.pages || []).map(page => page.page_bytes)),
      page_count: delivery.pages?.length || 0,
      consumer_receipt: 'NOT_ESTABLISHED'
    },
    ipc: {
      status: ipc.status,
      input_bytes: ipc.sender_input_bytes || 0,
      receiver_input_bytes: ipc.receiver?.cumulative_input_bytes || 0,
      serialized_frame_bytes_received: ipc.receiver?.serialized_frame_bytes_received || 0,
      max_frame_bytes: ipc.sender_max_frame_bytes || 0,
      maximum_frame_buffered_bytes: ipc.receiver?.maximum_frame_buffered_bytes || 0,
      output_bytes: ipc.output_bytes || 0,
      parent_max_writable_buffered_bytes: ipc.parent_max_writable_buffered_bytes || 0,
      parent_drain_wait_count: ipc.parent_drain_wait_count || 0,
      max_in_flight_frames: ipc.max_in_flight_frames || 0,
      child_max_readable_buffered_bytes: ipc.receiver?.receiver_readable_buffer_peak_bytes || 0,
      accepted_events: ipc.receiver?.accepted_event_count || 0,
      chunks: ipc.receiver?.received_chunk_count || 0,
      received_frames: ipc.receiver?.received_frame_count || 0,
      rejected_bytes: ipc.receiver?.rejected_bytes || 0,
      parent_peak_rss_bytes: ipc.parent_peak_rss_bytes || null,
      child_peak_rss_bytes: ipc.result?.resources?.child_peak_rss_bytes || null,
      child_heap_bytes: ipc.result?.resources?.child_heap_used_bytes || null,
      state_memory_estimate_bytes: ipc.receiver?.state_memory_estimate_bytes || null,
      trace_references_released: ipc.receiver?.trace_references_released || false,
      trace_reference_bytes_observed: ipc.receiver?.observed_evidence_references || 0,
      retained_evidence_references: ipc.receiver?.retained_evidence_references || 0,
      retained_trace_reference_bytes: ipc.receiver?.retained_trace_reference_bytes || 0,
      witness_candidate_state_bytes: ipc.receiver?.witness_candidate_state_bytes || 0,
      result_truth: ipc.result?.canonical_model_b?.truth_value || null,
      result_status: ipc.result?.canonical_model_b?.evaluation_status || null,
      witness_verification: ipc.result?.witness_verification?.status || null
    },
    elapsed_ms: elapsed,
    candidate_processing_ms: Number(candidateProcessingMs.toFixed(4)),
    resource_outcome: {
      canonical_limit_reached: canonical.evaluation_status === 'LIMIT_REACHED',
      incremental_limit_reached: incremental.evaluation_status === 'LIMIT_REACHED',
      witness_limit_reached: witnessResult.verification.status === 'LIMIT_REACHED',
      worker_status: ipc.status,
      worker_termination_reason: ipc.termination_reason || null
    },
    process: {
      peak_rss_bytes: process.platform === 'darwin' ? process.resourceUsage().maxRSS * 1024 : process.resourceUsage().maxRSS,
      heap_used_bytes: process.memoryUsage().heapUsed,
      total_lifetime_ms: Number(process.uptime() * 1000)
    }
  };
}

function summaryFor(size, rows) {
  const pick = selector => aggregate(rows.map(selector));
  return {
    size,
    samples: rows.length,
    canonical_truth_values: [...new Set(rows.map(row => row.canonical.truth))],
    canonical_statuses: [...new Set(rows.map(row => row.canonical.status))],
    incremental_truth_values: [...new Set(rows.map(row => row.phase_2_3_incremental.truth))],
    incremental_statuses: [...new Set(rows.map(row => row.phase_2_3_incremental.status))],
    witness_statuses: [...new Set(rows.map(row => row.witness_candidate.verification_status))],
    canonical_model_b_time_ms: pick(row => row.elapsed_ms.canonical_model_b_ms),
    incremental_time_ms: pick(row => row.elapsed_ms.phase_2_3_incremental_ms),
    phase_2_4_incremental_with_witness_time_ms: pick(row => row.elapsed_ms.phase_2_4_incremental_with_witness_ms),
    witness_construction_time_ms: pick(row => row.elapsed_ms.witness_construction_ms),
    witness_verification_time_ms: pick(row => row.elapsed_ms.witness_verification_ms),
    witness_build_verify_time_ms: pick(row => row.elapsed_ms.witness_construction_and_verification_ms),
    real_ipc_time_ms: pick(row => row.elapsed_ms.real_ipc_end_to_end_ms),
    witness_bytes: pick(row => row.witness_candidate.witness_bytes),
    diagnostic_trace_bytes: pick(row => row.phase_2_3_incremental.trace_bytes),
    actual_ipc_input_bytes: pick(row => row.ipc.input_bytes),
    max_frame_bytes: pick(row => row.ipc.max_frame_bytes),
    output_bytes: pick(row => row.ipc.output_bytes),
    delivery_bytes: pick(row => row.delivery.total_output_bytes),
    delivery_pages: pick(row => row.delivery.page_count),
    parent_peak_rss_bytes: pick(row => row.ipc.parent_peak_rss_bytes),
    child_peak_rss_bytes: pick(row => row.ipc.child_peak_rss_bytes),
    child_heap_bytes: pick(row => row.ipc.child_heap_bytes),
    parent_writable_buffer_bytes: pick(row => row.ipc.parent_max_writable_buffered_bytes),
    parent_drain_wait_count: pick(row => row.ipc.parent_drain_wait_count),
    max_in_flight_frames: pick(row => row.ipc.max_in_flight_frames),
    accepted_events: pick(row => row.ipc.accepted_events),
    canonical_limit_reached_rate: rows.filter(row => row.canonical.status === 'LIMIT_REACHED').length / rows.length,
    incremental_limit_reached_rate: rows.filter(row => row.phase_2_3_incremental.status === 'LIMIT_REACHED').length / rows.length,
    witness_limit_reached_rate: rows.filter(row => row.witness_candidate.verification_status === 'LIMIT_REACHED').length / rows.length,
    worker_limit_reached_rate: rows.filter(row => row.ipc.status === 'LIMIT_REACHED').length / rows.length,
    incomplete_runs: rows.filter(row => row.ipc.status !== 'COMPLETED').length
  };
}

async function runBenchmark() {
  const samples = [];
  for (const size of SIZES) {
    for (let sample = 1; sample <= SAMPLE_COUNT; sample++) {
      const child = spawnSync(process.execPath, [__filename, '--sample', String(size), String(sample)], {
        encoding: 'utf8', timeout: 30000, maxBuffer: 2 * 1024 * 1024,
        env: { PATH: process.env.PATH || '', LANG: 'C', TMPDIR: os.tmpdir(), NODE_NO_WARNINGS: '1' }
      });
      if (child.error || child.status !== 0) throw new Error(`Phase 2.4 benchmark child failed for N=${size}, sample=${sample}: ${child.error?.code || child.stderr.slice(0, 300)}`);
      samples.push(JSON.parse(child.stdout));
    }
  }
  return {
    benchmark_version: 'phase-2.4-benchmark.v1',
    environment: { node: process.version, platform: process.platform, release: os.release(), arch: process.arch },
    rule: { id: 'P15-PER-TURN-DISTINCT-OPERATION-COUNT', version: '1.0.0', ast_version: 'model-b-rule.v1', threshold: THRESHOLD },
    budgets: { input_bytes: WORKER_LIMITS.input_bytes, output_bytes: WORKER_LIMITS.output_bytes, wall_time_ms: WORKER_LIMITS.wall_time_ms, events: WORKER_LIMITS.events, chunks: WORKER_LIMITS.chunks, frame_bytes: WORKER_LIMITS.max_frame_bytes, depth: WORKER_LIMITS.depth, old_space_mib: WORKER_LIMITS.v8_old_space_mib, trace_bytes: DEFAULT_LIMITS.maxEvents ? 256 * 1024 : null, delivery_page_bytes: 64 * 1024, delivery_total_bytes: 1024 * 1024 },
    methodology: { synthetic_fixture: 'Phase 1.5 fixed synthetic corpus', trust: 'same sealed synthetic trust fixture', coverage: 'same declared synthetic closure assertion', fact_extraction: 'pre-extracted by Phase 1.5 before Phase 2.3/2.4 IPC', repetitions_per_size: SAMPLE_COUNT, warmups: 0, failed_runs_separate: true, independent_human_review: 'NOT_REVIEWED' },
    comparison: SIZES.map(size => summaryFor(size, samples.filter(row => row.size === size))),
    samples,
    coordinator_peak_rss_bytes: process.platform === 'darwin' ? process.resourceUsage().maxRSS * 1024 : process.resourceUsage().maxRSS,
    resource_limit_reached_rate_denominator: 'successful and incomplete samples are retained and counted separately'
  };
}

if (process.argv[2] === '--sample') {
  runOne(Number(process.argv[3]), Number(process.argv[4])).then(result => process.stdout.write(JSON.stringify(result) + '\n')).catch(error => { process.stderr.write(error.stack + '\n'); process.exitCode = 1; });
} else if (require.main === module) {
  runBenchmark().then(result => process.stdout.write(JSON.stringify(result, null, 2) + '\n')).catch(error => { process.stderr.write(error.stack + '\n'); process.exitCode = 1; });
}

module.exports = { SIZES, SAMPLE_COUNT, THRESHOLD, runOne, runBenchmark, fixtureAtThreshold };
