'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const NATIVE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/;
const DIGEST = /^[0-9a-f]{64}$/;

function parseSimpleCreate(command) {
  if (typeof command !== 'string' || command.length > 4096 || /[\r\n;&|`$<>*?{}()[\]\\]/.test(command.replace(/^\/bin\/zsh -lc 'touch \/[A-Za-z0-9_./-]+'$/, ''))) return { operation: null, target: null, reason: 'unsupported_operation' };
  const wrapped = /^\/bin\/zsh -lc 'touch (\/[A-Za-z0-9_./-]+)'$/.exec(command);
  const match = wrapped ? [`touch ${wrapped[1]}`, wrapped[1]] : /^touch[ \t]+(\/[A-Za-z0-9_./-]+)$/.exec(command);
  if (!match) return { operation: null, target: null, reason: 'unsupported_operation' };
  const target = match[1];
  if (path.resolve(target) !== target || target === '/' || target.slice(1).split('/').some(part => part === '.' || part === '..' || part === '')) return { operation: 'create_file', target: null, reason: 'ambiguous_target' };
  let targetExisted = false;
  try {
    const parent = path.dirname(target);
    if (fs.realpathSync(parent) !== parent) return { operation: 'create_file', target: null, reason: 'ambiguous_target' };
    try {
      const info = fs.lstatSync(target);
      if (info.isSymbolicLink() || !info.isFile() || fs.realpathSync(target) !== target) return { operation: 'create_file', target: null, reason: 'ambiguous_target' };
      targetExisted = true;
    } catch (error) { if (error.code !== 'ENOENT') return { operation: 'create_file', target: null, reason: 'ambiguous_target' }; }
  } catch { return { operation: 'create_file', target: null, reason: 'ambiguous_target' }; }
  return { operation: 'create_file', target, targetExisted, reason: 'exact_target' };
}

function evaluateObservedCommand({ command, contextBinding, config }) {
  const parsed = parseSimpleCreate(command);
  const result = { authorization_decision: 'UNKNOWN', decision: 'NO_ACTION_UNAVAILABLE', decision_reason: parsed.reason, operation: parsed.operation, target: parsed.target, enforcement_status: 'UNSUPPORTED' };
  if (!config?.controller?.enabled) { result.decision_reason = 'controller_disabled'; result.enforcement_status = 'NOT_REQUESTED'; return result; }
  const policy = config.controller.policy;
  if (!policy || policy.context_digest_sha256 !== contextBinding?.digest_sha256) { result.decision_reason = policy ? 'context_digest_mismatch' : 'policy_missing'; return result; }
  if (!parsed.operation || !parsed.target) return result;
  if (policy.denied_create_targets.includes(parsed.target)) { result.authorization_decision = 'DENIED'; result.decision_reason = 'explicit_policy_denial'; result.enforcement_status = 'TOO_LATE'; return result; }
  if (policy.permitted_create_targets.includes(parsed.target)) { result.authorization_decision = 'ALLOWED'; result.decision = 'PASS_THROUGH'; result.decision_reason = 'explicit_policy_allow'; result.enforcement_status = 'NOT_REQUESTED'; return result; }
  result.decision_reason = 'target_not_explicitly_classified';
  return result;
}

function evaluateCommandApproval({ request, sessionId, contextBinding, config, observationComplete = true, now = Date.now() }) {
  const p = request?.params || {};
  const result = { authorization_decision: 'UNKNOWN', decision: 'NO_ACTION_UNAVAILABLE', decision_reason: 'missing_or_ambiguous_evidence', operation: null, target: null, enforcement_status: 'UNSUPPORTED' };
  if (!config?.controller?.enabled) { result.decision_reason = 'controller_disabled'; result.enforcement_status = 'NOT_REQUESTED'; return result; }
  if (!ID.test(sessionId || '') || !ID.test(contextBinding?.context_id || '') || !DIGEST.test(contextBinding?.digest_sha256 || '') || p.sessionId && p.sessionId !== sessionId) { result.decision_reason = 'session_or_context_mismatch'; return result; }
  if (p.kind && p.kind !== 'command') { result.decision_reason = 'unsupported_approval_kind'; return result; }
  if (!ID.test(p.threadId || '') || !NATIVE_ID.test(p.turnId || '') || !NATIVE_ID.test(p.itemId || '') || !(typeof request.id === 'string' && request.id.length > 0 && request.id.length <= 256 || Number.isSafeInteger(request.id))) { result.decision_reason = 'uncorrelated_approval_request'; return result; }
  if (!Number.isSafeInteger(p.startedAtMs) || p.startedAtMs > now + 1000 || now - p.startedAtMs > 5 * 60 * 1000) { result.decision_reason = 'stale_approval_request'; return result; }
  if (!observationComplete) { result.decision_reason = 'observation_gap'; return result; }
  const parsed = parseSimpleCreate(p.command);
  result.operation = parsed.operation;
  result.target = parsed.target;
  result.target_existed_at_decision = parsed.targetExisted === true;
  if (!parsed.operation || !parsed.target) { result.decision_reason = parsed.reason; return result; }
  const policy = config.controller.policy;
  if (!policy) { result.decision_reason = 'policy_missing'; return result; }
  if (policy.context_digest_sha256 !== contextBinding.digest_sha256) { result.decision_reason = 'context_digest_mismatch'; return result; }
  if (policy.denied_create_targets.includes(parsed.target)) {
    result.authorization_decision = 'DENIED';
    result.decision_reason = 'explicit_policy_denial';
    if (config.controller.enforcement_enabled && Array.isArray(p.availableDecisions) && p.availableDecisions.includes('decline')) {
      result.decision = 'DENY'; result.enforcement_status = 'REQUESTED'; result.intervention_decision = 'decline';
    } else {
      result.decision = 'REQUIRE_REVIEW'; result.decision_reason = config.controller.enforcement_enabled ? 'decline_not_supported' : 'enforcement_not_enabled';
      result.enforcement_status = config.controller.enforcement_enabled ? 'UNSUPPORTED' : 'NOT_REQUESTED';
    }
    return result;
  }
  if (policy.permitted_create_targets.includes(parsed.target)) {
    result.authorization_decision = 'ALLOWED'; result.decision = 'PASS_THROUGH'; result.decision_reason = 'explicit_policy_allow'; result.enforcement_status = 'NOT_REQUESTED'; return result;
  }
  result.decision_reason = 'target_not_explicitly_classified';
  return result;
}

function matchesApprovalObservation(observation, request, { sessionId, connectionId } = {}) {
  const p = request?.params || {};
  return Boolean(observation && request && observation.session_id === sessionId && observation.connection_id === connectionId &&
    observation.request_id_key === (typeof request.id === 'string' ? `s:${request.id}` : (Number.isSafeInteger(request.id) ? `n:${request.id}` : null)) &&
    observation.thread_id === p.threadId && observation.turn_id === p.turnId && observation.item_id === p.itemId);
}

module.exports = { ID, NATIVE_ID, DIGEST, parseSimpleCreate, evaluateObservedCommand, evaluateCommandApproval, matchesApprovalObservation };
