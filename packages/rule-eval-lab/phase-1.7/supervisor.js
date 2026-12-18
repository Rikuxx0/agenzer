'use strict';

const { spawn } = require('node:child_process');
const { performance } = require('node:perf_hooks');
const path = require('node:path');
const { parseBoundedJson } = require('../phase-1.5/event-schema');
const { MAX_INPUT_BYTES, MAX_EVENTS, MAX_DEPTH, MAX_RESULT_BYTES } = require('./worker');

const WORKER_PATH = path.join(__dirname, 'worker.js');

function safeFixtureBytes(fixture, maxInputBytes) {
  let encoded;
  try { encoded = JSON.stringify(fixture); }
  catch { return { error: 'INVALID_INPUT', detail: 'fixture is not JSON serializable' }; }
  if (typeof encoded !== 'string') return { error: 'INVALID_INPUT', detail: 'fixture serialization failed' };
  const input = Buffer.from(encoded, 'utf8');
  if (input.length > maxInputBytes) return { error: 'INPUT_LIMIT', detail: 'fixture exceeds supervisor input byte cap', input_bytes: input.length };
  try {
    parseBoundedJson(encoded, { maxInputBytes, maxDepth: MAX_DEPTH });
  } catch (error) {
    return { error: error.code === 'MAX_INPUT_BYTES' || error.code === 'MAX_NESTING_DEPTH' ? 'INPUT_LIMIT' : 'INVALID_INPUT', detail: error.code || 'INPUT_INVALID', input_bytes: input.length };
  }
  if (!fixture || fixture.synthetic !== true || fixture.schema_version !== 'phase-1.5-fixture.v1' || !Array.isArray(fixture.events) || fixture.events.length > MAX_EVENTS || fixture.events.some(event => event.observation_status !== 'MOCK')) {
    return { error: fixture?.events?.length > MAX_EVENTS ? 'INPUT_LIMIT' : 'INVALID_INPUT', detail: 'only bounded MOCK fixture events are accepted', input_bytes: input.length };
  }
  return { input };
}

function launchBoundedChild({ command, args = [], input = Buffer.alloc(0), timeoutMs = 2000, maxInputBytes = MAX_INPUT_BYTES, maxOutputBytes = MAX_RESULT_BYTES + 4096, signal, env = process.env }) {
  if (!Buffer.isBuffer(input)) input = Buffer.from(input);
  if (input.length > maxInputBytes) return Promise.resolve({ status: 'INPUT_LIMIT', exit_status: null, termination_reason: 'INPUT_BYTE_CAP', input_bytes: input.length, output_bytes: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) });
  return new Promise(resolve => {
    let child;
    let settled = false;
    let terminationReason = null;
    let outputBytes = 0, stderrBytes = 0;
    let readyScan = '', startupMs = null, lastOutputAt = null;
    const stdoutParts = [], stderrParts = [];
    let timer = null, killTimer = null;
    const finish = (exitCode, signalName, spawnError = null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(killTimer);
      signal?.removeEventListener('abort', onAbort);
      let status;
      if (spawnError) status = 'WORKER_SPAWN_ERROR';
      else if (terminationReason) status = terminationReason;
      else if (exitCode !== 0) status = 'WORKER_CRASH';
      else status = 'EXITED';
      resolve({ status, exit_status: exitCode, signal: signalName, termination_reason: terminationReason || (exitCode === 0 ? 'NORMAL_EXIT' : 'NONZERO_EXIT'), error: spawnError?.message || null, input_bytes: input.length, output_bytes: outputBytes, startup_ms: startupMs, termination_ms: lastOutputAt === null ? null : Number((performance.now() - lastOutputAt).toFixed(3)), stdout: Buffer.concat(stdoutParts), stderr: Buffer.concat(stderrParts) });
    };
    const terminate = reason => {
      if (settled || terminationReason) return;
      terminationReason = reason;
      try { child.kill('SIGTERM'); } catch {}
      killTimer = setTimeout(() => { if (!settled) { try { child.kill('SIGKILL'); } catch {} } }, 75);
      killTimer.unref?.();
    };
    const onAbort = () => terminate('CANCELLED');
    if (signal?.aborted) return resolve({ status: 'CANCELLED', exit_status: null, termination_reason: 'CANCELLED_BEFORE_START', input_bytes: input.length, output_bytes: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) });
    const spawnStarted = performance.now();
    try { child = spawn(command, args, { shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env }); }
    catch (error) { return finish(null, null, error); }
    child.stdout.on('data', chunk => {
      lastOutputAt = performance.now();
      outputBytes += chunk.length;
      if (outputBytes <= maxOutputBytes) stdoutParts.push(chunk);
      else terminate('OUTPUT_LIMIT');
    });
    child.stderr.on('data', chunk => {
      if (startupMs === null) {
        readyScan = `${readyScan}${chunk.toString('utf8')}`.slice(-128);
        if (readyScan.includes('P1.7_READY')) startupMs = Number((performance.now() - spawnStarted).toFixed(3));
      }
      stderrBytes += chunk.length;
      if (stderrBytes <= 4096) stderrParts.push(chunk.subarray(0, Math.max(0, 4096 - (stderrBytes - chunk.length))));
    });
    child.on('error', error => finish(null, null, error));
    child.on('close', (code, signalName) => finish(code, signalName));
    signal?.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(() => terminate('TIMEOUT'), timeoutMs);
    timer.unref?.();
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

async function runFixtureWorker(fixture, options = {}) {
  const maxInputBytes = options.maxInputBytes || MAX_INPUT_BYTES;
  const maxOutputBytes = options.maxOutputBytes || MAX_RESULT_BYTES + 4096;
  const prepared = safeFixtureBytes(fixture, maxInputBytes);
  if (prepared.error) return { status: prepared.error, detail: prepared.detail, input_bytes: prepared.input_bytes || 0, output_bytes: 0, exit_status: null, termination_reason: prepared.error === 'INPUT_LIMIT' ? 'INPUT_VALIDATION_LIMIT' : 'INPUT_VALIDATION_FAILURE' };
  const env = { PATH: process.env.PATH || '', LANG: process.env.LANG || 'C', NODE_NO_WARNINGS: '1' };
  const child = await launchBoundedChild({
    command: process.execPath,
    args: ['--max-old-space-size=128', WORKER_PATH],
    input: prepared.input,
    timeoutMs: options.timeoutMs || 2000,
    maxInputBytes,
    maxOutputBytes,
    signal: options.signal,
    env
  });
  if (child.status !== 'EXITED') return Object.assign({}, child, { stdout: undefined, stderr: undefined });
  let packet;
  try { packet = JSON.parse(child.stdout.toString('utf8')); }
  catch { return Object.assign({}, child, { status: 'PARTIAL_OR_INVALID_OUTPUT', stdout: undefined, stderr: undefined }); }
  return Object.assign({}, child, { status: packet.status || 'INVALID_WORKER_PACKET', worker_error: packet.error_code || null, metrics: packet.metrics || null, result: packet.result, stdout: undefined, stderr: undefined });
}

module.exports = { launchBoundedChild, runFixtureWorker, safeFixtureBytes, WORKER_PATH };
