'use strict';

const os = require('node:os');
const { performance } = require('node:perf_hooks');
const { COUNT_RULE, APPROVAL_RULE } = require('../packages/rule-eval-lab/rules');
const { fact, policy, scope, makeInput, fullCountCoverage, fullApprovalCoverage, typed, unknown } = require('../packages/rule-eval-lab/fixtures');
const { evaluateRule, DEFAULT_BUDGET } = require('../packages/rule-eval-lab/evaluator');
const { compileRule } = require('../packages/rule-eval-lab/model-c');
const { BRICK_LIBRARY, compositionalRoot, attachExplanation } = require('../packages/rule-eval-lab/compositional');

const WARMUPS = 2;
const SAMPLES = 5;
const SCALES = [100, 1000, 10000];
const VARIANTS = ['B_DIRECT', 'C_COMPILE_EVAL', 'C_PRECOMPILED', 'C_TRACE'];

function countInput(size, mode) {
  const target = scope();
  const facts = [];
  for (let index = 0; index < size; index += 1) {
    let op = 'bench-op-' + index;
    if (mode === 'duplicate-heavy') op = 'one-repeated-operation';
    if (mode === 'unknown-heavy') op = unknown('OperationKey', 'synthetic-op', 'benchmark identity omitted');
    if (mode === 'partial-stress') op = null;
    facts.push(fact({ id: 'bench-start-' + index, predicate: 'ToolStarted', op, seq: index + 1 }));
  }
  const threshold = mode === 'duplicate-heavy' ? size : Math.floor(size / 2);
  return makeInput({ facts, policy_: policy({ max: threshold }), coverage: fullCountCoverage(target), scope_: target });
}

function approvalInput(size) {
  const target = scope({ operation: 'approval-op-0' });
  const pairCount = Math.floor(size / 2);
  const facts = [];
  for (let index = 0; index < pairCount; index += 1) {
    const op = 'approval-op-' + index;
    facts.push(fact({ id: 'bench-approval-' + index, predicate: 'ApprovalDecisionObserved', op, decision: 'approved', channel: 'ui', seq: index * 2 + 1 }));
    facts.push(fact({ id: 'bench-start-' + index, predicate: 'ToolStarted', op, seq: index * 2 + 2 }));
  }
  return makeInput({ facts, policy_: policy({ approvalRequired: true, max: pairCount + 1, targetScope: target }), coverage: fullApprovalCoverage(target), scope_: target });
}

function makeHighBranchRule(branches) {
  const count = structuredClone(COUNT_RULE.condition.children[1]);
  return Object.assign({}, structuredClone(COUNT_RULE), {
    rule_id: 'BENCH-HIGH-BRANCH-' + branches,
    condition: { op: 'AND', children: [structuredClone(COUNT_RULE.condition.children[0]), ...Array.from({ length: branches }, () => structuredClone(count))] }
  });
}

function makeManyRules(count) {
  return Array.from({ length: count }, (_, index) => Object.assign({}, structuredClone(COUNT_RULE), {
    rule_id: 'BENCH-MANY-' + String(index).padStart(2, '0'), version: '1.0.0'
  }));
}

function summarizeResult(value, trace) {
  const results = Array.isArray(value) ? value : value.results;
  const one = results[0];
  let steps = 0;
  let partials = 0;
  let evidence = 0;
  let limited = 0;
  let matched = 0;
  for (const result of results) {
    steps += result.resource_usage ? result.resource_usage.evaluation_steps : 0;
    partials += result.resource_usage ? result.resource_usage.active_partial_matches : 0;
    evidence += result.resource_usage ? result.resource_usage.evidence_references : 0;
    if (result.evaluation_status === 'LIMIT_REACHED') limited += 1;
    if (result.truth_value === 'TRUE') matched += 1;
  }
  const traceBytes = trace ? results.reduce((sum, result) => sum + (result.extensions ? Buffer.byteLength(JSON.stringify(result.extensions)) : 0), 0) : 0;
  return { result_count: results.length, matched_result_count: matched, truth_value: one ? one.truth_value : null, evaluation_status: one ? one.evaluation_status : 'EMPTY', steps, partials, evidence, limited, trace_bytes: traceBytes };
}

function measure(fn, trace) {
  const cpuStart = process.cpuUsage();
  const wallStart = performance.now();
  const outcome = fn();
  const wallMs = performance.now() - wallStart;
  const cpu = process.cpuUsage(cpuStart);
  const value = outcome && Object.hasOwn(outcome, 'value') ? outcome.value : outcome;
  return Object.assign({ wall_ms: wallMs, compilation_ms: outcome && outcome.compilation_ms || 0, cpu_user_ms: cpu.user / 1000, cpu_system_ms: cpu.system / 1000 }, summarizeResult(value, trace));
}

function percentile(values, q) {
  const sorted = values.slice().sort((a, b) => a - b);
  const position = (sorted.length - 1) * q;
  const low = Math.floor(position);
  const high = Math.ceil(position);
  if (low === high) return sorted[low];
  return sorted[low] + (sorted[high] - sorted[low]) * (position - low);
}

function stats(samples, key) {
  const values = samples.map(sample => sample[key]);
  return {
    median: Number(percentile(values, 0.5).toFixed(4)),
    min: Number(Math.min(...values).toFixed(4)),
    max: Number(Math.max(...values).toFixed(4)),
    p95_empirical: Number(percentile(values, 0.95).toFixed(4))
  };
}

function* workloadSet(size) {
  const base = countInput(size, 'unique');
  yield { name: 'operation-count', rule: COUNT_RULE, input: base, budget: DEFAULT_BUDGET, many: false };
  yield { name: 'approval-correlation', rule: APPROVAL_RULE, input: approvalInput(size), budget: DEFAULT_BUDGET, many: false };
  yield { name: 'unknown-heavy', rule: COUNT_RULE, input: countInput(size, 'unknown-heavy'), budget: DEFAULT_BUDGET, many: false };
  yield { name: 'duplicate-heavy', rule: COUNT_RULE, input: countInput(size, 'duplicate-heavy'), budget: DEFAULT_BUDGET, many: false };
  yield { name: 'high-branching-8', rule: makeHighBranchRule(8), input: base, budget: DEFAULT_BUDGET, many: false };
  yield { name: 'many-rules-16', rule: COUNT_RULE, input: base, budget: DEFAULT_BUDGET, many: true };
  yield { name: 'partial-match-stress', rule: COUNT_RULE, input: countInput(size, 'partial-stress'), budget: Object.assign({}, DEFAULT_BUDGET, { maxActivePartialMatches: Math.max(10, Math.floor(size / 2)) }), many: false };
}

function runVariant(workload, variant) {
  const roots = workload.many ? makeManyRules(16).map(compositionalRoot) : [compositionalRoot(workload.rule)];
  const rules = workload.many ? makeManyRules(16) : [workload.rule];
  let precompiled = null;
  let setupCompilationMs = null;
  if (variant === 'C_PRECOMPILED') {
    const start = performance.now();
    precompiled = roots.map(root => compileRule(root, BRICK_LIBRARY, { budget: workload.budget }));
    setupCompilationMs = performance.now() - start;
  }
  function invoke() {
    if (variant === 'B_DIRECT') return rules.map(rule => evaluateRule(rule, workload.input, { budget: workload.budget }).results[0]);
    if (variant === 'C_PRECOMPILED') return precompiled.map(item => evaluateRule(item.rule, workload.input, { budget: workload.budget }).results[0]);
    if (variant === 'C_COMPILE_EVAL' || variant === 'C_TRACE') {
      const compileStart = performance.now();
      const compiled = roots.map(root => compileRule(root, BRICK_LIBRARY, { budget: workload.budget }));
      const compilationMs = performance.now() - compileStart;
      const results = compiled.map(item => {
        const result = evaluateRule(item.rule, workload.input, { budget: workload.budget, trace: variant === 'C_TRACE' }).results[0];
        return variant === 'C_TRACE' ? attachExplanation(result, roots[compiled.indexOf(item)], item.compilation) : result;
      });
      return { value: results, compilation_ms: compilationMs };
    }
    return [];
  }
  const trace = variant === 'C_TRACE';
  for (let index = 0; index < WARMUPS; index += 1) invoke();
  const samples = Array.from({ length: SAMPLES }, () => measure(invoke, trace));
  const limited = samples.reduce((sum, sample) => sum + sample.limited, 0) / samples.reduce((sum, sample) => sum + sample.result_count, 0);
  return {
    workload: workload.name,
    variant,
    warmups: WARMUPS,
    measured_repetitions: SAMPLES,
    setup_compilation_ms: setupCompilationMs === null ? null : Number(setupCompilationMs.toFixed(4)),
    wall_ms: stats(samples, 'wall_ms'),
    compilation_ms: stats(samples, 'compilation_ms'),
    cpu_user_ms: stats(samples, 'cpu_user_ms'),
    cpu_system_ms: stats(samples, 'cpu_system_ms'),
    evaluation_steps_median: stats(samples, 'steps').median,
    intermediate_state_candidates_median: stats(samples, 'partials').median,
    evidence_references_median: stats(samples, 'evidence').median,
    result_count_median: stats(samples, 'result_count').median,
    matched_result_count_median: stats(samples, 'matched_result_count').median,
    limit_reached_rate: Number(limited.toFixed(4)),
    explanation_trace_bytes_median: stats(samples, 'trace_bytes').median,
    process_peak_rss_mb: Number((process.resourceUsage().maxRSS / 1024).toFixed(2))
  };
}

function runBenchmark() {
  const results = [];
  for (const scale of SCALES) {
    for (const workload of workloadSet(scale)) {
      for (const variant of VARIANTS) results.push(Object.assign({ scale_events: scale }, runVariant(workload, variant)));
      if (global.gc) global.gc();
    }
  }
  return {
    benchmark_schema: 'rule-lab-benchmark.v1',
    generated_at: new Date().toISOString(),
    machine: {
      node: process.version,
      os: os.type() + ' ' + os.release(),
      platform: process.platform,
      architecture: os.arch(),
      cpu_model: os.cpus()[0] ? os.cpus()[0].model : 'unknown',
      logical_cpus: os.availableParallelism ? os.availableParallelism() : os.cpus().length,
      total_memory_bytes: os.totalmem(),
      peak_rss_source: 'process.resourceUsage().maxRSS converted from KiB; process-wide high-water mark'
    },
    method: {
      warmups: WARMUPS,
      measured_repetitions: SAMPLES,
      scales_events: SCALES,
      resource_budget: DEFAULT_BUDGET,
      note: 'Synchronous synthetic microbenchmarks; invoke with --expose-gc so unused fixture sets are reclaimed between workloads. C_PRECOMPILED reports evaluation only and its setup compile time separately. C_COMPILE_EVAL and C_TRACE include compilation. Peak RSS is the process-wide high-water mark, not isolated per row.'
    },
    results
  };
}

if (require.main === module) process.stdout.write(JSON.stringify(runBenchmark(), null, 2) + '\n');
module.exports = { runBenchmark, workloadSet, runVariant };
