'use strict';

const { digest, stableStringify } = require('../canonical');
const { getContractById, resolveSourceContract } = require('../phase-1.5/source-contracts');
const { checkSafeKeys } = require('../phase-1.5/event-schema');
const { TRUST_MANIFEST_VERSION, TEST_AUTHORITY, eventRecord } = require('./trust-manifest');

const TRUST_LIMITS = Object.freeze({ maxManifestBytes: 4 * 1024 * 1024, maxDepth: 32, maxEventRecords: 10000, maxCoverageRecords: 10000, maxPolicyRecords: 1000, maxEvidenceRefs: 20000, maxIdentityMappings: 100, maxOutputBytes: 8 * 1024 * 1024 });
const STATES = Object.freeze(['VERIFIED', 'UNVERIFIED', 'INVALID', 'UNSUPPORTED', 'UNKNOWN', 'SYNTHETIC_ASSUMED', 'LIMIT_REACHED']);
const REQUIRED_COVERAGE_FIELDS = Object.freeze({
  ToolStarted: ['operation_key', 'tool_class'],
  ApprovalDecisionObserved: ['decision', 'channel', 'policy_version', 'operation_key']
});
const PREDICATE_TRUST_REQUIREMENTS = Object.freeze({
  EventObserved: { source_contract: 'EXACT_CONTRACT', source_authenticity: 'NOT_REQUIRED_FOR_FIXTURE_MEMBERSHIP', integrity: 'FIXTURE_MANIFEST_DIGEST', authority: 'RECORD_PRESENCE_ONLY' },
  ToolStarted: { source_contract: 'EXACT_CONTRACT_WITH_TOOLSTARTED', source_authenticity: 'UNVERIFIED_IN_PRODUCTION', integrity: 'FIXTURE_MANIFEST_DIGEST', authority: 'CONTRACT_SEMANTICS_PLUS_SYNTHETIC_TEST_ASSUMPTION', coverage: 'REQUIRED_FOR_FALSE' },
  ApprovalDecisionObserved: { source_contract: 'EXACT_FIXTURE_APPROVAL_CONTRACT', source_authenticity: 'UNVERIFIED_IN_PRODUCTION', integrity: 'FIXTURE_MANIFEST_DIGEST', authority: 'SYNTHETIC_TEST_ONLY', coverage: 'REQUIRED_FOR_ABSENCE_CLAIMS' },
  ResourceModified: { status: 'UNSUPPORTED', reason: 'no independent effect verifier is present' }
});

function withinDepth(value, maxDepth = TRUST_LIMITS.maxDepth) {
  const stack = [[value, 0]];
  const seen = new Set();
  while (stack.length) {
    const [current, depth] = stack.pop();
    if (depth > maxDepth) return false;
    if (!current || typeof current !== 'object' || seen.has(current)) continue;
    seen.add(current);
    for (const child of Object.values(current)) stack.push([child, depth + 1]);
  }
  return true;
}
function withoutDigest(manifest) {
  const { content_digest: _ignored, ...body } = manifest;
  return body;
}
function multisetEqual(left, right, key) {
  return stableStringify(left.map(key).sort()) === stableStringify(right.map(key).sort());
}
function scopeParts(scope) {
  let thread = null, turn = null;
  try { if (scope?.thread_id?.known !== false && scope?.thread_id?.value) thread = JSON.parse(scope.thread_id.value); } catch {}
  try { if (scope?.turn_id?.known !== false && scope?.turn_id?.value) turn = JSON.parse(scope.turn_id.value); } catch {}
  return {
    sessionId: scope?.session_id?.known !== false ? scope?.session_id?.value : null,
    nativeThreadId: thread?.native_thread_id || null,
    connectionId: thread?.connection_id || null,
    turnId: turn?.turn_id || null
  };
}
function eventInAssertionScope(event, assertion) {
  const scope = scopeParts(assertion.scope);
  return event.session_id === scope.sessionId &&
    (!scope.nativeThreadId || event.native_session_id === scope.nativeThreadId) &&
    (!scope.connectionId || event.metadata?.connection_id === scope.connectionId) &&
    (!scope.turnId || event.correlation?.turn_id === scope.turnId);
}
function supportedManifestShape(manifest) {
  const allowed = ['schema_version', 'manifest_id', 'fixture_id', 'trust_domain', 'test_authority', 'test_only', 'event_records', 'coverage_records', 'policy_records', 'source_availability', 'identity_mappings', 'validity', 'limitations', 'content_digest'];
  return manifest && typeof manifest === 'object' && !Array.isArray(manifest) && Object.keys(manifest).every(key => allowed.includes(key)) &&
    manifest.schema_version === TRUST_MANIFEST_VERSION && manifest.trust_domain === 'SYNTHETIC_TEST_ONLY' && manifest.test_only === true &&
    manifest.test_authority === TEST_AUTHORITY && typeof manifest.fixture_id === 'string' && Array.isArray(manifest.event_records) &&
    Array.isArray(manifest.coverage_records) && Array.isArray(manifest.policy_records) && Array.isArray(manifest.source_availability) &&
    Array.isArray(manifest.identity_mappings) && typeof manifest.content_digest === 'string';
}
function eventTrustRecord(event, expectedRecord, manifestStatus, contractRegistryVersion) {
  const resolution = resolveSourceContract(event, contractRegistryVersion);
  const exact = Boolean(expectedRecord && expectedRecord.event_id === event.event_id && expectedRecord.content_digest === digest(event) &&
    expectedRecord.source_type === event.source?.type && expectedRecord.adapter_version === event.source?.adapter_version && expectedRecord.schema_version === event.schema_version);
  const contractMatch = resolution.supported && expectedRecord?.source_contract_id === resolution.contract.contract_id;
  return {
    event_id: event.event_id,
    source_type: event.source?.type || null,
    source_contract_id: resolution.supported ? resolution.contract.contract_id : null,
    source_contract_version: resolution.supported ? resolution.contract.version : null,
    source_contract_status: resolution.status || 'UNSUPPORTED',
    producer_identity: null,
    transport_identity: null,
    transport_identity_status: 'UNKNOWN',
    source_authenticity_status: 'UNVERIFIED',
    event_integrity_status: exact && contractMatch ? 'VERIFIED' : expectedRecord ? 'INVALID' : 'UNVERIFIED',
    authority_status: 'UNVERIFIED',
    freshness_status: 'UNVERIFIED',
    declared_authority_scope: resolution.supported ? Object.keys(resolution.contract.predicate_semantics).sort() : [],
    contract_semantics_status: resolution.supported ? 'VERIFIED' : 'UNSUPPORTED',
    synthetic_fixture_assertion_status: exact && contractMatch && manifestStatus === 'SYNTHETIC_ASSUMED' ? 'SYNTHETIC_ASSUMED' : manifestStatus === 'INVALID' ? 'INVALID' : 'UNVERIFIED',
    verification_method: exact ? 'SHA-256 equality against a fixture-authored test manifest; manifest has no cryptographic signature' : 'no matching fixture event digest',
    verification_evidence_refs: exact ? [{ manifest_id: null, evidence_kind: 'synthetic-event-content-digest', event_id: event.event_id, digest: expectedRecord.content_digest }] : []
  };
}
function indexExpectedEventRecords(eventRecords) {
  const index = new Map();
  for (const record of eventRecords) {
    let group = index.get(record.event_id);
    if (!group) {
      group = { first: record, byDigest: new Map() };
      index.set(record.event_id, group);
    }
    if (!group.byDigest.has(record.content_digest)) group.byDigest.set(record.content_digest, record);
  }
  return index;
}
function expectedRecordForEvent(event, index) {
  const group = index.get(event.event_id);
  if (!group) return null;
  return group.byDigest.get(digest(event)) || group.first;
}
function verifyEventRecords(fixture, expectedEvents, contractRegistryVersion) {
  const actualEvents = (fixture.events || []).map(event => eventRecord(event, contractRegistryVersion));
  const expectedIndex = indexExpectedEventRecords(expectedEvents);
  const recordKey = row => `${row.event_id}\u0000${row.content_digest}\u0000${row.source_type}\u0000${row.adapter_version}\u0000${row.schema_version}\u0000${row.source_contract_id}`;
  const eventSetMatches = multisetEqual(expectedEvents, actualEvents, recordKey);
  const manifestStatus = eventSetMatches ? 'SYNTHETIC_ASSUMED' : 'INVALID';
  return { eventSetMatches, eventAssessments: (fixture.events || []).map(event => eventTrustRecord(event, expectedRecordForEvent(event, expectedIndex), manifestStatus, contractRegistryVersion)) };
}
function coverageAssessment(assertion, fixture, record, policy, contract, manifestStatus, availability) {
  const digestMatches = Boolean(record && record.assertion_id === assertion.assertion_id && record.content_digest === digest(assertion));
  const relevantEvents = (fixture.events || []).filter(event => event.source?.type === contract?.source_type && eventInAssertionScope(event, assertion));
  const window = assertion.observation_window;
  const windowShape = Number.isSafeInteger(window?.start_collection_sequence) && Number.isSafeInteger(window?.end_collection_sequence) &&
    window.start_collection_sequence >= 1 && window.end_collection_sequence >= window.start_collection_sequence;
  const sequenceCovered = windowShape && relevantEvents.every(event => event.sequence_number >= window.start_collection_sequence && event.sequence_number <= window.end_collection_sequence);
  const supportedPredicate = Boolean(contract && contract.synthetic_closure_predicates.includes(assertion.predicate));
  const fields = REQUIRED_COVERAGE_FIELDS[assertion.predicate] || [];
  const channelFields = assertion.predicate === 'ApprovalDecisionObserved' ? (policy?.approval_channels || []).map(channel => `channel:${channel}`) : [];
  const fieldsPresent = [...fields, ...channelFields].every(field => assertion.fields?.includes(field));
  const authorityValid = assertion.assertion_authority === 'SYNTHETIC_FIXTURE_AUTHORED' && assertion.validity?.state === 'FIXTURE_ONLY' && assertion.validity?.expires_after_fixture === true;
  const sourceAvailability = availability.find(item => item.source_type === contract?.source_type)?.status || 'UNKNOWN';
  const structuralStatus = !supportedPredicate ? 'UNSUPPORTED' : !windowShape || !fieldsPresent || !authorityValid ? 'INVALID' : !sequenceCovered ? 'INVALID' : !digestMatches ? 'INVALID' : sourceAvailability === 'AVAILABLE_IN_FIXTURE' ? 'SYNTHETIC_ASSUMED' : 'UNVERIFIED';
  const complete = structuralStatus === 'SYNTHETIC_ASSUMED' && sourceAvailability === 'AVAILABLE_IN_FIXTURE' && assertion.state === 'COMPLETE_FOR_DECLARED_SCOPE' && assertion.closed_world === true && (assertion.gaps || []).length === 0;
  const explicitGap = assertion.state === 'GAPPED' || (assertion.gaps || []).length > 0;
  return {
    coverage_id: assertion.assertion_id,
    predicate: assertion.predicate,
    source_contract_id: assertion.source_contract_id,
    scope: assertion.scope,
    verification_status: manifestStatus === 'INVALID' ? 'INVALID' : structuralStatus,
    completeness_status: complete ? 'SYNTHETIC_ASSUMED' : explicitGap ? 'INCOMPLETE' : 'UNVERIFIED',
    assertion_authority: assertion.assertion_authority || null,
    observation_window: window || null,
    observed_collection_sequences: relevantEvents.map(event => event.sequence_number).sort((a, b) => a - b),
    expected_sequence: null,
    gaps: assertion.gaps || [],
    closed_world: complete,
    source_availability_status: sourceAvailability,
    limitations: [...(assertion.limitations || []), 'No collector-owned sequence manifest or cryptographic assertion signature exists in this research fixture.'],
    verification_evidence_refs: digestMatches ? [{ manifest_id: null, evidence_kind: 'synthetic-coverage-content-digest', coverage_id: assertion.assertion_id, digest: record.content_digest }] : []
  };
}
function policyAssessment(policy, record, fixture, manifestStatus) {
  const digestMatches = Boolean(record && record.policy_id === policy.policy_id && record.content_digest === digest(policy));
  const authorityStatus = policy.authority === 'RESEARCHER_AUTHORED' && digestMatches && manifestStatus === 'SYNTHETIC_ASSUMED' ? 'SYNTHETIC_ASSUMED' : policy.authority === 'RESEARCHER_AUTHORED' ? 'UNVERIFIED' : 'UNVERIFIED';
  const validityShape = typeof policy.policy_id === 'string' && typeof policy.version === 'string' && typeof policy.digest === 'string' && policy.scope && typeof policy.approval_required === 'boolean';
  return {
    policy_id: policy.policy_id,
    version: policy.version,
    authority: policy.authority || null,
    policy_authority_status: authorityStatus,
    policy_integrity_status: digestMatches ? 'VERIFIED' : record ? 'INVALID' : 'UNVERIFIED',
    validity_status: validityShape ? 'SYNTHETIC_ASSUMED' : 'INVALID',
    freshness_status: 'UNVERIFIED',
    issuer: null,
    subject: null,
    action: policy.count_predicate || 'ToolOperation',
    resource_reference: null,
    scope: policy.scope || null,
    validity: { valid_from_sequence: policy.valid_from_sequence ?? null, valid_until_sequence: policy.valid_until_sequence ?? null },
    unresolved_requirements: ['No external policy issuer, signature, or registry is available; RESEARCHER_AUTHORED is a fixture premise.'],
    verification_evidence_refs: digestMatches ? [{ manifest_id: null, evidence_kind: 'synthetic-policy-content-digest', policy_id: policy.policy_id, digest: record.content_digest }] : []
  };
}
function invalidAssessment(fixtureId, status, reason) {
  return {
    schema_version: 'phase-1.6-trust-assessment.v1', fixture_id: fixtureId,
    assessment_domain: 'SYNTHETIC_TEST_ONLY', manifest_status: status,
    manifest_integrity_status: status, source_authenticity_status: 'UNVERIFIED', event_integrity_status: 'UNKNOWN',
    freshness_status: 'UNKNOWN',
    source_authority_status: 'UNVERIFIED', coverage_verification_status: 'UNKNOWN', policy_authority_status: 'UNKNOWN', approval_evidence_status: 'UNKNOWN',
    event_assessments: [], coverage_assessments: [], policy_assessments: [], approval_assessments: [], identity_mapping_assessments: [],
    unresolved_requirements: [reason], verification_evidence_refs: [], resource_usage: { manifest_bytes: 0, event_records: 0, coverage_records: 0, policy_records: 0 }
  };
}

function assessTrustEvidence(fixture, options = {}) {
  const limits = Object.assign({}, TRUST_LIMITS, options.limits || {});
  if (!fixture || fixture.synthetic !== true || !/^[a-z0-9-]{1,96}$/.test(fixture.fixture_id || '')) return invalidAssessment(fixture?.fixture_id || null, 'UNSUPPORTED', 'trust assessment accepts named synthetic fixtures only');
  const manifest = fixture.trust_manifest;
  if (!manifest) return invalidAssessment(fixture.fixture_id, 'UNVERIFIED', 'no independent trust manifest was supplied; producer authenticity and content integrity are unverified');
  let encoded;
  try {
    checkSafeKeys(manifest, 'trust_manifest', 0, limits.maxDepth);
    if (!withinDepth(manifest, limits.maxDepth)) return invalidAssessment(fixture.fixture_id, 'LIMIT_REACHED', 'trust manifest nesting limit exceeded');
    encoded = stableStringify(manifest);
  } catch (error) { return invalidAssessment(fixture.fixture_id, 'INVALID', `trust assertion structure invalid: ${error.message}`); }
  const bytes = Buffer.byteLength(encoded);
  if (bytes > limits.maxManifestBytes) return Object.assign(invalidAssessment(fixture.fixture_id, 'LIMIT_REACHED', 'trust manifest exceeds the byte budget'), { resource_usage: { manifest_bytes: bytes, max_manifest_bytes: limits.maxManifestBytes } });
  const recordsCount = manifest.event_records?.length || 0, coverageCount = manifest.coverage_records?.length || 0, policyCount = manifest.policy_records?.length || 0, mappingsCount = manifest.identity_mappings?.length || 0;
  if (recordsCount > limits.maxEventRecords || coverageCount > limits.maxCoverageRecords || policyCount > limits.maxPolicyRecords || mappingsCount > limits.maxIdentityMappings || recordsCount + coverageCount + policyCount > limits.maxEvidenceRefs) {
    return Object.assign(invalidAssessment(fixture.fixture_id, 'LIMIT_REACHED', 'trust evidence record budget exceeded'), { resource_usage: { manifest_bytes: bytes, event_records: recordsCount, coverage_records: coverageCount, policy_records: policyCount, identity_mappings: mappingsCount } });
  }
  if (!supportedManifestShape(manifest) || manifest.fixture_id !== fixture.fixture_id || manifest.validity?.state !== 'FIXTURE_ONLY' || manifest.validity?.expires_after_fixture !== true) return Object.assign(invalidAssessment(fixture.fixture_id, 'INVALID', 'trust manifest schema, fixture binding, authority, or validity is invalid'), { resource_usage: { manifest_bytes: bytes, event_records: recordsCount, coverage_records: coverageCount, policy_records: policyCount } });
  const contentMatches = manifest.content_digest === digest(withoutDigest(manifest));
  if (!contentMatches) return Object.assign(invalidAssessment(fixture.fixture_id, 'INVALID', 'trust manifest content digest does not match its test-authored body'), { resource_usage: { manifest_bytes: bytes, event_records: recordsCount, coverage_records: coverageCount, policy_records: policyCount } });

  const { eventSetMatches, eventAssessments } = verifyEventRecords(fixture, manifest.event_records, options.contractRegistryVersion);
  const manifestStatus = eventSetMatches ? 'SYNTHETIC_ASSUMED' : 'INVALID';
  for (const eventAssessment of eventAssessments) {
    const verificationRef = eventAssessment.verification_evidence_refs[0];
    if (verificationRef) verificationRef.manifest_id = manifest.manifest_id;
  }
  const coverageRecordMap = new Map(manifest.coverage_records.map(record => [record.assertion_id, record]));
  const policyRecordMap = new Map(manifest.policy_records.map(record => [record.policy_id, record]));
  const coverageAssessments = (fixture.coverage_assertions || []).map(assertion => {
    const record = coverageRecordMap.get(assertion.assertion_id);
    const policy = (fixture.policies || []).find(item => item.policy_id === (fixture.analysis_targets || []).find(target => target.target_id && stableStringify(target.scope) === stableStringify(assertion.scope))?.policy_id) || fixture.policies?.[0];
    const contract = getContractById(assertion.source_contract_id);
    const assessed = coverageAssessment(assertion, fixture, record, policy, contract, manifestStatus, manifest.source_availability || []);
    for (const ref of assessed.verification_evidence_refs) ref.manifest_id = manifest.manifest_id;
    return assessed;
  });
  const policyAssessments = (fixture.policies || []).map(policy => {
    const assessed = policyAssessment(policy, policyRecordMap.get(policy.policy_id), fixture, manifestStatus);
    for (const ref of assessed.verification_evidence_refs) ref.manifest_id = manifest.manifest_id;
    return assessed;
  });
  const approvalAssessments = eventAssessments.filter(item => item.source_contract_id && getContractById(item.source_contract_id)?.predicate_semantics.ApprovalDecisionObserved).map(item => ({
    event_id: item.event_id,
    status: item.source_type === 'agenzer.synthetic_fixture' && item.event_integrity_status === 'VERIFIED' ? 'SYNTHETIC_ASSUMED' : item.source_contract_status === 'UNSUPPORTED' ? 'UNSUPPORTED' : 'UNVERIFIED',
    authority: item.source_type === 'agenzer.synthetic_fixture' ? 'P1.6_SYNTHETIC_TEST_AUTHORITY' : null,
    operation_linkage: item.source_type === 'agenzer.synthetic_fixture' ? 'FIXTURE_TUPLE_ONLY' : 'UNKNOWN',
    channel_coverage: 'SYNTHETIC_ASSUMED_ONLY_WHEN_EXPLICIT_MANIFEST_MATCHES',
    verification_evidence_refs: item.verification_evidence_refs
  }));
  const identityMappingAssessments = (manifest.identity_mappings || []).map(mapping => ({
    mapping_id: mapping.mapping_id || null,
    status: mapping.test_authority === TEST_AUTHORITY && mapping.test_only === true && mapping.mapping_id ? 'SYNTHETIC_ASSUMED' : 'INVALID',
    applied_to_model_b: false,
    reason: 'Cross-source mappings are recorded for review but are not applied to Phase 1.5 identity joins.'
  }));
  const availability = (manifest.source_availability || []).map(item => ({ source_type: item.source_type, status: ['AVAILABLE_IN_FIXTURE', 'UNKNOWN', 'UNAVAILABLE'].includes(item.status) ? item.status : 'INVALID' }));
  const unresolved = [];
  if (!eventSetMatches) unresolved.push('event records differ from the fixture-authored content-digest manifest');
  if (eventAssessments.some(item => item.source_authenticity_status !== 'VERIFIED')) unresolved.push('no producer signature, process attestation, or authenticated transport evidence is available');
  if (coverageAssessments.some(item => item.completeness_status !== 'SYNTHETIC_ASSUMED')) unresolved.push('one or more coverage claims are incomplete, internally inconsistent, or unsupported');
  if (policyAssessments.some(item => item.policy_authority_status !== 'SYNTHETIC_ASSUMED')) unresolved.push('one or more policy authority claims are only researcher-authored or unverified');
  return {
    schema_version: 'phase-1.6-trust-assessment.v1', fixture_id: fixture.fixture_id,
    assessment_domain: 'SYNTHETIC_TEST_ONLY', manifest_id: manifest.manifest_id,
    manifest_status: manifestStatus,
    manifest_integrity_status: contentMatches ? 'VERIFIED' : 'INVALID',
    manifest_authenticity_status: 'UNVERIFIED',
    source_authenticity_status: 'UNVERIFIED',
    freshness_status: 'UNVERIFIED',
    event_integrity_status: eventSetMatches && eventAssessments.every(item => item.event_integrity_status === 'VERIFIED') ? 'VERIFIED' : 'INVALID',
    source_authority_status: 'UNVERIFIED',
    coverage_verification_status: coverageAssessments.length && coverageAssessments.every(item => item.completeness_status === 'SYNTHETIC_ASSUMED') ? 'SYNTHETIC_ASSUMED' : coverageAssessments.some(item => item.verification_status === 'INVALID') ? 'INVALID' : 'UNVERIFIED',
    policy_authority_status: policyAssessments.length && policyAssessments.every(item => item.policy_authority_status === 'SYNTHETIC_ASSUMED') ? 'SYNTHETIC_ASSUMED' : 'UNVERIFIED',
    approval_evidence_status: approvalAssessments.length && approvalAssessments.every(item => item.status === 'SYNTHETIC_ASSUMED') ? 'SYNTHETIC_ASSUMED' : approvalAssessments.length ? 'UNSUPPORTED' : 'UNVERIFIED',
    source_availability: availability,
    event_assessments: eventAssessments,
    coverage_assessments: coverageAssessments,
    policy_assessments: policyAssessments,
    approval_assessments: approvalAssessments,
    identity_mapping_assessments: identityMappingAssessments,
    trust_requirements_by_predicate: PREDICATE_TRUST_REQUIREMENTS,
    unresolved_requirements: unresolved,
    verification_evidence_refs: [{ manifest_id: manifest.manifest_id, evidence_kind: 'synthetic-manifest-content-digest', digest: manifest.content_digest }],
    resource_usage: { manifest_bytes: bytes, event_records: recordsCount, coverage_records: coverageCount, policy_records: policyCount, identity_mappings: mappingsCount }
  };
}

module.exports = { TRUST_LIMITS, STATES, REQUIRED_COVERAGE_FIELDS, PREDICATE_TRUST_REQUIREMENTS, scopeParts, indexExpectedEventRecords, expectedRecordForEvent, verifyEventRecords, coverageAssessment, assessTrustEvidence };
