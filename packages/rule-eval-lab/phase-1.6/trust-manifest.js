'use strict';

const { digest } = require('../canonical');
const { resolveSourceContract } = require('../phase-1.5/source-contracts');

const TRUST_MANIFEST_VERSION = 'phase-1.6-synthetic-trust-manifest.v1';
const TEST_AUTHORITY = 'P1.6_SYNTHETIC_TEST_AUTHORITY';

function eventRecord(event, contractRegistryVersion) {
  const resolved = resolveSourceContract(event, contractRegistryVersion);
  return {
    event_id: event.event_id,
    source_type: event.source?.type || null,
    adapter_version: event.source?.adapter_version || null,
    schema_version: event.schema_version || null,
    source_contract_id: resolved.supported ? resolved.contract.contract_id : null,
    content_digest: digest(event)
  };
}

function ordered(records, key) {
  return records.slice().sort((a, b) => key(a).localeCompare(key(b)));
}

function manifestBody(fixture, options = {}) {
  const body = {
    schema_version: TRUST_MANIFEST_VERSION,
    manifest_id: `tm-${digest({ fixture_id: fixture.fixture_id, kind: 'p1.6-synthetic-trust' }).slice(0, 32)}`,
    fixture_id: fixture.fixture_id,
    trust_domain: 'SYNTHETIC_TEST_ONLY',
    test_authority: TEST_AUTHORITY,
    test_only: true,
    event_records: ordered((fixture.events || []).map(event => eventRecord(event, options.contractRegistryVersion)), row => `${row.event_id}\u0000${row.content_digest}`),
    coverage_records: ordered((fixture.coverage_assertions || []).map(assertion => ({ assertion_id: assertion.assertion_id, content_digest: digest(assertion) })), row => row.assertion_id),
    policy_records: ordered((fixture.policies || []).map(policy => ({ policy_id: policy.policy_id, content_digest: digest(policy) })), row => row.policy_id),
    source_availability: options.source_availability || [...new Set([
      ...(fixture.events || []).map(event => event.source?.type).filter(Boolean),
      ...(fixture.coverage_assertions || []).map(assertion => require('../phase-1.5/source-contracts').getContractById(assertion.source_contract_id)?.source_type).filter(Boolean)
    ])].sort().map(source_type => ({ source_type, status: 'AVAILABLE_IN_FIXTURE' })),
    identity_mappings: options.identity_mappings || [],
    validity: { state: 'FIXTURE_ONLY', expires_after_fixture: true },
    limitations: [
      'This test authority is a synthetic premise, not a cryptographic producer signature.',
      'A co-modifier who can rewrite both fixture and manifest can forge this assertion.',
      'No assertion here authenticates a production AgenZer process or collector.'
    ]
  };
  return body;
}

function sealSyntheticFixture(fixture, options = {}) {
  const body = manifestBody(fixture, options);
  return Object.assign({}, fixture, { trust_manifest: Object.assign({}, body, { content_digest: digest(body) }) });
}

module.exports = { TRUST_MANIFEST_VERSION, TEST_AUTHORITY, eventRecord, manifestBody, sealSyntheticFixture };
