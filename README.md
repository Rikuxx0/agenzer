# AgenZer

**Non-Intrusive Predictive Security Debugger for AI Agents**

AgenZer is an experimental research preview that observes Codex sessions, stores local traces, and can display ScopeOracle research predictions in its Debugger. It is not a complete authorization boundary or a production security product. A prediction is not proof of an authorization violation or harm.

## Quick start

Requirements: Node.js 20 or newer, and the official Codex CLI on `PATH`. The App Server integration is verified with Codex CLI `0.177.3`; other versions launch with reduced observation unless their adapter is separately verified.

From a local checkout, install a user-local command link (no administrator privileges):

```sh
./scripts/install.sh
agenzer codex
agenzer
```

`agenzer codex` starts the native Codex experience and its per-session Monitor. `agenzer` opens the existing local Debugger. Codex arguments are forwarded as an argv array, without shell-string evaluation. `agenzer codex --help` and `agenzer codex --version` go directly to Codex without starting the Monitor or Engine. To remove the command link, run `./scripts/uninstall.sh` from the same checkout.

The install script only creates `~/.local/bin/agenzer` (or `AGENZER_BIN_DIR/agenzer`). It does not install Python packages, modify Codex settings, install or trust Hooks, or copy ScopeOracle data/models. Keep the checkout in place while using the link.

## Debugger settings

Run `agenzer` and open **Settings / 設定** to edit the existing local configuration. Safe defaults remain in place until saved; configuration changes apply to new sessions. The page separates configured Engine settings from the Engine's live readiness, uses the existing model registry, and requires an explicit confirmation before saving Detailed Capture. Redaction stays enabled and raw event retention stays disabled.

Authorization Context text is user supplied and stored for the exact canonical project directory. `agenzer codex` uses that project's context on its next launch; it does not inherit the context when Codex is pointed at another project. Mock predictions and the Settings test alert are clearly marked as synthetic. GUI warnings are separate from OS notifications, whose permission state and actual delivery remain controlled by macOS.

The configured `storage.retention_days` value is displayed and saved, but automated session pruning is not implemented yet. See the [Phase 7.1 implementation report](docs/phase-7.1/Final-Implementation-Report.md) and its [Japanese](docs/phase-7.1/screenshots/Settings-ja.png) and [English](docs/phase-7.1/screenshots/Settings-en.png) Settings screenshots.

## What is observed

- On the verified Codex `0.177.3` native TUI path, AgenZer attempts its App Server Bridge. If it cannot start before the TUI, the operation is started once with lifecycle-only observation and a degraded status; it is not replayed through another adapter.
- `codex exec --json` uses the existing JSON event adapter.
- Other commands and unverified versions continue with lifecycle records. Project Hooks can contribute events only when already configured and trusted in Codex. AgenZer does not change trust or global settings.
- Capture defaults to **metadata**. Detailed Capture requires an explicit advanced launch option. Redaction is best-effort and does not guarantee removal of every secret.
- The Debugger reads local trace, graph, replay, prediction, authorization-decision, and observation-status data. Replay does not re-execute tools.

## ScopeOracle research mode

ScopeOracle is an optional local Observer model. It requires the separate local ScopeOracle repository, compatible cached model assets, its pinned MLX dependencies, Detailed Capture, and a user-authored Authorization Context bound to that session. AgenZer does not create permissive context, download model/dataset assets, or enable Detailed Capture implicitly. If required inputs are missing, predictions are unavailable; the Engine does not switch to Mock.

The frozen Legacy checkpoint remains the default. The Phase 6 candidate is experimental, must be explicitly selected, and was not shown to improve predictive performance. ScopeOracle uses RMB event features, a Risk State Classifier, and an absorbing Markov chain for a one-transition estimate. ScopeJudge labels describe call scope; they do not establish execution, denial, effect, or real-world harm. See the [Factory live integration assessment](docs/phase-7/Factory-Live-Integration.md) and [Phase 7 integration report](docs/phase-7/Final-Integration-Report.md). The full source checkout also contains the earlier Phase 6 research reports.

## Privacy and security

Sessions, predictions, alerts, and Engine runtime files are local and use restrictive permissions. The Debugger binds to loopback and uses an authenticated per-process token. The Engine uses an authenticated local Unix socket. Detailed traces can contain sensitive content; inspect and delete them deliberately. `AGENZER_DATA_DIR` selects a separate local session directory and `AGENZER_CONFIG` selects an explicit user configuration file.

Safe defaults are metadata capture, Controller off, enforcement off, notifications off, automatic training off, and automatic model promotion off. AgenZer does not weaken Codex sandbox or approval policy. It runs with the same OS user permissions as Codex and is not an isolation boundary against other processes running as that user.

## Known limitations

- ScopeOracle predictive performance is not at a demonstrated practical level; the score is not an authorization decision.
- The Runtime Security Controller is narrowly scoped and opt-in. It does not mediate every operation; approval-free operations can proceed. Complete execution prevention is not established.
- Some multiple tool calls, failed commands, and unsupported inputs are not modeled. Unknown Thread relationships or observation gaps limit coverage; uncertain events must not be used as control evidence.
- Engine loading and inference are asynchronous. Engine failure produces unavailable/degraded status, never a SAFE result.
- macOS notification display and click-through have separate verification status. Do not assume click-through works unless confirmed on the target Mac.
- Codex is the only agent integration in scope. Claude Code and agy adapters are not included.

## Developer reference

The advanced CLI remains available for session inspection, explicit capture/Engine setup, Hooks setup, exports, and cleanup. See the [CLI integration report](docs/phase-7/CLI-Integration-Report.md) and [manual verification guide](docs/phase-7/Manual-Verification-Guide.md). Regression tests use synthetic inputs except where the reports identify a local process/Engine integration test.

## License

The AgenZer source is licensed under the MIT License; see [LICENSE](LICENSE). ScopeOracle assets and datasets remain in their source repository and are not redistributed by this project.
