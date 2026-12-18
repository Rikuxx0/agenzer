'use strict';

const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { performance } = require('node:perf_hooks');
const { stableStringify, digest, clone } = require('../packages/rule-eval-lab/canonical');
const { DEFAULT_BUDGET, evaluateRule } = require('../packages/rule-eval-lab/evaluator');
const { compileRule } = require('../packages/rule-eval-lab/model-c');
const { C_BRICK_LIBRARY, B_NAMED_MODULE_LIBRARY, buildDirectRule, buildNamedRoot, buildCRoot } = require('../packages/rule-eval-lab/phase-1.4/artifacts');
const { expandNamedRule } = require('../packages/rule-eval-lab/phase-1.4/named-module-control');
const { buildInput, approvalCoverage, approvalPolicy, countCoverage, start, finish, approval } = require('../packages/rule-eval-lab/phase-1.4/fixtures');
const { scope, fact, unknown, policy } = require('../packages/rule-eval-lab/fixtures');
const { attachExplanation } = require('../packages/rule-eval-lab/compositional');

const SCALES = [100, 1000, 10000];
const WARMUPS = 2;
const REPETITIONS = 11;
const VARIANTS = ['B_DIRECT', 'B_DIRECT_TRACE', 'B_NAMED_COMPILE_EVAL', 'B_NAMED_PRECOMPILED', 'C_COMPILE_EVAL', 'C_PRECOMPILED', 'C_TRACE'];
const WORKLOADS = ['operation-count', 'approval-correlation', 'cross-family-composite', 'high-branching', 'partial-match-stress', 'unknown-heavy', 'multiple-rules', 'trace-on-off'];

function cloneRuleWithId(rule, ruleId) { const copy = clone(rule); copy.rule_id = ruleId; return copy; }
function makeRuleSet(family, workload, size) {
  if (workload === 'multiple-rules') return Array.from({ length: 16 }, (_, index) => {
    const id = 'P14-BENCH-MULTI-' + String(index).padStart(2, '0');
    return { direct: cloneRuleWithId(buildDirectRule('count'), id), named: cloneRuleWithId(buildNamedRoot('count'), id), c: cloneRuleWithId(buildCRoot('count'), id) };
  });
  const families = Array.isArray(family) ? family : [family];
  return families.map(item => {
    const direct = clone(buildDirectRule(item));
    const named = clone(buildNamedRoot(item));
    const c = clone(buildCRoot(item));
    if (workload === 'high-branching' && item === 'count') {
      const extra = Array.from({ length: 7 }, () => clone(direct.condition.children[1]));
      direct.condition.children.push(...extra);
      named.condition.children.push(...extra.map(clone));
      c.condition.children.push(...extra.map(clone));
    }
    return { direct, named, c };
  });
}

function buildWorkload(name, size) {
  const turnScope = scope();
  const operationScope = scope({ operation: 'op-1' });
  let family = 'count';
  let facts = [];
  let input;
  let budget = Object.assign({}, DEFAULT_BUDGET);
  if (name === 'approval-correlation') {
    family = 'approval';
    const targetScope = operationScope;
    const pairCount = Math.floor(size / 2);
    for (let index = 0; index < pairCount; index += 1) {
      const operation = index === 0 ? 'op-1' : 'op-' + (index + 1);
      facts.push(approval('bench-approval-' + index, operation, index === 0 ? 'denied' : 'approved', index * 2 + 1));
      facts.push(start('bench-start-' + index, operation, index * 2 + 2));
    }
    input = buildInput({ family, facts, scope: targetScope, policy: approvalPolicy(targetScope), coverage: approvalCoverage(targetScope) });
  } else if (name === 'trace-on-off') {
    family = 'approval';
    const pairCount = Math.floor(size / 2);
    for (let index = 0; index < pairCount; index += 1) {
      const operation = index === 0 ? 'op-1' : 'op-' + (index + 1);
      facts.push(approval('bench-trace-approval-' + index, operation, index === 0 ? 'denied' : 'approved', index * 2 + 1));
      facts.push(start('bench-trace-start-' + index, operation, index * 2 + 2));
    }
    while (facts.length < size) facts.push(fact({ id: 'bench-trace-filler-' + facts.length, predicate: 'EventObserved', op: 'op-1', seq: size + 2 }));
    input = buildInput({ family, facts, scope: operationScope, policy: approvalPolicy(operationScope), coverage: approvalCoverage(operationScope) });
  } else if (name === 'cross-family-composite') {
    family = ['lifecycle', 'count', 'approval'];
    const pairCount = Math.floor((size - 1) / 2);
    for (let index = 0; index < pairCount; index += 1) {
      const operation = index === 0 ? 'op-1' : 'op-' + (index + 1);
      facts.push(approval('bench-composite-approval-' + index, operation, index === 0 ? 'denied' : 'approved', index * 2 + 1));
      facts.push(start('bench-composite-start-' + index, operation, index * 2 + 2));
    }
    facts.push(finish('bench-composite-finish', 'op-1', size + 1));
    while (facts.length < size) facts.push(fact({ id: 'bench-composite-filler-' + facts.length, predicate: 'EventObserved', op: 'op-1', seq: size + 2 }));
    const maximum = Math.max(0, Math.floor(pairCount / 2));
    input = buildInput({ family: 'approval', facts, scope: operationScope, policy: approvalPolicy(operationScope, { max: maximum }), coverage: [...countCoverage(), ...approvalCoverage(operationScope)] });
  } else {
    const mode = name === 'unknown-heavy' || name === 'partial-match-stress' ? 'unknown' : 'unique';
    for (let index = 0; index < size; index += 1) {
      const operation = mode === 'unknown' ? unknown('OperationKey', 'synthetic-op', 'benchmark identity not captured') : index === 0 ? 'op-1' : 'bench-op-' + index;
      facts.push(fact({ id: 'bench-start-' + index, predicate: 'ToolStarted', op: operation, seq: index + 1 }));
    }
    input = buildInput({ family: 'count', facts, scope: turnScope, policy: policy({ max: Math.floor(size / 2), targetScope: turnScope }), coverage: countCoverage() });
    if (name === 'partial-match-stress') budget = Object.assign(budget, { maxActivePartialMatches: Math.max(10, Math.floor(size / 2)) });
  }
  if (name === 'high-branching' || name === 'multiple-rules') {
    facts = Array.from({ length: size }, (_, index) => fact({ id: 'bench-branch-' + index, predicate: 'ToolStarted', op: index === 0 ? 'op-1' : 'bench-op-' + index, seq: index + 1 }));
    input = buildInput({ family: 'count', facts, scope: turnScope, policy: policy({ max: Math.floor(size / 2), targetScope: turnScope }), coverage: countCoverage() });
  }
  const rules = makeRuleSet(family, name, size);
  return { name, family, scale_events: size, input, budget, rules };
}

function compileRows(workload, variant) {
  const isNamed = variant.startsWith('B_NAMED');
  const isC = variant.startsWith('C_');
  if (variant === 'B_DIRECT' || variant === 'B_DIRECT_TRACE') return workload.rules.map(row => ({ rule: row.direct, root: null, compilation: null }));
  return workload.rules.map(row => {
    const start = performance.now();
    const compiled = isNamed ? expandNamedRule(row.named, B_NAMED_MODULE_LIBRARY) : compileRule(row.c, C_BRICK_LIBRARY);
    return { rule: compiled.rule, root: isNamed ? row.named : row.c, compilation: compiled.compilation, setup_ms: performance.now() - start, kind: isNamed ? 'named' : 'c' };
  });
}

function invoke(workload, variant, prepared = null) {
  const trace = variant === 'B_DIRECT_TRACE' || variant === 'C_TRACE';
  const compileDuringRun = ['B_NAMED_COMPILE_EVAL', 'C_COMPILE_EVAL', 'C_TRACE'].includes(variant);
  const compileStart = performance.now();
  const compiled = compileDuringRun ? compileRows(workload, variant) : prepared.compiled;
  const compileMs = compileDuringRun ? performance.now() - compileStart : 0;
  const results = [];
  for (let index = 0; index < compiled.length; index += 1) {
    const item = compiled[index];
    const result = evaluateRule(item.rule, workload.input, { budget: workload.budget, trace }).results[0];
    results.push(variant === 'C_TRACE' ? attachExplanation(result, item.root, item.compilation) : result);
  }
  return { results, compilation_ms: compileMs, trace };
}

function prepare(workload, variant) {
  if (variant === 'B_DIRECT' || variant === 'B_DIRECT_TRACE') return { compiled: compileRows(workload, variant), setup_compilation_ms: null };
  if (!['B_NAMED_PRECOMPILED', 'C_PRECOMPILED'].includes(variant)) return { compiled: null, setup_compilation_ms: null };
  const startTime = performance.now();
  const compiled = compileRows(workload, variant);
  return { compiled, setup_compilation_ms: performance.now() - startTime };
}
function summarize(outcome) {
  const results = outcome.results;
  return {
    result_count: results.length,
    matched_result_count: results.filter(result => result.truth_value === 'TRUE').length,
    evaluation_steps: results.reduce((sum, result) => sum + result.resource_usage.evaluation_steps, 0),
    intermediate_candidates: results.reduce((sum, result) => sum + result.resource_usage.active_partial_matches, 0),
    evidence_references: results.reduce((sum, result) => sum + result.resource_usage.evidence_references, 0),
    limit_reached_count: results.filter(result => result.evaluation_status === 'LIMIT_REACHED').length,
    serialized_result_bytes: results.reduce((sum, result) => sum + Buffer.byteLength(stableStringify(result)), 0),
    explanation_trace_bytes: results.reduce((sum, result) => sum + (result.extensions ? Buffer.byteLength(stableStringify(result.extensions)) : result.evaluation_trace ? Buffer.byteLength(stableStringify(result.evaluation_trace)) : 0), 0)
  };
}
function measure(workload, variant, prepared) {
  const cpu = process.cpuUsage();
  const startTime = performance.now();
  const outcome = invoke(workload, variant, prepared);
  const wall = performance.now() - startTime;
  const cpuDelta = process.cpuUsage(cpu);
  return Object.assign({ wall_ms: wall, compilation_ms: outcome.compilation_ms, cpu_user_ms: cpuDelta.user / 1000, cpu_system_ms: cpuDelta.system / 1000 }, summarize(outcome));
}
function percentile(values, q) {
  const sorted = values.slice().sort((a, b) => a - b);
  const position = (sorted.length - 1) * q;
  const low = Math.floor(position), high = Math.ceil(position);
  if (low === high) return sorted[low];
  return sorted[low] + (sorted[high] - sorted[low]) * (position - low);
}
function stat(values) {
  return { p50: Number(percentile(values, 0.5).toFixed(4)), p95: Number(percentile(values, 0.95).toFixed(4)), min: Number(Math.min(...values).toFixed(4)), max: Number(Math.max(...values).toFixed(4)) };
}
function environment() {
  return { node: process.version, os: os.type() + ' ' + os.release(), platform: process.platform, arch: os.arch(), cpu_model: os.cpus()[0] ? os.cpus()[0].model : 'unknown', logical_cpus: os.availableParallelism ? os.availableParallelism() : os.cpus().length, total_memory_bytes: os.totalmem() };
}

function runPerformanceBenchmark() {
  const rows = [];
  for (const size of SCALES) {
    for (const workloadName of WORKLOADS) {
      const workload = buildWorkload(workloadName, size);
      const prepared = Object.fromEntries(VARIANTS.map(variant => [variant, prepare(workload, variant)]));
      const samples = Object.fromEntries(VARIANTS.map(variant => [variant, []]));
      // Warm-up is separate, with deterministic rotation matching measured runs.
      for (let warm = 0; warm < WARMUPS; warm += 1) {
        const offset = (warm + WORKLOADS.indexOf(workloadName) + SCALES.indexOf(size)) % VARIANTS.length;
        for (let j = 0; j < VARIANTS.length; j += 1) {
          const variant = VARIANTS[(j + offset) % VARIANTS.length];
          invoke(workload, variant, prepared[variant]);
        }
      }
      for (let repetition = 0; repetition < REPETITIONS; repetition += 1) {
        const offset = (repetition + WORKLOADS.indexOf(workloadName) + SCALES.indexOf(size)) % VARIANTS.length;
        for (let j = 0; j < VARIANTS.length; j += 1) {
          const variant = VARIANTS[(j + offset) % VARIANTS.length];
          samples[variant].push(measure(workload, variant, prepared[variant]));
        }
      }
      for (const variant of VARIANTS) {
        const values = samples[variant];
        const sum = key => values.reduce((total, sample) => total + sample[key], 0) / values.length;
        const first = values[0];
        rows.push({ workload: workloadName, scale_events: size, variant, warmups: WARMUPS, measured_repetitions: REPETITIONS,
          setup_compilation_ms: prepared[variant].setup_compilation_ms === null ? null : Number(prepared[variant].setup_compilation_ms.toFixed(4)),
          wall_ms: stat(values.map(sample => sample.wall_ms)), compilation_ms: stat(values.map(sample => sample.compilation_ms)),
          cpu_user_ms_median: Number(percentile(values.map(sample => sample.cpu_user_ms), 0.5).toFixed(4)), cpu_system_ms_median: Number(percentile(values.map(sample => sample.cpu_system_ms), 0.5).toFixed(4)),
          evaluation_steps_median: Number(percentile(values.map(sample => sample.evaluation_steps), 0.5).toFixed(0)), intermediate_candidates_median: Number(percentile(values.map(sample => sample.intermediate_candidates), 0.5).toFixed(0)),
          evidence_references_median: Number(percentile(values.map(sample => sample.evidence_references), 0.5).toFixed(0)), matched_result_count_median: Number(percentile(values.map(sample => sample.matched_result_count), 0.5).toFixed(0)),
          result_count_median: Number(percentile(values.map(sample => sample.result_count), 0.5).toFixed(0)), limit_reached_rate: Number((sum('limit_reached_count') / sum('result_count')).toFixed(4)),
          serialized_result_bytes_median: Number(percentile(values.map(sample => sample.serialized_result_bytes), 0.5).toFixed(0)), explanation_trace_bytes_median: Number(percentile(values.map(sample => sample.explanation_trace_bytes), 0.5).toFixed(0)),
          process_peak_rss_mb: Number((process.resourceUsage().maxRSS / 1024).toFixed(2)) });
      }
      if (global.gc) global.gc();
    }
  }
  return {
    schema: 'phase-1.4-performance-benchmark.v1', generated_at: new Date().toISOString(), environment: environment(),
    method: { warmups: WARMUPS, measured_repetitions: REPETITIONS, scales_events: SCALES, variants: VARIANTS, workloads: WORKLOADS, order: 'deterministically rotated by repetition, workload and scale', budget: DEFAULT_BUDGET, synthetic_only: true, input_same_across_variants: true, process_rss_note: 'This run-level process RSS is not attributed per variant; see isolated-memory-benchmark-data.json.' },
    rows
  };
}

function memoryChild(variant, workloadName, size) {
  const workload = buildWorkload(workloadName, size);
  const prepared = prepare(workload, variant);
  for (let index = 0; index < WARMUPS; index += 1) invoke(workload, variant, prepared);
  if (global.gc) global.gc();
  const heapBefore = process.memoryUsage();
  const peakBefore = process.resourceUsage().maxRSS;
  const measured = invoke(workload, variant, prepared); // one fresh-process measured operation after equal setup and GC
  if (global.gc) global.gc();
  const heapAfter = process.memoryUsage();
  const peakAfter = process.resourceUsage().maxRSS;
  const defs = workload.rules;
  const definition = variant.startsWith('B_NAMED') ? { roots: defs.map(item => item.named), library: B_NAMED_MODULE_LIBRARY }
    : variant.startsWith('C_') ? { roots: defs.map(item => item.c), library: C_BRICK_LIBRARY }
      : { roots: defs.map(item => item.direct), library: null };
  return {
    schema: 'phase-1.4-memory-row.v1', variant, workload: workloadName, scale_events: size,
    heap_used_before_bytes: heapBefore.heapUsed, heap_total_before_bytes: heapBefore.heapTotal,
    heap_used_after_gc_bytes: heapAfter.heapUsed, heap_total_after_gc_bytes: heapAfter.heapTotal,
    peak_rss_before_eval_mib: Number((peakBefore / 1024).toFixed(2)), peak_rss_process_mib: Number((peakAfter / 1024).toFixed(2)),
    serialized_definition_bytes: Buffer.byteLength(stableStringify(definition)),
    serialized_root_bytes: defs.reduce((sum, item) => sum + Buffer.byteLength(stableStringify(variant.startsWith('B_NAMED') ? item.named : variant.startsWith('C_') ? item.c : item.direct)), 0),
    serialized_library_bytes: definition.library ? Buffer.byteLength(stableStringify(definition.library)) : 0,
    serialized_result_bytes: measured.results.reduce((sum, result) => sum + Buffer.byteLength(stableStringify(result)), 0),
    explanation_trace_bytes: measured.results.reduce((sum, result) => sum + (result.extensions ? Buffer.byteLength(stableStringify(result.extensions)) : result.evaluation_trace ? Buffer.byteLength(stableStringify(result.evaluation_trace)) : 0), 0),
    measured_process_peak_rss_source: 'process.resourceUsage().maxRSS in this isolated child process',
    warmups: WARMUPS, gc_before_measure: Boolean(global.gc), setup_compilation_ms: prepared.setup_compilation_ms === null ? null : Number(prepared.setup_compilation_ms.toFixed(4))
  };
}

function runMemoryBenchmark() {
  const rows = [];
  const total = WORKLOADS.length * SCALES.length * VARIANTS.length;
  let index = 0;
  for (const size of SCALES) {
    for (const workload of WORKLOADS) {
      const offset = (WORKLOADS.indexOf(workload) + SCALES.indexOf(size)) % VARIANTS.length;
      for (let j = 0; j < VARIANTS.length; j += 1) {
        const variant = VARIANTS[(j + offset) % VARIANTS.length];
        const child = spawnSync(process.execPath, ['--expose-gc', __filename, '--memory-child', variant, workload, String(size)], { encoding: 'utf8', maxBuffer: 2 * 1024 * 1024 });
        if (child.status !== 0) throw new Error('memory child failed for ' + [variant, workload, size].join('/') + ': ' + child.stderr);
        rows.push(JSON.parse(child.stdout.trim()));
        index += 1;
        if (process.env.PHASE14_PROGRESS) process.stderr.write(index + '/' + total + '\n');
      }
    }
  }
  return { schema: 'phase-1.4-isolated-memory-benchmark.v1', generated_at: new Date().toISOString(), environment: environment(), method: { child_processes: 'one fresh Node process for each workload/scale/variant', warmups: WARMUPS, scales_events: SCALES, variants: VARIANTS, workloads: WORKLOADS, gc: 'child invoked with --expose-gc; garbage collection before metric capture', rss_isolated: true, heap_metric_note: 'heap used/total are instantaneous snapshots after a forced GC; maxRSS is the child process high-water mark.' }, rows };
}

if (process.argv[2] === '--memory-child') {
  const [, , , variant, workload, sizeText] = process.argv;
  process.stdout.write(JSON.stringify(memoryChild(variant, workload, Number(sizeText))));
} else if (require.main === module) {
  const outputDirectory = path.resolve(process.argv[3] || 'artifacts/research-reports/phase-1.4');
  fs.mkdirSync(outputDirectory, { recursive: true });
  if (process.argv[2] === '--performance-only') {
    fs.writeFileSync(path.join(outputDirectory, 'performance-benchmark-data.json'), JSON.stringify(runPerformanceBenchmark(), null, 2) + '\n');
  } else if (process.argv[2] === '--memory-only') {
    fs.writeFileSync(path.join(outputDirectory, 'isolated-memory-benchmark-data.json'), JSON.stringify(runMemoryBenchmark(), null, 2) + '\n');
  } else {
    fs.writeFileSync(path.join(outputDirectory, 'performance-benchmark-data.json'), JSON.stringify(runPerformanceBenchmark(), null, 2) + '\n');
    fs.writeFileSync(path.join(outputDirectory, 'isolated-memory-benchmark-data.json'), JSON.stringify(runMemoryBenchmark(), null, 2) + '\n');
  }
}

module.exports = { runPerformanceBenchmark, runMemoryBenchmark, buildWorkload, VARIANTS, WORKLOADS, SCALES };
