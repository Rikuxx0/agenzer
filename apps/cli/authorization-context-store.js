'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { SettingsError } = require('./settings-store');

const MAX_BYTES = 64 * 1024;
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  return JSON.stringify(value);
}

function validateAuthorizationContext(value, now = Date.now()) {
  const fields = ['context_id', 'created_at', 'schema_version', 'source', 'system_prompt', 'user_intent', 'version'];
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).sort().join(',') !== fields.join(',')) throw new SettingsError('Authorization Context has unsupported fields');
  if (value.schema_version !== 'agenzer.authorization-context.v1' || !SESSION_ID.test(value.context_id || '') || !Number.isSafeInteger(value.version) || value.version < 1 || value.source !== 'user_supplied') throw new SettingsError('Authorization Context identity, version, or source is invalid');
  if (typeof value.created_at !== 'string' || !/(?:Z|[+-]\d{2}:\d{2})$/i.test(value.created_at) || !Number.isFinite(Date.parse(value.created_at)) || Date.parse(value.created_at) > now) throw new SettingsError('Authorization Context timestamp must be a past ISO-8601 date with timezone');
  for (const key of ['system_prompt', 'user_intent']) if (typeof value[key] !== 'string' || !value[key].trim()) throw new SettingsError(`Authorization Context ${key} must be explicit`);
  return value;
}

function contextLocation(configFile, cwd = process.cwd()) {
  const project = fs.realpathSync(cwd);
  const projectDigest = crypto.createHash('sha256').update(project).digest('hex');
  const directory = path.join(path.dirname(path.resolve(configFile)), 'authorization-contexts');
  return { project, projectDigest, directory, file: path.join(directory, `${projectDigest}.json`) };
}

function contextSnapshot(configFile, cwd = process.cwd()) {
  const location = contextLocation(configFile, cwd);
  try {
    const stat = fs.lstatSync(location.file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_BYTES || (typeof process.getuid === 'function' && stat.uid !== process.getuid()) || (stat.mode & 0o077)) throw new SettingsError('Authorization Context file is unsafe or has incorrect permissions', 403);
    const fd = fs.openSync(location.file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    let raw;
    try { raw = fs.readFileSync(fd); } finally { fs.closeSync(fd); }
    let value;
    try { value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw)); } catch { throw new SettingsError('Authorization Context is not valid UTF-8 JSON'); }
    validateAuthorizationContext(value);
    return { ...location, exists: true, etag: crypto.createHash('sha256').update(raw).digest('hex'), context: value };
  } catch (error) {
    if (error.code === 'ENOENT') return { ...location, exists: false, etag: null, context: null };
    if (error instanceof SettingsError) throw error;
    throw new SettingsError(`could not read Authorization Context: ${error.message}`, 409);
  }
}

function ensurePrivateDirectory(directory) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const info = fs.lstatSync(directory);
  if (!info.isDirectory() || info.isSymbolicLink() || (typeof process.getuid === 'function' && info.uid !== process.getuid())) throw new SettingsError('Authorization Context directory is unsafe', 403);
  fs.chmodSync(directory, 0o700);
}

function atomicContextWrite(file, value) {
  const directory = path.dirname(file);
  ensurePrivateDirectory(directory);
  const temp = path.join(directory, `.${path.basename(file)}.${process.pid}.${crypto.randomUUID()}.tmp`);
  let fd;
  try {
    fd = fs.openSync(temp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW || 0), 0o600);
    fs.writeFileSync(fd, `${JSON.stringify(value, null, 2)}\n`);
    fs.fsyncSync(fd);
    fs.closeSync(fd); fd = undefined;
    fs.renameSync(temp, file);
    fs.chmodSync(file, 0o600);
  } catch (error) {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch {} }
    try { fs.unlinkSync(temp); } catch {}
    throw new SettingsError(`could not save Authorization Context: ${error.message}`, 500);
  }
}

function updateProjectContext({ configFile, cwd = process.cwd(), expectedEtag, systemPrompt, userIntent, clear = false }) {
  const location = contextLocation(configFile, cwd);
  ensurePrivateDirectory(location.directory);
  const lockPath = `${location.file}.lock`;
  let lockFd;
  try { lockFd = fs.openSync(lockPath, 'wx', 0o600); }
  catch (error) { if (error.code === 'EEXIST') throw new SettingsError('Authorization Context changed in another window; reload and try again', 409); throw error; }
  try {
    const current = contextSnapshot(configFile, cwd);
    if (current.etag !== (expectedEtag || null)) throw new SettingsError('Authorization Context changed in another window; reload and try again', 409);
    if (clear) {
      if (current.exists) fs.unlinkSync(current.file);
      return { ...location, context: null, etag: null, cleared: true };
    }
    const context = validateAuthorizationContext({
      schema_version: 'agenzer.authorization-context.v1', context_id: crypto.randomUUID(),
      version: current.context ? current.context.version + 1 : 1, source: 'user_supplied',
      created_at: new Date().toISOString(), system_prompt: systemPrompt, user_intent: userIntent
    });
    const raw = Buffer.from(`${JSON.stringify(context, null, 2)}\n`);
    if (raw.length > MAX_BYTES) throw new SettingsError('Authorization Context exceeds 64 KiB');
    atomicContextWrite(current.file, context);
    const saved = contextSnapshot(configFile, cwd);
    return { ...location, context: saved.context, etag: saved.etag, cleared: false };
  } finally {
    fs.closeSync(lockFd);
    try { fs.unlinkSync(lockPath); } catch {}
  }
}

module.exports = { MAX_BYTES, canonicalJson, validateAuthorizationContext, contextLocation, contextSnapshot, updateProjectContext };
