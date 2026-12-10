# Phase 0.1 Security Assessment

## Controls

- Hook handler parses bounded JSON; accepted hook names and identifiers are validated.
- No prompt, tool input, or result body is retained; prompt byte count is optional metadata.
- Session ID is passed only to the launched Codex child and used to isolate a per-session JSONL.
- If a hook runs without the AgenZer session context (for example through a shared daemon), it consumes input and exits successfully without storing an event; this preserves the action but is an unobserved/degraded run.
- Storage path is derived from the AgenZer data directory plus a strictly validated UUID; shared sequence writes use a private lock file and 0700/0600 modes.
- Hook event contents are never run as commands or rendered as executable HTML.
- Hooks are not installed automatically and trust is not bypassed.
- Native Codex sandbox and approvals are not overridden.

## Risks / not tested

Codex CLI hook command execution itself introduces trusted code into the agent loop; a same-UID Codex process can tamper with AgenZer traces. Environment variables are inherited by Codex and hooks. The handler drops detailed input but still records tool names/IDs and prompt byte counts. File locks may time out or be stale after crashes. No adversarial file path, permission, disk-full, concurrent hook stress, real HTTP Host/Origin, or monitor-kill test was executed. No test used a real hook configuration. The current fallback thread has `listen EPERM`; developer-reported manual host verification says Inspector worked, but it is not this agent's reproduction.

## Trust boundary

Monitor and Codex execute as the same user and are not isolated. Hooks are observational code and may run at sensitive points; review exact scripts before trusting them. Do not treat an unobserved event as safe or a tool completion as authorization.
