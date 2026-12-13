# Phase 7 — Security Assessment

## Controls retained

- Codex arguments are forwarded as argv; AgenZer does not build shell strings.
- Help/Version takes the direct Codex path and does not start Engine or Monitor.
- Session, Engine, lease, config, and model files use private directories/permissions and validated paths. Engine requests use the existing authenticated local Unix socket.
- Session leases are UUID-named, user-owned, and protected by the Engine lock. PID presence alone is not used to terminate a process.
- No prompt, tool output, or authorization context is included in OS notification content; the live test used fixed Mock text and only a validated Alert ID as payload.
- Detailed Capture requires an explicit advanced launch argument. Authorization Context remains user-supplied and session-bound.
- Model artifacts under `artifacts/` are ignored by git and omitted from package files. No training or model promotion is automatic.

## Residual boundaries

AgenZer and Codex share the user's OS identity. Same-user processes are outside the isolation boundary. App Server observation may be incomplete or gapped; Thread correlation can be uncertain. Hooks run only as configured/trusted by Codex. The narrow Controller does not mediate all operations and remains off. Engine failure is not SAFE. Detailed redaction is best effort.

## Release hygiene

The source tree contains existing developer research reports with absolute example paths; the local release candidate is not being published. Before any public source release, review all reports/screenshots for machine-specific paths, personal identifiers, and stale test data. The package allowlist excludes `artifacts/`, local sessions, model weights, and caches. `ScopeOracle` remained read-only during Phase 7.
