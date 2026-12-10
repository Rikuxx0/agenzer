# CLI Architecture

## Command surface

`agenzer` / `agenzer inspect [session]` start the standalone Inspector. `agenzer run [--capture metadata|detailed] codex [args...]` starts the native executable. Capture options are parsed only before the `codex` token; following arguments are passed as an array to `spawn`, never shell-concatenated. Existing `run codex ...` remains supported.

Read-only/data commands: `sessions`, `events`, `status`, `export`, `delete`. Diagnostics and setup: `doctor`, `config`, `setup codex --project PATH [--dry-run|--apply]`. `mock-alert` remains labeled as mock. Unknown commands exit 2. Agent spawn errors exit 127; otherwise the child exit code is forwarded.

## Native launcher

The launcher resolves `codex` on PATH, detects version/capabilities, creates a UUID session, starts a per-session monitor child, and spawns Codex with inherited stdio except `exec --json`, whose stdout is parsed while the original bytes are forwarded unchanged. Current directory and environment are inherited; AgenZer adds session/data/capture/version context. SIGINT/SIGTERM/SIGHUP are forwarded to Codex. It does not rewrite terminal modes, sandbox flags, approvals, or daemon settings.

The monitor receives normalized event JSONL over its private parent-child stdin pipe, validates AgenZer session identity, and appends through the shared locked store. Hook adapter processes append to that same session file using the storage lock. The monitor does not print into the native terminal.

## Codex adapter and capability model

`apps/cli/adapters/codex.js` reports installed executable and runtime-detected version/help/features separately from historical verification. Runtime `verified` remains false. `doctor` includes separately attributed Phase 0.1 evidence and conditions; it does not claim current-session hook trust. Session logs, runtime denial, pause and resume remain unknown/unavailable.

## Hook setup

Setup is project-scoped and dry-run by default. `--apply` explicitly merges six AgenZer command hooks without removing existing groups, and creates a timestamped backup when replacing an existing file. It does not edit global Codex config or hook trust records. The user reviews and trusts through Codex `/hooks`.
