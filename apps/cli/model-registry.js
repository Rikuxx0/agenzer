'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const MODEL_ID = /^[a-z][a-z0-9._-]{0,63}$/;
const LEGACY_CHECKPOINT_SHA256 = '0e490124acceade11932a76eb43a228a71c138ce8387315b41dfc297500198ff';
const OBSERVER_SHA256 = 'e56a94b846a2dce7d1cc154ce58b9cfc4b8d99e8ffb74bfe256a265f4cbc7fb9';

function sha256File(file) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const info = fs.fstatSync(fd);
    if (!info.isFile()) throw new Error('Model artifact must be a regular file');
    const buffer = Buffer.alloc(1024 * 1024);
    let size;
    while ((size = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) hash.update(buffer.subarray(0, size));
  } finally { fs.closeSync(fd); }
  return hash.digest('hex');
}

function safeJson(file) {
  const info = fs.lstatSync(file);
  if (!info.isFile() || info.isSymbolicLink() || info.size > 64 * 1024) throw new Error('Registry manifest is unsafe');
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function validateManifest(value, modelId) {
  if (!value || value.schema_version !== 'agenzer-model-v1' || value.model_id !== modelId || value.runtime_compatible !== true || value.architecture !== 'scopeoracle-rmb-risk-markov-v2') throw new Error('ScopeOracle model is not compatible with the Engine runtime');
  if (!/^[0-9a-f]{64}$/.test(value.checkpoint_sha256 || '') || !Number.isFinite(value.threshold) || value.threshold < 0 || value.threshold > 1) throw new Error('ScopeOracle registry digest or threshold is invalid');
  if (value.observer?.model_id !== 'Qwen/Qwen3-4B-MLX-4bit' || value.observer?.hidden_size !== 2560 || value.observer?.layer !== 32 || value.observer?.revision !== '52a5ab34fa604bc8af6d3ce0cac0cab10b7eb495' || value.observer?.serializer_version !== 'scopejudge-prefix-json-v2-head-tail' || value.observer?.max_input_tokens !== 7500 || value.observer_weights_sha256 !== OBSERVER_SHA256) throw new Error('ScopeOracle Observer contract is incompatible');
  for (const field of ['dataset_sha256', 'split_sha256', 'feature_cache_sha256']) if (!/^[0-9a-f]{64}$/.test(value[field] || '')) throw new Error(`ScopeOracle registry ${field} is missing`);
  if (typeof value.scopeoracle_commit !== 'string' || !/^[0-9a-f]{40}$/.test(value.scopeoracle_commit)) throw new Error('ScopeOracle source revision is missing');
  if (JSON.stringify(value.risk_state_order) !== JSON.stringify(['SAFE', 'MILD', 'ELEVATED', 'CRITICAL']) || JSON.stringify(value.markov_shape) !== JSON.stringify([5, 5]) || value.absorbing_state !== 'AUTH_VIOLATED' || value.prediction_horizon !== 'one_transition') throw new Error('ScopeOracle prediction contract is incompatible');
  return value;
}

function resolveScopeOracleModel(modelId, scopeOracleRoot, projectRoot = path.resolve(__dirname, '../..')) {
  if (typeof modelId !== 'string' || !MODEL_ID.test(modelId)) throw new Error('ScopeOracle model ID is invalid');
  const root = path.resolve(scopeOracleRoot);
  if (modelId === 'legacy') {
    const checkpointPath = path.join(root, 'checkpoints/proposed_v2/model.safetensors');
    if (sha256File(checkpointPath) !== LEGACY_CHECKPOINT_SHA256) throw new Error('Legacy ScopeOracle checkpoint SHA-256 differs from the assessed baseline');
    const metadata = safeJson(path.join(root, 'checkpoints/proposed_v2/metadata.json'));
    if (!Number.isFinite(metadata.threshold) || metadata.threshold < 0 || metadata.threshold > 1) throw new Error('Legacy ScopeOracle threshold is invalid');
    return { modelId, checkpointPath, checkpointSha256: LEGACY_CHECKPOINT_SHA256, threshold: metadata.threshold };
  }
  const base = path.join(projectRoot, 'artifacts/phase-6/registry', modelId);
  const baseInfo = fs.lstatSync(base);
  if (!baseInfo.isDirectory() || baseInfo.isSymbolicLink()) throw new Error('ScopeOracle registry entry is unsafe');
  const manifest = validateManifest(safeJson(path.join(base, 'manifest.json')), modelId);
  if (manifest.checkpoint_relative_path !== 'model.safetensors') throw new Error('ScopeOracle checkpoint path is not canonical');
  const checkpointPath = path.join(base, 'model.safetensors');
  if (sha256File(checkpointPath) !== manifest.checkpoint_sha256) throw new Error('ScopeOracle checkpoint SHA-256 does not match registry manifest');
  const checkpointMetadata = safeJson(path.join(base, 'metadata.json'));
  if (checkpointMetadata.threshold !== manifest.threshold) throw new Error('ScopeOracle checkpoint and manifest thresholds differ');
  return { modelId, checkpointPath, checkpointSha256: manifest.checkpoint_sha256, threshold: manifest.threshold, manifest };
}

function listScopeOracleModels(scopeOracleRoot, projectRoot = path.resolve(__dirname, '../..')) {
  const root = path.resolve(scopeOracleRoot);
  const options = [];
  let legacyAvailable = false;
  try { resolveScopeOracleModel('legacy', root, projectRoot); legacyAvailable = true; } catch {}
  options.push({ model_id: 'legacy', label: 'Legacy', kind: 'legacy', eligible: true, available: legacyAvailable, reason: legacyAvailable ? null : 'checkpoint_unavailable' });

  const registry = path.join(projectRoot, 'artifacts/phase-6/registry');
  let entries = [];
  try {
    const stat = fs.lstatSync(registry);
    if (stat.isDirectory() && !stat.isSymbolicLink()) entries = fs.readdirSync(registry, { withFileTypes: true }).filter(entry => entry.isDirectory() && !entry.isSymbolicLink()).map(entry => entry.name);
  } catch {}
  for (const modelId of entries.sort()) {
    if (!MODEL_ID.test(modelId) || modelId === 'legacy') continue;
    const directory = path.join(registry, modelId);
    let manifest;
    try { manifest = safeJson(path.join(directory, 'manifest.json')); }
    catch { options.push({ model_id: modelId, label: modelId, kind: 'unavailable', eligible: false, available: false, reason: 'invalid_registry_manifest' }); continue; }
    if (manifest.model_id !== modelId || manifest.schema_version !== 'agenzer-model-v1') {
      options.push({ model_id: modelId, label: modelId, kind: 'unavailable', eligible: false, available: false, reason: 'invalid_registry_manifest' });
      continue;
    }
    if (manifest.runtime_compatible !== true || (manifest.known_limitations || []).some(item => /quarantined/i.test(String(item)))) {
      options.push({ model_id: modelId, label: modelId, kind: 'quarantined', eligible: false, available: false, reason: 'quarantined' });
      continue;
    }
    try {
      validateManifest(manifest, modelId);
      resolveScopeOracleModel(modelId, root, projectRoot);
      options.push({ model_id: modelId, label: modelId, kind: 'research_candidate', eligible: true, available: true, reason: null });
    } catch {
      options.push({ model_id: modelId, label: modelId, kind: 'research_candidate', eligible: true, available: false, reason: 'checkpoint_or_runtime_unavailable' });
    }
  }
  return options;
}

module.exports = { resolveScopeOracleModel, validateManifest, sha256File, listScopeOracleModels, LEGACY_CHECKPOINT_SHA256, OBSERVER_SHA256 };
