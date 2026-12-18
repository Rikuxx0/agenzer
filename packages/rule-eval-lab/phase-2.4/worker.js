'use strict';

const { spawn } = require('node:child_process');
const os = require('node:os');
const path = require('node:path');
const { Buffer } = require('node:buffer');
const { stableStringify } = require('../canonical');
const { structuralJsonDepth } = require('./frame-bounds');

const WORKER_LIMITS = Object.freeze({
  input_bytes: 4 * 1024 * 1024,
  output_bytes: 1024 * 1024,
  wall_time_ms: 2000,
  events: 10000,
  chunks: 256,
  max_frame_bytes: 64 * 1024,
  depth: 32,
  v8_old_space_mib: 128,
  max_in_flight_frames: 1
});
const CHILD_PATH = path.join(__dirname, 'worker-child.js');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function bytesForFrame(frame) { return Buffer.from(stableStringify(frame) + '\n', 'utf8'); }
function parentRssBytes() {
  const value = process.resourceUsage().maxRSS;
  return process.platform === 'darwin' ? value * 1024 : value;
}

function senderPreflight(frames, limits = WORKER_LIMITS) {
  if (!Array.isArray(frames) || frames.length < 2) return { status: 'INVALID', reason: 'frame_array_required' };
  let total = 0;
  let maxFrame = 0;
  let events = 0;
  let chunks = 0;
  const encoded = [];
  for (const frame of frames) {
    const bytes = bytesForFrame(frame);
    const payloadLength = bytes.byteLength - 1;
    if (structuralJsonDepth(bytes) > limits.depth) return { status: 'LIMIT_REACHED', reason: 'sender_depth_limit', rejected_bytes: payloadLength, total_input_bytes: total, max_frame_bytes: payloadLength };
    if (payloadLength > limits.max_frame_bytes) return { status: 'LIMIT_REACHED', reason: 'sender_frame_limit', rejected_bytes: payloadLength - limits.max_frame_bytes, total_input_bytes: total, max_frame_bytes: payloadLength };
    total += bytes.byteLength;
    maxFrame = Math.max(maxFrame, payloadLength);
    if (frame.type === 'FACT_CHUNK') { events += frame.event_count || 0; chunks++; }
    if (frame.type === 'GAP_CHUNK') chunks++;
    if (total > limits.input_bytes) return { status: 'LIMIT_REACHED', reason: 'sender_total_input_limit', rejected_bytes: total - limits.input_bytes, total_input_bytes: total, max_frame_bytes: maxFrame };
    if (chunks > limits.chunks) return { status: 'LIMIT_REACHED', reason: 'sender_chunk_limit', rejected_bytes: 0, total_input_bytes: total, max_frame_bytes: maxFrame };
    if (events > limits.events) return { status: 'LIMIT_REACHED', reason: 'sender_event_limit', rejected_bytes: 0, total_input_bytes: total, max_frame_bytes: maxFrame };
    encoded.push(bytes);
  }
  return { status: 'READY', encoded, total_input_bytes: total, max_frame_bytes: maxFrame, event_count: events, chunk_count: chunks };
}

function runBoundedIpc(frames, options = {}) {
  const limits = {
    ...WORKER_LIMITS,
    wall_time_ms: Math.min(WORKER_LIMITS.wall_time_ms, Math.max(1, options.timeoutMs ?? WORKER_LIMITS.wall_time_ms))
  };
  const preflight = senderPreflight(frames, limits);
  if (preflight.status !== 'READY') return Promise.resolve({ ...preflight, worker_spawned: false, termination_reason: 'SENDER_REJECTED' });
  const end = frames.at(-1);
  const expectedManifestDigest = end?.type === 'END_WINDOW' && typeof end.manifest_digest === 'string' ? end.manifest_digest : '';
  const delay = Math.max(0, Math.min(10, Number(options.slowConsumerDelayMs || 0)));
  const producerDelay = Math.max(0, Math.min(10, Number(options.producerDelayMs || 0)));
  const child = spawn(process.execPath, [
    `--max-old-space-size=${limits.v8_old_space_mib}`,
    CHILD_PATH,
    expectedManifestDigest,
    String(delay)
  ], {
    shell: false,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { PATH: process.env.PATH || '', LANG: 'C', TMPDIR: os.tmpdir(), NODE_NO_WARNINGS: '1' }
  });
  const started = process.hrtime.bigint();
  let stdout = Buffer.alloc(0);
  let stderr = '';
  let outputRejectedBytes = 0;
  let parentMaxWritableBytes = 0;
  let parentDrainWaits = 0;
  let framesSent = 0;
  let activeFrame = 0;
  let terminationReason = 'NORMAL_EXIT';
  let timedOut = false;
  let aborted = false;
  let outputLimit = false;
  let abortListener = null;
  let killTimer = null;
  let writeError = null;

  const cleanup = () => {
    clearTimeout(timer);
    if (killTimer) clearTimeout(killTimer);
    if (options.signal && abortListener) options.signal.removeEventListener('abort', abortListener);
    if (!child.stdin.destroyed) child.stdin.destroy();
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  };
  const timer = setTimeout(() => {
    timedOut = true;
    terminationReason = 'WALL_TIME_LIMIT';
    child.kill('SIGKILL');
  }, limits.wall_time_ms);
  timer.unref?.();
  if (options.signal) {
    abortListener = () => {
      aborted = true;
      terminationReason = 'SUPERVISOR_ABORT';
      child.kill('SIGTERM');
      killTimer = setTimeout(() => child.kill('SIGKILL'), 100);
      killTimer.unref?.();
    };
    if (options.signal.aborted) abortListener();
    else options.signal.addEventListener('abort', abortListener, { once: true });
  }

  child.stdout.on('data', chunk => {
    if (stdout.byteLength + chunk.byteLength > limits.output_bytes) {
      outputRejectedBytes += stdout.byteLength + chunk.byteLength - limits.output_bytes;
      outputLimit = true;
      terminationReason = 'OUTPUT_LIMIT';
      child.kill('SIGKILL');
      return;
    }
    stdout = Buffer.concat([stdout, chunk]);
  });
  child.stderr.on('data', chunk => { if (stderr.length < 2048) stderr += chunk.toString('utf8').slice(0, 2048 - stderr.length); });
  child.stdin.on('error', error => { if (!writeError) writeError = error; });
  const closePromise = new Promise(resolve => child.once('close', (code, signal) => resolve({ code, signal })));

  const work = async () => {
    try {
      for (const bytes of preflight.encoded) {
        if (aborted || timedOut || outputLimit || writeError) break;
        activeFrame = 1;
        const ready = child.stdin.write(bytes);
        framesSent++;
        parentMaxWritableBytes = Math.max(parentMaxWritableBytes, child.stdin.writableLength);
        if (!ready) {
          parentDrainWaits++;
          const drained = await Promise.race([
            new Promise(resolve => child.stdin.once('drain', () => resolve('drain'))),
            closePromise.then(() => 'closed')
          ]);
          if (drained === 'closed') throw new Error('worker exited before input drain');
        }
        activeFrame = 0;
        if (producerDelay) await sleep(producerDelay);
        if (options.abortAfterFrames && framesSent >= options.abortAfterFrames) {
          aborted = true;
          terminationReason = options.abortMode === 'kill' ? 'WORKER_CRASH_TEST' : 'SUPERVISOR_ABORT';
          if (options.abortMode === 'kill') child.kill('SIGKILL');
          else child.kill('SIGTERM');
          break;
        }
      }
      if (!aborted && !timedOut && !outputLimit && !writeError) child.stdin.end();
    } catch (error) {
      writeError = error;
      terminationReason = 'INPUT_PIPE_ERROR';
      child.kill('SIGKILL');
    }
  };

  return Promise.all([
    work(),
    closePromise
  ]).then(([, exit]) => {
    cleanup();
    const base = {
      worker_spawned: true,
      sender_input_bytes: preflight.total_input_bytes,
      sender_max_frame_bytes: preflight.max_frame_bytes,
      sender_frames_sent: framesSent,
      sender_event_count: preflight.event_count,
      sender_chunk_count: preflight.chunk_count,
      parent_max_writable_buffered_bytes: parentMaxWritableBytes,
      parent_drain_wait_count: parentDrainWaits,
      max_in_flight_frames: Math.max(activeFrame, 1),
      parent_peak_rss_bytes: parentRssBytes(),
      child_lifetime_wall_time_ms: Number(process.hrtime.bigint() - started) / 1e6,
      output_bytes: stdout.byteLength,
      output_rejected_bytes: outputRejectedBytes,
      worker_exit_code: exit.code,
      worker_signal: exit.signal,
      termination_reason: terminationReason,
      stderr_diagnostic: stderr
    };
    if (timedOut) return { ...base, status: 'TIMEOUT', reason: '2 second worker wall-time cap' };
    if (aborted) return { ...base, status: terminationReason === 'WORKER_CRASH_TEST' ? 'CRASHED' : 'ABORTED', reason: terminationReason };
    if (outputLimit) return { ...base, status: 'LIMIT_REACHED', reason: 'worker output exceeded the unchanged 1 MiB budget' };
    if (writeError) return { ...base, status: 'CRASHED', reason: writeError.code || writeError.message };
    if (exit.signal || exit.code !== 0) return { ...base, status: 'CRASHED', reason: exit.signal || `exit_${exit.code}` };
    let result;
    try { result = JSON.parse(stdout.toString('utf8')); }
    catch { return { ...base, status: 'INVALID', reason: 'worker_result_frame_invalid' }; }
    const receiver = result.input_measurements || {};
    if (receiver.cumulative_input_bytes !== preflight.total_input_bytes || receiver.serialized_frame_bytes_received !== preflight.total_input_bytes) {
      return { ...base, status: 'INVALID', reason: 'sender_receiver_byte_accounting_mismatch', receiver, result };
    }
    return { ...base, status: result.process_status === 'COMPLETE' ? 'COMPLETED' : result.process_status || 'INVALID', reason: result.reason || null, receiver, result };
  });
}

module.exports = { WORKER_LIMITS, senderPreflight, runBoundedIpc };
