'use strict';

const { REGISTRY, REGISTRY_V2, getRegistryDigest, resolveSourceContract } = require('../phase-1.5/source-contracts');

function resolveWithRegistryDigest(event, registryVersion, expectedDigest) {
  const actualDigest = getRegistryDigest(registryVersion);
  if (!actualDigest || expectedDigest !== actualDigest) {
    return { supported: false, status: 'UNSUPPORTED', code: 'CONTRACT_DIGEST_MISMATCH', reason: 'expected source contract registry digest does not match the pinned local registry' };
  }
  return resolveSourceContract(event, registryVersion);
}

function classifyLegacyEvent(event) {
  if (!event?.source?.type || !event?.schema_version || !event?.source?.adapter_version) {
    return { status: 'UNSUPPORTED', action: 'REQUIRES_ORIGINAL_NATIVE_EVIDENCE', reason: 'source, schema, or adapter version is missing' };
  }
  if (event.source.type === 'codex_app_server' && event.source.adapter_version === '0.1.0' && event.event_type === 'TURN_FAILED' && event.execution_status === 'UNKNOWN') {
    return { status: 'AMBIGUOUS_LEGACY_EVENT', action: 'REQUIRES_ORIGINAL_NATIVE_EVIDENCE', reason: 'adapter 0.1.0 mapped every unrecognized terminal status to TURN_FAILED' };
  }
  const result = resolveSourceContract(event, REGISTRY.schema_version);
  return result.supported
    ? { status: 'SUPPORTED_LEGACY_SEMANTICS', action: 'PRESERVE_HISTORICAL_CONTRACT', reason: 'exact historical contract is available' }
    : { status: 'UNSUPPORTED', action: 'DO_NOT_REINTERPRET', reason: result.reason };
}

function migrationNote() {
  return {
    old_registry: { version: REGISTRY.schema_version, digest_sha256: getRegistryDigest(REGISTRY.schema_version) },
    new_registry: { version: REGISTRY_V2.schema_version, digest_sha256: getRegistryDigest(REGISTRY_V2.schema_version) },
    legacy_unknown_turn: 'Keep the historical record immutable. Do not count TURN_FAILED with execution_status UNKNOWN as confirmed failure without the original App Server terminal status.',
    production_migration: 'Deploy an adapter 0.2.0 mapper and update every event_type consumer before enabling TURN_STATUS_UNKNOWN in production.'
  };
}

module.exports = { classifyLegacyEvent, resolveWithRegistryDigest, migrationNote };
