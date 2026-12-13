# Phase 7 — Test Results

## Automated regression

| Suite | Result |
| --- | --- |
| Node regression (`node --test tests/*.test.js`) | **102/102 passed** (98 baseline + 4 Phase 7 tests) |
| Engine Python (`.venv-phase4.1`, unittest discover) | **18/18 passed** |
| Factory Python (ScopeOracle venv, unittest discover) | **7/7 passed** |
| Legacy Fold 1 reproduction | **561/561 IDs match; max score difference 0; 0 classification mismatches** |
| Local Debugger browser E2E | **PASS**; warning display/filter, Heartbeat toggle, exact graph node, deep-link focus, session isolation, Japanese and English |

The Node suite's local UDS Engine case requires the permitted local socket test context. It first failed in the restricted sandbox with `EPERM`; the same suite passed when rerun with local socket access. Python tests used their existing environments; no packages were installed by Phase 7.

## New Phase 7 tests

- Verified-version App Server and Exec JSON adapter selection; unsupported versions report lifecycle-only.
- Exact argv forwarding, shell metacharacters as data, and Help bypass without config/storage access.
- No-argument Debugger local launch and clean shutdown.
- Shared Engine leases, last-session cleanup, manual persistence, and stop protection.

## Local acceptance evidence

- Real Codex `0.177.3` native TUI with App Server: harmless `READY` response, no tool invocation, clean exit.
- Candidate TUI: Engine READY, one harmless `printf`, three available candidate predictions; every prefix gapped and no warning threshold crossing.
- Japanese Debugger screenshot: [Warning-Trace-ja.png](screenshots/Warning-Trace-ja.png). English screenshot: [Warning-Trace-en.png](screenshots/Warning-Trace-en.png).
- Notification test returned `authorization_denied`; no OS notification was delivered, so click is not tested.

Synthetic tests, real TUI observations, and OS notification status are reported separately. No test changed `ScopeOracle` or trained a model.
