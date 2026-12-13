# Phase 3 Test Results

## Automated

- Pre-Phase 3 baseline: Node `node --test tests/*.test.js` — 46 passed.
- Current Node regression and Phase 3 suite: `node --test tests/*.test.js` — 57 passed, 0 failed.
- Python Engine tests: `python3 -m unittest discover -s apps/engine/tests -v` — 5 passed.
- Syntax: Node `--check` on modified JavaScript and Python `compileall` — passed.
- `git diff --check` — passed.
- Chrome E2E: Japanese/English prediction Inspector, Engine status, anchor event, alert history, CLI alert-open fallback, event deep link, and session isolation — passed. Screenshots are saved in `screenshots/`.
- Performance test: 100 IPC and 100 persistence samples; values in [Performance Evaluation](Performance-Evaluation.md).

The socket and browser checks required an elevated local execution environment because sandboxed execution rejected Unix socket operations and loopback binds. The tests use temporary, private directories and synthetic fixtures.

## Real Codex

On the installed Codex CLI 0.175.0, `agenzer run --engine mock codex exec --json --sandbox read-only --ephemeral 'Read README.md only. Report its first Markdown heading and make no edits.'` exited 0 and returned `# AgenZer — Local Agent Debugger and Monitor`. The session stored 16 metadata-only lifecycle/JSON events and 12 available predictions; every prediction had `simulation:true`, `score_semantics=synthetic_test_signal`, and a matching stored anchor. The Engine runtime files were removed and `engine status` returned `DISABLED` after the run.

Codex emitted warnings from the user's existing configuration (an unrecognized `features.rmcp_client` setting and an unavailable configured `localhost:8080/mcp` server); these did not prevent the read-only task. No Codex configuration was changed. This test establishes one real noninteractive run, not general event coverage or TUI Hook routing.

## macOS notification

One fixed generic `osascript display notification` invocation exited 0 and the adapter reported `SUBMITTED`. The actual banner, Notification Center sender attribution, and permission UI were not observed. Notification click/action was not tested and is not implemented by this script adapter.

