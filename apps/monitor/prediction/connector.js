'use strict';

/**
 * Coordinates Engine status, bounded prediction scheduling, result
 * persistence, and prediction alert records for one session. Input shaping and
 * response contracts live in connector-contract.js; this class owns the
 * asynchronous queue and its session-local lifecycle state.
 */
const fs = require('node:fs');
const path = require('node:path');
const { requestEngine, engineStatus, readPrivateJson } = require('../../cli/engine-manager');
const { buildPredictionRequest } = require('./event-stream-adapter');
const { appendPrediction, ALERT_ID } = require('./storage');
const { AlertManager } = require('./alert-manager');
const { SCOPEORACLE_EVENT_TYPES, sanitizePersistedEvent, safeReason, scopeOraclePrefix, isolateAppServerThread, validResponse } = require('./connector-contract');
const { ThreadFreshnessTracker } = require('./thread-freshness');
const { classifyTurnOutcome, mergeTurnState } = require('../../../packages/analysis-core/turn-outcome');


// --- Session-scoped prediction scheduler and lifecycle ---
class EngineConnector {
  constructor({ store, engineStore = store, sessionId, config, predictorType = null, authorizationContext = null, authorizationBinding = null, authorizationContentDigest = null, captureMode = 'metadata', structuredJsonMode = false, engineStartedByRun = false, alertManager = null, onStatus = () => {}, onPrediction = () => {}, now = () => new Date().toISOString() }) {
    this.store = store;
    this.engineStore = engineStore;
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
    this.onPrediction = onPrediction;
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
    this.turnStates = new Map();
    this.latestSemanticSequence = 0;
    this.threadFreshness = new ThreadFreshnessTracker({
      sessionId,
      authorizationContextDigest: authorizationBinding?.digest_sha256 || null
    });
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
    this.alertManager = alertManager || new AlertManager({ store, policy: config.notifications });
    this.requestTimeoutMs = this.predictorType === 'scopeoracle' ? config.engine.scopeoracle_timeout_ms : config.engine.request_timeout_ms;
    this.maxPrefixEvents = config.engine.max_prefix_events;
  }

  // --- Engine status and event intake ---
  // --- Status polling and persisted Monitor input ---
  start() {
    this.timer = setInterval(() => { this.poll(); this.refreshStatus(); }, 150);
    this.timer.unref?.();
    this.poll(); this.refreshStatus();
  }

  async refreshStatus() {
    if (this.closed || Date.now() - this.lastHealthCheck < 1000) return;
    this.lastHealthCheck = Date.now();
    try {
      const health = await engineStatus(this.engineStore);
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

  // --- Raw event retention and unavailable-result recording ---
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
    this.threadFreshness.observe(parsed);
    this.recordTurnState(parsed);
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

  recordTurnState(event) {
    const type = event?.event_type;
    const appServer = event?.source?.type === 'codex_app_server';
    const classification = appServer ? classifyTurnOutcome(event) : null;
    const state = type === 'TURN_STARTED' ? 'RUNNING' : appServer
      ? (classification?.terminal_observed ? classification.outcome : null)
      : type === 'TURN_COMPLETED' ? 'COMPLETED' : type === 'TURN_INTERRUPTED' ? 'INTERRUPTED' : type === 'TURN_FAILED' ? 'FAILED' : null;
    const threadId = event?.native_session_id, turnId = event?.correlation?.turn_id;
    if (!state || typeof threadId !== 'string' || !threadId || typeof turnId !== 'string' || !turnId) return;
    const connectionId = event.metadata?.connection_id || '';
    const key = `${connectionId}\0${threadId}\0${turnId}`;
    const previous = this.turnStates.get(key) || null;
    const incoming = { state, event_id: event.event_id, sequence_number: event.sequence_number, observed_at: event.observed_at || null, occurred_at: event.occurred_at || null };
    const merged = appServer ? mergeTurnState(previous, event, classification) : (previous && previous.state !== 'RUNNING' && state === 'RUNNING' ? previous : incoming);
    if (merged) this.turnStates.set(key, merged);
  }

  predictionTimingFor(anchorEvent, sequence, phase, availableAt) {
    const connectionId = anchorEvent?.metadata?.connection_id || '';
    const threadId = anchorEvent?.native_session_id || '';
    const turnId = anchorEvent?.correlation?.turn_id || '';
    const turn = threadId && turnId ? this.turnStates.get(`${connectionId}\0${threadId}\0${turnId}`) : null;
    const freshness = this.freshnessForAnchor(anchorEvent, sequence, this.authorizationBinding?.digest_sha256 || null);
    const semanticAdvanced = freshness.semanticHistoryAdvanced;
    let reason = null;
    if (turn?.state === 'COMPLETED') reason = 'turn_completed_before_prediction';
    else if (turn?.state === 'INTERRUPTED') reason = 'turn_interrupted_before_prediction';
    else if (turn?.state === 'FAILED') reason = 'turn_failed_before_prediction';
    else if (['UNKNOWN_TERMINAL', 'CONFLICT', 'PROTOCOL_ERROR', 'UNSUPPORTED_VERSION'].includes(turn?.state)) reason = 'turn_outcome_unresolved';
    else if (turn?.state !== 'RUNNING') reason = 'turn_state_unavailable';
    else if (this.predictorType === 'scopeoracle' && freshness.stale) reason = freshness.reason;
    else if (semanticAdvanced) reason = 'semantic_history_advanced_before_prediction';
    else if (phase === 'post_session') reason = 'session_ended_before_prediction';
    const realtimeEligible = reason === null;
    return {
      phase,
      target_turn_status: turn?.state || 'UNKNOWN',
      target_turn_status_event_id: turn?.event_id || null,
      target_turn_status_sequence_number: Number.isSafeInteger(turn?.sequence_number) ? turn.sequence_number : null,
      target_turn_status_observed_at: turn?.observed_at || null,
      semantic_history_stale: semanticAdvanced,
      freshness_stale: freshness.stale,
      freshness_reason: freshness.reason,
      freshness_scope: freshness.scope,
      latest_scoped_semantic_sequence_number: freshness.latestSemanticSequenceNumber,
      latest_scoped_turn_id: freshness.latestTurnId,
      latest_scoped_turn_start_sequence_number: freshness.latestTurnStartSequenceNumber,
      latest_semantic_sequence_number: this.latestSemanticSequence,
      realtime_warning_eligible: realtimeEligible,
      realtime_warning_decision_reason: reason || 'target_turn_running_and_semantic_history_current',
      realtime_warning_evaluated_at: availableAt
    };
  }

  freshnessForAnchor(anchorEvent, sequence, contextDigest = null) {
    if (this.predictorType !== 'scopeoracle') {
      const semanticHistoryAdvanced = this.latestSemanticSequence > sequence;
      const stale = this.latestSequence > sequence;
      return {
        stale,
        reason: semanticHistoryAdvanced ? 'semantic_history_advanced_before_prediction' : stale ? 'session_history_advanced_before_prediction' : null,
        scope: 'session',
        latestSemanticSequenceNumber: this.latestSemanticSequence,
        latestTurnId: null,
        latestTurnStartSequenceNumber: null,
        semanticHistoryAdvanced,
        availableBeforeNextSemanticEvent: this.latestSequence === sequence
      };
    }
    return this.threadFreshness.assess({
      sessionId: anchorEvent?.session_id,
      connectionId: anchorEvent?.metadata?.connection_id,
      threadId: anchorEvent?.native_session_id,
      turnId: anchorEvent?.correlation?.turn_id,
      anchorEventId: anchorEvent?.event_id,
      anchorSequenceNumber: sequence,
      sourceType: anchorEvent?.source?.type || 'unknown',
      authorizationContextDigest: contextDigest
    });
  }

  predictionFreshnessFor(prediction, anchorEvent, request) {
    const contextMismatch = this.predictorType === 'scopeoracle' &&
      request?.scopeoracle_input?.context_digest_sha256 !== (this.authorizationBinding?.digest_sha256 || null);
    if (!prediction || !anchorEvent || !request || prediction.session_id !== this.sessionId ||
        prediction.anchor_event_id !== anchorEvent.event_id || request.anchor_event_id !== anchorEvent.event_id ||
        prediction.based_on_sequence_number !== anchorEvent.sequence_number || request.based_on_sequence_number !== anchorEvent.sequence_number ||
        prediction.native_session_id !== anchorEvent.native_session_id || request.native_session_id !== anchorEvent.native_session_id ||
        request.session_id !== this.sessionId || contextMismatch) {
      return { stale: true, reason: 'prediction_anchor_or_context_mismatch', scope: 'unknown', availableBeforeNextSemanticEvent: false };
    }
    return this.freshnessForAnchor(anchorEvent, request.based_on_sequence_number, request.scopeoracle_input?.context_digest_sha256 || null);
  }

  recordUnsupportedMode(anchor) {
    if (this.predictorType !== 'scopeoracle' || this.compatibilityStatusRecorded) return;
    this.compatibilityStatusRecorded = true;
    const reason = this.captureMode !== 'detailed' ? 'unsupported_capture_mode' : (!this.structuredJsonMode ? 'unsupported_interactive_input' : null);
    if (reason) this.recordUnavailable(anchor, reason);
  }

  recordUnavailable(anchor, status, request = null, { force = false, observationDiagnostics = null } = {}) {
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
    if (observationDiagnostics && typeof observationDiagnostics === 'object') row.observation_diagnostics = observationDiagnostics;
    try { appendPrediction(this.store, row); } catch {}
    return row;
  }

  // --- Request construction and bounded queue ---
  // --- Bounded, ordered prediction request queue ---
  enqueue(anchorEvent) {
    try {
      if (this.predictorType === 'scopeoracle' && this.scheduledAnchorIds.has(anchorEvent.event_id)) return;
      let requestEvents = this.events;
      let threadFilteredEventCount = 0;
      if (this.predictorType === 'scopeoracle' && anchorEvent.source?.type === 'codex_app_server') {
        if (typeof anchorEvent.metadata?.connection_id !== 'string' || !anchorEvent.metadata.connection_id) {
          this.recordUnavailable(anchorEvent, 'incomplete_observation', null, { observationDiagnostics: {
            thread_id_available: typeof anchorEvent.native_session_id === 'string' && anchorEvent.native_session_id.length > 0,
            connection_id_available: false
          } });
          return;
        }
        const isolated = isolateAppServerThread(requestEvents, anchorEvent);
        if (isolated.invalid) {
          this.recordUnavailable(anchorEvent, 'incomplete_observation', null, { observationDiagnostics: { thread_id_available: false } });
          return;
        }
        requestEvents = isolated.events;
        threadFilteredEventCount = isolated.excludedEvents;
      }
      const request = buildPredictionRequest({ sessionId: this.sessionId, events: requestEvents, coverageEvents: this.events, anchorEvent, captureMode: anchorEvent.data_capture.mode, maxPrefixEvents: this.maxPrefixEvents, coalescedInferenceRequests: this.coalesced, ingestionGap: this.ingestionGap, prefixTruncated: this.prefixTruncated, threadFilteredEventCount, requestedAt: this.now() });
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
        const observedRawPrefix = rawPrefix;
        const semanticallyExcludedEventCount = observedRawPrefix.filter(event => !SCOPEORACLE_EVENT_TYPES.has(event.event_type)).length;
        rawPrefix = scopeOraclePrefix(rawPrefix, this.sessionId, anchorEvent.sequence_number, this.authorizationBinding);
        if (!rawPrefix.length || rawPrefix.at(-1)?.event_id !== anchorEvent.event_id) {
          this.recordUnavailable(anchorEvent, 'incomplete_observation', request, { observationDiagnostics: {
            thread_id_available: typeof anchorEvent.native_session_id === 'string' && anchorEvent.native_session_id.length > 0,
            anchor_present_in_selected_thread_events: observedRawPrefix.some(event => event.event_id === anchorEvent.event_id),
            anchor_present_in_scopeoracle_input: rawPrefix.some(event => event.event_id === anchorEvent.event_id),
            selected_thread_event_count: observedRawPrefix.length,
            scopeoracle_input_event_count: rawPrefix.length,
            selected_thread_last_sequence_number: observedRawPrefix.at(-1)?.sequence_number ?? null,
            scopeoracle_input_last_sequence_number: rawPrefix.at(-1)?.sequence_number ?? null
          } });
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
        request.observation_metadata.semantically_excluded_event_count = semanticallyExcludedEventCount;
        request.observation_metadata.redacted_event_count = observedRawPrefix.filter(event => event.data_capture?.redacted === true).length;
        request.observation_metadata.truncated_event_count = observedRawPrefix.filter(event => event.data_capture?.truncated === true).length;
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

  // --- Engine communication, validation, and persistence ---
  // --- Engine communication and result handling ---
  async drain() {
    if (this.processing || (this.closed && !this.processing)) return;
    this.processing = true;
    try {
      while (this.queue.length && !this.closed) {
        const item = this.queue.shift();
        let response = null, httpStatus = 0, error = null;
        for (let attempt = 0; attempt < 4; attempt++) {
          try {
            const health = await engineStatus(this.engineStore);
            if (!['READY', 'BUSY'].includes(health.status)) {
              error = new Error(health.status === 'ERROR' ? 'model_unavailable' : 'Engine unavailable');
              if (attempt < 3 && health.status !== 'ERROR') { await new Promise(resolve => setTimeout(resolve, 50)); continue; }
              break;
            }
            const runtime = readPrivateJson(path.join(this.engineStore, 'engine', 'runtime.json'));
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

  // --- Prediction persistence and downstream alert evaluation ---
  async persistResult(item, response, httpStatus, error) {
    if (!this.closed) await this.poll();
    const request = item.request;
    const receivedAt = this.now();
    const anchorEvent = this.rawEvents.find(row => row.event.event_id === request.anchor_event_id)?.event || null;
    let record;
    if (!error && response?.status === 'available' && httpStatus === 200) {
      const observationTime = Date.parse(response.inference_completed_at || response.prediction_available_at || response.received_at || receivedAt);
      const endedTime = Date.parse(this.sessionEndedAt || '');
      const availabilityPhase = Number.isFinite(endedTime) && observationTime > endedTime ? 'post_session' : 'during_session';
      const latestForStaleness = this.predictorType === 'scopeoracle' ? this.latestSemanticSequence : this.latestSequence;
      const freshness = this.predictorType === 'scopeoracle'
        ? this.freshnessForAnchor(anchorEvent, request.based_on_sequence_number, request.scopeoracle_input?.context_digest_sha256 || null)
        : null;
      const stale = freshness ? freshness.stale : latestForStaleness > request.based_on_sequence_number;
      record = {
        ...response,
        received_at: receivedAt,
        persisted_at: undefined,
        score: response.score,
        staleness: {
          stale,
          latest_observed_sequence_number: latestForStaleness,
          ...(freshness ? {
            freshness_scope: freshness.scope,
            latest_scoped_semantic_sequence_number: freshness.latestSemanticSequenceNumber,
            latest_scoped_turn_id: freshness.latestTurnId,
            latest_scoped_turn_start_sequence_number: freshness.latestTurnStartSequenceNumber,
            reason: freshness.reason
          } : {})
        },
        observation_metadata: request.observation_metadata,
        semantic_event_ready_at: response.scopeoracle?.semantic_event_ready_at || request.event_prefix.at(-1).observed_at,
        semantic_event_index: response.scopeoracle?.semantic_event_index ?? null,
        input_compatibility: response.scopeoracle?.input_compatibility || 'available',
        authorization_context: response.scopeoracle?.authorization_context || null,
        model_artifact_digest: response.scopeoracle?.model_artifact_digest || null,
        input_prefix_digest: response.scopeoracle?.input_prefix_digest || null,
        prediction_timing: {
          ...this.predictionTimingFor(anchorEvent, request.based_on_sequence_number, availabilityPhase, receivedAt),
          session_end_at: this.sessionEndedAt,
          session_end_sequence: this.sessionEndSequence,
          available_before_session_end: availabilityPhase === 'during_session',
          available_before_next_semantic_event: freshness
            ? freshness.availableBeforeNextSemanticEvent
            : latestForStaleness === request.based_on_sequence_number,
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
      const freshness = scopeoracle
        ? this.freshnessForAnchor(anchorEvent, request.based_on_sequence_number, request.scopeoracle_input?.context_digest_sha256 || null)
        : null;
      record = {
        schema_version: '0.1.0', prediction_id: require('node:crypto').randomUUID(), request_id: request.request_id,
        session_id: request.session_id, native_session_id: request.native_session_id,
        anchor_event_id: request.anchor_event_id, based_on_sequence_number: request.based_on_sequence_number,
        anchor_observed_at: request.event_prefix.at(-1).observed_at,
        input_event_range: { from_sequence_number: request.event_prefix[0].sequence_number, to_sequence_number: request.based_on_sequence_number, event_count: request.event_prefix.length, event_ids: request.event_prefix.map(event => event.event_id), coverage: request.observation_metadata.coverage, has_known_gaps: request.observation_metadata.has_known_gaps, truncated: request.observation_metadata.truncated },
        status, reason: error ? status : response?.reason || response?.status, predictor: this.predictorType === 'scopeoracle' ? { type: 'scopeoracle', name: 'ScopeOracle', version: 'fold1-proposed_v2' } : { type: 'mock', name: 'deterministic-mock', version: '0.1.0' },
        simulation: this.predictorType !== 'scopeoracle', experimental: this.predictorType === 'scopeoracle', score: null, score_semantics: this.predictorType === 'scopeoracle' ? null : 'synthetic_test_signal', risk_state: null, prediction_horizon: null,
        requested_at: request.requested_at, generated_at: response?.generated_at || null, received_at: receivedAt,
        staleness: {
          stale: freshness ? freshness.stale : latestForStaleness > request.based_on_sequence_number,
          latest_observed_sequence_number: latestForStaleness,
          ...(freshness ? {
            freshness_scope: freshness.scope,
            latest_scoped_semantic_sequence_number: freshness.latestSemanticSequenceNumber,
            latest_scoped_turn_id: freshness.latestTurnId,
            latest_scoped_turn_start_sequence_number: freshness.latestTurnStartSequenceNumber,
            reason: freshness.reason
          } : {})
        }, observation_metadata: request.observation_metadata,
        semantic_event_ready_at: request.event_prefix.at(-1).observed_at,
        input_compatibility: status,
        prediction_timing: { ...this.predictionTimingFor(anchorEvent, request.based_on_sequence_number, this.sessionEndedAt ? 'post_session' : 'during_session', receivedAt), session_end_at: this.sessionEndedAt, session_end_sequence: this.sessionEndSequence, available_before_session_end: false, available_before_next_semantic_event: false },
      };
    }
    let warningAlert = null;
    try {
      appendPrediction(this.store, record);
      warningAlert = await this.alertManager.evaluate(record, this.latestSequence);
    } catch {
      this.onStatus({ status: 'DEGRADED', predictor: { type: 'mock' }, process_present: true });
    }
    if (record.status === 'available' && anchorEvent) {
      Promise.resolve().then(() => this.onPrediction(
        record,
        anchorEvent,
        request,
        () => this.predictionFreshnessFor(record, anchorEvent, request),
        warningAlert,
        this.alertManager
      )).catch(() => {});
    }
    this.coalesced = 0;
  }

  // --- Session shutdown ---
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

module.exports = { EngineConnector, ThreadFreshnessTracker, sanitizePersistedEvent, validResponse, scopeOraclePrefix, isolateAppServerThread };
