'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const HOOKS = ['SessionStart', 'SessionEnd', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PermissionRequest'];
function quoteArg(value) { return `"${String(value).replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`; }
function planSetup(project, hookPath = path.resolve(__dirname, '../monitor/codex-hook.js')) {
  const root = path.resolve(project);
  const rootStat = fs.lstatSync(root);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) throw new Error('project must be an existing real directory');
  const codexDir = path.join(root, '.codex');
  const file = path.join(codexDir, 'hooks.json');
  let config = { hooks: {} }; let exists = false;
  try {
    const stat = fs.lstatSync(codexDir);
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('.codex must be a real directory');
    const fileStat = fs.lstatSync(file);
    if (fileStat.isSymbolicLink() || !fileStat.isFile()) throw new Error('hooks.json must be a regular file');
    exists = true;
    config = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('hooks.json root must be an object');
    if (!config.hooks) config.hooks = {};
    if (typeof config.hooks !== 'object' || Array.isArray(config.hooks)) throw new Error('hooks must be an object');
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const command = `${quoteArg(process.execPath)} ${quoteArg(hookPath)}`;
  const added = [];
  for (const name of HOOKS) {
    if (config.hooks[name] === undefined) config.hooks[name] = [];
    if (!Array.isArray(config.hooks[name])) throw new Error(`existing hooks.${name} must be an array; preserving it without changes`);
    const already = config.hooks[name].some(group => Array.isArray(group?.hooks) && group.hooks.some(item => item?.type === 'command' && item.command === command));
    if (!already) { config.hooks[name].push({ hooks: [{ type: 'command', command }] }); added.push(name); }
  }
  return { root, file, exists, added, command, config };
}

function applySetup(plan) {
  fs.mkdirSync(path.dirname(plan.file), { recursive: true, mode: 0o700 });
  if (fs.lstatSync(path.dirname(plan.file)).isSymbolicLink()) throw new Error('.codex directory may not be a symbolic link');
  if (plan.exists) {
    const current = fs.lstatSync(plan.file);
    if (current.isSymbolicLink() || !current.isFile()) throw new Error('hooks.json changed to a non-regular file; refusing write');
    const backup = `${plan.file}.agenzer-backup-${Date.now()}`;
    fs.copyFileSync(plan.file, backup, fs.constants.COPYFILE_EXCL);
    fs.chmodSync(backup, 0o600);
  }
  const temporary = `${plan.file}.${process.pid}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, `${JSON.stringify(plan.config, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
    fs.renameSync(temporary, plan.file);
    fs.chmodSync(plan.file, 0o600);
  } finally { try { fs.unlinkSync(temporary); } catch {} }
  return plan.file;
}

module.exports = { HOOKS, planSetup, applySetup };
