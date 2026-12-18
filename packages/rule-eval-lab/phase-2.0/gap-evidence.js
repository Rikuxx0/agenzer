'use strict';

const REASONS = new Set(['OVERSIZED_JSONL_RECORD', 'INVALID_JSONL_RECORD', 'SOURCE_SEQUENCE_GAP', 'COLLECTOR_RESTART', 'COLLECTOR_DISCONNECT', 'OTHER_OBSERVED_GAP']);
const { getContractById } = require('../phase-1.5/source-contracts');

function createGapEvidence({ source, session = null, connection = null, reason, observedAt, affectedScope = null, droppedRecordCount = null, detectionState = 'OBSERVED', persistenceState = 'NOT_PERSISTED', provenance = 'COLLECTOR_SELF_REPORT' }) {
  if (typeof source !== 'string' || !source || !REASONS.has(reason) || typeof observedAt !== 'string' || !Number.isFinite(Date.parse(observedAt))) {
    throw new TypeError('gap evidence requires source, supported reason, and an ISO-compatible observedAt');
  }
  if (droppedRecordCount !== null && (!Number.isSafeInteger(droppedRecordCount) || droppedRecordCount < 0)) {
    throw new TypeError('droppedRecordCount must be a non-negative safe integer or null');
  }
  if (!['OBSERVED', 'INFERRED', 'UNKNOWN'].includes(detectionState)) throw new TypeError('unsupported detectionState');
  if (!['NOT_PERSISTED', 'IN_MEMORY_ONLY', 'DURABLE', 'UNKNOWN'].includes(persistenceState)) throw new TypeError('unsupported persistenceState');
  return Object.freeze({
    evidence_type: 'collection_gap.v1', source, session, connection, reason,
    observed_at: new Date(observedAt).toISOString(), affected_scope: affectedScope,
    dropped_record_count: droppedRecordCount,
    count_precision: droppedRecordCount === null ? 'UNKNOWN' : 'EXACT',
    detection_state: detectionState, persistence_state: persistenceState,
    coverage_impact: detectionState === 'OBSERVED' ? 'OBSERVED_GAP' : 'COMPLETENESS_UNKNOWN',
    provenance,
    authority: 'COLLECTOR_SELF_REPORT_ONLY',
    native_event: false
  });
}

function execJsonDropEvidence(adapter, context, observedAt = new Date().toISOString()) {
  if (Number.isSafeInteger(adapter?.droppedLines) && adapter.droppedLines === 0) return null;
  return createGapEvidence({
    source: 'codex_exec_json', session: context?.sessionId || null,
    connection: context?.connectionId || null, reason: 'OVERSIZED_JSONL_RECORD',
    observedAt, affectedScope: context?.nativeSessionId || 'current_exec_stream',
    droppedRecordCount: Number.isSafeInteger(adapter?.droppedLines) && adapter.droppedLines >= 0 ? adapter.droppedLines : null,
    detectionState: adapter && Number.isSafeInteger(adapter.droppedLines) ? 'OBSERVED' : 'UNKNOWN',
    persistenceState: 'IN_MEMORY_ONLY', provenance: 'codex-exec-json.droppedLines'
  });
}

function applyObservedGapToCoverage(fixture, evidence) {
  if (!fixture || fixture.synthetic !== true || evidence?.evidence_type !== 'collection_gap.v1' || evidence.coverage_impact !== 'OBSERVED_GAP') {
    throw new TypeError('only observed research gap evidence may affect a synthetic fixture');
  }
  const updated = structuredClone(fixture);
  const invalidated = [];
  for (const assertion of updated.coverage_assertions || []) {
    const contract = getContractById(assertion.source_contract_id);
    const assertionSession = assertion.scope?.session_id?.value;
    const assertionThread = assertion.scope?.thread_id?.value;
    if (contract?.source_type !== evidence.source || (evidence.session && evidence.session !== assertionSession)) continue;
    if (evidence.affected_scope && evidence.affected_scope !== 'current_exec_stream' && assertionThread && evidence.affected_scope !== assertionThread) continue;
    assertion.state = 'GAPPED';
    assertion.closed_world = false;
    assertion.gaps = [...new Set([...(assertion.gaps || []), `observed gap evidence: ${evidence.reason}`])];
    invalidated.push(assertion.assertion_id);
  }
  return { fixture: updated, invalidated_coverage_ids: invalidated };
}

module.exports = { createGapEvidence, execJsonDropEvidence, applyObservedGapToCoverage };
