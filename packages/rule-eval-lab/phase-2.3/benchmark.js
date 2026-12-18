'use strict';

const { spawnSync } = require('node:child_process');
const os = require('node:os');
const { performance } = require('node:perf_hooks');
const { buildBenchmarkFixture } = require('../phase-1.5/fixtures');
const { sealSyntheticFixture } = require('../phase-1.6/trust-manifest');
const { createTrustAwareOutput } = require('../phase-1.6/trust-replay');
const { encodeCompactProjection } = require('../phase-2.2/compact-projection');
const { runOfflineReplay } = require('../phase-1.5/replay');
const { framesFromFixture } = require('./fixture-adapter');
const { WindowInputValidator, encodeFrames } = require('./window-stream');
const { deliveryRecordsFromCountResult, makeEvidenceDelivery, verifyEvidenceDelivery } = require('./evidence-delivery');
const { runFixedCorpusWorker, FIXTURE_ALLOWLIST } = require('./worker');

const SAMPLE_COUNT = 5;
const SIZES = [100, 1000, 10000];

function measure(fn) {
  const start = performance.now();
  const value = fn();
  return { ms: Number((performance.now() - start).toFixed(4)), value };
}
function sorted(values) { return values.slice().sort((a, b) => a - b); }
function percentile(values, p) { const rows = sorted(values); return rows[Math.min(rows.length - 1, Math.ceil(rows.length * p) - 1)] ?? null; }
function aggregate(values) { return { samples: values.length, median: percentile(values, 0.5), p95: percentile(values, 0.95), min: Math.min(...values), max: Math.max(...values) }; }
function peakRssBytes() { const value = process.resourceUsage().maxRSS; return process.platform === 'darwin' ? value * 1024 : value; }

function runSample(size) {
  const fixture = sealSyntheticFixture(buildBenchmarkFixture(size));
  const beforeHeap = process.memoryUsage().heapUsed;
  const a = measure(() => createTrustAwareOutput(fixture).output);
  const rawBytes = Buffer.byteLength(JSON.stringify(a.value), 'utf8');
  const b = measure(() => encodeCompactProjection(a.value));
  const canonical = measure(() => runOfflineReplay(fixture).analysis_results[0]);
  const c = measure(() => {
    const prepared = framesFromFixture(fixture, { chunkSize: 128 });
    const validator = new WindowInputValidator({ expectedManifestDigests: { [fixture.fixture_id]: prepared.expectedManifestDigest } });
    const transportFrames = encodeFrames(prepared.frames);
    for (const frame of transportFrames) validator.feed(frame);
    return { prepared, validator, transportFrames, result: validator.result().result };
  });
  const normalized = c.value.prepared.normalized;
  const d = measure(() => {
    const generated = deliveryRecordsFromCountResult({ result: c.value.result, scope: normalized.scope, sourceContractId: normalized.contractId, sourceContractVersion: normalized.contractVersion });
    if (generated.status !== 'READY') return { status: generated.status, reason: generated.reason, pages: [], manifest: null, complete_evidence: false };
    const delivery = makeEvidenceDelivery({ analysisId: `analysis:${fixture.fixture_id}`, windowId: fixture.fixture_id, resultId: c.value.result.result_id, records: generated.records });
    const verification = delivery.manifest ? verifyEvidenceDelivery(delivery, { expectedManifestDigest: delivery.manifest.manifest_digest }) : null;
    const deliveredEvidenceCount = delivery.pages?.flatMap(page => page.records || []).filter(record => record.record_type === 'EVENT').length || 0;
    return {
      status: delivery.status, reason: delivery.reason || null,
      total_bytes: delivery.total_bytes_including_manifest || 0,
      page_count: delivery.pages?.length || 0,
      max_page_bytes: Math.max(0, ...(delivery.pages || []).map(page => page.page_bytes)),
      record_count: generated.records.length,
      reference_count: generated.records.reduce((sum, record) => sum + (record.references?.length || 0), 0),
      verification_status: verification?.status || null,
      delivery_complete: verification?.delivery_complete || false,
      consumer_receipt: verification?.consumer_receipt || 'NOT_ESTABLISHED',
      delivered_evidence_count: deliveredEvidenceCount,
      complete_evidence: c.value.result.evaluation_status !== 'LIMIT_REACHED' && deliveredEvidenceCount === c.value.validator._referenceCount
    };
  });
  const workerId = `synthetic-count-${size}`;
  const worker = runFixedCorpusWorker(workerId);
  const memoryAfter = process.memoryUsage();
  const canonicalEvidence = canonical.value.evidence_refs || [];
  const incrementalEvidence = c.value.result.evidence_refs || [];
  return {
    size,
    pipelines: {
      A_full_materialization: { status: rawBytes <= 8 * 1024 * 1024 ? 'WITHIN_8MIB_CAP' : 'OVER_8MIB_CAP_DIAGNOSTIC_ONLY', wall_ms: a.ms, output_bytes: rawBytes, runtime_facts: a.value.runtime_facts?.length || 0, trust_records: a.value.trust_assessment?.event_assessments?.length || 0 },
      B_compact_projection: { status: b.value.status, error_code: b.value.error_code || null, wall_ms: b.ms, output_bytes: b.value.output_bytes || null, candidate_bytes: b.value.projection?.estimated_candidate_bytes ?? b.value.output_bytes ?? null, semantic_payload_retained: b.value.status === 'COMPLETE' },
      C_incremental_input_and_count: { status: c.value.result.evaluation_status, wall_ms: c.ms, input_bytes: c.value.validator.totalInputBytes, max_frame_bytes: Math.max(...c.value.transportFrames.map(frame => frame.byteLength)), max_buffered_input_bytes: c.value.validator.maxBufferedInputBytes, frame_count: c.value.transportFrames.length, event_count: c.value.result.resource_usage.event_count, distinct_operations: c.value.result.distinct_operation_count_lower_bound, evidence_trace_bytes: c.value.result.resource_usage.evidence_trace_bytes, state_serialized_key_reference_estimate_bytes: c.value.result.resource_usage.state_serialized_key_reference_estimate_bytes, retained_event_objects: c.value.result.resource_usage.retained_event_objects, retained_fact_payloads: c.value.result.resource_usage.retained_fact_payloads, retained_identity_keys: c.value.result.resource_usage.retained_identity_keys, retained_approval_ids: c.value.result.resource_usage.retained_approval_ids, evidence_references_retained: c.value.validator._referenceCount || 0 },
      D_bounded_evidence_delivery: { ...d.value, wall_ms: d.ms },
      canonical_model_b: { wall_ms: canonical.ms, truth_value: canonical.value.truth_value, evaluation_status: canonical.value.evaluation_status, evidence_reference_count: canonicalEvidence.length, evaluation_steps: canonical.value.resource_usage?.evaluation_steps || 0, trace_bytes: canonical.value.trace_bytes },
      agreement: { truth_and_status: c.value.result.truth_value === canonical.value.truth_value && c.value.result.evaluation_status === canonical.value.evaluation_status, evidence_fact_ids: incrementalEvidence.length === canonicalEvidence.length && incrementalEvidence.every((ref, index) => canonicalEvidence.some(canonicalRef => canonicalRef.fact_id === ref.fact_id)) },
      fixed_corpus_worker: { status: worker.status, request_bytes: worker.input_bytes || null, response_bytes: worker.output_bytes || null, child_peak_rss_bytes: worker.result?.child_peak_rss_bytes || null, child_heap_used_bytes: worker.result?.heap_used_bytes || null, child_cpu_user_ms: worker.result?.user_cpu_ms || null, child_cpu_system_ms: worker.result?.system_cpu_ms || null, accepted_frame_bytes: worker.result?.accepted_input_bytes || null, worker_wall_time_ms: worker.result?.wall_time_ms || null, result_status: worker.result?.evaluation_status || worker.reason || null }
    },
    memory: { benchmark_child_peak_rss_bytes: peakRssBytes(), heap_used_before: beforeHeap, heap_used_after: memoryAfter.heapUsed, rss_is_whole_sample_process_not_per_arm: true }
  };
}

function summarize(rows, selector) {
  const values = rows.map(selector).filter(value => Number.isFinite(value));
  return values.length === rows.length ? aggregate(values) : { samples: rows.length, measured_values: values.length, median: values.length ? percentile(values, 0.5) : null, p95: values.length ? percentile(values, 0.95) : null };
}

function runBenchmark() {
  const results = [];
  for (const size of SIZES) {
    for (let sample = 0; sample < SAMPLE_COUNT; sample++) {
      const child = spawnSync(process.execPath, [__filename, '--sample', String(size)], {
        encoding: 'utf8', timeout: 30000, maxBuffer: 2 * 1024 * 1024,
        env: { PATH: process.env.PATH || '', LANG: 'C', TMPDIR: os.tmpdir(), NODE_NO_WARNINGS: '1' }
      });
      if (child.error || child.status !== 0) throw new Error(`benchmark child failed for N=${size}, sample=${sample + 1}: ${child.error?.code || child.stderr.slice(0, 300)}`);
      const parsed = JSON.parse(child.stdout);
      parsed.sample = sample + 1;
      results.push(parsed);
    }
  }
  const summary = SIZES.map(size => {
    const rows = results.filter(row => row.size === size);
    const first = rows[0];
    return {
      size,
      samples: rows.length,
      A_output_cap_statuses: [...new Set(rows.map(row => row.pipelines.A_full_materialization.status))],
      A_full_materialization_wall_ms: summarize(rows, row => row.pipelines.A_full_materialization.wall_ms),
      A_output_bytes: summarize(rows, row => row.pipelines.A_full_materialization.output_bytes),
      B_compact_wall_ms: summarize(rows, row => row.pipelines.B_compact_projection.wall_ms),
      B_output_bytes: summarize(rows, row => row.pipelines.B_compact_projection.output_bytes),
      B_candidate_bytes: summarize(rows, row => row.pipelines.B_compact_projection.candidate_bytes),
      B_limit_codes: [...new Set(rows.map(row => row.pipelines.B_compact_projection.error_code).filter(Boolean))],
      C_incremental_wall_ms: summarize(rows, row => row.pipelines.C_incremental_input_and_count.wall_ms),
      C_input_bytes: summarize(rows, row => row.pipelines.C_incremental_input_and_count.input_bytes),
      C_retained_identity_keys: summarize(rows, row => row.pipelines.C_incremental_input_and_count.retained_identity_keys),
      D_delivery_wall_ms: summarize(rows, row => row.pipelines.D_bounded_evidence_delivery.wall_ms),
      D_output_bytes: summarize(rows, row => row.pipelines.D_bounded_evidence_delivery.total_bytes),
      D_page_count: summarize(rows, row => row.pipelines.D_bounded_evidence_delivery.page_count),
      D_max_page_bytes: summarize(rows, row => row.pipelines.D_bounded_evidence_delivery.max_page_bytes),
      C_canonical_agreement_all_samples: rows.every(row => row.pipelines.agreement.truth_and_status && row.pipelines.agreement.evidence_fact_ids),
      C_evaluation_status: first.pipelines.C_incremental_input_and_count.status,
      D_complete_evidence_all_samples: rows.every(row => row.pipelines.D_bounded_evidence_delivery.complete_evidence),
      worker_statuses: [...new Set(rows.map(row => row.pipelines.fixed_corpus_worker.result_status))],
      worker_child_peak_rss_bytes: summarize(rows, row => row.pipelines.fixed_corpus_worker.child_peak_rss_bytes),
      worker_child_heap_bytes: summarize(rows, row => row.pipelines.fixed_corpus_worker.child_heap_used_bytes),
      worker_child_wall_ms: summarize(rows, row => row.pipelines.fixed_corpus_worker.worker_wall_time_ms),
      worker_child_cpu_user_ms: summarize(rows, row => row.pipelines.fixed_corpus_worker.child_cpu_user_ms),
      worker_child_cpu_system_ms: summarize(rows, row => row.pipelines.fixed_corpus_worker.child_cpu_system_ms)
    };
  });
  return {
    schema_version: 'phase-2.3-benchmark.v1',
    environment: { node: process.version, platform: process.platform, release: os.release(), arch: process.arch, total_input_budget_bytes: 4 * 1024 * 1024, worker_output_budget_bytes: 1024 * 1024, model_b_trace_limit_bytes: 256 * 1024, worker_timeout_ms: 2000, worker_old_space_mib: 128 },
    methodology: { synthetic_fixture_ids: SIZES.map(size => `benchmark-count-${size}`), source_contract: 'codex_exec_json/common-event-0.2.0/adapter-0.1.0', rule: 'P15-PER-TURN-DISTINCT-OPERATION-COUNT@1.0.0', warmups: 0, repetitions_per_size: SAMPLE_COUNT, process_isolation: 'each full pipeline sample runs in a fresh benchmark child; fixed-corpus worker is a nested child', limitations: ['A/B/C/D arms share one per-sample benchmark process; RSS is peak across that whole sample, not attributable per arm', 'parent RSS is the coordinator process and is reported separately below', 'stream input begins after Phase 1.5 fact extraction; event extraction and trust assessment remain materialized'] },
    summary, samples: results,
    parent_peak_rss_bytes: peakRssBytes(),
    independent_review: 'NOT_REVIEWED'
  };
}

if (process.argv[2] === '--sample') {
  const size = Number(process.argv[3]);
  if (!FIXTURE_ALLOWLIST[`synthetic-count-${size}`]) process.exit(64);
  process.stdout.write(JSON.stringify(runSample(size)));
} else {
  process.stdout.write(JSON.stringify(runBenchmark(), null, 2) + '\n');
}
