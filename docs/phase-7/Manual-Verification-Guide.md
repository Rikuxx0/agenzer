# Phase 7 — Manual Verification Guide

## Basic launch

```sh
./scripts/install.sh
agenzer codex
agenzer
agenzer codex --help
agenzer codex --version
```

Confirm Codex's native TUI and approvals remain native, session history appears in the Debugger, and Help/Version do not create a session or start the Engine. The tested App Server automatic allowlist currently contains Codex `0.177.3` only.

## ScopeOracle

Use a disposable project and a separate AgenZer data directory. Prepare a private user-authored Authorization Context for exactly one harmless action. Explicitly choose Detailed Capture. Keep the Controller and notifications disabled. For a candidate test, select `scopeoracle-weighted-v2` only in a disposable config; confirm its model ID, simulation=false, experimental=true, Shadow Mode, same-session prediction IDs, and observation coverage. Do not use candidate scores for enforcement.

## Failure isolation and concurrency

With a disposable test Engine only, verify that an Engine failure is shown as unavailable/degraded while Codex and event capture continue. Do not kill a process unless its private test store proves the PID is AgenZer's test-owned Engine. Run two isolated sessions and confirm the first exit does not stop the second session's Engine. Confirm a manually started Engine remains running after a session exits.

## Notifications

The Phase 7 helper test is currently blocked at macOS authorization (`authorization_denied`). Do not synthesize a click or infer success from submission. After the exact helper is properly installed/registered and authorized, send the fixed-copy test notification, click it manually, confirm the browser opens the matching session/event/Inspector, then record that observed result.

## Cleanup

Inspect only the temporary AgenZer session store created for the test. Delete temporary contexts and detailed traces after verification. Do not delete Codex history/configuration, unrelated processes, ScopeOracle assets, or other sessions.
