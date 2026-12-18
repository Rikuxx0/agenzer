'use strict';

const { buildBenchmarkFixture } = require('../phase-1.5/fixtures');
const { extractRuntimeFacts } = require('../phase-1.5/fact-adapter');
const { makeWindowFrames, WindowInputValidator, encodeFrames } = require('./window-stream');
const { FIXTURE_ALLOWLIST } = require('./worker');

const fixtureId = process.argv[2];
if (!Object.hasOwn(FIXTURE_ALLOWLIST, fixtureId)) process.exit(64);
const size = FIXTURE_ALLOWLIST[fixtureId];
const start = process.hrtime.bigint();
const fixture = buildBenchmarkFixture(size);
const extracted = extractRuntimeFacts(fixture.events);
const target = fixture.analysis_targets[0];
const policy = fixture.policies[0];
const contractId = target.contract_id;
const entries = extracted.facts.filter(entry => entry.fact.predicate === 'ToolStarted' && entry.fact.provenance.source_contract_id === contractId);
const rows = entries.map(entry => ({
  event_id: entry.evidence[0]?.event_id || entry.fact.provenance.event_ids[0],
  fact_id: entry.fact.fact_id,
  operation_identity: entry.fact.arguments.operation_key.known ? (() => { const key = JSON.parse(entry.fact.arguments.operation_key.value); return { kind: key.correlation_kind, id: key.correlation_value }; })() : null,
  collection_sequence_number: entry.evidence[0]?.collection_sequence_number ?? null,
  observation_status: entry.evidence[0]?.observation_status || 'MOCK',
  capture_coverage: [entry.fact.coverage.state, entry.fact.coverage.capture_mode, entry.fact.coverage.redacted, entry.fact.coverage.truncated, entry.fact.coverage.gap],
  trust_status: 'SYNTHETIC_ASSUMED', evidence_integrity_status: 'VERIFIED'
}));
const frames = makeWindowFrames({
  windowId: fixture.fixture_id,
  scope: { session_id: target.scope.session_id.value, source_type: target.scope.source_type, connection_id: target.scope.connection_id?.known === true ? JSON.parse(target.scope.connection_id.value).connection_id : null, native_thread_id: JSON.parse(target.scope.thread_id.value).native_thread_id, turn_id: JSON.parse(target.scope.turn_id.value).turn_id },
  sourceContractId: contractId, sourceContractVersion: entries[0]?.source_contract_version,
  rule: { rule_id: 'P15-PER-TURN-DISTINCT-OPERATION-COUNT', rule_version: '1.0.0', max_operation_count: policy.max_operation_count },
  facts: rows, chunkSize: 128,
  coverage: { state: 'COMPLETE_FOR_DECLARED_SCOPE', closed_world: true, synthetic_seal: true, coverage_id: fixture.coverage_assertions[0].assertion_id, fields: fixture.coverage_assertions[0].fields, assertion_authority: fixture.coverage_assertions[0].assertion_authority, observation_window: fixture.coverage_assertions[0].observation_window, limitations: fixture.coverage_assertions[0].limitations }
});
const validator = new WindowInputValidator({ expectedManifestDigests: { [fixture.fixture_id]: frames.at(-1).manifest_digest } });
const rawFrames = encodeFrames(frames);
for (const frame of rawFrames) {
  const accepted = validator.feed(frame);
  if (validator.state === 'LIMIT_REACHED' || validator.state === 'INVALID') break;
}
const result = validator.result();
const usage = process.resourceUsage();
const output = {
  fixture_id: fixtureId, state: validator.state,
  truth_value: result.result?.truth_value || 'UNKNOWN', evaluation_status: result.result?.evaluation_status || 'UNSUPPORTED',
  event_count: result.result?.resource_usage?.event_count || 0,
  distinct_count: result.result?.distinct_operation_count_lower_bound || 0,
  retained_event_objects: result.result?.resource_usage?.retained_event_objects ?? null,
  retained_fact_payloads: result.result?.resource_usage?.retained_fact_payloads ?? null,
  accepted_input_bytes: validator.totalInputBytes,
  max_frame_bytes: Math.max(...rawFrames.map(frame => frame.byteLength)),
  heap_used_bytes: process.memoryUsage().heapUsed,
  child_peak_rss_bytes: process.platform === 'darwin' ? usage.maxRSS * 1024 : usage.maxRSS,
  user_cpu_ms: usage.userCPUTime / 1000, system_cpu_ms: usage.systemCPUTime / 1000,
  wall_time_ms: Number(process.hrtime.bigint() - start) / 1e6,
  source_authenticity: 'UNVERIFIED'
};
process.stdout.write(JSON.stringify(output));
