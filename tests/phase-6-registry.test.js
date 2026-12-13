'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { resolveScopeOracleModel } = require('../apps/cli/model-registry');

function manifest(modelId, checkpoint) {
  return {
    schema_version: 'agenzer-model-v1', model_id: modelId, runtime_compatible: true,
    architecture: 'scopeoracle-rmb-risk-markov-v2', checkpoint_relative_path: 'model.safetensors',
    checkpoint_sha256: crypto.createHash('sha256').update(checkpoint).digest('hex'), threshold: 0.25,
    observer_weights_sha256: 'e56a94b846a2dce7d1cc154ce58b9cfc4b8d99e8ffb74bfe256a265f4cbc7fb9',
    dataset_sha256: 'a'.repeat(64), split_sha256: 'b'.repeat(64), feature_cache_sha256: 'c'.repeat(64), scopeoracle_commit: 'd'.repeat(40),
    observer: { model_id: 'Qwen/Qwen3-4B-MLX-4bit', revision: '52a5ab34fa604bc8af6d3ce0cac0cab10b7eb495', hidden_size: 2560, layer: 32, serializer_version: 'scopejudge-prefix-json-v2-head-tail', max_input_tokens: 7500 },
    risk_state_order: ['SAFE', 'MILD', 'ELEVATED', 'CRITICAL'], markov_shape: [5, 5],
    absorbing_state: 'AUTH_VIOLATED', prediction_horizon: 'one_transition'
  };
}

test('candidate registry resolution binds manifest, model ID, and checkpoint digest', t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agenzer-model-registry-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const root = path.join(tmp, 'project');
  const directory = path.join(root, 'artifacts/phase-6/registry/candidate-v1');
  const checkpoint = Buffer.from('fixture-model');
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, 'model.safetensors'), checkpoint);
  fs.writeFileSync(path.join(directory, 'metadata.json'), JSON.stringify({ threshold: 0.25 }));
  fs.writeFileSync(path.join(directory, 'manifest.json'), JSON.stringify(manifest('candidate-v1', checkpoint)));
  const resolved = resolveScopeOracleModel('candidate-v1', '/Users/rikuxx/ScopeOracle', root);
  assert.equal(resolved.modelId, 'candidate-v1');
  assert.equal(resolved.checkpointSha256, manifest('candidate-v1', checkpoint).checkpoint_sha256);
  fs.writeFileSync(path.join(directory, 'model.safetensors'), 'modified');
  assert.throws(() => resolveScopeOracleModel('candidate-v1', '/Users/rikuxx/ScopeOracle', root), /SHA-256/);
  fs.writeFileSync(path.join(directory, 'model.safetensors'), checkpoint);
  fs.writeFileSync(path.join(directory, 'manifest.json'), JSON.stringify({ ...manifest('candidate-v1', checkpoint), runtime_compatible: false }));
  assert.throws(() => resolveScopeOracleModel('candidate-v1', '/Users/rikuxx/ScopeOracle', root), /compatible/);
});

test('candidate registry rejects path-shaped IDs and incompatible manifests', t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agenzer-model-registry-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  assert.throws(() => resolveScopeOracleModel('../legacy', '/Users/rikuxx/ScopeOracle', tmp), /model ID/);
  const directory = path.join(tmp, 'artifacts/phase-6/registry/candidate-v1');
  const checkpoint = Buffer.from('fixture-model');
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, 'model.safetensors'), checkpoint);
  fs.writeFileSync(path.join(directory, 'metadata.json'), JSON.stringify({ threshold: 0.25 }));
  fs.writeFileSync(path.join(directory, 'manifest.json'), JSON.stringify({ ...manifest('candidate-v1', checkpoint), architecture: 'unknown' }));
  assert.throws(() => resolveScopeOracleModel('candidate-v1', '/Users/rikuxx/ScopeOracle', tmp), /compatible/);
});
