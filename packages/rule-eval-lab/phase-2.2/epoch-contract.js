'use strict';

const { SESSION_ID } = require('../../../apps/monitor/storage');
const { digest } = require('../canonical');
const { getContractById } = require('../phase-1.5/source-contracts');

const EPOCH_CONTRACT_VERSION = 'collector-epoch.v1';
const LIFECYCLE_EVENTS = new Set([
  'PROCESS_STARTUP', 'COLLECTOR_START', 'CONNECTION_START', 'COLLECTOR_RESTART',
  'RECONNECTION', 'SESSION_CONTINUATION', 'COLLECTOR_STOP', 'UNEXPECTED_TERMINATION'
]);
const EPOCH_STATUSES = new Set(['ACTIVE', 'CLEAN_STOP', 'UNEXPECTED_TERMINATION', 'UNKNOWN']);

function requiredText(value, field, max = 256) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new TypeError(`${field} must be a non-empty bounded string`);
  return value;
}

function timestamp(value, field, nullable = false) {
  if (nullable && value === null) return null;
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) throw new TypeError(`${field} must be an explicit timestamp`);
  return new Date(value).toISOString();
}

function createCollectorEpoch(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TypeError('collector epoch input must be an object');
  const contract = getContractById(input.sourceContractId);
  if (!contract || contract.source_type !== input.sourceType || contract.version !== input.sourceContractVersion) throw Object.assign(new Error('epoch source contract identity is unsupported'), { code: 'P22_EPOCH_CONTRACT_INVALID' });
  if (!SESSION_ID.test(input.sessionId || '')) throw new TypeError('collector epoch requires a valid AgenZer session ID');
  if (input.connectionId !== null && input.connectionId !== undefined) requiredText(input.connectionId, 'connectionId');
  const event = requiredText(input.lifecycleEvent, 'lifecycleEvent', 64);
  if (!LIFECYCLE_EVENTS.has(event)) throw Object.assign(new Error('collector lifecycle event is unsupported'), { code: 'P22_EPOCH_EVENT_UNSUPPORTED' });
  const start = timestamp(input.epochStart, 'epochStart');
  const end = timestamp(input.epochEnd ?? null, 'epochEnd', true);
  if (end && Date.parse(end) < Date.parse(start)) throw new TypeError('epochEnd precedes epochStart');
  const status = input.epochStatus || (event === 'COLLECTOR_STOP' ? 'CLEAN_STOP' : event === 'UNEXPECTED_TERMINATION' ? 'UNEXPECTED_TERMINATION' : 'ACTIVE');
  if (!EPOCH_STATUSES.has(status) || (event === 'COLLECTOR_STOP' && status !== 'CLEAN_STOP') || (event === 'UNEXPECTED_TERMINATION' && status !== 'UNEXPECTED_TERMINATION')) throw new TypeError('epochStatus conflicts with the observed lifecycle event');
  const body = {
    contract_version: EPOCH_CONTRACT_VERSION,
    source_contract_id: contract.contract_id,
    source_contract_version: contract.version,
    source_type: contract.source_type,
    session_id: input.sessionId,
    connection_id: input.connectionId || null,
    collector_epoch_id: requiredText(input.collectorEpochId, 'collectorEpochId', 128),
    process_instance_id: requiredText(input.processInstanceId, 'processInstanceId', 128),
    collector_instance_id: requiredText(input.collectorInstanceId, 'collectorInstanceId', 128),
    epoch_start: start,
    epoch_end: end,
    lifecycle_event: event,
    epoch_status: status,
    continuity_evidence: {
      relation: input.continuityRelation || 'UNKNOWN',
      authority: 'COLLECTOR_SELF_REPORT',
      verified: false,
      native_sequence_continuity: 'NOT_ESTABLISHED'
    },
    coverage_state: 'UNKNOWN',
    source_authenticity: 'UNVERIFIED'
  };
  if (!['UNKNOWN', 'PROCESS_CONTINUATION_ASSERTED', 'SESSION_CONTINUATION_ASSERTED', 'RECONNECTED_ASSERTED', 'RESTARTED_ASSERTED'].includes(body.continuity_evidence.relation)) throw new TypeError('continuity relation is unsupported');
  body.epoch_digest = digest(body);
  return Object.freeze(body);
}

function verifyCollectorEpoch(epoch) {
  if (!epoch || typeof epoch !== 'object' || Array.isArray(epoch)) return false;
  const { epoch_digest: claimed, ...body } = epoch;
  const contract = getContractById(epoch.source_contract_id);
  return epoch.contract_version === EPOCH_CONTRACT_VERSION && !!contract && contract.source_type === epoch.source_type &&
    contract.version === epoch.source_contract_version && SESSION_ID.test(epoch.session_id || '') &&
    typeof epoch.collector_epoch_id === 'string' && epoch.collector_epoch_id.length > 0 &&
    typeof epoch.process_instance_id === 'string' && typeof epoch.collector_instance_id === 'string' &&
    LIFECYCLE_EVENTS.has(epoch.lifecycle_event) && EPOCH_STATUSES.has(epoch.epoch_status) &&
    epoch.coverage_state === 'UNKNOWN' && epoch.source_authenticity === 'UNVERIFIED' &&
    epoch.continuity_evidence?.authority === 'COLLECTOR_SELF_REPORT' && epoch.continuity_evidence?.verified === false &&
    epoch.continuity_evidence?.native_sequence_continuity === 'NOT_ESTABLISHED' && digest(body) === claimed;
}

function validateEpochIdentitySet(epochs) {
  if (!Array.isArray(epochs)) throw new TypeError('epoch list must be an array');
  const ids = new Map();
  const scopeKeys = new Set();
  for (const epoch of epochs) {
    if (!verifyCollectorEpoch(epoch)) {
      throw Object.assign(new Error('collector epoch record is invalid'), { code: 'P22_EPOCH_RECORD_INVALID' });
    }
    const old = ids.get(epoch.collector_epoch_id);
    if (old && old !== epoch.epoch_digest) throw Object.assign(new Error('collector epoch ID collision'), { code: 'P22_EPOCH_ID_CONFLICT' });
    ids.set(epoch.collector_epoch_id, epoch.epoch_digest);
    const scope = [epoch.session_id, epoch.source_contract_id, epoch.connection_id || ''].join('\0');
    if (!scopeKeys.has(scope)) scopeKeys.add(scope);
  }
  return { unique_epoch_count: ids.size, duplicate_ids: epochs.length - ids.size, scope_count: scopeKeys.size, continuity: 'UNVERIFIED', source_authenticity: 'UNVERIFIED' };
}

function compareEpochs(previous, next, assertedRelation = 'UNKNOWN') {
  if (!verifyCollectorEpoch(previous) || !verifyCollectorEpoch(next)) return { status: 'UNKNOWN', reason: 'epoch_record_missing_or_invalid' };
  if (previous.session_id !== next.session_id || previous.source_contract_id !== next.source_contract_id || previous.source_type !== next.source_type) return { status: 'CONFLICT', reason: 'cross_session_or_source_epoch_transition' };
  if (previous.collector_epoch_id === next.collector_epoch_id && previous.epoch_digest !== next.epoch_digest) return { status: 'CONFLICT', reason: 'epoch_id_reused_with_conflicting_record' };
  if (!['PROCESS_CONTINUATION_ASSERTED', 'SESSION_CONTINUATION_ASSERTED', 'RECONNECTED_ASSERTED', 'RESTARTED_ASSERTED', 'UNKNOWN'].includes(assertedRelation)) return { status: 'UNKNOWN', reason: 'unsupported_transition_assertion' };
  return { status: 'CONTINUITY_UNVERIFIED', relation: assertedRelation, previous_epoch_id: previous.collector_epoch_id, next_epoch_id: next.collector_epoch_id, native_sequence_continuity: 'NOT_ESTABLISHED', authority: 'COLLECTOR_SELF_REPORT' };
}

module.exports = { EPOCH_CONTRACT_VERSION, LIFECYCLE_EVENTS, createCollectorEpoch, verifyCollectorEpoch, validateEpochIdentitySet, compareEpochs };
