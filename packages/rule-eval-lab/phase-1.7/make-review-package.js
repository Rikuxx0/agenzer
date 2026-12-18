'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { buildTrustFixtures } = require('../phase-1.6/trust-fixtures');
const { ORACLE } = require('../phase-1.6/oracle');
const { buildFixtureById } = require('../phase-1.5/fixtures');
const { sealSyntheticFixture } = require('../phase-1.6/trust-manifest');
const { runTrustAwareReplay } = require('../phase-1.6/trust-replay');
const { createTestCheckpoint, createTestTerminalAnchor, sealChain, verifyChain } = require('./integrity-chain');
const { P17_ORACLE } = require('./oracle');

function replaySummary(output) {
  return {
    truth_status: (output.analysis_results || []).map(row => ({ truth: row.truth_value, status: row.evaluation_status })),
    facts: (output.runtime_facts || []).map(fact => ({ predicate: fact.predicate, event_ids: fact.provenance?.event_ids || [] })),
    evidence: (output.analysis_results || []).map(row => (row.evidence_refs || []).map(ref => ({ event_id: ref.event_id, fact_id: ref.fact_id, predicate_id: ref.predicate_id, role: ref.evidence_role }))),
    trust: output.trust_assessment ? { manifest: output.trust_assessment.manifest_status, event_integrity: output.trust_assessment.event_integrity_status, source_authenticity: output.trust_assessment.source_authenticity_status, coverage: output.trust_assessment.coverage_verification_status, policy_authority: output.trust_assessment.policy_authority_status } : null,
    unresolved: (output.analysis_results || []).map(row => row.unresolved_conditions || [])
  };
}

function p16Cases() {
  return buildTrustFixtures().map(fixture => {
    const oracle = ORACLE[fixture.fixture_id];
    const actual = runTrustAwareReplay(fixture);
    return {
      case_id: `phase-1.6:${fixture.fixture_id}`,
      topic: 'source contract, typed facts, coverage, approval semantics, trust assessment, and Model B security predicates',
      synthetic_input: { fixture },
      formal_expected_semantics: { expected_facts: oracle.expected_facts, forbidden_inferences: oracle.forbidden_inferences, premise: 'Phase 1.6 fixture Oracle; researcher-authored semantics, not independent human review.' },
      expected_truth_status: { truth: oracle.expected_truth, status: oracle.expected_evaluation_status, trust: { manifest: oracle.manifest_status, event_integrity: oracle.event_integrity_status, source_authenticity: oracle.source_authenticity_status, coverage: oracle.coverage_status, policy_authority: oracle.policy_authority_status } },
      expected_evidence: oracle.expected_evidence,
      actual_evaluator_output: replaySummary(actual),
      independent_review: { status: 'NOT_REVIEWED', reviewer_id: null, reviewed_at: null, rationale: null }
    };
  });
}

function chainMutationCases() {
  const fixture = buildFixtureById('count-over-limit');
  const source_scope = { source_type: fixture.events[0].source.type, schema_version: fixture.events[0].schema_version, adapter_version: fixture.events[0].source.adapter_version, session_id: fixture.events[0].session_id };
  const checkpoint = createTestCheckpoint({ checkpoint_id: 'p17-oracle-start', source_scope, first_sequence: 1 });
  const baseChain = sealChain(fixture.events, checkpoint);
  const terminal = createTestTerminalAnchor(baseChain);
  const cases = [];
  const add = (case_id, chain, initialCheckpoint = checkpoint, terminalAnchor = terminal) => {
    const expected = P17_ORACLE[case_id];
    cases.push({
      case_id: `phase-1.7:${case_id}`, topic: 'synthetic integrity-chain validation',
      synthetic_input: { source_scope, events: fixture.events, chain, retained_initial_checkpoint: initialCheckpoint, retained_terminal_checkpoint: terminalAnchor },
      formal_expected_semantics: { statement: 'Chain validation proves internal sequence/content consistency relative to a separately retained test checkpoint; it does not authenticate a producer or prove complete observation.' },
      expected_truth_status: expected,
      expected_evidence: 'A verified chain records only input content and order relative to retained test anchors; failed hashes or sequence continuity provide a failure reason, not a security predicate truth.',
      actual_evaluator_output: verifyChain(chain, { initialCheckpoint, terminalAnchor }),
      independent_review: { status: 'NOT_REVIEWED', reviewer_id: null, reviewed_at: null, rationale: null }
    });
  };
  add('chain-valid', baseChain);

  const changed = structuredClone(baseChain); changed.records[0].event.payload.tool_name = 'changed'; add('chain-modified-event', changed);
  const deleted = structuredClone(baseChain); deleted.records.splice(1, 1); add('chain-deleted-event', deleted);
  const inserted = structuredClone(baseChain); inserted.records.splice(1, 0, structuredClone(inserted.records[0])); add('chain-inserted-event', inserted);
  const reordered = structuredClone(baseChain); reordered.records.reverse(); add('chain-reordered-event', reordered);
  const duplicate = structuredClone(baseChain); duplicate.records.splice(1, 0, structuredClone(duplicate.records[0])); add('chain-duplicate-event', duplicate);
  const replacement = createTestCheckpoint({ checkpoint_id: 'attacker-replaced-start', source_scope, first_sequence: 1 }); add('chain-replaced-checkpoint', baseChain, replacement);
  const crossSession = structuredClone(baseChain); crossSession.records[0].event.session_id = 'ffffffff-ffff-4fff-8fff-ffffffffffff'; add('chain-cross-session-substitution', crossSession);
  const sourceVersion = structuredClone(baseChain); sourceVersion.records[0].event.source.adapter_version = '99.0.0'; add('chain-source-version-spoof', sourceVersion);
  const truncated = structuredClone(baseChain); truncated.records.pop(); truncated.event_count--; truncated.end_sequence--; truncated.head_hash = truncated.records.at(-1).hash; add('chain-tail-truncated-no-terminal', truncated, checkpoint, null);
  add('chain-tail-truncated-with-terminal', truncated, checkpoint, terminal);
  const sequenceGap = structuredClone(baseChain); sequenceGap.records[1].event.sequence_number += 1; add('native-sequence-gap', sequenceGap);
  return cases;
}

function coverageAndEvidenceCases() {
  const rows = [];
  const add = (caseId, fixture, semantics, expected) => {
    const actual = runTrustAwareReplay(fixture);
    rows.push({
      case_id: `phase-1.7:${caseId}`, topic: 'coverage, approval linkage, policy integrity, and conservative Model B truth',
      synthetic_input: { fixture }, formal_expected_semantics: semantics,
      expected_truth_status: expected,
      expected_evidence: expected.evidence || 'Only same-fixture, integrity-matching evidence with typed source scope is eligible; unsupported or incomplete evidence is withheld.',
      actual_evaluator_output: replaySummary(actual),
      independent_review: { status: 'NOT_REVIEWED', reviewer_id: null, reviewed_at: null, rationale: null }
    });
  };
  const two = sealSyntheticFixture(buildFixtureById('count-within-limit'));
  add('coverage-window-sequence-2', two, { statement: 'A two-event target session has an inclusive collection window ending at the actual maximum persisted sequence 2.' }, P17_ORACLE['coverage-window-sequence-2']);
  const three = sealSyntheticFixture(buildFixtureById('count-over-limit'));
  add('coverage-window-sequence-3', three, { statement: 'A three-event target session has an inclusive collection window ending at sequence 3; positive count evidence is a lower bound.' }, P17_ORACLE['coverage-window-sequence-3']);

  const manifestReplacement = buildTrustFixtures().find(row => row.fixture_id === 'trusted-synthetic-source');
  manifestReplacement.trust_manifest = structuredClone(buildTrustFixtures().find(row => row.fixture_id === 'valid-synthetic-policy').trust_manifest);
  add('coverage-manifest-replacement', manifestReplacement, { statement: 'A manifest copied from a different fixture cannot establish event membership or a determinate negative claim.' }, P17_ORACLE['coverage-manifest-replacement']);
  const approval = buildTrustFixtures().find(row => row.fixture_id === 'valid-approval-linkage');
  approval.events.find(event => event.event_type === 'APPROVAL_RESPONSE').correlation.item_id = 'other-operation';
  add('approval-linkage-substitution', approval, { statement: 'Changing an approval link after the event commitment invalidates the approval tuple; no approval fact is acceptable.' }, P17_ORACLE['approval-linkage-substitution']);
  const policy = buildTrustFixtures().find(row => row.fixture_id === 'valid-synthetic-policy');
  policy.policies[0].version = '9.9.9';
  add('policy-version-substitution', policy, { statement: 'Changing policy version after manifest sealing invalidates policy integrity and cannot authorize a rule evaluation.' }, P17_ORACLE['policy-version-substitution']);
  return rows;
}

function makeReviewPackage() {
  const cases = [...p16Cases(), ...chainMutationCases(), ...coverageAndEvidenceCases()];
  return {
    schema_version: 'phase-1.7-independent-oracle-review-package.v1',
    review_status: 'NOT_REVIEWED',
    authorship: 'Expected semantics and statuses are authored separately in oracle.js and phase-1.6/oracle.js; actual outputs are captured from the implementation only after those expectations are fixed.',
    instructions: 'Review Synthetic Input, Formal Expected Semantics, Expected Truth/Status, Expected Evidence, and Actual Evaluator Output independently. Do not infer expected values from Actual Evaluator Output. Record reviewer, date, rationale, and disagreements outside this package.',
    limitations: ['All inputs are synthetic MOCK fixtures.', 'No separate human reviewer participated.', 'Test checkpoints are trusted only as test premises, not producer authentication.', 'No assertion establishes complete observation or production source authority.'],
    case_count: cases.length,
    cases
  };
}

if (require.main === module) {
  const destination = path.join(__dirname, 'fixtures', 'oracle-review-package.json');
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  const reviewPackage = makeReviewPackage();
  fs.writeFileSync(destination, `${JSON.stringify(reviewPackage, null, 2)}\n`);
  process.stdout.write(`${destination} (${reviewPackage.case_count} cases; NOT_REVIEWED)\n`);
}
module.exports = { makeReviewPackage, replaySummary };
