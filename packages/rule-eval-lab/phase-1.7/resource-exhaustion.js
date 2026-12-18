'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { buildTrustFixtures } = require('../phase-1.6/trust-fixtures');
const { buildBenchmarkFixture } = require('../phase-1.5/fixtures');
const { runTrustAwareReplay } = require('../phase-1.6/trust-replay');
const { digest } = require('../canonical');
const { runFixtureWorker, launchBoundedChild, WORKER_PATH } = require('./supervisor');

function hostMetrics(start, beforeMemory, beforeCpu, outputBytes, steps = null) {
  const afterCpu = process.resourceUsage();
  return {
    wall_clock_ms: Number((performance.now() - start).toFixed(3)),
    host_cpu_user_ms: Number(((afterCpu.userCPUTime - beforeCpu.userCPUTime) / 1000).toFixed(3)),
    host_cpu_system_ms: Number(((afterCpu.systemCPUTime - beforeCpu.systemCPUTime) / 1000).toFixed(3)),
    host_heap_used_bytes_before: beforeMemory.heapUsed,
    host_heap_used_bytes_after: process.memoryUsage().heapUsed,
    host_peak_rss_bytes: afterCpu.maxRSS * 1024,
    output_bytes: outputBytes,
    evaluation_steps: steps
  };
}
function baseFixture() { return buildTrustFixtures().find(fixture => fixture.fixture_id === 'trusted-synthetic-source'); }
async function fixtureCase(name, fixture) {
  const start = performance.now(), memory = process.memoryUsage(), cpu = process.resourceUsage();
  const output = await runFixtureWorker(fixture);
  return {
    case: name, classification: output.status, exit_status: output.exit_status ?? null,
    termination_reason: output.termination_reason || null,
    worker_startup_ms: output.startup_ms ?? null,
    worker_termination_ms: output.termination_ms ?? null,
    analysis_status: output.result?.analysis_results?.map(row => row.evaluation_status) || [],
    analysis_truth: output.result?.analysis_results?.map(row => row.truth_value) || [],
    output_limited: output.result?.resource_usage?.output_limited === true,
    child_cpu_user_ms: output.metrics?.cpu_user_ms ?? null,
    child_cpu_system_ms: output.metrics?.cpu_system_ms ?? null,
    child_peak_rss_bytes: output.metrics?.peak_rss_bytes ?? null,
    child_heap_used_bytes: output.metrics?.heap_used_after ?? null,
    child_output_bytes: output.metrics?.output_bytes ?? output.output_bytes ?? 0,
    metrics_scope: output.metrics ? 'CHILD_PROCESS' : 'HOST_SUPERVISOR_ONLY; child did not run or could not return metrics',
    ...hostMetrics(start, memory, cpu, output.output_bytes || 0, output.metrics?.evaluation_steps ?? null)
  };
}
async function processCase(name, args, { timeoutMs = 1000, signal = null } = {}) {
  const start = performance.now(), memory = process.memoryUsage(), cpu = process.resourceUsage();
  const result = await launchBoundedChild({ command: process.execPath, args, timeoutMs, signal, input: Buffer.alloc(0), maxOutputBytes: 1024 * 1024 });
  let classification = result.status;
  if (result.status === 'EXITED') {
    try { JSON.parse(result.stdout.toString('utf8')); }
    catch { classification = 'PARTIAL_OR_INVALID_OUTPUT'; }
  }
  return {
    case: name, classification, exit_status: result.exit_status,
    termination_reason: result.termination_reason,
    child_cpu_user_ms: null, child_cpu_system_ms: null, child_peak_rss_bytes: null, child_heap_used_bytes: null,
    child_output_bytes: result.output_bytes, metrics_scope: 'HOST_SUPERVISOR_ONLY; Node ChildProcess API does not expose per-child CPU/RSS after forced termination',
    ...hostMetrics(start, memory, cpu, result.output_bytes)
  };
}

async function runResourceCases() {
  const rows = [];
  const base = baseFixture();
  const oversized = structuredClone(base); oversized.description = 'x'.repeat(4 * 1024 * 1024);
  rows.push(await fixtureCase('oversized-input', oversized));
  const deep = structuredClone(base); let cursor = {}; deep.deep = cursor; for (let i = 0; i < 40; i++) cursor = cursor.next = {};
  rows.push(await fixtureCase('deeply-nested-event-envelope', deep));
  const excessive = structuredClone(base); excessive.events = Array.from({ length: 10001 }, () => structuredClone(base.events[0]));
  rows.push(await fixtureCase('excessive-event-count', excessive));

  const evidence = structuredClone(base);
  evidence.trust_manifest.event_records = Array.from({ length: 10001 }, () => structuredClone(base.trust_manifest.event_records[0]));
  evidence.trust_manifest.content_digest = digest(Object.fromEntries(Object.entries(evidence.trust_manifest).filter(([key]) => key !== 'content_digest')));
  rows.push(await fixtureCase('large-evidence-set', evidence));

  const longEvaluation = buildTrustFixtures().find(fixture => fixture.fixture_id === 'evaluation-limit');
  rows.push(await fixtureCase('long-running-and-high-step-evaluation', longEvaluation));
  const duplicateFlood = structuredClone(base); duplicateFlood.events = Array.from({ length: 256 }, () => structuredClone(base.events[0]));
  rows.push(await fixtureCase('duplicate-event-flood', duplicateFlood));

  const resultStart = performance.now(), resultMemory = process.memoryUsage(), resultCpu = process.resourceUsage();
  const largeProjection = runTrustAwareReplay(buildBenchmarkFixture(100), { limits: { maxOutputBytes: 1024 } });
  rows.push({ case: 'large-result-projection', classification: largeProjection.resource_usage?.output_limited ? 'OUTPUT_LIMIT' : 'COMPLETED', exit_status: 0, termination_reason: 'NORMAL_IN_PROCESS_RETURN', child_cpu_user_ms: null, child_cpu_system_ms: null, child_peak_rss_bytes: null, child_heap_used_bytes: null, child_output_bytes: Buffer.byteLength(JSON.stringify(largeProjection)), metrics_scope: 'IN_PROCESS_HOST_ONLY; worker not invoked', ...hostMetrics(resultStart, resultMemory, resultCpu, Buffer.byteLength(JSON.stringify(largeProjection)), largeProjection.analysis_results[0]?.resource_usage?.evaluation_steps ?? null) });

  const invalidJson = await (async () => {
    const start = performance.now(), memory = process.memoryUsage(), cpu = process.resourceUsage();
    const result = await launchBoundedChild({ command: process.execPath, args: ['--max-old-space-size=128', WORKER_PATH], input: Buffer.from('{invalid'), timeoutMs: 1000 });
    let status = result.status;
    if (result.status === 'EXITED') status = JSON.parse(result.stdout.toString()).status;
    return { case: 'invalid-json', classification: status, exit_status: result.exit_status, termination_reason: result.termination_reason, child_cpu_user_ms: null, child_cpu_system_ms: null, child_peak_rss_bytes: null, child_heap_used_bytes: null, child_output_bytes: result.output_bytes, metrics_scope: 'HOST SUPERVISOR ONLY; child did not return resource metrics', ...hostMetrics(start, memory, cpu, result.output_bytes) };
  })();
  rows.push(invalidJson);

  rows.push(await processCase('worker-timeout', ['-e', 'setInterval(() => {}, 1000)'], { timeoutMs: 50 }));
  const cancellation = new AbortController();
  const cancellationPending = processCase('worker-cancellation', ['-e', 'setInterval(() => {}, 1000)'], { timeoutMs: 1000, signal: cancellation.signal });
  setTimeout(() => cancellation.abort(), 20);
  rows.push(await cancellationPending);
  rows.push(await processCase('partial-output', ['-e', 'process.stdout.write("{partial"); process.exit(0)']));
  rows.push(await processCase('child-crash', ['-e', 'process.stdout.write("partial"); process.exit(2)']));

  return {
    schema_version: 'phase-1.7-resource-exhaustion-results.v1',
    input_policy: 'Only synthetic MOCK fixtures and local child-process test cases; no event store, runtime, or network input.',
    measurement_notes: ['Completed evaluation workers report their own CPU, heap, and peak RSS.', 'For child processes forcibly terminated before returning a packet, per-child CPU/RSS are null; host supervisor metrics are separate and are not substituted for child metrics.', 'Host peak RSS is a process high-water mark accumulated up to each row, not a per-case child measurement.'],
    cases: rows
  };
}

if (require.main === module) runResourceCases().then(result => {
  const destination = path.join(__dirname, 'resource-exhaustion-results.json');
  fs.writeFileSync(destination, `${JSON.stringify(result, null, 2)}\n`);
  process.stdout.write(`${destination} (${result.cases.length} cases)\n`);
}).catch(error => { process.stderr.write(`${error.stack || error}\n`); process.exitCode = 1; });

module.exports = { runResourceCases };
