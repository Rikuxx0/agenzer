'use strict';

const crypto = require('node:crypto');
const { stableStringify, digest } = require('../canonical');
const { TRUST_LIMITS } = require('../phase-1.6/trust-assessment');
const { createTrustAwareOutput } = require('../phase-1.6/trust-replay');
const { getContractById } = require('../phase-1.5/source-contracts');

const PROJECTION_VERSION = 'bounded-trust-projection.v1';
const EVIDENCE_REGISTRY_VERSION = 'canonical-evidence-registry.v1';
const DEFAULT_PROJECTION_LIMITS = Object.freeze({
  maxBytes: TRUST_LIMITS.maxOutputBytes,
  maxNodes: 300000,
  maxReferences: 1000000,
  maxDepth: 32,
  maxUnresolvedReferences: TRUST_LIMITS.maxEvidenceRefs,
  maxEvidenceRecords: TRUST_LIMITS.maxEvidenceRefs
});

function boundedLimit(value, fallback, label) {
  if (value === undefined || value === null) return fallback;
  if (!Number.isSafeInteger(value) || value < 1) throw Object.assign(new TypeError(`${label} must be a positive safe integer`), { code: 'PROJECTION_LIMIT_INVALID' });
  return Math.min(value, fallback);
}

function jsonPrimitive(value) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  return undefined;
}

function buildObjectGraph(root, limits = {}) {
  const maxNodes = boundedLimit(limits.maxNodes, DEFAULT_PROJECTION_LIMITS.maxNodes, 'maxNodes');
  const maxReferences = boundedLimit(limits.maxReferences, DEFAULT_PROJECTION_LIMITS.maxReferences, 'maxReferences');
  const maxDepth = boundedLimit(limits.maxDepth, DEFAULT_PROJECTION_LIMITS.maxDepth, 'maxDepth');
  const shapes = [];
  const shapeIds = new Map();
  const nodes = new Map();
  const objectRefs = new WeakMap();
  const active = new WeakSet();
  let references = 0;
  let nodeJsonBytes = 0;
  let shapeJsonBytes = 0;

  function shapeId(keys) {
    const encoded = stableStringify(keys);
    let id = shapeIds.get(encoded);
    if (id) return id;
    id = 'sh-' + digest(keys).slice(0, 32);
    const shape = { shape_id: id, keys };
    shapeIds.set(encoded, id);
    shapes.push(shape);
    shapeJsonBytes += Buffer.byteLength(JSON.stringify(shape)) + (shapes.length > 1 ? 1 : 0);
    if (limits.maxBytes && nodeJsonBytes + shapeJsonBytes > limits.maxBytes) throw Object.assign(new Error('projection registry byte budget reached'), { code: 'PROJECTION_REGISTRY_BYTE_LIMIT' });
    return id;
  }

  function intern(value, depth) {
    const primitive = jsonPrimitive(value);
    if (primitive !== undefined || value === null) return primitive;
    if (depth > maxDepth) throw Object.assign(new Error('projection nesting limit reached'), { code: 'PROJECTION_DEPTH_LIMIT' });
    if (typeof value !== 'object') return null;
    if (active.has(value)) throw Object.assign(new Error('cyclic result cannot be projected'), { code: 'PROJECTION_CYCLE' });
    references++;
    if (references > maxReferences) throw Object.assign(new Error('projection reference limit reached'), { code: 'PROJECTION_REFERENCE_LIMIT' });
    const array = Array.isArray(value);
    const keys = array ? null : Object.keys(value).filter(key => value[key] !== undefined).sort();
    const shape = array ? null : shapeId(keys);
    active.add(value);
    const values = array
      ? value.map(item => item === undefined ? null : intern(item, depth + 1))
      : keys.map(key => intern(value[key], depth + 1));
    active.delete(value);
    const content = array ? { kind: 'array', values } : { kind: 'object', shape_id: shape, values };
    const id = 'obj-' + digest(content);
    const existing = nodes.get(id);
    if (existing) {
      if (stableStringify(existing.content) !== stableStringify(content)) throw Object.assign(new Error('projection digest collision'), { code: 'PROJECTION_HASH_COLLISION' });
    } else {
      if (nodes.size >= maxNodes) throw Object.assign(new Error('projection registry node limit reached'), { code: 'PROJECTION_NODE_LIMIT' });
      const node = { object_id: id, ...content };
      nodes.set(id, { content, node });
      nodeJsonBytes += Buffer.byteLength(JSON.stringify(node)) + (nodes.size > 1 ? 1 : 0);
      if (limits.maxBytes && nodeJsonBytes + shapeJsonBytes > limits.maxBytes) throw Object.assign(new Error('projection registry byte budget reached'), { code: 'PROJECTION_REGISTRY_BYTE_LIMIT' });
    }
    objectRefs.set(value, id);
    return { ref: id };
  }

  const rootRef = intern(root, 0);
  return {
    root: rootRef,
    nodes: [...nodes.values()].map(item => item.node),
    shapes,
    objectRefs,
    references,
    estimatedRegistryBytes: nodeJsonBytes + shapeJsonBytes
  };
}

function buildEvidenceRegistry(output, graph, maxUnresolvedReferences = DEFAULT_PROJECTION_LIMITS.maxUnresolvedReferences, maxEvidenceRecords = DEFAULT_PROJECTION_LIMITS.maxEvidenceRecords) {
  const assessmentRows = output.trust_assessment?.event_assessments || [];
  const trustByEvent = new Map();
  for (const row of assessmentRows) {
    if (!trustByEvent.has(row.event_id)) trustByEvent.set(row.event_id, []);
    trustByEvent.get(row.event_id).push(row);
  }
  const factByEvent = new Map();
  const factByEventContract = new Map();
  for (const fact of output.runtime_facts || []) for (const eventId of fact.provenance?.event_ids || []) {
    if (!factByEvent.has(eventId)) factByEvent.set(eventId, []);
    factByEvent.get(eventId).push(fact);
    const contractKey = `${eventId}\0${fact.provenance?.source_type || ''}\0${fact.provenance?.source_contract_id || ''}`;
    let group = factByEventContract.get(contractKey);
    if (!group) { group = { facts: [], sessions: new Set() }; factByEventContract.set(contractKey, group); }
    group.facts.push(fact);
    group.sessions.add(fact.scope?.session_id?.known === false ? null : fact.scope?.session_id?.value || null);
  }
  const entries = new Map();
  const eventIdentity = new Map();
  const unresolved = [];
  const allEventIds = new Set([...trustByEvent.keys(), ...factByEvent.keys()]);
  function addUnresolved(eventId, reason) {
    unresolved.push({ event_id: eventId, reason });
    if (unresolved.length > maxUnresolvedReferences) throw Object.assign(new Error('unresolved evidence reference limit reached'), { code: 'PROJECTION_UNRESOLVED_REFERENCE_LIMIT' });
  }
  function noteIdentity(identity, evidenceDigest) {
    const key = [identity.session_id, identity.source_type, identity.source_contract_id, identity.event_id].join('\0');
    const values = eventIdentity.get(key) || new Set();
    values.add(evidenceDigest || 'NO_DIGEST');
    eventIdentity.set(key, values);
  }
  function addEntry(identity, trust, facts, eventId) {
    const evidenceId = 'ev-' + digest({ schema_version: EVIDENCE_REGISTRY_VERSION, ...identity });
    let entry = entries.get(evidenceId);
    if (!entry) {
      entry = {
        evidence_id: evidenceId,
        ...identity,
        trust_assessment_refs: [],
        fact_refs: [],
        trust_state: trust ? {
          event_integrity_status: trust.event_integrity_status,
          source_authenticity_status: trust.source_authenticity_status,
          authority_status: trust.authority_status,
          freshness_status: trust.freshness_status,
          contract_semantics_status: trust.contract_semantics_status,
          synthetic_fixture_assertion_status: trust.synthetic_fixture_assertion_status
        } : null,
        authenticity: 'UNVERIFIED',
        conflicting_event_identity: false
      };
      entries.set(evidenceId, entry);
      if (entries.size > maxEvidenceRecords) throw Object.assign(new Error('evidence registry record limit reached'), { code: 'PROJECTION_EVIDENCE_REGISTRY_LIMIT' });
    }
    if (trust) {
      const ref = graph.objectRefs.get(trust);
      if (ref && !entry.trust_assessment_refs.includes(ref)) entry.trust_assessment_refs.push(ref);
    }
    for (const fact of facts) {
      const factRef = graph.objectRefs.get(fact);
      if (factRef && !entry.fact_refs.includes(factRef)) entry.fact_refs.push(factRef);
    }
    const verification = trust?.verification_evidence_refs?.find(ref => ref.event_id === eventId) || null;
    noteIdentity(identity, verification?.digest || (trust ? digest(trust) : null));
    return entry;
  }
  for (const eventId of allEventIds) {
    const trustRows = [...new Map((trustByEvent.get(eventId) || []).map(row => [digest(row), row])).values()];
    const facts = factByEvent.get(eventId) || [];
    const matchedFactGroups = new Set();
    const trustCounts = new Map();
    for (const trust of trustRows) {
      const key = `${trust.source_type || ''}\0${trust.source_contract_id || ''}`;
      trustCounts.set(key, (trustCounts.get(key) || 0) + 1);
    }
    for (const trust of trustRows) {
      const contractKey = `${eventId}\0${trust.source_type || ''}\0${trust.source_contract_id || ''}`;
      const matchingGroup = factByEventContract.get(contractKey);
      const matchingFacts = matchingGroup?.facts || [];
      const sessions = matchingGroup?.sessions || new Set();
      if (sessions.size > 1) {
        addUnresolved(eventId, 'fact_session_scope_ambiguous');
        const identity = { session_id: null, source_type: trust.source_type || null, source_contract_id: trust.source_contract_id || null, source_contract_version: trust.source_contract_version || null, event_id: eventId, content_digest: null, trust_record_digest: digest(trust) };
        addEntry(identity, trust, [], eventId);
        continue;
      }
      const trustContractKey = `${trust.source_type || ''}\0${trust.source_contract_id || ''}`;
      if ((trustCounts.get(trustContractKey) || 0) > 1) {
        addUnresolved(eventId, 'conflicting_trust_record_identity');
        const identity = { session_id: null, source_type: trust.source_type || null, source_contract_id: trust.source_contract_id || null, source_contract_version: trust.source_contract_version || null, event_id: eventId, content_digest: trust.verification_evidence_refs?.find(ref => ref.event_id === eventId)?.digest || null, trust_record_digest: digest(trust) };
        addEntry(identity, trust, [], eventId).conflicting_event_identity = true;
        continue;
      }
      const sessionId = sessions.size === 1 ? [...sessions][0] : null;
      const identity = {
        session_id: sessionId,
        source_type: trust.source_type || null,
        source_contract_id: trust.source_contract_id || null,
        source_contract_version: trust.source_contract_version || null,
        event_id: eventId,
        content_digest: trust.verification_evidence_refs?.find(ref => ref.event_id === eventId)?.digest || null,
        trust_record_digest: digest(trust)
      };
      if (facts.length && !matchingFacts.length) addUnresolved(eventId, 'fact_source_contract_mismatch');
      addEntry(identity, trust, matchingFacts, eventId);
      if (matchingFacts.length) matchedFactGroups.add(`${trust.source_type}\0${trust.source_contract_id}\0${sessionId}`);
    }
    const factGroups = new Map();
    for (const fact of facts) {
      const sessionId = fact.scope?.session_id?.known === false ? null : fact.scope?.session_id?.value || null;
      const key = `${sessionId}\0${fact.provenance?.source_type || ''}\0${fact.provenance?.source_contract_id || ''}`;
      if (!factGroups.has(key)) factGroups.set(key, { sessionId, sourceType: fact.provenance?.source_type || null, contractId: fact.provenance?.source_contract_id || null, contractVersion: fact.provenance?.source_contract_version || null, facts: [] });
      factGroups.get(key).facts.push(fact);
    }
    for (const [key, group] of factGroups) {
      if (matchedFactGroups.has(`${group.sourceType}\0${group.contractId}\0${group.sessionId}`)) continue;
      addUnresolved(eventId, trustRows.length ? 'fact_has_no_unambiguous_trust_match' : 'trust_assessment_missing');
      addEntry({ session_id: group.sessionId, source_type: group.sourceType, source_contract_id: group.contractId, source_contract_version: group.contractVersion, event_id: eventId, content_digest: null, trust_record_digest: null }, null, group.facts, eventId);
    }
  }
  for (const entry of entries.values()) {
    const identityKey = [entry.session_id, entry.source_type, entry.source_contract_id, entry.event_id].join('\0');
    entry.conflicting_event_identity = entry.conflicting_event_identity || (eventIdentity.get(identityKey)?.size || 0) > 1;
    entry.trust_assessment_refs.sort();
    entry.fact_refs.sort();
  }
  return { registry_version: EVIDENCE_REGISTRY_VERSION, entries: [...entries.values()].sort((a, b) => a.evidence_id.localeCompare(b.evidence_id)), unresolved_references: unresolved };
}

function reconstructProjection(projection, limits = {}) {
  if (!projection || projection.schema_version !== PROJECTION_VERSION || projection.projection_status !== 'COMPLETE') {
    throw Object.assign(new Error('projection is not complete'), { code: 'PROJECTION_NOT_COMPLETE' });
  }
  const maxBytes = boundedLimit(limits.maxBytes, DEFAULT_PROJECTION_LIMITS.maxBytes, 'maxBytes');
  const maxNodes = boundedLimit(limits.maxNodes, DEFAULT_PROJECTION_LIMITS.maxNodes, 'maxNodes');
  const maxReferences = boundedLimit(limits.maxReferences, DEFAULT_PROJECTION_LIMITS.maxReferences, 'maxReferences');
  const maxDepth = boundedLimit(limits.maxDepth, DEFAULT_PROJECTION_LIMITS.maxDepth, 'maxDepth');
  let projectionBytes;
  try { projectionBytes = Buffer.byteLength(JSON.stringify(projection)); }
  catch { throw Object.assign(new Error('projection is not JSON serializable'), { code: 'PROJECTION_INVALID_JSON' }); }
  if (projectionBytes > maxBytes || !Array.isArray(projection.object_registry) || projection.object_registry.length > maxNodes ||
      !Array.isArray(projection.shape_registry) || projection.shape_registry.length > maxNodes ||
      !Array.isArray(projection.evidence_registry?.entries) || projection.evidence_registry.entries.length > DEFAULT_PROJECTION_LIMITS.maxUnresolvedReferences ||
      !Number.isSafeInteger(projection.references) || projection.references < 1 || projection.references > maxReferences) {
    throw Object.assign(new Error('projection registry exceeds resolution bounds'), { code: 'PROJECTION_RESOLUTION_LIMIT' });
  }
  const nodes = new Map(projection.object_registry.map(node => [node.object_id, node]));
  const shapes = new Map(projection.shape_registry.map(shape => [shape.shape_id, shape.keys]));
  if (nodes.size !== projection.object_registry.length || shapes.size !== projection.shape_registry.length) throw Object.assign(new Error('projection registry contains duplicate identities'), { code: 'PROJECTION_REGISTRY_INVALID' });
  let definitionItems = 0;
  for (const shape of projection.shape_registry) {
    if (!shape || Object.keys(shape).sort().join(',') !== 'keys,shape_id' || !Array.isArray(shape.keys) ||
        shape.keys.some((key, index) => typeof key !== 'string' || (index > 0 && shape.keys[index - 1] >= key)) ||
        shape.shape_id !== 'sh-' + digest(shape.keys).slice(0, 32)) throw Object.assign(new Error('projection shape is invalid'), { code: 'PROJECTION_SHAPE_INVALID' });
    definitionItems += shape.keys.length;
  }
  for (const node of nodes.values()) {
    if (!node || !Array.isArray(node.values) ||
        (node.kind === 'array' && Object.keys(node).sort().join(',') !== 'kind,object_id,values') ||
        (node.kind === 'object' && Object.keys(node).sort().join(',') !== 'kind,object_id,shape_id,values')) throw Object.assign(new Error('projection node shape is invalid'), { code: 'PROJECTION_NODE_INVALID' });
    definitionItems += node.values.length;
    if (definitionItems > maxReferences) throw Object.assign(new Error('projection definitions exceed reference budget'), { code: 'PROJECTION_REFERENCE_LIMIT' });
    const content = node.kind === 'array' ? { kind: 'array', values: node.values } : { kind: 'object', shape_id: node.shape_id, values: node.values };
    if (!Array.isArray(node.values) || node.object_id !== 'obj-' + digest(content)) throw Object.assign(new Error('projection node digest is invalid'), { code: 'PROJECTION_NODE_INVALID' });
    if (node.values.some(value => value && typeof value === 'object' && (!Object.hasOwn(value, 'ref') || Object.keys(value).length !== 1 || typeof value.ref !== 'string'))) throw Object.assign(new Error('projection value token is invalid'), { code: 'PROJECTION_NODE_INVALID' });
    if (node.kind === 'object') {
      const keys = shapes.get(node.shape_id);
      if (!Array.isArray(keys) || node.shape_id !== 'sh-' + digest(keys).slice(0, 32) || keys.length !== node.values.length) throw Object.assign(new Error('projection shape is invalid'), { code: 'PROJECTION_SHAPE_INVALID' });
    } else if (node.kind !== 'array') throw Object.assign(new Error('projection node kind is invalid'), { code: 'PROJECTION_NODE_INVALID' });
  }
  const evidenceEntries = projection.evidence_registry.entries;
  const evidenceAllowed = ['authenticity','conflicting_event_identity','content_digest','event_id','evidence_id','fact_refs','session_id','source_contract_id','source_contract_version','source_type','trust_assessment_refs','trust_record_digest','trust_state'];
  let evidenceRefCount = 0;
  for (const entry of evidenceEntries) {
    if (!entry || Object.keys(entry).sort().join(',') !== evidenceAllowed.join(',') || entry.authenticity !== 'UNVERIFIED' ||
        typeof entry.event_id !== 'string' || !Array.isArray(entry.trust_assessment_refs) || !Array.isArray(entry.fact_refs) ||
        entry.event_id.length === 0 || entry.event_id.length > 256 ||
        (entry.session_id !== null && (typeof entry.session_id !== 'string' || entry.session_id.length === 0 || entry.session_id.length > 256)) ||
        typeof entry.conflicting_event_identity !== 'boolean') throw Object.assign(new Error('evidence registry entry is invalid'), { code: 'PROJECTION_EVIDENCE_INVALID' });
    const identity = { session_id: entry.session_id, source_type: entry.source_type, source_contract_id: entry.source_contract_id, source_contract_version: entry.source_contract_version, event_id: entry.event_id, content_digest: entry.content_digest, trust_record_digest: entry.trust_record_digest };
    if (entry.evidence_id !== 'ev-' + digest({ schema_version: EVIDENCE_REGISTRY_VERSION, ...identity })) throw Object.assign(new Error('evidence registry identity digest is invalid'), { code: 'PROJECTION_EVIDENCE_INVALID' });
    if (entry.source_contract_id !== null) {
      const contract = getContractById(entry.source_contract_id);
      if (!contract || contract.source_type !== entry.source_type || contract.version !== entry.source_contract_version) throw Object.assign(new Error('evidence source contract is unresolved'), { code: 'PROJECTION_EVIDENCE_INVALID' });
    }
    for (const refs of [entry.trust_assessment_refs, entry.fact_refs]) {
      if (new Set(refs).size !== refs.length || refs.some((id, index) => typeof id !== 'string' || (index > 0 && refs[index - 1] >= id))) throw Object.assign(new Error('evidence reference list is invalid'), { code: 'PROJECTION_EVIDENCE_INVALID' });
      for (const id of refs) if (!nodes.has(id)) throw Object.assign(new Error('evidence registry reference is missing'), { code: 'PROJECTION_REFERENCE_MISSING' });
      evidenceRefCount += refs.length;
      if (evidenceRefCount > maxReferences) throw Object.assign(new Error('evidence reference budget reached'), { code: 'PROJECTION_REFERENCE_LIMIT' });
    }
  }
  const resolved = new Map();
  const active = new Set();
  let visits = 0;
  function visit(value, depth) {
    if (depth > maxDepth) throw Object.assign(new Error('projection resolution depth limit reached'), { code: 'PROJECTION_DEPTH_LIMIT' });
    if (Array.isArray(value)) return value.map(item => visit(item, depth + 1));
    if (!value || typeof value !== 'object') return value;
    if (Object.keys(value).length === 1 && typeof value.ref === 'string') return resolveNode(value.ref, depth + 1);
    const result = {};
    for (const [key, child] of Object.entries(value)) result[key] = visit(child, depth + 1);
    return result;
  }
  function resolveNode(id, depth) {
    visits++;
    if (visits > maxReferences) throw Object.assign(new Error('projection resolution reference limit reached'), { code: 'PROJECTION_REFERENCE_LIMIT' });
    if (resolved.has(id)) return resolved.get(id);
    if (active.has(id)) throw Object.assign(new Error('projection reference cycle'), { code: 'PROJECTION_REFERENCE_CYCLE' });
    const node = nodes.get(id);
    if (!node) throw Object.assign(new Error('projection reference is missing'), { code: 'PROJECTION_REFERENCE_MISSING' });
    active.add(id);
    let result;
    if (node.kind === 'array' && Array.isArray(node.values)) result = node.values.map(value => visit(value, depth + 1));
    else if (node.kind === 'object' && Array.isArray(node.values) && Array.isArray(shapes.get(node.shape_id)) && shapes.get(node.shape_id).length === node.values.length) {
      const keys = shapes.get(node.shape_id);
      result = {};
      for (let i = 0; i < keys.length; i++) result[keys[i]] = visit(node.values[i], depth + 1);
    } else throw Object.assign(new Error('projection node shape is invalid'), { code: 'PROJECTION_NODE_INVALID' });
    active.delete(id);
    resolved.set(id, result);
    return result;
  }
  if (!projection.root || Object.keys(projection.root).length !== 1 || typeof projection.root.ref !== 'string') throw Object.assign(new Error('projection root reference is invalid'), { code: 'PROJECTION_REFERENCE_MISSING' });
  const reconstructed = resolveNode(projection.root.ref, 0);
  const trustRows = reconstructed.trust_assessment?.event_assessments || [];
  const facts = reconstructed.runtime_facts || [];
  const trustByRef = new Map(projection.object_registry.map(node => [node.object_id, resolved.get(node.object_id)]));
  for (const entry of evidenceEntries) {
    const trustTargets = entry.trust_assessment_refs.map(id => trustByRef.get(id));
    const factTargets = entry.fact_refs.map(id => trustByRef.get(id));
    if (trustTargets.some(row => !trustRows.includes(row) || row.event_id !== entry.event_id || row.source_type !== entry.source_type || row.source_contract_id !== entry.source_contract_id || row.source_contract_version !== entry.source_contract_version)) throw Object.assign(new Error('trust evidence reference identity mismatch'), { code: 'PROJECTION_EVIDENCE_INVALID' });
    if (factTargets.some(fact => !facts.includes(fact) || !(fact.provenance?.event_ids || []).includes(entry.event_id) || fact.provenance?.source_type !== entry.source_type || fact.provenance?.source_contract_id !== entry.source_contract_id || fact.provenance?.source_contract_version !== entry.source_contract_version || (fact.scope?.session_id?.known === false ? null : fact.scope?.session_id?.value || null) !== entry.session_id)) throw Object.assign(new Error('fact evidence reference identity mismatch'), { code: 'PROJECTION_EVIDENCE_INVALID' });
    if (trustTargets.length) {
      if (entry.trust_record_digest !== digest(trustTargets[0])) throw Object.assign(new Error('trust evidence digest mismatch'), { code: 'PROJECTION_EVIDENCE_INVALID' });
      const verification = trustTargets[0].verification_evidence_refs?.find(ref => ref.event_id === entry.event_id) || null;
      if ((verification?.digest || null) !== entry.content_digest) throw Object.assign(new Error('source event digest mismatch'), { code: 'PROJECTION_EVIDENCE_INVALID' });
      const expectedTrustState = {
        event_integrity_status: trustTargets[0].event_integrity_status,
        source_authenticity_status: trustTargets[0].source_authenticity_status,
        authority_status: trustTargets[0].authority_status,
        freshness_status: trustTargets[0].freshness_status,
        contract_semantics_status: trustTargets[0].contract_semantics_status,
        synthetic_fixture_assertion_status: trustTargets[0].synthetic_fixture_assertion_status
      };
      if (stableStringify(entry.trust_state) !== stableStringify(expectedTrustState)) throw Object.assign(new Error('trust state summary mismatch'), { code: 'PROJECTION_EVIDENCE_INVALID' });
    } else if (entry.trust_record_digest !== null || entry.trust_state !== null) throw Object.assign(new Error('missing trust row has trust metadata'), { code: 'PROJECTION_EVIDENCE_INVALID' });
  }
  return reconstructed;
}

function truthSummaries(output, reason) {
  return (output.analysis_results || []).map(result => ({
    analysis_id: result.analysis_id || null,
    behavior_id: result.behavior_id || null,
    internal_truth: result.truth_value || 'UNKNOWN',
    internal_evaluation_status: result.evaluation_status || 'NOT_EVALUATED',
    reportable_truth: 'UNKNOWN',
    reportable_evaluation_status: 'LIMIT_REACHED',
    projection_status: 'INCOMPLETE',
    evidence_complete: false,
    unresolved_conditions: [...new Set([...(result.unresolved_conditions || []), reason])].sort()
  }));
}

function stabilizeSerializedByteMetric(value) {
  value.resource_usage.serialized_bytes = 0;
  for (let attempt = 0; attempt < 16; attempt++) {
    const encoded = JSON.stringify(value);
    const bytes = Buffer.byteLength(encoded);
    if (value.resource_usage.serialized_bytes === bytes) return { encoded, bytes };
    value.resource_usage.serialized_bytes = bytes;
  }
  throw Object.assign(new Error('projection byte count did not reach a stable encoding'), { code: 'PROJECTION_SERIALIZATION_UNSTABLE' });
}

function projectTrustAwareReplay(fixture, options = {}) {
  const requested = options.projectionLimits || {};
  const maxBytes = boundedLimit(requested.maxBytes, DEFAULT_PROJECTION_LIMITS.maxBytes, 'maxBytes');
  const limits = {
    maxBytes,
    maxNodes: boundedLimit(requested.maxNodes, DEFAULT_PROJECTION_LIMITS.maxNodes, 'maxNodes'),
    maxReferences: boundedLimit(requested.maxReferences, DEFAULT_PROJECTION_LIMITS.maxReferences, 'maxReferences'),
    maxDepth: boundedLimit(requested.maxDepth, DEFAULT_PROJECTION_LIMITS.maxDepth, 'maxDepth'),
    maxUnresolvedReferences: boundedLimit(requested.maxUnresolvedReferences, DEFAULT_PROJECTION_LIMITS.maxUnresolvedReferences, 'maxUnresolvedReferences'),
    maxEvidenceRecords: boundedLimit(requested.maxEvidenceRecords, DEFAULT_PROJECTION_LIMITS.maxEvidenceRecords, 'maxEvidenceRecords')
  };
  const prepared = createTrustAwareOutput(fixture, options);
  const output = prepared.output;
  output.timings_ms.end_to_end_trust_aware = Number((require('node:perf_hooks').performance.now() - prepared.endToEndStart).toFixed(4));
  const base = {
    schema_version: PROJECTION_VERSION,
    projection_version: PROJECTION_VERSION,
    evidence_registry_version: EVIDENCE_REGISTRY_VERSION,
    projection_status: 'COMPLETE',
    serialization: 'JSON object-value DAG; exact JSON reconstruction required before consumer use',
    max_output_bytes: maxBytes,
      limits: { max_nodes: limits.maxNodes, max_references: limits.maxReferences, max_depth: limits.maxDepth, max_unresolved_references: limits.maxUnresolvedReferences, max_evidence_records: limits.maxEvidenceRecords }
  };
  try {
    const graph = buildObjectGraph(output, limits);
    const evidenceRegistry = buildEvidenceRegistry(output, graph, limits.maxUnresolvedReferences, limits.maxEvidenceRecords);
    const evidenceIdentityConflict = evidenceRegistry.entries.some(entry => entry.conflicting_event_identity);
    const projection = {
      ...base,
      root: graph.root,
      object_registry: graph.nodes,
      shape_registry: graph.shapes,
      evidence_registry: evidenceRegistry,
      references: graph.references,
      resource_usage: { object_nodes: graph.nodes.length, object_references: graph.references, evidence_records: evidenceRegistry.entries.length, unresolved_evidence_references: evidenceRegistry.unresolved_references.length },
      completeness: {
        rule_evaluation_complete: (output.analysis_results || []).every(result => ['EVALUATED', 'CONFLICT'].includes(result.evaluation_status)),
        evidence_resolution_complete: !evidenceIdentityConflict && evidenceRegistry.unresolved_references.length === 0 && evidenceRegistry.entries.every(entry => entry.trust_assessment_refs.length > 0),
        evidence_identity_conflict: evidenceIdentityConflict,
        synthetic_trust_assessment_complete: output.trust_assessment?.manifest_status === 'SYNTHETIC_ASSUMED',
        production_source_authenticity_verified: false,
        production_coverage_verified: false,
        result_projection_complete: true,
        result_delivery_complete: 'NOT_EXECUTED_BY_PROJECTION_BUILDER'
      }
    };
    if (projection.completeness.rule_evaluation_complete === false || projection.completeness.evidence_resolution_complete === false) {
      const reason = evidenceIdentityConflict ? 'EVIDENCE_IDENTITY_CONFLICT' : projection.completeness.rule_evaluation_complete ? 'EVIDENCE_RESOLUTION_INCOMPLETE' : 'RULE_EVALUATION_INCOMPLETE';
      const incomplete = {
        ...base,
        projection_status: 'INCOMPLETE',
        analysis_results: truthSummaries(output, reason).map(result => ({ ...result, reportable_evaluation_status: result.internal_evaluation_status === 'CONFLICT' || evidenceIdentityConflict ? 'CONFLICT' : 'PARTIAL' })),
        completeness: { ...projection.completeness, result_projection_complete: false, result_delivery_complete: false },
        resource_usage: { max_output_bytes: maxBytes, internal_registry_nodes: graph.nodes.length, internal_references: graph.references, unresolved_evidence_references: evidenceRegistry.unresolved_references.length }
      };
      const encodedIncomplete = stabilizeSerializedByteMetric(incomplete);
      if (encodedIncomplete.bytes > maxBytes) throw Object.assign(new Error('incomplete projection summary exceeds output budget'), { code: 'PROJECTION_FAILURE_SUMMARY_LIMIT' });
      return { status: 'INCOMPLETE', projection: incomplete, output_bytes: encodedIncomplete.bytes, output: null };
    }
    projection.resource_usage.raw_materialized_bytes = Buffer.byteLength(JSON.stringify(output));
    projection.resource_usage.serialized_bytes = 0;
    projection.resource_usage.duplication_reduction_ratio_basis = 'ratio uses JSON byte length with serialized_bytes and duplication_reduction_ratio normalized to zero';
    projection.resource_usage.duplication_reduction_ratio = 0;
    const normalizedProjectionBytes = Buffer.byteLength(JSON.stringify(projection));
    projection.resource_usage.duplication_reduction_ratio = projection.resource_usage.raw_materialized_bytes
      ? Number((1 - normalizedProjectionBytes / projection.resource_usage.raw_materialized_bytes).toFixed(6)) : 0;
    const { bytes } = stabilizeSerializedByteMetric(projection);
    if (bytes > maxBytes) throw Object.assign(new Error('deduplicated trust projection exceeds serialized output budget'), { code: 'PROJECTION_OUTPUT_LIMIT' });
    return { status: projection.projection_status, projection, output_bytes: bytes, output: projection.projection_status === 'COMPLETE' ? reconstructProjection(projection, limits) : null };
  } catch (error) {
    const reason = error.code || 'PROJECTION_ERROR';
    const limited = {
      ...base,
      projection_status: 'LIMIT_REACHED',
      analysis_results: truthSummaries(output, reason),
      unresolved_references: [{ kind: 'projection', reason }],
      completeness: {
        rule_evaluation_complete: (output.analysis_results || []).every(result => ['EVALUATED', 'CONFLICT'].includes(result.evaluation_status)),
        evidence_resolution_complete: false,
        synthetic_trust_assessment_complete: output.trust_assessment?.manifest_status === 'SYNTHETIC_ASSUMED',
        production_source_authenticity_verified: false,
        production_coverage_verified: false,
        result_projection_complete: false,
        result_delivery_complete: false
      },
      resource_usage: { max_output_bytes: maxBytes, raw_materialized_bytes: Buffer.byteLength(JSON.stringify(output)), projection_error: reason }
    };
    const encoded = stabilizeSerializedByteMetric(limited);
    if (encoded.bytes > maxBytes) throw Object.assign(new Error('bounded projection failure summary exceeds output budget'), { code: 'PROJECTION_FAILURE_SUMMARY_LIMIT' });
    return { status: 'LIMIT_REACHED', projection: limited, output_bytes: encoded.bytes, output: null };
  }
}

module.exports = {
  PROJECTION_VERSION, EVIDENCE_REGISTRY_VERSION, DEFAULT_PROJECTION_LIMITS,
  buildObjectGraph, buildEvidenceRegistry, reconstructProjection, projectTrustAwareReplay
};
