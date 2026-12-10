'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const DEFAULTS = Object.freeze({ config_version: '0.1.0', capture: { default_mode: 'metadata', redaction_enabled: true, raw_event_retention: false }, monitor: { session_scoped: true }, storage: { retention_days: 30 }, inspector: { host: '127.0.0.1', auto_open: true }, agents: { codex: { instrumentation: 'auto', daemon_mode: 'native' } } });
function configPath(env = process.env) { return path.resolve(env.AGENZER_CONFIG || path.join(os.homedir(), '.config', 'agenzer', 'config.json')); }
function loadConfig(env = process.env) {
  const file = configPath(env);
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('configuration root must be an object');
    const result = { ...DEFAULTS, ...parsed, capture: { ...DEFAULTS.capture, ...parsed.capture }, monitor: { ...DEFAULTS.monitor, ...parsed.monitor }, storage: { ...DEFAULTS.storage, ...parsed.storage }, inspector: { ...DEFAULTS.inspector, ...parsed.inspector }, agents: { ...DEFAULTS.agents, ...parsed.agents, codex: { ...DEFAULTS.agents.codex, ...parsed.agents?.codex } } };
    if (result.config_version !== DEFAULTS.config_version) throw new Error(`unsupported config_version: ${result.config_version}`);
    if (!['metadata', 'detailed'].includes(result.capture.default_mode)) throw new Error('capture.default_mode must be metadata or detailed');
    if (!Number.isInteger(result.storage.retention_days) || result.storage.retention_days < 0) throw new Error('storage.retention_days must be a non-negative integer');
    if (result.inspector.host !== '127.0.0.1') throw new Error('inspector.host is fixed to 127.0.0.1');
    if (result.capture.redaction_enabled !== true) throw new Error('capture.redaction_enabled must remain true');
    if (result.capture.raw_event_retention !== false) throw new Error('raw event retention is not supported');
    if (result.monitor.session_scoped !== true) throw new Error('monitor.session_scoped must remain true');
    if (typeof result.inspector.auto_open !== 'boolean') throw new Error('inspector.auto_open must be boolean');
    if (result.agents.codex.instrumentation !== 'auto' || result.agents.codex.daemon_mode !== 'native') throw new Error('only Codex instrumentation=auto and daemon_mode=native are currently supported');
    return result;
  } catch (error) { if (error.code === 'ENOENT') return structuredClone(DEFAULTS); throw new Error(`cannot read AgenZer config: ${error.message}`); }
}
module.exports = { DEFAULTS, configPath, loadConfig };
