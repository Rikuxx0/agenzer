'use strict';

const crypto = require('node:crypto');
const { stableStringify } = require('../canonical');

const CHAIN_VERSION = 'phase-1.7-integrity-chain.v1';
const HASH_ALGORITHM = 'sha256';
const DOMAIN = 'AGENZER-RESEARCH-EVIDENCE-CHAIN\u0000';
const DANGEROUS_KEYS = new Set(['__proto__', 'prototype', 'constructor']);
const MAX_CHAIN_EVENTS = 10000;
const MAX_EVENT_BYTES = 1024 * 1024;
const MAX_CHAIN_BYTES = 16 * 1024 * 1024;

function sha256(value) { return crypto.createHash(HASH_ALGORITHM).update(value).digest('hex'); }
function assertJson(value, depth = 0, maxDepth = 64, seen = new Set()) {
  if (depth > maxDepth) throw new Error('event exceeds canonical JSON depth limit');
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('event contains a non-finite number');
    return;
  }
  if (typeof value !== 'object') throw new Error('event contains a value outside JSON');
  if (seen.has(value)) throw new Error('event contains a cycle');
  seen.add(value);
  if (Array.isArray(value)) {
    for (const child of value) assertJson(child, depth + 1, maxDepth, seen);
  } else {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) throw new Error('event must use plain JSON objects');
    for (const [key, child] of Object.entries(value)) {
      if (DANGEROUS_KEYS.has(key)) throw new Error('event contains an unsafe object key');
      if (child === undefined) throw new Error('event contains undefined');
      assertJson(child, depth + 1, maxDepth, seen);
    }
  }
  seen.delete(value);
}
function namespaceOf(event) {
  if (!event || typeof event.session_id !== 'string' || typeof event.source?.type !== 'string' || typeof event.source?.adapter_version !== 'string' || typeof event.schema_version !== 'string') throw new Error('event lacks a source/session/contract namespace');
  return { source_type: event.source.type, schema_version: event.schema_version, adapter_version: event.source.adapter_version, session_id: event.session_id };
}
function canonicalEvent(event) {
  assertJson(event);
  const encoded = stableStringify(event);
  if (Buffer.byteLength(encoded) > MAX_EVENT_BYTES) throw new Error('event exceeds integrity-chain byte limit');
  return encoded;
}
function initialCommitment({ checkpoint_id, source_scope, first_sequence }) {
  const body = { domain: DOMAIN, chain_version: CHAIN_VERSION, checkpoint_id, source_scope, first_sequence };
  return sha256(stableStringify(body));
}

// This helper creates an explicit test anchor. Its output is only trusted when
// the caller retains it independently of the chain under verification.
function createTestCheckpoint({ checkpoint_id, source_scope, first_sequence = 1 }) {
  if (!/^[a-z0-9._:-]{1,128}$/i.test(checkpoint_id || '')) throw new Error('invalid checkpoint id');
  if (!source_scope || ['source_type', 'schema_version', 'adapter_version', 'session_id'].some(key => typeof source_scope[key] !== 'string')) throw new Error('invalid source/contract/session scope');
  if (!Number.isSafeInteger(first_sequence) || first_sequence < 1) throw new Error('invalid first sequence');
  const scope = { source_type: source_scope.source_type, schema_version: source_scope.schema_version, adapter_version: source_scope.adapter_version, session_id: source_scope.session_id };
  return Object.freeze({ schema_version: 'phase-1.7-test-checkpoint.v1', checkpoint_id, source_scope: scope, first_sequence, initial_hash: initialCommitment({ checkpoint_id, source_scope: scope, first_sequence }), authority: 'TEST_FIXTURE_ONLY' });
}

function sealChain(events, checkpoint) {
  if (!checkpoint || checkpoint.schema_version !== 'phase-1.7-test-checkpoint.v1' || checkpoint.authority !== 'TEST_FIXTURE_ONLY') throw new Error('a retained synthetic test checkpoint is required');
  if (!Array.isArray(events) || events.length > MAX_CHAIN_EVENTS) throw new Error('event count exceeds integrity-chain limit');
  const expectedScope = checkpoint.source_scope;
  const records = [];
  const seenIds = new Set();
  let previousHash = checkpoint.initial_hash;
  let expectedSequence = checkpoint.first_sequence;
  let canonicalBytes = 0;
  for (const event of events) {
    const scope = namespaceOf(event);
    if (scope.source_type !== expectedScope.source_type || scope.session_id !== expectedScope.session_id) throw new Error('event crossed the chain source/session namespace');
    if (!Number.isSafeInteger(event.sequence_number) || event.sequence_number !== expectedSequence) throw new Error(`sequence gap or reordering at ${expectedSequence}`);
    if (typeof event.event_id !== 'string' || seenIds.has(event.event_id)) throw new Error('duplicate or missing event identity');
    seenIds.add(event.event_id);
    const encodedEvent = canonicalEvent(event);
    canonicalBytes += Buffer.byteLength(encodedEvent);
    if (canonicalBytes > MAX_CHAIN_BYTES) throw new Error('chain exceeds canonical event byte limit');
    const eventDigest = sha256(encodedEvent);
    const body = { domain: DOMAIN, chain_version: CHAIN_VERSION, source_scope: expectedScope, sequence: expectedSequence, canonical_event: event, previous_hash: previousHash };
    const hash = sha256(stableStringify(body));
    records.push({ sequence: expectedSequence, event_id: event.event_id, event_digest: eventDigest, previous_hash: previousHash, hash, event });
    previousHash = hash;
    expectedSequence++;
  }
  return {
    schema_version: CHAIN_VERSION,
    hash_algorithm: HASH_ALGORITHM,
    domain_separator: DOMAIN,
    source_scope: expectedScope,
    checkpoint_id: checkpoint.checkpoint_id,
    first_sequence: checkpoint.first_sequence,
    event_count: records.length,
    end_sequence: records.length ? records.at(-1).sequence : checkpoint.first_sequence - 1,
    initial_hash: checkpoint.initial_hash,
    records,
    head_hash: previousHash
  };
}

function createTestTerminalAnchor(chain, terminal_id = `${chain.checkpoint_id}:terminal`) {
  return Object.freeze({ schema_version: 'phase-1.7-test-terminal.v1', terminal_id, source_scope: chain.source_scope, first_sequence: chain.first_sequence, event_count: chain.event_count, end_sequence: chain.end_sequence, head_hash: chain.head_hash, authority: 'TEST_FIXTURE_ONLY' });
}

function verifyChain(chain, { initialCheckpoint, terminalAnchor = null } = {}) {
  const fail = (reason, checkpointBinding = 'UNKNOWN') => ({ internal_consistency: 'INVALID', checkpoint_binding: checkpointBinding, producer_authenticity: 'UNVERIFIED', complete_observation: 'UNKNOWN', truncation_status: 'UNKNOWN', failure: reason });
  if (!chain || chain.schema_version !== CHAIN_VERSION || chain.hash_algorithm !== HASH_ALGORITHM || chain.domain_separator !== DOMAIN || !Array.isArray(chain.records)) return fail('unsupported chain envelope');
  if (chain.records.length > MAX_CHAIN_EVENTS) return fail('event count exceeds integrity-chain limit');
  if (!initialCheckpoint || initialCheckpoint.schema_version !== 'phase-1.7-test-checkpoint.v1' || initialCheckpoint.authority !== 'TEST_FIXTURE_ONLY') return { internal_consistency: 'UNKNOWN', checkpoint_binding: 'UNKNOWN', producer_authenticity: 'UNVERIFIED', complete_observation: 'UNKNOWN', truncation_status: 'UNKNOWN', failure: 'trusted initial checkpoint not supplied' };
  let recomputedInitial;
  try { recomputedInitial = initialCommitment(initialCheckpoint); }
  catch (error) { return fail(error.message); }
  if (initialCheckpoint.initial_hash !== recomputedInitial || chain.checkpoint_id !== initialCheckpoint.checkpoint_id || chain.initial_hash !== initialCheckpoint.initial_hash || stableStringify(chain.source_scope) !== stableStringify(initialCheckpoint.source_scope) || chain.first_sequence !== initialCheckpoint.first_sequence) return fail('chain does not bind to the retained initial checkpoint', 'INVALID');
  let previousHash = initialCheckpoint.initial_hash;
  const seenIds = new Set();
  let expectedSequence = initialCheckpoint.first_sequence;
  let canonicalBytes = 0;
  try {
    for (const record of chain.records) {
      if (!record || record.sequence !== expectedSequence || typeof record.event_id !== 'string' || seenIds.has(record.event_id)) return fail('duplicate identity, missing identity, sequence gap, or reordered record', 'VERIFIED');
      const scope = namespaceOf(record.event);
      if (stableStringify(scope) !== stableStringify(initialCheckpoint.source_scope) || record.event_id !== record.event.event_id || record.previous_hash !== previousHash) return fail('record namespace, event identity, or previous hash mismatch', 'VERIFIED');
      const encodedEvent = canonicalEvent(record.event);
      const eventDigest = sha256(encodedEvent);
      canonicalBytes += Buffer.byteLength(encodedEvent);
      if (canonicalBytes > MAX_CHAIN_BYTES) return fail('chain exceeds canonical event byte limit', 'VERIFIED');
      const body = { domain: DOMAIN, chain_version: CHAIN_VERSION, source_scope: initialCheckpoint.source_scope, sequence: expectedSequence, canonical_event: record.event, previous_hash: previousHash };
      const expectedHash = sha256(stableStringify(body));
      if (eventDigest !== record.event_digest || expectedHash !== record.hash) return fail('event content or chain hash mismatch', 'VERIFIED');
      seenIds.add(record.event_id);
      previousHash = expectedHash;
      expectedSequence++;
    }
  } catch (error) { return fail(error.message, 'VERIFIED'); }
  const endSequence = chain.records.length ? expectedSequence - 1 : initialCheckpoint.first_sequence - 1;
  if (chain.event_count !== chain.records.length || chain.end_sequence !== endSequence || chain.head_hash !== previousHash) return fail('chain termination metadata does not match records', 'VERIFIED');
  if (terminalAnchor) {
    const matches = terminalAnchor.schema_version === 'phase-1.7-test-terminal.v1' && terminalAnchor.authority === 'TEST_FIXTURE_ONLY' &&
      stableStringify(terminalAnchor.source_scope) === stableStringify(chain.source_scope) && terminalAnchor.first_sequence === chain.first_sequence &&
      terminalAnchor.event_count === chain.event_count && terminalAnchor.end_sequence === chain.end_sequence && terminalAnchor.head_hash === chain.head_hash;
    if (!matches) return { internal_consistency: 'VERIFIED', checkpoint_binding: 'VERIFIED', producer_authenticity: 'UNVERIFIED', complete_observation: 'UNVERIFIED', truncation_status: 'INVALID', failure: 'chain does not match the retained terminal checkpoint', verified_event_count: chain.event_count, verified_end_sequence: chain.end_sequence, head_hash: chain.head_hash };
  }
  return {
    internal_consistency: 'VERIFIED',
    checkpoint_binding: 'VERIFIED',
    producer_authenticity: 'UNVERIFIED',
    complete_observation: 'UNVERIFIED',
    truncation_status: terminalAnchor ? 'VERIFIED_AGAINST_TEST_TERMINAL_CHECKPOINT' : 'UNKNOWN_WITHOUT_TERMINAL_CHECKPOINT',
    verified_event_count: chain.event_count,
    verified_end_sequence: chain.end_sequence,
    head_hash: chain.head_hash
  };
}

module.exports = { CHAIN_VERSION, HASH_ALGORITHM, DOMAIN, MAX_CHAIN_EVENTS, MAX_EVENT_BYTES, MAX_CHAIN_BYTES, createTestCheckpoint, sealChain, createTestTerminalAnchor, verifyChain, canonicalEvent };
