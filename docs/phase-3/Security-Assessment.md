# Phase 3 Security Assessment

## Trust boundaries and controls

| Boundary | Controls | Residual risk |
|---|---|---|
| Codex → Monitor | Existing session-scoped Hook/JSON adapters, schema checks, private JSONL; no approval or sandbox changes | Hook trust and detailed redaction remain user-controlled/best effort |
| Storage → Connector | Tail only the session's persisted file; no-follow reads; line and byte bounds; sequence/ID checks; event allowlist | Same-user process can alter its own files; append/rename races cannot be eliminated against same UID |
| Connector → Engine | Per-session queue, finite request timeout, bounded retries, size/event caps, response correlation and exact input-range checks | A malformed local Engine can cause missed predictions; the agent path does not wait for it |
| Engine API | Private 0700 directory, 0600 socket/config/state, random bearer token, constant-time compare, request limit, rate limit, 8-worker cap, no external bind | Same-user processes can read/replace user-owned runtime files; Engine is not a privilege boundary |
| Predictor → result | Python Protocol, finite [0,1] score validation, no mock risk state/horizon, request ID idempotency | Mock numbers have no empirical meaning |
| Alert → macOS | Fixed constant text, no event data in notification, argv spawn, `shell:false`, failure state persistence | Notification permission/display is user/system controlled; sender attribution is not branded AgenZer |
| Notification → Debugger | Alert UUID/session/prediction/anchor cross-check; local authenticated UI; UUID-only query, token fragment; text-node rendering and CSP | Current osascript adapter has no direct click callback; same-user browser/processes are in the trust boundary |

## Failure behavior

Engine startup, health, inference, prediction storage, or notification failures do not enter the Codex tool/Hook execution path. The Connector retries a bounded number of times, coalesces queued inference to the latest prefix, and stores an unavailable result rather than a fake zero. Monitor event persistence is independent. The run cleans up only an Engine lease it started and shuts it down through authenticated IPC; it never kills a PID.

## Privacy and data flow

No external Engine API, telemetry, model download, or Factory route was added. Engine input excludes prompt/tool input/output details. Prediction history stores IDs, metadata, and synthetic scores only. OS notification text is generic. Detailed event capture remains local and subject to its existing best-effort redaction limits.

## Verification

The security-relevant automated coverage includes unauthorized socket access, request body size rejection, session-scoped storage, future/cross-session/duplicate-event validation, non-finite score rejection, anchor/event-ID response matching, safe text rendering, CLI UUID checks through browser E2E, and simulation labeling. The complete Node suite, Python unit suite, Chrome test, and local Engine integration passed during Phase 3 implementation. No signed notification helper or malicious same-user process test is included.

