#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const { launchEngine, waitForEngine, requestEngine, runtimePaths, readPrivateJson, stopEngine } = require('../apps/cli/engine-manager');
const { appendPrediction } = require('../apps/monitor/prediction/storage');

const SAMPLES = Math.max(20, Math.min(500, Number.parseInt(process.env.P3_SAMPLES || '100', 10) || 100));
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'agenzer-phase3-perf-'));
const sessionId = randomUUID();
const percentiles = values => {
  const sorted = [...values].sort((a, b) => a - b);
  return { samples: sorted.length, median_ms: Number(sorted[Math.floor((sorted.length - 1) * 0.5)].toFixed(3)), p95_ms: Number(sorted[Math.ceil(sorted.length * 0.95) - 1].toFixed(3)) };
};

async function main() {
  const startupStarted = performance.now();
  launchEngine(directory, 'mock');
  const health = await waitForEngine(directory);
  const startupMs = performance.now() - startupStarted;
  const runtime = readPrivateJson(runtimePaths(directory).config);
  const ipc = [], persistence = [];
  for (let index = 1; index <= SAMPLES; index++) {
    const eventId = randomUUID();
    const request = {
      schema_version: '0.1.0', request_id: randomUUID(), session_id: sessionId, native_session_id: null,
      agent_type: 'codex', capture_mode: 'metadata', based_on_sequence_number: index, anchor_event_id: eventId,
      requested_at: new Date().toISOString(),
      event_prefix: [{ event_schema_version: '0.2.0', session_id: sessionId, event_id: eventId, sequence_number: index, event_type: 'TOOL_REQUESTED', observed_at: new Date().toISOString(), occurred_at: null, native_session_id: null, source: { type: 'codex_hook' }, correlation: { turn_id: null, tool_call_id: null, item_id: null, parent_event_id: null }, tool_name: null, capture_mode: 'metadata', redacted: false, truncated: false }],
      observation_metadata: { coverage: 'gapped', has_known_gaps: true, missing_sequence_count: index - 1, truncated: false, coalesced_inference_requests: 0 }
    };
    const ipcStarted = performance.now();
    const result = await requestEngine(runtime, 'POST', '/v1/predict', request, 2000);
    ipc.push(performance.now() - ipcStarted);
    if (result.statusCode !== 200 || result.body.simulation !== true || result.body.score_semantics !== 'synthetic_test_signal') throw new Error(`unexpected Engine response at sample ${index}`);
    const record = { ...result.body, received_at: new Date().toISOString(), staleness: { stale: false, latest_observed_sequence_number: index } };
    const storageStarted = performance.now();
    appendPrediction(directory, record);
    persistence.push(performance.now() - storageStarted);
  }
  process.stdout.write(`${JSON.stringify({ environment: { platform: process.platform, node: process.version, python: health.predictor?.name || 'deterministic-mock', external_network: false, predictor_semantics: 'synthetic_test_signal' }, startup_ms: Number(startupMs.toFixed(3)), ipc_round_trip: percentiles(ipc), prediction_persistence: percentiles(persistence), note: 'Mock measurements cover local UDS, JSON validation, fixed-signal inference, and local history writes only; they do not estimate ScopeOracle latency or prediction quality.' }, null, 2)}\n`);
}

main().catch(error => { process.stderr.write(`phase-3-performance: ${error.message}\n`); process.exitCode = 1; }).finally(async () => {
  await stopEngine(directory).catch(() => {});
  fs.rmSync(directory, { recursive: true, force: true });
});
