'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_EVENT_BYTES = 1024 * 1024;

function ensurePrivateDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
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
    const value = { ...event, sequence_number: next };
    const line = `${JSON.stringify(value)}\n`;
    if (Buffer.byteLength(line) > MAX_EVENT_BYTES) throw new Error('event exceeds 1 MiB limit');
    const tmp = `${seqPath}.${process.pid}.${randomUUID()}.tmp`;
    fs.writeFileSync(tmp, `${next}\n`, { mode: 0o600 });
    fs.renameSync(tmp, seqPath);
    const fd = fs.openSync(logPath, 'a', 0o600);
    try { fs.writeSync(fd, line); } finally { fs.closeSync(fd); }
    fs.chmodSync(logPath, 0o600);
    return value;
  } finally {
    fs.closeSync(lockFd);
    try { fs.unlinkSync(lockPath); } catch {}
  }
}

module.exports = { SESSION_ID, MAX_EVENT_BYTES, appendSessionEvent };
