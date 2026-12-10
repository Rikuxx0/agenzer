# Architecture Decisions — Phase 0

## ADR-01 Native launcher

- **Context:** Keep native Codex terminal and existing security defaults.
- **Options:** direct process launch; PTY proxy; app-server client.
- **Decision:** Direct `spawn()` with inherited stdio and caller argv; no PTY/app-server in transparent path.
- **Evidence:** Local CLI help identifies native interactive CLI; mock executable integration exercised inherited output, argv and exit status.
- **Security:** Does not add permissions or override sandbox/approval options. Caller may still explicitly supply their own options.
- **Limits/consequences:** TTY interaction, resize, Ctrl+C and visual parity still need a human test in a real terminal.

## ADR-02 Monitoring and event collection

- **Context:** Need session lifecycle monitoring without touching Codex configuration.
- **Options:** hooks, transcript tailing, app-server event stream, process lifecycle only.
- **Decision:** Phase 0 PoC records launcher/process lifecycle metadata only. Hooks remain an explicit future opt-in; transcript adapter is read-only research candidate.
- **Evidence:** Local feature list reports hooks stable/enabled; official docs describe hooks and warn transcript format is unstable. No Codex session event was executed.
- **Security:** Avoids collecting secrets and does not write Codex config.
- **Limits/consequences:** Not yet an agent action trace; Phase 1 must add user-consented event sources.

## ADR-03 Storage and IPC

- **Context:** Low-complexity local trace and UI access.
- **Decision:** JSONL metadata per UUID session with 0700 directory/0600 files. Monitor is a child process connected by inherited stdin pipe; no network listener is used for ingestion.
- **Evidence:** Launcher integration test exercises lifecycle trace persistence. Local Codex exposes app-server Unix sockets, but that protocol is not required for this standalone monitor.
- **Security:** JSONL is local, append-only by this process, not cryptographically immutable. UI is read-only and loopback-only.
- **Limits/consequences:** No multi-process locking, retention policy, event replay guarantees, or socket ACL matrix yet. SQLite is deferred; local feature list shows SQLite removed true, but this is not itself a runtime database-support test.

## ADR-04 Debugger and alerts

- **Context:** Support explicit standalone analysis and mock alert navigation.
- **Decision:** Minimal loopback HTML inspector; explicit `mock-alert` creates a marked fixture and opens session inspector. No OS notification delivery in PoC. If loopback binding is unavailable, the inspector prints a read-only terminal summary.
- **Evidence:** Loopback bind was attempted and denied with `EPERM` by this execution sandbox; fallback output was verified. Browser rendering and OS notification click flow are not tested.
- **Security:** Loopback bind, output escaping, CSP, no secret event content.
- **Limits/consequences:** OS notification click-to-session activation remains open.

## ADR-05 Intervention

- **Context:** Future request for execute-time guardrails.
- **Decision:** Not implemented. Official PreToolUse/PermissionRequest hooks merit isolated follow-up, but do not claim full enforcement.
- **Evidence:** Documentation-only hook capabilities; no actual intervention test.
- **Security:** Preserve all Codex approval/sandbox controls; hook timeout/errors can fail open for some paths.
- **Limits/consequences:** Observe-only monitor cannot stop actions.
