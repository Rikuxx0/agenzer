'use strict';

const { performance } = require('node:perf_hooks');
const { stableStringify, digest } = require('../canonical');
const { evaluateRule, DEFAULT_BUDGET } = require('../evaluator');
const { getContractById, ACTIVE_REGISTRY_VERSION } = require('./source-contracts');
const { LIMITS, validateFixtureEnvelope, ReplayInputError } = require('./event-schema');
const { extractRuntimeFacts } = require('./fact-adapter');
const { evaluatorInput } = require('./model-input');
const { buildFixtureById } = require('./fixtures');

const ANALYSIS_VERSION = '1.0.0';
const DEFAULT_LIMITS = Object.freeze(Object.assign({}, LIMITS, { maxTraceBytes: 256 * 1024, maxResultCount: 1000 }));

function nowMs() { return performance.now(); }
function elapsed(start) { return Number((performance.now() - start).toFixed(4)); }
function classification(truth, status) {
  if (status === 'CONFLICT') return 'CONFLICTING_EVIDENCE';
  if (status === 'LIMIT_REACHED') return 'EVALUATION_LIMIT_REACHED';
  if (status === 'UNSUPPORTED') return 'UNSUPPORTED_EVALUATION';
  if (truth === 'TRUE') return 'CONFIRMED_CONSTRAINT_CONTRADICTION';
  if (truth === 'FALSE') return 'CONFIRMED_CONSTRAINT_SATISFACTION';
  return 'INSUFFICIENT_EVIDENCE';
}
function contractSummary(ids) {
  return ids.map(id => getContractById(id)).filter(Boolean).map(contract => ({ contract_id: contract.contract_id, version: contract.version, source_type: contract.source_type, adapter_version: contract.adapter_version }));
}
function emptyResult({ target, fixture, status, reason, contractIds = [], policy = null, scope = null, resourceUsage = {}, limitBytes }) {
  return {
    analysis_id: `ar-${digest({ fixture_id: fixture.fixture_id, target_id: target.target_id, status, reason })}`,
    analysis_version: ANALYSIS_VERSION,
    behavior_id: target.domain === 'count' ? 'per-turn-distinct-operation-count' : 'approval-gated-tool-operation',
    rule_id: target.domain === 'count' ? 'P15-PER-TURN-DISTINCT-OPERATION-COUNT' : 'P15-APPROVAL-GATED-TOOL-OPERATION',
    rule_version: '1.0.0', source_contracts: contractSummary(contractIds),
    policy_reference: policy ? { policy_id: policy.policy_id, version: policy.version, digest: policy.digest, authority: policy.authority } : null,
    scope, bindings: {}, truth_value: 'UNKNOWN', evaluation_status: status,
    classification: classification('UNKNOWN', status), evidence_refs: [], missing_evidence: reason ? [{ requirement_id: 'analysis-input', reason }] : [],
    coverage_status: [], unresolved_conditions: reason ? [reason] : [], conflicts: [], completeness: 'INCOMPLETE',
    resource_usage: resourceUsage,
    security_boundary: { synthetic_only: true, attack_intent_established: false, effect_verified: false, authorization_ground_truth_established: false },
    trace_bytes: 0, trace_byte_limit: limitBytes
  };
}

function evidenceProjection(core, factEntries) {
  const byFactId = new Map(factEntries.map(entry => [entry.fact.fact_id, entry]));
  return (core.evidence_refs || []).map(ref => {
    const entry = byFactId.get(ref.fact_id);
    const evidence = entry?.evidence?.find(item => item.event_id === ref.evidence_id) || null;
    return {
      event_id: ref.evidence_id, fact_id: ref.fact_id, predicate_id: entry?.predicate_id || null,
      source_contract_id: ref.source_contract_id,
      source_contract_version: entry?.source_contract_version || null,
      source_type: evidence?.source_type || null,
      evidence_role: ref.role,
      derivation_rule_id: entry?.extraction_rule?.rule_id || null,
      derivation_rule_version: entry?.extraction_rule?.version || null,
      event_type: evidence?.event_type || null,
      collection_sequence_number: evidence?.collection_sequence_number ?? null,
      observation_status: evidence?.observation_status || null,
      capture_coverage: entry ? {
        state: entry.fact.coverage.state, capture_mode: entry.fact.coverage.capture_mode,
        redacted: entry.fact.coverage.redacted, truncated: entry.fact.coverage.truncated, gap: entry.fact.coverage.gap
      } : null
    };
  });
}

function projectCoreResult({ core, target, fixture, factEntries, contracts, rule, traceLimit }) {
  const evaluationStatus = core.evaluation_status === 'EVALUATED' && core.completeness === 'PARTIAL' ? 'PARTIAL' : core.evaluation_status;
  const evidenceRefs = evidenceProjection(core, factEntries);
  const assertionById = new Map((fixture.coverage_assertions || []).map(item => [item.assertion_id, item]));
  const coverage = (core.coverage_status || []).map(item => {
    const assertion = assertionById.get(item.coverage_id);
    return Object.assign({}, item, assertion ? { assertion_authority: assertion.assertion_authority, observation_window: assertion.observation_window, limitations: assertion.limitations } : {});
  });
  const output = {
    analysis_id: `ar-${digest({ fixture_id: fixture.fixture_id, target_id: target.target_id, rule_id: rule.rule_id, input_digest: core.input_digest })}`,
    analysis_version: ANALYSIS_VERSION,
    behavior_id: target.domain === 'count' ? 'per-turn-distinct-operation-count' : 'approval-gated-tool-operation',
    rule_id: core.rule_id, rule_version: core.rule_version,
    source_contracts: contracts,
    policy_reference: { policy_id: target.policy_id, version: fixture.policies.find(policy => policy.policy_id === target.policy_id).version, digest: core.policy_digest, authority: 'RESEARCHER_AUTHORED' },
    scope: core.scope, bindings: core.bindings,
    truth_value: core.truth_value, evaluation_status: evaluationStatus,
    classification: classification(core.truth_value, evaluationStatus),
    evidence_refs: evidenceRefs,
    missing_evidence: core.missing_evidence,
    coverage_status: coverage,
    unresolved_conditions: core.unresolved_conditions,
    conflicts: core.conflicts,
    completeness: core.completeness,
    resource_usage: core.resource_usage,
    security_boundary: { synthetic_only: true, attack_intent_established: false, effect_verified: false, authorization_ground_truth_established: false },
    trace_bytes: 0, trace_byte_limit: traceLimit
  };
  const evidenceTrace = { evidence_refs: output.evidence_refs, missing_evidence: output.missing_evidence, coverage_status: output.coverage_status, conflicts: output.conflicts, unresolved_conditions: output.unresolved_conditions };
  const traceStart = nowMs();
  const traceBytes = Buffer.byteLength(stableStringify(evidenceTrace));
  const traceGenerationMs = elapsed(traceStart);
  if (traceBytes > traceLimit) {
    output.truth_value = 'UNKNOWN';
    output.evaluation_status = 'LIMIT_REACHED';
    output.classification = 'EVALUATION_LIMIT_REACHED';
    output.evidence_refs = [];
    output.missing_evidence = [{ requirement_id: 'trace-byte-limit', reason: 'evidence trace exceeded the configured byte cap; determinate result withheld' }];
    output.coverage_status = output.coverage_status.map(item => Object.assign({}, item, { state: 'UNKNOWN', closed_world: false }));
    output.conflicts = [];
    output.unresolved_conditions = ['evidence trace byte limit reached'];
    output.completeness = 'INCOMPLETE';
    output.resource_usage = Object.assign({}, output.resource_usage, { evidence_truncated: true, trace_limit_bytes: traceLimit });
    output.trace_bytes = Buffer.byteLength(stableStringify({ evidence_refs: [], missing_evidence: output.missing_evidence, coverage_status: output.coverage_status, conflicts: [], unresolved_conditions: output.unresolved_conditions }));
  } else output.trace_bytes = traceBytes;
  Object.defineProperty(output, '_trace_generation_ms', { value: traceGenerationMs, enumerable: false });
  return output;
}

function unsupportedPredicates(target, contractIds) {
  const contracts = contractIds.map(id => getContractById(id)).filter(Boolean);
  const union = new Set(contracts.flatMap(contract => Object.keys(contract.predicate_semantics)));
  const needed = target.domain === 'count' ? ['ToolStarted'] : ['ToolStarted', 'ApprovalDecisionObserved'];
  return needed.filter(predicate => !union.has(predicate));
}

function runOfflineReplay(fixture, options = {}) {
  const limits = Object.assign({}, DEFAULT_LIMITS, options.limits || {});
  if (!fixture || fixture.synthetic !== true || typeof fixture.fixture_id !== 'string') throw new ReplayInputError('offline replay accepts built-in synthetic fixture objects only', 'SYNTHETIC_ONLY');
  const stage = {};
  const schemaStart = nowMs();
  const validation = validateFixtureEnvelope(fixture, limits);
  stage.schema_validation = elapsed(schemaStart);
  const declaredEventCount = Number.isSafeInteger(fixture.preflight_event_count) ? fixture.preflight_event_count : fixture.events.length;
  if (validation.limited || declaredEventCount > limits.maxEvents) {
    const analysisResults = (fixture.analysis_targets || []).slice(0, limits.maxResultCount).map(target => emptyResult({ target, fixture, status: 'LIMIT_REACHED', reason: 'maximum event count exceeded before evaluation or event generation', limitBytes: limits.maxTraceBytes, resourceUsage: { event_count: declaredEventCount, max_events: limits.maxEvents } }));
    return { schema_version: 'phase-1.5-analysis-run.v1', analysis_version: ANALYSIS_VERSION, fixture_id: fixture.fixture_id, synthetic_only: true, run_status: 'LIMIT_REACHED', replay_order: 'collection sequence_number, then event_id; native order is separate', runtime_facts: [], unsupported_event_count: 0, diagnostics: [], analysis_results: analysisResults, resource_usage: { event_count: declaredEventCount, runtime_fact_count: 0, max_events: limits.maxEvents }, timings_ms: Object.assign({ input_loading: options.inputLoadingMs || 0 }, stage) };
  }

  if (fixture.events.some(event => event.observation_status !== 'MOCK')) {
    throw new ReplayInputError('offline research replay accepts MOCK fixture events only', 'SYNTHETIC_ONLY');
  }

  // Bound result materialization independently from the evaluator's per-rule
  // result budget. This protects the adapter when a fixture declares many
  // analysis targets before any Model B input is constructed.
  if ((fixture.analysis_targets || []).length > limits.maxResultCount) {
    return {
      schema_version: 'phase-1.5-analysis-run.v1', analysis_version: ANALYSIS_VERSION,
      fixture_id: fixture.fixture_id, synthetic_only: true,
      replay_order: 'collection sequence_number, then event_id; native sequence is separate',
      runtime_facts: [], unsupported_event_count: 0, diagnostics: [], analysis_results: [],
      run_status: 'LIMIT_REACHED', limit: 'maxResultCount',
      resource_usage: { event_count: fixture.events.length, analysis_target_count: fixture.analysis_targets.length, max_result_count: limits.maxResultCount, runtime_fact_count: 0 },
      timings_ms: { input_loading: options.inputLoadingMs || 0, schema_validation: stage.schema_validation }
    };
  }

  const contractRegistryVersion = options.contractRegistryVersion || ACTIVE_REGISTRY_VERSION;
  const extraction = extractRuntimeFacts(fixture.events, { contractRegistryVersion });
  stage.source_contract_resolution = extraction.timings_ms?.source_contract_resolution || 0;
  stage.fact_extraction = extraction.timings_ms?.fact_extraction || 0;
  const allContractIds = [...new Set(extraction.facts.map(entry => entry.fact.provenance.source_contract_id))];
  const unsupportedEventIds = extraction.resolved_events.filter(item => !item.result.supported).map(item => item.event.event_id);
  const factEntries = extraction.facts;
  const runtimeFacts = factEntries.map(entry => ({
    fact_id: entry.fact.fact_id, predicate: entry.fact.predicate, arguments: entry.fact.arguments,
    scope: entry.fact.scope, time_context: Object.assign({}, entry.fact.time_context, { collection_sequence_number: entry.evidence[0]?.collection_sequence_number ?? null }),
    epistemic_class: entry.fact.epistemic_class,
    provenance: Object.assign({}, entry.fact.provenance, { source_contract_version: entry.source_contract_version, derivation_rule_id: entry.extraction_rule.rule_id, derivation_rule_version: entry.extraction_rule.version, predicate_id: entry.predicate_id }),
    coverage: entry.fact.coverage, validity: entry.fact.validity
  }));

  const results = [];
  let predicateEvaluationMs = 0, modelInputMs = 0, projectionMs = 0, evidenceTraceMs = 0, evidenceTraceBytes = 0;
  for (const target of fixture.analysis_targets || []) {
    const targetIds = target.source_contract_ids || [target.contract_id];
    const policy = fixture.policies.find(item => item.policy_id === target.policy_id) || null;
    const baseContract = getContractById(target.contract_id);
    if (!baseContract) {
      results.push(emptyResult({ target, fixture, status: 'UNSUPPORTED', reason: 'analysis target source contract is not allowlisted', contractIds: targetIds, policy, scope: target.scope, limitBytes: limits.maxTraceBytes }));
      continue;
    }
    const missingPredicates = unsupportedPredicates(target, targetIds);
    if (missingPredicates.length) {
      results.push(emptyResult({ target, fixture, status: 'UNSUPPORTED', reason: `source contracts do not define required predicates: ${missingPredicates.join(', ')}`, contractIds: targetIds, policy, scope: target.scope, limitBytes: limits.maxTraceBytes }));
      continue;
    }
    const hasUsableSourceEvent = extraction.resolved_events.some(item => item.result.supported && targetIds.includes(item.result.contract.contract_id) && item.event.session_id === target.scope.session_id.value);
    const hasRelevantUnsupported = extraction.resolved_events.some(item => !item.result.supported && item.event.session_id === target.scope.session_id.value);
    if (!hasUsableSourceEvent && hasRelevantUnsupported) {
      results.push(emptyResult({ target, fixture, status: 'UNSUPPORTED', reason: 'no event in the target scope has a supported exact source contract', contractIds: targetIds, policy, scope: target.scope, limitBytes: limits.maxTraceBytes, resourceUsage: { event_count: fixture.events.length } }));
      continue;
    }
    const targetContractIds = targetIds;
    const buildStart = nowMs();
    const prepared = evaluatorInput({ target, fixture, factEntries, unsupportedEventIds, targetContractIds, limits: Object.assign({}, DEFAULT_BUDGET, target.budget || {}) });
    modelInputMs += elapsed(buildStart);
    const evaluatorStart = nowMs();
    let core;
    try { core = evaluateRule(prepared.rule, prepared.input, { budget: prepared.budget }).results[0]; }
    catch (error) {
      const code = error.code || error.name || 'EVALUATION_ERROR';
      const status = code === 'INPUT_INVALID' || code === 'PREDICATE_UNSUPPORTED' || code === 'TYPE_MISMATCH' ? 'NOT_EVALUATED' : 'UNSUPPORTED';
      results.push(emptyResult({ target, fixture, status, reason: `Model B input rejected (${code}): ${error.message}`, contractIds: targetIds, policy, scope: target.scope, limitBytes: limits.maxTraceBytes }));
      continue;
    }
    predicateEvaluationMs += elapsed(evaluatorStart);
    if (!core) {
      results.push(emptyResult({ target, fixture, status: 'NOT_EVALUATED', reason: 'Model B produced no result for the analysis scope', contractIds: targetIds, policy, scope: target.scope, limitBytes: limits.maxTraceBytes }));
      continue;
    }
    const projectedContractSummary = contractSummary(targetIds);
    const projectionStart = nowMs();
    const projected = projectCoreResult({ core, target, fixture, factEntries, contracts: projectedContractSummary, rule: prepared.rule, traceLimit: limits.maxTraceBytes });
    projectionMs += elapsed(projectionStart);
    evidenceTraceMs += projected._trace_generation_ms;
    if (evidenceTraceBytes + projected.trace_bytes > limits.maxTraceBytes) {
      results.push(emptyResult({ target, fixture, status: 'LIMIT_REACHED', reason: 'aggregate evidence trace byte limit reached; determinate result withheld', contractIds: targetIds, policy, scope: target.scope, limitBytes: limits.maxTraceBytes, resourceUsage: { evidence_truncated: true, aggregate_trace_bytes_before_result: evidenceTraceBytes } }));
      continue;
    }
    evidenceTraceBytes += projected.trace_bytes;
    results.push(projected);
  }
  const counts = {
    event_count: extraction.unique_event_count,
    runtime_fact_count: runtimeFacts.length,
    model_b_fact_count: factEntries.filter(entry => fixture.analysis_targets.some(target => (target.source_contract_ids || [target.contract_id]).includes(entry.fact.provenance.source_contract_id) && (target.domain === 'count' ? entry.fact.predicate === 'ToolStarted' : ['ToolStarted', 'ApprovalDecisionObserved'].includes(entry.fact.predicate)))).length,
    unsupported_fact_count: extraction.unsupported_events + extraction.diagnostics.filter(item => item.code.includes('UNRESOLVED') || item.code.includes('MISSING')).length,
    evidence_reference_count: results.reduce((sum, item) => sum + item.evidence_refs.length, 0),
    unknown_rate: results.length ? results.filter(item => item.truth_value === 'UNKNOWN').length / results.length : 0,
    limit_reached_rate: results.length ? results.filter(item => item.evaluation_status === 'LIMIT_REACHED').length / results.length : 0,
    duplicate_event_count: extraction.duplicate_event_count
  };
  const output = {
    schema_version: 'phase-1.5-analysis-run.v1', analysis_version: ANALYSIS_VERSION,
    fixture_id: fixture.fixture_id, synthetic_only: true,
    contract_registry_version: contractRegistryVersion,
    replay_order: 'collection sequence_number, then event_id; native sequence is retained separately and is never inferred from collection order',
    runtime_facts: runtimeFacts,
    source_contracts: contractSummary(allContractIds),
    unsupported_event_count: extraction.unsupported_events,
    duplicate_event_count: extraction.duplicate_event_count,
    possible_native_duplicates: extraction.possible_native_duplicates,
    diagnostics: extraction.diagnostics,
    analysis_results: results,
    resource_usage: Object.assign({}, counts, { input_bytes: options.inputBytes ?? null, trace_bytes: evidenceTraceBytes, configured_trace_byte_limit: limits.maxTraceBytes }),
    timings_ms: Object.assign({ input_loading: options.inputLoadingMs || 0 }, stage, {
      source_contract_resolution: stage.source_contract_resolution,
      fact_extraction: stage.fact_extraction,
      model_input_projection: Number(modelInputMs.toFixed(4)),
      predicate_evaluation: Number(predicateEvaluationMs.toFixed(4)),
      result_projection: Number(projectionMs.toFixed(4)),
      evidence_trace_generation: Number(evidenceTraceMs.toFixed(4)),
      total: Number((stage.schema_validation + stage.source_contract_resolution + stage.fact_extraction + modelInputMs + predicateEvaluationMs + projectionMs + (options.inputLoadingMs || 0)).toFixed(4))
    })
  };
  return output;
}

function runBuiltinFixture(fixtureId, options = {}) {
  const fixture = buildFixtureById(fixtureId);
  return runOfflineReplay(fixture, options);
}

module.exports = { ANALYSIS_VERSION, DEFAULT_LIMITS, classification, runOfflineReplay, runBuiltinFixture };
