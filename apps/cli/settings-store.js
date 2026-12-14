'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DEFAULTS, validateConfig } = require('./config');

const editableKeys = Object.freeze({
  capture: new Set(['default_mode', 'redaction_enabled', 'raw_event_retention']),
  storage: new Set(['retention_days']),
  inspector: new Set(['auto_open']),
  engine: new Set(['enabled', 'predictor', 'scopeoracle_model_id']),
  prediction: new Set(['enabled', 'allow_mock']),
  controller: new Set(['enabled', 'interruption_enabled']),
  notifications: new Set(['enabled', 'allow_simulated_alerts', 'allow_scopeoracle_notifications', 'score_threshold', 'cooldown_seconds', 'notify_on_threshold_crossing', 'suppress_stale_predictions'])
});

class SettingsError extends Error {
  constructor(message, statusCode = 400) { super(message); this.name = 'SettingsError'; this.statusCode = statusCode; }
}

function plainObject(value) { return value !== null && typeof value === 'object' && !Array.isArray(value) && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null); }
function rejectUnsafeKeys(value) {
  if (Array.isArray(value)) { for (const item of value) rejectUnsafeKeys(item); return; }
  if (!value || typeof value !== 'object') return;
  for (const key of Object.keys(value)) {
    if (['__proto__', 'prototype', 'constructor'].includes(key)) throw new SettingsError('unsupported settings field');
    rejectUnsafeKeys(value[key]);
  }
}

function fileSnapshot(file) {
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new SettingsError('configuration file is not a regular file', 409);
    if (typeof process.getuid === 'function' && stat.uid !== process.getuid()) throw new SettingsError('configuration file is not owned by the current user', 403);
    if (stat.size > 1024 * 1024) throw new SettingsError('configuration file exceeds the supported size', 413);
    const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    let raw;
    try { raw = fs.readFileSync(fd); } finally { fs.closeSync(fd); }
    let value;
    try { value = JSON.parse(raw.toString('utf8')); } catch { throw new SettingsError('configuration file is not valid JSON', 409); }
    if (!plainObject(value)) throw new SettingsError('configuration root must be an object', 409);
    validateConfig(value);
    return { exists: true, etag: crypto.createHash('sha256').update(raw).digest('hex'), value, mode: stat.mode & 0o777 };
  } catch (error) {
    if (error.code === 'ENOENT') return { exists: false, etag: null, value: structuredClone(DEFAULTS), mode: null };
    if (error instanceof SettingsError) throw error;
    throw new SettingsError(`cannot read configuration: ${error.message}`, 409);
  }
}

function publicSettings(config) {
  return {
    capture: { default_mode: config.capture.default_mode, redaction_enabled: config.capture.redaction_enabled, raw_event_retention: config.capture.raw_event_retention },
    storage: { retention_days: config.storage.retention_days },
    inspector: { auto_open: config.inspector.auto_open },
    engine: { enabled: config.engine.enabled, predictor: config.engine.predictor, scopeoracle_model_id: config.engine.scopeoracle_model_id },
    prediction: { enabled: config.prediction.enabled, allow_mock: config.prediction.allow_mock },
    controller: { enabled: config.controller.enabled, enforcement_enabled: config.controller.enforcement_enabled, interruption_enabled: config.controller.interruption_enabled, policy: config.controller.policy },
    notifications: { ...config.notifications }
  };
}

function validateUpdateShape(updates) {
  if (!plainObject(updates)) throw new SettingsError('settings must be a JSON object');
  rejectUnsafeKeys(updates);
  for (const [section, values] of Object.entries(updates)) {
    const allowed = editableKeys[section];
    if (!allowed || !plainObject(values)) throw new SettingsError(`unsupported settings section: ${section}`);
    for (const key of Object.keys(values)) if (!allowed.has(key)) throw new SettingsError(`unsupported setting: ${section}.${key}`);
  }
  if (Object.hasOwn(updates, 'capture')) {
    if (updates.capture.redaction_enabled !== undefined && updates.capture.redaction_enabled !== true) throw new SettingsError('secret redaction must remain enabled');
    if (updates.capture.raw_event_retention !== undefined && updates.capture.raw_event_retention !== false) throw new SettingsError('raw event retention is not supported');
  }
}

function mergeUpdates(current, updates) {
  const next = structuredClone(current);
  for (const [section, values] of Object.entries(updates)) {
    const existing = plainObject(next[section]) ? next[section] : {};
    next[section] = { ...existing, ...values };
  }
  return next;
}

function resolveSimpleInterruption({ selectedPredictor, requested, consent }) {
  return selectedPredictor === 'scopeoracle' && requested === true && consent === true;
}

function mergeDefaultsPreservingUnknown(current) {
  function mergeKnown(existing, defaults) {
    const next = plainObject(existing) ? structuredClone(existing) : {};
    for (const [key, value] of Object.entries(defaults)) {
      next[key] = plainObject(value) ? mergeKnown(next[key], value) : structuredClone(value);
    }
    return next;
  }
  return mergeKnown(current, DEFAULTS);
}

function acquireSettingsLock(file) {
  const lockPath = `${file}.agenzer-settings.lock`;
  try { return { fd: fs.openSync(lockPath, 'wx', 0o600), lockPath }; }
  catch (error) {
    if (error.code === 'EEXIST') throw new SettingsError('configuration changed or is being updated; reload Settings and try again', 409);
    throw error;
  }
}

function ensureParentDirectory(file) {
  const directory = path.dirname(file);
  try { fs.mkdirSync(directory, { recursive: true, mode: 0o700 }); }
  catch (error) { throw new SettingsError(`cannot create configuration directory: ${error.message}`, 500); }
  const info = fs.lstatSync(directory);
  if (!info.isDirectory() || info.isSymbolicLink() || (typeof process.getuid === 'function' && info.uid !== process.getuid())) throw new SettingsError('configuration directory is unsafe', 403);
}

function atomicWrite(file, value) {
  ensureParentDirectory(file);
  try {
    const target = fs.lstatSync(file);
    if (!target.isFile() || target.isSymbolicLink() || (typeof process.getuid === 'function' && target.uid !== process.getuid())) throw new SettingsError('configuration file is unsafe', 403);
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const temp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${crypto.randomUUID()}.tmp`);
  let fd;
  try {
    fd = fs.openSync(temp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW || 0), 0o600);
    fs.writeFileSync(fd, `${JSON.stringify(value, null, 2)}\n`);
    fs.fsyncSync(fd);
    fs.closeSync(fd); fd = undefined;
    fs.renameSync(temp, file);
    fs.chmodSync(file, 0o600);
    let dirFd;
    try { dirFd = fs.openSync(path.dirname(file), fs.constants.O_RDONLY); fs.fsyncSync(dirFd); }
    finally { if (dirFd !== undefined) fs.closeSync(dirFd); }
  } catch (error) {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch {} }
    try { fs.unlinkSync(temp); } catch {}
    if (error instanceof SettingsError) throw error;
    throw new SettingsError(`could not save configuration: ${error.message}`, 500);
  }
}

function updateConfig({ file, expectedEtag, updates = null, reset = false, detailedCaptureConsent = false, disableEnforcement = false, validate = validateConfig }) {
  ensureParentDirectory(file);
  const lock = acquireSettingsLock(file);
  try {
    const current = fileSnapshot(file);
    if (current.etag !== (expectedEtag || null)) throw new SettingsError('configuration changed in another window; reload Settings before saving', 409);
    let next;
    if (reset) next = mergeDefaultsPreservingUnknown(current.value);
    else {
      validateUpdateShape(updates);
      if (updates.capture?.default_mode === 'detailed' && !detailedCaptureConsent) throw new SettingsError('Detailed Capture requires explicit user consent', 400);
      next = mergeUpdates(current.value, updates);
      if (disableEnforcement) next.controller = { ...next.controller, enforcement_enabled: false };
    }
    const validated = validate(next);
    atomicWrite(file, next);
    const saved = fileSnapshot(file);
    return { config: publicSettings(validated), etag: saved.etag, config_path: file, reset };
  } finally {
    fs.closeSync(lock.fd);
    try { fs.unlinkSync(lock.lockPath); } catch {}
  }
}

module.exports = { SettingsError, fileSnapshot, publicSettings, validateUpdateShape, updateConfig, rejectUnsafeKeys, atomicWrite, mergeDefaultsPreservingUnknown, resolveSimpleInterruption };
