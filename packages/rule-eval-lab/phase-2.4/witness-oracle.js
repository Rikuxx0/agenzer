'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { digest } = require('../canonical');
const { makeWindowFrames, WindowInputValidator, encodeFrames } = require('../phase-2.3/window-stream');
const { extractPositiveCountWitness, verifyCountWitness, refsByFact, headerScope } = require('./witness');
const { runBoundedIpc } = require('./worker');

const ORACLE_PATH = path.join(__dirname, 'fixtures/witness-oracle.json');
const CONTRACT_ID = 'agenzer.synthetic_fixture/common-event-0.2.0/adapter-1.0.0';
const SCOPE = { session_id: 'witness-oracle-session', source_type: 'agenzer.synthetic_fixture', connection_id: 'witness-oracle-connection', native_thread_id: 'witness-oracle-thread', turn_id: 'witness-oracle-turn' };

function rows(count, options = {}) {
  return Array.from({ length: count }, (_, index) => ({
    event_id: `witness-event-${index}`,
    fact_id: `witness-fact-${index}`,
    operation_identity: options.nullIdentity ? null : { kind: 'item_id', id: options.duplicate ? 'same-operation' : `operation-${index}` },
    collection_sequence_number: index + 1,
    observation_status: 'MOCK',
    capture_coverage: ['COMPLETE', 'metadata', false, false, false],
    trust_status: options.untrusted ? 'UNVERIFIED' : 'SYNTHETIC_ASSUMED',
    evidence_integrity_status: 'VERIFIED',
    ...(options.conflict && index === 0 ? { conflict: true } : {})
  }));
}

function makeFrames({ caseId, count = 3, threshold = 1, chunkSize = 64, coverage = 'COMPLETE_FOR_DECLARED_SCOPE', gaps = [], rowOptions = {} }) {
  return makeWindowFrames({
    windowId: `witness-window-${caseId}`, scope: SCOPE, sourceContractId: CONTRACT_ID, sourceContractVersion: '1.0.0',
    rule: { rule_id: 'P15-PER-TURN-DISTINCT-OPERATION-COUNT', rule_version: '1.0.0', max_operation_count: threshold },
    facts: rows(count, rowOptions), chunkSize, gaps,
    coverage: { state: coverage, closed_world: coverage === 'COMPLETE_FOR_DECLARED_SCOPE', synthetic_seal: coverage === 'COMPLETE_FOR_DECLARED_SCOPE', gap_ledger_status: coverage === 'GAPPED' ? 'VALID' : coverage === 'COMPLETE_FOR_DECLARED_SCOPE' ? 'NOT_REQUIRED_SYNTHETIC_FIXTURE' : 'MISSING' }
  });
}

function runValidator(frames, missingEnd = false) {
  const end = frames.at(-1);
  const validator = new WindowInputValidator({ expectedManifestDigests: { [end.window_id]: end.manifest_digest } });
  try { for (const bytes of encodeFrames(missingEnd ? frames.slice(0, -1) : frames)) validator.feed(bytes); }
  catch { /* Result status is retained on the validator. */ }
  if (missingEnd) { try { validator.finishInput(); } catch { /* Expected partial finalization. */ } }
  return validator;
}

function context(validator, evidenceRecords = refsByFact(validator)) {
  const header = validator.header;
  return {
    windowStatus: validator.state,
    conflictCount: validator.conflicts.length,
    expected: {
      ast_version: 'model-b-rule.v1', rule_id: header.rule.rule_id, rule_version: header.rule.rule_version,
      threshold: header.rule.max_operation_count, scope: headerScope(header), window_id: header.window_id,
      manifest_digest: validator.finalManifestDigest, header_digest: digest(header), collector_epochs: header.collector_epochs,
      source_contract_id: header.source_contract_id, source_contract_version: header.source_contract_version,
      contract_registry_version: header.contract_registry_version,
      derivation_rule_id: header.fact_projection.derivation_rule_id,
      derivation_rule_version: header.fact_projection.derivation_rule_version
    },
    evidenceRecords
  };
}

function resealWitness(witness) {
  const body = { ...witness };
  delete body.digest;
  witness.digest = digest(body);
  return witness;
}

async function execute(item) {
  const id = item.case_id;
  let validator;
  let extracted;
  let candidate = null;
  let verification;
  let transportStatus = null;
  let selection = [];
  if (id === 'exactly-threshold') validator = runValidator(makeFrames({ caseId: id, count: 2, threshold: 2 }));
  else if (id === 'threshold-plus-one') validator = runValidator(makeFrames({ caseId: id, count: 3, threshold: 2 }));
  else if (id === 'threshold-plus-n') validator = runValidator(makeFrames({ caseId: id, count: 9, threshold: 2 }));
  else if (id === 'duplicate-operations') validator = runValidator(makeFrames({ caseId: id, count: 2, threshold: 1, rowOptions: { duplicate: true } }));
  else if (id === 'unknown-identity' || id === 'missing-identity') validator = runValidator(makeFrames({ caseId: id, count: 1, threshold: 0, rowOptions: { nullIdentity: true } }));
  else if (id === 'conflicting-identity') validator = runValidator(makeFrames({ caseId: id, count: 2, threshold: 0, rowOptions: { conflict: true } }));
  else if (id === 'untrusted-fact') validator = runValidator(makeFrames({ caseId: id, count: 1, threshold: 0, rowOptions: { untrusted: true } }));
  else if (id === 'partial-coverage') validator = runValidator(makeFrames({ caseId: id, count: 2, threshold: 1, coverage: 'UNKNOWN' }));
  else if (id === 'known-gap') validator = runValidator(makeFrames({ caseId: id, count: 2, threshold: 1, coverage: 'GAPPED', gaps: [{ gap_id: 'witness-gap', reason: 'known gap', session_id: SCOPE.session_id, source_type: SCOPE.source_type, source_contract_id: CONTRACT_ID }] }));
  else if (id === 'missing-coverage-seal') validator = runValidator(makeFrames({ caseId: id, count: 2, threshold: 1 }), true);
  else if (id === 'resource-limit') validator = runValidator(makeFrames({ caseId: id, count: 2, threshold: 10001 }));
  else if (id === 'deterministic-reselection' || id === 'different-chunk-boundaries') validator = runValidator(makeFrames({ caseId: id, count: 6, threshold: 1, chunkSize: id === 'different-chunk-boundaries' ? 1 : 64 }));
  else if (id === 'worker-crash-cancellation') {
    const inputFrames = makeFrames({ caseId: id, count: 6, threshold: 1 });
    const result = await runBoundedIpc(inputFrames, { abortAfterFrames: 1, abortMode: 'kill' });
    transportStatus = result.status;
    verification = { status: 'INCOMPLETE', verified: false, reason: 'worker terminated before result frame' };
  } else {
    validator = runValidator(makeFrames({ caseId: id, count: 3, threshold: 1 }));
  }

  if (validator) {
    extracted = extractPositiveCountWitness(validator);
    candidate = extracted.witness;
    if (id === 'unsupported-rule' && candidate) {
      candidate.witness_contract_version = 'unsupported-witness.v99';
      verification = verifyCountWitness(candidate, context(validator));
    } else if (candidate) {
      let verifyContext = context(validator);
      if (id === 'missing-evidence') verifyContext = context(validator, verifyContext.evidenceRecords.slice(0, 1));
      if (id === 'cross-session-fact') {
        candidate.operation_evidence[0].session_id = 'foreign-session';
        candidate.operation_evidence[0].evidence.session_id = 'foreign-session';
        resealWitness(candidate);
      }
      if (id === 'cross-source-fact') {
        candidate.operation_evidence[0].source_contract_version = '99.0.0';
        candidate.operation_evidence[0].evidence.source_contract_version = '99.0.0';
        resealWitness(candidate);
      }
      if (id === 'invalid-evidence-digest') {
        candidate.operation_evidence[0].evidence_digest = 'forged-evidence-digest';
        resealWitness(candidate);
      }
      verification = verifyCountWitness(candidate, verifyContext);
      selection = candidate.operation_evidence.map(operation => operation.fact_reference);
      if (id === 'deterministic-reselection') {
        const second = extractPositiveCountWitness(validator).witness;
        verification.deterministic_reselection = JSON.stringify(selection) === JSON.stringify(second.operation_evidence.map(operation => operation.fact_reference));
      }
      if (id === 'different-chunk-boundaries') {
        const other = runValidator(makeFrames({ caseId: id, count: 6, threshold: 1, chunkSize: 3 }));
        const otherWitness = extractPositiveCountWitness(other).witness;
        verification.same_selection_across_partitions = JSON.stringify(selection) === JSON.stringify(otherWitness.operation_evidence.map(operation => operation.fact_reference));
      }
    } else verification = { status: extracted.status, verified: false, reason: extracted.reason || null };
  }

  const selectedCount = candidate?.operation_evidence?.length || 0;
  const matches = verification.status === item.expected_status && selectedCount === item.expected_selected &&
    (id !== 'deterministic-reselection' || verification.deterministic_reselection === true) &&
    (id !== 'different-chunk-boundaries' || verification.same_selection_across_partitions === true) &&
    (id !== 'worker-crash-cancellation' || transportStatus === 'CRASHED');
  return {
    case_id: id,
    expected: { status: item.expected_status, selected_operations: item.expected_selected },
    actual: { status: verification.status, selected_operations: selectedCount, reason: verification.reason || null, transport_status: transportStatus },
    checks: { deterministic_reselection: verification.deterministic_reselection ?? null, same_selection_across_partitions: verification.same_selection_across_partitions ?? null },
    outcome: matches ? 'PASS' : 'FAIL',
    review_status: 'NOT_REVIEWED'
  };
}

async function runWitnessOracle(options = {}) {
  const source = options.oracle || JSON.parse(fs.readFileSync(options.oraclePath || ORACLE_PATH, 'utf8'));
  if (source.schema_version !== 'phase-2.4-witness-oracle.v1' || !Array.isArray(source.cases)) throw new Error('Witness Oracle version/schema invalid');
  const required = ['case_id', 'expected_status', 'expected_selected'];
  const ids = new Set();
  for (const item of source.cases) {
    for (const field of required) if (!Object.hasOwn(item, field)) throw new Error(`Witness Oracle case missing ${field}`);
    if (ids.has(item.case_id)) throw new Error(`Duplicate Witness Oracle case ${item.case_id}`);
    ids.add(item.case_id);
  }
  const results = [];
  for (const item of source.cases) results.push(await execute(item));
  return {
    oracle_schema_version: source.schema_version,
    oracle_case_count: source.cases.length,
    oracle_review_status: source.review_status,
    source_digest: digest(source),
    counts: { PASS: results.filter(result => result.outcome === 'PASS').length, FAIL: results.filter(result => result.outcome === 'FAIL').length },
    results,
    independent_human_review: 'NOT_REVIEWED'
  };
}

if (require.main === module) runWitnessOracle().then(result => process.stdout.write(JSON.stringify(result, null, 2) + '\n')).catch(error => { process.stderr.write(error.stack + '\n'); process.exitCode = 1; });

module.exports = { ORACLE_PATH, runWitnessOracle };
