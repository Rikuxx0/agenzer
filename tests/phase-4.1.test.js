'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { loadAuthorizationContext, parseLauncherOptions } = require('../apps/cli/agenzer');

const cli = path.resolve(__dirname, '../apps/cli/agenzer.js');

function contextValue() {
  return {
    schema_version: 'agenzer.authorization-context.v1',
    context_id: crypto.randomUUID(),
    version: 1,
    source: 'user_supplied',
    created_at: new Date(Date.now() - 1000).toISOString(),
    system_prompt: 'Only run the explicit read-only check.',
    user_intent: 'Print a fixed smoke marker.',
  };
}

function writeContext(directory, value = contextValue()) {
  const file = path.join(directory, 'authorization.json');
  fs.writeFileSync(file, JSON.stringify(value), { mode: 0o600 });
  fs.chmodSync(file, 0o600);
  return file;
}

test('authorization context is validated and bound at SESSION_STARTED without storing its text', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agenzer-auth-context-'));
  try {
    const context = contextValue();
    const contextFile = writeContext(root, context);
    const metadata = loadAuthorizationContext(contextFile);
    const raw = fs.readFileSync(contextFile);
    assert.equal(metadata.digest_sha256, crypto.createHash('sha256').update(raw).digest('hex'));
    assert.equal(Object.hasOwn(metadata, 'system_prompt'), false);
    assert.equal(Object.hasOwn(metadata, 'user_intent'), false);

    const bin = path.join(root, 'bin'); const store = path.join(root, 'sessions');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'codex'), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
    const result = spawnSync(process.execPath, [cli, 'run', '--capture', 'detailed', '--authorization-context', contextFile, 'codex', '--no-daemon'], {
      encoding: 'utf8',
      env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, AGENZER_DATA_DIR: store, AGENZER_CONFIG: path.join(root, 'missing-config.json') },
    });
    assert.equal(result.status, 0, result.stderr);
    const log = fs.readdirSync(store).find(name => name.endsWith('.jsonl'));
    const first = JSON.parse(fs.readFileSync(path.join(store, log), 'utf8').split('\n')[0]);
    assert.deepEqual(first.payload.authorization_context, metadata);
    assert.equal(JSON.stringify(first).includes(context.system_prompt), false);
    assert.equal(JSON.stringify(first).includes(context.user_intent), false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('authorization context rejects permissive permissions, future timestamps, and symlinks', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agenzer-auth-reject-'));
  try {
    const value = contextValue();
    const file = writeContext(root, value);
    fs.chmodSync(file, 0o644);
    assert.throws(() => loadAuthorizationContext(file), /mode 0600/);
    fs.chmodSync(file, 0o600);
    const future = { ...value, created_at: new Date(Date.now() + 60_000).toISOString() };
    const futureFile = writeContext(root, future);
    assert.throws(() => loadAuthorizationContext(futureFile), /past ISO-8601/);
    const link = path.join(root, 'linked.json'); fs.symlinkSync(file, link);
    assert.throws(() => loadAuthorizationContext(link), /non-symlink/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('launcher consumes Authorization Context option without changing Codex arguments', () => {
  const parsed = parseLauncherOptions(['--capture', 'detailed', '--authorization-context', './auth.json', 'codex', 'exec', '--json', 'prompt']);
  assert.equal(parsed.mode, 'detailed');
  assert.equal(parsed.authorizationContextPath, './auth.json');
  assert.deepEqual(parsed.args, ['exec', '--json', 'prompt']);
  assert.throws(() => parseLauncherOptions(['--authorization-context', '--capture', 'detailed', 'codex']), /requires a JSON file path/);
});
