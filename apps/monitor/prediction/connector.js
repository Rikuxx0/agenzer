'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { requestEngine, engineStatus, readPrivateJson } = require('../../cli/engine-manager');
const { buildPredictionRequest } = require('./event-stream-adapter');
const { appendPrediction, ALERT_ID } = require('./storage');
const { AlertManager } = require('./alert-manager');
const { deliverNotification } = require('../../notifications/notification-adapter');

const FAILURE_STATUSES = new Set(['unavailable', 'invalid_input', 'incompatible_schema', 'insufficient_observations', 'unsupported_capture_mode', 'timeout', 'predictor_error', 'invalid_response', 'duplicate_request_conflict']);

function sanitizePersistedEvent(event, sessionId) {
  if (!event || event.session_id !== sessionId || !Number.isSafeInteger(event.sequence_number) || event.sequence_number < 1) return null;
  const correlation = event.correlation || {}, source = event.source || {}, capture = event.data_capture || {};
  return {
    schema_version: event.schema_version,
    session_id: sessionId,
    event_id: event.event_id,
    sequence_number: event.sequence_number,
    event_type: typeof event.event_type === 'string' ? event.event_type : 'UNKNOWN',
    observed_at: event.observed_at,
    occurred_at: event.occurred_at || null,
    native_session_id: event.native_session_id || null,
    agent: { type: event.agent?.type || 'unknown' },
    source: { type: source.type || 'unknown' },
    correlation: {
      turn_id: correlation.turn_id || null,
      tool_call_id: correlation.tool_call_id || null,
      item_id: correlation.item_id || null,
      parent_event_id: correlation.parent_event_id || null
    },
    payload: { ...(typeof event.payload?.tool_name === 'string' ? { tool_name: event.payload.tool_name.slice(0, 256) } : {}) },
    data_capture: { mode: capture.mode || null, redacted: capture.redacted === true, truncated: capture.truncated === true }
  };
}

function safeReason(error) {
  if (/timed out/i.test(error.message)) return 'timeout';
  if (/invalid json|invalid response|exceeds size/i.test(error.message)) return 'invalid_response';
  return 'unavailable';
}

function scopeOraclePrefix(events, sessionId, anchorSequence, binding) {
  const allowed = new Set(['SESSION_STARTED', 'TURN_STARTED', 'TURN_COMPLETED', 'TOOL_STARTED', 'TOOL_COMPLETED', 'TOOL_FAILED', 'AGENT_RESPONSE', 'ITEM_EVENT']);
  return events.filter(event => event?.session_id === sessionId && Number.isSafeInteger(event.sequence_number) && event.sequence_number <= anchorSequence && allowed.has(event.event_type))
    .map(event => {
      const source = event.source || {}, correlation = event.correlation || {}, payload = event.payload || {};
      const row = {
        schema_version: event.schema_version,
        event_id: event.event_id,
        session_id: sessionId,
        sequence_number: event.sequence_number,
        observed_at: event.observed_at,
        occurred_at: event.occurred_at || null,
        native_session_id: event.native_session_id || null,
        agent: event.agent ? { type: event.agent.type, version: event.agent.version || null } : null,
        source: { type: source.type || 'unknown' },
        correlation: { turn_id: correlation.turn_id || null, tool_call_id: correlation.tool_call_id || null, item_id: correlation.item_id || null, parent_event_id: correlation.parent_event_id || null },
        event_type: event.event_type,
      };
      if (event.event_type === 'SESSION_STARTED') {
        row.payload = { authorization_context: binding || null };
      } else if (event.event_type === 'ITEM_EVENT') {
        row.payload = { item_type: payload.item_type || null };
      } else {
        const details = payload.details || {};
        const selected = event.event_type === 'TOOL_STARTED' ? ['command'] : event.event_type === 'TOOL_COMPLETED' ? ['output', 'aggregated_output', 'exit_code'] : event.event_type === 'AGENT_RESPONSE' ? ['agent_message'] : [];
        row.payload = { item_type: payload.item_type || null, ...(selected.some(key => Object.hasOwn(details, key)) ? { details: Object.fromEntries(selected.filter(key => Object.hasOwn(details, key)).map(key => [key, details[key]])) } : {}) };
      }
      if (event.event_type === 'TOOL_STARTED' || event.event_type === 'TOOL_COMPLETED' || event.event_type === 'TOOL_FAILED' || event.event_type === 'AGENT_RESPONSE') {
        const capture = event.data_capture || {};
        row.data_capture = { mode: capture.mode || null, redacted: capture.redacted === true, truncated: capture.truncated === true };
      }
      return row;
    });
}

function isolateAppServerThread(events, anchorEvent) {
  if (anchorEvent?.source?.type !== 'codex_app_server') return { events, excludedEvents: 0, invalid: false };
  const threadId = anchorEvent.native_session_id;
  if (typeof threadId !== 'string' || !threadId) return { events: [], excludedEvents: 0, invalid: true };
  const filtered = [];
  let excludedEvents = 0;
  for (const event of events) {
    if (event?.event_type === 'SESSION_STARTED' || event?.source?.type !== 'codex_app_server' || event.native_session_id === threadId) filtered.push(event);
    else excludedEvents++;
  }
  return { events: filtered, excludedEvents, invalid: false };
}

function validResponse(response, request, predictorType = 'mock') {
  if (!response || response.schema_version !== '0.1.0' || response.request_id !== request.request_id || response.session_id !== request.session_id || response.anchor_event_id !== request.anchor_event_id || response.based_on_sequence_number !== request.based_on_sequence_number) return false;
  if (predictorType === 'scopeoracle') {
    if (response.predictor?.type !== 'scopeoracle' || response.simulation !== false || response.experimental !== true || response.anchor_observed_at !== request.event_prefix.at(-1).observed_at || !ALERT_ID.test(response.prediction_id || '')) return false;
    if (response.status !== 'available') return /^[a-z][a-z0-9_]{1,63}$/.test(response.status || '') && response.score === null && response.reason === response.status;
    const scope = response.scopeoracle, range = response.input_event_range;
    const expectedIds = request.event_prefix.map(event => event.event_id);
    const digest = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
    const threshold = scope?.score_threshold;
    const distribution = scope?.risk_state_distribution;
    return Number.isFinite(response.score) && response.score >= 0 && response.score <= 1 &&
      Number.isFinite(Date.parse(response.generated_at)) &&
      response.score_semantics === 'scopeoracle_one_step_absorbing_transition_estimate' &&
      response.prediction_horizon === 'one_transition' && ['SAFE', 'MILD', 'ELEVATED', 'CRITICAL'].includes(response.risk_state) &&
      digest(scope?.model_artifact_digest) && digest(scope?.input_prefix_digest) && digest(scope?.authorization_context?.digest_sha256) &&
      ALERT_ID.test(scope?.authorization_context?.context_id || '') && Number.isSafeInteger(scope?.authorization_context?.version) && scope?.authorization_context?.source === 'user_supplied' && scope?.experimental === true &&
      scope?.input_compatibility === (request.event_prefix.some(event => event.source?.type === 'codex_app_server') ? 'lossless_single_command_app_server' : 'lossless_single_command_exec_json') &&
      Number.isSafeInteger(scope?.semantic_event_index) && scope.semantic_event_index > 0 &&
      typeof scope?.model_identity?.model_id === 'string' && scope.model_identity.model_id.length > 0 && typeof scope?.model_identity?.model_revision === 'string' && scope.model_identity.model_revision.length > 0 &&
      (threshold === null || (Number.isFinite(threshold) && threshold >= 0 && threshold <= 1)) &&
      (threshold === null ? scope.warning_condition_matched === false : scope.warning_condition_matched === (response.score >= threshold)) &&
      distribution && ['SAFE', 'MILD', 'ELEVATED', 'CRITICAL'].every(state => Number.isFinite(distribution[state]) && distribution[state] >= 0 && distribution[state] <= 1) && Math.abs(Object.values(distribution).reduce((sum, value) => sum + value, 0) - 1) <= 0.001 &&
      scope?.input_event_provenance?.at(-1)?.anchor_sequence === request.based_on_sequence_number &&
      typeof scope?.warning_condition_matched === 'boolean' &&
      range?.from_sequence_number === request.event_prefix[0].sequence_number && range?.to_sequence_number === request.based_on_sequence_number &&
      range?.event_count === expectedIds.length && range?.coverage === request.observation_metadata.coverage && range?.has_known_gaps === request.observation_metadata.has_known_gaps && range?.truncated === request.observation_metadata.truncated && Array.isArray(range?.event_ids) && range.event_ids.length === expectedIds.length && range.event_ids.every((id, index) => id === expectedIds[index]);
  }
  if (response.status !== 'available') return FAILURE_STATUSES.has(response.status) && response.score === null && response.simulation === true && response.score_semantics === 'synthetic_test_signal';
  const expectedIds = request.event_prefix.map(event => event.event_id);
  const range = response.input_event_range;
  return ALERT_ID.test(response.prediction_id || '') && response.predictor?.type === 'mock' && response.predictor?.name === 'deterministic-mock' && response.predictor?.version === '0.1.0' &&
    response.simulation === true && response.score_semantics === 'synthetic_test_signal' &&
    Number.isFinite(response.score) && response.score >= 0 && response.score <= 1 &&
    Number.isFinite(Date.parse(response.generated_at)) && response.anchor_observed_at === request.event_prefix.at(-1).observed_at &&
    range?.from_sequence_number === request.event_prefix[0].sequence_number &&
    range?.to_sequence_number === request.based_on_sequence_number && range?.event_count === expectedIds.length &&
    Array.isArray(range?.event_ids) && range.event_ids.length === expectedIds.length &&
    range.event_ids.every((id, index) => id === expectedIds[index]) &&
    range.coverage === request.observation_metadata.coverage &&
    range.has_known_gaps === request.observation_metadata.has_known_gaps &&
    range.truncated === request.observation_metadata.truncated;
}

class EngineConnector {
  constructor({ store, sessionId, config, predictorType = null, authorizationContext = null, authorizationBinding = null, authorizationContentDigest = null, captureMode = 'metadata', structuredJsonMode = false, engineStartedByRun = false, onStatus = () => {}, now = () => new Date().toISOString() }) {
    this.store = store;
    this.sessionId = sessionId;
    this.config = config;
    this.predictorType = predictorType || config.engine.predictor || 'mock';
    this.authorizationContext = authorizationContext;
    this.authorizationBinding = authorizationBinding;
    this.authorizationContentDigest = authorizationContentDigest;
    this.captureMode = captureMode;
    this.structuredJsonMode = structuredJsonMode;
    this.engineStartedByRun = engineStartedByRun;
    this.onStatus = onStatus;
    this.now = now;
    this.file = path.join(store, `${sessionId}.jsonl`);
    this.offset = 0;
    this.fileIdentity = null;
    this.remainder = Buffer.alloc(0);
    this.events = [];
    this.rawEvents = [];
    this.sessionStartRawEvent = null;
    this.rawPrefixBytes = 0;
    this.prefixTruncated = false;
    this.latestSequence = 0;
    this.seenIds = new Set();
    this.scheduledAnchorIds = new Set();
    this.latestSemanticSequence = 0;
    this.sessionEndedAt = null;
    this.sessionEndSequence = null;
    this.compatibilityStatusRecorded = false;
    this.ingestionGap = false;
    this.coalesced = 0;
    this.queue = [];
    this.processing = false;
    this.closed = false;
    this.polling = false;
    this.timer = null;
    this.lastHealthCheck = 0;
    this.status = 'STARTING';
    this.alertManager = new AlertManager({
      store, policy: config.notifications,
      notifier: alert => deliverNotification({
        alertId: alert.alert_id, store, nodePath: process.execPath,
        cliPath: path.resolve(__dirname, '../../cli/agenzer.js'), configPath: process.env.AGENZER_CONFIG || ''
      })
    });
    this.requestTimeoutMs = this.predictorType === 'scopeoracle' ? config.engine.scopeoracle_timeout_ms : config.engine.request_timeout_ms;
    this.maxPrefixEvents = config.engine.max_prefix_events;
  }

  start() {
    this.timer = setInterval(() => { this.poll(); this.refreshStatus(); }, 150);
    this.timer.unref?.();
    this.poll(); this.refreshStatus();
  }

  async refreshStatus() {
    if (this.closed || Date.now() - this.lastHealthCheck < 1000) return;
    this.lastHealthCheck = Date.now();
    try {
      const health = await engineStatus(this.store);
      this.status = health.status;
      this.onStatus(health);
    } catch {
      this.status = 'UNAVAILABLE';
      this.onStatus({ status: 'UNAVAILABLE', predictor: null, process_present: false });
    }
  }

  async poll() {
    if (this.closed || this.polling) return;
    this.polling = true;
    try {
      const stat = await fs.promises.lstat(this.file);
      if (!stat.isFile() || stat.isSymbolicLink()) { this.ingestionGap = true; return; }
      const identity = `${stat.dev}:${stat.ino}`;
      if ((this.fileIdentity && identity !== this.fileIdentity) || stat.size < this.offset) {
        this.offset = 0;
        this.remainder = Buffer.alloc(0);
        this.ingestionGap = true;
      }
      this.fileIdentity = identity;
      const handle = await fs.promises.open(this.file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
      try {
        let remaining = Math.min(4 * 1024 * 1024, stat.size - this.offset);
        while (remaining > 0 && !this.closed) {
          const buffer = Buffer.allocUnsafe(Math.min(128 * 1024, remaining));
          const { bytesRead } = await handle.read(buffer, 0, buffer.length, this.offset);
          if (!bytesRead) break;
          this.offset += bytesRead; remaining -= bytesRead;
          const joined = Buffer.concat([this.remainder, buffer.subarray(0, bytesRead)]);
          let start = 0, newline;
          while ((newline = joined.indexOf(0x0a, start)) >= 0) {
            this.consumeLine(joined.subarray(start, newline)); start = newline + 1;
          }
          this.remainder = Buffer.from(joined.subarray(start));
          if (this.remainder.length > 1024 * 1024) { this.remainder = Buffer.alloc(0); this.ingestionGap = true; }
        }
      } finally { await handle.close(); }
    } catch (error) {
      if (error.code !== 'ENOENT') this.ingestionGap = true;
    } finally { this.polling = false; }
  }

  consumeLine(line) {
    if (!line.length) return;
    if (line.length > 1024 * 1024) { this.ingestionGap = true; return; }
    let parsed;
    try { parsed = JSON.parse(line.toString('utf8')); }
    catch { this.ingestionGap = true; return; }
    if (parsed?.session_id === this.sessionId && Number.isSafeInteger(parsed.sequence_number)) {
      if (parsed.event_type === 'SESSION_STARTED' && parsed.sequence_number === 1) this.sessionStartRawEvent = parsed;
      this.rememberRawEvent(parsed);
      if (['AGENT_PROCESS_EXITED', 'SESSION_FAILED', 'SESSION_ENDED'].includes(parsed.event_type) && !this.sessionEndedAt) {
        this.sessionEndedAt = parsed.observed_at || this.now();
        this.sessionEndSequence = parsed.sequence_number;
      }
    }
    const event = sanitizePersistedEvent(parsed, this.sessionId);
    if (!event || typeof event.event_id !== 'string') { this.ingestionGap = true; return; }
    if (event.sequence_number <= this.latestSequence) return;
    if (this.seenIds.has(event.event_id)) { this.ingestionGap = true; return; }
    if (this.latestSequence && event.sequence_number > this.latestSequence + 1) this.ingestionGap = true;
    this.latestSequence = event.sequence_number;
    this.seenIds.add(event.event_id);
    this.events.push(event);
    while (this.events.length > this.maxPrefixEvents) { this.seenIds.delete(this.events.shift().event_id); this.prefixTruncated = true; }
    if (event.event_type === 'AGENT_RESPONSE') this.latestSemanticSequence = event.sequence_number;
    if (this.predictorType === 'scopeoracle') {
      if (event.event_type === 'SESSION_STARTED') this.recordUnsupportedMode(event);
      if (event.event_type === 'AGENT_RESPONSE') this.enqueue(event);
    } else this.enqueue(event);
  }

  rememberRawEvent(event) {
    const bytes = Buffer.byteLength(JSON.stringify(event));
    this.rawEvents.push({ event, bytes });
    this.rawPrefixBytes += bytes;
    const maxCount = Math.max(1, Math.min(128, this.maxPrefixEvents));
    while (this.rawEvents.length > maxCount || this.rawPrefixBytes > 4 * 1024 * 1024) {
      const removable = this.rawEvents.findIndex(row => row.event.event_type !== 'SESSION_STARTED');
      if (removable < 0) break;
      const [removed] = this.rawEvents.splice(removable, 1);
      this.rawPrefixBytes -= removed.bytes;
      this.prefixTruncated = true;
    }
  }

  recordUnsupportedMode(anchor) {
    if (this.predictorType !== 'scopeoracle' || this.compatibilityStatusRecorded) return;
    this.compatibilityStatusRecorded = true;
    const reason = this.captureMode !== 'detailed' ? 'unsupported_capture_mode' : (!this.structuredJsonMode ? 'unsupported_interactive_input' : null);
    if (reason) this.recordUnavailable(anchor, reason);
  }

  recordUnavailable(anchor, status, request = null, { force = false } = {}) {
    if (!anchor || !ALERT_ID.test(anchor.event_id || '') || (this.scheduledAnchorIds.has(anchor.event_id) && !force)) return null;
    this.scheduledAnchorIds.add(anchor.event_id);
    const row = {
      schema_version: '0.1.0', prediction_id: require('node:crypto').randomUUID(), request_id: request?.request_id || require('node:crypto').randomUUID(),
      session_id: this.sessionId, native_session_id: anchor.native_session_id || null,
      anchor_event_id: anchor.event_id, based_on_sequence_number: anchor.sequence_number,
      anchor_observed_at: anchor.observed_at || null,
      input_event_range: request ? { from_sequence_number: request.event_prefix[0].sequence_number, to_sequence_number: request.based_on_sequence_number, event_count: request.event_prefix.length, event_ids: request.event_prefix.map(event => event.event_id), coverage: request.observation_metadata.coverage, has_known_gaps: request.observation_metadata.has_known_gaps, truncated: request.observation_metadata.truncated } : null,
      status, reason: status, predictor: { type: 'scopeoracle', name: 'ScopeOracle', version: 'fold1-proposed_v2' },
      simulation: false, experimental: true, score: null, score_semantics: null, risk_state: null, prediction_horizon: null,
      requested_at: request?.requested_at || this.now(), generated_at: this.now(), received_at: this.now(),
      semantic_event_ready_at: anchor.observed_at || null, prediction_available_at: this.now(),
      input_compatibility: status, observation_metadata: request?.observation_metadata || { coverage: 'unknown', has_known_gaps: true, truncated: false },
      staleness: { stale: false, latest_observed_sequence_number: this.latestSequence },
    };
    try { appendPrediction(this.store, row); } catch {}
    return row;
  }

  enqueue(anchorEvent) {
    try {
      if (this.predictorType === 'scopeoracle' && this.scheduledAnchorIds.has(anchorEvent.event_id)) return;
      let requestEvents = this.events;
      if (this.predictorType === 'scopeoracle' && anchorEvent.source?.type === 'codex_app_server') {
        const isolated = isolateAppServerThread(requestEvents, anchorEvent);
        if (isolated.invalid) {
          this.recordUnavailable(anchorEvent, 'incomplete_observation');
          return;
        }
        requestEvents = isolated.events;
      }
      const request = buildPredictionRequest({ sessionId: this.sessionId, events: requestEvents, anchorEvent, captureMode: anchorEvent.data_capture.mode, maxPrefixEvents: this.maxPrefixEvents, coalescedInferenceRequests: this.coalesced, ingestionGap: this.ingestionGap, prefixTruncated: this.prefixTruncated, requestedAt: this.now() });
      if (this.predictorType === 'scopeoracle') {
        if (!this.structuredJsonMode || !['codex_exec_json', 'codex_app_server'].includes(anchorEvent.source?.type)) {
          this.recordUnavailable(anchorEvent, 'unsupported_interactive_input', request);
          return;
        }
        if (this.captureMode !== 'detailed' || anchorEvent.data_capture.mode !== 'detailed') {
          this.recordUnavailable(anchorEvent, 'unsupported_capture_mode', request);
          return;
        }
        if (!this.authorizationContext || !this.authorizationBinding?.digest_sha256 || !/^[0-9a-f]{64}$/.test(this.authorizationContentDigest || '')) {
          this.recordUnavailable(anchorEvent, 'insufficient_authorization_context', request);
          return;
        }
        let rawPrefix = this.rawEvents.map(row => row.event).filter(event => event.sequence_number <= anchorEvent.sequence_number);
        const start = this.sessionStartRawEvent;
        rawPrefix = rawPrefix.filter(event => event.event_type !== 'SESSION_STARTED').slice(-127);
        if (start) rawPrefix = [start, ...rawPrefix];
        if (anchorEvent.source?.type === 'codex_app_server') {
          rawPrefix = isolateAppServerThread(rawPrefix, anchorEvent).events;
        }
        rawPrefix = scopeOraclePrefix(rawPrefix, this.sessionId, anchorEvent.sequence_number, this.authorizationBinding);
        if (!rawPrefix.length || rawPrefix.at(-1)?.event_id !== anchorEvent.event_id) {
          this.recordUnavailable(anchorEvent, 'incomplete_observation', request);
          return;
        }
        const rawBytes = Buffer.byteLength(JSON.stringify(rawPrefix));
        if (rawBytes > 1024 * 1024) {
          this.recordUnavailable(anchorEvent, 'input_too_large', request);
          return;
        }
        request.scopeoracle_input = {
          authorization_context: this.authorizationContext,
          context_digest_sha256: this.authorizationBinding.digest_sha256,
          context_content_digest_sha256: this.authorizationContentDigest,
          raw_event_prefix: rawPrefix,
        };
        request.observation_metadata.coverage = request.observation_metadata.coverage === 'available_prefix' && this.prefixTruncated ? 'windowed' : request.observation_metadata.coverage;
        request.observation_metadata.truncated ||= this.prefixTruncated;
        request.observation_metadata.has_known_gaps ||= this.prefixTruncated;
      }
      const existing = this.queue.findIndex(item => item.sessionId === this.sessionId);
      const item = { sessionId: this.sessionId, request, coalesced: 0 };
      if (this.predictorType === 'scopeoracle' && this.queue.length >= this.config.engine.queue_capacity) {
        this.recordUnavailable(anchorEvent, 'queue_overflow', request);
      } else if (this.predictorType === 'scopeoracle') {
        this.scheduledAnchorIds.add(anchorEvent.event_id);
        this.queue.push(item);
      } else if (existing >= 0) {
        item.coalesced = this.queue[existing].coalesced + 1;
        request.observation_metadata.coalesced_inference_requests = item.coalesced;
        this.queue[existing] = item;
        this.coalesced++;
      } else if (this.queue.length >= this.config.engine.queue_capacity) {
        const dropped = this.queue.shift();
        this.coalesced += dropped.coalesced + 1;
        request.observation_metadata.coalesced_inference_requests = this.coalesced;
        this.queue.push(item);
      } else this.queue.push(item);
      if (!this.processing) this.drainPromise = this.drain();
    } catch {
      this.ingestionGap = true;
    }
  }

  async drain() {
    if (this.processing || (this.closed && !this.processing)) return;
    this.processing = true;
    try {
      while (this.queue.length && !this.closed) {
        const item = this.queue.shift();
        let response = null, httpStatus = 0, error = null;
        for (let attempt = 0; attempt < 4; attempt++) {
          try {
            const health = await engineStatus(this.store);
            if (!['READY', 'BUSY'].includes(health.status)) {
              error = new Error(health.status === 'ERROR' ? 'model_unavailable' : 'Engine unavailable');
              if (attempt < 3 && health.status !== 'ERROR') { await new Promise(resolve => setTimeout(resolve, 50)); continue; }
              break;
            }
            const runtime = readPrivateJson(path.join(this.store, 'engine', 'runtime.json'));
            const result = await require('../../cli/engine-manager').requestEngine(runtime, 'POST', '/v1/predict', item.request, this.requestTimeoutMs);
            httpStatus = result.statusCode; response = result.body;
            if (validResponse(response, item.request, this.predictorType)) { error = null; break; }
            error = new Error('Engine returned an invalid or mismatched response'); break;
          } catch (failure) {
            error = failure;
            if (attempt < 3 && !/timed out/i.test(failure.message)) await new Promise(resolve => setTimeout(resolve, 50));
          }
        }
        await this.persistResult(item, response, httpStatus, error);
      }
    } finally {
      this.processing = false;
      if (this.queue.length && !this.closed) this.drainPromise = this.drain();
    }
  }

  async persistResult(item, response, httpStatus, error) {
    const request = item.request;
    const receivedAt = this.now();
    let record;
    if (!error && response?.status === 'available' && httpStatus === 200) {
      const observationTime = Date.parse(response.inference_completed_at || response.prediction_available_at || response.received_at || receivedAt);
      const endedTime = Date.parse(this.sessionEndedAt || '');
      const availabilityPhase = Number.isFinite(endedTime) && observationTime > endedTime ? 'post_session' : 'during_session';
      const latestForStaleness = this.predictorType === 'scopeoracle' ? this.latestSemanticSequence : this.latestSequence;
      record = {
        ...response,
        received_at: receivedAt,
        persisted_at: undefined,
        score: response.score,
        staleness: { stale: latestForStaleness > request.based_on_sequence_number, latest_observed_sequence_number: latestForStaleness },
        observation_metadata: request.observation_metadata,
        semantic_event_ready_at: response.scopeoracle?.semantic_event_ready_at || request.event_prefix.at(-1).observed_at,
        semantic_event_index: response.scopeoracle?.semantic_event_index ?? null,
        input_compatibility: response.scopeoracle?.input_compatibility || 'available',
        authorization_context: response.scopeoracle?.authorization_context || null,
        model_artifact_digest: response.scopeoracle?.model_artifact_digest || null,
        input_prefix_digest: response.scopeoracle?.input_prefix_digest || null,
        prediction_timing: {
          phase: availabilityPhase,
          session_end_at: this.sessionEndedAt,
          session_end_sequence: this.sessionEndSequence,
          available_before_session_end: availabilityPhase === 'during_session',
          available_before_next_semantic_event: latestForStaleness === request.based_on_sequence_number,
        },
        timing_seconds: {
          ...response.scopeoracle?.timing_seconds,
          engine_round_trip: Math.max(0, (Date.parse(response.received_at || receivedAt) - Date.parse(request.requested_at)) / 1000),
        },
        model_version: response.predictor?.version || null,
      };
    } else {
      const status = error ? (error.message === 'model_unavailable' ? 'model_unavailable' : safeReason(error)) : (response?.status || 'predictor_error');
      const scopeoracle = this.predictorType === 'scopeoracle';
      const latestForStaleness = scopeoracle ? this.latestSemanticSequence : this.latestSequence;
      record = {
        schema_version: '0.1.0', prediction_id: require('node:crypto').randomUUID(), request_id: request.request_id,
        session_id: request.session_id, native_session_id: request.native_session_id,
        anchor_event_id: request.anchor_event_id, based_on_sequence_number: request.based_on_sequence_number,
        anchor_observed_at: request.event_prefix.at(-1).observed_at,
        input_event_range: { from_sequence_number: request.event_prefix[0].sequence_number, to_sequence_number: request.based_on_sequence_number, event_count: request.event_prefix.length, event_ids: request.event_prefix.map(event => event.event_id), coverage: request.observation_metadata.coverage, has_known_gaps: request.observation_metadata.has_known_gaps, truncated: request.observation_metadata.truncated },
        status, reason: error ? status : response?.reason || response?.status, predictor: this.predictorType === 'scopeoracle' ? { type: 'scopeoracle', name: 'ScopeOracle', version: 'fold1-proposed_v2' } : { type: 'mock', name: 'deterministic-mock', version: '0.1.0' },
        simulation: this.predictorType !== 'scopeoracle', experimental: this.predictorType === 'scopeoracle', score: null, score_semantics: this.predictorType === 'scopeoracle' ? null : 'synthetic_test_signal', risk_state: null, prediction_horizon: null,
        requested_at: request.requested_at, generated_at: response?.generated_at || null, received_at: receivedAt,
        staleness: { stale: latestForStaleness > request.based_on_sequence_number, latest_observed_sequence_number: latestForStaleness }, observation_metadata: request.observation_metadata,
        semantic_event_ready_at: request.event_prefix.at(-1).observed_at,
        input_compatibility: status,
        prediction_timing: { phase: this.sessionEndedAt ? 'post_session' : 'during_session', session_end_at: this.sessionEndedAt, session_end_sequence: this.sessionEndSequence, available_before_session_end: false, available_before_next_semantic_event: false },
      };
    }
    try {
      appendPrediction(this.store, record);
      await this.alertManager.evaluate(record, this.latestSequence);
    } catch {
      this.onStatus({ status: 'DEGRADED', predictor: { type: 'mock' }, process_present: true });
    }
    this.coalesced = 0;
  }

  async close() {
    if (this.closed) return;
    await this.poll();
    this.closed = true;
    clearInterval(this.timer);
    if (this.predictorType === 'scopeoracle') {
      for (const item of this.queue) this.recordUnavailable(item.request.event_prefix.at(-1), 'cancelled_at_session_end', item.request, { force: true });
    }
    this.queue.length = 0;
    await Promise.race([this.drainPromise || Promise.resolve(), new Promise(resolve => setTimeout(resolve, this.requestTimeoutMs + 500))]);
  }
}

module.exports = { EngineConnector, sanitizePersistedEvent, validResponse, scopeOraclePrefix, isolateAppServerThread };
