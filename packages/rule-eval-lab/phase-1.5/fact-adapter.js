'use strict';

const { digest, stableStringify } = require('../canonical');
const { resolveSourceContract, ACTIVE_REGISTRY_VERSION } = require('./source-contracts');
const { classifyTurnOutcome, TERMINAL_TYPES } = require('../../analysis-core/turn-outcome');
const { known, unknown, field, correlationId, makeOperationKey, makeScope, identityNamespace } = require('./identity');
const { performance } = require('node:perf_hooks');

const DERIVATION_RULE_VERSION = '1.0.0';
const DERIVATION_RULES = Object.freeze({
  event: 'P15-EVENT-OBSERVED', start: 'P15-TOOL-START-REPORTED', completion: 'P15-TOOL-COMPLETION-REPORTED',
  failure: 'P15-TOOL-FAILURE-REPORTED', approval: 'P15-MOCK-APPROVAL-DECISION', redacted: 'P15-CONTENT-REDACTED', truncated: 'P15-CONTENT-TRUNCATED'
});

function captureMode(event) { return ['metadata', 'detailed'].includes(event.data_capture?.mode) ? event.data_capture.mode : 'unknown'; }
function hasConnectionContract(contract, event) { return contract.source_type !== 'codex_app_server' || typeof event.metadata?.connection_id === 'string' && event.metadata.connection_id.length > 0; }
function nativeSequence(contract, event) {
  if (contract.source_type !== 'agenzer.synthetic_fixture') return null;
  return Number.isSafeInteger(event.metadata?.native_sequence_number) && event.metadata.native_sequence_number >= 0 ? event.metadata.native_sequence_number : null;
}
function factCoverage(event, gapSessions) {
  const redacted = event.data_capture?.redacted === true;
  const truncated = event.data_capture?.truncated === true;
  const gap = gapSessions.has(event.session_id);
  const state = gap ? 'GAPPED' : redacted || truncated ? 'PARTIAL_CAPTURE' : 'UNKNOWN';
  return { state, capture_mode: captureMode(event), redacted, truncated, gap };
}
function factId(contract, predicate, args, scope, eventIds, ruleId) {
  return `rf-${digest({ schema_version: 'runtime-fact.v1', source_contract_id: contract.contract_id, predicate, arguments: args, scope, ordered_event_ids: eventIds, derivation_rule_id: ruleId, derivation_rule_version: DERIVATION_RULE_VERSION })}`;
}
function typedText(value, type, ns, reason) {
  return typeof value === 'string' && value.length > 0 ? known(type, ns, value) : unknown(type, ns, reason);
}
function createFact(contract, event, predicate, args, ruleId, gapSessions, validity = null, identity = null) {
  const operation = args.operation_key || null;
  const scope = makeScope(contract, event, operation);
  const eventIds = [event.event_id];
  const fact = {
    fact_id: factId(contract, predicate, args, scope, eventIds, ruleId),
    predicate,
    arguments: args,
    scope,
    time_context: { sequence_number: nativeSequence(contract, event), observed_at: event.observed_at || null, occurred_at: event.occurred_at || null },
    epistemic_class: 'DETERMINISTICALLY_DERIVED',
    provenance: { event_ids: eventIds, source_contract_id: contract.contract_id, source_type: contract.source_type, adapter_version: contract.adapter_version },
    coverage: factCoverage(event, gapSessions),
    validity: validity || { state: 'POINT_IN_TIME', valid_from_sequence: null, valid_until_sequence: null }
  };
  return {
    schema_version: 'runtime-fact.v1', fact,
    source_contract_version: contract.version,
    extraction_rule: { rule_id: ruleId, version: DERIVATION_RULE_VERSION },
    predicate_id: `${predicate}@1.0.0`,
    evidence: [{ event_id: event.event_id, source_contract_id: contract.contract_id, source_contract_version: contract.version, source_type: contract.source_type, event_type: event.event_type, collection_sequence_number: event.sequence_number, observation_status: event.observation_status }],
    identity_basis: identity
  };
}

function eventObservedFact(contract, event, gapSessions) {
  return createFact(contract, event, 'EventObserved', {
    event_id: known('EventId', 'agenzer.event.v1', event.event_id)
  }, DERIVATION_RULES.event, gapSessions, null, { event_id: event.event_id });
}

function extractEventFacts(contract, event, gapSessions, diagnostics) {
  const out = [eventObservedFact(contract, event, gapSessions)];
  if (contract.source_type === 'codex_app_server' && TERMINAL_TYPES.has(event.event_type)) {
    const outcome = classifyTurnOutcome(event);
    const diagnostic = {
      UNKNOWN_TERMINAL: ['TURN_OUTCOME_UNKNOWN', 'Terminal status is unknown; no success or failure predicate is derived.'],
      PROTOCOL_ERROR: ['TURN_OUTCOME_PROTOCOL_ERROR', 'Terminal event, execution status, native status, or source contract version is inconsistent.'],
      UNSUPPORTED_VERSION: ['TURN_OUTCOME_VERSION_UNSUPPORTED', 'Terminal outcome cannot be interpreted under an unsupported adapter version.']
    }[outcome.outcome];
    if (outcome.outcome === 'UNKNOWN_TERMINAL' && outcome.unresolved_reason === 'ambiguous_legacy_turn_failed_unknown') {
      diagnostics.push({ code: 'AMBIGUOUS_LEGACY_TURN_FAILURE', event_id: event.event_id, detail: 'Legacy TURN_FAILED/UNKNOWN is preserved as EventObserved and requires original native evidence.' });
    } else if (diagnostic) diagnostics.push({ code: diagnostic[0], event_id: event.event_id, detail: diagnostic[1] });
  }
  if (event.data_capture?.redacted === true && contract.predicate_semantics.ContentRedacted) {
    out.push(createFact(contract, event, 'ContentRedacted', { event_id: known('EventId', 'agenzer.event.v1', event.event_id) }, DERIVATION_RULES.redacted, gapSessions));
  }
  if (event.data_capture?.truncated === true && contract.predicate_semantics.ContentTruncated) {
    out.push(createFact(contract, event, 'ContentTruncated', { event_id: known('EventId', 'agenzer.event.v1', event.event_id) }, DERIVATION_RULES.truncated, gapSessions));
  }
  const correlation = correlationId(event);
  const operation = makeOperationKey(contract, event, correlation);
  const itemType = event.payload?.item_type;
  if (event.event_type === 'TOOL_STARTED' && contract.predicate_semantics.ToolStarted) {
    if (itemType === null || itemType === undefined) {
      diagnostics.push({ code: 'START_ITEM_TYPE_UNRESOLVED', event_id: event.event_id, detail: 'TOOL_STARTED is not mapped without explicit command_execution item type.' });
      out.push(createFact(contract, event, 'ToolStarted', {
        operation_key: operation,
        tool_class: unknown('ToolClass', identityNamespace(contract, 'tool-class'), 'item type is missing')
      }, DERIVATION_RULES.start, gapSessions, null, { correlation_kind: correlation?.kind || null, item_type_unresolved: true }));
    } else if (itemType !== 'command_execution') {
      diagnostics.push({ code: 'START_ITEM_TYPE_UNSUPPORTED', event_id: event.event_id, detail: 'TOOL_STARTED item type is outside the command_execution count selector.' });
    } else if (!hasConnectionContract(contract, event)) {
      diagnostics.push({ code: 'OPERATION_SCOPE_UNRESOLVED', event_id: event.event_id, detail: 'App Server start lacks connection_id.' });
      out.push(createFact(contract, event, 'ToolStarted', {
        operation_key: unknown('OperationKey', identityNamespace(contract, `operation/${correlation?.kind || 'missing'}`), 'App Server connection identity is missing'),
        tool_class: known('ToolClass', identityNamespace(contract, 'tool-class'), itemType)
      }, DERIVATION_RULES.start, gapSessions, null, { correlation_kind: correlation?.kind || null }));
    } else {
      const toolClass = known('ToolClass', identityNamespace(contract, 'tool-class'), itemType);
      out.push(createFact(contract, event, 'ToolStarted', { operation_key: operation, tool_class: toolClass }, DERIVATION_RULES.start, gapSessions, null, { correlation_kind: correlation?.kind || null }));
    }
  }
  if (event.event_type === 'TOOL_COMPLETED' && contract.predicate_semantics.ToolCompletionReported) {
    if (itemType === 'command_execution' || contract.source_type === 'codex_hook') {
      out.push(createFact(contract, event, 'ToolCompletionReported', { operation_key: operation }, DERIVATION_RULES.completion, gapSessions, null, { correlation_kind: correlation?.kind || null }));
    }
  }
  if (event.event_type === 'TOOL_FAILED' && contract.predicate_semantics.ToolFailureReported && itemType === 'command_execution') {
    out.push(createFact(contract, event, 'ToolFailureReported', { operation_key: operation }, DERIVATION_RULES.failure, gapSessions, null, { correlation_kind: correlation?.kind || null }));
  }

  if (event.event_type === 'APPROVAL_RESPONSE' && contract.predicate_semantics.ApprovalDecisionObserved) {
    const approval = event.payload?.synthetic_approval;
    if (!approval || typeof approval !== 'object' || Array.isArray(approval)) {
      diagnostics.push({ code: 'APPROVAL_FACT_FIELDS_MISSING', event_id: event.event_id, missing_fields: ['synthetic_approval'] });
    } else {
      const ns = identityNamespace(contract, 'approval');
      const decision = ['approved', 'allow', 'accepted', 'denied', 'deny', 'rejected'].includes(String(approval.decision).toLowerCase())
        ? known('ApprovalDecision', ns, String(approval.decision).toLowerCase())
        : unknown('ApprovalDecision', ns, 'approval decision is missing or unsupported');
      const approvalArgs = {
        operation_key: operation,
        approval_request_id: typedText(approval.approval_request_id, 'ApprovalRequestId', `${ns}/request`, 'approval request identifier is missing'),
        decision,
        policy_id: typedText(approval.policy_id, 'PolicyId', `${ns}/policy`, 'policy identity is missing'),
        policy_version: typedText(approval.policy_version, 'PolicyVersion', `${ns}/policy-version`, 'policy version is missing'),
        channel: typedText(approval.channel, 'ApprovalChannel', `${ns}/channel`, 'approval channel is missing'),
        actor_id: typedText(approval.actor_id, 'ActorId', `${ns}/actor`, 'approval actor identity is missing')
      };
      const validity = {
        state: approval.valid_from_sequence !== undefined || approval.valid_until_sequence !== undefined ? 'BOUNDED' : 'POINT_IN_TIME',
        valid_from_sequence: Number.isSafeInteger(approval.valid_from_sequence) ? approval.valid_from_sequence : null,
        valid_until_sequence: Number.isSafeInteger(approval.valid_until_sequence) ? approval.valid_until_sequence : null
      };
      out.push(createFact(contract, event, 'ApprovalDecisionObserved', approvalArgs, DERIVATION_RULES.approval, gapSessions, validity, { correlation_kind: correlation?.kind || null, fixture_contract: true }));
    }
  } else if (event.event_type === 'APPROVAL_RESPONSE' && contract.source_type === 'codex_app_server') {
    diagnostics.push({ code: 'APPROVAL_DECISION_UNRESOLVED', event_id: event.event_id, missing_fields: ['policy_id', 'policy_version', 'approval_channel', 'actor_id', 'native_sequence_number'], detail: 'App Server response is retained as EventObserved; it cannot become ApprovalDecisionObserved.' });
  }
  return out;
}

function extractRuntimeFacts(events, { contractRegistryVersion = ACTIVE_REGISTRY_VERSION } = {}) {
  const resolutionStart = performance.now();
  const diagnostics = [];
  const resolved = [];
  const gapSessions = new Set();
  const seenIds = new Map();
  const resolvedByEventId = new Map();
  const uniqueEvents = [];
  let duplicateEventCount = 0;
  const possibleNativeDuplicates = new Map();
  for (const event of events) {
    const canonical = stableStringify(event);
    const previous = seenIds.get(event.event_id);
    if (previous !== undefined) {
      if (previous !== canonical) {
        const error = new Error(`conflicting records share event_id ${event.event_id}`); error.code = 'EVENT_ID_CONFLICT'; throw error;
      }
      duplicateEventCount++;
      continue;
    }
    seenIds.set(event.event_id, canonical);
    uniqueEvents.push(event);
    const result = resolveSourceContract(event, contractRegistryVersion);
    resolved.push({ event, result });
    resolvedByEventId.set(event.event_id, result);
    if (!result.supported) diagnostics.push({ code: result.code, event_id: event.event_id, source_type: event.source.type, source_adapter_version: event.source.adapter_version || null, detail: result.reason });
    if (event.event_type === 'MONITORING_DEGRADED' || event.payload?.observation_gap === true) gapSessions.add(event.session_id);
    if (event.source.native_event_id) {
      const key = `${event.source.type}\u0000${event.source.native_event_id}`;
      possibleNativeDuplicates.set(key, (possibleNativeDuplicates.get(key) || 0) + 1);
    }
  }
  uniqueEvents.sort((a, b) => a.session_id.localeCompare(b.session_id) || a.sequence_number - b.sequence_number || a.event_id.localeCompare(b.event_id));
  const nativeDuplicates = [...possibleNativeDuplicates].filter(([, count]) => count > 1).map(([key, count]) => ({ source_native_key_digest: digest(key), count }));
  const sourceResolutionMs = Number((performance.now() - resolutionStart).toFixed(4));
  const extractionStart = performance.now();
  // Extraction is performed below after identity/source resolution is fixed.
  const extractedEntries = [];
  for (const event of uniqueEvents) {
    const source = resolvedByEventId.get(event.event_id);
    if (!source?.supported) continue;
    extractedEntries.push(...extractEventFacts(source.contract, event, gapSessions, diagnostics));
  }
  const factExtractionMs = Number((performance.now() - extractionStart).toFixed(4));
  extractedEntries.sort((a, b) => a.fact.fact_id.localeCompare(b.fact.fact_id));
  return {
    facts: extractedEntries,
    diagnostics: diagnostics.sort((a, b) => (a.event_id || '').localeCompare(b.event_id || '') || a.code.localeCompare(b.code)),
    gap_sessions: [...gapSessions].sort(), duplicate_event_count: duplicateEventCount,
    possible_native_duplicates: nativeDuplicates, unique_event_count: uniqueEvents.length,
    supported_events: resolved.filter(row => row.result.supported).length,
    unsupported_events: resolved.filter(row => !row.result.supported).length,
    contract_registry_version: contractRegistryVersion,
    resolved_events: resolved,
    timings_ms: { source_contract_resolution: sourceResolutionMs, fact_extraction: factExtractionMs }
  };
}

module.exports = { DERIVATION_RULE_VERSION, DERIVATION_RULES, extractRuntimeFacts };
