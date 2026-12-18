'use strict';

const fs = require('node:fs');
const path = require('node:path');
const EVENT_SCHEMA = require('../../schemas/event.schema.json');

const LIMITS = Object.freeze({
  maxInputBytes: 16 * 1024 * 1024,
  maxEvents: 10000,
  maxEventBytes: 1024 * 1024,
  maxPayloadBytes: 1024 * 1024,
  maxDepth: 64
});
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DANGEROUS_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

class ReplayInputError extends Error {
  constructor(message, code = 'INPUT_INVALID') { super(message); this.name = 'ReplayInputError'; this.code = code; }
}

function assert(ok, message, code = 'INPUT_INVALID') { if (!ok) throw new ReplayInputError(message, code); }
function isObject(value) { return Boolean(value && typeof value === 'object' && !Array.isArray(value)); }
function validDate(value) { return typeof value === 'string' && Number.isFinite(Date.parse(value)); }

function scanJsonDepth(text, maxDepth = LIMITS.maxDepth) {
  let depth = 0, quoted = false, escaped = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') quoted = false;
      continue;
    }
    if (char === '"') quoted = true;
    else if (char === '{' || char === '[') {
      depth++;
      if (depth > maxDepth) throw new ReplayInputError('JSON nesting exceeds the configured depth before parse', 'MAX_NESTING_DEPTH');
    } else if (char === '}' || char === ']') depth--;
  }
}

function parseBoundedJson(text, limits = LIMITS) {
  assert(typeof text === 'string', 'fixture input must be UTF-8 JSON text', 'INPUT_TYPE_INVALID');
  const bytes = Buffer.byteLength(text, 'utf8');
  assert(bytes <= limits.maxInputBytes, 'fixture input exceeds the maximum byte size', 'MAX_INPUT_BYTES');
  scanJsonDepth(text, limits.maxDepth);
  let value;
  try { value = JSON.parse(text); }
  catch { throw new ReplayInputError('fixture input is malformed JSON', 'JSON_PARSE_ERROR'); }
  checkSafeKeys(value, '$', 0, limits.maxDepth);
  return { value, bytes };
}

function checkSafeKeys(value, pathName = '$', depth = 0, maxDepth = LIMITS.maxDepth) {
  assert(depth <= maxDepth, `${pathName} exceeds maximum nesting depth`, 'MAX_NESTING_DEPTH');
  if (!value || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) {
    assert(!DANGEROUS_KEYS.has(key), `${pathName} contains an unsafe object key`, 'UNSAFE_OBJECT_KEY');
    checkSafeKeys(child, `${pathName}.${key}`, depth + 1, maxDepth);
  }
}

function validateEvent(event, index, limits = LIMITS) {
  const prefix = `events[${index}]`;
  assert(isObject(event), `${prefix} must be an object`);
  checkSafeKeys(event, prefix, 0, limits.maxDepth);
  const properties = EVENT_SCHEMA.properties;
  const unknownKeys = Object.keys(event).filter(key => !Object.hasOwn(properties, key));
  assert(unknownKeys.length === 0, `${prefix} has fields outside the Common Event schema`, 'EVENT_SCHEMA_INVALID');
  for (const key of EVENT_SCHEMA.required) assert(Object.hasOwn(event, key), `${prefix}.${key} is required`, 'EVENT_SCHEMA_INVALID');
  assert(['0.1.0', '0.2.0'].includes(event.schema_version), `${prefix}.schema_version is invalid`, 'EVENT_SCHEMA_INVALID');
  assert(UUID.test(event.event_id), `${prefix}.event_id must be a UUID`, 'EVENT_SCHEMA_INVALID');
  assert(UUID.test(event.session_id), `${prefix}.session_id must be a UUID`, 'EVENT_SCHEMA_INVALID');
  assert(event.native_session_id === undefined || event.native_session_id === null || (typeof event.native_session_id === 'string' && event.native_session_id.length <= 256), `${prefix}.native_session_id is invalid`, 'EVENT_SCHEMA_INVALID');
  assert(Number.isSafeInteger(event.sequence_number) && event.sequence_number >= 1, `${prefix}.sequence_number must be a persisted positive integer`, 'EVENT_SCHEMA_INVALID');
  assert(validDate(event.observed_at), `${prefix}.observed_at is invalid`, 'EVENT_SCHEMA_INVALID');
  for (const key of ['occurred_at', 'persisted_at']) assert(event[key] === undefined || event[key] === null || validDate(event[key]), `${prefix}.${key} is invalid`, 'EVENT_SCHEMA_INVALID');
  assert(isObject(event.agent) && typeof event.agent.type === 'string' && (typeof event.agent.version === 'string' || event.agent.version === null), `${prefix}.agent is invalid`, 'EVENT_SCHEMA_INVALID');
  assert(Object.keys(event.agent).every(key => ['type', 'version'].includes(key)), `${prefix}.agent has a field outside the Common Event schema`, 'EVENT_SCHEMA_INVALID');
  assert(isObject(event.source) && typeof event.source.type === 'string' && event.source.type.length <= 128, `${prefix}.source is invalid`, 'EVENT_SCHEMA_INVALID');
  assert(Object.keys(event.source).every(key => ['type', 'native_event_id', 'adapter_version'].includes(key)), `${prefix}.source has a field outside the Common Event schema`, 'EVENT_SCHEMA_INVALID');
  assert(event.source.native_event_id === null || typeof event.source.native_event_id === 'string', `${prefix}.source.native_event_id is invalid`, 'EVENT_SCHEMA_INVALID');
  assert(event.source.adapter_version === undefined || typeof event.source.adapter_version === 'string', `${prefix}.source.adapter_version is invalid`, 'EVENT_SCHEMA_INVALID');
  assert(typeof event.event_type === 'string' && event.event_type.length > 0 && event.event_type.length <= 128, `${prefix}.event_type is invalid`, 'EVENT_SCHEMA_INVALID');
  if (event.correlation !== undefined) {
    assert(isObject(event.correlation), `${prefix}.correlation is invalid`, 'EVENT_SCHEMA_INVALID');
    const allowed = ['turn_id', 'tool_call_id', 'item_id', 'parent_event_id'];
    assert(Object.keys(event.correlation).every(key => allowed.includes(key)), `${prefix}.correlation contains an unknown key`, 'EVENT_SCHEMA_INVALID');
    for (const [key, value] of Object.entries(event.correlation)) assert(value === null || (typeof value === 'string' && value.length <= 256), `${prefix}.correlation.${key} is invalid`, 'EVENT_SCHEMA_INVALID');
  }
  assert(isObject(event.payload), `${prefix}.payload is invalid`, 'EVENT_SCHEMA_INVALID');
  assert(['UNKNOWN', 'PROPOSED', 'PENDING', 'RUNNING', 'EXECUTING', 'COMPLETED', 'SUCCEEDED', 'FAILED', 'DENIED', 'CANCELLED'].includes(event.execution_status), `${prefix}.execution_status is invalid`, 'EVENT_SCHEMA_INVALID');
  assert(['UNKNOWN', 'AUTHORIZED', 'UNAUTHORIZED', 'PENDING', 'NOT_APPLICABLE'].includes(event.authorization_status), `${prefix}.authorization_status is invalid`, 'EVENT_SCHEMA_INVALID');
  assert(['OBSERVED', 'INFERRED', 'MOCK'].includes(event.observation_status), `${prefix}.observation_status is invalid`, 'EVENT_SCHEMA_INVALID');
  if (event.data_capture !== undefined) {
    assert(isObject(event.data_capture), `${prefix}.data_capture is invalid`, 'EVENT_SCHEMA_INVALID');
    assert(event.data_capture.mode === undefined || ['metadata', 'detailed'].includes(event.data_capture.mode), `${prefix}.data_capture.mode is invalid`, 'EVENT_SCHEMA_INVALID');
    for (const key of ['redacted', 'truncated']) assert(event.data_capture[key] === undefined || typeof event.data_capture[key] === 'boolean', `${prefix}.data_capture.${key} is invalid`, 'EVENT_SCHEMA_INVALID');
    assert(Object.keys(event.data_capture).every(key => ['mode', 'redacted', 'truncated'].includes(key)), `${prefix}.data_capture has an unknown key`, 'EVENT_SCHEMA_INVALID');
  }
  assert(isObject(event.metadata), `${prefix}.metadata is invalid`, 'EVENT_SCHEMA_INVALID');
  const jsonBytes = Buffer.byteLength(JSON.stringify(event));
  assert(jsonBytes <= limits.maxEventBytes, `${prefix} exceeds the event byte limit`, 'MAX_EVENT_BYTES');
  const payloadBytes = Buffer.byteLength(JSON.stringify(event.payload));
  assert(payloadBytes <= limits.maxPayloadBytes, `${prefix}.payload exceeds the payload byte limit`, 'MAX_EVENT_PAYLOAD_BYTES');
  return event;
}

function validateFixtureEnvelope(value, limits = LIMITS) {
  assert(isObject(value) && value.schema_version === 'phase-1.5-fixture.v1', 'unsupported synthetic fixture schema', 'FIXTURE_SCHEMA_UNSUPPORTED');
  assert(value.synthetic === true, 'offline replay accepts synthetic fixtures only', 'SYNTHETIC_ONLY');
  assert(typeof value.fixture_id === 'string' && /^[a-z0-9-]{1,96}$/.test(value.fixture_id), 'fixture_id is invalid', 'FIXTURE_SCHEMA_INVALID');
  assert(Array.isArray(value.events), 'fixture.events must be an array', 'FIXTURE_SCHEMA_INVALID');
  if (value.events.length > limits.maxEvents) return { limited: true, reason: 'maxEventCount', value };
  value.events.forEach((event, index) => validateEvent(event, index, limits));
  return { limited: false, value };
}

const FIXTURE_DIRECTORY = path.join(__dirname, 'fixtures');
function loadBuiltinFixture(fixtureId, limits = LIMITS) {
  assert(typeof fixtureId === 'string' && /^[a-z0-9-]{1,96}$/.test(fixtureId), 'CLI accepts a fixture id, not a file path', 'FIXTURE_ID_INVALID');
  const corpusPath = path.join(FIXTURE_DIRECTORY, 'corpus.json');
  let fd;
  try { fd = fs.openSync(corpusPath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0)); }
  catch { throw new ReplayInputError('synthetic fixture corpus cannot be opened', 'FIXTURE_CORPUS_UNAVAILABLE'); }
  let raw;
  try {
    const size = fs.fstatSync(fd).size;
    assert(size <= limits.maxInputBytes, 'fixture corpus exceeds the maximum byte size', 'MAX_INPUT_BYTES');
    raw = fs.readFileSync(fd, 'utf8');
  } finally { fs.closeSync(fd); }
  const { value: corpus } = parseBoundedJson(raw, limits);
  checkSafeKeys(corpus);
  assert(isObject(corpus) && corpus.schema_version === 'phase-1.5-fixture-corpus.v1' && Array.isArray(corpus.fixtures), 'fixture corpus schema is invalid', 'FIXTURE_CORPUS_INVALID');
  const fixture = corpus.fixtures.find(item => item.fixture_id === fixtureId);
  assert(fixture, 'fixture id is not in the built-in synthetic corpus', 'FIXTURE_ID_UNKNOWN');
  return fixture;
}

module.exports = { LIMITS, ReplayInputError, scanJsonDepth, parseBoundedJson, checkSafeKeys, validateEvent, validateFixtureEnvelope, loadBuiltinFixture };
