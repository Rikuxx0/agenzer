# AgenZer — Launcher & Monitor Core

AgenZer wraps the installed Codex CLI and keeps its native terminal UI, standard streams, arguments, working directory, environment, approval flow, and exit status. It stores locally observed lifecycle and instrumentation events and provides a standalone, read-only Inspector. This is an observe-mode research tool, not an authorization or tamper-proof security boundary.

## Requirements

- macOS or another Node.js 20+ environment supported by the installed Codex CLI.
- `codex` executable on `PATH`.
- No npm dependencies or global installation required.

## Quick start

```sh
./bin/agenzer --version
./bin/agenzer doctor
./bin/agenzer run codex
./bin/agenzer
```

`run codex` inherits terminal streams and forwards Codex arguments without shell evaluation. AgenZer does not change Codex sandbox, approvals, daemon settings, or global configuration. It starts a session-scoped monitor process with a bounded event queue; queue overflow is recorded as degraded when storage is available and does not intentionally alter Codex safety settings.

## Capture modes

```sh
./bin/agenzer run --capture metadata codex
./bin/agenzer run --capture detailed codex
./bin/agenzer run codex exec --json --sandbox read-only --ephemeral "local prompt"
```

Metadata is the default. It stores identifiers, event types, tool names, timestamps, and status metadata; prompt and tool content are omitted. Detailed capture is an explicit per-launch opt-in and stores only fields exposed by Codex Hooks or the JSON event stream, after best-effort secret masking and a 64 KiB detail limit. Redaction is not guaranteed to remove every secret. Detailed traces should use disposable, non-sensitive projects.

The noninteractive `exec --json` adapter forwards Codex stdout unchanged while observing JSONL metadata. It does not capture the ordinary interactive TUI by itself. Interactive Hooks require project setup and your own review/trust in Codex `/hooks`:

```sh
./bin/agenzer setup codex --project /path/to/disposable/project --dry-run
./bin/agenzer setup codex --project /path/to/disposable/project --apply
cd /path/to/disposable/project
/path/to/agenzer run --capture metadata codex --no-daemon
```

Setup merges the six AgenZer hook commands into project `.codex/hooks.json`, keeps existing hooks, and writes a timestamped backup when replacing an existing file. `--apply` is explicit; dry-run is the default. AgenZer never marks hooks trusted. Confirm commands in Codex `/hooks`. The tested routing condition is `--no-daemon` plus trusted project hooks; the shared daemon path is degraded/unverified because its hook process may not inherit the launcher session environment.

## Inspect sessions and data

```sh
./bin/agenzer sessions
./bin/agenzer inspect <session-uuid>
./bin/agenzer events <session-uuid>
./bin/agenzer events <session-uuid> --detailed
./bin/agenzer status <session-uuid>
./bin/agenzer export <session-uuid> --output ./trace.jsonl
./bin/agenzer delete <session-uuid> --yes [--force]
```

Running `agenzer` opens the standalone Inspector; `AGENZER_NO_OPEN=1` prints its one-time local URL without opening a browser. The Inspector binds to loopback, uses a per-process bearer token in the URL fragment, validates Host/Origin, and exposes read-only APIs. It refreshes local JSONL data every second. Same-OS-user processes remain inside the trust boundary.

The default storage path is `~/.local/share/agenzer/sessions`. `AGENZER_DATA_DIR=/path/to/disposable/dir` selects a different trace directory. Events are per-session JSONL with restrictive directory/file permissions. No external transmission, Engine, or Factory integration is enabled.

## Commands

```text
agenzer [--help|--version]
agenzer run [--capture metadata|detailed] codex [codex arguments...]
agenzer sessions
agenzer inspect [session-uuid]
agenzer events <session-uuid> [--detailed]
agenzer status <session-uuid>
agenzer setup codex --project <directory> [--dry-run|--apply]
agenzer doctor
agenzer export <session-uuid> [--output <file>]
agenzer delete <session-uuid> --yes
agenzer config
agenzer mock-alert
```

## Configuration

Optional JSON config is read from `~/.config/agenzer/config.json`, or `AGENZER_CONFIG`. `agenzer config` shows effective defaults. Capture defaults to metadata. The config does not execute shell strings. Storage retention is configurable in the schema but automated pruning is not yet implemented.

## Development and tests

```sh
node --check apps/cli/agenzer.js
node --test tests/*.test.js
```

The suite uses synthetic inputs and fake Codex binaries. It does not prove TUI compatibility, live socket availability, hook trust, shared-daemon routing, or performance. The developer reported real macOS 0.175.0 `--no-daemon` TUI Hooks and Inspector observations in the Phase 0.1 test; those claims are separately attributed and not re-run here. See [Phase 1 report](docs/phase-1/Final-Implementation-Report.md) and [manual verification guide](docs/phase-1/Manual-Verification-Guide.md).

## Data cleanup and limitations

Review and delete individual AgenZer sessions with `delete <uuid> --yes`; this removes only the matching AgenZer JSONL and sequence files. If the session lacks a clean monitor-stop record, inspect it first; `--force` is available for intentional deletion of incomplete or possibly active traces. It does not alter Codex history or settings. Hook setup backups and project-local hooks are user-managed; remove only the AgenZer hook entries after review. The monitor runs with the same OS user permissions as the agent, detailed redaction is best effort, Hook routing can be unavailable, event coverage is partial, and runtime intervention is not implemented.
