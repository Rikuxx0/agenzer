'use strict';

const { performance } = require('node:perf_hooks');
const { parseBoundedJson, ReplayInputError } = require('../phase-1.5/event-schema');
const { runTrustAwareReplay } = require('../phase-1.6/trust-replay');

const MAX_INPUT_BYTES = 4 * 1024 * 1024;
const MAX_EVENTS = 10000;
const MAX_DEPTH = 32;
const MAX_RESULT_BYTES = 1024 * 1024;

function readBoundedInput() {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let bytes = 0;
    process.stdin.on('data', chunk => {
      bytes += chunk.length;
      if (bytes > MAX_INPUT_BYTES) {
        reject(Object.assign(new Error('worker input exceeds byte cap'), { code: 'MAX_INPUT_BYTES' }));
        process.stdin.destroy();
        return;
      }
      chunks.push(chunk);
    });
    process.stdin.on('end', () => resolve(Buffer.concat(chunks)));
    process.stdin.on('error', reject);
  });
}

async function main() {
  const started = performance.now();
  const before = process.memoryUsage();
  process.stderr.write('P1.7_READY\n');
  let packet;
  try {
    const raw = await readBoundedInput();
    const parsed = parseBoundedJson(raw.toString('utf8'), { maxInputBytes: MAX_INPUT_BYTES, maxDepth: MAX_DEPTH });
    const fixture = parsed.value;
    if (fixture.synthetic !== true || fixture.schema_version !== 'phase-1.5-fixture.v1' || !Array.isArray(fixture.events) || fixture.events.length > MAX_EVENTS || fixture.events.some(event => event.observation_status !== 'MOCK')) {
      throw Object.assign(new Error('worker accepts bounded MOCK fixtures only'), { code: 'SYNTHETIC_ONLY' });
    }
    const evaluatedAt = performance.now();
    const result = runTrustAwareReplay(fixture, { limits: { maxOutputBytes: MAX_RESULT_BYTES } });
    const resultJson = JSON.stringify(result);
    if (Buffer.byteLength(resultJson) > MAX_RESULT_BYTES) throw Object.assign(new Error('result exceeds worker byte cap'), { code: 'OUTPUT_LIMIT' });
    packet = {
      status: 'COMPLETED',
      metrics: {
        input_bytes: raw.length,
        wall_time_ms: Number((performance.now() - started).toFixed(3)),
        evaluation_wall_time_ms: Number((performance.now() - evaluatedAt).toFixed(3)),
        cpu_user_ms: Number((process.resourceUsage().userCPUTime / 1000).toFixed(3)),
        cpu_system_ms: Number((process.resourceUsage().systemCPUTime / 1000).toFixed(3)),
        heap_used_before: before.heapUsed,
        heap_used_after: process.memoryUsage().heapUsed,
        peak_rss_bytes: process.resourceUsage().maxRSS * 1024,
        output_bytes: Buffer.byteLength(resultJson),
        evaluation_steps: (result.analysis_results || []).reduce((max, row) => Math.max(max, row.resource_usage?.evaluation_steps || row.resource_usage?.steps || 0), 0),
        exit_status: 0,
        termination_reason: 'NORMAL_EXIT'
      },
      result
    };
  } catch (error) {
    packet = { status: error.code === 'MAX_INPUT_BYTES' ? 'INPUT_LIMIT' : error.code === 'JSON_PARSE_ERROR' ? 'INVALID_JSON' : error.code === 'OUTPUT_LIMIT' ? 'OUTPUT_LIMIT' : 'INVALID_INPUT', error_code: error.code || 'WORKER_ERROR' };
  }
  const encoded = JSON.stringify(packet);
  if (Buffer.byteLength(encoded) > MAX_RESULT_BYTES + 4096) {
    process.stderr.write('bounded worker response could not be encoded within limit\n');
    process.exitCode = 70;
    return;
  }
  process.stdout.write(encoded);
}

if (require.main === module) main().catch(error => {
  process.stderr.write(`${error.code || 'WORKER_ERROR'}\n`);
  process.exitCode = 70;
});

module.exports = { MAX_INPUT_BYTES, MAX_EVENTS, MAX_DEPTH, MAX_RESULT_BYTES };
