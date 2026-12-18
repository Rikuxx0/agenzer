'use strict';

const { Buffer } = require('node:buffer');
const { digest, stableStringify } = require('../canonical');
const { getContracts, ACTIVE_REGISTRY_VERSION } = require('../phase-1.5/source-contracts');

const INPUT_PROTOCOL_VERSION = 'bounded-window-input.v1';
const DEFAULT_LIMITS = Object.freeze({
  maxFrameBytes: 64 * 1024,
  maxTotalInputBytes: 4 * 1024 * 1024,
  maxEvents: 10000,
  maxChunks: 256,
  maxDistinctOperations: 10000,
  maxEvidenceReferences: 10000,
  maxGapRecords: 10000
});
const MODEL_B_TRACE_LIMIT_BYTES = 256 * 1024;
const TERMINAL = new Set(['COMPLETE', 'ABORTED', 'INVALID', 'UNSUPPORTED', 'LIMIT_REACHED']);

class WindowProtocolError extends Error {
  constructor(code, message = code, status = 'INVALID') {
    super(message);
    this.name = 'WindowProtocolError';
    this.code = code;
    this.status = status;
  }
}

function boundedLimits(options = {}) {
  const result = {};
  for (const [name, maximum] of Object.entries(DEFAULT_LIMITS)) {
    const requested = options[name];
    if (requested !== undefined && (!Number.isSafeInteger(requested) || requested < 1)) throw new WindowProtocolError('P23_LIMIT_INVALID');
    result[name] = Math.min(maximum, requested ?? maximum);
  }
  return result;
}

function frameBytes(frame) { return Buffer.byteLength(stableStringify(frame), 'utf8'); }
function sha(value) { return digest(value); }

function framePayload(frame) {
  const copy = { ...frame };
  delete copy.digest;
  return copy;
}

function makeChunk({ type = 'FACT_CHUNK', window_id, chunk_index, scope, source_contract_id, source_contract_version, collector_epoch, records, ledgerStatus = null }) {
  const recordKey = type === 'GAP_CHUNK' ? 'gaps' : 'facts';
  const recordBytes = Buffer.byteLength(stableStringify(records), 'utf8');
  const frame = {
    protocol_version: INPUT_PROTOCOL_VERSION, type, window_id, chunk_index,
    scope, source_contract_id, source_contract_version, collector_epoch,
    event_count: type === 'FACT_CHUNK' ? records.length : 0,
    fact_count: type === 'FACT_CHUNK' ? records.length : 0,
    gap_count: type === 'GAP_CHUNK' ? records.length : 0,
    byte_count: recordBytes,
    [recordKey]: records
  };
  if (type === 'GAP_CHUNK') frame.ledger_status = ledgerStatus || (records.every(gap => gap.ledger_status === 'VALID') ? 'VALID' : records[0]?.ledger_status || 'MISSING');
  frame.digest = sha(framePayload(frame));
  return frame;
}

function encodeFrames(frames) {
  return frames.map(frame => Buffer.from(stableStringify(frame) + '\n', 'utf8'));
}

function makeWindowFrames({
  windowId, scope, sourceContractId, sourceContractVersion, collectorEpochs = ['epoch-1'],
  rule = { rule_id: 'P15-PER-TURN-DISTINCT-OPERATION-COUNT', rule_version: '1.0.0', max_operation_count: 2 },
  factProjection = { predicate_id: 'ToolStarted@1.0.0', derivation_rule_id: 'P15-TOOL-START-REPORTED', derivation_rule_version: '1.0.0', event_type: 'TOOL_STARTED' },
  contractRegistryVersion = ACTIVE_REGISTRY_VERSION,
  facts, chunkSize = 128, coverage = { state: 'COMPLETE_FOR_DECLARED_SCOPE', closed_world: true, synthetic_seal: true, gap_ledger_status: 'NOT_REQUIRED_SYNTHETIC_FIXTURE' }, gaps = []
}) {
  if (!Array.isArray(facts) || !Number.isSafeInteger(chunkSize) || chunkSize < 1) throw new WindowProtocolError('P23_FIXTURE_INVALID');
  const epochSet = [...new Set(collectorEpochs)].sort();
  const factChunks = [];
  for (let offset = 0; offset < facts.length; offset += chunkSize) {
    const chunkIndex = factChunks.length;
    const chunkFacts = facts.slice(offset, offset + chunkSize);
    factChunks.push(makeChunk({ window_id: windowId, chunk_index: chunkIndex, scope, source_contract_id: sourceContractId, source_contract_version: sourceContractVersion, collector_epoch: epochSet[0], records: chunkFacts }));
  }
  const begin = {
    protocol_version: INPUT_PROTOCOL_VERSION, type: 'BEGIN_WINDOW', window_id: windowId, scope,
    source_contract_id: sourceContractId, source_contract_version: sourceContractVersion,
    contract_registry_version: contractRegistryVersion,
    fact_projection: factProjection,
    collector_epochs: epochSet, rule, expected_event_count: facts.length,
    expected_chunk_count: factChunks.length, trust_domain: 'SYNTHETIC_TEST_ONLY',
    synthetic_trust_assertion: 'SYNTHETIC_ASSUMED'
  };
  const headerDigest = sha(begin);
  const gapChunks = [];
  for (let offset = 0; offset < gaps.length; offset += chunkSize) {
    const chunkIndex = gapChunks.length;
    gapChunks.push(makeChunk({ type: 'GAP_CHUNK', window_id: windowId, chunk_index: chunkIndex, scope, source_contract_id: sourceContractId, source_contract_version: sourceContractVersion, collector_epoch: epochSet[0], records: gaps.slice(offset, offset + chunkSize).map(gap => ({ ledger_status: 'VALID', collector_epoch: epochSet[0], ...gap })) }));
  }
  const ordered = [begin, ...factChunks, ...gapChunks];
  const inputChunkDigests = ordered.slice(1).map(frame => frame.digest);
  const end = {
    protocol_version: INPUT_PROTOCOL_VERSION, type: 'END_WINDOW', window_id: windowId,
    chunk_count: factChunks.length, event_count: facts.length, gap_chunk_count: gapChunks.length,
    gap_count: gaps.length, header_digest: headerDigest, chunk_digests: inputChunkDigests,
    coverage, manifest_digest: sha({ window_id: windowId, header_digest: headerDigest, chunk_digests: inputChunkDigests, event_count: facts.length, gap_count: gaps.length, coverage })
  };
  return [...ordered, end];
}

function operationIdentity(operationKey) {
  if (!operationKey || operationKey.known !== true || typeof operationKey.type !== 'string' || typeof operationKey.namespace !== 'string' || typeof operationKey.value !== 'string' || operationKey.value.length === 0) return null;
  return stableStringify([operationKey.type, operationKey.namespace, operationKey.value]);
}

function expandOperationIdentity(identity, header) {
  if (identity === null || identity === undefined) return null;
  if (!identity || !['item_id', 'tool_call_id'].includes(identity.kind) || typeof identity.id !== 'string' || !identity.id || typeof header.scope.native_thread_id !== 'string' || !header.scope.native_thread_id) return null;
  const value = stableStringify({
    connection_id: header.scope.connection_id ?? null,
    correlation_kind: identity.kind,
    correlation_value: identity.id,
    native_thread_id: header.scope.native_thread_id,
    session_id: header.scope.session_id,
    turn_id: header.scope.turn_id
  });
  return { type: 'OperationKey', namespace: `${header.source_contract_id}/operation/${identity.kind}`, known: true, value };
}

function evidenceTraceProjection(reference) {
  return {
    event_id: reference.event_id, fact_id: reference.fact_id, predicate_id: reference.predicate_id,
    operation_identity: reference.operation_identity, operation_key: reference.operation_key,
    trust_status: reference.trust_status, evidence_integrity_status: reference.evidence_integrity_status,
    source_contract_id: reference.source_contract_id, source_contract_version: reference.source_contract_version,
    source_type: reference.source_type, evidence_role: reference.evidence_role,
    derivation_rule_id: reference.derivation_rule_id, derivation_rule_version: reference.derivation_rule_version,
    event_type: reference.event_type, collection_sequence_number: reference.collection_sequence_number,
    observation_status: reference.observation_status, capture_coverage: reference.capture_coverage
  };
}

class WindowInputValidator {
  constructor(options = {}) {
    this.limits = boundedLimits(options);
    this.registryVersion = options.registryVersion || ACTIVE_REGISTRY_VERSION;
    this.expectedManifestDigests = options.expectedManifestDigests || Object.create(null);
    this.minimizeTraceOnLimit = options.minimizeTraceOnLimit === true;
    this.onFact = typeof options.onFact === 'function' ? options.onFact : null;
    this.state = 'CREATED';
    this.error = null;
    this.buffer = Buffer.alloc(0);
    this.totalInputBytes = 0;
    this.maxBufferedInputBytes = 0;
    this.stateEstimateBytes = 0;
    this.frames = 0;
    this.header = null;
    this.eventChunks = 0;
    this.gapChunks = 0;
    this.eventCount = 0;
    this.gapCount = 0;
    this.chunkDigests = [];
    this.seenEventIds = new Map();
    this.facts = new Map();
    this.operations = new Map();
    this.unresolvedEvidence = [];
    this.unknownIdentityCount = 0;
    this.untrustedCount = 0;
    this.conflicts = [];
    this.gaps = [];
    this.gapLedgerStatuses = [];
    this.unknownGapLedger = false;
    this.finalCoverage = null;
    this.finalManifestDigest = null;
    this.windowResult = null;
    this.traceReferenceBytes = 0;
    this.traceReferenceCount = 0;
    this.traceOverLimit = false;
  }

  _fail(code, message = code, status = 'INVALID') {
    this.error = { code, message };
    this.state = status;
    this.buffer = Buffer.alloc(0);
    throw new WindowProtocolError(code, message, status);
  }

  feed(input) {
    if (TERMINAL.has(this.state)) throw new WindowProtocolError('P23_STREAM_TERMINAL', `stream already ${this.state}`);
    const incoming = Buffer.isBuffer(input) ? input : Buffer.from(input);
    this.totalInputBytes += incoming.byteLength;
    if (this.totalInputBytes > this.limits.maxTotalInputBytes) this._fail('P23_TOTAL_INPUT_LIMIT', 'total serialized input exceeds the unchanged 4 MiB budget', 'LIMIT_REACHED');
    const results = [];
    let cursor = 0;
    if (this.buffer.length) {
      const newline = incoming.indexOf(0x0a);
      if (newline < 0) {
        if (this.buffer.length + incoming.length > this.limits.maxFrameBytes) this._fail('P23_FRAME_LIMIT', 'unterminated frame exceeds per-frame budget', 'LIMIT_REACHED');
        this.buffer = Buffer.concat([this.buffer, incoming]);
        this.maxBufferedInputBytes = Math.max(this.maxBufferedInputBytes, this.buffer.length);
        return results;
      }
      if (this.buffer.length + newline > this.limits.maxFrameBytes) this._fail('P23_FRAME_LIMIT', 'frame exceeds per-frame budget', 'LIMIT_REACHED');
      const line = Buffer.concat([this.buffer, incoming.subarray(0, newline)]);
      this.buffer = Buffer.alloc(0);
      cursor = newline + 1;
      results.push(this._parseAndAccept(line));
    }
    while (true) {
      const newline = incoming.indexOf(0x0a, cursor);
      if (newline < 0) break;
      if (newline === cursor) this._fail('P23_EMPTY_FRAME');
      if (newline - cursor > this.limits.maxFrameBytes) this._fail('P23_FRAME_LIMIT', 'frame exceeds per-frame budget', 'LIMIT_REACHED');
      results.push(this._parseAndAccept(incoming.subarray(cursor, newline)));
      cursor = newline + 1;
    }
    if (cursor < incoming.length) {
      const remaining = incoming.subarray(cursor);
      if (remaining.length > this.limits.maxFrameBytes) this._fail('P23_FRAME_LIMIT', 'unterminated frame exceeds per-frame budget', 'LIMIT_REACHED');
      this.buffer = remaining;
      this.maxBufferedInputBytes = Math.max(this.maxBufferedInputBytes, this.buffer.length);
    } else this.buffer = Buffer.alloc(0);
    return results;
  }

  _parseAndAccept(line) {
    if (!line.length) this._fail('P23_EMPTY_FRAME');
    this.maxBufferedInputBytes = Math.max(this.maxBufferedInputBytes, line.length);
    let frame;
    try { frame = JSON.parse(line.toString('utf8')); }
    catch { this._fail('P23_JSON_INVALID'); }
    try { return this._accept(frame); }
    catch (error) {
      if (error instanceof WindowProtocolError) throw error;
      this._fail('P23_FRAME_INVALID', error.message);
    }
  }

  finishInput() {
    if (this.state === 'COMPLETE') return this.windowResult;
    if (this.state === 'ABORTED' || this.state === 'INVALID' || this.state === 'LIMIT_REACHED') return this.result();
    if (this.buffer.length) {
      this._fail('P23_TRUNCATED_JSON', 'stream ended with a partial JSON frame');
    }
    this.state = 'INCOMPLETE';
    return this.result();
  }

  _accept(frame) {
    this.frames++;
    if (!frame || typeof frame !== 'object' || Array.isArray(frame)) this._fail('P23_FRAME_INVALID');
    if (frame.protocol_version !== INPUT_PROTOCOL_VERSION) this._fail('P23_PROTOCOL_UNSUPPORTED');
    if (this.state === 'CREATED') {
      if (frame.type !== 'BEGIN_WINDOW') this._fail('P23_BEGIN_REQUIRED');
      return this._acceptBegin(frame);
    }
    if (frame.type === 'ABORT') {
      if (frame.window_id !== this.header.window_id) this._fail('P23_WINDOW_MISMATCH');
      this.state = 'ABORTED';
      return this.result();
    }
    if (this.state !== 'OPEN' && this.state !== 'SENDING') this._fail('P23_WINDOW_STATE');
    if (frame.window_id !== this.header.window_id) this._fail('P23_WINDOW_MISMATCH');
    if (frame.type === 'FACT_CHUNK') return this._acceptChunk(frame, 'FACT_CHUNK');
    if (frame.type === 'GAP_CHUNK') return this._acceptChunk(frame, 'GAP_CHUNK');
    if (frame.type === 'END_WINDOW') return this._acceptEnd(frame);
    if (frame.type === 'COVERAGE_UPDATE') this._fail('P23_COVERAGE_UPDATE_UNSUPPORTED', 'coverage is finalized only by END_WINDOW in v1');
    this._fail('P23_FRAME_TYPE_UNSUPPORTED');
  }

  _acceptBegin(frame) {
    const contract = getContracts(frame.contract_registry_version).find(item => item.contract_id === frame.source_contract_id) || null;
    if (!contract || frame.contract_registry_version !== this.registryVersion || contract.version !== frame.source_contract_version) this._fail('P23_CONTRACT_UNSUPPORTED');
    if (typeof frame.window_id !== 'string' || !frame.window_id || !frame.scope || typeof frame.scope.session_id !== 'string' || !frame.scope.session_id || frame.scope.source_type !== contract.source_type || typeof frame.scope.turn_id !== 'string' || !frame.scope.turn_id || (frame.scope.native_thread_id !== null && typeof frame.scope.native_thread_id !== 'string')) this._fail('P23_SCOPE_INVALID');
    if (!Array.isArray(frame.collector_epochs) || frame.collector_epochs.length < 1 || frame.collector_epochs.some(id => typeof id !== 'string' || !id) || new Set(frame.collector_epochs).size !== frame.collector_epochs.length) this._fail('P23_EPOCH_INVALID');
    if (frame.trust_domain !== 'SYNTHETIC_TEST_ONLY' || frame.synthetic_trust_assertion !== 'SYNTHETIC_ASSUMED') this._fail('P23_TRUST_NOT_SUPPORTED', 'only explicit synthetic test assertions are accepted; authenticity remains unverified', 'UNSUPPORTED');
    if (!frame.rule || frame.rule.rule_id !== 'P15-PER-TURN-DISTINCT-OPERATION-COUNT' || frame.rule.rule_version !== '1.0.0' || !Number.isSafeInteger(frame.rule.max_operation_count) || frame.rule.max_operation_count < 0) this._fail('P23_RULE_UNSUPPORTED', 'v1 supports only the versioned exact Operation Count rule', 'UNSUPPORTED');
    if (!frame.fact_projection || frame.fact_projection.predicate_id !== 'ToolStarted@1.0.0' || frame.fact_projection.derivation_rule_id !== 'P15-TOOL-START-REPORTED' || frame.fact_projection.derivation_rule_version !== '1.0.0' || frame.fact_projection.event_type !== 'TOOL_STARTED') this._fail('P23_FACT_PROJECTION_UNSUPPORTED', 'v1 consumes only the Phase 1.5 ToolStarted fact projection', 'UNSUPPORTED');
    if (!Number.isSafeInteger(frame.expected_event_count) || frame.expected_event_count < 0 || frame.expected_event_count > this.limits.maxEvents) this._fail('P23_EVENT_LIMIT', 'declared event count exceeds the existing event budget', frame.expected_event_count > this.limits.maxEvents ? 'LIMIT_REACHED' : 'INVALID');
    if (!Number.isSafeInteger(frame.expected_chunk_count) || frame.expected_chunk_count < 0 || frame.expected_chunk_count > this.limits.maxChunks) this._fail('P23_CHUNK_LIMIT', 'declared chunk count exceeds the bounded chunk budget', 'LIMIT_REACHED');
    this.header = structuredClone(frame);
    this.state = 'OPEN';
    return this.result();
  }

  _validateChunkEnvelope(frame, type) {
    if (frame.source_contract_id !== this.header.source_contract_id || frame.source_contract_version !== this.header.source_contract_version) this._fail('P23_SOURCE_MISMATCH');
    if (stableStringify(frame.scope) !== stableStringify(this.header.scope)) this._fail('P23_SCOPE_MISMATCH');
    if (!this.header.collector_epochs.includes(frame.collector_epoch)) this._fail('P23_EPOCH_UNKNOWN');
    const rows = type === 'FACT_CHUNK' ? frame.facts : frame.gaps;
    const expectedCount = type === 'FACT_CHUNK' ? frame.event_count : frame.gap_count;
    if (!Array.isArray(rows) || !Number.isSafeInteger(expectedCount) || expectedCount !== rows.length) this._fail('P23_EVENT_COUNT_MISMATCH');
    if (type === 'FACT_CHUNK' && frame.fact_count !== rows.length) this._fail('P23_FACT_COUNT_MISMATCH');
    if (frame.byte_count !== Buffer.byteLength(stableStringify(rows), 'utf8')) this._fail('P23_BYTE_COUNT_MISMATCH');
    if (frame.digest !== sha(framePayload(frame))) this._fail('P23_CHUNK_DIGEST_MISMATCH');
    return rows;
  }

  _acceptChunk(frame, type) {
    this.state = 'SENDING';
    const isEvent = type === 'FACT_CHUNK';
    const expectedIndex = isEvent ? this.eventChunks : this.gapChunks;
    if (!Number.isSafeInteger(frame.chunk_index) || frame.chunk_index !== expectedIndex) this._fail('P23_CHUNK_ORDER');
    const rows = this._validateChunkEnvelope(frame, type);
    if (isEvent) {
      if (this.eventCount + rows.length > this.limits.maxEvents || this.eventCount + rows.length > this.header.expected_event_count) this._fail('P23_EVENT_LIMIT', 'event budget or declared count exceeded', 'LIMIT_REACHED');
      for (const row of rows) this._acceptFact(row, frame.collector_epoch);
      this.eventCount += rows.length;
      this.eventChunks++;
    } else {
      if (this.gapCount + rows.length > this.limits.maxGapRecords) this._fail('P23_GAP_LIMIT', 'gap evidence budget exceeded', 'LIMIT_REACHED');
      if (!['VALID', 'INCOMPLETE', 'INVALID', 'RECOVERY_FAILED', 'MISSING', 'LIMIT_REACHED'].includes(frame.ledger_status)) this._fail('P23_LEDGER_STATUS_INVALID');
      this.gapLedgerStatuses.push(frame.ledger_status);
      if (frame.ledger_status !== 'VALID') this.unknownGapLedger = true;
      for (const gap of rows) {
        if (!gap || typeof gap.gap_id !== 'string' || typeof gap.reason !== 'string') this._fail('P23_GAP_INVALID');
        if (gap.session_id !== this.header.scope.session_id || gap.source_type !== this.header.scope.source_type || gap.source_contract_id !== this.header.source_contract_id) this._fail('P23_GAP_SCOPE_MISMATCH');
        if (gap.collector_epoch && gap.collector_epoch !== frame.collector_epoch) this._fail('P23_GAP_EPOCH_MISMATCH');
        if (frame.ledger_status === 'VALID') this.gaps.push({ gap_id: gap.gap_id, reason: gap.reason, collector_epoch: frame.collector_epoch });
      }
      this.gapCount += rows.length;
      this.gapChunks++;
    }
    if (this.eventChunks + this.gapChunks > this.limits.maxChunks) this._fail('P23_CHUNK_LIMIT', 'chunk budget exceeded', 'LIMIT_REACHED');
    this.chunkDigests.push(frame.digest);
    return this.result();
  }

  _acceptFact(row, epoch) {
    if (!row || typeof row !== 'object' || typeof row.event_id !== 'string' || !row.event_id || typeof row.fact_id !== 'string' || !row.fact_id || !Object.hasOwn(row, 'operation_identity')) this._fail('P23_FACT_INVALID');
    if (row.operation_identity !== null && (typeof row.operation_identity !== 'object' || !['item_id', 'tool_call_id'].includes(row.operation_identity.kind) || typeof row.operation_identity.id !== 'string' || !row.operation_identity.id)) this._fail('P23_OPERATION_ID_INVALID');
    if (!['SYNTHETIC_ASSUMED', 'UNVERIFIED', 'UNKNOWN'].includes(row.trust_status)) this._fail('P23_TRUST_STATUS_INVALID');
    if (!['VERIFIED', 'UNVERIFIED', 'UNKNOWN', 'INVALID'].includes(row.evidence_integrity_status)) this._fail('P23_EVIDENCE_INTEGRITY_INVALID');
    if ((row.session_id !== undefined && row.session_id !== this.header.scope.session_id) || (row.source_type !== undefined && row.source_type !== this.header.scope.source_type) || (row.turn_id !== undefined && row.turn_id !== this.header.scope.turn_id) || (row.source_contract_id !== undefined && row.source_contract_id !== this.header.source_contract_id) || (row.source_contract_version !== undefined && row.source_contract_version !== this.header.source_contract_version)) this._fail('P23_CROSS_SCOPE_FACT');
    if (row.collector_epoch && row.collector_epoch !== epoch) this._fail('P23_EPOCH_MISMATCH');
    if (row.collection_sequence_number !== null && row.collection_sequence_number !== undefined && (!Number.isSafeInteger(row.collection_sequence_number) || row.collection_sequence_number < 1)) this._fail('P23_SEQUENCE_INVALID');
    if (!Array.isArray(row.capture_coverage) || row.capture_coverage.length !== 5 || typeof row.capture_coverage[0] !== 'string' || typeof row.capture_coverage[1] !== 'string' || row.capture_coverage.slice(2).some(value => typeof value !== 'boolean')) this._fail('P23_CAPTURE_COVERAGE_INVALID');
    const rowDigest = sha(row);
    const oldEvent = this.seenEventIds.get(row.event_id);
    if (oldEvent) {
      if (oldEvent !== rowDigest) this.conflicts.push({ fact_id: row.fact_id, event_id: row.event_id, conflict_type: 'EVENT_IDENTITY' });
      else this._fail('P23_DUPLICATE_EVENT');
    } else this.seenEventIds.set(row.event_id, rowDigest);
    const oldFact = this.facts.get(row.fact_id);
    if (oldFact) {
      if (oldFact !== rowDigest) this.conflicts.push({ fact_id: row.fact_id, event_id: row.event_id, conflict_type: 'FACT_IDENTITY' });
      else this._fail('P23_DUPLICATE_FACT');
    } else this.facts.set(row.fact_id, rowDigest);
    if (row.conflict === true) this.conflicts.push({ fact_id: row.fact_id, event_id: row.event_id });
    const typedOperationKey = expandOperationIdentity(row.operation_identity, this.header) || row.operation_key;
    const key = operationIdentity(typedOperationKey);
    this.stateEstimateBytes += Buffer.byteLength(row.event_id, 'utf8') + Buffer.byteLength(row.fact_id, 'utf8') + Buffer.byteLength(key || 'UNKNOWN_OPERATION_ID', 'utf8');
    if ((this._referenceCount || 0) >= this.limits.maxEvidenceReferences) this._fail('P23_EVIDENCE_REF_LIMIT', 'evidence reference state budget exceeded', 'LIMIT_REACHED');
    const reference = {
      event_id: row.event_id, fact_id: row.fact_id,
      collector_epoch: epoch,
      operation_identity: row.operation_identity ? structuredClone(row.operation_identity) : null,
      ...(!row.operation_identity && typedOperationKey ? { operation_key: structuredClone(typedOperationKey) } : {}),
      predicate_id: this.header.fact_projection.predicate_id,
      source_contract_id: this.header.source_contract_id,
      source_contract_version: this.header.source_contract_version,
      source_type: this.header.scope.source_type,
      evidence_role: 'counted-operation',
      derivation_rule_id: this.header.fact_projection.derivation_rule_id,
      derivation_rule_version: this.header.fact_projection.derivation_rule_version,
      event_type: this.header.fact_projection.event_type,
      collection_sequence_number: row.collection_sequence_number ?? null,
      observation_status: row.observation_status || 'MOCK',
      capture_coverage: { state: row.capture_coverage[0], capture_mode: row.capture_coverage[1], redacted: row.capture_coverage[2], truncated: row.capture_coverage[3], gap: row.capture_coverage[4] },
      trust_status: row.trust_status,
      evidence_integrity_status: row.evidence_integrity_status,
      _ordinal: this.eventCount
    };
    if (!key || row.trust_status !== 'SYNTHETIC_ASSUMED' || row.evidence_integrity_status !== 'VERIFIED') reference.evidence_role = 'unresolved-candidate';
    this._referenceCount = (this._referenceCount || 0) + 1;
    this.traceReferenceBytes += Buffer.byteLength(stableStringify(evidenceTraceProjection(reference)), 'utf8');
    this.traceReferenceCount++;
    this.stateEstimateBytes += Buffer.byteLength(row.event_id, 'utf8') + Buffer.byteLength(row.fact_id, 'utf8') + 48 + Buffer.byteLength(stableStringify(row.operation_identity || typedOperationKey || null), 'utf8') + Buffer.byteLength(row.trust_status, 'utf8') + Buffer.byteLength(row.evidence_integrity_status, 'utf8');
    if (!key) {
      this.unknownIdentityCount++;
      reference.evidence_role = 'unresolved-candidate';
      this._recordWitnessFact({ identity: null, operationKey: typedOperationKey, reference, eligible: false });
      if (!this.traceOverLimit) this.unresolvedEvidence.push(reference);
      this._updateTraceLimitLowerBound();
      return;
    }
    if (row.trust_status !== 'SYNTHETIC_ASSUMED' || row.evidence_integrity_status !== 'VERIFIED') {
      this.untrustedCount++;
      reference.evidence_role = 'unresolved-candidate';
      this._recordWitnessFact({ identity: key, operationKey: typedOperationKey, reference, eligible: false });
      if (!this.traceOverLimit) this.unresolvedEvidence.push(reference);
      this._updateTraceLimitLowerBound();
      return;
    }
    this._recordWitnessFact({ identity: key, operationKey: typedOperationKey, reference, eligible: true });
    let operation = this.operations.get(key);
    if (!operation) {
      if (this.operations.size >= this.limits.maxDistinctOperations) this._fail('P23_OPERATION_STATE_LIMIT', 'exact distinct identity state budget exceeded', 'LIMIT_REACHED');
      operation = { operation_key: structuredClone(typedOperationKey), references: [] };
      this.operations.set(key, operation);
    }
    if (!this.traceOverLimit || !this.minimizeTraceOnLimit) operation.references.push(reference);
    this._updateTraceLimitLowerBound();
  }

  _recordWitnessFact(input) {
    if (this.onFact) this.onFact({ ...input, header: this.header, conflict_count: this.conflicts.length });
  }

  _updateTraceLimitLowerBound() {
    if (this.traceOverLimit || this.traceReferenceBytes + 2 + Math.max(0, this.traceReferenceCount - 1) <= MODEL_B_TRACE_LIMIT_BYTES) return;
    this.traceOverLimit = true;
    if (!this.minimizeTraceOnLimit) return;
    this.unresolvedEvidence.length = 0;
    for (const operation of this.operations.values()) operation.references.length = 0;
  }

  _acceptEnd(frame) {
    if (frame.chunk_count !== this.eventChunks || frame.event_count !== this.eventCount || frame.gap_chunk_count !== this.gapChunks || frame.gap_count !== this.gapCount) this._fail('P23_MANIFEST_COUNT_MISMATCH');
    if (frame.chunk_count !== this.header.expected_chunk_count || frame.event_count !== this.header.expected_event_count) this._fail('P23_MANIFEST_DECLARATION_MISMATCH');
    if (!Array.isArray(frame.chunk_digests) || stableStringify(frame.chunk_digests) !== stableStringify(this.chunkDigests)) this._fail('P23_MANIFEST_DIGEST_LIST_MISMATCH');
    const headerDigest = sha(this.header);
    if (frame.header_digest !== headerDigest) this._fail('P23_HEADER_DIGEST_MISMATCH');
    if (frame.manifest_digest !== sha({ window_id: frame.window_id, header_digest: headerDigest, chunk_digests: frame.chunk_digests, event_count: frame.event_count, gap_count: frame.gap_count, coverage: frame.coverage })) this._fail('P23_MANIFEST_DIGEST_MISMATCH');
    if (this.expectedManifestDigests[this.header.window_id] && this.expectedManifestDigests[this.header.window_id] !== frame.manifest_digest) this._fail('P23_EXPECTED_MANIFEST_MISMATCH');
    this.sealDigestVerified = this.expectedManifestDigests[this.header.window_id] === frame.manifest_digest;
    if (!frame.coverage || !['COMPLETE_FOR_DECLARED_SCOPE', 'GAPPED', 'UNKNOWN', 'CONFLICT', 'MISSING'].includes(frame.coverage.state) || typeof frame.coverage.closed_world !== 'boolean' || !['VALID', 'INCOMPLETE', 'INVALID', 'RECOVERY_FAILED', 'MISSING', 'LIMIT_REACHED', 'NOT_REQUIRED_SYNTHETIC_FIXTURE'].includes(frame.coverage.gap_ledger_status || 'NOT_REQUIRED_SYNTHETIC_FIXTURE')) this._fail('P23_COVERAGE_INVALID');
    this.finalCoverage = structuredClone(frame.coverage);
    this.finalManifestDigest = frame.manifest_digest;
    this.state = 'COMPLETE';
    this.windowResult = this._evaluate();
    return this.windowResult;
  }

  _evaluate() {
    const count = this.operations.size;
    const limit = this.header.rule.max_operation_count;
    const positiveViolation = count > limit;
    const ledgerClear = ['VALID', 'NOT_REQUIRED_SYNTHETIC_FIXTURE'].includes(this.finalCoverage?.gap_ledger_status || 'NOT_REQUIRED_SYNTHETIC_FIXTURE') && !this.unknownGapLedger;
    const completeSeal = this.finalCoverage?.state === 'COMPLETE_FOR_DECLARED_SCOPE' && this.finalCoverage.closed_world === true && this.finalCoverage.synthetic_seal === true && this.gaps.length === 0 && ledgerClear && this.sealDigestVerified === true;
    let truth = 'UNKNOWN';
    let status = 'PARTIAL';
    let reason = null;
    if (this.conflicts.length || this.finalCoverage?.state === 'CONFLICT') {
      status = 'CONFLICT'; reason = 'conflicting evidence';
    } else if (positiveViolation) {
      truth = 'TRUE'; status = 'PARTIAL'; reason = 'positive trusted lower bound exceeds the count limit';
    } else if (completeSeal && this.unknownIdentityCount === 0 && this.untrustedCount === 0) {
      truth = 'FALSE'; status = 'EVALUATED'; reason = 'verified synthetic complete window is within the count limit';
    } else {
      status = this.finalCoverage?.state === 'MISSING' ? 'PARTIAL' : 'PARTIAL';
      reason = this.gaps.length ? 'known gap prevents a closed-world negative claim' : this.unknownIdentityCount || this.untrustedCount ? 'unresolved or untrusted operation evidence' : 'window coverage seal is incomplete';
    }
    const internalTruth = truth;
    const resultEvidenceRefs = [...this.operations.values()].flatMap(item => item.references).concat(this.unresolvedEvidence)
      .sort((a, b) => a._ordinal - b._ordinal)
      .map(({ _ordinal, ...reference }) => reference);
    const coreRefs = resultEvidenceRefs.map(reference => ({
      evidence_id: reference.event_id, fact_id: reference.fact_id,
      source_contract_id: reference.source_contract_id, role: 'counted-operation'
    }));
    const coverageStatus = [{
      requirement_id: `count:${this.header.source_contract_id}`,
      coverage_id: this.finalCoverage.coverage_id || `coverage:${this.header.window_id}`,
      state: this.finalCoverage.state,
      closed_world: this.finalCoverage.closed_world === true && completeSeal,
      source_contract_id: this.header.source_contract_id,
      predicate: 'ToolStarted',
      fields: this.finalCoverage.fields || ['operation_key', 'tool_class'],
      ...(!positiveViolation ? { proof_role: 'negative-proof' } : {}),
      ...(this.finalCoverage.assertion_authority ? { assertion_authority: this.finalCoverage.assertion_authority } : {}),
      ...(this.finalCoverage.observation_window ? { observation_window: this.finalCoverage.observation_window } : {}),
      ...(this.finalCoverage.limitations ? { limitations: this.finalCoverage.limitations } : {})
    }];
    const traceEnvelope = { evidence_refs: [], missing_evidence: [], coverage_status: coverageStatus, conflicts: this.conflicts, unresolved_conditions: reason ? [reason] : [] };
    const traceBytes = this.minimizeTraceOnLimit && this.traceOverLimit
      ? Buffer.byteLength(stableStringify(traceEnvelope), 'utf8') + this.traceReferenceBytes + Math.max(0, this.traceReferenceCount - 1)
      : Buffer.byteLength(stableStringify({ ...traceEnvelope, evidence_refs: resultEvidenceRefs.map(evidenceTraceProjection) }), 'utf8');
    if (traceBytes > MODEL_B_TRACE_LIMIT_BYTES) {
      truth = 'UNKNOWN'; status = 'LIMIT_REACHED'; reason = 'Model B evidence trace byte budget reached';
      coverageStatus[0].state = 'UNKNOWN'; coverageStatus[0].closed_world = false;
    }
    return {
      result_id: `wr-${sha({ window_id: this.header.window_id, rule: this.header.rule, count, truth, status }).slice(0, 24)}`,
      window_id: this.header.window_id, rule_id: this.header.rule.rule_id, rule_version: this.header.rule.rule_version,
      truth_value: truth, internal_truth_diagnostic: status === 'LIMIT_REACHED' ? internalTruth : undefined, evaluation_status: status, completeness: status === 'EVALUATED' ? 'COMPLETE' : status === 'LIMIT_REACHED' ? 'INCOMPLETE' : 'PARTIAL',
      distinct_operation_count_lower_bound: count, operation_count_limit: limit,
      evidence_refs: status === 'LIMIT_REACHED' ? [] : resultEvidenceRefs,
      coverage: { state: coverageStatus[0].state, closed_world: coverageStatus[0].closed_world, coverage_id: coverageStatus[0].coverage_id, gaps: this.gaps.map(item => item.gap_id), ledger_statuses: this.gapLedgerStatuses, gap_ledger_status: this.finalCoverage.gap_ledger_status || 'NOT_REQUIRED_SYNTHETIC_FIXTURE', synthetic_seal_verified: completeSeal },
      trust: { trust_domain: 'SYNTHETIC_TEST_ONLY', synthetic_assertions_accepted: true, source_authenticity: 'UNVERIFIED', authenticity_claim: false, unresolved_identity_count: this.unknownIdentityCount, untrusted_fact_count: this.untrustedCount },
      conflicts: status === 'LIMIT_REACHED' ? [] : this.conflicts, unresolved_conditions: reason ? [reason] : [],
      resource_usage: { total_input_bytes: this.totalInputBytes, max_buffered_input_bytes: this.maxBufferedInputBytes, state_serialized_key_reference_estimate_bytes: this.stateEstimateBytes, frame_count: this.frames, event_count: this.eventCount, chunk_count: this.eventChunks, predicate_update_count: this.eventCount, finalization_count: 1, distinct_operation_count: count, retained_approval_ids: 0, retained_evidence_references: status === 'LIMIT_REACHED' ? 0 : (this._referenceCount || 0), retained_event_objects: 0, retained_fact_payloads: 0, retained_identity_keys: this.seenEventIds.size + this.facts.size + this.operations.size, evidence_trace_bytes: traceBytes, max_evidence_trace_bytes: MODEL_B_TRACE_LIMIT_BYTES }
    };
  }

  result() {
    if (this.windowResult) return { state: this.state, result: this.windowResult, error: this.error };
    if (!this.header) return { state: this.state, result: null, error: this.error };
    if (this.state === 'COMPLETE') return { state: this.state, result: this.windowResult, error: this.error };
    return { state: this.state, error: this.error, result: {
      window_id: this.header.window_id, truth_value: 'UNKNOWN', evaluation_status: this.state === 'LIMIT_REACHED' ? 'LIMIT_REACHED' : this.state === 'UNSUPPORTED' || this.state === 'INVALID' ? 'UNSUPPORTED' : 'PARTIAL', completeness: 'INCOMPLETE', evidence_refs: [],
      coverage: { state: 'UNKNOWN', closed_world: false, synthetic_seal_verified: false },
      trust: { trust_domain: 'SYNTHETIC_TEST_ONLY', source_authenticity: 'UNVERIFIED', authenticity_claim: false },
      resource_usage: { total_input_bytes: this.totalInputBytes, max_buffered_input_bytes: this.maxBufferedInputBytes, state_serialized_key_reference_estimate_bytes: this.stateEstimateBytes, event_count: this.eventCount, retained_identity_keys: this.seenEventIds.size + this.facts.size + this.operations.size, retained_evidence_references: this._referenceCount || 0, retained_event_objects: 0, retained_fact_payloads: 0 }
    } };
  }
}

function supportedRule(rule) {
  return rule?.schema_version === 'model-b-rule.v1' && rule.rule_id === 'P15-PER-TURN-DISTINCT-OPERATION-COUNT' && rule.version === '1.0.0';
}

function assessIncrementalCompatibility(rule) {
  if (supportedRule(rule)) return { status: 'SUPPORTED_WITH_STATE_GROWTH', exact: true, retained_state: 'distinct typed OperationKey set plus bounded provenance refs', requires_window_seal_for_false: true };
  return { status: 'UNSUPPORTED', exact: false, fallback: 'Canonical Model B only if existing Worker budgets allow; otherwise UNKNOWN / UNSUPPORTED or LIMIT_REACHED' };
}

module.exports = { INPUT_PROTOCOL_VERSION, DEFAULT_LIMITS, MODEL_B_TRACE_LIMIT_BYTES, WindowProtocolError, WindowInputValidator, makeChunk, makeWindowFrames, encodeFrames, operationIdentity, assessIncrementalCompatibility };
