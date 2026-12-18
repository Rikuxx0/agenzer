'use strict';

const { Buffer } = require('node:buffer');
const { WindowInputValidator, DEFAULT_LIMITS } = require('../phase-2.3/window-stream');
const { digest } = require('../canonical');
const { extractPositiveCountWitness, verifyCountWitness, refsByFact, headerScope, createWitnessAccumulator } = require('./witness');
const { makeWitnessDelivery } = require('./witness-delivery');
const { MAX_FRAME_DEPTH, structuralJsonDepth } = require('./frame-bounds');

const OUTPUT_LIMIT = 1024 * 1024;
const startedAt = process.hrtime.bigint();
const expectedManifestDigest = process.argv[2] || '';
const slowDelayMs = Math.max(0, Math.min(10, Number(process.argv[3] || 0)));
const expectedPins = Object.create(null);
const witnessAccumulator = createWitnessAccumulator();
const validator = new WindowInputValidator({ expectedManifestDigests: expectedPins, minimizeTraceOnLimit: true, onFact: witnessAccumulator.accept });
let receivedBytes = 0;
let maxReadableBufferedBytes = 0;
let rejectedBytes = 0;
let protocolError = null;
let pendingFrame = Buffer.alloc(0);
let maxObservedDepth = 0;

function sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }
function rssBytes() {
  const value = process.resourceUsage().maxRSS;
  return process.platform === 'darwin' ? value * 1024 : value;
}

async function readFrames() {
  for await (const chunk of process.stdin) {
    receivedBytes += chunk.byteLength;
    maxReadableBufferedBytes = Math.max(maxReadableBufferedBytes, process.stdin.readableLength || 0);
    let offset = 0;
    try {
      if (pendingFrame.length) {
        const newline = chunk.indexOf(0x0a);
        if (newline < 0) {
          if (pendingFrame.length + chunk.length > validator.limits.maxFrameBytes) throw Object.assign(new Error('frame exceeds per-frame budget'), { code: 'P23_FRAME_LIMIT', status: 'LIMIT_REACHED' });
          pendingFrame = Buffer.concat([pendingFrame, chunk]);
          maxReadableBufferedBytes = Math.max(maxReadableBufferedBytes, pendingFrame.length);
          if (slowDelayMs) await sleep(slowDelayMs);
          continue;
        }
        if (pendingFrame.length + newline > validator.limits.maxFrameBytes) throw Object.assign(new Error('frame exceeds per-frame budget'), { code: 'P23_FRAME_LIMIT', status: 'LIMIT_REACHED' });
        feedFrame(Buffer.concat([pendingFrame, chunk.subarray(0, newline + 1)]));
        pendingFrame = Buffer.alloc(0);
        offset = newline + 1;
      }
      while (offset < chunk.length) {
        const newline = chunk.indexOf(0x0a, offset);
        if (newline < 0) {
          const remainder = chunk.subarray(offset);
          if (remainder.length > validator.limits.maxFrameBytes) throw Object.assign(new Error('frame exceeds per-frame budget'), { code: 'P23_FRAME_LIMIT', status: 'LIMIT_REACHED' });
          pendingFrame = Buffer.from(remainder);
          maxReadableBufferedBytes = Math.max(maxReadableBufferedBytes, pendingFrame.length);
          break;
        }
        if (newline === offset) throw Object.assign(new Error('empty protocol frame'), { code: 'P23_EMPTY_FRAME', status: 'INVALID' });
        if (newline - offset > validator.limits.maxFrameBytes) throw Object.assign(new Error('frame exceeds per-frame budget'), { code: 'P23_FRAME_LIMIT', status: 'LIMIT_REACHED' });
        feedFrame(chunk.subarray(offset, newline + 1));
        offset = newline + 1;
      }
    } catch (error) {
      protocolError = { code: error.code || 'IPC_RECEIVER_ERROR', message: error.message, status: error.status || validator.state };
      rejectedBytes = Math.max(rejectedBytes, Math.max(0, validator.totalInputBytes - validator.limits.maxTotalInputBytes));
      break;
    }
    if (slowDelayMs) await sleep(slowDelayMs);
  }
  if (!protocolError && pendingFrame.length) {
    try { validator.feed(pendingFrame); pendingFrame = Buffer.alloc(0); }
    catch (error) { protocolError = { code: error.code || 'IPC_PARTIAL_FRAME', message: error.message, status: error.status || validator.state }; }
  }
  if (!protocolError) {
    try { validator.finishInput(); }
    catch (error) { protocolError = { code: error.code || 'IPC_FINISH_ERROR', message: error.message, status: error.status || validator.state }; }
  }
}

function feedFrame(bytes) {
  const depth = structuralJsonDepth(bytes);
  maxObservedDepth = Math.max(maxObservedDepth, depth);
  if (depth > MAX_FRAME_DEPTH) {
    rejectedBytes += bytes.byteLength;
    throw Object.assign(new Error('JSON structural nesting exceeds the unchanged depth 32 cap'), { code: 'P24_DEPTH_LIMIT', status: 'LIMIT_REACHED' });
  }
  if (!validator.header) {
    try {
      const candidate = JSON.parse(bytes.toString('utf8'));
      if (candidate.type === 'BEGIN_WINDOW' && candidate.window_id && expectedManifestDigest) expectedPins[candidate.window_id] = expectedManifestDigest;
    } catch { /* The validator emits the canonical parse error below. */ }
  }
  try { validator.feed(bytes); }
  catch (error) {
    rejectedBytes += bytes.byteLength;
    throw error;
  }
}

function resultOutput() {
  const p23 = validator.result();
  const canonical = p23.result || null;
  let witnessExtraction = { status: 'INCOMPLETE', reason: 'window_not_complete', witness: null };
  let witnessVerification = { status: 'INCOMPLETE', reason: 'window_not_complete', verified: false };
  let evidenceDelivery = { status: 'INCOMPLETE', reason: 'verified_witness_required', pages: [], manifest: null };
  const refs = validator.state === 'COMPLETE' ? refsByFact(validator, witnessAccumulator.operations) : [];
  if (validator.state === 'COMPLETE' && canonical) {
    witnessExtraction = extractPositiveCountWitness(validator, {
      manifestDigest: validator.finalManifestDigest,
      candidateOperations: witnessAccumulator.operations,
      observedDistinctOperationCount: validator.operations.size,
      witnessStateBytes: witnessAccumulator.stateBytes()
    });
    if (witnessExtraction.witness) {
      const header = validator.header;
      const evidenceRecords = refs;
      witnessVerification = verifyCountWitness(witnessExtraction.witness, {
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
        evidenceRecords,
        maxEvents: DEFAULT_LIMITS.maxEvents
      });
      if (witnessVerification.status === 'VERIFIED_WITHIN_SYNTHETIC_CONTRACT') {
        evidenceDelivery = makeWitnessDelivery(witnessExtraction.witness, witnessVerification);
      }
    }
  }
  const header = validator.header;
  const usage = process.resourceUsage();
  let retainedEvidenceReferences = validator.unresolvedEvidence.length;
  for (const operation of validator.operations.values()) retainedEvidenceReferences += operation.references.length;
  return {
    protocol_version: 'bounded-worker-result.v1',
    process_status: protocolError?.status || validator.state,
    protocol_error: protocolError,
    canonical_model_b: canonical ? {
      truth_value: canonical.truth_value,
      evaluation_status: canonical.evaluation_status,
      pre_trace_truth_diagnostic: canonical.internal_truth_diagnostic || canonical.truth_value,
      completeness: canonical.completeness,
      distinct_operation_count_lower_bound: canonical.distinct_operation_count_lower_bound,
      operation_count_limit: canonical.operation_count_limit,
      evidence_reference_count: canonical.evidence_refs?.length || 0,
      evidence_trace_bytes: canonical.resource_usage?.evidence_trace_bytes || 0,
      trace_limit_bytes: canonical.resource_usage?.max_evidence_trace_bytes || 0,
      unresolved_conditions: canonical.unresolved_conditions || []
    } : null,
    witness_extraction: { status: witnessExtraction.status, reason: witnessExtraction.reason || null, witness_bytes: witnessExtraction.witness_bytes || 0 },
    witness: witnessExtraction.witness || null,
    witness_verification: witnessVerification,
    witness_delivery: evidenceDelivery,
    witness_evidence_bundle: witnessExtraction.witness?.operation_evidence || [],
    input_measurements: {
      serialized_frame_bytes_received: receivedBytes,
      per_frame_limit_bytes: validator.limits.maxFrameBytes,
      total_window_limit_bytes: validator.limits.maxTotalInputBytes,
      cumulative_input_bytes: validator.totalInputBytes,
      accepted_event_count: validator.eventCount,
      received_chunk_count: validator.eventChunks + validator.gapChunks,
      received_frame_count: validator.frames,
      maximum_frame_buffered_bytes: validator.maxBufferedInputBytes,
      maximum_json_depth: maxObservedDepth,
      receiver_readable_buffer_peak_bytes: maxReadableBufferedBytes,
      rejected_bytes: rejectedBytes,
      state_memory_estimate_bytes: validator.stateEstimateBytes,
      observed_evidence_references: validator._referenceCount || 0,
      retained_evidence_references: retainedEvidenceReferences,
      trace_reference_count: validator.traceReferenceCount,
      distinct_operation_state: validator.operations.size,
      witness_candidate_operations: witnessAccumulator.operations.size,
      witness_candidate_state_bytes: witnessAccumulator.stateBytes(),
      trace_references_released: validator.minimizeTraceOnLimit && validator.traceOverLimit,
      retained_trace_reference_bytes: validator.traceOverLimit && validator.minimizeTraceOnLimit ? 0 : validator.traceReferenceBytes,
      final_window_manifest_digest: validator.finalManifestDigest || null,
      source_authenticity: 'UNVERIFIED'
    },
    resources: {
      worker_wall_time_ms: Number(process.hrtime.bigint() - startedAt) / 1e6,
      child_peak_rss_bytes: rssBytes(),
      child_heap_used_bytes: process.memoryUsage().heapUsed,
      child_external_bytes: process.memoryUsage().external,
      child_user_cpu_ms: usage.userCPUTime / 1000,
      child_system_cpu_ms: usage.systemCPUTime / 1000,
      stdin_readable_high_water_mark: process.stdin.readableHighWaterMark,
      worker_old_space_mib: 128,
      source_contract: header ? `${header.source_contract_id}@${header.source_contract_version}` : null,
      window_id: header?.window_id || null
    }
  };
}

async function main() {
  await readFrames();
  const result = resultOutput();
  const encoded = Buffer.from(JSON.stringify(result) + '\n', 'utf8');
  if (encoded.byteLength > OUTPUT_LIMIT) {
    const bounded = Buffer.from(JSON.stringify({
      protocol_version: 'bounded-worker-result.v1', process_status: 'LIMIT_REACHED',
      reason: 'worker result exceeds the unchanged 1 MiB output budget',
      protocol_error: { code: 'P24_OUTPUT_LIMIT', message: 'worker result exceeds the unchanged 1 MiB output budget' },
      input_measurements: result.input_measurements,
      resources: result.resources
    }) + '\n', 'utf8');
    process.stdout.write(bounded);
    return;
  }
  // The passed digest is the supervisor's expected END_WINDOW digest. Bind it to
  // what the receiver validated; it is an integrity pin, not producer authentication.
  if (expectedManifestDigest && result.input_measurements.final_window_manifest_digest !== expectedManifestDigest) {
    result.witness_verification = { status: 'INVALID', reason: 'supervisor_manifest_pin_mismatch', verified: false };
    result.witness = null;
    result.witness_delivery = { status: 'INCOMPLETE', reason: 'manifest_pin_mismatch', pages: [], manifest: null };
  }
  process.stdout.write(JSON.stringify(result) + '\n');
}

main().catch(error => {
  const result = { protocol_version: 'bounded-worker-result.v1', process_status: 'CRASHED', protocol_error: { code: 'P24_WORKER_UNHANDLED', message: error.message } };
  process.stdout.write(JSON.stringify(result) + '\n');
  process.exitCode = 1;
});
