'use strict';

const { getContractById } = require('../phase-1.5/source-contracts');
const { sealSyntheticFixture } = require('../phase-1.6/trust-manifest');

const MAX_COVERAGE_CORRELATIONS = 1000000;

function identityFromScope(scope) {
  let thread = null, turn = null;
  try {
    if (scope?.thread_id?.known !== false && typeof scope?.thread_id?.value === 'string') thread = JSON.parse(scope.thread_id.value);
  } catch {}
  try {
    if (scope?.turn_id?.known !== false && typeof scope?.turn_id?.value === 'string') turn = JSON.parse(scope.turn_id.value);
  } catch {}
  return {
    sourceType: scope?.source_type || null,
    sessionId: scope?.session_id?.known === false ? null : scope?.session_id?.value || null,
    connectionId: thread?.connection_id ?? null,
    nativeSessionId: thread?.native_thread_id ?? null,
    turnId: turn?.turn_id ?? null
  };
}

function epochAllowed(assertion, epoch) {
  const declared = assertion.collector_epochs;
  return !Array.isArray(declared) || declared.includes(epoch);
}

function matchesScope(record, assertion) {
  const scope = identityFromScope(assertion.scope);
  if (record.source_contract_id !== assertion.source_contract_id || record.source_type !== scope.sourceType || record.session_id !== scope.sessionId) return false;
  if (record.connection_id && record.connection_id !== scope.connectionId) return false;
  if (record.affected_scope?.native_session_id && record.affected_scope.native_session_id !== scope.nativeSessionId) return false;
  if (record.affected_scope?.turn_id && record.affected_scope.turn_id !== scope.turnId) return false;
  return epochAllowed(assertion, record.collector_epoch);
}

function mayOverlapObservationWindow(record, assertion) {
  const window = assertion.observation_window;
  if (!window || !Number.isSafeInteger(window.start_collection_sequence) || !Number.isSafeInteger(window.end_collection_sequence)) return true;
  // Exec JSON oversized records do not carry a trustworthy native sequence.
  // Unknown position therefore conservatively overlaps any matching scope.
  if (!Number.isSafeInteger(record.observed_sequence)) return true;
  return record.observed_sequence >= window.start_collection_sequence && record.observed_sequence <= window.end_collection_sequence;
}

function sameLedgerScope(left, right) {
  return left.source_contract_id === right.source_contract_id && left.source_type === right.source_type &&
    left.session_id === right.session_id && left.connection_id === right.connection_id;
}

function sealCoversAssertion(seal, assertion, matchingGaps) {
  if (!matchesScope({ ...seal, affected_scope: { native_session_id: null, turn_id: null } }, assertion)) return false;
  if (seal.shutdown_state !== 'CLEAN_EOF' || seal.invalid_input_record_count !== 0) return false;
  const gapCount = matchingGaps.reduce((sum, gap) => {
    if (gap.collector_epoch !== seal.collector_epoch) return sum;
    if (gap.dropped_input_record_count === null) return null;
    return sum === null ? null : sum + gap.dropped_input_record_count;
  }, 0);
  return gapCount !== null && seal.dropped_input_record_count === gapCount && gapCount === 0;
}

function applyGapLedgerToFixture(fixture, recovery, options = {}) {
  if (!fixture || fixture.synthetic !== true || !Array.isArray(fixture.coverage_assertions)) throw new TypeError('gap coverage projection accepts synthetic fixtures only');
  if (!recovery || !Array.isArray(recovery.records)) throw new TypeError('gap ledger recovery result is required');
  const updated = structuredClone(fixture);
  if (recovery.status !== 'VALID') {
    const reason = 'gap_ledger_' + String(recovery.status || 'unknown').toLowerCase();
    for (const assertion of updated.coverage_assertions) {
      assertion.state = 'UNKNOWN';
      assertion.closed_world = false;
      assertion.limitations = [...new Set([...(assertion.limitations || []), `Gap ledger recovery status is ${recovery.status || 'unknown'}; coverage remains unresolved.`])];
    }
    return {
      fixture: sealSyntheticFixture(updated, { contractRegistryVersion: options.contractRegistryVersion }),
      coverage_results: updated.coverage_assertions.map(assertion => ({ coverage_id: assertion.assertion_id, state: 'UNKNOWN', closed_world: false, reason })),
      applied_gap_ids: [],
      ledger_status: recovery.status || 'UNKNOWN',
      coverage_status: recovery.status === 'CONFLICT' ? 'CONFLICT' : 'UNKNOWN',
      source_completeness: 'NOT_ESTABLISHED_BY_LEDGER',
      authenticity: 'UNVERIFIED_COLLECTOR_SELF_REPORT'
    };
  }
  const expectedContracts = new Set(options.sourceContractIds || updated.coverage_assertions.map(item => item.source_contract_id));
  const gaps = recovery.records.filter(record => record.record_type === 'collection_gap');
  const seals = recovery.records.filter(record => record.record_type === 'collector_epoch_seal');
  const appliedGapIds = new Set();
  const results = [];

  const correlationEstimate = updated.coverage_assertions.length * (2 * gaps.length + seals.length + gaps.length * seals.length);
  const maxCorrelations = options.maxCorrelations || MAX_COVERAGE_CORRELATIONS;
  if (correlationEstimate > maxCorrelations) {
    for (const assertion of updated.coverage_assertions) {
      assertion.state = 'UNKNOWN';
      assertion.closed_world = false;
      assertion.limitations = [...new Set([...(assertion.limitations || []), 'Gap-to-coverage correlation budget reached; coverage remains unresolved.'])];
      results.push({ coverage_id: assertion.assertion_id, state: 'UNKNOWN', closed_world: false, reason: 'GAP_COVERAGE_LIMIT_REACHED' });
    }
    return {
      fixture: sealSyntheticFixture(updated, { contractRegistryVersion: options.contractRegistryVersion }),
      coverage_results: results,
      applied_gap_ids: [],
      ledger_status: recovery.status,
      coverage_status: 'LIMIT_REACHED',
      correlation_estimate: correlationEstimate,
      max_correlations: maxCorrelations,
      source_completeness: 'NOT_ESTABLISHED_BY_LEDGER',
      authenticity: 'UNVERIFIED_COLLECTOR_SELF_REPORT'
    };
  }

  for (const assertion of updated.coverage_assertions) {
    const contract = getContractById(assertion.source_contract_id);
    if (!contract || !expectedContracts.has(assertion.source_contract_id)) continue;
    const applicableGaps = gaps.filter(record => matchesScope(record, assertion) && mayOverlapObservationWindow(record, assertion));
    if (applicableGaps.length) {
      assertion.state = 'GAPPED';
      assertion.closed_world = false;
      assertion.gaps = [...new Set([...(assertion.gaps || []), ...applicableGaps.map(record => 'collection-gap:' + record.gap_id)])].sort();
      assertion.limitations = [...new Set([...(assertion.limitations || []), 'Gap evidence is collector self-report; source authenticity and total source completeness remain unverified.'])];
      for (const record of applicableGaps) appliedGapIds.add(record.gap_id);
      results.push({ coverage_id: assertion.assertion_id, state: 'GAPPED', closed_world: false, gap_ids: applicableGaps.map(record => record.gap_id).sort() });
      continue;
    }

    const sourceSessionSeals = seals.filter(seal => {
      const scope = identityFromScope(assertion.scope);
      return seal.source_contract_id === assertion.source_contract_id && seal.source_type === scope.sourceType &&
        seal.session_id === scope.sessionId && (!seal.connection_id || seal.connection_id === scope.connectionId) && epochAllowed(assertion, seal.collector_epoch);
    });
    const declaredEpochs = Array.isArray(assertion.collector_epochs) ? assertion.collector_epochs : null;
    const candidateSeals = declaredEpochs ? sourceSessionSeals.filter(seal => declaredEpochs.includes(seal.collector_epoch)) : sourceSessionSeals;
    const uniqueEpochs = new Set(candidateSeals.map(seal => seal.collector_epoch));
    const requiredEpochsKnown = declaredEpochs ? declaredEpochs.length > 0 && declaredEpochs.every(epoch => uniqueEpochs.has(epoch)) : uniqueEpochs.size === 1;
    const cleanSeal = recovery.status === 'VALID' && requiredEpochsKnown && candidateSeals.length > 0 &&
      candidateSeals.every(seal => sealCoversAssertion(seal, assertion, gaps.filter(gap => sameLedgerScope(gap, seal))));
    if (!cleanSeal) {
      assertion.state = 'UNKNOWN';
      assertion.closed_world = false;
      assertion.limitations = [...new Set([...(assertion.limitations || []), 'No complete, matching, locally synced collector epoch seal was available; absence of gap records is not evidence of no loss.'])];
      results.push({ coverage_id: assertion.assertion_id, state: 'UNKNOWN', closed_world: false, reason: recovery.status === 'VALID' ? 'missing_or_nonclean_epoch_seal' : 'gap_ledger_' + recovery.status.toLowerCase() });
      continue;
    }
    assertion.limitations = [...new Set([...(assertion.limitations || []), 'Synthetic collector epoch seal is a self-report and does not establish production source completeness.'])];
    results.push({ coverage_id: assertion.assertion_id, state: assertion.state, closed_world: assertion.closed_world, reason: 'matching_clean_synthetic_epoch_seal' });
  }

  const resealed = sealSyntheticFixture(updated, { contractRegistryVersion: options.contractRegistryVersion });
  return {
    fixture: resealed,
    coverage_results: results,
    applied_gap_ids: [...appliedGapIds].sort(),
    ledger_status: recovery.status,
    coverage_status: 'EVALUATED',
    correlation_estimate: correlationEstimate,
    max_correlations: maxCorrelations,
    source_completeness: 'NOT_ESTABLISHED_BY_LEDGER',
    authenticity: 'UNVERIFIED_COLLECTOR_SELF_REPORT'
  };
}

module.exports = { MAX_COVERAGE_CORRELATIONS, identityFromScope, matchesScope, mayOverlapObservationWindow, sealCoversAssertion, applyGapLedgerToFixture };
