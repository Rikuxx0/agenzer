'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { SESSION_ID } = require('../../../apps/monitor/storage');
const { digest, stableStringify } = require('../canonical');
const { getContractById } = require('../phase-1.5/source-contracts');

const GAP_CONTRACT_VERSION = 'collection-gap.v1';
const LEDGER_VERSION = 'collection-gap-ledger.v1';
const MAX_LEDGER_BYTES = 32 * 1024 * 1024;
const MAX_RECORD_BYTES = 16 * 1024;
const MAX_LEDGER_FRAMES = 20000;
const REASONS = new Set([
  'OVERSIZED_JSONL_RECORD', 'INVALID_JSONL_RECORD', 'SOURCE_SEQUENCE_GAP',
  'COLLECTOR_RESTART', 'COLLECTOR_DISCONNECT', 'OTHER_OBSERVED_GAP'
]);
const PRECISIONS = new Set(['EXACT', 'LOWER_BOUND', 'UNKNOWN']);
const SHUTDOWN_STATES = new Set(['CLEAN_EOF', 'ABRUPT', 'UNKNOWN']);
const LEDGER_NAME = 'collection-gaps.jsonl';
const IO_METHODS = Object.freeze(['mkdirSync', 'lstatSync', 'chmodSync', 'openSync', 'fstatSync', 'writeSync', 'readFileSync', 'fsyncSync', 'closeSync', 'unlinkSync']);

function ledgerIo(overrides) {
  if (overrides !== undefined && (!overrides || typeof overrides !== 'object' || Array.isArray(overrides))) throw new TypeError('gap ledger I/O adapter must be an object');
  for (const key of Object.keys(overrides || {})) if (!IO_METHODS.includes(key) || typeof overrides[key] !== 'function') throw new TypeError(`unsupported gap ledger I/O adapter method: ${key}`);
  return Object.freeze(Object.fromEntries(IO_METHODS.map(key => [key, overrides?.[key] || fs[key].bind(fs)])));
}

function stage(options, name, detail = {}) {
  if (typeof options?.onStage === 'function') options.onStage(name, detail);
}

function isoTime(value, name) {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) throw new TypeError(name + ' must be a valid timestamp');
  return new Date(value).toISOString();
}

function sourceContract(sourceType, sourceContractId) {
  if (typeof sourceContractId !== 'string') throw new TypeError('source contract is required');
  const contract = getContractById(sourceContractId);
  if (!contract || contract.source_type !== sourceType) throw Object.assign(new Error('unsupported gap source contract'), { code: 'GAP_SOURCE_CONTRACT_UNSUPPORTED' });
  return contract;
}

function validateScope(input) {
  if (!SESSION_ID.test(input.sessionId || '')) throw new TypeError('gap evidence requires a valid session ID');
  for (const key of ['connectionId', 'nativeSessionId', 'turnId']) {
    const value = input[key];
    if (value !== null && value !== undefined && (typeof value !== 'string' || value.length === 0 || value.length > 256)) {
      throw new TypeError(key + ' must be a non-empty bounded string or null');
    }
  }
  if (typeof input.collectorEpoch !== 'string' || input.collectorEpoch.length === 0 || input.collectorEpoch.length > 128) {
    throw new TypeError('collector epoch is required');
  }
}

function withRecordDigest(record) {
  const body = { ...record };
  delete body.record_digest;
  return Object.freeze({ ...body, record_digest: digest(body) });
}

function createGapRecord(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TypeError('gap evidence input must be an object');
  validateScope(input);
  const contract = sourceContract(input.sourceType, input.sourceContractId);
  if (!REASONS.has(input.reason)) throw new TypeError('gap reason is not allowed');
  const observedAt = isoTime(input.observedAt, 'observedAt');
  const droppedCount = input.droppedInputRecordCount ?? null;
  const precision = input.countPrecision || (droppedCount === null ? 'UNKNOWN' : 'EXACT');
  if (!PRECISIONS.has(precision)) throw new TypeError('invalid dropped input count precision');
  if (droppedCount !== null && (!Number.isSafeInteger(droppedCount) || droppedCount < 0)) throw new TypeError('dropped input record count is invalid');
  if (precision === 'UNKNOWN' && droppedCount !== null) throw new TypeError('UNKNOWN count precision requires a null count');
  if (precision !== 'UNKNOWN' && droppedCount === null) throw new TypeError('known count precision requires a count');
  if (droppedCount !== null && droppedCount < 1) throw new TypeError('a detected drop count must be positive');
  const ordinal = input.observationContext?.streamRecordOrdinal ?? null;
  if (ordinal !== null && (!Number.isSafeInteger(ordinal) || ordinal < 1)) throw new TypeError('stream record ordinal is invalid');

  const body = {
    record_type: 'collection_gap',
    contract_version: GAP_CONTRACT_VERSION,
    source_contract_id: contract.contract_id,
    source_contract_version: contract.version,
    source_type: contract.source_type,
    session_id: input.sessionId,
    connection_id: input.connectionId || null,
    collector_epoch: input.collectorEpoch,
    observation_context: { stream_record_ordinal: ordinal },
    reason: input.reason,
    observed_at: observedAt,
    observed_sequence: Number.isSafeInteger(input.observedSequence) ? input.observedSequence : null,
    affected_scope: {
      precision: input.turnId ? 'TURN' : input.nativeSessionId ? 'THREAD' : input.connectionId ? 'CONNECTION' : 'SESSION',
      session_id: input.sessionId,
      connection_id: input.connectionId || null,
      native_session_id: input.nativeSessionId || null,
      turn_id: input.turnId || null
    },
    dropped_input_record_count: droppedCount,
    dropped_input_record_count_precision: precision,
    missing_native_event_count: null,
    missing_native_event_count_precision: 'UNKNOWN',
    // Construction precedes I/O. Only a following commit frame makes this
    // record recoverable; the field itself is not proof that storage succeeded.
    persistence_state: 'COMMIT_FRAME_REQUIRED',
    provenance: {
      detector: typeof input.detector === 'string' && input.detector.length <= 128 ? input.detector : 'research-gap-detector',
      authority: 'COLLECTOR_SELF_REPORT',
      source_authenticity: 'UNVERIFIED',
      raw_payload_stored: false
    },
    native_event: false
  };
  return Object.freeze({ ...body, gap_id: 'gap-' + digest(body), record_digest: digest({ ...body, gap_id: 'gap-' + digest(body) }) });
}

function createExecJsonGapRecord(adapter, context, collectorEpoch, observedAt) {
  if (!Number.isSafeInteger(adapter?.droppedLines) || adapter.droppedLines < 1) return null;
  return createGapRecord({
    sourceType: 'codex_exec_json',
    sourceContractId: 'codex_exec_json/common-event-0.2.0/adapter-0.1.0',
    sessionId: context?.sessionId,
    connectionId: context?.connectionId || null,
    nativeSessionId: context?.nativeSessionId || null,
    turnId: null,
    collectorEpoch,
    reason: 'OVERSIZED_JSONL_RECORD',
    observedAt,
    droppedInputRecordCount: adapter.droppedLines,
    countPrecision: 'EXACT',
    detector: 'CodexJsonStreamAdapter.droppedLines'
  });
}

function createEpochSeal(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TypeError('epoch seal input must be an object');
  validateScope({ ...input, turnId: null });
  const contract = sourceContract(input.sourceType, input.sourceContractId);
  if (!SHUTDOWN_STATES.has(input.shutdownState)) throw new TypeError('invalid collector shutdown state');
  for (const key of ['observedInputRecordCount', 'droppedInputRecordCount', 'invalidInputRecordCount']) {
    const value = input[key] ?? null;
    if (value !== null && (!Number.isSafeInteger(value) || value < 0)) throw new TypeError(key + ' is invalid');
  }
  const body = {
    record_type: 'collector_epoch_seal',
    contract_version: GAP_CONTRACT_VERSION,
    source_contract_id: contract.contract_id,
    source_contract_version: contract.version,
    source_type: contract.source_type,
    session_id: input.sessionId,
    connection_id: input.connectionId || null,
    collector_epoch: input.collectorEpoch,
    observed_at: isoTime(input.observedAt, 'observedAt'),
    observed_input_record_count: input.observedInputRecordCount ?? null,
    dropped_input_record_count: input.droppedInputRecordCount ?? null,
    invalid_input_record_count: input.invalidInputRecordCount ?? null,
    shutdown_state: input.shutdownState,
    provenance: { detector: 'research-collector-epoch-seal', authority: 'COLLECTOR_SELF_REPORT', source_authenticity: 'UNVERIFIED' },
    source_completeness_claim: 'NOT_ESTABLISHED'
  };
  const sealId = 'epoch-' + digest(body);
  return withRecordDigest({ ...body, seal_id: sealId });
}

function recordIdentity(record) {
  return record.record_type === 'collection_gap' ? record.gap_id : record.seal_id;
}

function verifyRecord(record) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return false;
  const { record_digest: claimed, ...body } = record;
  if (typeof claimed !== 'string' || digest(body) !== claimed) return false;
  if (record.contract_version !== GAP_CONTRACT_VERSION || !SESSION_ID.test(record.session_id || '') ||
      typeof record.collector_epoch !== 'string' || record.collector_epoch.length === 0 ||
      record.collector_epoch.length > 128) return false;
  try { sourceContract(record.source_type, record.source_contract_id); } catch { return false; }
  const contract = getContractById(record.source_contract_id);
  if (record.source_contract_version !== contract.version) return false;
  if (record.connection_id !== null && (typeof record.connection_id !== 'string' || !record.connection_id || record.connection_id.length > 256)) return false;
  if (record.record_type === 'collection_gap') {
    const allowed = ['record_type','contract_version','source_contract_id','source_contract_version','source_type','session_id','connection_id','collector_epoch','observation_context','reason','observed_at','observed_sequence','affected_scope','dropped_input_record_count','dropped_input_record_count_precision','missing_native_event_count','missing_native_event_count_precision','persistence_state','provenance','native_event','gap_id'];
    if (Object.keys(body).some(key => !allowed.includes(key)) || allowed.some(key => !Object.hasOwn(body, key))) return false;
    if (!REASONS.has(record.reason) || record.native_event !== false || record.provenance?.raw_payload_stored !== false) return false;
    if (record.missing_native_event_count !== null || record.missing_native_event_count_precision !== 'UNKNOWN') return false;
    if (!PRECISIONS.has(record.dropped_input_record_count_precision)) return false;
    if (record.dropped_input_record_count_precision === 'UNKNOWN' ? record.dropped_input_record_count !== null : !Number.isSafeInteger(record.dropped_input_record_count) || record.dropped_input_record_count < 1) return false;
    if (Object.keys(record.provenance || {}).some(key => !['detector','authority','source_authenticity','raw_payload_stored'].includes(key)) ||
        Object.keys(record.provenance || {}).length !== 4 || typeof record.provenance.detector !== 'string' ||
        record.provenance.authority !== 'COLLECTOR_SELF_REPORT' || record.provenance.source_authenticity !== 'UNVERIFIED') return false;
    if (!record.observation_context || Object.keys(record.observation_context).length !== 1 ||
        (record.observation_context.stream_record_ordinal !== null && (!Number.isSafeInteger(record.observation_context.stream_record_ordinal) || record.observation_context.stream_record_ordinal < 1))) return false;
    if (!record.affected_scope || Object.keys(record.affected_scope).some(key => !['precision','session_id','connection_id','native_session_id','turn_id'].includes(key)) ||
        Object.keys(record.affected_scope).length !== 5 || record.affected_scope.session_id !== record.session_id ||
        record.affected_scope.connection_id !== record.connection_id || !['SESSION','CONNECTION','THREAD','TURN'].includes(record.affected_scope.precision) ||
        record.affected_scope.precision !== (record.affected_scope.turn_id ? 'TURN' : record.affected_scope.native_session_id ? 'THREAD' : record.connection_id ? 'CONNECTION' : 'SESSION') ||
        ![record.affected_scope.native_session_id, record.affected_scope.turn_id].every(value => value === null || (typeof value === 'string' && value.length > 0 && value.length <= 256))) return false;
    if (record.persistence_state !== 'COMMIT_FRAME_REQUIRED') return false;
    if (record.observed_sequence !== null && (!Number.isSafeInteger(record.observed_sequence) || record.observed_sequence < 0)) return false;
    try { isoTime(record.observed_at, 'observed_at'); } catch { return false; }
    const gapBody = { ...body };
    delete gapBody.gap_id;
    if (record.gap_id !== 'gap-' + digest(gapBody)) return false;
    return true;
  }
  if (record.record_type === 'collector_epoch_seal') {
    if (!SHUTDOWN_STATES.has(record.shutdown_state) || record.source_completeness_claim !== 'NOT_ESTABLISHED' ||
        !record.provenance || Object.keys(record.provenance).length !== 3 || record.provenance.detector !== 'research-collector-epoch-seal' ||
        record.provenance.authority !== 'COLLECTOR_SELF_REPORT' || record.provenance.source_authenticity !== 'UNVERIFIED') return false;
    const allowed = ['record_type','contract_version','source_contract_id','source_contract_version','source_type','session_id','connection_id','collector_epoch','observed_at','observed_input_record_count','dropped_input_record_count','invalid_input_record_count','shutdown_state','provenance','source_completeness_claim','seal_id'];
    if (Object.keys(body).some(key => !allowed.includes(key)) || allowed.some(key => !Object.hasOwn(body, key))) return false;
    for (const key of ['observed_input_record_count','dropped_input_record_count','invalid_input_record_count']) if (record[key] !== null && (!Number.isSafeInteger(record[key]) || record[key] < 0)) return false;
    try { isoTime(record.observed_at, 'observed_at'); } catch { return false; }
    const sealBody = { ...body };
    delete sealBody.seal_id;
    return record.seal_id === 'epoch-' + digest(sealBody);
  }
  return false;
}

function ensureLedgerDirectory(root, io) {
  io.mkdirSync(root, { recursive: true, mode: 0o700 });
  const stat = io.lstatSync(root);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('gap ledger root must be a real directory');
  io.chmodSync(root, 0o700);
}

function syncDirectory(root, io, options = {}) {
  if (options.failAt === 'directory-sync') throw Object.assign(new Error('simulated directory fsync failure'), { code: 'GAP_LEDGER_SIMULATED_DIRECTORY_SYNC_FAILURE' });
  stage(options, 'DIRECTORY_SYNC_STARTED', { root });
  const fd = io.openSync(root, fs.constants.O_RDONLY);
  try { io.fsyncSync(fd); } finally { io.closeSync(fd); }
  stage(options, 'DIRECTORY_SYNC_RETURNED', { root });
}

function appendFrame(fd, frame, options, frameName, io) {
  const line = Buffer.from(stableStringify(frame) + '\n', 'utf8');
  if (line.length > MAX_RECORD_BYTES) throw Object.assign(new Error('gap ledger frame exceeds byte limit'), { code: 'GAP_LEDGER_RECORD_LIMIT' });
  if (options.failAt === 'before-' + frameName || options.failAt === 'write-error-' + frameName) throw Object.assign(new Error('simulated gap ledger write failure'), { code: 'GAP_LEDGER_SIMULATED_FAILURE' });
  const label = frameName.toUpperCase();
  stage(options, `${label}_WRITE_STARTED`, { bytes: line.length });
  if (options.failAt === 'partial-' + frameName) {
    const partialLength = Math.max(1, Math.floor(line.length / 2));
    io.writeSync(fd, line, 0, partialLength);
    stage(options, `PARTIAL_${label}_WRITTEN`, { bytes: partialLength, total_bytes: line.length });
    throw Object.assign(new Error('simulated partial gap ledger write'), { code: 'GAP_LEDGER_SIMULATED_PARTIAL_WRITE' });
  }
  const partialBytes = Number.isSafeInteger(options.partialWriteBytes) && options.partialWriteBytes > 0 ? Math.min(options.partialWriteBytes, line.length - 1) : 0;
  let offset = 0;
  while (offset < line.length) {
    const request = partialBytes && offset === 0 ? partialBytes : line.length - offset;
    const written = io.writeSync(fd, line, offset, request);
    if (!Number.isInteger(written) || written <= 0) throw Object.assign(new Error('short gap ledger write'), { code: 'GAP_LEDGER_SHORT_WRITE' });
    offset += written;
    if (partialBytes && offset >= partialBytes && offset < line.length) {
      stage(options, `PARTIAL_${label}_WRITTEN`, { bytes: offset, total_bytes: line.length });
    }
  }
  stage(options, `${label}_WRITE_COMPLETED`, { bytes: line.length });
  if (options.failAt === 'before-' + frameName + '-fsync') throw Object.assign(new Error('simulated gap ledger fsync failure'), { code: 'GAP_LEDGER_SIMULATED_FAILURE' });
  stage(options, `${label}_FSYNC_STARTED`, { bytes: line.length });
  io.fsyncSync(fd);
  stage(options, `${label}_FSYNC_RETURNED`, { bytes: line.length });
}

function appendGapLedgerRecord(root, record, options = {}) {
  if (!verifyRecord(record)) throw Object.assign(new Error('gap ledger record failed local schema/digest checks'), { code: 'GAP_LEDGER_RECORD_INVALID' });
  stage(options, 'RECORD_CONSTRUCTION_BEFORE_WRITE', { record_id: recordIdentity(record) });
  const io = ledgerIo(options.io);
  ensureLedgerDirectory(root, io);
  const file = path.join(root, LEDGER_NAME);
  const lockFile = path.join(root, LEDGER_NAME + '.lock');
  let lockFd = null;
  try {
    if (options.failAt === 'lock-acquire') throw Object.assign(new Error('simulated gap ledger lock acquisition failure'), { code: 'GAP_LEDGER_SIMULATED_LOCK_FAILURE' });
    lockFd = io.openSync(lockFile, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW || 0), 0o600);
  }
  catch (error) {
    if (error.code === 'EEXIST') throw Object.assign(new Error('gap ledger has another or interrupted writer; fail closed'), { code: 'GAP_LEDGER_WRITER_BUSY' });
    throw error;
  }
  let existing = null;
  try {
    io.writeSync(lockFd, JSON.stringify({ pid: process.pid, created_at: new Date().toISOString() }));
    io.fsyncSync(lockFd);
    syncDirectory(root, io, options);
    try { existing = io.lstatSync(file); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (existing && (!existing.isFile() || existing.isSymbolicLink())) throw new Error('gap ledger must be a regular file');
    const created = !existing;
    const flags = fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_CREAT | (fs.constants.O_NOFOLLOW || 0);
    const fd = io.openSync(file, flags, 0o600);
    try {
      const opened = io.fstatSync(fd);
      if (!opened.isFile() || (opened.mode & 0o077) !== 0) throw new Error('opened gap ledger must be private regular file');
      if (created) syncDirectory(root, io, options);
      const commit = { record_type: 'commit', ledger_version: LEDGER_VERSION, record_id: recordIdentity(record), record_digest: record.record_digest };
      const addedBytes = Buffer.byteLength(stableStringify(record) + '\n') + Buffer.byteLength(stableStringify(commit) + '\n');
      if (opened.size + addedBytes > MAX_LEDGER_BYTES) throw Object.assign(new Error('gap ledger byte limit reached'), { code: 'GAP_LEDGER_BYTE_LIMIT' });
      appendFrame(fd, record, options, 'record', io);
      appendFrame(fd, commit, options, 'commit', io);
      io.chmodSync(file, 0o600);
      const finalStat = io.fstatSync(fd);
      if (finalStat.size > MAX_LEDGER_BYTES) throw Object.assign(new Error('gap ledger byte limit reached'), { code: 'GAP_LEDGER_BYTE_LIMIT' });
    } finally { io.closeSync(fd); }
    stage(options, 'LOCK_RELEASE_STARTED', { lock_path: lockFile });
    if (options.failAt === 'lock-release') throw Object.assign(new Error('simulated gap ledger lock release failure'), { code: 'GAP_LEDGER_SIMULATED_LOCK_RELEASE_FAILURE' });
    io.unlinkSync(lockFile);
    io.closeSync(lockFd);
    lockFd = null;
    syncDirectory(root, io, options);
    stage(options, 'LOCK_RELEASE_BEFORE_EXIT', { record_id: recordIdentity(record) });
    return { record_id: recordIdentity(record), persistence_state: 'FILE_AND_DIRECTORY_FSYNC_RETURNED', record_digest: record.record_digest };
  } catch (error) {
    if (lockFd !== null) {
      try { io.closeSync(lockFd); } catch {}
      try { io.unlinkSync(lockFile); syncDirectory(root, io); } catch {}
    }
    throw error;
  }
}

function recoverGapLedger(root, options = {}) {
  const io = ledgerIo(options.io);
  const file = path.join(root, LEDGER_NAME);
  const lockFile = path.join(root, LEDGER_NAME + '.lock');
  let rootStat;
  try { rootStat = io.lstatSync(root); }
  catch (error) { if (error.code === 'ENOENT') return { ledger_version: LEDGER_VERSION, status: 'MISSING', records: [], gaps: [], epoch_seals: [], source_completeness: 'UNKNOWN', authenticity: 'UNVERIFIED', reason: 'ledger_absence_does_not_prove_no_gap' }; throw error; }
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) return { ledger_version: LEDGER_VERSION, status: 'INVALID', records: [], gaps: [], epoch_seals: [], source_completeness: 'UNKNOWN', authenticity: 'UNVERIFIED', reason: 'ledger_root_not_regular_directory' };
  try {
    const lockStat = io.lstatSync(lockFile);
    if (lockStat.isFile() && !lockStat.isSymbolicLink()) return { ledger_version: LEDGER_VERSION, status: 'RECOVERY_FAILED', records: [], gaps: [], epoch_seals: [], source_completeness: 'UNKNOWN', authenticity: 'UNVERIFIED', reason: 'writer_lock_present' };
    return { ledger_version: LEDGER_VERSION, status: 'INVALID', records: [], gaps: [], epoch_seals: [], source_completeness: 'UNKNOWN', authenticity: 'UNVERIFIED', reason: 'writer_lock_not_regular_file' };
  } catch (error) { if (error.code !== 'ENOENT') return { ledger_version: LEDGER_VERSION, status: 'RECOVERY_FAILED', records: [], gaps: [], epoch_seals: [], source_completeness: 'UNKNOWN', authenticity: 'UNVERIFIED', reason: 'writer_lock_inspection_failed', error_code: error.code || 'IO_ERROR' }; }
  let stat;
  try { stat = io.lstatSync(file); }
  catch (error) { if (error.code === 'ENOENT') return { ledger_version: LEDGER_VERSION, status: 'MISSING', records: [], gaps: [], epoch_seals: [], source_completeness: 'UNKNOWN', authenticity: 'UNVERIFIED', reason: 'ledger_absence_does_not_prove_no_gap' }; throw error; }
  if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o077) !== 0) return { ledger_version: LEDGER_VERSION, status: 'INVALID', records: [], gaps: [], epoch_seals: [], source_completeness: 'UNKNOWN', authenticity: 'UNVERIFIED', reason: 'ledger_not_regular_private_file' };
  if (stat.size > MAX_LEDGER_BYTES) return { ledger_version: LEDGER_VERSION, status: 'LIMIT_REACHED', records: [], gaps: [], epoch_seals: [], source_completeness: 'UNKNOWN', authenticity: 'UNVERIFIED', reason: 'ledger_byte_limit' };
  const readFlags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0);
  if (options.failAt === 'read') return { ledger_version: LEDGER_VERSION, status: 'RECOVERY_FAILED', records: [], gaps: [], epoch_seals: [], source_completeness: 'UNKNOWN', authenticity: 'UNVERIFIED', reason: 'ledger_read_failed', error_code: 'GAP_LEDGER_SIMULATED_READ_FAILURE' };
  let readFd;
  try { readFd = io.openSync(file, readFlags); }
  catch (error) { return { ledger_version: LEDGER_VERSION, status: 'RECOVERY_FAILED', records: [], gaps: [], epoch_seals: [], source_completeness: 'UNKNOWN', authenticity: 'UNVERIFIED', reason: 'ledger_open_failed', error_code: error.code || 'IO_ERROR' }; }
  let raw;
  try {
    const opened = io.fstatSync(readFd);
    if (!opened.isFile() || opened.size > MAX_LEDGER_BYTES || (opened.mode & 0o077) !== 0) return { ledger_version: LEDGER_VERSION, status: opened.size > MAX_LEDGER_BYTES ? 'LIMIT_REACHED' : 'INVALID', records: [], gaps: [], epoch_seals: [], source_completeness: 'UNKNOWN', authenticity: 'UNVERIFIED', reason: 'opened_ledger_metadata_invalid' };
    raw = io.readFileSync(readFd);
  } catch (error) {
    return { ledger_version: LEDGER_VERSION, status: 'RECOVERY_FAILED', records: [], gaps: [], epoch_seals: [], source_completeness: 'UNKNOWN', authenticity: 'UNVERIFIED', reason: 'ledger_read_failed', error_code: error.code || 'IO_ERROR' };
  } finally { io.closeSync(readFd); }
  const completeFinalLine = raw.length === 0 || raw[raw.length - 1] === 0x0a;
  const lines = raw.toString('utf8').split('\n');
  if (completeFinalLine) lines.pop();
  let pending = null, invalid = false, frameCount = 0;
  const committed = [];
  for (const line of lines) {
    if (!line) { invalid = true; break; }
    frameCount++;
    if (frameCount > MAX_LEDGER_FRAMES || Buffer.byteLength(line) > MAX_RECORD_BYTES) { invalid = true; break; }
    let frame;
    try { frame = JSON.parse(line); } catch { invalid = true; break; }
    if (frame?.record_type === 'commit') {
      if (!pending || frame.ledger_version !== LEDGER_VERSION || frame.record_id !== recordIdentity(pending) || frame.record_digest !== pending.record_digest) { invalid = true; break; }
      committed.push(pending);
      pending = null;
      continue;
    }
    if (pending || !verifyRecord(frame)) { invalid = true; break; }
    pending = frame;
  }
  const uncommitted = pending !== null || !completeFinalLine;
  const byId = new Map();
  let conflict = false;
  for (const record of committed) {
    const id = recordIdentity(record), old = byId.get(id);
    if (!old) byId.set(id, record);
    else if (old.record_digest !== record.record_digest) conflict = true;
  }
  const records = [...byId.values()];
  const status = conflict ? 'CONFLICT' : invalid ? 'INVALID' : uncommitted ? 'INCOMPLETE' : records.length ? 'VALID' : 'EMPTY';
  return {
    ledger_version: LEDGER_VERSION,
    status,
    records,
    gaps: records.filter(record => record.record_type === 'collection_gap'),
    epoch_seals: records.filter(record => record.record_type === 'collector_epoch_seal'),
    frame_count: frameCount,
    duplicate_records_deduplicated: committed.length - records.length,
    uncommitted_tail: uncommitted,
    source_completeness: 'NOT_ESTABLISHED_BY_LEDGER',
    authenticity: 'UNVERIFIED_COLLECTOR_SELF_REPORT',
    content_check: 'SELF_CONSISTENCY_ONLY',
    durability_state: records.length ? 'RECOVERABLE_BUT_DURABILITY_UNPROVEN' : 'NO_COMMITTED_RECORD',
    writer_durability_acknowledgment: 'NOT_STORED_IN_LEDGER',
    reason: conflict ? 'conflicting_record_id' : invalid ? 'invalid_frame_or_commit' : uncommitted ? 'partial_or_uncommitted_tail' : null
  };
}

module.exports = {
  GAP_CONTRACT_VERSION, LEDGER_VERSION, MAX_LEDGER_BYTES, MAX_RECORD_BYTES, MAX_LEDGER_FRAMES,
  createGapRecord, createExecJsonGapRecord, createEpochSeal, verifyRecord,
  appendGapLedgerRecord, recoverGapLedger, recordIdentity
};
