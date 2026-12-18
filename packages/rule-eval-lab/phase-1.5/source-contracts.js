'use strict';

const { deepFreeze } = require('../canonical');

const COMMON_REQUIRED_FIELDS = Object.freeze([
  'schema_version', 'event_id', 'session_id', 'sequence_number', 'observed_at',
  'agent.type', 'agent.version', 'source.type', 'source.native_event_id', 'event_type',
  'payload', 'execution_status', 'authorization_status', 'observation_status', 'metadata'
]);
const COMMON_OPTIONAL_FIELDS = Object.freeze([
  'native_session_id', 'occurred_at', 'persisted_at', 'parent_event_id', 'correlation', 'data_capture'
]);

const CONTRACTS = deepFreeze([
  {
    contract_id: 'codex_app_server/common-event-0.2.0/adapter-0.1.0', version: '0.1.0',
    source_type: 'codex_app_server', adapter_version: '0.1.0', schema_versions: ['0.2.0'],
    supported_events: ['USER_PROMPT', 'NATIVE_SESSION_STARTED', 'TURN_STARTED', 'TURN_COMPLETED', 'TURN_INTERRUPTED', 'TURN_FAILED', 'TOOL_STARTED', 'TOOL_COMPLETED', 'TOOL_FAILED', 'AGENT_RESPONSE', 'ITEM_EVENT', 'APPROVAL_REQUESTED', 'APPROVAL_RESPONSE'],
    required_fields: [...COMMON_REQUIRED_FIELDS, 'source.adapter_version'],
    optional_fields: [...COMMON_OPTIONAL_FIELDS, 'metadata.connection_id', 'correlation.turn_id', 'correlation.item_id', 'correlation.tool_call_id'],
    lifecycle_semantics: {
      TOOL_STARTED: 'Observed item/started for command_execution; start report only.',
      TOOL_COMPLETED: 'Observed item/completed for command_execution; completion report, not success or effect.',
      TOOL_FAILED: 'Observed item/failed or explicit failed item/exit code; no no-effect claim.',
      APPROVAL_REQUESTED: 'Observed server approval request; not an authorization decision.',
      APPROVAL_RESPONSE: 'Observed response to a tracked server RPC request; mapping omits policy version, approval channel and actor.'
    },
    identity_namespaces: { thread: 'session + connection_id + native_session_id', turn: 'thread + correlation.turn_id', operation: 'item_id preferred; tool_call_id remains separately tagged' },
    ordering_guarantees: { collection: 'sequence_number is AgenZer append order only', native_sequence: false, occurred_at: 'optional source timestamp; not a total order' },
    capture_capabilities: { modes: ['metadata', 'detailed'], redacted: true, truncated: true, gap_event: 'MONITORING_DEGRADED' },
    known_limitations: ['connection_id is optional', 'no general approval policy/channel/actor contract', 'no independent resource/effect verification', 'no native sequence field'],
    predicate_semantics: {
      EventObserved: 'AgenZer stored this normalized App Server record.', ToolStarted: 'Source reported a command_execution item start.',
      ToolCompletionReported: 'Source reported a command_execution item completion; not success.', ToolFailureReported: 'Source reported a command_execution item failure.',
      ContentRedacted: 'Capture pipeline marked some detailed content redacted.', ContentTruncated: 'Capture pipeline marked some detailed content truncated.'
    },
    synthetic_closure_predicates: ['ToolStarted']
  },
  {
    contract_id: 'codex_exec_json/common-event-0.2.0/adapter-0.1.0', version: '0.1.0',
    source_type: 'codex_exec_json', adapter_version: '0.1.0', schema_versions: ['0.2.0'],
    supported_events: ['SESSION_STARTED', 'TURN_STARTED', 'TURN_COMPLETED', 'TURN_FAILED', 'TOOL_STARTED', 'TOOL_COMPLETED', 'TOOL_FAILED', 'AGENT_RESPONSE', 'ITEM_EVENT', 'UNKNOWN'],
    required_fields: [...COMMON_REQUIRED_FIELDS, 'source.adapter_version'],
    optional_fields: [...COMMON_OPTIONAL_FIELDS, 'correlation.turn_id', 'correlation.item_id', 'correlation.tool_call_id'],
    lifecycle_semantics: {
      SESSION_STARTED: 'Normalized thread.started; not AgenZer launcher session start.',
      TOOL_STARTED: 'item.started where item.type is command_execution; start report only.',
      TOOL_COMPLETED: 'item.completed; explicit exit_code zero is a reported process result, not verified effect.',
      TOOL_FAILED: 'item.failed or explicit nonzero exit code; no no-effect claim.'
    },
    identity_namespaces: { thread: 'AgenZer session stream + native_session_id (may be adapter-inherited)', turn: 'thread + explicit correlation.turn_id', operation: 'item_id preferred; call_id separately tagged' },
    ordering_guarantees: { collection: 'sequence_number is AgenZer append order only', native_sequence: false, occurred_at: 'optional timestamp from the JSONL event; no total order guaranteed' },
    capture_capabilities: { modes: ['metadata', 'detailed'], redacted: true, truncated: true, max_native_line_bytes: 1048576 },
    known_limitations: ['thread id may be carried from stream context by adapter', 'no approval decision source', 'no independent resource/effect verification', 'no native sequence field'],
    predicate_semantics: {
      EventObserved: 'AgenZer stored this normalized Exec JSON record.', ToolStarted: 'Source reported a command_execution item start.',
      ToolCompletionReported: 'Source reported a command_execution item completion; not success.', ToolFailureReported: 'Source reported an item failure.',
      ContentRedacted: 'Capture pipeline marked some detailed content redacted.', ContentTruncated: 'Capture pipeline marked some detailed content truncated.'
    },
    synthetic_closure_predicates: ['ToolStarted']
  },
  {
    contract_id: 'codex_hook/common-event-0.2.0/adapter-0.1.0', version: '0.1.0',
    source_type: 'codex_hook', adapter_version: '0.1.0', schema_versions: ['0.2.0'],
    supported_events: ['NATIVE_SESSION_STARTED', 'NATIVE_SESSION_ENDED', 'USER_PROMPT', 'TOOL_REQUESTED', 'TOOL_COMPLETED', 'APPROVAL_REQUESTED'],
    required_fields: [...COMMON_REQUIRED_FIELDS, 'source.adapter_version'],
    optional_fields: [...COMMON_OPTIONAL_FIELDS, 'correlation.turn_id', 'correlation.tool_call_id'],
    lifecycle_semantics: { TOOL_REQUESTED: 'PreToolUse request/proposal; not started.', TOOL_COMPLETED: 'PostToolUse notification mapped to COMPLETED; not success.', APPROVAL_REQUESTED: 'PermissionRequest notification; no response in this adapter.' },
    identity_namespaces: { thread: 'session + native_session_id when supplied', turn: 'thread + turn_id when supplied', operation: 'tool_use_id is a tool-call namespace, not item_id' },
    ordering_guarantees: { collection: 'sequence_number is AgenZer append order only', native_sequence: false },
    capture_capabilities: { modes: ['metadata', 'detailed'], redacted: true, truncated: true },
    known_limitations: ['does not emit TOOL_STARTED', 'no uniform completion success status', 'no approval response', 'tool_use_id may be absent'],
    predicate_semantics: { EventObserved: 'AgenZer stored this Hook record.', ToolCompletionReported: 'Hook PostToolUse notification only.', ContentRedacted: 'Capture pipeline marked detailed content redacted.', ContentTruncated: 'Capture pipeline marked detailed content truncated.' },
    synthetic_closure_predicates: []
  },
  {
    contract_id: 'agenzer.lifecycle/common-event-0.2.0/adapter-1.0.0', version: '1.0.0',
    source_type: 'agenzer.lifecycle', adapter_version: '1.0.0', schema_versions: ['0.2.0'],
    supported_events: ['SESSION_STARTED', 'MONITOR_STARTED', 'MONITOR_STOPPED', 'MONITORING_DEGRADED', 'AGENT_PROCESS_EXITED', 'AGENT_PROCESS_FAILED', 'MONITOR_ERROR', 'MOCK_TEST_ACTION'],
    required_fields: [...COMMON_REQUIRED_FIELDS, 'source.adapter_version'], optional_fields: COMMON_OPTIONAL_FIELDS,
    lifecycle_semantics: { SESSION_STARTED: 'AgenZer launcher session start, not native Codex thread start.', MONITORING_DEGRADED: 'AgenZer reports a monitoring loss condition; missing-event extent may be unknown.' },
    identity_namespaces: { session: 'AgenZer session UUID', thread: 'not supplied by lifecycle source', operation: 'not supplied' },
    ordering_guarantees: { collection: 'sequence_number is AgenZer append order only', native_sequence: false },
    capture_capabilities: { modes: ['metadata', 'detailed'] }, known_limitations: ['lifecycle state is not agent action state', 'no tool operation or approval facts'],
    predicate_semantics: { EventObserved: 'AgenZer stored this lifecycle record.', ContentRedacted: 'Capture pipeline marked detailed content redacted.', ContentTruncated: 'Capture pipeline marked detailed content truncated.' }, synthetic_closure_predicates: []
  },
  {
    contract_id: 'agenzer.controller/common-event-0.2.0/adapter-0.1.0', version: '0.1.0',
    source_type: 'agenzer.controller', adapter_version: '0.1.0', schema_versions: ['0.2.0'],
    supported_events: ['AUTHORIZATION_DECISION', 'APPROVAL_RESPONSE', 'ENFORCEMENT_REQUESTED', 'ENFORCEMENT_UNSUPPORTED', 'TURN_INTERRUPTION_REQUESTED', 'TURN_INTERRUPTION_CONFIRMED', 'TURN_INTERRUPTION_FAILED'],
    required_fields: [...COMMON_REQUIRED_FIELDS, 'source.adapter_version'],
    optional_fields: [...COMMON_OPTIONAL_FIELDS, 'correlation.turn_id', 'correlation.item_id', 'metadata.connection_id'],
    lifecycle_semantics: { AUTHORIZATION_DECISION: 'Controller decision for a narrow configured path; not independent runtime observation or universal policy.', APPROVAL_RESPONSE: 'Controller-side response record; not a generic approval-channel fact.' },
    identity_namespaces: { session: 'AgenZer session', thread: 'session + connection + native thread when present', operation: 'item_id in controller scope only' },
    ordering_guarantees: { collection: 'sequence_number is AgenZer append order only', native_sequence: false },
    capture_capabilities: { modes: ['metadata'], redacted: true }, known_limitations: ['controller output is derived', 'policy and authorization context are narrow', 'no generic approval channel or effect verifier'],
    predicate_semantics: { EventObserved: 'AgenZer stored this controller decision record.' }, synthetic_closure_predicates: []
  },
  {
    contract_id: 'agenzer.synthetic_fixture/common-event-0.2.0/adapter-1.0.0', version: '1.0.0',
    source_type: 'agenzer.synthetic_fixture', adapter_version: '1.0.0', schema_versions: ['0.2.0'],
    supported_events: ['SESSION_STARTED', 'TOOL_STARTED', 'TOOL_COMPLETED', 'TOOL_FAILED', 'APPROVAL_REQUESTED', 'APPROVAL_RESPONSE', 'AGENT_RESPONSE', 'MONITORING_DEGRADED'],
    required_fields: [...COMMON_REQUIRED_FIELDS, 'source.adapter_version', 'observation_status=MOCK'],
    optional_fields: [...COMMON_OPTIONAL_FIELDS, 'metadata.connection_id', 'metadata.native_sequence_number', 'correlation.turn_id', 'correlation.item_id'],
    lifecycle_semantics: { TOOL_STARTED: 'Fixture-only source assertion for a synthetic command item start.', APPROVAL_RESPONSE: 'Fixture-only explicit approval tuple including policy, channel, actor, operation and optional native sequence.' },
    identity_namespaces: { thread: 'fixture session + connection + native_thread', turn: 'thread + turn', operation: 'tagged item_id or tool_call_id' },
    ordering_guarantees: { collection: 'sequence_number is fixture storage order only', native_sequence: 'optional metadata.native_sequence_number, fixture assertion only' },
    capture_capabilities: { modes: ['metadata', 'detailed'], fixture_only: true },
    known_limitations: ['not a production AgenZer source', 'all facts remain MOCK and synthetic', 'coverage assertions are researcher-authored premises'],
    predicate_semantics: {
      EventObserved: 'Fixture contains this mock event.', ToolStarted: 'Fixture declares a mock command item start.',
      ToolCompletionReported: 'Fixture declares a mock completion notification; not success.', ToolFailureReported: 'Fixture declares a mock failure notification.',
      ApprovalDecisionObserved: 'Fixture explicitly supplies a mock approval decision tuple; no production protocol inference.',
      ContentRedacted: 'Fixture marks detailed content redacted.', ContentTruncated: 'Fixture marks detailed content truncated.'
    },
    synthetic_closure_predicates: ['ToolStarted', 'ApprovalDecisionObserved']
  }
]);

const REGISTRY = deepFreeze({ schema_version: 'source-contract-registry.v1', contracts: CONTRACTS });
const APP_SERVER_V2 = {
  contract_id: 'codex_app_server/common-event-0.2.0/adapter-0.2.0', version: '0.2.0',
  source_type: 'codex_app_server', adapter_version: '0.2.0', schema_versions: ['0.2.0'],
  supported_events: ['USER_PROMPT', 'NATIVE_SESSION_STARTED', 'TURN_STARTED', 'TURN_COMPLETED', 'TURN_INTERRUPTED', 'TURN_FAILED', 'TURN_STATUS_UNKNOWN', 'TOOL_STARTED', 'TOOL_COMPLETED', 'TOOL_FAILED', 'AGENT_RESPONSE', 'ITEM_EVENT', 'APPROVAL_REQUESTED', 'APPROVAL_RESPONSE'],
  required_fields: [...COMMON_REQUIRED_FIELDS, 'source.adapter_version'],
  optional_fields: [...COMMON_OPTIONAL_FIELDS, 'metadata.connection_id', 'correlation.turn_id', 'correlation.item_id', 'correlation.tool_call_id', 'payload.native_turn_status', 'payload.native_turn_status_state'],
  lifecycle_semantics: {
    TURN_COMPLETED: 'Only native status completed maps to TURN_COMPLETED / COMPLETED.',
    TURN_INTERRUPTED: 'Only native status interrupted maps to TURN_INTERRUPTED / INTERRUPTED.',
    TURN_FAILED: 'Only native status failed maps to TURN_FAILED / FAILED.',
    TURN_STATUS_UNKNOWN: 'Missing, unsupported, malformed, or unrecognized terminal status is retained as a status-neutral observation; it is not a confirmed failure.'
  },
  identity_namespaces: { thread: 'session + connection_id + native_session_id', turn: 'thread + correlation.turn_id', operation: 'item_id preferred; tool_call_id remains separately tagged' },
  ordering_guarantees: { collection: 'sequence_number is AgenZer append order only', native_sequence: false, occurred_at: 'optional source timestamp; not a total order' },
  capture_capabilities: { modes: ['metadata', 'detailed'], redacted: true, truncated: true, gap_event: 'MONITORING_DEGRADED' },
  known_limitations: ['research candidate contract; production mapper remains adapter 0.1.0', 'downstream bridge does not yet handle TURN_STATUS_UNKNOWN', 'connection_id is optional at schema level', 'no independent resource/effect verification', 'no native sequence field'],
  predicate_semantics: {
    EventObserved: 'AgenZer stored this normalized App Server record.', ToolStarted: 'Source reported a command_execution item start.',
    ToolCompletionReported: 'Source reported a command_execution item completion; not success.', ToolFailureReported: 'Source reported a command_execution item failure.',
    ContentRedacted: 'Capture pipeline marked some detailed content redacted.', ContentTruncated: 'Capture pipeline marked some detailed content truncated.'
  },
  synthetic_closure_predicates: ['ToolStarted']
};

const LIFECYCLE_V11 = {
  contract_id: 'agenzer.lifecycle/common-event-0.2.0/adapter-1.0.0/contract-1.1.0', version: '1.1.0',
  source_type: 'agenzer.lifecycle', adapter_version: '1.0.0', schema_versions: ['0.2.0'],
  supported_events: ['MONITOR_HEARTBEAT'],
  required_fields: [...COMMON_REQUIRED_FIELDS, 'source.adapter_version'],
  optional_fields: [...COMMON_OPTIONAL_FIELDS, 'payload.monitor_pid'],
  lifecycle_semantics: { MONITOR_HEARTBEAT: 'A lifecycle producer emitted a heartbeat record at this observed collection sequence. It is point-in-time evidence only; it does not prove subsequent liveness, session completeness, absence of gaps, producer authenticity, or approval-channel completeness.' },
  identity_namespaces: { session: 'AgenZer session UUID', thread: 'not supplied by lifecycle source', operation: 'not supplied' },
  ordering_guarantees: { collection: 'sequence_number is AgenZer append order only', native_sequence: false, timestamp: 'observed_at is collector observation time; no completeness guarantee' },
  capture_capabilities: { modes: ['metadata', 'detailed'] },
  known_limitations: ['heartbeat is not a durable gap detector', 'heartbeat does not establish producer authenticity or approval coverage', 'no tool operation or approval facts'],
  predicate_semantics: { EventObserved: 'AgenZer stored this lifecycle heartbeat record.', ContentRedacted: 'Capture pipeline marked detailed content redacted.', ContentTruncated: 'Capture pipeline marked detailed content truncated.' },
  synthetic_closure_predicates: []
};

const CONTRACTS_V2 = deepFreeze([...CONTRACTS, APP_SERVER_V2, LIFECYCLE_V11]);
const REGISTRY_V2 = deepFreeze({ schema_version: 'source-contract-registry.v2', contracts: CONTRACTS_V2 });
const APP_SERVER_V3 = {
  contract_id: 'codex_app_server/common-event-0.2.0/adapter-0.2.0/contract-1.0.0', version: '1.0.0',
  source_type: 'codex_app_server', adapter_version: '0.2.0', schema_versions: ['0.2.0'],
  supported_events: ['USER_PROMPT', 'NATIVE_SESSION_STARTED', 'TURN_STARTED', 'TURN_COMPLETED', 'TURN_INTERRUPTED', 'TURN_FAILED', 'TURN_STATUS_UNKNOWN', 'TOOL_STARTED', 'TOOL_COMPLETED', 'TOOL_FAILED', 'AGENT_RESPONSE', 'ITEM_EVENT', 'APPROVAL_REQUESTED', 'APPROVAL_RESPONSE'],
  required_fields: [...COMMON_REQUIRED_FIELDS, 'source.adapter_version'],
  optional_fields: [...COMMON_OPTIONAL_FIELDS, 'metadata.connection_id', 'correlation.turn_id', 'correlation.item_id', 'correlation.tool_call_id', 'payload.native_turn_status', 'payload.native_turn_status_state', 'payload.native_turn_status_type'],
  lifecycle_semantics: {
    TURN_COMPLETED: 'Native terminal status completed, execution_status COMPLETED, and payload native_turn_status completed with state KNOWN.',
    TURN_INTERRUPTED: 'Native terminal status interrupted maps to TURN_INTERRUPTED / CANCELLED because CANCELLED is the Common Event 0.2.0 execution_status enum value; payload native_turn_status remains interrupted with state KNOWN.',
    TURN_FAILED: 'Native terminal status failed, execution_status FAILED, and payload native_turn_status failed with state KNOWN.',
    TURN_STATUS_UNKNOWN: 'Missing, malformed, non-string, unsupported, or unrecognized terminal status is retained as a status-neutral observation with execution_status UNKNOWN; it is never a confirmed success or failure.'
  },
  identity_namespaces: { thread: 'session + connection_id + native_session_id', turn: 'thread + correlation.turn_id', operation: 'item_id preferred; tool_call_id remains separately tagged' },
  ordering_guarantees: { collection: 'sequence_number is AgenZer append order only', native_sequence: false, occurred_at: 'optional source timestamp; not a total order' },
  capture_capabilities: { modes: ['metadata', 'detailed'], redacted: true, truncated: true, gap_event: 'MONITORING_DEGRADED' },
  known_limitations: ['connection_id is optional at schema level', 'protocol schema is not pinned to a Codex binary version', 'no independent resource/effect verification', 'no native sequence field'],
  predicate_semantics: {
    EventObserved: 'AgenZer stored this normalized App Server record.', ToolStarted: 'Source reported a command_execution item start.',
    ToolCompletionReported: 'Source reported a command_execution item completion; not success.', ToolFailureReported: 'Source reported a command_execution item failure.',
    ContentRedacted: 'Capture pipeline marked some detailed content redacted.', ContentTruncated: 'Capture pipeline marked some detailed content truncated.'
  },
  synthetic_closure_predicates: ['ToolStarted']
};
const CONTRACTS_V3 = deepFreeze([...CONTRACTS, APP_SERVER_V3, LIFECYCLE_V11]);
const REGISTRY_V3 = deepFreeze({ schema_version: 'source-contract-registry.v3', contracts: CONTRACTS_V3 });
const APP_SERVER_V4 = {
  ...APP_SERVER_V3,
  contract_id: 'codex_app_server/common-event-0.2.0/adapter-0.3.0/contract-1.0.0',
  adapter_version: '0.3.0',
  optional_fields: [...APP_SERVER_V3.optional_fields, 'payload.native_turn_message_state'],
  lifecycle_semantics: {
    ...APP_SERVER_V3.lifecycle_semantics,
    TURN_STATUS_UNKNOWN: 'Missing, unsupported, unrecognized, or structurally malformed terminal notifications are retained as status-neutral observations with execution_status UNKNOWN. A terminal notification missing required threadId, turn.id, turn.items, or string status is not interpreted as success or failure.'
  },
  known_limitations: [...APP_SERVER_V3.known_limitations.filter(item => item !== 'protocol schema is not pinned to a Codex binary version'), 'protocol conformance is pinned only to the locally generated 0.177.3 and 0.177.4 schemas in the Phase 2.0 research lock', 'native sequence continuity remains unavailable']
};
const CONTRACTS_V4 = deepFreeze([...CONTRACTS, APP_SERVER_V4, LIFECYCLE_V11]);
const REGISTRY_V4 = deepFreeze({ schema_version: 'source-contract-registry.v4', contracts: CONTRACTS_V4 });
const REGISTRIES = new Map([[REGISTRY.schema_version, REGISTRY], [REGISTRY_V2.schema_version, REGISTRY_V2], [REGISTRY_V3.schema_version, REGISTRY_V3], [REGISTRY_V4.schema_version, REGISTRY_V4]]);
const ACTIVE_REGISTRY_VERSION = REGISTRY_V4.schema_version;
const CONTRACT_BY_ID = new Map([...CONTRACTS, ...CONTRACTS_V2, ...CONTRACTS_V3, ...CONTRACTS_V4].map(contract => [contract.contract_id, contract]));

function getRegistry(version = ACTIVE_REGISTRY_VERSION) { return REGISTRIES.get(version) || null; }
function getContracts(version = ACTIVE_REGISTRY_VERSION) { return getRegistry(version)?.contracts || []; }
function getRegistryDigest(version = ACTIVE_REGISTRY_VERSION) {
  const registry = getRegistry(version);
  if (!registry) return null;
  return require('../canonical').digest(registry);
}

function resolveSourceContract(event, registryVersion = ACTIVE_REGISTRY_VERSION) {
  const registry = getRegistry(registryVersion);
  if (!registry) return { supported: false, status: 'UNSUPPORTED', code: 'REGISTRY_VERSION_UNSUPPORTED', reason: 'source contract registry version is not registered' };
  const candidates = registry.contracts.filter(item => item.source_type === event.source.type);
  if (!candidates.length) return { supported: false, status: 'UNSUPPORTED', code: 'SOURCE_UNSUPPORTED', reason: 'source type is not allowlisted' };
  const versionMatches = candidates.filter(item => item.schema_versions.includes(event.schema_version) && event.source.adapter_version === item.adapter_version);
  if (!versionMatches.length) return { supported: false, status: 'UNSUPPORTED', code: 'SOURCE_VERSION_UNSUPPORTED', reason: 'schema or source adapter version has no exact registered contract' };
  const contract = versionMatches.find(item => item.supported_events.includes(event.event_type));
  if (!contract) return { supported: false, status: 'UNSUPPORTED', code: 'EVENT_TYPE_UNSUPPORTED', reason: 'event type is not in this source contract', contract: versionMatches[0] };
  if (contract.source_type === 'agenzer.synthetic_fixture' && event.observation_status !== 'MOCK') {
    return { supported: false, status: 'UNSUPPORTED', code: 'SYNTHETIC_SOURCE_REQUIRES_MOCK', reason: 'fixture source event must be explicitly marked MOCK', contract };
  }
  return { supported: true, status: 'SUPPORTED', contract };
}

function evaluatorContract(contract, closedWorldPredicates = []) {
  const predicates = Object.keys(contract.predicate_semantics);
  const closed = closedWorldPredicates.filter(name => contract.synthetic_closure_predicates.includes(name));
  return {
    contract_id: contract.contract_id, version: contract.version, source_type: contract.source_type,
    adapter_version: contract.adapter_version,
    predicate_semantics: Object.fromEntries(predicates.map(name => [name, contract.predicate_semantics[name]])),
    closed_world_predicates: [...new Set(closed)].sort()
  };
}

function getContractById(id) { return CONTRACT_BY_ID.get(id) || null; }

module.exports = { REGISTRY, CONTRACTS, REGISTRY_V2, CONTRACTS_V2, REGISTRY_V3, CONTRACTS_V3, REGISTRY_V4, CONTRACTS_V4, ACTIVE_REGISTRY_VERSION, getRegistry, getContracts, getRegistryDigest, resolveSourceContract, evaluatorContract, getContractById };
