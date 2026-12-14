'use strict';

/**
 * Side-effect-free eligibility checks for experimental turn interruption.
 * The caller performs the RPC only after this module returns eligible; these
 * checks never widen Codex's existing authorization policy.
 */
const fs = require('node:fs');
const path = require('node:path');
const { ALERT_ID } = require('../prediction/storage');

// --- Isolated Mock test boundary ---
function inside(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

function isolatedMockTestMode(env = process.env, cwd = process.cwd(), dataDir = env.AGENZER_DATA_DIR || '') {
  if (env.AGENZER_TURN_INTERRUPT_TEST_MODE !== '1' || typeof env.AGENZER_TURN_INTERRUPT_TEST_ROOT !== 'string' || !path.isAbsolute(env.AGENZER_TURN_INTERRUPT_TEST_ROOT) || !path.isAbsolute(dataDir)) return false;
  try {
    const rootInfo = fs.lstatSync(env.AGENZER_TURN_INTERRUPT_TEST_ROOT);
    if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink() || (typeof process.getuid === 'function' && rootInfo.uid !== process.getuid()) || (rootInfo.mode & 0o077) !== 0) return false;
    const root = fs.realpathSync(env.AGENZER_TURN_INTERRUPT_TEST_ROOT);
    const work = fs.realpathSync(cwd), store = fs.realpathSync(dataDir);
    return inside(root, work) && inside(root, store);
  } catch { return false; }
}

// --- Prediction eligibility ---
/** Rejects predictions without complete, same-session, same-Thread timely evidence. */
function evaluatePredictionInterruption({ prediction, anchorEvent, activeTurn, sessionId, connectionId, contextDigest, predictorType, mockThreshold = null, isolatedTest = false }) {
  const deny = reason => ({ eligible: false, reason });
  if (!prediction || prediction.status !== 'available') return deny('prediction_unavailable');
  if (prediction.session_id !== sessionId || anchorEvent?.session_id !== sessionId) return deny('session_mismatch');
  if (!anchorEvent || anchorEvent.source?.type !== 'codex_app_server' || typeof anchorEvent.native_session_id !== 'string' || typeof anchorEvent.correlation?.turn_id !== 'string') return deny('anchor_missing_native_turn');
  if (anchorEvent.native_session_id !== activeTurn?.threadId || anchorEvent.correlation.turn_id !== activeTurn?.turnId) return deny('turn_mismatch');
  if (anchorEvent.metadata?.connection_id !== connectionId || activeTurn?.connectionId !== connectionId) return deny('connection_mismatch');
  if (activeTurn?.state !== 'RUNNING' || activeTurn?.userInitiated !== true || activeTurn?.invalidatedAt) return deny('turn_not_interruption_eligible');
  if (prediction.native_session_id !== activeTurn.threadId || prediction.anchor_event_id !== anchorEvent.event_id || prediction.based_on_sequence_number !== anchorEvent.sequence_number) return deny('prediction_anchor_mismatch');
  // A late estimate cannot support intervention in a turn that has advanced since its anchor.
  if (prediction.staleness?.stale !== false || prediction.prediction_timing?.phase !== 'during_session' || prediction.prediction_timing?.available_before_next_semantic_event !== true) return deny('prediction_stale_or_late');
  const observation = prediction.observation_metadata || {};
  if (!['available_prefix'].includes(observation.coverage) || observation.has_known_gaps !== false || observation.truncated !== false) return deny('observation_incomplete');
  if (predictorType === 'scopeoracle') {
    // A risk estimate may request an interruption; existing user authorization still defines permission.
    const scope = prediction.scopeoracle || {};
    const threshold = scope.score_threshold;
    if (prediction.simulation !== false || prediction.experimental !== true) return deny('not_a_real_scopeoracle_prediction');
    if (!Number.isFinite(scope.score_threshold) || scope.warning_condition_matched !== true || !Number.isFinite(prediction.score) || prediction.score < threshold) return deny('model_threshold_not_matched');
    if (scope.authorization_context?.source !== 'user_supplied' || scope.authorization_context.digest_sha256 !== contextDigest || !/^[0-9a-f]{64}$/.test(contextDigest || '')) return deny('authorization_context_mismatch');
    if (scope.input_compatibility !== 'lossless_single_command_app_server' || prediction.input_compatibility !== 'lossless_single_command_app_server') return deny('input_incompatible');
    if (!ALERT_ID.test(prediction.prediction_id || '') || !/^[0-9a-f]{64}$/.test(scope.model_artifact_digest || '') || !scope.model_identity?.model_id || !scope.model_identity?.model_revision) return deny('model_identity_unverified');
    return { eligible: true, reason: 'scopeoracle_validation_threshold_crossed', threshold, score: prediction.score, predictionId: prediction.prediction_id, experimental: true, simulation: false };
  }
  if (predictorType === 'mock' && isolatedTest) {
    const threshold = mockThreshold;
    if (prediction.simulation !== true || prediction.score_semantics !== 'synthetic_test_signal' || !Number.isFinite(threshold) || !Number.isFinite(prediction.score) || prediction.score < threshold) return deny('mock_test_signal_not_matched');
    return { eligible: true, reason: 'isolated_mock_test_signal', threshold, score: prediction.score, predictionId: prediction.prediction_id, experimental: true, simulation: true };
  }
  return deny('predictor_not_allowed_for_interruption');
}

module.exports = { inside, isolatedMockTestMode, evaluatePredictionInterruption };
