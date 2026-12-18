'use strict';

const { runOfflineReplay, classification } = require('../phase-1.5/replay');
const { assessTrustEvidence, PREDICATE_TRUST_REQUIREMENTS } = require('./trust-assessment');
const { performance } = require('node:perf_hooks');

function typedScopeValue(scope, key) { return scope?.[key]?.known === false ? null : scope?.[key]?.value || null; }
function trustEventMap(assessment) { return new Map((assessment.event_assessments || []).map(item => [item.event_id, item])); }
function relevantCoverage(assessment, result, predicate) {
  const coveredIds = new Set((result.coverage_status || []).map(item => item.source_contract_id).filter(Boolean));
  const sessionId = typedScopeValue(result.scope, 'session_id');
  const threadId = typedScopeValue(result.scope, 'thread_id');
  const turnId = typedScopeValue(result.scope, 'turn_id');
  return (assessment.coverage_assessments || []).filter(item => item.predicate === predicate && coveredIds.has(item.source_contract_id) &&
    typedScopeValue(item.scope, 'session_id') === sessionId &&
    (!threadId || typedScopeValue(item.scope, 'thread_id') === threadId) &&
    (!turnId || typedScopeValue(item.scope, 'turn_id') === turnId));
}
function coverageCompleteFor(assessment, result, predicate) {
  const entries = relevantCoverage(assessment, result, predicate);
  const requiredContractIds = new Set((result.coverage_status || []).filter(item => item.predicate === predicate && item.source_contract_id).map(item => item.source_contract_id));
  return requiredContractIds.size > 0 && [...requiredContractIds].every(contractId => entries.some(entry => entry.source_contract_id === contractId && entry.verification_status === 'SYNTHETIC_ASSUMED' && entry.completeness_status === 'SYNTHETIC_ASSUMED' && entry.closed_world));
}
function setWithheld(result, status, requirement, reason, { clearEvidence = false } = {}) {
  result.truth_value = 'UNKNOWN';
  result.evaluation_status = status;
  result.classification = classification('UNKNOWN', status);
  result.missing_evidence = [...(result.missing_evidence || []), { requirement_id: requirement, reason }];
  result.unresolved_conditions = [...new Set([...(result.unresolved_conditions || []), reason])].sort();
  result.completeness = 'INCOMPLETE';
  if (clearEvidence) result.evidence_refs = [];
  if (status === 'UNSUPPORTED') result.coverage_status = (result.coverage_status || []).map(item => Object.assign({}, item, { state: 'UNKNOWN', closed_world: false }));
}
function estimateJsonBytes(value) {
  if (value === undefined) return 4;
  if (value === null || typeof value !== 'object') return Buffer.byteLength(JSON.stringify(value));
  if (Array.isArray(value)) return 2 + value.reduce((sum, entry, index) => sum + (index ? 1 : 0) + estimateJsonBytes(entry), 0);
  const entries = Object.entries(value).filter(([, entry]) => entry !== undefined);
  return 2 + entries.reduce((sum, [key, entry], index) => sum + (index ? 1 : 0) + Buffer.byteLength(JSON.stringify(key)) + 1 + estimateJsonBytes(entry), 0);
}
function enforceOutputBudget(output, maxBytes) {
  const estimated = estimateJsonBytes(output);
  if (estimated <= maxBytes) return output;
  output.runtime_facts = [];
  output.analysis_results = (output.analysis_results || []).map(result => {
    setWithheld(result, 'LIMIT_REACHED', 'total-output-byte-limit', 'trust-aware projected output exceeded the configured byte cap', { clearEvidence: true });
    if (result.trust_status) result.trust_status.verification_evidence_refs = [];
    result.coverage_status = [];
    result.conflicts = [];
    return result;
  });
  output.trust_assessment = Object.assign({}, output.trust_assessment, {
    event_assessments: [], coverage_assessments: [], policy_assessments: [], approval_assessments: [], identity_mapping_assessments: [], verification_evidence_refs: [],
    resource_usage: Object.assign({}, output.trust_assessment?.resource_usage, { output_limited: true })
  });
  output.diagnostics = [...(output.diagnostics || []), { code: 'TOTAL_OUTPUT_BYTE_LIMIT', detail: 'trust-aware output detail was withheld after the configured serialized-byte estimate was exceeded' }];
  output.resource_usage = Object.assign({}, output.resource_usage, { estimated_output_bytes_before_limit: estimated, max_output_bytes: maxBytes, output_limited: true });
  return output;
}
function targetPolicyTrust(assessment, result) {
  const id = result.policy_reference?.policy_id;
  return (assessment.policy_assessments || []).find(item => item.policy_id === id) || null;
}
function applyTrustRequirements(result, fixture, assessment) {
  const eventById = trustEventMap(assessment);
  const refs = result.evidence_refs || [];
  const refAssessments = refs.map(ref => eventById.get(ref.event_id)).filter(Boolean);
  const relevantSourceIds = new Set((result.source_contracts || []).map(row => row.contract_id));
  const sessionId = typedScopeValue(result.scope, 'session_id');
  const targetEvents = (assessment.event_assessments || []).filter(item => item.source_contract_id && relevantSourceIds.has(item.source_contract_id) && (item.source_type === 'agenzer.synthetic_fixture' || item.source_type === 'codex_exec_json' || item.source_type === 'codex_app_server' || item.source_type === 'codex_hook') && fixture.events.some(event => event.event_id === item.event_id && event.session_id === sessionId));
  const badTargetEvent = targetEvents.find(item => item.event_integrity_status === 'INVALID' || item.synthetic_fixture_assertion_status === 'INVALID');
  const policyTrust = targetPolicyTrust(assessment, result);
  const targetTrust = {
    domain: 'SYNTHETIC_TEST_ONLY',
    source_authenticity_status: 'UNVERIFIED',
    event_integrity_status: refAssessments.length && refAssessments.every(item => item.event_integrity_status === 'VERIFIED') ? 'VERIFIED' : targetEvents.some(item => item.event_integrity_status === 'INVALID') ? 'INVALID' : 'UNVERIFIED',
    source_authority_status: 'UNVERIFIED',
    contract_semantics_status: targetEvents.length && targetEvents.every(item => item.contract_semantics_status === 'VERIFIED') ? 'VERIFIED' : 'UNSUPPORTED',
    synthetic_fixture_assertion_status: assessment.manifest_status === 'SYNTHETIC_ASSUMED' && targetEvents.every(item => item.synthetic_fixture_assertion_status === 'SYNTHETIC_ASSUMED') ? 'SYNTHETIC_ASSUMED' : assessment.manifest_status,
    policy_authority_status: policyTrust?.policy_authority_status || 'UNVERIFIED',
    coverage_verification_status: assessment.coverage_verification_status,
    approval_evidence_status: assessment.approval_evidence_status,
    requirements_by_predicate: PREDICATE_TRUST_REQUIREMENTS,
    verification_evidence_refs: [...assessment.verification_evidence_refs, ...refAssessments.flatMap(item => item.verification_evidence_refs)]
  };
  result.trust_status = targetTrust;
  result.security_boundary = Object.assign({}, result.security_boundary, {
    synthetic_only: true, production_source_authenticity_verified: false,
    production_coverage_verified: false, authorization_ground_truth_established: false,
    effect_verified: false, trust_assumption: 'synthetic fixture authority only'
  });

  if (assessment.manifest_status === 'LIMIT_REACHED') {
    setWithheld(result, 'LIMIT_REACHED', 'trust-manifest-budget', 'trust manifest parsing or evidence budget was reached', { clearEvidence: true });
    return result;
  }
  if (assessment.manifest_status !== 'SYNTHETIC_ASSUMED') {
    const status = assessment.manifest_status === 'INVALID' || assessment.manifest_status === 'UNSUPPORTED' ? 'UNSUPPORTED' : 'PARTIAL';
    setWithheld(result, status, 'synthetic-trust-manifest', 'a valid fixture-only trust assertion is required for trust-aware Model B evaluation', { clearEvidence: true });
    return result;
  }
  if (badTargetEvent || refAssessments.some(item => item.event_integrity_status !== 'VERIFIED' || item.synthetic_fixture_assertion_status !== 'SYNTHETIC_ASSUMED')) {
    setWithheld(result, 'UNSUPPORTED', 'event-integrity', 'one or more target or cited events do not match the fixture trust manifest', { clearEvidence: true });
    return result;
  }
  if (policyTrust?.policy_authority_status !== 'SYNTHETIC_ASSUMED' || policyTrust?.policy_integrity_status !== 'VERIFIED') {
    setWithheld(result, 'UNSUPPORTED', 'policy-authority', 'policy authority or content integrity is not established even for the synthetic test domain', { clearEvidence: true });
    return result;
  }
  if (result.evaluation_status === 'UNSUPPORTED' || result.evaluation_status === 'NOT_EVALUATED' || result.evaluation_status === 'CONFLICT' || result.evaluation_status === 'LIMIT_REACHED') return result;

  if (result.behavior_id === 'per-turn-distinct-operation-count') {
    if (result.truth_value === 'FALSE' && !coverageCompleteFor(assessment, result, 'ToolStarted')) {
      setWithheld(result, 'PARTIAL', 'trusted-count-coverage', 'negative count satisfaction requires internally consistent, complete synthetic coverage over the observed source-local window');
    } else if (result.truth_value === 'TRUE' && !refs.some(ref => ref.predicate_id === 'ToolStarted@1.0.0')) {
      setWithheld(result, 'UNSUPPORTED', 'positive-count-evidence', 'positive count contradiction lacks integrity-verified ToolStarted evidence', { clearEvidence: true });
    }
  }
  if (result.behavior_id === 'approval-gated-tool-operation') {
    const decisionRef = refs.some(ref => ref.predicate_id === 'ApprovalDecisionObserved@1.0.0');
    const denialRef = refs.some(ref => ref.evidence_role === 'denial' && ref.predicate_id === 'ApprovalDecisionObserved@1.0.0');
    if (result.truth_value === 'FALSE' && !decisionRef) {
      setWithheld(result, 'PARTIAL', 'approval-decision-evidence', 'approval-gate satisfaction requires integrity-verified, exact-operation decision evidence');
    } else if (result.truth_value === 'TRUE' && !denialRef && !coverageCompleteFor(assessment, result, 'ApprovalDecisionObserved')) {
      setWithheld(result, 'PARTIAL', 'approval-channel-coverage', 'an absence or non-applicable approval claim requires complete coverage of every policy-recognized channel');
    }
  }
  return result;
}

function createTrustAwareOutput(fixture, options = {}) {
  const endToEndStart = performance.now();
  const trustStart = performance.now();
  const assessment = assessTrustEvidence(fixture, options);
  const trustAssessmentMs = Number((performance.now() - trustStart).toFixed(4));
  let output;
  try { output = runOfflineReplay(fixture, options); }
  catch (error) {
    const resultTargets = fixture?.analysis_targets || [];
    const results = resultTargets.slice(0, 1000).map(target => ({
      behavior_id: target.domain === 'count' ? 'per-turn-distinct-operation-count' : 'approval-gated-tool-operation',
      truth_value: 'UNKNOWN', evaluation_status: assessment.manifest_status === 'LIMIT_REACHED' ? 'LIMIT_REACHED' : 'UNSUPPORTED',
      classification: assessment.manifest_status === 'LIMIT_REACHED' ? 'EVALUATION_LIMIT_REACHED' : 'UNSUPPORTED_EVALUATION',
      evidence_refs: [], missing_evidence: [{ requirement_id: 'trust-input-validation', reason: error.code || error.message }],
      coverage_status: [], unresolved_conditions: ['trust-aware input could not be replayed'], conflicts: [], completeness: 'INCOMPLETE', resource_usage: {},
      security_boundary: { synthetic_only: true, production_source_authenticity_verified: false, production_coverage_verified: false, authorization_ground_truth_established: false, effect_verified: false }
    }));
    output = { schema_version: 'phase-1.6-analysis-run.v1', fixture_id: fixture?.fixture_id || null, synthetic_only: true, analysis_results: results, runtime_facts: [], diagnostics: [{ code: error.code || 'TRUST_REPLAY_ERROR', detail: 'offline replay rejected trust fixture input' }], resource_usage: {}, timings_ms: {} };
  }
  const eventById = trustEventMap(assessment);
  const trustedTestFacts = assessment.manifest_status === 'SYNTHETIC_ASSUMED' ? (output.runtime_facts || []).filter(fact => (fact.provenance?.event_ids || []).every(id => {
    const trust = eventById.get(id);
    return trust?.event_integrity_status === 'VERIFIED' && trust.synthetic_fixture_assertion_status === 'SYNTHETIC_ASSUMED' && trust.contract_semantics_status === 'VERIFIED';
  })).map(fact => Object.assign({}, fact, { trust_domain: 'SYNTHETIC_TEST_ONLY', event_integrity_status: 'VERIFIED', source_authenticity_status: 'UNVERIFIED', authority_status: 'UNVERIFIED', trust_assumption: 'fixture test authority; not production evidence' })) : [];
  output.runtime_facts = trustedTestFacts;
  output.analysis_results = (output.analysis_results || []).map(result => applyTrustRequirements(result, fixture, assessment));
  output.schema_version = 'phase-1.6-analysis-run.v1';
  output.trust_assessment = assessment;
  output.trust_boundary = {
    runtime_source_authenticity_verified: false,
    collector_coverage_verified: false,
    policy_issuer_verified: false,
    production_authorization_ground_truth: false,
    independent_effect_verification: false,
    evaluation_domain: 'SYNTHETIC_TEST_ONLY'
  };
  output.timings_ms = Object.assign({}, output.timings_ms, { trust_assessment: trustAssessmentMs });
  return { output, endToEndStart };
}

function runTrustAwareReplay(fixture, options = {}) {
  const prepared = createTrustAwareOutput(fixture, options);
  const bounded = enforceOutputBudget(prepared.output, options.limits?.maxOutputBytes || 8 * 1024 * 1024);
  bounded.timings_ms.end_to_end_trust_aware = Number((performance.now() - prepared.endToEndStart).toFixed(4));
  return bounded;
}

module.exports = { runTrustAwareReplay, createTrustAwareOutput, applyTrustRequirements, coverageCompleteFor, estimateJsonBytes, enforceOutputBudget };
