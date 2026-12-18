'use strict';

const { digest, clone, deepFreeze } = require('../canonical');
const { validateRule, RuleValidationError } = require('../schema');

function fail(message, code = 'MODULE_INVALID') { const error = new Error(message); error.code = code; throw error; }
function indexLibrary(library) {
  if (!library || library.schema_version !== 'model-b-module-library.v1' || !Array.isArray(library.modules)) fail('invalid B Named Module library', 'MODULE_LIBRARY_VERSION');
  const index = new Map();
  for (const module of library.modules) {
    if (!module || typeof module.module_id !== 'string' || typeof module.version !== 'string' || !Array.isArray(module.parameters) || !Array.isArray(module.source_contract_ids) || !module.body) fail('malformed B module definition');
    const key = module.module_id + '@' + module.version;
    if (index.has(key)) fail('duplicate module version ' + key, 'MODULE_VERSION_DUPLICATE');
    const parameterNames = new Set();
    for (const parameter of module.parameters) {
      if (!parameter || typeof parameter.name !== 'string' || typeof parameter.type !== 'string' || parameterNames.has(parameter.name)) fail('invalid or duplicate module parameter');
      parameterNames.add(parameter.name);
    }
    index.set(key, module);
  }
  const normalized = { schema_version: library.schema_version, modules: [...library.modules].map(clone).sort((a, b) => a.module_id.localeCompare(b.module_id) || a.version.localeCompare(b.version)) };
  return { index, digest: digest(normalized), library: deepFreeze(normalized) };
}

function moduleParamValue(value, params, path) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  if (Object.hasOwn(value, '$module_param')) {
    if (Object.keys(value).some(key => !['$module_param', 'value_only', 'as_term'].includes(key))) fail(path + ' has invalid module parameter marker');
    const name = value.$module_param;
    if (typeof name !== 'string' || !Object.hasOwn(params, name)) fail(path + ' references unbound module parameter');
    if (value.as_term === true) {
      if (typeof params[name].var !== 'string') fail(path + ' cannot project a literal module parameter to a variable term');
      return { var: params[name].var };
    }
    return value.value_only === true ? params[name].value : clone(params[name]);
  }
  if (Array.isArray(value)) return value.map((item, index) => moduleParamValue(item, params, path + '[' + index + ']'));
  const out = {};
  for (const [key, child] of Object.entries(value)) out[key] = moduleParamValue(child, params, path + '.' + key);
  return out;
}

function expandNamedRule(root, library, options = {}) {
  const { index, digest: libraryDigest } = indexLibrary(library);
  if (!root || root.schema_version !== 'model-b-module-rule.v1') fail('unsupported B Named Module rule schema', 'MODULE_ROOT_VERSION');
  for (const key of ['rule_id', 'version', 'candidate_scope', 'variables', 'source_contract_ids', 'condition', 'claim']) if (!Object.hasOwn(root, key)) fail('B module root missing ' + key);
  const maxDepth = options.maxModuleDepth === undefined ? 16 : options.maxModuleDepth;
  const rootVariables = new Map((root.variables || []).map(variable => [variable.name, variable]));
  const mapping = [];
  const used = new Map();
  let serial = 0;

  function walk(node, params, path, stack, parentId) {
    if (Array.isArray(node)) return node.map((item, index_) => walk(item, params, path + '[' + index_ + ']', stack, parentId));
    if (!node || typeof node !== 'object') return node;
    if (Object.hasOwn(node, '$module_param')) return moduleParamValue(node, params, path);
    if (node.op === 'B_MODULE_CALL') {
      const key = node.module_id + '@' + node.version;
      const module = index.get(key);
      if (!module) fail('exact module version not found: ' + key, 'MODULE_VERSION_NOT_FOUND');
      if (stack.includes(key)) fail('cyclic module reference: ' + stack.concat(key).join(' -> '), 'MODULE_CYCLE');
      if (stack.length + 1 > maxDepth) fail('module depth limit exceeded', 'MODULE_DEPTH_LIMIT');
      const supplied = node.arguments || {};
      if (!supplied || typeof supplied !== 'object' || Array.isArray(supplied)) fail(path + '.arguments must be an object');
      const expected = new Map(module.parameters.map(parameter => [parameter.name, parameter]));
      for (const name of Object.keys(supplied)) if (!expected.has(name)) fail('unknown module argument ' + name, 'MODULE_PARAMETER_UNKNOWN');
      const bound = {};
      for (const [name, parameter] of expected) {
        if (!Object.hasOwn(supplied, name)) fail('missing module argument ' + name, 'MODULE_PARAMETER_MISSING');
        const value = moduleParamValue(supplied[name], params, path + '.arguments.' + name);
        if (!value || value.type !== parameter.type || value.known === false || (!Object.hasOwn(value, 'value') && typeof value.var !== 'string')) fail('module argument type mismatch for ' + name, 'MODULE_PARAMETER_TYPE');
        if (typeof value.var === 'string') {
          const declaration = rootVariables.get(value.var);
          if (!declaration || declaration.type !== parameter.type || (value.namespace !== undefined && value.namespace !== declaration.identity_namespace)) fail('module argument has undeclared or incompatible variable ' + value.var, 'MODULE_PARAMETER_VARIABLE');
        }
        bound[name] = value;
      }
      for (const source of module.source_contract_ids) if (!root.source_contract_ids.includes(source)) fail('module requires undeclared source contract ' + source, 'MODULE_SOURCE_CONTRACT');
      const instanceId = 'module-instance-' + (++serial);
      const record = { instance_id: instanceId, module_id: module.module_id, version: module.version, definition_digest: digest(module), parent_instance_id: parentId, ast_path: path, bound_parameters: bound, source_contract_ids: module.source_contract_ids.slice().sort(), evidence_requirements: module.evidence_requirements.slice().sort(), coverage_requirements: module.coverage_requirements.slice().sort() };
      mapping.push(record);
      used.set(key, module);
      return walk(module.body, bound, path, stack.concat(key), instanceId);
    }
    const out = {};
    for (const [key, value] of Object.entries(node)) out[key] = walk(value, params, path + '.' + key, stack, parentId);
    return out;
  }

  const rule = {
    schema_version: 'model-b-rule.v1', rule_id: root.rule_id, version: root.version,
    candidate_scope: root.candidate_scope, variables: clone(root.variables), source_contract_ids: clone(root.source_contract_ids),
    condition: walk(root.condition, {}, '$.condition', [], null), claim: root.claim
  };
  try { validateRule(rule); } catch (error) {
    if (error instanceof RuleValidationError || error.code) fail('expanded named-module rule is invalid: ' + error.message, 'MODULE_EXPANSION_INVALID');
    throw error;
  }
  return {
    rule: deepFreeze(rule),
    compilation: deepFreeze({ root_rule_id: root.rule_id, root_rule_version: root.version, root_definition_digest: digest(root), module_library_digest: libraryDigest, used_modules: [...used.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([key, module]) => ({ key, definition_digest: digest(module) })), mapping, expanded_ast_digest: digest(rule), expander_version: 'rule-lab-b-module-expander.v1' })
  };
}

module.exports = { indexLibrary, expandNamedRule };
