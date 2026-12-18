'use strict';

const { buildFixtureById, makeCoverage } = require('../phase-1.5/fixtures');
const { buildPolicy } = require('../phase-1.5/model-input');
const { sealSyntheticFixture, TEST_AUTHORITY } = require('./trust-manifest');

const clone = value => JSON.parse(JSON.stringify(value));
function relabel(fixture, id) {
  fixture.fixture_id = id;
  fixture.description = `Phase 1.6 synthetic trust case: ${id}`;
  return fixture;
}
function completeWindows(fixture) {
  for (const assertion of fixture.coverage_assertions || []) {
    const sessionId = assertion.scope?.session_id?.known === false ? null : assertion.scope?.session_id?.value;
    const max = Math.max(1, ...(fixture.events || []).filter(event => event.session_id === sessionId).map(event => event.sequence_number));
    assertion.observation_window = { start_collection_sequence: 1, end_collection_sequence: max };
  }
  return fixture;
}
function base(id, sourceId, options = {}) {
  const fixture = clone(buildFixtureById(sourceId));
  if (!fixture) throw new Error(`missing Phase 1.5 fixture: ${sourceId}`);
  relabel(fixture, id);
  if (options.completeWindows !== false) completeWindows(fixture);
  return fixture;
}
function makeCase(id, sourceId, mutateBeforeSeal = null, mutateAfterSeal = null, manifestOptions = null) {
  const fixture = base(id, sourceId);
  if (mutateBeforeSeal) mutateBeforeSeal(fixture);
  let sealed = sealSyntheticFixture(fixture, manifestOptions || {});
  if (mutateAfterSeal) mutateAfterSeal(sealed);
  return sealed;
}
function withWindows(fixture) { completeWindows(fixture); return fixture; }

function buildTrustFixtures() {
  const rows = [];
  const add = (...args) => rows.push(makeCase(...args));

  add('trusted-synthetic-source', 'normal-single-tool-operation', withWindows);
  add('unknown-source', 'normal-single-tool-operation', f => { f.events[0].source.type = 'mystery-source'; });
  add('source-version-mismatch', 'normal-single-tool-operation', f => { f.events[0].source.adapter_version = '99.0.0'; });
  add('source-identity-spoof', 'normal-single-tool-operation', f => { f.events[0].source.type = 'codex_hook'; });
  add('forged-source-attribution', 'normal-single-tool-operation', f => { f.events[0].source.native_event_id = 'codex_exec_json:TOOL_STARTED:forged'; });
  add('event-integrity-failure', 'normal-single-tool-operation', null, f => { f.events[0].payload.tool_name = 'mutated-after-seal'; });
  add('conflicting-source-identity', 'normal-single-tool-operation', f => { const e = clone(f.events[0]); e.source.type = 'codex_hook'; e.sequence_number = 2; f.events.push(e); });
  add('unverifiable-producer', 'normal-single-tool-operation', null, f => { delete f.trust_manifest; });

  add('complete-synthetic-coverage', 'normal-single-tool-operation', withWindows);
  add('incomplete-coverage', 'normal-single-tool-operation', f => { f.coverage_assertions[0].state = 'GAPPED'; f.coverage_assertions[0].closed_world = false; f.coverage_assertions[0].gaps = ['synthetic sequence gap']; });
  add('missing-observation-window', 'normal-single-tool-operation', null, f => { delete f.coverage_assertions[0].observation_window; });
  add('forged-completeness-assertion', 'normal-single-tool-operation', f => { f.coverage_assertions[0].state = 'GAPPED'; f.coverage_assertions[0].closed_world = false; f.coverage_assertions[0].gaps = ['synthetic gap']; }, f => { f.coverage_assertions[0].state = 'COMPLETE_FOR_DECLARED_SCOPE'; f.coverage_assertions[0].closed_world = true; f.coverage_assertions[0].gaps = []; });
  add('sequence-gap', 'normal-single-tool-operation', f => { f.coverage_assertions[0].state = 'GAPPED'; f.coverage_assertions[0].closed_world = false; f.coverage_assertions[0].gaps = ['sequence 2 omitted']; });
  add('monitoring-degradation', 'monitoring-degradation-event');
  add('collector-restart', 'incomplete-session');
  add('unknown-source-availability', 'normal-single-tool-operation', withWindows, null, { source_availability: [{ source_type: 'codex_exec_json', status: 'UNKNOWN' }] });

  add('same-id-across-sessions', 'same-native-id-different-sessions');
  add('same-id-across-connections', 'same-native-id-different-connections');
  add('same-id-across-sources', 'cross-source-ordering-ambiguous');
  add('missing-operation-id', 'missing-operation-id');
  add('explicit-cross-source-mapping', 'cross-source-ordering-ambiguous', null, null, { identity_mappings: [{ mapping_id: 'map-test-1', left: 'synthetic:left', right: 'synthetic:right', test_authority: TEST_AUTHORITY, test_only: true }] });
  add('invalid-cross-source-mapping', 'cross-source-ordering-ambiguous', null, null, { identity_mappings: [{ mapping_id: 'map-bad-1', left: 'a', right: 'b', test_authority: 'UNTRUSTED', test_only: false }] });

  add('valid-synthetic-policy', 'count-over-limit', withWindows);
  add('unknown-policy-authority', 'count-over-limit', f => { f.policies[0].authority = 'UNKNOWN_ISSUER'; });
  add('expired-policy', 'approval-valid-correlation', f => { const policy = f.policies[0]; f.policies[0] = buildPolicy({ policy_id: policy.policy_id, version: policy.version, scope: policy.scope, max_operation_count: policy.max_operation_count, approval_required: true, approval_channels: policy.approval_channels, valid_from_sequence: 50, valid_until_sequence: 60 }); });
  add('policy-version-mismatch', 'approval-policy-version-change');
  add('valid-approval-linkage', 'approval-valid-correlation');
  add('different-operation-approval', 'approval-different-operation');
  add('unknown-approval-channel', 'approval-valid-correlation', f => { f.events.find(e => e.event_type === 'APPROVAL_RESPONSE').payload.synthetic_approval.channel = 'unknown-channel'; });
  add('explicit-denial', 'approval-explicit-denial');
  add('stale-approval', 'approval-expired');
  add('conflicting-approval-decisions', 'approval-conflicting-decisions');
  add('missing-approval-evidence', 'approval-missing-event-complete-mock-coverage');
  add('forged-approval-attribution', 'approval-valid-correlation', null, f => { const e = f.events.find(e => e.event_type === 'APPROVAL_RESPONSE'); e.payload.synthetic_approval.actor_id = 'forged-actor'; });

  add('valid-source-local-order', 'approval-valid-correlation');
  add('reordered-observation-events', 'out-of-order-observed-events');
  add('unknown-native-order', 'recorded-order-is-not-native-order');
  add('cross-source-order-ambiguity', 'cross-source-ordering-ambiguous');

  add('unsupported-resource-identity', 'declared-resource-identity-unresolved');
  add('effect-unverified', 'success-report-does-not-prove-effect');
  add('evaluation-limit', 'evaluation-step-limit');
  add('oversized-trust-manifest', 'normal-single-tool-operation', null, f => { f.trust_manifest.limit_probe = 'x'.repeat(4 * 1024 * 1024 + 128); f.trust_manifest.content_digest = require('../canonical').digest(Object.fromEntries(Object.entries(f.trust_manifest).filter(([key]) => key !== 'content_digest'))); });
  add('malformed-trust-assertion', 'normal-single-tool-operation', null, f => { f.trust_manifest.unexpected = true; });

  return rows;
}

module.exports = { buildTrustFixtures, completeWindows };
