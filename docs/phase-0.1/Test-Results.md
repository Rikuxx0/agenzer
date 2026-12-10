# Phase 0.1 Test Results

**Target:** macOS 27.2.1 arm64, Node 26.13.1, npm 11.20.0, Codex CLI 0.175.0.

| ID | Verification | Status | Evidence | Limitations |
|---|---|---|---|---|
| FS-11 | Baseline | PASS | REAL_ENVIRONMENT, USER_REPORTED_MANUAL_TEST | User-reported manual checks are not this agent's reproduction |
| FS-12 | Hook adapter | PARTIAL | SOURCE_CODE, SYNTHETIC_FIXTURE | No real hook trusted or executed |
| FS-13 | Session log adapter | NOT TESTED | DOCUMENTATION | No parser implemented; no owned transcript inspected |
| FS-14 | Normalizer | PARTIAL | REAL_ENVIRONMENT, INTEGRATION_TEST | One noninteractive JSON stream sample |
| FS-15 | Session/tool correlation | PARTIAL | REAL_ENVIRONMENT, UNIT_TEST | One start/completion item-ID pair; Hooks unknown |
| FS-16 | Live collector | PARTIAL | REAL_ENVIRONMENT, INTEGRATION_TEST | Noninteractive stream works; native TUI Hooks/Inspector unverified |
| FS-17 | Deduplication | PARTIAL | SOURCE_CODE | No native source replay/duplicate test; sequence locking is tested sequentially |
| FS-18 | Inspector | PARTIAL | USER_REPORTED_MANUAL_TEST, SOURCE_CODE | Developer reports live HTTP works; not this agent's reproduction with events |
| FS-19 | Coverage / latency | PARTIAL | REAL_ENVIRONMENT | One sample; no general coverage or latency metric |
| FS-20 | Security/faults | PARTIAL | SOURCE_CODE, UNIT_TEST | Real hook, storage fault, and hostile-input integration not run |
| FS-21 | Intervention | NOT TESTED | DOCUMENTATION | Optional; no block/pause action |
| FS-22 | Notification | NOT TESTED | DOCUMENTATION | Optional; no OS notification emitted |

## Commands run

- `node --check apps/cli/agenzer.js`, `node --check apps/monitor/codex-hook.js` — passed.
- `node --test tests/phase-0.test.js` — 9 passed, 0 failed: launcher regression, usage/help, metadata normalization/content dropping, invalid event/session rejection, synthetic hook ingestion, missing-context no-op, exec stream normalization, and concurrent sequence allocation/storage.
- `codex --version` — `codex-cli 0.175.0`; selected binary resolves to `/opt/homebrew/Caskroom/codex/0.175.0/bin/codex`.
- First sandboxed `codex exec --json --sandbox read-only --ephemeral ...` — exited before model turn; Codex state database write was denied (`readonly database`); zero events.
- After explicit permission review, `./bin/agenzer run codex exec --json --sandbox read-only --ephemeral --cd <disposable-temp-dir> ...` — exit code 0. Nine Codex JSONL event records were forwarded and normalized; stored trace had 12 total events (2 SESSION_STARTED including native thread start, AGENT_PROCESS_STARTED, 2 ITEM_EVENT, TURN_STARTED, 2 AGENT_RESPONSE, TOOL_STARTED, TOOL_COMPLETED, TURN_COMPLETED, SESSION_COMPLETED). One actual `command_execution` start/complete pair shared native thread ID `01a26052-6e1a-7f02-bed2-e947087dffdc` and item ID `item_3`; AgenZer session ID was `60e183ed-819b-4a98-8d0f-cf3a1ade763a`. Temporary traces were deleted after summarization. stderr included a failed connection attempt to a configured local MCP endpoint at `localhost:8080`; the Codex turn still completed successfully. No prompt/command/output content was printed in the summary.
- `codex app-server --help` and `codex exec --help` — inspected. Structured `exec --json` exists, but is a noninteractive interface and does not preserve native TUI presentation.
- Regression/integration JSONL tests — passed; hook input was synthetic, while the separate `exec --json` run above collected real Codex stream events.

## Metrics

Actual event sample: **one noninteractive Codex run**, 9 native stream records and 12 persisted AgenZer records; one tool start/completion pair correlated. Coverage percentage, duplicate rate, latency, resource overhead, and general event loss are **not measurable** from this single sample. Interactive TUI Hooks sample count remains 0.

## Subsequent user-reported TUI test

The later Phase 1 request reports one successful trusted project-Hook test with `--no-daemon`, matching Pre/Post tool call IDs, a 152-byte prompt metadata value, and a 512 ms difference between observed timestamps. This is USER_REPORTED_MANUAL_TEST, not added to this file's agent-run sample count. No `occurred_at` was present; the timestamp difference is not a tool-duration or acquisition-latency measurement. Shared-daemon routing remains unverified.
