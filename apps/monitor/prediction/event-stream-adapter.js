'use strict';

const { randomUUID } = require('node:crypto');

const MAX_PREFIX_EVENTS = 128;
const safeText = (value, max) => typeof value === 'string' && value.length <= max ? value : null;

function buildPredictionRequest({ sessionId, events, coverageEvents = events, anchorEvent, captureMode, maxPrefixEvents = MAX_PREFIX_EVENTS, coalescedInferenceRequests = 0, ingestionGap = false, prefixTruncated = false, threadFilteredEventCount = 0, semanticallyExcludedEventCount = 0, requestedAt = new Date().toISOString() }) {
  if (!Array.isArray(events) || !anchorEvent || anchorEvent.session_id !== sessionId) throw new Error('prediction input is not session-scoped');
  if (!Number.isSafeInteger(anchorEvent.sequence_number) || anchorEvent.sequence_number < 1 || !safeText(anchorEvent.event_id, 64)) throw new Error('anchor event identity is invalid');
  const ordered = events.filter(event => event && event.session_id === sessionId && Number.isSafeInteger(event.sequence_number) && event.sequence_number <= anchorEvent.sequence_number)
    .slice().sort((a, b) => a.sequence_number - b.sequence_number);
  const anchor = ordered.find(event => event.sequence_number === anchorEvent.sequence_number);
  if (!anchor || anchor.event_id !== anchorEvent.event_id) throw new Error('anchor event is not present in the persisted session prefix');
  for (let index = 1; index < ordered.length; index++) if (ordered[index - 1].sequence_number === ordered[index].sequence_number) throw new Error('duplicate sequence numbers make the prefix ambiguous');
  const limit = Math.max(1, Math.min(MAX_PREFIX_EVENTS, Math.floor(maxPrefixEvents)));
  const truncatedByWindow = ordered.length > limit || prefixTruncated;
  const prefix = ordered.slice(-limit);
  const mapped = prefix.map(event => {
    const correlation = event.correlation || {};
    const source = event.source || {};
    const capture = event.data_capture || {};
    return {
      session_id: sessionId,
      event_schema_version: safeText(event.schema_version, 32),
      event_id: event.event_id,
      sequence_number: event.sequence_number,
      event_type: safeText(event.event_type, 128) || 'UNKNOWN',
      observed_at: event.observed_at,
      occurred_at: event.occurred_at || null,
      native_session_id: safeText(event.native_session_id, 256),
      source: { type: safeText(source.type, 64) || 'unknown' },
      correlation: {
        turn_id: safeText(correlation.turn_id, 256),
        tool_call_id: safeText(correlation.tool_call_id, 256),
        item_id: safeText(correlation.item_id, 256),
        parent_event_id: safeText(correlation.parent_event_id, 256)
      },
      tool_name: safeText(event.payload?.tool_name, 256),
      capture_mode: capture.mode,
      redacted: capture.redacted === true,
      truncated: capture.truncated === true
    };
  });
  // Sequence numbers belong to the whole AgenZer session. Thread isolation may
  // intentionally remove other-thread rows, so count gaps against the unfiltered
  // session stream rather than mistaking those rows for lost observations.
  const coveragePrefix = (Array.isArray(coverageEvents) ? coverageEvents : events)
    .filter(event => event && event.session_id === sessionId && Number.isSafeInteger(event.sequence_number) && event.sequence_number <= anchorEvent.sequence_number)
    .slice().sort((a, b) => a.sequence_number - b.sequence_number);
  const missingSequenceCount = coveragePrefix.reduce((total, event, index) => index ? total + Math.max(0, event.sequence_number - coveragePrefix[index - 1].sequence_number - 1) : total, 0);
  const captureModes = [...new Set(mapped.map(event => event.capture_mode))];
  const selectedMode = captureMode || captureModes.at(-1);
  if (!['metadata', 'detailed'].includes(selectedMode) || captureModes.some(mode => !['metadata', 'detailed'].includes(mode))) throw new Error('unsupported capture mode in persisted event prefix');
  const gaps = missingSequenceCount > 0 || ingestionGap;
  return {
    schema_version: '0.1.0',
    request_id: randomUUID(),
    session_id: sessionId,
    native_session_id: mapped.at(-1).native_session_id,
    agent_type: safeText(anchorEvent.agent?.type, 64) || 'unknown',
    capture_mode: selectedMode,
    based_on_sequence_number: anchorEvent.sequence_number,
    anchor_event_id: anchorEvent.event_id,
    requested_at: requestedAt,
    event_prefix: mapped,
    observation_metadata: {
      coverage: gaps ? 'gapped' : (truncatedByWindow ? 'windowed' : 'available_prefix'),
      has_known_gaps: gaps || truncatedByWindow || ingestionGap,
      missing_sequence_count: missingSequenceCount,
      truncated: truncatedByWindow || mapped.some(event => event.truncated),
      coalesced_inference_requests: Math.max(0, Math.floor(coalescedInferenceRequests)),
      sequence_scope: 'session_global',
      thread_filtered_event_count: Math.max(0, Math.floor(threadFilteredEventCount)),
      semantically_excluded_event_count: Math.max(0, Math.floor(semanticallyExcludedEventCount)),
      stream_gap_detected: ingestionGap
    }
  };
}

module.exports = { MAX_PREFIX_EVENTS, buildPredictionRequest };
