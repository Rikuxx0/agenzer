'use strict';

const { Buffer } = require('node:buffer');
const { digest, stableStringify } = require('../canonical');
const { getContracts } = require('../phase-1.5/source-contracts');

const WITNESS_VERSION = 'operation-count-witness.v1';
const AST_VERSION = 'model-b-rule.v1';
const RULE_ID = 'P15-PER-TURN-DISTINCT-OPERATION-COUNT';
const RULE_VERSION = '1.0.0';
const MAX_THRESHOLD = 10000;
const MAX_WITNESS_BYTES = 1024 * 1024;
const VERIFICATION_STATES = Object.freeze([
  'VERIFIED_WITHIN_SYNTHETIC_CONTRACT', 'INVALID', 'INCOMPLETE', 'CONFLICT', 'UNSUPPORTED', 'LIMIT_REACHED'
]);

function withoutDigest(value) {
  const copy = { ...value };
  delete copy.digest;
  return copy;
}

function evidenceSort(a, b) {
  return String(a.event_id).localeCompare(String(b.event_id)) || String(a.fact_id).localeCompare(String(b.fact_id));
}

function headerScope(header) {
  return {
    session_id: header.scope.session_id,
    source_type: header.scope.source_type,
    connection_id: header.scope.connection_id ?? null,
    native_thread_id: header.scope.native_thread_id ?? null,
    turn_id: header.scope.turn_id
  };
}

function refsByFact(validator, operationMap = validator.operations) {
  const refs = [];
  const scope = headerScope(validator.header);
  for (const operation of operationMap.values()) {
    for (const reference of operation.references) {
      const { _ordinal, ...clean } = reference;
      refs.push({ ...clean, ...scope, collector_epoch: reference.collector_epoch || validator.header.collector_epochs[0], operation_key: reference.operation_key || operation.operation_key });
    }
  }
  refs.push(...validator.unresolvedEvidence.map(reference => {
    const { _ordinal, ...clean } = reference;
    return { ...clean, ...scope, collector_epoch: reference.collector_epoch || validator.header.collector_epochs[0] };
  }));
  return refs;
}

function createWitnessAccumulator() {
  let threshold = null;
  let capacity = 0;
  const operations = new Map();
  function accept({ identity, operationKey, reference, eligible, header }) {
    if (threshold === null && header?.rule?.rule_id === RULE_ID && header.rule.rule_version === RULE_VERSION && Number.isSafeInteger(header.rule.max_operation_count) && header.rule.max_operation_count >= 0) {
      threshold = header.rule.max_operation_count;
      capacity = Math.min(MAX_THRESHOLD + 1, threshold + 1);
    }
    if (!eligible || typeof identity !== 'string' || !operationKey || capacity < 1) return;
    const existing = operations.get(identity);
    if (existing) {
      if (evidenceSort(reference, existing.references[0]) < 0) existing.references[0] = structuredClone(reference);
      return;
    }
    if (operations.size >= capacity) {
      const greatest = [...operations.keys()].sort((a, b) => a.localeCompare(b)).at(-1);
      if (!greatest || identity.localeCompare(greatest) >= 0) return;
      operations.delete(greatest);
    }
    operations.set(identity, { operation_key: structuredClone(operationKey), references: [structuredClone(reference)] });
  }
  return {
    accept,
    operations,
    get threshold() { return threshold; },
    stateBytes() {
      return Buffer.byteLength(stableStringify([...operations.entries()].map(([identity, operation]) => ({ identity, operation_key: operation.operation_key, reference: operation.references[0] }))), 'utf8');
    }
  };
}

function extractPositiveCountWitness(validator, options = {}) {
  if (!validator?.header || validator.state !== 'COMPLETE' || !validator.windowResult) {
    return { status: 'INCOMPLETE', reason: 'complete sealed window is required', witness: null };
  }
  const header = validator.header;
  const threshold = header.rule?.max_operation_count;
  if (header.rule?.rule_id !== RULE_ID || header.rule?.rule_version !== RULE_VERSION || !Number.isSafeInteger(threshold) || threshold < 0) {
    return { status: 'UNSUPPORTED', reason: 'unsupported count rule or threshold', witness: null };
  }
  if (threshold > Math.min(MAX_THRESHOLD, validator.limits.maxEvents, validator.limits.maxDistinctOperations)) {
    return { status: 'LIMIT_REACHED', reason: 'threshold exceeds bounded witness cardinality', witness: null };
  }
  if (validator.conflicts.length || validator.finalCoverage?.state === 'CONFLICT') {
    return { status: 'CONFLICT', reason: 'window contains conflicting operation evidence', witness: null };
  }
  const operationMap = options.candidateOperations || validator.operations;
  const observedDistinctCount = options.observedDistinctOperationCount ?? validator.operations.size;
  if (observedDistinctCount <= threshold) {
    return { status: 'INCOMPLETE', reason: 'no positive threshold violation witness exists', witness: null };
  }

  // Canonical selection is over stable typed identities, never collection order or a
  // source-native causal ordering. One evidence reference is selected per operation.
  const selected = [...operationMap.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(0, threshold + 1)
    .map(([identity, operation]) => {
      const reference = [...operation.references].sort(evidenceSort)[0];
      return { identity, operation, reference };
    });
  if (selected.length !== threshold + 1 || selected.some(item => !item.reference)) return { status: 'INCOMPLETE', reason: 'bounded witness candidate state is incomplete', witness: null };

  const scope = headerScope(header);
  const operationEvidence = selected.map(({ identity, operation, reference }) => {
    const sourceRecord = {
      event_id: reference.event_id,
      fact_id: reference.fact_id,
      operation_identity: reference.operation_identity ?? null,
      operation_key: reference.operation_key ?? operation.operation_key,
      predicate_id: reference.predicate_id,
      source_contract_id: reference.source_contract_id,
      source_contract_version: reference.source_contract_version,
      source_type: reference.source_type,
      collector_epoch: reference.collector_epoch || header.collector_epochs[0],
      session_id: scope.session_id,
      connection_id: scope.connection_id,
      native_thread_id: scope.native_thread_id,
      turn_id: scope.turn_id,
      evidence_role: reference.evidence_role,
      derivation_rule_id: reference.derivation_rule_id,
      derivation_rule_version: reference.derivation_rule_version,
      event_type: reference.event_type,
      collection_sequence_number: reference.collection_sequence_number ?? null,
      observation_status: reference.observation_status,
      capture_coverage: reference.capture_coverage,
      trust_status: reference.trust_status,
      evidence_integrity_status: reference.evidence_integrity_status
    };
    return {
      stable_operation_identity: identity,
      operation_key: structuredClone(operation.operation_key),
      session_id: scope.session_id,
      source_type: scope.source_type,
      source_contract_id: header.source_contract_id,
      source_contract_version: header.source_contract_version,
      collector_epoch: sourceRecord.collector_epoch,
      turn_id: scope.turn_id,
      event_reference: sourceRecord.event_id,
      fact_reference: sourceRecord.fact_id,
      evidence_digest: digest(sourceRecord),
      evidence: sourceRecord,
      trust_requirements: {
        trust_domain: 'SYNTHETIC_TEST_ONLY',
        required_trust_status: 'SYNTHETIC_ASSUMED',
        required_integrity_status: 'VERIFIED',
        source_authenticity: 'UNVERIFIED'
      },
      provenance: {
        predicate_id: reference.predicate_id,
        derivation_rule_id: reference.derivation_rule_id,
        derivation_rule_version: reference.derivation_rule_version,
        event_type: reference.event_type,
        native_order_used: false
      }
    };
  });

  const window = {
    window_id: header.window_id,
    input_protocol_version: 'bounded-window-input.v1',
    collector_epochs: [...header.collector_epochs].sort(),
    header_digest: digest(header),
    manifest_digest: validator.finalManifestDigest || options.manifestDigest || null,
    membership_status: 'VALIDATED_COMPLETE_WINDOW'
  };
  // Phase 2.3 does not expose its final manifest digest on the result. The IPC
  // receiver supplies the independently observed END_WINDOW digest here.
  window.manifest_digest = options.manifestDigest || window.manifest_digest;
  const body = {
    witness_contract_version: WITNESS_VERSION,
    rule: { ast_version: AST_VERSION, rule_id: RULE_ID, rule_version: RULE_VERSION, threshold },
    predicate: 'DistinctTrustedOperations(Window, Scope) > Threshold',
    scope,
    window,
    claim: {
      kind: 'POSITIVE_COUNT_LOWER_BOUND',
      operator: '>', threshold,
      lower_bound: threshold + 1,
      exact_total_count: false,
      claim_scope: 'OBSERVED_WINDOW_MEMBERSHIP'
    },
    operation_evidence: operationEvidence,
    trust_references: { trust_domain: 'SYNTHETIC_TEST_ONLY', evidence_trust_status: 'SYNTHETIC_ASSUMED', source_authenticity: 'UNVERIFIED', authentication_claim: false },
    coverage_context: {
      state: validator.finalCoverage?.state || 'UNKNOWN',
      closed_world: validator.finalCoverage?.closed_world === true && validator.windowResult?.coverage?.synthetic_seal_verified === true,
      synthetic_seal_verified: validator.windowResult?.coverage?.synthetic_seal_verified === true,
      known_gap_count: validator.gaps.length,
      coverage_id: validator.finalCoverage?.coverage_id || null,
      negative_claims_supported: false
    },
    provenance: {
      derivation_rule_id: header.fact_projection.derivation_rule_id,
      derivation_rule_version: header.fact_projection.derivation_rule_version,
      selection_rule: 'LEXICOGRAPHIC_STABLE_OPERATION_IDENTITY_THEN_EVENT_AND_FACT_REFERENCE',
      native_causality_inferred: false
    },
    resource_usage: {
      witness_operation_count: operationEvidence.length,
      distinct_trusted_operation_count_observed: observedDistinctCount,
      input_event_count: validator.eventCount,
      witness_state_bytes: options.witnessStateBytes ?? Buffer.byteLength(stableStringify(operationEvidence), 'utf8'),
      witness_output_evidence_bytes: Buffer.byteLength(stableStringify(operationEvidence), 'utf8'),
      source_authenticity: 'UNVERIFIED'
    },
    completeness: 'CARDINALITY_MINIMAL_FOR_POSITIVE_THRESHOLD'
  };
  const witness = { ...body, digest: digest(body) };
  const bytes = Buffer.byteLength(stableStringify(witness), 'utf8');
  if (bytes > Math.min(MAX_WITNESS_BYTES, options.maxWitnessBytes ?? MAX_WITNESS_BYTES)) {
    return { status: 'LIMIT_REACHED', reason: 'witness_serialized_byte_budget', witness: null, witness_bytes: bytes };
  }
  return { status: 'CANDIDATE', reason: 'independent_verification_required', witness, witness_bytes: bytes };
}

function operationIdentityFromEvidence(evidence, scope) {
  if (!evidence?.operation_key || evidence.operation_key.known !== true || typeof evidence.operation_key.type !== 'string' || typeof evidence.operation_key.namespace !== 'string' || typeof evidence.operation_key.value !== 'string') return null;
  return stableStringify([evidence.operation_key.type, evidence.operation_key.namespace, evidence.operation_key.value]);
}

function operationKeyMatchesScope(evidence, expected) {
  const key = evidence?.operation_key;
  if (!key || key.type !== 'OperationKey' || key.known !== true || typeof key.namespace !== 'string') return false;
  let decoded;
  try { decoded = JSON.parse(key.value); } catch { return false; }
  if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) return false;
  const kind = evidence.operation_identity?.kind || decoded.correlation_kind;
  const id = evidence.operation_identity?.id || decoded.correlation_value;
  if (!['item_id', 'tool_call_id'].includes(kind) || typeof id !== 'string' || !id) return false;
  return key.namespace === `${expected.source_contract_id}/operation/${kind}` && decoded.correlation_kind === kind && decoded.correlation_value === id &&
    decoded.session_id === expected.scope.session_id && decoded.turn_id === expected.scope.turn_id &&
    (decoded.connection_id ?? null) === expected.scope.connection_id &&
    decoded.native_thread_id === expected.scope.native_thread_id;
}

function verifyCountWitness(witness, context = {}) {
  const invalid = reason => ({ status: 'INVALID', reason, verified: false });
  const incomplete = reason => ({ status: 'INCOMPLETE', reason, verified: false });
  const unsupported = reason => ({ status: 'UNSUPPORTED', reason, verified: false });
  if (!witness || typeof witness !== 'object' || Array.isArray(witness)) return invalid('witness_not_object');
  let bytes;
  try { bytes = Buffer.byteLength(stableStringify(witness), 'utf8'); } catch { return invalid('witness_not_serializable'); }
  if (bytes > Math.min(MAX_WITNESS_BYTES, context.maxWitnessBytes ?? MAX_WITNESS_BYTES)) return { status: 'LIMIT_REACHED', reason: 'witness_byte_limit', verified: false, witness_bytes: bytes };
  if (witness.witness_contract_version !== WITNESS_VERSION) return unsupported('witness_contract_unsupported');
  if (witness.rule?.ast_version !== AST_VERSION || witness.rule?.rule_id !== RULE_ID || witness.rule?.rule_version !== RULE_VERSION) return unsupported('rule_or_ast_unsupported');
  if (witness.predicate !== 'DistinctTrustedOperations(Window, Scope) > Threshold') return unsupported('predicate_unsupported');
  const threshold = witness.rule.threshold;
  if (!Number.isSafeInteger(threshold) || threshold < 0 || threshold > Math.min(MAX_THRESHOLD, context.maxEvents ?? 10000)) return { status: threshold > MAX_THRESHOLD ? 'LIMIT_REACHED' : 'INVALID', reason: 'threshold_out_of_bounds', verified: false };
  if (witness.claim?.kind !== 'POSITIVE_COUNT_LOWER_BOUND' || witness.claim.operator !== '>' || witness.claim.threshold !== threshold || witness.claim.lower_bound !== threshold + 1 || witness.claim.exact_total_count !== false || witness.claim.claim_scope !== 'OBSERVED_WINDOW_MEMBERSHIP') return invalid('claim_binding_invalid');
  if (!Array.isArray(witness.operation_evidence) || witness.operation_evidence.length !== threshold + 1) return invalid('cardinality_minimality_invalid');
  if (context.windowStatus !== 'COMPLETE') return incomplete('input_window_not_complete');
  if (context.conflictCount > 0) return { status: 'CONFLICT', reason: 'conflicting_window_evidence', verified: false };
  const expected = context.expected || {};
  if (expected.rule_id !== RULE_ID || expected.rule_version !== RULE_VERSION || expected.threshold !== threshold || expected.ast_version !== AST_VERSION) return invalid('external_rule_binding_mismatch');
  if (expected.window_id !== witness.window?.window_id || expected.manifest_digest !== witness.window?.manifest_digest || !expected.manifest_digest) return invalid('external_window_manifest_binding_mismatch');
  if (expected.header_digest !== witness.window?.header_digest) return invalid('external_window_header_binding_mismatch');
  if (witness.window?.membership_status !== 'VALIDATED_COMPLETE_WINDOW' || witness.window.input_protocol_version !== 'bounded-window-input.v1') return invalid('window_membership_unverified');
  if (expected.collector_epochs && stableStringify(witness.window.collector_epochs) !== stableStringify([...expected.collector_epochs].sort())) return invalid('collector_epoch_binding_mismatch');
  if (stableStringify(witness.scope) !== stableStringify(expected.scope)) return invalid('scope_binding_mismatch');
  if (!Array.isArray(getContracts(expected.contract_registry_version).find(item => item.contract_id === expected.source_contract_id)?.supported_events) || !getContracts(expected.contract_registry_version).some(item => item.contract_id === expected.source_contract_id && item.version === expected.source_contract_version)) return unsupported('source_contract_unsupported');
  if (expected.derivation_rule_id !== witness.provenance?.derivation_rule_id || expected.derivation_rule_version !== witness.provenance?.derivation_rule_version) return invalid('derivation_rule_binding_mismatch');
  if (witness.trust_references?.trust_domain !== 'SYNTHETIC_TEST_ONLY' || witness.trust_references.evidence_trust_status !== 'SYNTHETIC_ASSUMED' || witness.trust_references.source_authenticity !== 'UNVERIFIED' || witness.trust_references.authentication_claim !== false) return unsupported('trust_domain_not_supported');
  if (witness.provenance?.native_causality_inferred !== false || witness.provenance?.selection_rule !== 'LEXICOGRAPHIC_STABLE_OPERATION_IDENTITY_THEN_EVENT_AND_FACT_REFERENCE') return invalid('provenance_or_selection_invalid');

  const sourceEvidence = context.evidenceByFactId instanceof Map ? context.evidenceByFactId : new Map((context.evidenceRecords || []).map(record => [record.fact_id, record]));
  const identities = new Set();
  const eventIds = new Set();
  for (const item of witness.operation_evidence) {
    if (!item || typeof item !== 'object' || !item.evidence || typeof item.event_reference !== 'string' || typeof item.fact_reference !== 'string') return invalid('operation_evidence_shape_invalid');
    const source = sourceEvidence.get(item.fact_reference);
    if (!source) return incomplete('evidence_reference_unresolved');
    if (source.event_id !== item.event_reference || stableStringify(source) !== stableStringify(item.evidence)) return invalid('evidence_reference_substitution');
    if (item.evidence_digest !== digest(source)) return invalid('evidence_digest_invalid');
    if (item.session_id !== expected.scope.session_id || item.evidence.session_id !== expected.scope.session_id || item.source_contract_id !== expected.source_contract_id || item.evidence.source_contract_id !== expected.source_contract_id || item.source_contract_version !== expected.source_contract_version || item.evidence.source_contract_version !== expected.source_contract_version || item.source_type !== expected.scope.source_type || item.turn_id !== expected.scope.turn_id || item.evidence.turn_id !== expected.scope.turn_id || item.collector_epoch !== source.collector_epoch) return invalid('source_scope_or_contract_mismatch');
    if (source.predicate_id !== 'ToolStarted@1.0.0' || source.derivation_rule_id !== witness.provenance.derivation_rule_id || source.derivation_rule_version !== witness.provenance.derivation_rule_version || !expected.collector_epochs?.includes(source.collector_epoch)) return unsupported('unsupported_fact_derivation');
    if (source.trust_status !== 'SYNTHETIC_ASSUMED' || source.evidence_integrity_status !== 'VERIFIED' || item.trust_requirements?.required_trust_status !== source.trust_status || item.trust_requirements?.required_integrity_status !== source.evidence_integrity_status || item.trust_requirements?.source_authenticity !== 'UNVERIFIED') return unsupported('trust_requirements_not_met');
    const identity = operationIdentityFromEvidence(source, expected.scope);
    if (!identity || identity !== item.stable_operation_identity || stableStringify(item.operation_key) !== stableStringify(source.operation_key) || !operationKeyMatchesScope(source, expected)) return invalid('operation_identity_invalid');
    if (identities.has(identity) || eventIds.has(source.event_id)) return invalid('duplicate_operation_or_event_reference');
    identities.add(identity);
    eventIds.add(source.event_id);
  }
  if (identities.size !== threshold + 1) return invalid('distinct_cardinality_invalid');
  const unsigned = withoutDigest(witness);
  if (witness.digest !== digest(unsigned)) return invalid('witness_digest_invalid');
  return {
    status: 'VERIFIED_WITHIN_SYNTHETIC_CONTRACT', verified: true,
    claim: 'POSITIVE_COUNT_LOWER_BOUND', threshold, lower_bound: threshold + 1,
    exact_total_count: false, source_authenticity: 'UNVERIFIED', witness_bytes: bytes
  };
}

module.exports = {
  WITNESS_VERSION, AST_VERSION, RULE_ID, RULE_VERSION, MAX_THRESHOLD,
  MAX_WITNESS_BYTES, VERIFICATION_STATES,
  extractPositiveCountWitness, verifyCountWitness, refsByFact, headerScope, createWitnessAccumulator
};
