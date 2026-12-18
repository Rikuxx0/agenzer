'use strict';

const crypto = require('node:crypto');
const { digest } = require('../canonical');

const COMPACT_PROJECTION_VERSION = 'compact-trust-projection.v1';
const DEFAULT_LIMITS = Object.freeze({
  maxOutputBytes: 8 * 1024 * 1024,
  maxInputBytes: 8 * 1024 * 1024,
  maxNodes: 300000,
  maxReferences: 1000000,
  maxDepth: 32,
  maxDictionaryEntries: 50000,
  maxUniqueStringValues: 200000,
  maxDecodedBytes: 8 * 1024 * 1024
});
const STRING_TYPES = new Set(['EventId','SessionId','ConnectionId','ThreadId','TurnId','OperationId','OperationKey','ToolClass','ApprovalRequestId','ApprovalDecision','PolicyId','PolicyVersion','ApprovalChannel','ActorId','String']);

function cap(value, name) {
  const maximum = DEFAULT_LIMITS[name];
  if (value === undefined || value === null) return maximum;
  if (!Number.isSafeInteger(value) || value < 1) throw Object.assign(new TypeError(`${name} must be a positive safe integer`), { code: 'P22_LIMIT_INVALID' });
  return Math.min(maximum, value);
}

function limitsFrom(options = {}) {
  return Object.fromEntries(Object.keys(DEFAULT_LIMITS).map(name => [name, cap(options[name], name)]));
}

function checkedEntries(value) {
  const keys = Object.keys(value);
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !Object.hasOwn(descriptor, 'value')) throw Object.assign(new TypeError('compact projection rejects accessor properties'), { code: 'P22_ACCESSOR_PROPERTY' });
    const member = descriptor.value;
    if (typeof member === 'function' || typeof member === 'symbol' || typeof member === 'bigint') throw Object.assign(new TypeError('compact projection accepts JSON values only'), { code: 'P22_NON_JSON_VALUE' });
  }
  return keys.filter(key => Object.getOwnPropertyDescriptor(value, key).value !== undefined).sort();
}

function validateTypedValue(value) {
  if (typeof value.type !== 'string' || !value.type) throw Object.assign(new TypeError('typed argument type must be a non-empty string'), { code: 'P22_TYPED_ARGUMENT_INVALID' });
  if (Object.hasOwn(value, 'known') && typeof value.known !== 'boolean') throw Object.assign(new TypeError('typed argument known flag must be boolean'), { code: 'P22_TYPED_ARGUMENT_INVALID' });
  if (value.known === true && !Object.hasOwn(value, 'value')) throw Object.assign(new TypeError('known typed argument is missing its value'), { code: 'P22_TYPED_ARGUMENT_INVALID' });
  if (value.known === false && value.value !== null && value.value !== undefined) throw Object.assign(new TypeError('unknown typed argument cannot carry a value'), { code: 'P22_TYPED_ARGUMENT_INVALID' });
  if (value.known !== false && Object.hasOwn(value, 'value')) {
    if (STRING_TYPES.has(value.type) && typeof value.value !== 'string') throw Object.assign(new TypeError('string typed argument has a non-string value'), { code: 'P22_TYPED_ARGUMENT_INVALID' });
    if (value.type === 'Count' && (!Number.isFinite(value.value) || typeof value.value !== 'number')) throw Object.assign(new TypeError('Count typed argument has a non-number value'), { code: 'P22_TYPED_ARGUMENT_INVALID' });
    if (value.type === 'Boolean' && typeof value.value !== 'boolean') throw Object.assign(new TypeError('Boolean typed argument has a non-boolean value'), { code: 'P22_TYPED_ARGUMENT_INVALID' });
  }
}

function scanInput(root, limits) {
  if (!root || typeof root !== 'object' || Array.isArray(root)) throw Object.assign(new TypeError('compact projection root must be an object'), { code: 'P22_ROOT_INVALID' });
  const active = new WeakSet();
  const stringCounts = new Map();
  const keyCounts = new Map();
  let nodes = 0, references = 0, maxDepthSeen = 0;
  function visit(value, depth) {
    references++;
    if (references > limits.maxReferences) throw Object.assign(new Error('compact projection reference limit reached'), { code: 'P22_REFERENCE_LIMIT' });
    if (depth > limits.maxDepth) throw Object.assign(new Error('compact projection depth limit reached'), { code: 'P22_DEPTH_LIMIT' });
    maxDepthSeen = Math.max(maxDepthSeen, depth);
    if (value === null || typeof value === 'boolean' || typeof value === 'number') return;
    if (typeof value === 'string') {
      stringCounts.set(value, (stringCounts.get(value) || 0) + 1);
      if (stringCounts.size > limits.maxUniqueStringValues) throw Object.assign(new Error('compact projection string cardinality limit reached'), { code: 'P22_DICTIONARY_LIMIT' });
      return;
    }
    if (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) throw Object.assign(new TypeError('compact projection rejects non-plain objects'), { code: 'P22_NON_JSON_OBJECT' });
    nodes++;
    if (nodes > limits.maxNodes) throw Object.assign(new Error('compact projection container node limit reached'), { code: 'P22_NODE_LIMIT' });
    if (active.has(value)) throw Object.assign(new TypeError('compact projection rejects cycles'), { code: 'P22_CYCLE' });
    active.add(value);
    if (Array.isArray(value)) {
      for (const item of value) visit(item === undefined ? null : item, depth + 1);
    } else {
      if (typeof value.type === 'string' && (Object.hasOwn(value, 'known') || Object.hasOwn(value, 'value'))) validateTypedValue(value);
      for (const key of checkedEntries(value)) {
        keyCounts.set(key, (keyCounts.get(key) || 0) + 1);
        if (keyCounts.size > limits.maxDictionaryEntries * 4) throw Object.assign(new Error('compact projection property cardinality limit reached'), { code: 'P22_DICTIONARY_LIMIT' });
        visit(value[key], depth + 1);
      }
    }
    active.delete(value);
  }
  visit(root, 0);

  const keyDictionary = [...keyCounts.entries()]
    .filter(([, count]) => count > 1)
    .map(([key]) => key)
    .sort();
  if (keyDictionary.length > limits.maxDictionaryEntries) throw Object.assign(new Error('compact projection key dictionary limit reached'), { code: 'P22_DICTIONARY_LIMIT' });
  const keyIndices = new Map(keyDictionary.map((key, index) => [key, index]));

  let stringDictionary = [...stringCounts.entries()].filter(([, count]) => count > 1).map(([value]) => value).sort();
  let stringIndices = new Map(stringDictionary.map((value, index) => [value, index]));
  // Only intern a repeated value when its JSON representation costs more than
  // one dictionary entry plus all compact references. Index lengths are
  // recalculated until the selected, sorted dictionary reaches a fixed point.
  for (let pass = 0; pass < 3; pass++) {
    const selected = [];
    const candidates = [...stringCounts.entries()].filter(([, count]) => count > 1).map(([value]) => value).sort();
    for (const value of candidates) {
      const index = selected.length;
      const count = stringCounts.get(value);
      const inline = Buffer.byteLength(JSON.stringify(value));
      const ref = Buffer.byteLength(JSON.stringify(['S', index]));
      const dictionaryEntry = inline + (index > 0 ? 1 : 0);
      if (count * inline > dictionaryEntry + count * ref) selected.push(value);
    }
    if (selected.length > limits.maxDictionaryEntries) throw Object.assign(new Error('compact projection value dictionary limit reached'), { code: 'P22_DICTIONARY_LIMIT' });
    if (selected.length === stringDictionary.length && selected.every((value, index) => value === stringDictionary[index])) break;
    stringDictionary = selected;
    stringIndices = new Map(stringDictionary.map((value, index) => [value, index]));
  }
  const prepared = {
    limits, root, keyDictionary, keyIndices, stringDictionary, stringIndices,
    keyDictionaryId: 'kd-' + digest({ version: COMPACT_PROJECTION_VERSION, entries: keyDictionary }),
    stringDictionaryId: 'sd-' + digest({ version: COMPACT_PROJECTION_VERSION, entries: stringDictionary }),
    nodes, references, maxDepthSeen
  };
  const rootHash = crypto.createHash('sha256');
  for (const chunk of encodedValue(root, prepared)) rootHash.update(chunk);
  prepared.rootDigest = rootHash.digest('hex');
  prepared.projectionId = 'cp-' + digest({ version: COMPACT_PROJECTION_VERSION, keyDictionaryId: prepared.keyDictionaryId, stringDictionaryId: prepared.stringDictionaryId, rootDigest: prepared.rootDigest, sourceSchemaVersion: root.schema_version || null, fixtureId: root.fixture_id || null });
  return prepared;
}

function completenessForRoot(root) {
  return {
    source_coverage_completeness: root.trust_boundary?.collector_coverage_verified === true ? 'VERIFIED_BY_INPUT' : 'NOT_VERIFIED',
    source_authenticity: root.trust_boundary?.runtime_source_authenticity_verified === true ? 'VERIFIED_BY_INPUT' : 'NOT_VERIFIED',
    logical_evaluation_complete: (root.analysis_results || []).every(row => ['EVALUATED', 'CONFLICT'].includes(row.evaluation_status)),
    projection_complete: true,
    evidence_provenance_preserved: true,
    delivery_complete: 'DELEGATED_TO_CALLER'
  };
}

function limitEnvelope(limits) {
  return {
    max_output_bytes: limits.maxOutputBytes,
    max_input_bytes: limits.maxInputBytes,
    max_nodes: limits.maxNodes,
    max_references: limits.maxReferences,
    max_depth: limits.maxDepth,
    max_dictionary_entries: limits.maxDictionaryEntries
  };
}

function resourceUsage(prepared) {
  return {
    nodes: prepared.nodes,
    references: prepared.references,
    maximum_depth: prepared.maxDepthSeen,
    key_dictionary_entries: prepared.keyDictionary.length,
    string_dictionary_entries: prepared.stringDictionary.length
  };
}

function* encodedValue(value, prepared, depth = 0) {
  const { limits, keyIndices, stringIndices } = prepared;
  if (depth > limits.maxDepth) throw Object.assign(new Error('compact projection depth limit reached during encoding'), { code: 'P22_DEPTH_LIMIT' });
  if (value === null || typeof value === 'boolean') { yield JSON.stringify(value); return; }
  if (typeof value === 'number') { yield Number.isFinite(value) ? JSON.stringify(value) : 'null'; return; }
  if (typeof value === 'string') {
    const index = stringIndices.get(value);
    if (index === undefined) yield JSON.stringify(value);
    else yield `["S",${index}]`;
    return;
  }
  if (Array.isArray(value)) {
    yield '["A",[';
    for (let index = 0; index < value.length; index++) {
      if (index) yield ',';
      yield* encodedValue(value[index] === undefined ? null : value[index], prepared, depth + 1);
    }
    yield ']]';
    return;
  }
  if (!value || typeof value !== 'object' || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) throw Object.assign(new TypeError('compact projection encountered a non-JSON object'), { code: 'P22_NON_JSON_OBJECT' });
  yield '["O",[';
  let first = true;
  for (const key of checkedEntries(value)) {
    if (!first) yield ',';
    first = false;
    const keyIndex = keyIndices.get(key);
    yield keyIndex === undefined ? JSON.stringify(key) : String(keyIndex);
    yield ',';
    yield* encodedValue(value[key], prepared, depth + 1);
  }
  yield ']]';
}

function envelopeStart(prepared) {
  const root = prepared.root;
  const meta = {
    schema_version: COMPACT_PROJECTION_VERSION,
    source_schema_version: typeof root.schema_version === 'string' ? root.schema_version : null,
    fixture_id: typeof root.fixture_id === 'string' ? root.fixture_id : null,
    projection_id: prepared.projectionId,
    root_digest: prepared.rootDigest,
    projection_status: 'COMPLETE',
    dictionaries: {
      keys: { dictionary_id: prepared.keyDictionaryId, entries: prepared.keyDictionary },
      strings: { dictionary_id: prepared.stringDictionaryId, entries: prepared.stringDictionary }
    },
    completeness: completenessForRoot(root),
    limits: limitEnvelope(prepared.limits),
    resource_usage: resourceUsage(prepared)
  };
  const fields = Object.entries(meta).map(([key, value]) => `${JSON.stringify(key)}:${JSON.stringify(value)}`);
  return `${fields.join(',')},"root":`;
}

function* serializedChunks(prepared) {
  yield '{';
  yield envelopeStart(prepared);
  yield* encodedValue(prepared.root, prepared);
  yield '}';
}

function countSerializedBytes(prepared) {
  let bytes = 0;
  for (const chunk of serializedChunks(prepared)) bytes += Buffer.byteLength(chunk);
  return bytes;
}

function safeSummary(root, code, limits, measurement = {}) {
  const results = Array.isArray(root?.analysis_results) ? root.analysis_results.slice(0, 1000).map(result => ({
    analysis_id: result.analysis_id || null,
    behavior_id: result.behavior_id || null,
    internal_truth: result.truth_value || 'UNKNOWN',
    reportable_truth: 'UNKNOWN',
    internal_evaluation_status: result.evaluation_status || 'NOT_EVALUATED',
    reportable_evaluation_status: 'LIMIT_REACHED',
    projection_status: 'INCOMPLETE'
  })) : [];
  return { schema_version: COMPACT_PROJECTION_VERSION, projection_status: 'LIMIT_REACHED', reason: code, estimated_candidate_bytes: Number.isSafeInteger(measurement.serializedBytes) ? measurement.serializedBytes : null, resource_usage: measurement.nodes ? { nodes: measurement.nodes, references: measurement.references, key_dictionary_entries: measurement.keyDictionary?.length, string_dictionary_entries: measurement.stringDictionary?.length } : null, analysis_results: results, completeness: { projection_complete: false, delivery_complete: false }, limits: { max_output_bytes: limits.maxOutputBytes } };
}

function prepareCompactProjection(root, options = {}) {
  const limits = limitsFrom(options);
  let prepared;
  try {
    prepared = scanInput(root, limits);
    prepared.serializedBytes = countSerializedBytes(prepared);
    if (prepared.serializedBytes > limits.maxOutputBytes) throw Object.assign(new Error('compact projection output cap reached'), { code: 'P22_OUTPUT_LIMIT', serializedBytes: prepared.serializedBytes });
    return { status: 'COMPLETE', prepared };
  } catch (error) {
    return { status: 'LIMIT_REACHED', projection: safeSummary(root, error.code || 'P22_PROJECTION_INVALID', limits, { ...(prepared || {}), serializedBytes: error.serializedBytes }), error_code: error.code || 'P22_PROJECTION_INVALID' };
  }
}

async function streamCompactProjection(root, writable, options = {}) {
  if (!writable || typeof writable.write !== 'function') throw new TypeError('a writable sink is required');
  const preparedResult = prepareCompactProjection(root, options);
  if (preparedResult.status !== 'COMPLETE') return preparedResult;
  const { prepared } = preparedResult;
  const { once } = require('node:events');
  let writtenBytes = 0;
  try {
    for (const chunk of serializedChunks(prepared)) {
      writtenBytes += Buffer.byteLength(chunk);
      if (writtenBytes > prepared.limits.maxOutputBytes) return { status: 'DELIVERY_FAILED', error_code: 'P22_OUTPUT_LIMIT_DURING_DELIVERY', output_bytes: writtenBytes };
      if (!writable.write(chunk)) await once(writable, 'drain');
    }
  } catch (error) {
    return { status: 'DELIVERY_FAILED', error_code: error.code || 'P22_STREAM_ERROR', output_bytes: 0 };
  }
  const verificationHash = crypto.createHash('sha256');
  for (const chunk of encodedValue(prepared.root, prepared)) verificationHash.update(chunk);
  if (verificationHash.digest('hex') !== prepared.rootDigest || writtenBytes !== prepared.serializedBytes) return { status: 'DELIVERY_FAILED', error_code: 'P22_INPUT_MUTATED_DURING_DELIVERY', output_bytes: writtenBytes };
  return { status: 'COMPLETE', output_bytes: prepared.serializedBytes, dictionary_entries: prepared.keyDictionary.length + prepared.stringDictionary.length, nodes: prepared.nodes, references: prepared.references, maximum_depth: prepared.maxDepthSeen };
}

function encodeCompactProjection(root, options = {}) {
  const preparedResult = prepareCompactProjection(root, options);
  if (preparedResult.status !== 'COMPLETE') return preparedResult;
  const chunks = [...serializedChunks(preparedResult.prepared)];
  const buffer = Buffer.from(chunks.join(''), 'utf8');
  if (buffer.length !== preparedResult.prepared.serializedBytes) throw Object.assign(new Error('compact projection byte count changed between passes'), { code: 'P22_SERIALIZATION_MISMATCH' });
  return { status: 'COMPLETE', projection: JSON.parse(buffer.toString('utf8')), bytes: buffer, output_bytes: buffer.length, dictionary_entries: preparedResult.prepared.keyDictionary.length + preparedResult.prepared.stringDictionary.length, nodes: preparedResult.prepared.nodes, references: preparedResult.prepared.references, maximum_depth: preparedResult.prepared.maxDepthSeen };
}

function decodeCompactProjection(input, options = {}) {
  const limits = limitsFrom(options);
  let serialized;
  if (Buffer.isBuffer(input)) serialized = input.toString('utf8');
  else if (typeof input === 'string') serialized = input;
  else throw Object.assign(new TypeError('compact projection input must be JSON text or Buffer'), { code: 'P22_INPUT_TYPE' });
  if (Buffer.byteLength(serialized) > limits.maxInputBytes) throw Object.assign(new Error('compact projection input byte cap reached'), { code: 'P22_INPUT_LIMIT' });
  let projection;
  try { projection = JSON.parse(serialized); }
  catch { throw Object.assign(new Error('compact projection is invalid JSON'), { code: 'P22_INVALID_JSON' }); }
  if (!projection || projection.schema_version !== COMPACT_PROJECTION_VERSION || projection.projection_status !== 'COMPLETE') throw Object.assign(new Error('compact projection version or status is unsupported'), { code: 'P22_VERSION_UNSUPPORTED' });
  const limitKeys = ['max_output_bytes','max_input_bytes','max_nodes','max_references','max_depth','max_dictionary_entries'].sort();
  if (!projection.limits || Object.keys(projection.limits).sort().join('\0') !== limitKeys.join('\0') ||
      Object.values(projection.limits).some(value => !Number.isSafeInteger(value) || value < 1)) {
    throw Object.assign(new Error('compact projection limits metadata is malformed'), { code: 'P22_LIMIT_METADATA_INVALID' });
  }
  const maximumDeclaredLimits = { max_output_bytes: DEFAULT_LIMITS.maxOutputBytes, max_input_bytes: DEFAULT_LIMITS.maxInputBytes, max_nodes: DEFAULT_LIMITS.maxNodes, max_references: DEFAULT_LIMITS.maxReferences, max_depth: DEFAULT_LIMITS.maxDepth, max_dictionary_entries: DEFAULT_LIMITS.maxDictionaryEntries };
  if (Object.entries(maximumDeclaredLimits).some(([key, value]) => projection.limits[key] > value)) throw Object.assign(new Error('compact projection limits exceed fixed research bounds'), { code: 'P22_LIMIT_METADATA_INVALID' });
  const declaredLimits = limitsFrom({
    maxOutputBytes: projection.limits.max_output_bytes,
    maxInputBytes: projection.limits.max_input_bytes,
    maxNodes: projection.limits.max_nodes,
    maxReferences: projection.limits.max_references,
    maxDepth: projection.limits.max_depth,
    maxDictionaryEntries: projection.limits.max_dictionary_entries
  });
  if (!projection.resource_usage || typeof projection.resource_usage !== 'object' || Array.isArray(projection.resource_usage) || Object.keys(projection.resource_usage).sort().join('\0') !== ['nodes','references','maximum_depth','key_dictionary_entries','string_dictionary_entries'].sort().join('\0') ||
      Object.values(projection.resource_usage || {}).some(value => !Number.isSafeInteger(value) || value < 0)) {
    throw Object.assign(new Error('compact projection resource metadata is malformed'), { code: 'P22_RESOURCE_METADATA_INVALID' });
  }
  const dictionaries = projection.dictionaries;
  const keys = dictionaries?.keys?.entries, strings = dictionaries?.strings?.entries;
  if (!Array.isArray(keys) || !Array.isArray(strings) || keys.length > limits.maxDictionaryEntries || strings.length > limits.maxDictionaryEntries ||
      keys.some((item, index) => typeof item !== 'string' || (index > 0 && keys[index - 1] >= item)) ||
      strings.some((item, index) => typeof item !== 'string' || (index > 0 && strings[index - 1] >= item))) {
    throw Object.assign(new Error('compact projection dictionary is malformed or duplicated'), { code: 'P22_DICTIONARY_INVALID' });
  }
  const keyId = 'kd-' + digest({ version: COMPACT_PROJECTION_VERSION, entries: keys });
  const stringId = 'sd-' + digest({ version: COMPACT_PROJECTION_VERSION, entries: strings });
  const envelopeKeys = ['schema_version','source_schema_version','fixture_id','projection_id','root_digest','projection_status','dictionaries','completeness','limits','resource_usage','root'].sort();
  if (Object.keys(projection).sort().join('\0') !== envelopeKeys.join('\0') ||
      Object.keys(dictionaries.keys).sort().join(',') !== 'dictionary_id,entries' || Object.keys(dictionaries.strings).sort().join(',') !== 'dictionary_id,entries' ||
      dictionaries.keys.dictionary_id !== keyId || dictionaries.strings.dictionary_id !== stringId ||
      projection.root_digest !== digest(projection.root) ||
      projection.projection_id !== 'cp-' + digest({ version: COMPACT_PROJECTION_VERSION, keyDictionaryId: keyId, stringDictionaryId: stringId, rootDigest: projection.root_digest, sourceSchemaVersion: projection.source_schema_version, fixtureId: projection.fixture_id })) {
    throw Object.assign(new Error('compact projection dictionary identity mismatch'), { code: 'P22_DICTIONARY_IDENTITY_INVALID' });
  }
  let nodes = 0, references = 0, decodedBytes = 0, maxDepthSeen = 0;
  function decode(value, depth) {
    nodes++;
    references++;
    if (nodes > limits.maxNodes) throw Object.assign(new Error('compact decoder node cap reached'), { code: 'P22_NODE_LIMIT' });
    if (references > limits.maxReferences) throw Object.assign(new Error('compact decoder reference cap reached'), { code: 'P22_REFERENCE_LIMIT' });
    if (depth > limits.maxDepth) throw Object.assign(new Error('compact decoder depth cap reached'), { code: 'P22_DEPTH_LIMIT' });
    maxDepthSeen = Math.max(depth, maxDepthSeen);
    if (value === null || typeof value === 'boolean' || typeof value === 'number') {
      decodedBytes += Buffer.byteLength(JSON.stringify(value));
      return value;
    }
    if (typeof value === 'string') {
      decodedBytes += Buffer.byteLength(JSON.stringify(value));
      return value;
    }
    if (!Array.isArray(value) || typeof value[0] !== 'string') throw Object.assign(new Error('compact value tuple is malformed'), { code: 'P22_TUPLE_INVALID' });
    if (value[0] === 'S' && value.length === 2 && Number.isSafeInteger(value[1]) && value[1] >= 0 && value[1] < strings.length) {
      const result = strings[value[1]];
      decodedBytes += Buffer.byteLength(JSON.stringify(result));
      return result;
    }
    if (value[0] === 'A' && value.length === 2 && Array.isArray(value[1])) {
      const result = [];
      decodedBytes += 2;
      for (let index = 0; index < value[1].length; index++) {
        if (index) decodedBytes++;
        result.push(decode(value[1][index], depth + 1));
        if (decodedBytes > limits.maxDecodedBytes) throw Object.assign(new Error('decoded semantic output byte cap reached'), { code: 'P22_DECODED_OUTPUT_LIMIT' });
      }
      return result;
    }
    if (value[0] === 'O' && value.length === 2 && Array.isArray(value[1]) && value[1].length % 2 === 0) {
      const result = {};
      const seen = new Set();
      decodedBytes += 2;
      for (let index = 0; index < value[1].length; index += 2) {
        if (index) decodedBytes++;
        const keyToken = value[1][index];
        const key = Number.isSafeInteger(keyToken) && keyToken >= 0 && keyToken < keys.length ? keys[keyToken] : typeof keyToken === 'string' ? keyToken : null;
        if (key === null || seen.has(key)) throw Object.assign(new Error('compact object key reference is invalid or duplicated'), { code: 'P22_KEY_REFERENCE_INVALID' });
        seen.add(key);
        decodedBytes += Buffer.byteLength(JSON.stringify(key)) + 1;
        Object.defineProperty(result, key, { value: decode(value[1][index + 1], depth + 1), enumerable: true, writable: true, configurable: true });
        if (decodedBytes > limits.maxDecodedBytes) throw Object.assign(new Error('decoded semantic output byte cap reached'), { code: 'P22_DECODED_OUTPUT_LIMIT' });
      }
      if (typeof result.type === 'string' && (Object.hasOwn(result, 'known') || Object.hasOwn(result, 'value'))) validateTypedValue(result);
      return result;
    }
    throw Object.assign(new Error('compact tuple tag or reference is invalid'), { code: 'P22_TUPLE_INVALID' });
  }
  const root = decode(projection.root, 0);
  if (!root || root.schema_version !== projection.source_schema_version || (root.fixture_id || null) !== projection.fixture_id) throw Object.assign(new Error('compact envelope and reconstructed root disagree'), { code: 'P22_ROOT_METADATA_MISMATCH' });
  if (!projection.completeness || typeof projection.completeness !== 'object' || Array.isArray(projection.completeness) || digest(projection.completeness) !== digest(completenessForRoot(root))) throw Object.assign(new Error('compact completeness metadata disagrees with reconstructed semantics'), { code: 'P22_COMPLETENESS_INVALID' });
  let actualResources;
  try { actualResources = resourceUsage(scanInput(root, declaredLimits)); }
  catch (error) { throw Object.assign(new Error('reconstructed root exceeds declared projection bounds'), { code: error.code || 'P22_RESOURCE_METADATA_INVALID' }); }
  if (digest(projection.resource_usage) !== digest(actualResources)) throw Object.assign(new Error('compact resource metadata disagrees with reconstructed root'), { code: 'P22_RESOURCE_METADATA_INVALID' });
  return { value: root, resource_usage: { serialized_input_bytes: Buffer.byteLength(serialized), reconstructed_json_bytes: decodedBytes, nodes, references, maximum_depth: maxDepthSeen } };
}

module.exports = { COMPACT_PROJECTION_VERSION, DEFAULT_LIMITS, prepareCompactProjection, streamCompactProjection, encodeCompactProjection, decodeCompactProjection };
