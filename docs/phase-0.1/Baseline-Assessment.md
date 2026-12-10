# Phase 0.1 Baseline Assessment

**Assessment:** 2026-12-10 Asia/Tokyo. No `AGENTS.md` exists. Existing higher-level requirements are `docs/system_requirement.md` (the earlier prompt's `System-Requirements.md` name does not match the repository).

## Baseline implementation and tests

Phase 0 files remain in place: `bin/agenzer`, `apps/cli/agenzer.js`, JSONL metadata storage, schema, inspector fallback, mock alert, README and Phase 0 documentation. The regression suite ran before Phase 0.1 changes: 2/2 passed. The user-reported manual check states the native Codex CLI launched, a disconnect message appeared, and Inspector/Mock Alert served loopback pages; these are recorded as **USER_REPORTED_MANUAL_TEST**, not reproduced by this agent.

## Current runtime

| Item | Value |
|---|---|
| OS | macOS 27.2.1, build 26B131 |
| CPU | arm64 |
| Node/npm | Node v26.13.1 / npm 11.20.0 |
| Codex CLI | 0.175.0 |
| Executable selected by PATH | `/opt/homebrew/bin/codex`, symlink to `/opt/homebrew/Caskroom/codex/0.175.0/bin/codex` |
| App-server | Local `codex app-server --help` supports stdio, Unix socket and WebSocket; top-level CLI labels it experimental |
| Hooks | Local `codex features list` reported stable and enabled in Phase 0; CLI version is now 0.175.0 |
| Shared background server | `codex features list` reports `daemon_auto_start stable true`; `codex --help` provides `--no-daemon` |

Phase 0 captured CLI 0.172.0; this has changed to 0.175.0 since that observation. `./bin/agenzer run codex` resolves current `codex` from PATH dynamically, so it selects 0.175.0 here.

## Verification attempt

An initial default-sandbox `codex exec --json --sandbox read-only --ephemeral ...` attempt with a disposable working directory and harmless `pwd` request exited before any JSON events because Codex's existing local state database was read-only (`attempt to write a readonly database`). After the explicit runtime permission review, the same class of read-only probe succeeded through AgenZer; see [Test Results](Test-Results.md). No credentials, config contents, or old transcript contents were inspected, and no Codex sandbox/approval setting was weakened.

The session tree exists under `~/.codex/sessions`, but Phase 0.1 did not search or read unrelated history. No AgenZer-owned Codex transcript was available to the agent for parsing.

## Baseline lifecycle distinction

The PoC observes launcher child-process exit. That state is not equivalent to the native Codex thread/task being completed: CLI frontend, app-server and persisted thread lifecycles may differ. The Phase 0.1 adapter stores separate AgenZer and Codex session IDs when a hook supplies one, but detach/reconnect/background task correlation remains unverified.

The shared background server is an additional environment-correlation risk: if the interactive CLI connects to an already-running daemon, hooks can execute under the daemon process environment rather than the new launcher child's environment. AgenZer UUID propagation through the hook context is therefore not assumed for ordinary shared-daemon starts. The disposable manual test uses the installed `--no-daemon` option so the test's hooks inherit the AgenZer child environment; the normal launcher does not add that option automatically or alter daemon settings.
