# Phase 7 — Engine Lifecycle

## Changes

- Agent launch no longer waits for the ScopeOracle model to finish loading. The Monitor and native Codex launch continue while the Engine initializes.
- `ENGINE_STATUS` records status transitions such as `STARTING`, `READY`, `UNAVAILABLE`, and `ERROR`; they do not represent a risk classification.
- Automatic Codex runs create private per-session heartbeat leases. Leases are serialized under the Engine startup lock and cleaned up only when stale and their process is no longer present.
- A run-created Engine is stopped through its authenticated local shutdown endpoint when its last active lease exits. Reused manual Engines remain persistent. An explicit Engine start promotes a reused Engine to persistent ownership. `engine stop` returns `IN_USE` while sessions hold leases.
- ScopeOracle Python resolution prefers an explicitly set `AGENZER_PYTHON`, then the configured ScopeOracle repository's `.venv/bin/python`, then the development venv, then PATH. AgenZer does not install into ScopeOracle.

## Verification

- New unit test covers two concurrent leases, last-session cleanup, manual persistence, and stop protection.
- Full Engine API regression passed with the pinned Python 3.11 environment.
- The actual candidate TUI run launched the candidate Engine in the background, reached `READY` with model loaded, returned three predictions, and removed runtime config/state/socket/ownership files on normal Ctrl+C shutdown. The empty lease/log directory remained in the temporary store until cleanup.

## Limits

A hard launcher crash (`SIGKILL` or power loss) cannot run lease cleanup. The next launch can reuse a still-running matching Engine, but an orphaned auto-managed Engine may remain until a later session or explicit `agenzer engine stop`. No separate watchdog/daemon was added. A stale lease is not used to kill a PID. Concurrent queue fairness is not guaranteed beyond the existing bounded Engine queue.
