# Phase 7 — Sanitized Verification Log

**Date:** 2026-12-13 JST. Raw TUI prompts and tool output are intentionally omitted.

| Check | Observed result |
| --- | --- |
| `agenzer --version` | `agenzer 0.1.0-alpha` |
| `agenzer codex --version` | `codex-cli 0.177.3` |
| Basic Codex TUI | App Server attached; no-tool `READY` response; clean Monitor shutdown |
| Candidate TUI | `scopeoracle-weighted-v2`, Engine READY/model loaded, one harmless command, 3 available predictions, all prefixes gapped, all below threshold |
| Candidate session structure | 1 AgenZer session, 2 App Server Threads, 2 non-identical prompt fingerprints, 0 prompt Turn IDs; no text-based deduplication |
| Candidate scores | `0.09541`, `0.09426`, `0.08806`; threshold `0.09935`; all `warning=false` |
| Candidate request/result latency | `0.747 s`, `0.390 s`, `0.670 s`; n=3, preliminary |
| Candidate Engine cleanup | Test-owned socket/runtime state removed after normal session exit |
| Notification helper | `UNAVAILABLE / authorization_denied`; authorization status `notDetermined`; no notification displayed; click not tested |
| Japanese/English Debugger E2E | PASS; screenshot artifacts saved under `docs/phase-7/screenshots/` |
| User-local installer | Install, symlink invocation, version, and uninstall passed in disposable directory |
| Package | `npm pack --dry-run --json`; 89 files after excluding Python bytecode and tests; local models/data/session traces excluded |
| Node tests | 102/102 passed |
| Engine Python tests | 18/18 passed |
| Factory Python tests | 7/7 passed |
| Legacy fixed reproduction | 561 targets; ID match; maximum score difference 0; classification mismatch 0 |

The first unprivileged UDS regression attempt was blocked with `EPERM`; rerunning the same suite in a permitted local socket test context passed. A restricted PTY also blocked Codex's daemon/database access; the normal local test context successfully started the real TUI. A test conversation was created in the existing Codex profile. Its local MCP service was unavailable, no MCP tool ran, and the Codex configuration was not edited.

The test-specific stores, Authorization Context, candidate trace, and temporary npm cache were removed after summary collection. Only the sanitized reports and synthetic Debugger screenshots remain in the AgenZer checkout.
