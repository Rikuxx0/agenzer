# Threat Model — AgenZer

This document records the Phase 1 boundaries. The Engine, prediction, alert, and notification additions are assessed in [Phase 3 Security Assessment](phase-3/Security-Assessment.md).

## Assets and boundaries

Assets include Codex configuration and safety settings, prompt/tool content, AgenZer traces, capture mode, session identity, monitor state, and Inspector API access.

| Boundary | Threat | Controls | Residual risk |
|---|---|---|---|
| User → CLI | Malformed flags, destructive data operation | Explicit parser; delete requires UUID and `--yes`; no bulk delete | Same user can choose any own session UUID |
| CLI → Codex | Injection, altered arguments, weakened approvals | PATH executable resolution; argv spawn; inherited streams/env; no shell; no sandbox/approval changes | Caller PATH/config is trusted; platform TTY equivalence requires manual validation |
| Codex → Hook | Untrusted payload, prompt/secret capture | 1 MiB input limit; fixed event allowlist; metadata default; detailed per-event allowlist and masking | Same UID can forge Hook invocation; masking is heuristic |
| Hook/launcher → monitor | Cross-session injection, event flooding | UUID validation, session check, line size cap, private pipe, storage lock | No persistent backpressure/drop counters; monitor failure may lose events |
| Monitor → storage | Path traversal, symlink, read/write races | UUID filename, 0700 directory, 0600 files, no-follow append, lock, line/event limits | Same UID can alter logs/monitor; crash consistency is not transactional |
| Inspector → browser | XSS, CSRF, DNS rebinding, unauthorized local read | Loopback bind, random fragment bearer, exact Host/Origin checks, GET-only API, no CORS, CSP, text rendering | Same-user browser extensions/processes can access local state; socket/browser flow not exercised in sandbox |
| Storage → Engine/Factory | Unapproved data export | No integration or external network client; explicit local export command | User can choose to export captured details manually |

## Security posture

Observe mode is not enforcement and is not tamper-proof against same-user agents. No trust bypass, hook hash modification, process injection, global Codex configuration write, arbitrary IPC command, or external upload is implemented. PermissionRequest is recorded as pending; it does not approve or deny. Prediction state and authorization state remain separate.

## Test evidence and open work

Synthetic tests cover capture filtering/redaction, malformed/cross-session storage, setup merge, API authorization predicates, concurrency, and correlation. Real shared-daemon routing, socket listener, browser Origin/DNS behavior, disk-full, monitor crash, queue overflow, and malicious same-UID process behavior remain unverified. See [Phase 1 security assessment](phase-1/Security-Assessment.md).
