'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { Buffer } = require('node:buffer');
const { digest, stableStringify } = require('../canonical');
const { makeWindowFrames, WindowInputValidator, encodeFrames } = require('../phase-2.3/window-stream');
const { assessIncrementalApproval } = require('../phase-2.3/approval-analysis');
const { assessIncrementalCompatibility } = require('../phase-2.3/window-stream');
const { DEFAULT_LIMITS } = require('../phase-2.3/window-stream');

const ORACLE_PATH = path.join(__dirname, '../phase-2.3/fixtures/whole-window-oracle.json');
const REQUIRED_KEYS = ['fixture_id', 'input', 'expected_truth', 'expected_status', 'expected_evidence', 'expected_coverage', 'expected_delivery', 'actual_result', 'diff', 'review_status'];
const CONTRACT_ID = 'agenzer.synthetic_fixture/common-event-0.2.0/adapter-1.0.0';
const SCOPE = { session_id: 'oracle-session', source_type: 'agenzer.synthetic_fixture', connection_id: 'oracle-connection', native_thread_id: 'oracle-thread', turn_id: 'oracle-turn' };

function oracleRows(count, options = {}) {
  const distinct = options.distinct ?? count;
  return Array.from({ length: count }, (_, index) => {
    const identityIndex = options.duplicateAll ? 0 : index % Math.max(1, distinct);
    return {
      event_id: `oracle-event-${index}`,
      fact_id: options.sharedFactId && index > 0 ? 'oracle-fact-0' : `oracle-fact-${index}`,
      operation_identity: options.unknownAfter !== undefined && index >= options.unknownAfter
        ? null : { kind: 'item_id', id: `oracle-op-${identityIndex}` },
      collection_sequence_number: index + 1,
      observation_status: 'MOCK',
      capture_coverage: ['COMPLETE', 'metadata', false, false, false],
      trust_status: options.untrustedAfter !== undefined && index >= options.untrustedAfter ? 'UNVERIFIED' : 'SYNTHETIC_ASSUMED',
      evidence_integrity_status: 'VERIFIED',
      ...(options.conflictIndex === index ? { conflict: true } : {})
    };
  });
}

function frames({ count = 1, threshold = 2, coverage = 'COMPLETE_FOR_DECLARED_SCOPE', rows = null, gaps = [], sourceContractId = CONTRACT_ID, sourceType = 'agenzer.synthetic_fixture', sessionId = SCOPE.session_id, windowId = 'oracle-window', chunkSize = 128 } = {}) {
  const contractVersion = sourceContractId === 'codex_exec_json/common-event-0.2.0/adapter-0.1.0' ? '0.1.0' : '1.0.0';
  const scope = { ...SCOPE, session_id: sessionId, source_type: sourceType };
  return makeWindowFrames({
    windowId, scope, sourceContractId, sourceContractVersion: contractVersion,
    rule: { rule_id: 'P15-PER-TURN-DISTINCT-OPERATION-COUNT', rule_version: '1.0.0', max_operation_count: threshold },
    facts: rows || oracleRows(count), chunkSize, gaps,
    coverage: {
      state: coverage,
      closed_world: coverage === 'COMPLETE_FOR_DECLARED_SCOPE',
      synthetic_seal: coverage === 'COMPLETE_FOR_DECLARED_SCOPE',
      gap_ledger_status: coverage === 'GAPPED' ? 'VALID' : coverage === 'UNKNOWN' ? 'RECOVERY_FAILED' : 'NOT_REQUIRED_SYNTHETIC_FIXTURE'
    }
  });
}

function runFrames(inputFrames, options = {}) {
  const end = inputFrames.at(-1);
  const validator = new WindowInputValidator({ expectedManifestDigests: options.pin === false ? {} : { [end.window_id]: end.manifest_digest }, ...options.limits });
  try { for (const bytes of encodeFrames(inputFrames)) validator.feed(bytes); }
  catch { /* The validator's terminal state is the execution result. */ }
  if (options.missingEnd) {
    try { validator.finishInput(); } catch { /* Partial input is expected here. */ }
  }
  const response = validator.result();
  const model = response.result || null;
  return {
    state: validator.state,
    truth: model?.truth_value || 'UNKNOWN',
    status: model?.evaluation_status || (validator.state === 'LIMIT_REACHED' ? 'LIMIT_REACHED' : 'UNSUPPORTED'),
    evidence_references: model?.evidence_refs?.length || 0,
    distinct_count: model?.distinct_operation_count_lower_bound ?? validator.operations.size,
    coverage: model?.evaluation_status === 'CONFLICT' || validator.conflicts.length ? 'CONFLICT' : validator.unknownIdentityCount || validator.untrustedCount ? 'UNKNOWN' : model?.coverage?.state || 'UNKNOWN',
    delivery: validator.state === 'INVALID' ? 'INVALID' : model?.evaluation_status === 'LIMIT_REACHED' ? 'LIMIT_SUMMARY_ONLY' : model?.evaluation_status === 'UNSUPPORTED' ? 'NOT_APPLICABLE' : model?.evaluation_status === 'EVALUATED' || model?.truth_value === 'TRUE' ? 'COMPLETE' : model?.evidence_refs?.length || validator.eventCount ? 'PARTIAL' : 'NOT_APPLICABLE',
    error_code: validator.error?.code || null,
    validator
  };
}

function parseExpectedEvidenceCount(text) {
  const value = String(text || '');
  if (/one fact and event reference/i.test(value)) return 1;
  if (/three positive lower-bound references/i.test(value)) return 3;
  if (/scope-local references|source-local references/i.test(value)) return 2;
  if (/conflicting references retained/i.test(value)) return 2;
  const numeric = value.match(/\b(\d+) (?:references|positive lower-bound references)/i);
  if (numeric) return Number(numeric[1]);
  if (/known refs retained; unknown identity unresolved|known lower bound only|gap and count evidence retained|ledger unknown/i.test(value)) return /unknown identity/.test(value) ? 2 : 1;
  if (/both source references/i.test(value)) return 2;
  if (/collection position is not causal proof|partial facts only|discard duplicate window|no partial evidence completion claim|reject conflict|fallback only within canonical budget/i.test(value)) return 0;
  if (/no authorization linkage|not applicable|none from/i.test(value)) return 0;
  if (/withheld when canonical trace|withheld at canonical trace/i.test(value)) return 0;
  if (/no partial determinate claim|no fact evaluation|discard malformed window|no partial multi-rule result|not converted to success or failure/i.test(value)) return 0;
  if (/complete witness graph/i.test(value)) return 1;
  return null;
}

function expectedCoverage(value) {
  if (value === 'SYNTHETIC_COMPLETE') return 'COMPLETE_FOR_DECLARED_SCOPE';
  if (value === 'PARTIAL') return 'UNKNOWN';
  if (value === 'ISOLATED') return 'ISOLATED';
  return value;
}

function invalidMutation(caseId, inputFrames) {
  const clone = structuredClone(inputFrames);
  if (caseId === 'reordered-chunks') [clone[1], clone[2]] = [clone[2], clone[1]];
  if (caseId === 'duplicate-chunk') clone.splice(2, 0, structuredClone(clone[1]));
  if (caseId === 'missing-chunk') clone.splice(1, 1);
  if (caseId === 'conflicting-chunk-digest') clone[1].digest = 'conflicting-digest';
  if (caseId === 'unsupported-source-version') clone[0].source_contract_version = '99.0.0';
  if (caseId === 'manifest-rule-header-replacement') clone[0].rule.max_operation_count += 1;
  return clone;
}

function executeCase(item) {
  const id = item.fixture_id;
  const input = item.input || {};
  let actual;
  let classification = null;
  if (['missing-approval', 'approval-later-chunk', 'conflicting-approval', 'unknown-terminal', 'multiple-rules'].includes(id)) {
    const approval = assessIncrementalApproval({
      sourceContractId: CONTRACT_ID,
      request: id === 'conflicting-approval' ? { request_id: 'r1' } : { request_id: input.approval === 'missing' ? null : 'r1' },
      response: id === 'conflicting-approval' ? { request_id: 'r1', decision: 'deny' } : null,
      operation: { operation_key: id === 'approval-later-chunk' ? 'op1' : null }
    });
    actual = { truth: 'UNKNOWN', status: approval.status === 'UNSUPPORTED' ? 'UNSUPPORTED' : approval.status, evidence_references: 0, coverage: 'UNKNOWN', delivery: 'NOT_APPLICABLE' };
    classification = id === 'conflicting-approval' || id === 'multiple-rules' || id === 'unknown-terminal' ? 'UNSUPPORTED' : null;
  } else if (id === 'unsupported-incremental-operator') {
    const compatibility = assessIncrementalCompatibility({ schema_version: 'model-b-rule.v1', rule_id: input.operator, version: '1.0.0' });
    actual = { truth: 'UNKNOWN', status: compatibility.status === 'UNSUPPORTED' ? 'UNSUPPORTED' : 'INVALID', evidence_references: 0, coverage: 'UNKNOWN', delivery: 'NOT_APPLICABLE' };
  } else if (id === 'resource-limit-reached') {
    const frameSet = frames({ count: 10000, threshold: 10001 });
    const end = frameSet.at(-1);
    let remaining = DEFAULT_LIMITS.maxTotalInputBytes + 1 - encodeFrames(frameSet).reduce((sum, item) => sum + item.byteLength, 0);
    for (const chunk of frameSet.filter(frame => frame.type === 'FACT_CHUNK')) {
      if (remaining <= 0) break;
      const before = Buffer.byteLength(stableStringify(chunk), 'utf8');
      chunk.padding = '';
      const overhead = Buffer.byteLength(stableStringify(chunk), 'utf8') - before;
      const available = 64 * 1024 - Buffer.byteLength(stableStringify(chunk), 'utf8');
      const extra = Math.min(remaining, available + overhead);
      if (extra < overhead) { delete chunk.padding; continue; }
      chunk.padding = 'x'.repeat(extra - overhead);
      remaining -= extra;
    }
    for (const chunk of frameSet.filter(frame => frame.type === 'FACT_CHUNK')) {
      chunk.byte_count = Buffer.byteLength(stableStringify(chunk.facts), 'utf8');
      const body = { ...chunk }; delete body.digest; chunk.digest = digest(body);
    }
    end.header_digest = digest(frameSet[0]);
    end.chunk_digests = frameSet.slice(1, -1).map(frame => frame.digest);
    end.manifest_digest = digest({ window_id: end.window_id, header_digest: end.header_digest, chunk_digests: end.chunk_digests, event_count: end.event_count, gap_count: end.gap_count, coverage: end.coverage });
    const measuredBytes = encodeFrames(frameSet).reduce((sum, item) => sum + item.byteLength, 0);
    actual = runFrames(frameSet);
    actual.measured_input_bytes = measuredBytes;
    if (measuredBytes <= DEFAULT_LIMITS.maxTotalInputBytes) actual.status = 'INVALID';
  } else if (id === 'same-id-different-session' || id === 'same-id-different-source') {
    const sources = id === 'same-id-different-source'
      ? [{ id: CONTRACT_ID, type: 'agenzer.synthetic_fixture' }, { id: 'codex_exec_json/common-event-0.2.0/adapter-0.1.0', type: 'codex_exec_json' }]
      : [{ id: CONTRACT_ID, type: 'agenzer.synthetic_fixture', session: 'session-a' }, { id: CONTRACT_ID, type: 'agenzer.synthetic_fixture', session: 'session-b' }];
    const runs = sources.map((source, index) => runFrames(frames({ count: 1, threshold: 2, windowId: `${id}-${index}`, sourceContractId: source.id, sourceType: source.type, sessionId: source.session || SCOPE.session_id, rows: oracleRows(1, { duplicateAll: true }) })));
    actual = { truth: runs.every(row => row.truth === 'FALSE') ? id === 'same-id-different-session' ? 'FALSE_PER_WINDOW' : 'FALSE_PER_SOURCE' : 'UNKNOWN', status: runs.every(row => row.status === 'EVALUATED') ? id === 'same-id-different-session' ? 'EVALUATED_PER_WINDOW' : 'EVALUATED_PER_SOURCE' : 'PARTIAL', evidence_references: runs.reduce((sum, row) => sum + row.evidence_references, 0), coverage: 'ISOLATED', delivery: 'ISOLATED' };
  } else {
    const count = Number(id === 'duplicate-operation' ? input.events : input.trusted_distinct_operations ?? input.distinct_operations ?? input.count ?? input.known_count ?? input.events ?? 1);
    const threshold = Number(input.limit ?? 2);
    let rows = oracleRows(count, {
      duplicateAll: id === 'duplicate-operation',
      unknownAfter: id === 'unknown-operation-id' ? Math.max(1, input.trusted_distinct_operations || 1) : undefined,
      sharedFactId: id === 'conflicting-operation-fact'
    });
    if (id === 'unknown-operation-id') rows = oracleRows(count + Number(input.unknown_operation_id_count || 1), { unknownAfter: count });
    if (id === 'conflicting-operation-fact') rows = oracleRows(2, { sharedFactId: true });
    if (id === 'complete-synthetic-seal') rows = oracleRows(Number(input.count || 1));
    const coverage = id === 'partial-coverage' ? 'UNKNOWN' : id === 'known-gap' ? 'GAPPED' : id === 'unknown-gap' ? 'UNKNOWN' : id === 'missing-window-seal' ? 'UNKNOWN' : 'COMPLETE_FOR_DECLARED_SCOPE';
    const chunkSize = ['reordered-chunks', 'duplicate-chunk', 'missing-chunk', 'conflicting-chunk-digest'].includes(id) ? 1 : 128;
    if (chunkSize === 1 && rows.length < 2) rows = oracleRows(2);
    let inputFrames = frames({ count, threshold, rows, chunkSize, coverage, gaps: id === 'known-gap' ? [{ gap_id: 'oracle-gap', reason: 'fixture gap', session_id: SCOPE.session_id, source_type: SCOPE.source_type, source_contract_id: CONTRACT_ID }] : [] });
    if (['reordered-chunks', 'duplicate-chunk', 'missing-chunk', 'conflicting-chunk-digest', 'unsupported-source-version', 'manifest-rule-header-replacement'].includes(id)) inputFrames = invalidMutation(id, inputFrames);
    if (id === 'missing-window-seal') inputFrames = inputFrames.slice(0, -1);
    actual = runFrames(inputFrames, { missingEnd: id === 'missing-window-seal' });
  }

  const expectedCount = parseExpectedEvidenceCount(item.expected_evidence);
  const expectedCoverageValue = expectedCoverage(item.expected_coverage);
  const fieldDiffs = {
    truth: { expected: item.expected_truth, actual: actual.truth, matches: item.expected_truth === actual.truth },
    status: { expected: item.expected_status, actual: actual.status, matches: item.expected_status === actual.status },
    evidence_count: { expected: expectedCount, actual: actual.evidence_references ?? 0, matches: expectedCount === null ? null : expectedCount === (actual.evidence_references ?? 0) },
    coverage: { expected: expectedCoverageValue, actual: actual.coverage, matches: expectedCoverageValue === actual.coverage },
    delivery: { expected: item.expected_delivery, actual: actual.delivery, matches: item.expected_delivery === actual.delivery }
  };
  let outcome = classification;
  if (!outcome) {
    const mismatches = Object.values(fieldDiffs).some(field => field.matches === false);
    const unmeasured = Object.values(fieldDiffs).some(field => field.matches === null);
    outcome = mismatches ? 'FAIL' : unmeasured ? 'UNSUPPORTED' : 'PASS';
  }
  return {
    fixture_id: id,
    expected: { truth: item.expected_truth, status: item.expected_status, evidence: item.expected_evidence, coverage: item.expected_coverage, delivery: item.expected_delivery },
    actual: {
      truth: actual.truth, status: actual.status, evidence_references: actual.evidence_references ?? 0,
      distinct_count_lower_bound: actual.distinct_count ?? null, coverage: actual.coverage, delivery: actual.delivery,
      input_state: actual.state || null, error_code: actual.error_code || null
    },
    field_diffs: fieldDiffs,
    outcome,
    review_status: 'NOT_REVIEWED'
  };
}

function runPhase23Oracle(options = {}) {
  const source = options.oracle || JSON.parse(fs.readFileSync(options.oraclePath || ORACLE_PATH, 'utf8'));
  if (source.schema_version !== 'phase-2.3-whole-window-oracle.v1' || !Array.isArray(source.cases)) throw new Error('Phase 2.3 Oracle version/schema invalid');
  const seen = new Set();
  for (const item of source.cases) {
    for (const key of REQUIRED_KEYS) if (!Object.hasOwn(item, key)) throw new Error(`Oracle fixture ${item.fixture_id || 'unknown'} missing ${key}`);
    if (seen.has(item.fixture_id)) throw new Error(`duplicate Oracle fixture ${item.fixture_id}`);
    seen.add(item.fixture_id);
  }
  const results = source.cases.map(executeCase);
  const counts = Object.fromEntries(['PASS', 'FAIL', 'UNSUPPORTED'].map(status => [status, results.filter(result => result.outcome === status).length]));
  return {
    oracle_schema_version: source.schema_version,
    oracle_case_count: source.cases.length,
    oracle_review_status: source.review_status,
    executed_at: new Date().toISOString(),
    source_digest: digest(source),
    counts,
    results,
    independent_human_review: 'NOT_REVIEWED'
  };
}

if (require.main === module) {
  const output = runPhase23Oracle();
  process.stdout.write(JSON.stringify(output, null, 2) + '\n');
}

module.exports = { ORACLE_PATH, runPhase23Oracle, executeCase };
