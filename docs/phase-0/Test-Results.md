# Test Results — Phase 0

**Run date:** 2026-12-10 (Asia/Tokyo). Target environment per [Environment Assessment](Environment-Assessment.md).

| FS | Verification | Status | Evidence | Limitation |
|---|---|---|---|---|
| FS-00 | Environment and repo | PASS | REAL_ENVIRONMENT, SOURCE_CODE | No `AGENTS.md`; requirement filename differs from prompt. |
| FS-01 | Native launcher | PARTIAL | INTEGRATION_TEST (fake Codex), local CLI help | Real interactive Codex/TUI/resize/Ctrl+C not exercised. |
| FS-02 | Background monitor/session lifecycle | PARTIAL | INTEGRATION_TEST | Process metadata and unique session correlation verified; monitor crash/recovery and concurrent real sessions not tested. |
| FS-03 | Hooks/instrumentation | PARTIAL | DOCUMENTATION, local feature list | No actual hook execution; exact-version event coverage not verified. |
| FS-04 | Session log analysis | BLOCKED | DOCUMENTATION, directory metadata | Existing session contents not read; no dedicated Codex test session run, so format and live tailing remain unverified. |
| FS-05 | Runtime intervention | PARTIAL | DOCUMENTATION | Official hook concepts found; no denial/pause/timeout scenario executed. |
| FS-06 | IPC/storage | PARTIAL | INTEGRATION_TEST, SOURCE_CODE | Pipe and JSONL storage exercised. Network listener got sandbox `EPERM`; no Unix-domain socket prototype. |
| FS-07 | Alert/debugger | PARTIAL | SOURCE_CODE, MOCK_TEST | Mock event and CLI fallback are implemented; OS notification and browser transition untested. |
| FS-08 | Fault handling | PARTIAL | INTEGRATION_TEST | Nonzero child exit 23 propagated; monitor kill, write failure, malformed hook, IPC disconnect and notification failures untested. |
| FS-09 | Security assessment | PARTIAL | SOURCE_CODE review | No adversarial test suite; same-UID trust boundary remains. No Codex config changed. |
| FS-10 | Event schema/matrix | PARTIAL | SOURCE_CODE, DOCUMENTATION | JSON Schema parses as JSON; no external JSON Schema validator added, and no native Codex events to normalize. |

## Executed checks

- `node --check apps/cli/agenzer.js` — passed.
- `node --test tests/phase-0.test.js` — 2 passed, 0 failed. A temporary fake `codex` verified inherited stdout, argv forwarding, per-session JSONL lifecycle events and exit code 23; malformed CLI usage returns 2.
- `AGENZER_DATA_DIR=/private/tmp/agenzer-phase0-ui AGENZER_NO_OPEN=1 timeout 3 ./bin/agenzer inspect` — server bind failed with `EPERM` under this sandbox; read-only terminal fallback executed successfully.
- `AGENZER_DATA_DIR=/private/tmp/agenzer-phase0-mock AGENZER_NO_OPEN=1 ./bin/agenzer mock-alert` — created an explicitly marked mock event and the inspector fallback displayed that session/event; loopback HTTP remained blocked by `EPERM`.
- Parsed `packages/schemas/event.schema.json` with Node's JSON parser and checked schema version `0.1.0`; no external JSON Schema validator is installed.
- Local inventory: macOS/arm64, Node/npm versions, `codex --version`, `codex --help`, `codex app-server --help`, `codex features list`; no TUI session launched.

## Manual verification required

In a normal interactive macOS terminal, run `./bin/agenzer run codex`, interact with Codex, resize terminal, test Ctrl+C and ordinary exit, then compare with direct `codex`. Separately validate monitor cleanup and session log behavior. Use an isolated, disposable Codex test home and explicit hook trust before running harmless tool-call hook tests. Confirm the effective sandbox/approval settings before and after. Test browser inspector and macOS notification behavior on a host that permits loopback binds.
