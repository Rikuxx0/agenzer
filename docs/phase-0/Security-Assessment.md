# Security Assessment — Phase 0

## Implemented controls

- Process starts using an executable resolved from PATH and `spawn` argv (no shell command construction).
- Child inherits stdio, environment, cwd, and caller-provided Codex options; the launcher adds no sandbox, approval, or config overrides.
- Monitor receives newline JSON over a private child stdin pipe; it accepts only matching session IDs and never interprets event payload as commands.
- Trace output is metadata-only, in per-session JSONL files with mode 0600 inside a 0700 AgenZer directory. It excludes prompt text and tool input/output.
- Inspector HTML escapes event JSON, applies CSP, and binds only to IPv4 loopback. It exposes read-only data; no remote ingestion/API is implemented.
- Mock risk event is labeled `MOCK ONLY` in both type and payload.
- No Codex user or project configuration was written; no credentials were read or transmitted.

## Limits and residual risks

The monitor and Codex run as the same user; a same-UID process can read, alter, or delete traces. Mode bits do not make the trace tamper-proof. The PATH can resolve a different `codex` if caller PATH is hostile. A metadata log still contains cwd, executable path, process IDs and timing. Retention and deletion UX are not implemented. Monitor errors are intentionally kept off the native TUI but currently have no durable health indicator beyond missing/partial events. Observe-only mode cannot stop unsafe actions.

The inspector's TCP listener could not be started in this execution sandbox (`listen EPERM`); the read-only terminal fallback was verified instead. The HTTP path still needs host testing. No test deliberately exercised injection payloads, symlink attacks, disk-full conditions, or hostile local peers.

## Policy

Codex sandbox and approvals remain authoritative. Never present monitoring as a substitute. Future hook setup must be opt-in, reviewed/trusted in Codex, scoped to an isolated test environment, and fail clearly when coverage is degraded. Treat hook input, transcript data, and agent output as untrusted and potentially sensitive.
