#!/usr/bin/env node
'use strict';

const { spawnSync } = require('node:child_process');
const os = require('node:os');
const { performance } = require('node:perf_hooks');
const { parseBoundedJson } = require('./event-schema');
const { runOfflineReplay } = require('./replay');
const { buildBenchmarkFixture } = require('./fixtures');

const SIZES = [100, 1000, 10000];
const WARMUPS = 2;
const RUNS = 11;

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}
function percentile(values, fraction) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(fraction * sorted.length) - 1)];
}
function summarize(values) {
  const center = median(values);
  return { median: center, mad: median(values.map(value => Math.abs(value - center))), min: Math.min(...values), max: Math.max(...values), p95: percentile(values, 0.95) };
}

function worker(size) {
  const fixture = buildBenchmarkFixture(size);
  const serialized = JSON.stringify(fixture);
  const samples = [];
  let maxRssBytes = 0;
  for (let run = 0; run < WARMUPS + RUNS; run++) {
    if (global.gc) global.gc();
    const heapBefore = process.memoryUsage().heapUsed;
    const loadStart = performance.now();
    const parsed = parseBoundedJson(serialized);
    const inputLoadingMs = performance.now() - loadStart;
    const result = runOfflineReplay(parsed.value, { inputBytes: parsed.bytes, inputLoadingMs, limits: { maxTraceBytes: 8 * 1024 * 1024 } });
    if (global.gc) global.gc();
    const memory = process.memoryUsage();
    maxRssBytes = Math.max(maxRssBytes, memory.rss);
    if (run >= WARMUPS) {
      samples.push({
        input_loading: inputLoadingMs,
        schema_validation: result.timings_ms.schema_validation,
        source_contract_resolution: result.timings_ms.source_contract_resolution,
        fact_extraction: result.timings_ms.fact_extraction,
        predicate_evaluation: result.timings_ms.predicate_evaluation,
        result_projection: result.timings_ms.result_projection,
        evidence_trace_generation: result.timings_ms.evidence_trace_generation,
        total: result.timings_ms.total,
        heap_used_after_gc: memory.heapUsed,
        heap_delta_after_gc: memory.heapUsed - heapBefore,
        output_bytes: Buffer.byteLength(JSON.stringify(result)),
        generated_fact_count: result.resource_usage.runtime_fact_count,
        unsupported_fact_count: result.resource_usage.unsupported_fact_count,
        unknown_rate: result.resource_usage.unknown_rate,
        limit_reached_rate: result.resource_usage.limit_reached_rate,
        evidence_reference_count: result.resource_usage.evidence_reference_count,
        eval_steps: result.analysis_results.reduce((sum, row) => sum + (row.resource_usage?.steps || 0), 0)
      });
    }
  }
  const metricNames = Object.keys(samples[0]);
  const metrics = Object.fromEntries(metricNames.map(name => [name, summarize(samples.map(sample => sample[name]))]));
  return {
    size, run_count: RUNS, warmup_count: WARMUPS, input_bytes: Buffer.byteLength(serialized),
    peak_rss_bytes: Math.max(maxRssBytes, process.resourceUsage().maxRSS * 1024),
    metrics,
    environment: { node: process.version, platform: process.platform, arch: process.arch, os_release: os.release(), cpus: os.cpus().length, gc_exposed: Boolean(global.gc) }
  };
}

function main() {
  const workerSize = Number(process.env.P15_BENCH_SIZE || 0);
  if (workerSize) {
    process.stdout.write(JSON.stringify(worker(workerSize)) + '\n');
    return;
  }
  const rows = [];
  for (const size of SIZES) {
    const child = spawnSync(process.execPath, ['--expose-gc', __filename], {
      encoding: 'utf8', maxBuffer: 20 * 1024 * 1024,
      env: Object.assign({}, process.env, { P15_BENCH_SIZE: String(size) })
    });
    if (child.status !== 0) throw new Error(`benchmark child for ${size} events failed: ${child.stderr || child.stdout}`);
    rows.push(JSON.parse(child.stdout.trim()));
  }
  process.stdout.write(JSON.stringify({ schema_version: 'phase-1.5-benchmark.v1', warmup_count: WARMUPS, measured_runs: RUNS, rows }, null, 2) + '\n');
}

if (require.main === module) main();
module.exports = { worker, summarize, median, percentile };
