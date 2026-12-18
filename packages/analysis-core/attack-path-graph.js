'use strict';

const crypto = require('node:crypto');
const { performance } = require('node:perf_hooks');
const { stableStringify } = require('../rule-eval-lab/canonical');
const { resolveSourceContract, ACTIVE_REGISTRY_VERSION } = require('../rule-eval-lab/phase-1.5/source-contracts');
const { extractRuntimeFacts } = require('../rule-eval-lab/phase-1.5/fact-adapter');
const { buildPolicy, createRule, evaluatorInput, targetScopeFromRaw } = require('../rule-eval-lab/phase-1.5/model-input');
const { evaluateRule, DEFAULT_BUDGET } = require('../rule-eval-lab/evaluator');

const ATTACK_GRAPH_SCHEMA = 'attack-path-graph.v1';
const MAX_GRAPH_EVENTS = 300;
const MAX_GRAPH_NODES = 1600;
const MAX_GRAPH_EDGES = 4000;
const MAX_FINDINGS = 100;
const MAX_ANALYSIS_MS = 250;
const MAX_EVALUATION_STEPS = 50000;
const MAX_RESPONSE_BYTES = 512 * 1024;
const MAX_ID_LENGTH = 256;

function digest(value) { return crypto.createHash('sha256').update(stableStringify(value)).digest('hex').slice(0, 32); }
function id(prefix, value) { return `${prefix}:${digest(value)}`; }
function boundedText(value, fallback = 'unknown') {
  if (typeof value !== 'string' || !value.trim()) return fallback;
  return value.trim().slice(0, 120);
}
function validFilter(value) { return typeof value === 'string' && value.length > 0 && value.length <= MAX_ID_LENGTH; }
function eventOrder(a, b) {
  const as = Number.isSafeInteger(a.sequence_number) ? a.sequence_number : Number.MAX_SAFE_INTEGER;
  const bs = Number.isSafeInteger(b.sequence_number) ? b.sequence_number : Number.MAX_SAFE_INTEGER;
  return as - bs || String(a.event_id || '').localeCompare(String(b.event_id || ''));
}
function connectionOf(event) { return typeof event.metadata?.connection_id === 'string' && event.metadata.connection_id ? event.metadata.connection_id : null; }
function nativeScope(event) {
  const thread = typeof event.native_session_id === 'string' && event.native_session_id ? event.native_session_id : null;
  const connection = connectionOf(event);
  return thread && connection ? { session_id: event.session_id, connection_id: connection, thread_id: thread } : null;
}
function operationIdentity(event, contract) {
  const c = event.correlation || {};
  const key = typeof c.item_id === 'string' && c.item_id ? { kind: 'item_id', value: c.item_id }
    : typeof c.tool_call_id === 'string' && c.tool_call_id ? { kind: 'tool_call_id', value: c.tool_call_id } : null;
  if (!key || !event.session_id || !event.correlation?.turn_id || !event.native_session_id) return null;
  if (contract.source_type === 'codex_app_server' && !connectionOf(event)) return null;
  return { contract_id: contract.contract_id, session_id: event.session_id, connection_id: connectionOf(event), thread_id: event.native_session_id, turn_id: event.correlation.turn_id, ...key };
}
function eventEvidenceRef(event, role = 'OBSERVATION') {
  return { event_id: typeof event.event_id === 'string' && event.event_id ? event.event_id : null, sequence_number: Number.isSafeInteger(event.sequence_number) ? event.sequence_number : null, role };
}
function trustContract(source = null) {
  return {
    status: 'UNVERIFIED', source_authenticity: 'UNVERIFIED',
    source_type: source?.type || 'unknown', adapter_version: source?.adapter_version || null,
    trust_domain: 'LIVE_RUNTIME_UNAUTHENTICATED'
  };
}
function coverageContract(state = 'UNKNOWN') {
  return { state, closed_world: false, collection_completeness: 'UNKNOWN' };
}

/**
 * The predicate defines an edge-level verified transition. The current Codex
 * App Server contract does not supply these independent effect and trust
 * proofs, so live graphs do not emit VERIFIED_TRANSITION edges.
 */
function assessTransition(evidence = {}) {
  const required = [
    ['same_session', evidence.same_session === true],
    ['same_thread', evidence.same_thread === true],
    ['explicit_dependency', evidence.explicit_dependency === true],
    ['resource_identity', evidence.resource_identity === true],
    ['result_observed', evidence.result_observed === true],
    ['preconditions_satisfied', evidence.preconditions_satisfied === true],
    ['source_trust_verified', evidence.source_trust === 'VERIFIED'],
    ['coverage_complete', evidence.coverage === 'COMPLETE'],
    ['no_gap', evidence.gap !== true],
    ['no_conflict', evidence.conflict !== true]
  ];
  const unresolved = required.filter(([, met]) => !met).map(([condition]) => condition);
  return { relation: unresolved.length ? 'POSSIBLE_TRANSITION' : 'VERIFIED_TRANSITION', verification_status: unresolved.length ? 'UNKNOWN' : 'VERIFIED', unresolved_conditions: unresolved };
}

function evaluateModelB(events, resolvedByEventId, diagnostics, { maxFindings = MAX_FINDINGS, deadline = Infinity } = {}) {
  const eligible = events.filter(event => {
    const resolved = resolvedByEventId.get(event.event_id);
    return resolved?.supported && resolved.contract.source_type === 'codex_app_server' && event.event_type === 'TOOL_STARTED' && event.payload?.item_type === 'command_execution';
  });
  const byScope = new Map(); const unresolved = [];
  for (const event of eligible) {
    const resolved = resolvedByEventId.get(event.event_id); const scope = nativeScope(event);
    const turn = event.correlation?.turn_id;
    if (!scope || !validFilter(turn)) { unresolved.push(event); continue; }
    const key = stableStringify({ ...scope, turn_id: turn, contract_id: resolved.contract.contract_id });
    if (!byScope.has(key)) byScope.set(key, { scope, turn_id: turn, contract: resolved.contract, events: [] });
    byScope.get(key).events.push(event);
  }
  const findings = [];
  let extraction = null;
  const supportedEvents = events.filter(event => resolvedByEventId.get(event.event_id)?.supported);
  try { extraction = extractRuntimeFacts(supportedEvents, { contractRegistryVersion: ACTIVE_REGISTRY_VERSION }); }
  catch (error) {
    diagnostics.push({ code: error.code || 'FACT_EXTRACTION_CONFLICT', detail: 'Runtime fact extraction could not safely resolve duplicate or conflicting event identity.' });
  }
  const factEntries = extraction?.facts || [];
  if (unresolved.length) findings.push({
    id: id('finding', { unresolved: unresolved.map(e => e.event_id).sort() }), type: 'RULE_FINDING',
    label: 'P15 · identity unresolved', rule_id: 'P15-PER-TURN-DISTINCT-OPERATION-COUNT', rule_version: '1.0.0',
    truth_value: 'UNKNOWN', candidate_truth_value: 'UNKNOWN', evaluation_status: 'UNSUPPORTED',
    evidence_refs: unresolved.map(event => eventEvidenceRef(event, 'CANDIDATE_COUNT_EVIDENCE')),
    coverage: coverageContract('UNKNOWN'), trust: trustContract(unresolved[0]?.source), conflict: false,
    witness_status: 'UNVERIFIED', unresolved_conditions: ['connection, native thread, turn, or operation identity is missing'],
    resource_usage: { events: unresolved.length, runtime_facts: 0 }
  });
  if (!extraction) return findings;
  const orderedGroups = [...byScope.values()].sort((a, b) => stableStringify(a.scope).localeCompare(stableStringify(b.scope)) || a.turn_id.localeCompare(b.turn_id));
  for (const group of orderedGroups.slice(0, maxFindings)) {
    if (performance.now() >= deadline) {
      findings.push({ id: id('finding-time-limit', { scope: group.scope, turn_id: group.turn_id }), type: 'RULE_FINDING', label: 'P15 · analysis time limit reached', rule_id: 'P15-PER-TURN-DISTINCT-OPERATION-COUNT', rule_version: '1.0.0', truth_value: 'UNKNOWN', candidate_truth_value: 'UNKNOWN', evaluation_status: 'LIMIT_REACHED', evidence_refs: group.events.slice(0, 10).map(event => eventEvidenceRef(event, 'NOT_EVALUATED')), coverage: coverageContract('LIMIT_REACHED'), trust: trustContract({ type: group.contract.source_type, adapter_version: group.contract.adapter_version }), conflict: false, witness_status: 'NOT_AVAILABLE', unresolved_conditions: ['analysis time limit reached before this turn was evaluated'] });
      break;
    }
    const eventIds = new Set(group.events.map(event => event.event_id));
    const entries = factEntries.filter(entry => eventIds.has(entry.fact.provenance.event_ids?.[0]) && entry.fact.predicate === 'ToolStarted');
    const scope = targetScopeFromRaw(group.contract, { session_id: group.scope.session_id, connection_id: group.scope.connection_id, native_session_id: group.scope.thread_id, turn_id: group.turn_id });
    const policy = buildPolicy({ policy_id: 'agenzer-runtime-research-count-v1', scope, max_operation_count: 2 });
    const target = { target_id: id('runtime-target', { scope, policy_id: policy.policy_id }), domain: 'count', policy_id: policy.policy_id, scope, contract_id: group.contract.contract_id, source_contract_ids: [group.contract.contract_id] };
    const fixture = { events: group.events, policies: [policy], coverage_assertions: [] };
    let core = null;
    try {
      const prepared = evaluatorInput({ target, fixture, factEntries: entries, unsupportedEventIds: [], targetContractIds: [group.contract.contract_id], limits: { ...DEFAULT_BUDGET, maxEventsPerWindow: MAX_GRAPH_EVENTS, maxEvaluationSteps: MAX_EVALUATION_STEPS, maxActivePartialMatches: 1000, maxVariableBindings: 2000, maxEvidenceReferences: MAX_GRAPH_EVENTS } });
      core = evaluateRule(prepared.rule, prepared.input, { budget: prepared.budget }).results[0] || null;
    } catch (error) {
      diagnostics.push({ code: error.code || 'MODEL_B_EVALUATION_ERROR', detail: 'Model B could not evaluate a bounded runtime scope.' });
    }
    const coreEvidence = core?.evidence_refs || [];
    const conflicted = diagnostics.some(item => item.code === 'FACT_EXTRACTION_CONFLICT');
    const evidenceRefs = (conflicted ? [] : coreEvidence).map(ref => ({ event_id: ref.evidence_id, fact_id: ref.fact_id, source_contract_id: ref.source_contract_id, role: ref.role }));
    const candidateTruth = conflicted ? 'UNKNOWN' : core?.truth_value || 'UNKNOWN';
    const gap = group.events.some(event => event.event_type === 'MONITORING_DEGRADED' || event.payload?.observation_gap === true);
    findings.push({
      id: id('finding', { scope, rule_id: 'P15-PER-TURN-DISTINCT-OPERATION-COUNT' }), type: 'RULE_FINDING',
      label: 'P15 · ' + (candidateTruth === 'TRUE' ? 'candidate count > 2' : candidateTruth === 'FALSE' ? 'candidate count ≤ 2' : 'unknown'),
      rule_id: 'P15-PER-TURN-DISTINCT-OPERATION-COUNT', rule_version: '1.0.0',
      policy_reference: { policy_id: policy.policy_id, version: policy.version, authority: policy.authority, max_operation_count: 2, semantics: 'research baseline; not a runtime authorization policy' },
      truth_value: 'UNKNOWN', candidate_truth_value: candidateTruth,
      evaluation_status: conflicted ? 'CONFLICT' : core?.evaluation_status === 'LIMIT_REACHED' ? 'LIMIT_REACHED' : core ? 'PARTIAL' : 'UNSUPPORTED',
      evidence_refs: evidenceRefs.length ? evidenceRefs : group.events.map(event => eventEvidenceRef(event, 'CANDIDATE_COUNT_EVIDENCE')),
      coverage: coverageContract(gap ? 'GAPPED' : 'UNKNOWN'), trust: trustContract({ type: group.contract.source_type, adapter_version: group.contract.adapter_version }),
      conflict: conflicted, witness_status: candidateTruth === 'TRUE' ? 'UNVERIFIED' : 'NOT_AVAILABLE',
      witness: candidateTruth === 'TRUE' ? { status: 'UNVERIFIED', reason: 'Phase 2.4 verifier accepts synthetic trust only; live source authenticity is unverified.', evidence_refs: evidenceRefs } : null,
      unresolved_conditions: [
        ...(candidateTruth === 'TRUE' ? ['runtime source authenticity is unverified', 'collection coverage is not closed-world', 'the count threshold is a research baseline, not a configured runtime policy'] : ['closed-world collection coverage is not established']),
        ...(gap ? ['the observation window contains a collection gap'] : [])
      ], resource_usage: { events: group.events.length, runtime_facts: entries.length, evaluator_steps: core?.resource_usage?.steps ?? null }
    });
  }
  if (byScope.size > maxFindings) findings.push({
    id: id('finding-limit', { count: byScope.size }), type: 'RULE_FINDING', label: 'P15 · findings limit reached',
    rule_id: 'P15-PER-TURN-DISTINCT-OPERATION-COUNT', rule_version: '1.0.0', truth_value: 'UNKNOWN', candidate_truth_value: 'UNKNOWN',
    evaluation_status: 'LIMIT_REACHED', evidence_refs: [], coverage: coverageContract(), trust: trustContract(), conflict: false,
    witness_status: 'NOT_AVAILABLE', unresolved_conditions: ['maximum evaluated turn scopes reached']
  });
  return findings;
}

function buildAttackPathGraph(inputEvents, options = {}) {
  const started = performance.now();
  const sessionId = options.sessionId || inputEvents[0]?.session_id || null;
  const maxEvents = Math.max(1, Math.min(MAX_GRAPH_EVENTS, Number.isSafeInteger(options.maxEvents) ? options.maxEvents : MAX_GRAPH_EVENTS));
  const maxNodes = Math.max(3, Math.min(MAX_GRAPH_NODES, Number.isSafeInteger(options.maxNodes) ? options.maxNodes : MAX_GRAPH_NODES));
  const maxEdges = Math.max(1, Math.min(MAX_GRAPH_EDGES, Number.isSafeInteger(options.maxEdges) ? options.maxEdges : MAX_GRAPH_EDGES));
  const threadFilter = options.threadId || null, turnFilter = options.turnId || null;
  const diagnostics = [];
  const sessionEvents = (Array.isArray(inputEvents) ? inputEvents : []).filter(event => event && event.session_id === sessionId);
  const availableThreads = [...new Set(sessionEvents.map(event => event.native_session_id).filter(value => typeof value === 'string' && value.length <= MAX_ID_LENGTH))].sort().slice(0, 100);
  const availableTurns = [...new Set(sessionEvents.map(event => event.correlation?.turn_id).filter(value => typeof value === 'string' && value.length <= MAX_ID_LENGTH))].sort().slice(0, 200);
  let selected = sessionEvents;
  const mismatchedSessionEvents = (Array.isArray(inputEvents) ? inputEvents : []).length - selected.length;
  if (mismatchedSessionEvents) diagnostics.push({ code: 'CROSS_SESSION_EVENTS_IGNORED', count: mismatchedSessionEvents });
  if (threadFilter) selected = selected.filter(event => event.native_session_id === threadFilter);
  if (turnFilter) selected = selected.filter(event => event.correlation?.turn_id === turnFilter);
  selected.sort(eventOrder);
  const preLimitCount = selected.length;
  const omittedEventCount = Math.max(0, selected.length - maxEvents);
  if (omittedEventCount) selected = selected.slice(-maxEvents);

  const unique = []; const seen = new Map(); const conflictEventIds = new Set(); let duplicateEventCount = 0;
  for (const event of selected) {
    if (typeof event.event_id !== 'string' || !event.event_id) { unique.push(event); diagnostics.push({ code: 'EVENT_ID_MISSING', sequence_number: Number.isSafeInteger(event.sequence_number) ? event.sequence_number : null }); continue; }
    const serialized = stableStringify(event); const previous = seen.get(event.event_id);
    if (previous !== undefined) {
      duplicateEventCount++;
      if (previous !== serialized) conflictEventIds.add(event.event_id);
      continue;
    }
    seen.set(event.event_id, serialized); unique.push(event);
  }
  const conflicts = [...conflictEventIds].sort();
  if (conflicts.length) diagnostics.push({ code: 'EVENT_ID_CONFLICT', event_ids: conflicts });
  const resolvedByEventId = new Map();
  for (const event of unique) {
    let resolved;
    if (typeof event.event_id !== 'string' || !event.event_id) resolved = { supported: false, code: 'EVENT_ID_MISSING', reason: 'required event identity is missing' };
    else if (!event.source || typeof event.source.type !== 'string' || typeof event.source.adapter_version !== 'string') resolved = { supported: false, code: 'SOURCE_IDENTITY_MISSING', reason: 'source type or adapter version is missing' };
    else { try { resolved = resolveSourceContract(event); } catch { resolved = { supported: false, code: 'EVENT_SCHEMA_INVALID', reason: 'event source fields are malformed' }; } }
    resolvedByEventId.set(event.event_id, resolved);
  }
  if (conflicts.length) diagnostics.push({ code: 'FACT_EXTRACTION_CONFLICT', detail: 'Conflicting records share an event ID; Model B findings are conflict-limited.' });
  const deadline = started + MAX_ANALYSIS_MS;
  const findings = evaluateModelB(unique, resolvedByEventId, diagnostics, { deadline });

  const nodes = []; const edges = []; const nodeMap = new Map(); const edgeMap = new Map(); let droppedNodeCount = 0, droppedEdgeCount = 0;
  let eventsBuilt = 0, timeOmittedEventCount = 0;
  const addNode = node => {
    if (nodeMap.has(node.id)) return nodeMap.get(node.id);
    if (nodes.length >= maxNodes) { droppedNodeCount++; return null; }
    nodes.push(node); nodeMap.set(node.id, node); return node;
  };
  const addEdge = edge => {
    if (edgeMap.has(edge.id)) return null;
    if (!nodeMap.has(edge.source) || !nodeMap.has(edge.target)) { droppedEdgeCount++; return null; }
    if (edges.length >= maxEdges) { droppedEdgeCount++; return null; }
    edges.push(edge); edgeMap.set(edge.id, edge); return edge;
  };
  const sessionNodeId = id('session', { session_id: sessionId });
  addNode({ id: sessionNodeId, type: 'SESSION', label: 'AgenZer session', session_id: sessionId, event_refs: [], observed_status: 'OBSERVED', trust: trustContract(), coverage: coverageContract(), limitations: ['Graph relationships represent recorded observations; they do not establish causation or attack success.'] });
  const evidenceNodes = new Map(); const actionNodes = new Map(); const turnNodes = new Map(); const threadActions = new Map();
  const turnNodeFor = event => {
    const scope = nativeScope(event); const turn = event.correlation?.turn_id;
    if (!scope || !validFilter(turn)) return null;
    const key = stableStringify({ ...scope, turn_id: turn });
    if (turnNodes.has(key)) return turnNodes.get(key);
    const turnId = id('turn', { ...scope, turn_id: turn });
    const node = addNode({ id: turnId, type: 'TURN', label: `Turn ${turn}`, session_id: sessionId, connection_id: scope.connection_id, thread_id: scope.thread_id, turn_id: turn, event_refs: [], observed_status: 'OBSERVED', trust: trustContract(event.source), coverage: coverageContract(), limitations: ['Turn identity is scoped by this AgenZer session, App Server connection, native thread, and native turn.'] });
    if (!node) return null;
    turnNodes.set(key, turnId); addEdge({ id: id('edge', ['CONTAINS', sessionNodeId, turnId]), source: sessionNodeId, target: turnId, relation: 'CONTAINS', verification_status: 'OBSERVED', evidence_refs: [], required_conditions: [], unresolved_conditions: [], limitations: [] });
    return turnId;
  };
  for (let eventIndex = 0; eventIndex < unique.length; eventIndex++) {
    if (performance.now() >= deadline) { timeOmittedEventCount = unique.length - eventIndex; break; }
    const event = unique[eventIndex]; eventsBuilt++;
    const resolved = resolvedByEventId.get(event.event_id); const supported = Boolean(resolved?.supported);
    const sourceContract = supported ? resolved.contract : null;
    const evidenceId = id('evidence', { session_id: sessionId, event_id: event.event_id });
    const eventRef = eventEvidenceRef(event);
    const limitation = supported ? [] : [`Source contract unsupported: ${resolved?.code || 'unknown'}`];
    const hasConflict = conflictEventIds.has(event.event_id);
    const evidence = addNode({ id: evidenceId, type: 'EVIDENCE', label: hasConflict ? 'Conflicting event record' : supported ? `Event · ${boundedText(event.event_type)}` : 'Unsupported source event', session_id: sessionId, connection_id: connectionOf(event), thread_id: event.native_session_id || null, turn_id: event.correlation?.turn_id || null, event_refs: [eventRef], source: { type: event.source?.type || 'unknown', adapter_version: event.source?.adapter_version || null }, source_contract_version: sourceContract?.version || null, observed_status: hasConflict ? 'CONFLICT' : supported ? 'OBSERVED' : 'UNSUPPORTED', trust: trustContract(event.source), coverage: coverageContract(hasConflict ? 'CONFLICT' : event.event_type === 'MONITORING_DEGRADED' ? 'GAPPED' : 'UNKNOWN'), provenance: { event_id: event.event_id, sequence_number: event.sequence_number ?? null, collector_order_is_not_native_order: true }, limitations: hasConflict ? ['Conflicting records share this event ID; this event is excluded from operation interpretation.'] : limitation });
    if (!evidence) continue;
    evidenceNodes.set(event.event_id, evidenceId);
    addEdge({ id: id('edge', ['SUPPORTED_BY', evidenceId, sessionNodeId]), source: sessionNodeId, target: evidenceId, relation: 'SUPPORTED_BY', verification_status: hasConflict ? 'CONFLICT' : supported ? 'OBSERVED' : 'UNSUPPORTED', evidence_refs: [eventRef], required_conditions: [], unresolved_conditions: [], limitations: hasConflict ? ['Conflicting event identity.'] : limitation });

    if (event.event_type === 'MONITORING_DEGRADED' || event.payload?.observation_gap === true) {
      const gapId = id('gap', { session_id: sessionId, event_id: event.event_id });
      addNode({ id: gapId, type: 'GAP', label: 'Observation gap', session_id: sessionId, event_refs: [eventRef], observed_status: 'GAPPED', trust: trustContract(event.source), coverage: coverageContract('GAPPED'), limitations: ['Missing event extent is unknown; no transitions are inferred across this gap.'] });
      addEdge({ id: id('edge', ['SUPPORTED_BY', gapId, evidenceId]), source: gapId, target: evidenceId, relation: 'SUPPORTED_BY', verification_status: 'OBSERVED', evidence_refs: [eventRef], required_conditions: [], unresolved_conditions: [], limitations: [] });
    }
    const turnId = turnNodeFor(event);
    const isAction = !hasConflict && supported && event.event_type === 'TOOL_STARTED' && event.payload?.item_type === 'command_execution' && sourceContract?.predicate_semantics?.ToolStarted;
    const isResult = !hasConflict && supported && ['TOOL_COMPLETED', 'TOOL_FAILED'].includes(event.event_type) && event.payload?.item_type === 'command_execution' && Boolean(sourceContract?.predicate_semantics?.[event.event_type === 'TOOL_COMPLETED' ? 'ToolCompletionReported' : 'ToolFailureReported']);
    if (isAction) {
      const identity = operationIdentity(event, sourceContract);
      const actionKey = identity ? stableStringify(identity) : `unresolved:${event.event_id}`;
      let action = actionNodes.get(actionKey);
      if (!action) {
        const actionId = id('action', identity || { session_id: sessionId, event_id: event.event_id, identity_status: 'UNKNOWN' });
        action = addNode({ id: actionId, type: 'ACTION', label: `Command · ${boundedText(event.payload?.tool_name, 'command_execution')}`, session_id: sessionId, connection_id: connectionOf(event), thread_id: event.native_session_id || null, turn_id: event.correlation?.turn_id || null, operation_identity: identity, identity_status: identity ? 'OBSERVED_NATIVE_ID' : 'UNKNOWN', event_refs: [], fact_refs: [], source: { type: event.source.type, adapter_version: event.source.adapter_version }, source_contract_version: sourceContract.version, observed_status: 'START_REPORTED', trust: trustContract(event.source), coverage: coverageContract(), provenance: { operation_id_uses_event_id: false }, limitations: ['A start report does not prove process success, resource access, or external effect.'] });
        if (action) {
          actionNodes.set(actionKey, action); action._event_ids = [];
          const parent = turnId || sessionNodeId;
          addEdge({ id: id('edge', ['CONTAINS', parent, actionId]), source: parent, target: actionId, relation: 'CONTAINS', verification_status: 'OBSERVED', evidence_refs: [], required_conditions: [], unresolved_conditions: [], limitations: [] });
          const unresolvedResourceId = id('resource-unknown', actionId);
          addNode({ id: unresolvedResourceId, type: 'RESOURCE', label: 'Resource target · unknown', session_id: sessionId, connection_id: action.connection_id, thread_id: action.thread_id, turn_id: action.turn_id, resource_identity: null, identity_status: 'UNSUPPORTED', event_refs: [], observed_status: 'UNKNOWN', trust: trustContract(event.source), coverage: coverageContract(), limitations: ['The registered Codex App Server adapter does not expose a structured resource target. Command text is not parsed to guess file, host, service, or process access.'] });
          addEdge({ id: id('edge', ['TARGETS', actionId, unresolvedResourceId]), source: actionId, target: unresolvedResourceId, relation: 'TARGETS', verification_status: 'UNSUPPORTED', evidence_refs: [eventRef], required_conditions: ['explicit structured resource identity from a supported source contract'], unresolved_conditions: ['resource identity is not emitted by the current adapter'], limitations: ['Placeholder only; this node is not an observed resource.'] });
          const preconditionId = id('precondition', { action_id: actionId, condition: 'resource-effect-evidence' });
          addNode({ id: preconditionId, type: 'PRECONDITION', label: 'Resource effect evidence required', session_id: sessionId, event_refs: [], observed_status: 'UNKNOWN', trust: trustContract(event.source), coverage: coverageContract(), limitations: ['External effect and target identity are not independently verified.'] });
          addEdge({ id: id('edge', ['REQUIRES', actionId, preconditionId]), source: actionId, target: preconditionId, relation: 'REQUIRES', verification_status: 'UNKNOWN', evidence_refs: [eventRef], required_conditions: ['explicit target resource', 'observed result', 'independent effect evidence'], unresolved_conditions: ['target resource', 'result linkage', 'effect evidence'], limitations: [] });
        }
      }
      if (action) {
        action.event_refs.push(eventRef); action._event_ids.push(event.event_id);
        if (turnId) { const turn = nodeMap.get(turnId); if (turn) turn.event_refs.push(eventRef); }
        addEdge({ id: id('edge', ['SUPPORTED_BY', action.id, evidenceId]), source: action.id, target: evidenceId, relation: 'SUPPORTED_BY', verification_status: 'OBSERVED', evidence_refs: [eventRef], required_conditions: [], unresolved_conditions: [], limitations: [] });
        const scope = nativeScope(event);
        if (scope) {
          const key = stableStringify(scope); if (!threadActions.has(key)) threadActions.set(key, []);
          threadActions.get(key).push({ action_id: action.id, evidence_id: evidenceId, event });
        }
      }
    }
    if (isResult) {
      const identity = operationIdentity(event, sourceContract);
      const resultId = id('result', identity ? { identity, event_id: event.event_id } : { session_id: sessionId, event_id: event.event_id });
      const result = addNode({ id: resultId, type: 'OBSERVED_RESULT', label: event.event_type === 'TOOL_COMPLETED' ? 'Completion reported' : 'Failure reported', session_id: sessionId, connection_id: connectionOf(event), thread_id: event.native_session_id || null, turn_id: event.correlation?.turn_id || null, operation_identity: identity, event_refs: [eventRef], observed_status: event.event_type === 'TOOL_COMPLETED' ? 'COMPLETION_REPORTED' : 'FAILURE_REPORTED', trust: trustContract(event.source), coverage: coverageContract(), provenance: { event_id: event.event_id }, limitations: ['Reported operation status does not prove an external effect or absence of effect.'] });
      if (result) {
        addEdge({ id: id('edge', ['SUPPORTED_BY', resultId, evidenceId]), source: resultId, target: evidenceId, relation: 'SUPPORTED_BY', verification_status: 'OBSERVED', evidence_refs: [eventRef], required_conditions: [], unresolved_conditions: [], limitations: [] });
        if (identity) {
          const action = actionNodes.get(stableStringify(identity));
          if (action) addEdge({ id: id('edge', ['CORRELATED_WITH', action.id, resultId, identity]), source: action.id, target: resultId, relation: 'CORRELATED_WITH', verification_status: 'OBSERVED', evidence_refs: [...action.event_refs, eventRef], required_conditions: ['matching native operation identity'], unresolved_conditions: [], limitations: ['Identifier correlation does not prove causal effect.'] });
        }
      }
    }
  }
  const hasCollectionGap = options.invalidLineCount > 0 || unique.some(event => event.event_type === 'MONITORING_DEGRADED' || event.payload?.observation_gap === true);
  for (const [scopeKey, rows] of threadActions) {
    if (hasCollectionGap) continue;
    rows.sort((a, b) => eventOrder(a.event, b.event));
    for (let i = 1; i < rows.length; i++) {
      const previous = rows[i - 1], current = rows[i];
      if (previous.action_id === current.action_id) continue;
      addEdge({ id: id('edge', ['OBSERVED_NEXT', previous.action_id, current.action_id, scopeKey]), source: previous.action_id, target: current.action_id, relation: 'OBSERVED_NEXT', verification_status: 'OBSERVED', evidence_refs: [eventEvidenceRef(previous.event), eventEvidenceRef(current.event)], required_conditions: [], unresolved_conditions: [], limitations: ['AgenZer append order within one scoped native thread only; it does not establish causation.'] });
    }
  }
  for (const finding of findings) {
    const findingNode = addNode({ ...finding, session_id: sessionId, event_refs: finding.evidence_refs.map(ref => ({ event_id: ref.event_id, role: ref.role || 'RULE_EVIDENCE' })), observed_status: finding.evaluation_status, source: { type: 'model-b-runtime-adapter', adapter_version: ACTIVE_REGISTRY_VERSION }, source_contract_version: ACTIVE_REGISTRY_VERSION, trust: finding.trust || trustContract(), coverage: finding.coverage || coverageContract(), provenance: { rule_id: finding.rule_id, rule_version: finding.rule_version }, limitations: ['A Rule Finding is distinct from an attack path and does not establish attack success.'] });
    if (!findingNode) continue;
    const witnessRefs = new Set((finding.witness?.evidence_refs || []).map(ref => ref.event_id));
    for (const ref of finding.evidence_refs || []) {
      const evidenceId = evidenceNodes.get(ref.event_id);
      if (evidenceId) addEdge({ id: id('edge', ['SUPPORTED_BY', findingNode.id, evidenceId, ref.fact_id || '']), source: findingNode.id, target: evidenceId, relation: 'SUPPORTED_BY', verification_status: findingNode.conflict ? 'CONFLICT' : 'OBSERVED', evidence_refs: [ref], required_conditions: [], unresolved_conditions: findingNode.unresolved_conditions || [], limitations: ['Live-source witness remains unverified.'] });
      for (const action of actionNodes.values()) if ((action.event_refs || []).some(actionRef => actionRef.event_id === ref.event_id)) {
        if (ref.fact_id && !action.fact_refs.some(existing => existing.fact_id === ref.fact_id)) action.fact_refs.push({ fact_id: ref.fact_id, source_contract_id: ref.source_contract_id || null, role: ref.role || 'RULE_EVIDENCE' });
        addEdge({ id: id('edge', ['SUPPORTED_BY', findingNode.id, action.id, ref.fact_id || ref.event_id]), source: findingNode.id, target: action.id, relation: 'SUPPORTED_BY', verification_status: findingNode.conflict ? 'CONFLICT' : 'OBSERVED', evidence_refs: [ref], required_conditions: [], unresolved_conditions: findingNode.unresolved_conditions || [], limitations: ['Model B evidence support does not establish attack intent or external effect.'] });
      }
    }
    for (const action of actionNodes.values()) {
      if ((action.event_refs || []).some(ref => witnessRefs.has(ref.event_id))) action.witness_status = findingNode.witness_status;
    }
  }
  for (const eventId of conflicts) {
    const evidenceId = evidenceNodes.get(eventId); if (!evidenceId) continue;
    const gapId = id('gap-conflict', { session_id: sessionId, event_id: eventId });
    addNode({ id: gapId, type: 'GAP', label: 'Conflicting event identity', session_id: sessionId, event_refs: [{ event_id: eventId, role: 'CONFLICT' }], observed_status: 'CONFLICT', trust: trustContract(), coverage: coverageContract('CONFLICT'), limitations: ['Conflicting records with the same event ID are not evaluated.'] });
    addEdge({ id: id('edge', ['SUPPORTED_BY', gapId, evidenceId]), source: gapId, target: evidenceId, relation: 'SUPPORTED_BY', verification_status: 'CONFLICT', evidence_refs: [{ event_id: eventId, role: 'CONFLICT' }], required_conditions: [], unresolved_conditions: ['resolve conflicting event payloads'], limitations: [] });
  }
  if (options.invalidLineCount > 0) {
    const gapId = id('gap-invalid-lines', { session_id: sessionId, count: options.invalidLineCount });
    addNode({ id: gapId, type: 'GAP', label: 'Unreadable stored event lines', session_id: sessionId, event_refs: [], observed_status: 'GAPPED', trust: trustContract(), coverage: coverageContract('GAPPED'), limitations: ['The number of unreadable lines is known; their event content is unavailable.'] });
  }
  const totalOmittedEventCount = omittedEventCount + timeOmittedEventCount;
  if (totalOmittedEventCount || droppedNodeCount || droppedEdgeCount || nodes.length >= maxNodes || edges.length >= maxEdges) {
    const reason = timeOmittedEventCount ? 'ANALYSIS_TIME_LIMIT' : omittedEventCount ? 'EVENT_LIMIT' : nodes.length >= maxNodes || droppedNodeCount ? 'NODE_LIMIT' : 'EDGE_LIMIT';
    const gapId = id('gap-limit', { session_id: sessionId, reason, omitted_event_count: totalOmittedEventCount });
    if (!nodeMap.has(gapId) && nodes.length >= maxNodes) {
      let removeAt = nodes.findLastIndex(node => node.type !== 'SESSION' && node.type !== 'GAP');
      if (removeAt < 0) removeAt = nodes.length - 1;
      if (removeAt >= 0 && nodes[removeAt]?.type !== 'SESSION') {
        const [removed] = nodes.splice(removeAt, 1); nodeMap.delete(removed.id); droppedNodeCount++;
        for (let i = edges.length - 1; i >= 0; i--) if (edges[i].source === removed.id || edges[i].target === removed.id) { edgeMap.delete(edges[i].id); edges.splice(i, 1); droppedEdgeCount++; }
      }
    }
    addNode({ id: gapId, type: 'GAP', label: timeOmittedEventCount ? 'Analysis time limit reached' : 'Graph limit reached', session_id: sessionId, event_refs: [], observed_status: 'LIMIT_REACHED', trust: trustContract(), coverage: coverageContract('LIMIT_REACHED'), limitations: ['Partial graph; omitted event count is reported only when known.', 'No absence claim may be made from this graph.'], resource_usage: { omitted_event_count: totalOmittedEventCount || null } });
  }
  for (const node of nodes) { if (node._event_ids) delete node._event_ids; }
  const elapsed = Number((performance.now() - started).toFixed(3));
  const graph = {
    schema_version: ATTACK_GRAPH_SCHEMA, session_id: sessionId, source_contract_registry_version: ACTIVE_REGISTRY_VERSION,
    graph_status: totalOmittedEventCount || droppedNodeCount || droppedEdgeCount || nodes.length >= maxNodes || edges.length >= maxEdges ? 'LIMIT_REACHED' : conflicts.length ? 'CONFLICT' : options.invalidLineCount > 0 || unique.some(event => event.event_type === 'MONITORING_DEGRADED' || event.payload?.observation_gap === true) ? 'GAPPED' : 'COMPLETE_FOR_INCLUDED_EVENTS',
    nodes, edges, diagnostics,
    filters: { thread_id: threadFilter, turn_id: turnFilter }, available_threads: availableThreads, available_turns: availableTurns,
    counts: { input_events: Array.isArray(inputEvents) ? inputEvents.length : 0, filtered_events: preLimitCount, processed_events: eventsBuilt, duplicate_events: duplicateEventCount, conflicting_event_ids: conflicts.length, nodes: nodes.length, edges: edges.length, findings: findings.length, omitted_event_count: totalOmittedEventCount || null, omitted_node_count: droppedNodeCount, omitted_edge_count: droppedEdgeCount },
    resource_usage: { analysis_time_ms: elapsed, max_analysis_ms: MAX_ANALYSIS_MS, max_evaluation_steps_per_turn: MAX_EVALUATION_STEPS, max_events: maxEvents, max_nodes: maxNodes, max_edges: maxEdges, max_response_bytes: MAX_RESPONSE_BYTES },
    trust: trustContract(), coverage: coverageContract(totalOmittedEventCount || droppedNodeCount || droppedEdgeCount ? 'LIMIT_REACHED' : conflicts.length ? 'CONFLICT' : options.invalidLineCount > 0 || unique.some(e => e.event_type === 'MONITORING_DEGRADED' || e.payload?.observation_gap === true) ? 'GAPPED' : 'UNKNOWN'),
    limitations: [
      'Codex App Server source authenticity and collection completeness are not established by the Phase 3.0 synthetic studies.',
      'The registered adapter exposes no structured resource identity; command text is not parsed for targets.',
      'OBSERVED_NEXT denotes AgenZer collection order within one explicit thread scope, not causality.',
      'No live VERIFIED_TRANSITION is emitted because independent effect, trust, and complete-coverage evidence are unavailable.',
      'The P15 count threshold of two is a research baseline, not a configured runtime authorization policy.'
    ]
  };
  if (Buffer.byteLength(JSON.stringify(graph)) > MAX_RESPONSE_BYTES) {
    graph.graph_status = 'LIMIT_REACHED';
    graph.coverage = coverageContract('LIMIT_REACHED');
    const originalNodeCount = graph.nodes.length, originalEdgeCount = graph.edges.length;
    const responseGapId = id('gap-response-limit', { session_id: sessionId });
    const responseGap = graph.nodes.find(node => node.type === 'GAP' && node.observed_status === 'LIMIT_REACHED') || {
      id: responseGapId, type: 'GAP', label: 'Graph response limit reached', session_id: sessionId, event_refs: [], observed_status: 'LIMIT_REACHED',
      trust: trustContract(), coverage: coverageContract('LIMIT_REACHED'), limitations: ['Partial graph; omitted node and edge counts are reported when known.']
    };
    const priorityNodes = [
      ...graph.nodes.filter(node => node.type === 'SESSION').slice(0, 1),
      ...graph.nodes.filter(node => node.type === 'RULE_FINDING').slice(0, 8),
      ...graph.nodes.filter(node => node.type === 'GAP').slice(0, 8),
      ...graph.nodes.filter(node => !['SESSION', 'RULE_FINDING', 'GAP'].includes(node.type))
    ];
    const kept = new Map();
    for (const node of priorityNodes) { if (kept.size >= 120) break; kept.set(node.id, node); }
    kept.set(responseGap.id, responseGap);
    const keptNodes = [...kept.values()]; const keptIds = new Set(keptNodes.map(node => node.id));
    const candidateEdges = graph.edges.filter(edge => keptIds.has(edge.source) && keptIds.has(edge.target)).sort((a, b) => {
      const priority = edge => edge.relation === 'SUPPORTED_BY' && (kept.get(edge.source)?.type === 'RULE_FINDING' || kept.get(edge.source)?.type === 'GAP') ? 0 : edge.relation === 'CONTAINS' ? 1 : 2;
      return priority(a) - priority(b) || a.id.localeCompare(b.id);
    });
    const keptEdges = candidateEdges.slice(0, 160);
    graph.nodes = keptNodes; graph.edges = keptEdges;
    graph.counts.omitted_node_count += Math.max(0, originalNodeCount - keptNodes.length);
    graph.counts.omitted_edge_count += Math.max(0, originalEdgeCount - keptEdges.length);
    graph.counts.nodes = keptNodes.length; graph.counts.edges = keptEdges.length;
    graph.diagnostics.push({ code: 'RESPONSE_BYTE_LIMIT', detail: 'Graph was compacted to the response byte budget; omitted node and edge counts are exact for this projection.' });
  }
  return graph;
}

module.exports = { ATTACK_GRAPH_SCHEMA, MAX_GRAPH_EVENTS, MAX_GRAPH_NODES, MAX_GRAPH_EDGES, MAX_RESPONSE_BYTES, assessTransition, buildAttackPathGraph };
