'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { digest, stableStringify } = require('../packages/rule-eval-lab/canonical');
const { buildBenchmarkFixture, buildFixtureSpecs } = require('../packages/rule-eval-lab/phase-1.5/fixtures');
const { runOfflineReplay } = require('../packages/rule-eval-lab/phase-1.5/replay');
const { framesFromFixture } = require('../packages/rule-eval-lab/phase-2.3/fixture-adapter');
const { WindowInputValidator, encodeFrames, makeChunk, assessIncrementalCompatibility, DEFAULT_LIMITS } = require('../packages/rule-eval-lab/phase-2.3/window-stream');
const { assessIncrementalApproval } = require('../packages/rule-eval-lab/phase-2.3/approval-analysis');
const { deliveryRecordsFromCountResult, makeEvidenceDelivery, verifyEvidenceDelivery, sealEvidenceRecord, validateReferenceGraph, EvidenceDeliveryReceiver } = require('../packages/rule-eval-lab/phase-2.3/evidence-delivery');
const { runFixedCorpusWorker } = require('../packages/rule-eval-lab/phase-2.3/worker');
const wholeWindowOracle = require('../packages/rule-eval-lab/phase-2.3/fixtures/whole-window-oracle.json');

function resealFrames(frames) {
  for (const frame of frames) {
    if (frame.type === 'FACT_CHUNK' || frame.type === 'GAP_CHUNK') {
      frame.byte_count = Buffer.byteLength(stableStringify(frame.facts || frame.gaps), 'utf8');
      const body = { ...frame }; delete body.digest;
      frame.digest = digest(body);
    }
  }
  const end = frames.at(-1);
  end.header_digest = digest(frames[0]);
  end.chunk_digests = frames.slice(1, -1).map(frame => frame.digest);
  end.manifest_digest = digest({ window_id: end.window_id, header_digest: end.header_digest, chunk_digests: end.chunk_digests, event_count: end.event_count, gap_count: end.gap_count, coverage: end.coverage });
  return frames;
}

function runFrames(frames, { expected = true, limits = {} } = {}) {
  const end = frames.at(-1);
  const expectedManifestDigests = expected ? { [end.window_id]: end.manifest_digest } : {};
  const validator = new WindowInputValidator({ expectedManifestDigests, ...limits });
  for (const frame of encodeFrames(frames)) validator.feed(frame);
  return { validator, result: validator.result().result };
}

function fixture(id) { return buildFixtureSpecs().find(item => item.fixture_id === id); }

test('supported Model B compatibility is versioned; unknown operators are not false', () => {
  assert.deepEqual(assessIncrementalCompatibility({ schema_version: 'model-b-rule.v1', rule_id: 'P15-PER-TURN-DISTINCT-OPERATION-COUNT', version: '1.0.0' }).status, 'SUPPORTED_WITH_STATE_GROWTH');
  assert.equal(assessIncrementalCompatibility({ schema_version: 'model-b-rule.v1', rule_id: 'APPROVAL-GATE', version: '1.0.0' }).status, 'UNSUPPORTED');
});

test('independent oracle fixture has the complete 29-case contract and remains NOT_REVIEWED', () => {
  assert.equal(wholeWindowOracle.cases.length, 29);
  assert.equal(wholeWindowOracle.review_status, 'NOT_REVIEWED');
  for (const item of wholeWindowOracle.cases) {
    for (const key of ['fixture_id', 'input', 'expected_truth', 'expected_status', 'expected_evidence', 'expected_coverage', 'expected_delivery', 'actual_result', 'diff', 'review_status']) assert.ok(Object.hasOwn(item, key), `${item.fixture_id} missing ${key}`);
    assert.equal(item.review_status, 'NOT_REVIEWED');
  }
});

test('incremental count preserves canonical Model B truth, status, and unresolved evidence for synthetic fixtures', () => {
  for (const current of [fixture('count-within-limit'), fixture('count-over-limit'), fixture('missing-operation-id')]) {
    const { frames, expectedManifestDigest } = framesFromFixture(current, { chunkSize: 1 });
    const validator = new WindowInputValidator({ expectedManifestDigests: { [current.fixture_id]: expectedManifestDigest } });
    for (const bytes of encodeFrames(frames)) validator.feed(bytes);
    const incremental = validator.result().result;
    const canonical = runOfflineReplay(current).analysis_results[0];
    assert.equal(incremental.truth_value, canonical.truth_value, current.fixture_id);
    assert.equal(incremental.evaluation_status, canonical.evaluation_status, current.fixture_id);
    assert.deepEqual(incremental.evidence_refs.map(ref => ref.fact_id).sort(), canonical.evidence_refs.map(ref => ref.fact_id).sort());
    assert.equal(incremental.trust.source_authenticity, 'UNVERIFIED');
  }
});

test('100, 1,000, and 10,000 event windows match whole-window Model B within the unchanged 4 MiB input budget', () => {
  for (const size of [100, 1000, 10000]) {
    const current = buildBenchmarkFixture(size);
    const { frames, expectedManifestDigest } = framesFromFixture(current, { chunkSize: 128 });
    const validator = new WindowInputValidator({ expectedManifestDigests: { [current.fixture_id]: expectedManifestDigest } });
    for (const bytes of encodeFrames(frames)) validator.feed(bytes);
    const incremental = validator.result().result;
    const canonical = runOfflineReplay(current).analysis_results[0];
    assert.equal(incremental.truth_value, canonical.truth_value, `N=${size}`);
    assert.equal(incremental.evaluation_status, canonical.evaluation_status, `N=${size}`);
    assert.deepEqual(incremental.evidence_refs.map(ref => ref.fact_id).sort(), canonical.evidence_refs.map(ref => ref.fact_id).sort());
    assert.ok(validator.totalInputBytes <= DEFAULT_LIMITS.maxTotalInputBytes, `N=${size}`);
    assert.equal(incremental.resource_usage.retained_event_objects, 0);
    assert.equal(incremental.resource_usage.retained_fact_payloads, 0);
  }
});

test('chunk boundary and partition changes preserve the same ordered whole-window result', () => {
  const current = buildBenchmarkFixture(1000);
  const results = [7, 64, 128].map(chunkSize => {
    const { frames } = framesFromFixture(current, { chunkSize });
    return runFrames(frames).result;
  });
  assert.ok(results.every(result => result.truth_value === 'UNKNOWN' && result.evaluation_status === 'LIMIT_REACHED'));
  assert.ok(results.every(result => stableStringify(result.evidence_refs.map(ref => ref.fact_id).sort()) === stableStringify(results[0].evidence_refs.map(ref => ref.fact_id).sort())));
});

test('a duplicate operation identity is counted once while provenance references are retained', () => {
  const current = fixture('count-within-limit');
  const { frames, expectedManifestDigest } = framesFromFixture(current, { chunkSize: 1 });
  const eventChunks = frames.filter(frame => frame.type === 'FACT_CHUNK');
  const first = eventChunks[0].facts[0];
  const second = eventChunks[1].facts[0];
  second.operation_identity = structuredClone(first.operation_identity);
  resealFrames(frames);
  const validator = new WindowInputValidator({ expectedManifestDigests: { [current.fixture_id]: frames.at(-1).manifest_digest } });
  for (const bytes of encodeFrames(frames)) validator.feed(bytes);
  const result = validator.result().result;
  assert.equal(result.distinct_operation_count_lower_bound, 1);
  assert.equal(result.evidence_refs.length, 2);
  assert.equal(result.truth_value, 'FALSE');
  assert.ok(expectedManifestDigest);
});

test('unknown identity, untrusted facts, and conflicts never become a distinct operation or a closed-world false', () => {
  const current = fixture('count-within-limit');
  for (const mutation of [
    row => { row.operation_identity = null; },
    row => { row.trust_status = 'UNVERIFIED'; },
    row => { row.conflict = true; }
  ]) {
    const { frames } = framesFromFixture(current, { chunkSize: 2 });
    const changedFact = frames.find(frame => frame.type === 'FACT_CHUNK').facts[0];
    const changedFactId = changedFact.fact_id;
    mutation(changedFact);
    resealFrames(frames);
    const { validator, result } = runFrames(frames);
    assert.ok(['UNKNOWN', 'TRUE'].includes(result.truth_value));
    assert.notEqual(result.truth_value, 'FALSE');
    assert.ok(result.evidence_refs.some(ref => ref.fact_id === changedFactId));
    if (result.conflicts.length) assert.equal(result.evaluation_status, 'CONFLICT');
    assert.equal(validator.state, 'COMPLETE');
  }
});

test('positive trusted lower-bound violation remains TRUE / PARTIAL without a complete seal', () => {
  const current = fixture('count-over-limit');
  const { frames } = framesFromFixture(current, { chunkSize: 2 });
  frames.at(-1).coverage.state = 'UNKNOWN';
  frames.at(-1).coverage.closed_world = false;
  resealFrames(frames);
  const { result } = runFrames(frames);
  assert.equal(result.truth_value, 'TRUE');
  assert.equal(result.evaluation_status, 'PARTIAL');
  assert.equal(result.coverage.synthetic_seal_verified, false);
});

test('complete-looking coverage without an externally pinned synthetic manifest cannot justify FALSE', () => {
  const current = fixture('count-within-limit');
  const { frames } = framesFromFixture(current);
  const { result } = runFrames(frames, { expected: false });
  assert.equal(result.truth_value, 'UNKNOWN');
  assert.equal(result.evaluation_status, 'PARTIAL');
  assert.equal(result.coverage.synthetic_seal_verified, false);
});

test('window seal binds BEGIN_WINDOW and the pinned manifest rejects a rehashed rule replacement', () => {
  const current = fixture('count-within-limit');
  const original = framesFromFixture(current).frames;
  const pinnedManifestDigest = original.at(-1).manifest_digest;
  const directReplacement = structuredClone(original);
  directReplacement[0].rule.max_operation_count += 100;
  const firstValidator = new WindowInputValidator({ expectedManifestDigests: { [current.fixture_id]: pinnedManifestDigest } });
  assert.throws(() => {
    for (const bytes of encodeFrames(directReplacement)) firstValidator.feed(bytes);
  }, error => error.code === 'P23_HEADER_DIGEST_MISMATCH');
  assert.notEqual(firstValidator.windowResult?.truth_value, 'FALSE');

  const rehashedReplacement = structuredClone(original);
  rehashedReplacement[0].rule.max_operation_count += 100;
  resealFrames(rehashedReplacement);
  const secondValidator = new WindowInputValidator({ expectedManifestDigests: { [current.fixture_id]: pinnedManifestDigest } });
  assert.throws(() => {
    for (const bytes of encodeFrames(rehashedReplacement)) secondValidator.feed(bytes);
  }, error => error.code === 'P23_EXPECTED_MANIFEST_MISMATCH');
  assert.notEqual(secondValidator.windowResult?.truth_value, 'FALSE');
});

test('gap evidence and incomplete ledgers prevent negative claims; known positive lower bound remains partial true', () => {
  const current = fixture('count-within-limit');
  const { frames } = framesFromFixture(current);
  frames.at(-1).coverage.state = 'GAPPED';
  frames.at(-1).coverage.closed_world = false;
  const chunk = makeChunk({ type: 'GAP_CHUNK', window_id: frames[0].window_id, chunk_index: 0, scope: frames[0].scope, source_contract_id: frames[0].source_contract_id, source_contract_version: frames[0].source_contract_version, collector_epoch: frames[0].collector_epochs[0], records: [{ ledger_status: 'VALID', collector_epoch: frames[0].collector_epochs[0], gap_id: 'gap-1', reason: 'synthetic test gap', session_id: frames[0].scope.session_id, source_type: frames[0].scope.source_type, source_contract_id: frames[0].source_contract_id }] });
  frames.splice(-1, 0, chunk);
  frames.at(-1).gap_count = 1;
  frames.at(-1).gap_chunk_count = 1;
  resealFrames(frames);
  const { result } = runFrames(frames);
  assert.equal(result.truth_value, 'UNKNOWN');
  assert.equal(result.coverage.state, 'GAPPED');
});

test('MISSING and RECOVERY_FAILED Gap Ledgers cannot be treated as an empty gap set', () => {
  const current = fixture('count-within-limit');
  for (const ledgerStatus of ['MISSING', 'RECOVERY_FAILED']) {
    const { frames } = framesFromFixture(current);
    if (ledgerStatus !== 'MISSING') {
      const chunk = makeChunk({ type: 'GAP_CHUNK', window_id: frames[0].window_id, chunk_index: 0, scope: frames[0].scope, source_contract_id: frames[0].source_contract_id, source_contract_version: frames[0].source_contract_version, collector_epoch: frames[0].collector_epochs[0], records: [], ledgerStatus });
      frames.splice(-1, 0, chunk);
      frames.at(-1).gap_chunk_count = 1;
    }
    frames.at(-1).coverage.gap_ledger_status = ledgerStatus;
    resealFrames(frames);
    const { result } = runFrames(frames);
    assert.equal(result.truth_value, 'UNKNOWN', ledgerStatus);
    assert.equal(result.evaluation_status, 'PARTIAL', ledgerStatus);
    assert.equal(result.coverage.synthetic_seal_verified, false, ledgerStatus);
  }
});

test('missing END_WINDOW, ABORT, truncated JSON, and premature EOF remain incomplete', () => {
  const current = buildBenchmarkFixture(3);
  const { frames } = framesFromFixture(current);
  const missingEnd = frames.slice(0, -1);
  const validator = new WindowInputValidator();
  for (const bytes of encodeFrames(missingEnd)) validator.feed(bytes);
  assert.equal(validator.finishInput().result.evaluation_status, 'PARTIAL');
  assert.equal(validator.result().result.truth_value, 'UNKNOWN');

  const aborted = new WindowInputValidator();
  aborted.feed(Buffer.from(JSON.stringify(frames[0]) + '\n'));
  aborted.feed(Buffer.from(JSON.stringify({ protocol_version: frames[0].protocol_version, type: 'ABORT', window_id: frames[0].window_id }) + '\n'));
  assert.equal(aborted.state, 'ABORTED');
  assert.equal(aborted.result().result.truth_value, 'UNKNOWN');

  const truncated = new WindowInputValidator();
  truncated.feed(Buffer.from('{"protocol_version":"bounded-window-input.v1"'));
  assert.throws(() => truncated.finishInput(), { code: 'P23_TRUNCATED_JSON' });
  const malformed = new WindowInputValidator();
  assert.throws(() => malformed.feed(Buffer.from('{nope}\n')), { code: 'P23_JSON_INVALID' });
});

test('all frames in one bounded transport buffer and byte-fragmented JSON are both parsed safely', () => {
  const current = buildBenchmarkFixture(100);
  const { frames, expectedManifestDigest } = framesFromFixture(current, { chunkSize: 5 });
  const allBytes = Buffer.concat(encodeFrames(frames));
  const bulk = new WindowInputValidator({ expectedManifestDigests: { [current.fixture_id]: expectedManifestDigest } });
  bulk.feed(allBytes);
  assert.equal(bulk.result().result.truth_value, 'FALSE');
  const fragmented = new WindowInputValidator({ expectedManifestDigests: { [current.fixture_id]: expectedManifestDigest } });
  for (let offset = 0; offset < allBytes.length; offset += 11) fragmented.feed(allBytes.subarray(offset, offset + 11));
  assert.equal(fragmented.result().result.truth_value, 'FALSE');
  assert.ok(fragmented.buffer.length <= DEFAULT_LIMITS.maxFrameBytes);
});

test('frame, total-byte, event, state, and reference budgets stop explicitly', () => {
  const current = buildBenchmarkFixture(100);
  const { frames } = framesFromFixture(current, { chunkSize: 8 });
  const encoded = encodeFrames(frames);
  const frameLimited = new WindowInputValidator({ maxFrameBytes: 128 });
  assert.throws(() => frameLimited.feed(encoded[0]), { status: 'LIMIT_REACHED' });
  const totalLimited = new WindowInputValidator({ maxTotalInputBytes: 512 });
  assert.throws(() => totalLimited.feed(Buffer.concat(encoded)), { code: 'P23_TOTAL_INPUT_LIMIT' });
  const eventLimited = new WindowInputValidator({ maxEvents: 10 });
  assert.throws(() => { for (const bytes of encoded) eventLimited.feed(bytes); }, { status: 'LIMIT_REACHED' });
  assert.equal(totalLimited.state, 'LIMIT_REACHED');
});

test('chunk sequence, duplicate, missing, count, byte count, digest, source, and session violations are rejected', () => {
  const current = buildBenchmarkFixture(20);
  const cases = [
    ['reordered', frames => { [frames[1], frames[2]] = [frames[2], frames[1]]; }],
    ['missing', frames => { frames.splice(2, 1); }],
    ['duplicate', frames => { frames.splice(2, 0, structuredClone(frames[1])); }],
    ['count', frames => { frames[1].event_count++; }],
    ['bytes', frames => { frames[1].byte_count++; }],
    ['digest', frames => { frames[1].digest = 'bad'; }],
    ['source', frames => { frames[1].source_contract_version = '9.9.9'; resealFrames(frames); }],
    ['cross-source', frames => { frames[1].source_contract_id = 'codex_hook/common-event-0.2.0/adapter-0.1.0'; resealFrames(frames); }],
    ['cross-session', frames => { frames[1].facts[0].session_id = 'other-session'; resealFrames(frames); }],
    ['unknown-epoch', frames => { frames[1].collector_epoch = 'unlisted-epoch'; resealFrames(frames); }]
  ];
  for (const [name, mutate] of cases) {
    const { frames } = framesFromFixture(current, { chunkSize: 10 });
    mutate(frames);
    const validator = new WindowInputValidator({ expectedManifestDigests: { [current.fixture_id]: frames.at(-1).manifest_digest } });
    assert.throws(() => { for (const bytes of encodeFrames(frames)) validator.feed(bytes); }, undefined, name);
    assert.notEqual(validator.state, 'COMPLETE', name);
  }
});

test('unsupported protocol, source contract version, rule and duplicate fact identities are not evaluated', () => {
  const current = buildBenchmarkFixture(5);
  const mutations = [
    frames => { frames[0].protocol_version = 'future'; },
    frames => { frames[0].contract_registry_version = 'unknown'; },
    frames => { frames[0].rule.rule_id = 'UNSUPPORTED'; },
    frames => { frames[1].facts[1].fact_id = frames[1].facts[0].fact_id; resealFrames(frames); }
  ];
  for (const [index, mutate] of mutations.entries()) {
    const { frames } = framesFromFixture(current, { chunkSize: 5 });
    mutate(frames);
    const validator = new WindowInputValidator();
    if (index === 3) {
      for (const bytes of encodeFrames(frames)) validator.feed(bytes);
      assert.equal(validator.result().result.evaluation_status, 'CONFLICT');
      assert.equal(validator.result().result.truth_value, 'UNKNOWN');
      continue;
    }
    assert.throws(() => { for (const bytes of encodeFrames(frames)) validator.feed(bytes); });
    assert.notEqual(validator.result().result?.truth_value, 'FALSE');
  }
});

test('approval correlation remains UNKNOWN/UNSUPPORTED without native causal order and exact policy linkage', () => {
  const fixtureContract = fixture('count-within-limit').analysis_targets[0].contract_id;
  for (const position of ['before', 'after', 'different-chunk', 'different-epoch', 'different-session', 'unknown-native-order']) {
    const result = assessIncrementalApproval({
      sourceContractId: fixtureContract,
      request: { request_id: 'req', session_id: position === 'different-session' ? 's2' : 's1', source_contract_id: fixtureContract, epoch_id: 'e1', collection_position: position === 'before' ? 1 : 2 },
      response: { request_id: 'req', operation_key: 'op', policy_id: 'p', policy_version: '1', channel: 'ui', actor_id: 'a', decision: 'allow' },
      operation: { operation_key: 'op', session_id: 's1', source_contract_id: fixtureContract, epoch_id: position === 'different-epoch' ? 'e2' : 'e1' }
    });
    assert.equal(result.truth_value, 'UNKNOWN');
    assert.equal(result.collection_order_used_as_causality, false);
  }
});

test('evidence pages preserve scope, provenance and references; producer completion is not receipt', () => {
  const refs = Array.from({ length: 100 }, (_, index) => ({ event_id: `ev-${index}`, fact_id: `fact-${index}`, operation_identity: { kind: 'item_id', id: 'op-1' }, predicate_id: 'ToolStarted@1.0.0', source_type: 'codex_exec_json', source_contract_id: 'contract-1', source_contract_version: '0.1.0', evidence_role: 'counted-operation', derivation_rule_id: 'P15-TOOL-START-REPORTED', derivation_rule_version: '1.0.0', event_type: 'TOOL_STARTED', collection_sequence_number: index + 1, observation_status: 'MOCK', capture_coverage: { state: 'COMPLETE', capture_mode: 'metadata', redacted: false, truncated: false, gap: false }, trust_status: 'SYNTHETIC_ASSUMED', evidence_integrity_status: 'VERIFIED' }));
  const result = { result_id: 'r-1', window_id: 'w-1', rule_id: 'count', rule_version: '1', truth_value: 'FALSE', evaluation_status: 'EVALUATED', distinct_operation_count_lower_bound: 1, operation_count_limit: 2, completeness: 'COMPLETE', trust: { trust_domain: 'SYNTHETIC_TEST_ONLY', source_authenticity: 'UNVERIFIED', authenticity_claim: false, unresolved_identity_count: 0, untrusted_fact_count: 0 }, unresolved_conditions: [], conflicts: [], evidence_refs: refs, coverage: { state: 'COMPLETE_FOR_DECLARED_SCOPE', closed_world: true } };
  const scope = { session_id: 's-1', source_type: 'codex_exec_json', native_thread_id: 't-1', turn_id: 'turn-1' };
  const generated = deliveryRecordsFromCountResult({ result, scope, sourceContractId: 'contract-1', sourceContractVersion: '0.1.0' });
  assert.equal(generated.status, 'READY');
  const delivery = makeEvidenceDelivery({ analysisId: 'a-1', windowId: 'w-1', resultId: 'r-1', records: generated.records });
  assert.equal(delivery.status, 'PRODUCER_COMPLETE');
  const deliveredRecords = delivery.pages.flatMap(page => page.records);
  const deliveredEvent = deliveredRecords.find(record => record.record_type === 'EVENT');
  const deliveredFact = deliveredRecords.find(record => record.record_type === 'FACT');
  const deliveredTrust = deliveredRecords.find(record => record.record_type === 'TRUST');
  const deliveredResult = deliveredRecords.find(record => record.record_type === 'RULE_RESULT');
  assert.equal(deliveredEvent.payload.collection_sequence_number, 1);
  assert.equal(deliveredEvent.payload.event_type, 'TOOL_STARTED');
  assert.deepEqual(deliveredEvent.payload.capture_coverage, refs[0].capture_coverage);
  assert.equal(deliveredFact.payload.derivation_rule_id, 'P15-TOOL-START-REPORTED');
  assert.equal(deliveredFact.payload.predicate_id, 'ToolStarted@1.0.0');
  assert.deepEqual(deliveredFact.payload.operation_identity, refs[0].operation_identity);
  assert.equal(deliveredTrust.payload.source_authenticity, 'UNVERIFIED');
  assert.equal(deliveredTrust.payload.authenticity_claim, false);
  assert.equal(deliveredResult.payload.truth_value, 'FALSE');
  assert.equal(deliveredResult.payload.evaluation_status, 'EVALUATED');
  assert.equal(deliveredResult.payload.distinct_operation_count_lower_bound, 1);
  assert.equal(deliveredResult.payload.operation_count_limit, 2);
  const verified = verifyEvidenceDelivery(delivery, { expectedManifestDigest: delivery.manifest.manifest_digest });
  assert.equal(verified.status, 'VERIFIED');
  assert.equal(verified.delivery_complete, true);
  assert.equal(verifyEvidenceDelivery(delivery).status, 'SELF_CONSISTENT');
  assert.equal(delivery.consumer_receipt, 'NOT_IMPLEMENTED');
  assert.ok(delivery.pages.every(page => page.page_bytes <= 64 * 1024));
  assert.ok(delivery.total_bytes_including_manifest <= 1024 * 1024);
  const receiver = new EvidenceDeliveryReceiver({ analysisId: 'a-1', windowId: 'w-1', resultId: 'r-1', expectedManifestDigest: delivery.manifest.manifest_digest });
  for (const page of delivery.pages) receiver.receivePage(page);
  assert.equal(receiver.receiveManifest(delivery.manifest).state, 'COMPLETE');
  const cancelled = new EvidenceDeliveryReceiver({ analysisId: 'a-1', windowId: 'w-1', resultId: 'r-1', expectedManifestDigest: delivery.manifest.manifest_digest });
  cancelled.receivePage(delivery.pages[0]);
  assert.equal(cancelled.cancel().state, 'ABORTED');
  const retry = new EvidenceDeliveryReceiver({ analysisId: 'a-1', windowId: 'w-1', resultId: 'r-1', expectedManifestDigest: delivery.manifest.manifest_digest });
  for (const page of delivery.pages) retry.receivePage(page);
  assert.equal(retry.receiveManifest(delivery.manifest).state, 'COMPLETE');
});

test('delivery detects missing, duplicate, reordered, conflicting pages and invalid manifests', () => {
  const refs = Array.from({ length: 100 }, (_, index) => ({ event_id: `ev-${index}`, fact_id: `fact-${index}` }));
  const result = { result_id: 'r-2', window_id: 'w-2', rule_id: 'count', rule_version: '1', truth_value: 'FALSE', evaluation_status: 'EVALUATED', unresolved_conditions: [], conflicts: [], evidence_refs: refs, coverage: { state: 'COMPLETE_FOR_DECLARED_SCOPE', closed_world: true } };
  const records = deliveryRecordsFromCountResult({ result, scope: { session_id: 's', source_type: 'x' }, sourceContractId: 'c', sourceContractVersion: '1' }).records;
  const delivery = makeEvidenceDelivery({ analysisId: 'a', windowId: 'w-2', resultId: 'r-2', records, limits: { maxPageBytes: 20000 } });
  assert.equal(delivery.status, 'PRODUCER_COMPLETE');
  assert.ok(delivery.pages.length > 1, JSON.stringify({ status: delivery.status, reason: delivery.reason, pages: delivery.pages.length, caps: delivery.caps }));
  for (const edit of [
    copy => { copy.pages.pop(); },
    copy => { [copy.pages[0], copy.pages[1]] = [copy.pages[1], copy.pages[0]]; },
    copy => { copy.pages.splice(1, 0, structuredClone(copy.pages[0])); },
    copy => { copy.pages[0].records[0].payload.tampered = true; },
    copy => { copy.manifest.manifest_digest = 'bad'; }
  ]) {
    const copy = structuredClone(delivery);
    edit(copy);
    assert.notEqual(verifyEvidenceDelivery(copy).status, 'VERIFIED');
  }
  const missingFinal = new EvidenceDeliveryReceiver({ analysisId: 'a', windowId: 'w-2', resultId: 'r-2', expectedManifestDigest: delivery.manifest.manifest_digest });
  for (const page of delivery.pages.slice(0, -1)) missingFinal.receivePage(page);
  assert.equal(missingFinal.receiveManifest(delivery.manifest).state, 'INVALID');
  const duplicatePage = new EvidenceDeliveryReceiver({ analysisId: 'a', windowId: 'w-2', resultId: 'r-2', expectedManifestDigest: delivery.manifest.manifest_digest });
  duplicatePage.receivePage(delivery.pages[0]);
  assert.equal(duplicatePage.receivePage(delivery.pages[0]).state, 'INVALID');
  const reorderedPage = new EvidenceDeliveryReceiver({ analysisId: 'a', windowId: 'w-2', resultId: 'r-2', expectedManifestDigest: delivery.manifest.manifest_digest });
  assert.equal(reorderedPage.receivePage(delivery.pages[1]).state, 'INVALID');
  const timedOut = new EvidenceDeliveryReceiver({ analysisId: 'a', windowId: 'w-2', resultId: 'r-2', expectedManifestDigest: delivery.manifest.manifest_digest });
  assert.equal(timedOut.timeout().state, 'ABORTED');
});

test('reference resolver rejects missing, invalid, cross-session, cross-source and cross-epoch references', () => {
  const base = { record_type: 'EVENT', record_id: 'e', scope: { session_id: 's', source_contract_id: 'c', source_contract_version: '1', collector_epoch: 'x' }, references: [] };
  const target = sealEvidenceRecord({ record_type: 'FACT', record_id: 'f', scope: base.scope, references: [], payload: {} });
  for (const [scope, reason] of [
    [{ ...base.scope, session_id: 's2' }, 'cross_scope_reference:session_id'],
    [{ ...base.scope, source_contract_id: 'c2' }, 'cross_scope_reference:source_contract_id'],
    [{ ...base.scope, collector_epoch: 'y' }, 'cross_epoch_reference']
  ]) {
    const event = sealEvidenceRecord({ ...base, scope, references: [{ record_id: 'f', record_type: 'FACT', collector_epoch: 'x' }], payload: {} });
    assert.equal(validateReferenceGraph([event, target]).reason, reason);
  }
  const missing = sealEvidenceRecord({ ...base, references: [{ record_id: 'absent' }], payload: {} });
  assert.equal(validateReferenceGraph([missing]).reason, 'reference_missing');
  assert.equal(validateReferenceGraph([target, target]).reason, 'duplicate_record_id');
});

test('delivery byte, page and record budgets fail closed without returning a partial completed package', () => {
  const result = { result_id: 'r', window_id: 'w', rule_id: 'c', rule_version: '1', truth_value: 'FALSE', evaluation_status: 'EVALUATED', unresolved_conditions: [], conflicts: [], evidence_refs: [], coverage: { state: 'COMPLETE_FOR_DECLARED_SCOPE', closed_world: true } };
  const generated = deliveryRecordsFromCountResult({ result, scope: { session_id: 's', source_type: 'x' }, sourceContractId: 'c', sourceContractVersion: '1' });
  const limited = makeEvidenceDelivery({ analysisId: 'a', windowId: 'w', resultId: 'r', records: generated.records, limits: { maxTotalBytes: 128 } });
  assert.equal(limited.status, 'LIMIT_REACHED');
  assert.deepEqual(limited.pages, []);
  const tooMany = deliveryRecordsFromCountResult({ result: { ...result, evidence_refs: Array.from({ length: 4000 }, (_, i) => ({ event_id: `e${i}`, fact_id: `f${i}` })) }, scope: { session_id: 's', source_type: 'x' }, sourceContractId: 'c', sourceContractVersion: '1' });
  assert.equal(tooMany.status, 'LIMIT_REACHED');
});

test('fixed corpus worker rejects arbitrary identifiers and respects existing caps', () => {
  assert.deepEqual(runFixedCorpusWorker('../../etc/passwd').status, 'INVALID');
  const result = runFixedCorpusWorker('synthetic-count-100');
  assert.equal(result.status, 'COMPLETED');
  assert.ok(result.input_bytes < DEFAULT_LIMITS.maxTotalInputBytes);
  assert.ok(result.output_bytes <= 1024 * 1024);
  assert.equal(result.result.truth_value, 'FALSE');
  assert.equal(result.result.source_authenticity, 'UNVERIFIED');
});

test('fixed 10,000-event corpus run stays inside frame and total input budgets; memory telemetry is child-local', () => {
  const result = runFixedCorpusWorker('synthetic-count-10000');
  assert.equal(result.status, 'COMPLETED');
  assert.ok(result.result.accepted_input_bytes <= 4 * 1024 * 1024);
  assert.equal(result.result.event_count, 10000);
  assert.equal(result.result.retained_event_objects, 0);
  assert.equal(result.result.source_authenticity, 'UNVERIFIED');
  assert.ok(Number.isFinite(result.result.child_peak_rss_bytes));
});
