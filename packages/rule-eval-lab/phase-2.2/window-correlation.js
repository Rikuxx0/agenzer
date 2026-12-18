'use strict';

const { digest } = require('../canonical');

const MAX_CORRELATIONS = 1000000;
const KNOWN_SEQUENCE_DOMAIN = 'AGENZER_COLLECTION_SEQUENCE';

function assertSessionId(value) { return typeof value === 'string' && value.length > 0; }

function conflictStatus(records) {
  const byId = new Map();
  for (const record of records) {
    const id = record.gap_id;
    const old = byId.get(id);
    const current = record.record_digest || digest(record);
    if (old && old !== current) return true;
    byId.set(id, current);
  }
  return false;
}

function correlateGapToWindow(record, assertion, options = {}) {
  if (!record || !assertion?.scope) return { coverage: 'UNKNOWN', confidence: 'UNKNOWN', reason: 'scope_missing', timestamp_domain: 'UNSPECIFIED' };
  const scope = assertion.scope;
  const sessionId = scope.session_id?.known === false ? null : scope.session_id?.value || null;
  const sourceType = scope.source_type || null;
  if (!assertSessionId(sessionId) || !sourceType || !assertion.source_contract_id) return { coverage: 'UNKNOWN', confidence: 'UNKNOWN', reason: 'target_scope_incomplete', timestamp_domain: 'UNSPECIFIED' };
  if (record.session_id !== sessionId || record.source_type !== sourceType || record.source_contract_id !== assertion.source_contract_id) {
    return { coverage: 'NO_MATCH', confidence: 'EXACT', reason: 'cross_session_or_source_or_contract', timestamp_domain: 'NOT_COMPARED' };
  }
  const thread = (() => { try { return scope.thread_id?.known === false ? null : JSON.parse(scope.thread_id?.value || 'null'); } catch { return null; } })();
  const turn = (() => { try { return scope.turn_id?.known === false ? null : JSON.parse(scope.turn_id?.value || 'null'); } catch { return null; } })();
  if ((record.connection_id && thread?.connection_id && record.connection_id !== thread.connection_id) ||
      (record.affected_scope?.native_session_id && thread?.native_thread_id && record.affected_scope.native_session_id !== thread.native_thread_id) ||
      (record.affected_scope?.turn_id && turn?.turn_id && record.affected_scope.turn_id !== turn.turn_id)) {
    return { coverage: 'NO_MATCH', confidence: 'EXACT', reason: 'scope_identity_mismatch', timestamp_domain: 'NOT_COMPARED' };
  }
  const epochs = assertion.collector_epochs;
  if (!Array.isArray(epochs) || epochs.length === 0) return { coverage: 'UNKNOWN', confidence: 'UNKNOWN', reason: 'target_epoch_not_declared', timestamp_domain: 'NOT_COMPARED' };
  if (!epochs.includes(record.collector_epoch)) return { coverage: 'NO_MATCH', confidence: 'EXACT', reason: 'cross_epoch', timestamp_domain: 'NOT_COMPARED' };
  const window = assertion.observation_window;
  if (!window) return { coverage: 'GAPPED', confidence: 'EXACT_SCOPE', reason: 'gap_applies_to_declared_whole_scope', timestamp_domain: 'SCOPE_ONLY', gap_id: record.gap_id };
  const start = window.start_collection_sequence;
  const end = window.end_collection_sequence;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end < start) return { coverage: 'UNKNOWN', confidence: 'UNKNOWN', reason: 'window_bounds_invalid_or_unknown', timestamp_domain: 'UNSPECIFIED' };
  const gapSequence = record.observed_sequence;
  const sequenceDomain = record.observed_sequence_domain || options.observedSequenceDomain || null;
  const windowDomain = window.sequence_domain || options.windowSequenceDomain || null;
  if (!Number.isSafeInteger(gapSequence) || !sequenceDomain || sequenceDomain !== windowDomain || sequenceDomain !== KNOWN_SEQUENCE_DOMAIN) {
    return { coverage: 'UNKNOWN', confidence: 'UNKNOWN', reason: 'sequence_missing_or_timestamp_domain_not_comparable', timestamp_domain: `${sequenceDomain || 'UNKNOWN'} vs ${windowDomain || 'UNKNOWN'}` };
  }
  if (gapSequence < start) return { coverage: 'NO_MATCH', confidence: 'EXACT', reason: 'gap_before_window', timestamp_domain: sequenceDomain };
  if (gapSequence > end) return { coverage: 'NO_MATCH', confidence: 'EXACT', reason: 'gap_after_window', timestamp_domain: sequenceDomain };
  return { coverage: 'GAPPED', confidence: 'EXACT', reason: gapSequence === start ? 'gap_touches_window_start' : gapSequence === end ? 'gap_touches_window_end' : 'gap_within_window', timestamp_domain: sequenceDomain, gap_id: record.gap_id };
}

function correlateLedger(recovery, assertions, options = {}) {
  if (!Array.isArray(assertions)) throw new TypeError('coverage assertions must be an array');
  if (!recovery || !Array.isArray(recovery.records)) return { status: 'UNKNOWN', reason: 'recovery_result_missing', rows: assertions.map(assertion => ({ fixture_id: assertion.assertion_id || null, coverage: 'UNKNOWN', reason: 'recovery_result_missing' })) };
  if (recovery.status !== 'VALID') return { status: recovery.status === 'CONFLICT' ? 'CONFLICT' : 'UNKNOWN', reason: `ledger_${String(recovery.status).toLowerCase()}`, rows: assertions.map(assertion => ({ fixture_id: assertion.assertion_id || null, coverage: 'UNKNOWN', reason: `ledger_${String(recovery.status).toLowerCase()}` })) };
  const gaps = recovery.records.filter(record => record.record_type === 'collection_gap');
  if (conflictStatus(gaps)) return { status: 'CONFLICT', reason: 'conflicting_gap_identity', rows: assertions.map(assertion => ({ fixture_id: assertion.assertion_id || null, coverage: 'UNKNOWN', reason: 'conflicting_gap_identity' })) };
  const estimated = gaps.length * assertions.length;
  const max = Number.isSafeInteger(options.maxCorrelations) ? Math.min(MAX_CORRELATIONS, options.maxCorrelations) : MAX_CORRELATIONS;
  if (estimated > max) return { status: 'LIMIT_REACHED', reason: 'correlation_budget', correlation_estimate: estimated, rows: assertions.map(assertion => ({ fixture_id: assertion.assertion_id || null, coverage: 'UNKNOWN', reason: 'correlation_budget' })) };
  const unique = [...new Map(gaps.map(record => [record.gap_id, record])).values()];
  const rows = assertions.map(assertion => {
    const comparisons = unique.map(record => correlateGapToWindow(record, assertion, options));
    const matched = comparisons.find(row => row.coverage === 'GAPPED');
    if (matched) return { fixture_id: assertion.assertion_id || null, coverage: 'GAPPED', reason: matched.reason, match_confidence: matched.confidence, timestamp_domain: matched.timestamp_domain, gap_id: matched.gap_id };
    if (comparisons.some(row => row.coverage === 'UNKNOWN')) return { fixture_id: assertion.assertion_id || null, coverage: 'UNKNOWN', reason: comparisons.find(row => row.coverage === 'UNKNOWN').reason, match_confidence: 'UNKNOWN', timestamp_domain: comparisons.find(row => row.coverage === 'UNKNOWN').timestamp_domain };
    return { fixture_id: assertion.assertion_id || null, coverage: 'NO_MATCH', reason: comparisons[0]?.reason || 'no_gap_records', match_confidence: 'EXACT', timestamp_domain: comparisons[0]?.timestamp_domain || 'NOT_COMPARED' };
  });
  return { status: rows.some(row => row.coverage === 'GAPPED') ? 'GAPPED' : rows.some(row => row.coverage === 'UNKNOWN') ? 'UNKNOWN' : 'NO_MATCH', correlation_estimate: estimated, max_correlations: max, duplicate_gaps_deduplicated: gaps.length - unique.length, rows, source_completeness: 'NOT_ESTABLISHED', authenticity: 'UNVERIFIED_COLLECTOR_SELF_REPORT' };
}

module.exports = { MAX_CORRELATIONS, KNOWN_SEQUENCE_DOMAIN, correlateGapToWindow, correlateLedger };
