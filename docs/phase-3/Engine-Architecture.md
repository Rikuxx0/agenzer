# Phase 3 Engine Architecture

## Components

```text
Codex launcher and Monitor
  ├── append persisted event JSONL
  └── session Connector tails JSONL
       ├── allowlist event metadata through anchor sequence
       ├── bounded latest-prefix queue and retry
       └── authenticated HTTP over private Unix socket
             └── Python Engine → Predictor Protocol → deterministic Mock
                    └── separate prediction JSONL → Alert Manager → macOS adapter
```

The Engine is a detached Python process started on explicit `agenzer engine start --predictor mock`, explicit `agenzer run --engine mock ...`, or an explicit configuration with `engine.enabled=true`. It is not registered as a login service. A run stops only the Engine process it started; a pre-existing manually started Engine is left running.

## Local IPC and bounds

- Unix-domain socket under `<AGENZER_DATA_DIR>/engine/e.sock`, mode 0600.
- Runtime directory mode 0700; token config mode 0600; token is 256-bit random.
- Python standard-library `ThreadingMixIn` server, capped at 8 workers and a 32-item accept backlog.
- 256 KiB maximum request and response; 128-event maximum input prefix.
- Authenticated API rate limit: 300 prediction requests per minute with a token bucket.
- Connector uses a per-session latest-prefix queue; queued requests are coalesced and counted in observation metadata.
- Prediction and alert files have a 100 MiB per-session limit and records are capped at 256 KiB.

Health distinguishes `DISABLED`, `STARTING`, `READY`, `BUSY`, `DEGRADED`, `UNAVAILABLE`, `ERROR`, and `STOPPED`. READY means the configured Predictor initialized; it does not claim a learned model is loaded. `/v1/models` is empty in this phase.

## Predictor boundary

`apps/engine/src/agenzer_engine/predictors/base.py` defines a Python `Protocol` with `initialize`, `capabilities`, `health`, `predict`, and `close`. Capabilities include event schema versions, capture modes, required fields, input window, statefulness, and output semantics. The current factory only constructs `DeterministicMockPredictor`; the interface is the Phase 4 extension point, not a ScopeOracle compatibility claim.

## Process lifecycle

The Node manager uses an argv array, `python3 -I`, no shell, and a minimal Engine environment. An authenticated shutdown request is required. It never sends a signal to a PID. The PID is used only as a liveness hint and is cross-checked by the authenticated local endpoint before use. Private stale socket cleanup is limited to an owned socket in the private Engine directory.

