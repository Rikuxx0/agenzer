'use strict';

const { extractRuntimeFacts } = require('../phase-1.5/fact-adapter');
const { makeWindowFrames } = require('./window-stream');
const { stableStringify } = require('../canonical');

function factsFromFixture(fixture, options = {}) {
  const extracted = extractRuntimeFacts(fixture.events, { contractRegistryVersion: options.registryVersion });
  const target = fixture.analysis_targets?.find(item => item.domain === 'count');
  if (!target) throw new Error('fixture does not have a count target');
  const contractId = target.contract_id;
  const assertion = fixture.coverage_assertions?.find(item => item.predicate === 'ToolStarted' && item.source_contract_id === contractId);
  if (!assertion) throw new Error('fixture does not have matching ToolStarted coverage');
  const entries = extracted.facts.filter(entry => entry.fact.predicate === 'ToolStarted' && entry.fact.provenance.source_contract_id === contractId);
  const scopeIdentity = entry => stableStringify({
    session_id: entry.fact.scope.session_id,
    source_type: entry.fact.scope.source_type,
    turn_id: entry.fact.scope.turn_id
  });
  if (entries.some(entry => scopeIdentity(entry) !== stableStringify({ session_id: target.scope.session_id, source_type: target.scope.source_type, turn_id: target.scope.turn_id }))) throw new Error('fixture contains a cross-scope ToolStarted fact');
  const rows = entries.map(entry => {
    const key = entry.fact.arguments.operation_key;
    let operation_identity = null;
    if (key?.known === true) {
      const decoded = JSON.parse(key.value);
      operation_identity = { kind: decoded.correlation_kind, id: decoded.correlation_value };
      if (decoded.session_id !== target.scope.session_id.value || decoded.turn_id !== JSON.parse(target.scope.turn_id.value).turn_id) throw new Error('operation key is inconsistent with target scope');
    }
    return {
      event_id: entry.evidence[0]?.event_id || entry.fact.provenance.event_ids[0],
      fact_id: entry.fact.fact_id,
      operation_identity,
      collection_sequence_number: entry.evidence[0]?.collection_sequence_number ?? null,
      observation_status: entry.evidence[0]?.observation_status || 'MOCK',
      capture_coverage: [entry.fact.coverage.state, entry.fact.coverage.capture_mode, entry.fact.coverage.redacted, entry.fact.coverage.truncated, entry.fact.coverage.gap],
      trust_status: 'SYNTHETIC_ASSUMED',
      evidence_integrity_status: 'VERIFIED'
    };
  });
  let nativeThreadId = null;
  if (target.scope.thread_id?.known === true) nativeThreadId = JSON.parse(target.scope.thread_id.value).native_thread_id;
  const connectionId = target.scope.connection_id?.known === true ? JSON.parse(target.scope.connection_id.value).connection_id : null;
  const scope = {
    session_id: target.scope.session_id.value,
    source_type: target.scope.source_type,
    connection_id: connectionId,
    native_thread_id: nativeThreadId,
    turn_id: JSON.parse(target.scope.turn_id.value).turn_id
  };
  return {
    rows, target, assertion, scope, contractId,
    contractVersion: entries[0]?.source_contract_version || require('../phase-1.5/source-contracts').getContractById(contractId).version,
    factProjection: { predicate_id: entries[0]?.predicate_id || 'ToolStarted@1.0.0', derivation_rule_id: entries[0]?.extraction_rule.rule_id || 'P15-TOOL-START-REPORTED', derivation_rule_version: entries[0]?.extraction_rule.version || '1.0.0', event_type: entries[0]?.evidence[0]?.event_type || 'TOOL_STARTED' }
  };
}

function framesFromFixture(fixture, options = {}) {
  const normalized = factsFromFixture(fixture, options);
  const policy = fixture.policies.find(item => item.policy_id === normalized.target.policy_id);
  const coverage = {
    state: normalized.assertion.state,
    closed_world: normalized.assertion.closed_world,
    synthetic_seal: normalized.assertion.assertion_authority === 'SYNTHETIC_FIXTURE_AUTHORED' && normalized.assertion.validity?.state === 'FIXTURE_ONLY',
    gap_ledger_status: normalized.assertion.state === 'GAPPED' ? 'VALID' : 'NOT_REQUIRED_SYNTHETIC_FIXTURE',
    coverage_id: normalized.assertion.assertion_id,
    fields: normalized.assertion.fields,
    predicate: normalized.assertion.predicate,
    assertion_authority: normalized.assertion.assertion_authority,
    observation_window: normalized.assertion.observation_window,
    limitations: normalized.assertion.limitations
  };
  const gaps = normalized.assertion.state === 'GAPPED' ? [{
    gap_id: normalized.assertion.assertion_id + ':gap', reason: normalized.assertion.gaps?.[0] || 'fixture-declared-gap',
    session_id: normalized.scope.session_id, source_type: normalized.scope.source_type, source_contract_id: normalized.contractId
  }] : [];
  const frames = makeWindowFrames({
    windowId: fixture.fixture_id,
    scope: normalized.scope,
    sourceContractId: normalized.contractId,
    sourceContractVersion: normalized.contractVersion,
    collectorEpochs: ['synthetic-fixture-epoch'],
    rule: { rule_id: 'P15-PER-TURN-DISTINCT-OPERATION-COUNT', rule_version: '1.0.0', max_operation_count: policy.max_operation_count },
    factProjection: normalized.factProjection,
    facts: normalized.rows,
    chunkSize: options.chunkSize || 128,
    coverage,
    gaps
  });
  return { frames, normalized, expectedManifestDigest: frames.at(-1).manifest_digest };
}

module.exports = { factsFromFixture, framesFromFixture };
