'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { digest } = require('../canonical');
const { makeWindowFrames, WindowInputValidator, encodeFrames } = require('../phase-2.3/window-stream');
const { extractPositiveCountWitness, verifyCountWitness, refsByFact, headerScope, createWitnessAccumulator } = require('./witness');
const { runPhase23Oracle } = require('./oracle-runner');
const { runWitnessOracle } = require('./witness-oracle');
const { framesFromFixture } = require('../phase-2.3/fixture-adapter');
const { buildBenchmarkFixture } = require('../phase-1.5/fixtures');
const { runBoundedIpc } = require('./worker');

const MODULE_DIR = __dirname;
const FIXTURE_DIR = path.join(MODULE_DIR, 'fixtures');
const REPORT_DIR = path.resolve(MODULE_DIR, '../../../artifacts/research-reports/phase-2.4');
const OUTPUT_DIR = process.argv[2] ? path.resolve(process.argv[2]) : FIXTURE_DIR;

function writeJson(file, value) { fs.writeFileSync(path.join(OUTPUT_DIR, file), JSON.stringify(value, null, 2) + '\n'); }

function verifiedSample() {
  const facts = Array.from({ length: 8 }, (_, index) => ({
    event_id: `sample-event-${index}`, fact_id: `sample-fact-${index}`,
    operation_identity: { kind: 'item_id', id: `sample-operation-${index}` },
    collection_sequence_number: index + 1, observation_status: 'MOCK',
    capture_coverage: ['COMPLETE', 'metadata', false, false, false],
    trust_status: 'SYNTHETIC_ASSUMED', evidence_integrity_status: 'VERIFIED'
  }));
  const sourceContractId = 'agenzer.synthetic_fixture/common-event-0.2.0/adapter-1.0.0';
  const frames = makeWindowFrames({
    windowId: 'phase-2.4-sample-window',
    scope: { session_id: 'sample-session', source_type: 'agenzer.synthetic_fixture', connection_id: 'sample-connection', native_thread_id: 'sample-thread', turn_id: 'sample-turn' },
    sourceContractId, sourceContractVersion: '1.0.0',
    rule: { rule_id: 'P15-PER-TURN-DISTINCT-OPERATION-COUNT', rule_version: '1.0.0', max_operation_count: 2 },
    facts, chunkSize: 3
  });
  const accumulator = createWitnessAccumulator();
  const validator = new WindowInputValidator({ expectedManifestDigests: { 'phase-2.4-sample-window': frames.at(-1).manifest_digest }, minimizeTraceOnLimit: true, onFact: accumulator.accept });
  for (const bytes of encodeFrames(frames)) validator.feed(bytes);
  const extraction = extractPositiveCountWitness(validator, { candidateOperations: accumulator.operations, observedDistinctOperationCount: validator.operations.size, manifestDigest: validator.finalManifestDigest });
  const header = validator.header;
  const verification = verifyCountWitness(extraction.witness, {
    windowStatus: validator.state, conflictCount: validator.conflicts.length,
    expected: {
      ast_version: 'model-b-rule.v1', rule_id: header.rule.rule_id, rule_version: header.rule.rule_version,
      threshold: header.rule.max_operation_count, scope: headerScope(header), window_id: header.window_id,
      manifest_digest: validator.finalManifestDigest, header_digest: digest(header), collector_epochs: header.collector_epochs,
      source_contract_id: header.source_contract_id, source_contract_version: header.source_contract_version,
      contract_registry_version: header.contract_registry_version,
      derivation_rule_id: header.fact_projection.derivation_rule_id,
      derivation_rule_version: header.fact_projection.derivation_rule_version
    },
    evidenceRecords: refsByFact(validator, accumulator.operations)
  });
  return { witness: extraction.witness, verification, evidence_resolved_within_synthetic_fixture: true };
}

function ipcTestFixtures() {
  return {
    fixture_schema_version: 'phase-2.4-ipc-test-fixtures.v1',
    status: 'SYNTHETIC_ONLY',
    cases: [
      { case_id: 'valid-frame-stream', exercise: 'real child stdin/stdout', expected: 'COMPLETE' },
      { case_id: 'frame-limit-minus-one-exact-plus-one', exercise: 'single serialized frame cap, exact 64 KiB accepted, plus one rejected', expected: 'PASS' },
      { case_id: 'window-input-exact-plus-one', exercise: '4 MiB aggregate bytes includes header/end and line separators', expected: 'PASS' },
      { case_id: 'event-and-chunk-caps', exercise: '10,000 fact rows and 256 total chunks', expected: 'PASS' },
      { case_id: 'depth-32-and-33', exercise: 'structural JSON nesting cap', expected: 'PASS' },
      { case_id: 'digest-order-duplicate-missing-end', exercise: 'receiver protocol validation', expected: 'REJECT_OR_INCOMPLETE' },
      { case_id: 'backpressure-slow-consumer', exercise: 'write/drain telemetry and worker readable buffering', expected: 'PASS' },
      { case_id: 'slow-producer', exercise: 'one frame written at a time with bounded delay', expected: 'PASS' },
      { case_id: 'supervisor-abort', exercise: 'child termination and cleanup', expected: 'ABORTED' },
      { case_id: 'worker-crash', exercise: 'unexpected child termination', expected: 'CRASHED' },
      { case_id: 'wall-time-limit', exercise: 'worker deadline capped at 2 seconds', expected: 'TIMEOUT' },
      { case_id: 'output-limit', exercise: 'one MiB result ceiling and summary fallback', expected: 'LIMIT_REACHED' }
    ]
  };
}

function positiveIpcFrames() {
  const facts = Array.from({ length: 8 }, (_, index) => ({
    event_id: `ipc-sample-event-${index}`, fact_id: `ipc-sample-fact-${index}`,
    operation_identity: { kind: 'item_id', id: `ipc-sample-operation-${index}` },
    collection_sequence_number: index + 1, observation_status: 'MOCK',
    capture_coverage: ['COMPLETE', 'metadata', false, false, false],
    trust_status: 'SYNTHETIC_ASSUMED', evidence_integrity_status: 'VERIFIED'
  }));
  return makeWindowFrames({
    windowId: 'phase-2.4-ipc-sample-window',
    scope: { session_id: 'ipc-sample-session', source_type: 'agenzer.synthetic_fixture', connection_id: 'ipc-sample-connection', native_thread_id: 'ipc-sample-thread', turn_id: 'ipc-sample-turn' },
    sourceContractId: 'agenzer.synthetic_fixture/common-event-0.2.0/adapter-1.0.0', sourceContractVersion: '1.0.0',
    rule: { rule_id: 'P15-PER-TURN-DISTINCT-OPERATION-COUNT', rule_version: '1.0.0', max_operation_count: 2 }, facts, chunkSize: 3
  });
}

async function main() {
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  fs.mkdirSync(REPORT_DIR, { recursive: true });
  const phase23 = runPhase23Oracle();
  const witness = await runWitnessOracle();
  const sample = verifiedSample();
  const ipcOutput = await runBoundedIpc(positiveIpcFrames());
  const corpus = buildBenchmarkFixture(100);
  const protocolFrames = framesFromFixture(corpus, { chunkSize: 32 }).frames;
  const benchmarkSource = process.env.P24_BENCHMARK_JSON || '/private/tmp/phase-2.4-benchmark.json';
  const benchmark = fs.existsSync(benchmarkSource) ? JSON.parse(fs.readFileSync(benchmarkSource, 'utf8')) : null;
  const differential = benchmark ? {
    comparison: benchmark.comparison,
    same_rule_threshold: benchmark.rule.threshold,
    sample_count: benchmark.samples.length,
    benchmark_version: benchmark.benchmark_version
  } : { status: 'BENCHMARK_NOT_YET_RUN' };
  const artifacts = {
    'phase-2.3-oracle-results.json': phase23,
    'witness-oracle-results.json': witness,
    'verified-witness-sample.json': sample,
    'ipc-worker-result-sample.json': { supervisor: { status: ipcOutput.status, sender_input_bytes: ipcOutput.sender_input_bytes, output_bytes: ipcOutput.output_bytes, termination_reason: ipcOutput.termination_reason }, result: ipcOutput.result },
    'ipc-frame-sample.json': protocolFrames,
    'ipc-test-fixtures.json': ipcTestFixtures()
  };
  if (benchmark) {
    artifacts['benchmark-results.json'] = benchmark;
    artifacts['differential-results.json'] = differential;
  }
  for (const [name, data] of Object.entries(artifacts)) {
    writeJson(name, data);
    writeJsonToReport(name, data);
  }
  const reviewPackage = {
    package_version: 'phase-2.4-independent-review.v1',
    review_status: 'NOT_REVIEWED',
    created_from: {
      phase_2_3_oracle_version: phase23.oracle_schema_version,
      phase_2_3_fixture_count: phase23.oracle_case_count,
      phase_2_3_source_digest: phase23.source_digest,
      witness_oracle_version: witness.oracle_schema_version,
      witness_fixture_count: witness.oracle_case_count,
      witness_source_digest: witness.source_digest,
      benchmark_samples: benchmark?.samples.length || 0
    },
    phase_2_3_oracle: phase23,
    witness_oracle: witness,
    verified_witness_sample: sample,
    benchmark_summary: differential,
    producer_authentication: 'NOT_ESTABLISHED',
    consumer_receipt: 'NOT_ESTABLISHED'
  };
  writeJson('independent-review-package.json', reviewPackage);
  writeJsonToReport('independent-review-package.json', reviewPackage);
}

function writeJsonToReport(name, value) { fs.writeFileSync(path.join(REPORT_DIR, name), JSON.stringify(value, null, 2) + '\n'); }

if (require.main === module) main().catch(error => { process.stderr.write(error.stack + '\n'); process.exitCode = 1; });

module.exports = { main, verifiedSample, ipcTestFixtures };
