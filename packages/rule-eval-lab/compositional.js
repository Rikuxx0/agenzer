'use strict';

const { compileRule } = require('./model-c');
const { evaluateRule, commonProjection } = require('./evaluator');
const { deepFreeze } = require('./canonical');

const BRICK_LIBRARY = deepFreeze({
  schema_version: 'model-c-library.v1',
  bricks: [
    {
      brick_id: 'CurrentTurnScope',
      version: '1.0.0',
      parameters: [],
      body: { op: 'SCOPE_CONSTRAINT', keys: ['session_id', 'thread_id', 'turn_id'] },
      scope_contract: 'known session, thread, and turn are required',
      source_contract_ids: ['synthetic.source.v1'],
      evidence_requirements: ['scope identity'],
      coverage_requirements: [],
      result_semantics: 'TRUE only when the declared turn identifiers are known'
    }
  ]
});

function callCurrentTurnScope() {
  return { op: 'BRICK_CALL', brick_id: 'CurrentTurnScope', version: '1.0.0', arguments: {} };
}
function compositionalRoot(baseRule) {
  const semanticChildren = baseRule.condition.op === 'AND' && baseRule.condition.children[0] && baseRule.condition.children[0].op === 'SCOPE_CONSTRAINT'
    ? baseRule.condition.children.slice(1)
    : [baseRule.condition];
  return {
    schema_version: 'model-c-rule.v1',
    rule_id: baseRule.rule_id,
    version: baseRule.version,
    candidate_scope: baseRule.candidate_scope,
    variables: baseRule.variables,
    source_contract_ids: baseRule.source_contract_ids,
    condition: {
      op: 'AND',
      children: [
        callCurrentTurnScope(),
        ...semanticChildren
      ]
    },
    claim: baseRule.claim
  };
}

function attachExplanation(result, root, compilation) {
  const { evaluation_trace = [], ...commonResult } = result;
  return Object.assign({}, commonResult, { extensions: { model_c: {
    root_rule_id: root.rule_id,
    root_rule_version: root.version,
    brick_instances: compilation.mapping,
    child_references: compilation.mapping.filter(item => item.parent_instance_id !== null).map(item => ({ instance_id: item.instance_id, parent_instance_id: item.parent_instance_id, brick_id: item.brick_id, version: item.version })),
    bound_variables: compilation.mapping.map(item => ({ instance_id: item.instance_id, bindings: item.bound_parameters })),
    evaluated_predicates: evaluation_trace,
    evidence_reference_ids: commonResult.matched_evidence_ids,
    unknown_conditions: commonResult.unresolved_conditions,
    coverage_limitations: commonResult.coverage_status.filter(item => item.state !== 'COMPLETE_FOR_DECLARED_SCOPE'),
    rule_to_ast_mapping: compilation.mapping.map(({ brick_id, version, ast_path, definition_digest, parent_instance_id }) => ({ brick_id, version, ast_path, definition_digest, parent_instance_id })),
    expansion_digest: compilation.expanded_ast_digest
  } } });
}

function evaluateCompositionalRule(root, input, options = {}) {
  const compiled = compileRule(root, options.brickLibrary || BRICK_LIBRARY, { budget: options.budget });
  const evaluated = evaluateRule(compiled.rule, input, Object.assign({}, options, { trace: options.explain === true }));
  const results = evaluated.results.map(result => options.explain ? attachExplanation(result, root, compiled.compilation) : result);
  return {
    results,
    status: evaluated.status,
    compilation: compiled.compilation,
    projected_results: results.map(commonProjection)
  };
}

module.exports = { BRICK_LIBRARY, compositionalRoot, attachExplanation, evaluateCompositionalRule };
