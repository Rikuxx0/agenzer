# AgenZer — Phase 0 Feasibility PoC

AgenZer is a CLI-based security debugger research project for observing AI agent authorization boundaries. This repository currently contains a small macOS/Codex feasibility prototype, not a production monitor or enforcement tool.

## Requirements

- macOS (Phase 0 target), Node.js 20+
- Installed Codex CLI available as `codex` on `PATH`

No npm dependencies are required.

## Run

```sh
./bin/agenzer run codex
./bin/agenzer run codex --help
./bin/agenzer
./bin/agenzer mock-alert
```

The launcher starts the installed Codex CLI with inherited stdin/stdout/stderr, current working directory, and environment. It does not install hooks, change Codex configuration, or override sandbox/approval settings. It passes an AgenZer session UUID and data directory to the child for the optional hook adapter. The monitor writes metadata-only lifecycle JSONL to `~/.local/share/agenzer/sessions` with user-only permissions.

The opt-in `apps/monitor/codex-hook.js` normalizes Codex SessionStart/End, UserPromptSubmit, PreToolUse, PostToolUse and PermissionRequest hook events. It stores identifiers and tool names only; it drops prompt text, arguments and results. No hook configuration is installed automatically. See [Phase 0.1 manual verification](docs/phase-0.1/Manual-Verification-Guide.md) and review/trust hooks in Codex before using them.

For noninteractive Codex tasks, `./bin/agenzer run codex exec --json ...` forwards the JSONL stream unchanged while persisting normalized metadata. This mode is not the interactive TUI path. One actual read-only Codex 0.175.0 run was captured this way; transparent TUI Hooks still require manual validation.

`./bin/agenzer` opens a read-only local inspector on loopback where the host permits binding; otherwise it prints a read-only terminal summary. `mock-alert` creates a clearly labeled mock event and opens its inspector. No OS notification is sent. Set `AGENZER_NO_OPEN=1` to avoid opening a browser. Set `AGENZER_DATA_DIR=/path/to/disposable/dir` to select a different trace directory.

## Test

```sh
node --check apps/cli/agenzer.js
node --test tests/phase-0.test.js
```

The launcher integration test uses a temporary fake `codex` executable; it does not verify the native Codex TUI or hooks.

## Manual verification

In an interactive macOS terminal, compare `./bin/agenzer run codex` with direct `codex`: check prompt interaction, TUI, terminal resize, Ctrl+C, normal exit, nonzero exit, terminal restoration and effective sandbox/approval behavior. Then inspect only a disposable test session to verify event sources and monitor cleanup. Hook tests require explicit Codex hook review/trust; start with harmless local actions and do not change global configuration.

## Known limits and security

- Lifecycle metadata is not an agent action trace. Hook adapter is implemented but no native Codex hook event has been captured yet.
- No prompt/tool content or credentials are collected or sent externally.
- The monitor runs as the same OS user and is not a tamper-proof security boundary.
- Runtime intervention, OS notifications, multi-agent support, and a full debugger UI are out of scope.
- See [`docs/phase-0/Final-Feasibility-Report.md`](docs/phase-0/Final-Feasibility-Report.md), [Test Results](docs/phase-0/Test-Results.md), [Security Assessment](docs/phase-0/Security-Assessment.md), and [Environment Assessment](docs/phase-0/Environment-Assessment.md).

## Cleanup

PoC data is under `~/.local/share/agenzer/sessions` by default. To remove only AgenZer traces, delete that directory after review. If `AGENZER_DATA_DIR` was set, remove that selected directory instead. The PoC does not modify Codex settings, so no Codex config restoration is needed.
