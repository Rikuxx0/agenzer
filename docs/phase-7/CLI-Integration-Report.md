# Phase 7 — CLI Integration

## User commands

```sh
agenzer codex
agenzer
```

The first command starts the native Codex CLI through the existing Monitor and records the selected instrumentation. The second starts the existing authenticated loopback Debugger. The no-argument behavior is unchanged.

`agenzer codex --help`, `agenzer codex --version`, and advanced `agenzer run codex ... --help` calls are passed directly to Codex without loading the AgenZer config, creating a session, or starting an Engine. Codex argv is passed as an array to `spawn`/`spawnSync`; it is not shell-interpolated. A new automated test forwards paths with spaces and shell metacharacters unchanged.

Existing commands and explicit options remain available, including `run`, `engine`, `doctor`, `sessions`, `inspect`, `predictions`, `alerts`, `alert open`, `events`, `status`, `setup`, `export`, `delete`, and `config`.

## Instrumentation policy

- Codex `0.177.3` native TUI: automatic App Server Bridge, the exact locally verified version.
- `codex exec --json`: existing Exec JSON adapter.
- Other command shapes or unverified versions: lifecycle-only records, with a reduced-capability warning. Existing Hooks can still emit events only if the user configured and trusted them in Codex; AgenZer does not install or trust them automatically.
- App Server startup failure before Codex starts: one lifecycle-only launch, no operation replay.
- Explicit `--instrumentation app-server` remains available for advanced compatibility.

## Local results

- Real Codex `0.177.3` Help/Version forwarding returned the Codex CLI output.
- Real native TUI smoke returned `READY` with no tool use and ended with `MONITOR_STOPPED`.
- Candidate live TUI used App Server and ended with 83 stored events, one `TOOL_STARTED`/`TOOL_COMPLETED` pair, and three candidate prediction records. Detailed prompt/output is kept only in the temporary test store and is not included in this report.

The runtime used the user's existing Codex profile; its configured local MCP endpoint was unavailable and logged connection-refused warnings. AgenZer did not edit that configuration. See [runtime compatibility](Runtime-Compatibility-Report.md).
