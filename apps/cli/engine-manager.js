'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const http = require('node:http');
const { spawn, spawnSync } = require('node:child_process');
const { resolveExecutable } = require('./launcher/resolve-executable');
const { resolveScopeOracleModel } = require('./model-registry');

const MAX_RESPONSE_BYTES = 256 * 1024;
const SOCKET_NAME = 'e.sock';

function runtimePaths(store) {
  const directory = path.join(path.resolve(store), 'engine');
  return {
    directory,
    socket: path.join(directory, SOCKET_NAME),
    config: path.join(directory, 'runtime.json'),
    state: path.join(directory, 'state.json'),
    lock: path.join(directory, 'start.lock'),
    log: path.join(directory, 'engine.log'),
    ownership: path.join(directory, 'ownership.json'),
    leases: path.join(directory, 'leases')
  };
}

function managedEngineStore(store, predictor, modelId = 'legacy') {
  if (!['mock', 'scopeoracle'].includes(predictor) || !/^[a-z][a-z0-9._-]{0,63}$/.test(modelId)) throw new Error('invalid managed Engine identity');
  const identity = predictor === 'mock' ? 'mock' : `scopeoracle:${modelId}`;
  return path.join(path.resolve(store), `e-${crypto.createHash('sha256').update(identity).digest('hex').slice(0, 12)}`);
}

function ensurePrivateDirectory(directory) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const info = fs.lstatSync(directory);
  if (!info.isDirectory() || info.isSymbolicLink() || (typeof process.getuid === 'function' && info.uid !== process.getuid())) throw new Error('Engine runtime directory must be a real directory owned by this user');
  fs.chmodSync(directory, 0o700);
}

function writePrivateJson(file, value) {
  const temp = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`;
  const fd = fs.openSync(temp, 'wx', 0o600);
  try {
    fs.writeFileSync(fd, `${JSON.stringify(value)}\n`);
    fs.fsyncSync(fd);
  } finally { fs.closeSync(fd); }
  fs.renameSync(temp, file);
  fs.chmodSync(file, 0o600);
}

function readPrivateJson(file, maximum = 8192) {
  let info;
  try { info = fs.lstatSync(file); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  if (!info.isFile() || info.isSymbolicLink() || (typeof process.getuid === 'function' && info.uid !== process.getuid()) || (info.mode & 0o077) !== 0 || info.size > maximum) throw new Error('Engine runtime file is unsafe or malformed');
  const value = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Engine runtime file must contain a JSON object');
  return value;
}

function processPresent(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 1) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code === 'EPERM'; }
}

function safeUnlinkSocket(file) {
  try {
    const info = fs.lstatSync(file);
    if (!info.isSocket() || info.isSymbolicLink() || (typeof process.getuid === 'function' && info.uid !== process.getuid())) throw new Error('refusing to remove an unexpected Engine endpoint');
    fs.unlinkSync(file);
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
}

function engineConfig(paths) {
  const value = readPrivateJson(paths.config);
  if (!value) return null;
  if (value.predictor_type === 'scopeoracle' && value.scopeoracle_model_id === undefined) value.scopeoracle_model_id = 'legacy';
  if (value.schema_version !== '0.1.0' || value.socket_path !== paths.socket || value.state_path !== paths.state || typeof value.token !== 'string' || !/^[0-9a-f]{64}$/.test(value.token) || !['mock', 'scopeoracle'].includes(value.predictor_type)) throw new Error('Engine runtime config failed validation');
  if (value.predictor_type === 'scopeoracle' && (typeof value.scopeoracle_root !== 'string' || !path.isAbsolute(value.scopeoracle_root) || !Number.isInteger(value.scopeoracle_timeout_ms) || value.scopeoracle_timeout_ms < 100 || value.scopeoracle_timeout_ms > 30000 || typeof value.scopeoracle_model_id !== 'string' || !/^[a-z][a-z0-9._-]{0,63}$/.test(value.scopeoracle_model_id))) throw new Error('ScopeOracle runtime config failed validation');
  if (value.predictor_type === 'scopeoracle' && value.scopeoracle_model_id === 'legacy' && (value.scopeoracle_checkpoint_path !== undefined || value.scopeoracle_checkpoint_sha256 !== undefined)) throw new Error('Legacy ScopeOracle cannot override its checkpoint');
  if (value.predictor_type === 'scopeoracle' && value.scopeoracle_model_id !== 'legacy' && (typeof value.scopeoracle_checkpoint_path !== 'string' || !path.isAbsolute(value.scopeoracle_checkpoint_path) || !/^[0-9a-f]{64}$/.test(value.scopeoracle_checkpoint_sha256 || ''))) throw new Error('ScopeOracle candidate runtime config failed validation');
  return value;
}

function requestEngine(config, method, requestPath, body, timeoutMs = 1000) {
  return new Promise((resolve, reject) => {
    const raw = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const headers = { Host: 'agenzer-engine', Authorization: `Bearer ${config.token}`, Connection: 'close' };
    if (raw) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = String(raw.length); }
    const request = http.request({ socketPath: config.socket_path, method, path: requestPath, headers, timeout: timeoutMs, agent: false }, response => {
      const chunks = []; let bytes = 0;
      response.on('data', chunk => {
        bytes += chunk.length;
        if (bytes > MAX_RESPONSE_BYTES) { request.destroy(new Error('Engine response exceeds size limit')); return; }
        chunks.push(chunk);
      });
      response.on('end', () => {
        let value;
        try { value = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
        catch { reject(new Error('Engine returned invalid JSON')); return; }
        resolve({ statusCode: response.statusCode, body: value });
      });
    });
    request.setTimeout(timeoutMs, () => request.destroy(new Error('Engine request timed out')));
    request.on('error', reject);
    if (raw) request.write(raw);
    request.end();
  });
}

function scopeOracleEnvironment(options = {}) {
  const root = path.resolve(options.scopeOracleRoot || process.env.AGENZER_SCOPEORACLE_ROOT || path.join(os.homedir(), 'ScopeOracle'));
  const oraclePython = path.join(root, '.venv', 'bin', 'python');
  const projectPython = path.resolve(__dirname, '../../.venv-phase4.1/bin/python');
  const python = options.python || process.env.AGENZER_PYTHON ||
    (fs.existsSync(oraclePython) ? oraclePython : null) ||
    (fs.existsSync(projectPython) ? projectPython : null) || resolveExecutable('python3');
  return { root, python };
}

function findPython(predictor = 'mock', options = {}) {
  const requested = process.env.AGENZER_PYTHON;
  if (requested) return resolveExecutable(requested);
  if (predictor === 'scopeoracle') return scopeOracleEnvironment(options).python;
  return resolveExecutable('python3');
}

function buildRuntimeConfig(paths, predictor = 'mock', options = {}) {
  if (!['mock', 'scopeoracle'].includes(predictor)) throw new Error('predictor must be mock or scopeoracle');
  if (Buffer.byteLength(paths.socket) > 90) throw new Error('Engine socket path is too long; set AGENZER_DATA_DIR to a shorter local directory');
  const config = { schema_version: '0.1.0', socket_path: paths.socket, state_path: paths.state, token: crypto.randomBytes(32).toString('hex'), predictor_type: predictor };
  if (predictor === 'scopeoracle') {
    config.scopeoracle_root = scopeOracleEnvironment(options).root;
    config.scopeoracle_timeout_ms = Math.max(100, Math.min(30_000, options.timeoutMs || 30_000));
    config.scopeoracle_queue_capacity = Math.max(1, Math.min(8, options.queueCapacity || 2));
    const model = resolveScopeOracleModel(options.scopeOracleModelId || 'legacy', config.scopeoracle_root);
    config.scopeoracle_model_id = model.modelId;
    if (model.modelId !== 'legacy') {
      config.scopeoracle_checkpoint_path = model.checkpointPath;
      config.scopeoracle_checkpoint_sha256 = model.checkpointSha256;
    }
  }
  return config;
}

function acquireStartLock(paths, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try { return fs.openSync(paths.lock, 'wx', 0o600); }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      try {
        const info = fs.lstatSync(paths.lock);
        if (info.isFile() && !info.isSymbolicLink() && Date.now() - info.mtimeMs > 30_000) fs.unlinkSync(paths.lock);
      } catch (statError) { if (statError.code !== 'ENOENT') throw statError; }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
  throw new Error('Engine startup is already in progress');
}

function launchEngine(store, predictor = 'mock', options = {}) {
  const paths = runtimePaths(store);
  ensurePrivateDirectory(path.resolve(store));
  ensurePrivateDirectory(paths.directory);
  const lockFd = acquireStartLock(paths);
  try {
    const existingConfig = engineConfig(paths);
    const existingState = readPrivateJson(paths.state);
    if (existingConfig && existingState && processPresent(existingState.pid)) {
      if (existingConfig.predictor_type !== predictor) throw new Error(`Engine is already running with predictor ${existingConfig.predictor_type}`);
      if (predictor === 'scopeoracle' && existingConfig.scopeoracle_root !== scopeOracleEnvironment(options).root) throw new Error('Engine is already running with a different ScopeOracle root; stop it before changing model roots');
      if (predictor === 'scopeoracle' && (existingConfig.scopeoracle_model_id || 'legacy') !== (options.scopeOracleModelId || 'legacy')) throw new Error('Engine is already running with a different ScopeOracle model; stop it before changing model selection');
      if (options.persistent === true) { try { fs.unlinkSync(paths.ownership); } catch (error) { if (error.code !== 'ENOENT') throw error; } }
      const sessionLease = options.autoManaged === true && options.sessionId ? createEngineSessionLease(store, options.sessionId) : null;
      return { paths, config: existingConfig, state: existingState, started: false, sessionLease };
    }
    if (existingState && processPresent(existingState.pid)) throw new Error('Engine process is running but its authenticated endpoint is unavailable; it was left untouched');
    safeUnlinkSocket(paths.socket);
    for (const file of [paths.config, paths.state]) {
      try { fs.unlinkSync(file); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    const python = findPython(predictor, options);
    if (!python) throw new Error('Python 3 is not available; install it or set AGENZER_PYTHON');
    const config = buildRuntimeConfig(paths, predictor, options);
    writePrivateJson(paths.config, config);
    const script = path.resolve(__dirname, '../engine/engine.py');
    const logFd = fs.openSync(paths.log, fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_CREAT | (fs.constants.O_NOFOLLOW || 0), 0o600);
    try { fs.chmodSync(paths.log, 0o600); }
    catch { fs.closeSync(logFd); throw new Error('could not protect Engine log permissions'); }
    const child = spawn(python, ['-I', script, '--runtime-file', paths.config], {
      detached: true,
      stdio: ['ignore', logFd, logFd],
      cwd: path.dirname(script),
      env: { PATH: process.env.PATH || '/usr/bin:/bin:/opt/homebrew/bin', HOME: os.homedir(), PYTHONNOUSERSITE: '1', PYTHONUNBUFFERED: '1' }
    });
    fs.closeSync(logFd);
    if (!child.pid) throw new Error('Python Engine process could not be started');
    const predictorState = predictor === 'mock'
      ? { type: 'mock', name: 'deterministic-mock', version: '0.1.0', simulation: true }
      : { type: 'scopeoracle', name: 'ScopeOracle', version: (options.scopeOracleModelId || 'legacy') === 'legacy' ? 'fold1-proposed_v2' : `factory-${options.scopeOracleModelId}`, model_id: options.scopeOracleModelId || 'legacy', simulation: false, experimental: true, shadow_mode: true };
    writePrivateJson(paths.state, { schema_version: '0.1.0', status: 'STARTING', pid: child.pid, predictor: predictorState, socket_path: paths.socket, started_at: new Date().toISOString(), simulation: predictor === 'mock', model_loaded: false });
    if (options.autoManaged === true) writePrivateJson(paths.ownership, { schema_version: '0.1.0', owner: 'agenzer-codex-session', created_at: new Date().toISOString() });
    else { try { fs.unlinkSync(paths.ownership); } catch (error) { if (error.code !== 'ENOENT') throw error; } }
    const sessionLease = options.autoManaged === true && options.sessionId ? createEngineSessionLease(store, options.sessionId) : null;
    child.on('error', error => { try { fs.appendFileSync(paths.log, `engine process error: ${error.code || 'spawn_error'}\n`, { mode: 0o600 }); } catch {} });
    child.unref();
    return { paths, config, state: null, started: true, childPid: child.pid, sessionLease };
  } finally {
    fs.closeSync(lockFd);
    try { fs.unlinkSync(paths.lock); } catch {}
  }
}

async function waitForEngine(store, timeoutMs = 8000) {
  const paths = runtimePaths(store); const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    const config = engineConfig(paths); const state = readPrivateJson(paths.state);
    if (config && state && ['READY', 'ERROR'].includes(state.status)) {
      try {
        const response = await requestEngine({ ...config, socket_path: state.socket_path }, 'GET', '/v1/health', undefined, 500);
        if (response.statusCode === 200 && ((response.body.status === 'READY' && response.body.predictor_initialized === true) || response.body.status === 'ERROR')) return response.body;
      } catch {}
    }
    if (state?.pid && !processPresent(state.pid)) throw new Error(`Engine exited during startup; inspect ${paths.log}`);
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error(`Engine did not become READY within ${timeoutMs} ms; inspect ${paths.log}`);
}

async function engineStatus(store) {
  const paths = runtimePaths(store); const config = engineConfig(paths); const state = readPrivateJson(paths.state);
  if (!config || !state) return { status: 'DISABLED', predictor: null, process_present: false };
  if (!processPresent(state.pid)) return { status: state.status === 'STOPPED' ? 'STOPPED' : 'UNAVAILABLE', predictor: state.predictor || null, process_present: false, last_state: state.status };
  try {
    const response = await requestEngine({ ...config, socket_path: state.socket_path }, 'GET', '/v1/health', undefined, 500);
    if (response.statusCode !== 200 || !['READY', 'BUSY', 'DEGRADED', 'ERROR'].includes(response.body.status)) throw new Error('health response invalid');
    return { ...response.body, process_present: true };
  } catch {
    const starting = state.status === 'STARTING';
    const loadedButUnresponsive = state.status === 'READY';
    return { status: starting ? 'STARTING' : (loadedButUnresponsive ? 'DEGRADED' : 'UNAVAILABLE'), predictor: state.predictor || null, process_present: true, model_loaded: state.model_loaded === true, reason: starting ? 'engine_initializing' : 'process_exists_endpoint_unavailable' };
  }
}

async function stopEngineUnlocked(paths, { waitMs = 5000, removeRuntimeFiles = true } = {}) {
  const config = engineConfig(paths); const state = readPrivateJson(paths.state);
  if (!config || !state) return { status: 'STOPPED', stopped: false };
  if (!processPresent(state.pid)) {
    safeUnlinkSocket(paths.socket);
    if (removeRuntimeFiles) for (const file of [paths.config, paths.state]) { try { fs.unlinkSync(file); } catch (error) { if (error.code !== 'ENOENT') throw error; } }
    return { status: 'STOPPED', stopped: false };
  }
  const response = await requestEngine({ ...config, socket_path: state.socket_path }, 'POST', '/v1/shutdown', {}, 1000);
  if (response.statusCode !== 202 || response.body.status !== 'STOPPING') throw new Error('Engine did not accept the authenticated shutdown request');
  const end = Date.now() + waitMs;
  while (Date.now() < end && processPresent(state.pid)) await new Promise(resolve => setTimeout(resolve, 50));
  if (processPresent(state.pid)) return { status: 'STOPPING', stopped: false, pid: state.pid };
  safeUnlinkSocket(paths.socket);
  if (removeRuntimeFiles) for (const file of [paths.config, paths.state]) { try { fs.unlinkSync(file); } catch (error) { if (error.code !== 'ENOENT') throw error; } }
  return { status: 'STOPPED', stopped: true };
}

function readActiveLeases(paths, { prune = false } = {}) {
  ensurePrivateDirectory(paths.leases);
  const active = [];
  for (const name of fs.readdirSync(paths.leases)) {
    if (!/^[0-9a-f-]{36}\.json$/i.test(name)) continue;
    const file = path.join(paths.leases, name);
    let lease;
    try { lease = readPrivateJson(file, 4096); }
    catch { continue; }
    const alive = processPresent(lease.pid);
    if (!alive) {
      if (prune) { try { fs.unlinkSync(file); } catch {} }
      continue;
    }
    // Any live PID is preserved without guessing whether its lease is stale or its PID was reused.
    // This is conservative: it may leave an Engine running, but never kills that PID.
    active.push({ file, lease });
  }
  return active;
}

function createEngineSessionLease(store, sessionId) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(sessionId || '')) throw new Error('Engine lease requires a valid AgenZer session UUID');
  const paths = runtimePaths(store);
  ensurePrivateDirectory(paths.directory);
  ensurePrivateDirectory(paths.leases);
  const id = crypto.randomUUID();
  const file = path.join(paths.leases, `${id}.json`);
  const write = () => writePrivateJson(file, { schema_version: '0.1.0', lease_id: id, session_id: sessionId, pid: process.pid, heartbeat_at: new Date().toISOString() });
  write();
  const timer = setInterval(() => { try { write(); } catch {} }, 3000);
  timer.unref?.();
  return { paths, file, timer };
}

function registerEngineSessionLease(store, sessionId) {
  const paths = runtimePaths(store);
  ensurePrivateDirectory(path.resolve(store));
  ensurePrivateDirectory(paths.directory);
  const lockFd = acquireStartLock(paths);
  try { return createEngineSessionLease(store, sessionId); }
  finally {
    fs.closeSync(lockFd);
    try { fs.unlinkSync(paths.lock); } catch {}
  }
}

async function releaseEngineSessionLease(store, lease) {
  if (!lease) return { status: 'NOT_LEASED', stopped: false };
  clearInterval(lease.timer);
  const paths = lease.paths || runtimePaths(store);
  ensurePrivateDirectory(paths.directory);
  const lockFd = acquireStartLock(paths);
  try {
    try {
      const info = fs.lstatSync(lease.file);
      if (info.isFile() && !info.isSymbolicLink() && (typeof process.getuid !== 'function' || info.uid === process.getuid())) fs.unlinkSync(lease.file);
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    const remaining = readActiveLeases(paths, { prune: true });
    let ownership = null;
    try { ownership = readPrivateJson(paths.ownership); } catch {}
    if (remaining.length || ownership?.owner !== 'agenzer-codex-session') return { status: remaining.length ? 'IN_USE' : 'PERSISTENT', stopped: false, active_sessions: remaining.length };
    const result = await stopEngineUnlocked(paths);
    if (result.status === 'STOPPED') { try { fs.unlinkSync(paths.ownership); } catch (error) { if (error.code !== 'ENOENT') throw error; } }
    return { ...result, active_sessions: 0 };
  } finally {
    fs.closeSync(lockFd);
    try { fs.unlinkSync(paths.lock); } catch {}
  }
}

async function stopEngine(store, options = {}) {
  const paths = runtimePaths(store);
  ensurePrivateDirectory(path.resolve(store));
  ensurePrivateDirectory(paths.directory);
  const lockFd = acquireStartLock(paths);
  try {
    const active = readActiveLeases(paths, { prune: true });
    if (active.length) return { status: 'IN_USE', stopped: false, active_sessions: active.length };
    const result = await stopEngineUnlocked(paths, options);
    if (result.status === 'STOPPED') { try { fs.unlinkSync(paths.ownership); } catch (error) { if (error.code !== 'ENOENT') throw error; } }
    return result;
  } finally {
    fs.closeSync(lockFd);
    try { fs.unlinkSync(paths.lock); } catch {}
  }
}

function engineDoctor(store) {
  const python = findPython('mock');
  let pythonVersion = null;
  if (python) {
    const result = spawnSync(python, ['-I', '--version'], { encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'pipe'], env: { PATH: process.env.PATH || '/usr/bin:/bin', HOME: os.homedir(), PYTHONNOUSERSITE: '1' } });
    pythonVersion = result.status === 0 ? (result.stdout || result.stderr).trim() : null;
  }
  const paths = runtimePaths(store);
  const oracle = scopeOracleEnvironment();
  return { platform: process.platform, python_executable: python, python_version: pythonVersion, scopeoracle_python: oracle.python, scopeoracle_root: oracle.root, runtime_directory: paths.directory, unix_socket_path_bytes: Buffer.byteLength(paths.socket), unix_socket_supported: Boolean(python && process.platform !== 'win32'), predictor_available: ['mock', 'scopeoracle'], scopeoracle_model_id: 'configured by engine.scopeoracle_model_id; legacy by default', dependencies: 'Mock: Python standard library; ScopeOracle: pinned local MLX environment and cached research artifacts', external_network: false };
}

module.exports = { runtimePaths, managedEngineStore, ensurePrivateDirectory, readPrivateJson, requestEngine, launchEngine, waitForEngine, engineStatus, stopEngine, engineDoctor, scopeOracleEnvironment, processPresent, registerEngineSessionLease, releaseEngineSessionLease, readActiveLeases };
