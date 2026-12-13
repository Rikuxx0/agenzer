'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { SESSION_ID } = require('../storage');

const ALERT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_RECORD_BYTES = 256 * 1024;
const MAX_HISTORY_BYTES = 100 * 1024 * 1024;
const DIRS = Object.freeze({ prediction: 'predictions', alert: 'alerts' });

function privateDirectory(directory) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const info = fs.lstatSync(directory);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('prediction storage directory must not be a symbolic link');
  fs.chmodSync(directory, 0o700);
}

function recordPath(store, kind, sessionId) {
  if (!SESSION_ID.test(sessionId || '')) throw new Error('invalid AgenZer session id');
  const root = path.resolve(store);
  privateDirectory(root);
  const directory = path.join(root, DIRS[kind]);
  privateDirectory(directory);
  return path.join(directory, `${sessionId}.jsonl`);
}

function acquireLock(file) {
  const lock = `${file}.lock`;
  const wait = new Int32Array(new SharedArrayBuffer(4));
  for (let tries = 0; tries < 200; tries++) {
    try { return { fd: fs.openSync(lock, 'wx', 0o600), lock }; }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      try { if (Date.now() - fs.lstatSync(lock).mtimeMs > 15_000) fs.unlinkSync(lock); }
      catch (statError) { if (statError.code !== 'ENOENT') throw statError; }
      Atomics.wait(wait, 0, 0, 5);
    }
  }
  throw new Error('prediction storage lock timeout');
}

function readFileRecords(file) {
  let info;
  try { info = fs.lstatSync(file); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_HISTORY_BYTES) throw new Error('prediction record file is unsafe or exceeds the read limit');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  let text;
  try { text = fs.readFileSync(fd, 'utf8'); } finally { fs.closeSync(fd); }
  const rows = [];
  for (const line of text.split('\n')) {
    if (!line || Buffer.byteLength(line) > MAX_RECORD_BYTES) continue;
    try { const value = JSON.parse(line); if (value && typeof value === 'object' && !Array.isArray(value)) rows.push(value); }
    catch { /* A malformed history row is skipped without changing raw event logs. */ }
  }
  return rows;
}

function appendRow(file, value, { duplicateKey, immutableKeys = [], appendHistory = false } = {}) {
  const record = { ...value, persisted_at: new Date().toISOString() };
  const line = `${JSON.stringify(record)}\n`;
  if (Buffer.byteLength(line) > MAX_RECORD_BYTES) throw new Error('prediction history record exceeds 256 KiB');
  const lock = acquireLock(file);
  try {
    if (duplicateKey) {
      const matches = readFileRecords(file).filter(row => row[duplicateKey] === record[duplicateKey]);
      const existing = appendHistory ? matches.at(-1) : matches[0];
      if (existing) {
        for (const key of immutableKeys) if (JSON.stringify(existing[key]) !== JSON.stringify(record[key])) throw new Error(`duplicate ${duplicateKey} conflicts on ${key}`);
        if (!appendHistory || existing.delivery_status === record.delivery_status) return { record: existing, inserted: false };
      }
    }
    try {
      const info = fs.lstatSync(file);
      if (!info.isFile() || info.isSymbolicLink() || info.size + Buffer.byteLength(line) > MAX_HISTORY_BYTES) throw new Error('prediction history exceeds the 100 MiB per-session limit');
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_APPEND | (fs.constants.O_NOFOLLOW || 0), 0o600);
    try { fs.writeSync(fd, line); } finally { fs.closeSync(fd); }
    fs.chmodSync(file, 0o600);
    return { record, inserted: true };
  } finally {
    fs.closeSync(lock.fd);
    try { fs.unlinkSync(lock.lock); } catch {}
  }
}

function appendPrediction(store, value) {
  if (!value || !SESSION_ID.test(value.session_id || '') || !ALERT_ID.test(value.anchor_event_id || '') || !Number.isSafeInteger(value.based_on_sequence_number) || value.based_on_sequence_number < 1 || !ALERT_ID.test(value.prediction_id || '') || !ALERT_ID.test(value.request_id || '')) throw new Error('prediction history identity is invalid');
  return appendRow(recordPath(store, 'prediction', value.session_id), value, { duplicateKey: 'request_id', immutableKeys: ['session_id', 'anchor_event_id', 'based_on_sequence_number'] });
}

function appendAlert(store, value) {
  if (!value || !ALERT_ID.test(value.alert_id || '') || !SESSION_ID.test(value.session_id || '') || !ALERT_ID.test(value.prediction_id || '') || !ALERT_ID.test(value.anchor_event_id || '') || !Number.isSafeInteger(value.based_on_sequence_number) || value.based_on_sequence_number < 1) throw new Error('alert identity is invalid');
  const file = recordPath(store, 'alert', value.session_id);
  return appendRow(file, value, { duplicateKey: 'alert_id', appendHistory: true, immutableKeys: ['session_id', 'prediction_id', 'anchor_event_id', 'based_on_sequence_number', 'created_at', 'simulation'] });
}

function listRecords(store, kind, sessionId = null) {
  const directory = path.join(path.resolve(store), DIRS[kind]);
  try {
    const stat = fs.lstatSync(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('prediction storage directory must not be a symbolic link');
  } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  const pattern = sessionId ? `${sessionId}.jsonl` : null;
  if (sessionId && !SESSION_ID.test(sessionId)) throw new Error('invalid AgenZer session id');
  const files = pattern ? [pattern] : fs.readdirSync(directory).filter(name => /^[0-9a-f-]{36}\.jsonl$/i.test(name));
  return files.flatMap(name => {
    const match = /^([0-9a-f-]{36})\.jsonl$/i.exec(name);
    if (!match || !SESSION_ID.test(match[1])) return [];
    const file = path.join(directory, name);
    return readFileRecords(file).filter(row => row.session_id === match[1]);
  });
}

function listPredictions(store, sessionId = null) {
  return listRecords(store, 'prediction', sessionId).sort((a, b) => Date.parse(a.received_at || a.persisted_at) - Date.parse(b.received_at || b.persisted_at));
}

function listAlerts(store, sessionId = null) {
  const latest = new Map();
  for (const row of listRecords(store, 'alert', sessionId).sort((a, b) => Date.parse(a.persisted_at) - Date.parse(b.persisted_at))) latest.set(row.alert_id, row);
  return [...latest.values()].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
}

function getPrediction(store, predictionId) {
  if (!ALERT_ID.test(predictionId || '')) return null;
  return listPredictions(store).find(row => row.prediction_id === predictionId) || null;
}

function getAlert(store, alertId) {
  if (!ALERT_ID.test(alertId || '')) return null;
  return listAlerts(store).find(row => row.alert_id === alertId) || null;
}

function deleteSessionRecords(store, sessionId) {
  if (!SESSION_ID.test(sessionId || '')) throw new Error('invalid AgenZer session id');
  const removed = [];
  for (const kind of ['prediction', 'alert']) {
    const directory = path.join(path.resolve(store), DIRS[kind]);
    try {
      const dirInfo = fs.lstatSync(directory);
      if (!dirInfo.isDirectory() || dirInfo.isSymbolicLink()) throw new Error('refusing to remove records from an unsafe directory');
    } catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    const file = path.join(directory, `${sessionId}.jsonl`);
    try {
      const info = fs.lstatSync(file);
      if (!info.isFile() || info.isSymbolicLink()) throw new Error('refusing to remove unsafe prediction history file');
      fs.unlinkSync(file); removed.push(kind);
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  return removed;
}

module.exports = { ALERT_ID, MAX_RECORD_BYTES, MAX_HISTORY_BYTES, appendPrediction, appendAlert, listPredictions, listAlerts, getPrediction, getAlert, deleteSessionRecords, recordPath };
