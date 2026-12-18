'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { stableStringify, digest } = require('../packages/rule-eval-lab/canonical');
const { buildTrustFixtures } = require('../packages/rule-eval-lab/phase-1.6/trust-fixtures');
const { getContractById } = require('../packages/rule-eval-lab/phase-1.5/source-contracts');
const { createGapRecord, appendGapLedgerRecord, recoverGapLedger, LEDGER_VERSION } = require('../packages/rule-eval-lab/phase-2.1/gap-ledger');
const { applyGapLedgerToFixture } = require('../packages/rule-eval-lab/phase-2.1/gap-coverage');
const { runTrustAwareReplay } = require('../packages/rule-eval-lab/phase-1.6/trust-replay');
const { projectTrustAwareReplay, reconstructProjection } = require('../packages/rule-eval-lab/phase-2.1/bounded-trust-projection');
const { launchBoundedChild, runFixtureWorker } = require('../packages/rule-eval-lab/phase-1.7/supervisor');
const { MAX_INPUT_BYTES, MAX_RESULT_BYTES } = require('../packages/rule-eval-lab/phase-1.7/worker');
const { clearObservedDeadWriterLock, classifyCrashRecovery } = require('../packages/rule-eval-lab/phase-2.2/crash-recovery');
const { createCollectorEpoch, verifyCollectorEpoch, validateEpochIdentitySet, compareEpochs } = require('../packages/rule-eval-lab/phase-2.2/epoch-contract');
const { correlateGapToWindow, correlateLedger, KNOWN_SEQUENCE_DOMAIN } = require('../packages/rule-eval-lab/phase-2.2/window-correlation');
const { encodeCompactProjection, decodeCompactProjection, streamCompactProjection, COMPACT_PROJECTION_VERSION } = require('../packages/rule-eval-lab/phase-2.2/compact-projection');
const { buildFixture } = require('../packages/rule-eval-lab/phase-2.1/benchmark');
const ORACLE = require('../packages/rule-eval-lab/phase-2.2/fixtures/crash-recovery-oracle.json');
const PROJECTION_ORACLE = require('../packages/rule-eval-lab/phase-2.2/fixtures/projection-oracle.json');

const TEMP = prefix => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const TIME = '2026-12-18T01:02:03.000Z';
const LEDGER_NAME = 'collection-gaps.jsonl';
const V4 = 'codex_app_server/common-event-0.2.0/adapter-0.3.0/contract-1.0.0';

function trustFixture(id = 'trusted-synthetic-source') {
  const result = buildTrustFixtures().find(row => row.fixture_id === id);
  assert.ok(result, `missing fixture ${id}`);
  return structuredClone(result);
}

function fixtureScope(fixture = trustFixture()) {
  const assertion = fixture.coverage_assertions[0];
  const thread = assertion.scope.thread_id?.known === false ? null : JSON.parse(assertion.scope.thread_id?.value || 'null');
  return {
    assertion,
    contract: getContractById(assertion.source_contract_id),
    sessionId: assertion.scope.session_id.value,
    connectionId: thread?.connection_id || null,
    nativeSessionId: thread?.native_thread_id || null
  };
}

function makeGap(fixture = trustFixture(), overrides = {}) {
  const part = fixtureScope(fixture);
  return createGapRecord({
    sourceType: part.contract.source_type,
    sourceContractId: part.contract.contract_id,
    sessionId: part.sessionId,
    connectionId: part.connectionId,
    nativeSessionId: part.nativeSessionId,
    turnId: null,
    collectorEpoch: 'epoch-p22-a',
    reason: 'OVERSIZED_JSONL_RECORD',
    observedAt: TIME,
    observedSequence: null,
    droppedInputRecordCount: 1,
    countPrecision: 'EXACT',
    detector: 'phase-2.2-synthetic-crash-harness',
    ...overrides
  });
}

function semanticWithoutTimings(value) {
  const result = structuredClone(value);
  delete result.timings_ms;
  if (result.resource_usage && Object.hasOwn(result.resource_usage, 'estimated_output_bytes_before_limit')) delete result.resource_usage.estimated_output_bytes_before_limit;
  return result;
}

function updateProjectionDigest(projection) {
  projection.root_digest = digest(projection.root);
  projection.projection_id = 'cp-' + digest({
    version: COMPACT_PROJECTION_VERSION,
    keyDictionaryId: projection.dictionaries.keys.dictionary_id,
    stringDictionaryId: projection.dictionaries.strings.dictionary_id,
    rootDigest: projection.root_digest,
    sourceSchemaVersion: projection.source_schema_version,
    fixtureId: projection.fixture_id
  });
}

async function crashAt(root, record, stageName) {
  const childPath = path.resolve(__dirname, '../packages/rule-eval-lab/phase-2.2/writer-crash-child.js');
  const child = spawn(process.execPath, [childPath, root, JSON.stringify(record), stageName], { shell: false, stdio: ['pipe', 'pipe', 'pipe'], env: { PATH: process.env.PATH || '', LANG: 'C', NODE_NO_WARNINGS: '1', TMPDIR: os.tmpdir() } });
  let stdout = '', stderr = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  const timeout = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 5000);
  try {
    while (!stdout.includes(`P22_READY ${stageName} `)) {
      if (child.exitCode !== null || child.signalCode !== null) throw new Error(`child exited before checkpoint: ${stderr || stdout}`);
      await Promise.race([once(child.stdout, 'data'), once(child, 'close').then(() => { throw new Error(`child closed before checkpoint: ${stderr || stdout}`); })]);
    }
    const match = stdout.match(new RegExp(`P22_READY ${stageName} (\\d+)`));
    const announcedPid = Number(match?.[1]);
    assert.ok(Number.isSafeInteger(child.pid) && child.pid > 1);
    assert.equal(announcedPid, child.pid, 'checkpoint PID must match the directly spawned research child');
    process.kill(child.pid, 0); // recheck only the exact process handle before signalling it
    assert.equal(child.kill('SIGKILL'), true, 'only the spawned research child should receive SIGKILL');
    const [code, signal] = await once(child, 'close');
    return { pid: child.pid, code, signal, stdout, stderr, termination_reason: signal || (code === 0 ? 'NORMAL_EXIT' : 'NONZERO_EXIT') };
  } finally { clearTimeout(timeout); }
}

test('crash recovery oracle contains 25 separate expected cases and no evaluator-derived expectations', () => {
  assert.equal(ORACLE.schema_version, 'phase-2.2-crash-recovery-oracle.v1');
  assert.equal(ORACLE.review_status, 'NOT_REVIEWED');
  assert.equal(ORACLE.cases.length, 25);
  assert.equal(new Set(ORACLE.cases.map(row => row.fixture_id)).size, 25);
  for (const row of ORACLE.cases) {
    for (const field of ['input_state', 'fault_point', 'expected_recovery', 'expected_coverage', 'expected_truth', 'expected_evaluation_status', 'expected_provenance', 'forbidden_inferences']) assert.ok(Object.hasOwn(row, field), `${row.fixture_id} missing ${field}`);
  }
  assert.equal(PROJECTION_ORACLE.schema_version, 'phase-2.2-projection-oracle.v1');
  assert.equal(PROJECTION_ORACLE.review_status, 'NOT_REVIEWED');
  assert.equal(PROJECTION_ORACLE.cases.length, 18);
});

test('child writer crash-point matrix clears only the observed dead writer lock and never overclaims power-loss durability', async t => {
  const fixture = trustFixture();
  const gap = makeGap(fixture);
  fixture.coverage_assertions[0].collector_epochs = [gap.collector_epoch];
  delete fixture.coverage_assertions[0].observation_window; // this crash oracle asserts scope-wide applicability only
  const checkpoints = [
    'RECORD_CONSTRUCTION_BEFORE_WRITE', 'RECORD_WRITE_STARTED', 'PARTIAL_RECORD_WRITTEN',
    'RECORD_WRITE_COMPLETED', 'RECORD_FSYNC_STARTED', 'RECORD_FSYNC_RETURNED',
    'COMMIT_WRITE_STARTED', 'PARTIAL_COMMIT_WRITTEN', 'COMMIT_WRITE_COMPLETED',
    'COMMIT_FSYNC_STARTED', 'COMMIT_FSYNC_RETURNED', 'LOCK_RELEASE_BEFORE_EXIT'
  ];
  for (const checkpoint of checkpoints) await t.test(checkpoint, async () => {
    const root = TEMP('agenzer-p22-crash-');
    try {
      const exit = await crashAt(root, gap, checkpoint);
      assert.equal(exit.signal, 'SIGKILL');
      const recovered = clearObservedDeadWriterLock(root, { pid: exit.pid, reason: exit.termination_reason }).recovery;
      assert.ok(['MISSING', 'EMPTY', 'INCOMPLETE', 'INVALID', 'VALID'].includes(recovered.status));
      const classification = classifyCrashRecovery(checkpoint, recovered);
      const expectedCommitted = ['COMMIT_FSYNC_RETURNED', 'LOCK_RELEASE_BEFORE_EXIT'].includes(checkpoint);
      if (expectedCommitted) assert.equal(classification, 'EXPECTED_COMMITTED');
      else if (['COMMIT_WRITE_COMPLETED', 'COMMIT_FSYNC_STARTED'].includes(checkpoint)) assert.equal(classification, 'RECOVERABLE_BUT_DURABILITY_UNPROVEN');
      else if (['PARTIAL_RECORD_WRITTEN', 'PARTIAL_COMMIT_WRITTEN'].includes(checkpoint) && recovered.status === 'INVALID') assert.equal(classification, 'CORRUPT');
      else assert.equal(classification, 'EXPECTED_INCOMPLETE');
      if (recovered.status === 'VALID') {
        assert.equal(recovered.durability_state, 'RECOVERABLE_BUT_DURABILITY_UNPROVEN');
        assert.equal(recovered.writer_durability_acknowledgment, 'NOT_STORED_IN_LEDGER');
      }
      const correlated = correlateLedger(recovered, [fixture.coverage_assertions[0]]);
      if (recovered.status === 'VALID' && recovered.gaps.length) assert.equal(correlated.rows[0].coverage, 'GAPPED');
      else assert.equal(correlated.rows[0].coverage, 'UNKNOWN');
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
});

test('fault injection distinguishes short writes, torn frames, fsync and lock failures, read failures, and corrupt commits', () => {
  const fixture = trustFixture();
  delete fixture.coverage_assertions[0].observation_window;
  const gap = makeGap(fixture);
  fixture.coverage_assertions[0].collector_epochs = [gap.collector_epoch];
  const rows = [];
  function recordCase(faultId, root, writerFn, recoveryFn = () => recoverGapLedger(root)) {
    let writerResult = 'SUCCESS';
    try { writerFn(); } catch (error) { writerResult = error.code || 'ERROR'; }
    const recovery = recoveryFn();
    const coverage = correlateLedger(recovery, [fixture.coverage_assertions[0]]);
    rows.push({ fault_id: faultId, writer_result: writerResult, ledger_bytes: fs.existsSync(path.join(root, LEDGER_NAME)) ? fs.statSync(path.join(root, LEDGER_NAME)).size : 0, recovery_result: recovery.status, coverage_result: coverage.rows[0].coverage, expected_behavior: ['VALID', 'GAPPED'].includes(recovery.status) ? 'preserve complete applicable gap as GAPPED' : 'do not assert complete coverage', actual_behavior: coverage.rows[0].coverage });
    return { recovery, coverage, writerResult };
  }
  const roots = [];
  const newRoot = () => { const root = TEMP('agenzer-p22-fault-'); roots.push(root); return root; };
  try {
    const shortRoot = newRoot();
    const descriptors = new Map();
    const shortIo = {
      openSync(file, ...args) { const fd = fs.openSync(file, ...args); descriptors.set(fd, String(file)); return fd; },
      writeSync(fd, buffer, offset, length, position) {
        if (Buffer.isBuffer(buffer) && descriptors.get(fd)?.endsWith(LEDGER_NAME)) return fs.writeSync(fd, buffer, offset, Math.min(length, 11), position);
        if (offset === undefined) return fs.writeSync(fd, buffer);
        return fs.writeSync(fd, buffer, offset, length, position);
      },
      closeSync(fd) { descriptors.delete(fd); return fs.closeSync(fd); }
    };
    const short = recordCase('SHORT_WRITE', shortRoot, () => appendGapLedgerRecord(shortRoot, gap, { io: shortIo }));
    assert.equal(short.writerResult, 'SUCCESS');
    assert.equal(short.recovery.status, 'VALID');
    assert.equal(short.recovery.gaps.length, 1);

    for (const [faultId, failAt, expected] of [
      ['PARTIAL_RECORD', 'partial-record', 'INVALID'],
      ['WRITE_EXCEPTION', 'write-error-record', 'EMPTY'],
      ['LOCK_ACQUISITION', 'lock-acquire', 'MISSING'],
      ['DIRECTORY_SYNC_EXCEPTION', 'directory-sync', 'MISSING']
    ]) {
      const root = newRoot();
      const current = recordCase(faultId, root, () => appendGapLedgerRecord(root, gap, { failAt }));
      assert.equal(current.recovery.status, expected, faultId);
      if (faultId !== 'LOCK_RELEASE_EXCEPTION') assert.equal(current.coverage.rows[0].coverage, 'UNKNOWN', faultId);
      else assert.equal(current.coverage.rows[0].coverage, 'UNKNOWN', faultId);
    }

    const lockReleaseRoot = newRoot();
    const lockReleaseIo = { unlinkSync(file) { if (String(file).endsWith('.lock')) { const error = new Error('injected lock release error'); error.code = 'EACCES'; throw error; } return fs.unlinkSync(file); } };
    const lockRelease = recordCase('LOCK_RELEASE_EXCEPTION', lockReleaseRoot, () => appendGapLedgerRecord(lockReleaseRoot, gap, { io: lockReleaseIo }));
    assert.equal(lockRelease.recovery.status, 'RECOVERY_FAILED');
    assert.equal(lockRelease.coverage.rows[0].coverage, 'UNKNOWN');

    for (const [faultId, failureIndex, expected] of [['RECORD_FSYNC_EXCEPTION', 1, 'INCOMPLETE'], ['COMMIT_FSYNC_EXCEPTION', 2, 'VALID']]) {
      const root = newRoot(), paths = new Map(); let ledgerSyncCount = 0;
      const adapter = {
        openSync(file, ...args) { const fd = fs.openSync(file, ...args); paths.set(fd, String(file)); return fd; },
        fsyncSync(fd) { if (paths.get(fd)?.endsWith(LEDGER_NAME) && ++ledgerSyncCount === failureIndex) { const error = new Error('injected fsync exception'); error.code = 'EIO'; throw error; } return fs.fsyncSync(fd); },
        closeSync(fd) { paths.delete(fd); return fs.closeSync(fd); }
      };
      const current = recordCase(faultId, root, () => appendGapLedgerRecord(root, gap, { io: adapter }));
      assert.equal(current.recovery.status, expected, faultId);
      assert.equal(current.coverage.rows[0].coverage, expected === 'VALID' ? 'GAPPED' : 'UNKNOWN');
      if (expected === 'VALID') assert.equal(current.recovery.durability_state, 'RECOVERABLE_BUT_DURABILITY_UNPROVEN');
    }

    const permissionRoot = newRoot();
    const permissionIo = { openSync(file, ...args) { if (String(file).endsWith('.lock')) { const error = new Error('injected permission error'); error.code = 'EACCES'; throw error; } return fs.openSync(file, ...args); } };
    const permission = recordCase('PERMISSION_ERROR', permissionRoot, () => appendGapLedgerRecord(permissionRoot, gap, { io: permissionIo }));
    assert.equal(permission.writerResult, 'EACCES');
    assert.equal(permission.coverage.rows[0].coverage, 'UNKNOWN');

    const readRoot = newRoot(); appendGapLedgerRecord(readRoot, gap);
    const read = recordCase('READ_FAILURE', readRoot, () => {}, () => recoverGapLedger(readRoot, { failAt: 'read' }));
    assert.equal(read.recovery.status, 'RECOVERY_FAILED');
    assert.equal(read.coverage.rows[0].coverage, 'UNKNOWN');

    for (const [faultId, mutate] of [
      ['MALFORMED_COMMIT', commit => '{bad-json\n'],
      ['DUPLICATE_COMMIT', commit => `${stableStringify(commit)}\n`],
      ['CHECKSUM_MISMATCH', commit => `${stableStringify({ ...commit, record_digest: '0'.repeat(64) })}\n`]
    ]) {
      const root = newRoot(); appendGapLedgerRecord(root, gap);
      const file = path.join(root, LEDGER_NAME);
      const lines = fs.readFileSync(file, 'utf8').trimEnd().split('\n');
      const commit = JSON.parse(lines[1]);
      const suffix = faultId === 'DUPLICATE_COMMIT' ? `${stableStringify(commit)}\n${mutate(commit)}` : mutate(commit);
      fs.writeFileSync(file, `${lines[0]}\n${suffix}`, { mode: 0o600 });
      const current = recordCase(faultId, root, () => {});
      assert.equal(current.recovery.status, 'INVALID', faultId);
      assert.equal(current.coverage.rows[0].coverage, 'UNKNOWN', faultId);
    }
  } finally { for (const root of roots) fs.rmSync(root, { recursive: true, force: true }); }
  assert.ok(rows.length >= 12);
});

test('coverage accepts gaps only from a fully recovered ledger and preserves Model B truth and status', () => {
  const target = trustFixture();
  const gap = makeGap(target);
  const complete = applyGapLedgerToFixture(target, { status: 'VALID', records: [gap] });
  assert.equal(complete.fixture.coverage_assertions[0].state, 'GAPPED');
  assert.deepEqual(complete.applied_gap_ids, [gap.gap_id]);

  for (const status of ['MISSING', 'EMPTY', 'INCOMPLETE', 'INVALID', 'CONFLICT', 'RECOVERY_FAILED', 'LIMIT_REACHED']) {
    const partial = applyGapLedgerToFixture(target, { status, records: [gap] });
    assert.equal(partial.fixture.coverage_assertions[0].state, 'UNKNOWN', status);
    assert.equal(partial.fixture.coverage_assertions[0].closed_world, false, status);
    assert.deepEqual(partial.applied_gap_ids, [], status);
    const replay = runTrustAwareReplay(partial.fixture);
    assert.ok(['UNKNOWN', 'TRUE'].includes(replay.analysis_results[0].truth_value), status);
    if (replay.analysis_results[0].truth_value === 'TRUE') assert.equal(replay.analysis_results[0].evaluation_status, 'PARTIAL', status);
  }

  for (const [fixtureId, truth] of [['trusted-synthetic-source', 'UNKNOWN'], ['valid-synthetic-policy', 'TRUE'], ['missing-approval-evidence', 'UNKNOWN']]) {
    const fixture = trustFixture(fixtureId);
    const applicableGap = makeGap(fixture);
    const applied = applyGapLedgerToFixture(fixture, { status: 'VALID', records: [applicableGap] });
    const output = runTrustAwareReplay(applied.fixture);
    assert.equal(output.analysis_results[0].truth_value, truth, fixtureId);
    assert.equal(output.analysis_results[0].evaluation_status, 'PARTIAL', fixtureId);
  }
});

test('collector epochs require explicit boundaries and never establish native continuity or source completeness', () => {
  const fixture = trustFixture();
  const part = fixtureScope(fixture);
  const epoch = extra => createCollectorEpoch({
    sourceType: part.contract.source_type,
    sourceContractId: part.contract.contract_id,
    sourceContractVersion: part.contract.version,
    sessionId: part.sessionId,
    connectionId: part.connectionId,
    collectorEpochId: 'epoch-unique-a',
    processInstanceId: 'proc-a',
    collectorInstanceId: 'collector-a',
    epochStart: TIME,
    epochEnd: null,
    lifecycleEvent: 'COLLECTOR_START',
    continuityRelation: 'UNKNOWN',
    ...extra
  });
  const first = epoch();
  assert.equal(first.coverage_state, 'UNKNOWN');
  assert.equal(first.continuity_evidence.native_sequence_continuity, 'NOT_ESTABLISHED');
  assert.equal(first.continuity_evidence.verified, false);
  assert.equal(validateEpochIdentitySet([first]).unique_epoch_count, 1);
  assert.equal(compareEpochs(first, epoch({ collectorEpochId: 'epoch-unique-b', processInstanceId: 'proc-b', lifecycleEvent: 'COLLECTOR_RESTART', continuityRelation: 'RESTARTED_ASSERTED' }), 'RESTARTED_ASSERTED').status, 'CONTINUITY_UNVERIFIED');
  assert.equal(compareEpochs(first, epoch({ sessionId: '2d750cbe-a900-4cdb-bc5b-3269969235a6', collectorEpochId: 'epoch-other', processInstanceId: 'proc-c' }), 'SESSION_CONTINUATION_ASSERTED').status, 'CONFLICT');
  assert.throws(() => epoch({ lifecycleEvent: 'COLLECTOR_STOP', epochStatus: 'ACTIVE' }), /epochStatus conflicts/);
  const collision = epoch({ processInstanceId: 'proc-b' });
  assert.throws(() => validateEpochIdentitySet([first, collision]), { code: 'P22_EPOCH_ID_CONFLICT' });
  assert.equal(verifyCollectorEpoch(first), true);
});

test('gap-to-window correlation enforces exact scope, epoch, inclusive collection sequence domain, and UNKNOWN on ambiguity', () => {
  const fixture = trustFixture();
  const part = fixtureScope(fixture);
  const gap = { ...makeGap(fixture), observed_sequence_domain: KNOWN_SEQUENCE_DOMAIN };
  const assertion = structuredClone(part.assertion);
  assertion.collector_epochs = [gap.collector_epoch];
  assertion.observation_window = { start_collection_sequence: 10, end_collection_sequence: 20, sequence_domain: KNOWN_SEQUENCE_DOMAIN };
  const cases = [
    [{ observed_sequence: 9 }, 'NO_MATCH', 'gap_before_window'],
    [{ observed_sequence: 15 }, 'GAPPED', 'gap_within_window'],
    [{ observed_sequence: 21 }, 'NO_MATCH', 'gap_after_window'],
    [{ observed_sequence: 10 }, 'GAPPED', 'gap_touches_window_start'],
    [{ observed_sequence: 20 }, 'GAPPED', 'gap_touches_window_end'],
    [{ observed_sequence: null }, 'UNKNOWN', 'sequence_missing_or_timestamp_domain_not_comparable'],
    [{ observed_sequence: 15, observed_sequence_domain: 'NATIVE_SEQUENCE' }, 'UNKNOWN', 'sequence_missing_or_timestamp_domain_not_comparable'],
    [{ session_id: '2d750cbe-a900-4cdb-bc5b-3269969235a6', observed_sequence: 15 }, 'NO_MATCH', 'cross_session_or_source_or_contract'],
    [{ source_contract_id: V4, source_type: 'codex_app_server', observed_sequence: 15 }, 'NO_MATCH', 'cross_session_or_source_or_contract'],
    [{ collector_epoch: 'epoch-reconnect', observed_sequence: 15 }, 'NO_MATCH', 'cross_epoch']
  ];
  for (const [change, coverage, reason] of cases) {
    const actual = correlateGapToWindow({ ...gap, observed_sequence: 15, ...change }, assertion);
    assert.equal(actual.coverage, coverage, JSON.stringify(change));
    assert.equal(actual.reason, reason, JSON.stringify(change));
  }
  const unknownEpoch = structuredClone(assertion); delete unknownEpoch.collector_epochs;
  assert.equal(correlateGapToWindow({ ...gap, observed_sequence: 15 }, unknownEpoch).coverage, 'UNKNOWN');
  const partial = correlateLedger({ status: 'INCOMPLETE', records: [gap] }, [assertion]);
  assert.equal(partial.rows[0].coverage, 'UNKNOWN');
  const conflict = correlateLedger({ status: 'VALID', records: [gap, { ...gap, record_digest: 'different' }] }, [assertion]);
  assert.equal(conflict.status, 'CONFLICT');
  assert.equal(conflict.rows[0].coverage, 'UNKNOWN');
  const positionedGap = { ...gap, observed_sequence: 15 };
  const duplicates = correlateLedger({ status: 'VALID', records: [positionedGap, positionedGap] }, [assertion]);
  assert.equal(duplicates.duplicate_gaps_deduplicated, 1);
  assert.equal(duplicates.rows[0].coverage, 'GAPPED');
});

test('compact projection round-trips complete trust output exactly and streams without building a compact tree', async () => {
  const raw = runTrustAwareReplay(buildFixture(100));
  const full = semanticWithoutTimings(raw);
  const fullBytes = Buffer.byteLength(JSON.stringify(raw));
  const encoded = encodeCompactProjection(raw);
  assert.equal(encoded.status, 'COMPLETE');
  assert.ok(encoded.output_bytes < fullBytes);
  assert.equal(encoded.projection.schema_version, COMPACT_PROJECTION_VERSION);
  assert.equal(encoded.projection.projection_status, 'COMPLETE');
  const decoded = decodeCompactProjection(encoded.bytes);
  assert.deepEqual(semanticWithoutTimings(decoded.value), full);
  assert.equal(decoded.value.analysis_results[0].truth_value, raw.analysis_results[0].truth_value);
  assert.equal(decoded.value.analysis_results[0].evaluation_status, raw.analysis_results[0].evaluation_status);

  let streamed = '';
  const sink = { write(chunk) { streamed += chunk; return true; } };
  const streamResult = await streamCompactProjection(raw, sink);
  assert.equal(streamResult.status, 'COMPLETE');
  assert.equal(streamResult.output_bytes, encoded.output_bytes);
  assert.deepEqual(JSON.parse(streamed), encoded.projection);
});

test('compact differential agrees with static semantics for one event, known gaps, and missing approval', () => {
  const single = runTrustAwareReplay(buildFixture(1));
  const singleCompact = encodeCompactProjection(single);
  assert.equal(single.analysis_results[0].truth_value, 'FALSE');
  assert.equal(single.analysis_results[0].evaluation_status, 'EVALUATED');
  assert.equal(singleCompact.status, 'COMPLETE');
  assert.deepEqual(semanticWithoutTimings(decodeCompactProjection(singleCompact.bytes).value), semanticWithoutTimings(single));

  for (const [fixtureId, expectedTruth] of [['trusted-synthetic-source', 'UNKNOWN'], ['valid-synthetic-policy', 'TRUE'], ['missing-approval-evidence', 'UNKNOWN']]) {
    const fixture = trustFixture(fixtureId);
    const recovery = { status: 'VALID', records: [makeGap(fixture)] };
    const applied = applyGapLedgerToFixture(fixture, recovery);
    const full = runTrustAwareReplay(applied.fixture);
    const compact = encodeCompactProjection(full);
    assert.equal(compact.status, 'COMPLETE', fixtureId);
    assert.equal(full.analysis_results[0].truth_value, expectedTruth, fixtureId);
    assert.equal(full.analysis_results[0].evaluation_status, 'PARTIAL', fixtureId);
    assert.deepEqual(semanticWithoutTimings(decodeCompactProjection(compact.bytes).value), semanticWithoutTimings(full), fixtureId);
  }
});

test('compact projection preserves cross-session identities, trust conflicts, UNKNOWN, and LIMIT_REACHED without coercion', () => {
  const compound = {
    schema_version: 'phase-1.6-analysis-run.v1', fixture_id: 'multi-source-synthetic',
    unknown_terminal_status: { native_status: 'synthetic-future-value', meaning: 'UNKNOWN' },
    runtime_facts: [
      { fact_id: 'f-a', scope: { session_id: { known: true, value: 'session-a' } }, provenance: { event_ids: ['same-event-id'], source_type: 'source-a', source_contract_id: 'contract-a/v1', source_contract_version: '1.0.0' }, arguments: { count: { type: 'Count', value: 2 } } },
      { fact_id: 'f-b', scope: { session_id: { known: true, value: 'session-b' } }, provenance: { event_ids: ['same-event-id'], source_type: 'source-b', source_contract_id: 'contract-b/v2', source_contract_version: '2.0.0' }, arguments: { count: { type: 'Count', value: 2 } } }
    ],
    trust_assessment: { event_assessments: [{ event_id: 'same-event-id', source_type: 'source-a', event_integrity_status: 'CONFLICT' }, { event_id: 'same-event-id', source_type: 'source-b', event_integrity_status: 'UNKNOWN' }] },
    analysis_results: [{ truth_value: 'UNKNOWN', evaluation_status: 'CONFLICT', conflicts: [{ reason: 'identity conflict' }], coverage_status: [{ state: 'UNKNOWN', closed_world: false }] }]
  };
  const encoded = encodeCompactProjection(compound);
  assert.equal(encoded.status, 'COMPLETE');
  assert.deepEqual(decodeCompactProjection(encoded.bytes).value, compound);
  const limited = encodeCompactProjection(compound, { maxOutputBytes: 64 });
  assert.equal(limited.status, 'LIMIT_REACHED');
  assert.equal(limited.projection.analysis_results[0].reportable_truth, 'UNKNOWN');
  const invalidTyped = structuredClone(compound);
  invalidTyped.runtime_facts[0].arguments.count.value = '2';
  assert.equal(encodeCompactProjection(invalidTyped).error_code, 'P22_TYPED_ARGUMENT_INVALID');
});

test('compact decoder rejects malformed versions, dictionary identities, indexes, tuple shapes, and depth or output caps', () => {
  const source = runTrustAwareReplay(buildFixture(2));
  const encoded = encodeCompactProjection(source);
  const version = structuredClone(encoded.projection); version.schema_version = 'unsupported.v9';
  assert.throws(() => decodeCompactProjection(JSON.stringify(version)), { code: 'P22_VERSION_UNSUPPORTED' });
  const duplicate = structuredClone(encoded.projection); duplicate.dictionaries.keys.entries[1] = duplicate.dictionaries.keys.entries[0];
  assert.throws(() => decodeCompactProjection(JSON.stringify(duplicate)), { code: 'P22_DICTIONARY_INVALID' });
  const badId = structuredClone(encoded.projection); badId.dictionaries.keys.dictionary_id = 'forged';
  assert.throws(() => decodeCompactProjection(JSON.stringify(badId)), { code: 'P22_DICTIONARY_IDENTITY_INVALID' });
  const badCompleteness = structuredClone(encoded.projection); badCompleteness.completeness.projection_complete = false;
  assert.throws(() => decodeCompactProjection(JSON.stringify(badCompleteness)), { code: 'P22_COMPLETENESS_INVALID' });
  const badResources = structuredClone(encoded.projection); badResources.resource_usage.references++;
  assert.throws(() => decodeCompactProjection(JSON.stringify(badResources)), { code: 'P22_RESOURCE_METADATA_INVALID' });
  const raisedLimit = structuredClone(encoded.projection); raisedLimit.limits.max_output_bytes++;
  assert.throws(() => decodeCompactProjection(JSON.stringify(raisedLimit)), { code: 'P22_LIMIT_METADATA_INVALID' });
  const badIndex = structuredClone(encoded.projection); badIndex.root = ['S', 999999];
  updateProjectionDigest(badIndex);
  assert.throws(() => decodeCompactProjection(JSON.stringify(badIndex)), { code: 'P22_TUPLE_INVALID' });
  const invalidTyped = structuredClone(encodeCompactProjection(runTrustAwareReplay(buildFixture(4))).projection);
  function corruptEventId(node) {
    if (!Array.isArray(node)) return false;
    if (node[0] === 'O' && Array.isArray(node[1])) {
      let type = null, known = false, valueIndex = -1;
      for (let index = 0; index < node[1].length; index += 2) {
        const token = node[1][index];
        const key = Number.isSafeInteger(token) ? invalidTyped.dictionaries.keys.entries[token] : token;
        const value = node[1][index + 1];
        if (key === 'type') type = Array.isArray(value) && value[0] === 'S' ? invalidTyped.dictionaries.strings.entries[value[1]] : value;
        if (key === 'known') known = value === true;
        if (key === 'value') valueIndex = index + 1;
      }
      if (type === 'EventId' && known && valueIndex >= 0) { node[1][valueIndex] = 17; return true; }
      for (let index = 1; index < node[1].length; index += 2) if (corruptEventId(node[1][index])) return true;
    }
    if (node[0] === 'A' && Array.isArray(node[1])) for (const child of node[1]) if (corruptEventId(child)) return true;
    return false;
  }
  assert.equal(corruptEventId(invalidTyped.root), true);
  updateProjectionDigest(invalidTyped);
  assert.throws(() => decodeCompactProjection(JSON.stringify(invalidTyped)), { code: 'P22_TYPED_ARGUMENT_INVALID' });
  assert.throws(() => decodeCompactProjection(encoded.bytes, { maxDecodedBytes: 64 }), { code: 'P22_DECODED_OUTPUT_LIMIT' });
  assert.throws(() => reconstructProjection({ ...projectTrustAwareReplay(buildFixture(2)).projection, projection_status: 'LIMIT_REACHED' }), { code: 'PROJECTION_NOT_COMPLETE' });
  const depthLimited = encodeCompactProjection({ schema_version: 'x', fixture_id: 'x', a: { b: { c: 1 } } }, { maxDepth: 1 });
  assert.equal(depthLimited.status, 'LIMIT_REACHED');
  assert.equal(depthLimited.error_code, 'P22_DEPTH_LIMIT');
});

test('compact dictionary, duplicate-rate, high-cardinality, and reference budgets remain bounded', () => {
  const repeated = { schema_version: 'x', fixture_id: 'repeated', repeated_values: Array.from({ length: 200 }, () => 'shared long metadata value '.repeat(4)) };
  const repeatedCompact = encodeCompactProjection(repeated);
  assert.equal(repeatedCompact.status, 'COMPLETE');
  assert.ok(repeatedCompact.output_bytes < Buffer.byteLength(JSON.stringify(repeated)));
  assert.deepEqual(decodeCompactProjection(repeatedCompact.bytes).value, repeated);

  const highCardinality = { schema_version: 'x', fixture_id: 'unique', values: Array.from({ length: 100 }, (_, index) => `unique-${index}-${'v'.repeat(40)}`) };
  const highCardinalityComplete = encodeCompactProjection(highCardinality);
  assert.equal(highCardinalityComplete.status, 'COMPLETE');
  assert.deepEqual(decodeCompactProjection(highCardinalityComplete.bytes).value, highCardinality);
  const cardinalityLimited = encodeCompactProjection(highCardinality, { maxUniqueStringValues: 20 });
  assert.equal(cardinalityLimited.status, 'LIMIT_REACHED');
  assert.equal(cardinalityLimited.error_code, 'P22_DICTIONARY_LIMIT');

  const dictionaryHeavy = { schema_version: 'x', fixture_id: 'dict', values: ['A'.repeat(100), 'A'.repeat(100), 'B'.repeat(100), 'B'.repeat(100), 'C'.repeat(100), 'C'.repeat(100)] };
  const dictionaryLimited = encodeCompactProjection(dictionaryHeavy, { maxDictionaryEntries: 2 });
  assert.equal(dictionaryLimited.status, 'LIMIT_REACHED');
  assert.equal(dictionaryLimited.error_code, 'P22_DICTIONARY_LIMIT');

  assert.throws(() => decodeCompactProjection(repeatedCompact.bytes, { maxReferences: 2 }), { code: 'P22_REFERENCE_LIMIT' });
});

test('existing worker input, output, timeout, cancellation, crash, and partial-output boundaries remain enforced', async () => {
  const oversized = await runFixtureWorker(buildFixture(10000), { timeoutMs: 2000 });
  assert.equal(oversized.status, 'INPUT_LIMIT');
  assert.ok(oversized.input_bytes > MAX_INPUT_BYTES);

  const invalidCompactWorkerInput = await runFixtureWorker({ synthetic: true, schema_version: COMPACT_PROJECTION_VERSION, fixture_id: 'invalid-worker-boundary', events: [] }, { timeoutMs: 2000 });
  assert.equal(invalidCompactWorkerInput.status, 'INVALID_INPUT');
  assert.equal(invalidCompactWorkerInput.termination_reason, 'INPUT_VALIDATION_FAILURE');
  const boundedSuccess = await runFixtureWorker(buildFixture(100), { timeoutMs: 2000 });
  assert.equal(boundedSuccess.status, 'COMPLETED');
  for (const field of ['wall_time_ms','evaluation_wall_time_ms','cpu_user_ms','cpu_system_ms','heap_used_before','heap_used_after','peak_rss_bytes','output_bytes','termination_reason']) assert.ok(Object.hasOwn(boundedSuccess.metrics, field), `missing worker metric ${field}`);

  const env = { PATH: process.env.PATH || '', LANG: 'C', TMPDIR: os.tmpdir(), NODE_NO_WARNINGS: '1' };
  const tooMuchOutput = await launchBoundedChild({ command: process.execPath, args: ['-e', 'process.stdout.write("x".repeat(1048577))'], maxOutputBytes: MAX_RESULT_BYTES, timeoutMs: 2000, env });
  assert.equal(tooMuchOutput.status, 'OUTPUT_LIMIT');
  assert.equal(tooMuchOutput.termination_reason, 'OUTPUT_LIMIT');
  assert.ok(tooMuchOutput.output_bytes > MAX_RESULT_BYTES);

  const timedOut = await launchBoundedChild({ command: process.execPath, args: ['-e', 'setInterval(()=>{},1000)'], timeoutMs: 100, maxOutputBytes: MAX_RESULT_BYTES, env });
  assert.equal(timedOut.status, 'TIMEOUT');
  assert.equal(timedOut.termination_reason, 'TIMEOUT');

  const controller = new AbortController();
  const cancelTimer = setTimeout(() => controller.abort(), 50);
  const cancelled = await launchBoundedChild({ command: process.execPath, args: ['-e', 'setInterval(()=>{},1000)'], timeoutMs: 1000, maxOutputBytes: MAX_RESULT_BYTES, signal: controller.signal, env });
  clearTimeout(cancelTimer);
  assert.equal(cancelled.status, 'CANCELLED');

  const crashed = await launchBoundedChild({ command: process.execPath, args: ['-e', 'process.exit(9)'], timeoutMs: 1000, maxOutputBytes: MAX_RESULT_BYTES, env });
  assert.equal(crashed.status, 'WORKER_CRASH');
  assert.equal(crashed.exit_status, 9);

  const partial = await launchBoundedChild({ command: process.execPath, args: ['-e', 'process.stdout.write("{\\"partial\\":");process.exit(0)'], timeoutMs: 1000, maxOutputBytes: MAX_RESULT_BYTES, env });
  assert.equal(partial.status, 'EXITED');
  assert.throws(() => JSON.parse(partial.stdout.toString('utf8')));
});

