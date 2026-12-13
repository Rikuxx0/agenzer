'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { randomUUID } = require('node:crypto');
const { readSession } = require('../apps/monitor/storage');
const { buildTraceModel, buildBehaviorGraph, reconstructObservableState, searchEvents, TraceReplay } = require('../packages/analysis-core');

function syntheticEvents(count, sessionId) {
  const baseTime = Date.parse('2026-01-01T00:00:00.000Z');
  return Array.from({ length: count }, (_, index) => {
    const sequence = index + 1; const tool = Math.floor(index / 4); const toolEvent = index % 4 === 1 || index % 4 === 2;
    return {
      schema_version: '0.2.0', event_id: `${sessionId}-${sequence}`, session_id: sessionId,
      sequence_number: sequence, occurred_at: null, observed_at: new Date(baseTime + sequence * 25).toISOString(), persisted_at: new Date(baseTime + sequence * 25 + 2).toISOString(),
      agent: { type: 'codex', version: 'synthetic' }, source: { type: index % 5 === 0 ? 'agenzer.lifecycle' : 'codex_hook', adapter_version: 'benchmark' },
      event_type: toolEvent ? (index % 4 === 1 ? 'TOOL_REQUESTED' : 'TOOL_COMPLETED') : (index % 7 === 0 ? 'USER_PROMPT' : 'AGENT_MESSAGE'),
      native_session_id: 'synthetic-native', correlation: { turn_id: `turn-${Math.floor(tool / 5)}`, tool_call_id: toolEvent ? `call-${tool}` : null, item_id: null, parent_event_id: null },
      payload: { tool_name: toolEvent ? `tool-${tool % 7}` : null, prompt_bytes: 24, details: { command: `read fixture ${tool}`, output: `synthetic result ${tool}`, sample: 'bounded synthetic detail used for local performance measurement' } },
      execution_status: index % 4 === 1 ? 'PROPOSED' : index % 4 === 2 ? 'COMPLETED' : 'UNKNOWN', authorization_status: 'UNKNOWN', observation_status: 'OBSERVED',
      data_capture: { mode: 'detailed', redacted: false, truncated: false }
    };
  });
}
function median(values) { const sorted = [...values].sort((a, b) => a - b); return sorted[Math.floor(sorted.length / 2)]; }
function sample(fn, rounds = 5) { const values = []; for (let i = 0; i < rounds; i++) { const start = performance.now(); fn(); values.push(performance.now() - start); } return median(values); }
function round(value) { return Math.round(value * 100) / 100; }

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agenzer-phase2-perf-'));
try {
  process.stdout.write(`Node ${process.version} · ${process.platform} ${process.arch} · median of 5 runs (readSession load median of 3)\n`);
  for (const count of [100, 1000, 10000]) {
    const sessionId = randomUUID(); const events = syntheticEvents(count, sessionId); const filename = path.join(dir, `${sessionId}.jsonl`);
    fs.writeFileSync(filename, events.map(event => JSON.stringify(event)).join('\n') + '\n', { mode: 0o600 });
    const storageMs = sample(() => readSession(dir, sessionId), 3);
    const traceMs = sample(() => buildTraceModel(events));
    const graphMs = sample(() => buildBehaviorGraph(events, { maxEvents: 1000 }));
    const stateMs = sample(() => reconstructObservableState(events, Math.floor(count / 2)));
    const searchMs = sample(() => searchEvents(events, { query: 'synthetic result 42', limit: 100 }));
    const replay = new TraceReplay(events); replay.seek(Math.floor(count / 2));
    const replayStepMs = sample(() => replay.stepForward());
    const selectionStart = performance.now(); for (let i = 0; i < 10000; i++) void events[i % count]; const selectionUs = (performance.now() - selectionStart) * 1000 / 10000;
    process.stdout.write(JSON.stringify({ events: count, session_load_ms_median: round(storageMs), trace_model_ms_median: round(traceMs), graph_build_ms_median_max_1000_events: round(graphMs), state_reconstruction_ms_median_at_midpoint: round(stateMs), literal_search_ms_median: round(searchMs), replay_next_step_ms_median: round(replayStepMs), array_event_selection_us_mean: round(selectionUs) }) + '\n');
    fs.unlinkSync(filename);
  }
  process.stdout.write(`Heap used after run: ${Math.round(process.memoryUsage().heapUsed / 1024 / 1024)} MiB (process-wide snapshot; not isolated per trace)\n`);
} finally { fs.rmSync(dir, { recursive: true, force: true }); }
