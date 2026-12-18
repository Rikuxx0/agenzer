'use strict';

const { digest, clone, deepFreeze } = require('./canonical');
const { BrickCompileError, validateRule, string, array } = require('./schema');
const { DEFAULT_BUDGET } = require('./evaluator');

function fail(message, code = 'BRICK_COMPILE_INVALID') { throw new BrickCompileError(message, code); }
function validateLibrary(library) {
  if (!library || library.schema_version !== 'model-c-library.v1' || !Array.isArray(library.bricks)) fail('unsupported Model C library schema', 'BRICK_LIBRARY_VERSION_UNSUPPORTED');
  const definitions = new Map();
  for (const [index, brick] of library.bricks.entries()) {
    const where = 'bricks[' + index + ']';
    if (!brick || typeof brick !== 'object' || Array.isArray(brick)) fail(where + ' must be an object');
    for (const key of ['brick_id', 'version', 'parameters', 'body', 'scope_contract', 'source_contract_ids', 'evidence_requirements', 'coverage_requirements', 'result_semantics']) {
      if (!Object.hasOwn(brick, key)) fail(where + ' missing ' + key);
    }
    string(brick.brick_id, where + '.brick_id', BrickCompileError);
    string(brick.version, where + '.version', BrickCompileError);
    const versions = definitions.get(brick.brick_id) || [];
    if (versions.some(([otherVersion]) => otherVersion === brick.version)) fail('duplicate brick version ' + brick.brick_id + '@' + brick.version, 'BRICK_VERSION_DUPLICATE');
    versions.push([brick.version, brick]);
    definitions.set(brick.brick_id, versions);
    array(brick.parameters, where + '.parameters', BrickCompileError);
    const names = new Set();
    for (const parameter of brick.parameters) {
      if (!parameter || typeof parameter.name !== 'string' || typeof parameter.type !== 'string' || names.has(parameter.name)) fail(where + ' has invalid or duplicate parameter');
      names.add(parameter.name);
    }
    array(brick.source_contract_ids, where + '.source_contract_ids', BrickCompileError);
    array(brick.evidence_requirements, where + '.evidence_requirements', BrickCompileError);
    array(brick.coverage_requirements, where + '.coverage_requirements', BrickCompileError);
    if (typeof brick.scope_contract !== 'string' || typeof brick.result_semantics !== 'string') fail(where + ' contract fields must be strings');
    if (brick.body && brick.body.op === 'NOT' && !brick.body.coverage_guard) fail(where + ' may not use implicit negation', 'BRICK_IMPLICIT_NEGATION');
    deepFreeze(brick);
  }
  const flat = [];
  for (const [id, versions] of definitions) for (const [version, brick] of versions) flat.push({ id, version, brick });
  const normalized = { schema_version: library.schema_version, bricks: flat.map(item => item.brick).sort((a, b) => a.brick_id.localeCompare(b.brick_id) || a.version.localeCompare(b.version)) };
  return { definitions, digest: digest(normalized), library: deepFreeze(normalized) };
}

function findBrick(library, id, version) {
  const versions = library.definitions.get(id);
  if (!versions) fail('unknown brick ' + id, 'BRICK_UNKNOWN');
  const pair = versions.find(([candidateVersion]) => candidateVersion === version);
  if (!pair) fail('exact brick version not found: ' + id + '@' + version, 'BRICK_VERSION_NOT_FOUND');
  return pair[1];
}

function typedParameterValue(parameter, supplied, path, rootVariables = new Map()) {
  if (!supplied || typeof supplied !== 'object' || supplied.type !== parameter.type || supplied.known === false) {
    fail(path + ' must be a known typed value of type ' + parameter.type, 'BRICK_PARAMETER_TYPE_MISMATCH');
  }
  if (typeof supplied.var === 'string') {
    const declaration = rootVariables.get(supplied.var);
    if (!declaration || declaration.type !== parameter.type) fail(path + ' references an undeclared or incompatible typed variable', 'BRICK_PARAMETER_VARIABLE_MISMATCH');
    if (supplied.namespace !== undefined && declaration.identity_namespace !== supplied.namespace) fail(path + ' variable namespace differs from its declaration', 'BRICK_PARAMETER_VARIABLE_MISMATCH');
    return { type: supplied.type, var: supplied.var, namespace: declaration.identity_namespace };
  }
  if (!Object.hasOwn(supplied, 'value')) fail(path + ' must include a typed value or declared variable reference', 'BRICK_PARAMETER_TYPE_MISMATCH');
  const kind = typeof supplied.value;
  if (supplied.value === null || !['string', 'number', 'boolean'].includes(kind) || (kind === 'number' && !Number.isFinite(supplied.value))) fail(path + ' value must be a JSON primitive');
  return { type: supplied.type, value: supplied.value, ...(supplied.namespace ? { namespace: supplied.namespace } : {}) };
}

function compileRule(root, brickLibrary, options = {}) {
  const library = validateLibrary(brickLibrary);
  if (!root || root.schema_version !== 'model-c-rule.v1') fail('unsupported Model C root rule schema', 'BRICK_ROOT_VERSION_UNSUPPORTED');
  for (const key of ['rule_id', 'version', 'candidate_scope', 'variables', 'source_contract_ids', 'claim', 'condition']) if (!Object.hasOwn(root, key)) fail('root rule missing ' + key);
  const budget = Object.assign({}, DEFAULT_BUDGET, options.budget || {});
  const mapping = [];
  const used = new Map();
  const rootVariables = new Map((root.variables || []).map(variable => [variable.name, variable]));
  let serial = 0;

  function expand(value, params, path, stack, parent) {
    if (Array.isArray(value)) return value.map((child, index) => expand(child, params, path + '[' + index + ']', stack, parent));
    if (!value || typeof value !== 'object') return value;
    if (Object.keys(value).length === 1 && typeof value.$param === 'string') {
      if (!Object.hasOwn(params, value.$param)) fail(path + ' references unbound parameter ' + value.$param, 'BRICK_PARAMETER_UNBOUND');
      const parameter = params[value.$param];
      if (parameter && parameter.type === 'ScopeKey') return parameter.value;
      if (parameter && typeof parameter.var === 'string') return { var: parameter.var };
      return clone(parameter);
    }
    if (value.op === 'BRICK_CALL') {
      const id = value.brick_id;
      const version = value.version;
      const brick = findBrick(library, id, version);
      const cycleId = id + '@' + version;
      if (stack.includes(cycleId)) fail('cyclic brick reference: ' + stack.concat(cycleId).join(' -> '), 'BRICK_CYCLE');
      if (stack.length + 1 > budget.maxBrickDepth) fail('brick depth exceeds configured maxBrickDepth', 'BRICK_DEPTH_LIMIT');
      const supplied = value.arguments || {};
      if (!supplied || typeof supplied !== 'object' || Array.isArray(supplied)) fail(path + '.arguments must be an object');
      const expected = new Set(brick.parameters.map(parameter => parameter.name));
      for (const name of Object.keys(supplied)) if (!expected.has(name)) fail(path + ' supplies unknown parameter ' + name, 'BRICK_PARAMETER_UNKNOWN');
      const bound = {};
      for (const parameter of brick.parameters) {
        if (!Object.hasOwn(supplied, parameter.name)) fail(path + ' missing parameter ' + parameter.name, 'BRICK_PARAMETER_MISSING');
        let suppliedValue = supplied[parameter.name];
        if (suppliedValue && typeof suppliedValue === 'object' && Object.keys(suppliedValue).length === 1 && typeof suppliedValue.$param === 'string') {
          if (!Object.hasOwn(params, suppliedValue.$param)) fail(path + ' references unbound parameter ' + suppliedValue.$param, 'BRICK_PARAMETER_UNBOUND');
          suppliedValue = params[suppliedValue.$param];
        }
        bound[parameter.name] = typedParameterValue(parameter, suppliedValue, path + '.arguments.' + parameter.name, rootVariables);
      }
      for (const source of brick.source_contract_ids) if (!root.source_contract_ids.includes(source)) fail('brick ' + cycleId + ' requires undeclared source contract ' + source, 'BRICK_SOURCE_CONTRACT_MISMATCH');
      const instanceId = 'brick-instance-' + (++serial);
      const record = {
        instance_id: instanceId,
        brick_id: id,
        version,
        definition_digest: digest(brick),
        parent_instance_id: parent,
        ast_path: path,
        bound_parameters: bound,
        scope_contract: brick.scope_contract,
        source_contract_ids: brick.source_contract_ids.slice().sort(),
        evidence_requirements: brick.evidence_requirements.slice().sort(),
        coverage_requirements: brick.coverage_requirements.slice().sort(),
        result_semantics: brick.result_semantics
      };
      mapping.push(record);
      used.set(cycleId, brick);
      return expand(brick.body, bound, path, stack.concat(cycleId), instanceId);
    }
    const output = {};
    for (const [key, child] of Object.entries(value)) output[key] = expand(child, params, path + '.' + key, stack, parent);
    return output;
  }

  const compiled = {
    schema_version: 'model-b-rule.v1',
    rule_id: root.rule_id,
    version: root.version,
    candidate_scope: root.candidate_scope,
    variables: clone(root.variables),
    source_contract_ids: clone(root.source_contract_ids),
    condition: expand(root.condition, {}, '$.condition', [], null),
    claim: root.claim
  };
  try { validateRule(compiled); } catch (error) { fail('expanded Model B rule is invalid: ' + error.message, 'COMPILED_RULE_INVALID'); }
  const usedMetadata = [...used.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([key, brick]) => ({ key, definition_digest: digest(brick) }));
  const compilation = deepFreeze({
    root_rule_id: root.rule_id,
    root_rule_version: root.version,
    root_definition_digest: digest(root),
    brick_library_digest: library.digest,
    used_bricks: usedMetadata,
    mapping: mapping.map(item => Object.assign({}, item, { bound_parameters: Object.assign({}, item.bound_parameters) })),
    expanded_ast_digest: digest(compiled),
    compiler_version: 'rule-lab-c-to-b.v1'
  });
  return { rule: deepFreeze(compiled), compilation };
}

module.exports = { validateLibrary, compileRule };
