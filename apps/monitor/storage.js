'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_EVENT_BYTES = 1024 * 1024;

function ensurePrivateDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (fs.lstatSync(dir).isSymbolicLink()) throw new Error('storage directory may not be a symbolic link');
  fs.chmodSync(dir, 0o700);
}

function acquireLock(lockPath) {
  const wait = new Int32Array(new SharedArrayBuffer(4));
  for (let attempt = 0; attempt < 200; attempt++) {
    try { return fs.openSync(lockPath, 'wx', 0o600); }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      try {
        if (Date.now() - fs.statSync(lockPath).mtimeMs > 15000) fs.unlinkSync(lockPath);
      } catch {}
      Atomics.wait(wait, 0, 0, 5);
    }
  }
  throw new Error('session storage lock timeout');
}

function appendSessionEvent(store, sessionId, event) {
  if (!SESSION_ID.test(sessionId)) throw new Error('invalid AgenZer session id');
  ensurePrivateDir(store);
  const logPath = path.join(store, `${sessionId}.jsonl`);
  const lockPath = path.join(store, `${sessionId}.lock`);
  const seqPath = path.join(store, `${sessionId}.sequence`);
  const lockFd = acquireLock(lockPath);
  try {
    let previous = 0;
    try { previous = Number(fs.readFileSync(seqPath, 'utf8')) || 0; } catch (error) { if (error.code !== 'ENOENT') throw error; }
    const next = previous + 1;
    const value = { ...event, sequence_number: next, persisted_at: new Date().toISOString() };
    const line = `${JSON.stringify(value)}\n`;
    if (Buffer.byteLength(line) > MAX_EVENT_BYTES) throw new Error('event exceeds 1 MiB limit');
    const tmp = `${seqPath}.${process.pid}.${randomUUID()}.tmp`;
    fs.writeFileSync(tmp, `${next}\n`, { mode: 0o600 });
    fs.renameSync(tmp, seqPath);
    const logFlags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_APPEND | (fs.constants.O_NOFOLLOW || 0);
    const fd = fs.openSync(logPath, logFlags, 0o600);
    try {
      value.persisted_at = new Date().toISOString();
      const appendLine = `${JSON.stringify(value)}\n`;
      if (Buffer.byteLength(appendLine) > MAX_EVENT_BYTES) throw new Error('event exceeds 1 MiB limit');
      fs.writeSync(fd, appendLine);
    } finally { fs.closeSync(fd); }
    fs.chmodSync(logPath, 0o600);
    return value;
  } finally {
    fs.closeSync(lockFd);
    try { fs.unlinkSync(lockPath); } catch {}
  }
}

function sessionFile(store, sessionId) {
  if (!SESSION_ID.test(sessionId || '')) throw new Error('invalid AgenZer session id');
  const root = path.resolve(store);
  ensurePrivateDir(root);
  const file = path.join(root, `${sessionId}.jsonl`);
  try { if (fs.lstatSync(file).isSymbolicLink()) throw new Error('session file is a symbolic link'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  return file;
}

function listSessions(store) {
  ensurePrivateDir(store);
  return fs.readdirSync(store, { withFileTypes: true }).filter(entry => entry.isFile() && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.jsonl$/i.test(entry.name))
    .map(entry => readSession(store, entry.name.slice(0, -6))).filter(Boolean).sort((a, b) => b.updated_at.localeCompare(a.updated_at));
}

function readSession(store, sessionId) {
  const file = sessionFile(store, sessionId);
  let raw; let updatedAt;
  try {
    const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    try { raw = fs.readFileSync(fd, 'utf8'); updatedAt = fs.fstatSync(fd).mtime.toISOString(); }
    finally { fs.closeSync(fd); }
  } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  const events = []; let invalidLines = 0;
  for (const line of raw.split('\n')) {
    if (!line) continue;
    if (Buffer.byteLength(line) > MAX_EVENT_BYTES) { invalidLines++; continue; }
    try { const event = JSON.parse(line); if (event.session_id === sessionId) events.push(event); else invalidLines++; }
    catch { invalidLines++; }
  }
  events.sort((a, b) => (a.sequence_number || 0) - (b.sequence_number || 0));
  return { session_id: sessionId, events, event_count: events.length, invalid_lines: invalidLines, updated_at: updatedAt };
}

function deleteSession(store, sessionId) {
  const file = sessionFile(store, sessionId);
  let removed = false;
  for (const suffix of ['.jsonl', '.sequence']) {
    try { fs.unlinkSync(path.join(store, `${sessionId}${suffix}`)); removed = true; }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  return removed;
}

module.exports = { SESSION_ID, MAX_EVENT_BYTES, appendSessionEvent, listSessions, readSession, deleteSession };
