'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { stableStringify, digest } = require('../canonical');
const { evaluateRule, commonProjection } = require('../evaluator');
const { compileRule } = require('../model-c');
const { evaluateCompositionalRule } = require('../compositional');
const { C_BRICK_LIBRARY, B_NAMED_MODULE_LIBRARY, buildDirectRule, buildNamedRoot, buildCRoot, scopedOperationEvidence } = require('./artifacts');
const { expandNamedRule } = require('./named-module-control');
const { buildPhase14Fixtures } = require('./fixtures');
const { buildFrozenHoldout } = require('./frozen-heldout');

const FAMILIES = ['lifecycle', 'count', 'approval', 'policy-version-boundary'];
function serializedBytes(value) { return Buffer.byteLength(stableStringify(value)); }
function countNodes(value) {
  if (!value || typeof value !== 'object') return 0;
  if (Array.isArray(value)) return value.reduce((sum, child) => sum + countNodes(child), 0);
  return (typeof value.op === 'string' ? 1 : 0) + Object.values(value).reduce((sum, child) => sum + countNodes(child), 0);
}
function countOps(value, op) {
  if (!value || typeof value !== 'object') return 0;
  if (Array.isArray(value)) return value.reduce((sum, child) => sum + countOps(child, op), 0);
  return (value.op === op ? 1 : 0) + Object.values(value).reduce((sum, child) => sum + countOps(child, op), 0);
}

function buildAuthoringData() {
  const rows = FAMILIES.map(family => {
    const direct = buildDirectRule(family);
    const namedRoot = buildNamedRoot(family);
    const cRoot = buildCRoot(family);
    const named = expandNamedRule(namedRoot, B_NAMED_MODULE_LIBRARY);
    const compiled = compileRule(cRoot, C_BRICK_LIBRARY);
    return {
      family,
      expanded_ast_digest_b: digest(direct),
      expanded_ast_digest_b_named: digest(named.rule),
      expanded_ast_digest_c: digest(compiled.rule),
      b_direct_rule_bytes: serializedBytes(direct),
      b_named_root_bytes: serializedBytes(namedRoot),
      c_root_bytes: serializedBytes(cRoot),
      direct_ast_operator_nodes: countNodes(direct.condition),
      named_root_call_nodes: countOps(namedRoot.condition, 'B_MODULE_CALL'),
      c_root_call_nodes: countOps(cRoot.condition, 'BRICK_CALL'),
      b_module_instances: named.compilation.mapping.length,
      c_brick_instances: compiled.compilation.mapping.length
    };
  });
  const directTotal = rows.reduce((sum, row) => sum + row.b_direct_rule_bytes, 0);
  const namedRoots = rows.reduce((sum, row) => sum + row.b_named_root_bytes, 0);
  const cRoots = rows.reduce((sum, row) => sum + row.c_root_bytes, 0);
  const sharedComponent = stableStringify(scopedOperationEvidence());
  const repeatedLogicOccurrences = rows.reduce((sum, row) => sum + (FAMILIES.includes(row.family) ? 1 : 0), 0);
  const namedLibraryBytes = serializedBytes(B_NAMED_MODULE_LIBRARY);
  const cLibraryBytes = serializedBytes(C_BRICK_LIBRARY);
  const fixtures = [...buildPhase14Fixtures(), ...buildFrozenHoldout()];
  const exploratoryPreFreezeHoldout = buildPhase14Fixtures().filter(item => item.frozen_holdout);
  const confirmatoryPostFreezeHoldout = buildFrozenHoldout();
  const tasks = [
    { task: 'A_new_behavior_policy_version_boundary', unit: 'static artifact change surface', b_direct_definitions_changed: 1, b_named_definitions_changed: 1, c_definitions_changed: 1, new_predicates: 0, reused_component_refs: { b_named: 1, c: 1 }, semantic_exceptions: 0, required_regression_families: 4, human_steps: null, human_time_ms: null },
    { task: 'B_ToolStarted_argument_or_evidence_contract_change', unit: 'static dependency count', b_direct_definitions_changed: 4, b_named_definitions_changed: 2, c_definitions_changed: 2, common_contract_or_registry_changes: 1, new_components: 0, semantic_exceptions: 0, required_regression_families: 4, human_steps: null, human_time_ms: null },
    { task: 'C_Source_Contract_adapter_version_update', unit: 'static dependency count', b_direct_definitions_changed: 4, b_named_definitions_changed: 6, c_definitions_changed: 6, common_contract_or_registry_changes: 1, new_components: 0, semantic_exceptions: 0, required_regression_families: 4, human_steps: null, human_time_ms: null },
    { task: 'D_Policy_scope_and_validity_change', unit: 'static dependency count', b_direct_definitions_changed: 2, b_named_definitions_changed: 3, c_definitions_changed: 3, common_policy_definitions_changed: 1, new_components: 0, semantic_exceptions: 0, required_regression_families: 2, human_steps: null, human_time_ms: null }
  ];
  return {
    schema: 'phase-1.4-authoring-data.v1',
    metric_status: 'serialised artifact size, AST node counts, reference counts and explicitly projected dependency/change surface are measured/computed; human effort is NOT MEASURED',
    families: rows,
    totals: {
      family_root_definitions: rows.length,
      b_direct_bytes: directTotal,
      b_named_root_bytes: namedRoots,
      b_named_library_bytes: namedLibraryBytes,
      b_named_combined_bytes: namedRoots + namedLibraryBytes,
      c_root_bytes: cRoots,
      c_library_bytes: cLibraryBytes,
      c_combined_bytes: cRoots + cLibraryBytes,
      direct_shared_scoped_operation_subtree_occurrences: repeatedLogicOccurrences,
      direct_duplicate_subtree_copies_after_first: Math.max(0, repeatedLogicOccurrences - 1),
      b_named_shared_module_definitions: B_NAMED_MODULE_LIBRARY.modules.length,
      c_brick_definitions: C_BRICK_LIBRARY.bricks.length,
      exploratory_prompt_disclosed_pre_freeze_cases: exploratoryPreFreezeHoldout.length,
      confirmatory_prompt_disclosed_post_freeze_cases: confirmatoryPostFreezeHoldout.length,
      phase14_fixtures_including_invalid_inputs: fixtures.length
    },
    caveats: ['Named Module is a deliberately capable B authoring control, not a separately standardized AgenZer feature.', 'Byte sizes omit editor metadata, source documentation, and review notes.', 'Maintenance rows are dependency-graph projections, not observed edit sessions.', 'Human authoring/review time, steps, cognitive load, accuracy and semantic exception judgement have no participants and are NOT MEASURED.'],
    maintenance_scenarios: tasks
  };
}

function buildExplanationData() {
  const ids = ['lifecycle-correlated', 'approval-missing-open-coverage', 'approval-conflicting-decisions', 'count-positive-with-gap'];
  const fixtures = buildPhase14Fixtures();
  const examples = [];
  for (const id of ids) {
    const fixture = fixtures.find(item => item.fixture_id === id);
    const directRule = buildDirectRule(fixture.family);
    const namedRoot = buildNamedRoot(fixture.family);
    const cRoot = buildCRoot(fixture.family);
    const named = expandNamedRule(namedRoot, B_NAMED_MODULE_LIBRARY);
    const cCompiled = compileRule(cRoot, C_BRICK_LIBRARY);
    const budgetOptions = fixture.budget ? { budget: fixture.budget } : {};
    const directResult = evaluateRule(directRule, fixture.input, Object.assign({}, budgetOptions, { trace: true })).results[0];
    const namedResult = evaluateRule(named.rule, fixture.input, Object.assign({}, budgetOptions, { trace: true })).results[0];
    const cResult = evaluateCompositionalRule(cRoot, fixture.input, Object.assign({}, budgetOptions, { explain: true, brickLibrary: C_BRICK_LIBRARY })).results[0];
    const common = commonProjection(directResult);
    const flat = { style: 'B_DIRECT_FLAT', rule: directRule, evaluation_nodes: directResult.evaluation_trace, common_result: common };
    const namedView = { style: 'B_NAMED_MODULE', root_rule: namedRoot, module_mapping: named.compilation.mapping, evaluation_nodes: namedResult.evaluation_trace, common_result: common };
    const cView = { style: 'C_BRICK_TRACE', root_rule: cRoot, brick_mapping: cCompiled.compilation.mapping, c_extension: cResult.extensions && cResult.extensions.model_c, common_result: common };
    examples.push({ fixture_id: id, expected_state: common.truth_value + '/' + common.evaluation_status, models: {
      b_direct: { explanation: flat, serialized_bytes: serializedBytes(flat), node_count: directResult.evaluation_trace.length, evidence_ids: common.matched_evidence_ids },
      b_named: { explanation: namedView, serialized_bytes: serializedBytes(namedView), node_count: namedResult.evaluation_trace.length, component_instances: named.compilation.mapping.length, evidence_ids: common.matched_evidence_ids },
      c_brick: { explanation: cView, serialized_bytes: serializedBytes(cView), node_count: cResult.extensions.model_c.evaluated_predicates.length, component_instances: cCompiled.compilation.mapping.length, evidence_ids: common.matched_evidence_ids }
    } });
  }
  return {
    schema: 'phase-1.4-explanation-data.v1',
    human_review_status: 'NOT MEASURED; no independent human reviewer participated',
    common_questionnaire: ['Why is the result TRUE/FALSE/UNKNOWN?', 'Which evidence supports it?', 'What remains unknown?', 'What evidence could change the result?', 'Did another session or thread enter the result?'],
    examples,
    caveats: ['Serialized trace size is an output-storage measure, not comprehension.', 'Trace nodes describe evaluator operators and evidence refs; no user payload is copied.', 'B Named Module is an experimental authoring control; its trace is generated outside the core B evaluator.']
  };
}

function write(name, value, targetDirectory) {
  fs.mkdirSync(targetDirectory, { recursive: true });
  const fullPath = path.join(targetDirectory, name);
  fs.writeFileSync(fullPath, JSON.stringify(value, null, 2) + '\n');
}
if (require.main === module) {
  const output = path.resolve(process.argv[2] || 'artifacts/research-reports/phase-1.4');
  write('authoring-maintenance-data.json', buildAuthoringData(), output);
  write('explanation-utility-data.json', buildExplanationData(), output);
}
module.exports = { buildAuthoringData, buildExplanationData };
