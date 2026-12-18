'use strict';

const { spawnSync } = require('node:child_process');
const os = require('node:os');
const path = require('node:path');

const FIXTURE_ALLOWLIST = Object.freeze({
  'synthetic-count-100': 100,
  'synthetic-count-1000': 1000,
  'synthetic-count-10000': 10000
});
const WORKER_LIMITS = Object.freeze({ input_bytes: 4 * 1024 * 1024, output_bytes: 1024 * 1024, wall_time_ms: 2000, events: 10000, v8_old_space_mib: 128 });

function runFixedCorpusWorker(fixtureId, options = {}) {
  if (!Object.hasOwn(FIXTURE_ALLOWLIST, fixtureId)) return { status: 'INVALID', reason: 'fixture_id_not_allowlisted', worker_spawned: false };
  const timeout = Math.min(WORKER_LIMITS.wall_time_ms, options.timeoutMs ?? WORKER_LIMITS.wall_time_ms);
  const childPath = path.join(__dirname, 'worker-child.js');
  const child = spawnSync(process.execPath, ['--max-old-space-size=128', childPath, fixtureId], {
    encoding: 'utf8', timeout, maxBuffer: WORKER_LIMITS.output_bytes,
    env: { PATH: process.env.PATH || '', LANG: 'C', TMPDIR: os.tmpdir(), NODE_NO_WARNINGS: '1' }
  });
  if (child.error?.code === 'ETIMEDOUT') return { status: 'TIMEOUT', reason: 'existing 2 second wall budget', worker_spawned: true };
  if (child.error?.code === 'ENOBUFS') return { status: 'LIMIT_REACHED', reason: 'existing 1 MiB worker output budget', worker_spawned: true };
  if (child.error) return { status: 'CRASHED', reason: child.error.code || 'spawn_error', worker_spawned: true };
  if (child.signal || child.status !== 0) return { status: 'CRASHED', signal: child.signal, exit_status: child.status, stderr: child.stderr.slice(0, 512), worker_spawned: true };
  let result;
  try { result = JSON.parse(child.stdout); }
  catch { return { status: 'INVALID', reason: 'worker_response_invalid', worker_spawned: true }; }
  const responseBytes = Buffer.byteLength(child.stdout, 'utf8');
  if (responseBytes > WORKER_LIMITS.output_bytes) return { status: 'LIMIT_REACHED', reason: 'worker_response_limit', worker_spawned: true };
  return { status: 'COMPLETED', worker_spawned: true, input_bytes: Buffer.byteLength(fixtureId), output_bytes: responseBytes, worker_limits: WORKER_LIMITS, result };
}

module.exports = { FIXTURE_ALLOWLIST, WORKER_LIMITS, runFixedCorpusWorker };
