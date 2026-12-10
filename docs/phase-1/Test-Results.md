# Phase 1 Test Results

## Automated checks

Run from repository root:

```text
node --check apps/cli/agenzer.js
node --check apps/monitor/codex-hook.js
node --check apps/monitor/codex-exec-json.js
node --check apps/monitor/capture.js
node --test tests/*.test.js
```

Final run: **22 passed, 0 failed**. The suite includes 9 inherited regression tests and Phase 1 tests for detailed allowlist/redaction, project Hook merge/dry-run/idempotence/backup, storage isolation/corrupt line/path validation/deletion/symlink defense, event bus session filter and subscriber exceptions, independent lifecycle states, exact-ID correlation/duplicate flags, Inspector API auth predicates, bounded monitor queue and drop marker, CLI version/session listing, capture argument forwarding, and wrapper mode propagation. Tests use synthetic Hook/Exec input and fake executables; these are not live Codex Hook tests.

Node syntax checks for the changed runtime modules, event schema JSON parsing, and `git diff --check` all pass.

## Real environment checks

The supplied Phase 1 request reports a successful Codex 0.175.0 interactive TUI test using `--no-daemon` and project-local trusted Hooks. Reported events: AgenZer session start, process start, native session start, prompt event, PreToolUse, PostToolUse. It reports matching AgenZer/native session, turn, and tool call identifiers; tool name Bash; 152 prompt bytes; and 512 ms between Hook `observed_at` values. Source classification: USER_REPORTED_MANUAL_TEST.

Phase 0.1 previously recorded one real Codex 0.175.0 `exec --json` run: 9 native JSONL records, 12 persisted records, one command execution start/completion pair sharing `item_3`, exit code 0. This is inherited REAL_ENVIRONMENT evidence; the data was temporary and removed. Detailed capture was not enabled.

This turn's `doctor` detected Darwin/Node 26.13.1/Codex 0.175.0 and writable temporary storage. The final `agenzer run codex --version` exited 0 through the wrapper and persisted five lifecycle events under temporary session `123217cc-c60a-415a-b134-f11474025860`; Codex printed a warning that PATH aliases could not be created because this sandbox returned Operation not permitted. The temporary trace was removed. Project `setup --dry-run` displayed the six intended Hooks and changed no files. Socket-backed Inspector startup returned EPERM in the sandbox; no real browser/API session was acquired here.

## Limits

No measured throughput, resource consumption, general loss/duplicate rate or event acquisition latency. No real shared-daemon, detailed capture, multiple-agent-session, SessionEnd, PermissionRequest, monitor-crash, disk-full or browser-origin integration run. The 512 ms user-reported interval has no `occurred_at` and is not execution duration or event latency.
