'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DEFAULTS = Object.freeze({ config_version: '0.1.0', capture: { default_mode: 'metadata', redaction_enabled: true, raw_event_retention: false }, monitor: { session_scoped: true }, storage: { retention_days: 30 }, inspector: { host: '127.0.0.1', auto_open: true }, agents: { codex: { instrumentation: 'auto', daemon_mode: 'native' } }, engine: { enabled: false, predictor: null, request_timeout_ms: 2000, scopeoracle_timeout_ms: 30000, scopeoracle_model_id: 'legacy', queue_capacity: 64, max_prefix_events: 128 }, prediction: { enabled: false, allow_mock: false }, controller: { enabled: false, enforcement_enabled: false, interruption_enabled: false, policy: null }, notifications: { enabled: false, allow_simulated_alerts: false, allow_scopeoracle_notifications: false, score_threshold: 0.7, cooldown_seconds: 60, notify_on_threshold_crossing: true, suppress_stale_predictions: true } });

function configPath(env = process.env) { return path.resolve(env.AGENZER_CONFIG || path.join(os.homedir(), '.config', 'agenzer', 'config.json')); }

function mergeDefaults(parsed) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('configuration root must be an object');
  return { ...DEFAULTS, ...parsed,
    capture: { ...DEFAULTS.capture, ...parsed.capture }, monitor: { ...DEFAULTS.monitor, ...parsed.monitor },
    storage: { ...DEFAULTS.storage, ...parsed.storage }, inspector: { ...DEFAULTS.inspector, ...parsed.inspector },
    agents: { ...DEFAULTS.agents, ...parsed.agents, codex: { ...DEFAULTS.agents.codex, ...parsed.agents?.codex } },
    engine: { ...DEFAULTS.engine, ...parsed.engine }, prediction: { ...DEFAULTS.prediction, ...parsed.prediction },
    controller: { ...DEFAULTS.controller, ...parsed.controller }, notifications: { ...DEFAULTS.notifications, ...parsed.notifications } };
}

function validateConfig(parsed) {
  const result = mergeDefaults(parsed);
  if (result.config_version !== DEFAULTS.config_version) throw new Error(`unsupported config_version: ${result.config_version}`);
  if (!['metadata', 'detailed'].includes(result.capture.default_mode)) throw new Error('capture.default_mode must be metadata or detailed');
  if (!Number.isInteger(result.storage.retention_days) || result.storage.retention_days < 0) throw new Error('storage.retention_days must be a non-negative integer');
  if (result.inspector.host !== '127.0.0.1') throw new Error('inspector.host is fixed to 127.0.0.1');
  if (result.capture.redaction_enabled !== true) throw new Error('capture.redaction_enabled must remain true');
  if (result.capture.raw_event_retention !== false) throw new Error('raw event retention is not supported');
  if (result.monitor.session_scoped !== true) throw new Error('monitor.session_scoped must remain true');
  if (typeof result.inspector.auto_open !== 'boolean') throw new Error('inspector.auto_open must be boolean');
  if (result.agents.codex.instrumentation !== 'auto' || result.agents.codex.daemon_mode !== 'native') throw new Error('only Codex instrumentation=auto and daemon_mode=native are currently supported');
  if (typeof result.engine.enabled !== 'boolean' || ![null, 'mock', 'scopeoracle'].includes(result.engine.predictor)) throw new Error('engine.enabled must be boolean and engine.predictor must be null, mock, or scopeoracle');
  if (result.engine.enabled && result.engine.predictor === null) throw new Error('engine.enabled requires engine.predictor=mock or scopeoracle');
  if (!Number.isInteger(result.engine.request_timeout_ms) || result.engine.request_timeout_ms < 100 || result.engine.request_timeout_ms > 30000) throw new Error('engine.request_timeout_ms must be between 100 and 30000');
  if (!Number.isInteger(result.engine.scopeoracle_timeout_ms) || result.engine.scopeoracle_timeout_ms < 100 || result.engine.scopeoracle_timeout_ms > 30000) throw new Error('engine.scopeoracle_timeout_ms must be between 100 and 30000');
  if (typeof result.engine.scopeoracle_model_id !== 'string' || !/^[a-z][a-z0-9._-]{0,63}$/.test(result.engine.scopeoracle_model_id)) throw new Error('engine.scopeoracle_model_id must be a registered model ID');
  if (!Number.isInteger(result.engine.queue_capacity) || result.engine.queue_capacity < 1 || result.engine.queue_capacity > 1024) throw new Error('engine.queue_capacity must be between 1 and 1024');
  if (!Number.isInteger(result.engine.max_prefix_events) || result.engine.max_prefix_events < 1 || result.engine.max_prefix_events > 128) throw new Error('engine.max_prefix_events must be between 1 and 128');
  for (const key of ['enabled', 'allow_mock']) if (typeof result.prediction[key] !== 'boolean') throw new Error(`prediction.${key} must be boolean`);
  if (typeof result.controller.enabled !== 'boolean' || typeof result.controller.enforcement_enabled !== 'boolean' || typeof result.controller.interruption_enabled !== 'boolean') throw new Error('controller enabled settings must be boolean');
  if (result.controller.enforcement_enabled && !result.controller.enabled) throw new Error('controller.enforcement_enabled requires controller.enabled=true');
  if (result.controller.policy !== null) {
    const p = result.controller.policy;
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    if (!p || typeof p !== 'object' || Array.isArray(p) || Object.keys(p).sort().join(',') !== 'context_digest_sha256,denied_create_targets,permitted_create_targets,policy_id,policy_source,policy_version') throw new Error('controller.policy has unsupported fields');
    if (!uuid.test(p.policy_id || '') || !Number.isSafeInteger(p.policy_version) || p.policy_version < 1 || p.policy_source !== 'user_supplied' || !/^[0-9a-f]{64}$/.test(p.context_digest_sha256 || '')) throw new Error('controller policy identity, version, source, or context digest is invalid');
    for (const key of ['permitted_create_targets', 'denied_create_targets']) {
      if (!Array.isArray(p[key]) || p[key].length > 128 || p[key].some(target => typeof target !== 'string' || !path.isAbsolute(target) || path.resolve(target) !== target || target.includes('\\0') || target.split(path.sep).some(part => part === '.' || part === '..'))) throw new Error(`controller.policy.${key} must contain canonical absolute paths`);
    }
    if (p.permitted_create_targets.some(target => p.denied_create_targets.includes(target))) throw new Error('controller policy has conflicting target rules');
  }
  if (result.controller.enforcement_enabled && !result.controller.policy) throw new Error('controller enforcement requires an explicit user-supplied policy');
  for (const key of ['enabled', 'allow_simulated_alerts', 'allow_scopeoracle_notifications', 'notify_on_threshold_crossing', 'suppress_stale_predictions']) if (typeof result.notifications[key] !== 'boolean') throw new Error(`notifications.${key} must be boolean`);
  if (typeof result.notifications.score_threshold !== 'number' || !Number.isFinite(result.notifications.score_threshold) || result.notifications.score_threshold < 0 || result.notifications.score_threshold > 1) throw new Error('notifications.score_threshold must be finite and between 0 and 1');
  if (!Number.isInteger(result.notifications.cooldown_seconds) || result.notifications.cooldown_seconds < 0 || result.notifications.cooldown_seconds > 3600) throw new Error('notifications.cooldown_seconds must be between 0 and 3600');
  if (result.prediction.enabled && result.prediction.allow_mock && (!result.engine.enabled || result.engine.predictor !== 'mock')) throw new Error('enabled mock prediction requires engine.enabled=true and engine.predictor=mock');
  if (result.notifications.allow_scopeoracle_notifications && !result.notifications.enabled) throw new Error('ScopeOracle notifications require notifications.enabled=true');
  return result;
}

function loadConfig(env = process.env) {
  const file = configPath(env);
  try { return validateConfig(JSON.parse(fs.readFileSync(file, 'utf8'))); }
  catch (error) { if (error.code === 'ENOENT') return structuredClone(DEFAULTS); throw new Error(`cannot read AgenZer config: ${error.message}`); }
}

module.exports = { DEFAULTS, configPath, loadConfig, validateConfig, mergeDefaults };
