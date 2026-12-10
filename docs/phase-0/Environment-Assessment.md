# Environment Assessment — Phase 0

**Observed:** 2026-12-10 (Asia/Tokyo). **Repository:** `main`, clean tracked files at inspection start; existing untracked `docs/` and `.DS_Store` were preserved. No `AGENTS.md` was present. The root requirement is [system_requirement.md](../system_requirement.md) (the prompt calls it `System-Requirements.md`; filename casing/name differs).

| Item | Observed value |
|---|---|
| OS | macOS 27.2.1, build 26B131 (`sw_vers`) |
| CPU | arm64 (Apple Silicon) |
| Node.js | v26.13.1 |
| npm | 11.20.0 |
| Codex CLI | codex-cli 0.172.0 |
| Executable | `/opt/homebrew/bin/codex` → `/opt/homebrew/Caskroom/codex/0.172.0/bin/codex` (Mach-O arm64) |
| Repository | README plus draft system requirements; no prior implementation/package manifest |

`codex --help` confirms default interactive mode and options including `--no-alt-screen`, sandbox and approval selections, and app-server. `codex features list` reports `hooks stable true`; `codex app-server --help` exposes stdio, Unix socket and WebSocket transports but labels the app-server command experimental. These commands only establish local CLI surfaces; no account, auth status or credential material was inspected. Codex emitted a warning that it could not create PATH aliases due to operation-not-permitted; the CLI commands otherwise returned successfully.

The installed version's actual `--help` and `features` output are the version-specific source evidence. Current online references used for interface comparison: [Codex Hooks](https://learn.chatgpt.com/docs/hooks), [Codex app-server overview](https://developers.openai.com/codex/app-server), and [Codex open-source components](https://developers.openai.com/codex/open-source). Web documentation can describe a later version than 0.172.0; untested details are labeled documentation-only.

**Constraints:** TUI/TTY interaction could not be manually operated in this non-interactive tool session. No interactive Codex session was started, no session transcript content was read, and no user-level Codex config was edited. The existence of `~/.codex/sessions` and `archived_sessions` was observed by directory name only.
