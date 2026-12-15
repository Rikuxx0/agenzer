'use strict';

/**
 * Tracks semantic progress for the exact input scope used by a prediction.
 * Session sequence numbers remain global; only freshness comparisons are
 * scoped to a Connection, native Thread, and authorization context.
 */
class ThreadFreshnessTracker {
  constructor({ sessionId, authorizationContextDigest = null }) {
    this.sessionId = sessionId;
    this.authorizationContextDigest = authorizationContextDigest;
    this.latestSemanticSequence = new Map();
    this.latestTurnStart = new Map();
  }

  identity({ session_id: sessionId, source, native_session_id: threadId, metadata } = {}) {
    if (sessionId !== this.sessionId) return null;
    const sourceType = source?.type || 'unknown';
    if (sourceType === 'codex_app_server' && (typeof threadId !== 'string' || !threadId)) return null;
    const connectionId = metadata?.connection_id;
    if (typeof connectionId !== 'string' || !connectionId) return null;
    // Exec JSON has no App Server Thread, so preserve its former session scope.
    const scopeId = sourceType === 'codex_app_server' ? threadId : (threadId || 'session');
    const contextDigest = this.authorizationContextDigest || 'no-authorization-context';
    return {
      key: `${sessionId}\0${connectionId}\0${scopeId}\0${contextDigest}`,
      scope: sourceType === 'codex_app_server' ? 'connection_thread_context' : 'connection_session_context'
    };
  }

  observe(event) {
    const identity = this.identity(event);
    if (!identity || !Number.isSafeInteger(event.sequence_number)) return;
    if (event.event_type === 'AGENT_RESPONSE') {
      this.latestSemanticSequence.set(identity.key, event.sequence_number);
    }
    if (event.event_type === 'TURN_STARTED') {
      const turnId = event.correlation?.turn_id;
      if (typeof turnId === 'string' && turnId) {
        this.latestTurnStart.set(identity.key, { turnId, sequenceNumber: event.sequence_number });
      }
    }
  }

  assess({ sessionId, connectionId, threadId, turnId, anchorEventId, anchorSequenceNumber, sourceType = 'unknown', authorizationContextDigest = null } = {}) {
    const contextMismatch = this.authorizationContextDigest !== null && authorizationContextDigest !== this.authorizationContextDigest;
    const identity = this.identity({
      session_id: sessionId,
      source: { type: sourceType },
      native_session_id: threadId || null,
      metadata: { connection_id: connectionId }
    });
    const invalidAnchor = sessionId !== this.sessionId || typeof connectionId !== 'string' || !connectionId ||
      typeof turnId !== 'string' || !turnId || typeof anchorEventId !== 'string' || !anchorEventId ||
      !Number.isSafeInteger(anchorSequenceNumber) || anchorSequenceNumber < 1 || !identity;
    if (contextMismatch || invalidAnchor) {
      return {
        stale: true,
        reason: contextMismatch ? 'authorization_context_mismatch' : 'freshness_identity_unavailable',
        scope: identity?.scope || 'unknown',
        latestSemanticSequenceNumber: null,
        latestTurnId: null,
        latestTurnStartSequenceNumber: null,
        semanticHistoryAdvanced: false,
        availableBeforeNextSemanticEvent: false
      };
    }

    const latestSemanticSequenceNumber = this.latestSemanticSequence.get(identity.key) || 0;
    const latestTurn = this.latestTurnStart.get(identity.key) || null;
    const semanticHistoryAdvanced = latestSemanticSequenceNumber > anchorSequenceNumber;
    const turnTransitioned = Boolean(latestTurn && latestTurn.sequenceNumber > anchorSequenceNumber && latestTurn.turnId !== turnId);
    const anchorTurnMismatch = Boolean(latestTurn && latestTurn.sequenceNumber <= anchorSequenceNumber && latestTurn.turnId !== turnId);
    const reason = semanticHistoryAdvanced ? 'semantic_history_advanced_before_prediction' :
      turnTransitioned ? 'turn_transition_after_anchor' :
        anchorTurnMismatch ? 'anchor_turn_mismatch' : null;
    return {
      stale: reason !== null,
      reason,
      scope: identity.scope,
      latestSemanticSequenceNumber,
      latestTurnId: latestTurn?.turnId || null,
      latestTurnStartSequenceNumber: latestTurn?.sequenceNumber || null,
      semanticHistoryAdvanced,
      availableBeforeNextSemanticEvent: !semanticHistoryAdvanced && !turnTransitioned && !anchorTurnMismatch && latestSemanticSequenceNumber === anchorSequenceNumber
    };
  }
}

module.exports = { ThreadFreshnessTracker };
