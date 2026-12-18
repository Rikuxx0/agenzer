'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildFixtureById } = require('../phase-1.5/fixtures');
const { createTestCheckpoint, createTestTerminalAnchor, sealChain, verifyChain, canonicalEvent } = require('./integrity-chain');

function fixtureAndChain() {
  const fixture = buildFixtureById('count-over-limit');
  const sourceScope = { source_type: fixture.events[0].source.type, schema_version: fixture.events[0].schema_version, adapter_version: fixture.events[0].source.adapter_version, session_id: fixture.events[0].session_id };
  const checkpoint = createTestCheckpoint({ checkpoint_id: 'p17-test-start', source_scope: sourceScope, first_sequence: 1 });
  const chain = sealChain(fixture.events, checkpoint);
  return { fixture, sourceScope, checkpoint, chain, terminal: createTestTerminalAnchor(chain) };
}

test('Coverage windows use observed session collection sequence through 2 and 3 event fixtures', () => {
  const two = buildFixtureById('count-within-limit');
  const three = buildFixtureById('count-over-limit');
  assert.equal(two.coverage_assertions[0].observation_window.end_collection_sequence, 2);
  assert.equal(three.coverage_assertions[0].observation_window.end_collection_sequence, 3);
});

test('synthetic chain verifies against retained test anchors and separates four trust claims', () => {
  const { chain, checkpoint, terminal } = fixtureAndChain();
  const result = verifyChain(chain, { initialCheckpoint: checkpoint, terminalAnchor: terminal });
  assert.equal(result.internal_consistency, 'VERIFIED');
  assert.equal(result.checkpoint_binding, 'VERIFIED');
  assert.equal(result.truncation_status, 'VERIFIED_AGAINST_TEST_TERMINAL_CHECKPOINT');
  assert.equal(result.producer_authenticity, 'UNVERIFIED');
  assert.equal(result.complete_observation, 'UNVERIFIED');
  assert.equal(verifyChain(chain).internal_consistency, 'UNKNOWN');
});

test('canonical event encoding is stable across object key insertion order', () => {
  assert.equal(canonicalEvent({ b: 2, a: { y: 2, x: 1 } }), canonicalEvent({ a: { x: 1, y: 2 }, b: 2 }));
});

test('event modification, deletion, insertion, reordering, and duplication fail chain verification', () => {
  const { chain, checkpoint } = fixtureAndChain();
  const changed = structuredClone(chain);
  changed.records[0].event.payload.tool_name = 'modified';
  const modifiedResult = verifyChain(changed, { initialCheckpoint: checkpoint });
  assert.equal(modifiedResult.internal_consistency, 'INVALID');
  assert.equal(modifiedResult.checkpoint_binding, 'VERIFIED');

  const deleted = structuredClone(chain);
  deleted.records.splice(1, 1);
  assert.equal(verifyChain(deleted, { initialCheckpoint: checkpoint }).internal_consistency, 'INVALID');

  const inserted = structuredClone(chain);
  inserted.records.splice(1, 0, structuredClone(inserted.records[0]));
  assert.equal(verifyChain(inserted, { initialCheckpoint: checkpoint }).internal_consistency, 'INVALID');

  const reordered = structuredClone(chain);
  reordered.records.reverse();
  assert.equal(verifyChain(reordered, { initialCheckpoint: checkpoint }).internal_consistency, 'INVALID');

  const duplicate = structuredClone(chain);
  duplicate.records.splice(1, 0, structuredClone(duplicate.records[0]));
  assert.equal(verifyChain(duplicate, { initialCheckpoint: checkpoint }).internal_consistency, 'INVALID');
});

test('source, session, contract version, and checkpoint substitutions fail closed', () => {
  const { chain, checkpoint, sourceScope } = fixtureAndChain();
  for (const mutate of [
    event => { event.session_id = 'ffffffff-ffff-4fff-8fff-ffffffffffff'; },
    event => { event.source.type = 'codex_hook'; },
    event => { event.source.adapter_version = '99.0.0'; }
  ]) {
    const changed = structuredClone(chain);
    mutate(changed.records[0].event);
    assert.equal(verifyChain(changed, { initialCheckpoint: checkpoint }).internal_consistency, 'INVALID');
  }
  const replacement = createTestCheckpoint({ checkpoint_id: 'replacement', source_scope: sourceScope, first_sequence: 1 });
  assert.equal(verifyChain(chain, { initialCheckpoint: replacement }).checkpoint_binding, 'INVALID');
});

test('tail truncation remains unknown without a retained terminal anchor and is detected relative to it', () => {
  const { chain, checkpoint, terminal } = fixtureAndChain();
  const truncated = structuredClone(chain);
  truncated.records.pop();
  truncated.event_count = truncated.records.length;
  truncated.end_sequence = truncated.records.at(-1).sequence;
  truncated.head_hash = truncated.records.at(-1).hash;
  const withoutTerminal = verifyChain(truncated, { initialCheckpoint: checkpoint });
  assert.equal(withoutTerminal.internal_consistency, 'VERIFIED');
  assert.equal(withoutTerminal.truncation_status, 'UNKNOWN_WITHOUT_TERMINAL_CHECKPOINT');
  const withTerminal = verifyChain(truncated, { initialCheckpoint: checkpoint, terminalAnchor: terminal });
  assert.equal(withTerminal.internal_consistency, 'VERIFIED');
  assert.equal(withTerminal.checkpoint_binding, 'VERIFIED');
  assert.equal(withTerminal.truncation_status, 'INVALID');
});

test('chain refuses duplicate IDs, gaps, and cross-session events when sealing', () => {
  const fixture = buildFixtureById('normal-single-tool-operation');
  const scope = { source_type: fixture.events[0].source.type, schema_version: fixture.events[0].schema_version, adapter_version: fixture.events[0].source.adapter_version, session_id: fixture.events[0].session_id };
  const checkpoint = createTestCheckpoint({ checkpoint_id: 'p17-seal-input-checks', source_scope: scope });
  const duplicate = [fixture.events[0], structuredClone(fixture.events[0])];
  duplicate[1].sequence_number = 2;
  assert.throws(() => sealChain(duplicate, checkpoint), /duplicate or missing event identity/);
  const gap = [structuredClone(fixture.events[0])];
  gap[0].sequence_number = 2;
  assert.throws(() => sealChain(gap, checkpoint), /sequence gap or reordering/);
  const foreign = [structuredClone(fixture.events[0])];
  foreign[0].session_id = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
  assert.throws(() => sealChain(foreign, checkpoint), /crossed the chain source\/session namespace/);
});
