'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildFixtureById } = require('../phase-1.5/fixtures');
const { createTestCheckpoint, createTestTerminalAnchor, sealChain, verifyChain, canonicalEvent } = require('../phase-1.7/integrity-chain');
const { sealSyntheticFixture } = require('../phase-1.6/trust-manifest');
const { assessTrustEvidence } = require('../phase-1.6/trust-assessment');
const { REGISTRY_V3 } = require('../phase-1.5/source-contracts');
const { appServerV2CountFixture } = require('./fixtures');

function scopeOf(events) {
  const event = events[0];
  return { source_type: event.source.type, schema_version: event.schema_version, adapter_version: event.source.adapter_version, session_id: event.session_id };
}

test('Phase 1.7 historical fixture chain retains its fixed digest and trust facets', () => {
  const fixture = buildFixtureById('count-over-limit');
  const checkpoint = createTestCheckpoint({ checkpoint_id: 'p17-test-start', source_scope: scopeOf(fixture.events), first_sequence: 1 });
  const chain = sealChain(fixture.events, checkpoint);
  assert.equal(chain.head_hash, '68e450427ac695c59ae4514183d21075f98ec0e1f3904b81584ab36c77a74296');
  const result = verifyChain(chain, { initialCheckpoint: checkpoint, terminalAnchor: createTestTerminalAnchor(chain) });
  assert.equal(result.internal_consistency, 'VERIFIED');
  assert.equal(result.truncation_status, 'VERIFIED_AGAINST_TEST_TERMINAL_CHECKPOINT');
  assert.equal(result.producer_authenticity, 'UNVERIFIED');
  assert.equal(result.complete_observation, 'UNVERIFIED');
});

test('historical adapter 0.2.0 unknown-turn event retains its Registry V3 integrity chain', () => {
  const fixture = appServerV2CountFixture({ includeUnknownTurn: true });
  const trust = assessTrustEvidence(sealSyntheticFixture(fixture, { contractRegistryVersion: REGISTRY_V3.schema_version }), { contractRegistryVersion: REGISTRY_V3.schema_version });
  assert.equal(trust.manifest_status, 'SYNTHETIC_ASSUMED');
  assert.equal(trust.event_integrity_status, 'VERIFIED');
  assert.ok(trust.event_assessments.every(row => row.contract_semantics_status === 'VERIFIED'));
  assert.equal(trust.source_authenticity_status, 'UNVERIFIED');
  assert.equal(trust.source_authority_status, 'UNVERIFIED');
  const checkpoint = createTestCheckpoint({ checkpoint_id: 'phase-1.8-v2-candidate', source_scope: scopeOf(fixture.events), first_sequence: 1 });
  const chain = sealChain(fixture.events, checkpoint);
  assert.equal(chain.head_hash, 'fbfff1e0e9862ab974d23fcb70789668179b59d54d80aebb15ec8decd4ae062e');
  const result = verifyChain(chain, { initialCheckpoint: checkpoint, terminalAnchor: createTestTerminalAnchor(chain) });
  assert.equal(result.internal_consistency, 'VERIFIED');
  assert.equal(result.producer_authenticity, 'UNVERIFIED');
  assert.equal(result.complete_observation, 'UNVERIFIED');
  assert.equal(canonicalEvent(fixture.events[1]), canonicalEvent(JSON.parse(JSON.stringify(fixture.events[1]))));
});
