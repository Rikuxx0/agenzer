# Phase 7 — Runtime Compatibility

## Verified runtime

- Codex CLI: `0.177.3`
- Host: macOS Darwin `27.2`, `arm64`
- Node.js: `v26.13.1`
- ScopeOracle Python: `3.11.14`
- Native App Server Bridge: started and connected during a real TUI run; a harmless prompt received `READY`, then Ctrl+C disconnected cleanly.

Only `0.177.3` is on AgenZer's verified automatic App Server allowlist. The CLI displayed an available `0.177.4` update during the test; that newer version has not been accepted or added to the allowlist. Its App Server protocol must be reverified before automatic use.

## Failure fallback

Under a restricted non-escalated PTY, Codex could not access its daemon lock/database. The Bridge startup failed before TUI startup and AgenZer emitted a degraded lifecycle-only fallback without replay. A subsequent ordinary test in the allowed local developer context successfully started the Bridge. A separate `--no-daemon` direct Codex attempt was blocked by the environment's inability to open the user's Codex SQLite databases; it did not corrupt them.

## Candidate live session

An isolated empty-directory Codex TUI run explicitly selected `scopeoracle-weighted-v2`, Detailed Capture, and a temporary user-supplied Authorization Context. The Engine reached `READY`, loaded the model, observed one `printf` command, and returned three `available` predictions. All three showed `gapped` input coverage; none crossed the candidate threshold. They are integration evidence only, not accuracy or control evidence. The candidate remained explicit and was not promoted.

That single AgenZer session contained two App Server Threads and two `USER_PROMPT` observations with different SHA-256 fingerprints. The normalized prompt events had RPC IDs but no Thread Turn IDs. This did not show identical prompt text being duplicated, but it also does not determine whether the Threads were a subagent, startup/resume event, or separate App Server activity. Prediction anchors resolved to recorded events in the same AgenZer session; coverage remained gapped. Thread identity was not merged, and these events are unsuitable as control evidence.

## Known runtime interaction

The normal Codex profile emitted warnings for an existing unavailable local MCP endpoint and an ignored configuration key. No MCP tool was invoked and AgenZer made no changes to the Codex profile. Future clean-room integration runs should use an isolated Codex profile that has its own approved authentication and no unrelated local MCP definitions.
