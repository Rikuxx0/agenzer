# Threat Model — Phase 0 PoC

## Assets

- User's Codex prompts, tool inputs/results, transcripts, credentials, and sandbox/approval settings.
- AgenZer session metadata and monitor availability/integrity.
- Local inspector and its session/event display.

## Trust boundaries and threats

| Boundary | Threat | Mitigation / residual risk |
|---|---|---|
| CLI arguments → launcher | Shell injection or altered target | `spawn()` with argv array; resolve executable from PATH; no shell interpolation. PATH itself remains caller-controlled. |
| Codex process → monitor | Malformed or adversarial event text | Monitor accepts JSON lines only, checks session identity, never executes event strings. Current PoC receives only launcher-generated metadata. |
| Monitor → disk | Other local users read/alter logs | Per-session files mode 0600 and data directory 0700. Same-UID processes can read/modify them; not tamper-proof. |
| Hook → storage | Oversized or malformed input, wrong session routing, accidental content capture | 1 MiB limit, event allowlist, UUID routing, shared locked appends; prompt/tool bodies are discarded. Actual Codex trust/run not tested. |
| Files → local UI | HTML/script injection | HTML escaping, loopback bind, restrictive CSP, no event HTML execution. Same-user local processes may still access local UI. |
| Hooks/config → Codex | Untrusted hook code or weakening approvals | No hooks/config are installed or modified by PoC. Hook-based future work requires Codex review/trust. |
| Agent → external environment | Unsafe agent action | AgenZer observation is not enforcement; Codex sandbox and approvals remain authoritative. |

## Non-goals and assumptions

The monitor and Codex run under the same OS user, so this is not a hostile-agent isolation boundary and cannot guarantee complete event capture or resist same-user tampering. The hook adapter is opt-in and has not been run through Codex; review/trust in Codex remains required. The PoC is local-only, stores metadata rather than prompts/results, and does not send data externally. The mock risk event is explicitly labeled. A future HTTP inspector needs authentication/CSRF protections before any mutation API; none exists in this PoC.
