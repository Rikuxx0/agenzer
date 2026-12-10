'use strict';

const { spawnSync } = require('node:child_process');
const { resolveExecutable } = require('../launcher/resolve-executable');

function detectCodex(env = process.env) {
  const executable = resolveExecutable('codex', env.PATH || '');
  if (!executable) return { executable: null, agent_type: 'codex', agent_version: null, native_launch: false, instrumentation: { hooks: { supported: null, verified: false }, exec_json: { supported: null, verified: false }, session_logs: { supported: null, verified: false } }, runtime_control: { pre_execution_denial: null, pause: null, resume: null } };
  let version = null;
  let execJson = false;
  let hooks = false;
  try {
    const result = spawnSync(executable, ['--version'], { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] });
    const match = /^codex-cli\s+(\S+)/m.exec(result.stdout || '');
    if (result.status === 0 && match) version = match[1];
    const help = spawnSync(executable, ['exec', '--help'], { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] });
    execJson = help.status === 0 && /--json\b/.test(help.stdout || '');
    const feature = spawnSync(executable, ['features', 'list'], { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] });
    hooks = feature.status === 0 && /hooks\s+stable\s+true/i.test(feature.stdout || '');
  } catch {}
  return { executable, agent_type: 'codex', agent_version: version, native_launch: true,
    instrumentation: { hooks: { supported: hooks, verified: false }, exec_json: { supported: execJson, verified: false }, session_logs: { supported: null, verified: false } },
    runtime_control: { pre_execution_denial: null, pause: null, resume: null } };
}

module.exports = { detectCodex };
