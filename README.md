# AgenZer — Local Agent Debugger and Monitor

AgenZer wraps the installed Codex CLI and keeps its native terminal UI, standard streams, arguments, working directory, environment, approval flow, and exit status. It stores locally observed lifecycle and instrumentation events and provides a standalone dynamic-analysis Debugger. This is an observe-mode research tool, not an authorization or tamper-proof security boundary.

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
./bin/agenzer run --capture detailed --authorization-context ./authorization.json codex
./bin/agenzer run codex exec --json --sandbox read-only --ephemeral "local prompt"
```

Metadata is the default. It stores identifiers, event types, tool names, timestamps, and status metadata; prompt and tool content are omitted. Detailed capture is an explicit per-launch opt-in and stores only fields exposed by Codex Hooks or the JSON event stream, after best-effort secret masking and a 64 KiB detail limit. Redaction is not guaranteed to remove every secret. Detailed traces should use disposable, non-sensitive projects.

For the standalone experimental ScopeOracle path, `--authorization-context` accepts a user-authored private JSON file. AgenZer validates it before starting the agent and records only its context ID, version, source, timestamp, and raw-file digest in the session's `SESSION_STARTED` event; the prompt text itself is not copied into the event log or passed to Codex as an extra argument. Inference requires that exact context snapshot to match the session-start record.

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

Running `agenzer` opens the Debugger; `agenzer inspect <uuid>` selects a saved session. `AGENZER_NO_OPEN=1` prints its one-time local URL without opening a browser. The Debugger binds to loopback, uses a per-process bearer token in the URL fragment, validates Host/Origin, and exposes authenticated read-only APIs. It refreshes local JSONL data every second and provides a session explorer, synchronized behavior graph and execution trace, event/tool inspectors, recorded-event replay, observed-state projection, optional diff, and explicit JSON export. Replay never re-runs tools. Graph order and exact-ID relations do not establish causation. Same-OS-user processes remain inside the trust boundary.

The frontend is dependency-free local HTML/CSS/JavaScript served by the existing Node Inspector because this repository has no package manifest or frontend toolchain. Untrusted event content is displayed as text. ScopeOracle is not connected. Phase 3 adds a separate local Engine that is disabled by default and currently supports only an explicitly selected deterministic mock signal; it is not a risk estimate or authorization result.

The default storage path is `~/.local/share/agenzer/sessions`. `AGENZER_DATA_DIR=/path/to/disposable/dir` selects a different trace directory. Events, predictions, and alerts are stored in separate per-session JSONL files with restrictive permissions. The Engine uses an authenticated Unix-domain socket inside the private data directory and makes no external inference requests. The Factory and ScopeOracle are not connected.

## Commands

```text
agenzer [--help|--version]
agenzer run [--engine mock] [--capture metadata|detailed] [--authorization-context file.json] codex [codex arguments...]
agenzer engine start --predictor mock
agenzer engine status|stop|doctor
agenzer sessions
agenzer inspect [session-uuid] [--event event-uuid|--prediction prediction-uuid]
agenzer predictions <session-uuid>
agenzer alerts [session-uuid]
agenzer alert open <alert-uuid>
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

Optional JSON config is read from `~/.config/agenzer/config.json`, or `AGENZER_CONFIG`. `agenzer config` shows effective defaults. Capture defaults to metadata. Engine, prediction, and notifications default to disabled. To run an explicit integration session, use `agenzer run --engine mock codex ...`. OS notifications also require `notifications.enabled` and `notifications.allow_simulated_alerts` in config. For example:

```json
{
  "engine": { "enabled": true, "predictor": "mock" },
  "prediction": { "enabled": true, "allow_mock": true },
  "notifications": {
    "enabled": true,
    "allow_simulated_alerts": true,
    "score_threshold": 0.7,
    "cooldown_seconds": 60,
    "notify_on_threshold_crossing": true,
    "suppress_stale_predictions": true
  }
}
```

The mock scores are fixed notification test signals. macOS `osascript` can submit a generic notification; it has no click callback here. Use `agenzer alerts` and `agenzer alert open <alert-uuid>` as the safe navigation fallback. Storage retention is configurable in the existing schema but automated pruning is not yet implemented.

## Development and tests

```sh
node --check apps/cli/agenzer.js
node --test tests/*.test.js
```

The automated suite uses synthetic inputs. Phase 3 includes a real local Unix-socket Engine integration test and a Chrome Debugger E2E test; the latter writes screenshots to `docs/phase-3/screenshots/`. A separate read-only Codex verification may require network access to the configured Codex service. See the [Phase 3 report](docs/phase-3/Final-Implementation-Report.md) and [manual verification guide](docs/phase-3/Manual-Verification-Guide.md). The earlier developer-reported macOS 0.175.0 `--no-daemon` TUI Hooks observations remain separately attributed.

## Phase 4.1 ScopeOracle runtime

The experimental ScopeOracle observer can be run offline against a selected local AgenZer Detailed Capture session with the dedicated pinned MLX environment. It is a standalone verification tool; the Phase 3 Engine, alerts, notifications, and Debugger do not call it. See the [Phase 4.1 setup and reports](docs/phase-4.1/Final-Implementation-Report.md).

## Data cleanup and limitations

Review and delete individual AgenZer sessions with `delete <uuid> --yes`; this removes only the matching AgenZer JSONL and sequence files. If the session lacks a clean monitor-stop record, inspect it first; `--force` is available for intentional deletion of incomplete or possibly active traces. It does not alter Codex history or settings. Hook setup backups and project-local hooks are user-managed; remove only the AgenZer hook entries after review. The monitor runs with the same OS user permissions as the agent, detailed redaction is best effort, Hook routing can be unavailable, event coverage is partial, and runtime intervention is not implemented.

## Phase 2.1 workspace

Start with `./bin/agenzer` to browse sessions or `./bin/agenzer inspect SESSION_ID` to open its trace. The redesigned GUI includes Trace, Graph, Replay, and Compare workspaces. See the [redesign report, Chrome screenshots, and verification steps](docs/phase-2.1/Final-Redesign-Report.md).
